/**
 * ai-router-db.test.ts — the durable AI-router budget store +
 * cost-ledger sink (migration 0343, Stack 20 item 11) against a
 * real pg-mem database running the shipped migration file.
 *
 * Pins:
 *  - budget counters survive a simulated restart: a SECOND store
 *    instance over the same database (what a restarted process
 *    builds at boot) reads and continues the first instance's
 *    counts — the in-memory default would have reset them to zero;
 *  - increments are atomic upserts on the (day, counter) key: one
 *    row per pair, ever, and distinct days/keys stay distinct;
 *  - ledger entries persist as rows carrying the entry shape
 *    verbatim, and keep accumulating across sink instances;
 *  - fail-open against a database where the tables have not
 *    landed (getCount → 0, increment → resolves, record →
 *    swallowed) so a lagging migration degrades to the in-memory
 *    behavior instead of breaking a reply;
 *  - the boot wiring: installDbAiRouterStore() makes the ROUTER
 *    itself durable — a router built after a simulated restart
 *    (fresh router, fresh store instances, same DB) still sees
 *    the per-user cap the previous process exhausted, and its
 *    exhaustion is written to the durable ledger.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  mem: null as any,
}));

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
    new URL(
      "../../../../../lib/db/migrations/0343_ai_router_store.sql",
      import.meta.url,
    ),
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

import {
  createDbAiCostLedgerSink,
  createDbAiRouterBudgetStore,
  installDbAiRouterStore,
} from "../ai-router-db";
import {
  createAiRouter,
  getAiCostLedgerSink,
  getAiRouterBudgetStore,
  resetAiRouterForTests,
  type AiCostLedgerEntry,
  type AiTierAdapter,
} from "../ai-router";
import { createTestDb } from "./test-db";

const DAY = "2026-11-17";

function entry(over: Partial<AiCostLedgerEntry> = {}): AiCostLedgerEntry {
  return {
    timestamp: "2026-11-17T12:00:00.000Z",
    userId: "user-1",
    action: "free-chat",
    tier: "groq",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    estimatedProviderCostUsd: 0,
    costIsEstimate: false,
    vbCharged: 0,
    ...over,
  };
}

beforeEach(() => {
  h.mem.public.none(`DELETE FROM ai_router_budget_counters`);
  h.mem.public.none(`DELETE FROM ai_cost_ledger_entries`);
  resetAiRouterForTests();
});

describe("DbAiRouterBudgetStore — SQL round-trip", () => {
  it("an unknown (day, counter) reads as zero usage", async () => {
    const store = createDbAiRouterBudgetStore();
    expect(await store.getCount(DAY, "user:user-1")).toBe(0);
  });

  it("increment returns the running count and getCount agrees", async () => {
    const store = createDbAiRouterBudgetStore();
    expect(await store.increment(DAY, "tier:gemini-flash-lite")).toBe(1);
    expect(await store.increment(DAY, "tier:gemini-flash-lite")).toBe(2);
    expect(await store.getCount(DAY, "tier:gemini-flash-lite")).toBe(2);

    const rows = h.mem.public.many(
      `SELECT day_key, counter_key, count FROM ai_router_budget_counters`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(2);
  });

  it("distinct days and distinct counter keys stay distinct", async () => {
    const store = createDbAiRouterBudgetStore();
    await store.increment(DAY, "user:user-1");
    await store.increment(DAY, "user:user-2");
    await store.increment("2026-11-18", "user:user-1");
    expect(await store.getCount(DAY, "user:user-1")).toBe(1);
    expect(await store.getCount(DAY, "user:user-2")).toBe(1);
    expect(await store.getCount("2026-11-18", "user:user-1")).toBe(1);
    const rows = h.mem.public.many(`SELECT * FROM ai_router_budget_counters`);
    expect(rows).toHaveLength(3);
  });
});

describe("DbAiRouterBudgetStore — counters survive a simulated restart", () => {
  it("a new store instance over the same DB continues the old instance's counts", async () => {
    const firstProcess = createDbAiRouterBudgetStore();
    await firstProcess.increment(DAY, "user:user-1");
    await firstProcess.increment(DAY, "user:user-1");
    await firstProcess.increment(DAY, "user:user-1");
    await firstProcess.increment(DAY, "tier:openrouter-free");

    /* Simulated restart: a brand-new store instance (a restarted
       process builds a fresh one at boot) over the SAME database. */
    const restartedProcess = createDbAiRouterBudgetStore();
    expect(await restartedProcess.getCount(DAY, "user:user-1")).toBe(3);
    expect(await restartedProcess.getCount(DAY, "tier:openrouter-free")).toBe(1);
    expect(await restartedProcess.increment(DAY, "user:user-1")).toBe(4);
    expect(await firstProcess.getCount(DAY, "user:user-1")).toBe(4);
  });
});

describe("DbAiCostLedgerSink — entries persist", () => {
  it("record writes one row carrying the entry shape verbatim", async () => {
    const sink = createDbAiCostLedgerSink();
    await sink.record(entry({ vbCharged: 100, tier: "gpt-6-sol", provider: "openai", model: "gpt-6-sol", estimatedProviderCostUsd: 7, costIsEstimate: true }));

    const rows = h.mem.public.many(`SELECT * FROM ai_cost_ledger_entries`);
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe("user-1");
    expect(rows[0].action).toBe("free-chat");
    expect(rows[0].tier).toBe("gpt-6-sol");
    expect(rows[0].provider).toBe("openai");
    expect(rows[0].model).toBe("gpt-6-sol");
    expect(Number(rows[0].estimated_provider_cost_usd)).toBeCloseTo(7);
    expect(rows[0].cost_is_estimate).toBe(true);
    expect(rows[0].vb_charged).toBe(100);
    expect(new Date(rows[0].entry_timestamp).toISOString()).toBe(
      "2026-11-17T12:00:00.000Z",
    );
  });

  it("entries keep accumulating across sink instances (restart does not evaporate history)", async () => {
    const firstProcess = createDbAiCostLedgerSink();
    await firstProcess.record(entry());
    await firstProcess.record(entry({ tier: "none", provider: "none", model: "" }));

    const restartedProcess = createDbAiCostLedgerSink();
    await restartedProcess.record(entry({ action: "operator-chat" }));

    const rows = h.mem.public.many(
      `SELECT action, tier FROM ai_cost_ledger_entries ORDER BY recorded_at, action`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((r: any) => r.tier).sort()).toEqual(
      ["groq", "groq", "none"].sort(),
    );
  });
});

describe("durable store + sink — fail-open on a lagging database", () => {
  it("getCount resolves 0, increment resolves, record resolves quietly when the tables are missing", async () => {
    const bare = createTestDb(); // no migration 0343 applied here
    const store = createDbAiRouterBudgetStore(bare.db as any);
    const sink = createDbAiCostLedgerSink(bare.db as any);
    await expect(store.getCount(DAY, "user:user-1")).resolves.toBe(0);
    await expect(store.increment(DAY, "user:user-1")).resolves.toBe(1);
    await expect(sink.record(entry())).resolves.toBeUndefined();
  });
});

describe("boot wiring — installDbAiRouterStore()", () => {
  it("plugs the durable implementations into the router seams", () => {
    installDbAiRouterStore();
    expect(getAiRouterBudgetStore()).not.toBeNull();
    /* The installed store reads through the DB: a count written via
       a raw row is visible through the seam's active store. */
    h.mem.public.none(
      `INSERT INTO ai_router_budget_counters (day_key, counter_key, count) VALUES ('${DAY}', 'user:seam-check', 9)`,
    );
    return expect(
      getAiRouterBudgetStore().getCount(DAY, "user:seam-check"),
    ).resolves.toBe(9);
  });

  it("the router itself is durable across a simulated restart: the cap stays exhausted and the ledger persists", async () => {
    installDbAiRouterStore();

    const tier: AiTierAdapter = {
      id: "groq",
      provider: "groq",
      model: "openai/gpt-oss-120b",
      dailyBudget: null,
      available: () => true,
      complete: async () => ({ reply: "hello" }),
    };
    const now = () => new Date("2026-11-17T12:00:00.000Z");
    const messages = [{ role: "user", content: "hi" }];

    /* First process: two answered requests under a cap of 2. The
       router resolves the boot-installed store/sink at call time,
       so no explicit store/sink is passed here. */
    const firstRouter = createAiRouter({ modelTiers: [tier], now, userDailyCap: 2 });
    expect((await firstRouter.route({ action: "free-chat", userId: "user-1", messages })).kind).toBe("answer");
    expect((await firstRouter.route({ action: "free-chat", userId: "user-1", messages })).kind).toBe("answer");

    /* Simulated restart: reset the module seams (wiping the
       in-memory defaults), re-run the boot wiring, and build a
       fresh router. Only the database carries state across. */
    resetAiRouterForTests();
    installDbAiRouterStore();
    const restartedRouter = createAiRouter({ modelTiers: [tier], now, userDailyCap: 2 });
    const third = await restartedRouter.route({ action: "free-chat", userId: "user-1", messages });
    expect(third.kind).toBe("exhausted");

    /* The durable ledger holds all three routed requests: two
       answers and the post-restart exhaustion. */
    const rows = h.mem.public.many(
      `SELECT tier FROM ai_cost_ledger_entries ORDER BY entry_timestamp, tier`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((r: any) => r.tier).sort()).toEqual(["groq", "groq", "none"]);

    /* And the sink reachable through the seam is the durable one. */
    expect(getAiCostLedgerSink()).not.toBeNull();
  });
});
