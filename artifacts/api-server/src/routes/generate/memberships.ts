import { Router } from "express";
import { z } from "zod";
import OpenAI from "openai";
import { eq, and, desc, sql, inArray } from "drizzle-orm";
import {
  db,
  fanTiersTable,
  fanMembersTable,
  fanMembershipGiftsTable,
  creatorProfilesTable,
  emailListsTable,
  emailAutomationsTable,
  emailAutomationSendsTable,
} from "@workspace/db";
import { getOpenAI, getTextModel } from "../../lib/ai-clients";
import {
  createPaymentCheckout,
  retrieveCheckoutSession,
  refundCheckoutSessionPayment,
  checkoutBaseUrl,
  isCheckoutTestMode,
  type PaymentCheckoutInput,
} from "../../lib/stripe-checkout";
import { isEmbeddedCheckoutEnabled } from "../../lib/embedded-checkout";
import { publicApiLimiter } from "../../lib/rate-limit";
import {
  dunningDaysLeft,
  dunningGraceEndsAt,
  isDunningExpired,
  memberIdFromDunningRef,
  pastDueSince,
  recoveryForMember,
} from "../../lib/dunning";
import {
  isValidPauseMonths,
  pauseElapsedMs,
  pauseResumeDate,
  pausedEffectiveStatus,
  PAUSE_MAX_MONTHS,
  PAUSE_MIN_MONTHS,
} from "../../lib/membership-pause";
import { logger } from "../../lib/logger";
import { requireAuth } from "../../middlewares/require-auth";
import {
  chargeCredits,
  refundCredits,
  refundCreditsGuaranteed,
  OutOfCreditsError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";
import { emitNewMemberWebhook } from "../../lib/api-webhooks";
import { enqueueDiscordRoleSync } from "../../lib/discord-role-sync";
import { notifyUserEvent, type UserEventInput } from "../../lib/push-events";
import { emitOverlayMemberAlert } from "../../lib/overlay-events";

const router = Router();

/* ─── Fan Memberships ────────────────────────────────────────────────────
   /memberships — creators launch fan clubs with paid tiers.
   Payments (0132): fans join through a TEST-mode checkout; a membership
   turns active only after POST /memberships/verify confirms the session
   was paid. Displayed price = charged price (the amount is computed from
   the tier row in exactly one place — checkoutChargeCents — and verify
   re-checks the session total against it). Manual member tracking from
   v1 still exists for imported subscribers (fan_user_id null).
   Trials: tiers can offer a 7-day free trial — no charge during the
   trial; it converts only via a real paid checkout, otherwise the
   membership reads as expired (effectiveMemberStatus).
   Renewal: memberships are one paid period at a time (monthly/annual) —
   there is no silent auto-charge; when a period ends the membership
   reads expired and the fan renews with a fresh checkout.
   Dunning (#21): a past_due membership gets a 7-day grace (lib/dunning)
   — the recovery email sequence chases it, the fan fixes it through
   POST /memberships/mine/:id/update-payment (a fresh checkout —
   embedded on the site by default; verify reactivates), the creator works it from
   GET /memberships/recovery, and once grace runs out unpaid the seat
   reads expired at exactly the date the fan was told.
   Pause (#39): a willing-but-broke fan rests 1–3 months instead of
   cancelling (lib/membership-pause) — POST /memberships/mine/:id/pause
   from an active seat (the tier must offer it: fan_tiers.pause_enabled),
   access sleeps at every gate while the stored status is "paused",
   the paid-period clock freezes (resume shifts current_period_end by
   the time rested — the billing skip on this period rail), and
   POST /memberships/mine/:id/resume is the one-tap way back. Pause
   and dunning never entangle: a past_due seat cannot pause (409 —
   its rescue is the card-update door) and a paused seat is never
   past_due, so the recovery chase never touches it.
   Pricing: free to set up. The site's 10% platform fee comes out of the
   creator's cut. Only the AI perk suggester costs credits (1 credit,
   charge-before-generate, refund on provider failure). */

/* 1 credit per AI perk suggestion — env-overridable without a deploy. */
export const MEMBERSHIPS_AI_CREDITS = Number(process.env["MEMBERSHIPS_AI_CREDIT_COST"]) || 100;

/* Platform fee intent for v1 — recorded on tiers for transparency; no money
   moves until payment processing ships. */
export const MEMBERSHIPS_PLATFORM_FEE_PCT = 10;

/* paymentsLive derives from the configured rail — the same truth the
   checkout endpoint enforces (503 when no Stripe key is set), mirroring
   the tip jar's and shoutouts' paymentsConfigured(). The flag must never
   dress a dead rail up as live, so it is derived, never a literal. */
const paymentsConfigured = () => !!process.env["STRIPE_SECRET_KEY"];

const perkSchema = z.string().trim().min(1).max(140);

const tierCreateSchema = z.object({
  name: z.string().trim().min(1, "Tier name is required.").max(60),
  /* Price in dollars for the UI; stored as integer cents. Max $999.99/mo. */
  priceDollars: z.number().min(0).max(999.99),
  description: z.string().trim().max(500).optional().default(""),
  perks: z.array(perkSchema).max(20).optional().default([]),
  /* Creator toggles (0132): 7-day free trial + annual discount %. */
  trialEnabled: z.boolean().optional().default(false),
  annualDiscountPct: z.number().int().min(0).max(90).optional().default(0),
  /* Creator toggle (0239, #39): offer members Pause (1–3 months). */
  pauseEnabled: z.boolean().optional().default(true),
});

const tierUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  priceDollars: z.number().min(0).max(999.99).optional(),
  description: z.string().trim().max(500).optional(),
  perks: z.array(perkSchema).max(20).optional(),
  is_active: z.enum(["true", "false"]).optional(),
  trialEnabled: z.boolean().optional(),
  annualDiscountPct: z.number().int().min(0).max(90).optional(),
  pauseEnabled: z.boolean().optional(),
});

const memberAddSchema = z.object({
  tierId: z.string().uuid("tierId must be a UUID."),
  fanLabel: z.string().trim().min(1, "Fan label is required.").max(120),
  status: z.enum(["active", "past_due", "canceled"]).optional().default("active"),
});

const memberStatusSchema = z.object({
  status: z.enum(["trialing", "active", "past_due", "canceled", "expired"]),
});

const billingPeriodSchema = z.enum(["monthly", "annual"]);

const checkoutSchema = z.object({
  tierId: z.string().uuid("tierId must be a UUID."),
  billingPeriod: billingPeriodSchema.optional().default("monthly"),
  /* Gifted membership: the caller pays, this user becomes the member. */
  recipientUserId: z.string().uuid("recipientUserId must be a UUID.").optional(),
  /* Embedded checkout (owner law 2026-10-26: "we should never have to
     leave my site"): "embedded" creates the SAME session in
     embedded_page ui_mode and answers a clientSecret for the on-page
     mount on the profile / memberships page; absent/"hosted" keeps
     the legacy hosted shape. Mirrors routes/storefront.ts +
     routes/generate/beats.ts. */
  uiMode: z.enum(["embedded", "hosted"]).optional(),
});

/* The past-due card-update door takes no required body; uiMode is its
   only optional field (same embedded law as the join checkout). */
const updatePaymentSchema = z.object({
  uiMode: z.enum(["embedded", "hosted"]).optional(),
});

const verifySchema = z.object({
  sessionId: z.string().min(1).max(200),
});

const joinTrialSchema = z.object({
  tierId: z.string().uuid("tierId must be a UUID."),
});

/* Membership pause (#39): the fan picks 1–3 months. The resume date
   derived from it is stated in the confirm and in the response. */
const pauseSchema = z.object({
  months: z.number().int().min(PAUSE_MIN_MONTHS).max(PAUSE_MAX_MONTHS),
});

const perkSuggestSchema = z.object({
  niche: z.string().trim().min(1, "Niche is required.").max(80),
  audienceSize: z.enum(["starting", "growing", "established"]),
  tierCount: z.number().int().min(1).max(5).optional().default(3),
});

export function dollarsToCents(d: number): number {
  return Math.round(d * 100);
}

export function centsToDollars(c: number): number {
  return c / 100;
}

/* Express 5 types req.params values as string | string[]. This unwraps to a
   single string for route params (we never use wildcard splats). */
function param(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

/* Net payout after the platform fee, in cents — for the dashboard's honest
   "what you'd keep" figure (applies once payments ship). */
export function netAfterFee(cents: number): number {
  return Math.round(cents * (100 - MEMBERSHIPS_PLATFORM_FEE_PCT) / 100);
}

/* ── Billing math (single source of truth for displayed = charged) ────── */

/** Free-trial length on tiers that enable it. No charge during the trial. */
export const MEMBERSHIP_TRIAL_DAYS = 7;

/** Annual charge for a tier: 12 monthly payments minus the creator's
    discount %. Used for BOTH the fan-facing display and the checkout
    amount, so the two can never drift apart. */
export function annualPriceCents(monthlyCents: number, discountPct: number): number {
  const pct = Math.max(0, Math.min(90, Math.round(discountPct)));
  return Math.round((monthlyCents * 12 * (100 - pct)) / 100);
}

/** The exact amount a join charges, from the tier row alone. */
export function checkoutChargeCents(
  tier: { price_cents: number; annual_discount_pct: number },
  billingPeriod: "monthly" | "annual",
): number {
  return billingPeriod === "annual"
    ? annualPriceCents(tier.price_cents, tier.annual_discount_pct)
    : tier.price_cents;
}

export function membershipPeriodEnd(billingPeriod: "monthly" | "annual", from: Date): Date {
  const d = new Date(from);
  if (billingPeriod === "annual") d.setFullYear(d.getFullYear() + 1);
  else d.setMonth(d.getMonth() + 1);
  return d;
}

function trialEndDate(from: Date): Date {
  const d = new Date(from);
  d.setDate(d.getDate() + MEMBERSHIP_TRIAL_DAYS);
  return d;
}

type MemberLike = {
  status: string;
  fan_user_id: string | null;
  trial_ends_at: Date | null;
  current_period_end: Date | null;
  /* Membership pause (0239): optional so partial-row callers stay
     safe — a paused row without its window reads as resting. */
  paused_at?: Date | null;
  paused_until?: Date | null;
  /* Dunning grace reads these (lib/dunning): updated_at is the row's
     last status change — for a past_due row, when the failure episode
     began. Optional so read-only callers with partial rows stay safe:
     no timestamp, no grace expiry is ever invented. */
  updated_at?: Date | null;
  created_at?: Date | null;
};

/** The status a member is REALLY in right now: an unconverted trial past
    its end is expired, and a paid period that ran out without a renewal
    checkout is expired too. A past_due PAID membership is expired once
    its dunning grace (7 days from the failure, lib/dunning) has fully
    run out unpaid — the exact date the recovery emails and the fan's
    own page stated in advance. Stored rows are never silently
    rewritten — this is computed at read time so every surface agrees. */
export function effectiveMemberStatus(m: MemberLike, now: Date = new Date()): string {
  /* Paused (#39): the shared pause mirror (lib/membership-pause)
     decides — resting until the stated resume date, then active on
     the pause-shifted period, then expired like any unpaid period. */
  const paused = pausedEffectiveStatus(
    {
      status: m.status,
      fan_user_id: m.fan_user_id,
      trial_ends_at: m.trial_ends_at,
      current_period_end: m.current_period_end,
      paused_at: m.paused_at ?? null,
      paused_until: m.paused_until ?? null,
    },
    now,
  );
  if (paused !== null) return paused;
  if (m.status === "trialing" && m.trial_ends_at && new Date(m.trial_ends_at) <= now) {
    return "expired";
  }
  if (
    m.status === "active" &&
    m.fan_user_id &&
    m.current_period_end &&
    new Date(m.current_period_end) <= now
  ) {
    return "expired";
  }
  if (
    m.status === "past_due" &&
    isDunningExpired(
      {
        id: "",
        status: m.status,
        fan_user_id: m.fan_user_id,
        updated_at: m.updated_at ?? null,
        created_at: m.created_at ?? null,
      },
      now,
    )
  ) {
    return "expired";
  }
  return m.status;
}

function toTierJson(t: typeof fanTiersTable.$inferSelect) {
  return {
    id: t.id,
    creatorUserId: t.user_id,
    name: t.name,
    priceDollars: centsToDollars(t.price_cents),
    priceCents: t.price_cents,
    description: t.description ?? "",
    perks: t.perks ?? [],
    isActive: t.is_active === "true",
    trialEnabled: t.trial_enabled,
    /* Pause offer (#39): fans may rest 1–3 months unless the creator
       turned it off for this tier. */
    pauseEnabled: t.pause_enabled,
    annualDiscountPct: t.annual_discount_pct,
    annualPriceCents: annualPriceCents(t.price_cents, t.annual_discount_pct),
    annualPriceDollars: centsToDollars(annualPriceCents(t.price_cents, t.annual_discount_pct)),
    createdAt: t.created_at,
  };
}

function toMemberJson(
  m: typeof fanMembersTable.$inferSelect,
  tierName?: string,
  opts?: { tierPauseEnabled?: boolean },
) {
  const graceEnds = dunningGraceEndsAt(m);
  /* Pause (#39): while resting, state the resume date plainly and the
     period end the fan comes back to if they resume on that date
     (stored end + the full planned pause — the billing skip). */
  const pauseMs =
    m.status === "paused" && m.paused_at && m.paused_until
      ? pauseElapsedMs(m, new Date(m.paused_until))
      : 0;
  return {
    id: m.id,
    tierId: m.tier_id,
    tierName: tierName ?? null,
    creatorUserId: m.user_id,
    fanLabel: m.fan_label,
    fanUserId: m.fan_user_id,
    status: effectiveMemberStatus(m),
    storedStatus: m.status,
    priceCents: m.price_cents,
    priceDollars: centsToDollars(m.price_cents),
    billingPeriod: m.billing_period,
    currentPeriodStart: m.current_period_start,
    currentPeriodEnd: m.current_period_end,
    trialEndsAt: m.trial_ends_at,
    isGift: m.is_gift,
    giftedByUserId: m.gifted_by_user_id,
    joinedAt: m.joined_at,
    /* Dunning (only meaningful while past_due; null otherwise): when
       the payment failed, and the exact date access pauses if no
       payment succeeds — the same date the recovery emails state. */
    pastDueSince: m.status === "past_due" ? (pastDueSince(m)?.toISOString() ?? null) : null,
    accessEndsAt: graceEnds ? graceEnds.toISOString() : null,
    pastDueDaysLeft: m.status === "past_due" ? dunningDaysLeft(m) : null,
    /* Pause (#39; only meaningful while paused, null otherwise):
       when the rest began, the resume date stated before the fan
       confirmed, the period end after a resume on that date, and
       whether this tier offers pause at all (creator toggle). */
    pausedAt: m.paused_at ?? null,
    pauseResumesAt: m.status === "paused" ? (m.paused_until ?? null) : null,
    pauseNewPeriodEnd:
      m.status === "paused" && m.current_period_end
        ? new Date(new Date(m.current_period_end).getTime() + pauseMs)
        : null,
    pauseOffered: opts?.tierPauseEnabled ?? null,
  };
}

/* GET /api/memberships/tiers — list the creator's tiers (free). */
router.get("/memberships/tiers", requireAuth, publicApiLimiter, async (req, res) => {
  const tiers = await db
    .select()
    .from(fanTiersTable)
    .where(eq(fanTiersTable.user_id, req.userId!))
    .orderBy(fanTiersTable.sort_order, fanTiersTable.created_at);
  res.json({ tiers: tiers.map(toTierJson), platformFeePct: MEMBERSHIPS_PLATFORM_FEE_PCT });
});

/* POST /api/memberships/tiers — create a tier (free). */
router.post("/memberships/tiers", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = tierCreateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid tier.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { name, priceDollars, description, perks, trialEnabled, annualDiscountPct, pauseEnabled } = parsed.data;
  const [tier] = await db
    .insert(fanTiersTable)
    .values({
      user_id: req.userId!,
      name,
      price_cents: dollarsToCents(priceDollars),
      description,
      perks,
      trial_enabled: trialEnabled,
      annual_discount_pct: annualDiscountPct,
      pause_enabled: pauseEnabled,
    })
    .returning();
  res.status(201).json({ tier: toTierJson(tier!) });
});

/* PUT /api/memberships/tiers/:id — update a tier (free, owner only). */
router.put("/memberships/tiers/:id", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = tierUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid tier update.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { name, priceDollars, description, perks, is_active, trialEnabled, annualDiscountPct, pauseEnabled } = parsed.data;
  const updates: Partial<typeof fanTiersTable.$inferInsert> = { updated_at: new Date() };
  if (name !== undefined) updates.name = name;
  if (priceDollars !== undefined) updates.price_cents = dollarsToCents(priceDollars);
  if (description !== undefined) updates.description = description;
  if (perks !== undefined) updates.perks = perks;
  if (is_active !== undefined) updates.is_active = is_active;
  if (trialEnabled !== undefined) updates.trial_enabled = trialEnabled;
  if (annualDiscountPct !== undefined) updates.annual_discount_pct = annualDiscountPct;
  if (pauseEnabled !== undefined) updates.pause_enabled = pauseEnabled;
  const [tier] = await db
    .update(fanTiersTable)
    .set(updates)
    .where(and(eq(fanTiersTable.id, param(req.params.id)), eq(fanTiersTable.user_id, req.userId!)))
    .returning();
  if (!tier) {
    res.status(404).json({ error: "Tier not found." });
    return;
  }
  res.json({ tier: toTierJson(tier) });
});

/* DELETE /api/memberships/tiers/:id — delete a tier + its members (free, owner only). */
router.delete("/memberships/tiers/:id", requireAuth, publicApiLimiter, async (req, res) => {
  const owned = await db
    .select({ id: fanTiersTable.id })
    .from(fanTiersTable)
    .where(and(eq(fanTiersTable.id, param(req.params.id)), eq(fanTiersTable.user_id, req.userId!)));
  if (owned.length === 0) {
    res.status(404).json({ error: "Tier not found." });
    return;
  }
  await db.delete(fanMembersTable).where(eq(fanMembersTable.tier_id, param(req.params.id)));
  await db.delete(fanTiersTable).where(eq(fanTiersTable.id, param(req.params.id)));
  res.json({ deleted: true });
});

/* GET /api/memberships/dashboard — subscriber counts, MRR, churn (free).
   MRR is computed from active members' locked-in price_cents — real tracked
   data, not a projection. Churn = canceled / (active + canceled). */
router.get("/memberships/dashboard", requireAuth, publicApiLimiter, async (req, res) => {
  const members = await db
    .select()
    .from(fanMembersTable)
    .where(eq(fanMembersTable.user_id, req.userId!));
  const active = members.filter((m) => effectiveMemberStatus(m) === "active");
  const canceled = members.filter((m) => effectiveMemberStatus(m) === "canceled");
  const mrrCents = active.reduce((sum, m) => sum + m.price_cents, 0);
  const total = active.length + canceled.length;
  const churnPct = total === 0 ? 0 : Math.round((canceled.length / total) * 100);

  /* Per-tier breakdown. */
  const tiers = await db
    .select()
    .from(fanTiersTable)
    .where(eq(fanTiersTable.user_id, req.userId!))
    .orderBy(fanTiersTable.sort_order);
  const byTier = tiers.map((t) => {
    const tm = members.filter((m) => m.tier_id === t.id && effectiveMemberStatus(m) === "active");
    return {
      tierId: t.id,
      name: t.name,
      activeMembers: tm.length,
      mrrCents: tm.reduce((s, m) => s + m.price_cents, 0),
    };
  });

  res.json({
    activeMembers: active.length,
    pausedMembers: members.filter((m) => effectiveMemberStatus(m) === "paused").length,
    pastDueMembers: members.filter((m) => effectiveMemberStatus(m) === "past_due").length,
    trialingMembers: members.filter((m) => effectiveMemberStatus(m) === "trialing").length,
    expiredMembers: members.filter((m) => effectiveMemberStatus(m) === "expired").length,
    canceledMembers: canceled.length,
    mrrCents,
    mrrDollars: centsToDollars(mrrCents),
    netMrrCents: netAfterFee(mrrCents),
    churnPct,
    byTier,
    /* 0132: TEST-mode checkout — joins verify as paid before activating.
       paymentsLive derives from the configured rail (paymentsConfigured),
       never a literal true. */
    paymentsLive: paymentsConfigured(),
    testMode: isCheckoutTestMode(),
  });
});

/* GET /api/memberships/members — list members (free). */
router.get("/memberships/members", requireAuth, publicApiLimiter, async (req, res) => {
  const members = await db
    .select()
    .from(fanMembersTable)
    .where(eq(fanMembersTable.user_id, req.userId!))
    .orderBy(desc(fanMembersTable.joined_at))
    .limit(200);
  const tiers = await db
    .select({ id: fanTiersTable.id, name: fanTiersTable.name })
    .from(fanTiersTable)
    .where(eq(fanTiersTable.user_id, req.userId!));
  const tierNames = new Map(tiers.map((t) => [t.id, t.name]));
  res.json({
    members: members.map((m) => toMemberJson(m, tierNames.get(m.tier_id) ?? "Unknown tier")),
  });
});

/* GET /api/memberships/recovery — the creator's dunning worklist:
   every member currently past due, plus every member the recovery
   sequence has chased (from the email-automation claim ledger), with
   the recovery picture derived per member by lib/dunning — steps
   actually sent, the grace end the fan was told, and whether the seat
   recovered (row active again — only a verified payment or the
   creator's own hand does that) or access ended unpaid. Also reports
   whether the recovery automation is switched on for any of the
   creator's lists, so the desk never implies a chase is running when
   it isn't. */
router.get("/memberships/recovery", requireAuth, publicApiLimiter, async (req, res) => {
  const me = req.userId!;
  const [members, tiers, lists] = await Promise.all([
    db.select().from(fanMembersTable).where(eq(fanMembersTable.user_id, me)),
    db.select({ id: fanTiersTable.id, name: fanTiersTable.name }).from(fanTiersTable).where(eq(fanTiersTable.user_id, me)),
    db.select().from(emailListsTable).where(eq(emailListsTable.userId, me)),
  ]);
  const tierNames = new Map(tiers.map((t) => [t.id, t.name]));

  const automations = lists.length
    ? (await db
        .select()
        .from(emailAutomationsTable)
        .where(inArray(emailAutomationsTable.listId, lists.map((l) => l.id))))
        .filter((a) => a.kind === "membership_payment_recovery")
    : [];
  const sends = automations.length
    ? await db
        .select()
        .from(emailAutomationSendsTable)
        .where(inArray(emailAutomationSendsTable.automationId, automations.map((a) => a.id)))
    : [];
  const sendsByMember = new Map<string, typeof sends>();
  for (const s of sends) {
    const memberId = memberIdFromDunningRef(s.triggerRef);
    if (!memberId) continue;
    const arr = sendsByMember.get(memberId) ?? [];
    arr.push(s);
    sendsByMember.set(memberId, arr);
  }

  const rows = members
    .filter((m) => m.status === "past_due" || sendsByMember.has(m.id))
    .map((m) => {
      const effective = effectiveMemberStatus(m);
      return {
        member: toMemberJson(m, tierNames.get(m.tier_id) ?? "Unknown tier"),
        recovery: recoveryForMember(m, sendsByMember.get(m.id) ?? [], effective),
      };
    })
    .sort((a, b) => {
      /* The live chase first (soonest access end first), then the rest
         by most recent failure. */
      const rank = (r: (typeof rows)[number]) => (r.recovery.state === "in_grace" ? 0 : 1);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (rank(a) === 0) {
        return String(a.recovery.graceEndsAt ?? "").localeCompare(String(b.recovery.graceEndsAt ?? ""));
      }
      return String(b.recovery.pastDueSince ?? "").localeCompare(String(a.recovery.pastDueSince ?? ""));
    });

  res.json({
    members: rows,
    automationEnabled: automations.some((a) => a.enabled),
    automationProvisioned: automations.length > 0,
  });
});

/* POST /api/memberships/members — add a member manually (free).
   Manual tracking for imported/off-platform subscribers; the UI labels
   these honestly (no payment was taken here). */
router.post("/memberships/members", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = memberAddSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid member.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { tierId, fanLabel, status } = parsed.data;
  const tier = await db
    .select()
    .from(fanTiersTable)
    .where(and(eq(fanTiersTable.id, tierId), eq(fanTiersTable.user_id, req.userId!)));
  if (tier.length === 0) {
    res.status(404).json({ error: "Tier not found." });
    return;
  }
  try {
    const [member] = await db
      .insert(fanMembersTable)
      .values({
        user_id: req.userId!,
        tier_id: tierId,
        fan_label: fanLabel,
        status,
        price_cents: tier[0]!.price_cents,
      })
      .returning();
    res.status(201).json({ member: { id: member!.id, tierId, fanLabel, status } });
  } catch (err) {
    /* Unique (tier_id, fan_label) violation → already tracked. */
    res.status(409).json({ error: "That fan is already on this tier." });
  }
});

/* PATCH /api/memberships/members/:id — update member status (free, owner only). */
router.patch("/memberships/members/:id", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = memberStatusSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid status." });
    return;
  }
  const { status } = parsed.data;
  const [member] = await db
    .update(fanMembersTable)
    .set({
      status,
      canceled_at: status === "canceled" ? new Date() : null,
      updated_at: new Date(),
    })
    .where(and(eq(fanMembersTable.id, param(req.params.id)), eq(fanMembersTable.user_id, req.userId!)))
    .returning();
  if (!member) {
    res.status(404).json({ error: "Member not found." });
    return;
  }
  /* Discord role sync (Stack 20 item 2): a status change can grant
     or revoke the tier's Discord role. Fire-and-forget enqueue — the
     drain recomputes from the live row, and the helper never throws. */
  void enqueueDiscordRoleSync(member.fan_user_id, req.userId!, "member_status_changed");
  res.json({ member: { id: member.id, status: member.status } });
});

/* DELETE /api/memberships/members/:id — remove a member (free, owner only). */
router.delete("/memberships/members/:id", requireAuth, publicApiLimiter, async (req, res) => {
  const deleted = await db
    .delete(fanMembersTable)
    .where(and(eq(fanMembersTable.id, param(req.params.id)), eq(fanMembersTable.user_id, req.userId!)))
    .returning({ id: fanMembersTable.id, fan_user_id: fanMembersTable.fan_user_id });
  if (deleted.length === 0) {
    res.status(404).json({ error: "Member not found." });
    return;
  }
  /* Discord role sync: removing the member revokes the tier role. */
  void enqueueDiscordRoleSync(deleted[0]!.fan_user_id, req.userId!, "member_removed");
  res.json({ deleted: true });
});

/* ── Creator bell for a landed join (stack900 lane A2) ─────────────────
   Every path that creates a BRAND-NEW fan_members row announces the
   join to the creator through the one event door (notifyUserEvent):
   the bell always lands, and the device ping obeys the creator's
   category preference. Category ruling (house pattern): a PAID join
   is "money" (on by default — it pings); free and trial joins are
   "social" (off by default — bell-only until the creator turns social
   pings on, exactly the visible behaviour before this wiring).

   Exactly-once is structural, riding the same gate as the lane-20
   developer webhook beside each call: the notify line sits inside
   the brand-new-row insert branch only, and every path refuses or
   short-circuits a replay before it can reach that branch again —
   checkout 409s an active member, verify answers duplicate:true on
   the session id, join-trial 409s any existing row. An existing-row
   refresh is a conversion/renewal, not a join, and never bells. */

type MembershipJoinKind = "paid" | "free" | "trial";

export function buildMembershipJoinEvent(opts: {
  creatorUserId: string;
  fanName: string;
  tierName: string;
  joinKind: MembershipJoinKind;
}): UserEventInput {
  return {
    userId: opts.creatorUserId,
    category: opts.joinKind === "paid" ? "money" : "social",
    kind: "membership_join",
    title: `🦈 ${opts.fanName} joined your "${opts.tierName}" membership`,
    body:
      opts.joinKind === "paid"
        ? "A new paying member just joined — say hello."
        : opts.joinKind === "trial"
          ? "A new member just started a free trial — say hello."
          : "A new member just joined — say hello.",
    link: "/memberships",
  };
}

type MembershipJoinEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _membershipJoinEventNotifier: MembershipJoinEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setMembershipJoinEventNotifier(fn: MembershipJoinEventNotifier | null): void {
  _membershipJoinEventNotifier = fn ?? notifyUserEvent;
}

/** The joiner's display name from their creator profile, if they have
    one (the group-join precedent); never an email or a raw id. */
async function fanDisplayName(fanUserId: string): Promise<string> {
  const rows = await db
    .select({ displayName: creatorProfilesTable.displayName })
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, fanUserId))
    .limit(1);
  const name = rows[0]?.displayName?.trim();
  return name ? name : "Someone";
}

/** Best-effort: a bell failure never fails the join that landed. The
    bell is addressed to the creator — never to the fan who joined. */
export async function notifyMembershipJoined(opts: {
  creatorUserId: string;
  fanUserId: string;
  tierName: string;
  joinKind: MembershipJoinKind;
}): Promise<void> {
  if (opts.creatorUserId === opts.fanUserId) return;
  try {
    const fanName = await fanDisplayName(opts.fanUserId);
    await _membershipJoinEventNotifier(
      buildMembershipJoinEvent({
        creatorUserId: opts.creatorUserId,
        fanName,
        tierName: opts.tierName,
        joinKind: opts.joinKind,
      }),
    );
  } catch (err) {
    logger.error({ err, creatorUserId: opts.creatorUserId }, "[memberships] membership-join bell failed");
  }
}

/* ── Payments: join / gift / trial / verify (TEST-mode checkout) ──────── */

async function findTierById(tierId: string) {
  const rows = await db.select().from(fanTiersTable).where(eq(fanTiersTable.id, tierId)).limit(1);
  return rows[0] ?? null;
}

async function findMemberForFan(tierId: string, fanUserId: string) {
  const rows = await db
    .select()
    .from(fanMembersTable)
    .where(and(eq(fanMembersTable.tier_id, tierId), eq(fanMembersTable.fan_user_id, fanUserId)))
    .limit(1);
  return rows[0] ?? null;
}

/* GET /api/memberships/public/:creatorUserId — a creator's joinable tiers
   (public: fans land here from the creator's shared join link). */
router.get("/memberships/public/:creatorUserId", publicApiLimiter, async (req, res) => {
  const creatorUserId = param(req.params.creatorUserId);
  if (!/^[0-9a-f-]{36}$/i.test(creatorUserId)) {
    res.status(400).json({ error: "Invalid creator." });
    return;
  }
  try {
    const tiers = await db
      .select()
      .from(fanTiersTable)
      .where(and(eq(fanTiersTable.user_id, creatorUserId), eq(fanTiersTable.is_active, "true")))
      .orderBy(fanTiersTable.sort_order, fanTiersTable.created_at);
    res.json({ creatorUserId, tiers: tiers.map(toTierJson), testMode: isCheckoutTestMode() });
  } catch (err) {
    logger.error({ err, creatorUserId }, "[memberships] public tiers load failed");
    res.status(500).json({ error: "Couldn't load memberships. Try again." });
  }
});

/* GET /api/memberships/directory — every club with at least one
   ACTIVE tier, browsable (the Crowns stand's directory, parity P3:
   joining used to take a pasted join ID and nothing else). Public,
   like the per-creator read above: a row carries only what the join
   cards themselves show — the creator's public profile name/handle
   when they have one, how many crowns are on offer, the cheapest
   crown's price, and whether any crown offers a trial. No member
   data rides along (rosters stay owner-scoped on /members). A
   creator with tiers but no public profile still lists — the join
   ID is the row's identity, the name is decoration. */
router.get("/memberships/directory", publicApiLimiter, async (_req, res) => {
  try {
    const tiers = await db
      .select()
      .from(fanTiersTable)
      .where(eq(fanTiersTable.is_active, "true"));
    interface ClubAcc {
      tierCount: number;
      startingPriceCents: number;
      hasTrial: boolean;
    }
    const byCreator = new Map<string, ClubAcc>();
    for (const t of tiers) {
      const acc = byCreator.get(t.user_id) ?? {
        tierCount: 0,
        startingPriceCents: Number.POSITIVE_INFINITY,
        hasTrial: false,
      };
      acc.tierCount += 1;
      acc.startingPriceCents = Math.min(acc.startingPriceCents, t.price_cents);
      acc.hasTrial = acc.hasTrial || t.trial_enabled === true;
      byCreator.set(t.user_id, acc);
    }
    const creatorIds = [...byCreator.keys()];
    const profiles = creatorIds.length
      ? await db
          .select({
            userId: creatorProfilesTable.userId,
            displayName: creatorProfilesTable.displayName,
            slug: creatorProfilesTable.slug,
            avatarUrl: creatorProfilesTable.avatarUrl,
          })
          .from(creatorProfilesTable)
          .where(inArray(creatorProfilesTable.userId, creatorIds))
      : [];
    const profileByUser = new Map(profiles.map((p) => [p.userId, p]));
    const clubs = creatorIds
      .map((creatorUserId) => {
        const acc = byCreator.get(creatorUserId)!;
        const profile = profileByUser.get(creatorUserId);
        return {
          creatorUserId,
          displayName: profile?.displayName ?? null,
          slug: profile?.slug ?? null,
          avatarUrl: profile?.avatarUrl ?? null,
          tierCount: acc.tierCount,
          startingPriceCents: acc.startingPriceCents,
          startingPriceDollars: centsToDollars(acc.startingPriceCents),
          hasTrial: acc.hasTrial,
        };
      })
      .sort(
        (a, b) =>
          b.tierCount - a.tierCount ||
          a.startingPriceCents - b.startingPriceCents ||
          (a.displayName ?? "").localeCompare(b.displayName ?? "") ||
          a.creatorUserId.localeCompare(b.creatorUserId),
      )
      .slice(0, 60);
    res.json({ clubs, testMode: isCheckoutTestMode() });
  } catch (err) {
    logger.error({ err }, "[memberships] directory load failed");
    res.status(500).json({ error: "Couldn't load the club directory. Try again." });
  }
});

/* POST /api/memberships/checkout — start a join (or gift) checkout.
   The charged amount comes from checkoutChargeCents(tier, period) — the
   same number the tier DTO displays as the price. Free tiers skip
   checkout entirely and activate immediately (no payment to verify).
   Presentation: embedded on the site by default when the caller asks
   (uiMode "embedded" + the EMBEDDED_CHECKOUT kill switch on) — the
   metadata and amount are identical to the legacy hosted shape; only
   where the fan pays differs (and the idempotency key fingerprints
   the exact request, so the two presentations never share one). */
router.post("/memberships/checkout", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = checkoutSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid checkout.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { tierId, billingPeriod } = parsed.data;
  const recipientUserId = parsed.data.recipientUserId ?? req.userId!;
  const isGift = recipientUserId !== req.userId;

  const tier = await findTierById(tierId);
  if (!tier || tier.is_active !== "true") {
    res.status(404).json({ error: "Tier not found." });
    return;
  }
  if (recipientUserId === tier.user_id) {
    res.status(400).json({ error: "A creator can't join their own fan club." });
    return;
  }
  const existing = await findMemberForFan(tierId, recipientUserId);
  if (existing && effectiveMemberStatus(existing) === "active") {
    res.status(409).json({
      error: "ALREADY_MEMBER",
      message: isGift ? "That fan is already an active member of this tier." : "You're already an active member of this tier.",
    });
    return;
  }

  const amountCents = checkoutChargeCents(tier, billingPeriod);
  const now = new Date();

  /* Free tier: nothing to charge — activate honestly with a real period. */
  if (amountCents <= 0) {
    const values = {
      user_id: tier.user_id,
      tier_id: tierId,
      fan_label: req.userEmail ?? `fan:${recipientUserId}`,
      fan_user_id: recipientUserId,
      status: "active" as const,
      price_cents: 0,
      billing_period: billingPeriod,
      current_period_start: now,
      current_period_end: membershipPeriodEnd(billingPeriod, now),
      trial_ends_at: null,
      /* A fresh paid/free period ends any rest (#39). */
      paused_at: null,
      paused_until: null,
      is_gift: isGift,
      gifted_by_user_id: isGift ? req.userId! : null,
      updated_at: now,
    };
    let member: typeof fanMembersTable.$inferSelect;
    if (existing) {
      const [updated] = await db.update(fanMembersTable).set(values).where(eq(fanMembersTable.id, existing.id)).returning();
      member = updated!;
    } else {
      const [inserted] = await db.insert(fanMembersTable).values(values).returning();
      member = inserted!;
      // Public-API webhook (lane 20): brand-new member row only (an
      // existing-row refresh above is a renewal, not a join).
      // Fire-and-forget — never fails or rolls back the join.
      emitNewMemberWebhook(tier.user_id, {
        memberId: member.id,
        tierId,
        fanUserId: recipientUserId,
        status: member.status,
        priceCents: member.price_cents,
        billingPeriod: member.billing_period,
      });
      // Creator bell (stack900 A2): brand-new row only, same gate as
      // the webhook above — a free join is a social event.
      await notifyMembershipJoined({
        creatorUserId: tier.user_id,
        fanUserId: recipientUserId,
        tierName: tier.name,
        joinKind: "free",
      });
      // Stream overlays (stack900 C2): a brand-new member pops on
      // the creator's stream overlay too. Fire-and-forget.
      void emitOverlayMemberAlert(tier.user_id, recipientUserId, tier.name);
    }
    /* Discord role sync: a free join grants the tier role. */
    void enqueueDiscordRoleSync(recipientUserId, tier.user_id, "membership_joined");
    res.status(201).json({ free: true, membership: toMemberJson(member, tier.name) });
    return;
  }

  /* Embedded presentation is asked for per-request and honored only
     while the EMBEDDED_CHECKOUT kill switch is on — the metadata and
     every money figure are identical either way; only the
     presentation differs (the helper's idempotency key fingerprints
     the exact parameters, so each presentation is its own request). */
  const embeddedRequested =
    parsed.data.uiMode === "embedded" && isEmbeddedCheckoutEnabled();

  try {
    const baseUrl = checkoutBaseUrl(req);
    const checkoutInput: PaymentCheckoutInput = {
      amountCents,
      productName: `${tier.name} membership — ${billingPeriod}`,
      description: isGift ? "Gifted fan membership" : "Fan membership",
      successUrl: `${baseUrl}/memberships?creator=${tier.user_id}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${baseUrl}/memberships?creator=${tier.user_id}`,
      metadata: {
        purchase_kind: "membership",
        tier_id: tierId,
        creator_user_id: tier.user_id,
        fan_user_id: recipientUserId,
        purchaser_user_id: req.userId!,
        billing_period: billingPeriod,
        amount_cents: String(amountCents),
        is_gift: isGift ? "true" : "false",
      },
      /* The intent carries the recipient member row's current state.
         A retry before verify changes nothing and reuses the session;
         once verify activates/renews the row, its period + updated_at
         advance, so the next legitimate purchase gets a fresh key. */
      idempotency: {
        memberId: req.userId!,
        rail: "membership",
        purchaseIntent: {
          tierId,
          creatorUserId: tier.user_id,
          recipientUserId,
          billingPeriod,
          amountCents,
          isGift,
          existingMember: existing
            ? {
                id: existing.id,
                status: existing.status,
                billingPeriod: existing.billing_period,
                currentPeriodStart: existing.current_period_start,
                currentPeriodEnd: existing.current_period_end,
                updatedAt: existing.updated_at,
              }
            : null,
        },
      },
    };
    const session = embeddedRequested
      ? await createPaymentCheckout({ ...checkoutInput, uiMode: "embedded" })
      : await createPaymentCheckout(checkoutInput);
    if (isGift) {
      await db.insert(fanMembershipGiftsTable).values({
        tier_id: tierId,
        creator_user_id: tier.user_id,
        purchaser_user_id: req.userId!,
        recipient_user_id: recipientUserId,
        stripe_session_id: session.sessionId,
        amount_cents: amountCents,
        billing_period: billingPeriod,
        status: "pending_payment",
      });
    }
    const checkoutUrl = "url" in session ? session.url : null;
    const clientSecret = "clientSecret" in session ? session.clientSecret : null;
    logger.info(
      { tierId, fanUserId: recipientUserId, amountCents, billingPeriod, isGift, sessionId: session.sessionId },
      "[memberships] checkout session created",
    );
    res.json({
      url: checkoutUrl,
      /* Embedded sessions have no hosted URL to hand back — the
         clientSecret is what the on-page <EmbeddedSessionCheckout>
         mounts (null on the hosted shape, mirroring
         routes/storefront.ts). */
      clientSecret,
      uiMode: embeddedRequested ? "embedded" : "hosted",
      sessionId: session.sessionId,
      amountCents,
      amountDollars: centsToDollars(amountCents),
      billingPeriod,
      isGift,
      testMode: isCheckoutTestMode(),
    });
  } catch (err) {
    logger.error({ err, tierId }, "[memberships] checkout failed");
    res.status(500).json({ error: "Could not start checkout. Try again in a moment." });
  }
});

/* ─── Membership settle (WEBHOOK-SETTLE, stack1200) ───────────────────
   ONE settle path takes a paid membership session to an active
   membership. Both completion paths run through it: the fan's
   return-verify (below) and the Stripe webhook (stripe-webhook.ts,
   keyed on purchase_kind "membership"). Before the webhook door
   existed, verify was the ONLY path — the webhook had no branch for
   these sessions, so a paid join fell through the dispatch to the
   credit-grant tail's "missing user_id" warning, and a fan who
   closed the tab after paying never became a member: money taken,
   no seat, no creator tell. Exactly-once is the session read-back +
   the stripe_session_id unique index: a webhook/verify race's loser
   reads the winner's row back as a duplicate (or throws on the
   unique index into the 500 shape, whose Stripe retry then reads
   the row back). Amounts, periods and gift handling are unchanged —
   the settle returns the very { status, body } verify always
   answered, so both doors speak identically. */

export interface MembershipSettleResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

/** Settle a paid membership checkout session (the join, gift join
    and past-due update-payment renewal all stamp the same
    purchase_kind). The caller asserts the session is paid (verify
    asks Stripe; the webhook trusts the signature-verified event)
    and names the acting user (verify: the signed-in purchaser; the
    webhook: the session metadata's purchaser — the ownership check
    below then trivially holds). */
export async function settleMembershipSession(
  session: Awaited<ReturnType<typeof retrieveCheckoutSession>>,
  opts: { actingUserId: string; fanEmailFallback?: string | null },
): Promise<MembershipSettleResult> {
  const sessionId = session.id;
  const meta = session.metadata ?? {};
  if (meta["purchase_kind"] !== "membership" || !meta["tier_id"] || !meta["fan_user_id"]) {
    return { httpStatus: 400, body: { error: "This session isn't a membership purchase." } };
  }
  if (meta["purchaser_user_id"] !== opts.actingUserId) {
    return { httpStatus: 403, body: { error: "This purchase doesn't belong to you." } };
  }
  const tierId = meta["tier_id"];
  const fanUserId = meta["fan_user_id"];
  const billingPeriod = meta["billing_period"] === "annual" ? "annual" : "monthly";
  const isGift = meta["is_gift"] === "true";

  const tier = await findTierById(tierId);
  if (!tier) {
    /* Paid, but the tier was deleted after payment — the membership
       can NEVER be recorded (Lane V3 F3). Refund automatically and
       say exactly what happened; the refund is claimed only when it
       landed. */
    const refunded = await refundCheckoutSessionPayment(session);
    logger.error({ sessionId, refunded }, "[memberships] verify: tier deleted after payment");
    return {
      httpStatus: 400,
      body: {
        error: refunded
          ? "The tier for this purchase no longer exists — your payment has been refunded in full."
          : "The tier for this purchase no longer exists. Your payment couldn't be refunded automatically — contact support and we'll make it right.",
        refunded,
      },
    };
  }
  const amountCents = session.amount_total ?? 0;
  /* Verify against the CHECKOUT-LOCKED amount (Lane V3 F4): the
     checkout wrote the charged amount into the session metadata, so
     a tier price change after purchase no longer rejects a correctly
     paid session. Sessions predating the lock fall back to the
     current price (the old behavior). */
  const lockedCents = Number(meta["amount_cents"]);
  const expectedCents =
    Number.isFinite(lockedCents) && lockedCents > 0 ? lockedCents : checkoutChargeCents(tier, billingPeriod);
  if (amountCents !== expectedCents) {
    logger.error({ sessionId, amountCents, expectedCents }, "[memberships] verify: amount mismatch");
    return { httpStatus: 400, body: { error: "The paid amount doesn't match this tier's price." } };
  }

  try {
    /* Idempotency: this session already produced a membership. */
    const bySession = await db
      .select()
      .from(fanMembersTable)
      .where(eq(fanMembersTable.stripe_session_id, sessionId))
      .limit(1);
    if (bySession[0]) {
      return { httpStatus: 200, body: { success: true, duplicate: true, membership: toMemberJson(bySession[0], tier.name) } };
    }

    const now = new Date();
    const values = {
      user_id: tier.user_id,
      tier_id: tierId,
      /* The label must identify the FAN, never the payer: for gifts the
         checkout email is the purchaser's, and reusing it would collide
         on the (tier_id, fan_label) unique index when the same person
         gifts the same tier to two different fans. */
      fan_label: isGift
        ? `fan:${fanUserId}`
        : (session.customer_details?.email ?? opts.fanEmailFallback ?? `fan:${fanUserId}`),
      fan_user_id: fanUserId,
      status: "active" as const,
      price_cents: amountCents,
      billing_period: billingPeriod,
      current_period_start: now,
      current_period_end: membershipPeriodEnd(billingPeriod, now),
      trial_ends_at: null,
      /* A verified payment ends any rest (#39) — the seat is active
         on a fresh period, not on pause-shifted time. */
      paused_at: null,
      paused_until: null,
      stripe_session_id: sessionId,
      external_ref: sessionId,
      is_gift: isGift,
      gifted_by_user_id: isGift ? opts.actingUserId : null,
      canceled_at: null,
      updated_at: now,
    };
    /* Trial conversion (or renewal of an expired/canceled seat) reuses
       the fan's existing row for the tier instead of duplicating it. */
    const existing = await findMemberForFan(tierId, fanUserId);
    let member: typeof fanMembersTable.$inferSelect;
    if (existing) {
      const [updated] = await db.update(fanMembersTable).set(values).where(eq(fanMembersTable.id, existing.id)).returning();
      member = updated!;
    } else {
      const [inserted] = await db.insert(fanMembersTable).values(values).returning();
      member = inserted!;
      // Public-API webhook (lane 20): brand-new paid member only (the
      // existing-row branch above is a conversion/renewal, not a join).
      // Fire-and-forget — never fails or rolls back the membership.
      emitNewMemberWebhook(tier.user_id, {
        memberId: member.id,
        tierId,
        fanUserId,
        status: member.status,
        priceCents: member.price_cents,
        billingPeriod: member.billing_period,
      });
      // Creator bell (stack900 A2): brand-new row only, same gate as
      // the webhook above — verify is where a PAID join lands, and a
      // paid join is a money event. A replayed verify answered
      // duplicate:true far above and never reaches this line.
      await notifyMembershipJoined({
        creatorUserId: tier.user_id,
        fanUserId,
        tierName: tier.name,
        joinKind: "paid",
      });
      // Stream overlays (stack900 C2): brand-new paid member — the
      // creator's stream overlay pops it too. Fire-and-forget.
      void emitOverlayMemberAlert(tier.user_id, fanUserId, tier.name);
    }
    if (isGift) {
      await db
        .update(fanMembershipGiftsTable)
        .set({ status: "active", member_id: member.id, amount_cents: amountCents, updated_at: now })
        .where(eq(fanMembershipGiftsTable.stripe_session_id, sessionId));
    }
    logger.info({ sessionId, memberId: member.id, amountCents }, "[memberships] membership activated");
    /* Discord role sync: activation / renewal / trial conversion all
       land here — grant (or re-grant) the tier role. */
    await enqueueDiscordRoleSync(fanUserId, tier.user_id, "membership_activated");
    return { httpStatus: 200, body: { success: true, duplicate: false, membership: toMemberJson(member, tier.name) } };
  } catch (err) {
    logger.error({ err, sessionId }, "[memberships] verify failed");
    return { httpStatus: 500, body: { error: "Payment confirmed but the membership couldn't be recorded. Contact support." } };
  }
}
/* POST /api/memberships/verify — the fan's return path from paid
   checkout to an active membership; the Stripe webhook settles the
   same session through the same settle when the fan never returns.
   Idempotent on the session id (unique index + read-back), and the
   session total must match the tier's computed charge for the
   period — a tampered or stale session never activates. */
router.post("/memberships/verify", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = verifySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "sessionId is required" });
    return;
  }
  const { sessionId } = parsed.data;

  let session: Awaited<ReturnType<typeof retrieveCheckoutSession>>;
  try {
    session = await retrieveCheckoutSession(sessionId);
  } catch {
    res.status(400).json({ error: "Could not retrieve this checkout session." });
    return;
  }
  if (session.payment_status !== "paid") {
    res.status(400).json({ error: "Payment has not been completed." });
    return;
  }
  const result = await settleMembershipSession(session, {
    actingUserId: req.userId!,
    fanEmailFallback: req.userEmail,
  });
  res.status(result.httpStatus).json(result.body);
});

/* POST /api/memberships/join-trial — start the 7-day free trial.
   No charge, no checkout: the membership is 'trialing' until trial end.
   It converts ONLY through a paid checkout + verify; otherwise it reads
   as expired. One trial per fan per tier, ever. */
router.post("/memberships/join-trial", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = joinTrialSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "tierId is required" });
    return;
  }
  const tier = await findTierById(parsed.data.tierId);
  if (!tier || tier.is_active !== "true") {
    res.status(404).json({ error: "Tier not found." });
    return;
  }
  if (!tier.trial_enabled || tier.price_cents <= 0) {
    res.status(400).json({ error: "TRIAL_NOT_AVAILABLE", message: "This tier doesn't offer a free trial." });
    return;
  }
  if (tier.user_id === req.userId) {
    res.status(400).json({ error: "A creator can't trial their own fan club." });
    return;
  }
  const existing = await findMemberForFan(tier.id, req.userId!);
  if (existing) {
    res.status(409).json({
      error: "TRIAL_ALREADY_USED",
      message: "You've already had a trial or membership on this tier — join with a paid plan to continue.",
    });
    return;
  }
  const now = new Date();
  const ends = trialEndDate(now);
  const [member] = await db
    .insert(fanMembersTable)
    .values({
      user_id: tier.user_id,
      tier_id: tier.id,
      fan_label: req.userEmail ?? `fan:${req.userId!}`,
      fan_user_id: req.userId!,
      status: "trialing",
      price_cents: tier.price_cents,
      billing_period: "monthly",
      current_period_start: now,
      current_period_end: ends,
      trial_ends_at: ends,
    })
    .returning();
  // Public-API webhook (lane 20): a trial start is a new member joining
  // (status "trialing", price as recorded). Fire-and-forget.
  emitNewMemberWebhook(tier.user_id, {
    memberId: member!.id,
    tierId: tier.id,
    fanUserId: req.userId!,
    status: "trialing",
    priceCents: tier.price_cents,
    billingPeriod: "monthly",
  });
  // Creator bell (stack900 A2): a trial start is a new join — a
  // social event (no money moved).
  await notifyMembershipJoined({
    creatorUserId: tier.user_id,
    fanUserId: req.userId!,
    tierName: tier.name,
    joinKind: "trial",
  });
  // Stream overlays (stack900 C2): a trial start is a join — the
  // creator's stream overlay pops it too. Fire-and-forget.
  void emitOverlayMemberAlert(tier.user_id, req.userId!, tier.name);
  /* Discord role sync: a trialing member holds the tier role. */
  void enqueueDiscordRoleSync(req.userId!, tier.user_id, "trial_started");
  res.status(201).json({
    membership: toMemberJson(member!, tier.name),
    trialDays: MEMBERSHIP_TRIAL_DAYS,
    chargedCents: 0,
  });
});

/* GET /api/memberships/mine — the fan's own view: memberships they hold,
   gifts they've sent, and gifts they've received — all honest states. */
router.get("/memberships/mine", requireAuth, publicApiLimiter, async (req, res) => {
  const me = req.userId!;
  const members = await db
    .select()
    .from(fanMembersTable)
    .where(eq(fanMembersTable.fan_user_id, me))
    .orderBy(desc(fanMembersTable.joined_at))
    .limit(200);
  const tierIds = [...new Set(members.map((m) => m.tier_id))];
  const tierNames = new Map<string, string>();
  const tierPauseOffered = new Map<string, boolean>();
  for (const id of tierIds) {
    const t = await findTierById(id);
    if (t) {
      tierNames.set(id, t.name);
      tierPauseOffered.set(id, t.pause_enabled);
    }
  }
  const giftsSent = await db
    .select()
    .from(fanMembershipGiftsTable)
    .where(eq(fanMembershipGiftsTable.purchaser_user_id, me))
    .orderBy(desc(fanMembershipGiftsTable.created_at))
    .limit(100);
  const giftsReceived = await db
    .select()
    .from(fanMembershipGiftsTable)
    .where(eq(fanMembershipGiftsTable.recipient_user_id, me))
    .orderBy(desc(fanMembershipGiftsTable.created_at))
    .limit(100);
  const giftJson = (g: typeof fanMembershipGiftsTable.$inferSelect) => ({
    id: g.id,
    tierId: g.tier_id,
    creatorUserId: g.creator_user_id,
    purchaserUserId: g.purchaser_user_id,
    recipientUserId: g.recipient_user_id,
    memberId: g.member_id,
    amountCents: g.amount_cents,
    amountDollars: centsToDollars(g.amount_cents),
    billingPeriod: g.billing_period,
    status: g.status,
    createdAt: g.created_at,
  });
  res.json({
    memberships: members.map((m) =>
      toMemberJson(m, tierNames.get(m.tier_id) ?? "Unknown tier", {
        tierPauseEnabled: tierPauseOffered.get(m.tier_id) ?? false,
      }),
    ),
    giftsSent: giftsSent.map(giftJson),
    giftsReceived: giftsReceived.map(giftJson),
  });
});

/* POST /api/memberships/mine/:memberId/cancel — the fan ends their OWN
   membership. Fan-scoped twin of the creator's PATCH /members/:id: the
   row must belong to the caller as the fan (fan_user_id), so a creator
   can't cancel a member through this door and a fan can't cancel
   anyone else's seat — both read as 404, never a leak. Memberships are
   one paid period at a time with NO auto-charge, so canceling ends the
   membership now: status canceled + canceled_at, the same end state the
   creator-side status rail writes (and what churn counts). A manual
   tracking row (fan_user_id null) has no fan to cancel it — the creator
   manages those from their members list. */
router.post("/memberships/mine/:memberId/cancel", requireAuth, publicApiLimiter, async (req, res) => {
  const rows = await db
    .select()
    .from(fanMembersTable)
    .where(
      and(
        eq(fanMembersTable.id, param(req.params.memberId)),
        eq(fanMembersTable.fan_user_id, req.userId!),
      ),
    )
    .limit(1);
  const member = rows[0];
  if (!member) {
    res.status(404).json({ error: "Membership not found." });
    return;
  }
  const effective = effectiveMemberStatus(member);
  if (effective === "canceled" || effective === "expired") {
    res.status(409).json({ error: "This membership has already ended." });
    return;
  }
  const [updated] = await db
    .update(fanMembersTable)
    .set({ status: "canceled", canceled_at: new Date(), paused_at: null, paused_until: null, updated_at: new Date() })
    .where(eq(fanMembersTable.id, member.id))
    .returning();
  const tier = await findTierById(member.tier_id);
  /* Discord role sync: canceling revokes the tier role. */
  void enqueueDiscordRoleSync(req.userId!, member.user_id, "membership_canceled");
  res.json({
    membership: toMemberJson(updated!, tier?.name, { tierPauseEnabled: tier?.pause_enabled ?? false }),
  });
});

/* ── Membership pause (#39) ─────────────────────────────────────────────
   Fan-scoped exactly like cancel/update-payment: the row must belong
   to the caller as the fan, so anyone else's seat reads 404. */

/** Load the caller's own member row (fan-scoped like cancel: anyone
 *  else's seat is indistinguishable from a missing one). */
async function findOwnMember(memberId: string, fanUserId: string) {
  const rows = await db
    .select()
    .from(fanMembersTable)
    .where(and(eq(fanMembersTable.id, memberId), eq(fanMembersTable.fan_user_id, fanUserId)))
    .limit(1);
  return rows[0] ?? null;
}

/* POST /api/memberships/mine/:memberId/pause { months: 1–3 } — the fan
   rests instead of cancelling. Only an effective-ACTIVE seat can pause:
   a past_due seat's rescue is dunning's card-update door (409 here, so
   the two never entangle), a trialing seat has nothing to rest from,
   and an ended seat has nothing to pause. The tier must offer pause
   (creator toggle, 403 when off). The response states the resume date
   plainly — the same date the fan saw in the confirm before tapping —
   because pauseResumeDate(now, months) is computed once here and the
   stored paused_until IS that value. Access sleeps from this write:
   every gate admits only effective trialing/active, and the stored
   status is now "paused". No charge moves and no period time burns:
   the period end shifts on resume by the time rested. */
router.post("/memberships/mine/:memberId/pause", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = pauseSchema.safeParse(req.body ?? {});
  if (!parsed.success || !isValidPauseMonths(parsed.data.months)) {
    res.status(400).json({
      error: "INVALID_PAUSE_MONTHS",
      message: `Pause runs ${PAUSE_MIN_MONTHS}–${PAUSE_MAX_MONTHS} months — pick 1, 2 or 3.`,
    });
    return;
  }
  const member = await findOwnMember(param(req.params.memberId), req.userId!);
  if (!member) {
    res.status(404).json({ error: "Membership not found." });
    return;
  }
  const effective = effectiveMemberStatus(member);
  if (member.status === "paused" || effective === "paused") {
    res.status(409).json({ error: "ALREADY_PAUSED", message: "This membership is already paused." });
    return;
  }
  if (effective !== "active") {
    res.status(409).json({
      error: "NOT_PAUSABLE",
      message:
        effective === "past_due"
          ? "This membership has a failed payment to fix first — pause is for memberships in good standing. Update your card and you're back, no pause needed."
          : "Only an active membership can pause.",
    });
    return;
  }
  const tier = await findTierById(member.tier_id);
  if (!tier) {
    res.status(404).json({ error: "The tier for this membership no longer exists." });
    return;
  }
  if (!tier.pause_enabled) {
    res.status(403).json({
      error: "PAUSE_NOT_OFFERED",
      message: "This creator doesn't offer pausing on this tier — cancelling is the way to end it for now.",
    });
    return;
  }
  const now = new Date();
  const resumesAt = pauseResumeDate(now, parsed.data.months);
  const [updated] = await db
    .update(fanMembersTable)
    .set({ status: "paused", paused_at: now, paused_until: resumesAt, updated_at: now })
    .where(eq(fanMembersTable.id, member.id))
    .returning();
  logger.info(
    { memberId: member.id, months: parsed.data.months, resumesAt: resumesAt.toISOString() },
    "[memberships] membership paused",
  );
  /* Discord role sync: a paused seat admits nowhere (fan-tier-gate),
     so its Discord role is revoked until resume. */
  void enqueueDiscordRoleSync(req.userId!, member.user_id, "membership_paused");
  res.json({
    membership: toMemberJson(updated!, tier.name, { tierPauseEnabled: tier.pause_enabled }),
    months: parsed.data.months,
    resumesAt: resumesAt.toISOString(),
  });
});

/* POST /api/memberships/mine/:memberId/resume — one tap back. The
   paid-period clock unfreezes: current_period_end shifts forward by
   exactly the time rested (capped at the stated resume date, matching
   the read-time auto-resume math in lib/membership-pause), so no paid
   time burned while resting and no renewal fell due during the rest.
   A seat whose stated resume date already passed reads active at read
   time; resuming it here performs the same shift as a write and
   answers 200, so the fan's tap always lands on the truth. A seat
   whose shifted period has ALSO run out reads expired — resume
   answers 409 and the honest door is a fresh join/renewal. */
router.post("/memberships/mine/:memberId/resume", requireAuth, publicApiLimiter, async (req, res) => {
  const member = await findOwnMember(param(req.params.memberId), req.userId!);
  if (!member) {
    res.status(404).json({ error: "Membership not found." });
    return;
  }
  if (member.status !== "paused") {
    res.status(409).json({ error: "NOT_PAUSED", message: "This membership isn't paused." });
    return;
  }
  const now = new Date();
  const effective = effectiveMemberStatus(member, now);
  if (effective === "expired") {
    res.status(409).json({
      error: "PAUSE_PERIOD_ENDED",
      message: "Your pause is over, but the paid period it was resting on has ended too — rejoin the tier to start a fresh period.",
    });
    return;
  }
  const tier = await findTierById(member.tier_id);
  const shiftMs = pauseElapsedMs(member, now);
  const [updated] = await db
    .update(fanMembersTable)
    .set({
      status: "active",
      current_period_end: member.current_period_end
        ? new Date(new Date(member.current_period_end).getTime() + shiftMs)
        : member.current_period_end,
      paused_at: null,
      paused_until: null,
      canceled_at: null,
      updated_at: now,
    })
    .where(eq(fanMembersTable.id, member.id))
    .returning();
  logger.info({ memberId: member.id, shiftMs }, "[memberships] membership resumed");
  /* Discord role sync: resume re-grants the tier role. */
  void enqueueDiscordRoleSync(req.userId!, member.user_id, "membership_resumed");
  res.json({
    membership: toMemberJson(updated!, tier?.name, { tierPauseEnabled: tier?.pause_enabled ?? false }),
  });
});

/* POST /api/memberships/mine/:memberId/update-payment — the fan's
   card-update door for a past-due membership. Fan-scoped exactly like
   cancel (anyone else's seat reads 404). Fan memberships hold no
   saved card and never auto-charge — a join is one paid period via a
   checkout session — so "update your card" honestly means: a fresh
   checkout for the same tier + period, presented embedded on this
   site by default (the fan enters the new card in the on-page form;
   card data goes straight to Stripe and never touches this site's
   servers), and the seat reactivates ONLY through the existing
   /memberships/verify once Stripe confirms the payment. The checkout
   is built with the identical metadata + amount-lock + idempotency
   shape as POST /memberships/checkout, so verify treats it as the
   renewal it is. A free tier has no payment to fix: it reactivates
   directly with a fresh period. Access state before payment is
   untouched — nothing here marks anything paid. */
router.post("/memberships/mine/:memberId/update-payment", requireAuth, publicApiLimiter, async (req, res) => {
  /* uiMode is the body's only optional field; a body that doesn't
     parse simply keeps the legacy hosted presentation. */
  const uiParsed = updatePaymentSchema.safeParse(req.body ?? {});
  const embeddedRequested =
    uiParsed.success && uiParsed.data.uiMode === "embedded" && isEmbeddedCheckoutEnabled();
  const rows = await db
    .select()
    .from(fanMembersTable)
    .where(
      and(
        eq(fanMembersTable.id, param(req.params.memberId)),
        eq(fanMembersTable.fan_user_id, req.userId!),
      ),
    )
    .limit(1);
  const member = rows[0];
  if (!member) {
    res.status(404).json({ error: "Membership not found." });
    return;
  }
  if (member.status !== "past_due") {
    res.status(409).json({
      error: "NOT_PAST_DUE",
      message: "This membership isn't past due — there's no failed payment to fix.",
    });
    return;
  }
  const tier = await findTierById(member.tier_id);
  if (!tier) {
    res.status(404).json({ error: "The tier for this membership no longer exists." });
    return;
  }
  const billingPeriod = member.billing_period === "annual" ? "annual" : "monthly";
  const amountCents = checkoutChargeCents(tier, billingPeriod);
  const now = new Date();

  /* Free tier: nothing to charge — reactivate honestly with a real period. */
  if (amountCents <= 0) {
    const [updated] = await db
      .update(fanMembersTable)
      .set({
        status: "active",
        current_period_start: now,
        current_period_end: membershipPeriodEnd(billingPeriod, now),
        trial_ends_at: null,
        canceled_at: null,
        updated_at: now,
      })
      .where(eq(fanMembersTable.id, member.id))
      .returning();
    /* Discord role sync: a free reactivation re-grants the tier role. */
    void enqueueDiscordRoleSync(req.userId!, member.user_id, "membership_reactivated");
    res.json({ free: true, membership: toMemberJson(updated!, tier.name) });
    return;
  }

  try {
    const baseUrl = checkoutBaseUrl(req);
    const checkoutInput: PaymentCheckoutInput = {
      amountCents,
      productName: `${tier.name} membership — ${billingPeriod}`,
      description: "Fan membership — payment update / renewal",
      successUrl: `${baseUrl}/memberships?creator=${tier.user_id}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${baseUrl}/memberships?creator=${tier.user_id}`,
      metadata: {
        purchase_kind: "membership",
        tier_id: tier.id,
        creator_user_id: tier.user_id,
        fan_user_id: req.userId!,
        purchaser_user_id: req.userId!,
        billing_period: billingPeriod,
        amount_cents: String(amountCents),
        is_gift: "false",
      },
      idempotency: {
        memberId: req.userId!,
        rail: "membership",
        purchaseIntent: {
          tierId: tier.id,
          creatorUserId: tier.user_id,
          recipientUserId: req.userId!,
          billingPeriod,
          amountCents,
          isGift: false,
          existingMember: {
            id: member.id,
            status: member.status,
            billingPeriod: member.billing_period,
            currentPeriodStart: member.current_period_start,
            currentPeriodEnd: member.current_period_end,
            updatedAt: member.updated_at,
          },
        },
      },
    };
    const session = embeddedRequested
      ? await createPaymentCheckout({ ...checkoutInput, uiMode: "embedded" })
      : await createPaymentCheckout(checkoutInput);
    const checkoutUrl = "url" in session ? session.url : null;
    const clientSecret = "clientSecret" in session ? session.clientSecret : null;
    logger.info(
      { memberId: member.id, tierId: tier.id, amountCents, billingPeriod, sessionId: session.sessionId },
      "[memberships] past-due update-payment checkout created",
    );
    res.json({
      url: checkoutUrl,
      /* Embedded sessions have no hosted URL — the clientSecret is
         what the on-page <EmbeddedSessionCheckout> mounts (null on
         the hosted shape, mirroring the join checkout above). */
      clientSecret,
      uiMode: embeddedRequested ? "embedded" : "hosted",
      sessionId: session.sessionId,
      amountCents,
      amountDollars: centsToDollars(amountCents),
      billingPeriod,
      testMode: isCheckoutTestMode(),
    });
  } catch (err) {
    logger.error({ err, memberId: member.id }, "[memberships] update-payment checkout failed");
    res.status(500).json({ error: "Could not start the payment update. Try again in a moment." });
  }
});

/* POST /api/memberships/ai-perks { niche, audienceSize, tierCount }
   → 200 { tiers: [{ name, priceDollars, perks[] }], creditsUsed, creditsRemaining }
   Paid: 1 credit. Charge-before-generate; refund on provider failure. */
router.post("/memberships/ai-perks", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = perkSuggestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid perk request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }

  /* Idempotency (CA-4): server-derived key from the ask; a landed
     replay is served the stored body verbatim + replayed: true
     BEFORE any funding — no charge, no provider call. */
  const idempotencyKey = buildChargeIdempotencyKey(
    "memberships-ai-perks", req.userId!, req.body?.idempotencyKey,
    parsed.data,
  );
  const durable = await findStoredGenerationResult("memberships-ai-perks", idempotencyKey, req.userId!);
  if (durable) {
    res.json({ ...durable, replayed: true });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < MEMBERSHIPS_AI_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to get AI tier suggestions.",
    });
    return;
  }
  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, MEMBERSHIPS_AI_CREDITS, {
      action: "Fan Memberships AI Perks",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to get AI tier suggestions.",
      });
      return;
    }
    throw err;
  }

  const { niche, audienceSize, tierCount } = parsed.data;

  try {
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        {
          role: "system",
          content:
            `You design fan-club membership tiers for independent creators. ` +
            `A creator gives their niche, audience size (starting = under 10k fans, ` +
            `growing = 10k-100k, established = 100k+), and how many tiers they want. ` +
            `Return tier structures that make sense: prices rise with audience size ` +
            `(starting: $3-$15/mo, growing: $5-$25/mo, established: $10-$50/mo), ` +
            `each tier strictly better than the last, perks concrete and deliverable ` +
            `(early access, behind-the-scenes, Q&As, shout-outs, exclusive drops — ` +
            `never vague "more content"). ` +
            `Return ONLY JSON: {"tiers": [{"name": "...", "priceDollars": <number>, ` +
            `"perks": ["...", "..."]}]}`,
        },
        {
          role: "user",
          content:
            `Design ${tierCount} membership tiers.\n` +
            `Niche: ${niche.trim()}\n` +
            `Audience size: ${audienceSize}`,
        },
      ],
      response_format: { type: "json_object" },
      max_completion_tokens: 1200,
    });

    const raw = completion.choices[0]?.message?.content ?? "{}";
    interface TierJson { name?: unknown; priceDollars?: unknown; perks?: unknown }
    let tiers: { name: string; priceDollars: number; perks: string[] }[] = [];
    try {
      const j = JSON.parse(raw) as { tiers?: unknown };
      if (Array.isArray(j.tiers)) {
        tiers = (j.tiers as TierJson[])
          .filter((t) => t && typeof t === "object")
          .map((t) => ({
            name: String(t.name ?? "").trim().slice(0, 60),
            priceDollars:
              typeof t.priceDollars === "number" && t.priceDollars >= 0 && t.priceDollars <= 999.99
                ? Math.round(t.priceDollars * 100) / 100
                : 5,
            perks: Array.isArray(t.perks)
              ? t.perks.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
                  .map((p) => p.trim().slice(0, 140)).slice(0, 10)
              : [],
          }))
          .filter((t) => t.name && t.perks.length > 0)
          .slice(0, 5);
      }
    } catch {
      /* fall through to the empty check below */
    }
    if (tiers.length === 0) {
      throw new Error("Model returned no usable tier suggestions");
    }

    const body = { tiers, creditsUsed: MEMBERSHIPS_AI_CREDITS, creditsRemaining };
    await storeGenerationResult("memberships-ai-perks", idempotencyKey, req.userId!, { ...body });
    res.json(body);
  } catch (err) {
    /* Provider failure after charging → refund, then report. */
    const refunded = await refundCreditsGuaranteed(req.userId!, MEMBERSHIPS_AI_CREDITS, {
      action: "Fan Memberships AI Perks — Refund (provider failed)",
    });
    /* Void only when the refund landed — a refunded retry charges
       fresh; an unrefunded key stays landed. */
    if (refunded) {
      await voidChargeIdempotencyKey(idempotencyKey).catch(() => {});
    }
    if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
      logger.warn({ err }, "[memberships] OpenAI rate limit / quota");
      res.status(503).json({ error: "The suggester is catching its breath — try again in a moment." });
      return;
    }
    logger.error({ err }, "[memberships] AI perk suggester failed");
    res.status(502).json({ error: "Couldn't generate tier suggestions — Visual Bucs refunded, try again." });
  }
});

export default router;
