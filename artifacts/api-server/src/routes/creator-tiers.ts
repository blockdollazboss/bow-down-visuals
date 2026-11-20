import { Router, type Request, type Response } from "express";
import { z } from "zod";
import Stripe from "stripe";
import { randomBytes } from "crypto";
import { db, creatorProfilesTable, creatorSubscriptionsTable, creatorSubscriptionReceiptsTable, digitalSalesTable } from "@workspace/db";
import { eq, desc, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/require-auth";
import { resolveCreatorTier } from "../middlewares/require-tier";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { ensureKingsWelcome } from "../lib/kings-welcome";
import { maybeGrantPendingReferralWelcome } from "../lib/referral-welcome";
import { buildCheckoutSessionIdempotencyKey, createGuardedStripeClient, fingerprintStripeRequestParams } from "../lib/stripe-client";
import { getOrCreateStripeCustomerForUser, resolveStoredStripeCustomerId, verifyStoredStripeCustomer } from "../lib/creator-stripe-customer";
import { changeCreatorTierSubscription, previewCreatorTierChange } from "../lib/creator-tier-upgrade";
import {
  buildTierChangeIdempotencyKey,
  buildTierChangePreviewView,
  isChangeableRow,
  type TierChangePreviewView,
} from "../lib/tier-change";
import { buildBillingState, type SubscriptionBillingRow } from "../lib/billing-state";
import { getAiBoostState } from "../lib/ai-boosts";
import { stripeTaxSessionFields } from "../lib/stripe-tax";
import {
  TIER_PLANS,
  TIER_FEE_BPS,
  bpsToPct,
  breakEvenSalesUsd,
  monthlySavingsUsd,
  formatUsd,
  feeSplitForTier,
  TIER_AI_BOOSTS,
  type CreatorTier,
} from "../lib/platform-fees";

/* ── Creator tiers — Worker 12 ─────────────────────────────────────────────
   Subscription tiers for the creator streaming platform (real USD via
   Stripe, TEST mode only). Mounted by the parent in routes/index.ts:

     import creatorTiersRouter from "./creator-tiers";
     router.use(creatorTiersRouter);

   GET  /creator-tiers/plans      tier catalog (public) — the money story
   GET  /creator-tiers/me         caller's tier + fee rate (auth)
   GET  /creator-tiers/billing    Settings → Billing state (auth)
   POST /creator-tiers/cancel     cancel at period end — the FAQ promise (auth)
   POST /creator-tiers/resume     undo a pending cancel before period end (auth)
   POST /creator-tiers/checkout   Stripe subscription checkout (auth)
   POST /creator-tiers/portal     Stripe billing portal — manage/cancel (auth)
   GET  /creator-tiers/earnings   gross/fee/net widgets + payout balance (auth)

   Money is NEVER gated: /earnings and every sale receipt show gross → fee →
   net at every tier. Only pro controls (AI boosts, 4–6★ controls) are
   tier-gated, via requireTier("pro"|"elite"). Custom domains ride the
   Hosting entitlement (the $9/mo Hosting plan, or included with Elite —
   routes/domains.ts), and premium theme packs unlock by ownership
   (1,000 VB each) or live Elite (routes/theme-kit.ts) — Pro alone
   grants neither. */

const router = Router();

function getBaseUrl(req?: Request): string {
  const domain = process.env["REPLIT_DOMAINS"]?.split(",")[0];
  if (domain) return `https://${domain}`;
  const devDomain = process.env["REPLIT_DEV_DOMAIN"];
  if (devDomain) return `https://${devDomain}`;
  if (req) {
    const proto = req.headers["x-forwarded-proto"] ?? "https";
    const host = req.headers["host"];
    if (host) return `${proto}://${host}`;
  }
  return "http://localhost";
}

/** MODE GATE: the shared guard refuses live keys unless STRIPE_LIVE_ENABLED=1. */
function getTestStripe(): Stripe {
  return createGuardedStripeClient();
}

/** The durable subscription state a tier purchase intent carries. */
interface CreatorTierSubscriptionState {
  tier: string;
  status: string;
  currentPeriodEnd: Date | null;
  stripeSubscriptionId: string | null;
}

/**
 * Deterministic Stripe idempotency key for a creator-tier checkout.
 * Same member + tier + price + pre-purchase subscription state ⇒ the
 * same key (a retry reuses the session); once the webhook sync has
 * recorded/advanced the subscription, the state differs ⇒ fresh key.
 */
export function buildCreatorTierCheckoutKey(args: {
  userId: string;
  tier: string;
  priceId: string;
  current: CreatorTierSubscriptionState | null;
  /** The exact session parameters this key guards (the success /
   *  cancel URLs carry the caller's returnTo), folded in as a
   *  fingerprint: the key identifies the request, not just the
   *  subscription state — a parameter change under a reused key is
   *  what Stripe refuses. */
  requestParams?: unknown;
}): string {
  return buildCheckoutSessionIdempotencyKey({
    memberId: args.userId,
    rail: "creator-tier",
    purchaseIntent: {
      tier: args.tier,
      priceId: args.priceId,
      currentSubscription: args.current,
    },
    requestFingerprint:
      args.requestParams === undefined ? undefined : fingerprintStripeRequestParams(args.requestParams),
  });
}

const returnToSchema = z
  .string()
  .max(200)
  .refine((s) => s.startsWith("/") && !s.startsWith("//"), {
    message: "returnTo must be a same-site path",
  })
  .optional();

/**
 * Same-site path check for hand-rolled returnTo reads (the portal):
 * exactly one leading slash, and no backslash anywhere. `//…` is a
 * protocol-relative absolute URL to a browser, and `/\…` is treated
 * the same way by some URL parsers. Mirrors the returnToSchema
 * refinement above, plus the backslash case the census flagged
 * (Stack 400 C-35) — the schema's callers compose the value into
 * site URLs the same way, so both checks stay in step.
 */
export function isSameSitePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\\")
  );
}

/* ── GET /creator-tiers/plans ── public ── */
router.get("/creator-tiers/plans", publicApiLimiter, (_req, res) => {
  res.json({
    plans: TIER_PLANS.map((p) => ({
      tier: p.tier,
      name: p.name,
      tagline: p.tagline,
      priceUsdPerMonth: p.priceUsdPerMonth,
      priceConfigured: p.priceIdEnv ? !!process.env[p.priceIdEnv] : true,
      feeBps: p.feeBps,
      feePct: bpsToPct(p.feeBps),
      aiBoostsPerMonth: p.aiBoostsPerMonth,
      features: p.features,
      // The money math: fee-savings break-even vs Free — null since the
      // 2026-10-23 flat-5% ruling (no tier fee savings exist anymore).
      breakEvenSalesUsd: p.tier === "free" ? null : breakEvenSalesUsd(p.tier),
      savingsAt1kUsd: p.tier === "free" ? 0 : monthlySavingsUsd(p.tier, 1000),
    })),
    // Internal record (not served): prices approved 2026-10-07; the flat
    // 5% platform fee on every tier is the owner ruling of 2026-10-23.
    // The served note below is customer wording only.
    note: "The platform fee is a flat 5% on every tier. Checkout is open in test mode — no real money is charged until launch.",
  });
});

/* ── The caller's full subscription row — the Billing source of truth ── */
async function loadBillingRow(profileId: string): Promise<SubscriptionBillingRow | null> {
  const [r] = await db
    .select({
      tier: creatorSubscriptionsTable.tier,
      status: creatorSubscriptionsTable.status,
      currentPeriodEnd: creatorSubscriptionsTable.currentPeriodEnd,
      cancelAtPeriodEnd: creatorSubscriptionsTable.cancelAtPeriodEnd,
      stripeSubscriptionId: creatorSubscriptionsTable.stripeSubscriptionId,
      stripeCustomerId: creatorSubscriptionsTable.stripeCustomerId,
    })
    .from(creatorSubscriptionsTable)
    .where(eq(creatorSubscriptionsTable.profileId, profileId))
    .limit(1);
  return r ?? null;
}

/* ── GET /creator-tiers/me ── auth ── */
router.get("/creator-tiers/me", requireAuth, async (req, res) => {
  const { tier, profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  let row: SubscriptionBillingRow | null = null;
  try {
    row = profileId ? await loadBillingRow(profileId) : null;
  } catch (err) {
    /* A failed billing-row read must not hang or 500 the tier read the
       sidebar badge depends on — /me degrades to the resolved tier
       (resolveCreatorTier already read the same row family) and the
       billing card reports its own load failure separately. */
    logger.warn({ err, userId: req.userId }, "creator-tiers/me: billing row read failed, answering from resolved tier");
  }
  const billing = buildBillingState(row, tier);
  /* The caller's AI-boost standing for the current month (stack300:
     the sold allowance is real now — lib/ai-boosts.ts). Fail-soft like
     the billing row above: a ledger read failure omits the counts
     (null) rather than inventing them or breaking the tier read the
     sidebar badge depends on. */
  let aiBoostsUsedThisMonth: number | null = null;
  let aiBoostsRemaining: number | null = null;
  try {
    const boosts = await getAiBoostState(req.userId!, tier);
    aiBoostsUsedThisMonth = boosts.used;
    aiBoostsRemaining = boosts.remaining;
  } catch (err) {
    logger.warn({ err, userId: req.userId }, "creator-tiers/me: boosts ledger read failed, omitting boost counts");
  }
  res.json({
    tier,
    status: row?.status ?? "active",
    feeBps: TIER_FEE_BPS[tier],
    feePct: bpsToPct(TIER_FEE_BPS[tier]),
    aiBoostsPerMonth: TIER_AI_BOOSTS[tier],
    aiBoostsUsedThisMonth,
    aiBoostsRemaining,
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? null,
    billingStatus: billing.status,
    profileId,
  });
});

/* ── GET /creator-tiers/history ── auth ──
   Visible subscription receipt/history rows (payfix upgrade-path):
   subscribed / tier_changed / renewed / payment_failed / canceled,
   written exactly once per Stripe lifecycle event by the webhook sync. */
router.get("/creator-tiers/history", requireAuth, async (req, res) => {
  const { profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  if (!profileId) {
    res.json({ receipts: [] });
    return;
  }
  const rows = await db
    .select()
    .from(creatorSubscriptionReceiptsTable)
    .where(eq(creatorSubscriptionReceiptsTable.profileId, profileId))
    .orderBy(desc(creatorSubscriptionReceiptsTable.createdAt))
    .limit(50);
  res.json({
    receipts: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      tier: r.tier,
      status: r.status,
      amountCents: r.amountCents,
      amount: r.amountCents != null ? formatUsd(r.amountCents) : null,
      currency: r.currency,
      createdAt: r.createdAt,
    })),
  });
});

/* ── GET /creator-tiers/billing ── auth: Settings → Billing ──
   Reads the SAME creator_subscriptions row the webhook sync maintains
   and the tier gate reads — one source, no drift. Free users (no row,
   or a row with no Stripe subscription) get an honest free state. */
router.get("/creator-tiers/billing", requireAuth, async (req, res) => {
  const { tier, profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  let row: SubscriptionBillingRow | null;
  try {
    row = profileId ? await loadBillingRow(profileId) : null;
  } catch (err) {
    /* Clean JSON 500, never an unhandled throw: the Settings card can
       only show "Couldn't load your billing" honestly if the failure
       arrives as an answer (Gate Pass 1, Oct 28: the card failed and
       its own retry failed the same way). */
    logger.error({ err, userId: req.userId }, "creator-tiers/billing: subscription row read failed");
    res.status(500).json({ error: "Couldn't load your billing. Try again." });
    return;
  }
  res.json({ billing: buildBillingState(row, tier), profileId });
});

/* ── POST /creator-tiers/cancel ── auth: cancel at period end ──
   The FAQ promise, implemented literally: Stripe
   cancel_at_period_end = true keeps the paid tier until the end of the
   current billing period; only then does the subscription end and the
   webhook sync glide the tier back to Free. The local row is updated
   in the same request so Settings shows "canceling" immediately; the
   later customer.subscription.updated webhook writes the same values.
   An API cancel (not just a portal redirect) is the primary control
   because the promise must be testable and visible IN the site, and
   the site never sends the customer away to manage their plan. The
   Stripe Customer Portal session below stays available as a secondary
   "manage payment method" door for paid subscribers. */
router.post("/creator-tiers/cancel", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const { tier, profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  if (!profileId) {
    res.status(404).json({ error: "No creator profile yet — nothing to cancel." });
    return;
  }
  const row = await loadBillingRow(profileId);
  if (!row?.stripeSubscriptionId) {
    res.status(404).json({ error: "No paid subscription to cancel. You're on Free." });
    return;
  }
  const before = buildBillingState(row, tier);
  if (before.status === "canceling") {
    res.status(409).json({ error: "This subscription is already set to cancel at the end of the billing period.", billing: before });
    return;
  }
  if (before.status !== "active" && before.status !== "trialing") {
    res.status(409).json({ error: `A ${before.status} subscription can't be canceled.`, billing: before });
    return;
  }
  let stripe: Stripe;
  try {
    stripe = getTestStripe();
  } catch (err) {
    res.status(500).json({ error: "Billing is unavailable right now — try again in a moment." });
    return;
  }
  try {
    const sub = await stripe.subscriptions.update(row.stripeSubscriptionId, {
      cancel_at_period_end: true,
    });
    const itemEnd = sub.items?.data?.[0]?.current_period_end;
    const endsAt =
      typeof sub.cancel_at === "number"
        ? new Date(sub.cancel_at * 1000)
        : typeof itemEnd === "number"
          ? new Date(itemEnd * 1000)
          : row.currentPeriodEnd;
    await db
      .update(creatorSubscriptionsTable)
      .set({ cancelAtPeriodEnd: endsAt, updatedAt: new Date() })
      .where(eq(creatorSubscriptionsTable.profileId, profileId));
    const billing = buildBillingState({ ...row, cancelAtPeriodEnd: endsAt }, tier);
    logger.info({ userId: req.userId, subId: row.stripeSubscriptionId, endsAt }, "creator tier cancel-at-period-end set");
    res.json({ ok: true, billing });
  } catch (err) {
    const msg = (err as { message?: string })?.message ?? "unknown";
    logger.error({ err, msg }, "creator-tiers cancel: Stripe update failed");
    res.status(502).json({ error: "We couldn't cancel your subscription just now — try again in a moment." });
  }
});

/* ── POST /creator-tiers/resume ── auth: undo a pending cancel ── */
router.post("/creator-tiers/resume", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const { tier, profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  if (!profileId) {
    res.status(404).json({ error: "No creator profile yet — nothing to resume." });
    return;
  }
  const row = await loadBillingRow(profileId);
  if (!row?.stripeSubscriptionId) {
    res.status(404).json({ error: "No paid subscription to resume. You're on Free." });
    return;
  }
  const before = buildBillingState(row, tier);
  if (before.status !== "canceling") {
    res.status(409).json({ error: "This subscription isn't set to cancel — nothing to resume.", billing: before });
    return;
  }
  let stripe: Stripe;
  try {
    stripe = getTestStripe();
  } catch (err) {
    res.status(500).json({ error: "Billing is unavailable right now — try again in a moment." });
    return;
  }
  try {
    await stripe.subscriptions.update(row.stripeSubscriptionId, {
      cancel_at_period_end: false,
    });
    await db
      .update(creatorSubscriptionsTable)
      .set({ cancelAtPeriodEnd: null, updatedAt: new Date() })
      .where(eq(creatorSubscriptionsTable.profileId, profileId));
    const billing = buildBillingState({ ...row, cancelAtPeriodEnd: null }, tier);
    logger.info({ userId: req.userId, subId: row.stripeSubscriptionId }, "creator tier cancel undone (resumed)");
    res.json({ ok: true, billing });
  } catch (err) {
    const msg = (err as { message?: string })?.message ?? "unknown";
    logger.error({ err, msg }, "creator-tiers resume: Stripe update failed");
    res.status(502).json({ error: "We couldn't resume your subscription just now — try again in a moment." });
  }
});

/* ── Tier CHANGE (stack600 plan-tier-change) ─────────────────────────────
   Gate Pass 1 (Oct 28): an existing subscriber had NO way to move
   Pro ↔ Elite — the embedded intent 409'd, Billing offered only Cancel
   + Manage payment method, and the Stripe portal showed no plan-change
   control. These two endpoints are the change flow, on the SAME
   subscription and the SAME customer (lib/tier-change.ts):

     POST /creator-tiers/change/preview { tier } — Stripe's own
       proration numbers for the swap; charges nothing.
     POST /creator-tiers/change         { tier } — the in-place swap,
       idempotency-keyed on the pre-change state; a repeat of an
       already-applied change answers alreadyApplied with no Stripe
       write, so a double-click can never double-charge or duplicate. */
const changeSchema = z.object({ tier: z.enum(["pro", "elite"]) });

type ChangeTarget = { plan: (typeof TIER_PLANS)[number]; priceId: string };

function changeTargetOrError(
  res: Response,
  tier: "pro" | "elite",
): ChangeTarget | null {
  const plan = TIER_PLANS.find((p) => p.tier === tier)!;
  const priceId = plan.priceIdEnv ? process.env[plan.priceIdEnv] : null;
  if (!priceId) {
    res.status(500).json({
      error: `The ${plan.name} plan isn't available right now — nothing was charged.`,
    });
    return null;
  }
  return { plan, priceId };
}

async function loadChangeRow(
  req: Request,
  res: Response,
): Promise<{ profileId: string; row: SubscriptionBillingRow } | null> {
  const { profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  if (!profileId) {
    res.status(404).json({ error: "No creator profile yet — nothing to change." });
    return null;
  }
  let row: SubscriptionBillingRow | null;
  try {
    row = await loadBillingRow(profileId);
  } catch (err) {
    logger.error({ err, userId: req.userId }, "creator-tiers/change: subscription row read failed");
    res.status(500).json({ error: "Couldn't load your billing. Try again." });
    return null;
  }
  if (!isChangeableRow(row)) {
    res.status(404).json({ error: "You don't have a paid plan to change — pick a plan first, then you can switch tiers any time." });
    return null;
  }
  return { profileId, row };
}

router.post("/creator-tiers/change/preview", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = changeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Pick a tier: pro or elite.", details: parsed.error.issues });
    return;
  }
  const { tier } = parsed.data;
  const loaded = await loadChangeRow(req, res);
  if (!loaded) return;
  const { row } = loaded;
  const { tier: effectiveTier } = await resolveCreatorTier(req.userId, req.userPlan);
  const billing = buildBillingState(row, effectiveTier);
  if (row.tier === tier) {
    res.status(409).json({ error: `You're already on the ${billing.planName} tier.`, code: "ALREADY_ON_TIER", billing });
    return;
  }
  const target = changeTargetOrError(res, tier);
  if (!target) return;
  let stripe: Stripe;
  try {
    stripe = getTestStripe();
  } catch (err) {
    res.status(500).json({ error: "Billing is unavailable right now — try again in a moment." });
    return;
  }
  try {
    const preview = await previewCreatorTierChange(stripe, {
      subscriptionId: row.stripeSubscriptionId!,
      priceId: target.priceId,
    });
    const view: TierChangePreviewView = buildTierChangePreviewView({
      row,
      toTier: tier,
      amountDueTodayCents: preview.amountDueTodayCents,
      creditCents: preview.creditCents,
      currency: preview.currency,
      currentPeriodEnd: preview.currentPeriodEnd,
    });
    res.json({ preview: view, billing });
  } catch (err) {
    const msg = (err as { message?: string })?.message ?? "unknown";
    logger.error({ err, msg, userId: req.userId }, "creator-tiers change preview failed");
    res.status(502).json({ error: "Couldn't price that change — try again in a moment." });
  }
});

router.post("/creator-tiers/change", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = changeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Pick a tier: pro or elite.", details: parsed.error.issues });
    return;
  }
  const { tier } = parsed.data;
  const loaded = await loadChangeRow(req, res);
  if (!loaded) return;
  const { profileId, row } = loaded;
  const { tier: effectiveTier } = await resolveCreatorTier(req.userId, req.userPlan);
  const target = changeTargetOrError(res, tier);
  if (!target) return;

  let stripe: Stripe;
  try {
    stripe = getTestStripe();
  } catch (err) {
    res.status(500).json({ error: "Billing is unavailable right now — try again in a moment." });
    return;
  }

  const idempotencyKey = buildTierChangeIdempotencyKey({
    userId: req.userId!,
    subscriptionId: row.stripeSubscriptionId!,
    fromTier: row.tier,
    toTier: tier,
    currentPeriodEnd: row.currentPeriodEnd,
  });

  /* Already applied (double-click retry, or the webhook beat this
     request to the row): the Stripe subscription's own price is the
     arbiter — if it already carries the target price, the change has
     landed and there is nothing left to charge. No Stripe write. */
  if (row.tier === tier) {
    try {
      const sub = await stripe.subscriptions.retrieve(row.stripeSubscriptionId!);
      const currentPriceId = sub.items?.data?.[0]?.price?.id ?? null;
      if (currentPriceId === target.priceId) {
        res.json({
          changed: true,
          alreadyApplied: true,
          tier,
          subscriptionId: row.stripeSubscriptionId,
          billing: buildBillingState(row, tier),
        });
        return;
      }
    } catch (err) {
      const msg = (err as { message?: string })?.message ?? "unknown";
      logger.error({ err, msg, userId: req.userId }, "creator-tiers change: already-applied check failed");
      res.status(502).json({ error: "Couldn't change your plan — try again in a moment." });
      return;
    }
    res.status(409).json({
      error: `You're already on the ${target.plan.name} tier.`,
      code: "ALREADY_ON_TIER",
      billing: buildBillingState(row, effectiveTier),
    });
    return;
  }

  try {
    /* Preview at a pinned proration instant, then apply at the SAME
       instant: the amounts the response reports are the amounts on
       the invoice Stripe generates. */
    const preview = await previewCreatorTierChange(stripe, {
      subscriptionId: row.stripeSubscriptionId!,
      priceId: target.priceId,
    });
    const changed = await changeCreatorTierSubscription(stripe, {
      subscriptionId: row.stripeSubscriptionId!,
      priceId: target.priceId,
      tier,
      userId: req.userId!,
      profileId,
      prorationDate: preview.prorationDate,
      idempotencyKey,
      clearPendingCancel: row.cancelAtPeriodEnd != null,
    });
    // Optimistic local sync (the customer.subscription.updated webhook
    // re-asserts the same values idempotently, and its invoice.paid
    // twin writes the tier_changed receipt with the real paid amount).
    await db
      .update(creatorSubscriptionsTable)
      .set({
        tier,
        status: changed.status,
        currentPeriodEnd: changed.currentPeriodEnd ?? row.currentPeriodEnd,
        cancelAtPeriodEnd: null,
        updatedAt: new Date(),
      })
      .where(eq(creatorSubscriptionsTable.profileId, profileId));
    const nextRow: SubscriptionBillingRow = {
      ...row,
      tier,
      status: changed.status,
      currentPeriodEnd: changed.currentPeriodEnd ?? row.currentPeriodEnd,
      cancelAtPeriodEnd: null,
    };
    logger.info(
      { userId: req.userId, from: row.tier, to: tier, subscriptionId: changed.subscriptionId, amountDueTodayCents: preview.amountDueTodayCents, creditCents: preview.creditCents },
      "creator tier changed in place via change endpoint (prorated)",
    );
    res.json({
      changed: true,
      tier,
      subscriptionId: changed.subscriptionId,
      amountDueTodayCents: preview.amountDueTodayCents,
      creditCents: preview.creditCents,
      currency: preview.currency,
      billing: buildBillingState(nextRow, tier),
    });
  } catch (err) {
    const msg = (err as { message?: string })?.message ?? "unknown";
    logger.error({ err, msg, userId: req.userId }, "creator-tiers change: subscription update failed");
    res.status(502).json({ error: "Couldn't change your plan — try again in a moment." });
  }
});

/* ── ensure a creator profile exists (checkout needs a profile_id FK target) ──
   Exported for the embedded-checkout subscription rail, which needs
   the exact same profile guarantee as the hosted tier checkout. */
export async function ensureProfile(userId: string, email: string | undefined): Promise<string> {
  const [existing] = await db
    .select({ id: creatorProfilesTable.id })
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, userId))
    .limit(1);
  if (existing) return existing.id;

  const local = (email ?? "creator").split("@")[0].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "creator";
  let slug = "";
  for (let i = 0; i < 5; i++) {
    const candidate = `${local.slice(0, 24)}-${randomBytes(3).toString("hex")}`;
    const [taken] = await db
      .select({ id: creatorProfilesTable.id })
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.slug, candidate))
      .limit(1);
    if (!taken) {
      slug = candidate;
      break;
    }
  }
  if (!slug) throw new Error("Could not mint a unique profile slug");
  const [created] = await db
    .insert(creatorProfilesTable)
    .values({
      userId,
      slug,
      displayName: local.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) || "Creator",
    })
    .returning({ id: creatorProfilesTable.id });
  logger.info({ userId, profileId: created.id }, "creator-tiers: auto-created minimal profile for checkout");
  // The Tom move: profile created → Thy Cheat Code first-friend hook
  // (idempotent, never throws).
  await ensureKingsWelcome(userId);
  // Referral guards rung 3: profile creation fires the pending referral
  // welcome exactly once. Never throws.
  await maybeGrantPendingReferralWelcome(userId, { profileConfirmed: true });
  return created.id;
}

/* ── POST /creator-tiers/checkout ── auth ── */
const checkoutSchema = z.object({
  tier: z.enum(["pro", "elite"]),
  returnTo: returnToSchema,
});

router.post("/creator-tiers/checkout", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = checkoutSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Pick a tier: pro or elite.", details: parsed.error.issues });
    return;
  }
  const { tier, returnTo } = parsed.data;

  let stripe: Stripe;
  try {
    stripe = getTestStripe();
  } catch (err) {
    logger.error({ err }, "creator-tiers checkout: Stripe unavailable");
    res.status(500).json({ error: "Checkout isn't available right now." });
    return;
  }

  const plan = TIER_PLANS.find((p) => p.tier === tier)!;
  const priceId = plan.priceIdEnv ? process.env[plan.priceIdEnv] : null;
  if (!priceId) {
    res.status(500).json({
      error: `The ${plan.name} plan isn't available right now — nothing was charged.`,
    });
    return;
  }

  let profileId: string;
  try {
    profileId = await ensureProfile(req.userId!, req.userEmail);
  } catch (err) {
    logger.error({ err }, "creator-tiers checkout: profile ensure failed");
    res.status(500).json({ error: "Couldn't set up your creator profile. Try again in a minute." });
    return;
  }

  /* Purchase intent for the session idempotency key: the profile's
     durable subscription state (the creator_subscriptions row the
     webhook sync maintains). A double-submit before the webhook lands
     still sees this same state, so Stripe reuses the original session
     instead of minting a second subscribable one; once the sync
     records the subscription, the state has advanced and a later
     purchase gets a fresh key. If the state can't be read, fail
     closed rather than mint a session whose duplicate cannot be
     recognized. */
  let currentSub: CreatorTierSubscriptionState | null;
  try {
    const [row] = await db
      .select({
        tier: creatorSubscriptionsTable.tier,
        status: creatorSubscriptionsTable.status,
        currentPeriodEnd: creatorSubscriptionsTable.currentPeriodEnd,
        stripeSubscriptionId: creatorSubscriptionsTable.stripeSubscriptionId,
      })
      .from(creatorSubscriptionsTable)
      .where(eq(creatorSubscriptionsTable.profileId, profileId))
      .limit(1);
    currentSub = row ?? null;
  } catch (err) {
    logger.error({ err, userId: req.userId }, "creator-tiers checkout: subscription state read failed");
    res.status(500).json({ error: "Couldn't start checkout safely. Try again in a minute." });
    return;
  }
  /* ── Tier CHANGE on a live subscription (payfix upgrade-path) ────────
     An active/trialing subscription is never re-purchased: the SAME
     subscription is updated to the new price with proration, on the
     SAME customer. No checkout session, no second subscription. */
  if (currentSub?.stripeSubscriptionId && (currentSub.status === "active" || currentSub.status === "trialing")) {
    if (currentSub.tier === tier) {
      res.status(409).json({ error: `You're already on the ${plan.name} tier.`, code: "ALREADY_ON_TIER" });
      return;
    }
    try {
      const changed = await changeCreatorTierSubscription(stripe, {
        subscriptionId: currentSub.stripeSubscriptionId,
        priceId,
        tier,
        userId: req.userId!,
        profileId,
      });
      // Optimistic local sync (the customer.subscription.updated webhook
      // will re-assert the same values idempotently).
      await db
        .update(creatorSubscriptionsTable)
        .set({
          tier,
          status: changed.status,
          currentPeriodEnd: changed.currentPeriodEnd ?? currentSub.currentPeriodEnd,
          updatedAt: new Date(),
        })
        .where(eq(creatorSubscriptionsTable.profileId, profileId));
      logger.info(
        { userId: req.userId, from: currentSub.tier, to: tier, subscriptionId: changed.subscriptionId },
        "creator tier changed in place (prorated subscription update)",
      );
      res.json({ upgraded: true, changed: true, tier, subscriptionId: changed.subscriptionId });
    } catch (err) {
      const msg = (err as { message?: string })?.message ?? "unknown";
      logger.error({ err, msg }, "creator-tiers checkout: subscription update failed");
      res.status(502).json({ error: "Couldn't change your plan — try again in a moment." });
    }
    return;
  }

  /* One Stripe customer per user (payfix upgrade-path): resolve/persist
     the customer BEFORE any session exists. Without this, Stripe minted
     a fresh customer per checkout and an "upgrade" became a second
     subscription on a second customer (Pass 1, Oct 26: $41/mo billed).
     The customer is part of the session parameters, so it is resolved
     before the parameters — and therefore before the idempotency key
     that fingerprints them — are built. */
  let customerId: string;
  try {
    customerId = await getOrCreateStripeCustomerForUser(stripe, {
      userId: req.userId!,
      profileId,
      email: req.userEmail,
    });
  } catch (err) {
    logger.error({ err, userId: req.userId }, "creator-tiers checkout: customer resolve failed");
    res.status(500).json({ error: "Couldn't start checkout safely. Try again in a minute." });
    return;
  }

  const back = returnTo ?? "/dashboard";
  const baseUrl = getBaseUrl(req);
  try {
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "subscription",
      customer: customerId,
      /* Stripe Tax (lib/stripe-tax.ts): empty while STRIPE_TAX_ENABLED
         is off. Price-ID line: the tier Product's tax code + the
         Price's tax behavior are set in the Dashboard at activation. */
      ...stripeTaxSessionFields(),
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${baseUrl}/creator-pricing?upgrade=success&tier=${tier}&returnTo=${encodeURIComponent(back)}`,
      cancel_url: `${baseUrl}/creator-pricing?upgrade=cancelled&returnTo=${encodeURIComponent(back)}`,
      metadata: { kind: "creator_tier", tier, user_id: req.userId!, profile_id: profileId },
      subscription_data: { metadata: { kind: "creator_tier", tier, user_id: req.userId!, profile_id: profileId } },
    };
    const idempotencyKey = buildCreatorTierCheckoutKey({
      userId: req.userId!,
      tier,
      priceId,
      current: currentSub,
      requestParams: sessionParams,
    });
    const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey });
    logger.info({ userId: req.userId, tier, sessionId: session.id }, "creator tier checkout session created");
    res.json({ url: session.url, sessionId: session.id });
  } catch (err) {
    const msg = (err as { message?: string })?.message ?? "unknown";
    logger.error({ err, msg }, "creator-tiers checkout: Stripe session failed");
    res.status(502).json({ error: "Checkout couldn't start just now — nothing was charged. Try again in a moment." });
  }
});

/* ── POST /creator-tiers/portal ── auth: manage / cancel subscription ── */
router.post("/creator-tiers/portal", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const { profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  if (!profileId) {
    res.status(404).json({ error: "No creator profile yet — nothing to manage." });
    return;
  }
  /* The customer resolves through the SHARED one-customer mapping
     (lib/creator-stripe-customer): the durable user mapping, then the
     legacy ids on the subscription / hosting rows. Reading ONLY
     creator_subscriptions here 404'd every standalone Hosting buyer —
     their subscription lives on creator_hosting, on the SAME Stripe
     customer — while the Hosting copy sends them to Settings →
     Billing to manage or cancel (Stack 300 A3). Read-only on
     purpose: the portal never mints a customer for a member with
     nothing to manage. */
  const customerId = await resolveStoredStripeCustomerId({ userId: req.userId!, profileId });
  if (!customerId) {
    res.status(404).json({ error: "No billing record yet. Subscribe first, then manage it here." });
    return;
  }
  let stripe: Stripe;
  try {
    stripe = getTestStripe();
  } catch (err) {
    logger.error({ err }, "creator-tiers portal: Stripe client unavailable");
    res.status(502).json({ error: "Billing is unavailable right now — try again in a moment." });
    return;
  }
  /* Stack 400 C-10: a stored customer id is only a CLAIM — the
     customer may have been deleted in Stripe (test-mode cleanup,
     dashboard deletion) while the mapping still names it. Verify
     before creating the session: a dead customer gets the same
     honest "nothing to manage" answer as no record at all, instead
     of the raw provider 500 sessions.create used to throw. The
     portal never replaces or mints a customer (that is checkout's
     job, via getOrCreateStripeCustomerForUser). */
  let customerAlive: boolean;
  try {
    customerAlive = await verifyStoredStripeCustomer(stripe, customerId);
  } catch (err) {
    logger.error({ err, userId: req.userId }, "creator-tiers portal: Stripe customer verification failed");
    res.status(502).json({ error: "Billing is unavailable right now — try again in a moment." });
    return;
  }
  if (!customerAlive) {
    logger.warn({ userId: req.userId, customerId }, "creator-tiers portal: stored Stripe customer is gone — honest 404");
    res.status(404).json({ error: "No billing record yet. Subscribe first, then manage it here." });
    return;
  }
  /* Stack 400 C-35: same-site paths only — a bare startsWith("/")
     also accepts "//evil.example/…", a protocol-relative absolute
     URL. Anything that isn't a single-slash, backslash-free path
     falls back to the portal's own page. */
  const back = isSameSitePath(req.body?.returnTo) ? req.body.returnTo : "/creator-pricing";
  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${getBaseUrl(req)}${back}`,
    });
    res.json({ url: session.url });
  } catch (err) {
    logger.error({ err, userId: req.userId }, "creator-tiers portal: Stripe session failed");
    res.status(502).json({ error: "Billing is unavailable right now — try again in a moment." });
  }
});

/* ── GET /creator-tiers/earnings ── auth ──
   Honest math, every tier: gross → fee → net on every sale, payout balance,
   tier badge data. Money is NEVER gated — free sees the same numbers. */
router.get("/creator-tiers/earnings", requireAuth, async (req: Request, res: Response) => {
  const { tier, profileId } = await resolveCreatorTier(req.userId, req.userPlan);
  if (!profileId) {
    res.json({
      tier, profileId: null, saleCount: 0,
      grossCents: 0, feeCents: 0, netCents: 0,
      payoutBalanceCents: 0, feeBps: TIER_FEE_BPS[tier], feePct: bpsToPct(TIER_FEE_BPS[tier]),
      sales: [],
      note: "No creator profile yet — create one to start earning.",
    });
    return;
  }

  const totals = await db.execute(sql`
    SELECT COUNT(*)::int AS n,
           COALESCE(SUM(amount_cents),0)::int AS gross,
           COALESCE(SUM(platform_fee_cents),0)::int AS fee,
           COALESCE(SUM(creator_amount_cents),0)::int AS net
    FROM digital_sales WHERE profile_id = ${profileId}
  `);
  const t = (totals.rows[0] ?? {}) as Record<string, number>;

  const recent = await db
    .select({
      id: digitalSalesTable.id,
      itemKind: digitalSalesTable.itemKind,
      amountCents: digitalSalesTable.amountCents,
      feeCents: digitalSalesTable.platformFeeCents,
      netCents: digitalSalesTable.creatorAmountCents,
      createdAt: digitalSalesTable.createdAt,
    })
    .from(digitalSalesTable)
    .where(eq(digitalSalesTable.profileId, profileId))
    .orderBy(desc(digitalSalesTable.createdAt))
    .limit(25);

  res.json({
    tier,
    profileId,
    saleCount: t["n"] ?? 0,
    grossCents: t["gross"] ?? 0,
    feeCents: t["fee"] ?? 0,
    netCents: t["net"] ?? 0,
    // Payout rail (Stripe Connect) is not live yet — the balance is real and
    // accrues; payouts ship next. Honest, not hidden.
    payoutBalanceCents: t["net"] ?? 0,
    payoutRailLive: false,
    feeBps: TIER_FEE_BPS[tier],
    feePct: bpsToPct(TIER_FEE_BPS[tier]),
    feeBpsNextTier: tier === "free" ? TIER_FEE_BPS.pro : tier === "pro" ? TIER_FEE_BPS.elite : null,
    sales: recent.map((s) => ({
      id: s.id,
      itemKind: s.itemKind,
      gross: formatUsd(s.amountCents),
      fee: formatUsd(s.feeCents),
      net: formatUsd(s.netCents),
      grossCents: s.amountCents,
      feeCents: s.feeCents,
      netCents: s.netCents,
      feePct: s.amountCents > 0 ? `${((s.feeCents / s.amountCents) * 100).toFixed(1)}%` : "0%",
      createdAt: s.createdAt,
      // Recomputed at the CURRENT tier rate so creators can see what an
      // upgrade would have meant on this exact sale.
      wouldKeepAtNextTierCents:
        tier === "elite" ? null : feeSplitForTier(s.amountCents, tier === "free" ? "pro" : "elite").net,
    })),
  });
});

export default router;
