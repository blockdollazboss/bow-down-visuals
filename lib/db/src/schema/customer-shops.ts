import { pgTable, uuid, text, timestamp, integer, boolean, jsonb, check, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";

/* ── Customer shops ──────────────────────────────────────────────────────
   Bow Down Visuals as a platform: every customer gets their OWN storefront.
   A shop is user-scoped; its public storefront lives at /shop/:handle
   (custom domains are a marked coming-soon — v1 never fakes them).

   Products belong to shops. Prices are stored in integer cents to avoid
   float rounding. Images are AI-generated (OpenAI image model) or uploaded
   by the owner; the storage object is never deleted by row deletes
   (PR #27 lesson — removePhoto() clears state, never the object). */

export const shopsTable = pgTable("shops", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id").notNull(),
  name: text("name").notNull(),
  /** URL-safe storefront slug, globally unique, lowercase. */
  handle: text("handle").notNull().unique(),
  tagline: text("tagline"),
  /** AI-written "about this shop" blurb (1 credit via /api/shops/ai/shop-description). */
  description: text("description"),
  /** Hex colors for the storefront theme; gold/black luxury is the default. */
  banner_color: text("banner_color").notNull().default("#0a0a0a"),
  accent_color: text("accent_color").notNull().default("#d4af37"),
  /** Storefront layout + font settings (migration 0320, store-starters
      lane): the two design settings the color starters never had a
      column for. layout_style is 'showcase' (the storefront as it has
      always rendered — banner band, cards three across) | 'gallery' |
      'list'; font_style is 'house' (today's inherited Manrope look) |
      'royal' | 'classic'. The defaults ARE today's rendering, so an
      untouched shop's storefront does not change by one pixel. The
      vocabulary is validated on the PATCH rail (zod enum in
      routes/generate/shops.ts) and sanitized on read
      (lib/shop-design) — the FE registry is lib/shop-design.ts +
      lib/shop-starters.ts (SHOP_LOOK_STARTERS). */
  layout_style: text("layout_style").notNull().default("showcase"),
  font_style: text("font_style").notNull().default("house"),
  /** Optional banner image URL (uploaded by owner). */
  banner_image_url: text("banner_image_url"),
  /** Custom domain (e.g. shop.artist.com). Null = platform subdomain only. */
  custom_domain: text("custom_domain"),
  /** True once the TXT verification challenge passes. */
  domain_verified: boolean("domain_verified").notNull().default(false),
  /** Commerce tracking pixels (migration 0240, wave-4 #41): the shop
      owner's OWN Meta / TikTok / Google ad-platform IDs — the same
      fields the release rail carries on distribution_releases
      (migration 0186). Validated server-side on save; all null = no
      pixel ever fires from this shop. */
  meta_pixel_id: text("meta_pixel_id"),
  tiktok_pixel_id: text("tiktok_pixel_id"),
  google_tag_id: text("google_tag_id"),
  /** TXT token the owner must publish at bdv-verify.<domain>. */
  domain_verification_token: text("domain_verification_token"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const shopProductsTable = pgTable("shop_products", {
  id: uuid("id").primaryKey().defaultRandom(),
  shop_id: uuid("shop_id")
    .notNull()
    .references(() => shopsTable.id, { onDelete: "cascade" }),
  user_id: uuid("user_id").notNull(),
  name: text("name").notNull(),
  /** Integer cents — never floats. */
  price_cents: integer("price_cents").notNull().default(0),
  description: text("description"),
  /** Public URL of the product image (AI-generated or uploaded). */
  image_url: text("image_url"),
  /** Supabase storage reference for the image file (if uploaded). */
  image_path: text("image_path"),
  /** Accessibility description of the product shot (#29, Stack-100 #3):
   *  creator-written or AI-suggested, editable before it ships, rendered
   *  as the product image's alt on public surfaces. Column lands via the
   *  held migration in that lane's .lane/MIGRATION-NEEDED.md — the shops
   *  routes probe for it and degrade gracefully until it lands. */
  image_alt_text: text("image_alt_text"),
  /** Digital delivery (payfix lane 4, provisional migration
      0271_shop_delivery): 'physical' (default — nothing to deliver
      digitally) or 'digital'. A digital product MUST carry a
      deliverable: deliverable_url is where the file lives (uploaded
      via the shop deliverable upload, or a seller-hosted URL) and
      deliverable_name is the buyer-facing file label. The URL is
      NEVER exposed on public product payloads — it reaches a buyer
      only through their own paid delivery row (shop_deliveries). */
  product_type: text("product_type").notNull().default("physical").$type<ShopProductType>(),
  deliverable_url: text("deliverable_url"),
  deliverable_name: text("deliverable_name"),
  /** Listing state (migration 0176): 'active' | 'paused'. Mirrors the
      status vocabulary of creator_subscriptions / fan_memberships /
      sponsor_deals (text, NOT NULL, default 'active') — every product
      is live unless its seller pauses it. Buyers only ever see
      'active' rows; 'paused' rows stay in the seller's own management
      views and are refused at checkout. */
  status: text("status").notNull().default("active").$type<ShopProductStatus>(),
  /** The finished UGC ad pinned to this product (migration 0178),
      or null. One column = the cardinality rule: at most one pinned
      ad per product; pinning another ad replaces the pin. The pin
      verb lives on the ad record (routes/ugc-ads.ts); buyer reads
      surface the ad's video only while the product is 'active' and
      the ad is still 'ready'. Plain UUID by design (no FK), exactly
      like ugc_ads.shop_product_id — the rails validate ownership at
      write time and reads tolerate a dangling id as "no pin". */
  pinned_ugc_ad_id: uuid("pinned_ugc_ad_id"),
  /** Creator Product Affiliates (#16, migration 0205): the creator turns
      affiliates on per product and sets the commission themselves. The
      commission is a % of the SELLER's net (bps, 1..10000), never of the
      platform fee and never added to the buyer's price. Null = not set;
      checkout attribution reads these at sale time (schema/affiliates.ts). */
  affiliate_enabled: boolean("affiliate_enabled").notNull().default(false),
  affiliate_commission_bps: integer("affiliate_commission_bps"),
  /** Co-seller revenue splits (Wave 4 #36, migration 0235): the sellers
      who share this product's net and their shares — a jsonb list of
      { userId, sharePct } summing to exactly 100, owner included (the
      publishing-splits sum-to-100 machine; schema/sale-splits.ts).
      Null = no co-sellers: the product sells exactly as before. */
  splits: jsonb("splits").$type<import("./sale-splits").ProductSplit[] | null>(),
  /** Order bump (feature #13, migration 0219): the seller's one add-on
      attachment for this product + the seller-set % off its list price. */
  bump_product_id: uuid("bump_product_id"),
  bump_percent_off: integer("bump_percent_off").notNull().default(0),
  /** Product pre-orders (Stack 20 item 1, migration 0344): the seller
      marks a DIGITAL product (product_type='digital' only — the
      routes enforce it) as a pre-order with a release instant.
      Buyers are charged at order (the Oct 27, 2026 ruling) and the
      release job delivers at release_at. Null release = not a
      pre-order. */
  is_preorder: boolean("is_preorder").notNull().default(false),
  preorder_release_at: timestamp("preorder_release_at", { withTimezone: true }),
  /** Made-to-order half (migration 0348): on a NON-digital product
      (product_type='physical') with is_preorder on, this flag makes
      the order a reserve-now / pay-at-design-proof-approval order —
      no charge at reserve, the buyer's proof approval fires it. */
  preorder_proof_required: boolean("preorder_proof_required").notNull().default(false),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("shop_products_bump_percent_off_range", sql`${t.bump_percent_off} >= 0 AND ${t.bump_percent_off} <= 90`),
]);





/* ── Shop events (analytics) ─────────────────────────────────────────────
   Event log powering per-shop analytics. Views are recorded on
   public storefront loads (deduped per IP+shop per hour at write time).
   Sales carry gross in cents, the Bow Down Visuals platform fee in cents,
   and the seller's net — all integers, never floats. Since migration
   0144 a card checkout first lands as event_type='pending_sale' and is
   flipped to 'sale' only when its Stripe session is confirmed paid, so
   'sale' rows are always paid truth (legacy pre-0144 rows were recorded
   at click time and keep their historical meaning). */

export const shopEventsTable = pgTable("shop_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  shop_id: uuid("shop_id")
    .notNull()
    .references(() => shopsTable.id, { onDelete: "cascade" }),
  user_id: uuid("user_id").notNull(),
  /** 'view' | 'sale' */
  event_type: text("event_type").notNull(),
  product_id: uuid("product_id"),
  /** Gross sale amount, integer cents. 0 for views. */
  amount_cents: integer("amount_cents").notNull().default(0),
  /** Bow Down Visuals platform fee, integer cents. 0 for views. */
  platform_fee_cents: integer("platform_fee_cents").notNull().default(0),
  /** Buyer email for sale events (order follow-up). */
  buyer_email: text("buyer_email"),
  /** The buyer's account id when a verified session rode along at
      checkout (migration 0297, stack400 lane 2). The delivery key that
      cannot be lost by a blank/mistyped email field: shop_deliveries
      copies it at the paid flip and the buyer library matches on it.
      Null on guest checkouts — those keep the email key. */
  buyer_user_id: uuid("buyer_user_id"),
  /** Marketplace card checkout (migration 0144): the Stripe Checkout
      session that pays for this row. One session can cover several cart
      lines — one row per line, all sharing the session id (index, not
      unique; idempotency is the guarded pending_sale -> sale flip). */
  stripe_session_id: text("stripe_session_id"),
  /** 'pending' | 'paid' | 'no_payment_required' | 'expired'. Null on
      views and on legacy sale rows recorded before 0144. A row only
      counts as a sale (analytics / earnings) once event_type='sale',
      which happens exclusively through the paid flip. */
  payment_status: text("payment_status"),
  /** When the paid flip landed (server truth for "this was paid"). */
  paid_at: timestamp("paid_at", { withTimezone: true }),
  /** Units bought on this line (migration 0144). */
  quantity: integer("quantity").notNull().default(1),
  /** Groups the lines of one checkout (migration 0144). */
  checkout_group_id: text("checkout_group_id"),
  /** The shop discount code this line was priced with (migration 0190),
      carried from the pending rows through the paid flip so the code's
      use is counted exactly once, when the sale is recorded — the
      storefront's redemption discipline. Null = no code. */
  discount_code: text("discount_code"),
  /** The affiliate share code this line was bought through (migration
      0205), carried from the pending rows through the paid flip exactly
      like discount_code, so the commission is recorded exactly once, when
      the sale records (lib/affiliates.ts). Null = no affiliate. */
  affiliate_code: text("affiliate_code"),
  /** Order bump (feature #13, migration 0219): set on the add-on's own
      order row — the cart product the buyer ticked it through. Null on
      normal lines. */
  bump_for_product_id: uuid("bump_for_product_id"),
  /** Connect settlement (migration 0142, DE-14): the creator_payouts row
      that paid this sale out. Null = not yet settled. A linked payout in
      'failed' status does not settle (see pendingPayoutCents). */
  settled_payout_id: uuid("settled_payout_id"),
  settled_at: timestamp("settled_at", { withTimezone: true }),
  /** Hashed client IP for view dedup — never a raw IP. */
  ip_hash: text("ip_hash"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ── Shop discount codes (migration 0190) ─────────────────────────────
   The profile storefront's discount_codes model (0099) copied
   field-for-field for marketplace shops, keyed by shop instead of
   creator profile: percent off 1..90, max_uses (-1 = unlimited),
   used_count counted at sale time, optional expiry, active flag, one
   code name per shop. Validation/redemption discipline lives in
   routes/generate/shops.ts, mirroring routes/storefront.ts. */

const shopDiscountCodesTable = pgTable("shop_discount_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  shop_id: uuid("shop_id")
    .notNull()
    .references(() => shopsTable.id, { onDelete: "cascade" }),
  code: text("code").notNull(),
  percent_off: integer("percent_off").notNull(),
  /** -1 = unlimited uses. */
  max_uses: integer("max_uses").notNull().default(-1),
  used_count: integer("used_count").notNull().default(0),
  expires_at: timestamp("expires_at", { withTimezone: true }),
  is_active: boolean("is_active").notNull().default(true),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("shop_discount_codes_percent_check", sql`${t.percent_off} BETWEEN 1 AND 90`),
  uniqueIndex("shop_discount_codes_shop_code_ux").on(t.shop_id, t.code),
  index("shop_discount_codes_shop_idx").on(t.shop_id),
]);






/** Shop product listing state (migration 0176). */
type ShopProductStatus = "active" | "paused";

/** Digital delivery product kind (payfix lane 4). */
type ShopProductType = "digital" | "physical";

/* ── Shop deliveries (payfix lane 4, provisional migration
   0271_shop_delivery) ───────────────────────────────────────────────────
   The buyer's proof of delivery for a digital product: one row per
   PAID sale line (shop_events row), written exactly once by the paid
   flip (lib/shop-delivery) — the UNIQUE sale_event_id is the
   exactly-once guard, so webhook replays / verify races can never
   deliver twice. A row exists ONLY for paid sales: declined, pending
   and expired checkouts never create one. order_id is the visible
   order identifier the buyer sees (the checkout group). The
   deliverable URL is snapshotted at delivery time so a seller editing
   the product later never rewrites what an earlier buyer received. */
const shopDeliveriesTable = pgTable("shop_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** The shop_events sale row this delivery fulfils — UNIQUE. */
  sale_event_id: uuid("sale_event_id").notNull().unique(),
  shop_id: uuid("shop_id").notNull(),
  product_id: uuid("product_id"),
  /** Buyer's account when the buyer email matches one (resolved at
      delivery time); the row is keyed by buyer_email regardless, so
      a guest buyer who later signs up with that email sees it. */
  buyer_user_id: uuid("buyer_user_id"),
  buyer_email: text("buyer_email"),
  /** Visible order id (the checkout group id). */
  order_id: text("order_id").notNull(),
  product_name: text("product_name"),
  deliverable_url: text("deliverable_url").notNull(),
  deliverable_name: text("deliverable_name"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("shop_deliveries_buyer_email_idx").on(t.buyer_email),
  index("shop_deliveries_buyer_user_idx").on(t.buyer_user_id),
]);


export type Shop = typeof shopsTable.$inferSelect;
