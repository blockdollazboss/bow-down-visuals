-- 0341: moderation_actions — the enforcement record behind the
-- Moderation and Takedown Rules' ladder (warning → 7-day posting
-- pause → 30-day posting pause → account closure).
--
-- WHY THIS FILE EXISTS: the approved rules were published (the
-- /moderation page) and reporting is fully wired (content_reports,
-- migrations 0174/0337/0339), but the ladder itself had no machinery:
-- an admin could uphold a report and no pause or closure could
-- follow. This table is the durable, append-only record of each
-- human admin's enforcement decision — who acted (allowlist email),
-- when, against whom, and which report prompted it. The member's
-- ladder state is DERIVED from these rows in order (never a stored
-- counter); a pause binds until its pause_ends_at passes, so expiry
-- needs no cron. lift_pause / reopen_account are the restore half,
-- the same reversible discipline as the content-removal rail (0175)
-- and the ban rail. The drizzle schema
-- (lib/db/src/schema/moderation-actions.ts) carries the same shape.
--
-- Numbering note: 0340 belongs to the concurrently-running
-- auto-clipper lane (stack1600/auto-clipper); this lane takes 0341.
--
-- Idempotent: CREATE TABLE / CREATE INDEX IF NOT EXISTS re-run as
-- no-ops once in place. No BEGIN/COMMIT, no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS moderation_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_user_id uuid NOT NULL,
  report_id uuid,
  action text NOT NULL,
  note text,
  admin_email text NOT NULL,
  admin_user_id uuid,
  pause_ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT moderation_actions_action_check
    CHECK (action IN ('warn', 'pause_7d', 'pause_30d', 'lift_pause', 'close_account', 'reopen_account'))
);

CREATE INDEX IF NOT EXISTS moderation_actions_subject_idx
  ON moderation_actions (subject_user_id, created_at);

CREATE INDEX IF NOT EXISTS moderation_actions_report_idx
  ON moderation_actions (report_id);
