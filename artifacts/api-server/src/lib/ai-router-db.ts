import { and, eq, sql } from "drizzle-orm";
import {
  db,
  aiRouterBudgetCountersTable,
  aiCostLedgerEntriesTable,
} from "@workspace/db";
import { logger } from "./logger";
import { isMissingSchemaError } from "./pg-errors";
import {
  setAiCostLedgerSink,
  setAiRouterBudgetStore,
  type AiCostLedgerEntry,
  type AiCostLedgerSink,
  type AiRouterBudgetStore,
} from "./ai-router";

/**
 * The durable AI-router store + cost-ledger sink (migration 0343,
 * Stack 20 item 11) — the trailing step lib/ai-router.ts was built
 * for (its named follow-on #1).
 *
 * ai_router_budget_counters holds the router's per-day counters
 * (one row per UTC day + counter key), so the per-user daily cap
 * and the per-tier daily budgets survive a restart instead of
 * re-opening mid-day after every deploy. ai_cost_ledger_entries
 * holds one append-only row per routed request, so the cost
 * history outlives the process instead of evaporating with the
 * default sink's 500-entry ring buffer.
 *
 * installDbAiRouterStore() plugs both implementations into the
 * router's seams at boot (src/index.ts); before that call — and in
 * tests that never make it — the router runs on its in-memory
 * defaults, exactly as the router lane shipped it. Reads and
 * writes go through the seams only; no route knows this file
 * exists.
 *
 * Writes go ONLY through drizzle / DATABASE_URL (the Game-Bucs
 * precedent, migration 0342) — there is no Supabase admin path for
 * these tables, so no Supabase port is owed.
 *
 * FAIL-OPEN, like the seams themselves (the router also swallows
 * store/sink errors on its side — this layer logs them so a broken
 * store is visible, never silent): if the tables are not there yet
 * (migration 0343 not applied on this database) a counter read
 * resolves to zero usage, an increment resolves to the count a
 * lone in-process caller would see (1 — the router ignores the
 * return value; the read path is what gates budgets), and a ledger
 * write no-ops, so a lagging database degrades to the in-memory
 * behavior — budgets may re-open after a restart, but a reply is
 * never broken or blocked by bookkeeping.
 */
export function createDbAiRouterBudgetStore(
  dbHandle: typeof db = db,
): AiRouterBudgetStore {
  return {
    async getCount(dayKey: string, counterKey: string): Promise<number> {
      try {
        const [row] = await dbHandle
          .select({ count: aiRouterBudgetCountersTable.count })
          .from(aiRouterBudgetCountersTable)
          .where(
            and(
              eq(aiRouterBudgetCountersTable.dayKey, dayKey),
              eq(aiRouterBudgetCountersTable.counterKey, counterKey),
            ),
          )
          .limit(1);
        return row?.count ?? 0;
      } catch (err) {
        if (!isMissingSchemaError(err)) {
          logger.warn(
            { err, dayKey, counterKey },
            "[ai-router] durable budget read failed — treating as zero usage (fail-open)",
          );
        }
        return 0;
      }
    },

    async increment(dayKey: string, counterKey: string): Promise<number> {
      try {
        const [row] = await dbHandle
          .insert(aiRouterBudgetCountersTable)
          .values({ dayKey, counterKey, count: 1, updatedAt: new Date() })
          .onConflictDoUpdate({
            target: [
              aiRouterBudgetCountersTable.dayKey,
              aiRouterBudgetCountersTable.counterKey,
            ],
            set: {
              count: sql`${aiRouterBudgetCountersTable.count} + 1`,
              updatedAt: new Date(),
            },
          })
          .returning({ count: aiRouterBudgetCountersTable.count });
        return row?.count ?? 1;
      } catch (err) {
        if (!isMissingSchemaError(err)) {
          logger.warn(
            { err, dayKey, counterKey },
            "[ai-router] durable budget increment failed — count not persisted (fail-open)",
          );
        }
        return 1;
      }
    },
  };
}

export function createDbAiCostLedgerSink(
  dbHandle: typeof db = db,
): AiCostLedgerSink {
  return {
    async record(entry: AiCostLedgerEntry): Promise<void> {
      try {
        await dbHandle.insert(aiCostLedgerEntriesTable).values({
          entryTimestamp: new Date(entry.timestamp),
          userId: entry.userId,
          action: entry.action,
          tier: entry.tier,
          provider: entry.provider,
          model: entry.model,
          estimatedProviderCostUsd: entry.estimatedProviderCostUsd,
          costIsEstimate: entry.costIsEstimate,
          vbCharged: entry.vbCharged,
        });
      } catch (err) {
        if (!isMissingSchemaError(err)) {
          logger.warn(
            { err, action: entry.action, tier: entry.tier },
            "[ai-router] durable cost-ledger write failed — entry not persisted (fail-open)",
          );
        }
      }
    },
  };
}

/**
 * Boot wiring: swap the router's in-memory budget store and
 * ring-buffer ledger sink for the durable ones. Synchronous and
 * side-effect-free until the first routed request — both
 * implementations are lazy per call.
 */
export function installDbAiRouterStore(): void {
  setAiRouterBudgetStore(createDbAiRouterBudgetStore());
  setAiCostLedgerSink(createDbAiCostLedgerSink());
}
