/**
 * lead-magnet-db.test.ts — the durable lead-magnet usage store
 * (migration 0351, Final Stack item 12) against a real pg-mem
 * database running the shipped migration file.
 *
 * Pins:
 *  - counts survive a simulated restart: a SECOND store instance
 *    over the same database (what a restarted process builds at
 *    boot) reads and continues the first instance's counts — the
 *    cap does not re-open after a deploy;
 *  - increments are atomic upserts on the (day, visitor) key: one
 *    row per pair, distinct days/visitors stay distinct;
 *  - fail-CLOSED against a database where the table has not
 *    landed: the in-process mirror still counts (increments
 *    accumulate, getCount rises), so the cap degrades to
 *    per-process — never to unlimited (the deliberate contrast
 *    with the AI-router store's fail-open budgets).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({ mem: null as any }));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { createTestDb } = await import("./test-db");
  const t = createTestDb();
  t.mem.public.registerFunction({
    name: "gen_random_uuid",
    args: [],
    returns: "uuid" as never,
    impure: true,
    implementation: () => randomUUID(),
  });
  const sqlText = readFileSync(
    new URL("../../../../../lib/db/migrations/0351_lead_magnet_usage.sql", import.meta.url),
    "utf8",
  );
  for (const stmt of sqlText
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    t.mem.public.none(stmt);
  }
  h.mem = t.mem;
  return { ...actual, db: t.db };
});

vi.mock("../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createDbLeadMagnetUsageStore } from "../lead-magnet-db";
import { createTestDb } from "./test-db";

const DAY = "2026-11-17";
const VISITOR = "visitor:abc123";

beforeEach(() => {
  h.mem.public.none(`DELETE FROM lead_magnet_usage`);
});

describe("durable lead-magnet usage store (migration 0351, pg-mem)", () => {
  it("an unknown (day, visitor) reads as zero usage", async () => {
    const store = createDbLeadMagnetUsageStore();
    expect(await store.getCount(DAY, VISITOR)).toBe(0);
  });

  it("counts survive a simulated restart and keep incrementing", async () => {
    const first = createDbLeadMagnetUsageStore();
    expect(await first.increment(DAY, VISITOR)).toBe(1);
    expect(await first.increment(DAY, VISITOR)).toBe(2);
    expect(await first.increment(DAY, VISITOR)).toBe(3);

    // A restarted process: fresh store (fresh mirror), same database.
    const restarted = createDbLeadMagnetUsageStore();
    expect(await restarted.getCount(DAY, VISITOR)).toBe(3);
    expect(await restarted.increment(DAY, VISITOR)).toBe(4);
    expect(await first.getCount(DAY, VISITOR)).toBe(4);
  });

  it("one row per (day, visitor); days and visitors stay distinct", async () => {
    const store = createDbLeadMagnetUsageStore();
    await store.increment(DAY, VISITOR);
    await store.increment(DAY, "visitor:other");
    await store.increment("2026-11-18", VISITOR);
    expect(await store.getCount(DAY, VISITOR)).toBe(1);
    expect(await store.getCount(DAY, "visitor:other")).toBe(1);
    expect(await store.getCount("2026-11-18", VISITOR)).toBe(1);
    const rows = h.mem.public.many("select day_key, visitor_key, count from lead_magnet_usage");
    expect(rows).toHaveLength(3);
  });

  it("fail-closed: with no table at all, the mirror still enforces counting", async () => {
    const bare = createTestDb(); // no migration 0351 applied here
    const store = createDbLeadMagnetUsageStore(bare.db as any);
    expect(await store.getCount(DAY, VISITOR)).toBe(0);
    expect(await store.increment(DAY, VISITOR)).toBe(1);
    expect(await store.increment(DAY, VISITOR)).toBe(2);
    expect(await store.getCount(DAY, VISITOR)).toBe(2);
  });
});
