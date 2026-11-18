/**
 * stripe-webhook-studio-gear.test.ts — W2-35 neighbor pin: the Stripe
 * webhook's studio-gear branch settles a paid embedded gear session
 * through verify's own core (settleStudioGearSession, mocked here at
 * the route seam — the settle itself is proven against pg-mem in
 * routes/__tests__/studio-gear-checkout.test.ts).
 *
 * Pins: a paid checkout.session.completed with metadata kind
 * "studio_gear_order" runs the settle and answers 200 with the kind;
 * an unpaid session never settles; a 500-shaped settle 500s so
 * Stripe retries; a thrown settle 500s; a business rejection
 * (non-200, non-500) is warned and acked 200 — and none of these fall
 * through to the credit-grant tail.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  event: null as unknown,
  settleResult: { found: true, duplicate: false, httpStatus: 200, orderId: "order_1", status: "in_production" } as any,
  settleError: null as Error | null,
}));

vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = { constructEvent: () => h.event };
  },
}));

vi.mock("../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../supabase-admin", () => ({
  getSupabaseAdmin: vi.fn(() => ({})),
  addCreditsAtomic: vi.fn(),
}));

vi.mock("../../routes/referrals", () => ({
  awardReferralPayout: vi.fn(async () => ({ awarded: false })),
}));

vi.mock("../../routes/studio-gear", () => ({
  settleStudioGearSession: vi.fn(async () => {
    if (h.settleError) throw h.settleError;
    return h.settleResult;
  }),
}));

import { stripeWebhookHandler } from "../stripe-webhook";
import { settleStudioGearSession } from "../../routes/studio-gear";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "cs_test_gear_1";

function gearEvent(paymentStatus = "paid") {
  return {
    type: "checkout.session.completed",
    data: {
      object: {
        id: SESSION_ID,
        payment_status: paymentStatus,
        payment_intent: "pi_gear_1",
        amount_total: 7900,
        currency: "usd",
        metadata: {
          kind: "studio_gear_order",
          studio_gear_order_id: ORDER_ID,
          user_id: USER_ID,
          amount_cents: "7900",
        },
      },
    },
  };
}

function makeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

async function deliver(event: unknown) {
  h.event = event;
  const res = makeRes();
  await stripeWebhookHandler(
    { headers: { "stripe-signature": "sig_test" }, body: Buffer.from("{}") } as never,
    res as never,
  );
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env["STRIPE_SECRET_KEY"] = "sk_test_fake";
  process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_fake";
  h.settleResult = { found: true, duplicate: false, httpStatus: 200, orderId: ORDER_ID, status: "in_production" };
  h.settleError = null;
  vi.mocked(settleStudioGearSession).mockImplementation(async () => {
    if (h.settleError) throw h.settleError;
    return h.settleResult;
  });
});

describe("stripe webhook — studio gear branch", () => {
  it("paid session: settles through verify's core and acks 200 with the kind", async () => {
    const res = await deliver(gearEvent());
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ received: true, kind: "studio_gear_order", duplicate: false });
    expect(settleStudioGearSession).toHaveBeenCalledTimes(1);
    expect(vi.mocked(settleStudioGearSession).mock.calls[0]![0]).toMatchObject({ id: SESSION_ID });
  });

  it("duplicate delivery: the settle's duplicate flag rides the ack", async () => {
    h.settleResult = { found: true, duplicate: true, httpStatus: 200, orderId: ORDER_ID, status: "in_production" };
    const res = await deliver(gearEvent());
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ received: true, kind: "studio_gear_order", duplicate: true });
  });

  it("unpaid session: never settles, acks 200 with a warning", async () => {
    const res = await deliver(gearEvent("unpaid"));
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ received: true, kind: "studio_gear_order", warning: "session not paid" });
    expect(settleStudioGearSession).not.toHaveBeenCalled();
  });

  it("500-shaped settle: 500 so Stripe retries", async () => {
    h.settleResult = { found: true, httpStatus: 500, orderId: ORDER_ID };
    const res = await deliver(gearEvent());
    expect(res.statusCode).toBe(500);
  });

  it("thrown settle: 500 so Stripe retries, never a fall-through to the credit tail", async () => {
    h.settleError = new Error("db down (fake)");
    const res = await deliver(gearEvent());
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Studio gear settle failed, retry later" });
  });

  it("business rejection (amount mismatch 400): warned, acked 200, no retry loop", async () => {
    h.settleResult = { found: true, httpStatus: 400, orderId: ORDER_ID, error: "The paid amount doesn't match this order." };
    const res = await deliver(gearEvent());
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ received: true, kind: "studio_gear_order" });
  });
});
