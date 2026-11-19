/**
 * D-04 (Stack 50 Wave 3) — Books print-order charge idempotency.
 *
 * The old fallback charge key `lulu-order:<book>:<sku>:<qty>` was
 * constant forever and the FE sent no key, so every REPEAT print
 * order charged 0 VB while the route still submitted a NEW real
 * Lulu job. Pins for the fix:
 *  - the charge key is built with buildChargeIdempotencyKey (client
 *    per-attempt key wins; otherwise derived from the full intent);
 *  - a replay of the same submission returns the EXISTING order —
 *    no second charge, no second Lulu submission;
 *  - a second DISTINCT order (new attempt key, or a changed intent)
 *    charges full price and submits a new job.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  charges: [] as Array<{ amount: number; idempotencyKey?: string }>,
  refunds: [] as Array<{ amount: number; action?: string }>,
  voidedKeys: [] as string[],
  chargedKeys: new Set<string>(),
  stored: new Map<string, Record<string, unknown>>(),
  luluCalls: 0,
  orderSeq: 0,
  book: null as Record<string, any> | null,
}));

function creditsFactory() {
  return {
    chargeCredits: vi.fn(async (_u: string, amount: number, meta: any, opts: any) => {
      const key = (opts?.idempotencyKey ?? meta?.idempotencyKey) as string | undefined;
      if (key) {
        if (h.chargedKeys.has(key)) return 4242; // replay — no second charge
        h.chargedKeys.add(key);
      }
      h.charges.push({ amount, idempotencyKey: key });
      return 4242;
    }),
    refundCredits: vi.fn(async (_u: string, amount: number, meta: any) => {
      h.refunds.push({ amount, action: meta?.action });
    }),
    buildChargeIdempotencyKey: (
      scope: string,
      userId: string,
      clientKey: string | null | undefined,
      intent: Record<string, unknown>,
    ) =>
      clientKey
        ? `${scope}:${userId}:client:${clientKey}`
        : `${scope}:${userId}:auto:${JSON.stringify(intent)}`,
    voidChargeIdempotencyKey: vi.fn(async (key: string) => {
      h.voidedKeys.push(key);
      h.chargedKeys.delete(key);
    }),
    OutOfCreditsError: class OutOfCreditsError extends Error {},
    LedgerWriteError: class LedgerWriteError extends Error {},
  };
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    req.userCredits = 100_000;
    next();
  },
}));

vi.mock("../../lib/credits", () => creditsFactory());
vi.mock("../../lib/credits.js", () => creditsFactory());

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (
    _rail: string,
    key: string,
    _userId: string,
  ) => h.stored.get(key) ?? null,
  storeGenerationResult: async (
    _rail: string,
    key: string,
    _userId: string,
    body: Record<string, unknown>,
  ) => {
    if (!h.stored.has(key)) h.stored.set(key, body);
  },
}));

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: { completions: { create: async () => ({ choices: [{ message: { content: "" } }] }) } },
    images: { generate: async () => ({ data: [{}] }) },
  }),
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

vi.mock("../../lib/book-export", () => ({
  generateEpub: vi.fn(async () => Buffer.from("")),
  generatePdf: vi.fn(async () => ({ pdf: Buffer.from("pdf"), pageCount: 40 })),
  generateCoverPdf: vi.fn(async () => Buffer.from("")),
  bookFilename: vi.fn(() => "book"),
}));

vi.mock("../../lib/r2-client", () => ({
  r2Upload: vi.fn(async () => "books/print/x.pdf"),
  r2PublicUrl: vi.fn((key: string) => `https://cdn.example/${key}`),
}));

vi.mock("../../lib/lulu-print", () => ({
  isLuluConfigured: () => true,
  getCoverDimensions: async () => ({ spineWidth: 0.5 }),
  getPrintQuote: async () => ({ line_items: [{ total_cost_excl_tax: 10, currency: "USD" }] }),
  getShippingOptions: async () => [{ id: "MAIL", cost_excl_tax: 5 }],
  validateInterior: async () => ({}),
  validateCover: async () => ({}),
  createPrintOrder: async () => {
    h.luluCalls += 1;
    return { id: 1000 + h.luluCalls };
  },
  getOrderStatus: async () => ({}),
  getPrintJob: async () => ({}),
  LULU_SKU_6X9_BW_PAPERBACK: "sku-bw",
  LULU_SKU_6X9_COLOR_PAPERBACK: "sku-color",
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const selectChain: any = {
    where: () => selectChain,
    orderBy: () => selectChain,
    limit: async () => (h.book ? [h.book] : []),
    then: (res: any, rej: any) => Promise.resolve(h.book ? [h.book] : []).then(res, rej),
  };
  return {
    ...actual,
    db: {
      select: () => ({ from: () => selectChain }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve([]) }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => ({
          returning: async () => {
            h.orderSeq += 1;
            return [
              {
                id: `order-${h.orderSeq}`,
                ...vals,
                lulu_print_job_id: vals["lulu_print_job_id"],
                status: vals["status"],
              },
            ];
          },
        }),
      }),
      delete: () => ({ where: async () => [] }),
    },
  };
});

import booksRouter from "../books";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
/* print $10 + shipping $5 = $15 → ceil(15 × 100 × 2 × 1.5) = 4500 VB */
const EXPECTED_PRICE_VB = 4500;

function orderBody(extra: Record<string, unknown> = {}) {
  return {
    shippingAddress: {
      name: "Tester",
      street1: "1 Main St",
      city: "Austin",
      state_code: "TX",
      country_code: "US",
      postcode: "78701",
      phone_number: "555-0100",
    },
    shippingLevel: "MAIL",
    quantity: 1,
    color: "bw",
    contactEmail: "buyer@example.com",
    ...extra,
  };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(booksRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  h.charges = [];
  h.refunds = [];
  h.voidedKeys = [];
  h.chargedKeys = new Set();
  h.stored = new Map();
  h.luluCalls = 0;
  h.orderSeq = 0;
  h.book = {
    id: BOOK_ID,
    user_id: "user-1",
    title: "My Memoir",
    subtitle: "",
    author_name: "Tester",
    description: "A life in music.",
    genre: "memoir",
    cover_url: null,
  };
  vi.clearAllMocks();
});

async function postOrder(body: unknown) {
  const r = await realFetch(`${baseUrl}/books/${BOOK_ID}/print/order`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

describe("D-04 — print order charge idempotency", () => {
  it("first order charges full price and submits one Lulu job, keyed by the client attempt key", async () => {
    const r = await postOrder(orderBody({ idempotencyKey: "attempt-aaa-1" }));
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.priceVb).toBe(EXPECTED_PRICE_VB);
    expect(r.json.orderId).toBe("order-1");
    expect(h.charges).toEqual([
      { amount: EXPECTED_PRICE_VB, idempotencyKey: "books_lulu_order:user-1:client:attempt-aaa-1" },
    ]);
    expect(h.luluCalls).toBe(1);
  });

  it("replay of the same submission returns the existing order — no second charge, no second Lulu job", async () => {
    const body = orderBody({ idempotencyKey: "attempt-aaa-1" });
    const first = await postOrder(body);
    const replay = await postOrder(body);
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
    expect(replay.json.orderId).toBe(first.json.orderId);
    expect(replay.json.luluPrintJobId).toBe(first.json.luluPrintJobId);
    expect(h.charges).toHaveLength(1);
    expect(h.luluCalls).toBe(1);
  });

  it("a second DISTINCT order (new attempt key, same book/format/quantity) charges full price again", async () => {
    const first = await postOrder(orderBody({ idempotencyKey: "attempt-aaa-1" }));
    const second = await postOrder(orderBody({ idempotencyKey: "attempt-bbb-2" }));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json.replayed).toBeUndefined();
    expect(second.json.orderId).not.toBe(first.json.orderId);
    expect(h.charges).toEqual([
      { amount: EXPECTED_PRICE_VB, idempotencyKey: "books_lulu_order:user-1:client:attempt-aaa-1" },
      { amount: EXPECTED_PRICE_VB, idempotencyKey: "books_lulu_order:user-1:client:attempt-bbb-2" },
    ]);
    expect(h.luluCalls).toBe(2);
  });

  it("keyless orders derive the key from the full intent — identical intent replays, changed intent charges", async () => {
    const first = await postOrder(orderBody());
    const replay = await postOrder(orderBody());
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
    expect(replay.json.orderId).toBe(first.json.orderId);
    expect(h.charges).toHaveLength(1);
    expect(h.luluCalls).toBe(1);
    /* The derived key is NOT the old constant book/sku/quantity key. */
    expect(h.charges[0]!.idempotencyKey).toMatch(/^books_lulu_order:user-1:auto:/);
    expect(h.charges[0]!.idempotencyKey).not.toContain("lulu-order:");

    const changed = await postOrder(orderBody({ quantity: 2 }));
    expect(changed.status).toBe(200);
    expect(changed.json.replayed).toBeUndefined();
    expect(changed.json.orderId).not.toBe(first.json.orderId);
    expect(h.charges).toHaveLength(2);
    expect(h.charges[1]!.amount).toBe(EXPECTED_PRICE_VB);
    expect(h.luluCalls).toBe(2);
  });
});
