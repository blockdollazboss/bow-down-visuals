-- 0345: discord_role_sync — membership tier → Discord role sync
-- (Stack 20 item 2, from stack29-next10-board.md line 671).
--
-- When a fan's membership tier changes, the site bot grants/revokes
-- the matching role in the creator's Discord server automatically.
-- This migration carries the three records that feature needs:
--
--   user_discord_links      one row per site user who linked a
--                           Discord account. The link is proven with
--                           a short-lived code the bot DMs to the
--                           claimed Discord account (only the code's
--                           SHA-256 hash is stored; the plaintext code
--                           transits the DM only). link_state is
--                           'pending' until the code is confirmed,
--                           then 'linked'. last_sync_* records the
--                           honest outcome of the most recent role
--                           sync for this link — 'not_connected' when
--                           the bot cannot act (no token / missing
--                           Manage Roles), never a fake success.
--   discord_tier_roles      the creator's tier → role mapping: one
--                           Discord role id per fan tier, in one
--                           guild (the creator's bot-config guild,
--                           or the site guild when unset).
--   discord_role_sync_queue durable sync intents. Membership writes
--                           enqueue a row; the job-poller drains the
--                           queue and a reconcile pass re-enqueues
--                           every linked member pair so missed events
--                           (including read-time expiries, which have
--                           no write event) self-heal.
--   discord_role_sync_state per (fan, creator) record of the role
--                           ids the bot has ACTUALLY applied, plus
--                           the last honest sync status. The drain
--                           diffs desired roles (from live membership
--                           rows) against this applied set.
--
-- Two-store check: fan_members / fan_tiers / discord_bot_config are
-- written ONLY through the api-server's drizzle `db` (DATABASE_URL /
-- Neon) — routes/generate/memberships.ts and routes/discord-bot.ts
-- use drizzle exclusively, and the Supabase admin client
-- (lib/supabase-admin.ts) touches profiles/credits only. The new
-- tables follow the same rail, so no Supabase port is owed.
--
-- Idempotent: CREATE TABLE / CREATE [UNIQUE] INDEX IF NOT EXISTS
-- re-run as no-ops once in place. No BEGIN/COMMIT, no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS user_discord_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  discord_user_id text NOT NULL,
  discord_username text,
  link_state text NOT NULL DEFAULT 'pending',
  link_code_hash text,
  link_code_expires_at timestamptz,
  linked_at timestamptz,
  last_sync_at timestamptz,
  last_sync_status text,
  last_sync_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS user_discord_links_user_ux
  ON user_discord_links (user_id);

CREATE UNIQUE INDEX IF NOT EXISTS user_discord_links_discord_ux
  ON user_discord_links (discord_user_id);

CREATE TABLE IF NOT EXISTS discord_tier_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_user_id uuid NOT NULL,
  tier_id uuid NOT NULL,
  guild_id text NOT NULL,
  discord_role_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS discord_tier_roles_tier_ux
  ON discord_tier_roles (tier_id);

CREATE INDEX IF NOT EXISTS discord_tier_roles_creator_idx
  ON discord_tier_roles (creator_user_id);

CREATE TABLE IF NOT EXISTS discord_role_sync_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fan_user_id uuid NOT NULL,
  creator_user_id uuid NOT NULL,
  reason text NOT NULL DEFAULT 'membership_change',
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS discord_role_sync_queue_pending_idx
  ON discord_role_sync_queue (status, created_at);

CREATE INDEX IF NOT EXISTS discord_role_sync_queue_pair_idx
  ON discord_role_sync_queue (fan_user_id, creator_user_id);

CREATE TABLE IF NOT EXISTS discord_role_sync_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fan_user_id uuid NOT NULL,
  creator_user_id uuid NOT NULL,
  guild_id text,
  applied_role_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_status text NOT NULL DEFAULT 'pending',
  last_error text,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS discord_role_sync_state_pair_ux
  ON discord_role_sync_state (fan_user_id, creator_user_id);

CREATE INDEX IF NOT EXISTS discord_role_sync_state_fan_idx
  ON discord_role_sync_state (fan_user_id);
