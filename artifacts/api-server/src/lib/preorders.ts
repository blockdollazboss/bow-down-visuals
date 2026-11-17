import { sql } from "drizzle-orm";
import { db as defaultDb } from "@workspace/db";
import { logger } from "./logger";
import { isMissingSchemaError, schemaFallbackAllowed } from "./pg-errors";
import { deliverPaidShopLinesSafely } from "./shop-delivery";
import { notifyUserEvent } from "./push-events";

/* ── Product pre-orders (Stack 20 item 1, migration 0344) ──────────────
   Sell a DIGITAL store product BEFORE its release day. Scope is pinned
   by the Oct 27, 2026 owner ruling (routes/__tests__/
   preorder-charge-timing.test.ts): digital pre-orders CHARGE AT ORDER
   — the existing embedded on-site checkout rails create their payment
   session inside the purchase call, exactly as for a normal sale —
   and the entitlement lands at release. Made-to-order stays out.

   THE SHAPE: this is the smallest honest layer over the two existing
   product rails, not a third store —
     - 'storefront' rail (store_products / store_orders, routes/
       storefront.ts): the paid settle records the order as always,
       but for an unreleased pre-order it mints NO delivery token and
       the order's fulfillment note says when it arrives; a
       product_preorders row (this lib) carries the pending state.
     - 'shop' rail (shop_products / shop_events, routes/generate/
       shops.ts + lib/market-sale.ts): the paid flip records the sale
       as always, but skips deliverPaidShopLinesSafely for unreleased
       pre-order lines and records a product_preorders row instead.
   The release job (releaseDuePreorders, ridden by the existing
   job-poller — no new cron) flips each due row exactly once
   (status-guarded claim), runs the rail's OWN delivery path, and
   tells the buyer through the same bell door (notifyUserEvent) the
   normal delivery/sale paths use.

   CANCEL BEFORE RELEASE = FULL REFUND: the buyer cancels from their
   library; the money goes back through the rail's existing Stripe
   refund path (session → payment_intent, idempotency key
   `preorder-refund:<id>` — the storefront booking-cancel pattern)
   BEFORE the state flips, so a failed refund never strands a
   "cancelled" pre-order with the money still held. A pre-order paid
   some other way (gift-card tender covering the full price records
   no Stripe session) has no card refund rail to ride: the cancel
   answers PREORDER_REFUND_MANUAL and support refunds by hand — it
   never pretends a refund landed.

   GRACEFUL DEGRADATION: until migration 0344 lands, every store call
   sees undefined-table/column (42P01/42703): reads degrade to "not a
   pre-order" and writes no-op — products behave exactly as before. */

export type PreorderRail = "storefront" | "shop";
export type PreorderStatus =
  | "awaiting_release" | "delivered" | "cancelled"
  /* Physical / made-to-order half (migration 0348). */
  | "awaiting_proof" | "proof_ready" | "charge_pending" | "in_production" | "proof_rejected";

export interface PreorderProductState {
  isPreorder: boolean;
  releaseAt: Date | null;
  /** Made-to-order / physical: the order reserves with NO charge and
   *  the buyer's design-proof approval fires the charge (0348). */
  requiresProof: boolean;
}

/** The product-row state, computed from BOTH fields (the product-drop
 *  discipline): the flag alone, or a release with no flag, is not a
 *  pre-order. */
export function preorderStateOf(row: {
  is_preorder?: unknown;
  preorder_release_at?: unknown;
  isPreorder?: unknown;
  preorderReleaseAt?: unknown;
  preorder_proof_required?: unknown;
  preorderProofRequired?: unknown;
}): PreorderProductState {
  const flag = row.is_preorder ?? row.isPreorder;
  const raw = row.preorder_release_at ?? row.preorderReleaseAt ?? null;
  const releaseAt =
    raw instanceof Date ? raw : raw ? new Date(String(raw)) : null;
  const proof = row.preorder_proof_required ?? row.preorderProofRequired;
  return {
    isPreorder: flag === true && releaseAt !== null && !Number.isNaN(releaseAt?.getTime() ?? NaN),
    releaseAt: releaseAt && !Number.isNaN(releaseAt.getTime()) ? releaseAt : null,
    requiresProof: proof === true,
  };
}

/** True while a pre-order product is still waiting for its release
 *  instant at `now` — the gate every buy/deliver path consults. */
export function isAwaitingRelease(state: PreorderProductState, now: Date): boolean {
  return state.isPreorder && state.releaseAt !== null && state.releaseAt.getTime() > now.getTime();
}

/**
 * Seller-side validation for the pre-order switch. Returns an honest
 * refusal message, or null when the setting is valid. Rules:
 *  - turning pre-orders ON requires a release instant in the future
 *    (for made-to-order, the seller's estimated ready date);
 *  - a DIGITAL product is a plain pre-order: charged at order, no
 *    proof step (a proof flag on a digital product is refused — the
 *    two charge timings never mix on one product);
 *  - a NON-digital (physical / made-to-order) product may be a
 *    pre-order ONLY with the design-proof step on: it reserves with
 *    no charge and the buyer's proof approval fires the charge
 *    (the Oct 27, 2026 ruling's made-to-order half, migration 0348);
 *  - turning it OFF always validates (release may be null/past).
 */
export function validatePreorderSetting(input: {
  enabled: boolean;
  releaseAt: Date | null;
  isDigital: boolean;
  /** Made-to-order / physical half: the design-proof step is on. */
  requiresProof?: boolean;
  now: Date;
}): string | null {
  if (!input.enabled) return null;
  if (input.isDigital && input.requiresProof) {
    return "A digital pre-order is charged at order and delivered on release day — it can't also wait on a design proof. Turn the design-proof step off, or list this as a made-to-order physical product.";
  }
  if (!input.isDigital && !input.requiresProof) {
    return "Only digital products can be plain pre-orders — a pre-order is charged today and delivered automatically on release day. A physical product can take pre-orders as made-to-order: turn on the design-proof step and buyers pay when they approve the proof.";
  }
  if (!input.releaseAt || Number.isNaN(input.releaseAt.getTime())) {
    return "A pre-order needs its release date and time — buyers see it before they pay.";
  }
  if (input.releaseAt.getTime() <= input.now.getTime()) {
    return "The release date must be in the future — a release that has already passed is just a normal listing.";
  }
  return null;
}

/** The buyer-facing pre-order facts a product payload carries. The
 *  charge-at-order sentence is part of the payload so no surface can
 *  render the badge without the honest money fact beside it. */
export function preorderPayload(state: PreorderProductState, now: Date) {
  if (!state.isPreorder || !state.releaseAt) {
    return { isPreorder: false, releaseAt: null as string | null, released: false, chargedAtOrder: false, requiresProof: false, chargedAtProofApproval: false };
  }
  return {
    isPreorder: true,
    releaseAt: state.releaseAt.toISOString(),
    released: state.releaseAt.getTime() <= now.getTime(),
    /* Digital pre-orders charge at order; made-to-order pre-orders
       charge at design-proof approval (Oct 27, 2026 ruling). The
       payload states exactly one of the two, so no surface can
       render the badge with the wrong money fact beside it. */
    chargedAtOrder: !state.requiresProof,
    requiresProof: state.requiresProof,
    chargedAtProofApproval: state.requiresProof,
  };
}

export interface PreorderRow {
  id: string;
  rail: PreorderRail;
  product_id: string;
  product_title: string;
  order_ref: string;
  order_id: string;
  shop_id: string | null;
  buyer_user_id: string | null;
  buyer_email: string | null;
  seller_user_id: string | null;
  amount_cents: number;
  stripe_session_id: string | null;
  release_at: string | Date;
  status: PreorderStatus;
  delivered_at: string | Date | null;
  cancelled_at: string | Date | null;
  created_at: string | Date;
  /* Physical half (0348); digital rows carry the defaults. */
  requires_proof?: boolean;
  shipping_address?: Record<string, string> | null;
  proof_url?: string | null;
  proof_note?: string | null;
  proof_uploaded_at?: string | Date | null;
  proof_decided_at?: string | Date | null;
  charged_at?: string | Date | null;
}

/** The house shipping-address shape (jewelry / NFC order rails). */
export interface PreorderShippingAddress {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

export interface RecordReservationInput {
  /** Caller-minted id — also the row's order_ref/order_id stem, so a
   *  replayed reserve with the same id dedupes on the UNIQUE guard. */
  id: string;
  rail: PreorderRail;
  productId: string;
  productTitle: string;
  shopId?: string | null;
  buyerUserId: string;
  buyerEmail?: string | null;
  sellerUserId?: string | null;
  amountCents: number;
  /** The seller's estimated ready date (the product's release). */
  releaseAt: Date;
  shippingAddress: PreorderShippingAddress;
}

export interface RecordPreorderInput {
  rail: PreorderRail;
  productId: string;
  productTitle: string;
  orderRef: string;
  orderId: string;
  shopId?: string | null;
  buyerUserId?: string | null;
  buyerEmail?: string | null;
  sellerUserId?: string | null;
  amountCents: number;
  stripeSessionId?: string | null;
  releaseAt: Date;
}

type DbLike = Pick<typeof defaultDb, "execute">;

export interface PreorderStore {
  /** Insert-first exactly-once record of a PAID pre-order line.
   *  Returns true only for the call whose row landed. */
  recordPurchase(input: RecordPreorderInput): Promise<boolean>;
  /** Awaiting rows whose release instant has arrived at `now`. */
  listDue(now: Date, limit: number): Promise<PreorderRow[]>;
  /** Atomically flip one awaiting row to delivered (the release
   *  claim). Returns true only for the caller that won the flip —
   *  that caller owns delivery + the buyer's bell. */
  claimDelivered(id: string, now: Date): Promise<boolean>;
  /** Undo a claim whose delivery leg failed, so a later sweep can
   *  retry it (the claim/release discipline of the refund gates). */
  releaseClaim(id: string): Promise<void>;
  getById(id: string): Promise<PreorderRow | null>;
  /** Atomically flip one awaiting row to cancelled. Only the winner
   *  may run the rail-side reversal writes. */
  claimCancelled(id: string, now: Date): Promise<boolean>;
  /** This buyer's awaiting pre-orders (the library "arrives" list). */
  listAwaitingForBuyer(buyerUserId: string): Promise<PreorderRow[]>;
  /* ── Physical / made-to-order half (0348) ── */
  /** Insert-first exactly-once record of an UNPAID reservation.
   *  Returns true only for the call whose row landed. */
  recordReservation(input: RecordReservationInput): Promise<boolean>;
  /** This buyer's physical pre-orders, every live status. */
  listPhysicalForBuyer(buyerUserId: string): Promise<PreorderRow[]>;
  /** This seller's physical pre-orders, every live status. */
  listPhysicalForSeller(sellerUserId: string): Promise<PreorderRow[]>;
  /** Seller uploads (or replaces) the design proof:
   *  awaiting_proof / proof_ready / proof_rejected → proof_ready. */
  claimProofUploaded(id: string, sellerUserId: string, proofUrl: string, proofNote: string | null, now: Date): Promise<boolean>;
  /** Buyer rejects the proof: proof_ready → proof_rejected. */
  claimProofRejected(id: string, buyerUserId: string, now: Date): Promise<boolean>;
  /** Buyer approved and the charge session exists:
   *  proof_ready → charge_pending, session recorded. */
  claimChargePending(id: string, buyerUserId: string, sessionId: string, now: Date): Promise<boolean>;
  /** The approval charge verified paid:
   *  charge_pending → in_production, charged_at stamped. */
  claimCharged(id: string, now: Date): Promise<boolean>;
  /** Cancel from any of `from` statuses (status-guarded). */
  claimCancelledFrom(id: string, from: PreorderStatus[], now: Date): Promise<boolean>;
}

function missingPreorderSchema(err: unknown): boolean {
  return schemaFallbackAllowed(isMissingSchemaError(err), err, "preorders");
}

export function createDrizzlePreorderStore(dbLike: DbLike): PreorderStore {
  return {
    async recordPurchase(input) {
      try {
        const r = await dbLike.execute(sql`
          INSERT INTO product_preorders
            (rail, product_id, product_title, order_ref, order_id, shop_id,
             buyer_user_id, buyer_email, seller_user_id, amount_cents,
             stripe_session_id, release_at, status)
          VALUES
            (${input.rail}, ${input.productId}, ${input.productTitle}, ${input.orderRef},
             ${input.orderId}, ${input.shopId ?? null}, ${input.buyerUserId ?? null},
             ${input.buyerEmail ?? null}, ${input.sellerUserId ?? null}, ${input.amountCents},
             ${input.stripeSessionId ?? null}, ${input.releaseAt.toISOString()}, 'awaiting_release')
          ON CONFLICT DO NOTHING
          RETURNING id
        `);
        return r.rows.length > 0;
      } catch (err) {
        if (missingPreorderSchema(err)) return false;
        throw err;
      }
    },
    async listDue(now, limit) {
      try {
        const r = await dbLike.execute(sql`
          SELECT * FROM product_preorders
          WHERE status = 'awaiting_release' AND release_at <= ${now.toISOString()}
          ORDER BY release_at ASC
          LIMIT ${limit}
        `);
        return r.rows as unknown as PreorderRow[];
      } catch (err) {
        if (missingPreorderSchema(err)) return [];
        throw err;
      }
    },
    async claimDelivered(id, now) {
      const r = await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'delivered', delivered_at = ${now.toISOString()}, updated_at = ${now.toISOString()}
        WHERE id = ${id} AND status = 'awaiting_release'
        RETURNING id
      `);
      return r.rows.length > 0;
    },
    async releaseClaim(id) {
      await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'awaiting_release', delivered_at = NULL, updated_at = now()
        WHERE id = ${id} AND status = 'delivered'
      `);
    },
    async getById(id) {
      try {
        const r = await dbLike.execute(sql`
          SELECT * FROM product_preorders WHERE id = ${id} LIMIT 1
        `);
        return (r.rows[0] as unknown as PreorderRow | undefined) ?? null;
      } catch (err) {
        if (missingPreorderSchema(err)) return null;
        throw err;
      }
    },
    async claimCancelled(id, now) {
      const r = await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'cancelled', cancelled_at = ${now.toISOString()}, updated_at = ${now.toISOString()}
        WHERE id = ${id} AND status = 'awaiting_release'
        RETURNING id
      `);
      return r.rows.length > 0;
    },
    async listAwaitingForBuyer(buyerUserId) {
      try {
        const r = await dbLike.execute(sql`
          SELECT * FROM product_preorders
          WHERE buyer_user_id = ${buyerUserId} AND status = 'awaiting_release'
          ORDER BY release_at ASC
          LIMIT 200
        `);
        return r.rows as unknown as PreorderRow[];
      } catch (err) {
        if (missingPreorderSchema(err)) return [];
        throw err;
      }
    },
    async recordReservation(input) {
      try {
        const r = await dbLike.execute(sql`
          INSERT INTO product_preorders
            (id, rail, product_id, product_title, order_ref, order_id, shop_id,
             buyer_user_id, buyer_email, seller_user_id, amount_cents,
             stripe_session_id, release_at, status, requires_proof, shipping_address)
          VALUES
            (${input.id}, ${input.rail}, ${input.productId}, ${input.productTitle},
             ${`reserve:${input.id}`}, ${`reserve:${input.id}`}, ${input.shopId ?? null},
             ${input.buyerUserId}, ${input.buyerEmail ?? null}, ${input.sellerUserId ?? null},
             ${input.amountCents}, NULL, ${input.releaseAt.toISOString()},
             'awaiting_proof', true, ${JSON.stringify(input.shippingAddress)}::jsonb)
          ON CONFLICT DO NOTHING
          RETURNING id
        `);
        return r.rows.length > 0;
      } catch (err) {
        if (missingPreorderSchema(err)) return false;
        throw err;
      }
    },
    async listPhysicalForBuyer(buyerUserId) {
      try {
        const r = await dbLike.execute(sql`
          SELECT * FROM product_preorders
          WHERE buyer_user_id = ${buyerUserId} AND requires_proof = true
          ORDER BY created_at DESC
          LIMIT 200
        `);
        return r.rows as unknown as PreorderRow[];
      } catch (err) {
        if (missingPreorderSchema(err)) return [];
        throw err;
      }
    },
    async listPhysicalForSeller(sellerUserId) {
      try {
        const r = await dbLike.execute(sql`
          SELECT * FROM product_preorders
          WHERE seller_user_id = ${sellerUserId} AND requires_proof = true
          ORDER BY created_at DESC
          LIMIT 200
        `);
        return r.rows as unknown as PreorderRow[];
      } catch (err) {
        if (missingPreorderSchema(err)) return [];
        throw err;
      }
    },
    async claimProofUploaded(id, sellerUserId, proofUrl, proofNote, now) {
      const r = await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'proof_ready', proof_url = ${proofUrl}, proof_note = ${proofNote},
            proof_uploaded_at = ${now.toISOString()}, proof_decided_at = NULL,
            updated_at = ${now.toISOString()}
        WHERE id = ${id} AND seller_user_id = ${sellerUserId}
          AND status IN ('awaiting_proof', 'proof_ready', 'proof_rejected')
        RETURNING id
      `);
      return r.rows.length > 0;
    },
    async claimProofRejected(id, buyerUserId, now) {
      const r = await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'proof_rejected', proof_decided_at = ${now.toISOString()},
            updated_at = ${now.toISOString()}
        WHERE id = ${id} AND buyer_user_id = ${buyerUserId} AND status = 'proof_ready'
        RETURNING id
      `);
      return r.rows.length > 0;
    },
    async claimChargePending(id, buyerUserId, sessionId, now) {
      const r = await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'charge_pending', stripe_session_id = ${sessionId},
            proof_decided_at = ${now.toISOString()}, updated_at = ${now.toISOString()}
        WHERE id = ${id} AND buyer_user_id = ${buyerUserId} AND status = 'proof_ready'
        RETURNING id
      `);
      return r.rows.length > 0;
    },
    async claimCharged(id, now) {
      const r = await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'in_production', charged_at = ${now.toISOString()},
            updated_at = ${now.toISOString()}
        WHERE id = ${id} AND status = 'charge_pending'
        RETURNING id
      `);
      return r.rows.length > 0;
    },
    async claimCancelledFrom(id, from, now) {
      const inList = sql.join(from.map((s) => sql`${s}`), sql`, `);
      const r = await dbLike.execute(sql`
        UPDATE product_preorders
        SET status = 'cancelled', cancelled_at = ${now.toISOString()}, updated_at = ${now.toISOString()}
        WHERE id = ${id} AND status IN (${inList})
        RETURNING id
      `);
      return r.rows.length > 0;
    },
  };
}

/**
 * Which of `productIds` on one rail are UNRELEASED pre-orders right
 * now, and their release instants. Fail-open to an empty map: on a
 * pre-0344 database the columns don't exist, the probe throws, and
 * every line keeps its normal (immediate) delivery — a pre-order can
 * only exist once the columns do, so nothing is lost by the fallback.
 */
export async function unreleasedPreorderReleases(
  dbLike: DbLike,
  rail: PreorderRail,
  productIds: string[],
  now: Date = new Date(),
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  const ids = [...new Set(productIds.filter(Boolean))];
  if (ids.length === 0) return out;
  try {
    const inList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
    const r =
      rail === "shop"
        ? await dbLike.execute(sql`SELECT id, is_preorder, preorder_release_at FROM shop_products WHERE id IN (${inList})`)
        : await dbLike.execute(sql`SELECT id, is_preorder, preorder_release_at FROM store_products WHERE id IN (${inList})`);
    for (const prow of r.rows as Array<Record<string, unknown>>) {
      const state = preorderStateOf(prow);
      if (state.releaseAt && isAwaitingRelease(state, now)) {
        out.set(String(prow["id"]), state.releaseAt);
      }
    }
  } catch (err) {
    if (!missingPreorderSchema(err)) {
      logger.warn({ err, rail }, "[preorders] unreleased-probe failed — lines keep normal delivery");
    }
  }
  return out;
}

let defaultStore: PreorderStore | null = null;
export function getPreorderStore(): PreorderStore {
  if (!defaultStore) defaultStore = createDrizzlePreorderStore(defaultDb as unknown as DbLike);
  return defaultStore;
}

/** Record a paid pre-order line from a settle/flip path. Never throws:
 *  the sale stands whatever this ledger does (the shop-delivery
 *  discipline), and a lost row is reconcilable by (rail, order_ref). */
export async function recordPreorderPurchaseSafely(input: RecordPreorderInput): Promise<boolean> {
  try {
    return await getPreorderStore().recordPurchase(input);
  } catch (err) {
    logger.error(
      { err, rail: input.rail, orderRef: input.orderRef, productId: input.productId },
      "[preorders] record failed (sale stands; reconcile by rail+order_ref)",
    );
    return false;
  }
}

/* ── Release job ─────────────────────────────────────────────────────── */

export interface ReleaseDeps {
  /** Run the rail's own delivery for one claimed row. Returns false
   *  when the delivery leg failed and the claim must be released for
   *  a later retry. */
  deliver(row: PreorderRow): Promise<boolean>;
  /** Tell the buyer their pre-order arrived (the bell door). */
  notify(row: PreorderRow): Promise<void>;
}

export interface ReleaseSummary {
  due: number;
  delivered: number;
  failed: number;
}

/**
 * One release pass: every awaiting row whose release instant has
 * arrived is claimed exactly once; only the claim winner delivers and
 * notifies. A delivery failure releases the claim (the row returns to
 * awaiting) so the next poller tick retries — a buyer is never told
 * "arrived" for a delivery that didn't land, and never delivered
 * twice. Never throws.
 */
export async function releaseDuePreorders(
  store: PreorderStore,
  deps: ReleaseDeps,
  now: Date = new Date(),
  limit = 50,
): Promise<ReleaseSummary> {
  const summary: ReleaseSummary = { due: 0, delivered: 0, failed: 0 };
  let due: PreorderRow[] = [];
  try {
    due = await store.listDue(now, limit);
  } catch (err) {
    logger.error({ err }, "[preorders] release pass could not list due rows");
    return summary;
  }
  summary.due = due.length;
  for (const row of due) {
    try {
      const won = await store.claimDelivered(row.id, now);
      if (!won) continue; // another pass/process owns this one
      let ok = false;
      try {
        ok = await deps.deliver(row);
      } catch (err) {
        logger.error({ err, preorderId: row.id }, "[preorders] delivery leg threw");
        ok = false;
      }
      if (!ok) {
        await store.releaseClaim(row.id).catch((err) =>
          logger.error({ err, preorderId: row.id }, "[preorders] CRITICAL: claim release failed — row claims delivered without delivery"),
        );
        summary.failed++;
        continue;
      }
      summary.delivered++;
      await deps.notify(row).catch((err) =>
        logger.error({ err, preorderId: row.id }, "[preorders] buyer bell failed (delivery stands)"),
      );
    } catch (err) {
      logger.error({ err, preorderId: row.id }, "[preorders] release of one row failed (pass continues)");
      summary.failed++;
    }
  }
  return summary;
}

/* Default delivery legs — each rail's OWN delivery path, nothing new:
   - shop: deliverPaidShopLinesSafely (the paid flip's writer; its
     UNIQUE sale_event_id keeps a release replay exactly-once);
   - storefront: the order row IS the entitlement (the buyer mints a
     fresh delivery token from it at any time) — delivery is flipping
     the order's fulfillment note from the pre-order text to the
     normal "Digital delivery ready." the settle writes. */
export async function deliverClaimedPreorder(row: PreorderRow): Promise<boolean> {
  if (row.rail === "shop") {
    if (!row.shop_id) return false;
    const created = await deliverPaidShopLinesSafely([
      {
        saleEventId: row.order_ref,
        shopId: row.shop_id,
        productId: row.product_id,
        buyerEmail: row.buyer_email,
        buyerUserId: row.buyer_user_id,
        orderId: row.order_id || row.order_ref,
      },
    ]);
    /* created === 0 can mean "already delivered" (a replay whose
       claim was lost) OR "nothing deliverable" (the seller never
       attached a file). Distinguish honestly: a delivery row for
       this sale = delivered; none = the leg failed, keep the claim
       released so a seller fix + later tick can land it. */
    if (created > 0) return true;
    try {
      const r = await defaultDb.execute(sql`
        SELECT id FROM shop_deliveries WHERE sale_event_id = ${row.order_ref} LIMIT 1
      `);
      return r.rows.length > 0;
    } catch {
      return false;
    }
  }
  /* storefront */
  try {
    const r = await defaultDb.execute(sql`
      UPDATE store_orders
      SET fulfillment_note = 'Digital delivery ready.'
      WHERE id = ${row.order_ref}
      RETURNING id
    `);
    return r.rows.length > 0;
  } catch (err) {
    logger.error({ err, preorderId: row.id }, "[preorders] storefront delivery flip failed");
    return false;
  }
}

/** The buyer's "it's here" bell — the same notifyUserEvent door the
 *  normal sale/delivery paths use (bell row always, device ping per
 *  the buyer's prefs). */
export async function notifyPreorderReleased(row: PreorderRow): Promise<void> {
  if (!row.buyer_user_id) return;
  await notifyUserEvent({
    userId: row.buyer_user_id,
    category: "money",
    kind: "preorder_released",
    title: "Your pre-order is here",
    body: `“${row.product_title || "Your pre-order"}” has been released — it's ready in your library now.`,
    link: row.rail === "shop" ? "/library?tab=purchases" : "/store/purchases",
  });
}

/** The job-poller phase: one release pass on the default rails. */
export async function runPreorderReleasePass(now: Date = new Date()): Promise<ReleaseSummary> {
  return releaseDuePreorders(
    getPreorderStore(),
    { deliver: deliverClaimedPreorder, notify: notifyPreorderReleased },
    now,
  );
}

/* ── Cancel before release (full refund) ─────────────────────────────── */

export interface CancelDeps {
  /** Refund the row's payment in full through the rail's Stripe
   *  refund path. Returns 'refunded' when the money went back,
   *  'manual' when this purchase has no card refund rail (support
   *  refunds by hand), and throws on a refund failure. */
  refund(row: PreorderRow): Promise<"refunded" | "manual">;
  /** Rail-side reversal writes after the state flip wins (shop:
   *  rename the sale row refunded_sale; storefront: mark the order
   *  refunded). Best-effort — never throws into the caller. */
  reverseRail(row: PreorderRow): Promise<void>;
}

export type CancelPreorderResult =
  | { ok: true; alreadyCancelled: boolean }
  | { ok: false; code: "NOT_FOUND" | "NOT_OWNER" | "ALREADY_DELIVERED" | "RELEASE_PASSED" | "PREORDER_REFUND_MANUAL" | "REFUND_FAILED"; message: string };

/**
 * Cancel one awaiting pre-order for its buyer, refunding in full.
 * Order of operations (the storefront booking-cancel discipline):
 * money first, state second — the refund runs while the row is still
 * awaiting; only a landed refund may claim the cancellation, so a
 * refund failure leaves the pre-order intact and retryable, and a
 * replayed cancel never refunds twice (the state guard + the refund
 * idempotency key the caller builds from the row id).
 */
export async function cancelPreorderBeforeRelease(
  store: PreorderStore,
  deps: CancelDeps,
  input: { preorderId: string; buyerUserId: string; now: Date },
): Promise<CancelPreorderResult> {
  const row = await store.getById(input.preorderId);
  if (!row) return { ok: false, code: "NOT_FOUND", message: "That pre-order doesn't exist." };
  if (!row.buyer_user_id || row.buyer_user_id !== input.buyerUserId) {
    return { ok: false, code: "NOT_OWNER", message: "That pre-order isn't yours." };
  }
  if (row.status === "cancelled") return { ok: true, alreadyCancelled: true };
  if (row.status === "delivered") {
    return { ok: false, code: "ALREADY_DELIVERED", message: "This pre-order has already been delivered — it can't be cancelled as a pre-order anymore." };
  }
  const releaseAt = row.release_at instanceof Date ? row.release_at : new Date(String(row.release_at));
  if (releaseAt.getTime() <= input.now.getTime()) {
    return { ok: false, code: "RELEASE_PASSED", message: "The release moment has arrived — this order is being delivered and can't be cancelled as a pre-order anymore." };
  }
  let refundOutcome: "refunded" | "manual";
  try {
    refundOutcome = await deps.refund(row);
  } catch (err) {
    logger.error({ err, preorderId: row.id }, "[preorders] cancel refund failed — pre-order left intact");
    return { ok: false, code: "REFUND_FAILED", message: "The refund couldn't be processed just now — your pre-order is unchanged. Try again in a moment." };
  }
  if (refundOutcome === "manual") {
    return { ok: false, code: "PREORDER_REFUND_MANUAL", message: "This pre-order wasn't paid by card, so there's no automatic refund to run — contact support and we'll refund it in full." };
  }
  const won = await store.claimCancelled(row.id, input.now);
  if (!won) {
    /* Lost a race with the release job between the refund and the
       flip: the money is back but the row moved on. Log CRITICAL —
       this is the operator's reconciliation signal, exactly like the
       lip-sync refund gate's documented window. */
    logger.error({ preorderId: row.id }, "[preorders] CRITICAL: refund landed but cancel claim lost (release raced) — reconcile by preorder id");
    return { ok: true, alreadyCancelled: false };
  }
  await deps.reverseRail(row).catch((err) =>
    logger.error({ err, preorderId: row.id }, "[preorders] rail reversal after cancel failed (refund + cancel stand; reconcile by preorder id)"),
  );
  return { ok: true, alreadyCancelled: false };
}

/* ── Physical / made-to-order half (migration 0348) ────────────────────
   The ruling's second charge timing: reserve with NO charge → seller
   uploads a design proof → the buyer's approval FIRES the charge →
   the verified payment puts the piece into production. Rejection
   never charges. Cancelling before the charge moves no money;
   cancelling after it refunds in full through the same refund seam
   the digital cancel rides. Every flip is a status-guarded claim, so
   replays and races resolve exactly once. */

export interface ProofChargeDeps {
  /** Create the payment checkout for an approved proof. Runs ONLY
   *  at approval — never at reserve, never at proof upload. Returns
   *  the session id + the embedded client secret for the buyer. */
  createCharge(row: PreorderRow): Promise<{ sessionId: string; clientSecret: string }>;
  /** Tell the other side what happened (the bell door). */
  notify(row: PreorderRow, event: "proof_ready" | "proof_rejected" | "proof_approved" | "charged" | "cancelled"): Promise<void>;
}

export type ApproveProofResult =
  | { ok: true; sessionId: string; clientSecret: string }
  | { ok: false; code: "NOT_FOUND" | "NOT_OWNER" | "NOT_PHYSICAL" | "BAD_STATE" | "CHARGE_FAILED"; message: string };

/**
 * Buyer approves the design proof — THE charge moment for
 * made-to-order. The charge session is created first (a failed
 * creation leaves the order proof_ready and retryable, nothing
 * charged, nothing flipped); only a created session may claim the
 * charge_pending flip.
 */
export async function approveProofAndCharge(
  store: PreorderStore,
  deps: ProofChargeDeps,
  input: { preorderId: string; buyerUserId: string; now: Date },
): Promise<ApproveProofResult> {
  const row = await store.getById(input.preorderId);
  if (!row) return { ok: false, code: "NOT_FOUND", message: "That pre-order doesn't exist." };
  if (!row.buyer_user_id || row.buyer_user_id !== input.buyerUserId) {
    return { ok: false, code: "NOT_OWNER", message: "That pre-order isn't yours." };
  }
  if (!row.requires_proof) {
    return { ok: false, code: "NOT_PHYSICAL", message: "This pre-order has no design-proof step — it was charged at order." };
  }
  if (row.status !== "proof_ready") {
    return { ok: false, code: "BAD_STATE", message: "There's no design proof waiting for your decision on this order." };
  }
  let charge: { sessionId: string; clientSecret: string };
  try {
    charge = await deps.createCharge(row);
  } catch (err) {
    logger.error({ err, preorderId: row.id }, "[preorders] proof-approval charge creation failed — order left proof_ready");
    return { ok: false, code: "CHARGE_FAILED", message: "The payment couldn't be started just now — nothing was charged. Try again in a moment." };
  }
  const won = await store.claimChargePending(row.id, input.buyerUserId, charge.sessionId, input.now);
  if (!won) {
    logger.error({ preorderId: row.id, sessionId: charge.sessionId }, "[preorders] CRITICAL: charge session created but charge_pending claim lost — reconcile by preorder id");
    return { ok: false, code: "BAD_STATE", message: "This order just changed — refresh and try again." };
  }
  await deps.notify(row, "proof_approved").catch((err) =>
    logger.error({ err, preorderId: row.id }, "[preorders] proof-approved bell failed (charge stands)"),
  );
  return { ok: true, sessionId: charge.sessionId, clientSecret: charge.clientSecret };
}

export type ConfirmProofChargeResult =
  | { ok: true; alreadyCharged: boolean }
  | { ok: false; code: "NOT_FOUND" | "NOT_OWNER" | "BAD_STATE" | "UNPAID"; message: string };

/**
 * Verify the approval charge landed (the house verify-the-session
 * discipline): the caller proves the session paid; only then does
 * the order enter production. Idempotent — a replay on an
 * in_production row answers alreadyCharged without re-verifying.
 */
export async function confirmProofCharge(
  store: PreorderStore,
  deps: { verifyPaid(row: PreorderRow): Promise<boolean>; notify(row: PreorderRow, event: "charged"): Promise<void> },
  input: { preorderId: string; buyerUserId: string; now: Date },
): Promise<ConfirmProofChargeResult> {
  const row = await store.getById(input.preorderId);
  if (!row) return { ok: false, code: "NOT_FOUND", message: "That pre-order doesn't exist." };
  if (!row.buyer_user_id || row.buyer_user_id !== input.buyerUserId) {
    return { ok: false, code: "NOT_OWNER", message: "That pre-order isn't yours." };
  }
  if (row.status === "in_production") return { ok: true, alreadyCharged: true };
  if (row.status !== "charge_pending") {
    return { ok: false, code: "BAD_STATE", message: "This order isn't waiting on a payment." };
  }
  let paid = false;
  try {
    paid = await deps.verifyPaid(row);
  } catch (err) {
    logger.error({ err, preorderId: row.id }, "[preorders] proof-charge verification threw — order left charge_pending");
    paid = false;
  }
  if (!paid) {
    return { ok: false, code: "UNPAID", message: "That payment hasn't completed yet — finish the payment and this will update." };
  }
  const won = await store.claimCharged(row.id, input.now);
  if (!won) return { ok: true, alreadyCharged: true }; // a racing confirm won
  await deps.notify(row, "charged").catch((err) =>
    logger.error({ err, preorderId: row.id }, "[preorders] charged bell failed (production stands)"),
  );
  return { ok: true, alreadyCharged: false };
}

export type RejectProofResult =
  | { ok: true }
  | { ok: false; code: "NOT_FOUND" | "NOT_OWNER" | "BAD_STATE"; message: string };

/** Buyer rejects the design proof. No charge exists and none is
 *  created — the order parks at proof_rejected until the seller
 *  uploads a new proof or the buyer cancels. */
export async function rejectProof(
  store: PreorderStore,
  deps: { notify(row: PreorderRow, event: "proof_rejected"): Promise<void> },
  input: { preorderId: string; buyerUserId: string; now: Date },
): Promise<RejectProofResult> {
  const row = await store.getById(input.preorderId);
  if (!row) return { ok: false, code: "NOT_FOUND", message: "That pre-order doesn't exist." };
  if (!row.buyer_user_id || row.buyer_user_id !== input.buyerUserId) {
    return { ok: false, code: "NOT_OWNER", message: "That pre-order isn't yours." };
  }
  const won = await store.claimProofRejected(row.id, input.buyerUserId, input.now);
  if (!won) {
    return { ok: false, code: "BAD_STATE", message: "There's no design proof waiting for your decision on this order." };
  }
  await deps.notify(row, "proof_rejected").catch((err) =>
    logger.error({ err, preorderId: row.id }, "[preorders] proof-rejected bell failed (rejection stands)"),
  );
  return { ok: true };
}

export interface PhysicalCancelDeps {
  /** Settle the money for a cancel: 'none' when no charge exists to
   *  undo (pre-charge statuses, or an unpaid session the caller
   *  expired), 'refunded' when a paid charge went back in full,
   *  'manual' when a paid order has no card rail to refund through.
   *  Throws on a refund failure. */
  refund(row: PreorderRow): Promise<"refunded" | "manual" | "none">;
}

export type CancelPhysicalResult =
  | { ok: true; alreadyCancelled: boolean; refunded: boolean }
  | { ok: false; code: "NOT_FOUND" | "NOT_OWNER" | "BAD_STATE" | "PREORDER_REFUND_MANUAL" | "REFUND_FAILED"; message: string };

const PHYSICAL_CANCELLABLE: PreorderStatus[] = [
  "awaiting_proof", "proof_ready", "proof_rejected", "charge_pending", "in_production",
];

/**
 * Cancel a made-to-order pre-order. Money discipline mirrors the
 * digital cancel: the money leg runs BEFORE the state flip, so a
 * failed refund leaves the order intact and retryable. Before the
 * charge there is nothing to refund — the refund seam answers
 * 'none' and the flip is the whole cancel.
 */
export async function cancelPhysicalPreorder(
  store: PreorderStore,
  deps: PhysicalCancelDeps,
  input: { preorderId: string; buyerUserId: string; now: Date },
): Promise<CancelPhysicalResult> {
  const row = await store.getById(input.preorderId);
  if (!row) return { ok: false, code: "NOT_FOUND", message: "That pre-order doesn't exist." };
  if (!row.buyer_user_id || row.buyer_user_id !== input.buyerUserId) {
    return { ok: false, code: "NOT_OWNER", message: "That pre-order isn't yours." };
  }
  if (!row.requires_proof) {
    return { ok: false, code: "BAD_STATE", message: "This is a digital pre-order — cancel it from the release cancel door." };
  }
  if (row.status === "cancelled") return { ok: true, alreadyCancelled: true, refunded: false };
  if (!PHYSICAL_CANCELLABLE.includes(row.status)) {
    return { ok: false, code: "BAD_STATE", message: "This order can't be cancelled anymore." };
  }
  let outcome: "refunded" | "manual" | "none";
  try {
    outcome = await deps.refund(row);
  } catch (err) {
    logger.error({ err, preorderId: row.id }, "[preorders] physical cancel refund failed — order left intact");
    return { ok: false, code: "REFUND_FAILED", message: "The refund couldn't be processed just now — your order is unchanged. Try again in a moment." };
  }
  if (outcome === "manual") {
    return { ok: false, code: "PREORDER_REFUND_MANUAL", message: "This order wasn't paid by card, so there's no automatic refund to run — contact support and we'll refund it in full." };
  }
  const won = await store.claimCancelledFrom(row.id, PHYSICAL_CANCELLABLE, input.now);
  if (!won) {
    logger.error({ preorderId: row.id }, "[preorders] CRITICAL: physical cancel money settled but claim lost — reconcile by preorder id");
    return { ok: true, alreadyCancelled: false, refunded: outcome === "refunded" };
  }
  return { ok: true, alreadyCancelled: false, refunded: outcome === "refunded" };
}

/** Bell copy for the physical lifecycle — one door (notifyUserEvent),
 *  addressed to whoever did NOT act: proof events bell the buyer,
 *  decision/charge/cancel events bell the seller. */
export async function notifyPhysicalPreorderEvent(
  row: PreorderRow,
  event: "proof_ready" | "proof_rejected" | "proof_approved" | "charged" | "cancelled",
): Promise<void> {
  const title = row.product_title || "Your made-to-order piece";
  if (event === "proof_ready") {
    if (!row.buyer_user_id) return;
    await notifyUserEvent({
      userId: row.buyer_user_id,
      category: "money",
      kind: "preorder_proof_ready",
      title: "Your design proof is ready",
      body: `The design proof for “${title}” is ready — approve it to start production. Nothing has been charged yet.`,
      link: "/library?tab=purchases",
    });
    return;
  }
  if (!row.seller_user_id) return;
  const copy = {
    proof_rejected: ["Design proof not approved", `The buyer asked for changes on “${title}” — upload a new proof when it's ready. No charge was made.`],
    proof_approved: ["Design proof approved", `The buyer approved the design proof for “${title}” and is completing payment now.`],
    charged: ["Made-to-order payment landed", `Payment for “${title}” is complete — it's in production now.`],
    cancelled: ["Made-to-order order cancelled", `The buyer cancelled “${title}” before it shipped.`],
  } as const;
  const [bellTitle, body] = copy[event];
  await notifyUserEvent({
    userId: row.seller_user_id,
    category: "money",
    kind: `preorder_${event}`,
    title: bellTitle,
    body,
    link: row.rail === "shop" ? "/my-shop" : "/store/dashboard",
  });
}

/** Rail-side reversal writes for a cancelled pre-order (default deps). */
export async function reverseCancelledPreorderRail(row: PreorderRow): Promise<void> {
  if (row.rail === "shop") {
    /* The payment-reversals discipline: a refunded sale stops reading
       as a sale everywhere (analytics / earnings / payouts). */
    await defaultDb.execute(sql`
      UPDATE shop_events
      SET event_type = 'refunded_sale', payment_status = 'refunded'
      WHERE id = ${row.order_ref} AND event_type = 'sale'
    `);
    await defaultDb.execute(sql`
      DELETE FROM shop_deliveries WHERE sale_event_id = ${row.order_ref}
    `);
  } else {
    await defaultDb.execute(sql`
      UPDATE store_orders
      SET status = 'refunded'
      WHERE id = ${row.order_ref} AND status <> 'refunded'
    `);
  }
}
