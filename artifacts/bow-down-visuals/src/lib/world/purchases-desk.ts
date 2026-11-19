/**
 * purchases-desk.ts — the pure logic behind the World's Library
 * Purchases desk (Stack 50 wave 3, item B-06): the buyer surface
 * the 2D Library runs as components/library/PurchasesPanel.tsx —
 * every digital product this account bought from a creator shop,
 * with its download/access link — plus the made-to-order buyer
 * panel docked inside it (components/MadeToOrderOrders.tsx,
 * MadeToOrderBuyerPanel). Six of the Library's seven tabs already
 * had World mirrors; Purchases had none, so a buyer standing in
 * the World could not reach a product they paid for without
 * leaving. This desk closes that gap, docked as a breadth of the
 * Library desk's board at My Studio (StationPanel).
 *
 * THE RAILS ARE THE 2D PANELS' OWN — no parallel API:
 *   GET  /api/shops/my-purchases            the buyer's deliveries
 *   POST /api/preorders/:id/cancel          digital pre-order
 *                                           cancel-and-full-refund
 *   GET  /api/preorders/mine/physical       the buyer's MTO orders
 *   POST /api/preorders/:id/proof/approve   approve the design
 *                                           proof → the payment
 *                                           session (clientSecret)
 *   POST /api/preorders/:id/proof/reject    send the proof back —
 *                                           never charged
 *   POST /api/preorders/:id/cancel-physical cancel an MTO order
 *                                           (in production: refund
 *                                           in full, server-side)
 *   POST /api/preorders/:id/confirm-charge  verify a started
 *                                           payment (the 2D panel
 *                                           runs it on load for
 *                                           charge_pending rows)
 *
 * THE MONEY TRUTHS, mirrored exactly from the 2D panels:
 * - A digital pre-order cancel refunds in full first, then flips
 *   state (the panel's own comment) — a success here means the
 *   money went back. It moves no Visual Bucs, so — exactly as on
 *   the 2D panel, which uses a plain fetch — it carries NO credit
 *   confirmation: there is no VB spend to confirm.
 * - Made-to-order payment stays at proof approval, exactly where
 *   W2-13 left it: reserving charged nothing, approving the proof
 *   opens the SAME embedded checkout (EmbeddedSessionCheckout on
 *   the returned clientSecret) the 2D panel mounts, and rejecting
 *   a proof is never charged. No VB moves on any MTO verb either,
 *   so none of them routes through the credit confirmation —
 *   inventing one would misstate the money.
 * - A purchase row with no delivery row renders as an order
 *   record, never a dead Download button (the API's
 *   deliveryMissing flag, the panel's own rule).
 *
 * THE MTO ORDER SHAPE is the shop-stands seam's own
 * (parsePhysicalPreorders / PHYSICAL_PREORDER_STATUS_KEY in
 * shop-stands.ts — the seller bench and this buyer desk read the
 * same PhysicalPreorder shape off sibling rails), imported, never
 * re-derived, so the two benches can never disagree about a
 * status.
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/PurchasesDesk.tsx is a
 * thin shell that fetches and renders.
 */

export const PURCHASES_ENDPOINT = "/api/shops/my-purchases";
export const MTO_MINE_ENDPOINT = "/api/preorders/mine/physical";

export function preorderCancelEndpoint(preorderId: string): string {
  return `/api/preorders/${preorderId}/cancel`;
}
export function mtoProofApproveEndpoint(id: string): string {
  return `/api/preorders/${id}/proof/approve`;
}
export function mtoProofRejectEndpoint(id: string): string {
  return `/api/preorders/${id}/proof/reject`;
}
export function mtoCancelPhysicalEndpoint(id: string): string {
  return `/api/preorders/${id}/cancel-physical`;
}
export function mtoConfirmChargeEndpoint(id: string): string {
  return `/api/preorders/${id}/confirm-charge`;
}

/* ─── The buyer's deliveries (GET /api/shops/my-purchases) ─────── */

export interface ShopPurchaseRow {
  /** The API's field name (saleId: sale_event_id — the name the
   *  whole shops module uses; the 2D panel's header records the
   *  incident where a different name keyed every row undefined). */
  saleId: string;
  orderId: string;
  productId: string | null;
  productName: string | null;
  /** Null when the sale produced no delivery row: the API marks
   *  those deliveryMissing and the row renders as an order
   *  record, never a dead Download button. */
  downloadUrl: string | null;
  fileName: string | null;
  deliveredAt: string;
  deliveryMissing: boolean;
  productType: string | null;
  /** Product pre-orders (Stack 20 item 1): an awaiting pre-order
   *  shows "arrives <date>" with a cancel-and-refund door instead
   *  of a download; at release the delivery row replaces it. */
  preorder: boolean;
  preorderId: string | null;
  releaseAt: string | null;
}

function parseShopPurchase(v: unknown): ShopPurchaseRow | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const row = v as Record<string, unknown>;
  if (typeof row["saleId"] !== "string" || !row["saleId"]) return null;
  const str = (k: string): string | null =>
    typeof row[k] === "string" && row[k] ? (row[k] as string) : null;
  return {
    saleId: row["saleId"],
    orderId: typeof row["orderId"] === "string" ? row["orderId"] : "",
    productId: str("productId"),
    productName: str("productName"),
    downloadUrl: str("downloadUrl"),
    fileName: str("fileName"),
    deliveredAt: typeof row["deliveredAt"] === "string" ? row["deliveredAt"] : "",
    deliveryMissing: row["deliveryMissing"] === true,
    productType: str("productType"),
    preorder: row["preorder"] === true,
    preorderId: str("preorderId"),
    releaseAt: str("releaseAt"),
  };
}

/** The my-purchases payload, narrowed. Null when the payload
 *  carries no purchases array at all — the read failed in shape,
 *  and the desk reports the failure instead of rendering an
 *  invented "nothing bought" (the 2D panel's honesty rule, and
 *  the World desks' standing one). Malformed rows drop out
 *  rather than rendering as invented purchases. */
export function parseShopPurchases(payload: unknown): ShopPurchaseRow[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { purchases?: unknown }).purchases;
  if (!Array.isArray(rows)) return null;
  return rows.map(parseShopPurchase).filter((r): r is ShopPurchaseRow => r !== null);
}

/** What a purchase row offers the buyer, in the 2D panel's own
 *  precedence: an awaiting pre-order first (arrives + the refund
 *  door), then a delivery that never landed (an order record),
 *  then the download. A pre-order row whose preorderId is missing
 *  cannot offer the refund door, so it falls through honestly. */
export type PurchaseRowAction = "preorder" | "record" | "download";
export function purchaseRowAction(row: ShopPurchaseRow): PurchaseRowAction {
  if (row.preorder && row.preorderId) return "preorder";
  if (row.deliveryMissing || !row.downloadUrl) return "record";
  return "download";
}

/** The short order label the 2D panel prints: the order id's
 *  first 8 characters, beside the word "Order". */
export function purchaseOrderShort(orderId: string): string {
  return orderId.slice(0, 8);
}

/* ─── Made-to-order money display ───────────────────────────────── */

/** The 2D panel's money format for MTO amounts, verbatim:
 *  cents → "$12.34". (The status words themselves ride the
 *  shared PHYSICAL_PREORDER_STATUS_KEY map in shop-stands.ts.) */
export function mtoMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** The approve answer, narrowed: POST …/proof/approve answers
 *  { clientSecret } for the embedded payment box. Anything else
 *  is null — the desk surfaces the failure, it never mounts a
 *  payment box on an invented secret. */
export function parseApproveClientSecret(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const secret = (payload as { clientSecret?: unknown }).clientSecret;
  return typeof secret === "string" && secret ? secret : null;
}
