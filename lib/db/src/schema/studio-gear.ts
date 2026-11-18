import { pgTable, uuid, text, integer, timestamp, jsonb, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/* Studio-gear orders (Branding Shop studio-gear line, owner ruling Oct 25
   2026; provisional migration 0245-studio-gear.sql).
   Made-to-order model: no inventory, a partner makes each piece and ships
   direct. Creator-custom pieces are proof-gated — production starts only
   after the creator approves the design proof (proof_status = 'approved');
   all-house orders carry proof_status = 'not_required'.
   PAYMENT MODE (W2-35): test_mode is stamped per row from the ONE
   server-side source (the Stripe key mode — studioGearTestMode() in the
   API's lib/studio-gear.ts). With a key configured, checkout creates a
   real embedded session (its id lands in stripe_session_id) and the row
   is marked paid only by verify/webhook truth; with no key, the
   simulated test completion stamps a test_ session id instead. No
   schema change was needed for the real rail — both columns already
   existed. */
const studioGearOrdersTable = pgTable("studio_gear_orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull(),
  /* [{ product, variant, option, qty, unitPriceCents, customText?,
        specNotes?, artworkUrl? }] — prices snapshotted server-side from
        the ruled catalog at order time; client totals are never trusted. */
  items: jsonb("items").notNull(),
  totalCents: integer("total_cents").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  state: text("state").notNull(),
  zip: text("zip").notNull(),
  status: text("status").notNull().default("received"),
  proofStatus: text("proof_status").notNull().default("not_required"),
  /* The design proof the creator reviews (set when a proof is sent). */
  proofUrl: text("proof_url"),
  proofNote: text("proof_note"),
  paid: boolean("paid").notNull().default(false),
  testMode: boolean("test_mode").notNull().default(true),
  stripeSessionId: text("stripe_session_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

const insertStudioGearOrderSchema = createInsertSchema(studioGearOrdersTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const STUDIO_GEAR_ORDER_STATUSES = [
  "received",
  "proof_pending",
  "proof_sent",
  "in_production",
  "shipped",
  "delivered",
  "canceled",
] as const;
export type StudioGearOrderStatus = (typeof STUDIO_GEAR_ORDER_STATUSES)[number];

export const STUDIO_GEAR_PROOF_STATUSES = [
  "not_required",
  "pending",
  "sent",
  "approved",
  "revision_requested",
] as const;
export type StudioGearProofStatus = (typeof STUDIO_GEAR_PROOF_STATUSES)[number];
