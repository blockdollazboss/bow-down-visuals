/**
 * POST /api/beats/:id/ai-tags — the failure-refund leg (S1000-R4-E35).
 *
 * The rail's refusal + debit legs are already pinned
 * (beats-failure-paths.test.ts Gate #5 case 1b: 402 with zero
 * charges at 50 VB, a single 100 VB charge at 500 VB). What no test
 * pinned is the route's own promise — "Charge-before-generate,
 * refund on provider failure or empty output": when the AI call
 * fails AFTER the charge, the 100 VB comes back. Pinned here
 * against the REAL router with the beats-failure-paths harness
 * shape (REAL table objects, fake db chains filtered on rendered
 * equality params) plus a full fake credits ledger:
 *   - provider failure after the charge → 500 + a guaranteed
 *     refund of exactly 100 VB, balance restored;
 *   - empty AI output after the charge → 500 + a refund of
 *     exactly 100 VB, balance restored;
 *   - contrast: a successful run keeps the 100 VB charge and
 *     refunds nothing.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import { PgDialect } from "drizzle-orm/pg-core";
import { getTableName } from "drizzle-orm";

const dialect = new PgDialect();
function renderParams(cond: unknown): unknown[] {
  return dialect.sqlToQuery(cond as never).params as unknown[];
}
function renderSql(cond: unknown): string {
  return dialect.sqlToQuery(cond as never).sql;
}

const h = vi.hoisted(() => ({
  userId: "",
  stores: new Map<string, Array<Record<string, any>>>(),
  aiCalls: 0,
  aiMode: "ok" as "ok" | "fail" | "empty",
  balance: 100_000,
  charges: [] as Array<{ userId: string; cost: number; action: string }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string; guaranteed: boolean }>,
}));

function storeFor(table: unknown): Array<Record<string, any>> {
  const name = getTableName(table as never);
  if (!h.stores.has(name)) h.stores.set(name, []);
  return h.stores.get(name)!;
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
    select: () => ({
      from: (table: unknown) => {
        let cond: unknown;
        const chain: any = {
          where: (c: unknown) => {
            cond = c;
            return chain;
          },
          orderBy: (..._a: unknown[]) => chain,
          limit: async (n: number) => matchRows(table, cond).slice(0, n).map((r) => ({ ...r })),
          then: (resolve: (v: unknown) => void) => resolve(matchRows(table, cond).map((r) => ({ ...r }))),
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

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = req.headers["x-test-user"] ?? h.userId;
    if (req.headers["x-test-credits"] !== undefined) {
      req.userCredits = Number(req.headers["x-test-credits"]);
    }
    next();
  },
}));

vi.mock("../../../lib/rate-limit", () => ({
  generationLimiter: (_req: any, _res: any, next: any) => next(),
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
  freeAiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../../lib/credits", () => ({
  chargeCredits: async (userId: string, cost: number, record: { action: string }) => {
    h.balance -= cost;
    h.charges.push({ userId, cost, action: record.action });
    return h.balance;
  },
  refundCredits: async (userId: string, amount: number, record: { action: string }) => {
    h.balance += amount;
    h.refunds.push({ userId, amount, action: record.action, guaranteed: false });
    return h.balance;
  },
  refundCreditsGuaranteed: async (userId: string, amount: number, record: { action: string }) => {
    h.balance += amount;
    h.refunds.push({ userId, amount, action: record.action, guaranteed: true });
    return true;
  },
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  LedgerWriteError: class LedgerWriteError extends Error {},
  buildChargeIdempotencyKey: (scope: string, userId: string) => `${scope}:${userId}`,
  voidChargeIdempotencyKey: async () => true,
}));

vi.mock("../../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          h.aiCalls++;
          if (h.aiMode === "fail") throw new Error("provider down");
          if (h.aiMode === "empty") {
            return { choices: [{ message: { content: JSON.stringify({ genre: "trap", moodTags: [] }) } }] };
          }
          return {
            choices: [
              { message: { content: JSON.stringify({ genre: "trap", moodTags: ["dark", "hard"] }) } },
            ],
          };
        },
      },
    },
  }),
  getTextModel: () => "gpt-test",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

vi.mock("../../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async () => null,
}));

vi.mock("../../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrl: async (u: string) => u,
  isStorageRef: (u: string) => typeof u === "string" && (u.startsWith("r2://") || u.startsWith("supabase://")),
}));

vi.mock("../../../lib/stripe-checkout", () => ({
  createPaymentCheckout: async () => ({ sessionId: "cs_test_unused", url: "https://checkout.example.com/pay" }),
  retrieveCheckoutSession: async () => null,
  refundCheckoutSessionPayment: async () => true,
  checkoutBaseUrl: () => "https://example.com",
  isCheckoutTestMode: () => true,
}));

vi.mock("../../../lib/embedded-checkout", () => ({
  isEmbeddedCheckoutEnabled: () => false,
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

import beatsRouter from "../beats";

const PRODUCER = randomUUID();

let server: ReturnType<typeof express.application.listen>;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(beatsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function seedBeat(): Record<string, any> {
  const beat = {
    id: randomUUID(),
    user_id: PRODUCER,
    title: "Midnight Loop",
    audio_url: "https://cdn.example.com/beat.mp3",
    audio_path: null,
    preview_url: null,
    stems_url: null,
    stems_path: null,
    genre: "trap",
    bpm: 140,
    musical_key: "C min",
    mood_tags: [],
    description: null,
    basic_price_cents: 2999,
    premium_price_cents: 9999,
    exclusive_price_cents: 49999,
    exclusive_sold: false,
    plays: 0,
    created_at: new Date(),
    updated_at: new Date(),
  };
  h.stores.get("beats")!.push(beat);
  return beat;
}

beforeEach(() => {
  h.stores = new Map([
    ["beats", []],
    ["beat_licenses", []],
    ["beat_license_templates", []],
    ["creator_profiles", []],
  ]);
  h.aiCalls = 0;
  h.aiMode = "ok";
  h.balance = 100_000;
  h.charges = [];
  h.refunds = [];
  h.userId = PRODUCER;
});

async function postAiTags(beatId: string): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/beats/${beatId}/ai-tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-credits": "500" },
    body: JSON.stringify({}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /beats/:id/ai-tags — failure refunds the 100 VB charge (E35)", () => {
  it("provider failure after the charge → 500 + guaranteed refund of 100, balance restored", async () => {
    const beat = seedBeat();
    h.aiMode = "fail";
    const res = await postAiTags(beat.id);
    expect(res.status).toBe(500);
    expect(res.json?.error).toContain("refunded");
    expect(h.aiCalls).toBe(1);
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]).toMatchObject({ userId: PRODUCER, cost: 100, action: "Beat AI Tag Suggester" });
    expect(h.refunds).toHaveLength(1);
    expect(h.refunds[0]).toMatchObject({
      userId: PRODUCER,
      amount: 100,
      action: "Beat AI Tag Suggester — Refund (provider failure)",
      guaranteed: true,
    });
    expect(h.balance).toBe(100_000);
  });

  it("empty AI output after the charge → 500 + refund of 100, balance restored", async () => {
    const beat = seedBeat();
    h.aiMode = "empty";
    const res = await postAiTags(beat.id);
    expect(res.status).toBe(500);
    expect(res.json?.error).toContain("refunded");
    expect(h.aiCalls).toBe(1);
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]).toMatchObject({ cost: 100 });
    expect(h.refunds).toHaveLength(1);
    expect(h.refunds[0]).toMatchObject({
      userId: PRODUCER,
      amount: 100,
      action: "Beat AI Tag Suggester — Refund (empty output)",
    });
    expect(h.balance).toBe(100_000);
  });

  it("contrast: a successful run keeps the charge and refunds nothing", async () => {
    const beat = seedBeat();
    const res = await postAiTags(beat.id);
    expect(res.status).toBe(200);
    expect(res.json?.moodTags).toEqual(["dark", "hard"]);
    expect(res.json?.creditCost).toBe(100);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(h.charges).toHaveLength(1);
    expect(h.refunds).toHaveLength(0);
    expect(h.balance).toBe(100_000 - 100);
  });
});
