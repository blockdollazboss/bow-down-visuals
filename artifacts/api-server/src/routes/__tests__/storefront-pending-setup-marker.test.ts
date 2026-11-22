/**
 * D6-09 pins — storefront sales reads must MARK a degraded answer.
 *
 * The seller sales list (GET /storefront/orders/sales) merges
 * profile-store orders with customer-shop orders, and the money
 * checklist (GET /storefront/money-checklist) composes shop
 * sub-reads (sales totals / unlogged count / product counts). When a
 * shops sub-read hits missing schema, schemaFallbackAllowed swallows
 * it (the documented launch-gate posture — NOT changed here) and the
 * composed answer used to present the partial numbers as complete:
 * the exact "$0.00 / no sales yet" lie this endpoint family exists to
 * prevent, in reverse. Now any degradation marks the composed
 * response `pending_setup: true` (the D5-08 shape), and a whole read
 * carries no marker.
 *
 * Harness mirrors storefront-dashboard-truth.test.ts (pg-mem via
 * createTestDb, real storefront router), with the shops tables
 * deliberately ABSENT in the degraded shape.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  db: null as any,
  userId: "",
  userEmail: "",
  stripeCreates: [] as Array<{ params: any; options: any }>,
  sessions: new Map<string, any>(),
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = h.userId;
    req.userEmail = h.userEmail;
    next();
  },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, get db() { return h.db; } };
});

vi.mock("../../lib/stripe-client", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    createGuardedStripeClient: vi.fn(() => ({
      checkout: {
        sessions: {
          create: vi.fn(async (params: any, options: any) => {
            const id = `cs_test_${h.stripeCreates.length + 1}`;
            h.stripeCreates.push({ params, options });
            h.sessions.set(id, { id, payment_status: "paid", amount_total: 0, metadata: params.metadata });
            return { id, url: "https://checkout.example.com/pay" };
          }),
          retrieve: vi.fn(async (id: string) => {
            const s = h.sessions.get(id);
            if (!s) throw new Error("No such checkout session");
            return s;
          }),
        },
      },
    })),
  };
});

vi.mock("../../lib/stripe-checkout", () => ({
  getCheckoutStripe: () => ({
    checkout: {
      sessions: {
        create: async (params: any, options: any) => {
          const id = `cs_test_${h.stripeCreates.length + 1}`;
          h.stripeCreates.push({ params, options });
          h.sessions.set(id, { id, payment_status: "paid", amount_total: 0, metadata: params.metadata });
          return { id, url: "https://checkout.example.com/pay" };
        },
      },
    },
  }),
  retrieveCheckoutSession: async (id: string) => {
    const s = h.sessions.get(id);
    if (!s) throw new Error("No such checkout session");
    return s;
  },
  checkoutBaseUrl: () => "https://example.com",
  isCheckoutTestMode: () => true,
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: vi.fn(async (v: string | null | undefined) => v ?? null),
}));

vi.mock("../../lib/objectStorage", () => ({
  SHOP_PRODUCTS_BUCKET: "shop-products",
  refreshSupabaseStorageUrl: vi.fn(async (v: string) => v),
  refreshSupabaseStorageUrlsDeep: vi.fn(async (x: any) => x),
  isStorageRef: vi.fn(() => false),
}));

import storefrontRouter from "../storefront";
import { createTestDb } from "../../lib/__tests__/test-db";
import { __resetSaleSplitProbes } from "../../lib/sale-splits";
import { sql } from "drizzle-orm";

const BASE_DDL = `
CREATE TABLE creator_profiles (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, slug text NOT NULL, display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE store_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL, kind text NOT NULL, title text NOT NULL,
  description text NOT NULL DEFAULT '', price_cents integer NOT NULL,
  compare_at_cents integer, inventory integer NOT NULL DEFAULT -1,
  media_urls jsonb NOT NULL DEFAULT '[]', service_details jsonb,
  event_id uuid, related_links jsonb NOT NULL DEFAULT '[]',
  is_active boolean NOT NULL DEFAULT true,
  bump_product_id uuid, bump_percent_off integer NOT NULL DEFAULT 0,
  affiliate_enabled boolean NOT NULL DEFAULT false, affiliate_commission_bps integer,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  media_alt_texts jsonb NOT NULL DEFAULT '[]', gift_card_denominations_cents jsonb
);
CREATE TABLE store_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_user_id uuid NOT NULL, profile_id uuid NOT NULL, product_id uuid,
  product_title text NOT NULL, product_kind text NOT NULL,
  quantity integer NOT NULL DEFAULT 1, amount_cents integer NOT NULL,
  discount_code text, platform_fee_cents integer NOT NULL DEFAULT 0,
  creator_amount_cents integer NOT NULL DEFAULT 0,
  stripe_session_id text UNIQUE, status text NOT NULL DEFAULT 'completed',
  fulfillment_note text,
  bump_product_id uuid, bump_title text,
  bump_amount_cents integer, bump_platform_fee_cents integer, bump_creator_amount_cents integer,
  parent_order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE discount_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL,
  code text NOT NULL, percent_off integer NOT NULL,
  max_uses integer NOT NULL DEFAULT -1, used_count integer NOT NULL DEFAULT 0,
  expires_at timestamptz, is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE profile_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL,
  is_published boolean NOT NULL DEFAULT false, download_price_cents integer
);
CREATE TABLE profile_videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL,
  is_published boolean NOT NULL DEFAULT false, download_price_cents integer
);
CREATE TABLE money_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL, entry_type text NOT NULL, category text NOT NULL,
  amount_cents integer NOT NULL, note text, source text,
  entry_date date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now()
);`;

const SHOPS_DDL = `
CREATE TABLE shops (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, name text NOT NULL, handle text NOT NULL,
  tagline text, description text, banner_color text NOT NULL DEFAULT '#0a0a0a',
  accent_color text NOT NULL DEFAULT '#d4af37', banner_image_url text,
  custom_domain text, domain_verified boolean NOT NULL DEFAULT false,
  domain_verification_token text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE shop_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL, user_id uuid NOT NULL, name text NOT NULL,
  price_cents integer NOT NULL DEFAULT 0, description text,
  image_url text, image_path text, status text NOT NULL DEFAULT 'active',
  pinned_ugc_ad_id uuid,
  affiliate_enabled boolean NOT NULL DEFAULT false, affiliate_commission_bps integer,
  image_alt_text text, bump_product_id uuid, bump_percent_off integer NOT NULL DEFAULT 0,
  splits jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE shop_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL, user_id uuid NOT NULL,
  event_type text NOT NULL, product_id uuid,
  amount_cents integer NOT NULL DEFAULT 0,
  platform_fee_cents integer NOT NULL DEFAULT 0,
  buyer_email text, buyer_user_id uuid,
  stripe_session_id text, payment_status text, paid_at timestamptz,
  quantity integer NOT NULL DEFAULT 1, checkout_group_id text,
  discount_code text, affiliate_code text, bump_for_product_id uuid,
  settled_payout_id uuid, settled_at timestamptz, ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);`;

const realFetch = globalThis.fetch;
let server: any; let baseUrl: string;

const SELLER = randomUUID();
const BUYER = randomUUID();
const PROFILE_ID = randomUUID();

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", storefrontRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(500).json({ error: "unhandled" });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

async function buildDb(withShops: boolean) {
  const { db, mem } = createTestDb();
  mem.public.registerFunction({
    name: "gen_random_uuid",
    args: [],
    returns: "uuid" as never,
    impure: true,
    implementation: () => randomUUID(),
  });
  mem.public.none(withShops ? `${BASE_DDL}\n${SHOPS_DDL}` : BASE_DDL);
  h.db = db;
  h.userId = SELLER;
  h.userEmail = "seller-d@example.com";
  h.stripeCreates = [];
  h.sessions = new Map();
  __resetSaleSplitProbes();
  await h.db.execute(sql`INSERT INTO creator_profiles (id, user_id, slug, display_name) VALUES (${PROFILE_ID}, ${SELLER}, 'seller-d', 'Seller D')`);
  await h.db.execute(sql`
    INSERT INTO store_orders (id, buyer_user_id, profile_id, product_id,
      product_title, product_kind, quantity, amount_cents,
      platform_fee_cents, creator_amount_cents, status, created_at)
    VALUES (${randomUUID()}, ${BUYER}, ${PROFILE_ID}, ${randomUUID()},
      'Profile Song', 'digital', 1, 1000, 50, 950, 'completed', NOW())`);
}

async function req(path: string) {
  const r = await realFetch(`${baseUrl}${path}`, { method: "GET" });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

describe("D6-09 — degraded shop sub-reads mark the composed response", () => {
  it("sales list: profile-store half still answers, WITH pending_setup, when the shops schema is missing", async () => {
    await buildDb(false);
    const res = await req("/storefront/orders/sales");
    expect(res.status).toBe(200);
    expect(res.json.orders).toHaveLength(1);
    expect(res.json.pending_setup).toBe(true);
  });

  it("money checklist: composed earnings answer WITH pending_setup when the shop sub-reads degrade", async () => {
    await buildDb(false);
    const res = await req("/storefront/money-checklist");
    expect(res.status).toBe(200);
    expect(res.json.pending_setup).toBe(true);
  });

  it("sales list: NO marker when the shops schema is whole", async () => {
    await buildDb(true);
    const res = await req("/storefront/orders/sales");
    expect(res.status).toBe(200);
    expect(res.json.orders).toHaveLength(1);
    expect(res.json.pending_setup).toBeUndefined();
  });

  it("money checklist: NO marker when the shops schema is whole", async () => {
    await buildDb(true);
    const res = await req("/storefront/money-checklist");
    expect(res.status).toBe(200);
    expect(res.json.pending_setup).toBeUndefined();
  });
});
