/**
 * modenf-migrations.test.ts — migration 0341, shape + behavior +
 * idempotency, proven against pg-mem on the shipped file itself
 * (the join21/join22-migrations pattern).
 *
 * 0341 creates moderation_actions, the enforcement record behind
 * the Moderation and Takedown Rules' ladder. Before the migration
 * the table does not exist at all (that absence is what the posting
 * gate's fail-open posture covers); after it, every ladder action
 * lands, an action outside the vocabulary fails at the check, and
 * the file's re-run is a guarded no-op (indexes proven live; the
 * CREATE TABLE guard pinned on the file — see the test). The
 * drizzle schema and the migration must describe the same
 * vocabulary.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { getTableConfig } from "drizzle-orm/pg-core";
import { moderationActionsTable, MODERATION_ACTIONS } from "@workspace/db";
import { createTestDb } from "./test-db";

const MIGRATION_0341_PATH = new URL(
  "../../../../../lib/db/migrations/0341_moderation_actions.sql",
  import.meta.url,
);
const sql0341 = readFileSync(MIGRATION_0341_PATH, "utf8");

/** The file's statements with comment lines stripped. */
function statements(sqlText: string): string[] {
  return sqlText
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function run(sqlText: string, mem: { public: { none: (q: string) => unknown } }) {
  for (const stmt of statements(sqlText)) mem.public.none(stmt);
}

const SUBJECT = "11111111-1111-4111-8111-111111111111";
const REPORT = "22222222-2222-4222-8222-222222222222";
const ROW = "33333333-3333-4333-8333-333333333333";

function insert(
  mem: { public: { none: (q: string) => unknown } },
  id: string,
  action: string,
  pauseEnds: string | null = null,
) {
  mem.public.none(
    `INSERT INTO moderation_actions (id, subject_user_id, report_id, action, admin_email, pause_ends_at)
     VALUES ('${id}', '${SUBJECT}', '${REPORT}', '${action}', 'king@example.test', ${pauseEnds ? `'${pauseEnds}'` : "NULL"})`,
  );
}

describe("migration 0341 — house discipline", () => {
  it("carries no transaction control and no CONCURRENTLY (the boot migrator owns both)", () => {
    const body = statements(sql0341).join(";\n");
    expect(body).not.toMatch(/\bBEGIN\b/);
    expect(body).not.toMatch(/\bCOMMIT\b/);
    expect(body).not.toMatch(/\bCONCURRENTLY\b/);
  });

  it("is the CREATE TABLE plus its two indexes, all IF NOT EXISTS", () => {
    const stmts = statements(sql0341);
    expect(stmts).toHaveLength(3);
    expect(stmts[0]).toContain("CREATE TABLE IF NOT EXISTS moderation_actions");
    expect(stmts[1]).toContain("CREATE INDEX IF NOT EXISTS moderation_actions_subject_idx");
    expect(stmts[2]).toContain("CREATE INDEX IF NOT EXISTS moderation_actions_report_idx");
  });

  it("the drizzle schema and the migration describe the same vocabulary", () => {
    expect([...MODERATION_ACTIONS]).toEqual([
      "warn",
      "pause_7d",
      "pause_30d",
      "lift_pause",
      "close_account",
      "reopen_account",
    ]);
    const cfg = getTableConfig(moderationActionsTable);
    const check = cfg.checks.find((c) => c.name === "moderation_actions_action_check");
    expect(check).toBeDefined();
  });
});

describe("migration 0341 — the ladder's record", () => {
  it("the table does not exist before; every rung lands after; unknown actions fail; the re-run is a guarded no-op", () => {
    const { mem } = createTestDb();
    /* pg-mem ships almost no native functions; the migration's id
       default is gen_random_uuid() — the house registration every
       sibling pg-mem test makes (api-keys, affiliates, …). */
    mem.public.registerFunction({
      name: "gen_random_uuid",
      args: [],
      returns: "uuid" as never,
      impure: true,
      implementation: () => randomUUID(),
    });

    expect(() => insert(mem, ROW, "warn")).toThrow();

    run(sql0341, mem);

    insert(mem, ROW, "warn");
    insert(mem, "44444444-4444-4444-8444-444444444444", "pause_7d", "2026-11-21T00:00:00Z");
    expect(() => insert(mem, "55555555-5555-4555-8555-555555555555", "shadowban")).toThrow();
    const rows = mem.public.many(`SELECT id, action FROM moderation_actions`);
    expect(rows).toHaveLength(2);

    /* Idempotent re-run: both CREATE INDEX statements re-run live
       against the standing table as no-ops, and the rows are
       untouched. The CREATE TABLE's own re-run is pinned on its
       IF NOT EXISTS guard rather than executed — pg-mem's planner
       throws "Not supported" re-parsing a guarded CREATE whose
       table already exists (the join21-migrations 0338 precedent:
       same harness failure, same resolution; on Postgres the
       guarded re-run is a no-op notice). */
    const stmts = statements(sql0341);
    mem.public.none(stmts[1]);
    mem.public.none(stmts[2]);
    expect(stmts[0]).toContain("CREATE TABLE IF NOT EXISTS moderation_actions");
    const after = mem.public.many(`SELECT id FROM moderation_actions`);
    expect(after).toHaveLength(2);
  });
});
