import { pgTable, uuid, text, integer, timestamp, check, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/* ── Product pre-orders (Stack 20 item 1, migration 0344) ──────────────
   One row per PAID pre-order line across both product rails:
     - 'storefront' → store_products / store_orders (order_ref = the
       store_orders id)
     - 'shop'       → shop_products / shop_events (order_ref = the
       shop_events sale id)
   Written exactly once by each rail's paid settle/flip (the UNIQUE
   (rail, order_ref, product_id) guard), charged at order per the
   Oct 27, 2026 ruling, and delivered by the release job riding the
   existing job-poller (lib/preorders.ts) at release_at. Cancelling
   before release refunds in full through the rail's Stripe refund
   path and flips the row to 'cancelled'. */

export const PREORDER_RAILS = ["storefront", "shop"] as const;
export type PreorderRail = (typeof PREORDER_RAILS)[number];

export const PREORDER_STATUSES = ["awaiting_release", "delivered", "cancelled"] as const;
export type PreorderStatus = (typeof PREORDER_STATUSES)[number];

export const productPreordersTable = pgTable("product_preorders", {
  id:              uuid("id").primaryKey().defaultRandom(),
  rail:            text("rail").notNull().$type<PreorderRail>(),
  productId:       uuid("product_id").notNull(),
  productTitle:    text("product_title").notNull().default(""),
  /** The rail's durable sale key (see header). */
  orderRef:        text("order_ref").notNull(),
  /** The buyer-visible order id (checkout group / order id). */
  orderId:         text("order_id").notNull().default(""),
  shopId:          uuid("shop_id"),
  buyerUserId:     uuid("buyer_user_id"),
  buyerEmail:      text("buyer_email"),
  sellerUserId:    uuid("seller_user_id"),
  amountCents:     integer("amount_cents").notNull().default(0),
  stripeSessionId: text("stripe_session_id"),
  releaseAt:       timestamp("release_at", { withTimezone: true }).notNull(),
  status:          text("status").notNull().default("awaiting_release").$type<PreorderStatus>(),
  deliveredAt:     timestamp("delivered_at", { withTimezone: true }),
  cancelledAt:     timestamp("cancelled_at", { withTimezone: true }),
  createdAt:       timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt:       timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("product_preorders_rail_check", sql`${t.rail} IN ('storefront', 'shop')`),
  check("product_preorders_status_check", sql`${t.status} IN ('awaiting_release', 'delivered', 'cancelled')`),
  uniqueIndex("product_preorders_rail_order_product_ux").on(t.rail, t.orderRef, t.productId),
  index("product_preorders_due_idx").on(t.status, t.releaseAt),
  index("product_preorders_buyer_idx").on(t.buyerUserId, t.createdAt),
]);

export type ProductPreorder = typeof productPreordersTable.$inferSelect;
