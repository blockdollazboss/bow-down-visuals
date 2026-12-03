/**
 * POST /api/video-titles — the checkout (S1000-R3-E33).
 *
 * Generating video titles spends 50 Visual Bucs, but no test ever
 * called this checkout — only a static registry pin asserted the
 * price. Pinned here against the REAL router with the house
 * money-test pattern (virality-check-checkout.test.ts): a fake
 * credits ledger with the real chargeCredits contract
 * (idempotency-key dedupe, OutOfCreditsError), the real CA-6 replay
 * guard over a fake stored-results rail, and a stubbed OpenAI HTTP
 * call (global fetch is routed: api.openai.com → the stub, everything
 * else → the real fetch that drives this test's own HTTP client):
 *   - success charges 50 exactly once;
 *   - a retry of the same request is NOT charged twice (replay, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed generation refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-ok" as string | null,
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
  getTextModel: () => "gpt-test",
  getOpenAI: () => { throw new Error("not used by this rail"); },
}));

import titlesRouter from "../video-titles";
import { __resetCa6ReplayCache } from "../ca6-replay-guard";

const realFetch = globalThis.fetch;

beforeAll(async () => {
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).startsWith("https://api.openai.com")) {
      providerState.calls++;
      if (providerState.fails) return { ok: false, status: 500, json: async () => ({}) } as Response;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ titles: [
            { title: "I Tried Mixing in the Dark", style: "curiosity-gap", ctrScore: 9 },
            { title: "5 Mix Moves That Save a Song", style: "numbers", ctrScore: 8 },
          ] }) } }],
        }),
      } as Response;
    }
    return realFetch(url, init);
  }) as typeof fetch;
});

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(titlesRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterAll(async () => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  __resetCa6ReplayCache();
  creditState.reset();
  storedState.reset();
  providerState.calls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

const BODY = { topic: "mixing vocals at home", description: "A studio walkthrough" };

async function postTitles(body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/video-titles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /video-titles charges the displayed 50 VB", () => {
  it("charges 50 once and returns the titles + creditsRemaining", async () => {
    testState.userId = "user-titles-ok";
    const res = await postTitles(BODY);
    expect(res.status).toBe(200);
    expect(res.json?.titles).toHaveLength(2);
    expect(res.json?.creditsRemaining).toBe(100_000 - 50);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({ userId: "user-titles-ok", cost: 50, action: "Video Title Generator" });
    expect(creditState.deductions[0]!.key).toMatch(/^video-titles:user-titles-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-titles-retry";
    const first = await postTitles(BODY);
    const second = await postTitles(BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 50);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-titles-broke";
    testState.userCredits = 10;
    const res = await postTitles(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-titles-refused";
    creditState.failMode = "out_of_credits";
    const res = await postTitles(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed generation refunds the charge in full", async () => {
    testState.userId = "user-titles-fail";
    providerState.fails = true;
    const res = await postTitles(BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-titles-fail", amount: 50 });
    expect(creditState.balance).toBe(100_000);
  });
});
