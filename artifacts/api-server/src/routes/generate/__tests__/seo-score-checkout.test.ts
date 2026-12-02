/**
 * POST /api/seo-score — the checkout (S1000-R2-E05).
 *
 * Scoring a page for SEO spends 75 Visual Bucs, but no test ever
 * called this checkout — only frontend bench tests mentioned the
 * path. Pinned here against the REAL router with the house money-test
 * pattern (subtitle-styler-checkout.test.ts): a fake credits ledger
 * with the real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, and a stubbed
 * OpenAI HTTP call (global fetch routes localhost to the real server
 * and api.openai.com to a canned scorecard — no network, no provider
 * spend):
 *   - success charges 75 exactly once and returns the score +
 *     creditsRemaining;
 *   - a retry of the same package is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → standard 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed scoring refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-seo-ok" as string | null,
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

const SEO_CONTENT = JSON.stringify({
  dimensions: { titleStrength: 72, keywordCoverage: 64, descriptionQuality: 80, tagRelevance: 55, packagingComplete: 40 },
  issues: [{ severity: "high", message: "Title buries the keyword.", fix: "Front-load the main keyword." }],
  optimizedTitle: "How to Mix Vocals That Cut Through Any Beat",
  optimizedDescriptionFirst150: "Learn how to mix vocals that cut through any beat with five moves you can use tonight.",
});

/* Route calls api.openai.com via global fetch; the test's own HTTP
   calls go to the local server. Route localhost through to the real
   fetch, api.openai.com to the canned scorecard. */
const realFetch = globalThis.fetch.bind(globalThis);

import seoScoreRouter from "../seo-score";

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
        json: async () => ({ choices: [{ message: { content: SEO_CONTENT } }] }),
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
  app.use(seoScoreRouter);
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

const SCORE_BODY = {
  title: "How to Mix Vocals That Cut Through Any Beat",
  description: "In this video I break down five vocal mixing moves — EQ, compression, saturation, delay throws, and automation — so your vocals sit on top of any beat.",
  tags: ["vocal mixing", "mixing tutorial", "music production"],
  niche: "music production",
  hasChapters: true,
  hasCaptions: false,
};

async function postScore(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/seo-score`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /seo-score charges the displayed 75 VB", () => {
  it("charges 75 once and returns the score + creditsRemaining", async () => {
    testState.userId = "user-seo-ok";
    const res = await postScore(SCORE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.result?.overallScore).toBe(62);
    expect(res.json?.result?.optimizedTitle).toBe("How to Mix Vocals That Cut Through Any Beat");
    expect(res.json?.creditsUsed).toBe(75);
    expect(res.json?.creditsRemaining).toBe(100_000 - 75);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-seo-ok",
      cost: 75,
      action: "Video SEO Score",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^seo-score:user-seo-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same package is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-seo-retry";
    const first = await postScore(SCORE_BODY);
    const second = await postScore(SCORE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 75);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-seo-broke";
    testState.userCredits = 50;
    const res = await postScore(SCORE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe("Not enough Visual Bucs. Buy more Visual Bucs to keep creating.");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-seo-refused";
    creditState.failMode = "out_of_credits";
    const res = await postScore(SCORE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed scoring refunds the charge in full", async () => {
    testState.userId = "user-seo-fail";
    providerState.fails = true;
    const res = await postScore(SCORE_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("SEO score failed.");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-seo-fail", amount: 75 });
    expect(creditState.balance).toBe(100_000);
  });
});
