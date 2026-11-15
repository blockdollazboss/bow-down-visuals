import { logger } from "./logger";

/* Postgres error-shape helpers.
 *
 * @workspace/db runs on drizzle-orm/node-postgres, which wraps EVERY
 * driver error in a DrizzleQueryError: the pg error (with its .code,
 * e.g. "23505") rides on .cause, the wrapper itself has NO .code, and
 * its message is just "Failed query: …". Any check that reads a
 * top-level err.code — or regexes the top-level message — therefore
 * NEVER fires on a drizzle path in production (the D6 lesson). These
 * helpers walk the cause chain (≤5 levels) to the real pg error.
 *
 * Supabase PostgREST errors are NOT wrapped: their .code is top-level
 * and checks against them are correct without this helper.
 *
 * RECONCILED at Stack-21 integration: this module is the single
 * implementation — lib/payment-record.ts (which grew its own walker in
 * the D6 fix) and lib/payment-reversals.ts (which had a one-level
 * checker) both delegate here now. */

export function pgErrorCode(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur != null; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && code !== "") return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Postgres unique-violation (23505), wherever it hides in the chain. */
export function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === "23505";
}

/** Postgres undefined-table (42P01), wherever it hides in the chain. */
export function isUndefinedTable(err: unknown): boolean {
  return pgErrorCode(err) === "42P01";
}

/** Postgres undefined-column (42703), wherever it hides in the chain —
 *  the signal a held migration has not landed yet (graceful-degradation
 *  paths key off this, never off message text). */
export function isUndefinedColumn(err: unknown): boolean {
  return pgErrorCode(err) === "42703";
}

/** Missing schema (undefined table OR undefined column), wherever it
 *  hides. pg-code first; the message fallback covers drivers that
 *  report the same condition without a SQLSTATE (pg-mem, the house
 *  test engine, phrases it as: relation "x" does not exist / column
 *  "x" does not exist). Used by read endpoints that must answer an
 *  honest not-ready state instead of a 500 when a held/baseline
 *  migration has not landed on this database. */
export function isMissingSchemaError(err: unknown): boolean {
  if (isUndefinedTable(err) || isUndefinedColumn(err)) return true;
  return /(relation|column) "[^"]+" does not exist/i.test(pgErrorText(err));
}

/* ── The launch gate for the missing-schema → empty-success family ────
 *
 * All over the API, read endpoints answer a missing table/column with a
 * successful EMPTY result ("you have nothing here") instead of an
 * error. That was a deliberate safety net while migrations were still
 * landing: a held migration must not 500 a surface that can honestly
 * read as empty. The net has a dark side after launch — a dropped or
 * broken table would present as honest-looking emptiness on money and
 * content surfaces alike, with no alarm.
 *
 * This is the ONE posture switch for the whole family. Every fallback
 * site routes its predicate through schemaFallbackAllowed():
 *
 *   DISARMED (default — staging and today): the fallback is allowed,
 *   byte-for-byte the behavior the site has always had. The switch
 *   ships disarmed; nothing about staging changes.
 *
 *   ARMED (SCHEMA_FALLBACK_STRICT=1 — set once the launch migration
 *   run is verified applied): a missing-schema error is logged at
 *   error level with its site label and the fallback is REFUSED, so
 *   the caller's ordinary error path runs (throw / logged 500). Real
 *   breakage can no longer dress up as an empty account.
 *
 * The env is read at call time so the posture can be flipped by a
 * restart-time env change alone — and so tests can pin both postures. */
export function schemaFallbackStrict(): boolean {
  const v = process.env["SCHEMA_FALLBACK_STRICT"];
  return v === "1" || v === "true";
}

/** Gate one missing-schema fallback site. `matched` is the site's own
 *  predicate result (isUndefinedTable / isMissingSchemaError / a local
 *  pre-migration seam) — the gate never widens or narrows what a site
 *  considers missing schema; it only decides whether the site may act
 *  on it silently. Returns false for non-matching errors in both
 *  postures, true for matching errors while disarmed, and false (after
 *  an error-level log) for matching errors while armed. */
export function schemaFallbackAllowed(matched: boolean, err: unknown, site: string): boolean {
  if (!matched) return false;
  if (!schemaFallbackStrict()) return true;
  logger.error(
    { err, site },
    "[schema-fallback] launch gate ARMED: missing-schema error surfaced instead of an empty success",
  );
  return false;
}

/* Every message along the cause chain, outermost first. For checks
 * written against the raw pg message ("duplicate key value violates
 * unique constraint …", "relation \"x\" does not exist") — on a
 * drizzle path that text survives only on the wrapped error's cause. */
export function pgErrorText(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur != null; depth++) {
    const msg = (cur as { message?: unknown }).message;
    if (typeof msg === "string" && msg !== "") parts.push(msg);
    cur = (cur as { cause?: unknown }).cause;
  }
  return parts.join(" ");
}
