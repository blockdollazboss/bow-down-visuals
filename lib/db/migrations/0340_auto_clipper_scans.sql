-- 0340: auto_clipper_scans — the Auto-Clipper long-scan record
-- (auto-clipper step 2, lane stack1600/ac-step2-scan).
--
-- WHY THIS FILE EXISTS: the Auto-Clipper scan is a durable
-- background job (rail 'auto-clipper-scan' on generation_jobs,
-- 0335) that reads HOURS of stream audio: fetch the audio,
-- transcribe it in chunks with word timings, listen for loud
-- moments, then score the whole transcript in windows. The scan's
-- own record — the source it read, the word-timed transcript it
-- produced, the moments it found, and the charge it reserved —
-- needs a home of its own, separate from the job row:
--
--  - the transcript persists here so a Quick Find re-ask (step 3)
--    searches the stored words instead of re-transcribing (and
--    re-paying the provider) — the transcript is the expensive
--    artifact of the scan;
--  - the moments persist here so the member's list and the scan
--    detail read one record whether or not the job row is still
--    inside its 2h TTL;
--  - the credit block (creator name + canonical source URL,
--    captured at resolve time) rides here — attribution reads
--    from this record end-to-end, and an uncaptured source is
--    honest nulls ("source unknown"), never a guessed name;
--  - the charge fields follow the house CA pattern: the reserved
--    price, the charge's idempotency key, and the exactly-once
--    refund claim (credits_refunded), claimed in this row and in
--    the job row before any refund moves — a failed scan and an
--    EMPTY find both refund in full, exactly once.
--
-- Fresh CREATE (no legacy table to reconcile): every statement
-- is IF NOT EXISTS, safe to re-run as a no-op. No BEGIN/COMMIT,
-- no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS auto_clipper_scans (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  source_kind text NOT NULL,
  source_url text,
  source_title text NOT NULL,
  source_creator text,
  duration_sec integer NOT NULL,
  status text NOT NULL DEFAULT 'running',
  stage text NOT NULL DEFAULT 'fetching-audio',
  transcript jsonb,
  moments jsonb NOT NULL DEFAULT '[]'::jsonb,
  credit jsonb NOT NULL DEFAULT '{"creatorName": null, "sourceUrl": null}'::jsonb,
  price_vb integer NOT NULL,
  credits_charged integer NOT NULL DEFAULT 0,
  charge_key text,
  credits_refunded boolean NOT NULL DEFAULT false,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auto_clipper_scans_user_idx ON auto_clipper_scans (user_id);

CREATE INDEX IF NOT EXISTS auto_clipper_scans_created_idx ON auto_clipper_scans (created_at);
