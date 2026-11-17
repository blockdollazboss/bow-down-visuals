-- 0346: two-way external calendar sync for bookings — Google-only v1
-- (Stack 20, item 7). Native booking is real (0224 service_bookings);
-- this migration adds the Google Calendar half:
--   * calendar_connections — one row per creator (auth user): the
--     Google OAuth grant. Tokens are stored AES-256-GCM ENCRYPTED via
--     the tree's existing helper (api-server lib/social-crypto.ts,
--     SOCIAL_TOKEN_KEY) — never plaintext, never logged.
--   * calendar_event_links — one row per booking order: which Google
--     event mirrors it and the VISIBLE sync state (synced / pending /
--     failed / deleted + last error). A failed sync is a state on the
--     booking, never a silent success.
--   * calendar_busy_ranges — the creator's external busy times pulled
--     from Google freebusy on the poll-based reconcile cadence (the
--     existing job-poller; NO webhook channel in v1). These ranges
--     block Bow Down slots: external busy wins, never double-book.
-- Two-store check: bookings write through drizzle/raw SQL into the
-- DATABASE_URL (Neon) store only — store_orders / service_bookings
-- have no Supabase-admin writers in the tree — so this migration
-- needs no Supabase port.
-- Idempotent throughout. No BEGIN/COMMIT, no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS calendar_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  profile_id uuid,
  provider text NOT NULL DEFAULT 'google',
  google_email text,
  calendar_id text NOT NULL DEFAULT 'primary',
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  scopes text,
  status text NOT NULL DEFAULT 'connected',
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_connections_status_sane CHECK (status IN ('connected', 'disconnected', 'error')),
  CONSTRAINT calendar_connections_provider_sane CHECK (provider IN ('google'))
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_connections_user_provider_ux ON calendar_connections (user_id, provider);
CREATE INDEX IF NOT EXISTS calendar_connections_profile_idx ON calendar_connections (profile_id);

CREATE TABLE IF NOT EXISTS calendar_event_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  connection_id uuid,
  profile_id uuid NOT NULL,
  product_id uuid,
  google_event_id text,
  sync_status text NOT NULL DEFAULT 'pending',
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_event_links_status_sane CHECK (sync_status IN ('synced', 'pending', 'failed', 'deleted'))
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_event_links_order_ux ON calendar_event_links (order_id);
CREATE INDEX IF NOT EXISTS calendar_event_links_profile_idx ON calendar_event_links (profile_id, sync_status);
CREATE INDEX IF NOT EXISTS calendar_event_links_event_idx ON calendar_event_links (google_event_id);

CREATE TABLE IF NOT EXISTS calendar_busy_ranges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  range_start timestamptz NOT NULL,
  range_end timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_busy_ranges_sane CHECK (range_end > range_start)
);
CREATE INDEX IF NOT EXISTS calendar_busy_ranges_profile_idx ON calendar_busy_ranges (profile_id, range_start);
CREATE INDEX IF NOT EXISTS calendar_busy_ranges_connection_idx ON calendar_busy_ranges (connection_id);
