import { describe, it, expect, beforeEach } from "vitest";
import { randomUUID } from "crypto";
import { DataType } from "pg-mem";
import {
  createDrizzlePreorderStore,
  validatePreorderSetting,
  preorderStateOf,
  preorderPayload,
  approveProofAndCharge,
  confirmProofCharge,
  rejectProof,
  cancelPhysicalPreorder,
  type PreorderStore,
  type RecordReservationInput,
} from "../preorders";
import { createTestDb, type TestDb } from "./test-db";

/* Made-to-order / physical pre-orders (migration 0348) — the ruling's
   second charge timing, SOLO against pg-mem with REAL SQL:
   reserve (NO charge, NO session) → seller proof → buyer approves
   (the charge fires HERE, and only here) → verified payment →
   in production. Rejection never charges; cancelling before the
   charge refunds nothing because nothing was taken; cancelling
   after it refunds in full through the same seam as digital. */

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
    CHECK (status IN ('awaiting_release', 'delivered', 'cancelled',
                      'awaiting_proof', 'proof_ready', 'charge_pending',
                      'in_production', 'proof_rejected')),
  delivered_at timestamptz,
  cancelled_at timestamptz,
  requires_proof boolean NOT NULL DEFAULT false,
  shipping_address jsonb,
  proof_url text,
  proof_note text,
  proof_uploaded_at timestamptz,
  proof_decided_at timestamptz,
  charged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_preorders_rail_order_product_ux
  ON product_preorders (rail, order_ref, product_id);
`;

const NOW = new Date("2026-11-20T12:00:00Z");
const READY = new Date("2026-12-15T12:00:00Z");
const BUYER = randomUUID();
const SELLER = randomUUID();
const SHOP = randomUUID();
const PRODUCT = randomUUID();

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

function reservation(overrides: Partial<RecordReservationInput> = {}): RecordReservationInput {
  return {
    id: randomUUID(),
    rail: "shop",
    productId: PRODUCT,
    productTitle: "Custom Neon Sign",
    shopId: SHOP,
    buyerUserId: BUYER,
    buyerEmail: "buyer@example.com",
    sellerUserId: SELLER,
    amountCents: 24900,
    releaseAt: READY,
    shippingAddress: { street: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "USA" },
    ...overrides,
  };
}

async function reserveAndProof(): Promise<string> {
  const input = reservation();
  await store.recordReservation(input);
  await store.claimProofUploaded(input.id, SELLER, "https://example.com/proof.png", "First pass", NOW);
  return input.id;
}

describe("seller setting validation — made-to-order half", () => {
  it("accepts a physical product WITH the design-proof step", () => {
    expect(validatePreorderSetting({ enabled: true, releaseAt: READY, isDigital: false, requiresProof: true, now: NOW })).toBeNull();
  });
  it("still refuses a physical product WITHOUT the proof step", () => {
    expect(validatePreorderSetting({ enabled: true, releaseAt: READY, isDigital: false, now: NOW })).toMatch(/design-proof/);
    expect(validatePreorderSetting({ enabled: true, releaseAt: READY, isDigital: false, requiresProof: false, now: NOW })).toMatch(/design-proof/);
  });
  it("refuses the proof step on a digital product (charge timings never mix)", () => {
    expect(validatePreorderSetting({ enabled: true, releaseAt: READY, isDigital: true, requiresProof: true, now: NOW })).toMatch(/charged at order/);
  });
  it("payload states charge-at-proof-approval, never charge-at-order", () => {
    const s = preorderStateOf({ is_preorder: true, preorder_release_at: READY, preorder_proof_required: true });
    expect(s.requiresProof).toBe(true);
    const p = preorderPayload(s, NOW);
    expect(p.chargedAtOrder).toBe(false);
    expect(p.chargedAtProofApproval).toBe(true);
    expect(p.requiresProof).toBe(true);
  });
});

describe("reserve: no charge, address captured", () => {
  it("records an unpaid reservation exactly once with its shipping address", async () => {
    const input = reservation();
    expect(await store.recordReservation(input)).toBe(true);
    expect(await store.recordReservation(input)).toBe(false);
    const rows = await store.listPhysicalForBuyer(BUYER);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("awaiting_proof");
    expect(rows[0]!.stripe_session_id).toBeNull();
    expect(rows[0]!.charged_at ?? null).toBeNull();
    const addr = typeof rows[0]!.shipping_address === "string"
      ? JSON.parse(rows[0]!.shipping_address as unknown as string)
      : rows[0]!.shipping_address;
    expect(addr).toMatchObject({ city: "Austin", zip: "78701" });
    expect(await store.listPhysicalForSeller(SELLER)).toHaveLength(1);
  });

  it("only the seller can upload the proof, and only into a live status", async () => {
    const input = reservation();
    await store.recordReservation(input);
    expect(await store.claimProofUploaded(input.id, randomUUID(), "https://x/p.png", null, NOW)).toBe(false);
    expect(await store.claimProofUploaded(input.id, SELLER, "https://x/p.png", "v1", NOW)).toBe(true);
    const [row] = await store.listPhysicalForBuyer(BUYER);
    expect(row!.status).toBe("proof_ready");
    expect(row!.proof_url).toBe("https://x/p.png");
  });
});

describe("approve → charge fires at approval, and only at approval", () => {
  it("creates the charge once, records the session, and confirms into production", async () => {
    const id = await reserveAndProof();
    let charges = 0;
    const deps = {
      createCharge: async () => { charges++; return { sessionId: "cs_phys_1", clientSecret: "cs_phys_1_secret" }; },
      notify: async () => {},
    };
    const res = await approveProofAndCharge(store, deps, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(res.ok).toBe(true);
    expect(charges).toBe(1);
    const [row] = await store.listPhysicalForBuyer(BUYER);
    expect(row!.status).toBe("charge_pending");
    expect(row!.stripe_session_id).toBe("cs_phys_1");
    /* Replay: no longer proof_ready — no second charge. */
    const replay = await approveProofAndCharge(store, deps, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(replay.ok).toBe(false);
    expect(charges).toBe(1);
    /* Unpaid verify: stays charge_pending. */
    const unpaid = await confirmProofCharge(store, { verifyPaid: async () => false, notify: async () => {} }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(unpaid.ok).toBe(false);
    /* Paid verify: in production, charged_at stamped; replay is a no-op. */
    const paid = await confirmProofCharge(store, { verifyPaid: async () => true, notify: async () => {} }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(paid).toEqual({ ok: true, alreadyCharged: false });
    const [done] = await store.listPhysicalForBuyer(BUYER);
    expect(done!.status).toBe("in_production");
    expect(done!.charged_at).not.toBeNull();
    const again = await confirmProofCharge(store, { verifyPaid: async () => { throw new Error("must not re-verify"); }, notify: async () => {} }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(again).toEqual({ ok: true, alreadyCharged: true });
  });

  it("a failed charge creation leaves the order proof_ready and uncharged", async () => {
    const id = await reserveAndProof();
    const res = await approveProofAndCharge(store, {
      createCharge: async () => { throw new Error("payments down"); },
      notify: async () => {},
    }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("CHARGE_FAILED");
    const [row] = await store.listPhysicalForBuyer(BUYER);
    expect(row!.status).toBe("proof_ready");
    expect(row!.stripe_session_id).toBeNull();
  });

  it("only the buyer can approve", async () => {
    const id = await reserveAndProof();
    const res = await approveProofAndCharge(store, {
      createCharge: async () => ({ sessionId: "cs_x", clientSecret: "s" }),
      notify: async () => {},
    }, { preorderId: id, buyerUserId: randomUUID(), now: NOW });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("NOT_OWNER");
  });
});

describe("reject → no charge, ever", () => {
  it("rejects the proof without any charge seam existing in the path", async () => {
    const id = await reserveAndProof();
    const res = await rejectProof(store, { notify: async () => {} }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(res).toEqual({ ok: true });
    const [row] = await store.listPhysicalForBuyer(BUYER);
    expect(row!.status).toBe("proof_rejected");
    expect(row!.stripe_session_id).toBeNull();
    /* Approval after rejection is refused — the seller must re-upload. */
    let charges = 0;
    const approve = await approveProofAndCharge(store, {
      createCharge: async () => { charges++; return { sessionId: "cs_x", clientSecret: "s" }; },
      notify: async () => {},
    }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(approve.ok).toBe(false);
    expect(charges).toBe(0);
    /* Seller re-uploads → buyer can approve the new proof. */
    expect(await store.claimProofUploaded(id, SELLER, "https://x/p2.png", "v2", NOW)).toBe(true);
    const [row2] = await store.listPhysicalForBuyer(BUYER);
    expect(row2!.status).toBe("proof_ready");
  });
});

describe("cancel: before charge moves no money; after charge refunds in full", () => {
  it("cancels an awaiting-proof reservation with the refund seam answering none", async () => {
    const input = reservation();
    await store.recordReservation(input);
    let refundCalls = 0;
    const res = await cancelPhysicalPreorder(store, {
      refund: async () => { refundCalls++; return "none" as const; },
    }, { preorderId: input.id, buyerUserId: BUYER, now: NOW });
    expect(res).toEqual({ ok: true, alreadyCancelled: false, refunded: false });
    expect(refundCalls).toBe(1);
    const [row] = await store.listPhysicalForBuyer(BUYER);
    expect(row!.status).toBe("cancelled");
  });

  it("cancels an in-production order with exactly one full refund", async () => {
    const id = await reserveAndProof();
    await approveProofAndCharge(store, {
      createCharge: async () => ({ sessionId: "cs_phys_9", clientSecret: "s" }),
      notify: async () => {},
    }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    await confirmProofCharge(store, { verifyPaid: async () => true, notify: async () => {} }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    let refunds = 0;
    const deps = { refund: async () => { refunds++; return "refunded" as const; } };
    const res = await cancelPhysicalPreorder(store, deps, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(res).toEqual({ ok: true, alreadyCancelled: false, refunded: true });
    expect(refunds).toBe(1);
    const replay = await cancelPhysicalPreorder(store, deps, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(replay).toEqual({ ok: true, alreadyCancelled: true, refunded: false });
    expect(refunds).toBe(1);
  });

  it("a failed refund leaves the order intact and retryable", async () => {
    const id = await reserveAndProof();
    const res = await cancelPhysicalPreorder(store, {
      refund: async () => { throw new Error("stripe down"); },
    }, { preorderId: id, buyerUserId: BUYER, now: NOW });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("REFUND_FAILED");
    const [row] = await store.listPhysicalForBuyer(BUYER);
    expect(row!.status).toBe("proof_ready");
  });
});
