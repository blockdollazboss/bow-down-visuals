/**
 * D-05 (Stack 50 Wave 3) — Express Pay PaymentIntent idempotency.
 *
 * POST /payments/express created a Stripe PaymentIntent with NO
 * idempotency key — the only unguarded Stripe create in the tree —
 * while the FE minted a new intent on every mount and fulfillment is
 * exactly-once per intent, so two paid intents meant two charges.
 * Pins for the fix:
 *  - a client attempt id keys the create as
 *    `express:<userId>:<pack>:<attemptId>`, and a retry with the same
 *    attempt id returns the SAME intent;
 *  - a new attempt id mints a new intent under a new key;
 *  - without an attempt id, the server sequence key (completed-
 *    purchase count, the stripe-payments/embedded shape) dedupes a
 *    retry and advances once the purchase completes.
 *
 * The fake Stripe honors idempotency keys exactly like Stripe does:
 * a create replayed under a landed key returns the original intent.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => {
  process.env["STRIPE_PRICE_10_CREDITS"] = "price_10_test";
  return {
    createCalls: [] as Array<{ params: any; opts: any }>,
    intentsByKey: new Map<string, any>(),
    intentSeq: 0,
    completedCount: 0,
  };
});

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    req.userCredits = 100_000;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../lib/stripe-client", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    createGuardedStripeClient: () => ({
      prices: {
        retrieve: async () => ({ unit_amount: 1000, currency: "usd" }),
      },
      paymentIntents: {
        create: async (params: any, opts: any) => {
          h.createCalls.push({ params, opts });
          const key = opts?.idempotencyKey as string | undefined;
          if (key && h.intentsByKey.has(key)) return h.intentsByKey.get(key);
          h.intentSeq += 1;
          const intent = {
            id: `pi_${h.intentSeq}`,
            client_secret: `pi_${h.intentSeq}_secret`,
            status: "requires_payment_method",
          };
          if (key) h.intentsByKey.set(key, intent);
          return intent;
        },
        retrieve: async () => {
          throw new Error("not used in this suite");
        },
      },
    }),
  };
});

vi.mock("../../lib/payment-record", () => ({
  fulfillCreditPurchase: vi.fn(async () => ({ outcome: "granted", newCredits: 0 })),
  getStripePaymentStatus: vi.fn(async () => null),
  countCompletedCreditPurchases: vi.fn(async () => h.completedCount),
}));

import expressPayRouter from "../express-pay";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(expressPayRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  h.createCalls = [];
  h.intentsByKey = new Map();
  h.intentSeq = 0;
  h.completedCount = 0;
  vi.clearAllMocks();
});

async function postExpress(body: unknown) {
  const r = await realFetch(`${baseUrl}/payments/express`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

describe("D-05 — express PaymentIntent creation is idempotency-keyed", () => {
  it("passes the per-attempt key express:<user>:<pack>:<attemptId> to Stripe", async () => {
    const r = await postExpress({ pack: "10", attemptId: "attempt-123456" });
    expect(r.status).toBe(200);
    expect(r.json.success).toBe(true);
    expect(r.json.paymentIntentId).toBe("pi_1");
    expect(h.createCalls).toHaveLength(1);
    expect(h.createCalls[0]!.opts).toEqual({
      idempotencyKey: "express:user-1:10:attempt-123456",
    });
    /* Amount still resolved server-side from the Stripe Price. */
    expect(h.createCalls[0]!.params.amount).toBe(1000);
  });

  it("a retry of the same attempt (remount) reuses the SAME intent — no second live intent", async () => {
    const first = await postExpress({ pack: "10", attemptId: "attempt-123456" });
    const retry = await postExpress({ pack: "10", attemptId: "attempt-123456" });
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.json.paymentIntentId).toBe(first.json.paymentIntentId);
    expect(retry.json.clientSecret).toBe(first.json.clientSecret);
    expect(h.createCalls).toHaveLength(2);
    expect(h.createCalls[1]!.opts.idempotencyKey).toBe(
      h.createCalls[0]!.opts.idempotencyKey,
    );
    expect(h.intentSeq).toBe(1); // Stripe minted exactly one intent
  });

  it("a new attempt id is a new purchase: fresh key, fresh intent", async () => {
    const first = await postExpress({ pack: "10", attemptId: "attempt-123456" });
    const second = await postExpress({ pack: "10", attemptId: "attempt-789012" });
    expect(second.json.paymentIntentId).not.toBe(first.json.paymentIntentId);
    expect(h.createCalls[1]!.opts.idempotencyKey).toBe(
      "express:user-1:10:attempt-789012",
    );
    expect(h.intentSeq).toBe(2);
  });

  it("without an attempt id, the sequence key dedupes a retry and advances after completion", async () => {
    const first = await postExpress({ pack: "10" });
    const retry = await postExpress({ pack: "10" });
    expect(first.status).toBe(200);
    expect(retry.json.paymentIntentId).toBe(first.json.paymentIntentId);
    expect(h.createCalls[0]!.opts.idempotencyKey).toMatch(/^checkout:express-pay:user-1:/);
    expect(h.createCalls[1]!.opts.idempotencyKey).toBe(
      h.createCalls[0]!.opts.idempotencyKey,
    );
    expect(h.intentSeq).toBe(1);

    /* The purchase completed (grant recorded) — the count advances,
       so the next buy gets a fresh key and a fresh intent. */
    h.completedCount = 1;
    const next = await postExpress({ pack: "10" });
    expect(next.json.paymentIntentId).not.toBe(first.json.paymentIntentId);
    expect(h.createCalls[2]!.opts.idempotencyKey).not.toBe(
      h.createCalls[0]!.opts.idempotencyKey,
    );
    expect(h.intentSeq).toBe(2);
  });
});
