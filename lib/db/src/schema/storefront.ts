import { pgTable, uuid, text, integer, boolean, jsonb, timestamp, check, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { creatorProfilesTable } from "./creator-platform";
import { groupProfilesTable } from "./group-profiles";

/**
 * Creator Streaming Platform — Sell Everything storefront (migration 0099).
 *
 * One unified store per creator profile: downloads, merch, digital goods,
 * services/bookings, and event tickets — sold from the public /artist/:slug
 * page via <StorefrontSection />. Worker 5 owns digital_sales (music
 * downloads); this is the separate "sell everything" catalog. Worker 9 owns
 * events — store_products.event_id → events.id; ticket purchases create
 * event_rsvps.
 *
 * Money rules (standing): SALES = real money via Stripe; Visual Bucs = AI
 * credits. The two economies are NEVER mixed in UI copy or accounting.
 * Platform fee (default 5%, STOREFRONT_PLATFORM_FEE_BPS) comes out of the
 * SELLER's cut — the buyer pays the listed price. Creator payouts need
 * Stripe Connect — NOT built here; creator_amount_cents is a pending balance.
 *
 * Merch boundary: physical fulfillment lives in the existing merch system
 * (merch_designs + print/dropship pipeline). A kind='merch' product LINKS to
 * it — this module never rebuilds fulfillment.
 */

/* 'course' (Creator Courses, migration 0214) and 'gift_card' (Gift
   Cards, migration 0215) widened store_products_kind_check in this
   stack; the type and the CHECK below carry the full union. */
export const STORE_PRODUCT_KINDS = ["download", "merch", "digital", "service", "ticket", "course", "gift_card"] as const;
export type StoreProductKind = (typeof STORE_PRODUCT_KINDS)[number];

/** Link-graph item: the track, video, drop page, or event a product relates to. */
export interface RelatedLink {
  label: string;
  url: string;
}

/** One weekly availability window (wall-clock in the creator's timezone).
 *  weekday: 0 = Sunday … 6 = Saturday (JS Date convention). */
export interface BookingWindow {
  weekday: number;
  start: string; // "HH:MM"
  end: string; // "HH:MM"
}

/** Per-date override: replaces the weekly windows for that creator-local
 *  date; windows: null closes the day entirely. */
export interface BookingDayOverride {
  date: string; // "YYYY-MM-DD", creator-local
  windows: Array<{ start: string; end: string }> | null;
}

/** Native booking availability for a service product. Slot math lives in
 *  the api-server (lib/booking-slots.ts); slots are stored as UTC
 *  instants on the order (fulfillment_note codec, lib/booking-note.ts). */
export interface BookingAvailability {
  /** The creator's IANA timezone — weekly windows are wall-clock here. */
  timezone: string;
  weekly: BookingWindow[];
  overrides?: BookingDayOverride[];
  /** Minutes between slot starts; default = duration + buffer. */
  slot_step_min?: number;
  /** Breathing room kept around every booking; default 0. */
  buffer_min?: number;
  /** Slots must start at least this many minutes from now; default 0. */
  min_notice_min?: number;
  /** How far ahead slots are offered; default 60. */
  max_advance_days?: number;
}

/** service_details shape for kind='service'. Native calendar booking is
 *  REAL (booking_enabled + availability): buyers pick an open slot and
 *  pay through storefront checkout. booking_calendar_link survives as an
 *  optional external link only. Two-way sync with external calendars is
 *  GOOGLE-ONLY v1 (Stack 20 item 7, migration 0346, schema/calendar-sync.ts):
 *  confirmed bookings land on the creator's Google Calendar, cancellations
 *  delete the event, and Google busy times block slots. Apple has no
 *  equivalent open write API and is not part of v1. */
export interface ServiceDetails {
  duration_min?: number;
  location?: string;
  booking_calendar_link?: string;
  notes?: string;
  /** Turn native calendar booking on for this service. */
  booking_enabled?: boolean;
  availability?: BookingAvailability;
  /** Office Hours (#167): this service is a 1:1 session sold in Visual
   *  Bucs and held as a video call inside Messages. Requires
   *  booking_enabled + availability (the same slot grid); the buyer
   *  pays price_vb from their VB balance at booking time — the Stripe
   *  rail and price_cents are NOT used for these bookings. */
  office_hours?: boolean;
  /** Office Hours price in Visual Bucs (integer > 0). Meaningful only
   *  when office_hours is true. */
  price_vb?: number;
}

export const storeProductsTable = pgTable("store_products", {
  id:             uuid("id").primaryKey().defaultRandom(),
  profileId:      uuid("profile_id").notNull().references(() => creatorProfilesTable.id, { onDelete: "cascade" }),
  kind:           text("kind").notNull().$type<StoreProductKind>(),
  title:          text("title").notNull(),
  description:    text("description").notNull().default(""),
  priceCents:     integer("price_cents").notNull(),
  compareAtCents: integer("compare_at_cents"),
  /** -1 = unlimited / digital. 0 = sold out (blocks checkout). */
  inventory:      integer("inventory").notNull().default(-1),
  mediaUrls:      jsonb("media_urls").$type<string[]>().notNull().default([]),
  /** Accessibility descriptions for mediaUrls, index-aligned (#29,
   *  Stack-100 #3): mediaAltTexts[i] describes mediaUrls[i]'s image
   *  ("" = none). Creator-written or AI-suggested, editable before it
   *  ships. Column lands via the held migration in that lane's
   *  .lane/MIGRATION-NEEDED.md — the storefront routes probe for it
   *  and degrade gracefully until it lands. */
  mediaAltTexts:  jsonb("media_alt_texts").$type<string[]>().notNull().default([]),
  serviceDetails: jsonb("service_details").$type<ServiceDetails | null>(),
  /** kind='gift_card' only (PENDING-MIGRATION, see schema/gift-cards.ts):
   *  the denominations the SELLER offers, integer cents. The buyer picks
   *  one at purchase; price_cents carries the smallest denomination as
   *  the listing's "from" price. Null for every other kind. */
  giftCardDenominationsCents: jsonb("gift_card_denominations_cents").$type<number[] | null>(),
  eventId:        uuid("event_id"),
  relatedLinks:   jsonb("related_links").$type<RelatedLink[]>().notNull().default([]),
  /* Order bump (Stack-100 #3 #13, migration 0206): the ONE add-on product
     attached to this product + the seller-set % off its price (0 = list). */
  bumpProductId:  uuid("bump_product_id"),
  bumpPercentOff: integer("bump_percent_off").notNull().default(0),
  isActive:       boolean("is_active").notNull().default(true),
  /* Creator Product Affiliates (#16, migration 0205): the creator turns
     affiliates on per product and sets the commission themselves. The
     commission is a % of the SELLER's net (bps, 1..10000), never of the
     platform fee and never added to the buyer's price. Null = not set;
     checkout attribution reads these at sale time (schema/affiliates.ts). */
  affiliateEnabled:      boolean("affiliate_enabled").notNull().default(false),
  affiliateCommissionBps: integer("affiliate_commission_bps"),
  /* Co-seller revenue splits (Wave 4 #36, migration 0235): the sellers
     who share this product's net and their shares — a jsonb list of
     { userId, sharePct } summing to exactly 100, owner included (the
     publishing-splits sum-to-100 machine; schema/sale-splits.ts).
     Null = no co-sellers: the product sells exactly as before. */
  splits:         jsonb("splits").$type<import("./sale-splits").ProductSplit[] | null>(),
  /* Duo/Group Profiles (Stack-200 UPGRADE N20, provisional migration
     0292_group_profiles): non-null = this product is sold under a
     group's shared store (schema/group-profiles.ts). Its splits were
     stamped from the group's written split terms at creation, so the
     sale-splits rail divides it like any co-seller product. The
     storefront routes probe for this column and degrade to "no group
     store" until the migration lands. */
  groupProfileId: uuid("group_profile_id").references(() => groupProfilesTable.id, { onDelete: "set null" }),
  /* Product pre-orders (Stack 20 item 1, migration 0344): the seller
     marks a DIGITAL product (kind 'download'/'digital' only — the
     routes enforce it) as a pre-order with a release instant. Buyers
     are charged at order (the Oct 27, 2026 ruling) and the release
     job delivers at release_at. Null release = not a pre-order. */
  isPreorder:        boolean("is_preorder").notNull().default(false),
  preorderReleaseAt: timestamp("preorder_release_at", { withTimezone: true }),
  /* Made-to-order half (migration 0348): on a NON-digital product
     (kind 'merch') with is_preorder on, this flag makes the order a
     reserve-now / pay-at-design-proof-approval order — no charge at
     reserve, the buyer's proof approval fires the charge. */
  preorderProofRequired: boolean("preorder_proof_required").notNull().default(false),
  createdAt:      timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt:      timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("store_products_kind_check", sql`${t.kind} IN ('download','merch','digital','service','ticket','course','gift_card')`),
  /* >= 0 (migration 0190): $0 is a lead magnet — claimed by email via
     POST /api/storefront/claim, never run through Stripe checkout. */
  check("store_products_price_check", sql`${t.priceCents} >= 0`),
  check("store_products_bump_percent_off_range", sql`${t.bumpPercentOff} >= 0 AND ${t.bumpPercentOff} <= 90`),
  index("store_products_profile_idx").on(t.profileId),
  index("store_products_profile_active_idx").on(t.profileId, t.isActive),
]);

const insertStoreProductSchema = createInsertSchema(storeProductsTable).omit({
  id: true, createdAt: true, updatedAt: true,
});
export type StoreProduct = typeof storeProductsTable.$inferSelect;

export const storeOrdersTable = pgTable("store_orders", {
  id:                uuid("id").primaryKey().defaultRandom(),
  buyerUserId:       uuid("buyer_user_id"),
  profileId:         uuid("profile_id").notNull().references(() => creatorProfilesTable.id, { onDelete: "cascade" }),
  productId:         uuid("product_id").references(() => storeProductsTable.id, { onDelete: "set null" }),
  productTitle:      text("product_title").notNull().default(""),
  productKind:       text("product_kind").notNull().default("digital"),
  quantity:          integer("quantity").notNull().default(1),
  amountCents:       integer("amount_cents").notNull(),
  discountCode:      text("discount_code"),
  platformFeeCents:  integer("platform_fee_cents").notNull().default(0),
  creatorAmountCents: integer("creator_amount_cents").notNull().default(0),
  stripeSessionId:   text("stripe_session_id"),
  /* Order bump line (migration 0206): the purchased add-on rides THIS row;
     amount/fee/creator columns stay session totals. */
  bumpProductId:        uuid("bump_product_id"),
  bumpTitle:            text("bump_title"),
  bumpAmountCents:      integer("bump_amount_cents"),
  bumpPlatformFeeCents: integer("bump_platform_fee_cents"),
  bumpCreatorAmountCents: integer("bump_creator_amount_cents"),
  status:            text("status").notNull().default("completed"),
  fulfillmentNote:   text("fulfillment_note"),
  /* Post-purchase upsell (migration 0221): an accepted upsell is its
     OWN order row linked back to the parent order, pinned exactly-once
     by the unique Stripe PaymentIntent id. */
  parentOrderId:        uuid("parent_order_id"),
  stripePaymentIntentId: text("stripe_payment_intent_id").unique(),
  createdAt:         timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("store_orders_profile_idx").on(t.profileId),
  index("store_orders_buyer_idx").on(t.buyerUserId),
  index("store_orders_product_idx").on(t.productId),
  index("store_orders_created_idx").on(t.createdAt),
  uniqueIndex("store_orders_session_ux").on(t.stripeSessionId),
]);

/* Post-purchase upsell offers (migration 0221): ONE row per parent
   order, carrying the price/fee snapshot the buyer saw, the saved
   Stripe customer + payment method, and the decision. */
export const storeUpsellOffersTable = pgTable("store_upsell_offers", {
  id: uuid("id").primaryKey().defaultRandom(),
  parentOrderId: uuid("parent_order_id").notNull().unique(),
  buyerUserId: uuid("buyer_user_id").notNull(),
  profileId: uuid("profile_id").notNull(),
  productId: uuid("product_id").notNull(),
  upsellProductId: uuid("upsell_product_id").notNull(),
  upsellTitle: text("upsell_title").notNull(),
  upsellKind: text("upsell_kind").notNull(),
  listPriceCents: integer("list_price_cents").notNull(),
  percentOff: integer("percent_off").notNull().default(0),
  amountCents: integer("amount_cents").notNull(),
  platformFeeCents: integer("platform_fee_cents").notNull(),
  creatorAmountCents: integer("creator_amount_cents").notNull(),
  stripeCustomerId: text("stripe_customer_id"),
  stripePaymentMethodId: text("stripe_payment_method_id"),
  paymentMethodBrand: text("payment_method_brand"),
  paymentMethodLast4: text("payment_method_last4"),
  status: text("status").notNull().default("pending"),
  failureReason: text("failure_reason"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  upsellOrderId: uuid("upsell_order_id"),
  shownAt: timestamp("shown_at", { withTimezone: true }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("store_upsell_offers_status_range",
    sql`${t.status} IN ('pending', 'accepted', 'declined', 'failed')`),
]);

const insertStoreOrderSchema = createInsertSchema(storeOrdersTable).omit({ id: true, createdAt: true });

const discountCodesTable = pgTable("discount_codes", {
  id:         uuid("id").primaryKey().defaultRandom(),
  profileId:  uuid("profile_id").notNull().references(() => creatorProfilesTable.id, { onDelete: "cascade" }),
  code:       text("code").notNull(),
  percentOff: integer("percent_off").notNull(),
  /** -1 = unlimited uses. */
  maxUses:    integer("max_uses").notNull().default(-1),
  usedCount:  integer("used_count").notNull().default(0),
  expiresAt:  timestamp("expires_at", { withTimezone: true }),
  isActive:   boolean("is_active").notNull().default(true),
  createdAt:  timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("discount_codes_percent_check", sql`${t.percentOff} BETWEEN 1 AND 90`),
  uniqueIndex("discount_codes_profile_code_ux").on(t.profileId, t.code),
  index("discount_codes_profile_idx").on(t.profileId),
]);

const insertDiscountCodeSchema = createInsertSchema(discountCodesTable).omit({ id: true, createdAt: true, usedCount: true });

const storeDeliveryTokensTable = pgTable("store_delivery_tokens", {
  token:     text("token").primaryKey(),
  orderId:   uuid("order_id").notNull().references(() => storeOrdersTable.id, { onDelete: "cascade" }),
  fileUrl:   text("file_url").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedCount: integer("used_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("store_delivery_tokens_order_idx").on(t.orderId),
]);

