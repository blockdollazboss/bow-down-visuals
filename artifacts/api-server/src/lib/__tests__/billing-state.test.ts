/**
 * billing-state.test.ts — stack50 wave 3 D-13.
 *
 * buildBillingState (lib/billing-state.ts) is the ONE derivation behind
 * Settings → Billing, cancel, and reactivation. The route suite
 * (creator-tiers-billing.test.ts) already covers free / active /
 * canceling / canceled end-to-end, but the three states that describe
 * failed payment and abandoned checkout — past_due, trialing,
 * incomplete — had NO proof anywhere. This unit suite pins all seven
 * statuses directly against the derivation, including the edges:
 *  - past_due KEEPS the row's paid tier on record (plan/price follow
 *    the row; access gliding is resolveCreatorTier's job, not this
 *    derivation's), and a cancel date on a past_due row does NOT make
 *    it "canceling" (canceling requires a LIVE status);
 *  - canceled endsAt falls back to currentPeriodEnd when no cancel
 *    date was stored;
 *  - any unrecognized Stripe status lands in "incomplete", the
 *    catch-all for checkout-started-but-never-paid.
 */
import { describe, it, expect } from "vitest";
import {
  buildBillingState,
  type SubscriptionBillingRow,
} from "../billing-state";

const CPE = new Date("2027-02-01T00:00:00.000Z");
const CPE_ISO = "2027-02-01T00:00:00.000Z";
const END = new Date("2027-02-01T00:00:00.000Z");
const END_ISO = "2027-02-01T00:00:00.000Z";

function row(overrides: Partial<SubscriptionBillingRow> = {}): SubscriptionBillingRow {
  return {
    tier: "pro",
    status: "active",
    currentPeriodEnd: CPE,
    cancelAtPeriodEnd: null,
    stripeSubscriptionId: "sub_123",
    stripeCustomerId: "cus_123",
    ...overrides,
  };
}

describe("buildBillingState — free", () => {
  it("no row at all → free, no Stripe anything, plan follows the effective tier", () => {
    const s = buildBillingState(null, "free");
    expect(s).toEqual({
      plan: "free",
      planName: "Free",
      priceUsdPerMonth: null,
      status: "free",
      stripeStatus: null,
      currentPeriodEnd: null,
      renewalDate: null,
      endsAt: null,
      hasStripeSubscription: false,
      hasStripeCustomer: false,
      canCancel: false,
      canResume: false,
      canChangePlan: false,
    });
  });

  it("a free-tier row is free even if a subscription id lingers on it", () => {
    const s = buildBillingState(row({ tier: "free", status: "active" }), "free");
    expect(s.status).toBe("free");
    expect(s.plan).toBe("free");
    expect(s.canCancel).toBe(false);
  });

  it("a paid-tier row with NO subscription id is free — checkout never created one", () => {
    const s = buildBillingState(
      row({ stripeSubscriptionId: null, status: "active" }),
      "free",
    );
    expect(s.status).toBe("free");
    expect(s.hasStripeSubscription).toBe(false);
    /* The plan on record still reads Pro — status carries the truth. */
    expect(s.plan).toBe("pro");
    expect(s.canCancel).toBe(false);
  });
});

describe("buildBillingState — active", () => {
  it("renews on currentPeriodEnd; cancel + change-plan offered; plan comes from the row", () => {
    const s = buildBillingState(row({ tier: "elite", status: "active" }), "free");
    expect(s).toEqual({
      plan: "elite",
      planName: "Elite",
      priceUsdPerMonth: 29,
      status: "active",
      stripeStatus: "active",
      currentPeriodEnd: CPE_ISO,
      renewalDate: CPE_ISO,
      endsAt: null,
      hasStripeSubscription: true,
      hasStripeCustomer: true,
      canCancel: true,
      canResume: false,
      canChangePlan: true,
    });
  });
});

describe("buildBillingState — trialing", () => {
  it("a paid trial reads trialing and renews on currentPeriodEnd", () => {
    const s = buildBillingState(row({ status: "trialing" }), "free");
    expect(s.status).toBe("trialing");
    expect(s.stripeStatus).toBe("trialing");
    expect(s.plan).toBe("pro");
    expect(s.planName).toBe("Pro");
    expect(s.priceUsdPerMonth).toBe(12);
    expect(s.renewalDate).toBe(CPE_ISO);
    expect(s.endsAt).toBeNull();
    expect(s.canCancel).toBe(true);
    expect(s.canResume).toBe(false);
    expect(s.canChangePlan).toBe(true);
  });
});

describe("buildBillingState — canceling", () => {
  it("active + a stored cancel date → tier kept until endsAt, resume offered, no renewal", () => {
    const s = buildBillingState(row({ cancelAtPeriodEnd: END }), "free");
    expect(s.status).toBe("canceling");
    expect(s.endsAt).toBe(END_ISO);
    expect(s.renewalDate).toBeNull();
    expect(s.canResume).toBe(true);
    expect(s.canCancel).toBe(false);
    expect(s.canChangePlan).toBe(true);
  });

  it("trialing + a stored cancel date is also canceling (a live status)", () => {
    const s = buildBillingState(
      row({ status: "trialing", cancelAtPeriodEnd: END }),
      "free",
    );
    expect(s.status).toBe("canceling");
    expect(s.endsAt).toBe(END_ISO);
    expect(s.canResume).toBe(true);
  });
});

describe("buildBillingState — past_due", () => {
  it("payment failed: status past_due, the paid tier stays on record, no renewal date promised", () => {
    const s = buildBillingState(row({ status: "past_due" }), "free");
    expect(s.status).toBe("past_due");
    expect(s.stripeStatus).toBe("past_due");
    /* Tier KEPT on record — the subscription still exists and Stripe
       is retrying; gliding access is resolveCreatorTier's call. */
    expect(s.plan).toBe("pro");
    expect(s.planName).toBe("Pro");
    expect(s.priceUsdPerMonth).toBe(12);
    expect(s.currentPeriodEnd).toBe(CPE_ISO);
    expect(s.renewalDate).toBeNull();
    expect(s.endsAt).toBeNull();
    expect(s.canCancel).toBe(false);
    expect(s.canResume).toBe(false);
    expect(s.canChangePlan).toBe(true);
  });

  it("a cancel date on a past_due row does NOT make it canceling — past_due is not a live status", () => {
    const s = buildBillingState(
      row({ status: "past_due", cancelAtPeriodEnd: END }),
      "free",
    );
    expect(s.status).toBe("past_due");
    expect(s.endsAt).toBeNull();
    expect(s.canResume).toBe(false);
  });
});

describe("buildBillingState — canceled", () => {
  it("endsAt comes from the stored cancel date", () => {
    const s = buildBillingState(
      row({ status: "canceled", cancelAtPeriodEnd: END }),
      "free",
    );
    expect(s.status).toBe("canceled");
    expect(s.endsAt).toBe(END_ISO);
    expect(s.renewalDate).toBeNull();
    expect(s.canCancel).toBe(false);
    expect(s.canResume).toBe(false);
    expect(s.canChangePlan).toBe(false);
  });

  it("with no cancel date stored, endsAt falls back to the period end", () => {
    const s = buildBillingState(row({ status: "canceled" }), "free");
    expect(s.status).toBe("canceled");
    expect(s.endsAt).toBe(CPE_ISO);
  });
});

describe("buildBillingState — incomplete", () => {
  it("checkout started but never paid → incomplete, nothing actionable", () => {
    const s = buildBillingState(row({ status: "incomplete" }), "free");
    expect(s.status).toBe("incomplete");
    expect(s.stripeStatus).toBe("incomplete");
    expect(s.plan).toBe("pro");
    expect(s.renewalDate).toBeNull();
    expect(s.endsAt).toBeNull();
    expect(s.canCancel).toBe(false);
    expect(s.canResume).toBe(false);
    expect(s.canChangePlan).toBe(false);
  });

  it("any other unrecognized Stripe status (unpaid, incomplete_expired, paused) lands in incomplete too", () => {
    for (const status of ["unpaid", "incomplete_expired", "paused"]) {
      const s = buildBillingState(row({ status }), "free");
      expect(s.status).toBe("incomplete");
      expect(s.stripeStatus).toBe(status);
    }
  });
});
