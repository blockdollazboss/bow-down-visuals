import { pgTable, text, integer, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * Lead-magnet usage counters (migration 0351, Final Stack item 12).
 *
 * The drizzle mirror of lead_magnet_usage; the behavior lives in the
 * api-server (lib/lead-magnet.ts for the cap + analyzers,
 * lib/lead-magnet-db.ts for this table's store, plugged into the
 * lead-magnet seam at boot from src/index.ts).
 *
 * One row per (UTC day, visitor key): dayKey is the UTC day
 * (YYYY-MM-DD), visitorKey is "visitor:<sha256 hex prefix>" of the
 * request IP (raw IPs are never stored), and count is how many free
 * lead-magnet checks that visitor has used that day — one shared
 * pool across the free hook check and the free title check. The
 * composite primary key is what makes the store's increment a
 * single atomic upsert, so the hard daily cap (3) survives restarts
 * and holds across processes.
 */
export const leadMagnetUsageTable = pgTable("lead_magnet_usage", {
  dayKey:     text("day_key").notNull(),
  visitorKey: text("visitor_key").notNull(),
  count:      integer("count").notNull().default(0),
  updatedAt:  timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  primaryKey({ columns: [t.dayKey, t.visitorKey] }),
]);

const insertLeadMagnetUsageSchema = createInsertSchema(leadMagnetUsageTable);
export type InsertLeadMagnetUsage = z.infer<typeof insertLeadMagnetUsageSchema>;
export type LeadMagnetUsageRow = typeof leadMagnetUsageTable.$inferSelect;
