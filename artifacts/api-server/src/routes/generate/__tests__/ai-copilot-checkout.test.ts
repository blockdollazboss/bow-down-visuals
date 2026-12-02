/**
 * POST /api/ai-copilot/analyze — the checkout + the unified wording
 * (S1000-R2-E14).
 *
 * The same out_of_credits refusal on this endpoint was worded two
 * ways: the balance gate said "Not enough Visual Bucs. Buy more
 * Visual Bucs to keep creating." while a charge that refused
 * mid-flight said only "Not enough Visual Bucs." — the exact
 * round-1 E11 shape, on a file round 1 did not list. Both now carry
 * the longer, more helpful wording. Pinned here against the REAL
 * router with the house money-test pattern
 * (subtitle-styler-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, a stubbed OpenAI
 * HTTP call (global fetch routes localhost to the real server and
 * api.openai.com to canned suggestions — no network, no provider
 * spend), and a stubbed getOpenAI (called pre-charge only to prove
 * the client is configured):
 *   - success charges 50 exactly once and returns suggestions;
 *   - a retry of the same timeline is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → 402 with the LONGER wording, no charge,
 *     no provider call;
 *   - a charge that refuses mid-flight → 402 with the SAME longer
 *     wording (R2-E14), no charge, no provider call;
 *   - a failed analysis refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const FULLER_402 = "Not enough Visual Bucs. Buy more Visual Bucs to keep creating.";

const testState = vi.hoisted(() => ({
  userId: "user-copilot-ok" as string | null,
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
  getOpenAI: () => ({}),
}));

const SUGGESTIONS_CONTENT = JSON.stringify({
  suggestions: [
    {
      title: "Add a crossfade between the intro and verse",
      reason: "The cut lands on the downbeat and jars the viewer.",
      severity: "fix",
      action: { kind: "set-transition", sceneIndex: 0, transition: "Crossfade" },
      atSec: 4.5,
    },
  ],
});

/* Route calls api.openai.com via global fetch; the test's own HTTP
   calls go to the local server. Route localhost through to the real
   fetch, api.openai.com to the canned suggestions. */
const realFetch = globalThis.fetch.bind(globalThis);

import aiCopilotRouter from "../ai-copilot";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  process.env["OPENAI_API_KEY"] = "test-key";
  vi.stubGlobal("fetch", async (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(u, init);
    if (u.includes("api.openai.com")) {
      providerState.calls++;
      if (providerState.fails) return { ok: false, status: 500, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: SUGGESTIONS_CONTENT } }] }),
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
  app.use(aiCopilotRouter);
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
  scenes: [
    { id: "s1", sceneNumber: 0, section: "intro", durationSec: 5, hasClip: true, mood: "moody" },
    { id: "s2", sceneNumber: 1, section: "verse", durationSec: 12, hasClip: true, transition: "Cut" },
  ],
  totalDurationSec: 30,
  songTitle: "Midnight Miles",
  artistName: "Maya Rue",
  genre: "R&B",
  hasCaptions: false,
};

async function postAnalyze(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /analyze charges 50 VB and refuses with one wording (R2-E14)", () => {
  it("charges 50 once and returns suggestions", async () => {
    testState.userId = "user-copilot-ok";
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.suggestions).toHaveLength(1);
    expect(res.json?.suggestions[0].title).toBe("Add a crossfade between the intro and verse");
    expect(res.json?.creditsCharged).toBe(50);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-copilot-ok",
      cost: 50,
      action: "AI Copilot analysis",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^ai-copilot:user-copilot-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same timeline is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-copilot-retry";
    const first = await postAnalyze(ANALYZE_BODY);
    const second = await postAnalyze(ANALYZE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 50);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402 with the LONGER wording, no charge, no provider call", async () => {
    testState.userId = "user-copilot-broke";
    testState.userCredits = 10;
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe(FULLER_402);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402 with the SAME longer wording (R2-E14)", async () => {
    testState.userId = "user-copilot-refused";
    creditState.failMode = "out_of_credits";
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe(FULLER_402);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed analysis refunds the charge in full", async () => {
    testState.userId = "user-copilot-fail";
    providerState.fails = true;
    const res = await postAnalyze(ANALYZE_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("analysis_failed");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-copilot-fail", amount: 50 });
    expect(creditState.balance).toBe(100_000);
  });
});
