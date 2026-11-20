/**
 * product-gifts.ts — the pure logic behind the World's product
 * gifting desks (Stack 50 wave 4, item B4-11): sending a store
 * PRODUCT as a gift (the storefront product page's
 * GiftThisProductPanel) and claiming one (the Library's
 * GiftsForYou) had no World form at all. The World's existing
 * gift surfaces are a DIFFERENT feature — gift CARDS
 * (GiftCardsDesk, /api/gift-cards/*: stored value for one
 * creator's store) and membership gifting at the Crowns stand.
 * A gifted product is the product itself, held for the
 * recipient until they claim it into their purchases. The two
 * desks here keep that distinction in their copy and their
 * rails, and never touch the gift-card rails.
 *
 * THE RAILS ARE THE 2D PANELS' OWN — no parallel API:
 *   GET  /api/storefront/products?slug=     public: a creator's
 *                                           active store
 *                                           products (the send
 *                                           desk's picker source)
 *   POST /api/product-gifts/purchase        auth: buy the
 *                                           product as a gift —
 *                                           Visual Bucs at the
 *                                           product's real
 *                                           listed price
 *   GET  /api/product-gifts/mine            auth: received +
 *                                           sent gifts
 *   POST /api/product-gifts/:id/claim       auth (recipient)
 *   POST /api/product-gifts/:id/resend      auth (buyer)
 *
 * THE MONEY TRUTH, mirrored from the 2D panel: price_cents IS
 * the Visual Bucs price (the panel's x100 rule — a $12.00
 * product costs 1,200 VB), no markup, no gift fee on top. The
 * purchase is a paid call, so in-World it rides the confirmed
 * spend seam (confirmedFetch) with overrideCost set to the
 * exact total the buyer sees — the desk's send is confirmed at
 * the figure on its own button. (The 2D panel fires a plain
 * fetch; the World's house law — every paid call rides
 * confirmedFetch — is the standard the desk follows, and the
 * override carries the panel's own price math.) The purchase
 * body is the panel's exact body, per-intent idempotency key
 * included. Claim and resend move no money for the tapper, so
 * they ride plain authed fetches, exactly as GiftsForYou does.
 *
 * GIFTABILITY mirrors the panel (and the server, which refuses
 * the same three): gift_card products keep their own gift-card
 * checkout, services aren't giftable, and a free product has
 * nothing to gift — the picker simply doesn't offer them.
 *
 * HONESTY: payloads whose containers are missing parse to
 * null — the desks render failed states with retries, never an
 * invented empty store or an invented "no gifts" (GiftsForYou
 * renders nothing on a failed read; the World desk's standing
 * law is the stronger one — error + retry — and it governs
 * here). A malformed row drops out rather than rendering as an
 * invented product or gift.
 *
 * Everything in this module is pure (no fetch, no React); the
 * components in components/world/native/ProductGiftingDesk.tsx
 * are the shells that fetch and render.
 */

export const PRODUCT_GIFTS_MINE_PATH = "/api/product-gifts/mine";
export const PRODUCT_GIFTS_PURCHASE_PATH = "/api/product-gifts/purchase";

export function productGiftClaimPath(id: string): string {
  return `/api/product-gifts/${encodeURIComponent(id)}/claim`;
}
export function productGiftResendPath(id: string): string {
  return `/api/product-gifts/${encodeURIComponent(id)}/resend`;
}
export function storefrontProductsPath(slug: string): string {
  return `/api/storefront/products?slug=${encodeURIComponent(slug)}`;
}

/* ─── The send picker's products ────────────────────────────────── */

export interface GiftableProduct {
  id: string;
  title: string;
  kind: string;
  /** The listed price in cents — which IS the Visual Bucs
   *  price under the panel's x100 rule. */
  priceCents: number;
}

/** The panel's giftability rule (the server refuses the same
 *  three): not a gift card, not a service, not free. */
export function isGiftableProduct(p: GiftableProduct): boolean {
  return p.kind !== "gift_card" && p.kind !== "service" && p.priceCents > 0;
}

function parseGiftableProduct(v: unknown): GiftableProduct | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const row = v as Record<string, unknown>;
  if (typeof row["id"] !== "string" || !row["id"]) return null;
  if (typeof row["title"] !== "string" || !row["title"]) return null;
  if (typeof row["priceCents"] !== "number" || !Number.isFinite(row["priceCents"])) return null;
  return {
    id: row["id"],
    title: row["title"],
    kind: typeof row["kind"] === "string" ? row["kind"] : "digital",
    priceCents: row["priceCents"],
  };
}

/** GET /api/storefront/products?slug= → the store's products,
 *  giftable ones only (the picker never offers what the server
 *  would refuse). Null when the payload carries no products
 *  array — a failed read in shape, never an invented store. */
export function parseGiftableProducts(payload: unknown): GiftableProduct[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { products?: unknown }).products;
  if (!Array.isArray(rows)) return null;
  return rows
    .map(parseGiftableProduct)
    .filter((p): p is GiftableProduct => p !== null)
    .filter(isGiftableProduct);
}

/** The send total the buyer confirms: list price × quantity,
 *  in Visual Bucs (priceCents IS the VB price). */
export function giftTotalVb(product: GiftableProduct, quantity: number): number {
  return product.priceCents * Math.max(1, quantity);
}

/** The purchase body — the 2D panel's exact body: optional
 *  message and delivery date ride only when the buyer gave
 *  them, and a delivery date becomes 09:00 local that day, the
 *  panel's own conversion. */
export function buildGiftPurchaseBody(input: {
  productId: string;
  recipientEmail: string;
  giftMessage: string;
  deliveryDate: string;
  quantity: number;
  idempotencyKey: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    productId: input.productId,
    recipientEmail: input.recipientEmail.trim(),
    quantity: Math.max(1, input.quantity),
    idempotencyKey: input.idempotencyKey,
  };
  if (input.giftMessage.trim()) body["giftMessage"] = input.giftMessage.trim();
  if (input.deliveryDate) {
    body["deliveryAt"] = new Date(`${input.deliveryDate}T09:00:00`).toISOString();
  }
  return body;
}

/** The recipient gate the panel's button enforces: a non-empty
 *  email shape (the server validates the address for real; the
 *  desk only refuses to fire an obvious non-address). */
export function giftRecipientReady(email: string): boolean {
  const v = email.trim();
  return v.length >= 3 && v.includes("@") && v.includes(".");
}

/* ─── Mine: received + sent ─────────────────────────────────────── */

export type ProductGiftStatus = "scheduled" | "awaiting_claim" | "claimed";

export interface ProductGift {
  id: string;
  productId: string | null;
  productTitle: string;
  storeName: string | null;
  giftMessage: string | null;
  amountCents: number;
  claimableCents: number;
  status: ProductGiftStatus;
  deliveryAt: string;
  resendCount: number;
}

export interface ProductGiftsMine {
  received: ProductGift[];
  sent: ProductGift[];
}

function parseProductGift(v: unknown): ProductGift | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const row = v as Record<string, unknown>;
  if (typeof row["id"] !== "string" || !row["id"]) return null;
  if (typeof row["productTitle"] !== "string") return null;
  const status = row["status"];
  if (status !== "scheduled" && status !== "awaiting_claim" && status !== "claimed") return null;
  const num = (k: string) =>
    typeof row[k] === "number" && Number.isFinite(row[k]) ? (row[k] as number) : 0;
  const strOrNull = (k: string) =>
    typeof row[k] === "string" && row[k] ? (row[k] as string) : null;
  return {
    id: row["id"],
    productId: strOrNull("productId"),
    productTitle: row["productTitle"],
    storeName: strOrNull("storeName"),
    giftMessage: strOrNull("giftMessage"),
    amountCents: num("amountCents"),
    claimableCents: num("claimableCents"),
    status,
    deliveryAt: typeof row["deliveryAt"] === "string" ? row["deliveryAt"] : "",
    resendCount: num("resendCount"),
  };
}

function giftList(v: unknown): ProductGift[] | null {
  if (!Array.isArray(v)) return null;
  return v.map(parseProductGift).filter((g): g is ProductGift => g !== null);
}

/** GET /api/product-gifts/mine → received + sent, or null when
 *  either shelf is missing (shape drift is a failed load,
 *  never an invented "no gifts"). */
export function parseProductGiftsMine(payload: unknown): ProductGiftsMine | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const received = giftList((payload as { received?: unknown }).received);
  const sent = giftList((payload as { sent?: unknown }).sent);
  if (!received || !sent) return null;
  return { received, sent };
}

/** What a received gift offers its recipient, in GiftsForYou's
 *  own precedence: an awaiting gift claims, a scheduled one is
 *  on its way, a claimed one is done. */
export type ReceivedGiftAction = "claim" | "scheduled" | "claimed";
export function receivedGiftAction(g: ProductGift): ReceivedGiftAction {
  if (g.status === "awaiting_claim") return "claim";
  if (g.status === "scheduled") return "scheduled";
  return "claimed";
}

/** A sent gift can be re-sent (nudged) only while it is still
 *  unclaimed — the panel offers the resend on its open sent
 *  rows; a claimed gift's resend door is gone. */
export function sentGiftCanResend(g: ProductGift): boolean {
  return g.status !== "claimed";
}

/** The note a claim/resend/purchase answer carries, narrowed:
 *  the rail's own words, or null (the desk falls back to its
 *  catalog line — never an invented server sentence). */
export function parseGiftNote(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const note = (payload as { note?: unknown }).note;
  return typeof note === "string" && note ? note : null;
}
