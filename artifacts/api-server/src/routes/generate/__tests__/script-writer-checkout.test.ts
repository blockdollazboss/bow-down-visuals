/**
 * POST /api/script-writer — the checkout (S1000-R4-E15).
 *
 * Writing a script spends 200 Visual Bucs, but the only prior test
 * asserted the price constant and the prompt builders — the checkout
 * itself was never driven. Pinned here against the REAL router with
 * the house money-test pattern (press-release-checkout.test.ts): a
 * fake credits ledger with the real chargeCredits contract
 * (idempotency-key dedupe, OutOfCreditsError), a fake stored-results
 * rail, and a stubbed OpenAI client (no network, no provider spend):
 *   - success charges 200 exactly once and returns the script +
 *     creditsRemaining;
 *   - a retry of the same request is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed generation refunds the charge in full (route answers 502).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-sw-ok" as string | null,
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

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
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
                    title: "I Mixed a Song in a Haunted Studio",
                    hook: "Nobody told me the studio was haunted — the tape did.",
                    beats: [
                      {
                        timestamp: "0:00",
                        spoken: "Nobody told me the studio was haunted — the tape did.",
                        visualCue: "Tight shot on the reel-to-reel starting by itself.",
                        broll: "Empty control room, faders moving.",
                      },
                      {
                        timestamp: "0:30",
                        spoken: "So I did the only sensible thing: I pressed record.",
                        visualCue: "Hand slams the record button.",
                        broll: "Red light glowing in the dark.",
                      },
                    ],
                    retentionBeats: [
                      { at: "0:30", tactic: "open loop", line: "Wait until you hear what the tape caught." },
                    ],
                    cta: "Follow for part two — the playback session.",
                    teleprompter:
                      "Nobody told me the studio was haunted — the tape did. So I did the only sensible thing: I pressed record.",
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

import scriptWriterRouter from "../script-writer";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(scriptWriterRouter);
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

const SCRIPT_BODY = {
  platform: "youtube",
  length: "medium",
  topic: "Mixing a song in a haunted studio",
  tone: "entertaining",
  audience: "bedroom producers",
  ctaGoal: "follow for part two",
};

async function postScript(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/script-writer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /script-writer charges the displayed 200 VB", () => {
  it("charges 200 once and returns the script + creditsRemaining", async () => {
    testState.userId = "user-sw-ok";
    const res = await postScript(SCRIPT_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.title).toBe("I Mixed a Song in a Haunted Studio");
    expect(res.json?.hook).toContain("haunted");
    expect(res.json?.beats).toHaveLength(2);
    expect(res.json?.creditsUsed).toBe(200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-sw-ok",
      cost: 200,
      action: "AI Script Writer",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^script-writer:user-sw-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-sw-retry";
    const first = await postScript(SCRIPT_BODY);
    const second = await postScript(SCRIPT_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-sw-broke";
    testState.userCredits = 199;
    const res = await postScript(SCRIPT_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-sw-refused";
    creditState.failMode = "out_of_credits";
    const res = await postScript(SCRIPT_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed generation refunds the charge in full (502)", async () => {
    testState.userId = "user-sw-fail";
    providerState.fails = true;
    const res = await postScript(SCRIPT_BODY);
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-sw-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });
});
