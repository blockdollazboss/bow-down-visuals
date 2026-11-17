-- 0065 (Supabase port of lib/db migration 0352): artist_vaults.model_url
-- + model_path — the creator 3D-model install path (Final Stack lane 13).
--
-- ⚠️ SUPABASE PORT — OWED AT PUSH. DO NOT SKIP.
--
-- artist_vaults lives in BOTH stores (the Nov 11, 2026 two-store
-- split): the boot migration runner maintains the DATABASE_URL
-- database only. This file is the port for the Supabase project
-- vnqddzdlvoasfdxarmzs (shared by staging AND production).
--
-- HOW PORTS RUN HERE (the established route — Nov 11, 2026 referral
-- repair, browser task 11491dc5): a human/agent browser task opens
-- the Supabase SQL editor for project vnqddzdlvoasfdxarmzs
-- (org blockdollazboss), verifies the project ref FIRST, and runs
-- this file's ALTER statements verbatim. Code lanes do not run
-- ports against the live store; join24 (migrations 0340/0341)
-- owed no port because those created NEW tables only — this lane
-- ALTERs an existing shared table, so the port is owed.
--
-- Without this port, the Supabase store's artist_vaults has no
-- model_url column and any PostgREST read/write naming it fails
-- there silently (the referrals split-brain failure shape).
--
-- Idempotent: ADD COLUMN IF NOT EXISTS re-runs as a no-op.

ALTER TABLE artist_vaults ADD COLUMN IF NOT EXISTS model_url text;
ALTER TABLE artist_vaults ADD COLUMN IF NOT EXISTS model_path text;
