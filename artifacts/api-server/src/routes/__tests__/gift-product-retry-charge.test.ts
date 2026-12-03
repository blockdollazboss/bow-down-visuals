/**
 * R5-E07 — gift-product purchase: a charge's idempotency key must not
 * survive its own record-failure refund.
 *
 * The defect (Stack 1000 Round 5 census, Family E): the purchase
 * charges under giftKey; when createProductGift throws (no gift row
 * written), the route refunded in full with plain refundCredits and
 * never voided the key. The replay guard only short-circuits when a
 * gift row EXISTS — so a retry passed the guard, its charge was
 * suppressed by the surviving key, and the gift was created and
 * delivered for net 0 VB.
 *
 * The fix follows the theme-packs D5 pattern (same charge-then-record
 * shape): once the record-failure refund lands, void giftKey. Pinned
 * here over real HTTP against the REAL router + REAL lib/gift-product
 * over pg-mem, credits faked at the module seam with the real
 * exactly-once contract (dedupe by key; voiding frees the key). The
 * record failure is forced the theme-packs way: a CHECK constraint
 * rejects the gift INSERT for one recipient while every read keeps
 * working:
 *   1. charge → record failure → refund → retry CHARGES AGAIN and
 *      the gift is created (2 deductions, exactly 1 gift row);
 *   2. replay-safe: a completed purchase retried answers duplicate
 *      and charges nothing more;
 *   3. insufficient balance refuses 402 with no gift row.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID, createHash } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  db: null as any,
  balances: new Map<string, number>(),
  chargedKeys: new Set<string>(),
  deductions: [] as Array<{ userId: string; cost: number; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number }>,
  voided: [] as string[],
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = req.headers["x-test-user"];
    req.userEmail = req.headers["x-test-email"];
    next();
  },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, get db() { return h.db; } };
});

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { error: () => undefined, info: () => undefined, warn: () => undefined },
}));

vi.mock("../../lib/email", () => ({
  sendEmail: async () => ({ ok: true }),
  emailShell: (_title: string, html: string) => html,
  emailShellForRecipient: async (_to: string, _title: string, html: string) => ({ html, theme: "dark" as const }),
  emailButton: (href: string, label: string) => `<a href="${href}">${label}</a>`,
  money: (cents: number) => `$${(cents / 100).toFixed(2)}`,
  escapeHtml: (s: string) => s,
  baseUrlForEmail: () => "https://example.com",
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error { readonly status = 402; constructor() { super("out_of_credits"); this.name = "OutOfCreditsError"; } }
  class CreditsDisabledError extends Error { readonly status = 403; constructor() { super("credits_disabled"); this.name = "CreditsDisabledError"; } }
  class LedgerWriteError extends Error { readonly status = 500; constructor() { super("ledger_write_failed"); this.name = "LedgerWriteError"; } }
  return {
    OutOfCreditsError, CreditsDisabledError, LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) return `${scope}:${userId}:client:${clientKey.trim()}`;
      const hash = createHash("sha256").update(JSON.stringify(intent) ?? "").digest("hex").slice(0, 32);
      return `${scope}:${userId}:${hash}`;
    },
    chargeCredits: async (userId: string, cost: number, _record: unknown, opts?: { idempotencyKey?: string | null }) => {
      const key = opts?.idempotencyKey ?? null;
      if (key && h.chargedKeys.has(key)) return h.balances.get(userId) ?? 0; // suppressed replay
      const balance = h.balances.get(userId) ?? 0;
      if (balance < cost) throw new OutOfCreditsError();
      h.balances.set(userId, balance - cost);
      if (key) h.chargedKeys.add(key);
      h.deductions.push({ userId, cost, key });
      return balance - cost;
    },
    refundCredits: async (userId: string, amount: number) => {
      h.refunds.push({ userId, amount });
      h.balances.set(userId, (h.balances.get(userId) ?? 0) + amount);
    },
    voidChargeIdempotencyKey: async (key: string) => {
      h.voided.push(key);
      return h.chargedKeys.delete(key);
    },
  };
});

import giftProductRouter from "../gift-product";
import { createTestDb } from "../../lib/__tests__/test-db";
import { sql } from "drizzle-orm";

const DDL = `
CREATE TABLE creator_profiles (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, slug text NOT NULL, display_name text NOT NULL
);
CREATE TABLE profiles ( id uuid PRIMARY KEY, email text NOT NULL );
CREATE TABLE store_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL, kind text NOT NULL, title text NOT NULL,
  price_cents integer NOT NULL, inventory integer NOT NULL DEFAULT -1,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE store_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_user_id uuid, profile_id uuid NOT NULL, product_id uuid,
  product_title text NOT NULL DEFAULT '', product_kind text NOT NULL DEFAULT 'digital',
  quantity integer NOT NULL DEFAULT 1, amount_cents integer NOT NULL,
  platform_fee_cents integer NOT NULL DEFAULT 0, creator_amount_cents integer NOT NULL DEFAULT 0,
  stripe_session_id text UNIQUE, status text NOT NULL DEFAULT 'completed',
  fulfillment_note text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL, kind text NOT NULL, title text NOT NULL,
  body text, link text, is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE product_gifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid, profile_id uuid NOT NULL,
  product_title text NOT NULL DEFAULT '', product_kind text NOT NULL DEFAULT 'digital',
  buyer_user_id uuid NOT NULL, recipient_user_id uuid, recipient_email text NOT NULL,
  gift_message text, quantity integer NOT NULL DEFAULT 1,
  amount_cents integer NOT NULL, credits_charged integer NOT NULL,
  platform_fee_cents integer NOT NULL DEFAULT 0, creator_amount_cents integer NOT NULL DEFAULT 0,
  claimable_cents integer NOT NULL, idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'scheduled',
  delivery_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
  claimed_at timestamptz, claim_order_id uuid,
  resend_count integer NOT NULL DEFAULT 0, last_resent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_gifts_idem_ux ON product_gifts (idempotency_key);
CREATE TABLE product_gift_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id uuid NOT NULL, kind text NOT NULL, amount_cents integer NOT NULL DEFAULT 0,
  ref text, idempotency_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_gift_ledger_idem_ux ON product_gift_ledger (idempotency_key);`;

let server: any; let baseUrl: string;
const SELLER = randomUUID();
const BUYER = randomUUID();
const RECIPIENT = randomUUID();
const PROFILE_ID = randomUUID();
const PRODUCT_ID = randomUUID();

const BUYER_H = { "x-test-user": BUYER, "x-test-email": "buyer@example.com", "content-type": "application/json" };

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", giftProductRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

beforeEach(async () => {
  const { db, mem } = createTestDb();
  mem.public.registerFunction({
    name: "gen_random_uuid", args: [], returns: "uuid" as never, impure: true,
    implementation: () => randomUUID(),
  });
  mem.public.none(DDL);
  h.db = db;
  h.balances.clear(); h.chargedKeys.clear();
  h.deductions = []; h.refunds = []; h.voided = [];
  h.balances.set(BUYER, 100_000);
  await db.execute(sql`INSERT INTO creator_profiles (id, user_id, slug, display_name) VALUES (${PROFILE_ID}, ${SELLER}, 'queen', 'Queen Creator')`);
  await db.execute(sql`INSERT INTO profiles (id, email) VALUES (${RECIPIENT}, 'fan@example.com')`);
  await db.execute(sql`INSERT INTO store_products (id, profile_id, kind, title, price_cents) VALUES (${PRODUCT_ID}, ${PROFILE_ID}, 'download', 'Midnight Pack', 2900)`);
});

async function post(path: string, body: unknown) {
  const res = await fetch(`${baseUrl}${path}`, { method: "POST", headers: BUYER_H, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}
async function giftRows() {
  return (await h.db.execute(sql`SELECT * FROM product_gifts`)).rows as Array<Record<string, unknown>>;
}
function buyGift(overrides: Record<string, unknown> = {}) {
  return post("/product-gifts/purchase", {
    productId: PRODUCT_ID, recipientEmail: "fan@example.com",
    giftMessage: "For you.", idempotencyKey: "gift-retry-0001", ...overrides,
  });
}

describe("R5-E07 — gift purchase retry after a record-failure refund", () => {
  it("charge → record failure → refund → retry CHARGES AGAIN and the gift is created", async () => {
    /* Force the gift-record INSERT to throw for this recipient while
       every read (product fetch, replay guard) keeps working — the
       theme-packs D5 shape. */
    await h.db.execute(sql`
      ALTER TABLE product_gifts
        ADD CONSTRAINT reject_fan CHECK (recipient_email <> 'fan@example.com')`);
    try {
      const first = await buyGift();
      expect(first.status).toBe(500);
      expect(first.body.error).toBe("Could not send this gift.");
      /* Charged once, refunded in full: the buyer is whole, no row. */
      expect(h.deductions).toHaveLength(1);
      expect(h.deductions[0]!.cost).toBe(2900);
      expect(h.refunds).toEqual([{ userId: BUYER, amount: 2900 }]);
      expect(h.balances.get(BUYER)).toBe(100_000);
      expect((await giftRows()).length).toBe(0);
      /* The refund voided the charge key. */
      expect(h.voided).toEqual([h.deductions[0]!.key]);
      expect(h.chargedKeys.has(h.deductions[0]!.key!)).toBe(false);
    } finally {
      await h.db.execute(sql`ALTER TABLE product_gifts DROP CONSTRAINT reject_fan`);
    }

    const retry = await buyGift();
    expect(retry.status).toBe(201);
    expect(retry.body.duplicate).toBe(false);
    expect(retry.body.chargedCredits).toBe(2900);
    /* The retry was NOT suppressed: a second, real deduction, and
       exactly one gift row exists. */
    expect(h.deductions).toHaveLength(2);
    expect(h.deductions[1]!.key).toBe(h.deductions[0]!.key);
    expect(h.balances.get(BUYER)).toBe(100_000 - 2900);
    expect((await giftRows()).length).toBe(1);
  });

  it("replay-safe: a completed purchase retried answers duplicate and charges nothing more", async () => {
    const first = await buyGift();
    expect(first.status).toBe(201);
    const replay = await buyGift();
    expect(replay.status).toBe(200);
    expect(replay.body.duplicate).toBe(true);
    expect(h.deductions).toHaveLength(1);
    expect(h.refunds).toHaveLength(0);
    expect(h.voided).toHaveLength(0);
    expect(h.balances.get(BUYER)).toBe(100_000 - 2900);
    expect((await giftRows()).length).toBe(1);
  });

  it("insufficient balance refuses 402 with no gift row and no charge", async () => {
    h.balances.set(BUYER, 100);
    const r = await buyGift({ idempotencyKey: "gift-retry-poor" });
    expect(r.status).toBe(402);
    expect(r.body.error).toBe("out_of_credits");
    expect(h.deductions).toHaveLength(0);
    expect((await giftRows()).length).toBe(0);
  });
});
