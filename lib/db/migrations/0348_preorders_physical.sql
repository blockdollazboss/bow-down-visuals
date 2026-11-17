-- 0348: product pre-orders, physical half — made-to-order / physical
-- pre-orders with a design-proof approval step (Final Stack lane 09;
-- census item 9, extending Stack 20's digital pre-orders in 0344).
--
-- Charge timing is pinned by the Oct 27, 2026 owner ruling (in-tree:
-- artifacts/api-server/src/routes/__tests__/preorder-charge-timing.test.ts):
-- DIGITAL pre-orders charge at order; MADE-TO-ORDER charges at
-- DESIGN-PROOF APPROVAL. So a physical pre-order reserves with NO
-- charge, the seller uploads a design proof, and the buyer's approval
-- is the moment the payment checkout is created. Before approval
-- there is no session and no charge; rejection never charges.
--
--   store_products.preorder_proof_required /
--   shop_products.preorder_proof_required
--     The seller's made-to-order switch, meaningful only together
--     with is_preorder on a NON-digital product (store_products kind
--     'merch'; shop_products product_type 'physical'). The routes
--     enforce the pairing (lib/preorders validatePreorderSetting):
--     a non-digital pre-order REQUIRES the proof step, and a digital
--     pre-order may not carry it (digital charges at order).
--
--   product_preorders (widened, no new table)
--     requires_proof   — this row is a physical/made-to-order order.
--     shipping_address — the buyer's delivery address captured at
--       reserve time, in the house shape the jewelry / NFC order
--       rails already use ({street, city, state, zip, country}).
--     proof_url / proof_note / proof_uploaded_at / proof_decided_at
--       — the seller's design proof and the buyer's decision stamp.
--     charged_at       — when the approval charge was verified paid.
--     Status widens with the physical lifecycle:
--       awaiting_proof → proof_ready → charge_pending → in_production
--       proof_ready    → proof_rejected   (buyer rejects: no charge)
--       any pre-charge status / in_production → cancelled
--         (cancel before charge moves no money; cancel after charge
--          refunds in full through the existing preorder refund rail)
--     Digital rows never enter the new statuses, and the release job
--     (status = 'awaiting_release' only) never touches physical rows.
--
-- TWO-STORE CHECK: same tables as 0344 (store_products /
-- shop_products / product_preorders), written ONLY through the
-- api-server's drizzle `db` (DATABASE_URL) — no Supabase port owed,
-- for the reasons recorded in 0344.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS; the status CHECK is dropped
-- IF EXISTS and re-added with the widened set. No BEGIN/COMMIT, no
-- CONCURRENTLY.

ALTER TABLE store_products ADD COLUMN IF NOT EXISTS preorder_proof_required boolean NOT NULL DEFAULT false;
ALTER TABLE shop_products ADD COLUMN IF NOT EXISTS preorder_proof_required boolean NOT NULL DEFAULT false;

ALTER TABLE product_preorders ADD COLUMN IF NOT EXISTS requires_proof boolean NOT NULL DEFAULT false;
ALTER TABLE product_preorders ADD COLUMN IF NOT EXISTS shipping_address jsonb;
ALTER TABLE product_preorders ADD COLUMN IF NOT EXISTS proof_url text;
ALTER TABLE product_preorders ADD COLUMN IF NOT EXISTS proof_note text;
ALTER TABLE product_preorders ADD COLUMN IF NOT EXISTS proof_uploaded_at timestamptz;
ALTER TABLE product_preorders ADD COLUMN IF NOT EXISTS proof_decided_at timestamptz;
ALTER TABLE product_preorders ADD COLUMN IF NOT EXISTS charged_at timestamptz;

ALTER TABLE product_preorders DROP CONSTRAINT IF EXISTS product_preorders_status_check;
ALTER TABLE product_preorders ADD CONSTRAINT product_preorders_status_check
  CHECK (status IN ('awaiting_release', 'delivered', 'cancelled',
                    'awaiting_proof', 'proof_ready', 'charge_pending',
                    'in_production', 'proof_rejected'));

CREATE INDEX IF NOT EXISTS product_preorders_proof_idx
  ON product_preorders (status, requires_proof, created_at);

CREATE INDEX IF NOT EXISTS product_preorders_seller_idx
  ON product_preorders (seller_user_id, created_at);
