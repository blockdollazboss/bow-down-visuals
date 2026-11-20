/**
 * shop-stands.ts — the pure logic behind the palace's three Shop
 * Stands (NATIVE-PLAN §3.3): the Marketplace (Courtyard), the
 * Branding Shop (Atelier) and Crowns & Memberships (Royal Court).
 *
 * The stands' law: browsing, comparing and the cart happen fully
 * in-world; payment is the ONE sanctioned transfer (§3.9) — at the
 * money moment only, the stand POSTs its checkout endpoint and, when
 * the server hands back a hosted payment URL, opens it in a NEW TAB
 * (the palace tab stays exactly where it was). The cart button is
 * labelled for that moment, uniformly: CHECKOUT_TRANSFER_LABEL.
 *
 * Prices are never invented here: Marketplace prices come off the
 * storefront payload, Branding prices off BRANDING_PRODUCTS
 * (lib/branding-shop.ts — the same catalog the website shop sells
 * from), and Crown prices off the tier DTO the server computed
 * (the same DTO amounts the memberships page displays).
 *
 * Everything in this module is pure (no fetch, no React) so the
 * stands' money math and payload shaping are unit-tested; the
 * components in components/world/native/ShopStands.tsx stay thin
 * shells that fetch and render.
 */
import {
  addToCartLines,
  setCartLineQty,
  cartItemCount,
  cartTotalCents,
  dollarsToCents,
  type CartLine,
} from "@/lib/shops";
import {
  BRANDING_PRODUCTS,
  productByKey,
  type BrandStyle,
  type ColorKey,
  type ProductKey,
} from "@/lib/branding-shop";
import { SHOP_HEX_COLOR_RE } from "@/lib/shop-starters";
import { isUnreleasedPreorder } from "@/lib/preorder-state";
import {
  draftsFromPresented,
  splitsPayload,
  validateSplitsDraft,
  type SplitCoSellerDraft,
} from "@/lib/splits-editor";
import { fromDatetimeLocalValue, toDatetimeLocalValue } from "@/lib/world/scheduler-desk";

export type { SplitCoSellerDraft } from "@/lib/splits-editor";
import { isValidPixelId, type PixelKind } from "@/lib/smartlink-pixels";

/** The one marked door out (§3.9): the exact label on every stand's
 *  checkout action. It names where the walker is going — payment
 *  finishes on the website's hosted checkout, in a new tab. */
export const CHECKOUT_TRANSFER_LABEL = "Continue to checkout on the website";

/** Quote-only goods are never carted (the site's rule, kept): the
 *  stand shows this instead of an Add button, exactly as the page
 *  does for the premium die-cut rug. */
export const CONTACT_FOR_QUOTE_LABEL = "Contact for quote";

/* ─── Locale resolution (Stack 200 Lane E1, item E-3) ──────────────
   The constants above stay the canonical English labels (the value
   pins hold them); at render the stands resolve the words through
   the locale catalogs (worldCommerceStands.checkoutTransfer /
   contactForQuote) with the constant riding as the defaultValue,
   so a locale the catalogs haven't reached yet still reads exactly
   the uniform label. */

export type ShopStandsTranslate = (
  key: string,
  opts?: Record<string, unknown>,
) => string;

export function checkoutTransferLabel(t?: ShopStandsTranslate): string {
  return t
    ? t("worldCommerceStands.checkoutTransfer", { defaultValue: CHECKOUT_TRANSFER_LABEL })
    : CHECKOUT_TRANSFER_LABEL;
}

export function contactForQuoteLabel(t?: ShopStandsTranslate): string {
  return t
    ? t("worldCommerceStands.contactForQuote", { defaultValue: CONTACT_FOR_QUOTE_LABEL })
    : CONTACT_FOR_QUOTE_LABEL;
}

/* ─── Marketplace (GET /api/storefronts, /slug/:slug) ────────────── */

export interface HubShopDto {
  id: string;
  name: string;
  handle: string;
  tagline: string | null;
  product_count: number;
}

export interface PublicShopDto {
  id: string;
  name: string;
  handle: string;
  tagline: string | null;
  description: string | null;
}

export interface PublicProductDto {
  id: string;
  name: string;
  price_cents: number;
  description: string | null;
  image_url: string | null;
  /* Product pre-orders (Stack 20 item 1 + made-to-order 0348): the
     slug rail's product SELECT carries the seller's switch, the
     release instant and the design-proof flag verbatim (the same
     columns the 2D shop page reads). Absent on pre-migration
     payloads — every consumer below treats absence as "not a
     pre-order", never as a guess. */
  is_preorder?: boolean | null;
  preorder_release_at?: string | null;
  preorder_proof_required?: boolean | null;
  /* The full product-form fields (B4-04): the OWNER reads (the
     save rail's returned row, GET /api/shops/:id/products) carry
     the product kind, the affiliate offer, the image's alt text
     and the co-seller splits verbatim — the same columns the 2D
     My Shop page's Product type declares. Buyer reads carry the
     published affiliate offer and the alt text too, but NEVER the
     deliverable (the file is the buyer's only after paying), so
     on a public row these stay absent — absent means "not on
     this read", never a guess at the value. */
  product_type?: "digital" | "physical" | null;
  deliverable_url?: string | null;
  deliverable_name?: string | null;
  affiliate_enabled?: boolean;
  affiliate_commission_bps?: number | null;
  image_alt_text?: string | null;
  splits?: { userId: string; sharePct: number }[] | null;
  /* Owner-rail fields (wave 4, B4-05): the pause state and the
     raw order-bump attachment ride ONLY owner reads (the owner's
     product list, product save answers) — buyer reads never
     carry them, so both stay optional and absence reads as "not
     an owner row", never as a guess. posSellableProducts already
     honors status: a paused row is never sellable in person. */
  status?: "active" | "paused";
  bumpConfig?: ShopBumpConfig | null;
}

/** The raw order-bump attachment (feature #13): the add-on
 *  product + its percent off, as owner reads present it. */
export interface ShopBumpConfig {
  bumpProductId: string;
  percentOff: number;
}

/** The bump percent ceiling — the rail's own (api order-bumps
 *  MAX, mirrored by the store-growth seam). */
export const SHOP_BUMP_MAX_PERCENT_OFF = 90;

const SHOP_BUMP_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Narrow a raw bumpConfig — the rail's reader, mirrored: a
 *  UUID target and a whole percent 0-90, else no config. */
export function parseShopBumpConfig(v: unknown): ShopBumpConfig | null {
  if (!v || typeof v !== "object") return null;
  const row = v as Record<string, unknown>;
  if (typeof row["bumpProductId"] !== "string" || !SHOP_BUMP_UUID_RE.test(row["bumpProductId"])) return null;
  const pct = row["percentOff"];
  if (typeof pct !== "number" || !Number.isInteger(pct) || pct < 0 || pct > SHOP_BUMP_MAX_PERCENT_OFF) return null;
  return { bumpProductId: row["bumpProductId"], percentOff: pct };
}

/** A product row's pause truth — only the owner rail's explicit
 *  "paused" pauses; absence is the public row (active shelf). */
export function productIsPaused(p: Pick<PublicProductDto, "status">): boolean {
  return p.status === "paused";
}

interface DetailedCartLine extends CartLine {
  product: PublicProductDto;
}

/** Cart lines joined to their products (the shop page's own
 *  derivation): lines whose product vanished, or whose qty hit
 *  zero, drop out of the detailed cart. */
export function detailedMarketCart(
  cart: CartLine[],
  products: PublicProductDto[],
): DetailedCartLine[] {
  return cart
    .map((l) => ({ ...l, product: products.find((p) => p.id === l.productId)! }))
    .filter((l) => l.product && l.qty > 0);
}

export function marketCartTotalCents(lines: DetailedCartLine[]): number {
  return cartTotalCents(
    lines,
    new Map(lines.map((l) => [l.productId, l.product.price_cents])),
  );
}

export function marketCartCount(lines: DetailedCartLine[]): number {
  return cartItemCount(lines);
}

export { addToCartLines, setCartLineQty };

/** One Marketplace order line/total, as POST /api/storefronts/checkout
 *  answers it (201) since the real card checkout (0144): the order is
 *  recorded PENDING first and the response carries the hosted payment
 *  URL (`url` / `checkoutUrl`, read via `hostedCheckoutUrl`) — the sale
 *  only exists once the payment confirms. A free cart answers
 *  `free: true` + status "paid" instead: no card was needed. */
export interface MarketSaleReceipt {
  gross_cents: number;
  platform_fee_cents: number;
  seller_net_cents: number;
  platform_fee_pct?: number;
}

/** One line of a confirmed Marketplace order — the reward moment's
 *  raw material: the acquired item, named from server truth. */
interface MarketOrderLine {
  saleId: string;
  productId: string | null;
  productName: string | null;
  quantity: number;
  gross_cents: number;
  platform_fee_cents: number;
  seller_net_cents: number;
}

/** An order's truth, as POST /api/storefronts/checkout/verify and
 *  GET /api/storefronts/checkout/status report it. Only "paid" may
 *  ever render as paid — pending and expired stay labelled as what
 *  they are, and anything unrecognized reads as pending, never paid. */
type MarketOrderStatus = "paid" | "pending_payment" | "expired";

export interface MarketOrder {
  status: MarketOrderStatus;
  paid: boolean;
  gross_cents: number;
  platform_fee_cents: number;
  seller_net_cents: number;
  lines: MarketOrderLine[];
}

export function marketOrderFromPayload(payload: unknown): MarketOrder | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const raw = (typeof p["status"] === "string" ? p["status"] : null) ??
    (p["paid"] === true ? "paid" : null);
  const status: MarketOrderStatus = raw === "paid" ? "paid" : raw === "expired" ? "expired" : "pending_payment";
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const linesRaw = Array.isArray(p["lines"]) ? (p["lines"] as Array<Record<string, unknown>>) : [];
  return {
    status,
    /* Paid is a server claim, not a shape guess: status AND flag agree. */
    paid: status === "paid" && p["paid"] === true,
    gross_cents: num(p["gross_cents"]),
    platform_fee_cents: num(p["platform_fee_cents"]),
    seller_net_cents: num(p["seller_net_cents"]),
    lines: linesRaw.map((l) => ({
      saleId: String(l["saleId"] ?? ""),
      productId: typeof l["productId"] === "string" ? l["productId"] : null,
      productName: typeof l["productName"] === "string" ? l["productName"] : null,
      quantity: num(l["quantity"]) || 1,
      gross_cents: num(l["gross_cents"]),
      platform_fee_cents: num(l["platform_fee_cents"]),
      seller_net_cents: num(l["seller_net_cents"]),
    })),
  };
}

/** The localStorage key holding a shop's unfinished checkout session
 *  at the stand, so returning/reopening refreshes ITS status from the
 *  server instead of forgetting the order (or pretending it paid). */
export function marketPendingKey(handle: string): string {
  return `bdv-market-pending-${handle}`;
}

/** Sum the per-line sale receipts into the one receipt the stand
 *  shows (the shop page totals its lines exactly the same way). */
export function sumMarketReceipts(
  receipts: Array<Partial<MarketSaleReceipt>>,
): MarketSaleReceipt {
  return receipts.reduce<MarketSaleReceipt>(
    (acc, r) => ({
      gross_cents: acc.gross_cents + (r.gross_cents ?? 0),
      platform_fee_cents: acc.platform_fee_cents + (r.platform_fee_cents ?? 0),
      seller_net_cents: acc.seller_net_cents + (r.seller_net_cents ?? 0),
      platform_fee_pct: r.platform_fee_pct ?? acc.platform_fee_pct,
    }),
    { gross_cents: 0, platform_fee_cents: 0, seller_net_cents: 0 },
  );
}

/* ─── The hosted-checkout seam (all three stands) ────────────────── */

/** The hosted payment URL a checkout response carries, wherever
 *  that API puts it: Branding answers `checkoutUrl`, Memberships
 *  answers `url`. Anything else (a demo/mock completion, a free
 *  tier, a recorded Marketplace sale) carries none — null, and the
 *  stand stays in-world with its receipt/note instead of opening
 *  a tab to nowhere. */
export function hostedCheckoutUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { checkoutUrl?: unknown; url?: unknown };
  for (const v of [p.checkoutUrl, p.url]) {
    if (typeof v === "string" && /^https?:\/\//i.test(v)) return v;
  }
  return null;
}

/** A checkout that completed with no payment page at all: a free
 *  membership tier (`free: true`) or Branding's clearly-labelled
 *  demo mode (`mock`/`demo: true`, no STRIPE key on the server). */
export function checkoutCompletedInWorld(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as { free?: unknown; mock?: unknown; demo?: unknown };
  return p.free === true || p.mock === true || p.demo === true;
}

/* ─── Branding Shop (BRANDING_PRODUCTS + /api/branding-shop/*) ───── */

export interface BrandingCartLine {
  product: ProductKey;
  color: ColorKey;
  size: string;
  qty: number;
  /** The customer's uploaded logo (rugs) — sent as designUrl. */
  logoUrl?: string;
}

export function isQuoteOnly(key: ProductKey): boolean {
  return BRANDING_PRODUCTS.find((p) => p.key === key)?.quoteOnly === true;
}

/** Add one configured line to the branding cart (the page's own
 *  rule): quote-only goods are NEVER carted, and identical
 *  product+color+size lines merge with qty capped at 99. */
export function addBrandingCartLine(
  cart: BrandingCartLine[],
  line: BrandingCartLine,
): BrandingCartLine[] {
  if (isQuoteOnly(line.product)) return cart;
  const idx = cart.findIndex(
    (i) => i.product === line.product && i.color === line.color && i.size === line.size,
  );
  if (idx >= 0) {
    const next = [...cart];
    next[idx] = { ...next[idx]!, qty: Math.min(99, next[idx]!.qty + line.qty) };
    return next;
  }
  return [...cart, { ...line, qty: Math.min(99, Math.max(1, line.qty)) }];
}

/** Set a cart line's qty by index; zero (or less) removes the line. */
export function setBrandingCartQty(
  cart: BrandingCartLine[],
  idx: number,
  qty: number,
): BrandingCartLine[] {
  if (idx < 0 || idx >= cart.length) return cart;
  const next = [...cart];
  if (qty <= 0) next.splice(idx, 1);
  else next[idx] = { ...next[idx]!, qty: Math.min(99, qty) };
  return next;
}

export function brandingCartTotalCents(cart: BrandingCartLine[]): number {
  return cart.reduce((n, i) => n + productByKey(i.product).priceCents * i.qty, 0);
}

export interface BrandingShipping {
  name: string;
  email: string;
  address: string;
  city: string;
  state: string;
  zip: string;
}

/** The order-intake payload for POST /api/branding-shop/orders —
 *  the page's exact shape (the rug's logo rides as designUrl; the
 *  server recomputes every total from the catalog regardless). */
export function brandingOrderPayload(
  cart: BrandingCartLine[],
  shipping: BrandingShipping,
): Record<string, unknown> {
  return {
    items: cart.map((item) => ({
      product: item.product,
      color: item.color,
      size: item.size,
      qty: item.qty,
      ...(item.logoUrl ? { designUrl: item.logoUrl } : {}),
    })),
    name: shipping.name.trim(),
    email: shipping.email.trim(),
    address: shipping.address.trim(),
    city: shipping.city.trim(),
    state: shipping.state.trim(),
    zip: shipping.zip.trim(),
  };
}

export function brandingShippingComplete(s: BrandingShipping): boolean {
  return [s.name, s.email, s.address, s.city, s.state, s.zip].every(
    (v) => v.trim().length > 0,
  );
}

export interface BrandingOrderDto {
  id: string;
  items: Array<BrandingCartLine & { unitPriceCents: number }>;
  totalCents: number;
  status: string;
  provider: string;
  providerOrderId: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  paid: boolean;
  createdAt: string;
}

/** Order status wording for the stand's rows — the plain-language
 *  version of the page's status chips; unknown statuses pass
 *  through humanized rather than vanishing. */
export function brandingOrderStatusLabel(status: string): string {
  const known: Record<string, string> = {
    received: "Received",
    pending_fulfillment: "Sent to fulfillment",
    in_production: "In production",
    shipped: "Shipped",
    delivered: "Delivered",
    canceled: "Canceled",
    cancelled: "Canceled",
    failed: "Needs attention",
  };
  return known[status] ?? status.replace(/_/g, " ");
}

export interface BrandingDesignResult {
  logo: { url: string };
  mockups: Array<{ product: ProductKey; url: string }>;
  brief: { tagline: string; palette: string[] };
  creditsUsed?: number;
  creditsRemaining?: number;
}

interface BrandingDesignForm {
  brandName: string;
  niche: string;
  style: BrandStyle;
  products: ProductKey[];
}

export function brandingDesignComplete(form: BrandingDesignForm): boolean {
  return (
    form.brandName.trim().length > 0 &&
    form.niche.trim().length > 0 &&
    form.products.length > 0
  );
}

/* ─── Crowns & Memberships (GET /api/memberships/public/:id) ────── */

export interface MembershipTierDto {
  id: string;
  creatorUserId: string;
  name: string;
  /** Dollar amounts as NUMBERS — the server's centsToDollars is
   *  `cents / 100`, and the memberships page formats them with
   *  its fmt$ (whole dollars show no cents). */
  priceDollars: number;
  priceCents: number;
  description: string;
  perks: string[];
  isActive: boolean;
  trialEnabled: boolean;
  annualDiscountPct: number;
  annualPriceCents: number;
  annualPriceDollars: number;
  createdAt: string;
}

/** The memberships page's own money format: whole dollars show
 *  no cents, anything else shows two. The locale follows the
 *  caller's language (unit 41); the default keeps en-US. */
export function membershipDollars(n: number, lang: string = "en-US"): string {
  return n.toLocaleString(lang, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: n % 1 === 0 ? 0 : 2,
  });
}

export type BillingPeriod = "monthly" | "annual";

/** Only active tiers are crown cards — an inactive tier never
 *  renders for anyone (the profile block's rule, kept). */
export function activeMembershipTiers(
  tiers: MembershipTierDto[],
): MembershipTierDto[] {
  return tiers.filter((t) => t.isActive);
}

/** The tier/club price lines, resolved through the caller's
 *  catalog bundle; the EN defaults are byte-identical to the
 *  originals (unit 41). */
export interface TierLabelStrings {
  free: string;
  perMonth: string;
  perYear: string;
  saving: string;
  freeCrowns: string;
  crownsFrom: string;
}
export const TIER_LABEL_STRINGS_EN: TierLabelStrings = {
  free: "Free",
  perMonth: "{{price}} / month",
  perYear: "{{price}} / year",
  saving: "Save {{pct}}% vs monthly",
  freeCrowns: "Free crowns",
  crownsFrom: "Crowns from {{price}} / month",
};

/** The price the walker sees for a period — read straight off the
 *  server DTO, the same strings/numbers checkout charges from. */
export function tierPriceLabel(
  tier: MembershipTierDto,
  period: BillingPeriod,
  strings: TierLabelStrings = TIER_LABEL_STRINGS_EN,
  lang: string = "en-US",
): string {
  if (tier.priceCents <= 0) return strings.free;
  return period === "annual"
    ? strings.perYear.replace("{{price}}", membershipDollars(tier.annualPriceDollars, lang))
    : strings.perMonth.replace("{{price}}", membershipDollars(tier.priceDollars, lang));
}

/** The annual saving line, only when a real annual offer exists. */
export function tierAnnualSavingLabel(tier: MembershipTierDto, strings: TierLabelStrings = TIER_LABEL_STRINGS_EN): string | null {
  if (tier.priceCents <= 0 || tier.annualDiscountPct <= 0) return null;
  return strings.saving.replace("{{pct}}", String(tier.annualDiscountPct));
}

/** A trial can be offered only when the tier enables one AND the
 *  tier is paid (the server refuses trials on free tiers too). */
export function tierOffersTrial(tier: MembershipTierDto): boolean {
  return tier.trialEnabled === true && tier.priceCents > 0;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The creator id a fan-club join needs, taken from whatever the
 *  walker pastes: a bare user id, or their full join link
 *  (/memberships?creator=<id> — the link creators share). Anything
 *  else is null — the stand asks again instead of guessing, and the
 *  server re-validates the shape regardless. */
export function parseCreatorUserId(input: string): string | null {
  const raw = input.trim();
  if (UUID_RE.test(raw)) return raw;
  const q = raw.match(/[?&]creator=([^&\s]+)/);
  if (q) {
    try {
      const v = decodeURIComponent(q[1]!);
      if (UUID_RE.test(v)) return v;
    } catch {
      return null;
    }
  }
  return null;
}

export interface MyMembershipDto {
  id: string;
  tierName: string | null;
  status: string;
  priceDollars: number;
  billingPeriod: string;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  isGift: boolean;
}

/* ─── Crowns depth — directory, gifting, return verify (P3) ──────
   The parity-P3 fill-ins at this stand, on the memberships rail's
   own endpoints (routes/generate/memberships.ts):
   - the club DIRECTORY (GET /api/memberships/directory) — clubs
     are browsable; the pasted join ID stays as the other door;
   - GIFTING — POST /api/memberships/checkout already takes a
     recipientUserId (the caller pays, the recipient becomes the
     member); the stand just has to ask who the crown is for;
   - the RETURN VERIFY — POST /api/memberships/verify is the only
     path from a paid hosted checkout to an active membership, and
     the checkout response hands the stand the sessionId, so the
     stand confirms the landing itself when the walker returns
     (the Marketplace stand's pending-order discipline, §0144).
   Prices stay the rail's: directory amounts are server-computed,
   and no fee math lives here at all. */

export interface ClubDirectoryRow {
  creatorUserId: string;
  /** The creator's public profile name — null when they have no
   *  public profile (the row still lists; the ID is the identity). */
  displayName: string | null;
  slug: string | null;
  avatarUrl: string | null;
  tierCount: number;
  startingPriceCents: number;
  startingPriceDollars: number;
  hasTrial: boolean;
}

/** GET /api/memberships/directory, parsed tolerantly: rows without
 *  a real creator id drop out; a payload without a clubs array is
 *  no directory at all (null — the stand reports the load failed
 *  instead of rendering an invented empty room). */
export function parseClubDirectory(payload: unknown): ClubDirectoryRow[] | null {
  if (!payload || typeof payload !== "object") return null;
  const rows = (payload as { clubs?: unknown }).clubs;
  if (!Array.isArray(rows)) return null;
  const out: ClubDirectoryRow[] = [];
  for (const raw of rows as Array<Record<string, unknown>>) {
    if (!raw || typeof raw !== "object") continue;
    if (typeof raw["creatorUserId"] !== "string" || !raw["creatorUserId"]) continue;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    out.push({
      creatorUserId: raw["creatorUserId"],
      displayName: typeof raw["displayName"] === "string" && raw["displayName"] ? raw["displayName"] : null,
      slug: typeof raw["slug"] === "string" && raw["slug"] ? raw["slug"] : null,
      avatarUrl: typeof raw["avatarUrl"] === "string" && raw["avatarUrl"] ? raw["avatarUrl"] : null,
      tierCount: num(raw["tierCount"]),
      startingPriceCents: num(raw["startingPriceCents"]),
      startingPriceDollars: num(raw["startingPriceDollars"]),
      hasTrial: raw["hasTrial"] === true,
    });
  }
  return out;
}

/** The directory row's price line — the cheapest crown, in the
 *  page's money format; a free cheapest crown says so. */
export function clubStartingLabel(row: ClubDirectoryRow, strings: TierLabelStrings = TIER_LABEL_STRINGS_EN, lang: string = "en-US"): string {
  if (row.startingPriceCents <= 0) return strings.freeCrowns;
  return strings.crownsFrom.replace("{{price}}", membershipDollars(row.startingPriceDollars, lang));
}

/** Who a gift is for, taken from whatever the walker pastes: the
 *  recipient's bare user ID, or a link carrying one (their join
 *  link — the same shapes parseCreatorUserId accepts, because a
 *  fan's ID rides in exactly those places). Junk is null — the
 *  stand asks again instead of gifting a stranger by typo. */
export function parseRecipientUserId(input: string): string | null {
  return parseCreatorUserId(input);
}

/** POST /api/memberships/checkout — the join body, with the gift
 *  recipient riding ONLY when one was honestly parsed (an absent
 *  recipient is the plain self-join the rail has always taken). */
export function membershipCheckoutPayload(
  tierId: string,
  period: BillingPeriod,
  recipientUserId: string | null,
): { tierId: string; billingPeriod: BillingPeriod; recipientUserId?: string } {
  return {
    tierId,
    billingPeriod: period,
    ...(recipientUserId ? { recipientUserId } : {}),
  };
}

/** A membership checkout the stand opened in the hosted tab and
 *  hasn't confirmed yet — stashed under membershipPendingKey so
 *  the return (focus, reopen, the check button) verifies THIS
 *  session instead of forgetting the join ever left. */
export interface MembershipPendingCheckout {
  sessionId: string;
  tierName: string;
  isGift: boolean;
}

/** The stash key — one pending membership checkout per walker
 *  (the rail's idempotency makes a re-verify of the same session
 *  a safe duplicate answer, never a second charge). */
export function membershipPendingKey(): string {
  return "bdv-crowns-pending-checkout";
}

export function parseMembershipPending(raw: string | null): MembershipPendingCheckout | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (typeof p["sessionId"] !== "string" || !p["sessionId"]) return null;
    return {
      sessionId: p["sessionId"],
      tierName: typeof p["tierName"] === "string" && p["tierName"] ? p["tierName"] : "Membership",
      isGift: p["isGift"] === true,
    };
  } catch {
    return null;
  }
}

/** What POST /api/memberships/verify answered, in the stand's
 *  three honest states:
 *  - "confirmed": 200 with success — the membership is ACTIVE
 *    (a duplicate answer counts: the seat landed earlier and
 *    this verify is the stand catching up);
 *  - "pending": the rail's own not-paid-yet refusal — the
 *    payment hasn't completed; the marker stays, the walker is
 *    told to finish at the hosted page and check again;
 *  - "dead": anything else (a stale/forged/other-kind session) —
 *    the marker drops; nothing about a membership is claimed. */
type MembershipVerifyState = "confirmed" | "pending" | "dead";
export function membershipVerifyState(status: number, payload: unknown): MembershipVerifyState {
  if (status === 200 && payload && typeof payload === "object" && (payload as { success?: unknown }).success === true) {
    return "confirmed";
  }
  if (
    status === 400 &&
    payload &&
    typeof payload === "object" &&
    (payload as { error?: unknown }).error === "Payment has not been completed."
  ) {
    return "pending";
  }
  return "dead";
}

/* ─── Stand management — the owner's side of the Marketplace ──────
   The same rails the website's My Shop page manages with, ridden
   from the stand itself (Stack-4 #7 — the parity follow-on Stack-3
   #25 named): GET /api/shops/mine proves ownership, and product
   create/edit/delete ride POST/PATCH/DELETE
   /api/shops/:id/products[/:productId] with the page's exact
   payloads. The public stand DTO never carries the owner's user_id
   (the storefront read strips it by design), so ownership is proven
   the only honest way available: the open shop's id appears in the
   caller's OWN /api/shops/mine list — a server read scoped to the
   caller. Unproven ownership (guest, non-owner, or the mine read
   itself failed) means NO management surface at all: the gate fails
   closed, and the buyer view is untouched either way. */

/** One of MY shops, as GET /api/shops/mine returns it — the owner-
 *  scoped read that proves a stand is the walker's own. Only the
 *  fields the stand uses are kept; the endpoint's fuller row is
 *  tolerated, never required. */
export interface MineShopDto {
  id: string;
  name: string;
  handle: string;
  tagline: string | null;
  description: string | null;
  product_count: number;
  /** The shop's persisted design colors (shops.banner_color /
   *  accent_color), kept when the row carries them as valid hex —
   *  org wave #4's Look starters shelf reads them (see
   *  shopDesignColors). Absent on hand-built rows; the columns
   *  themselves are NOT NULL with schema defaults, so a real
   *  /api/shops/mine row always carries them. */
  banner_color?: string;
  accent_color?: string;
  /** The shop's custom domain + its DNS-verification truth, kept
   *  when the row carries them (the /api/shops/mine SELECT always
   *  selects both columns — Stack-100 #29's storefront-domain
   *  section reads them). Absent on hand-built rows, like the
   *  design colors; the section then reads "no domain on record",
   *  never a verified one. The verification TOKEN never rides a
   *  mine row — it exists only in the attach rail's answer. */
  custom_domain?: string | null;
  domain_verified?: boolean;
  /** The shop's commerce tracking pixels (wave-4 #41), as the
   *  sanitized `pixels` object the mine read presents (the
   *  server's sanitizeCommercePixels — owner reads only). Absent
   *  on hand-built rows and pre-migration payloads; the settings
   *  tab's pixel form then starts blank, never invented. */
  pixels?: ShopPixelsDto;
}

/** A shop's commerce pixels, sanitized shape — the owner's own
 *  Meta / TikTok / Google IDs (lib/commerce-pixels' contract). */
export interface ShopPixelsDto {
  metaPixelId: string | null;
  tiktokPixelId: string | null;
  googleTagId: string | null;
}

/** Narrow a `pixels` object off a shop row: each field a string
 *  or null (absent reads as null — not configured). Any field
 *  riding a bent type fails the whole object: a half-proven
 *  pixel set is no pixel set. */
export function parseShopPixels(v: unknown): ShopPixelsDto | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const row = v as Record<string, unknown>;
  const field = (k: string): string | null | undefined => {
    const f = row[k];
    if (f === undefined || f === null) return null;
    return typeof f === "string" ? f : undefined;
  };
  const metaPixelId = field("metaPixelId");
  const tiktokPixelId = field("tiktokPixelId");
  const googleTagId = field("googleTagId");
  if (metaPixelId === undefined || tiktokPixelId === undefined || googleTagId === undefined) return null;
  return { metaPixelId, tiktokPixelId, googleTagId };
}

/** The design-color columns' schema defaults (lib/db
 *  customer-shops: banner #0a0a0a, accent #d4af37 — the registry's
 *  Gold Noir pairing, the platform default). */
export const SHOP_DEFAULT_BANNER_COLOR = "#0a0a0a";
export const SHOP_DEFAULT_ACCENT_COLOR = "#d4af37";

/** A row's design colors when BOTH are valid hex, else null — the
 *  parsers keep colors only as a proven pair, never a half-pair. */
function designColorPair(row: Record<string, unknown>): { banner_color: string; accent_color: string } | null {
  const banner = row["banner_color"];
  const accent = row["accent_color"];
  if (typeof banner === "string" && SHOP_HEX_COLOR_RE.test(banner) && typeof accent === "string" && SHOP_HEX_COLOR_RE.test(accent)) {
    return { banner_color: banner, accent_color: accent };
  }
  return null;
}

/** A row's custom-domain pair when BOTH columns ride it with their
 *  real types (domain a string or null, verified a boolean) — the
 *  parsers keep the pair only as proven, never a half-pair, exactly
 *  like the design colors above. See the storefront-domain section
 *  (Stack-100 #29) for the rails these feed. */
function shopDomainPair(row: Record<string, unknown>): { custom_domain: string | null; domain_verified: boolean } | null {
  const domain = row["custom_domain"];
  const verified = row["domain_verified"];
  if ((typeof domain === "string" || domain === null) && typeof verified === "boolean") {
    return { custom_domain: domain, domain_verified: verified };
  }
  return null;
}

/** The colors a shop's Look shelf works from: the row's own proven
 *  pair, else the schema defaults (the values a shop that never
 *  picked a look actually wears on its storefront). */
export function shopDesignColors(shop: { banner_color?: string; accent_color?: string }): { banner_color: string; accent_color: string } {
  const pair = designColorPair(shop as Record<string, unknown>);
  return pair ?? { banner_color: SHOP_DEFAULT_BANNER_COLOR, accent_color: SHOP_DEFAULT_ACCENT_COLOR };
}

/** Parse the /api/shops/mine payload tolerantly: rows without a
 *  real id/name/handle are dropped, never repaired into existence.
 *  Tagline/description ride along when the row carries them (the
 *  settings form's prefill); a row without them still proves
 *  ownership — the settings fields just start from the public
 *  stand DTO instead. */
export function parseMineShops(payload: unknown): MineShopDto[] {
  if (!payload || typeof payload !== "object") return [];
  const rows = (payload as { shops?: unknown }).shops;
  if (!Array.isArray(rows)) return [];
  const out: MineShopDto[] = [];
  for (const r of rows as Array<Record<string, unknown>>) {
    if (!r || typeof r !== "object") continue;
    if (typeof r["id"] !== "string" || typeof r["name"] !== "string" || typeof r["handle"] !== "string") continue;
    const colors = designColorPair(r);
    const domain = shopDomainPair(r);
    const pixels = parseShopPixels(r["pixels"]);
    out.push({
      id: r["id"],
      name: r["name"],
      handle: r["handle"],
      tagline: typeof r["tagline"] === "string" ? r["tagline"] : null,
      description: typeof r["description"] === "string" ? r["description"] : null,
      product_count: typeof r["product_count"] === "number" && Number.isFinite(r["product_count"]) ? r["product_count"] : 0,
      ...(colors ? { banner_color: colors.banner_color, accent_color: colors.accent_color } : {}),
      ...(domain ?? {}),
      ...(pixels ? { pixels } : {}),
    });
  }
  return out;
}

/** The ownership gate for stand management: true ONLY when the
 *  mine read actually landed AND the open shop is in it. A null
 *  mine (not loaded, or its load failed) is never ownership. */
export function isOwnStand(mine: MineShopDto[] | null, shopId: string | null | undefined): boolean {
  if (!mine || !shopId) return false;
  return mine.some((s) => s.id === shopId);
}

/* The stand AI helpers' prices, in Visual Bucs — read off the
   server's own constants (routes/generate/shops.ts:
   SHOP_AI_CREDIT_COST = 100, SHOP_IMAGE_STANDARD_CREDITS = 100,
   SHOP_IMAGE_PREMIUM_CREDITS = 200) and the shared credit-cost
   registry (lib/credit-costs.ts registers both description
   endpoints and the image endpoint at 100). The server constants
   are env-overridable; these mirror the shipped defaults exactly,
   and every run shows its price before it fires. */
export const SHOP_AI_DESCRIPTION_COST_VB = 100;
export const SHOP_AI_IMAGE_STANDARD_COST_VB = 100;
export const SHOP_AI_IMAGE_PREMIUM_COST_VB = 200;

/** The product form's state — the My Shop page's own fields, with
 *  the price kept as the typed dollars string until save time.
 *  B4-04 grew it to the page's FULL form: the product kind + the
 *  deliverable a digital buyer receives, the pre-order triple,
 *  the affiliate switch + typed commission %, the co-seller split
 *  drafts (the shared editor's own shape) and the image alt text.
 *  The simple physical path is the defaults: physical, no
 *  deliverable, no switches on, no splits. */
export interface ProductFormState {
  name: string;
  price: string;
  description: string;
  imageUrl: string;
  styleHint: string;
  imageAltText: string;
  productType: "physical" | "digital";
  deliverableUrl: string;
  deliverableName: string;
  affiliateEnabled: boolean;
  /** The commission as the typed percent string ("10" = 10% of
   *  the seller's cut) — converted to bps only at save time. */
  affiliatePct: string;
  isPreorder: boolean;
  /** The release instant as the datetime-local input's value. */
  preorderReleaseLocal: string;
  preorderProofRequired: boolean;
  splitDrafts: SplitCoSellerDraft[];
}

export function emptyProductForm(): ProductFormState {
  return {
    name: "",
    price: "",
    description: "",
    imageUrl: "",
    styleHint: "",
    imageAltText: "",
    productType: "physical",
    deliverableUrl: "",
    deliverableName: "",
    affiliateEnabled: false,
    affiliatePct: "",
    isPreorder: false,
    preorderReleaseLocal: "",
    preorderProofRequired: false,
    splitDrafts: [],
  };
}

/** Prefill for an edit — the page's own derivation: the price
 *  shows as dollars with two decimals, the commission as its
 *  percent, the release as the datetime-local value, the splits
 *  as editor drafts (the owner's own entry derived, never a
 *  row), the rest verbatim. Fields a read doesn't carry start
 *  from the simple path's defaults — which is exactly why the
 *  desk prefills edits from the OWNER read (see
 *  parseOwnerProducts): the public stand read strips the
 *  deliverable, and a form prefilled from it would clobber a
 *  digital product on save. */
export function productFormFromDto(p: PublicProductDto, ownerUserId = ""): ProductFormState {
  return {
    name: p.name,
    price: (p.price_cents / 100).toFixed(2),
    description: p.description ?? "",
    imageUrl: p.image_url ?? "",
    styleHint: "",
    imageAltText: p.image_alt_text ?? "",
    productType: p.product_type === "digital" ? "digital" : "physical",
    deliverableUrl: p.deliverable_url ?? "",
    deliverableName: p.deliverable_name ?? "",
    affiliateEnabled: p.affiliate_enabled === true,
    affiliatePct: p.affiliate_commission_bps != null ? String(p.affiliate_commission_bps / 100) : "",
    isPreorder: p.is_preorder === true,
    preorderReleaseLocal: p.preorder_release_at ? toDatetimeLocalValue(p.preorder_release_at) : "",
    preorderProofRequired: p.preorder_proof_required === true,
    splitDrafts: draftsFromPresented(p.splits, ownerUserId),
  };
}

/** The stand's form-gate lines, resolved through the caller's
 *  catalog bundle; the EN defaults are byte-identical to the
 *  originals (unit 41). */
export interface ShopFormStrings {
  productNameFirst: string;
  priceValid: string;
  shopNameFirst: string;
  nameMax: string;
  taglineMax: string;
  descMax: string;
  handleProblem: string;
  affiliatePctValid: string;
  splitsProblem: string;
  digitalFileFirst: string;
}
export const SHOP_FORM_STRINGS_EN: ShopFormStrings = {
  productNameFirst: "Give the product a name first.",
  priceValid: "Enter a valid price — dollars and cents, like 19.99.",
  shopNameFirst: "Give your shop a name first.",
  nameMax: "The shop name tops out at {{max}} characters.",
  taglineMax: "The tagline tops out at {{max}} characters.",
  descMax: "The description tops out at {{max}} characters.",
  handleProblem: "The handle is {{min}}–{{max}} characters — lowercase letters, numbers and single dashes — like gold-standard.",
  affiliatePctValid: "Set the commission you'll pay affiliates — a % of your cut, between 0 and 100.",
  splitsProblem: "Check the revenue splits before saving.",
  digitalFileFirst: "A digital product needs its file first — upload it or paste its hosted URL.",
};

/** The page's save gates, in its order (name, price, the
 *  affiliate % when the switch is on, the splits contract), in
 *  the stand's plain words — plus the server's own digital rule
 *  stated up front: a digital product with no file is refused,
 *  so the form says so before the save rides instead of after.
 *  Null = the form may ride. The AI helpers share the name gate:
 *  the page refuses to write or picture an unnamed product. */
export function productFormProblem(
  form: ProductFormState,
  strings: ShopFormStrings = SHOP_FORM_STRINGS_EN,
  ownerUserId = "",
): string | null {
  if (!form.name.trim()) return strings.productNameFirst;
  if (dollarsToCents(form.price) === null) return strings.priceValid;
  if (form.affiliateEnabled) {
    const pct = Number(form.affiliatePct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return strings.affiliatePctValid;
  }
  if (form.splitDrafts.length > 0 && !validateSplitsDraft(ownerUserId, form.splitDrafts).ok) {
    return strings.splitsProblem;
  }
  if (form.productType === "digital" && !form.deliverableUrl.trim()) return strings.digitalFileFirst;
  return null;
}

/** The context a save rides with: whose splits these are, and —
 *  on an edit — the product as the owner read last carried it.
 *  The page's changed-only rules key off the original: the
 *  pre-order triple rides ONLY when it changed (an ordinary edit
 *  of an already-released pre-order must never re-arm it), and
 *  the splits key rides ONLY when it sets or clears a split (an
 *  explicit null is a clearing write on the server). No original
 *  = a create, where both always ride, exactly as the page's
 *  create does. */
export interface ProductPayloadContext {
  ownerUserId?: string;
  original?: PublicProductDto | null;
}

export interface ProductSavePayload {
  name: string;
  price_cents: number;
  description: string;
  image_url: string;
  affiliate_enabled: boolean;
  affiliate_commission_bps: number | null;
  splits?: { userId: string; sharePct: number }[] | null;
  image_alt_text: string;
  product_type: "physical" | "digital";
  deliverable_url: string;
  deliverable_name: string;
  is_preorder?: boolean;
  preorder_release_at?: string | null;
  preorder_proof_required?: boolean;
}

/** The product save body — POST and PATCH take the page's exact
 *  shape (its saveProduct body, field for field): trimmed
 *  name/description/image_url/image_alt_text, price_cents parsed
 *  from the typed dollars, the affiliate pair, the kind +
 *  deliverable pair (blanked for physical, as the page sends),
 *  and the changed-only splits + pre-order rules above. Null
 *  when a save gate fails. */
export function buildProductPayload(
  form: ProductFormState,
  ctx: ProductPayloadContext = {},
): ProductSavePayload | null {
  const ownerUserId = ctx.ownerUserId ?? "";
  if (productFormProblem(form, SHOP_FORM_STRINGS_EN, ownerUserId)) return null;
  const splitPayload = splitsPayload(ownerUserId, form.splitDrafts);
  const splitsTouched =
    splitPayload !== null || ((ctx.original?.splits?.length ?? 0) > 0);
  const original = ctx.original ?? null;
  const preorderChanged =
    !original ||
    (original.is_preorder === true) !== form.isPreorder ||
    (original.preorder_proof_required === true) !== form.preorderProofRequired ||
    (original.preorder_release_at ? toDatetimeLocalValue(original.preorder_release_at) : "") !==
      form.preorderReleaseLocal;
  return {
    name: form.name.trim(),
    price_cents: dollarsToCents(form.price)!,
    description: form.description.trim(),
    image_url: form.imageUrl.trim(),
    affiliate_enabled: form.affiliateEnabled,
    affiliate_commission_bps: form.affiliateEnabled
      ? Math.round(Number(form.affiliatePct) * 100)
      : null,
    ...(splitsTouched ? { splits: splitPayload } : {}),
    image_alt_text: form.imageAltText.trim(),
    product_type: form.productType,
    deliverable_url: form.productType === "digital" ? form.deliverableUrl.trim() : "",
    deliverable_name: form.productType === "digital" ? form.deliverableName.trim() : "",
    ...(preorderChanged
      ? {
          is_preorder: form.isPreorder,
          preorder_release_at:
            form.isPreorder && form.preorderReleaseLocal
              ? fromDatetimeLocalValue(form.preorderReleaseLocal)
              : null,
          /* Digital: charged at order. Physical: only as
             made-to-order — the proof flag rides with it. */
          preorder_proof_required: form.productType === "physical" ? form.preorderProofRequired : false,
        }
      : {}),
  };
}

/** The deliverable upload's answer ({ url, name }) — the pair the
 *  form stores for the save. Null when the answer doesn't
 *  honestly carry a URL (the caller reports the failed upload
 *  and leaves the form's deliverable exactly as it was). */
export function parseDeliverableUpload(
  payload: unknown,
): { url: string; name: string | null } | null {
  if (!payload || typeof payload !== "object") return null;
  const url = (payload as { url?: unknown }).url;
  if (typeof url !== "string" || !url.trim()) return null;
  const name = (payload as { name?: unknown }).name;
  return { url, name: typeof name === "string" && name ? name : null };
}

/** POST /api/shops/ai/product-description — the page's exact body
 *  (it always writes in the luxury tone). */
export function buildProductDescriptionPayload(form: ProductFormState): {
  productName: string;
  details: string;
  price: string;
  tone: "luxury";
} {
  return {
    productName: form.name.trim(),
    details: form.description.trim(),
    price: form.price.trim(),
    tone: "luxury",
  };
}

/** POST /api/shops/ai/product-image — the page's exact body. */
export function buildProductImagePayload(
  form: ProductFormState,
  tier: "standard" | "premium",
): { productName: string; styleHint: string; tier: "standard" | "premium" } {
  return { productName: form.name.trim(), styleHint: form.styleHint.trim(), tier };
}

/** The description the AI writer answered with — null when the
 *  payload doesn't honestly carry one (the caller reports failure
 *  instead of filling the form with a guess). */
export function parseAiDescription(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const d = (payload as { description?: unknown }).description;
  return typeof d === "string" && d.trim() ? d : null;
}

/** The image URL the AI image maker answered with — same rule. */
export function parseAiImageUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const u = (payload as { url?: unknown }).url;
  return typeof u === "string" && u.trim() ? u : null;
}

/** The page's out-of-credits test, verbatim: HTTP 402, or the
 *  payload's error flag — either one means the wallet, not the
 *  stand, said no. */
export function aiOutOfCredits(status: number, payload: unknown): boolean {
  if (status === 402) return true;
  if (!payload || typeof payload !== "object") return false;
  return (payload as { error?: unknown }).error === "out_of_credits";
}

/** One product row narrowed to the stand's DTO — null when the
 *  row doesn't honestly carry the identity fields (id, name, a
 *  finite price). The full-form columns ride along ONLY with
 *  their real types, so a just-saved pre-order product keeps its
 *  badge on the shelf and an owner row keeps the fields the edit
 *  form prefills from. */
function narrowProductRow(row: Record<string, unknown>): PublicProductDto | null {
  if (typeof row["id"] !== "string" || typeof row["name"] !== "string") return null;
  if (typeof row["price_cents"] !== "number" || !Number.isFinite(row["price_cents"])) return null;
  const splits = row["splits"];
  return {
    id: row["id"],
    name: row["name"],
    price_cents: row["price_cents"],
    description: typeof row["description"] === "string" ? row["description"] : null,
    image_url: typeof row["image_url"] === "string" ? row["image_url"] : null,
    /* The save rail's returned row carries the pre-order columns
       too (its SELECT matches the public read) — keep them when
       they ride with their real types, so a just-saved pre-order
       product keeps its badge on the shelf. */
    ...(typeof row["is_preorder"] === "boolean" || row["is_preorder"] === null
      ? { is_preorder: row["is_preorder"] as boolean | null }
      : {}),
    ...(typeof row["preorder_release_at"] === "string" || row["preorder_release_at"] === null
      ? { preorder_release_at: row["preorder_release_at"] as string | null }
      : {}),
    ...(typeof row["preorder_proof_required"] === "boolean" || row["preorder_proof_required"] === null
      ? { preorder_proof_required: row["preorder_proof_required"] as boolean | null }
      : {}),
    ...(row["product_type"] === "digital" || row["product_type"] === "physical" || row["product_type"] === null
      ? { product_type: row["product_type"] as "digital" | "physical" | null }
      : {}),
    ...(typeof row["deliverable_url"] === "string" || row["deliverable_url"] === null
      ? { deliverable_url: row["deliverable_url"] as string | null }
      : {}),
    ...(typeof row["deliverable_name"] === "string" || row["deliverable_name"] === null
      ? { deliverable_name: row["deliverable_name"] as string | null }
      : {}),
    ...(typeof row["affiliate_enabled"] === "boolean"
      ? { affiliate_enabled: row["affiliate_enabled"] as boolean }
      : {}),
    ...(typeof row["affiliate_commission_bps"] === "number" && Number.isFinite(row["affiliate_commission_bps"])
      ? { affiliate_commission_bps: row["affiliate_commission_bps"] as number }
      : row["affiliate_commission_bps"] === null
        ? { affiliate_commission_bps: null }
        : {}),
    ...(typeof row["image_alt_text"] === "string" || row["image_alt_text"] === null
      ? { image_alt_text: row["image_alt_text"] as string | null }
      : {}),
    ...(Array.isArray(splits)
      ? {
          splits: (splits as Array<Record<string, unknown>>)
            .filter(
              (s) =>
                s &&
                typeof s === "object" &&
                typeof s["userId"] === "string" &&
                typeof s["sharePct"] === "number" &&
                Number.isFinite(s["sharePct"]),
            )
            .map((s) => ({ userId: s["userId"] as string, sharePct: s["sharePct"] as number })),
        }
      : splits === null
        ? { splits: null }
        : {}),
    /* The owner rails' answers carry the pause state and the raw
       bump attachment — keep them when they ride with their real
       types, so a just-paused or just-bumped row keeps its truth
       on the manager's shelf (B4-05). */
    ...(row["status"] === "paused" || row["status"] === "active" ? { status: row["status"] as "active" | "paused" } : {}),
    ...(row["bumpConfig"] !== undefined ? { bumpConfig: parseShopBumpConfig(row["bumpConfig"]) } : {}),
  };
}

/** The product row a save answers with ({ product }), narrowed to
 *  the stand's product DTO — null when the answer doesn't honestly
 *  carry one (the caller then reports failure and keeps the list
 *  it had, rather than inventing the row). */
export function savedProductDto(payload: unknown): PublicProductDto | null {
  if (!payload || typeof payload !== "object") return null;
  const p = (payload as { product?: unknown }).product;
  if (!p || typeof p !== "object") return null;
  return narrowProductRow(p as Record<string, unknown>);
}

/** The OWNER product read (GET /api/shops/:id/products — the rail
 *  the My Shop page's loadProducts rides): { products: [...] }
 *  with the full-form columns, the deliverable included. Null
 *  when the payload doesn't honestly carry the list — the desk
 *  treats that as a failed edit-prefill read, never as "the
 *  product has no fields", because a form prefilled from a
 *  stripped read would clobber a digital product on save. Rows
 *  without honest identity fields drop out, never repaired. */
export function parseOwnerProducts(payload: unknown): PublicProductDto[] | null {
  if (!payload || typeof payload !== "object") return null;
  const rows = (payload as { products?: unknown }).products;
  if (!Array.isArray(rows)) return null;
  const out: PublicProductDto[] = [];
  for (const r of rows as Array<Record<string, unknown>>) {
    if (!r || typeof r !== "object") continue;
    const dto = narrowProductRow(r);
    if (dto) out.push(dto);
  }
  return out;
}

/** Apply a confirmed save to the stand's list — the page's own
 *  semantics: an edit replaces its row (matched on the EDITED
 *  product's id), a create appends the server's row. The list only
 *  ever changes from a server-confirmed product, never from the
 *  form's local guess. */
export function applyProductSave(
  list: PublicProductDto[],
  saved: PublicProductDto,
  editingId: string | null,
): PublicProductDto[] {
  if (editingId) return list.map((x) => (x.id === editingId ? saved : x));
  return [...list, saved];
}

/** Remove a product from the stand's list — called ONLY after the
 *  server confirmed the delete. */
export function removeProduct(list: PublicProductDto[], id: string): PublicProductDto[] {
  return list.filter((x) => x.id !== id);
}

/* ── The owner's product list + row verbs (wave 4, B4-05) ────────
   The StandManager's rows need what the public shelf can never
   carry: GET /api/shops/:id/products is the OWNER's list — every
   product, paused included, each with its status and its raw
   bumpConfig (the My Shop page's management read). The public
   slug read filters paused rows OUT, which would blind the
   seller to their own paused products, so the manager merges
   the two: public rows enriched with the owner truth, plus the
   owner-only (paused) rows appended. Pause/resume rides the
   page's PATCH { status } on the product rail; the bump offer
   rides PUT /api/shops/:id/products/:id/bump — the page's
   togglePauseProduct / saveBump, verb for verb. */

/** One row of the owner's product list — a public row plus the
 *  two owner truths, always present (status defaults active,
 *  bumpConfig defaults null) once the row is proven. */
export interface OwnerProductDto extends PublicProductDto {
  status: "active" | "paused";
  bumpConfig: ShopBumpConfig | null;
}

/** Narrow one owner product row — null when the row doesn't
 *  honestly carry an id/name/price (it drops out of the owner's
 *  list rather than rendering as an invented product). */
export function parseOwnerProduct(row: unknown): OwnerProductDto | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  if (typeof r["id"] !== "string" || typeof r["name"] !== "string") return null;
  if (typeof r["price_cents"] !== "number" || !Number.isFinite(r["price_cents"])) return null;
  return {
    id: r["id"],
    name: r["name"],
    price_cents: r["price_cents"],
    description: typeof r["description"] === "string" ? r["description"] : null,
    image_url: typeof r["image_url"] === "string" ? r["image_url"] : null,
    ...(typeof r["is_preorder"] === "boolean" || r["is_preorder"] === null
      ? { is_preorder: r["is_preorder"] as boolean | null }
      : {}),
    ...(typeof r["preorder_release_at"] === "string" || r["preorder_release_at"] === null
      ? { preorder_release_at: r["preorder_release_at"] as string | null }
      : {}),
    ...(typeof r["preorder_proof_required"] === "boolean" || r["preorder_proof_required"] === null
      ? { preorder_proof_required: r["preorder_proof_required"] as boolean | null }
      : {}),
    status: r["status"] === "paused" ? "paused" : "active",
    bumpConfig: parseShopBumpConfig(r["bumpConfig"]),
  };
}

/** The owner's list payload, narrowed. Null when the payload
 *  carries no products array — the read failed in shape and the
 *  manager keeps its honest failure line instead of rendering
 *  the public shelf as if it were the owner's truth. */
export function parseOwnerProductList(payload: unknown): OwnerProductDto[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { products?: unknown }).products;
  if (!Array.isArray(rows)) return null;
  const out: OwnerProductDto[] = [];
  for (const r of rows) {
    const parsed = parseOwnerProduct(r);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** The manager's rows: the public shelf enriched with the owner
 *  truth (status + bumpConfig by id), plus the owner-only rows
 *  (the paused products the public read hides) appended in the
 *  owner's own order. Without an owner list the public rows
 *  stand as they are — no pause state is ever guessed. */
export function managerProductRows(
  publicList: PublicProductDto[],
  ownerList: OwnerProductDto[] | null,
): PublicProductDto[] {
  if (!ownerList) return publicList;
  const byId = new Map(ownerList.map((o) => [o.id, o]));
  const rows = publicList.map((row) => {
    const owner = byId.get(row.id);
    return owner ? { ...row, status: owner.status, bumpConfig: owner.bumpConfig } : row;
  });
  const publicIds = new Set(publicList.map((row) => row.id));
  for (const owner of ownerList) {
    if (!publicIds.has(owner.id)) rows.push(owner);
  }
  return rows;
}

/** PATCH /api/shops/:id/products/:id — the pause flip's exact
 *  body (the page's togglePauseProduct): the opposite of the
 *  row's current truth. */
export function buildProductStatusPayload(p: Pick<PublicProductDto, "status">): { status: "paused" | "active" } {
  return { status: productIsPaused(p) ? "active" : "paused" };
}

/** PUT /api/shops/:id/products/:id/bump — the page's saveBump
 *  body and gates: the percent is a whole number 0-90, and no
 *  target means the offer comes off (percent rides 0). Null
 *  when the percent may not ride. */
export function buildShopBumpPayload(
  targetId: string,
  percentRaw: string,
): { bumpProductId: string | null; percentOff: number } | null {
  const pct = Number.parseInt(percentRaw, 10);
  if (!Number.isInteger(pct) || pct < 0 || pct > SHOP_BUMP_MAX_PERCENT_OFF) return null;
  return { bumpProductId: targetId || null, percentOff: targetId ? pct : 0 };
}

/** The bump save's answer, narrowed: the config the rail stored
 *  (null = the offer is off) and whether the offer is LIVE —
 *  the page's own two truths, acted on only as explicit values. */
export function parseShopBumpSave(
  payload: unknown,
): { bumpConfig: ShopBumpConfig | null; offerLive: boolean } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const p = payload as { bumpConfig?: unknown; offerLive?: unknown };
  if (p.bumpConfig !== undefined && p.bumpConfig !== null && !parseShopBumpConfig(p.bumpConfig)) return null;
  return {
    bumpConfig: p.bumpConfig === undefined ? null : parseShopBumpConfig(p.bumpConfig),
    offerLive: p.offerLive === true,
  };
}

/* ─── Stand settings + sales — the rest of the owner's desk ───────
   Stack-4 wave-2 #6, the follow-on #7 named: shop settings and the
   sales ledger at the stand, on the SAME rails the website's My
   Shop page runs — PATCH/POST/DELETE /api/shops[/:id] for settings
   and GET /api/storefronts/:id/analytics for sales. No parallel
   API, no new numbers: the analytics rail is owner-scoped on the
   server (a non-owner's read is a 404), so the stand's numbers are
   the page's numbers by construction. Custom domains dock in the
   settings section too: the creator-domains desk (Stack-100 #68)
   and, since Stack-100 #29, the SHOP's own storefront domain —
   connect + DNS verify on the storefront-builder's domain rails
   (see the storefront-domain section below). Everything here
   renders ONLY behind the isOwnStand gate: guests and non-owners
   keep the buyer's stand, byte for byte. */

export const SHOP_NAME_MAX = 80;
export const SHOP_TAGLINE_MAX = 140;
export const SHOP_DESCRIPTION_MAX = 2000;

/** The shop-description writer's price — the same 100 VB server
 *  constant (SHOP_AI_CREDIT_COST) and registry entry the product
 *  helpers ride; shown before every run. */
export const SHOP_AI_SHOP_DESCRIPTION_COST_VB = 100;

/** The settings form's state — the My Shop page's own editable
 *  fields (name/tagline/description). The handle is the shop's
 *  address: shown, never edited here — the rail has no rename. */
export interface ShopSettingsFormState {
  name: string;
  tagline: string;
  description: string;
}

export function emptyShopSettingsForm(): ShopSettingsFormState {
  return { name: "", tagline: "", description: "" };
}

/** Prefill for the settings form — the page's own derivation: the
 *  name verbatim, tagline/description with null read as empty. */
export function shopSettingsFormFromShop(shop: { name: string; tagline: string | null; description: string | null }): ShopSettingsFormState {
  return {
    name: shop.name,
    tagline: shop.tagline ?? "",
    description: shop.description ?? "",
  };
}

/** The settings save gates, mirroring the rail's own schema
 *  (updateShopSchema) so a doomed save is refused in the form, in
 *  the stand's plain words. Null = the form may ride. */
export function shopSettingsProblem(form: ShopSettingsFormState, strings: ShopFormStrings = SHOP_FORM_STRINGS_EN): string | null {
  if (!form.name.trim()) return strings.shopNameFirst;
  if (form.name.trim().length > SHOP_NAME_MAX) return strings.nameMax.replace("{{max}}", String(SHOP_NAME_MAX));
  if (form.tagline.trim().length > SHOP_TAGLINE_MAX) return strings.taglineMax.replace("{{max}}", String(SHOP_TAGLINE_MAX));
  if (form.description.trim().length > SHOP_DESCRIPTION_MAX) return strings.descMax.replace("{{max}}", String(SHOP_DESCRIPTION_MAX));
  return null;
}

/** The settings save body — PATCH /api/shops/:id takes the page's
 *  exact shape (trimmed name/tagline/description). Null when a
 *  save gate fails. */
export function buildShopSettingsPayload(
  form: ShopSettingsFormState,
): { name: string; tagline: string; description: string } | null {
  if (shopSettingsProblem(form)) return null;
  return {
    name: form.name.trim(),
    tagline: form.tagline.trim(),
    description: form.description.trim(),
  };
}

/** The shop row a settings save (or a create) answers with
 *  ({ shop }), narrowed to the stand's shop DTOs — null when the
 *  answer doesn't honestly carry one. The caller then reports
 *  failure and keeps the state it had, rather than inventing the
 *  row. */
export function savedShopDto(payload: unknown): { mine: MineShopDto; pub: PublicShopDto } | null {
  if (!payload || typeof payload !== "object") return null;
  const s = (payload as { shop?: unknown }).shop;
  if (!s || typeof s !== "object") return null;
  const row = s as Record<string, unknown>;
  if (typeof row["id"] !== "string" || typeof row["name"] !== "string" || typeof row["handle"] !== "string") return null;
  const tagline = typeof row["tagline"] === "string" ? row["tagline"] : null;
  const description = typeof row["description"] === "string" ? row["description"] : null;
  const colors = designColorPair(row);
  const domain = shopDomainPair(row);
  const pixels = parseShopPixels(row["pixels"]);
  return {
    mine: {
      id: row["id"],
      name: row["name"],
      handle: row["handle"],
      tagline,
      description,
      product_count: typeof row["product_count"] === "number" && Number.isFinite(row["product_count"]) ? row["product_count"] : 0,
      ...(colors ? { banner_color: colors.banner_color, accent_color: colors.accent_color } : {}),
      ...(domain ?? {}),
      ...(pixels ? { pixels } : {}),
    },
    pub: { id: row["id"], name: row["name"], handle: row["handle"], tagline, description },
  };
}

/* ── Commerce pixels at the stand (wave 4, B4-03) ────────────────
   The My Shop page's CommercePixelsSettings, on the same rail:
   a pixel-only PATCH /api/shops/:id carrying the three raw
   columns; the rail validates shapes and refuses bent IDs
   before writing anything. The form mirrors the 2D component's
   rules exactly — blank = that pixel is off (all blank =
   nothing fires), a malformed ID is refused in the form first
   (lib/smartlink-pixels' isValidPixelId, the 2D form's own
   gate), and only IDs entered here ever fire. */

/** The pixel form's state — the 2D form's three fields, as
 *  typed strings until save time. */
export interface ShopPixelsFormState {
  metaPixelId: string;
  tiktokPixelId: string;
  googleTagId: string;
}

/** Prefill for the pixel form — the 2D form's own derivation
 *  (pixelsToForm): null/absent reads as blank. */
export function shopPixelsFormFromShop(pixels: ShopPixelsDto | null | undefined): ShopPixelsFormState {
  return {
    metaPixelId: pixels?.metaPixelId ?? "",
    tiktokPixelId: pixels?.tiktokPixelId ?? "",
    googleTagId: pixels?.googleTagId ?? "",
  };
}

/** The first malformed field, if any — the 2D form's invalidKind
 *  gate, in its field order (meta, tiktok, google). Blank is
 *  always allowed: it means "not configured". */
export function shopPixelsProblem(form: ShopPixelsFormState): PixelKind | null {
  if (!isValidPixelId("meta", form.metaPixelId)) return "meta";
  if (!isValidPixelId("tiktok", form.tiktokPixelId)) return "tiktok";
  if (!isValidPixelId("google", form.googleTagId)) return "google";
  return null;
}

/** The pixel save body — PATCH /api/shops/:id takes the page's
 *  exact shape: the three raw columns, trimmed ("" = clear). */
export function buildShopPixelsPayload(
  form: ShopPixelsFormState,
): { meta_pixel_id: string; tiktok_pixel_id: string; google_tag_id: string } {
  return {
    meta_pixel_id: form.metaPixelId.trim(),
    tiktok_pixel_id: form.tiktokPixelId.trim(),
    google_tag_id: form.googleTagId.trim(),
  };
}

/* ── The shop's storefront domain — connect + verify at the stand ──
   Stack-100 #29: the storefront-builder / My Shop domain flow,
   ridden from the stand's settings on the SAME rails —
   POST /api/storefronts/:id/domain (attach; the Pro tier gate
   lives on the server), POST /api/storefronts/domain/verify (the
   DNS TXT check) and DELETE /api/storefronts/:id/domain (detach).
   NOT the creator-domains rails the DomainsDesk rides
   (/api/domains): that desk points a domain at the creator PAGE;
   this one points a domain at the SHOP. Free end to end — no
   credit-cost registry row exists for any of the three rails, so
   there is no price to show and no spend to confirm; the only
   gate is the server's Pro tier on attach, whose refusal surfaces
   as-is. Verification is never faked: the stand calls a domain
   verified only when the shop's own record says so (the mine
   row's domain_verified, which the server sets only after the
   TXT check actually passes). The verification token exists ONLY
   in the attach answer — no read hands it back — so a returning
   session shows the masked token and the page's own remedy
   (reconnect for a fresh one), exactly like My Shop. */

/** The TXT host prefix the rail issues verification under
 *  (routes/generate/shops.ts VERIFY_HOST_PREFIX, verbatim). */
export const SHOP_DOMAIN_VERIFY_HOST_PREFIX = "bdv-verify";

/** The CNAME target the rail's DNS instructions point the domain
 *  at (the attach answer's dns.cnameTarget, verbatim). */
export const SHOP_DOMAIN_CNAME_TARGET = "cname.bowdownvisuals.com";

/** The shop's domain truth, in the My Shop page's three states:
 *  no domain on record, a domain waiting on its DNS proof, or a
 *  domain the server has verified. Anything but the record's own
 *  verified flag reads pending — never verified by optimism. */
export type ShopDomainStatus = "none" | "pending" | "verified";

export function shopDomainStatus(shop: { custom_domain?: string | null; domain_verified?: boolean }): ShopDomainStatus {
  if (!shop.custom_domain) return "none";
  return shop.domain_verified === true ? "verified" : "pending";
}

/** The host the TXT record lives at for a domain — the rail's own
 *  construction (`${VERIFY_HOST_PREFIX}.${domain}`). */
export function shopDomainVerifyHost(domain: string): string {
  return `${SHOP_DOMAIN_VERIFY_HOST_PREFIX}.${domain}`;
}

/** The attach body — POST /api/storefronts/:id/domain takes the
 *  page's exact shape (the typed domain, trimmed). Null when the
 *  input is blank: the page's own gate (its Connect button stays
 *  disabled), so a blank attach never rides. Format judgment
 *  stays the server's — its refusal surfaces verbatim. */
export function buildShopDomainAttachBody(input: string): { domain: string } | null {
  const domain = input.trim();
  if (!domain) return null;
  return { domain };
}

/** What the attach rail answers, narrowed to what the stand
 *  renders: the domain, the TXT host + token to publish, and the
 *  rail's own DNS instruction lines (rendered verbatim — the
 *  stand never rewrites the rail's words). Null when the answer
 *  doesn't honestly carry them: the caller then reports failure
 *  and keeps the state it had. */
export interface ShopDomainAttachResult {
  domain: string;
  verification: { type: string; host: string; value: string };
  dns: { step1: string; step2: string; step3: string; cnameTarget: string };
}

export function parseShopDomainAttachResult(payload: unknown): ShopDomainAttachResult | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p["domain"] !== "string" || !p["domain"]) return null;
  const v = p["verification"];
  if (!v || typeof v !== "object") return null;
  const vr = v as Record<string, unknown>;
  if (typeof vr["host"] !== "string" || !vr["host"] || typeof vr["value"] !== "string" || !vr["value"]) return null;
  const dnsRaw = p["dns"] && typeof p["dns"] === "object" ? (p["dns"] as Record<string, unknown>) : {};
  const step = (k: string): string => (typeof dnsRaw[k] === "string" ? (dnsRaw[k] as string) : "");
  return {
    domain: p["domain"],
    verification: {
      type: typeof vr["type"] === "string" ? (vr["type"] as string) : "TXT",
      host: vr["host"] as string,
      value: vr["value"] as string,
    },
    dns: {
      step1: step("step1"),
      step2: step("step2"),
      step3: step("step3"),
      cnameTarget: typeof dnsRaw["cnameTarget"] === "string" ? (dnsRaw["cnameTarget"] as string) : SHOP_DOMAIN_CNAME_TARGET,
    },
  };
}

/** What the verify rail answers: the domain, the honest boolean,
 *  and the rail's reason when it isn't verified yet (rendered
 *  verbatim — "no TXT record yet" is the rail's news, not the
 *  stand's guess). Null when the answer carries no boolean: a
 *  malformed answer is a failed check, never a quiet "verified". */
export interface ShopDomainVerifyResult {
  domain: string | null;
  verified: boolean;
  reason: string | null;
}

export function parseShopDomainVerifyResult(payload: unknown): ShopDomainVerifyResult | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p["verified"] !== "boolean") return null;
  return {
    domain: typeof p["domain"] === "string" ? (p["domain"] as string) : null,
    verified: p["verified"] as boolean,
    reason: typeof p["reason"] === "string" ? (p["reason"] as string) : null,
  };
}

/* ── Create a shop at the stand ────────────────────────────────────
   POST /api/shops is the page's create rail verbatim (Pro tier on
   the server — a free account's refusal is the rail's honest
   answer, surfaced as-is). The handle is the shop's future
   address: lowercased letters, numbers and single dashes, exactly
   the shape the server's normalizer accepts. */

export const SHOP_HANDLE_MIN = 3;
export const SHOP_HANDLE_MAX = 30;
const SHOP_HANDLE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface ShopCreateFormState {
  name: string;
  handle: string;
  tagline: string;
}

export function emptyShopCreateForm(): ShopCreateFormState {
  return { name: "", handle: "", tagline: "" };
}

/** The create gates, in the page's order (name, then the handle
 *  it will live at), in the stand's plain words. Null = the form
 *  may ride; the server still has the last word (taken handles,
 *  tier). */
export function shopCreateProblem(form: ShopCreateFormState, strings: ShopFormStrings = SHOP_FORM_STRINGS_EN): string | null {
  if (!form.name.trim()) return strings.shopNameFirst;
  if (form.name.trim().length > SHOP_NAME_MAX) return strings.nameMax.replace("{{max}}", String(SHOP_NAME_MAX));
  const handle = form.handle.trim().toLowerCase();
  if (handle.length < SHOP_HANDLE_MIN || handle.length > SHOP_HANDLE_MAX || !SHOP_HANDLE_RE.test(handle)) {
    return strings.handleProblem.replace("{{min}}", String(SHOP_HANDLE_MIN)).replace("{{max}}", String(SHOP_HANDLE_MAX));
  }
  if (form.tagline.trim().length > SHOP_TAGLINE_MAX) return strings.taglineMax.replace("{{max}}", String(SHOP_TAGLINE_MAX));
  return null;
}

/** The create body — POST /api/shops takes the page's exact shape
 *  (trimmed name, the handle as typed, trimmed tagline). Null when
 *  a create gate fails. */
export function buildShopCreatePayload(
  form: ShopCreateFormState,
): { name: string; handle: string; tagline: string } | null {
  if (shopCreateProblem(form)) return null;
  return { name: form.name.trim(), handle: form.handle.trim(), tagline: form.tagline.trim() };
}

/** POST /api/shops/ai/shop-description — the page's exact body:
 *  the (possibly edited) name/tagline, the niche line, and the
 *  product names joined the page's way. */
export function buildShopDescriptionPayload(input: {
  shopName: string;
  tagline: string;
  niche: string;
  productNames: string[];
}): { shopName: string; tagline: string; niche: string; products: string } {
  return {
    shopName: input.shopName.trim(),
    tagline: input.tagline.trim(),
    niche: input.niche.trim(),
    products: input.productNames.join(", "),
  };
}

/* ── The sales view ────────────────────────────────────────────────
   GET /api/storefronts/:id/analytics, parsed tolerantly into the
   stand's shapes. A payload that doesn't honestly carry the
   totals is not a sales view at all (parse returns null and the
   stand says the ledger wouldn't open) — zeros are never invented
   for a failed read. Pending checkouts stay visibly apart from
   sales, exactly as the page keeps them: a pending order is not
   a sale until the payment confirms. */

interface ShopSaleRow {
  id: string;
  product_name: string | null;
  amount_cents: number;
  seller_net_cents: number;
  buyer_email: string | null;
  created_at: string;
  payment_status: string | null;
  paid_at: string | null;
}

interface ShopPendingSaleRow {
  id: string;
  product_name: string | null;
  amount_cents: number;
  seller_net_cents: number;
  created_at: string;
  payment_status: string | null;
}

export interface ShopAnalytics {
  totals: {
    views: number;
    sales: number;
    gross_cents: number;
    platform_fee_cents: number;
    seller_net_cents: number;
    pending_orders: number;
  };
  dailyViews: Array<{ day: string; views: number }>;
  sales: ShopSaleRow[];
  pendingSales: ShopPendingSaleRow[];
  platformFeePct: number;
}

function centsOrZero(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
function countOrZero(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}
function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

export function parseShopAnalytics(payload: unknown): ShopAnalytics | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const t = p["totals"];
  if (!t || typeof t !== "object") return null;
  const totals = t as Record<string, unknown>;
  if (typeof totals["views"] !== "number" || typeof totals["sales"] !== "number") return null;
  if (typeof totals["gross_cents"] !== "number" || typeof totals["seller_net_cents"] !== "number") return null;

  const parseSale = (r: unknown): ShopSaleRow | null => {
    if (!r || typeof r !== "object") return null;
    const row = r as Record<string, unknown>;
    if (typeof row["id"] !== "string") return null;
    return {
      id: row["id"],
      product_name: strOrNull(row["product_name"]),
      amount_cents: centsOrZero(row["amount_cents"]),
      seller_net_cents: centsOrZero(row["seller_net_cents"]),
      buyer_email: strOrNull(row["buyer_email"]),
      created_at: typeof row["created_at"] === "string" ? row["created_at"] : "",
      payment_status: strOrNull(row["payment_status"]),
      paid_at: strOrNull(row["paid_at"]),
    };
  };
  const parsePending = (r: unknown): ShopPendingSaleRow | null => {
    if (!r || typeof r !== "object") return null;
    const row = r as Record<string, unknown>;
    if (typeof row["id"] !== "string") return null;
    return {
      id: row["id"],
      product_name: strOrNull(row["product_name"]),
      amount_cents: centsOrZero(row["amount_cents"]),
      seller_net_cents: centsOrZero(row["seller_net_cents"]),
      created_at: typeof row["created_at"] === "string" ? row["created_at"] : "",
      payment_status: strOrNull(row["payment_status"]),
    };
  };
  const rows = <T,>(v: unknown, parse: (r: unknown) => T | null): T[] =>
    Array.isArray(v) ? v.map(parse).filter((x): x is T => x !== null) : [];

  return {
    totals: {
      views: totals["views"],
      sales: totals["sales"],
      gross_cents: totals["gross_cents"],
      platform_fee_cents: centsOrZero(totals["platform_fee_cents"]),
      seller_net_cents: totals["seller_net_cents"],
      pending_orders: countOrZero(totals["pending_orders"]),
    },
    dailyViews: rows(p["dailyViews"], (r) => {
      if (!r || typeof r !== "object") return null;
      const row = r as Record<string, unknown>;
      const day = row["day"];
      const dayStr = typeof day === "string" ? day : day instanceof Date ? day.toISOString().slice(0, 10) : null;
      if (!dayStr || typeof row["views"] !== "number") return null;
      return { day: dayStr, views: row["views"] };
    }),
    sales: rows(p["sales"], parseSale),
    pendingSales: rows(p["pendingSales"], parsePending),
    platformFeePct: typeof p["platformFeePct"] === "number" && Number.isFinite(p["platformFeePct"]) ? p["platformFeePct"] : 5,
  };
}

/** What the sales view shows of the ledger: the page's own cap —
 *  the ten most recent sales, the ten most recent pending. */
export const SHOP_SALES_SHOWN = 10;
export function recentShopSales(a: ShopAnalytics): ShopSaleRow[] {
  return a.sales.slice(0, SHOP_SALES_SHOWN);
}
export function recentShopPending(a: ShopAnalytics): ShopPendingSaleRow[] {
  return a.pendingSales.slice(0, SHOP_SALES_SHOWN);
}

/** The tallest day in the views strip — the bar scale. Never
 *  below 1, so an all-zero month still renders honest flat bars. */
export function maxDailyViews(a: ShopAnalytics): number {
  return Math.max(1, ...a.dailyViews.map((d) => d.views));
}

/* ── The seller's whole picture — GET /api/earnings at the stand ──
   Parity P3 (par-seller-stand): the stand's own sales bench reads
   only THIS shop's ledger (the analytics rail above). The seller's
   cross-rail picture — everything they earn on the site, not just
   at this stand — rides GET /api/earnings (routes/earnings.ts, the
   unified-earnings read): store sales + memberships + brand deals
   in cents, stream tips in Visual Bucs KEPT APART by the rail's own
   contract (VB is never folded into the USD total), tip-jar intents
   reported as pending, never as earnings. Display-only: no number
   is computed here — the parser only narrows what the endpoint
   already computed, and every figure the stand shows is the
   endpoint's own.

   JOIN-TIME UPGRADE PATH: at base this endpoint aggregates inline
   in routes/earnings.ts. Payfix's store-dashboards lane banked the
   shared aggregation lib/seller-earnings.ts (stack200/
   payfix-store-dashboards @ 1e137700 — readPendingPayoutForSeller
   is its payout contract); when Join #2 lands that lane, this
   endpoint's aggregation moves onto the lib and the stand's
   numbers upgrade with it. The stand's read does not change —
   only the server's arithmetic source does. If the joined
   endpoint grows a pending-payout field, this parser is where it
   gets narrowed.

   Honesty contract (the rail's own, kept): a source whose query
   failed reads status "error" with NULL totals — never a fake 0 —
   and the payload carries partial: true. A payload that doesn't
   honestly carry the headline total + sources is not an earnings
   picture at all: parse returns null and the stand says the
   picture wouldn't open, with a retry. */

interface SellerEarningsSource {
  status: "ok" | "error";
  /** Null when the source errored — an errored source is never a 0. */
  totalCents: number | null;
  count: number | null;
}

export interface SellerEarnings {
  /** The USD headline: the endpoint's own sum of the sources that loaded. */
  totalCents: number;
  /** Stream tips in Visual Bucs — a different unit, shown apart, never added to totalCents. */
  totalTipsVb: number | null;
  /** True when any source failed to load (the rail's flag, or an errored source in the rows). */
  partial: boolean;
  storeSales: SellerEarningsSource;
  memberships: SellerEarningsSource;
  brandDeals: SellerEarningsSource;
  streamTipsVb: number | null;
  streamTipCount: number | null;
  /* World stage tips (ruling #28 / H-6): own line beside stream tips.
     Absent on older payloads → 0; null only when the tips source
     errored (never a fake line over a dead source). */
  stageTipsVb: number | null;
  stageTipCount: number | null;
  /** Tip-jar intents: pending_payment by design — awaiting payment, NOT earnings. */
  tipJarPendingCents: number | null;
  tipJarPendingCount: number | null;
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Narrow one per-source row. Returns null when the row doesn't
 *  match the rail's contract at all (the whole picture is then
 *  refused — a half-shaped earnings payload is not shown). */
function parseEarningsSource(v: unknown): SellerEarningsSource | null {
  if (!v || typeof v !== "object") return null;
  const row = v as Record<string, unknown>;
  if (row["status"] === "error") return { status: "error", totalCents: null, count: null };
  if (row["status"] !== "ok") return null;
  const totalCents = numOrNull(row["totalCents"]);
  const count = numOrNull(row["count"]);
  if (totalCents === null || count === null) return null;
  return { status: "ok", totalCents, count };
}

export function parseSellerEarnings(payload: unknown): SellerEarnings | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (typeof p["totalCents"] !== "number" || !Number.isFinite(p["totalCents"])) return null;
  const sources = p["sources"];
  if (!sources || typeof sources !== "object") return null;
  const s = sources as Record<string, unknown>;
  const storeSales = parseEarningsSource(s["storeSales"]);
  const memberships = parseEarningsSource(s["memberships"]);
  const brandDeals = parseEarningsSource(s["brandDeals"]);
  if (!storeSales || !memberships || !brandDeals) return null;
  const tips = s["tips"];
  if (!tips || typeof tips !== "object") return null;
  const t = tips as Record<string, unknown>;
  const tipsErrored = t["status"] === "error";
  return {
    totalCents: p["totalCents"],
    totalTipsVb: numOrNull(p["totalTipsVb"]),
    partial:
      p["partial"] === true ||
      storeSales.status === "error" ||
      memberships.status === "error" ||
      brandDeals.status === "error" ||
      tipsErrored,
    storeSales,
    memberships,
    brandDeals,
    streamTipsVb: numOrNull(t["streamTipsVb"]),
    streamTipCount: numOrNull(t["streamTipCount"]),
    stageTipsVb: tipsErrored ? null : (numOrNull(t["stageTipsVb"]) ?? 0),
    stageTipCount: tipsErrored ? null : (numOrNull(t["stageTipCount"]) ?? 0),
    tipJarPendingCents: numOrNull(t["tipJarPendingCents"]),
    tipJarPendingCount: numOrNull(t["tipJarPendingCount"]),
  };
}

/** The three money sources as display rows, in the stand's order —
 *  label and count-noun are the stand's words; the numbers are the
 *  endpoint's. An errored source rides with null numbers and the
 *  row renders as "couldn't be read", never as $0. */
interface SellerEarningsRow {
  key: "store" | "memberships" | "deals";
  label: string;
  noun: string;
  nounOne: string;
  source: SellerEarningsSource;
}

/** The earnings rows' words, resolved through the caller's
 *  catalog bundle; the EN defaults are the originals (unit 41). */
export interface SellerEarningsRowLabels {
  store: string;
  storeNoun: string;
  storeNounOne: string;
  memberships: string;
  membershipsNoun: string;
  membershipsNounOne: string;
  deals: string;
  dealsNoun: string;
  dealsNounOne: string;
}
export const SELLER_EARNINGS_ROW_LABELS_EN: SellerEarningsRowLabels = {
  store: "Store sales",
  storeNoun: "sales",
  storeNounOne: "sale",
  memberships: "Memberships",
  membershipsNoun: "members",
  membershipsNounOne: "member",
  deals: "Brand deals",
  dealsNoun: "deals",
  dealsNounOne: "deal",
};

export function sellerEarningsRows(e: SellerEarnings, labels: SellerEarningsRowLabels = SELLER_EARNINGS_ROW_LABELS_EN): SellerEarningsRow[] {
  return [
    { key: "store", label: labels.store, noun: labels.storeNoun, nounOne: labels.storeNounOne, source: e.storeSales },
    { key: "memberships", label: labels.memberships, noun: labels.membershipsNoun, nounOne: labels.membershipsNounOne, source: e.memberships },
    { key: "deals", label: labels.deals, noun: labels.dealsNoun, nounOne: labels.dealsNounOne, source: e.brandDeals },
  ];
}

/* ─── Pre-orders at the stand (Stack 50 Wave 2, W2-13) ────────────
   The 2D shop's two pre-order halves, mirrored on the SAME rails:
   - DIGITAL pre-orders (Stack 20 item 1): the badge + "arrives
     <date>" + the charged-at-order note ride the product card,
     BEFORE the buy door, and the product carts and checks out
     exactly like a normal product — the storefronts checkout rail
     charges at order and the entitlement lands at release (the
     server owns that sequence; the stand invents none of it).
   - MADE-TO-ORDER / physical pre-orders (0348): a design-proof
     product is NEVER carted — the checkout rail refuses it whole
     (MADE_TO_ORDER_RESERVE) — so the stand swaps its Add door for
     the reserve form, exactly as the 2D shop detail does. Reserving
     POSTs /api/preorders/physical/reserve and charges NOTHING; the
     buyer's proof approval + pay stay where 2D puts them (the
     Library's made-to-order panel), and the seller's orders land
     in the stand manager's Pre-orders bench, riding
     GET /api/preorders/selling/physical + the proof-upload door.
   The badge gate is the 2D gate itself (lib/preorder-state's
   isUnreleasedPreorder): a released pre-order is a normal product
   again, badge and notes gone. No new server endpoints — every
   rail here already exists. */

export interface ProductPreorderState {
  /** The seller's switch is on AND the release instant parses —
   *  the server's preorderStateOf shape (flag alone, or a release
   *  with no flag, is not a pre-order). */
  isPreorder: boolean;
  releaseAt: string | null;
  /** The design-proof step is on: reserve-with-no-charge instead
   *  of charge-at-order. */
  requiresProof: boolean;
  /** Still ahead of its release instant — the ONLY state in which
   *  the badge / arrives / money note render (the 2D gate). */
  unreleased: boolean;
}

export function productPreorderState(
  p: Pick<PublicProductDto, "is_preorder" | "preorder_release_at" | "preorder_proof_required">,
): ProductPreorderState {
  const releaseAt =
    typeof p.preorder_release_at === "string" &&
    Number.isFinite(new Date(p.preorder_release_at).getTime())
      ? p.preorder_release_at
      : null;
  return {
    isPreorder: p.is_preorder === true && releaseAt !== null,
    releaseAt,
    requiresProof: p.preorder_proof_required === true,
    unreleased: isUnreleasedPreorder(p.is_preorder, p.preorder_release_at),
  };
}

/** A made-to-order product: flagged pre-order with the proof step
 *  on. These are NEVER carted (the 2D detail swaps add-to-cart for
 *  the reserve form on exactly this pair, and the checkout rail
 *  refuses a carted one whole) — the stand's cart helpers enforce
 *  the same exclusion so a stale persisted cart line for one can
 *  never reach checkout either. */
export function isMadeToOrderProduct(
  p: Pick<PublicProductDto, "is_preorder" | "preorder_release_at" | "preorder_proof_required">,
): boolean {
  const s = productPreorderState(p);
  return s.isPreorder && s.requiresProof;
}

/** The detailed cart with made-to-order lines removed — the
 *  checkout rail would refuse the WHOLE cart over one such line,
 *  so the stand never lets one ride (the reserve form is its only
 *  door). Normal and digital pre-order lines pass through. */
export function cartWithoutMadeToOrder(
  lines: DetailedCartLine[],
): DetailedCartLine[] {
  return lines.filter((l) => !isMadeToOrderProduct(l.product));
}

/* ── The reserve form — the 2D MadeToOrderReserve shape, verbatim ── */

export interface ReserveAddress {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

export function emptyReserveAddress(): ReserveAddress {
  return { street: "", city: "", state: "", zip: "", country: "USA" };
}

/** The 2D form's completeness gate, field for field: every part of
 *  the house address shape present. */
export function reserveAddressComplete(a: ReserveAddress): boolean {
  return Boolean(a.street && a.city && a.state && a.zip && a.country);
}

/** POST /api/preorders/physical/reserve — the 2D form's exact body:
 *  the rail, the product, and the address in the house shape. The
 *  rail creates NO payment session; reserving charges nothing. */
export function buildReservePayload(
  rail: "storefront" | "shop",
  productId: string,
  shippingAddress: ReserveAddress,
): { rail: "storefront" | "shop"; productId: string; shippingAddress: ReserveAddress } {
  return { rail, productId, shippingAddress: { ...shippingAddress } };
}

/* ── Made-to-order orders — the seller's bench ─────────────────────
   GET /api/preorders/selling/physical answers { preorders: [...] }
   in the 2D panel's PhysicalPreorder shape (components/
   MadeToOrderOrders.tsx). The state machine is the panel's own:
   awaiting_proof / proof_rejected → the seller may send (or re-send)
   a proof; proof_ready → the buyer decides; charge_pending → the
   buyer's payment is mid-flight; in_production → paid; cancelled →
   closed. The stand mirrors those states and doors only — proof
   approval and payment stay on the buyer's side, where 2D puts
   them. */

export type PhysicalPreorderStatus =
  | "awaiting_proof"
  | "proof_ready"
  | "charge_pending"
  | "in_production"
  | "proof_rejected"
  | "cancelled";

export interface PhysicalPreorderDto {
  id: string;
  rail: "storefront" | "shop";
  productId: string;
  productTitle: string;
  amountCents: number;
  status: PhysicalPreorderStatus;
  releaseAt: string;
  shippingAddress: ReserveAddress | null;
  proofUrl: string | null;
  proofNote: string | null;
  chargedAt: string | null;
  createdAt: string;
}

const PHYSICAL_PREORDER_STATUSES: readonly string[] = [
  "awaiting_proof",
  "proof_ready",
  "charge_pending",
  "in_production",
  "proof_rejected",
  "cancelled",
];

/** The status → catalog-key map, shared with the 2D panels: the
 *  words are the library.mto* keys both surfaces already speak. */
export const PHYSICAL_PREORDER_STATUS_KEY: Record<PhysicalPreorderStatus, string> = {
  awaiting_proof: "library.mtoAwaitingProof",
  proof_ready: "library.mtoProofReady",
  charge_pending: "library.mtoChargePending",
  in_production: "library.mtoInProduction",
  proof_rejected: "library.mtoRejected",
  cancelled: "library.mtoCancelled",
};

function parseReserveAddress(v: unknown): ReserveAddress | null {
  if (!v || typeof v !== "object") return null;
  const a = v as Record<string, unknown>;
  const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
  return { street: s("street"), city: s("city"), state: s("state"), zip: s("zip"), country: s("country") };
}

/** Parse the selling rail's payload tolerantly: a payload without
 *  a preorders array is no orders view at all (null — the bench
 *  reports the load failed instead of rendering an invented empty
 *  room); rows without a real id or a known status drop out rather
 *  than rendering a state the machine doesn't have. */
export function parsePhysicalPreorders(payload: unknown): PhysicalPreorderDto[] | null {
  if (!payload || typeof payload !== "object") return null;
  const rows = (payload as { preorders?: unknown }).preorders;
  if (!Array.isArray(rows)) return null;
  const out: PhysicalPreorderDto[] = [];
  for (const raw of rows as Array<Record<string, unknown>>) {
    if (!raw || typeof raw !== "object") continue;
    if (typeof raw["id"] !== "string" || !raw["id"]) continue;
    if (typeof raw["status"] !== "string" || !PHYSICAL_PREORDER_STATUSES.includes(raw["status"])) continue;
    out.push({
      id: raw["id"],
      rail: raw["rail"] === "storefront" ? "storefront" : "shop",
      productId: typeof raw["productId"] === "string" ? raw["productId"] : "",
      productTitle: typeof raw["productTitle"] === "string" ? raw["productTitle"] : "",
      amountCents: typeof raw["amountCents"] === "number" && Number.isFinite(raw["amountCents"]) ? raw["amountCents"] : 0,
      status: raw["status"] as PhysicalPreorderStatus,
      releaseAt: typeof raw["releaseAt"] === "string" ? raw["releaseAt"] : "",
      shippingAddress: parseReserveAddress(raw["shippingAddress"]),
      proofUrl: typeof raw["proofUrl"] === "string" && raw["proofUrl"] ? raw["proofUrl"] : null,
      proofNote: typeof raw["proofNote"] === "string" && raw["proofNote"] ? raw["proofNote"] : null,
      chargedAt: typeof raw["chargedAt"] === "string" && raw["chargedAt"] ? raw["chargedAt"] : null,
      createdAt: typeof raw["createdAt"] === "string" ? raw["createdAt"] : "",
    });
  }
  return out;
}

/** The seller may send (or re-send) a design proof in exactly the
 *  2D panel's states: awaiting one, or sent back for a new one —
 *  and while one is already with the buyer (proof_ready), the
 *  panel still offers the form to replace it. */
export function physicalPreorderCanProof(status: PhysicalPreorderStatus): boolean {
  return status === "awaiting_proof" || status === "proof_ready" || status === "proof_rejected";
}

/** POST /api/preorders/:id/proof — the 2D seller panel's exact
 *  body. Null when no proof URL was typed: the panel's Send button
 *  stays disabled, so a blank proof never rides. */
export function buildProofPayload(url: string, note: string): { proofUrl: string; proofNote: string } | null {
  const proofUrl = url.trim();
  if (!proofUrl) return null;
  return { proofUrl, proofNote: note };
}
