/**
 * sale-splits-gate.test.ts — stack50 wave 3 D-12.
 *
 * isMissingSaleSplitsStorage used to return its raw boolean, bypassing
 * the launch gate every sibling predicate routes through
 * (lib/loop-exchange.ts's isMissingLoopExchangeStorage). The settle
 * path therefore degraded to silently unsplit sales forever, even
 * after SCHEMA_FALLBACK_STRICT is armed at launch. Both postures are
 * pinned here:
 *  - DISARMED (default): the detector behaves exactly as before.
 *  - ARMED: a missing-storage error is REFUSED the silent fallback,
 *    so the caller's ordinary error path surfaces the breakage.
 * Non-matching errors are refused in both postures.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { isMissingSaleSplitsStorage } from "../sale-splits";
import { logger } from "../logger";

function pgError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function wrappedMissingTable(): DrizzleQueryError {
  return new DrizzleQueryError(
    "select splits from \"store_products\"",
    "[]",
    pgError("42P01", 'relation "store_products" does not exist'),
  );
}

/** pg-mem shape: no code anywhere, only the message names the table. */
function messageOnlyMissing(): Error {
  return new Error('relation "sale_split_entries" does not exist');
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

describe("isMissingSaleSplitsStorage — launch gate postures", () => {
  it("DISARMED: missing storage is detected, exactly as before", () => {
    expect(isMissingSaleSplitsStorage(wrappedMissingTable())).toBe(true);
    expect(isMissingSaleSplitsStorage(messageOnlyMissing())).toBe(true);
  });

  it("ARMED: the same errors are refused the silent fallback", () => {
    process.env[ENV_KEY] = "1";
    expect(isMissingSaleSplitsStorage(wrappedMissingTable())).toBe(false);
    expect(isMissingSaleSplitsStorage(messageOnlyMissing())).toBe(false);
  });

  it("non-matching errors are refused in both postures", () => {
    const other = new Error("connection terminated unexpectedly");
    expect(isMissingSaleSplitsStorage(other)).toBe(false);
    process.env[ENV_KEY] = "1";
    expect(isMissingSaleSplitsStorage(other)).toBe(false);
  });
});
