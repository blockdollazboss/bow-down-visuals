-- 0342: game_bucs_link — the Crownfall Run (Unreal) real-Bucs layer's
-- server record (Stack D §7, owner-approved Nov 16, 2026).
--
-- The downloadable game links to a member's account with a device
-- code (no password ever typed into the game), then sends SIGNED run
-- receipts; the server — never the game — computes what a run pays
-- from its own reward table, capped per run and by the shared weekly
-- quest pool (lib/quest-pool). A second shop shelf sells skins and
-- Second Wind charges for real Bucs against the same ledger.
--
--   game_links      one row per linked install: who it belongs to,
--                   the install id, the SHA-256 hash of the install
--                   token (the plaintext token is handed to the game
--                   exactly once and never stored), the per-install
--                   HMAC signing secret (server-held — the server
--                   needs it to verify receipts and sign grants),
--                   created / last-used / revoked timestamps.
--   game_link_codes the short-lived (10-minute) device codes. A code
--                   is created by the game bound to an install id,
--                   redeemed by the signed-in member on /link-game
--                   (redemption creates the game_links row), and the
--                   game's poll collects the credentials EXACTLY
--                   ONCE: token_plain transits this row between
--                   redemption and that first poll and is wiped in
--                   the same write that stamps delivered_at.
--   game_receipts   one row per run UUID (UNIQUE — a run pays once,
--                   ever; a re-sent receipt returns the stored
--                   result). Milestone ids only — the game never
--                   sends amounts. credited_vb records what the
--                   server actually paid after the per-run cap and
--                   the weekly pool; week_start attributes the
--                   credit to its pool week (the Monday-NY key,
--                   lib/period-anchors) and is the column the pool's
--                   game source sums.
--   game_purchases  one row per second-shelf purchase: the server
--                   price charged, and the grant nonce (UNIQUE) the
--                   signed grant carries — a replayed grant fails on
--                   the spent nonce. Skins are owned forever from
--                   these rows; Second Wind rows are consumable
--                   charges the game burns locally.
--
-- These tables are written ONLY through the api-server's drizzle
-- `db` (DATABASE_URL / Neon) — no route reads or writes them through
-- the Supabase PostgREST client, so no Supabase port is owed.
--
-- Idempotent: CREATE TABLE / CREATE [UNIQUE] INDEX IF NOT EXISTS
-- re-run as no-ops once in place. No BEGIN/COMMIT, no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS game_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  install_id text NOT NULL,
  token_hash text NOT NULL,
  signing_secret text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS game_links_token_hash_idx
  ON game_links (token_hash);

CREATE INDEX IF NOT EXISTS game_links_user_idx
  ON game_links (user_id, created_at);

CREATE INDEX IF NOT EXISTS game_links_install_idx
  ON game_links (install_id);

CREATE TABLE IF NOT EXISTS game_link_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  install_id text NOT NULL,
  user_id uuid,
  link_id uuid,
  token_plain text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  delivered_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS game_link_codes_code_idx
  ON game_link_codes (code);

CREATE INDEX IF NOT EXISTS game_link_codes_install_idx
  ON game_link_codes (install_id, created_at);

CREATE TABLE IF NOT EXISTS game_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_uuid uuid NOT NULL,
  user_id uuid NOT NULL,
  link_id uuid NOT NULL,
  install_id text NOT NULL,
  quest_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  stars integer NOT NULL DEFAULT 0,
  won boolean NOT NULL DEFAULT false,
  floors_cleared integer,
  best_floor integer,
  credited_vb integer NOT NULL DEFAULT 0,
  week_start text NOT NULL,
  balance_after integer,
  pool_remaining_vb integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS game_receipts_run_uuid_idx
  ON game_receipts (run_uuid);

CREATE INDEX IF NOT EXISTS game_receipts_user_week_idx
  ON game_receipts (user_id, week_start, created_at);

CREATE TABLE IF NOT EXISTS game_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  link_id uuid NOT NULL,
  item_id text NOT NULL,
  price_vb integer NOT NULL,
  grant_nonce text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS game_purchases_nonce_idx
  ON game_purchases (grant_nonce);

CREATE INDEX IF NOT EXISTS game_purchases_user_idx
  ON game_purchases (user_id, created_at);
