import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { logger } from "./logger";

let _adminClient: SupabaseClient | null = null;

export function getSupabaseAdmin(): SupabaseClient {
  const url = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"];
  const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];

  if (!url) {
    throw new Error("SUPABASE_URL is not configured. Add it to Replit Secrets.");
  }
  if (!serviceRoleKey) {
    throw new Error(
      "Missing SUPABASE_SERVICE_ROLE_KEY. Add it to Replit Secrets so Stripe payments can update credits securely."
    );
  }

  if (!_adminClient) {
    _adminClient = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    logger.info("Supabase admin client initialised (service role)");
  }
  return _adminClient;
}

/**
 * The ONE atomic credit increment: the `increment_credits` RPC
 * (supabase/migrations/0062) — UPDATE ... SET credits = credits + n
 * inside Postgres, creating the profile row when none exists (the
 * RPC's own insert path). Every balance credit in the codebase lands
 * through here, so two concurrent grants/refunds can never lose an
 * update to a read-modify-write race.
 *
 * There is NO fallback. If the RPC is missing, this throws loudly —
 * the old silent fallback to read-modify-write (hole-hunt Dec 8, 2026,
 * finding A2) meant an un-migrated environment quietly re-opened the
 * exact lost-update race the RPC exists to close. A loud failure is
 * recoverable; a silently racy write is not.
 *
 * Returns { oldCredits, newCredits, created } — `created` reports the
 * RPC's insert path (old balance 0 AND the row did not exist is not
 * distinguishable from an existing zero-balance row in the RPC's
 * return, so it is always false here; no caller depends on it).
 */
async function applyCreditIncrement(
  userId: string,
  creditsToAdd: number,
): Promise<{ oldCredits: number; newCredits: number; created: boolean }> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc("increment_credits", {
    p_user_id: userId,
    p_amount: creditsToAdd,
  });
  if (error) {
    const msg = error.message ?? "";
    if (/function.*increment_credits.*does not exist/i.test(msg) || /PGRST202/i.test(msg)) {
      throw new Error(
        "increment_credits RPC is missing — run supabase/migrations/0062 in Supabase. " +
          "Refusing to write credits non-atomically (no read-modify-write fallback).",
      );
    }
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.new_credits !== "number") {
    throw new Error(`increment_credits returned unexpected shape: ${JSON.stringify(data)}`);
  }
  logger.info(
    { userId, creditsToAdd, oldCredits: row.old_credits, newCredits: row.new_credits },
    "applyCreditIncrement: credits incremented atomically via RPC",
  );
  return { oldCredits: row.old_credits ?? 0, newCredits: row.new_credits, created: false };
}

/**
 * Add credits to a user's profile — ATOMICALLY, via the increment_credits
 * RPC (see applyCreditIncrement). Kept under its historical name because
 * many call sites import it; the read-modify-write body it used to carry
 * (hole-hunt A2: refunds/payouts racing spends and silently losing
 * updates) is deleted. Creates the profile row if it does not already
 * exist (the RPC's insert path). Throws on any error.
 */
export async function addCreditsToProfile(
  userId: string,
  creditsToAdd: number
): Promise<{ oldCredits: number; newCredits: number; created: boolean }> {
  return applyCreditIncrement(userId, creditsToAdd);
}

/**
 * Atomically add credits to a user's profile via the increment_credits
 * RPC. Same implementation as addCreditsToProfile (both names are kept:
 * purchase paths adopted this name when the RPC landed). The former
 * silent fallback to read-modify-write when the RPC was missing is
 * REMOVED — a missing RPC now throws loudly (hole-hunt A2).
 */
export async function addCreditsAtomic(
  userId: string,
  creditsToAdd: number,
): Promise<{ oldCredits: number; newCredits: number; created: boolean }> {
  return applyCreditIncrement(userId, creditsToAdd);
}
