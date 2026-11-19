/* ─── Shop seller panels — the stand manager's missing benches ─────
   Stack 50 Wave 3, B-08. The 2D My Shop page carries three seller
   subpanels the World stand manager never had: POS mode (sell in
   person), the seller offers inbox, and the seller reviews bench.
   Each bench below rides the 2D component's OWN rails, field for
   field:

     POS     — PosMode.tsx: POST /api/shops/:id/pos/checkout,
               POST /api/shops/:id/pos/cash-sale, and the poll of
               POST /api/storefronts/checkout/verify.
     Offers  — SellerOffersInbox.tsx via lib/product-offers:
               GET /api/product-offers/received, POST
               /api/product-offers/:id/act. The negotiation law
               (validateCounterAmount, offerActionAllowed, …) is
               that lib's own — this seam only shapes the wire.
     Reviews — SellerReviewsPanel.tsx: GET
               /api/product-reviews/seller?productType=shop_product,
               POST /api/product-reviews/:id/respond | /flag |
               /unflag. The flag vocabulary is lib/product-reviews'
               FLAG_REASONS — there is NO delete, here or in 2D.

   Every reader is tolerant the house way: a payload that doesn't
   carry the expected array/record parses to null, and the bench
   renders its honest failed state — never an invented empty room. */

import type { ProductOffer } from "../product-offers";
import type { ProductReview } from "../product-reviews";
import type { PublicProductDto } from "./shop-stands";

/* ── POS — sell in person ────────────────────────────────────────── */

/** A product the till can ring up. The stand's shelf rides the
 *  public rail, whose rows carry no status (the public rail only
 *  serves live products); a row that DOES carry a status must be
 *  "active", exactly PosMode's sellable rule. */
export interface PosSellableProduct {
  id: string;
  name: string;
  price_cents: number;
  image_url: string | null;
}

export function posSellableProducts(
  products: readonly (PublicProductDto & { status?: string })[],
): PosSellableProduct[] {
  return products
    .filter((p) => p.status === undefined || p.status === "active")
    .map((p) => ({ id: p.id, name: p.name, price_cents: p.price_cents, image_url: p.image_url }));
}

export interface PosCartLine {
  product: PosSellableProduct;
  qty: number;
  grossCents: number;
}

/** PosMode's cart math: lines ride the sellable shelf in shelf
 *  order, quantities clamp to 99, a zero quantity is no line. */
export function setPosQty(cart: Record<string, number>, id: string, qty: number): Record<string, number> {
  const next = { ...cart };
  if (qty <= 0) delete next[id];
  else next[id] = Math.min(99, qty);
  return next;
}

export function posCartLines(
  sellable: readonly PosSellableProduct[],
  cart: Record<string, number>,
): PosCartLine[] {
  return sellable
    .filter((p) => (cart[p.id] ?? 0) > 0)
    .map((p) => ({ product: p, qty: cart[p.id]!, grossCents: p.price_cents * cart[p.id]! }));
}

export function posCartTotals(lines: readonly PosCartLine[]): { totalCents: number; itemCount: number } {
  return {
    totalCents: lines.reduce((s, l) => s + l.grossCents, 0),
    itemCount: lines.reduce((s, l) => s + l.qty, 0),
  };
}

/** The checkout / cash-sale body — PosMode's exact items shape,
 *  shared by both doors. */
export function buildPosItemsPayload(
  lines: readonly PosCartLine[],
): { items: { productId: string; quantity: number }[] } {
  return { items: lines.map((l) => ({ productId: l.product.id, quantity: l.qty })) };
}

export interface PosPaySession {
  sessionId: string;
  url: string;
  grossCents: number;
  feeCents: number;
  netCents: number;
  itemCount: number;
}

export type PosCheckoutResult =
  | { kind: "paid" }
  | { kind: "session"; session: PosPaySession }
  | null;

/** POST /api/shops/:id/pos/checkout's answer, read PosMode's way:
 *  a paid flag means a free cart recorded with no payment; a
 *  session needs BOTH its id and a payment link, else the charge
 *  never started (null — the bench reports the failure, it never
 *  renders a phantom QR). Missing money fields fall back to the
 *  cart's own totals, exactly as PosMode falls back. */
export function parsePosCheckoutResult(
  payload: unknown,
  fallback: { totalCents: number; itemCount: number },
): PosCheckoutResult {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as Record<string, unknown>;
  if (d["paid"] === true) return { kind: "paid" };
  const url =
    typeof d["paymentLink"] === "string" && d["paymentLink"]
      ? d["paymentLink"]
      : typeof d["url"] === "string" && d["url"]
        ? d["url"]
        : null;
  const sessionId = typeof d["sessionId"] === "string" && d["sessionId"] ? d["sessionId"] : null;
  if (!url || !sessionId) return null;
  const num = (v: unknown, fb: number) => (typeof v === "number" && Number.isFinite(v) ? v : fb);
  return {
    kind: "session",
    session: {
      sessionId,
      url,
      grossCents: num(d["gross_cents"], fallback.totalCents),
      feeCents: num(d["platform_fee_cents"], 0),
      netCents: num(d["seller_net_cents"], fallback.totalCents),
      itemCount: fallback.itemCount,
    },
  };
}

/** POST /api/shops/:id/pos/cash-sale's answer: the recorded gross,
 *  or the cart total when the rail doesn't restate it (PosMode's
 *  own fallback). Null when the payload isn't an object at all. */
export function parsePosCashResult(payload: unknown, fallbackTotalCents: number): number | null {
  if (!payload || typeof payload !== "object") return null;
  const g = (payload as Record<string, unknown>)["gross_cents"];
  return typeof g === "number" && Number.isFinite(g) ? g : fallbackTotalCents;
}

/** The verify poll's one question: did this session land paid? */
export function posVerifyPaid(payload: unknown): boolean {
  return !!payload && typeof payload === "object" && (payload as Record<string, unknown>)["paid"] === true;
}

/* ── Seller offers inbox ─────────────────────────────────────────── */

const OFFER_STATUSES: readonly string[] = [
  "pending", "countered", "accepted", "declined", "withdrawn", "expired", "consumed",
];

function parseOfferRow(raw: unknown): ProductOffer | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o["id"] !== "string" || !o["id"]) return null;
  if (typeof o["status"] !== "string" || !OFFER_STATUSES.includes(o["status"])) return null;
  if (o["item_kind"] !== "store_product" && o["item_kind"] !== "shop_product") return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const optNum = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const optStr = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    id: o["id"],
    buyer_user_id: str(o["buyer_user_id"]),
    seller_user_id: str(o["seller_user_id"]),
    item_kind: o["item_kind"],
    item_id: str(o["item_id"]),
    profile_id: optStr(o["profile_id"]),
    shop_id: optStr(o["shop_id"]),
    list_price_cents: num(o["list_price_cents"]),
    offer_amount_cents: num(o["offer_amount_cents"]),
    counter_amount_cents: optNum(o["counter_amount_cents"]),
    agreed_amount_cents: optNum(o["agreed_amount_cents"]),
    status: o["status"] as ProductOffer["status"],
    message: str(o["message"]),
    expires_at: str(o["expires_at"]),
    created_at: str(o["created_at"]),
    updated_at: str(o["updated_at"]),
    ...(typeof o["title"] === "string" ? { title: o["title"] } : {}),
  };
}

/** GET /api/product-offers/received, filtered to this stand's rail
 *  exactly as the My Shop inbox filters it (itemKind shop_product).
 *  Null when the payload carries no offers array — a failed read,
 *  never an invented "no offers". Rows that don't parse drop out
 *  rather than rendering a negotiation state the machine lacks. */
export function parseSellerOffers(payload: unknown): ProductOffer[] | null {
  if (!payload || typeof payload !== "object") return null;
  const rows = (payload as { offers?: unknown }).offers;
  if (!Array.isArray(rows)) return null;
  const out: ProductOffer[] = [];
  for (const raw of rows) {
    const offer = parseOfferRow(raw);
    if (offer && offer.item_kind === "shop_product") out.push(offer);
  }
  return out;
}

/** POST /api/product-offers/:id/act — actOnOffer's exact body: the
 *  action, and the amount ONLY on a counter that carries one. */
export function buildOfferActPayload(
  action: "accept" | "decline" | "counter",
  amountCents?: number,
): { action: "accept" | "decline" | "counter"; amountCents?: number } {
  return { action, ...(amountCents != null ? { amountCents } : {}) };
}

/* ── Seller reviews bench ────────────────────────────────────────── */

export interface SellerReviewQueue {
  reviews: ProductReview[];
  counts: { total: number; visible: number; hiddenPendingReview: number; flagged: number };
}

function parseReviewRow(raw: unknown): ProductReview | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r["id"] !== "string" || !r["id"]) return null;
  if (typeof r["rating"] !== "number" || !Number.isFinite(r["rating"])) return null;
  const mod = (r["moderation"] && typeof r["moderation"] === "object" ? r["moderation"] : {}) as Record<string, unknown>;
  const buyer = (r["buyer"] && typeof r["buyer"] === "object" ? r["buyer"] : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const optStr = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    id: r["id"],
    productType: r["productType"] === "store_product" ? "store_product" : "shop_product",
    productId: str(r["productId"]),
    productTitle: str(r["productTitle"]),
    rating: r["rating"],
    title: optStr(r["title"]),
    body: str(r["body"]),
    verifiedPurchase: r["verifiedPurchase"] === true,
    purchaseSource: r["purchaseSource"] === "store_orders" ? "store_orders" : "shop_events",
    buyer: { displayName: str(buyer["displayName"]) },
    sellerResponse: optStr(r["sellerResponse"]),
    sellerRespondedAt: optStr(r["sellerRespondedAt"]),
    createdAt: str(r["createdAt"]),
    updatedAt: str(r["updatedAt"]),
    moderation: {
      status: mod["status"] === "hidden_pending_review" ? "hidden_pending_review" : "visible",
      flagged: mod["flagged"] === true,
      flagReason: optStr(mod["flagReason"]),
      flagNote: optStr(mod["flagNote"]),
      flaggedAt: optStr(mod["flaggedAt"]),
    },
  };
}

/** GET /api/product-reviews/seller's queue. Null when the payload
 *  carries no reviews array. Counts ride the server's own when it
 *  sends them; absent counts are derived from the rows (total /
 *  visible / hidden / flagged) rather than invented. */
export function parseSellerReviewQueue(payload: unknown): SellerReviewQueue | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (!Array.isArray(p["reviews"])) return null;
  const reviews: ProductReview[] = [];
  for (const raw of p["reviews"]) {
    const row = parseReviewRow(raw);
    if (row) reviews.push(row);
  }
  const c = (p["counts"] && typeof p["counts"] === "object" ? p["counts"] : null) as Record<string, unknown> | null;
  const num = (v: unknown, fb: number) => (typeof v === "number" && Number.isFinite(v) ? v : fb);
  const derived = {
    total: reviews.length,
    visible: reviews.filter((r) => r.moderation.status === "visible").length,
    hiddenPendingReview: reviews.filter((r) => r.moderation.status === "hidden_pending_review").length,
    flagged: reviews.filter((r) => r.moderation.flagged).length,
  };
  return {
    reviews,
    counts: c
      ? {
          total: num(c["total"], derived.total),
          visible: num(c["visible"], derived.visible),
          hiddenPendingReview: num(c["hiddenPendingReview"], derived.hiddenPendingReview),
          flagged: num(c["flagged"], derived.flagged),
        }
      : derived,
  };
}

/** POST /api/product-reviews/:id/respond — the panel's exact body:
 *  the trimmed response, or null to withdraw it. */
export function buildReviewRespondPayload(text: string): { response: string | null } {
  return { response: text.trim() || null };
}

/** POST /api/product-reviews/:id/flag — the panel's exact body.
 *  Null without a reason from the closed FLAG_REASONS vocabulary:
 *  a flag with no recorded reason never rides. The note rides
 *  only when written; hide is the seller's explicit choice. */
export function buildReviewFlagPayload(
  reason: string,
  note: string,
  hide: boolean,
): { reason: string; note?: string; hide: boolean } | null {
  if (!reason.trim()) return null;
  return {
    reason: reason.trim(),
    ...(note.trim() ? { note: note.trim() } : {}),
    hide,
  };
}
