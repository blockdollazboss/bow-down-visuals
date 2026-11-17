-- 0347: game_purchase_run — Second Wind's max-1-per-run cap moves
-- server-side (Stack 20 item 18; game-bucs report residual #4).
--
-- Until now the 1-per-run cap on the `second_wind` charge lived
-- ONLY in the game client: the server sold the repeatable charge
-- to any linked install that asked, any number of times. This
-- migration adds the run identifier the purchase route now
-- accepts (optionally — purchases without one behave exactly as
-- before, so the game side can adopt the field on its own
-- schedule):
--
--   game_purchases.run_id  the run UUID the charge was bought
--                          for, when the buyer sent one. NULL on
--                          every pre-0347 row and on any purchase
--                          that arrives without a run id.
--
-- The partial UNIQUE index is the race anchor for the cap: two
-- concurrent buys for the same (user, item, run) cannot both
-- land a row — the loser's ownership write fails and its debit
-- is reversed through the guaranteed refund rail, so a refused
-- second buy never keeps a debit. Rows with no run id are
-- outside the index and stay as repeatable as they always were.
--
-- The run id is a server-side record ONLY: it does NOT enter the
-- signed grant payload, whose canonical form stays exactly
-- JSON.stringify({ itemId, nonce, userId }) per the Stack D §7
-- contract the game side verifies against.
--
-- Written ONLY through the api-server's drizzle `db`
-- (DATABASE_URL / Neon), like every game_purchases write — no
-- Supabase port is owed.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS / CREATE UNIQUE INDEX
-- IF NOT EXISTS re-run as no-ops once in place. No BEGIN/COMMIT,
-- no CONCURRENTLY.

ALTER TABLE game_purchases
  ADD COLUMN IF NOT EXISTS run_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS game_purchases_user_item_run_idx
  ON game_purchases (user_id, item_id, run_id)
  WHERE run_id IS NOT NULL;
