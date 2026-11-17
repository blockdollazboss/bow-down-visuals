import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "crypto";
import { DataType } from "pg-mem";
import {
  createDrizzlePreorderStore,
  preorderStateOf,
  isAwaitingRelease,
  validatePreorderSetting,
  preorderPayload,
  releaseDuePreorders,
  cancelPreorderBeforeRelease,
  type PreorderRow,
  type PreorderStore,
  type RecordPreorderInput,
} from "../preorders";
import { createTestDb, type TestDb } from "./test-db";

/* Product pre-orders (Stack 20 item 1) — the full lifecycle, SOLO:
   create (seller setting validates) → charge at order (the record is
   written by the PAID settle/flip, pinned by the charge-timing source
   test + the exactly-once record here) → NOT delivered before release
   (a release pass before the instant delivers nothing) → the release
   job delivers + bells exactly once → cancel-before-release refunds
   in full through the refund seam and never twice.
   The store runs REAL SQL against pg-mem — the claim discipline
   (status-guarded flips, ON CONFLICT record) is SQL, so a fake store
   would test nothing. Only delivery/notification/refund are faked,
   at the seams the lib exposes for exactly this. */

const DDL = `
CREATE TABLE product_preorders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rail text NOT NULL CHECK (rail IN ('storefront', 'shop')),
  product_id uuid NOT NULL,
  product_title text NOT NULL DEFAULT '',
  order_ref text NOT NULL,
  order_id text NOT NULL DEFAULT '',
  shop_id uuid,
  buyer_user_id uuid,
  buyer_email text,
  seller_user_id uuid,
  amount_cents integer NOT NULL DEFAULT 0,
  stripe_session_id text,
  release_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'awaiting_release'
    CHECK (status IN ('awaiting_release', 'delivered', 'cancelled')),
  delivered_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_preorders_rail_order_product_ux
  ON product_preorders (rail, order_ref, product_id);
`;

const NOW = new Date("2026-11-20T12:00:00Z");
const RELEASE = new Date("2026-12-01T12:00:00Z");
const BUYER = randomUUID();
const SELLER = randomUUID();
const SHOP = randomUUID();
const PRODUCT = randomUUID();
const SALE = randomUUID();

let t: TestDb;
let store: PreorderStore;

beforeEach(() => {
  t = createTestDb();
  t.mem.public.registerFunction({
    name: "gen_random_uuid",
    returns: DataType.uuid,
    impure: true,
    implementation: () => randomUUID(),
  });
  t.mem.public.none(DDL);
  store = createDrizzlePreorderStore(t.db as never);
});

function paidInput(overrides: Partial<RecordPreorderInput> = {}): RecordPreorderInput {
  return {
    rail: "shop",
    productId: PRODUCT,
    productTitle: "Midnight Sample Pack",
    orderRef: SALE,
    orderId: "group-1",
    shopId: SHOP,
    buyerUserId: BUYER,
    buyerEmail: "buyer@example.com",
    sellerUserId: SELLER,
    amountCents: 1999,
    stripeSessionId: "cs_test_123",
    releaseAt: RELEASE,
    ...overrides,
  };
}

describe("seller setting validation", () => {
  it("accepts a digital product with a future release", () => {
    expect(validatePreorderSetting({ enabled: true, releaseAt: RELEASE, isDigital: true, now: NOW })).toBeNull();
  });
  it("refuses a non-digital product (made-to-order / physical stays out)", () => {
    expect(validatePreorderSetting({ enabled: true, releaseAt: RELEASE, isDigital: false, now: NOW })).toMatch(/Only digital/);
  });
  it("refuses a missing or past release", () => {
    expect(validatePreorderSetting({ enabled: true, releaseAt: null, isDigital: true, now: NOW })).toMatch(/release date/);
    expect(validatePreorderSetting({ enabled: true, releaseAt: NOW, isDigital: true, now: NOW })).toMatch(/future/);
  });
  it("turning pre-orders off always validates", () => {
    expect(validatePreorderSetting({ enabled: false, releaseAt: null, isDigital: false, now: NOW })).toBeNull();
  });
});

describe("product state + buyer payload", () => {
  it("needs BOTH the flag and a release instant", () => {
    expect(preorderStateOf({ is_preorder: true, preorder_release_at: null }).isPreorder).toBe(false);
    expect(preorderStateOf({ is_preorder: false, preorder_release_at: RELEASE }).isPreorder).toBe(false);
    const s = preorderStateOf({ is_preorder: true, preorder_release_at: RELEASE });
    expect(s.isPreorder).toBe(true);
    expect(isAwaitingRelease(s, NOW)).toBe(true);
    expect(isAwaitingRelease(s, RELEASE)).toBe(false);
  });
  it("payload states the charge-at-order fact with the release date", () => {
    const p = preorderPayload(preorderStateOf({ is_preorder: true, preorder_release_at: RELEASE }), NOW);
    expect(p).toEqual({ isPreorder: true, releaseAt: RELEASE.toISOString(), released: false, chargedAtOrder: true, requiresProof: false, chargedAtProofApproval: false });
    expect(preorderPayload(preorderStateOf({}), NOW).isPreorder).toBe(false);
  });
});

describe("lifecycle: charge at order → hold → release delivers + bell", () => {
  it("records a paid pre-order exactly once (settle + webhook replay)", async () => {
    expect(await store.recordPurchase(paidInput())).toBe(true);
    expect(await store.recordPurchase(paidInput())).toBe(false);
    const rows = await store.listAwaitingForBuyer(BUYER);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("awaiting_release");
    expect(Number(rows[0]!.amount_cents)).toBe(1999);
  });

  it("a release pass BEFORE the release instant delivers nothing", async () => {
    await store.recordPurchase(paidInput());
    const delivered: string[] = [];
    const summary = await releaseDuePreorders(store, {
      deliver: async (row) => { delivered.push(row.id); return true; },
      notify: async () => {},
    }, NOW);
    expect(summary).toEqual({ due: 0, delivered: 0, failed: 0 });
    expect(delivered).toEqual([]);
    expect(await store.listAwaitingForBuyer(BUYER)).toHaveLength(1);
  });

  it("at release: delivers once, bells once, and a replay is a no-op", async () => {
    await store.recordPurchase(paidInput());
    const delivered: PreorderRow[] = [];
    const belled: PreorderRow[] = [];
    const deps = {
      deliver: async (row: PreorderRow) => { delivered.push(row); return true; },
      notify: async (row: PreorderRow) => { belled.push(row); },
    };
    const first = await releaseDuePreorders(store, deps, RELEASE);
    expect(first).toEqual({ due: 1, delivered: 1, failed: 0 });
    expect(delivered).toHaveLength(1);
    expect(belled).toHaveLength(1);
    expect(belled[0]!.buyer_user_id).toBe(BUYER);
    const second = await releaseDuePreorders(store, deps, RELEASE);
    expect(second).toEqual({ due: 0, delivered: 0, failed: 0 });
    expect(delivered).toHaveLength(1);
    expect(await store.listAwaitingForBuyer(BUYER)).toHaveLength(0);
  });

  it("a failed delivery leg releases the claim — no bell, retry lands it", async () => {
    await store.recordPurchase(paidInput());
    let belled = 0;
    const failing = await releaseDuePreorders(store, {
      deliver: async () => false,
      notify: async () => { belled++; },
    }, RELEASE);
    expect(failing).toEqual({ due: 1, delivered: 0, failed: 1 });
    expect(belled).toBe(0);
    expect(await store.listAwaitingForBuyer(BUYER)).toHaveLength(1);
    const retry = await releaseDuePreorders(store, {
      deliver: async () => true,
      notify: async () => { belled++; },
    }, RELEASE);
    expect(retry.delivered).toBe(1);
    expect(belled).toBe(1);
  });
});

describe("cancel before release refunds in full", () => {
  it("refunds once, flips to cancelled, and the release job then skips it", async () => {
    await store.recordPurchase(paidInput());
    const [row] = await store.listAwaitingForBuyer(BUYER);
    let refunds = 0;
    let reversals = 0;
    const deps = {
      refund: async () => { refunds++; return "refunded" as const; },
      reverseRail: async () => { reversals++; },
    };
    const res = await cancelPreorderBeforeRelease(store, deps, { preorderId: row!.id, buyerUserId: BUYER, now: NOW });
    expect(res).toEqual({ ok: true, alreadyCancelled: false });
    expect(refunds).toBe(1);
    expect(reversals).toBe(1);
    /* Replay: already cancelled, NO second refund. */
    const replay = await cancelPreorderBeforeRelease(store, deps, { preorderId: row!.id, buyerUserId: BUYER, now: NOW });
    expect(replay).toEqual({ ok: true, alreadyCancelled: true });
    expect(refunds).toBe(1);
    /* Release pass at the instant: a cancelled pre-order never delivers. */
    let delivered = 0;
    const summary = await releaseDuePreorders(store, {
      deliver: async () => { delivered++; return true; },
      notify: async () => {},
    }, RELEASE);
    expect(summary.due).toBe(0);
    expect(delivered).toBe(0);
  });

  it("a failed refund leaves the pre-order intact and retryable", async () => {
    await store.recordPurchase(paidInput());
    const [row] = await store.listAwaitingForBuyer(BUYER);
    const res = await cancelPreorderBeforeRelease(store, {
      refund: async () => { throw new Error("stripe down"); },
      reverseRail: async () => {},
    }, { preorderId: row!.id, buyerUserId: BUYER, now: NOW });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("REFUND_FAILED");
    expect(await store.listAwaitingForBuyer(BUYER)).toHaveLength(1);
  });

  it("a non-card purchase names the manual refund door instead of faking one", async () => {
    await store.recordPurchase(paidInput({ stripeSessionId: null }));
    const [row] = await store.listAwaitingForBuyer(BUYER);
    const res = await cancelPreorderBeforeRelease(store, {
      refund: async () => "manual" as const,
      reverseRail: async () => {},
    }, { preorderId: row!.id, buyerUserId: BUYER, now: NOW });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("PREORDER_REFUND_MANUAL");
    expect(await store.listAwaitingForBuyer(BUYER)).toHaveLength(1);
  });

  it("only the buyer can cancel, and never after the release moment", async () => {
    await store.recordPurchase(paidInput());
    const [row] = await store.listAwaitingForBuyer(BUYER);
    const deps = { refund: async () => "refunded" as const, reverseRail: async () => {} };
    const stranger = await cancelPreorderBeforeRelease(store, deps, { preorderId: row!.id, buyerUserId: randomUUID(), now: NOW });
    expect(stranger.ok).toBe(false);
    if (!stranger.ok) expect(stranger.code).toBe("NOT_OWNER");
    const late = await cancelPreorderBeforeRelease(store, deps, { preorderId: row!.id, buyerUserId: BUYER, now: RELEASE });
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.code).toBe("RELEASE_PASSED");
  });
});
