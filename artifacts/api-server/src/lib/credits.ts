import { createHash } from "crypto";
import { logger } from "./logger";
import { getSupabaseAdmin, addCreditsAtomic } from "./supabase-admin";
import { isAdminUserId } from "./admin";
import { recordCreditUsageStrict } from "./payment-record";
import { getUserActiveTeam, deductTeamCredits } from "./teams";
import { db, teamsTable, creditUsageTable } from "@workspace/db";
import { eq, sql, and } from "drizzle-orm";

/**
 * Thrown by deductCredits() when the profile is missing or the balance is
 * below `cost`. Routes translate this into the existing 402
 * { error: "out_of_credits" } response shape.
 */
/**
 * THE spendable balance: `profiles.credits` plus the live (unexpired)
 * bonus pool. This is the one balance definition every surface must use —
 * displays, quotes, affordability pre-checks, and charge returns.
 *
 * Charge-integrity law (Stack400 Lane 4): deductions draw the bonus pool
 * first (deductCredits), so any surface that reads `credits` alone can
 * show an unmoved balance next to a real ledger charge — the ledger and
 * the balance readout disagree and the member was promised an "After"
 * number the system never intended to show. One definition, everywhere:
 * a charge of N always moves THIS number by exactly N.
 */
export function spendableBalance(
  profile: {
    credits?: number | null;
    bonus_credits?: number | null;
    bonus_credits_expires_at?: string | null;
  } | null,
  now: number = Date.now(),
): number {
  if (!profile) return 0;
  const credits = profile.credits ?? 0;
  let bonus = profile.bonus_credits ?? 0;
  if (
    bonus > 0 &&
    profile.bonus_credits_expires_at &&
    new Date(profile.bonus_credits_expires_at).getTime() < now
  ) {
    bonus = 0;
  }
  return credits + bonus;
}

/** One live temporary (bonus) grant segment in a balance composition. */
export interface TemporaryCreditGrant {
  amount: number;
  /** ISO expiry, or null when this temporary segment has no expiry. */
  expiresAt: string | null;
}

/**
 * The composition behind the one spendable total (Stack500 Lane V-bucs,
 * owner ruling Oct 28 2026): permanent Visual Bucs stay separate from
 * temporary Visual Bucs, and the temporary side names when it goes away.
 * This is a DISPLAY/read model only — it never changes charge or spend
 * behaviour; deductions still draw the bonus pool first.
 */
interface CreditBalanceComposition {
  /** Permanent + live temporary — identical to spendableBalance(). */
  total: number;
  permanentCredits: number;
  /** Sum of the live temporary grants only; expired grants never count. */
  temporaryCredits: number;
  /** Live temporary grants, soonest dated expiry first. */
  temporaryGrants: TemporaryCreditGrant[];
  /** The soonest dated temporary expiry and the amount expiring then. */
  soonestTemporaryExpiry: TemporaryCreditGrant | null;
}

function finiteAmount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Compose a balance from permanent credits plus any number of temporary
 * grant segments. A grant is live under the same rule spendableBalance
 * has always used: an expiry strictly before `now` is expired, while a
 * missing or unparseable expiry does not expire the segment.
 */
export function composeCreditBalance(
  permanentCredits: number | null | undefined,
  temporaryGrants: readonly TemporaryCreditGrant[],
  now: number = Date.now(),
): CreditBalanceComposition {
  const permanent = finiteAmount(permanentCredits);
  const live: Array<TemporaryCreditGrant & { expiryMs: number | null }> = [];

  for (const grant of temporaryGrants) {
    const amount = finiteAmount(grant?.amount);
    if (amount <= 0) continue;
    const parsedExpiry =
      grant.expiresAt == null ? Number.NaN : new Date(grant.expiresAt).getTime();
    const hasValidExpiry = Number.isFinite(parsedExpiry);
    if (hasValidExpiry && parsedExpiry < now) continue;
    live.push({
      amount,
      expiresAt: hasValidExpiry ? new Date(parsedExpiry).toISOString() : null,
      expiryMs: hasValidExpiry ? parsedExpiry : null,
    });
  }

  live.sort((a, b) => {
    if (a.expiryMs == null && b.expiryMs == null) return 0;
    if (a.expiryMs == null) return 1;
    if (b.expiryMs == null) return -1;
    return a.expiryMs - b.expiryMs;
  });

  const grants = live.map(({ amount, expiresAt }) => ({ amount, expiresAt }));
  const temporaryCredits = grants.reduce((sum, grant) => sum + grant.amount, 0);
  const soonest = grants.find((grant) => grant.expiresAt != null) ?? null;

  return {
    total: permanent + temporaryCredits,
    permanentCredits: permanent,
    temporaryCredits,
    temporaryGrants: grants,
    soonestTemporaryExpiry: soonest ? { ...soonest } : null,
  };
}

/**
 * Compose the balance for a profiles row. The production bonus store is
 * ONE aggregate pool (`bonus_credits` + `bonus_credits_expires_at`):
 * a new grant refreshes the whole pool's expiry, and the row retains no
 * per-grant expiry history. The truthful composition is therefore the
 * permanent credits plus that pool as a single temporary segment — this
 * adapter never invents grant segments the profile does not store.
 */
export function creditBalanceComposition(
  profile: {
    credits?: number | null;
    bonus_credits?: number | null;
    bonus_credits_expires_at?: string | null;
  } | null,
  now: number = Date.now(),
): CreditBalanceComposition {
  if (!profile) return composeCreditBalance(0, [], now);
  const bonus = finiteAmount(profile.bonus_credits);
  return composeCreditBalance(
    profile.credits,
    bonus > 0
      ? [{ amount: bonus, expiresAt: profile.bonus_credits_expires_at ?? null }]
      : [],
    now,
  );
}

export class OutOfCreditsError extends Error {
  readonly status = 402;
  constructor() {
    super("out_of_credits");
    this.name = "OutOfCreditsError";
  }
}

/**
 * Thrown by deductCredits() when CREDITS_ADMIN_ONLY is set and the user
 * is not an admin. Routes translate this into a 403 response.
 */
export class CreditsDisabledError extends Error {
  readonly status = 403;
  constructor() {
    super("credits_disabled");
    this.name = "CreditsDisabledError";
  }
}

/**
 * Returns true if CREDITS_ADMIN_ONLY is set to "true".
 * When enabled, only admin users (per ADMIN_EMAILS) can spend credits.
 */
function isAdminOnlyMode(): boolean {
  return process.env["CREDITS_ADMIN_ONLY"] === "true";
}

/**
 * Checks if a user is an admin — the shared lib/admin predicate
 * (profile-email lookup against ADMIN_EMAILS, fail-closed).
 */
const isAdminUser = isAdminUserId;

/**
 * Checks if a user has ever received an admin credit grant.
 * Used in admin-only mode to whitelist users the admin has explicitly approved.
 * Note: the credit ledger lives in Render Postgres (not Supabase).
 */
async function hasAdminGrant(userId: string): Promise<boolean> {
  try {
    const rows = await db
      .select({ id: creditUsageTable.id })
      .from(creditUsageTable)
      .where(
        and(
          eq(creditUsageTable.userId, userId),
          eq(creditUsageTable.action, "Admin Credit Grant")
        )
      )
      .limit(1);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Returns true if the user can spend credits.
 * In normal mode: everyone. In admin-only mode (CREDITS_ADMIN_ONLY=true):
 * only admins and users who've received an admin grant.
 */
export async function canUseCredits(userId: string): Promise<boolean> {
  if (!isAdminOnlyMode()) return true;
  if (await isAdminUser(userId)) return true;
  return await hasAdminGrant(userId);
}

/**
 * The user-facing refusal for a credit-pack purchase blocked by the
 * lockdown buy gate below. Honest copy only — never name the internal
 * flag in anything a member can see.
 */
export const CREDIT_PACK_SALES_PAUSED_MESSAGE = "Credit pack sales are paused right now.";

/**
 * Buy gate for credit packs (ruling H-4): while the admin-only lockdown
 * is on, anyone who could not SPEND must not BUY a pack either — buying
 * into a balance you cannot use is a trap, and a pack purchase would
 * otherwise be the one money door the lockdown left open. The predicate
 * mirrors the spend gate exactly (canUseCredits: lockdown off → everyone;
 * lockdown on → admins and admin-grant holders only), so the two gates
 * can never disagree about who passes.
 *
 * Enforced at purchase CREATION on both rails (embedded credit-pack
 * intent, hosted checkout session). Verify/webhook crediting of
 * already-created sessions is deliberately NOT gated: a purchase made
 * before the lockdown flipped must still deliver what was paid for.
 */
export async function canBuyCreditPack(userId: string): Promise<boolean> {
  return canUseCredits(userId);
}

/**
 * Thrown by chargeCredits() when the ledger insert fails after the balance
 * was already deducted. The deduction is rolled back first; this error
 * signals the route to fail loudly (500) instead of silently swallowing
 * the ledger gap. Routes translate this into a generic 500 JSON response.
 */
export class LedgerWriteError extends Error {
  readonly status = 500;
  constructor() {
    super("ledger_write_failed");
    this.name = "LedgerWriteError";
  }
}

/**
 * Deducts `cost` credits from a user's profile.
 *
 * Balances live in Supabase `profiles` — that is the table the auth
 * middleware reads, the UI displays, and every other charge path
 * (runway-clip, thumbnail, pre-production) writes. The Render Postgres
 * behind DATABASE_URL has no profiles table, so a direct UPDATE there
 * throws `relation "profiles" does not exist`.
 *
 * Atomic compare-and-swap via the service-role client (fresh read
 * first, so we never deduct from a stale middleware balance; the write
 * itself is guarded on the values read — see casUpdateProfilePools).
 * Callers needing strict exactly-once semantics for a specific intent
 * should ALSO gate on their own idempotency flag (see chargeCredits).
 *
 * deductCredits returns the new balance; deductCreditsDetailed also
 * reports the pool split. Both throw OutOfCreditsError on missing
 * profile or insufficient balance.
 */
/**
 * The pool split of one debit (temporary-first spend order, stack1100
 * Z1): how much came out of the temporary (bonus) pool and how much out
 * of permanent credits, plus the temporary pool's expiry at the moment
 * of the debit. Recorded on the charge's ledger row (migration 0306)
 * and on the export job row, so a refund restores the SAME pools —
 * see restoreCreditsSplit for the expiry rule.
 */
export interface CreditPoolSplit {
  fromBonus: number;
  fromRegular: number;
  /** ISO expiry of the temporary pool at debit time; null = no expiry. */
  bonusExpiresAt: string | null;
}

interface DeductCreditsResult {
  /** Spendable balance after the deduction (credits + remaining live bonus). */
  balance: number;
  split: CreditPoolSplit;
}

/* ── Atomic pool writes (hole-hunt Dec 8, 2026, finding A1) ─────────────
   The personal balance used to be read-modify-write: SELECT the pools,
   check in JS, then an unconditional absolute UPDATE. Two parallel
   debits both passed on one stale read and the second write overwrote
   the first — debited once, goods twice. The team pool never had this
   hole because its deduction is a single conditional UPDATE
   (lib/teams.ts deductTeamCredits). `profiles` lives in Supabase
   (PostgREST), not Neon, so the equivalent primitive here is a
   compare-and-swap: the UPDATE is guarded on the exact pool values the
   check just read (.eq on every pool column) and returns the updated
   row via .select(). Zero rows back = another write landed first —
   the whole read-check-write cycle retries on fresh values. Bounded
   attempts; on exhaustion the debit throws loudly rather than ever
   writing unguarded. */

interface ProfilePools {
  credits: number;
  bonus: number;
  bonusExpiresAt: string | null;
}

type SupabaseAdminClient = ReturnType<typeof getSupabaseAdmin>;

async function casUpdateProfilePools(
  admin: SupabaseAdminClient,
  userId: string,
  guard: ProfilePools,
  next: ProfilePools,
): Promise<boolean> {
  let query = admin
    .from("profiles")
    .update({
      credits: next.credits,
      bonus_credits: next.bonus,
      bonus_credits_expires_at: next.bonusExpiresAt,
    })
    .eq("id", userId)
    .eq("credits", guard.credits)
    .eq("bonus_credits", guard.bonus);
  query =
    guard.bonusExpiresAt === null
      ? query.is("bonus_credits_expires_at", null)
      : query.eq("bonus_credits_expires_at", guard.bonusExpiresAt);
  const { data, error } = await query.select("credits, bonus_credits");
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

const POOL_CAS_MAX_ATTEMPTS = 5;

/**
 * deductCredits with the pool split surfaced. The deduction itself is
 * exactly deductCredits' (fresh read, bonus pool first, expired bonus
 * treated as zero and cleared); this variant also reports which pools
 * the money physically left, for ledger recording and split-exact
 * refunds/rollbacks.
 *
 * ATOMIC (hole-hunt A1): the write is the CAS guarded update above —
 * two parallel debits can never both pass on one balance. The loser
 * re-reads and either debits the true remaining balance or throws
 * OutOfCreditsError against it.
 */
export async function deductCreditsDetailed(userId: string, cost: number): Promise<DeductCreditsResult> {
  if (!Number.isFinite(cost) || cost <= 0) {
    throw new Error(`deductCredits: invalid cost ${cost}`);
  }
  // Admin-only mode: block users who haven't been explicitly approved
  if (!(await canUseCredits(userId))) {
    logger.warn({ userId, cost }, "[credits] blocked non-whitelisted spend (admin-only mode)");
    throw new CreditsDisabledError();
  }
  const admin = getSupabaseAdmin();
  for (let attempt = 1; attempt <= POOL_CAS_MAX_ATTEMPTS; attempt++) {
    const { data: profile, error: readErr } = await admin
      .from("profiles")
      .select("credits, bonus_credits, bonus_credits_expires_at")
      .eq("id", userId)
      .single();
    if (readErr) {
      logger.warn({ userId, cost, err: readErr.message }, "[credits] failed to read profile for deduction");
      throw new OutOfCreditsError();
    }
    const typed = profile as { credits?: number; bonus_credits?: number; bonus_credits_expires_at?: string | null } | null;
    const current = typed?.credits ?? 0;
    // Bonus pool: spend first, but only if not expired. Expired bonus is
    // treated as zero (and cleared below so it never resurrects).
    let bonus = typed?.bonus_credits ?? 0;
    const bonusExpired = !!typed?.bonus_credits_expires_at && new Date(typed.bonus_credits_expires_at).getTime() < Date.now();
    if (bonusExpired) bonus = 0;
    const total = current + bonus;
    if (total < cost) {
      logger.warn({ userId, cost, current, bonus }, "[credits] insufficient balance");
      throw new OutOfCreditsError();
    }
    const fromBonus = Math.min(bonus, cost);
    const fromRegular = cost - fromBonus;
    const bonusAfter = bonus - fromBonus;
    const creditsAfter = current - fromRegular;
    const guard: ProfilePools = {
      credits: current,
      bonus: typed?.bonus_credits ?? 0,
      bonusExpiresAt: typed?.bonus_credits_expires_at ?? null,
    };
    const next: ProfilePools = {
      credits: creditsAfter,
      bonus: bonusAfter,
      bonusExpiresAt: bonusAfter <= 0 || bonusExpired ? null : guard.bonusExpiresAt,
    };
    let won: boolean;
    try {
      won = await casUpdateProfilePools(admin, userId, guard, next);
    } catch (updateErr) {
      logger.error({ userId, cost, err: (updateErr as Error).message }, "[credits] deduction write failed");
      throw updateErr;
    }
    if (!won) {
      // Another write landed between our read and our guarded update.
      // Retry the whole cycle on fresh values — never write unguarded.
      logger.warn({ userId, cost, attempt }, "[credits] debit lost a balance race — retrying on fresh values");
      continue;
    }
    /* Return the SPENDABLE total after (credits + remaining bonus) — the
       same number every display shows. Returning only the credits column
       made rails report a "creditsRemaining" that ignored the bonus pool
       the charge had just spent from. */
    return {
      balance: creditsAfter + bonusAfter,
      split: {
        fromBonus,
        fromRegular,
        bonusExpiresAt: bonusExpired ? null : (typed?.bonus_credits_expires_at ?? null),
      },
    };
  }
  logger.error({ userId, cost }, "[credits] CRITICAL: debit could not settle after repeated balance races");
  throw new Error(`deductCredits: contention — debit for user ${userId} did not settle after ${POOL_CAS_MAX_ATTEMPTS} attempts`);
}

export async function deductCredits(userId: string, cost: number): Promise<number> {
  return (await deductCreditsDetailed(userId, cost)).balance;
}

/**
 * Restore a refunded/rolled-back debit to the pools it came from.
 *
 * THE EXPIRY RULE: the temporary portion goes back into the bonus pool
 * only while that money can still live there — the pool expiry recorded
 * at debit time is still in the future (or the pool had no expiry). The
 * restored pool keeps the LATER of its current live expiry and the
 * recorded one, so a restore never shortens a live pool. If the
 * recorded expiry has already passed, the temporary portion is restored
 * to PERMANENT credits instead: a refund's value never evaporates with
 * an expired pool. The permanent portion always returns to permanent
 * credits. A stale expired remainder still sitting in the pool columns
 * is treated as zero first (the same normalization deductCredits
 * applies), so a restore never resurrects expired money.
 *
 * Returns how much actually landed back in the bonus pool (0 when the
 * temporary portion diverted to permanent), so the refund's ledger row
 * records the truth.
 */
export async function restoreCreditsSplit(
  userId: string,
  split: CreditPoolSplit,
): Promise<{ restoredToBonus: number }> {
  const fromBonus = Math.max(0, Math.floor(split.fromBonus || 0));
  const fromRegular = Math.max(0, Math.floor(split.fromRegular || 0));
  if (fromBonus <= 0) {
    if (fromRegular > 0) await addCreditsAtomic(userId, fromRegular);
    return { restoredToBonus: 0 };
  }
  const now = Date.now();
  const recordedExpiryMs = split.bonusExpiresAt ? new Date(split.bonusExpiresAt).getTime() : null;
  if (recordedExpiryMs !== null && Number.isFinite(recordedExpiryMs) && recordedExpiryMs <= now) {
    // The pool this money came from has expired — the refund becomes
    // permanent rather than vanishing into a dead pool.
    await addCreditsAtomic(userId, fromBonus + fromRegular);
    return { restoredToBonus: 0 };
  }
  /* The three-column write goes through the same CAS guarded update as
     the debit (hole-hunt A2): a restore racing a spend used to be able
     to overwrite the spend's debit with its stale absolute totals. The
     loser of the race retries on fresh values; the split semantics
     (later-expiry rule, stale-pool normalization) are recomputed from
     the fresh read on every attempt. */
  const admin = getSupabaseAdmin();
  for (let attempt = 1; attempt <= POOL_CAS_MAX_ATTEMPTS; attempt++) {
    const { data: profile, error: readErr } = await admin
      .from("profiles")
      .select("credits, bonus_credits, bonus_credits_expires_at")
      .eq("id", userId)
      .single();
    if (readErr) {
      logger.error({ userId, err: readErr.message }, "[credits] failed to read profile for split restore");
      throw readErr;
    }
    const typed = profile as { credits?: number; bonus_credits?: number; bonus_credits_expires_at?: string | null } | null;
    const currentCredits = typed?.credits ?? 0;
    let currentBonus = typed?.bonus_credits ?? 0;
    const currentExpiry = typed?.bonus_credits_expires_at ?? null;
    const currentExpiryMs = currentExpiry ? new Date(currentExpiry).getTime() : null;
    const currentPoolLive =
      currentBonus > 0 && (currentExpiryMs === null || (Number.isFinite(currentExpiryMs) && (currentExpiryMs as number) > now));
    if (!currentPoolLive) currentBonus = 0;
    // Later expiry wins; a null expiry (never expires) outranks any date.
    let restoredExpiry: string | null;
    if (currentBonus <= 0) {
      restoredExpiry = split.bonusExpiresAt ?? null;
    } else if (currentExpiry === null || split.bonusExpiresAt == null) {
      restoredExpiry = null;
    } else {
      restoredExpiry =
        (currentExpiryMs as number) >= (recordedExpiryMs as number) ? currentExpiry : split.bonusExpiresAt;
    }
    const guard: ProfilePools = {
      credits: currentCredits,
      bonus: typed?.bonus_credits ?? 0,
      bonusExpiresAt: currentExpiry,
    };
    const next: ProfilePools = {
      credits: currentCredits + fromRegular,
      bonus: currentBonus + fromBonus,
      bonusExpiresAt: restoredExpiry,
    };
    let won: boolean;
    try {
      won = await casUpdateProfilePools(admin, userId, guard, next);
    } catch (updateErr) {
      logger.error({ userId, err: (updateErr as Error).message }, "[credits] split restore write failed");
      throw updateErr;
    }
    if (won) return { restoredToBonus: fromBonus };
    logger.warn({ userId, attempt }, "[credits] split restore lost a balance race — retrying on fresh values");
  }
  logger.error({ userId }, "[credits] CRITICAL: split restore could not settle after repeated balance races");
  throw new Error(`restoreCreditsSplit: contention — restore for user ${userId} did not settle after ${POOL_CAS_MAX_ATTEMPTS} attempts`);
}

interface ChargeLedgerRecord {
  action: string;
  projectId?: string | null;
}

interface ChargeCreditsOpts {
  rollbackOnLedgerFailure?: boolean;
  /**
   * Idempotency key for this charge. If a credit_usage row already exists
   * with this key, the charge is skipped and the current balance is returned
   * (idempotent success — safe for client retries). The key is written into
   * the ledger row on success.
   */
  idempotencyKey?: string | null;
  /**
   * Force the deduction from the personal balance, skipping team-pool
   * routing. Use for endpoints where the spend must be personal (e.g.
   * funding a team pool from personal credits).
   */
  personalOnly?: boolean;
}

/**
 * Build the stable idempotency key for a charge: one key per
 * (user, endpoint scope, request-intent), so a double-tap or a client
 * retry of the SAME request can never double-charge.
 *
 * A client-supplied key (the thumbnail-generator pattern: the client
 * generates one key per user intent) wins when present; it is scoped
 * by endpoint + user so a key reused across endpoints or users can't
 * cross-suppress a legitimate charge. Without a client key, the key
 * is derived from a hash of the request intent itself (the validated
 * payload / file bytes hash the caller passes in `intent`) — an
 * identical retry hashes to the identical key.
 *
 * Trade-off of the derived form: a deliberate re-run with byte-identical
 * inputs is treated as the same purchase and is not charged again.
 * That errs on the customer's side (never an overcharge), which is the
 * direction the money rules require.
 */
export function buildChargeIdempotencyKey(
  scope: string,
  userId: string,
  clientKey: unknown,
  intent: unknown,
): string {
  if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
    return `${scope}:${userId}:client:${clientKey.trim()}`;
  }
  const intentJson = typeof intent === "string" ? intent : (JSON.stringify(intent) ?? "");
  const hash = createHash("sha256").update(intentJson).digest("hex").slice(0, 32);
  return `${scope}:${userId}:${hash}`;
}

/**
 * Check whether an idempotency key was already charged. Returns the existing
 * ledger row's id and teamId if found (teamId null = the original charge hit
 * the personal balance), null otherwise. The teamId lets the replay path
 * report the balance of the pool the original charge actually drew from.
 *
 * `lookupFailed` marks the fail-open path: the read itself errored (a
 * lagging DB without the key column), so "no row found" is NOT proven —
 * the caller logs that degradation at error level for keyed charges
 * (Stack400 C-01) instead of silently charging without dedup.
 */
async function findExistingCharge(
  idempotencyKey: string,
): Promise<
  | { found: true; id: string; teamId: string | null }
  | { found: false; lookupFailed: boolean }
> {
  try {
    const [row] = await db
      .select({ id: creditUsageTable.id, teamId: creditUsageTable.teamId })
      .from(creditUsageTable)
      .where(eq(creditUsageTable.idempotencyKey, idempotencyKey))
      .limit(1);
    return row
      ? { found: true, id: row.id, teamId: row.teamId ?? null }
      : { found: false, lookupFailed: false };
  } catch {
    // Table/column missing on a lagging DB — fail open (no dedup) rather
    // than blocking the charge. The caller logs the degradation.
    return { found: false, lookupFailed: true };
  }
}

/**
 * Read a team's current pool balance by id — the same teams-table read the
 * team charge path uses (teams.ts getUserActiveTeam selects the row by id
 * and reads .credits off it). Returns null when the team row is gone or the
 * read fails, so callers can fall back rather than throw.
 */
async function readTeamPoolBalance(teamId: string): Promise<number | null> {
  try {
    const [team] = await db
      .select()
      .from(teamsTable)
      .where(eq(teamsTable.id, teamId))
      .limit(1);
    return team?.credits ?? null;
  } catch {
    return null;
  }
}

/**
 * Read the user's current personal credit balance (fresh, no cache).
 * This is THE balance read the credits rail serves from (requireAuth
 * stamps the same profiles.credits value onto the request); the
 * Cloud Operator's balance tool calls it through getCreditBalance.
 */
type PersonalBalanceProfile = {
  credits?: number;
  bonus_credits?: number;
  bonus_credits_expires_at?: string | null;
} | null;

async function readPersonalBalanceProfile(userId: string): Promise<PersonalBalanceProfile> {
  const admin = getSupabaseAdmin();
  const { data } = await admin
    .from("profiles")
    .select("credits, bonus_credits, bonus_credits_expires_at")
    .eq("id", userId)
    .single();
  return data as PersonalBalanceProfile;
}

async function readPersonalBalance(userId: string): Promise<number> {
  return spendableBalance(await readPersonalBalanceProfile(userId));
}

/** Public balance read for rails that answer "how many Visual Bucs do
 *  I have" (the operator's Tier-0 balance tool). Same read, same
 *  source — never a second balance implementation. */
export async function getCreditBalance(userId: string): Promise<number> {
  return readPersonalBalance(userId);
}

/**
 * The same fresh profile read as getCreditBalance, shaped as the
 * permanent/temporary composition the balance surfaces display. Its
 * `total` is the getCreditBalance number; nothing here charges or
 * spends — it only names what the total is made of and when the
 * temporary part expires.
 */
export async function getCreditBalanceComposition(
  userId: string,
): Promise<CreditBalanceComposition> {
  return creditBalanceComposition(await readPersonalBalanceProfile(userId));
}

/**
 * Charge `cost` credits with a guaranteed ledger trace.
 *
 * Money-integrity path — every charge site must use this instead of calling
 * deductCredits() + fire-and-forget recordCreditUsage() separately. The two
 * writes go to two different databases (Supabase profiles vs Render Postgres
 * credit_usage), so they cannot share a transaction. Instead:
 *
 *  1. Deduct first (throws OutOfCreditsError on insufficient balance — no
 *     ledger entry is written in that case, which is correct).
 *  2. Write the ledger entry strictly (with retries). If it fails, roll the
 *     deduction back and throw LedgerWriteError so the route fails loudly
 *     instead of leaving a balance drop with no ledger trace.
 *
 * Returns the new balance. Throws OutOfCreditsError (402) or
 * LedgerWriteError (500).
 *
 * Pass { rollbackOnLedgerFailure: false } for background-job paths where the
 * value was already delivered (no user request to fail): the deduction then
 * stands and the ledger gap is logged as CRITICAL for manual reconciliation.
 */
export async function chargeCredits(
  userId: string,
  cost: number,
  record: ChargeLedgerRecord,
  opts?: ChargeCreditsOpts,
): Promise<number> {
  // Admin-only mode: block users who haven't been explicitly approved.
  // This check sits BEFORE team-pool handling so team members can't
  // bypass the lockdown by spending from the shared pool.
  if (!(await canUseCredits(userId))) {
    logger.warn({ userId, cost }, "[credits] blocked non-whitelisted spend (admin-only mode)");
    throw new CreditsDisabledError();
  }
  // P0-23 idempotency: if this exact charge already landed, don't charge
  // again — return the current balance as an idempotent success.
  const idempotencyKey = opts?.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await findExistingCharge(idempotencyKey);
    if (!existing.found && existing.lookupFailed) {
      // Fail-open stays (a lagging DB must never block a charge), but a
      // degraded lookup on a KEYED charge means this charge runs with
      // NO dedup — loud, not silent (Stack400 C-01).
      logger.error(
        { userId, cost, action: record.action, idempotencyKey },
        "[credits] idempotency lookup failed — keyed charge proceeding WITHOUT dedup (fail-open)",
      );
    }
    if (existing.found) {
      logger.info({ userId, cost, action: record.action, idempotencyKey }, "[credits] duplicate charge suppressed by idempotency key");
      // A replayed TEAM charge must report the pool balance — that's the
      // balance the original charge returned and the one the client is
      // displaying. If the team is gone or its balance is unreadable, fall
      // back to the personal balance (fail-open, same as the lookup itself).
      if (existing.teamId) {
        const poolBalance = await readTeamPoolBalance(existing.teamId);
        if (poolBalance !== null) return poolBalance;
      }
      return readPersonalBalance(userId);
    }
  }
  // Team pool first (unless forced personal): if the user is an active
  // member of a team, the spend comes from the shared pool — not their
  // personal balance — unless the team's policy allows falling back.
  let teamId: string | null = null;
  let creditsAfter: number;
  /* The personal deduction's pool split (temporary-first order): null
     when the charge drew from a team pool (no bonus pool exists there),
     recorded on the ledger row and used for a split-exact rollback. */
  let chargeSplit: CreditPoolSplit | null = null;
  const useTeamPool = !opts?.personalOnly;
  const activeTeam = useTeamPool ? await getUserActiveTeam(userId) : null;
  if (activeTeam) {
    const tid: string = activeTeam.team.id;
    const poolBalance: number = activeTeam.team.credits;
    const allowFallback: boolean = activeTeam.team.allowPersonalFallback ?? true;
    if (poolBalance >= cost) {
      try {
        teamId = tid;
        creditsAfter = await deductTeamCredits(tid, cost);
      } catch (e) {
        // Race: pool dropped below cost between the check and the deduction.
        // Honor the team's fallback policy instead of silently charging personal.
        if (!allowFallback) throw e;
        logger.warn({ userId, cost, teamId: tid, err: e instanceof Error ? e.message : String(e) }, "[credits] team pool race lost, falling back to personal balance per team policy");
        teamId = null;
        const personal = await deductCreditsDetailed(userId, cost);
        creditsAfter = personal.balance;
        chargeSplit = personal.split;
      }
    } else if (allowFallback) {
      // Pool insufficient and team allows it: explicit (logged) personal fallback.
      logger.info({ userId, cost, teamId: tid, poolBalance }, "[credits] team pool insufficient, using personal balance per team policy");
      const personal = await deductCreditsDetailed(userId, cost);
      creditsAfter = personal.balance;
      chargeSplit = personal.split;
    } else {
      // Pool insufficient and team forbids personal fallback: fail loudly.
      logger.warn({ userId, cost, teamId: tid, poolBalance }, "[credits] team pool insufficient and personal fallback disabled — rejecting charge");
      throw new OutOfCreditsError();
    }
  } else {
    const personal = await deductCreditsDetailed(userId, cost);
    creditsAfter = personal.balance;
    chargeSplit = personal.split;
  }
  const rollback = opts?.rollbackOnLedgerFailure ?? true;
  /* One deduction's undo, shared by the genuine ledger-failure path
     and the concurrent-replay path below: restore exactly what this
     call took, from exactly the pool it took it from. */
  const undoDeduction = async (): Promise<void> => {
    if (teamId) {
      await db
        .update(teamsTable)
        .set({ credits: sql`${teamsTable.credits} + ${cost}`, updatedAt: new Date() })
        .where(eq(teamsTable.id, teamId));
    } else if (chargeSplit && chargeSplit.fromBonus > 0) {
      // Restore the exact pools the deduction drew from.
      await restoreCreditsSplit(userId, chargeSplit);
    } else {
      await addCreditsAtomic(userId, cost);
    }
  };
  let ledgerOutcome: "recorded" | "already-recorded" = "recorded";
  try {
    ledgerOutcome = await recordCreditUsageStrict({
      userId,
      action: record.action,
      creditsUsed: cost,
      projectId: record.projectId ?? null,
      teamId,
      idempotencyKey,
      /* The split rides the ledger row only when temporary money
         actually moved — a bonus-less charge's record stays byte-for-
         byte the historical shape (and its refund needs no pairing:
         it restores to permanent, which is where the money was). */
      ...(chargeSplit && chargeSplit.fromBonus > 0
        ? { bonusCreditsUsed: chargeSplit.fromBonus, bonusExpiresAt: chargeSplit.bonusExpiresAt }
        : {}),
    });
  } catch (err) {
    if (rollback) {
      logger.error(
        { userId, cost, action: record.action, err },
        "[credits] ledger write failed after deduction — rolling back the charge",
      );
      try {
        await undoDeduction();
      } catch (rollbackErr) {
        logger.error(
          { userId, cost, action: record.action, rollbackErr },
          "[credits] CRITICAL: ledger write failed AND rollback failed — balance and ledger have diverged, manual reconciliation required",
        );
      }
    } else {
      // Background-job path: the value was already delivered, so the
      // deduction stands. Log loudly — this needs manual reconciliation.
      logger.error(
        { userId, cost, action: record.action, err },
        "[credits] CRITICAL: ledger write failed after deduction (no rollback) — charge stands without a ledger trace, manual reconciliation required",
      );
    }
    throw new LedgerWriteError();
  }
  if (ledgerOutcome === "already-recorded") {
    /* CONCURRENT REPLAY (Stack400 C-01): a twin request with the same
       idempotency key landed its ledger row first — the charge already
       exists exactly once under this key. This call's deduction is a
       duplicate: put it back and answer as the idempotent success a
       replay is (the same balance the replay lookup above returns),
       instead of 500ing a charge that never failed. If the undo itself
       fails we are in the same divergence class as a failed rollback —
       log CRITICAL and still answer as a replay: the member must not
       pay twice for the ledger's bookkeeping fault. */
    try {
      await undoDeduction();
    } catch (undoErr) {
      logger.error(
        { userId, cost, action: record.action, idempotencyKey, undoErr },
        "[credits] CRITICAL: concurrent-replay deduction undo failed — balance and ledger have diverged, manual reconciliation required",
      );
    }
    logger.info(
      { userId, cost, action: record.action, idempotencyKey },
      "[credits] concurrent duplicate charge treated as idempotent replay",
    );
    if (teamId) {
      const poolBalance = await readTeamPoolBalance(teamId);
      if (poolBalance !== null) return poolBalance;
    }
    return readPersonalBalance(userId);
  }
  return creditsAfter;
}

/**
 * Void a charge's idempotency key (Lane V3 F1): after a charge is
 * refunded, its ledger row keeps the key — so a retry with the same
 * key is suppressed as a "replay" and runs FREE while costing real
 * provider money. Voiding nulls the key on the charge row (the row
 * itself stays for audit; the refund row carries the reversal), so
 * the next attempt with that key charges again. Returns true when a
 * row was voided. Never throws — a failed void is logged loudly and
 * the caller still reports the refund honestly.
 */
export async function voidChargeIdempotencyKey(
  idempotencyKey: string,
): Promise<boolean> {
  if (!idempotencyKey) return false;
  try {
    /* Raw SQL for the lookups: a literal LIMIT (some drivers reject a
       bound LIMIT parameter). The void counts only when a row existed
       AND the key no longer answers afterwards. */
    const before = await db.execute(
      sql`SELECT id FROM credit_usage WHERE idempotency_key = ${idempotencyKey} LIMIT 1`,
    );
    if (!before.rows.length) return false;
    await db
      .update(creditUsageTable)
      .set({ idempotencyKey: null })
      .where(eq(creditUsageTable.idempotencyKey, idempotencyKey));
    const after = await db.execute(
      sql`SELECT id FROM credit_usage WHERE idempotency_key = ${idempotencyKey} LIMIT 1`,
    );
    return after.rows.length === 0;
  } catch (err) {
    logger.error(
      { idempotencyKey, err },
      "[credits] CRITICAL: failed to void a refunded charge's idempotency key — a retry could run free; manual reconciliation required",
    );
    return false;
  }
}

/**
 * Recover a charge's recorded pool split for a refund (temporary-first
 * spend order, migration 0306).
 *
 * Refund actions follow the house convention "<Charge action> —
 * Refund…" (see refundCredits' doc), so the charge's base action is
 * the refund action up to the first " — ". Within the (user, base
 * action, amount) bucket, refunds pair with charges NEWEST-FIRST: the
 * k prior refund rows in the bucket have consumed the k newest charge
 * splits, so the next refund takes the next one. Only charge rows that
 * recorded a split (bonus_credits_used NOT NULL, written since 0306)
 * pair; anything else — no separator, no recorded split, bucket
 * exhausted, or ANY read failure — returns null and the refund falls
 * back to the historical all-permanent restore (the member's total is
 * always exact; only the pool composition is approximate there).
 * Fail-open by design, like findExistingCharge: a lagging DB without
 * the 0306 columns must never block a refund.
 */
async function findRefundChargeSplit(
  userId: string,
  refundAction: string,
  amount: number,
): Promise<CreditPoolSplit | null> {
  const sep = refundAction.indexOf(" — ");
  if (sep <= 0) return null;
  const baseAction = refundAction.slice(0, sep);
  try {
    const charges = await db.execute(sql`
      SELECT bonus_credits_used, bonus_expires_at FROM credit_usage
      WHERE user_id = ${userId} AND action = ${baseAction}
        AND credits_used = ${amount} AND bonus_credits_used IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 64
    `);
    if (!charges.rows.length) return null;
    const refunds = await db.execute(sql`
      SELECT COUNT(*)::int AS n FROM credit_usage
      WHERE user_id = ${userId} AND credits_used = ${-amount}
        AND starts_with(action, ${`${baseAction} — `})
    `);
    const consumed = Number((refunds.rows[0] as { n?: number } | undefined)?.n ?? 0);
    const row = charges.rows[consumed] as
      | { bonus_credits_used?: number; bonus_expires_at?: unknown }
      | undefined;
    if (!row) return null;
    const fromBonus = Math.max(0, Math.min(Number(row.bonus_credits_used ?? 0), amount));
    if (fromBonus <= 0) return null;
    const rawExpiry = row.bonus_expires_at;
    return {
      fromBonus,
      fromRegular: amount - fromBonus,
      bonusExpiresAt:
        rawExpiry == null
          ? null
          : rawExpiry instanceof Date
            ? rawExpiry.toISOString()
            : String(rawExpiry),
    };
  } catch (err) {
    logger.warn(
      { userId, refundAction, amount, err },
      "[credits] refund split lookup failed — refunding to permanent credits (fail-open)",
    );
    return null;
  }
}

/**
 * Recover the paying TEAM pool for a refund (stack1200 team-refund seam).
 *
 * The charge side already records the pool durably: chargeCredits writes
 * `team_id` on the charge's credit_usage row whenever the deduction drew
 * from a team pool, and NULL whenever it drew from the member's personal
 * balance (including the personal-fallback and personalOnly paths — see
 * credits-team-pool.test.ts). deductTeamCredits is only ever called from
 * chargeCredits, so every team-pool charge carries that record. A refund
 * therefore does not need the caller to name the pool — the ledger does.
 *
 * THE AMBIGUITY GUARD (why this is a seam and not a guess): a refund row
 * names only (user, base action, amount) — the same bucket the bonus-split
 * pairing uses. Within one bucket, individual charge rows ARE pool-exact
 * (team_id set or null), but the refund does not say WHICH charge in the
 * bucket it reverses. Returning the money to a team is therefore justified
 * ONLY when the bucket is pool-unambiguous:
 *   - every charge row in the bucket drew from the SAME team (a single
 *     distinct pool identity, non-null), so whichever charge the refund
 *     reverses, that team paid; and
 *   - an unconsumed charge remains (prior refund rows in the bucket have
 *     not already consumed every charge), so the restore cannot double-pay
 *     a charge that was already refunded.
 * Anything else — no charge rows, a mixed bucket (personal + team charges,
 * or two different teams, for the same user + action + amount), a bucket
 * already fully refunded, the pairing window overflowing, or ANY read
 * failure — returns null and the refund falls back to the historical
 * all-permanent restore: the member's total stays exact, only the pool
 * composition is approximate there. Fail-open by design, like
 * findRefundChargeSplit.
 */
async function findRefundChargeTeam(
  userId: string,
  refundAction: string,
  amount: number,
): Promise<string | null> {
  const sep = refundAction.indexOf(" — ");
  if (sep <= 0) return null;
  const baseAction = refundAction.slice(0, sep);
  try {
    const charges = await db.execute(sql`
      SELECT team_id FROM credit_usage
      WHERE user_id = ${userId} AND action = ${baseAction}
        AND credits_used = ${amount}
      ORDER BY created_at DESC
      LIMIT 64
    `);
    if (!charges.rows.length) return null;
    /* The pairing window is capped (same 64 as the split pairing): a
       bucket that overflows it cannot be proven pool-unambiguous from a
       partial read, so it fails open rather than guessing. */
    if (charges.rows.length >= 64) return null;
    const refunds = await db.execute(sql`
      SELECT COUNT(*)::int AS n FROM credit_usage
      WHERE user_id = ${userId} AND credits_used = ${-amount}
        AND starts_with(action, ${`${baseAction} — `})
    `);
    const consumed = Number((refunds.rows[0] as { n?: number } | undefined)?.n ?? 0);
    if (consumed >= charges.rows.length) return null;
    const pools = new Set(
      charges.rows.map((r) => (r as { team_id?: string | null }).team_id ?? null),
    );
    if (pools.size !== 1) return null;
    const [only] = pools;
    return only ?? null;
  } catch (err) {
    logger.warn(
      { userId, refundAction, amount, err },
      "[credits] refund team-pool lookup failed — refunding to personal credits (fail-open)",
    );
    return null;
  }
}

/**
 * Restore `amount` to a team's shared pool. Returns false when the team
 * row no longer exists (deleted since the charge) so the caller can fall
 * back to restoring the member personally — the refund's value must land
 * SOMEWHERE exact, never into a dead pool. A write ERROR propagates
 * instead: the update may or may not have landed, and silently restoring
 * personally on top of it could double-restore, so the route must see
 * the failure (the same posture as addCreditsToProfile throwing).
 */
async function restoreTeamCredits(teamId: string, amount: number): Promise<boolean> {
  const updated = await db.execute(sql`
    UPDATE teams SET credits = credits + ${amount}, updated_at = now()
    WHERE id = ${teamId}
    RETURNING id
  `);
  return updated.rows.length > 0;
}

interface RefundCreditsOpts {
  /**
   * The pool split of the charge being refunded, when the caller holds
   * it durably (the export rail records it on the job row). Wins over
   * the ledger pairing lookup. Null/omitted = look the split up.
   */
  split?: CreditPoolSplit | null;
  /**
   * The REFUND's OWN idempotency key (hole-hunt Dec 8, 2026, finding
   * A3) — never the charge's key. When present, the refund is deduped
   * exactly like a charge: a landed refund row under this key means
   * the refund already happened and a replay restores NOTHING twice.
   * The key is claimed (ledger row written) BEFORE the balance is
   * restored, so two concurrent same-key refunds cannot both restore;
   * if the restore then fails, the claim is released so a retry can
   * land. refundCreditsGuaranteed derives this as `refund:<chargeKey>`
   * from the charge key it already carries. Keyless callers keep the
   * historical caller-discipline behaviour.
   */
  idempotencyKey?: string | null;
}

/**
 * Look up a landed refund by its idempotency key. Only a NEGATIVE
 * (refund-shaped) row counts: if the key names a charge row instead,
 * the caller passed a charge key as a refund key — a programming
 * error, surfaced loudly rather than silently suppressing a refund.
 * Fail-open like findExistingCharge: a failed read reports
 * lookupFailed and the caller proceeds (the claim insert's UNIQUE
 * key still dedupes a concurrent twin).
 */
async function findExistingRefund(
  idempotencyKey: string,
): Promise<{ found: boolean; lookupFailed: boolean }> {
  try {
    const result = await db.execute(
      sql`SELECT credits_used FROM credit_usage WHERE idempotency_key = ${idempotencyKey} LIMIT 1`,
    );
    const row = result.rows[0] as { credits_used?: number } | undefined;
    if (!row) return { found: false, lookupFailed: false };
    if (typeof row.credits_used === "number" && row.credits_used >= 0) {
      throw new Error(
        `refundCredits: idempotency key "${idempotencyKey}" names a non-refund ledger row — a charge key was passed as a refund key`,
      );
    }
    return { found: true, lookupFailed: false };
  } catch (err) {
    if (err instanceof Error && err.message.includes("names a non-refund ledger row")) throw err;
    logger.warn(
      { idempotencyKey, err },
      "[credits] refund idempotency lookup failed — proceeding; the claim insert still dedupes (fail-open)",
    );
    return { found: false, lookupFailed: true };
  }
}

/** Release a keyed refund's claim row after a failed restore, so the
 *  caller's retry can claim and land. Best-effort: a failed release is
 *  logged at CRITICAL (the claim would otherwise strand the refund). */
async function releaseRefundClaim(idempotencyKey: string): Promise<void> {
  try {
    await db
      .delete(creditUsageTable)
      .where(eq(creditUsageTable.idempotencyKey, idempotencyKey));
  } catch (err) {
    logger.error(
      { idempotencyKey, err },
      "[credits] CRITICAL: failed to release a failed refund's claim row — the refund is stranded behind its claim; manual reconciliation required",
    );
  }
}

/**
 * Refund `amount` credits with a ledger trace.
 *
 * Writes the refund as a negative-amount credit_usage entry (the existing
 * convention, e.g. "Runway Video Clip — Refund (save failed)") so the
 * credit history reconciles. The balance is restored first; if the ledger
 * write then fails it is logged loudly (the money is already back — this
 * is a reporting gap, not a loss).
 *
 * Temporary-first (stack1100 Z1): the refund restores the pools the
 * original charge drew from — the temporary portion returns to the
 * bonus pool under restoreCreditsSplit's expiry rule (an expired pool
 * diverts it to permanent, so the value never evaporates). The split
 * comes from opts.split when the caller holds it, else from the charge's
 * ledger row (findRefundChargeSplit); when neither knows a split, the
 * refund restores to permanent credits exactly as it always has. The
 * refund's own ledger row records how much actually landed back in the
 * bonus pool (negative), so the history tells the truth either way.
 *
 * Team pools (stack1200): when the caller does NOT hold an explicit
 * split, the charge's ledger row also names the paying pool — a team
 * charge carries its team_id, a personal charge carries null. When the
 * (user, base action, amount) bucket is pool-unambiguous (every charge
 * in it drew from the same team, with an unconsumed charge remaining —
 * findRefundChargeTeam), the refund restores the TEAM pool instead of
 * the member's personal profile, and the refund's ledger row carries
 * that team_id so the history reconciles. A team charge never carries
 * a bonus split (the team pool has no temporary pool), so the two
 * restores never compete. Any ambiguity fails open to the historical
 * personal restore above. Callers holding an explicit split (the
 * export rail, whose reserve/charge path is personal-only by
 * construction) skip the team lookup entirely.
 */
export async function refundCredits(
  userId: string,
  amount: number,
  record: ChargeLedgerRecord,
  opts?: RefundCreditsOpts,
): Promise<void> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error(`refundCredits: invalid amount ${amount}`);
  }
  /* Idempotency (hole-hunt A3): a keyed refund first checks for its
     own landed row — a replay restores NOTHING a second time. */
  const refundKey = opts?.idempotencyKey?.trim() || null;
  if (refundKey) {
    const existing = await findExistingRefund(refundKey);
    if (existing.found) {
      logger.info(
        { userId, amount, action: record.action, idempotencyKey: refundKey },
        "[credits] duplicate refund suppressed by idempotency key — balance already restored once",
      );
      return;
    }
    if (existing.lookupFailed) {
      logger.error(
        { userId, amount, action: record.action, idempotencyKey: refundKey },
        "[credits] refund idempotency lookup failed — proceeding; the claim insert still dedupes (fail-open)",
      );
    }
  }
  /* Team-pool restore (stack1200): only on the pairing path — an
     explicit caller split is a personal-pool record by construction
     and wins outright. A null result (personal charge, mixed bucket,
     exhausted bucket, any lookup failure) falls through to the exact
     historical behaviour below. Resolution here is READ-ONLY; every
     restore happens after the claim below. */
  const teamIdCandidate =
    opts?.split === undefined
      ? await findRefundChargeTeam(userId, record.action, amount)
      : null;
  const split =
    teamIdCandidate !== null
      ? null
      : opts?.split !== undefined
        ? opts.split
        : await findRefundChargeSplit(userId, record.action, amount);
  /* Claim-first (keyed path): the refund's ledger row is written
     BEFORE any balance moves, carrying the refund's own key. A
     concurrent twin's claim comes back "already-recorded" and it
     restores nothing. If the restore then fails, the claim is
     released so the caller's retry can land. Residual (documented,
     same class as the milestone claim): a hard process crash between
     claim and restore strands the claim — the guaranteed path's
     logging names it for manual reconciliation. The row's team/bonus
     fields are fixed up after the restore, when they are known. */
  let claimed = false;
  if (refundKey) {
    const outcome = await recordCreditUsageStrict({
      userId,
      action: record.action,
      creditsUsed: -amount,
      projectId: record.projectId ?? null,
      idempotencyKey: refundKey,
    });
    if (outcome === "already-recorded") {
      logger.info(
        { userId, amount, action: record.action, idempotencyKey: refundKey },
        "[credits] duplicate refund suppressed at claim — a twin refund already landed",
      );
      return;
    }
    claimed = true;
  }
  let restoredTeamId: string | null = null;
  /* Set when the team-gone fallback below already restored the member
     personally — the split/personal restore that follows must not run
     a second time for the same refund. */
  let alreadyRestored = false;
  let restoredToBonus = 0;
  try {
    if (teamIdCandidate !== null) {
      if (await restoreTeamCredits(teamIdCandidate, amount)) {
        restoredTeamId = teamIdCandidate;
      } else {
        /* The team is gone — its pool cannot receive the refund. The
           value lands on the member's personal profile instead, so the
           total stays exact (fail-open), and the ledger row below keeps
           its historical (personal) shape. */
        logger.warn(
          { userId, amount, action: record.action, teamId: teamIdCandidate },
          "[credits] refund's team pool no longer exists — restoring to the member's personal credits",
        );
        await addCreditsAtomic(userId, amount);
        alreadyRestored = true;
      }
    }
    if (restoredTeamId !== null || alreadyRestored) {
      /* Restored above (team pool, or personal fallback for a deleted
         team) — no further restore follows for this refund. */
    } else if (split && split.fromBonus > 0) {
      const fromBonus = Math.min(split.fromBonus, amount);
      const applied = await restoreCreditsSplit(userId, {
        fromBonus,
        fromRegular: amount - fromBonus,
        bonusExpiresAt: split.bonusExpiresAt,
      });
      restoredToBonus = applied.restoredToBonus;
    } else {
      await addCreditsAtomic(userId, amount);
    }
  } catch (err) {
    if (claimed && refundKey) await releaseRefundClaim(refundKey);
    throw err;
  }
  if (refundKey) {
    /* Fix up the claim row with what the restore actually did — the
       same fields the historical trailing write recorded. Best-effort
       with a loud log: the money is back; a missed fix-up is a
       reporting gap, not a loss. */
    if (restoredToBonus > 0 || restoredTeamId !== null) {
      try {
        await db
          .update(creditUsageTable)
          .set({
            ...(restoredToBonus > 0 ? { bonusCreditsUsed: -restoredToBonus } : {}),
            ...(restoredTeamId !== null ? { teamId: restoredTeamId } : {}),
          })
          .where(eq(creditUsageTable.idempotencyKey, refundKey));
      } catch (err) {
        logger.error(
          { userId, amount, action: record.action, idempotencyKey: refundKey, err },
          "[credits] refund landed but its claim row's pool fields could not be fixed up — ledger row stands without them",
        );
      }
    }
    return;
  }
  try {
    await recordCreditUsageStrict({
      userId,
      action: record.action,
      creditsUsed: -amount,
      projectId: record.projectId ?? null,
      /* Recorded only when temporary money actually returned to the
         pool — otherwise the row keeps its historical shape. */
      ...(restoredToBonus > 0 ? { bonusCreditsUsed: -restoredToBonus } : {}),
      /* Recorded only when the refund restored a TEAM pool — the row
         then names the pool it repaid (the same teamId the history
         surfaces read), and personal refunds keep their exact
         historical shape. */
      ...(restoredTeamId !== null ? { teamId: restoredTeamId } : {}),
    });
  } catch (err) {
    logger.error(
      { userId, amount, action: record.action, err },
      "[credits] refund succeeded but ledger write failed — balance restored, ledger missing the refund entry",
    );
  }
}

/**
 * Look up a landed charge by its idempotency key: the amount it
 * actually charged and the pool it drew from (teamId null = personal).
 * Composed flows use this to reverse a charge an earlier request made
 * (photo-backdrop unwinding its Background Removal prep step) without
 * guessing the amount from a price constant. Fail-open like
 * findExistingCharge: any read failure returns null and the caller
 * skips the reversal rather than inventing a number.
 */
export async function findChargeAmountByKey(
  idempotencyKey: string,
): Promise<{ creditsUsed: number; teamId: string | null } | null> {
  if (!idempotencyKey) return null;
  try {
    const [row] = await db
      .select({ creditsUsed: creditUsageTable.creditsUsed, teamId: creditUsageTable.teamId })
      .from(creditUsageTable)
      .where(eq(creditUsageTable.idempotencyKey, idempotencyKey))
      .limit(1);
    return row
      ? { creditsUsed: row.creditsUsed, teamId: row.teamId ?? null }
      : null;
  } catch (err) {
    logger.warn(
      { idempotencyKey, err },
      "[credits] charge-by-key lookup failed — reversal skipped (fail-open)",
    );
    return null;
  }
}

/**
 * Refund with the guarantee the charge-before rails owe the member.
 *
 * The CA-era idiom — refundCredits(...).then(void).catch(() => {}) —
 * swallowed a failed refund whole: the charge stood, no log, no trace
 * (the Nov 11 $0 probe caught exactly this: a Background Removal
 * charge whose refund never landed and never said so). This helper is
 * the non-swallowing form every charge-before failure path must use:
 *
 *  1. Attempt the refund (the ledger-traced refundCredits above).
 *  2. On failure, log it loudly and retry EXACTLY once.
 *  3. Void the charge's idempotency key ONLY when a refund landed —
 *     an unrefunded key stays landed, so the member's retry is funded
 *     by the charge that already stands instead of running free or
 *     double-charging (the photo-backdrop rule, now universal).
 *  4. If the retry also fails, log CRITICAL (manual reconciliation)
 *     and return false so the caller can answer honestly instead of
 *     claiming a refund that never happened.
 *
 * Returns true when the refund landed (and the key, when given, was
 * voided or was already gone — voidChargeIdempotencyKey never throws
 * and logs its own failures at CRITICAL).
 */
export async function refundCreditsGuaranteed(
  userId: string,
  amount: number,
  record: ChargeLedgerRecord,
  opts?: RefundCreditsOpts & { idempotencyKey?: string | null },
): Promise<boolean> {
  const idempotencyKey = opts?.idempotencyKey ?? null;
  const refundOpts: RefundCreditsOpts | undefined = {
    ...(opts?.split !== undefined ? { split: opts.split } : {}),
    /* The refund's own dedup key, derived from the charge key
       (hole-hunt A3): the guaranteed path's refunds are keyed by
       construction, so a double-firing caller restores exactly once.
       The charge key itself is still voided below, only after the
       refund lands. */
    ...(idempotencyKey ? { idempotencyKey: `refund:${idempotencyKey}` } : {}),
  };
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await refundCredits(userId, amount, record, refundOpts);
      if (idempotencyKey) await voidChargeIdempotencyKey(idempotencyKey);
      return true;
    } catch (err) {
      lastErr = err;
      logger.error(
        { userId, amount, action: record.action, attempt, err },
        "[credits] refund attempt failed — the guaranteed path retries exactly once, loudly",
      );
    }
  }
  logger.error(
    { userId, amount, action: record.action, err: lastErr },
    "[credits] CRITICAL: refund failed after its one retry — the charge stands unreversed; manual reconciliation required",
  );
  return false;
}
