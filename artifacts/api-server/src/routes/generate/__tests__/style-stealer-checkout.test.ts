/**
 * POST /api/style-stealer/analyze — the checkout (S1000-R2-E08).
 *
 * Stealing a style spends 200 Visual Bucs, but no test ever called
 * this checkout — only a static registry pin asserted the price.
 * (The ANALYZE_CREDITS hit in streamer-clips.test.ts is that rail's
 * own constant, not this one.) Pinned here against the REAL router
 * with the house money-test pattern
 * (subtitle-styler-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, and a stubbed OpenAI
 * client (no network, no provider spend):
 *   - success charges 200 exactly once and returns the formula +
 *     edit recipe + creditsRemaining;
 *   - a retry of the same request is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → standard 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed analysis refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-steal-ok" as string | null,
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
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.calls++;
          if (providerState.fails) throw new Error("provider down");
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    formula: {
                      hook: "Opens mid-sentence on the payoff, no intro.",
                      pacing: "Rapid-fire first 10s, breathes at the demo.",
                      cutPattern: "Jump cuts every 2-3s, zooms on punchlines.",
                      captionStyle: "Bold white words, one phrase at a time.",
                      audioCues: "Beat drops out under the reveal, then slams back.",
                      whyItWorks: "The viewer gets the payoff before they can decide to leave, then stays for the proof.",
                    },
                    editRecipe: {
                      name: "The 3-Cut Hook Loop",
                      steps: [
                        "Cut every pause over 0.4s in the first 10 seconds.",
                        "Open on the payoff line, move the setup to second.",
                        "Zoom 110% on each punchline.",
                        "Drop the music under the reveal, bring it back on the proof.",
                        "Caption one phrase at a time, bold white.",
                        "End on a loopable line so replays feel seamless.",
                      ],
                    },
                    applyHints: { captionStyle: "karaoke", effects: ["Vibrant Pop"], overlays: ["Dust"] },
                  }),
                },
              },
            ],
          };
        },
      },
    },
  }),
}));

import styleStealerRouter from "../style-stealer";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(styleStealerRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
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
  videoUrl: "https://www.tiktok.com/@creator/video/123456789",
  description: "A 30-second mixing tutorial that opens mid-sentence on the final sound, cuts every pause, zooms on punchlines, and captions one phrase at a time.",
  niche: "music production",
};

async function postAnalyze(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/style-stealer/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /style-stealer/analyze charges the displayed 200 VB", () => {
  it("charges 200 once and returns the formula + recipe + creditsRemaining", async () => {
    testState.userId = "user-steal-ok";
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.formula?.hook).toBe("Opens mid-sentence on the payoff, no intro.");
    expect(res.json?.editRecipe?.name).toBe("The 3-Cut Hook Loop");
    expect(res.json?.editRecipe?.steps).toHaveLength(6);
    expect(res.json?.applyHints?.captionStyle).toBe("karaoke");
    expect(res.json?.creditsUsed).toBe(200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-steal-ok",
      cost: 200,
      action: "Style Stealer — Analyze",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^style-stealer:user-steal-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-steal-retry";
    const first = await postAnalyze(ANALYZE_BODY);
    const second = await postAnalyze(ANALYZE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-steal-broke";
    testState.userCredits = 50;
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-steal-refused";
    creditState.failMode = "out_of_credits";
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed analysis refunds the charge in full", async () => {
    testState.userId = "user-steal-fail";
    providerState.fails = true;
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-steal-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });
});
