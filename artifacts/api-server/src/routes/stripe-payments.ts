import { Router } from "express";
import Stripe from "stripe";
import { requireAuth } from "../middlewares/require-auth";
import { logger } from "../lib/logger";
import { publicApiLimiter } from "../lib/rate-limit";
import { fulfillCreditPurchase } from "../lib/payment-record";
import { countCompletedCreditPurchases, getPaymentHistory, getStripePaymentStatus } from "../lib/payment-record";
import {
  buildCheckoutSessionIdempotencyKey,
  createGuardedStripeClient,
  getStripeMode,
} from "../lib/stripe-client";
import { stripeTaxSessionFields, isStripeTaxEnabled } from "../lib/stripe-tax";
import { canBuyCreditPack, CREDIT_PACK_SALES_PAUSED_MESSAGE } from "../lib/credits";

const router = Router();

const PACK_MAP: Record<string, { envKey: string; credits: number; label: string }> = {
  "10":  { envKey: "STRIPE_PRICE_10_CREDITS",  credits: 1000,  label: "1,000 Visual Bucs"  },
  "50":  { envKey: "STRIPE_PRICE_50_CREDITS",  credits: 5000,  label: "5,000 Visual Bucs"  },
  "150": { envKey: "STRIPE_PRICE_150_CREDITS", credits: 15000, label: "15,000 Visual Bucs" },
  "500": { envKey: "STRIPE_PRICE_500_CREDITS", credits: 50000, label: "50,000 Visual Bucs" },
};

function getStripe(): Stripe {
  return createGuardedStripeClient();
}

/* Referral revenue share (25% of purchased credits to the referrer).
   The award is exactly-once by construction — referral_payouts carries
   UNIQUE(stripe_session_id) and only the insert winner pays — so EVERY
   fulfillment path calls it once the purchase is known complete:
   whichever path (webhook, this verify) completes first pays, and every
   later call is a no-op. Before this, only the webhook called it, and
   only when the webhook itself won the fulfillment claim — a purchase
   the buyer's browser verified first never paid the referrer at all
   (Pass 0, Oct 24 2026). Lazy import avoids a module cycle
   (routes/referrals reaches the payments ledger), and the call is fully
   guarded: a referral failure must never change the verify answer the
   buyer sees. */
async function awardReferralShare(
  userId: string,
  creditsAmount: number,
  stripeSessionId: string,
): Promise<void> {
  try {
    const { awardReferralPayout } = await import("./referrals");
    await awardReferralPayout(userId, creditsAmount, stripeSessionId);
  } catch (err) {
    logger.error(
      { err, userId, stripeSessionId },
      "checkout/verify: referral award attempt failed (non-fatal)"
    );
  }
}

function getBaseUrl(req?: import("express").Request): string {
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

/* ── GET /api/payments/config ── public server-config (W2-34) ──
   The push/config pattern (GET /api/push/config): a public, no-auth
   config read so FE surfaces can render mode-dependent copy from the
   SERVER's effective Stripe mode (lib/stripe-client getStripeMode —
   the W2-33 gate applied) instead of hardcoding it. Only the mode
   enum is exposed — never any part of the key. "unconfigured" is a
   real, honest answer: the FE treats it as unknown and falls back
   to the fail-safe test-mode wording — only an affirmative "live"
   suppresses the test-mode notes. */
router.get("/payments/config", (_req, res) => {
  const mode = getStripeMode();
  res.json({ mode, testMode: mode === "test" });
});

/* ── GET /api/stripe-status ── diagnostic, authenticated ──
   Requires auth: every hit triggers a live Stripe API call, so leaving it
   open is a quota-burn vector. Rate-limited as well. */
router.get("/stripe-status", requireAuth, publicApiLimiter, async (_req, res) => {
  const secretKey = process.env["STRIPE_SECRET_KEY"];
  const webhookSecret = process.env["STRIPE_WEBHOOK_SECRET"];
  const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const prices = {
    "10":  process.env["STRIPE_PRICE_10_CREDITS"],
    "50":  process.env["STRIPE_PRICE_50_CREDITS"],
    "150": process.env["STRIPE_PRICE_150_CREDITS"],
    "500": process.env["STRIPE_PRICE_500_CREDITS"],
  };

  const status = {
    secretKeyPresent: !!secretKey,
    /* Stripe Tax activation state (lib/stripe-tax.ts): false until
       the owner finishes the Dashboard/registration steps and sets
       STRIPE_TAX_ENABLED — checkout is unchanged while this is false. */
    stripeTaxEnabled: isStripeTaxEnabled(),
    secretKeyPrefix: secretKey ? secretKey.slice(0, 7) : null,
    webhookSecretPresent: !!webhookSecret,
    webhookSecretPrefix: webhookSecret ? webhookSecret.slice(0, 6) : null,
    serviceRoleKeyPresent: !!serviceRoleKey,
    prices: Object.fromEntries(
      Object.entries(prices).map(([k, v]) => [k, { present: !!v, prefix: v ? v.slice(0, 8) : null }])
    ),
    stripeReachable: false,
    stripeError: null as string | null,
  };

  if (secretKey) {
    try {
      const stripe = createGuardedStripeClient(secretKey);
      await stripe.paymentMethods.list({ limit: 1 });
      status.stripeReachable = true;
    } catch (err: unknown) {
      status.stripeError = (err as { message?: string })?.message ?? "unknown";
    }
  }

  res.json(status);
});

/* ── POST /api/create-checkout-session ── */
router.post("/create-checkout-session", requireAuth, async (req, res) => {
  const { pack } = req.body as { pack?: string };

  const packInfo = pack ? PACK_MAP[pack] : undefined;
  if (!packInfo) {
    res.status(400).json({ error: "Invalid pack size. Must be 10, 50, 150, or 500." });
    return;
  }

  /* Lockdown buy gate (ruling H-4): this endpoint's ONLY product is a
     credit pack (the pack branch above is the whole session), so the
     gate sits inside it — while the credit lockdown is on, a member
     who could not spend must not buy either. Creation only, before
     any Stripe object exists; /checkout/verify below stays ungated
     so an already-created session still delivers what was paid for. */
  if (!(await canBuyCreditPack(req.userId!))) {
    res.status(403).json({ error: CREDIT_PACK_SALES_PAUSED_MESSAGE });
    return;
  }

  const priceId = process.env[packInfo.envKey];
  if (!priceId) {
    res.status(500).json({
      error: `Stripe price ID not configured for the ${packInfo.label} pack. Add ${packInfo.envKey} to Replit Secrets.`,
    });
    return;
  }

  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (err) {
    logger.error({ err }, "create-checkout-session: Stripe client init failed");
    res.status(500).json({ error: "Stripe is not configured. Add STRIPE_SECRET_KEY to Replit Secrets." });
    return;
  }

  /* Purchase sequence for the session idempotency key. Before the
     grant is recorded, a double-submit still sees this same count and
     Stripe reuses the original session; after the grant lands, the
     count advances and a genuinely new purchase gets a fresh key. If
     the sequence can't be read, fail closed rather than mint a session
     whose duplicate cannot be recognized. */
  let completedPurchaseCount: number;
  try {
    completedPurchaseCount = await countCompletedCreditPurchases(req.userId!, packInfo.label);
  } catch (err) {
    logger.error({ err, userId: req.userId }, "create-checkout-session: purchase sequence read failed");
    res.status(500).json({ error: "Could not start checkout safely. Please try again." });
    return;
  }
  const idempotencyKey = buildCheckoutSessionIdempotencyKey({
    memberId: req.userId!,
    rail: "credit-pack",
    purchaseIntent: {
      priceId,
      credits: packInfo.credits,
      completedPurchaseCount,
    },
  });

  try {
    const baseUrl = getBaseUrl(req);
    logger.info({ userId: req.userId, pack: packInfo.label, priceId, baseUrl }, "Creating checkout session");

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      /* Stripe Tax (lib/stripe-tax.ts): empty while STRIPE_TAX_ENABLED
         is off. Price-ID line: the pack Product's tax code is set in
         the Dashboard at activation — there is no per-line field. */
      ...stripeTaxSessionFields(),
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${baseUrl}/dashboard?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/pricing?payment=cancelled`,
      metadata: {
        user_id: req.userId!,
        credit_pack: packInfo.label,
        credits_amount: String(packInfo.credits),
      },
    }, { idempotencyKey });

    logger.info({ userId: req.userId, pack: packInfo.label }, "Checkout session created");
    res.json({ url: session.url });
  } catch (err: unknown) {
    const stripeMsg = (err as { message?: string })?.message ?? "Unknown error";
    logger.error({ err, stripeMsg }, "create-checkout-session: Stripe API call failed");
    res.status(500).json({ error: `Stripe error: ${stripeMsg}` });
  }
});

/* ── POST /api/checkout/verify ── */
router.post("/checkout/verify", requireAuth, async (req, res) => {
  const { sessionId } = req.body as { sessionId?: string };

  if (!sessionId || typeof sessionId !== "string") {
    res.status(400).json({ error: "sessionId is required" });
    return;
  }

  if (!process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
    const msg = "Missing SUPABASE_SERVICE_ROLE_KEY. Add it to Replit Secrets so Stripe payments can update credits securely.";
    logger.error(msg);
    res.status(500).json({ error: msg });
    return;
  }

  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (err) {
    logger.error({ err }, "checkout/verify: Stripe client init failed");
    res.status(500).json({ error: "Stripe is not configured." });
    return;
  }

  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
    logger.info({ sessionId, paymentStatus: session.payment_status }, "checkout/verify: payment verified");
  } catch (err) {
    logger.error({ err, sessionId }, "checkout/verify: failed to retrieve session from Stripe");
    res.status(400).json({ error: "Could not retrieve checkout session." });
    return;
  }

  if (session.payment_status !== "paid") {
    res.status(400).json({ error: "Payment has not been completed." });
    return;
  }

  const metaUserId = session.metadata?.user_id ?? session.metadata?.userId;
  const metaCredits = session.metadata?.credits_amount ?? session.metadata?.credits;
  const metaPack = session.metadata?.credit_pack ?? session.metadata?.pack ?? "";

  logger.info({ metaUserId, metaCredits, metaPack, sessionId }, "checkout/verify: metadata read");

  if (metaUserId !== req.userId) {
    logger.error({ metaUserId, reqUserId: req.userId, sessionId }, "checkout/verify: user_id mismatch");
    res.status(403).json({ error: "Session does not belong to this user." });
    return;
  }

  logger.info({ userId: req.userId }, "checkout/verify: user_id found and matched");

  const creditsToAdd = parseInt(metaCredits ?? "0", 10);
  if (!creditsToAdd || creditsToAdd <= 0) {
    logger.error({ metaCredits, sessionId }, "checkout/verify: invalid credits_amount in metadata");
    res.status(400).json({ error: "No valid Visual Buc amount found in this session." });
    return;
  }

  logger.info({ creditsToAdd }, "checkout/verify: credits_amount found");

  /* ── Grant via insert-first claiming (P0-9) ─────────────────────────────
     The old check-then-insert raced with the Stripe webhook: both could
     pass isPaymentAlreadyRecorded and double-grant. fulfillCreditPurchase()
     claims atomically — only the winner grants. */
  try {
    const result = await fulfillCreditPurchase({
      idempotencyKey: sessionId,
      stripePaymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : null,
      userId: req.userId!,
      creditPack: metaPack,
      creditsAmount: creditsToAdd,
      amountTotal: session.amount_total,
      currency: session.currency,
    });

    if (result.outcome === "duplicate") {
      logger.info({ sessionId, userId: req.userId }, "checkout/verify: duplicate payment — already completed");
      // The purchase is complete; if the completing path never ran the
      // referral award (e.g. it predates the award-on-verify fix), this
      // pays it — otherwise a no-op under the payout's UNIQUE key.
      await awardReferralShare(req.userId!, creditsToAdd, sessionId);
      res.json({ success: true, duplicate: true, added: creditsToAdd, pack: metaPack });
      return;
    }
    if (result.outcome === "inflight") {
      logger.warn({ sessionId, userId: req.userId }, "checkout/verify: grant in flight elsewhere");
      res.status(409).json({ error: "Payment is being processed. Please wait a moment and refresh." });
      return;
    }

    logger.info(
      { userId: req.userId, creditsToAdd, pack: metaPack, sessionId, newCredits: result.newCredits },
      "checkout/verify: credits applied successfully"
    );
    await awardReferralShare(req.userId!, creditsToAdd, sessionId);
    res.json({ success: true, credits: result.newCredits, added: creditsToAdd, pack: metaPack });
  } catch (err: unknown) {
    logger.error({ err, userId: req.userId }, "checkout/verify: credit grant failed");
    /* Reconcile before answering (D6): the webhook may have completed
       this payment while our grant attempt failed — "completed" is only
       set after credits land, so report the granted state, never a
       failure the member didn't have. When the grant genuinely hasn't
       landed, say exactly that much truth: the payment went through
       (the session was verified paid above) and the grant is still
       pending — the row is marked failed/processing and the webhook's
       Stripe retries or a later verify reclaim and complete it. Never
       quote the internal error to the member. */
    const status = await getStripePaymentStatus(sessionId).catch(() => null);
    if (status === "completed") {
      logger.info({ sessionId, userId: req.userId }, "checkout/verify: grant failed locally but payment already completed elsewhere");
      await awardReferralShare(req.userId!, creditsToAdd, sessionId);
      res.json({ success: true, duplicate: true, added: creditsToAdd, pack: metaPack });
      return;
    }
    res.status(500).json({
      error:
        "Your payment went through, but your Visual Bucs are still being applied. " +
        "They should appear within a few minutes — refresh your balance, and if they're still missing, contact support.",
    });
  }
});

/* ── GET /api/payments/history ── */
router.get("/payments/history", requireAuth, async (req, res) => {
  try {
    const history = await getPaymentHistory(req.userId!);
    res.json({ payments: history });
  } catch (err: unknown) {
    const msg = (err as { message?: string })?.message ?? "unknown";
    logger.error({ err, msg, userId: req.userId }, "payments/history: query failed");
    res.status(500).json({ error: "Could not load payment history." });
  }
});

export default router;
