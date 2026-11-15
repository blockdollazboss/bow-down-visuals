/**
 * schema-fallback-family-2.test.ts — launch-gate posture pins for the
 * family sites converted in the s50-hardening2 finisher pass (the core
 * gate itself is pinned in pg-errors-gate.test.ts; the first site wave
 * is pinned end-to-end in loop-exchange-launch-gate.test.ts).
 *
 * Sites pinned here:
 *  - lib/stock-alerts read helpers (is-waiting / waiting counts):
 *    DISARMED → the pre-migration empty answer (false / 0 / empty Map),
 *    exactly as staging has always behaved. ARMED → the missing-table
 *    error is thrown so the caller's ordinary error path runs.
 *  - lib/product-drop-notify due-drop scan (a sweep log guard, the
 *    wishlists price-drop sweep pattern): the sweep itself never
 *    throws in either posture — DISARMED the missing table stays
 *    silent; ARMED the failure goes on the record (the gate logs at
 *    error level with the site label, and the sweep's own error log
 *    fires too).
 *
 * Errors are built in the production drizzle-wrapped shape: the pg
 * code rides on .cause.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import {
  countWaitingStockAlerts,
  countWaitingStockAlertsForProducts,
  isWaitingOnStockAlert,
  type StockAlertStore,
} from "../stock-alerts";
import {
  sweepDueProductDrops,
  type ProductDropNotifyStore,
} from "../product-drop-notify";
import { logger } from "../logger";

function pgError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function wrappedMissingTable(table: string): DrizzleQueryError {
  return new DrizzleQueryError(
    `select * from "${table}"`,
    "[]",
    pgError("42P01", `relation "${table}" does not exist`),
  );
}

const ENV_KEY = "SCHEMA_FALLBACK_STRICT";
let savedEnv: string | undefined;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  savedEnv = process.env[ENV_KEY];
  delete process.env[ENV_KEY];
  errorSpy = vi.spyOn(logger, "error").mockImplementation(() => logger);
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = savedEnv;
  errorSpy.mockRestore();
});

const PRODUCT_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "00000000-0000-4000-8000-000000000002";

function missingStockAlertsStore(): StockAlertStore {
  const boom = () => {
    throw wrappedMissingTable("stock_alerts");
  };
  return {
    getSubscriptionStatus: boom,
    countWaiting: boom,
    countWaitingForProducts: boom,
  } as unknown as StockAlertStore;
}

describe("stock-alerts reads — DISARMED posture (staging's behavior)", () => {
  it("is-waiting reads false on a missing table, silently", async () => {
    await expect(
      isWaitingOnStockAlert({ userId: USER_ID, productId: PRODUCT_ID }, { store: missingStockAlertsStore() }),
    ).resolves.toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("waiting counts read 0 / empty on a missing table, silently", async () => {
    await expect(countWaitingStockAlerts(PRODUCT_ID, { store: missingStockAlertsStore() })).resolves.toBe(0);
    const batch = await countWaitingStockAlertsForProducts([PRODUCT_ID], { store: missingStockAlertsStore() });
    expect(batch.size).toBe(0);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe("stock-alerts reads — ARMED posture (launch)", () => {
  beforeEach(() => {
    process.env[ENV_KEY] = "1";
  });

  it("is-waiting throws the missing-table error instead of answering false", async () => {
    await expect(
      isWaitingOnStockAlert({ userId: USER_ID, productId: PRODUCT_ID }, { store: missingStockAlertsStore() }),
    ).rejects.toThrow(/stock_alerts/);
    expect(errorSpy).toHaveBeenCalled();
    const sites = errorSpy.mock.calls.map(
      (c) => (c[0] as { site?: string } | undefined)?.site,
    );
    expect(sites).toContain("stock-alerts:is-waiting");
  });

  it("waiting counts throw instead of answering 0 / empty", async () => {
    await expect(countWaitingStockAlerts(PRODUCT_ID, { store: missingStockAlertsStore() })).rejects.toThrow(
      /stock_alerts/,
    );
    await expect(
      countWaitingStockAlertsForProducts([PRODUCT_ID], { store: missingStockAlertsStore() }),
    ).rejects.toThrow(/stock_alerts/);
  });
});

describe("product-drop-notify due scan — sweep posture", () => {
  function missingDropsStore(): ProductDropNotifyStore {
    return {
      listDueDrops: async () => {
        throw wrappedMissingTable("product_drops");
      },
    } as unknown as ProductDropNotifyStore;
  }

  it("DISARMED: a missing drops table ends the pass silently with zero totals", async () => {
    const totals = await sweepDueProductDrops({ store: missingDropsStore() });
    expect(totals).toEqual({ drops: 0, captures: 0, sent: 0, failed: 0, skipped: 0 });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("ARMED: the pass still completes, but the failure is on the record with its site label", async () => {
    process.env[ENV_KEY] = "1";
    const totals = await sweepDueProductDrops({ store: missingDropsStore() });
    expect(totals.drops).toBe(0);
    const sites = errorSpy.mock.calls.map(
      (c) => (c[0] as { site?: string } | undefined)?.site,
    );
    expect(sites).toContain("product-drop-notify:due-scan");
  });
});
