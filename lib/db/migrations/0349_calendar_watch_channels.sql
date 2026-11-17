-- 0349: calendar sync webhook channel v2 (Final Stack item 10).
-- Migration 0346 shipped two-way Google Calendar sync with a
-- POLL-BASED reconcile: busy times can lag by one reconcile interval.
-- This migration adds the storage for Google watch channels so a
-- change on a connected calendar rings a doorbell instead:
--   * calendar_watch_channels — one row per registered watch channel
--     for a calendar_connections row. The channel TOKEN is stored
--     ONLY as a SHA-256 hash: inbound notifications are verified by
--     hashing the presented token and comparing — the raw token
--     exists only in the watch request to Google and in Google's
--     notification headers, never at rest here.
--   * A channel is a DOORBELL, not a data pipe: Google notifications
--     carry no event data. A verified notification triggers the v1
--     incremental sync (busy pull) for that connection; the poll
--     reconcile keeps running as the fallback for absent/expired
--     channels, so an expired channel degrades to v1 behaviour,
--     never to silence.
-- Two-store check: calendar tables live only in the DATABASE_URL
-- (Neon) store (see 0346) — no Supabase port needed.
-- Idempotent throughout. No BEGIN/COMMIT, no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS calendar_watch_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  user_id uuid NOT NULL,
  channel_id text NOT NULL,
  resource_id text,
  token_hash text NOT NULL,
  calendar_id text NOT NULL DEFAULT 'primary',
  address text,
  status text NOT NULL DEFAULT 'active',
  expires_at timestamptz,
  last_notification_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_watch_channels_status_sane CHECK (status IN ('active', 'expired', 'stopped', 'error'))
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_watch_channels_channel_ux ON calendar_watch_channels (channel_id);
CREATE INDEX IF NOT EXISTS calendar_watch_channels_connection_idx ON calendar_watch_channels (connection_id, status);
CREATE INDEX IF NOT EXISTS calendar_watch_channels_expires_idx ON calendar_watch_channels (expires_at);
