/**
 * R5-E04 — /api/analyze-sections: a charge's idempotency key must not
 * survive its own failure refund.
 *
 * The defect (Stack 1000 Round 5 census, Family E): the charge lands
 * under a stable (user, lyrics-intent) key; the provider-failure path
 * refunded with plain refundCredits and never voided the key, so a
 * retry of the same lyrics re-entered the charge, was suppressed as
 * a replay by lib/credits, and the paid model ran for net 0 VB.
 *
 * The fix follows the in-tree void pattern (avatar-presenter /
 * mastering / theme-packs): once the failure refund lands, call
 * voidChargeIdempotencyKey on the charge key so the retry charges
 * fresh. Pinned here over real HTTP against the real router, with the
 * credits rail faked at its module seam — the fake models the real
 * chargeCredits contract exactly (a second charge under a landed key
 * is suppressed and deducts nothing; voiding frees the key):
 *   1. charge → provider failure → refund → retry CHARGES AGAIN and
 *      delivers (2 deductions, balance ends exactly one price down);
 *   2. replay-safe: a successful request retried with no intervening
 *      failure charges ONCE (the key still suppresses the replay);
 *   3. insufficient-funds retry after a refunded failure answers a
 *      clean 402 — no provider call, no partial charge.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-analyze-retry-charge";

const h = vi.hoisted(() => ({
  balance: 0,
  userCredits: 0,
  deductions: [] as Array<{ userId: string; cost: number; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number }>,
  voided: [] as string[],
  chargedKeys: new Set<string>(),
  chatCalls: 0,
  chatFails: false,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = h.userCredits;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  freeAiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          h.chatCalls++;
          if (h.chatFails) throw new Error("chat provider boom");
          return {
            choices: [
              { message: { content: JSON.stringify({ hasTimestamps: false, sections: [] }) } },
            ],
          };
        },
      },
    },
  }),
  getTextModel: () => "test-model",
}));

vi.mock("../../lib/credits", () => {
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
    /* Mirrors the real helper: client key wins (scoped), otherwise a
       deterministic hash of (scope, user, intent JSON). */
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const hash = createHash("sha256")
        .update(typeof intent === "string" ? intent : (JSON.stringify(intent) ?? ""))
        .digest("hex")
        .slice(0, 32);
      return `${scope}:${userId}:${hash}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      _record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      const key = opts?.idempotencyKey ?? null;
      if (key && h.chargedKeys.has(key)) return h.balance; // suppressed replay
      if (h.balance < cost) throw new OutOfCreditsError();
      h.balance -= cost;
      if (key) h.chargedKeys.add(key);
      h.deductions.push({ userId, cost, key });
      return h.balance;
    },
    refundCredits: async (userId: string, amount: number) => {
      h.balance += amount;
      h.refunds.push({ userId, amount });
    },
    /* Mirrors the real contract: null the key so the next charge
       under it deducts again; never throws. */
    voidChargeIdempotencyKey: async (key: string) => {
      h.voided.push(key);
      return h.chargedKeys.delete(key);
    },
  };
});

import analyzeSectionsRouter from "../analyze-sections";

let server: ReturnType<typeof express.application.listen>;
let base = "";

async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", analyzeSectionsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.balance = 1_000;
  h.userCredits = 100_000;
  h.deductions = [];
  h.refunds = [];
  h.voided = [];
  h.chargedKeys = new Set();
  h.chatCalls = 0;
  h.chatFails = false;
});

const LYRICS = { lyrics: "verse one lyrics that will fail then succeed" };

describe("R5-E04 — analyze-sections retry after a refunded failure", () => {
  it("charge → failure → refund → retry CHARGES AGAIN and delivers", async () => {
    h.chatFails = true;
    const first = await post("/analyze-sections", LYRICS);
    expect(first.status).toBe(500);
    expect(first.json?.error).toBe("Analysis failed");
    expect(h.deductions).toHaveLength(1);
    expect(h.refunds).toEqual([{ userId: USER, amount: 100 }]);
    expect(h.balance).toBe(1_000); // refunded in full
    /* The refund voided the charge key — the exact key the charge used. */
    expect(h.voided).toEqual([h.deductions[0]!.key]);
    expect(h.chargedKeys.has(h.deductions[0]!.key!)).toBe(false);

    h.chatFails = false;
    const retry = await post("/analyze-sections", LYRICS);
    expect(retry.status).toBe(200);
    expect(retry.json?.sections).toEqual([]);
    /* The retry was NOT suppressed: a second, real deduction. */
    expect(h.deductions).toHaveLength(2);
    expect(h.deductions[1]!.key).toBe(h.deductions[0]!.key);
    expect(h.balance).toBe(900); // net exactly one price for the delivered analysis
    expect(h.chatCalls).toBe(2);
  });

  it("replay-safe: a successful request retried with no failure charges once", async () => {
    const first = await post("/analyze-sections", LYRICS);
    const second = await post("/analyze-sections", LYRICS);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(h.deductions).toHaveLength(1);
    expect(h.refunds).toHaveLength(0);
    expect(h.voided).toHaveLength(0);
    expect(h.balance).toBe(900);
  });

  it("insufficient-funds retry after a refunded failure answers a clean 402", async () => {
    h.chatFails = true;
    const first = await post("/analyze-sections", LYRICS);
    expect(first.status).toBe(500);
    expect(h.balance).toBe(1_000);

    /* The member spent the refund elsewhere; the retry can't pay. */
    h.balance = 50;
    h.userCredits = 50;
    h.chatFails = false;
    const retry = await post("/analyze-sections", LYRICS);
    expect(retry.status).toBe(402);
    expect(retry.json?.error).toBe("out_of_credits");
    expect(retry.json?.required).toBe(100);
    expect(h.deductions).toHaveLength(1); // no partial second charge
    expect(h.chatCalls).toBe(1); // no provider call on the 402
    expect(h.balance).toBe(50);
  });
});
