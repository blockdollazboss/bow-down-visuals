import { pgTable, uuid, text, integer, boolean, doublePrecision, timestamp, primaryKey, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * AI router durable store (migration 0343, Stack 20 item 11).
 *
 * The drizzle mirror of the two tables the migration creates; the
 * behavior lives in the api-server's lib/ai-router-db.ts, plugged
 * into the router's seams (lib/ai-router.ts:
 * setAiRouterBudgetStore() / setAiCostLedgerSink()) at boot.
 *
 * ai_router_budget_counters — one row per (UTC day, counter key).
 * dayKey is the router's UTC day (YYYY-MM-DD); counterKey is the
 * router's own key ("user:<identity>" for the per-user daily cap,
 * "tier:<tier-id>" for a tier's daily budget); count is the number
 * of answered requests recorded for the pair. The composite
 * primary key is what makes the store's increment a single atomic
 * upsert — a restart (or a second process) picks the counters up
 * exactly where the last process left them.
 *
 * ai_cost_ledger_entries — one append-only row per routed request,
 * carrying the router's AiCostLedgerEntry shape verbatim:
 * entryTimestamp is the router-stamped time of the request (from
 * the router's clock), userId is the member id or "anon", and
 * estimatedProviderCostUsd is a double-precision USD figure — $0
 * exactly on the free tiers, a token-count estimate on the paid
 * tier, flagged as such by costIsEstimate. vbCharged is the Visual
 * Bucs the calling route charged for the request (0 = free).
 * recordedAt is the row's own insert time.
 */

export const aiRouterBudgetCountersTable = pgTable("ai_router_budget_counters", {
  dayKey:     text("day_key").notNull(),
  counterKey: text("counter_key").notNull(),
  count:      integer("count").notNull().default(0),
  updatedAt:  timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  primaryKey({ columns: [t.dayKey, t.counterKey] }),
]);

export const aiCostLedgerEntriesTable = pgTable("ai_cost_ledger_entries", {
  id:                       uuid("id").primaryKey().defaultRandom(),
  entryTimestamp:           timestamp("entry_timestamp", { withTimezone: true }).notNull(),
  userId:                   text("user_id").notNull(),
  action:                   text("action").notNull(),
  tier:                     text("tier").notNull(),
  provider:                 text("provider").notNull(),
  model:                    text("model").notNull().default(""),
  estimatedProviderCostUsd: doublePrecision("estimated_provider_cost_usd").notNull().default(0),
  costIsEstimate:           boolean("cost_is_estimate").notNull().default(false),
  vbCharged:                integer("vb_charged").notNull().default(0),
  recordedAt:               timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("ai_cost_ledger_entries_timestamp_idx").on(t.entryTimestamp),
  index("ai_cost_ledger_entries_user_idx").on(t.userId, t.entryTimestamp),
  index("ai_cost_ledger_entries_action_idx").on(t.action, t.entryTimestamp),
]);

const insertAiRouterBudgetCounterSchema = createInsertSchema(aiRouterBudgetCountersTable);
export type InsertAiRouterBudgetCounter = z.infer<typeof insertAiRouterBudgetCounterSchema>;
export type AiRouterBudgetCounterRow = typeof aiRouterBudgetCountersTable.$inferSelect;

const insertAiCostLedgerEntrySchema = createInsertSchema(aiCostLedgerEntriesTable).omit({ id: true, recordedAt: true });
export type InsertAiCostLedgerEntry = z.infer<typeof insertAiCostLedgerEntrySchema>;
export type AiCostLedgerEntryRow = typeof aiCostLedgerEntriesTable.$inferSelect;
