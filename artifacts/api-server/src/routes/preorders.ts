import { Router } from "express";
import { randomUUID } from "crypto";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { getCheckoutStripe, createPaymentCheckout, checkoutBaseUrl } from "../lib/stripe-checkout";
import {
  getPreorderStore,
  cancelPreorderBeforeRelease,
  reverseCancelledPreorderRail,
  preorderStateOf,
  approveProofAndCharge,
  confirmProofCharge,
  rejectProof,
  cancelPhysicalPreorder,
  notifyPhysicalPreorderEvent,
  type PreorderRow,
} from "../lib/preorders";

/* ── Product pre-orders — buyer cancel door (Stack 20 item 1) ──────────
   POST /api/preorders/:id/cancel — a buyer cancels an UNRELEASED
   pre-order and is refunded IN FULL. The money leg rides the rail's
   existing Stripe refund path — the same session → payment_intent
   refund the storefront booking-cancel uses, with the idempotency
   key `preorder-refund:<id>` so a replayed cancel can never refund
   twice — and it runs BEFORE the state flip (lib/preorders owns the
   order of operations). A pre-order with no card session (paid in
   full by gift card / free) has no refund rail to ride: the lib
   names it PREORDER_REFUND_MANUAL and support refunds by hand.
   Everything else about pre-orders (seller switch, checkout, release
   delivery) lives on the rails themselves — this router is only the
   cancel door, shared by both rails. */

const router = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function refundPreorderViaStripe(row: PreorderRow): Promise<"refunded" | "manual"> {
  const sessionId = row.stripe_session_id;
  if (!sessionId) return "manual";
  const stripe = getCheckoutStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const pi = typeof session.payment_intent === "string"
    ? session.payment_intent
    : session.payment_intent?.id;
  if (!pi) return "manual";
  await stripe.refunds.create(
    { payment_intent: pi },
    { idempotencyKey: `preorder-refund:${row.id}` },
  );
  return "refunded";
}

router.post("/preorders/:id/cancel", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id)) {
    res.status(400).json({ error: "Invalid pre-order id." });
    return;
  }
  try {
    const result = await cancelPreorderBeforeRelease(
      getPreorderStore(),
      { refund: refundPreorderViaStripe, reverseRail: reverseCancelledPreorderRail },
      { preorderId: id, buyerUserId: req.userId!, now: new Date() },
    );
    if (!result.ok) {
      const status =
        result.code === "NOT_FOUND" ? 404
        : result.code === "NOT_OWNER" ? 403
        : result.code === "PREORDER_REFUND_MANUAL" ? 409
        : result.code === "REFUND_FAILED" ? 502
        : 400;
      res.status(status).json({ error: result.code, message: result.message });
      return;
    }
    logger.info({ preorderId: id, buyerUserId: req.userId, alreadyCancelled: result.alreadyCancelled }, "[preorders] pre-order cancelled with full refund");
    res.json({
      ok: true,
      alreadyCancelled: result.alreadyCancelled,
      refunded: !result.alreadyCancelled,
      message: result.alreadyCancelled
        ? "This pre-order was already cancelled."
        : "Pre-order cancelled — you were refunded in full.",
    });
  } catch (err) {
    logger.error({ err, preorderId: id }, "[preorders] cancel failed");
    res.status(500).json({ error: "Could not cancel this pre-order." });
  }
});

/* ── Physical / made-to-order half (migration 0348) ────────────────────
   Reserve → proof → charge at proof approval → production. The
   reserve creates NO payment session and charges NOTHING (the charge
   timing is pinned by the Oct 27, 2026 ruling); the approval door is
   the first place a checkout exists. Shipping address is captured at
   reserve in the house shape (jewelry / NFC order rails). */

const shippingAddressSchema = z.object({
  street: z.string().trim().min(1).max(200),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(100),
  zip: z.string().trim().min(1).max(20),
  country: z.string().trim().min(1).max(100).default("USA"),
});

const reserveSchema = z.object({
  rail: z.enum(["storefront", "shop"]),
  productId: z.string().uuid(),
  shippingAddress: shippingAddressSchema,
});

let proofColumnProbe: Promise<boolean> | null = null;
function productsHaveProofColumn(): Promise<boolean> {
  if (!proofColumnProbe) {
    proofColumnProbe = (async () => {
      try {
        const r = await db.execute(sql`
          SELECT column_name FROM information_schema.columns
          WHERE table_name IN ('store_products', 'shop_products')
            AND column_name = 'preorder_proof_required'
        `);
        return r.rows.length >= 2;
      } catch {
        return false;
      }
    })();
  }
  return proofColumnProbe;
}

function physicalRowJson(row: PreorderRow) {
  return {
    id: row.id,
    rail: row.rail,
    productId: row.product_id,
    productTitle: row.product_title,
    amountCents: Number(row.amount_cents),
    status: row.status,
    releaseAt: row.release_at instanceof Date ? row.release_at.toISOString() : String(row.release_at),
    shippingAddress: row.shipping_address ?? null,
    proofUrl: row.proof_url ?? null,
    proofNote: row.proof_note ?? null,
    proofUploadedAt: row.proof_uploaded_at ? String(row.proof_uploaded_at) : null,
    chargedAt: row.charged_at ? String(row.charged_at) : null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

router.post("/preorders/physical/reserve", requireAuth, publicApiLimiter, async (req, res) => {
  const parsed = reserveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "A shipping address is required to reserve a made-to-order piece." });
    return;
  }
  const { rail, productId, shippingAddress } = parsed.data;
  try {
    if (!(await productsHaveProofColumn())) {
      res.status(400).json({ error: "NOT_MADE_TO_ORDER", message: "That product isn't a made-to-order pre-order." });
      return;
    }
    let product: Record<string, unknown> | undefined;
    if (rail === "shop") {
      const r = await db.execute(sql`
        SELECT id, shop_id, user_id, name, price_cents, status, product_type,
               is_preorder, preorder_release_at, preorder_proof_required
        FROM shop_products WHERE id = ${productId} LIMIT 1
      `);
      product = r.rows[0] as Record<string, unknown> | undefined;
      if (!product || product["status"] !== "active" || product["product_type"] !== "physical") {
        res.status(404).json({ error: "NOT_MADE_TO_ORDER", message: "That product isn't a made-to-order pre-order." });
        return;
      }
    } else {
      const r = await db.execute(sql`
        SELECT sp.id, sp.title, sp.price_cents, sp.is_active, sp.kind,
               sp.is_preorder, sp.preorder_release_at, sp.preorder_proof_required,
               cp.user_id AS seller_user_id
        FROM store_products sp
        JOIN creator_profiles cp ON cp.id = sp.profile_id
        WHERE sp.id = ${productId} LIMIT 1
      `);
      product = r.rows[0] as Record<string, unknown> | undefined;
      if (!product || product["is_active"] !== true || product["kind"] !== "merch") {
        res.status(404).json({ error: "NOT_MADE_TO_ORDER", message: "That product isn't a made-to-order pre-order." });
        return;
      }
    }
    const state = preorderStateOf(product);
    if (!state.isPreorder || !state.requiresProof || !state.releaseAt) {
      res.status(400).json({ error: "NOT_MADE_TO_ORDER", message: "That product isn't a made-to-order pre-order." });
      return;
    }
    const sellerUserId = rail === "shop" ? String(product["user_id"]) : String(product["seller_user_id"]);
    if (sellerUserId === req.userId) {
      res.status(400).json({ error: "OWN_PRODUCT", message: "You can't reserve your own product." });
      return;
    }
    const amountCents = Number(product["price_cents"]);
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      res.status(400).json({ error: "NOT_MADE_TO_ORDER", message: "That product can't be reserved right now." });
      return;
    }
    const id = randomUUID();
    const landed = await getPreorderStore().recordReservation({
      id,
      rail,
      productId,
      productTitle: String(product["name"] ?? product["title"] ?? ""),
      shopId: rail === "shop" ? String(product["shop_id"]) : null,
      buyerUserId: req.userId!,
      buyerEmail: req.userEmail ?? null,
      sellerUserId,
      amountCents,
      releaseAt: state.releaseAt,
      shippingAddress,
    });
    if (!landed) {
      res.status(409).json({ error: "RESERVE_FAILED", message: "That reservation couldn't be recorded just now — try again in a moment." });
      return;
    }
    logger.info({ preorderId: id, rail, productId, buyerUserId: req.userId }, "[preorders] made-to-order reserved (no charge)");
    res.json({
      ok: true,
      preorderId: id,
      charged: false,
      message: "Reserved — nothing is charged now. You'll pay only when you approve the design proof.",
    });
  } catch (err) {
    logger.error({ err, productId }, "[preorders] physical reserve failed");
    res.status(500).json({ error: "Could not reserve this piece." });
  }
});

router.get("/preorders/mine/physical", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const rows = await getPreorderStore().listPhysicalForBuyer(req.userId!);
    res.json({ ok: true, preorders: rows.map(physicalRowJson) });
  } catch (err) {
    logger.error({ err, buyerUserId: req.userId }, "[preorders] physical buyer list failed");
    res.status(500).json({ error: "Could not load your made-to-order pre-orders." });
  }
});

router.get("/preorders/selling/physical", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const rows = await getPreorderStore().listPhysicalForSeller(req.userId!);
    res.json({ ok: true, preorders: rows.map(physicalRowJson) });
  } catch (err) {
    logger.error({ err, sellerUserId: req.userId }, "[preorders] physical seller list failed");
    res.status(500).json({ error: "Could not load your made-to-order orders." });
  }
});

const proofSchema = z.object({
  proofUrl: z.string().url().max(1000),
  proofNote: z.string().trim().max(500).optional().default(""),
});

router.post("/preorders/:id/proof", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id)) { res.status(400).json({ error: "Invalid pre-order id." }); return; }
  const parsed = proofSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "A design proof image link is required." }); return; }
  try {
    const store = getPreorderStore();
    const won = await store.claimProofUploaded(id, req.userId!, parsed.data.proofUrl, parsed.data.proofNote || null, new Date());
    if (!won) {
      res.status(409).json({ error: "BAD_STATE", message: "This order isn't waiting on a design proof from you." });
      return;
    }
    const row = await store.getById(id);
    if (row) await notifyPhysicalPreorderEvent(row, "proof_ready").catch(() => {});
    res.json({ ok: true, message: "Design proof sent — the buyer decides next. Nothing has been charged." });
  } catch (err) {
    logger.error({ err, preorderId: id }, "[preorders] proof upload failed");
    res.status(500).json({ error: "Could not send the design proof." });
  }
});

router.post("/preorders/:id/proof/approve", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id)) { res.status(400).json({ error: "Invalid pre-order id." }); return; }
  try {
    const base = checkoutBaseUrl(req);
    const result = await approveProofAndCharge(
      getPreorderStore(),
      {
        createCharge: async (row) => createPaymentCheckout({
          amountCents: Number(row.amount_cents),
          productName: row.product_title || "Made-to-order pre-order",
          description: "Design proof approved — payment for your made-to-order piece.",
          successUrl: `${base}/library?tab=purchases`,
          cancelUrl: `${base}/library?tab=purchases`,
          returnUrl: `${base}/library?tab=purchases`,
          uiMode: "embedded",
          metadata: { preorder_id: row.id, purpose: "physical_preorder_proof_approval" },
          idempotency: { rail: "preorders-physical", memberId: row.buyer_user_id ?? req.userId!, purchaseIntent: `proof-approval:${row.id}` },
        }),
        notify: notifyPhysicalPreorderEvent,
      },
      { preorderId: id, buyerUserId: req.userId!, now: new Date() },
    );
    if (!result.ok) {
      const status = result.code === "NOT_FOUND" ? 404 : result.code === "NOT_OWNER" ? 403 : result.code === "CHARGE_FAILED" ? 502 : 400;
      res.status(status).json({ error: result.code, message: result.message });
      return;
    }
    res.json({ ok: true, sessionId: result.sessionId, clientSecret: result.clientSecret });
  } catch (err) {
    logger.error({ err, preorderId: id }, "[preorders] proof approval failed");
    res.status(500).json({ error: "Could not start the payment for this proof." });
  }
});

router.post("/preorders/:id/proof/reject", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id)) { res.status(400).json({ error: "Invalid pre-order id." }); return; }
  try {
    const result = await rejectProof(
      getPreorderStore(),
      { notify: notifyPhysicalPreorderEvent },
      { preorderId: id, buyerUserId: req.userId!, now: new Date() },
    );
    if (!result.ok) {
      const status = result.code === "NOT_FOUND" ? 404 : result.code === "NOT_OWNER" ? 403 : 400;
      res.status(status).json({ error: result.code, message: result.message });
      return;
    }
    res.json({ ok: true, charged: false, message: "Proof sent back — no charge was made. The seller can upload a new proof." });
  } catch (err) {
    logger.error({ err, preorderId: id }, "[preorders] proof rejection failed");
    res.status(500).json({ error: "Could not send the proof back." });
  }
});

router.post("/preorders/:id/confirm-charge", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id)) { res.status(400).json({ error: "Invalid pre-order id." }); return; }
  try {
    const result = await confirmProofCharge(
      getPreorderStore(),
      {
        verifyPaid: async (row) => {
          if (!row.stripe_session_id) return false;
          const session = await getCheckoutStripe().checkout.sessions.retrieve(row.stripe_session_id);
          return session.payment_status === "paid"
            && session.metadata?.["preorder_id"] === row.id
            && session.amount_total === Number(row.amount_cents);
        },
        notify: notifyPhysicalPreorderEvent,
      },
      { preorderId: id, buyerUserId: req.userId!, now: new Date() },
    );
    if (!result.ok) {
      const status = result.code === "NOT_FOUND" ? 404 : result.code === "NOT_OWNER" ? 403 : 400;
      res.status(status).json({ error: result.code, message: result.message });
      return;
    }
    res.json({ ok: true, alreadyCharged: result.alreadyCharged, message: "Payment confirmed — your piece is in production." });
  } catch (err) {
    logger.error({ err, preorderId: id }, "[preorders] charge confirmation failed");
    res.status(500).json({ error: "Could not confirm that payment yet." });
  }
});

async function settlePhysicalCancel(row: PreorderRow): Promise<"refunded" | "manual" | "none"> {
  if (row.status === "awaiting_proof" || row.status === "proof_ready" || row.status === "proof_rejected") {
    return "none"; // no charge exists yet — nothing to undo
  }
  const sessionId = row.stripe_session_id;
  if (!sessionId) return row.status === "in_production" ? "manual" : "none";
  const stripe = getCheckoutStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.payment_status !== "paid") {
    /* Approved but never paid: close the session so it can never be
       paid into a cancelled order. */
    await stripe.checkout.sessions.expire(sessionId).catch(() => {});
    return "none";
  }
  const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  if (!pi) return "manual";
  await stripe.refunds.create({ payment_intent: pi }, { idempotencyKey: `preorder-refund:${row.id}` });
  return "refunded";
}

router.post("/preorders/:id/cancel-physical", requireAuth, publicApiLimiter, async (req, res) => {
  const id = String(req.params.id ?? "");
  if (!UUID_RE.test(id)) { res.status(400).json({ error: "Invalid pre-order id." }); return; }
  try {
    const result = await cancelPhysicalPreorder(
      getPreorderStore(),
      { refund: settlePhysicalCancel },
      { preorderId: id, buyerUserId: req.userId!, now: new Date() },
    );
    if (!result.ok) {
      const status =
        result.code === "NOT_FOUND" ? 404
        : result.code === "NOT_OWNER" ? 403
        : result.code === "PREORDER_REFUND_MANUAL" ? 409
        : result.code === "REFUND_FAILED" ? 502
        : 400;
      res.status(status).json({ error: result.code, message: result.message });
      return;
    }
    res.json({
      ok: true,
      alreadyCancelled: result.alreadyCancelled,
      refunded: result.refunded,
      message: result.alreadyCancelled
        ? "This order was already cancelled."
        : result.refunded
          ? "Order cancelled — you were refunded in full."
          : "Order cancelled — nothing had been charged.",
    });
  } catch (err) {
    logger.error({ err, preorderId: id }, "[preorders] physical cancel failed");
    res.status(500).json({ error: "Could not cancel this order." });
  }
});

export default router;
