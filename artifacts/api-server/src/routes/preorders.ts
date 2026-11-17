import { Router } from "express";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { getCheckoutStripe } from "../lib/stripe-checkout";
import {
  getPreorderStore,
  cancelPreorderBeforeRelease,
  reverseCancelledPreorderRail,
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

export default router;
