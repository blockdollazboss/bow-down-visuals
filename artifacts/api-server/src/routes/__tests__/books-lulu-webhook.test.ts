/**
 * D-14 — first test suite for the Lulu print webhook
 * (POST /books/print/webhook), landing with the D-02 hardening.
 *
 * Before D-02 the handler had NO authentication and wrote the
 * caller's status string verbatim into book_print_orders, storing
 * the entire raw body in tracking.lastWebhook. These tests drive
 * the REAL handler (real router, real pg-mem database — unlike the
 * sibling books suites, which mock isLuluConfigured:false and never
 * reach this path) and pin:
 *   - LULU_WEBHOOK_SECRET unset → 503 webhook_not_configured,
 *     nothing processed (fail-closed, the sibling-webhook shape);
 *   - missing / wrong secret → 401, nothing written;
 *   - a valid event maps a known Lulu status through (lowercased,
 *     the status-refresh route's convention);
 *   - an unknown / forged status → 400, nothing written;
 *   - the raw body is never persisted — tracking.lastWebhook keeps
 *     only the mapped status + receipt time.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  db: null as any,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    get db() {
      return testState.db;
    },
  };
});

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    next();
  },
}));

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({}),
  getTextModel: () => "test-model",
}));

vi.mock("../../lib/credits.js", () => ({
  chargeCredits: vi.fn(async () => 0),
  refundCredits: vi.fn(async () => {}),
  buildChargeIdempotencyKey: () => "test-key",
  voidChargeIdempotencyKey: vi.fn(async () => {}),
}));

vi.mock("../../lib/book-export", () => ({
  generateEpub: vi.fn(async () => Buffer.from("")),
  generatePdf: vi.fn(async () => Buffer.from("")),
  generateCoverPdf: vi.fn(async () => Buffer.from("")),
  bookFilename: vi.fn(() => "book"),
}));

vi.mock("../../lib/r2-client", () => ({
  r2Upload: vi.fn(async () => "books/x.pdf"),
  r2PublicUrl: vi.fn((key: string) => `https://cdn.example/${key}`),
}));

/* NOT mocked to false like the sibling suites: this suite exists to
   exercise the real webhook handler end to end. */
vi.mock("../../lib/lulu-print", () => ({
  isLuluConfigured: () => true,
  getCoverDimensions: async () => ({}),
  getPrintQuote: async () => ({}),
  getShippingOptions: async () => [],
  validateInterior: async () => ({}),
  validateCover: async () => ({}),
  createPrintOrder: async () => ({}),
  getOrderStatus: async () => ({}),
  getPrintJob: async () => ({}),
  LULU_SKU_6X9_BW_PAPERBACK: "sku-bw",
  LULU_SKU_6X9_COLOR_PAPERBACK: "sku-color",
}));

import booksRouter from "../books";
import { createTestDb } from "../../lib/__tests__/test-db";
import { sql } from "drizzle-orm";

const DDL = `
CREATE TABLE book_print_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id uuid NOT NULL,
  user_id uuid NOT NULL,
  lulu_print_job_id text,
  external_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'quoted',
  pod_package_id text NOT NULL,
  quantity integer NOT NULL DEFAULT 1,
  page_count integer,
  quote jsonb NOT NULL DEFAULT '{}',
  shipping_address jsonb NOT NULL DEFAULT '{}',
  shipping_level text,
  contact_email text,
  interior_pdf_url text,
  cover_pdf_url text,
  tracking jsonb NOT NULL DEFAULT '{}',
  amount_cents integer,
  payment_method text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);`;

const WEBHOOK_SECRET = "test-lulu-webhook-secret";
const JOB_ID = "lulu-job-123";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(booksRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  delete process.env["LULU_WEBHOOK_SECRET"];
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(async () => {
  process.env["LULU_WEBHOOK_SECRET"] = WEBHOOK_SECRET;
  const { db, mem } = createTestDb();
  mem.public.registerFunction({
    name: "gen_random_uuid",
    args: [],
    returns: "uuid" as never,
    impure: true,
    implementation: () => randomUUID(),
  });
  mem.public.none(DDL);
  testState.db = db;
  await testState.db.execute(sql`
    INSERT INTO book_print_orders (id, book_id, user_id, lulu_print_job_id, external_id, status, pod_package_id, tracking)
    VALUES (${randomUUID()}, ${randomUUID()}, ${randomUUID()}, ${JOB_ID}, 'ext-1', 'submitted', 'sku-bw', '{}')
  `);
});

async function postWebhook(
  body: unknown,
  secret: string | null = WEBHOOK_SECRET,
  viaQuery = false,
) {
  const url = viaQuery
    ? `${baseUrl}/books/print/webhook?secret=${encodeURIComponent(secret ?? "")}`
    : `${baseUrl}/books/print/webhook`;
  const r = await realFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(!viaQuery && secret ? { "x-lulu-webhook-secret": secret } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

async function orderRow() {
  const rows = await testState.db.execute(
    sql`SELECT status, tracking FROM book_print_orders WHERE lulu_print_job_id = ${JOB_ID}`,
  );
  return rows.rows[0] as { status: string; tracking: any };
}

describe("POST /books/print/webhook — D-02 gate", () => {
  it("fails closed with 503 when LULU_WEBHOOK_SECRET is unset — nothing is processed", async () => {
    delete process.env["LULU_WEBHOOK_SECRET"];
    const r = await postWebhook({ print_job_id: JOB_ID, status: "SHIPPED" }, null);
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ error: "webhook_not_configured" });
    expect((await orderRow()).status).toBe("submitted");
  });

  it("rejects a delivery with no secret (401) and writes nothing", async () => {
    const r = await postWebhook({ print_job_id: JOB_ID, status: "SHIPPED" }, null);
    expect(r.status).toBe(401);
    expect((await orderRow()).status).toBe("submitted");
  });

  it("rejects a forged secret (401) and writes nothing", async () => {
    const r = await postWebhook({ print_job_id: JOB_ID, status: "DELIVERED" }, "forged-secret");
    expect(r.status).toBe(401);
    expect((await orderRow()).status).toBe("submitted");
  });
});

describe("POST /books/print/webhook — D-02 status mapping", () => {
  it("maps a valid SHIPPED event through and stores only a sanitized lastWebhook", async () => {
    const r = await postWebhook({
      print_job_id: JOB_ID,
      status: "SHIPPED",
      attacker_note: "pwned",
      tracking_id: "1Z999",
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true });
    const row = await orderRow();
    expect(row.status).toBe("shipped");
    expect(row.tracking?.lastWebhook?.status).toBe("shipped");
    expect(typeof row.tracking?.lastWebhook?.at).toBe("string");
    /* The raw caller body must never land in the row. */
    expect(JSON.stringify(row.tracking)).not.toContain("pwned");
    expect(JSON.stringify(row.tracking)).not.toContain("1Z999");
  });

  it("REJECTS the secret via ?secret= (401, Stack 2 — secrets never travel in URLs) and writes nothing", async () => {
    const r = await postWebhook({ print_job_id: JOB_ID, status: "IN_PRODUCTION" }, WEBHOOK_SECRET, true);
    expect(r.status).toBe(401);
    expect((await orderRow()).status).toBe("submitted");
  });

  it("accepts the secret via the x-lulu-webhook-secret header and maps IN_PRODUCTION", async () => {
    const r = await postWebhook({ print_job_id: JOB_ID, status: "IN_PRODUCTION" });
    expect(r.status).toBe(200);
    expect((await orderRow()).status).toBe("in_production");
  });

  it("rejects an unknown status (400) and writes nothing", async () => {
    const r = await postWebhook({ print_job_id: JOB_ID, status: "delivered_by_aliens" });
    expect(r.status).toBe(400);
    const row = await orderRow();
    expect(row.status).toBe("submitted");
    expect(row.tracking?.lastWebhook).toBeUndefined();
  });

  it("rejects a forged terminal status that is not in the Lulu vocabulary", async () => {
    const r = await postWebhook({ print_job_id: JOB_ID, status: "refunded" });
    expect(r.status).toBe(400);
    expect((await orderRow()).status).toBe("submitted");
  });

  it("answers 200 for an unknown job id with a valid status (nothing to update)", async () => {
    const r = await postWebhook({ print_job_id: "no-such-job", status: "SHIPPED" });
    expect(r.status).toBe(200);
    expect((await orderRow()).status).toBe("submitted");
  });

  it("rejects a payload with no print_job_id (400)", async () => {
    const r = await postWebhook({ status: "SHIPPED" });
    expect(r.status).toBe(400);
    expect((await orderRow()).status).toBe("submitted");
  });
});
