/**
 * POST /api/social-analytics/analyze-post — the checkout (S1000-R2-E06).
 *
 * Analyzing a social post spends 100 Visual Bucs, but no test ever
 * called this checkout — only a static registry pin asserted the
 * price. (The ANALYZE_COST hit in generation-failure-refunds-sweep
 * is a different rail's constant — hook-analyzer, 75 VB — not this
 * one.) Pinned here against the REAL router with the house money-test
 * pattern (subtitle-styler-checkout.test.ts): a fake credits ledger
 * with the real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, and a stubbed
 * OpenAI HTTP call (global fetch routes localhost to the real server
 * and api.openai.com to a canned analysis — no network, no provider
 * spend):
 *   - success charges 100 exactly once and returns the analysis +
 *     creditsRemaining;
 *   - a retry of the same post is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → standard 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed analysis refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-soc-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  failMode: null as null | "out_of_credits",
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
    this.failMode = null;
  },
}));

const storedState = vi.hoisted(() => ({
  results: new Map<string, Record<string, unknown>>(),
  reset() {
    this.results.clear();
  },
}));

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    req.userCredits = testState.userCredits;
    next();
  },
}));

vi.mock("../../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  class LedgerWriteError extends Error {
    readonly status = 500;
    constructor() {
      super("ledger_write_failed");
      this.name = "LedgerWriteError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const s = typeof intent === "string" ? intent : (JSON.stringify(intent) ?? "");
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      return `${scope}:${userId}:h${h}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      if (creditState.failMode === "out_of_credits") throw new OutOfCreditsError();
      const key = opts?.idempotencyKey ?? null;
      if (key && creditState.chargedKeys.has(key)) return creditState.balance;
      if (creditState.balance < cost) throw new OutOfCreditsError();
      creditState.balance -= cost;
      if (key) creditState.chargedKeys.add(key);
      creditState.deductions.push({ userId, cost, action: record.action, key });
      return creditState.balance;
    },
    refundCredits: async (userId: string, amount: number, record: { action: string }) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
    },
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
      if (opts?.idempotencyKey) creditState.chargedKeys.delete(opts.idempotencyKey);
      return true;
    },
    voidChargeIdempotencyKey: async (key?: string) => {
      if (key) creditState.chargedKeys.delete(key);
      return true;
    },
  };
});

vi.mock("../../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({ chat: { completions: { create: async () => ({ choices: [{ message: { content: "{}" } }] }) } } }),
}));

const ANALYSIS_CONTENT = JSON.stringify({
  engagementScore: 82,
  predictedViews: "10K-50K",
  predictedLikeRate: "4-6%",
  strengths: ["Hook names the payoff in the first line", "Caption asks a real question", "Clean visual framing"],
  improvements: [
    { suggestion: "Cut the first 2 seconds of setup — open on the drop.", impact: "high" },
    { suggestion: "Add a text overlay with the key number.", impact: "medium" },
  ],
  hookRating: 8,
  ctaRating: 7,
});

/* Route calls api.openai.com via global fetch; the test's own HTTP
   calls go to the local server. Route localhost through to the real
   fetch, api.openai.com to the canned analysis. */
const realFetch = globalThis.fetch.bind(globalThis);

import socialAnalyticsRouter from "../social-analytics";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(u, init);
    if (u.includes("api.openai.com")) {
      providerState.calls++;
      if (providerState.fails) return { ok: false, status: 500, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: ANALYSIS_CONTENT } }] }),
      };
    }
    return realFetch(u, init);
  });
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(socialAnalyticsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.calls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

const ANALYZE_BODY = {
  platform: "tiktok",
  caption: "POV: your mix finally hits and the whole room feels it. Full breakdown in the comments — what should I mix next?",
  metrics: { views: 12000, likes: 900, comments: 140, shares: 60 },
};

async function postAnalyze(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/analyze-post`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /analyze-post charges the displayed 100 VB", () => {
  it("charges 100 once and returns the analysis + creditsRemaining", async () => {
    testState.userId = "user-soc-ok";
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.analysis?.engagementScore).toBe(82);
    expect(res.json?.analysis?.hookRating).toBe(8);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-soc-ok",
      cost: 100,
      action: "Social Post Analysis",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^social-analytics:user-soc-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same post is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-soc-retry";
    const first = await postAnalyze(ANALYZE_BODY);
    const second = await postAnalyze(ANALYZE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-soc-broke";
    testState.userCredits = 50;
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe("Not enough Visual Bucs. Buy more Visual Bucs to keep creating.");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-soc-refused";
    creditState.failMode = "out_of_credits";
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed analysis refunds the charge in full", async () => {
    testState.userId = "user-soc-fail";
    providerState.fails = true;
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("Post analysis failed.");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-soc-fail", amount: 100 });
    expect(creditState.balance).toBe(100_000);
  });
});
