import { Router } from "express";
import { randomBytes } from "crypto";
import { requireAuth } from "../middlewares/require-auth";
import { getSupabaseAdmin, addCreditsToProfile } from "../lib/supabase-admin";
import { recordCreditUsageStrict } from "../lib/payment-record";
import { canonicalEmail } from "../lib/canonical-email";
import { maybeGrantPendingReferralWelcome } from "../lib/referral-welcome";
import { logger } from "../lib/logger";
import { notifyUserEvent, type UserEventInput } from "../lib/push-events";

/* ── Referral-earned push (push wiring #12) ──────────────────────────────
   The referrer hears about a landed share on their devices, not just
   on /credit-history. Category money; the amount rides the body. */
export function buildReferralEarnedEvent(referrerUserId: string, awarded: number): UserEventInput {
  return {
    userId: referrerUserId,
    category: "money",
    kind: "referral_earned",
    title: "Referral earnings landed 👑",
    body: `+${awarded.toLocaleString("en-US")} VB — someone you brought in just bought credits. Your cut is in your balance.`,
    link: "/credit-history",
  };
}

type ReferralEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _referralEventNotifier: ReferralEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setReferralEventNotifier(fn: ReferralEventNotifier | null): void {
  _referralEventNotifier = fn ?? notifyUserEvent;
}

/** Best-effort: a ping failure never fails an award that landed. */
export async function notifyReferralEarned(referrerUserId: string, awarded: number): Promise<void> {
  try {
    await _referralEventNotifier(buildReferralEarnedEvent(referrerUserId, awarded));
  } catch (err) {
    logger.warn({ err, referrerUserId, awarded }, "referral: earned-notification failed (non-fatal)");
  }
}

const router = Router();

/* ── Referral revenue-share program ──────────────────────────────────────
   - Referee welcome (1,000 VB) is PENDING at apply (rung 3) and pays
     exactly once when the referee creates a creator profile — one per
     canonical mailbox (rung 2). See lib/referral-welcome.
   - Referrer gets 25% of the referee's credit PURCHASES, paid in site
     credits, for 90 days after the referral. No upfront referrer payout,
     so fake signups earn nothing.
   - One referral per user. No self-referrals.
   - Purchase payouts are idempotent: one referral_payouts row per Stripe
     session, so webhook retries can never double-pay. */
const REFEREE_WELCOME_CREDITS = 1000;
const REVENUE_SHARE_PCT = 25;
const SHARE_WINDOW_DAYS = 90;

/* ── Promoter Program — 6-star Promoter ranks ──────────────────────────────
   The referral program is a job: promoters climb stars, unlock higher
   commission rates and one-time milestone bonuses. Rates apply at the
   promoter's CURRENT tier (rank-ups boost every active referral).
   House always stays on top: payouts are site credits (redeemed at
   2.5–8x margins), windows are 90 days, and the top tiers demand dozens
   of real referred creators. */
interface PromoterTier {
  stars: number;
  title: string;
  minReferrals: number;
  ratePct: number;
  milestoneBonus: number;
}
/* Promoter titles are their OWN ladder — they must never reuse a
   Creator Rank title (STAR_TITLES in lib/creator-rank): a promoter
   badge and an earned creator rank are different things, and sharing
   names ("Hustler" / "Shot Caller" / "Kingpin") made them read as one.
   Pinned by routes/__tests__/promoter-titles.test.ts. Exported for
   that test; the ladder itself is served to clients via tierLadder. */
export const PROMOTER_TIERS: PromoterTier[] = [
  { stars: 1, title: "Street Soldier", minReferrals: 1,  ratePct: 25, milestoneBonus: 0 },
  { stars: 2, title: "Connector",      minReferrals: 3,  ratePct: 28, milestoneBonus: 1500 },
  { stars: 3, title: "Rainmaker",      minReferrals: 6,  ratePct: 30, milestoneBonus: 4000 },
  { stars: 4, title: "Big Boss",       minReferrals: 12, ratePct: 33, milestoneBonus: 10000 },
  { stars: 5, title: "Mogul",          minReferrals: 25, ratePct: 35, milestoneBonus: 25000 },
  { stars: 6, title: "The Don",        minReferrals: 50, ratePct: 40, milestoneBonus: 60000 },
];
function getPromoterTier(referralCount: number): { tier: PromoterTier | null; next: PromoterTier | null } {
  let tier: PromoterTier | null = null;
  let next: PromoterTier | null = null;
  for (const t of PROMOTER_TIERS) {
    if (referralCount >= t.minReferrals) tier = t;
    else { next = t; break; }
  }
  return { tier, next };
}

/* Stack 8 #6: the referral tables are defined ONCE — in
   lib/db/src/schema/referrals.ts (+ referral-contest.ts) and
   migrations 0042/0045/0101/0136. The former request-time
   CREATE TABLE IF NOT EXISTS self-heal was removed; the
   boot migration runner owns table creation now. */

function generateCode(): string {
  // 8-char alphanumeric, easy to share (no confusing 0/O, 1/I/l)
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return code;
}

/* GET /api/referrals/me — get (or create) the caller's referral code + stats. */
router.get("/referrals/me", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const supabase = getSupabaseAdmin();

    // Get or create code
    let { data: codeRow } = await supabase
      .from("referral_codes")
      .select("code")
      .eq("user_id", userId)
      .single();

    if (!codeRow) {
      // Create a unique code (retry on code collision)
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = generateCode();
        const { data, error } = await supabase
          .from("referral_codes")
          .insert({ user_id: userId, code })
          .select("code")
          .single();
        if (!error) {
          codeRow = data;
          break;
        }
        lastError = error;
        // Only a unique-violation is worth retrying (code collision or a
        // parallel request creating the row). Anything else will fail the
        // same way on retry — stop early.
        if ((error as { code?: string } | null)?.code !== "23505") break;
      }
      if (!codeRow) {
        // Race safety: a parallel request may have created the row between
        // our read and our inserts — re-read before giving up.
        const { data: raced } = await supabase
          .from("referral_codes")
          .select("code")
          .eq("user_id", userId)
          .maybeSingle();
        if (raced) codeRow = raced;
      }
      if (!codeRow) {
        req.log.error({ err: lastError, userId }, "referral code creation failed");
        res.status(500).json({ error: "Could not create referral code." });
        return;
      }
    }

    // Stats: referrals + revenue-share earnings
    const { data: referralRows } = await supabase
      .from("referrals")
      .select("id, referee_user_id, total_referrer_earned, share_expires_at, created_at")
      .eq("referrer_user_id", userId);

    const now = new Date();
    const activeReferrals = (referralRows ?? []).filter(
      (r) => r.share_expires_at && new Date(r.share_expires_at) > now
    );
    const totalEarned = (referralRows ?? []).reduce(
      (sum, r) => sum + (r.total_referrer_earned ?? 0),
      0
    );

    /* Per-referral detail for the manage/track view. No referee PII —
       only join date, earnings, and window status. */
    const referralList = (referralRows ?? []).map((r) => {
      const expires = r.share_expires_at ? new Date(r.share_expires_at) : null;
      const active = !!expires && expires > now;
      const daysLeft = active
        ? Math.max(0, Math.ceil((expires.getTime() - now.getTime()) / 86400000))
        : 0;
      return {
        joinedAt: r.created_at,
        creditsEarned: r.total_referrer_earned ?? 0,
        shareExpiresAt: r.share_expires_at,
        daysLeft,
        active,
      };
    }).sort((a, b) => new Date(b.joinedAt).getTime() - new Date(a.joinedAt).getTime());

    const totalCount = (referralRows ?? []).length;
    const { tier, next } = getPromoterTier(totalCount);

    /* Virality wave: the caller's rank on each leaderboard window. */
    let ranks: { weekly: number | null; monthly: number | null; alltime: number | null } = {
      weekly: null, monthly: null, alltime: null,
    };
    try {
      const [weekly, monthly, alltime] = await Promise.all([
        getStandings("weekly"),
        getStandings("monthly"),
        getStandings("alltime"),
      ]);
      const findRank = (rows: StandingRow[]) => {
        const idx = rows.findIndex((r) => r.referrerUserId === userId);
        return idx === -1 ? null : idx + 1;
      };
      ranks = { weekly: findRank(weekly), monthly: findRank(monthly), alltime: findRank(alltime) };
    } catch { /* ranks stay null — non-fatal */ }
    const { data: milestoneRows } = await supabase
      .from("referral_milestones")
      .select("stars")
      .eq("referrer_user_id", userId);
    const claimedStars = new Set((milestoneRows ?? []).map((m) => m.stars));

    res.json({
      code: codeRow.code,
      totalReferrals: totalCount,
      activeReferrals: activeReferrals.length,
      creditsEarned: totalEarned,
      revenueSharePct: tier?.ratePct ?? REVENUE_SHARE_PCT,
      shareWindowDays: SHARE_WINDOW_DAYS,
      refereeReward: REFEREE_WELCOME_CREDITS,
      referrals: referralList,
      tier: tier ? {
        stars: tier.stars,
        title: tier.title,
        ratePct: tier.ratePct,
      } : null,
      nextTier: next ? {
        stars: next.stars,
        title: next.title,
        minReferrals: next.minReferrals,
        ratePct: next.ratePct,
        milestoneBonus: next.milestoneBonus,
      } : null,
      claimedMilestones: Array.from(claimedStars),
      ranks,
      tierLadder: PROMOTER_TIERS.map((t) => ({
        stars: t.stars,
        title: t.title,
        minReferrals: t.minReferrals,
        ratePct: t.ratePct,
        milestoneBonus: t.milestoneBonus,
      })),
    });
  } catch (err: unknown) {
    req.log.error({ err }, "referrals/me error");
    res.status(500).json({ error: "Failed to load referral info." });
  }
});

/* ── Milestone bonuses ─────────────────────────────────────────────────────
   When a promoter's referral count crosses a tier threshold, award the
   one-time milestone bonus. Returns newly awarded tiers.

   The referral_milestones row is the CLAIM — UNIQUE(referrer_user_id,
   stars) makes the bonus exactly-once — and the award follows the
   claim discipline of awardReferralPayout below:

   - claim-insert conflict (23505) = already awarded — skip;
   - any OTHER claim-insert error is logged at error level, never
     swallowed (the old catch-all catch hid every failure here,
     the same silent-loss shape as the Oct–Nov 2026 referral break);
   - after the claim lands, the grant AND its credit_usage ledger row
     (recordCreditUsageStrict, claim-scoped idempotency key — the row
     is what makes the bonus visible on /credit-history) must both
     land. If either fails, credits that moved are clawed back and
     the claim row is DELETED, so the next apply retries the award
     instead of the bonus being stranded forever behind its own
     record. */
/* Exported for routes/__tests__/referral-milestones.test.ts. */
export async function awardMilestoneBonuses(referrerUserId: string): Promise<PromoterTier[]> {
  const supabase = getSupabaseAdmin();
  let total = 0;
  try {
    /* QUALIFIED count only (hole-hunt Dec 8, 2026, finding A4): the
       milestone ladder used to count EVERY referral row, so 50
       sockpuppet signups paid out 100,500 VB for zero real users.
       A referral now counts toward milestones only when its referee
       has a creator_profiles row — the same qualification gate the
       hardened contest settler uses (standings' qualifiedSignups,
       Charts OD3) and the same test lib/referral-welcome applies for
       the welcome release (ANY profile row counts, public or not).
       Milestones already claimed before this gate are not revisited;
       the gate applies to every award decision from here on. */
    const { data: referralRows, error: rowsError } = await supabase
      .from("referrals")
      .select("referee_user_id")
      .eq("referrer_user_id", referrerUserId);
    if (rowsError) throw rowsError;
    const refereeIds = [
      ...new Set(
        ((referralRows ?? []) as Array<{ referee_user_id?: string }>)
          .map((r) => r.referee_user_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    ];
    if (refereeIds.length > 0) {
      const { data: profileRows, error: profilesError } = await supabase
        .from("creator_profiles")
        .select("user_id")
        .in("user_id", refereeIds);
      if (profilesError) throw profilesError;
      const qualified = new Set(
        ((profileRows ?? []) as Array<{ user_id?: string }>).map((p) => String(p.user_id)),
      );
      total = refereeIds.filter((id) => qualified.has(id)).length;
    }
  } catch (err) {
    logger.error(
      { err, referrerUserId },
      "referral milestones: could not count qualified referrals — no bonuses evaluated this pass"
    );
    return [];
  }
  const awarded: PromoterTier[] = [];
  for (const t of PROMOTER_TIERS) {
    if (total < t.minReferrals || t.milestoneBonus <= 0) continue;
    const { error: claimError } = await supabase.from("referral_milestones").insert({
      referrer_user_id: referrerUserId,
      stars: t.stars,
      bonus_credits: t.milestoneBonus,
    });
    if (claimError) {
      if (claimError.code === "23505") continue; // already awarded — exactly-once holds
      logger.error(
        { err: claimError, referrerUserId, stars: t.stars },
        "referral milestones: claim insert failed — bonus not awarded; will retry on a later apply"
      );
      continue;
    }
    let granted = false;
    try {
      await addCreditsToProfile(referrerUserId, t.milestoneBonus);
      granted = true;
      await recordCreditUsageStrict({
        userId: referrerUserId,
        action: "Referral Milestone Bonus",
        creditsUsed: -t.milestoneBonus,
        idempotencyKey: `referral-milestone:${referrerUserId}:${t.stars}`,
      });
    } catch (payErr) {
      if (granted) {
        await addCreditsToProfile(referrerUserId, -t.milestoneBonus).catch(() => {});
      }
      let releaseError: string | null = null;
      try {
        const { error } = await supabase
          .from("referral_milestones")
          .delete()
          .eq("referrer_user_id", referrerUserId)
          .eq("stars", t.stars);
        releaseError = error?.message ?? null;
      } catch (releaseErr) {
        releaseError = releaseErr instanceof Error ? releaseErr.message : String(releaseErr);
      }
      logger.error(
        { err: payErr, releaseError, referrerUserId, stars: t.stars, bonus: t.milestoneBonus },
        "referral milestones: bonus failed after claim — claim released for retry"
      );
      continue;
    }
    awarded.push(t);
  }
  return awarded;
}

/* POST /api/referrals/apply — apply a referral code for the caller (after signup).
   Body: { code: string } */
router.post("/referrals/apply", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const { code } = req.body as { code?: string };

    if (!code || typeof code !== "string") {
      res.status(400).json({ error: "Referral code is required." });
      return;
    }

    const supabase = getSupabaseAdmin();
    const normalized = code.trim().toUpperCase();

    // Already referred? (one per user)
    const { data: existing } = await supabase
      .from("referrals")
      .select("id")
      .eq("referee_user_id", userId)
      .single();
    if (existing) {
      res.status(400).json({ error: "You've already used a referral code." });
      return;
    }

    // Find the code
    const { data: codeRow } = await supabase
      .from("referral_codes")
      .select("user_id")
      .eq("code", normalized)
      .single();
    if (!codeRow) {
      res.status(404).json({ error: "Invalid referral code." });
      return;
    }

    // No self-referrals
    if (codeRow.user_id === userId) {
      res.status(400).json({ error: "You can't use your own referral code." });
      return;
    }

    /* Referral guards rung 2 — one welcome per canonical mailbox.
       Plus-address and gmail-dot aliases deliver to the SAME inbox, so
       a second account opened on an alias of a mailbox that already
       claimed a referral welcome is the same person farming the grant.
       The referral itself still records (the referrer's revenue share
       only ever pays on real purchases), but the welcome is withheld.
       An unusable auth email canonicalizes to null and never matches —
       the guard fails open rather than blocking a legit signup. */
    const refereeCanonicalEmail = canonicalEmail(req.userEmail);
    let duplicateMailbox = false;
    if (refereeCanonicalEmail) {
      const { data: sameMailbox } = await supabase
        .from("referrals")
        .select("id")
        .eq("referee_canonical_email", refereeCanonicalEmail);
      duplicateMailbox = Array.isArray(sameMailbox) && sameMailbox.length > 0;
    }

    // Record the referral with a 90-day revenue-share window.
    // Referrer earns 25% of future purchases — no upfront referrer payout.
    const shareExpiresAt = new Date(
      Date.now() + SHARE_WINDOW_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();

    /* Referral guards rung 3 — the welcome is PENDING, not paid here.
       A bare signup earns nothing: the 1,000 VB referee welcome is held
       (welcome_status='pending', referee_credits_awarded=0) until the
       referee creates a creator profile, when lib/referral-welcome pays
       it exactly once (ledger key `referral-welcome:<userId>`). A rung-2
       duplicate canonical mailbox is 'withheld' and never pays. */
    const { error: insertError } = await supabase.from("referrals").insert({
      referrer_user_id: codeRow.user_id,
      referee_user_id: userId,
      referee_canonical_email: refereeCanonicalEmail,
      welcome_status: duplicateMailbox ? "withheld" : "pending",
      referrer_credits_awarded: 0,
      referee_credits_awarded: 0,
      revenue_share_pct: REVENUE_SHARE_PCT,
      share_expires_at: shareExpiresAt,
      total_referrer_earned: 0,
    });
    if (insertError) {
      /* A failed insert is a SERVER failure (e.g. schema drift in the
         store), never a user error: the already-used case is adjudicated
         by the referee-row select above, so reaching this branch means
         the row was NOT recorded. Log the real error — swallowing it
         behind the "already used" 400 hid a broken rung-2/3 insert for
         two weeks (Nov 11 2026 referral diagnosis) — and answer an
         honest 500. The FE keeps the stored code on a 5xx, so a later
         session retries and gets a truthful answer. */
      logger.error(
        { err: insertError, userId, code: normalized },
        "referrals/apply: referrals insert failed",
      );
      res.status(500).json({ error: "Failed to apply referral code." });
      return;
    }

    /* Edge case: the referee ALREADY has a creator profile (applied a
       code after setting up shop) — the pending condition is already
       met, so fire the grant now through the same exactly-once rail.
       Never throws; with no profile it is a no-op and the welcome
       stays pending for profile creation. */
    const welcomeNow = duplicateMailbox
      ? { granted: false, amount: 0 }
      : await maybeGrantPendingReferralWelcome(userId);

    // Promoter Program: check for newly unlocked star milestones (idempotent).
    const newMilestones = await awardMilestoneBonuses(codeRow.user_id);

    res.json({
      ok: true,
      refereeReward: welcomeNow.granted ? welcomeNow.amount : 0,
      welcomeStatus: duplicateMailbox
        ? "withheld"
        : welcomeNow.granted
          ? "granted"
          : "pending",
      welcomePending: duplicateMailbox || welcomeNow.granted ? 0 : REFEREE_WELCOME_CREDITS,
      welcomeWithheld: duplicateMailbox ? "duplicate_mailbox" : null,
      revenueSharePct: REVENUE_SHARE_PCT,
      shareWindowDays: SHARE_WINDOW_DAYS,
      milestonesAwarded: newMilestones.map((t) => ({
        stars: t.stars,
        title: t.title,
        bonus: t.milestoneBonus,
      })),
    });
  } catch (err: unknown) {
    req.log.error({ err }, "referrals/apply error");
    res.status(500).json({ error: "Failed to apply referral code." });
  }
});

/* ── Revenue-share payout ────────────────────────────────────────────────
   Called by the Stripe webhook after a successful credit-pack purchase.
   Awards the referrer 25% of the purchased credits (rounded down) if the
   referral is still inside its 90-day window. Idempotent: the UNIQUE
   constraint on referral_payouts.stripe_session_id means a retried webhook
   can never double-pay. Returns the awarded amount (0 when no payout). */
export async function awardReferralPayout(
  refereeUserId: string,
  creditsPurchased: number,
  stripeSessionId: string,
): Promise<number> {
  try {
    const supabase = getSupabaseAdmin();

    // Find an active referral for this buyer
    const { data: referral } = await supabase
      .from("referrals")
      .select("id, referrer_user_id, revenue_share_pct, share_expires_at")
      .eq("referee_user_id", refereeUserId)
      .single();
    if (!referral) return 0;

    if (!referral.share_expires_at || new Date(referral.share_expires_at) <= new Date()) {
      return 0; // window expired
    }

    /* Promoter Program: the payout rate follows the referrer's CURRENT star
       tier — ranking up boosts every active referral. Falls back to the
       rate stored on the row, then the default. */
    const { count: referrerCount } = await supabase
      .from("referrals")
      .select("id", { count: "exact", head: true })
      .eq("referrer_user_id", referral.referrer_user_id);
    const { tier: currentTier } = getPromoterTier(referrerCount ?? 0);
    const pct = currentTier?.ratePct ?? referral.revenue_share_pct ?? REVENUE_SHARE_PCT;
    const awarded = Math.floor((creditsPurchased * pct) / 100);
    if (awarded <= 0) return 0;

    // Idempotent insert — UNIQUE(stripe_session_id) dedupes retries
    const { error: payoutError } = await supabase.from("referral_payouts").insert({
      referral_id: referral.id,
      stripe_session_id: stripeSessionId,
      referee_credits_purchased: creditsPurchased,
      referrer_credits_awarded: awarded,
    });
    if (payoutError) {
      // Duplicate session (webhook retry) or other conflict — never double-pay
      logger.info(
        { stripeSessionId, refereeUserId, payoutError: payoutError.message },
        "Referral payout skipped (likely duplicate webhook)"
      );
      return 0;
    }

    /* Grant + display ledger. The payout row above is the claim; if the
       grant or its credit_usage ledger row fails, release the claim
       (delete the row) and claw back any credits that moved, so a later
       fulfillment path (webhook retry, the other verify) can retry the
       award instead of the claim sitting burned and unpaid. The ledger
       row is what makes the share visible on the referrer's
       /credit-history — a bare profiles.credits bump is invisible there. */
    let payoutGranted = false;
    try {
      await addCreditsToProfile(referral.referrer_user_id, awarded);
      payoutGranted = true;
      await recordCreditUsageStrict({
        userId: referral.referrer_user_id,
        action: "Referral Revenue Share",
        creditsUsed: -awarded,
        idempotencyKey: `referral-payout:${stripeSessionId}`,
      });
    } catch (payErr) {
      if (payoutGranted) {
        await addCreditsToProfile(referral.referrer_user_id, -awarded).catch(() => {});
      }
      const { error: releaseErr } = await supabase
        .from("referral_payouts")
        .delete()
        .eq("stripe_session_id", stripeSessionId);
      logger.error(
        { err: payErr, releaseErr: releaseErr?.message, referralId: referral.id, stripeSessionId },
        "Referral payout failed after claim — claim released for retry"
      );
      return 0;
    }

    // Bump the running total (best-effort; the payouts table is the ledger)
    await supabase.rpc("increment_referrer_earned", {
      p_referral_id: referral.id,
      p_amount: awarded,
    }).then(
      () => {},
      async () => {
        // Fallback if the RPC doesn't exist: read-modify-write
        const { data: cur } = await supabase
          .from("referrals")
          .select("total_referrer_earned")
          .eq("id", referral.id)
          .single();
        await supabase
          .from("referrals")
          .update({ total_referrer_earned: (cur?.total_referrer_earned ?? 0) + awarded })
          .eq("id", referral.id);
      }
    );

    logger.info(
      { referralId: referral.id, referrer: referral.referrer_user_id, awarded, stripeSessionId },
      "Referral revenue-share payout awarded"
    );
    /* Push wiring #12: the grant + its ledger row landed — tell the
       referrer. Exactly-once rides the referral_payouts claim above
       (UNIQUE stripe_session_id): a replayed webhook dies at the
       claim insert and returns 0 long before this line, and every
       award path (hosted webhook, embedded PI branch, embedded
       verify) funnels through this one function. Best-effort. */
    await notifyReferralEarned(referral.referrer_user_id, awarded);
    return awarded;
  } catch (err: unknown) {
    logger.error({ err, refereeUserId, stripeSessionId }, "Referral payout failed");
    return 0;
  }
}

/* ── Viral leaderboard + monthly contest ─────────────────────────────────
   The loop: referrers compete publicly → top referrers win Visual Bucs →
   everyone recruits harder → new users.

   Leaderboard: ranked by signups in the window, tiebreak = revenue
   generated (Visual Bucs paid out to the referrer in-window). Windows:
   weekly (rolling 7 days), monthly (calendar month), all-time.
   Public names resolve from creator_profiles (public profiles only);
   everyone else shows as "Anonymous Recruiter".

   Contest: one contest per calendar month. Winners are the top 3 by
   in-month QUALIFIED signups — referees who created a creator profile,
   the same gate that releases the welcome grant (tiebreak = revenue).
   Prizes are site credits — marginal cost to the house is tiny
   (redeemed at 2.5–8x margins), so a 40,000 Buc pool is safe. Minimum
   5 qualified signups to qualify, so a dead month pays nothing and
   throwaway signups can never buy a place in the race. Settlement is
   idempotent: UNIQUE(contest_id, referrer_user_id) + a settle-once
   promise guard. */

const CONTEST_PRIZES = [
  { rank: 1, prizeCredits: 25000 },
  { rank: 2, prizeCredits: 10000 },
  { rank: 3, prizeCredits: 5000 },
];
const CONTEST_MIN_SIGNUPS = 5;

const CONTEST_RULES = [
  "Every referee who joins with your link and creates a creator profile during the month = 1 contest entry.",
  "Top 3 by monthly qualified referrals win — ties broken by revenue your referrals generated.",
  `At least ${CONTEST_MIN_SIGNUPS} referees who create a creator profile to qualify for a prize.`,
  "Prizes are paid automatically in Visual Bucs within 24 hours of month-end.",
  "Only real creators count — fake signups void your winnings.",
];

type LeaderboardWindow = "weekly" | "monthly" | "alltime";

function windowBounds(window: LeaderboardWindow): { start: Date | null; end: Date | null } {
  const now = new Date();
  if (window === "weekly") {
    return { start: new Date(now.getTime() - 7 * 86400000), end: now };
  }
  if (window === "monthly") {
    return {
      start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    };
  }
  return { start: null, end: null };
}

interface StandingRow {
  referrerUserId: string;
  /** Raw in-window signups — the public leaderboard / informational
   *  count. NOT the contest count. */
  signups: number;
  /** Contest count (Charts OD3): in-window referees who have a
   *  creator_profiles row — the same gate as the referral welcome
   *  grant (lib/referral-welcome). Contest qualification and ranking
   *  use ONLY this number. */
  qualifiedSignups: number;
  revenue: number;
  firstSignup: string;
  displayName: string | null;
  slug: string | null;
}

/* ── Standings: read the SAME store the writes use ─────────────────────
   Topology decision (Stack-200 lane 2, flagged by the referral-fix
   lane's DIAGNOSIS.md Q4): every referral write — apply, payout,
   milestones, contests — goes through the Supabase admin client, and
   supabase/migrations/0059 documents that the Supabase project is a
   DIFFERENT database from DATABASE_URL (Render Postgres). The old
   getStandings() and the contest-settlement query read referrals /
   referral_payouts / creator_profiles through the drizzle db
   (DATABASE_URL) — a store the write path never touches — so the
   leaderboard, the /referrals/me ranks, and contest settlement could
   all read an empty (or stale) mirror while Promoter HQ showed the
   truth. Standings now aggregate from Supabase, in JS, over the same
   tables: window semantics are unchanged (signups = referrals created
   in-window; revenue = payouts created in-window on those referrals;
   order = signups desc, revenue desc, first signup asc). Reads are
   paged so PostgREST's default row cap can't silently truncate a
   window. */
const STANDINGS_PAGE = 1000;

async function selectAllReferralRows(
  table: "referrals" | "referral_payouts",
  columns: string,
  start: Date | null,
  end: Date | null,
): Promise<Array<Record<string, unknown>>> {
  const supabase = getSupabaseAdmin();
  const out: Array<Record<string, unknown>> = [];
  for (let from = 0; ; from += STANDINGS_PAGE) {
    let q: any = supabase.from(table).select(columns);
    if (start) q = q.gte("created_at", start.toISOString());
    if (end) q = q.lt("created_at", end.toISOString());
    const { data, error } = await q
      .order("created_at", { ascending: true })
      .range(from, from + STANDINGS_PAGE - 1);
    if (error) throw new Error(`standings read failed (${table}): ${error.message}`);
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    out.push(...rows);
    if (rows.length < STANDINGS_PAGE) break;
  }
  return out;
}

async function computeStandings(
  start: Date | null,
  end: Date | null,
): Promise<StandingRow[]> {
  const [referralRows, payoutRows] = await Promise.all([
    selectAllReferralRows("referrals", "id, referrer_user_id, referee_user_id, created_at", start, end),
    selectAllReferralRows(
      "referral_payouts",
      "referral_id, referrer_credits_awarded, created_at",
      start,
      end,
    ),
  ]);

  const revenueByReferralId = new Map<string, number>();
  for (const p of payoutRows) {
    const id = String(p["referral_id"]);
    revenueByReferralId.set(
      id,
      (revenueByReferralId.get(id) ?? 0) + (Number(p["referrer_credits_awarded"]) || 0),
    );
  }

  interface Agg extends StandingRow {
    referralIds: Set<string>;
    refereeIds: Set<string>;
  }
  const byReferrer = new Map<string, Agg>();
  for (const r of referralRows) {
    const referrerUserId = String(r["referrer_user_id"]);
    const createdAt = r["created_at"] ? String(r["created_at"]) : "";
    let agg = byReferrer.get(referrerUserId);
    if (!agg) {
      agg = {
        referrerUserId,
        signups: 0,
        qualifiedSignups: 0,
        revenue: 0,
        firstSignup: createdAt,
        displayName: null,
        slug: null,
        referralIds: new Set(),
        refereeIds: new Set(),
      };
      byReferrer.set(referrerUserId, agg);
    }
    agg.signups += 1;
    const refereeUserId = r["referee_user_id"] ? String(r["referee_user_id"]) : null;
    if (refereeUserId) agg.refereeIds.add(refereeUserId);
    if (createdAt && (!agg.firstSignup || createdAt < agg.firstSignup)) {
      agg.firstSignup = createdAt;
    }
    agg.referralIds.add(String(r["id"]));
  }
  for (const agg of byReferrer.values()) {
    for (const id of agg.referralIds) {
      agg.revenue += revenueByReferralId.get(id) ?? 0;
    }
  }

  /* Qualified signups (Charts OD3): a referral counts toward the
     contest only when its referee has a creator_profiles row — the
     same gate that releases the 1,000 VB welcome (lib/referral-welcome
     hasCreatorProfile: ANY profile row counts, public or not). The
     profile read below therefore covers referee ids as well as
     referrer ids: existence in the returned set is the qualified test,
     while public names still come only from PUBLIC referrer profiles,
     as before. */
  const refereeIdSet = new Set<string>();
  for (const agg of byReferrer.values()) {
    for (const id of agg.refereeIds) refereeIdSet.add(id);
  }
  const ids = [...new Set([...byReferrer.keys(), ...refereeIdSet])];
  if (ids.length > 0) {
    const supabase = getSupabaseAdmin();
    const { data: profiles, error } = await supabase
      .from("creator_profiles")
      .select("user_id, display_name, slug, is_public")
      .in("user_id", ids);
    if (error) throw new Error(`standings read failed (creator_profiles): ${error.message}`);
    const profileUserIds = new Set<string>();
    for (const p of (profiles ?? []) as Array<Record<string, unknown>>) {
      profileUserIds.add(String(p["user_id"]));
      if (p["is_public"] !== true) continue;
      const agg = byReferrer.get(String(p["user_id"]));
      if (agg) {
        agg.displayName = (p["display_name"] as string | null) ?? null;
        agg.slug = (p["slug"] as string | null) ?? null;
      }
    }
    for (const agg of byReferrer.values()) {
      agg.qualifiedSignups = [...agg.refereeIds].filter((id) => profileUserIds.has(id)).length;
    }
  }

  return [...byReferrer.values()]
    .sort(
      (a, b) =>
        b.signups - a.signups ||
        b.revenue - a.revenue ||
        a.firstSignup.localeCompare(b.firstSignup),
    )
    .map(({ referralIds: _ids, refereeIds: _refIds, ...row }) => row);
}

async function getStandings(window: LeaderboardWindow): Promise<StandingRow[]> {
  const { start, end } = windowBounds(window);
  const rows = await computeStandings(start, end);
  return rows.slice(0, 50);
}

function badgeForSignups(signups: number): { stars: number; title: string } | null {
  const { tier } = getPromoterTier(signups);
  return tier ? { stars: tier.stars, title: tier.title } : null;
}

/* Public badge for a user — used on creator profiles (/artist/:slug) and
   the leaderboard. Returns null when the user has no referrals yet. */
export async function getRecruiterBadgeForUser(userId: string): Promise<
  { stars: number; title: string; signups: number; ratePct: number } | null
> {
  try {
    const supabase = getSupabaseAdmin();
    const { count } = await supabase
      .from("referrals")
      .select("id", { count: "exact", head: true })
      .eq("referrer_user_id", userId);
    const signups = count ?? 0;
    const badge = badgeForSignups(signups);
    if (!badge) return null;
    return { ...badge, signups, ratePct: PROMOTER_TIERS.find((t) => t.stars === badge.stars)?.ratePct ?? 25 };
  } catch {
    return null;
  }
}

/* GET /api/referrals/leaderboard?window=weekly|monthly|alltime — public.
   The competitive layer: names, signups, revenue, tier badges. */
router.get("/referrals/leaderboard", async (req, res) => {
  try {
    const window = (String(req.query["window"] ?? "monthly") as LeaderboardWindow);
    if (!["weekly", "monthly", "alltime"].includes(window)) {
      res.status(400).json({ error: "Invalid window." });
      return;
    }
    const rows = await getStandings(window);
    res.json({
      window,
      entries: rows.map((r, i) => ({
        rank: i + 1,
        name: r.displayName ?? "Anonymous Recruiter",
        slug: r.slug,
        signups: r.signups,
        revenue: r.revenue,
        badge: badgeForSignups(r.signups),
      })),
    });
  } catch (err: unknown) {
    req.log.error({ err }, "referrals/leaderboard error");
    res.status(500).json({ error: "Failed to load leaderboard." });
  }
});

/* ── Monthly contest settlement ──────────────────────────────────────────
   Runs lazily on /api/referrals/contest hits (guarded so concurrent hits
   can't double-settle) and is exported for any future cron. Exactly-once
   payouts: a prize row is inserted only if none exists for
   (contest_id, referrer_user_id); the UNIQUE constraint is the last guard. */
let settleInFlight: Promise<void> | null = null;

function monthPeriod(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function ensureOpenContest(period: string, startsAt: Date, endsAt: Date): Promise<string> {
  const supabase = getSupabaseAdmin();
  const { data: existing } = await supabase
    .from("referral_contests")
    .select("id")
    .eq("period", period)
    .maybeSingle();
  if (existing) return existing.id as string;
  const { data: created, error } = await supabase
    .from("referral_contests")
    .insert({
      period,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      prizes: CONTEST_PRIZES,
      min_signups_to_qualify: CONTEST_MIN_SIGNUPS,
      status: "open",
    })
    .select("id")
    .single();
  if (error || !created) throw new Error("Could not create contest row");
  return created.id as string;
}

async function settleOneContest(contestId: string, startsAt: Date, endsAt: Date): Promise<void> {
  const supabase = getSupabaseAdmin();
  /* Settlement standings come from computeStandings — the same
     Supabase store the payouts were written to. (This was the second
     drizzle/DATABASE_URL read; settling from a store the award path
     never writes could crown the wrong winners or none at all.) */
  const standings = await computeStandings(startsAt, endsAt);
  /* Contest qualification (Charts OD3) counts QUALIFIED signups only —
     referees who created a creator profile. Raw signups still order
     the public leaderboard, but the prize race re-ranks qualifiers by
     qualified signups (tiebreak = revenue, then first signup), so
     throwaway signups can neither qualify a referrer nor inflate
     their rank. */
  const qualifiers = standings
    .filter((s) => s.qualifiedSignups >= CONTEST_MIN_SIGNUPS)
    .sort(
      (a, b) =>
        b.qualifiedSignups - a.qualifiedSignups ||
        b.revenue - a.revenue ||
        a.firstSignup.localeCompare(b.firstSignup),
    );

  let payoutFailures = 0;
  for (const prize of CONTEST_PRIZES) {
    const winner = qualifiers[prize.rank - 1];
    if (!winner) continue; // nobody qualified at this rank — pool keeps it
    // Idempotency: skip if a prize row already exists for this winner
    const { data: existing } = await supabase
      .from("referral_contest_prizes")
      .select("id")
      .eq("contest_id", contestId)
      .eq("referrer_user_id", winner.referrerUserId)
      .maybeSingle();
    if (existing) continue;
    const { error } = await supabase.from("referral_contest_prizes").insert({
      contest_id: contestId,
      rank: prize.rank,
      referrer_user_id: winner.referrerUserId,
      // The prize row records the CONTEST count that won the prize —
      // qualified signups, not the raw signup count.
      signups: winner.qualifiedSignups,
      revenue_earned: winner.revenue,
      prize_credits: prize.prizeCredits,
    });
    if (error) {
      // Unique-violation = a parallel settler already paid — never double-pay
      logger.info({ contestId, winner: winner.referrerUserId, error: error.message }, "Contest prize skipped (already awarded)");
      continue;
    }
    try {
      await addCreditsToProfile(winner.referrerUserId, prize.prizeCredits);
    } catch (payErr) {
      // The prize row is the claim and the payment is not atomic with it:
      // if the payment fails, RELEASE the claim (delete the row) so the
      // next settle pass retries this winner. Previously the row stayed,
      // every later pass skipped the winner as "already awarded", and the
      // contest was marked settled below — the prize was never paid.
      payoutFailures++;
      logger.error(
        { err: payErr, contestId, rank: prize.rank, winner: winner.referrerUserId },
        "Referral contest prize payment failed — releasing the prize claim for retry"
      );
      const { error: releaseErr } = await supabase
        .from("referral_contest_prizes")
        .delete()
        .eq("contest_id", contestId)
        .eq("referrer_user_id", winner.referrerUserId);
      if (releaseErr) {
        logger.error(
          { err: releaseErr, contestId, winner: winner.referrerUserId },
          "CRITICAL: prize claim release failed — winner may be stuck unpaid; manual reconciliation required"
        );
      }
      continue;
    }
    logger.info(
      { contestId, rank: prize.rank, winner: winner.referrerUserId, prize: prize.prizeCredits },
      "Referral contest prize awarded"
    );
  }

  if (payoutFailures > 0) {
    // Leave the contest OPEN so the lazy settle retries the released
    // prizes on the next pass instead of sealing them unpaid.
    logger.error(
      { contestId, payoutFailures },
      "Referral contest left unsettled — some prizes failed and were released for retry"
    );
    return;
  }

  await supabase
    .from("referral_contests")
    .update({ status: "settled", settled_at: new Date().toISOString() })
    .eq("id", contestId);
}

export async function settleReferralContests(): Promise<void> {
  if (settleInFlight) return settleInFlight;
  settleInFlight = (async () => {
    try {
        const supabase = getSupabaseAdmin();
      // Ensure a row exists for the current month (so the frontend always
      // has a contest to render), then settle every ended-but-open month.
      const now = new Date();
      const curPeriod = monthPeriod(now);
      const curStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const curEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      await ensureOpenContest(curPeriod, curStart, curEnd);

      const { data: open } = await supabase
        .from("referral_contests")
        .select("id, period, starts_at, ends_at")
        .eq("status", "open");
      for (const c of open ?? []) {
        if (new Date(c.ends_at as string) >= now) continue;
        const start = new Date(c.starts_at as string);
        const end = new Date(c.ends_at as string);
        // Double-check nobody settled it between our read and now
        const { data: fresh } = await supabase
          .from("referral_contests")
          .select("status")
          .eq("id", c.id)
          .single();
        if (fresh?.status !== "open") continue;
        await settleOneContest(c.id as string, start, end);
      }
    } catch (err: unknown) {
      logger.error({ err }, "settleReferralContests failed");
    } finally {
      settleInFlight = null;
    }
  })();
  return settleInFlight;
}

/* GET /api/referrals/contest — public. Current contest: countdown, rules,
   prizes, live standings, and the last settled month's winners (shareable). */
router.get("/referrals/contest", async (req, res) => {
  try {
    // Lazy settlement: ended months pay out on the next hit after month-end.
    settleReferralContests().catch(() => {});
    const supabase = getSupabaseAdmin();
    const now = new Date();
    const period = monthPeriod(now);
    const curStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const curEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    await ensureOpenContest(period, curStart, curEnd);

    const standings = await getStandings("monthly");

    // Last settled month — the winner announcement
    const { data: lastSettled } = await supabase
      .from("referral_contests")
      .select("id, period")
      .eq("status", "settled")
      .order("period", { ascending: false })
      .limit(1)
      .maybeSingle();
    let winners: Array<{
      rank: number; name: string; slug: string | null; signups: number;
      prizeCredits: number; badge: { stars: number; title: string } | null;
    }> = [];
    let winnerPeriod: string | null = null;
    if (lastSettled) {
      const { data: prizeRows } = await supabase
        .from("referral_contest_prizes")
        .select("rank, referrer_user_id, signups, prize_credits")
        .eq("contest_id", lastSettled.id)
        .order("rank", { ascending: true });
      const ids = (prizeRows ?? []).map((p) => p.referrer_user_id as string);
      const { data: profiles } = ids.length
        ? await supabase.from("creator_profiles").select("user_id, display_name, slug, is_public").in("user_id", ids)
        : { data: [] as Array<{ user_id: string; display_name: string; slug: string; is_public: boolean }> };
      const byId = new Map((profiles ?? []).map((p) => [p.user_id as string, p]));
      winners = (prizeRows ?? []).map((p) => {
        const prof = byId.get(p.referrer_user_id as string);
        const publicName = prof && (prof.is_public as boolean) ? (prof.display_name as string) : null;
        return {
          rank: p.rank as number,
          name: publicName ?? "Anonymous Recruiter",
          slug: (prof && (prof.is_public as boolean) ? (prof.slug as string) : null),
          signups: p.signups as number,
          prizeCredits: p.prize_credits as number,
          badge: badgeForSignups(p.signups as number),
        };
      });
      winnerPeriod = lastSettled.period as string;
    }

    res.json({
      period,
      endsAt: curEnd.toISOString(),
      nowMs: now.getTime(),
      rules: CONTEST_RULES,
      prizes: CONTEST_PRIZES,
      minSignupsToQualify: CONTEST_MIN_SIGNUPS,
      standings: standings.slice(0, 10).map((r, i) => ({
        rank: i + 1,
        name: r.displayName ?? "Anonymous Recruiter",
        slug: r.slug,
        signups: r.signups,
        // Contest count carried alongside the raw count: qualification
        // (and settlement) run on qualifiedSignups (Charts OD3).
        qualifiedSignups: r.qualifiedSignups,
        revenue: r.revenue,
        badge: badgeForSignups(r.signups),
      })),
      lastWinners: winners,
      lastWinnerPeriod: winnerPeriod,
    });
  } catch (err: unknown) {
    req.log.error({ err }, "referrals/contest error");
    res.status(500).json({ error: "Failed to load contest." });
  }
});

export default router;
