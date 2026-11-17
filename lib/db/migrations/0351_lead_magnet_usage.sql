-- 0351: lead_magnet_usage — the durable counter behind the public
-- free lead-magnet tools (Final Stack item 12; goal
-- free-lead-magnet-tools-bounded: "free analyses are measured CAC,
-- not a giveaway").
--
-- WHY THIS FILE EXISTS: the hook/title analyzers live behind
-- sign-in (POST /api/analyze-hook charges 75 Visual Bucs;
-- title-studio charges 100). The lead-magnet surface
-- (POST /api/free-tools/hook-check, POST /api/free-tools/title-check,
-- GET /api/free-tools/usage) gives signed-out visitors a small,
-- HARD-CAPPED number of free instant checks — 3 per visitor per UTC
-- day, one shared pool across both tools — then an honest
-- sign-up door. A cap that resets whenever the process restarts is
-- not a cap, so the count is durable: one row per (UTC day, visitor
-- key), incremented with a single atomic INSERT … ON CONFLICT DO
-- UPDATE … RETURNING, exactly the ai_router_budget_counters shape
-- (migration 0343, Stack 20 item 11).
--
-- WHY ITS OWN TABLE (not a reuse of ai_router_budget_counters):
-- that table is the AI router's budget/cost bookkeeping — its rows
-- are router-answered requests keyed "user:<id>" / "tier:<id>".
-- Lead-magnet rows are acquisition metering keyed by an anonymous
-- visitor hash; mixing them would corrupt the router's budget
-- audits. This table follows the same pattern in its own namespace.
--
--   lead_magnet_usage  one row per (UTC day, visitor key):
--                      day_key is the UTC day (YYYY-MM-DD);
--                      visitor_key is "visitor:<sha256 hex prefix>"
--                      of the request IP (the raw IP is never
--                      stored); count is the number of free checks
--                      that visitor has used that day, across BOTH
--                      free tools (one shared pool). The composite
--                      primary key makes the increment atomic — two
--                      processes can never lose each other's counts,
--                      and a restart picks the cap up exactly where
--                      the last process left it.
--
-- This table is written ONLY through the api-server's drizzle `db`
-- (DATABASE_URL / Neon) — no Supabase admin path, so no Supabase
-- port is owed (the 0342/0343 precedent).
--
-- Failure posture is fail-CLOSED to the in-process mirror, never
-- fail-open past the cap: if this table is missing (migration not
-- yet applied) the DB store reports unavailable and the route's
-- in-memory mirror still enforces the same daily cap for the life
-- of the process (lib/lead-magnet-db.ts). The free tier can degrade
-- to per-process counting; it can never degrade to unlimited.
--
-- Idempotent: safe to run on every boot.

CREATE TABLE IF NOT EXISTS lead_magnet_usage (
  day_key     text NOT NULL,
  visitor_key text NOT NULL,
  count       integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day_key, visitor_key)
);
