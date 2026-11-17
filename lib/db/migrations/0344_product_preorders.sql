-- 0344: product pre-orders — sell a DIGITAL store product before its
-- release day, charged at order, auto-delivered at release
-- (Stack 20 item 1; board stack29-next10-board.md #34).
--
-- Scope is pinned by the in-tree owner ruling (Oct 27, 2026, pinned in
-- artifacts/api-server/src/routes/__tests__/preorder-charge-timing.test.ts):
-- DIGITAL pre-orders charge at order; made-to-order stays OUT. Only
-- digital products may be marked pre-order (store_products kind
-- 'download'/'digital'; shop_products product_type 'digital') — the
-- routes enforce that; these columns stay kind-agnostic so a seller
-- edit can never strand the flag on a non-digital row the release job
-- would refuse.
--
--   store_products.is_preorder / preorder_release_at
--   shop_products.is_preorder / preorder_release_at
--     The seller's switch + the release instant (one UTC instant;
--     clients render it in the viewer's local time). Null release =
--     not a pre-order, whatever the flag says (reads compute the
--     state from BOTH, like product drops compute from status+time).
--
--   product_preorders
--     One row per PAID pre-order line, written exactly once by the
--     paid settle/flip of each rail (UNIQUE (rail, order_ref,
--     product_id) is the exactly-once guard — order_ref is the
--     store_orders id on the 'storefront' rail and the shop_events
--     sale id on the 'shop' rail). The row snapshots what the
--     release job needs (buyer, release instant, session id for the
--     cancel-before-release refund) so the job never has to
--     re-derive a sale from checkout state. Status:
--       awaiting_release → delivered   (release job, status-guarded)
--       awaiting_release → cancelled   (buyer cancel before release,
--                                       full refund first)
--     A delivered row is the buyer's durable entitlement record on
--     top of each rail's own delivery row (shop_deliveries on the
--     shop rail; the store_orders row + delivery-token mint on the
--     storefront rail).
--
-- TWO-STORE CHECK: store_products / store_orders / shop_products /
-- shop_events / shop_deliveries are written ONLY through the
-- api-server's drizzle `db` (DATABASE_URL) — verified in-tree:
-- `git grep` for Supabase PostgREST `.from(...)` writes naming any
-- of these tables returns nothing, and the routes that own them
-- (routes/storefront.ts, routes/generate/shops.ts, lib/market-sale,
-- lib/shop-delivery) all write via db.execute/drizzle. The Supabase
-- admin client in-tree serves auth/community surfaces, never these
-- tables. So NO Supabase port of this migration is owed.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS / CREATE TABLE / CREATE
-- INDEX IF NOT EXISTS re-run as no-ops. No BEGIN/COMMIT, no
-- CONCURRENTLY.

ALTER TABLE store_products ADD COLUMN IF NOT EXISTS is_preorder boolean NOT NULL DEFAULT false;
ALTER TABLE store_products ADD COLUMN IF NOT EXISTS preorder_release_at timestamptz;

ALTER TABLE shop_products ADD COLUMN IF NOT EXISTS is_preorder boolean NOT NULL DEFAULT false;
ALTER TABLE shop_products ADD COLUMN IF NOT EXISTS preorder_release_at timestamptz;

CREATE TABLE IF NOT EXISTS product_preorders (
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

CREATE UNIQUE INDEX IF NOT EXISTS product_preorders_rail_order_product_ux
  ON product_preorders (rail, order_ref, product_id);

CREATE INDEX IF NOT EXISTS product_preorders_due_idx
  ON product_preorders (status, release_at);

CREATE INDEX IF NOT EXISTS product_preorders_buyer_idx
  ON product_preorders (buyer_user_id, created_at);
