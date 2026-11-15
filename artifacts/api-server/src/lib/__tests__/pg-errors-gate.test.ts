/**
 * pg-errors-gate.test.ts — the launch gate for the missing-schema →
 * empty-success fallback family (lib/pg-errors.ts).
 *
 * Both postures are pinned:
 *  - DISARMED (default, SCHEMA_FALLBACK_STRICT unset): a matching
 *    missing-schema error may take its site's silent fallback —
 *    exactly the behavior staging has always had — and nothing logs.
 *  - ARMED (SCHEMA_FALLBACK_STRICT=1, set once the launch migration
 *    run is verified applied): the same error is REFUSED the fallback
 *    and logged at error level with its site label, so the caller's
 *    ordinary error path (throw / logged 500) runs instead.
 * Non-matching errors are refused in both postures and never log.
 *
 * Errors are built in the production drizzle-wrapped shape (the D6
 * lesson — see pg-errors.test.ts): the pg code rides on .cause.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import {
  isUndefinedTable,
  isMissingSchemaError,
  schemaFallbackStrict,
  schemaFallbackAllowed,
} from "../pg-errors";
import { logger } from "../logger";

function pgError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function wrappedMissingTable(): DrizzleQueryError {
  return new DrizzleQueryError(
    "select * from \"wishlists\"",
    "[]",
    pgError("42P01", 'relation "wishlists" does not exist'),
  );
}

function wrappedMissingColumn(): DrizzleQueryError {
  return new DrizzleQueryError(
    "select \"hub_project_id\" from \"projects\"",
    "[]",
    pgError("42703", 'column "hub_project_id" does not exist'),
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

describe("schemaFallbackStrict — the posture switch", () => {
  it("is disarmed by default (env unset, empty, or any other value)", () => {
    expect(schemaFallbackStrict()).toBe(false);
    process.env[ENV_KEY] = "";
    expect(schemaFallbackStrict()).toBe(false);
    process.env[ENV_KEY] = "0";
    expect(schemaFallbackStrict()).toBe(false);
    process.env[ENV_KEY] = "yes";
    expect(schemaFallbackStrict()).toBe(false);
  });

  it("arms on exactly \"1\" or \"true\"", () => {
    process.env[ENV_KEY] = "1";
    expect(schemaFallbackStrict()).toBe(true);
    process.env[ENV_KEY] = "true";
    expect(schemaFallbackStrict()).toBe(true);
  });
});

describe("schemaFallbackAllowed — DISARMED posture (staging's behavior)", () => {
  it("allows a wrapped missing-table fallback and logs nothing", () => {
    const err = wrappedMissingTable();
    expect(schemaFallbackAllowed(isUndefinedTable(err), err, "wishlists:list")).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("allows a wrapped missing-column fallback via the missing-schema predicate", () => {
    const err = wrappedMissingColumn();
    expect(schemaFallbackAllowed(isMissingSchemaError(err), err, "storefront:drops")).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("refuses a non-matching error (a real failure was never a fallback)", () => {
    const err = pgError("23505", 'duplicate key value violates unique constraint "x"');
    expect(schemaFallbackAllowed(isUndefinedTable(err), err, "wishlists:list")).toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe("schemaFallbackAllowed — ARMED posture (launch)", () => {
  beforeEach(() => {
    process.env[ENV_KEY] = "1";
  });

  it("refuses the missing-table fallback and logs it loudly with the site label", () => {
    const err = wrappedMissingTable();
    expect(schemaFallbackAllowed(isUndefinedTable(err), err, "wishlists:list")).toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [fields, message] = errorSpy.mock.calls[0]! as unknown as [
      { site: string },
      string,
    ];
    expect(fields.site).toBe("wishlists:list");
    expect(message).toMatch(/launch gate ARMED/);
  });

  it("refuses the missing-column fallback too", () => {
    const err = wrappedMissingColumn();
    expect(schemaFallbackAllowed(isMissingSchemaError(err), err, "storefront:drops")).toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("still refuses non-matching errors — silently (they were never fallbacks)", () => {
    const err = pgError("XX000", "internal error");
    expect(schemaFallbackAllowed(isMissingSchemaError(err), err, "wishlists:list")).toBe(false);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
