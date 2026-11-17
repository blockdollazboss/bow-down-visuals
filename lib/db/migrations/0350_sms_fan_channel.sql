-- 0350: SMS fan channel (Final Stack item 11) — phone capture with a
-- recorded opt-in, STOP/opt-out handling, and text campaigns beside
-- the email channel on the SAME fan lists (email_lists).
--   * sms_subscribers — one row per (list, phone), phone in E.164.
--     The consent record is on the row: consent_at + consent_source +
--     consent_text (the exact opt-in wording the fan agreed to).
--     opted_out_at / opt_out_source stamp an opt-out; an opted-out
--     row is excluded from every audience, like an unsubscribed
--     email subscriber.
--   * sms_consent_events — append-only audit of opt_in / re_opt_in /
--     opt_out transitions, the history a compliance question is
--     answered from.
--   * sms_campaigns — the text mirror of email_campaigns. Status is
--     server-owned; while the channel is not configured (activation
--     line: live texting needs the owner's paid provider upgrade +
--     A2P registration) rows can only ever be drafts — the send door
--     refuses honestly and stamps nothing.
-- Two-store check: email_lists / email_subscribers are written only
-- through drizzle into the DATABASE_URL (Neon) store (routes/generate/
-- email-list.ts + lib/email-*) — no Supabase-admin writers exist for
-- them in the tree — so this migration needs no Supabase port.
-- Idempotent throughout. No BEGIN/COMMIT, no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS sms_subscribers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL REFERENCES email_lists(id) ON DELETE cascade,
  phone text NOT NULL,
  name text,
  source text NOT NULL DEFAULT 'landing',
  consent_at timestamptz NOT NULL,
  consent_source text NOT NULL,
  consent_text text NOT NULL,
  opted_out_at timestamptz,
  opt_out_source text,
  subscribed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sms_subscribers_list_phone_ux ON sms_subscribers (list_id, phone);
CREATE INDEX IF NOT EXISTS sms_subscribers_phone_idx ON sms_subscribers (phone);

CREATE TABLE IF NOT EXISTS sms_consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscriber_id uuid NOT NULL REFERENCES sms_subscribers(id) ON DELETE cascade,
  list_id uuid NOT NULL,
  phone text NOT NULL,
  kind text NOT NULL,
  source text NOT NULL,
  consent_text text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_consent_events_kind_sane CHECK (kind IN ('opt_in', 're_opt_in', 'opt_out'))
);
CREATE INDEX IF NOT EXISTS sms_consent_events_subscriber_idx ON sms_consent_events (subscriber_id, created_at);
CREATE INDEX IF NOT EXISTS sms_consent_events_phone_idx ON sms_consent_events (phone);

CREATE TABLE IF NOT EXISTS sms_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL REFERENCES email_lists(id) ON DELETE cascade,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  recipient_count integer NOT NULL DEFAULT 0,
  delivered_count integer NOT NULL DEFAULT 0,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_campaigns_status_sane CHECK (status IN ('draft', 'queued', 'sending', 'sent', 'failed'))
);
CREATE INDEX IF NOT EXISTS sms_campaigns_list_idx ON sms_campaigns (list_id, created_at);
