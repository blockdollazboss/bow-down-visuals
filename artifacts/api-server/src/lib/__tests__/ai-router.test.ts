/**
 * AI router (Step 1B, Nov 13, 2026) — cheap-first routing for chat /
 * operator traffic, pinned with FAKE tiers only: no test in this file
 * ever calls a real provider (the paid tier's completion is injected,
 * the Gemini/OpenRouter adapters get a fake fetch + fake key reader).
 *
 * Pins:
 * - tier order: Groq → Gemini Flash Lite → OpenRouter free → local
 *   FAQ (terminal); a tier that answers ends the walk
 * - unavailable tiers are skipped uncalled; a tier at its daily
 *   budget is skipped for the rest of the UTC day (Gemini 500,
 *   OpenRouter soft stop 45 of 50) and the budget resets next day
 * - NO PAID ESCALATION: without paidCreation, the GPT-6 Sol tier is
 *   never called — not on failure, not on exhaustion
 * - paidCreation walks the free tiers first, then Sol; the Sol
 *   ledger figure is a token-count estimate, flagged as an estimate
 * - per-user daily cap: at the cap the router returns the honest
 *   exhaustion result and touches no tier; admins bypass the cap
 * - cost ledger: one entry per routed request with the exact shape
 *   { timestamp, userId, action, tier, provider, model,
 *     estimatedProviderCostUsd, costIsEstimate, vbCharged }
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  AI_ROUTER_DAILY_USER_CAP,
  AI_ROUTER_EXHAUSTION_MESSAGE,
  GEMINI_FLASH_LITE_DAILY_BUDGET,
  OPENROUTER_FREE_DAILY_BUDGET,
  OPENROUTER_FREE_DAILY_QUOTA,
  createAiRouter,
  createGeminiFlashLiteTier,
  createGptSolTier,
  createGroqTier,
  createLocalFaqTier,
  createOpenRouterFreeTier,
  getRecentAiCostLedgerEntries,
  resetAiRouterForTests,
  type AiCostLedgerEntry,
  type AiRouteRequest,
  type AiRouterBudgetStore,
  type AiTierAdapter,
  type AiTierId,
} from "../ai-router";

const DAY = "2026-11-13";
let nowValue = new Date(`${DAY}T12:00:00.000Z`);
const now = () => nowValue;

function fakeStore(seed: Record<string, number> = {}): AiRouterBudgetStore & { counts: Map<string, number> } {
  const counts = new Map<string, number>(Object.entries(seed));
  return {
    counts,
    async getCount(dayKey, counterKey) {
      return counts.get(`${dayKey}|${counterKey}`) ?? 0;
    },
    async increment(dayKey, counterKey) {
      const key = `${dayKey}|${counterKey}`;
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    },
  };
}

function capturingSink(): { entries: AiCostLedgerEntry[]; record: (e: AiCostLedgerEntry) => void } {
  const entries: AiCostLedgerEntry[] = [];
  return { entries, record: (e) => void entries.push(e) };
}

interface FakeTier extends AiTierAdapter {
  calls: AiRouteRequest[];
}

function fakeTier(
  id: AiTierId,
  over: Partial<AiTierAdapter> & { onComplete?: (req: AiRouteRequest) => unknown } = {},
  order?: string[],
): FakeTier {
  const calls: AiRouteRequest[] = [];
  return {
    id,
    provider: over.provider ?? id,
    model: over.model ?? `${id}-model`,
    dailyBudget: over.dailyBudget ?? null,
    available: over.available ?? (() => true),
    calls,
    async complete(req: AiRouteRequest) {
      calls.push(req);
      order?.push(id);
      if (over.onComplete) return over.onComplete(req) as never;
      if (over.complete) return over.complete(req);
      return { reply: `reply from ${id}` };
    },
  };
}

const MESSAGES = [
  { role: "system", content: "operator prompt" },
  { role: "user", content: "how do I make a song?" },
];

function req(over: Partial<AiRouteRequest> = {}): AiRouteRequest {
  return { action: "free-chat", userId: "user-1", messages: MESSAGES, ...over };
}

beforeEach(() => {
  nowValue = new Date(`${DAY}T12:00:00.000Z`);
  resetAiRouterForTests();
});

describe("ai-router — constants carry the proven quotas", () => {
  it("budgets and caps match their sources", () => {
    expect(GEMINI_FLASH_LITE_DAILY_BUDGET).toBe(500);
    expect(OPENROUTER_FREE_DAILY_QUOTA).toBe(50);
    expect(OPENROUTER_FREE_DAILY_BUDGET).toBe(45);
    expect(AI_ROUTER_DAILY_USER_CAP).toBe(300);
    expect(AI_ROUTER_EXHAUSTION_MESSAGE).toContain("free AI is used up for today");
    expect(AI_ROUTER_EXHAUSTION_MESSAGE).not.toMatch(/\d/);
  });
});

describe("ai-router — tier order", () => {
  it("Groq answers first and ends the walk", async () => {
    const order: string[] = [];
    const groq = fakeTier("groq", {}, order);
    const gemini = fakeTier("gemini-flash-lite", {}, order);
    const openrouter = fakeTier("openrouter-free", {}, order);
    const faq = fakeTier("local-faq", { provider: "knowledge-base" }, order);
    const sol = fakeTier("gpt-6-sol", {}, order);
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [groq, gemini, openrouter],
      solTier: sol,
      faqTier: faq,
      store: fakeStore(),
      ledgerSink: sink,
      now,
    });

    const result = await router.route(req());
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.reply).toBe("reply from groq");
    expect(result.tier).toBe("groq");
    expect(result.provider).toBe("groq");
    expect(order).toEqual(["groq"]);
    expect(sol.calls).toHaveLength(0);
    expect(sink.entries).toHaveLength(1);
    expect(sink.entries[0]).toMatchObject({
      tier: "groq",
      provider: "groq",
      estimatedProviderCostUsd: 0,
      costIsEstimate: false,
      vbCharged: 0,
      userId: "user-1",
      action: "free-chat",
    });
  });

  it("a failed tier falls through to the next, in order", async () => {
    const order: string[] = [];
    const groq = fakeTier("groq", { onComplete: () => { throw new Error("groq down"); } }, order);
    const gemini = fakeTier("gemini-flash-lite", {}, order);
    const openrouter = fakeTier("openrouter-free", {}, order);
    const router = createAiRouter({
      modelTiers: [groq, gemini, openrouter],
      store: fakeStore(),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req());
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.tier).toBe("gemini-flash-lite");
    expect(order).toEqual(["groq", "gemini-flash-lite"]);
    expect(openrouter.calls).toHaveLength(0);
  });

  it("unavailable tiers are skipped without being called", async () => {
    const groq = fakeTier("groq", { available: () => false });
    const gemini = fakeTier("gemini-flash-lite", { available: () => false });
    const openrouter = fakeTier("openrouter-free", {});
    const router = createAiRouter({
      modelTiers: [groq, gemini, openrouter],
      store: fakeStore(),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req());
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.tier).toBe("openrouter-free");
    expect(groq.calls).toHaveLength(0);
    expect(gemini.calls).toHaveLength(0);
  });

  it("the local FAQ is the terminal tier when every model tier fails", async () => {
    const down = { onComplete: () => { throw new Error("down"); } };
    const router = createAiRouter({
      modelTiers: [fakeTier("groq", down), fakeTier("gemini-flash-lite", down), fakeTier("openrouter-free", down)],
      faqTier: createLocalFaqTier(() => "kb answer"),
      store: fakeStore(),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req());
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.tier).toBe("local-faq");
    expect(result.provider).toBe("knowledge-base");
    expect(result.reply).toBe("kb answer");
  });
});

describe("ai-router — daily budgets", () => {
  it("a tier at budget is skipped; the walk moves on", async () => {
    const gemini = fakeTier("gemini-flash-lite", { dailyBudget: GEMINI_FLASH_LITE_DAILY_BUDGET });
    const openrouter = fakeTier("openrouter-free", {});
    const router = createAiRouter({
      modelTiers: [gemini, openrouter],
      store: fakeStore({ [`${DAY}|tier:gemini-flash-lite`]: 500 }),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req());
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.tier).toBe("openrouter-free");
    expect(gemini.calls).toHaveLength(0);
  });

  it("the OpenRouter soft stop holds at 45 of the 50 quota", async () => {
    let fetchCalls = 0;
    const openrouter = createOpenRouterFreeTier({
      apiKey: () => "test-key",
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), { status: 200 });
      }) as typeof fetch,
    });
    const router = createAiRouter({
      modelTiers: [openrouter],
      faqTier: createLocalFaqTier(() => "kb answer"),
      store: fakeStore({ [`${DAY}|tier:openrouter-free`]: OPENROUTER_FREE_DAILY_BUDGET }),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req());
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.tier).toBe("local-faq");
    expect(fetchCalls).toBe(0);
  });

  it("budgets reset on the next UTC day", async () => {
    const gemini = fakeTier("gemini-flash-lite", { dailyBudget: 1 });
    const faq = createLocalFaqTier(() => "kb answer");
    const store = fakeStore();
    const router = createAiRouter({
      modelTiers: [gemini],
      faqTier: faq,
      store,
      ledgerSink: capturingSink(),
      now,
    });

    const first = await router.route(req());
    expect(first.kind === "answer" && first.tier).toBe("gemini-flash-lite");
    const second = await router.route(req());
    expect(second.kind === "answer" && second.tier).toBe("local-faq");
    expect(gemini.calls).toHaveLength(1);

    nowValue = new Date("2026-11-14T00:01:00.000Z");
    const third = await router.route(req());
    expect(third.kind === "answer" && third.tier).toBe("gemini-flash-lite");
    expect(gemini.calls).toHaveLength(2);
  });
});

describe("ai-router — no paid escalation, ever", () => {
  it("exhaustion is honest and the paid tier is never called without the flag", async () => {
    const down = { onComplete: () => { throw new Error("down"); } };
    const sol = fakeTier("gpt-6-sol", {});
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [fakeTier("groq", down), fakeTier("gemini-flash-lite", down), fakeTier("openrouter-free", down)],
      solTier: sol,
      faqTier: createLocalFaqTier(() => null),
      store: fakeStore(),
      ledgerSink: sink,
      now,
    });

    const result = await router.route(req());
    expect(result.kind).toBe("exhausted");
    if (result.kind !== "exhausted") throw new Error("unreachable");
    expect(result.exhausted).toBe(true);
    expect(result.tier).toBe("free");
    expect(result.message).toBe(AI_ROUTER_EXHAUSTION_MESSAGE);
    expect(sol.calls).toHaveLength(0);
    expect(sink.entries).toHaveLength(1);
    expect(sink.entries[0]).toMatchObject({ tier: "none", provider: "none", model: "" });
  });

  it("paidCreation still walks the free tiers before Sol", async () => {
    const groq = fakeTier("groq", {});
    const sol = fakeTier("gpt-6-sol", {});
    const router = createAiRouter({
      modelTiers: [groq],
      solTier: sol,
      store: fakeStore(),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req({ paidCreation: true, vbCharged: 100 }));
    expect(result.kind === "answer" && result.tier).toBe("groq");
    expect(sol.calls).toHaveLength(0);
  });

  it("paidCreation unlocks Sol as the last model tier, with an estimated ledger cost", async () => {
    const down = { onComplete: () => { throw new Error("down"); } };
    const sol = fakeTier("gpt-6-sol", {
      provider: "openai",
      onComplete: () => ({ reply: "created", inputTokens: 1_000_000, outputTokens: 500_000 }),
    });
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [fakeTier("groq", down)],
      solTier: sol,
      faqTier: createLocalFaqTier(() => "kb answer"),
      store: fakeStore(),
      ledgerSink: sink,
      now,
    });

    const result = await router.route(req({ paidCreation: true, vbCharged: 100 }));
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.tier).toBe("gpt-6-sol");
    /* $2 per 1M in + $10 per 1M out: 1M in, 0.5M out → $2 + $5 = $7 */
    expect(result.estimatedProviderCostUsd).toBeCloseTo(7);
    expect(sink.entries).toHaveLength(1);
    expect(sink.entries[0]).toMatchObject({
      tier: "gpt-6-sol",
      provider: "openai",
      estimatedProviderCostUsd: 7,
      costIsEstimate: true,
      vbCharged: 100,
    });
  });

  it("a failed paid tier still falls through to the local FAQ", async () => {
    const down = { onComplete: () => { throw new Error("down"); } };
    const router = createAiRouter({
      modelTiers: [fakeTier("groq", down)],
      solTier: fakeTier("gpt-6-sol", down),
      faqTier: createLocalFaqTier(() => "kb answer"),
      store: fakeStore(),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req({ paidCreation: true }));
    expect(result.kind === "answer" && result.tier).toBe("local-faq");
  });
});

describe("ai-router — paid-entry mode (paidOnly, the operator /api/chat entry)", () => {
  it("never lands on a free tier or the FAQ, even when they would answer", async () => {
    const order: string[] = [];
    const groq = fakeTier("groq", {}, order);
    const faq = fakeTier("local-faq", { provider: "knowledge-base" }, order);
    const sol = fakeTier("gpt-6-sol", { provider: "openai" }, order);
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [groq],
      solTier: sol,
      faqTier: faq,
      store: fakeStore(),
      ledgerSink: sink,
      now,
    });

    const result = await router.route(req({ action: "operator-chat", paidOnly: true, vbCharged: 0 }));
    expect(result.kind).toBe("answer");
    if (result.kind !== "answer") throw new Error("unreachable");
    expect(result.tier).toBe("gpt-6-sol");
    expect(order).toEqual(["gpt-6-sol"]);
    expect(groq.calls).toHaveLength(0);
    expect(faq.calls).toHaveLength(0);
    /* The operator turn is recorded by the ledger seam. */
    expect(sink.entries).toHaveLength(1);
    expect(sink.entries[0]).toMatchObject({
      action: "operator-chat",
      tier: "gpt-6-sol",
      provider: "openai",
      costIsEstimate: true,
    });
  });

  it("the free daily cap does not apply, and paid answers do not consume it", async () => {
    const sol = fakeTier("gpt-6-sol", {});
    const groq = fakeTier("groq", {});
    const store = fakeStore();
    const router = createAiRouter({
      modelTiers: [groq],
      solTier: sol,
      store,
      ledgerSink: capturingSink(),
      now,
      userDailyCap: 1,
    });

    /* Two paid-entry answers in a row — the cap (1) never blocks. */
    expect((await router.route(req({ paidOnly: true }))).kind).toBe("answer");
    expect((await router.route(req({ paidOnly: true }))).kind).toBe("answer");
    /* And the member's free bucket is untouched by those paid turns:
       a free request from the same user still answers. */
    const free = await router.route(req());
    expect(free.kind === "answer" && free.tier).toBe("groq");
  });

  it("a paid-tier failure surfaces the real error on the result and ledgers tier none", async () => {
    const boom = new Error("provider down");
    const groq = fakeTier("groq", {});
    const faq = fakeTier("local-faq", { provider: "knowledge-base" });
    const sol = fakeTier("gpt-6-sol", { onComplete: () => { throw boom; } });
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [groq],
      solTier: sol,
      faqTier: faq,
      store: fakeStore(),
      ledgerSink: sink,
      now,
    });

    const result = await router.route(req({ action: "operator-chat", paidOnly: true }));
    expect(result.kind).toBe("exhausted");
    if (result.kind !== "exhausted") throw new Error("unreachable");
    expect(result.error).toBe(boom);
    /* Failure never falls through to a free tier or the FAQ. */
    expect(groq.calls).toHaveLength(0);
    expect(faq.calls).toHaveLength(0);
    expect(sink.entries).toHaveLength(1);
    expect(sink.entries[0]).toMatchObject({ action: "operator-chat", tier: "none", provider: "none" });
  });

  it("an unavailable paid tier fails with an error, never a free-tier answer", async () => {
    const groq = fakeTier("groq", {});
    const sol = fakeTier("gpt-6-sol", { available: () => false });
    const router = createAiRouter({
      modelTiers: [groq],
      solTier: sol,
      store: fakeStore(),
      ledgerSink: capturingSink(),
      now,
    });

    const result = await router.route(req({ paidOnly: true }));
    expect(result.kind).toBe("exhausted");
    if (result.kind !== "exhausted") throw new Error("unreachable");
    expect(result.error).toBeInstanceOf(Error);
    expect(groq.calls).toHaveLength(0);
    expect(sol.calls).toHaveLength(0);
  });
});

describe("ai-router — per-user daily cap", () => {
  it("at the cap, no tier is touched and the answer is the honest exhaustion", async () => {
    const groq = fakeTier("groq", {});
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [groq],
      store: fakeStore(),
      ledgerSink: sink,
      now,
      userDailyCap: 2,
    });

    expect((await router.route(req())).kind).toBe("answer");
    expect((await router.route(req())).kind).toBe("answer");
    const third = await router.route(req());
    expect(third.kind).toBe("exhausted");
    expect(groq.calls).toHaveLength(2);
    expect(sink.entries.at(-1)).toMatchObject({ tier: "none" });

    /* A different user is a different bucket. */
    const other = await router.route(req({ userId: "user-2", userKey: "user-2" }));
    expect(other.kind).toBe("answer");

    /* Admins bypass the policy cap (house law). */
    const admin = await router.route(req({ bypassDailyCap: true }));
    expect(admin.kind).toBe("answer");
  });

  it("guests ledger as anon", async () => {
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [fakeTier("groq", {})],
      store: fakeStore(),
      ledgerSink: sink,
      now,
    });
    await router.route({ action: "free-chat", messages: MESSAGES });
    expect(sink.entries[0].userId).toBe("anon");
  });
});

describe("ai-router — cost ledger", () => {
  it("entries carry exactly the ledger shape, stamped by the router clock", async () => {
    const sink = capturingSink();
    const router = createAiRouter({
      modelTiers: [fakeTier("groq", { model: "openai/gpt-oss-120b" })],
      store: fakeStore(),
      ledgerSink: sink,
      now,
    });
    await router.route(req());
    expect(sink.entries).toHaveLength(1);
    const entry = sink.entries[0];
    expect(Object.keys(entry).sort()).toEqual(
      [
        "action",
        "costIsEstimate",
        "estimatedProviderCostUsd",
        "model",
        "provider",
        "tier",
        "timestamp",
        "userId",
        "vbCharged",
      ].sort(),
    );
    expect(entry.timestamp).toBe(nowValue.toISOString());
    expect(entry.model).toBe("openai/gpt-oss-120b");
  });

  it("the default sink keeps a readable in-memory ring", async () => {
    const router = createAiRouter({ modelTiers: [fakeTier("groq", {})], now });
    await router.route(req());
    const recent = getRecentAiCostLedgerEntries();
    expect(recent).toHaveLength(1);
    expect(recent[0].tier).toBe("groq");
  });
});

describe("ai-router — provider adapters (fake fetch only)", () => {
  it("Gemini tier: no key = unavailable; with a key it parses the reply and sends no sampling keys", async () => {
    const noKey = createGeminiFlashLiteTier({ apiKey: () => undefined });
    expect(noKey.available()).toBe(false);
    expect(noKey.dailyBudget).toBe(500);

    let seenUrl = "";
    let seenBody: any = null;
    let seenHeaders: any = null;
    const tier = createGeminiFlashLiteTier({
      apiKey: () => "test-key",
      fetchImpl: (async (url: any, init: any) => {
        seenUrl = String(url);
        seenHeaders = init?.headers;
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "gemini " }, { text: "answer" }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });
    expect(tier.available()).toBe(true);
    const out = await tier.complete(req());
    expect(out?.reply).toBe("gemini answer");
    expect(out?.inputTokens).toBe(10);
    expect(seenUrl).toContain("gemini-3.5-flash-lite");
    expect(seenHeaders["x-goog-api-key"]).toBe("test-key");
    expect(seenBody.systemInstruction.parts[0].text).toBe("operator prompt");
    expect(seenBody.contents).toEqual([{ role: "user", parts: [{ text: "how do I make a song?" }] }]);
    expect(JSON.stringify(seenBody)).not.toContain("temperature");
  });

  it("OpenRouter tier: only the free slug is ever sent", async () => {
    let seenBody: any = null;
    let seenHeaders: any = null;
    const tier = createOpenRouterFreeTier({
      apiKey: () => "test-key",
      fetchImpl: (async (_url: any, init: any) => {
        seenHeaders = init?.headers;
        seenBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(JSON.stringify({ choices: [{ message: { content: "relief answer" } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });
    expect(tier.dailyBudget).toBe(45);
    const out = await tier.complete(req());
    expect(out?.reply).toBe("relief answer");
    expect(seenBody.model).toBe("openrouter/free");
    expect(seenHeaders.Authorization).toBe("Bearer test-key");
  });

  it("Groq factory: unconfigured = unavailable, configured passes the caller through", async () => {
    const off = createGroqTier({ isConfigured: () => false, complete: async () => "x" });
    expect(off.available()).toBe(false);
    expect(off.dailyBudget).toBeNull();
    const on = createGroqTier({ isConfigured: () => true, complete: async () => "groq reply" });
    expect(on.available()).toBe(true);
    expect((await on.complete(req()))?.reply).toBe("groq reply");
  });

  it("Sol factory: the completion seam is injectable (tests never call the provider)", async () => {
    const tier = createGptSolTier({
      complete: async () => ({ reply: "sol reply", inputTokens: 3, outputTokens: 5 }),
    });
    expect(tier.id).toBe("gpt-6-sol");
    expect((await tier.complete(req()))?.reply).toBe("sol reply");
  });

  it("Sol factory: the availability seam is injectable (the operator route's getOpenAI gate)", async () => {
    const saved = process.env["OPENAI_API_KEY"];
    delete process.env["OPENAI_API_KEY"];
    try {
      expect(createGptSolTier().available()).toBe(false);
      expect(createGptSolTier({ available: () => true }).available()).toBe(true);
    } finally {
      if (saved === undefined) delete process.env["OPENAI_API_KEY"];
      else process.env["OPENAI_API_KEY"] = saved;
    }
  });
});
