import { Router, type Request } from "express";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import type Stripe from "stripe";
import { db } from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { requireAdmin } from "./admin";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import {
  buildCheckoutSessionIdempotencyKey,
  createGuardedStripeClient,
  fingerprintStripeRequestParams,
} from "../lib/stripe-client";
import { isEmbeddedCheckoutEnabled } from "../lib/embedded-checkout";
import {
  STUDIO_GEAR_PRODUCTS,
  STUDIO_GEAR_FULFILLMENT,
  studioGearTestMode,
  studioGearStripeConfigured,
  gearPriceCents,
  gearProductById,
  validateGearSelection,
  initialGearOrderState,
  canTransitionProof,
  canTransitionGearStatus,
  gearOrderIsTerminal,
  gearOrderStatusFor,
  productionAllowed,
  type GearProductId,
  type GearVariant,
  type StudioGearOrderStatus,
  type StudioGearProofStatus,
} from "../lib/studio-gear";

/* ─── Studio Gear rail — Branding Shop studio-gear line ──────────────────
   Owner ruling, Oct 25 2026 (prices in lib/studio-gear.ts — ruled, never
   invented). Made-to-order partners only, NO inventory, partner ships
   direct. Every creator-custom piece is proof-gated: production starts
   only after the buyer approves the design proof AND the order is paid.

   PAYMENT (W2-35, on the house embedded rail — owner law 2026-10-26:
   checkout stays ON SITE, never a Stripe-hosted redirect):
     - When a Stripe key is configured, POST /studio-gear/checkout
       creates a real embedded Checkout Session (ui_mode
       "embedded_page", the membership-gifts / branding-shop shape)
       and binds its id to the order — it does NOT mark the order
       paid. Paid truth is established ONLY by POST /studio-gear/verify
       and the Stripe webhook (metadata kind "studio_gear_order"),
       which both run the same settleStudioGearSession below: a paid
       session, the buyer's own session, an amount that matches the
       server-recomputed total, and a guarded paid=false flip so
       verify + webhook + replays land exactly once.
     - When NO key is configured, the rail is in test mode
       (studioGearTestMode() in lib/studio-gear.ts — the ONE mode
       source for API + FE) and checkout keeps the original simulated
       completion that stamps a `test_…` session id. That completion
       exists ONLY on that no-key test-mode branch: a configured rail
       that fails to create a session fails closed, never fake-paid.
     - Live keys are still refused by createGuardedStripeClient in
       this stack (the launch flip is its own item); testMode follows
       the key mode automatically when that flip lands.

   Order flow:
     POST /studio-gear/orders            place order (FREE intake)
     POST /studio-gear/checkout          embedded session (configured)
                                         or simulated completion (test)
     POST /studio-gear/verify            paid session → order paid
     POST /admin/studio-gear/orders/:id/proof/send    team relays the
                                         partner's proof → proof_sent
     POST /studio-gear/orders/:id/proof/approve       buyer approves →
                                         in_production once paid
     POST /studio-gear/orders/:id/proof/request-revision  buyer sends it
                                         back with a note → proof_pending
     POST /admin/studio-gear/orders/:id/status  team relays partner
                                         fulfillment → shipped/delivered/
                                         canceled (state-machine guarded)
     GET  /admin/studio-gear/orders      team's relay queue (with the
                                         shipping contact the buyer view
                                         never exposes)
     GET  /studio-gear/orders            my orders
     GET  /studio-gear/catalog           the ruled catalog (public) */

/* Terminal orders never move again: a canceled order must not be paid
   back to life at checkout or revived by a proof action. */
function refuseIfTerminal(order: GearOrderRow, res: import("express").Response): boolean {
  if (gearOrderIsTerminal(order.status as StudioGearOrderStatus)) {
    res.status(400).json({
      error: `This order is ${order.status} — a finished order cannot move again.`,
    });
    return true;
  }
  return false;
}

const router = Router();

const PRODUCT_IDS = STUDIO_GEAR_PRODUCTS.map((p) => p.id) as [
  GearProductId,
  ...GearProductId[],
];

const orderItemSchema = z.object({
  product: z.enum(PRODUCT_IDS),
  variant: z.enum(["house", "custom"]),
  option: z.string().min(1).max(20),
  qty: z.number().int().min(1).max(99),
  /* Creator-custom spec fields — the artwork / words the proof is built
     from. Required (at least one) for custom items; ignored for house. */
  customText: z.string().max(200).optional(),
  specNotes: z.string().max(1000).optional(),
  artworkUrl: z.string().url().max(2000).optional(),
});

const orderSchema = z.object({
  items: orderItemSchema.array().min(1, "Your cart is empty.").max(20),
  name: z.string().min(1, "Name is required.").max(120),
  email: z.string().email("Enter a valid email.").max(200),
  address: z.string().min(1, "Address is required.").max(300),
  city: z.string().min(1, "City is required.").max(120),
  state: z.string().min(1, "State is required.").max(120),
  zip: z.string().min(1, "ZIP is required.").max(30),
});

interface GearOrderRow {
  id: string;
  items: Array<{
    product: GearProductId;
    variant: GearVariant;
    option: string;
    qty: number;
    unitPriceCents: number;
    customText?: string;
    specNotes?: string;
    artworkUrl?: string;
  }>;
  total_cents: number;
  status: string;
  proof_status: StudioGearProofStatus;
  proof_url: string | null;
  proof_note: string | null;
  paid: boolean;
  test_mode: boolean;
  email?: string;
  stripe_session_id?: string | null;
  created_at: string;
}

function presentOrder(r: GearOrderRow) {
  return {
    id: r.id,
    items: r.items,
    totalCents: r.total_cents,
    status: r.status,
    proofStatus: r.proof_status,
    proofUrl: r.proof_url,
    proofNote: r.proof_note,
    paid: r.paid,
    testMode: r.test_mode,
    createdAt: r.created_at,
  };
}

async function selectOrder(
  orderId: string,
  userId?: string,
): Promise<GearOrderRow | undefined> {
  const result = userId
    ? await db.execute(sql`
        SELECT id, items, total_cents, status, proof_status, proof_url,
               proof_note, paid, test_mode, email, stripe_session_id, created_at
        FROM studio_gear_orders
        WHERE id = ${orderId} AND user_id = ${userId}
        LIMIT 1
      `)
    : await db.execute(sql`
        SELECT id, items, total_cents, status, proof_status, proof_url,
               proof_note, paid, test_mode, email, stripe_session_id, created_at
        FROM studio_gear_orders
        WHERE id = ${orderId}
        LIMIT 1
      `);
  return result.rows[0] as unknown as GearOrderRow | undefined;
}

/* ── The house embedded rail (shared with branding-shop / gifts) ─────── */
function getStripe(): Stripe {
  return createGuardedStripeClient(undefined, { timeout: 15_000, maxNetworkRetries: 1 });
}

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

/** Deterministic Stripe idempotency key for a gear checkout: the same
    member + order + total + exact session parameters always produce
    the same key (a retry reuses the original session); any parameter
    change mints a fresh key instead of hitting Stripe's
    same-key/different-parameters refusal. */
export function buildStudioGearCheckoutKey(args: {
  userId: string;
  orderId: string;
  totalCents: number;
  requestParams?: unknown;
}): string {
  return buildCheckoutSessionIdempotencyKey({
    memberId: args.userId,
    rail: "studio-gear-order",
    purchaseIntent: { orderId: args.orderId, totalCents: args.totalCents },
    requestFingerprint:
      args.requestParams === undefined
        ? undefined
        : fingerprintStripeRequestParams(args.requestParams),
  });
}

export interface StudioGearSettleResult {
  found: boolean;
  duplicate?: boolean;
  httpStatus: number;
  orderId?: string;
  status?: string;
  error?: string;
}

/* ── settleStudioGearSession — the ONLY door that marks a real-rail
   gear order paid. Verify and the Stripe webhook both run it, exactly
   like the membership / gift rails run their settles from both doors.
   Truth required, in order: the session names a gear order and its
   buyer; the session is paid; the paid amount equals the order's
   server-recomputed total. The flip itself is guarded on paid=false
   (and non-terminal), so concurrent verify + webhook deliveries and
   replays land exactly once — the loser reads back the paid row and
   answers duplicate. */
export async function settleStudioGearSession(
  session: {
    id: string;
    payment_status?: string | null;
    amount_total?: number | null;
    metadata?: Record<string, string> | null;
  },
  opts?: { actingUserId?: string },
): Promise<StudioGearSettleResult> {
  const meta = session.metadata ?? {};
  const orderId = meta["studio_gear_order_id"];
  if (meta["kind"] !== "studio_gear_order" || !orderId) {
    return { found: false, httpStatus: 400, error: "This session isn't a studio gear purchase." };
  }
  if (opts?.actingUserId && meta["user_id"] !== opts.actingUserId) {
    return { found: false, httpStatus: 403, error: "This purchase doesn't belong to you." };
  }
  if (session.payment_status !== undefined && session.payment_status !== null && session.payment_status !== "paid") {
    return { found: false, httpStatus: 400, error: "Payment has not been completed." };
  }
  const order = await selectOrder(orderId);
  if (!order) return { found: false, httpStatus: 404, error: "Order not found." };
  if (session.amount_total != null && session.amount_total !== order.total_cents) {
    return { found: true, httpStatus: 400, orderId: order.id, error: "The paid amount doesn't match this order." };
  }
  if (order.paid) {
    return { found: true, duplicate: true, httpStatus: 200, orderId: order.id, status: order.status };
  }
  if (gearOrderIsTerminal(order.status as StudioGearOrderStatus)) {
    return { found: true, httpStatus: 400, orderId: order.id, error: `This order is ${order.status} — a finished order cannot move again.` };
  }
  const nextStatus = gearOrderStatusFor(true, order.proof_status);
  const flipped = await db.execute(sql`
    UPDATE studio_gear_orders
    SET paid = TRUE,
        stripe_session_id = ${session.id},
        status = ${nextStatus},
        test_mode = ${studioGearTestMode()},
        updated_at = now()
    WHERE id = ${order.id} AND paid = FALSE
      AND status NOT IN ('delivered', 'canceled')
    RETURNING id
  `);
  if ((flipped.rows as unknown[]).length === 0) {
    /* Lost the race (or the row moved terminal mid-flight): read back
       the truth — a paid row is a duplicate, anything else refuses. */
    const again = await selectOrder(orderId);
    if (again?.paid) {
      return { found: true, duplicate: true, httpStatus: 200, orderId: again.id, status: again.status };
    }
    return { found: true, httpStatus: 400, orderId, error: "This order cannot be paid in its current state." };
  }
  logger.info({ orderId: order.id, sessionId: session.id }, "[studio-gear] order paid via embedded checkout settle");
  return { found: true, duplicate: false, httpStatus: 200, orderId: order.id, status: nextStatus };
}

/* ── GET /studio-gear/catalog — the ruled catalog (public, FREE) ─────── */
router.get("/studio-gear/catalog", (_req, res) => {
  res.json({
    testMode: studioGearTestMode(),
    fulfillment: STUDIO_GEAR_FULFILLMENT,
    products: STUDIO_GEAR_PRODUCTS,
  });
});

/* ── POST /studio-gear/orders — place an order (FREE intake) ───────────
   Totals are recomputed server-side from the ruled catalog — the client
   total is never trusted. Custom items must carry a spec (text, notes,
   or artwork) or there is nothing to build a proof from. */
router.post("/studio-gear/orders", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = orderSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid order.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { items, name, email, address, city, state, zip } = parsed.data;

  let totalCents = 0;
  for (const item of items) {
    const err = validateGearSelection(item);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }
    if (
      item.variant === "custom" &&
      !item.customText?.trim() &&
      !item.specNotes?.trim() &&
      !item.artworkUrl
    ) {
      res.status(400).json({
        error: `Creator-custom ${gearProductById(item.product).label} needs your text, notes, or artwork upload — the design proof is built from it.`,
      });
      return;
    }
    totalCents += gearPriceCents(item.product, item.variant, item.option) * item.qty;
  }

  const { status, proofStatus } = initialGearOrderState(items);
  const id = randomUUID();
  const itemsJson = JSON.stringify(
    items.map((i) => ({
      ...i,
      unitPriceCents: gearPriceCents(i.product, i.variant, i.option),
    })),
  );
  const result = await db.execute(sql`
    INSERT INTO studio_gear_orders
      (id, user_id, items, total_cents, name, email, address, city, state, zip,
       status, proof_status, test_mode)
    VALUES
      (${id}, ${req.userId!}, ${itemsJson}::jsonb, ${totalCents}, ${name.trim()},
       ${email.trim()}, ${address.trim()}, ${city.trim()}, ${state.trim()},
       ${zip.trim()}, ${status}, ${proofStatus}, ${studioGearTestMode()})
    RETURNING id, status, proof_status, total_cents, created_at
  `);
  const row = result.rows[0] as unknown as {
    id: string;
    status: string;
    proof_status: string;
    total_cents: number;
    created_at: string;
  };
  res.status(201).json({
    order: {
      id: row.id,
      status: row.status,
      proofStatus: row.proof_status,
      totalCents: row.total_cents,
      createdAt: row.created_at,
      testMode: studioGearTestMode(),
    },
    message:
      proofStatus === "pending"
        ? `Order received! Your design proof comes first — production starts only after you approve it.${studioGearTestMode() ? " Test mode: no real charge is taken at checkout." : ""}`
        : studioGearTestMode()
          ? "Order received! Test mode: no real charge is taken at checkout."
          : "Order received!",
  });
});

/* ── POST /studio-gear/checkout — pay for an order ─────────────────────
   Configured rail: creates a real embedded Checkout Session and binds
   its id to the (still unpaid) order; paid truth arrives only through
   verify / the webhook settle. No-key test mode: the simulated
   completion below marks the order paid with a test session id.
   Custom orders are charge-gated on design-proof approval (see the
   gate inside): an unapproved proof refuses here, so a made-to-order
   piece is never paid before its proof settles — and production waits
   for both. */
router.post("/studio-gear/checkout", requireAuth, publicApiLimiter, async (req, res) => {
  const { orderId } = (req.body ?? {}) as { orderId?: string };
  if (!orderId || typeof orderId !== "string") {
    res.status(400).json({ error: "orderId is required." });
    return;
  }
  const order = await selectOrder(orderId, req.userId!);
  if (!order) {
    res.status(404).json({ error: "Order not found." });
    return;
  }
  if (refuseIfTerminal(order, res)) return;
  if (order.paid) {
    res.status(400).json({ error: "This order is already paid." });
    return;
  }
  /* ── The design-proof charge gate (JOIN2, owner's pre-order ruling
     2026-10-27: made-to-order gear charges at design-proof approval) ──
     A custom piece is NEVER marked paid before its buyer approves the
     design proof. productionAllowed() is the state machine's own
     predicate: house pieces (proof not_required) and approved proofs
     charge here; a pending / sent / revision_requested proof refuses
     with 409 — the order stays unpaid until the proof settles, which
     is also what unlocks production (gearOrderStatusFor below). */
  if (!productionAllowed(order.proof_status)) {
    res.status(409).json({
      error: "This made-to-order piece charges when you approve its design proof — not before. Once the proof is approved, checkout opens here.",
      code: "proof_not_approved",
      proofStatus: order.proof_status,
    });
    return;
  }
  /* Recompute + verify the stored total against the ruled catalog. */
  let totalCents = 0;
  for (const item of order.items) {
    const err = validateGearSelection(item);
    if (err) {
      res.status(400).json({ error: `Order contains an invalid item: ${err}` });
      return;
    }
    totalCents += gearPriceCents(item.product, item.variant, item.option) * item.qty;
  }
  if (totalCents !== order.total_cents || totalCents <= 0) {
    res.status(400).json({ error: "Order total mismatch — please place the order again." });
    return;
  }

  const testMode = studioGearTestMode();

  /* ── Simulated completion — ONLY when no real rail is configured ──
     studioGearStripeConfigured() is false exactly when there is no
     Stripe key, which is exactly when testMode holds (no key is not a
     live key). A configured rail NEVER falls back to this branch: if
     session creation fails below, the order stays unpaid and the
     buyer retries — it is never fake-paid. */
  if (!studioGearStripeConfigured()) {
    if (!testMode) {
      res.status(500).json({ error: "Checkout isn't available right now." });
      return;
    }
    const nextStatus = gearOrderStatusFor(true, order.proof_status);
    await db.execute(sql`
      UPDATE studio_gear_orders
      SET paid = TRUE,
          stripe_session_id = ${`test_${randomUUID()}`},
          status = ${nextStatus},
          test_mode = TRUE,
          updated_at = now()
      WHERE id = ${order.id}
    `);
    logger.info({ orderId: order.id }, "[studio-gear] test-mode checkout completed — no real charge");
    res.json({
      testMode,
      mock: true,
      orderId: order.id,
      status: nextStatus,
      productionStarted: productionAllowed(order.proof_status),
      message: productionAllowed(order.proof_status)
        ? "Test checkout complete — no real payment was taken. Your piece is made to order and ships direct from the partner."
        : "Test checkout complete — no real payment was taken. Production starts after you approve the design proof.",
    });
    return;
  }

  /* ── Real rail: an embedded Checkout Session, on site ──────────────
     Same shape as membership-gifts / branding-shop: mode=payment,
     ui_mode "embedded_page" (Stripe's current documented value — the
     retired "embedded" is rejected by the API), line items priced
     from the ruled catalog server-side, and the purchase named in
     metadata for verify + the webhook. This call does NOT mark the
     order paid; it only binds the session id so the settle doors can
     reconcile it. */
  if (!isEmbeddedCheckoutEnabled()) {
    res.status(503).json({ error: "Checkout isn't available right now.", code: "CHECKOUT_UNAVAILABLE" });
    return;
  }
  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (err) {
    logger.error({ err }, "[studio-gear] checkout: Stripe unavailable");
    res.status(500).json({ error: "Checkout isn't available right now.", code: "CHECKOUT_UNAVAILABLE" });
    return;
  }
  const baseUrl = getBaseUrl(req);
  try {
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "payment",
      ui_mode: "embedded_page",
      customer_email: order.email,
      line_items: order.items.map((item) => {
        const product = gearProductById(item.product);
        const option = product.options.find((o) => o.key === item.option);
        return {
          price_data: {
            currency: "usd",
            unit_amount: gearPriceCents(item.product, item.variant, item.option),
            product_data: {
              name: `Bow Down Visuals — ${product.label}`,
              description: `${item.variant === "custom" ? "Creator-custom" : "Bow Down house"} · ${option?.label ?? item.option}`,
            },
          },
          quantity: item.qty,
        };
      }),
      return_url: `${baseUrl}/branding-shop?subtab=gear&gear=return&session_id={CHECKOUT_SESSION_ID}`,
      metadata: {
        kind: "studio_gear_order",
        studio_gear_order_id: order.id,
        user_id: req.userId!,
        amount_cents: String(totalCents),
      },
    };
    const idempotencyKey = buildStudioGearCheckoutKey({
      userId: req.userId!,
      orderId: order.id,
      totalCents,
      requestParams: sessionParams,
    });
    const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey });
    if (!session.client_secret) throw new Error("Embedded checkout session did not return a client secret");
    await db.execute(sql`
      UPDATE studio_gear_orders
      SET stripe_session_id = ${session.id}, updated_at = now()
      WHERE id = ${order.id}
    `);
    logger.info({ orderId: order.id, sessionId: session.id, testMode }, "[studio-gear] embedded checkout session created — order NOT paid by this call");
    res.json({
      testMode,
      mock: false,
      clientSecret: session.client_secret,
      sessionId: session.id,
      uiMode: "embedded_page",
      orderId: order.id,
      status: order.status,
      message: testMode
        ? "Test checkout — complete the payment below. No real money moves in test mode."
        : "Complete the payment below to finish your order.",
    });
  } catch (err) {
    logger.error({ err, orderId: order.id }, "[studio-gear] checkout: session creation failed");
    /* House copy: the provider's raw message (and name) stays in the
       log above; the client gets the site's words + a segment code. */
    res.status(502).json({ error: "Checkout couldn't start — try again in a moment.", code: "CHECKOUT_SESSION_FAILED" });
  }
});

/* ── POST /studio-gear/verify — paid session → order paid ──────────────
   The buyer's return door for the embedded session. Re-reads the
   session server-side (never trusts the client), then runs the SAME
   settle the webhook runs — so whichever door lands first grants,
   and the other answers duplicate. */
const verifySchema = z.object({ sessionId: z.string().min(1).max(200) });

router.post("/studio-gear/verify", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = verifySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "sessionId is required." });
    return;
  }
  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (err) {
    logger.error({ err }, "[studio-gear] verify: Stripe unavailable");
    res.status(502).json({ error: "Billing is unavailable right now — try again in a moment." });
    return;
  }
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(parsed.data.sessionId);
  } catch {
    res.status(400).json({ error: "Could not retrieve this checkout session." });
    return;
  }
  if (session.payment_status !== "paid") {
    res.status(400).json({ error: "Payment has not been completed." });
    return;
  }
  try {
    const settled = await settleStudioGearSession(session, { actingUserId: req.userId! });
    if (settled.httpStatus !== 200) {
      res.status(settled.httpStatus).json({ error: settled.error ?? "This payment couldn't be applied to an order." });
      return;
    }
    res.json({
      success: true,
      duplicate: settled.duplicate ?? false,
      orderId: settled.orderId,
      status: settled.status,
      testMode: studioGearTestMode(),
      message: settled.duplicate
        ? "This order was already paid — the status above is the original."
        : "Payment confirmed — your piece is made to order and ships direct from the partner.",
    });
  } catch (err) {
    logger.error({ err, sessionId: session.id }, "[studio-gear] verify: settle failed");
    res.status(500).json({
      error: "Payment confirmed but the order couldn't be updated yet. It will land via our payment webhook — if it hasn't within a few minutes, contact support with your receipt.",
    });
  }
});

/* ── GET /studio-gear/orders — my orders (FREE) ──────────────────────── */
router.get("/studio-gear/orders", requireAuth, async (req, res) => {
  const result = await db.execute(sql`
    SELECT id, items, total_cents, status, proof_status, proof_url,
           proof_note, paid, test_mode, created_at
    FROM studio_gear_orders
    WHERE user_id = ${req.userId!}
    ORDER BY created_at DESC
    LIMIT 100
  `);
  res.json({
    testMode: studioGearTestMode(),
    orders: (result.rows as unknown as GearOrderRow[]).map(presentOrder),
  });
});

/* ── POST /admin/studio-gear/orders/:id/proof/send — team relays proof ──
   The partner's design proof, relayed by the team. Only from a pending /
   revision-requested proof state; the buyer then approves or sends it
   back. Admin-gated (fail-closed ADMIN_EMAILS, the routes/admin rule). */
router.post(
  "/admin/studio-gear/orders/:id/proof/send",
  requireAuth,
  requireAdmin,
  async (req, res) => {
    const { proofUrl, proofNote } = (req.body ?? {}) as {
      proofUrl?: string;
      proofNote?: string;
    };
    if (!proofUrl || typeof proofUrl !== "string" || proofUrl.length > 2000) {
      res.status(400).json({ error: "proofUrl is required." });
      return;
    }
    const order = await selectOrder(req.params.id as string);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (refuseIfTerminal(order, res)) return;
    if (!canTransitionProof(order.proof_status, "sent")) {
      res.status(400).json({
        error: `A proof cannot be sent while this order's proof is "${order.proof_status}".`,
      });
      return;
    }
    const nextStatus = gearOrderStatusFor(order.paid, "sent");
    await db.execute(sql`
      UPDATE studio_gear_orders
      SET proof_status = 'sent', proof_url = ${proofUrl},
          proof_note = ${proofNote?.slice(0, 1000) ?? null},
          status = ${nextStatus}, updated_at = now()
      WHERE id = ${order.id}
    `);
    res.json({ orderId: order.id, proofStatus: "sent", status: nextStatus });
  },
);

/* ── POST /studio-gear/orders/:id/proof/approve — buyer approves ───────
   The proof gate itself: only a SENT proof can be approved, and approval
   is what unlocks production (once paid). */
router.post("/studio-gear/orders/:id/proof/approve", requireAuth, async (req, res) => {
  const order = await selectOrder(req.params.id as string, req.userId!);
  if (!order) {
    res.status(404).json({ error: "Order not found." });
    return;
  }
  if (refuseIfTerminal(order, res)) return;
  if (!canTransitionProof(order.proof_status, "approved")) {
    res.status(400).json({
      error:
        order.proof_status === "not_required"
          ? "This order uses the house design — no proof to approve."
          : `There is no sent proof to approve (proof is "${order.proof_status}").`,
    });
    return;
  }
  const nextStatus = gearOrderStatusFor(order.paid, "approved");
  await db.execute(sql`
    UPDATE studio_gear_orders
    SET proof_status = 'approved', status = ${nextStatus}, updated_at = now()
    WHERE id = ${order.id}
  `);
  res.json({
    orderId: order.id,
    proofStatus: "approved",
    status: nextStatus,
    message: order.paid
      ? "Proof approved — production is starting. Your piece is made to order and ships direct from the partner."
      : studioGearTestMode() ? "Proof approved! Complete the test checkout and production starts." : "Proof approved! Complete checkout and production starts.",
  });
});

/* ── POST /studio-gear/orders/:id/proof/request-revision — send it back ─ */
router.post(
  "/studio-gear/orders/:id/proof/request-revision",
  requireAuth,
  async (req, res) => {
    const { note } = (req.body ?? {}) as { note?: string };
    if (!note || typeof note !== "string" || !note.trim()) {
      res.status(400).json({ error: "Tell us what to change — a revision note is required." });
      return;
    }
    const order = await selectOrder(req.params.id as string, req.userId!);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (refuseIfTerminal(order, res)) return;
    if (!canTransitionProof(order.proof_status, "revision_requested")) {
      res.status(400).json({
        error: `There is no sent proof to revise (proof is "${order.proof_status}").`,
      });
      return;
    }
    const nextStatus = gearOrderStatusFor(order.paid, "revision_requested");
    await db.execute(sql`
      UPDATE studio_gear_orders
      SET proof_status = 'revision_requested', proof_note = ${note.trim().slice(0, 1000)},
          status = ${nextStatus}, updated_at = now()
      WHERE id = ${order.id}
    `);
    res.json({
      orderId: order.id,
      proofStatus: "revision_requested",
      status: nextStatus,
      message: "Sent back — a revised proof will follow. Production has not started.",
    });
  },
);

/* ── GET /admin/studio-gear/orders — the team's relay queue ────────────
   The proof send + fulfillment endpoints are relays: the team acts on
   what the partner reports. This is the queue they work from — it is
   the ONLY gear surface that exposes the buyer's shipping contact
   (the partner ships direct, so the team needs it to hand the order
   over). Admin-gated, fail-closed like every admin gear route. */
router.get(
  "/admin/studio-gear/orders",
  requireAuth,
  requireAdmin,
  async (_req, res) => {
    const result = await db.execute(sql`
      SELECT id, items, total_cents, status, proof_status, proof_url,
             proof_note, paid, test_mode, created_at,
             name, email, address, city, state, zip
      FROM studio_gear_orders
      ORDER BY created_at DESC
      LIMIT 200
    `);
    type AdminRow = GearOrderRow & {
      name: string; email: string; address: string;
      city: string; state: string; zip: string;
    };
    res.json({
      testMode: studioGearTestMode(),
      orders: (result.rows as unknown as AdminRow[]).map((r) => ({
        ...presentOrder(r),
        buyer: {
          name: r.name, email: r.email, address: r.address,
          city: r.city, state: r.state, zip: r.zip,
        },
      })),
    });
  },
);

/* ── POST /admin/studio-gear/orders/:id/status — partner fulfillment ───
   The tail of the lifecycle, relayed by the team when the partner
   reports it: in_production → shipped → delivered, or a cancel from any
   non-terminal state. The transition map is the guard — an order can
   never be marked shipped before production (paid + proof settled),
   and terminal orders never move. Admin-gated like the proof send. */
const FULFILLMENT_STATUSES = ["shipped", "delivered", "canceled"] as const;

router.post(
  "/admin/studio-gear/orders/:id/status",
  requireAuth,
  requireAdmin,
  async (req, res) => {
    const { status } = (req.body ?? {}) as { status?: string };
    if (!status || !(FULFILLMENT_STATUSES as readonly string[]).includes(status)) {
      res.status(400).json({
        error: `status must be one of: ${FULFILLMENT_STATUSES.join(", ")}.`,
      });
      return;
    }
    const order = await selectOrder(req.params.id as string);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    const next = status as StudioGearOrderStatus;
    if (!canTransitionGearStatus(order.status as StudioGearOrderStatus, next)) {
      res.status(400).json({
        error: `This order cannot move from "${order.status}" to "${next}".`,
      });
      return;
    }
    /* Defense in depth: shipping additionally requires the production
       gate itself — paid AND proof settled — never just the label. */
    if (
      next === "shipped" &&
      (!order.paid || !productionAllowed(order.proof_status))
    ) {
      res.status(400).json({
        error: "This order cannot ship — production requires payment and a settled proof.",
      });
      return;
    }
    await db.execute(sql`
      UPDATE studio_gear_orders
      SET status = ${next}, updated_at = now()
      WHERE id = ${order.id}
    `);
    logger.info({ orderId: order.id, status: next }, "[studio-gear] fulfillment status updated");
    res.json({ orderId: order.id, status: next });
  },
);

export default router;

/* Re-exported for tests: schemas + catalog seam. */
export { orderSchema, orderItemSchema };
