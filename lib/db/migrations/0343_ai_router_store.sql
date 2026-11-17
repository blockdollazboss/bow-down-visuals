-- 0343: ai_router_store — the durable home for the AI router's
-- per-day budget counters and its cost ledger (Stack 20 item 11,
-- landing the ai-router lane's named follow-on #1).
--
-- WHY THIS FILE EXISTS: artifacts/api-server/src/lib/ai-router.ts
-- routes chat/operator traffic cheap-first (Groq → Gemini Flash
-- Lite → OpenRouter free → paid Sol behind the paidCreation flag →
-- local FAQ) and meters it two ways: per-user / per-tier daily
-- budget counters, and one cost-ledger entry per routed request.
-- Both shipped behind seams (setAiRouterBudgetStore() /
-- setAiCostLedgerSink()) with process-local defaults — an
-- InMemoryAiRouterBudgetStore whose counters reset on every
-- restart (budgets re-open mid-day after a deploy) and a 500-entry
-- ring-buffer ledger sink whose history evaporates with the
-- process. This migration creates the two tables the DB-backed
-- implementations (lib/ai-router-db.ts, plugged in at boot from
-- src/index.ts) persist through:
--
--   ai_router_budget_counters  one row per (UTC day, counter key):
--                              day_key is the router's UTC day
--                              (YYYY-MM-DD), counter_key is the
--                              router's own key ("user:<identity>"
--                              or "tier:<tier-id>"), count is the
--                              number of answered requests recorded
--                              for that pair. The composite primary
--                              key makes the increment a single
--                              atomic INSERT … ON CONFLICT DO UPDATE
--                              … RETURNING — two processes can never
--                              lose each other's increments.
--   ai_cost_ledger_entries     one row per routed request, carrying
--                              the AiCostLedgerEntry shape verbatim:
--                              the router-stamped timestamp, the
--                              member id or "anon", the calling
--                              action, the answering tier / provider
--                              / model, the estimated provider cost
--                              in USD (double precision — the paid
--                              tier's figure is a token-count
--                              estimate, flagged by cost_is_estimate;
--                              free tiers record their true $0), and
--                              the Visual Bucs the caller charged.
--                              Append-only: rows are never updated.
--
-- These tables are written ONLY through the api-server's drizzle
-- `db` (DATABASE_URL / Neon) — no route or lib reads or writes them
-- through the Supabase PostgREST client, so no Supabase port is
-- owed (the Game-Bucs precedent, migration 0342).
--
-- Router bookkeeping is fail-open end to end: if these tables are
-- missing (migration not yet applied) the DB store reads as zero
-- usage and writes no-op, so a lagging database degrades to the
-- in-memory behavior and can never break or block a reply.
--
-- Idempotent: CREATE TABLE / CREATE INDEX IF NOT EXISTS re-run as
-- no-ops once in place. No BEGIN/COMMIT, no CONCURRENTLY.

CREATE TABLE IF NOT EXISTS ai_router_budget_counters (
  day_key     text NOT NULL,
  counter_key text NOT NULL,
  count       integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day_key, counter_key)
);

CREATE TABLE IF NOT EXISTS ai_cost_ledger_entries (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_timestamp             timestamptz NOT NULL,
  user_id                     text NOT NULL,
  action                      text NOT NULL,
  tier                        text NOT NULL,
  provider                    text NOT NULL,
  model                       text NOT NULL DEFAULT '',
  estimated_provider_cost_usd double precision NOT NULL DEFAULT 0,
  cost_is_estimate            boolean NOT NULL DEFAULT false,
  vb_charged                  integer NOT NULL DEFAULT 0,
  recorded_at                 timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_cost_ledger_entries_timestamp_idx
  ON ai_cost_ledger_entries (entry_timestamp);

CREATE INDEX IF NOT EXISTS ai_cost_ledger_entries_user_idx
  ON ai_cost_ledger_entries (user_id, entry_timestamp);

CREATE INDEX IF NOT EXISTS ai_cost_ledger_entries_action_idx
  ON ai_cost_ledger_entries (action, entry_timestamp);
