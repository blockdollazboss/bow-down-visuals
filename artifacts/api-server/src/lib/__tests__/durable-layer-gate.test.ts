/**
 * durable-layer-gate.test.ts — stack50 wave 4 D4-02.
 *
 * The three durable stores behind the paid generation rails —
 * generation-stored-results (0333), avatar-presenter-jobs (0334)
 * and generation-jobs (0335) — used to consult isMissingSchemaError
 * directly, bypassing the SCHEMA_FALLBACK_STRICT launch gate every
 * sibling predicate routes through (lib/pg-errors). A missing table
 * in this layer therefore degraded silently to in-process memory
 * forever, even after the gate was armed at launch: a restart would
 * lose stored results and in-flight jobs while every other surface
 * surfaced the breakage. Each store now exports a gated predicate
 * (the sale-splits-gate pattern) and every fallback site routes
 * through it. Both postures are pinned here for all three stores:
 *  - DISARMED (default): the detectors behave exactly as before.
 *  - ARMED: a missing-schema error is REFUSED the silent fallback
 *    (the predicate returns false and the gate logs at error level),
 *    so the call site's own log line fires instead of silence.
 * Non-matching errors are refused in both postures.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { isMissingStoredResultsStorage } from "../generation-stored-results";
import { isMissingGenerationJobsStorage } from "../generation-jobs";
import { isMissingAvatarPresenterJobsStorage } from "../avatar-presenter-jobs";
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

function wrappedMissingColumn(table: string): DrizzleQueryError {
  return new DrizzleQueryError(
    `select * from "${table}"`,
    "[]",
    pgError("42703", `column "payload" of relation "${table}" does not exist`),
  );
}

/** pg-mem shape: no code anywhere, only the message names the table. */
function messageOnlyMissing(table: string): Error {
  return new Error(`relation "${table}" does not exist`);
}

const PREDICATES = [
  {
    name: "generation-stored-results",
    table: "generation_stored_results",
    fn: isMissingStoredResultsStorage,
  },
  {
    name: "generation-jobs",
    table: "generation_jobs",
    fn: isMissingGenerationJobsStorage,
  },
  {
    name: "avatar-presenter-jobs",
    table: "avatar_presenter_jobs",
    fn: isMissingAvatarPresenterJobsStorage,
  },
] as const;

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

describe.each(PREDICATES)("$name — launch gate postures", ({ table, fn }) => {
  it("DISARMED: missing storage is detected, exactly as before", () => {
    expect(fn(wrappedMissingTable(table))).toBe(true);
    expect(fn(wrappedMissingColumn(table))).toBe(true);
    expect(fn(messageOnlyMissing(table))).toBe(true);
    /* The gate stays silent while disarmed — the fallback is the
       behavior the site has always had. */
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("ARMED: the same errors are refused the silent fallback, logged at error level", () => {
    process.env[ENV_KEY] = "1";
    expect(fn(wrappedMissingTable(table))).toBe(false);
    expect(fn(wrappedMissingColumn(table))).toBe(false);
    expect(fn(messageOnlyMissing(table))).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("ARMED via 'true': refused as well (the gate accepts both spellings)", () => {
    process.env[ENV_KEY] = "true";
    expect(fn(wrappedMissingTable(table))).toBe(false);
  });

  it("a per-site label is accepted and carries through in both postures", () => {
    expect(fn(wrappedMissingTable(table), "generation-jobs:load")).toBe(true);
    process.env[ENV_KEY] = "1";
    expect(fn(wrappedMissingTable(table), "generation-jobs:load")).toBe(false);
  });

  it("non-matching errors are refused in both postures", () => {
    const other = new Error("connection terminated unexpectedly");
    expect(fn(other)).toBe(false);
    process.env[ENV_KEY] = "1";
    expect(fn(other)).toBe(false);
  });
});
