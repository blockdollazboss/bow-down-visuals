/**
 * POST /api/tour/optimize — the checkout (S1000-R4-E27).
 *
 * The AI tour optimizer spends 300 Visual Bucs, but its only test
 * covered the free /tour/dates CRUD plus the price constant — the
 * optimize rail was never driven. Pinned here against the REAL
 * router with the house money-test pattern: a fake credits ledger
 * with the real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), the real CA-6 replay guard over a fake
 * stored-results rail, a fake db serving the user's tour dates
 * (REAL table objects, conditions read back via PgDialect — the
 * beats-failure-paths harness shape), and a stubbed OpenAI client:
 *   - success charges 300 exactly once and returns the plan +
 *     creditsRemaining;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge;
 *   - a failed optimization refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { randomUUID } from "crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { getTableName } from "drizzle-orm";

const dialect = new PgDialect();
function renderParams(cond: unknown): unknown[] {
  return dialect.sqlToQuery(cond as never).params as unknown[];
}
function renderSql(cond: unknown): string {
  return dialect.sqlToQuery(cond as never).sql;
}

const testState = vi.hoisted(() => ({
  userId: "user-tour-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  failMode: null as null | "out_of_credits",
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
    this.failMode = null;
  },
}));

const storedState = vi.hoisted(() => ({
  results: new Map<string, Record<string, unknown>>(),
  reset() {
    this.results.clear();
  },
}));

const dbState = vi.hoisted(() => ({
  stores: new Map<string, Array<Record<string, any>>>(),
}));

function storeFor(table: unknown): Array<Record<string, any>> {
  const name = getTableName(table as never);
  if (!dbState.stores.has(name)) dbState.stores.set(name, []);
  return dbState.stores.get(name)!;
}

function matchRows(table: unknown, cond: unknown): Array<Record<string, any>> {
  const rows = storeFor(table);
  if (!cond) return [...rows];
  const sqlText = renderSql(cond);
  const params = renderParams(cond);
  const pairs: Array<[string, unknown]> = [];
  const re = /"(\w+)"\s*=\s*\$(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sqlText)) !== null) pairs.push([m[1]!, params[Number(m[2]) - 1]]);
  if (pairs.length === 0) return [...rows];
  return rows.filter((r) => pairs.every(([col, val]) => r[col] === val));
}

function buildFakeDb() {
  return {
    select: (fields?: Record<string, any>) => ({
      from: (table: unknown) => {
        let cond: unknown;
        const chain: any = {
          where: (c: unknown) => {
            cond = c;
            return chain;
          },
          orderBy: (..._a: unknown[]) => chain,
          limit: async (n: number) => matchRows(table, cond).slice(0, n).map((r) => projectRow(r, fields)),
          then: (resolve: (v: unknown) => void) =>
            resolve(matchRows(table, cond).map((r) => projectRow(r, fields))),
        };
        return chain;
      },
    }),
    insert: (table: unknown) => ({
      values: (v: Record<string, any>) => ({
        returning: async () => {
          const row = { id: randomUUID(), created_at: new Date(), updated_at: new Date(), ...v };
          storeFor(table).push(row);
          return [{ ...row }];
        },
      }),
    }),
    update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
    delete: () => ({ where: async () => [] }),
  };
}

function projectRow(row: Record<string, any>, fields?: Record<string, any>): Record<string, any> {
  if (!fields) return { ...row };
  const out: Record<string, any> = {};
  for (const [key, col] of Object.entries(fields)) {
    out[key] = row[(col as { name: string }).name];
  }
  return out;
}

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    req.userCredits = testState.userCredits;
    next();
  },
}));

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
  generationLimiter: (_req: any, _res: any, next: any) => next(),
  freeAiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  class LedgerWriteError extends Error {
    readonly status = 500;
    constructor() {
      super("ledger_write_failed");
      this.name = "LedgerWriteError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const s = typeof intent === "string" ? intent : (JSON.stringify(intent) ?? "");
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      return `${scope}:${userId}:h${h}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      if (creditState.failMode === "out_of_credits") throw new OutOfCreditsError();
      const key = opts?.idempotencyKey ?? null;
      if (key && creditState.chargedKeys.has(key)) return creditState.balance;
      if (creditState.balance < cost) throw new OutOfCreditsError();
      creditState.balance -= cost;
      if (key) creditState.chargedKeys.add(key);
      creditState.deductions.push({ userId, cost, action: record.action, key });
      return creditState.balance;
    },
    refundCredits: async (userId: string, amount: number, record: { action: string }) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
    },
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
      if (opts?.idempotencyKey) creditState.chargedKeys.delete(opts.idempotencyKey);
      return true;
    },
    voidChargeIdempotencyKey: async (key?: string) => {
      if (key) creditState.chargedKeys.delete(key);
      return true;
    },
  };
});

vi.mock("../../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async (args: any) => {
          providerState.calls++;
          if (providerState.fails) throw new Error("provider down");
          /* Echo back a stop per date id named in the prompt. */
          const text = JSON.stringify(args?.messages ?? []);
          const ids = [...text.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)].map((m) => m[0]);
          const unique = [...new Set(ids)];
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    stops: unique.map((id) => ({
                      date_id: id,
                      travel_from_previous: "Drive to the next city",
                      estimated_travel_miles: 250,
                    })),
                    budget: {
                      travel: 1200, lodging: 900, venues: 0, crew: 1500,
                      food_per_diem: 600, contingency: 420, total: 4620,
                      currency: "USD", notes: ["Estimates only"],
                    },
                    routing_notes: "Route runs south to north with no backtracking.",
                  }),
                },
              },
            ],
          };
        },
      },
    },
  }),
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    get db() {
      return buildFakeDb();
    },
  };
});

import tourRouter from "../tour-planner";
import { tourDatesTable } from "@workspace/db";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(tourRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function seedDates(userId: string, count = 2): string[] {
  const tableName = getTableName(tourDatesTable as never);
  if (!dbState.stores.has(tableName)) dbState.stores.set(tableName, []);
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = randomUUID();
    ids.push(id);
    dbState.stores.get(tableName)!.push({
      id,
      user_id: userId,
      city: i === 0 ? "Atlanta" : "Nashville",
      venue: i === 0 ? "The Basement East" : "The Tabernacle",
      show_date: new Date(`2027-03-0${i + 1}T20:00:00.000Z`),
      notes: "",
      status: "upcoming",
      created_at: new Date(),
      updated_at: new Date(),
    });
  }
  return ids;
}

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  dbState.stores = new Map();
  providerState.calls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

async function postOptimize(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/tour/optimize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /tour/optimize charges the displayed 300 VB", () => {
  it("charges 300 once and returns the plan + creditsRemaining", async () => {
    testState.userId = "user-tour-ok";
    const ids = seedDates(testState.userId);
    const res = await postOptimize({ home_base: "Atlanta", transport: "van", crew_size: 4, date_ids: ids });
    expect(res.status).toBe(200);
    expect(res.json?.stops).toHaveLength(2);
    expect(res.json?.budget?.total).toBe(4620);
    expect(res.json?.creditsUsed).toBe(300);
    expect(res.json?.creditsRemaining).toBe(100_000 - 300);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-tour-ok",
      cost: 300,
      action: "Tour Planner — AI routing + budget",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^tour-optimize:/);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-tour-retry";
    const ids = seedDates(testState.userId);
    const body = { home_base: "Atlanta", transport: "van", crew_size: 4, date_ids: ids };
    const first = await postOptimize(body);
    const second = await postOptimize(body);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-tour-broke";
    const ids = seedDates(testState.userId);
    testState.userCredits = 100;
    const res = await postOptimize({ home_base: "Atlanta", date_ids: ids });
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-tour-refused";
    const ids = seedDates(testState.userId);
    creditState.failMode = "out_of_credits";
    const res = await postOptimize({ home_base: "Atlanta", date_ids: ids });
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed optimization refunds the charge in full", async () => {
    testState.userId = "user-tour-fail";
    const ids = seedDates(testState.userId);
    providerState.fails = true;
    const res = await postOptimize({ home_base: "Atlanta", date_ids: ids });
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-tour-fail", amount: 300 });
    expect(creditState.balance).toBe(100_000);
  });
});
