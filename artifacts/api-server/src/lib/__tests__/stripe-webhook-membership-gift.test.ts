/**
 * stripe-webhook-membership-gift.test.ts — W2-29b (STACK 50 WAVE 2).
 *
 * The membership-gift VERIFY door promises a buyer whose grant failed
 * after payment: "It will land via our payment webhook" (pinned on
 * the route side in routes/__tests__/membership-gifts.test.ts). That
 * promise is only true if THIS door behaves: the webhook's
 * metadata.kind === "membership_gift" branch (lib/stripe-webhook.ts)
 * fulfills via fulfillGiftMembership and — critically — answers 500
 * when fulfillment throws, so Stripe RETRIES instead of treating the
 * paid gift as delivered. A 200 on failure would strand a paid gift
 * forever: money taken, no membership, no retry.
 *
 * This suite drives the REAL webhook handler with a fabricated
 * (signature-bypassed via the mocked client) gift event and pins:
 *   - fulfillment failure → 500 (Stripe retries), never a 200;
 *   - fulfillment success → 200 with the duplicate flag passed
 *     through, and the fulfill call carries the session's metadata
 *     verbatim (sender / recipient / profile / tier / months);
 *   - an unpaid gift session fulfills nothing and answers 200;
 *   - a gift session with invalid metadata fulfills nothing and
 *     answers a warned 200 (terminal — retrying can't fix metadata).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const SENDER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RECIPIENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RECIPIENT_PROFILE_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "cs_gift_webhook_1";

const h = vi.hoisted(() => {
  process.env["STRIPE_SECRET_KEY"] = "sk_test_fake";
  process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_fake";
  return {
    event: null as any,
    giftCalls: [] as Array<Record<string, any>>,
    giftError: null as Error | null,
    duplicate: false,
  };
});

vi.mock("../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../supabase-admin", () => ({
  getSupabaseAdmin: vi.fn(() => ({})),
  addCreditsAtomic: vi.fn(async () => 0),
}));

vi.mock("../stripe-client", () => ({
  createGuardedStripeClient: vi.fn(() => ({
    webhooks: { constructEvent: () => h.event },
  })),
  buildCheckoutSessionIdempotencyKey: vi.fn(() => "gift-key"),
  buildPaymentIntentIdempotencyKey: vi.fn(() => "pi-key"),
}));

vi.mock("../../routes/referrals", () => ({
  awardReferralPayout: vi.fn(async () => false),
}));

/* The gift branch dynamically imports lib/membership-gifts — the
   double records every fulfill attempt and can be told to throw,
   which is the exact failure the 500-for-retry pin exists for. */
vi.mock("../membership-gifts", () => ({
  isGiftTier: (v: unknown) => v === "pro" || v === "elite",
  fulfillGiftMembership: async (input: Record<string, any>) => {
    h.giftCalls.push(input);
    if (h.giftError) throw h.giftError;
    return { gift: { id: "gift-1" }, duplicate: h.duplicate };
  },
}));

import { stripeWebhookHandler } from "../stripe-webhook";

function giftEvent(paymentStatus: string, metadataOverrides: Record<string, unknown> = {}) {
  return {
    id: "evt_gift_webhook_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: SESSION_ID,
        payment_status: paymentStatus,
        amount_total: 1200,
        currency: "usd",
        payment_intent: "pi_gift_webhook_1",
        metadata: {
          kind: "membership_gift",
          sender_user_id: SENDER_ID,
          recipient_user_id: RECIPIENT_ID,
          recipient_profile_id: RECIPIENT_PROFILE_ID,
          tier: "pro",
          months: "1",
          amount_cents: "1200",
          ...metadataOverrides,
        },
      },
    },
  };
}

async function deliver(event: unknown) {
  h.event = event;
  const res: any = { statusCode: 0, body: null as any };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: unknown) => {
    res.body = body;
    return res;
  };
  const req: any = {
    headers: { "stripe-signature": "sig_test" },
    body: Buffer.from("payload"),
  };
  await stripeWebhookHandler(req, res);
  return res;
}

beforeEach(() => {
  h.event = null;
  h.giftCalls = [];
  h.giftError = null;
  h.duplicate = false;
});

describe("stripe webhook — membership gift fulfillment (W2-29b)", () => {
  it("fulfillment failure answers 500 so Stripe retries — never a silent 200", async () => {
    h.giftError = new Error("gift claim insert exploded");
    const res = await deliver(giftEvent("paid"));
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ error: "Membership gift fulfillment failed, retry later" });
    expect(h.giftCalls).toHaveLength(1);
  });

  it("fulfillment success answers 200 and the fulfill call carries the session metadata verbatim", async () => {
    const res = await deliver(giftEvent("paid"));
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ received: true, kind: "membership_gift", duplicate: false });
    expect(h.giftCalls).toEqual([
      {
        sessionId: SESSION_ID,
        paymentIntentId: "pi_gift_webhook_1",
        amountCents: 1200,
        currency: "usd",
        senderUserId: SENDER_ID,
        recipientUserId: RECIPIENT_ID,
        recipientProfileId: RECIPIENT_PROFILE_ID,
        tier: "pro",
        months: 1,
      },
    ]);
  });

  it("a replayed delivery that already granted answers 200 duplicate:true (retry-safe claim)", async () => {
    h.duplicate = true;
    const res = await deliver(giftEvent("paid"));
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ received: true, kind: "membership_gift", duplicate: true });
    expect(h.giftCalls).toHaveLength(1);
  });

  it("an unpaid gift session fulfills nothing and answers a warned 200", async () => {
    const res = await deliver(giftEvent("unpaid"));
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ received: true, kind: "membership_gift", warning: "session not paid" });
    expect(h.giftCalls).toHaveLength(0);
  });

  it("a gift session with invalid metadata fulfills nothing and answers a warned 200", async () => {
    const res = await deliver(giftEvent("paid", { tier: "platinum" }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ received: true, kind: "membership_gift", warning: "Invalid gift metadata" });
    expect(h.giftCalls).toHaveLength(0);
  });
});
