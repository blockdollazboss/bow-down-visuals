/**
 * POST /api/press-release — the checkout (S1000-R2-E03).
 *
 * Writing a press release spends 100 Visual Bucs, but no test ever
 * called this checkout — only a frontend price pin and label tests
 * touched it. Pinned here against the REAL router with the house
 * money-test pattern (subtitle-styler-checkout.test.ts): a fake
 * credits ledger with the real chargeCredits contract
 * (idempotency-key dedupe, OutOfCreditsError), a fake stored-results
 * rail, and a stubbed OpenAI client (no network, no provider spend):
 *   - success charges 100 exactly once and returns the release +
 *     creditsRemaining;
 *   - a retry of the same request is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → standard 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed generation refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-pr-ok" as string | null,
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
                    headline: "Atlanta Singer Announces Surprise Summer Tour",
                    dateline: "ATLANTA, GA — June 1, 2026",
                    lede: "Atlanta singer Maya Rue will take her new single on the road this summer.",
                    body: [
                      "The tour opens July 10 in Atlanta.",
                      "Tickets go on sale Friday at 10 AM ET.",
                      "The new single arrives on streaming June 20.",
                    ],
                    quote: "I wrote this one for the rooms that raised me.",
                    boilerplate: "Maya Rue is an independent R&B artist from Atlanta.",
                    social: "Surprise! Maya Rue hits the road this summer — tickets Friday 10 AM ET.",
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

import pressReleaseRouter from "../press-release";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(pressReleaseRouter);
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

const RELEASE_BODY = {
  announcementType: "tour",
  topic: "Maya Rue announces a surprise 12-city summer tour behind her new single.",
  artistName: "Maya Rue",
  keyFacts: ["Tour opens July 10 in Atlanta", "Tickets on sale Friday 10 AM ET", "New single out June 20"],
  quote: "I wrote this one for the rooms that raised me.",
  contactInfo: { name: "Press Team", email: "press@example.test" },
  datelineCity: "Atlanta, GA",
};

async function postRelease(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/press-release`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /press-release charges the displayed 100 VB", () => {
  it("charges 100 once and returns the release + creditsRemaining", async () => {
    testState.userId = "user-pr-ok";
    const res = await postRelease(RELEASE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.release?.headline).toBe("Atlanta Singer Announces Surprise Summer Tour");
    expect(res.json?.release?.body).toHaveLength(3);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-pr-ok",
      cost: 100,
      action: "Press Release Generator",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^press-release:user-pr-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-pr-retry";
    const first = await postRelease(RELEASE_BODY);
    const second = await postRelease(RELEASE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-pr-broke";
    testState.userCredits = 50;
    const res = await postRelease(RELEASE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe("Not enough Visual Bucs. Buy more Visual Bucs to keep creating.");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-pr-refused";
    creditState.failMode = "out_of_credits";
    const res = await postRelease(RELEASE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed generation refunds the charge in full", async () => {
    testState.userId = "user-pr-fail";
    providerState.fails = true;
    const res = await postRelease(RELEASE_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("Press release generation failed.");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-pr-fail", amount: 100 });
    expect(creditState.balance).toBe(100_000);
  });
});
