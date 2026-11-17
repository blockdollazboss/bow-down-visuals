import { and, eq, sql } from "drizzle-orm";
import { db, leadMagnetUsageTable } from "@workspace/db";
import { logger } from "./logger";
import { isMissingSchemaError } from "./pg-errors";
import {
  InMemoryLeadMagnetUsageStore,
  setLeadMagnetUsageStore,
  type LeadMagnetUsageStore,
} from "./lead-magnet";

/**
 * The durable lead-magnet usage store (migration 0351, Final Stack
 * item 12) — lib/lead-magnet.ts's cap, made restart-proof.
 *
 * lead_magnet_usage holds one row per (UTC day, visitor key) with
 * the visitor's free-check count for the day, so the 3-a-day hard
 * cap on the public hook/title checks survives deploys and holds
 * across processes (a restart must never hand a visitor a fresh
 * free pool — the cap is measured CAC, not a giveaway).
 *
 * installDbLeadMagnetStore() plugs this into the lead-magnet seam
 * at boot (src/index.ts, beside the AI-router store install);
 * before that call — and in tests that never make it — the module
 * runs on its in-memory default.
 *
 * Writes go ONLY through drizzle / DATABASE_URL (the 0342/0343
 * precedent) — there is no Supabase admin path for this table, so
 * no Supabase port is owed.
 *
 * FAIL-CLOSED TO THE MIRROR (deliberately unlike the AI router's
 * fail-open budgets): this store layers the database over an
 * in-process mirror and always answers with the HIGHER of the two
 * counts. If the table is not there yet (migration lagging) or the
 * database is unreachable, the mirror still enforces the cap for
 * the life of the process; the free tier degrades to per-process
 * counting, never to unlimited. The mirror is also what makes the
 * store correct in the window before the boot install runs.
 *
 * The db handle and table are factory parameters (defaulting to the
 * real ones) so tests can drive the store against a pg-mem database
 * running the shipped migration, per the ai-router-db precedent.
 */
export function createDbLeadMagnetUsageStore(
  dbHandle: typeof db = db,
  table: typeof leadMagnetUsageTable = leadMagnetUsageTable,
): LeadMagnetUsageStore {
  const mirror = new InMemoryLeadMagnetUsageStore();

  async function dbGetCount(dayKey: string, visitorKey: string): Promise<number | null> {
    try {
      const [row] = await dbHandle
        .select({ count: table.count })
        .from(table)
        .where(and(eq(table.dayKey, dayKey), eq(table.visitorKey, visitorKey)))
        .limit(1);
      return row?.count ?? 0;
    } catch (err) {
      if (!isMissingSchemaError(err)) {
        logger.warn(
          { err, dayKey, visitorKey },
          "[lead-magnet] durable usage read failed — mirror count governs (fail-closed)",
        );
      }
      return null;
    }
  }

  async function dbIncrement(dayKey: string, visitorKey: string): Promise<number | null> {
    try {
      const [row] = await dbHandle
        .insert(table)
        .values({ dayKey, visitorKey, count: 1, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: [table.dayKey, table.visitorKey],
          set: { count: sql`${table.count} + 1`, updatedAt: new Date() },
        })
        .returning({ count: table.count });
      return row?.count ?? null;
    } catch (err) {
      if (!isMissingSchemaError(err)) {
        logger.warn(
          { err, dayKey, visitorKey },
          "[lead-magnet] durable usage increment failed — mirror count governs (fail-closed)",
        );
      }
      return null;
    }
  }

  return {
    async getCount(dayKey: string, visitorKey: string): Promise<number> {
      const [dbCount, mirrorCount] = await Promise.all([
        dbGetCount(dayKey, visitorKey),
        mirror.getCount(dayKey, visitorKey),
      ]);
      return Math.max(dbCount ?? 0, mirrorCount);
    },

    async increment(dayKey: string, visitorKey: string): Promise<number> {
      const mirrorCount = await mirror.increment(dayKey, visitorKey);
      const dbCount = await dbIncrement(dayKey, visitorKey);
      return Math.max(dbCount ?? 0, mirrorCount);
    },
  };
}

/**
 * Boot wiring: swap the lead-magnet's in-memory usage store for the
 * durable one. Synchronous and side-effect-free until the first
 * free check — the implementation is lazy per call.
 */
export function installDbLeadMagnetStore(): void {
  setLeadMagnetUsageStore(createDbLeadMagnetUsageStore());
}
