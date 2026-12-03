/**
 * POST /api/movies/concept (400 VB) + POST /api/movies/clip-detect (300 VB)
 * — the checkouts (S1000-R2-E02).
 *
 * Both movie rails charge real money with zero checkout tests — only
 * static registry pins asserted the numbers. Pinned here against the
 * REAL router with the house money-test pattern
 * (subtitle-styler-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, and a stubbed OpenAI
 * client (no network, no provider spend). Both charges are covered:
 *   - concept success charges 400 exactly once; clip-detect success
 *     charges 300 exactly once;
 *   - a retry of the same concept ask is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → standard 402, no charge, no provider call
 *     (this rail has no balance pre-check — the ledger itself refuses);
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed generation on either rail refunds the charge in full.
 *
 * The clip-detect rail carries the SAME full pattern (S1000-R3-E41):
 * charge-once, replay-free, both 402 paths, full refund — its replay
 * short-circuit (movies.ts clip-detect handler) and its 402 path are
 * pinned, not just charge-once + refund.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-movies-ok" as string | null,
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
                    title: "Neon Requiem",
                    logline: "A retired session singer steals back her own voice.",
                    clips: [
                      {
                        title: "The clutch comeback",
                        timestamp: "1:23:45",
                        timestampSeconds: 5025,
                        durationSec: 45,
                        category: "clutch",
                        hook: "She was down 0-2 and then this happened",
                        caption: "The comeback #gaming",
                        viralityScore: 9,
                      },
                    ],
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

import moviesRouter from "../movies";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(moviesRouter);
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

const CONCEPT_BODY = {
  idea: "A retired session singer in Atlanta discovers her old label sampled her voice for a hit without credit, and she has one night to steal the masters back.",
  format: "movie",
  genre: "thriller",
  episodeCount: 1,
};

const CLIP_BODY = {
  streamUrl: "https://twitch.tv/videos/123456789",
  description: "A three-hour ranked grind where the streamer clutches a 1v5, rages at a lag spike, then wins the tournament with a no-scope that broke chat.",
  streamLengthMin: 180,
  clipCount: 3,
};

async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /concept charges the displayed 400 VB", () => {
  it("charges 400 once and returns the concept", async () => {
    testState.userId = "user-movies-concept";
    const res = await post("/concept", CONCEPT_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.concept?.title).toBe("Neon Requiem");
    expect(res.json?.creditsCharged).toBe(400);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-movies-concept",
      cost: 400,
      action: "Movie/Series Concept",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^movies-concept:user-movies-concept:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same concept is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-movies-retry";
    const first = await post("/concept", CONCEPT_BODY);
    const second = await post("/concept", CONCEPT_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 400);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-movies-broke";
    testState.userCredits = 50;
    /* This rail has no balance pre-check — the ledger itself refuses,
       so the fake ledger's balance is the balance under test too. */
    creditState.balance = 50;
    const res = await post("/concept", CONCEPT_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-movies-refused";
    creditState.failMode = "out_of_credits";
    const res = await post("/concept", CONCEPT_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed concept generation refunds the charge in full", async () => {
    testState.userId = "user-movies-fail";
    providerState.fails = true;
    const res = await post("/concept", CONCEPT_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("generation_failed");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-movies-fail", amount: 400 });
    expect(creditState.balance).toBe(100_000);
  });
});

describe("POST /clip-detect charges the displayed 300 VB", () => {
  it("charges 300 once and returns the detection", async () => {
    testState.userId = "user-movies-clip";
    const res = await post("/clip-detect", CLIP_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.detection?.clips).toHaveLength(1);
    expect(res.json?.creditsCharged).toBe(300);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-movies-clip",
      cost: 300,
      action: "Stream Clip Detection",
    });
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same clip-detect ask is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-movies-clip-retry";
    const first = await post("/clip-detect", CLIP_BODY);
    const second = await post("/clip-detect", CLIP_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-movies-clip-broke";
    testState.userCredits = 50;
    /* This rail has no balance pre-check — the ledger itself refuses,
       so the fake ledger's balance is the balance under test too. */
    creditState.balance = 50;
    const res = await post("/clip-detect", CLIP_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-movies-clip-refused";
    creditState.failMode = "out_of_credits";
    const res = await post("/clip-detect", CLIP_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed clip detection refunds the charge in full", async () => {
    testState.userId = "user-movies-clip-fail";
    providerState.fails = true;
    const res = await post("/clip-detect", CLIP_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("detection_failed");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-movies-clip-fail", amount: 300 });
    expect(creditState.balance).toBe(100_000);
  });
});
