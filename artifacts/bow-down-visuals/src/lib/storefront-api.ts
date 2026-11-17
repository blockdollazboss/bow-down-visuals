import { apiErrorMessage } from "./api-error";
/**
 * storefront-api.ts — typed client for the Sell Everything storefront API.
 *
 * Conventions: authed helpers take the token from useAuth().getAccessToken().
 * Public helpers need no token. Money is REAL dollars via Stripe — never
 * Visual Bucs — with ONE exception: Office Hours services (#167), the
 * VB-priced session shape whose door lives at the bottom of this file.
 * Keep the two economies separate in every label.
 */

export type StoreProductKind = "download" | "merch" | "digital" | "service" | "ticket" | "course" | "gift_card";

export interface RelatedLink { label: string; url: string; }

export interface BookingWindowDTO {
  start: string; // "HH:MM" 24h wall time in the availability timezone
  end: string; // "HH:MM", strictly after start
}

/** The creator's booking grid, exactly the server rail's shape
    (api lib/booking-slots.ts): weekly windows in the creator's
    timezone (weekday 0 = Sunday) plus optional per-date overrides. */
export interface BookingAvailabilityDTO {
  timezone: string;
  weekly: Array<BookingWindowDTO & { weekday: number }>;
  overrides?: Array<{ date: string; windows: BookingWindowDTO[] | null }>;
  slot_step_min?: number;
  buffer_min?: number;
  min_notice_min?: number;
  max_advance_days?: number;
}

export interface ServiceDetails {
  duration_min?: number;
  location?: string;
  booking_calendar_link?: string;
  notes?: string;
  /* Office Hours (#167): a 1:1 session sold in Visual Bucs and held as
     a video call inside Messages — the one VB-priced service shape.
     price_vb is the VB price; price_cents stays 0/unused for it. */
  office_hours?: boolean;
  price_vb?: number;
  booking_enabled?: boolean;
  availability?: BookingAvailabilityDTO;
}

interface ProductLinks {
  creatorUrl: string;
  creatorName: string;
  productUrl: string;
  eventUrl: string | null;
  eventTitle: string | null;
}

/* ── Order bumps (feature #13): one add-on offer per product ──────────
   The seller attaches another of their own products; the buyer ticks
   it at checkout. Prices are always the seller-set product price (or a
   seller-set % off it) — the server computes every total. */
interface BumpOfferDTO {
  productId: string;
  title: string;
  kind: string;
  listPriceCents: number;
  listPrice: string;
  percentOff: number;
  priceCents: number;
  price: string;
  productUrl: string;
}

interface BumpConfigDTO {
  bumpProductId: string;
  percentOff: number;
}

/* Timed drop (#25): the product's drop state as the server computes it
   from drop_at (UTC instant, ISO string). state 'upcoming' = the
   product page is the drop page (countdown + capture, not buyable);
   'live' = the moment passed (the sweeper also flips + notifies). */
export interface ProductDropDTO {
  id: string;
  state: "upcoming" | "live";
  isUpcoming: boolean;
  dropAt: string | null;
  notifiedAt: string | null;
  captureCount?: number;
}

export interface StoreProductDTO {
  id: string;
  profileId: string;
  kind: StoreProductKind;
  title: string;
  description: string;
  priceCents: number;
  price: string;
  compareAtCents: number | null;
  inventory: number;
  soldOut: boolean;
  unlimited: boolean;
  mediaUrls: string[];
  /* #29: index-aligned accessibility descriptions for mediaUrls. */
  mediaAltTexts?: string[];
  serviceDetails: ServiceDetails | null;
  /** kind='gift_card': seller-set amounts (cents) the buyer picks from. */
  giftCardDenominationsCents: number[] | null;
  eventId: string | null;
  relatedLinks: RelatedLink[];
  isActive: boolean;
  createdAt: string;
  links: ProductLinks;
  /** The live add-on offer a buyer can tick, or null. */
  bump: BumpOfferDTO | null;
  /** The seller's raw add-on setting (dashboard), or null. */
  bumpConfig: BumpConfigDTO | null;
  /* Creator Product Affiliates (#16): the creator-set per-product
     affiliate switch + commission (bps of the creator's cut, and its
     display %). Optional: older payloads may not carry them. */
  affiliatesEnabled?: boolean;
  affiliateCommissionBps?: number | null;
  affiliateCommissionPct?: string | null;
  /* Product pre-orders (Stack 20 item 1): the badge state + release
     instant + the charge-at-order fact, computed server-side
     (lib/preorders preorderPayload). Absent on older payloads. */
  preorder?: {
    isPreorder: boolean;
    releaseAt: string | null;
    released: boolean;
    chargedAtOrder: boolean;
    requiresProof?: boolean;
    chargedAtProofApproval?: boolean;
  };
  /* Co-seller revenue splits (Wave 4 #36): the sellers sharing this
     product's net, presented with names; null/absent = solo product.
     The editor surface ships with Preview 2; the payload is typed
     end-to-end now so it can dock straight into the dashboard. */
  splits?: ProductSplitDTO[] | null;
  /* Null when the product has no drop scheduled. */
  drop: ProductDropDTO | null;
  /* Back-in-stock alerts (#37): fans currently waiting for a restock.
     The seller's demand signal; rides list + detail payloads. */
  stockAlertWaiting?: number;
}

/* Removed 2026-10-10: FeeSplit was only used by dead getProduct. */

/** One receipt line: the main purchase, plus the add-on as its own
    line when the order carries one (feature #13). A post-purchase
    upsell order's single line carries role "upsell" (Wave 3). */
export interface OrderLineDTO {
  role: "main" | "bump" | "upsell";
  productId: string | null;
  title: string;
  kind: string | null;
  quantity: number;
  grossCents: number; gross: string;
  platformFeeCents: number; platformFee: string;
  netCents: number; net: string;
}

export interface StoreOrderDTO {
  id: string;
  /** Which sales ledger this row came from: the profile store
      ("storefront") or a customer shop ("shop"). Both ride the one
      Orders list so the seller sees one truth (Gate #5 P2-1). */
  source?: "storefront" | "shop";
  /** Customer-shop rows: the shop the sale came through. */
  shopName?: string | null;
  productId: string | null;
  productTitle: string;
  productKind: string;
  quantity: number;
  grossCents: number; gross: string;
  platformFeeCents: number; platformFee: string; platformFeePct: number;
  netCents: number; net: string;
  lines: OrderLineDTO[];
  /** Post-purchase upsell orders (Wave 3) link to the prompting order. */
  parentOrderId?: string | null;
  isUpsell?: boolean;
  discountCode: string | null;
  status: string;
  fulfillmentNote: string | null;
  createdAt: string;
  links: { productUrl: string | null; creatorUrl: string | null };
}

export interface DiscountCodeDTO {
  id: string;
  code: string;
  percentOff: number;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  isActive: boolean;
  createdAt?: string;
  appliesTo?: string;
}

export interface ChecklistItem {
  id: string; title: string; detail: string; cta: string; href: string;
  priority: number; done: boolean;
}

export interface MoneyChecklist {
  earnings: {
    orderCount: number;
    grossCents: number; feeCents: number; netCents: number;
    gross: string; fee: string; net: string;
    platformFeePct: number;
    /** The unified pending-payout figure (every payable rail, settled
        cash-outs subtracted) — the same number the Get Paid card
        shows. Optional: older responses fall back to net. */
    pendingPayoutCents?: number;
    pendingPayout?: string;
    pendingPayoutNote: string;
  };
  checklist: ChecklistItem[];
  nextMove: ChecklistItem | null;
  links: { storeUrl: string; dashboardUrl: string; ordersUrl: string; trackerNote: string };
}

/** One co-seller's share of a product (Wave 4 #36). Shares across
    the list sum to exactly 100 and always include the product owner;
    the split divides the seller NET (the flat 5% platform fee comes
    off the top first). `name`/`slug` are presentation-only, present
    on reads. */
export interface ProductSplitDTO {
  userId: string;
  sharePct: number;
  name?: string | null;
  slug?: string | null;
}

/** The write shape for splits: sellers set the percentages
    themselves; the server validates the sum-to-100 contract. */
export interface ProductSplitInput {
  userId: string;
  sharePct: number;
}

export interface CreateProductInput {
  kind: StoreProductKind;
  title: string;
  description?: string;
  priceCents: number;
  compareAtCents?: number | null;
  inventory?: number;
  mediaUrls?: string[];
  /* #29: index-aligned accessibility descriptions for mediaUrls. */
  mediaAltTexts?: string[];
  serviceDetails?: ServiceDetails | null;
  giftCardDenominationsCents?: number[] | null;
  eventId?: string | null;
  relatedLinks?: RelatedLink[];
  isActive?: boolean;
  /* #16: creator-set affiliate switch + commission bps (required by the
     server when the switch is on — the % is never invented). */
  affiliateEnabled?: boolean;
  affiliateCommissionBps?: number | null;
  /* #36: co-seller splits on create; PATCH (Partial) semantics:
     absent = keep, null = clear the co-sellers, list = replace. */
  splits?: ProductSplitInput[] | null;
  /* Product pre-orders (Stack 20 item 1): digital kinds only; the
     release instant as UTC ISO. PATCH semantics: absent = keep. */
  isPreorder?: boolean;
  preorderReleaseAt?: string | null;
  /* Made-to-order half (0348): kind 'merch' only. */
  preorderProofRequired?: boolean;
}

const BASE = "/api/storefront";

async function req<T>(path: string, token: string | null, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { ...headers, ...(init?.headers ?? {}) } });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = data as { error?: string; message?: string };
    throw new Error(apiErrorMessage(err, `Request failed (${res.status})`));
  }
  return data as T;
}

const get = <T,>(path: string, token: string | null = null) => req<T>(path, token);
const post = <T,>(path: string, body: unknown, token: string | null) =>
  req<T>(path, token, { method: "POST", body: JSON.stringify(body ?? {}) });
const patch = <T,>(path: string, body: unknown, token: string | null) =>
  req<T>(path, token, { method: "PATCH", body: JSON.stringify(body ?? {}) });
const put = <T,>(path: string, body: unknown, token: string | null) =>
  req<T>(path, token, { method: "PUT", body: JSON.stringify(body ?? {}) });
const del = <T,>(path: string, token: string | null) => req<T>(path, token, { method: "DELETE" });

/* ── Public ─────────────────────────────────────────────────────────── */
export const listProducts = (slug: string) =>
  get<{ profile: { id: string; slug: string; displayName: string }; products: StoreProductDTO[]; feeNote: string }>(
    `/products?slug=${encodeURIComponent(slug)}`
  );

/* Removed 2026-10-10: getProduct was dead (zero imports). */


/* ── Buyer ──────────────────────────────────────────────────────────── */

/* Removed 2026-10-10: verifyPurchase + myPurchases were dead (zero imports). */

/* ── Post-purchase upsell (Wave 3): the designated add-on, offered
   once after a purchase completes. One click charges the payment
   method the completed checkout saved — the price and fee figures
   are the server's snapshot, exactly what accept charges. */
export interface UpsellOfferDTO {
  orderId: string;
  productId: string;
  title: string;
  kind: string;
  listPriceCents: number; listPrice: string;
  percentOff: number;
  priceCents: number; price: string;
  platformFeeCents: number; platformFee: string; platformFeePct: number;
  creatorCents: number; creatorAmount: string;
  paymentMethod: { brand: string | null; last4: string | null } | null;
  note: string;
}

interface UpsellReceiptLineDTO {
  role: "upsell";
  productId: string | null;
  title: string;
  kind: string | null;
  quantity: number;
  grossCents: number; gross: string;
  platformFeeCents: number; platformFee: string;
  creatorCents: number; creatorAmount: string;
}

export interface UpsellOrderDTO {
  id: string;
  parentOrderId: string | null;
  isUpsell: boolean;
  productId: string | null;
  productTitle: string;
  productKind: string;
  quantity: number;
  amountCents: number; amount: string;
  platformFeeCents: number; platformFee: string; platformFeePct: number;
  creatorAmountCents: number; creatorAmount: string;
  fulfillmentNote: string | null;
  lines: UpsellReceiptLineDTO[];
}

export const getUpsellOffer = (token: string, orderId: string) =>
  get<{ upsell: UpsellOfferDTO | null }>(`/orders/${orderId}/upsell`, token);

export const acceptUpsell = (token: string, orderId: string) =>
  post<{
    success: boolean; duplicate: boolean;
    order: UpsellOrderDTO | null;
    delivery: { url: string; expiresAt: string; maxUses: number } | null;
    note: string;
  }>(`/orders/${orderId}/upsell/accept`, {}, token);

export const declineUpsell = (token: string, orderId: string) =>
  post<{ ok: boolean; status: string; duplicate?: boolean }>(`/orders/${orderId}/upsell/decline`, {}, token);

/* ── Office Hours booking (#167) ──────────────────────────────────────
   The one VB-priced door in this client. The slots read is public;
   it names the price and the book endpoint itself when the service
   is Office Hours. Booking charges Visual Bucs on the server rail
   and confirms immediately — no checkout session, no card, and the
   answer carries the Messages door the session happens behind. */
export interface ProductSlotDTO {
  startUtc: string;
  endUtc: string;
}

export interface ProductSlotsDTO {
  bookable: boolean;
  /** Present when bookable is false: the server's plain reason. */
  reason?: string;
  timezone?: string;
  durationMin?: number;
  days?: Array<{ date: string; slots: ProductSlotDTO[] }>;
  officeHours?: boolean;
  priceVb?: number | null;
  bookEndpoint?: string | null;
  note?: string;
}

export const getProductSlots = (id: string) =>
  get<ProductSlotsDTO>(`/product/${id}/slots`);

export interface OfficeHoursBookedDTO {
  booked: true;
  orderId: string;
  priceVb: number;
  balanceAfter: number;
  startUtc: string;
  endUtc: string;
  creatorTimezone: string;
  buyerTimezone: string;
  medium: string;
  /** The Messages thread the session happens in (server-built). */
  messagesUrl: string;
  note: string;
}

export const bookOfficeHours = (
  token: string,
  id: string,
  bookingStartUtc: string,
  buyerTimezone?: string,
) =>
  post<OfficeHoursBookedDTO>(`/product/${id}/office-hours/book`, {
    bookingStartUtc,
    ...(buyerTimezone ? { buyerTimezone } : {}),
  }, token);

/* ── Seller ─────────────────────────────────────────────────────────── */
export const createProduct = (token: string, input: CreateProductInput) =>
  post<{ product: StoreProductDTO }>("/products", input, token);

export const updateProduct = (token: string, id: string, input: Partial<CreateProductInput>) =>
  patch<{ product: StoreProductDTO }>(`/products/${id}`, input, token);

export const deactivateProduct = (token: string, id: string) =>
  del<{ ok: boolean }>(`/products/${id}`, token);

/** Attach (or clear, with bumpProductId null) a product's add-on offer.
    `offerLive` in the response says whether buyers can see it now. */
export const setProductBump = (
  token: string,
  id: string,
  input: { bumpProductId: string | null; percentOff?: number }
) =>
  put<{ product: StoreProductDTO; offerLive: boolean }>(`/products/${id}/bump`, input, token);
/* ── Timed drops (#25) ──────────────────────────────────────────────────
   dropAt is an ISO 8601 instant: the creator's picked local moment,
   converted with toISOString() (UTC) before it leaves the browser. */
export const scheduleProductDrop = (token: string, id: string, dropAtIso: string) =>
  req<{ drop: (ProductDropDTO & { captureCount: number }) | null }>(
    `/products/${id}/drop`, token, { method: "PUT", body: JSON.stringify({ dropAt: dropAtIso }) },
  );

export const cancelProductDrop = (token: string, id: string) =>
  del<{ ok: boolean; drop: null }>(`/products/${id}/drop`, token);

export const getProductDrop = (token: string, id: string) =>
  get<{
    drop: (ProductDropDTO & { captureCount: number }) | null;
    captures: { email: string; name: string | null; capturedAt: string }[];
    captureCount: number;
  }>(`/products/${id}/drop`, token);

/** Public: join a product's drop list from its drop page. The email
    also joins the creator's email list server-side (source 'drop'). */

/* ── Back-in-stock alerts (#37) ────────────────────────────────────────
   The signed-in fan's one-tap wait on a sold-out product. Fires once
   through the notifications rail when stock returns (plus an email
   only when the fan already subscribes to the seller's list), then
   the wait is consumed — re-subscribing is a fresh tap. */
interface StockAlertStateDTO {
  subscribed: boolean;
  waitingCount: number;
  soldOut: boolean;
}

export const getStockAlert = (token: string, id: string) =>
  get<StockAlertStateDTO>(`/products/${id}/stock-alert`, token);

export const subscribeStockAlert = (token: string, id: string) =>
  post<{ subscribed: boolean; alreadyWaiting: boolean; waitingCount: number }>(
    `/products/${id}/stock-alert`, {}, token,
  );

export const unsubscribeStockAlert = (token: string, id: string) =>
  del<{ subscribed: boolean; wasWaiting: boolean }>(`/products/${id}/stock-alert`, token);

export const listDiscounts = (token: string) =>
  get<{ codes: DiscountCodeDTO[] }>("/discounts", token);

export const createDiscount = (
  token: string,
  input: { code: string; percentOff: number; maxUses?: number; expiresAt?: string | null }
) => post<{ code: DiscountCodeDTO }>("/discounts", input, token);

export const updateDiscount = (
  token: string, id: string, input: { isActive?: boolean; expiresAt?: string | null; maxUses?: number }
) => patch<{ ok: boolean }>(`/discounts/${id}`, input, token);

export const deleteDiscount = (token: string, id: string) => del<{ ok: boolean }>(`/discounts/${id}`, token);

export const mySales = (token: string) =>
  get<{
    orders: StoreOrderDTO[];
    totals: { grossCents: number; feeCents: number; netCents: number; gross: string; fee: string; net: string; platformFeePct: number };
    note: string;
  }>("/orders/sales", token);

export const logSaleToTracker = (token: string, orderId: string) =>
  post<{ entry: { id: string; amountCents: number; amount: string; date: string }; moneyTrackerUrl: string }>(
    `/orders/${orderId}/log-to-tracker`, {}, token
  );

export const confirmServiceBooking = (token: string, orderId: string, confirmed: boolean, note?: string) =>
  post<{ ok: boolean; note: string }>(`/orders/${orderId}/service-confirm`, { confirmed, note }, token);

export const moneyChecklist = (token: string) =>
  get<MoneyChecklist>("/money-checklist", token);

/* ── Commerce tracking pixels (wave-4 #41) ──────────────────────────
   The storefront owner's own Meta/TikTok/Google IDs (the release
   rail's per-release fields, at store level). ready=false on a
   pre-migration install: the settings card says so honestly instead
   of pretending a save landed. */
interface StorefrontPixelsDto {
  ready: boolean;
  pixels: { metaPixelId: string | null; tiktokPixelId: string | null; googleTagId: string | null };
}

export const getStorefrontPixels = (token: string) =>
  get<StorefrontPixelsDto>("/pixels", token);

export const saveStorefrontPixels = (
  token: string,
  pixels: { metaPixelId: string; tiktokPixelId: string; googleTagId: string },
) => patch<{ ok: boolean; ready: boolean; pixels: StorefrontPixelsDto["pixels"] }>("/pixels", pixels, token);

export const emailPromoteHook = (token: string, productId?: string) =>
  get<{
    lists: { id: string; name: string; subscribers: number }[];
    prefill: {
      subject: string; body: string; draftEndpoint: string; method: string;
      payloadShape: Record<string, string>;
    } | null;
  }>(`/promote/email${productId ? `?productId=${encodeURIComponent(productId)}` : ""}`, token);

/* ── Shopify CSV bridge (factual format label only) ───────────────────
   Import a Shopify products CSV into this store, or export catalog /
   orders / fan list as Shopify-format CSV files. Preview first: every
   row comes back as create / update / image / reject-with-reason before
   anything is saved. */
interface ShopifyImportRowDTO {
  row: number;
  handle: string;
  sku: string | null;
  title: string | null;
  action: "create" | "update" | "image" | "reject";
  reason?: string;
  warnings: string[];
  productId?: string;
}

export interface ShopifyImportResultDTO {
  summary: { products: number; listings: number; creates: number; updates: number; images: number; rejected: number };
  rows: ShopifyImportRowDTO[];
}

export const previewShopifyImport = (token: string, csv: string) =>
  post<ShopifyImportResultDTO>("/shopify-import/preview", { csv }, token);

export const commitShopifyImport = (token: string, csv: string) =>
  post<ShopifyImportResultDTO>("/shopify-import/commit", { csv }, token);

export type ShopifyExportKind = "products" | "orders" | "customers";

export async function downloadShopifyExport(
  token: string,
  kind: ShopifyExportKind,
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(`${BASE}/shopify-export/${kind}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new Error(apiErrorMessage(data, `Export failed (${res.status})`));
  }
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  return { blob: await res.blob(), filename: match?.[1] ?? `shopify-${kind}.csv` };
}

/* ── Money formatting (real dollars; never Visual Bucs) ─────────────── */
export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const dollarsToCents = (dollars: string | number) =>
  Math.round(Number(dollars) * 100);

export const KIND_LABELS: Record<StoreProductKind, string> = {
  download: "Download",
  merch: "Merch",
  digital: "Digital",
  service: "Service",
  ticket: "Ticket",
  course: "Course",
  gift_card: "Gift card",
};

export const KIND_EMOJI: Record<StoreProductKind, string> = {
  download: "⬇️",
  merch: "👕",
  digital: "💾",
  service: "📅",
  ticket: "🎟️",
  course: "🎓",
  gift_card: "🎁",
};

/* ── Gift cards (Stack-100 #3 #26) ─────────────────────────────────────
   Stored value for ONE creator's whole store — real money, never
   Visual Bucs. Bought for a recipient (email delivery), redeemed as
   tender inside the existing checkouts. */
const GIFT_BASE = "/api/gift-cards";

export interface GiftCardDTO {
  id: string;
  codeLast4: string;
  status: string;
  initialCents: number;
  balanceCents: number;
  reservedCents: number;
  availableCents: number;
  recipientEmail: string;
  storeName: string | null;
  createdAt: string;
}

async function giftReq<T>(path: string, token: string | null, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${GIFT_BASE}${path}`, { ...init, headers: { ...headers, ...(init?.headers ?? {}) } });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = data as { error?: string; message?: string };
    throw new Error(apiErrorMessage(err, `Request failed (${res.status})`));
  }
  return data as T;
}


export const giftCardBalance = (code: string) =>
  giftReq<{
    card: { codeLast4: string; status: string; balanceCents: number; balance: string; availableCents: number; initialCents: number };
    store: { name: string; url: string } | null;
    note: string;
  }>(`/balance?code=${encodeURIComponent(code)}`, null);

export const myGiftCards = (token: string) =>
  giftReq<{ bought: GiftCardDTO[]; received: GiftCardDTO[] }>("/mine", token);

export const soldGiftCards = (token: string) =>
  giftReq<{
    store: { name: string };
    liability: { issuedCents: number; issued: string; outstandingCents: number; outstanding: string; cardCount: number; note: string };
    cards: GiftCardDTO[];
  }>("/sold", token);

export const refundGiftCard = (token: string, id: string) =>
  giftReq<{ success: boolean; duplicate: boolean; refundedCents: number; refunded: string; note: string }>(
    `/${id}/refund`, token, { method: "POST", body: JSON.stringify({}) }
  );
