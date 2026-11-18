import { Router, type Request, type Response } from "express";
import { z } from "zod";
import Stripe from "stripe";
import { db, creatorHostingTable, creatorProfilesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { HOSTING_PLAN, HOSTING_INCLUDED_WITH_TIER, hostingPriceUsdPerMonth, hostingPriceConfigured } from "../lib/platform-fees";
import { resolveHostingEntitlement, resolvePaidPlan } from "../lib/profile-website";
import { buildCheckoutSessionIdempotencyKey, createGuardedStripeClient, fingerprintStripeRequestParams } from "../lib/stripe-client";
import { getOrCreateStripeCustomerForUser } from "../lib/creator-stripe-customer";
import { stripeTaxSessionFields } from "../lib/stripe-tax";

/* ── Hosting plan (Stack 3, item 8) ──────────────────────────────────────
   ONE plan packaged on the creator-tiers chassis: custom domain + clean
   branding (the paid state of the branding rule) + the profile page as
   the creator's website, hosted by us. Stripe subscription, TEST mode
   only — same rails, same refusal of live keys as creator-tiers.ts.

     GET  /creator-hosting/plan      public catalog (honest availability)
     GET  /creator-hosting/me        caller's entitlement (auth)
     POST /creator-hosting/checkout  Stripe TEST subscription (auth)

   PRICE RULED BY OWNER (by delegation) 2026-10-27: $9/mo standalone
   (HOSTING_PRICE_USD_PER_MONTH in lib/platform-fees), and INCLUDED with
   Creator Elite while subscribed — Elite members are entitled with no
   second charge and checkout refuses to sell them the plan. Checkout
   charges through STRIPE_PRICE_HOSTING; until that TEST price id is
   configured, checkout honestly refuses rather than faking a charge.
   Standalone entitlement lands in creator_hosting via the Stripe
   webhook (kind "creator_hosting"); Elite inclusion resolves live from
   the creator's tier (lib/profile-website.ts).

   EMBEDDED (Stack-200 wave, money census item 5): checkout is an
   EMBEDDED Checkout Session (ui_mode "embedded_page") — the buyer
   pays on /creator-pricing and never leaves the site (owner law,
   2026-10-26). There is no hosted URL path: the route answers a
   clientSecret, and completion returns to
   /creator-pricing?hosting=return&session_id=… where the door
   re-reads /me. The webhook sync is untouched — an embedded session
   completes with the same metadata kind, so
   handleHostingCheckoutCompleted lands the entitlement exactly as
   before.

   C-39 (Stack 400): the rail originally sent ui_mode "embedded" —
   a value Stripe has retired. The staging deploy log (Nov 8) proved
   every live attempt died in the session create with
   StripeInvalidRequestError, param ui_mode: "The ui_mode value
   'embedded' is no longer supported. Use 'embedded_page' instead."
   "embedded_page" is Stripe's current documented value for this
   session shape (the same value lib/stripe-checkout.ts already
   sends). The failure stayed invisible in tests because the suite's
   Stripe double accepted any params unconditionally; the suite now
   carries an acceptance-faithful double (profile-hosting.test.ts)
   whose ui_mode rule is written from Stripe's current API docs.
   Failure answers also carry a distinguishing `code` per segment
   (CHECKOUT_STATE_READ_FAILED / CHECKOUT_CUSTOMER_RESOLVE_FAILED /
   CHECKOUT_SESSION_FAILED) so a walk can name the failing segment
   without a log dive; the client copy stays the same house words
   and never carries the provider's name or raw error.   */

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

/** The durable hosting state a hosting purchase intent carries. */
interface HostingSubscriptionState {
  status: string;
  currentPeriodEnd: Date | null;
  stripeSubscriptionId: string | null;
}

/**
 * Deterministic Stripe idempotency key for a hosting checkout. Same
 * member + price + pre-purchase hosting state ⇒ the same key (a retry
 * reuses the session); once the webhook sync has recorded/advanced
 * the creator_hosting row, the state differs ⇒ fresh key.
 */
export function buildHostingCheckoutKey(args: {
  userId: string;
  priceId: string;
  current: HostingSubscriptionState | null;
  /** The exact session parameters this key guards (the success /
   *  cancel URLs carry the caller's returnTo), folded in as a
   *  fingerprint: the key identifies the request, not just the
   *  hosting state — a parameter change under a reused key is what
   *  Stripe refuses. */
  requestParams?: unknown;
}): string {
  return buildCheckoutSessionIdempotencyKey({
    memberId: args.userId,
    rail: "creator-hosting",
    purchaseIntent: {
      priceId: args.priceId,
      currentHosting: args.current,
    },
    requestFingerprint:
      args.requestParams === undefined ? undefined : fingerprintStripeRequestParams(args.requestParams),
  });
}

interface HostingPlanDto {
  name: string;
  tagline: string;
  features: Array<{ label: string; detailsUrl: string }>;
  /** The ruled standalone price — $9/mo (owner ruling 2026-10-27). */
  priceUsdPerMonth: number;
  /** The tier that includes Hosting at no extra charge. */
  includedWithTier: string;
  priceConfigured: boolean;
  available: boolean;
}

function hostingPlanDto(): HostingPlanDto {
  const configured = hostingPriceConfigured();
  return {
    name: HOSTING_PLAN.name,
    tagline: HOSTING_PLAN.tagline,
    features: HOSTING_PLAN.features,
    priceUsdPerMonth: hostingPriceUsdPerMonth(),
    includedWithTier: HOSTING_INCLUDED_WITH_TIER,
    priceConfigured: configured,
    available: configured,
  };
}

/* ── GET /creator-hosting/plan — public ── */
router.get("/creator-hosting/plan", publicApiLimiter, (_req, res) => {
  const plan = hostingPlanDto();
  res.json({
    plan,
    note: plan.available
      ? "Test mode only — no real charge."
      : `Hosting is $${plan.priceUsdPerMonth}/mo — and it's included with Creator Elite. Checkout for this plan isn't switched on yet.`,
  });
});

/* ── GET /creator-hosting/me — auth ── */
router.get("/creator-hosting/me", requireAuth, async (req, res) => {
  try {
    const [profile] = await db
      .select({ id: creatorProfilesTable.id })
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.userId, req.userId!))
      .limit(1);
    if (!profile) {
      res.status(404).json({ error: "NO_PROFILE", message: "Create your creator profile first — Hosting runs your page." });
      return;
    }
    const hosting = await resolveHostingEntitlement(profile.id, req.userId!);
    const paidPlan = await resolvePaidPlan(profile.id, req.userId!);
    res.json({
      hostingEntitled: hosting.entitled,
      hostingStatus: hosting.status,
      /* "hosting" = own Hosting subscription; "elite" = included with
         Creator Elite (no separate Hosting charge). */
      hostingSource: hosting.source,
      includedWithElite: hosting.source === "elite",
      currentPeriodEnd: hosting.currentPeriodEnd,
      /* Clean branding is the paid state from ANY paid source — a Pro or
         Elite creator already has it without buying Hosting. */
      cleanBranding: paidPlan,
      plan: hostingPlanDto(),
    });
  } catch (err) {
    req.log.error({ err }, "creator-hosting GET (me) error");
    res.status(500).json({ error: "Couldn't load your hosting state. Try again." });
  }
});

/* ── POST /creator-hosting/checkout — auth, TEST mode ── */
const checkoutSchema = z.object({
  returnTo: z
    .string()
    .max(200)
    .refine((s) => s.startsWith("/") && !s.startsWith("//"), {
      message: "returnTo must be a same-site path",
    })
    .optional(),
});

router.post("/creator-hosting/checkout", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = checkoutSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid checkout request.", details: parsed.error.issues });
    return;
  }

  const [profile] = await db
    .select({ id: creatorProfilesTable.id })
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, req.userId!))
    .limit(1);
  if (!profile) {
    res.status(404).json({ error: "NO_PROFILE", message: "Create your creator profile first — Hosting runs your page." });
    return;
  }

  /* Entitlement first: an entitled creator is never sold the plan —
     Elite members most of all, since Hosting is included with their
     plan and a second charge is exactly what the ruling forbids. */
  const existing = await resolveHostingEntitlement(profile.id, req.userId!);
  if (existing.entitled && existing.source === "elite") {
    res.status(409).json({
      error: "HOSTING_INCLUDED_WITH_ELITE",
      message: "Hosting is included with your Creator Elite plan — there's no separate charge for it.",
    });
    return;
  }
  if (existing.entitled) {
    res.status(409).json({
      error: "ALREADY_HOSTED",
      message: "Your page is already on the Hosting plan — no need to buy it twice.",
    });
    return;
  }

  if (!hostingPriceConfigured()) {
    res.status(503).json({
      error: "HOSTING_CHECKOUT_UNAVAILABLE",
      message: "Hosting checkout isn't switched on yet — nothing was charged.",
    });
    return;
  }

  let stripe: Stripe;
  try {
    stripe = getTestStripe();
  } catch (err) {
    logger.error({ err }, "creator-hosting checkout: Stripe unavailable");
    /* The raw message is an internal config error (it names the provider
       and key modes) — the client gets house copy instead. */
    res.status(500).json({ error: "Checkout isn't available right now." });
    return;
  }

  const priceId = process.env[HOSTING_PLAN.priceIdEnv]!;

  /* Purchase intent for the session idempotency key: the profile's
     durable hosting state (the creator_hosting row the webhook sync
     maintains), read directly so a read failure fails closed instead
     of minting a session whose duplicate cannot be recognized. A
     double-submit before the sync lands still sees this same state,
     so Stripe reuses the original session; once the row records the
     subscription, the state has advanced and a later purchase gets a
     fresh key. */
  let currentHosting: HostingSubscriptionState | null;
  try {
    const [row] = await db
      .select({
        status: creatorHostingTable.status,
        currentPeriodEnd: creatorHostingTable.currentPeriodEnd,
        stripeSubscriptionId: creatorHostingTable.stripeSubscriptionId,
      })
      .from(creatorHostingTable)
      .where(eq(creatorHostingTable.profileId, profile.id))
      .limit(1);
    currentHosting = row ?? null;
  } catch (err) {
    logger.error({ err, userId: req.userId }, "creator-hosting checkout: hosting state read failed");
    res.status(500).json({ error: "Checkout couldn't start — try again in a moment.", code: "CHECKOUT_STATE_READ_FAILED" });
    return;
  }
  /* One Stripe customer per user (payfix upgrade-path): hosting shares
     the SAME customer as the tier subscription — never a second one.
     The customer is part of the session parameters, so it is resolved
     before the parameters — and therefore before the idempotency key
     that fingerprints them — are built. */
  let customerId: string;
  try {
    customerId = await getOrCreateStripeCustomerForUser(stripe, {
      userId: req.userId!,
      profileId: profile.id,
      email: req.userEmail,
    });
  } catch (err) {
    logger.error({ err, userId: req.userId }, "creator-hosting checkout: customer resolve failed");
    res.status(500).json({ error: "Checkout couldn't start — try again in a moment.", code: "CHECKOUT_CUSTOMER_RESOLVE_FAILED" });
    return;
  }

  const back = parsed.data.returnTo ?? "/creator-pricing";
  const baseUrl = getBaseUrl(req);
  try {
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "subscription",
      customer: customerId,
      /* Embedded (owner law: never leave the site) — the session
         renders inside /creator-pricing via EmbeddedSessionCheckout
         and completion returns there with the session id; there is
         no success_url/cancel_url pair and no hosted URL to send
         anyone to. ui_mode is "embedded_page", Stripe's current
         documented value for this shape — the retired "embedded"
         value is rejected by the API (C-39, proven in the staging
         deploy log Nov 8). */
      ui_mode: "embedded_page",
      /* Stripe Tax (lib/stripe-tax.ts): empty while STRIPE_TAX_ENABLED
         is off. Price-ID line: the hosting Product's tax code + the
         Price's tax behavior are set in the Dashboard at activation. */
      ...stripeTaxSessionFields(),
      line_items: [{ price: priceId, quantity: 1 }],
      return_url: `${baseUrl}/creator-pricing?hosting=return&session_id={CHECKOUT_SESSION_ID}&returnTo=${encodeURIComponent(back)}`,
      metadata: { kind: "creator_hosting", user_id: req.userId!, profile_id: profile.id },
      subscription_data: { metadata: { kind: "creator_hosting", user_id: req.userId!, profile_id: profile.id } },
    };
    const idempotencyKey = buildHostingCheckoutKey({
      userId: req.userId!,
      priceId,
      current: currentHosting,
      requestParams: sessionParams,
    });
    const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey });
    if (!session.client_secret) throw new Error("Embedded checkout session did not return a client secret");
    logger.info({ userId: req.userId, sessionId: session.id }, "hosting checkout session created (embedded)");
    res.json({ clientSecret: session.client_secret, sessionId: session.id, uiMode: "embedded_page" });
  } catch (err) {
    const msg = (err as { message?: string })?.message ?? "unknown";
    logger.error({ err, msg }, "creator-hosting checkout: Stripe session failed");
    /* House copy law: the client never sees the payment provider's name
       (or its raw error text — that stays in the log line above). The
       `code` names the segment for support/walks without leaking any
       of that (C-39). */
    res.status(502).json({ error: "Checkout couldn't start — try again in a moment.", code: "CHECKOUT_SESSION_FAILED" });
  }
});

export default router;
