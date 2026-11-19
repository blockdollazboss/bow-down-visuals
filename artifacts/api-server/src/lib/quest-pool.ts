/**
 * The weekly quest pool — the ONE envelope every free-credit game
 * reward draws from (Ring 3).
 *
 * The owner's law: free credits from the game rails cap at 300 VB
 * per member per week, and new features RIDE that envelope instead
 * of issuing new money. The pool's sources today:
 *   - weekly quest rewards (retention QUEST_DEFS claims),
 *   - the King's daily audience gifts (lib/world-king-moment),
 *   - the "Your First 10 Minutes" completion reward
 *     (lib/world-tutorial),
 *   - the Daily Quest Trio's claims (lib/daily-quests, Ring 4),
 *   - Crownfall Run game receipts (lib/game-bucs, Stack D — the
 *     downloadable game's real-Bucs earnings draw from this SAME
 *     envelope, per the owner's Oct 17 ruling the design cites;
 *     game_receipts rows carry their pool week on week_start).
 * Every payer checks the SAME sum through this module before it
 * pays: spend + amount ≤ WEEKLY_QUEST_POOL_VB, or the claim
 * refuses with the pool reason. (The Daily Drop / bonus rail is a
 * separate, separately-ruled issuance and does NOT draw here.)
 *
 * The week is Monday-anchored at New York midnight — the same
 * week the retention quest rails run on (lib/retention's
 * currentWeekStart). Both delegate to the ONE period anchor,
 * lib/period-anchors (stack1400 ruling #8): the shared weekly
 * envelope keeps ONE anchor, so it rolled from Monday-UTC to
 * Monday-NY together with the rails that mirror it.
 */

import { and, eq, gte, isNotNull, lt } from "drizzle-orm";
import {
  db,
  questProgressTable,
  kingMomentClaimsTable,
  worldTutorialProgressTable,
  dailyQuestProgressTable,
  gameReceiptsTable,
} from "@workspace/db";
import { QUEST_DEFS } from "./retention";
import { nyWeekStartKey, nyWeekWindow } from "./period-anchors";

/** The weekly free-credit envelope, in Visual Bucs. The pool was
 *  sized by the quest slate (whose rewards originally summed to
 *  300); after the 2026-11-08 Viral Sharer ruling (25 VB) the slate
 *  sums to 265 (40 + 80 + 120 + 25), and the remaining headroom is
 *  what the game's other rewards — King gifts, tutorial, Daily
 *  Trio — share. The envelope itself is unchanged: 300. */
export const WEEKLY_QUEST_POOL_VB = 300;

/** Monday of the week containing `now`, as YYYY-MM-DD, on the New
 *  York calendar — the retention rails' week key, from the ONE
 *  period anchor (lib/period-anchors). Was Monday-UTC. */
export function questPoolWeekStart(now: Date): string {
  return nyWeekStartKey(now);
}

/** The pool's five source sums for one member + week. Injectable
 *  so payers' pool math is unit-testable without a database. */
export interface QuestPoolStore {
  questClaimsVb(userId: string, weekStart: string): Promise<number>;
  kingClaimsVb(userId: string, weekStart: string): Promise<number>;
  tutorialClaimsVb(userId: string, weekStart: string): Promise<number>;
  dailyClaimsVb(userId: string, weekStart: string): Promise<number>;
  gameClaimsVb(userId: string, weekStart: string): Promise<number>;
}

/** The week window a daily row's day must fall in: [weekStart,
 *  weekStart + 7d) as YYYY-MM-DD keys — daily claims key on their
 *  palace day (migration 0150), so their weekly sum is a date
 *  range, not a week key. */
export function dailyWeekWindow(weekStart: string): { from: string; to: string } {
  const [y, m, d] = weekStart.split("-").map((p) => Number(p));
  const end = new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + 7));
  return { from: weekStart, to: end.toISOString().slice(0, 10) };
}

export const dbQuestPoolStore: QuestPoolStore = {
  async questClaimsVb(userId, weekStart) {
    const rewards = new Map(QUEST_DEFS.map((q) => [q.key, q.reward]));
    const rows = await db
      .select({ questKey: questProgressTable.questKey })
      .from(questProgressTable)
      .where(
        and(
          eq(questProgressTable.userId, userId),
          eq(questProgressTable.weekStart, weekStart),
          isNotNull(questProgressTable.claimedAt),
        ),
      );
    return rows.reduce((sum, r) => sum + (rewards.get(r.questKey) ?? 0), 0);
  },
  async kingClaimsVb(userId, weekStart) {
    const rows = await db
      .select({ amountVb: kingMomentClaimsTable.amountVb })
      .from(kingMomentClaimsTable)
      .where(
        and(
          eq(kingMomentClaimsTable.userId, userId),
          gte(kingMomentClaimsTable.momentDate, weekStart),
        ),
      );
    return rows.reduce((sum, r) => sum + r.amountVb, 0);
  },
  async tutorialClaimsVb(userId, weekStart) {
    const rows = await db
      .select({ amountVb: worldTutorialProgressTable.rewardAmountVb })
      .from(worldTutorialProgressTable)
      .where(
        and(
          eq(worldTutorialProgressTable.userId, userId),
          isNotNull(worldTutorialProgressTable.rewardClaimedAt),
          // The week's opening INSTANT is NY midnight on the
          // Monday key (lib/period-anchors), not UTC midnight —
          // `${weekStart}T00:00:00.000Z` opened the window hours
          // before the NY week it names.
          gte(worldTutorialProgressTable.rewardClaimedAt, new Date(nyWeekWindow(weekStart).startIso)),
        ),
      );
    return rows.reduce((sum, r) => sum + (r.amountVb ?? 0), 0);
  },
  async dailyClaimsVb(userId, weekStart) {
    /* The amount each claim row RECORDED (reward_vb stamped at
     * claim time, the King's-gift pattern), so a later def
     * rebalance can never rewrite what a past week actually paid. */
    const { from, to } = dailyWeekWindow(weekStart);
    const rows = await db
      .select({ rewardVb: dailyQuestProgressTable.rewardVb })
      .from(dailyQuestProgressTable)
      .where(
        and(
          eq(dailyQuestProgressTable.userId, userId),
          isNotNull(dailyQuestProgressTable.claimedAt),
          gte(dailyQuestProgressTable.dayDate, from),
          lt(dailyQuestProgressTable.dayDate, to),
        ),
      );
    return rows.reduce((sum, r) => sum + (r.rewardVb ?? 0), 0);
  },
  async gameClaimsVb(userId, weekStart) {
    /* Crownfall Run receipts (lib/game-bucs): the credited_vb each
     * receipt row RECORDED at claim time, attributed to its pool
     * week on the row itself (week_start — the King's-gift pattern
     * of summing what was actually paid, keyed exactly). */
    const rows = await db
      .select({ creditedVb: gameReceiptsTable.creditedVb })
      .from(gameReceiptsTable)
      .where(
        and(
          eq(gameReceiptsTable.userId, userId),
          eq(gameReceiptsTable.weekStart, weekStart),
        ),
      );
    return rows.reduce((sum, r) => sum + r.creditedVb, 0);
  },
};

/** What one member has already drawn from this week's pool,
 *  across every source. */
export async function questPoolSpendVb(
  store: QuestPoolStore,
  userId: string,
  weekStart: string,
): Promise<number> {
  const [quests, king, tutorial, daily, game] = await Promise.all([
    store.questClaimsVb(userId, weekStart),
    store.kingClaimsVb(userId, weekStart),
    store.tutorialClaimsVb(userId, weekStart),
    store.dailyClaimsVb(userId, weekStart),
    store.gameClaimsVb(userId, weekStart),
  ]);
  return quests + king + tutorial + daily + game;
}

/** The member-facing view of the pool for the week containing
 *  `now`: the cap, what the member has drawn across every source,
 *  what is left, and the New York Monday key the numbers belong
 *  to. THE one computation every pool display rides — the
 *  install-token balance view (lib/game-bucs getGameBalanceView)
 *  and the member-session rail (GET /api/game/my-pool) both read
 *  through here, so no surface re-derives the math or re-anchors
 *  the week. */
export interface QuestPoolView {
  capVb: number;
  spentVb: number;
  remainingVb: number;
  /** Monday (YYYY-MM-DD) of the New York week this view
   *  describes — the period the spent/remaining numbers cover. */
  weekStart: string;
}

export async function getQuestPoolView(
  store: QuestPoolStore,
  userId: string,
  now: Date = new Date(),
): Promise<QuestPoolView> {
  const weekStart = questPoolWeekStart(now);
  const spentVb = await questPoolSpendVb(store, userId, weekStart);
  return {
    capVb: WEEKLY_QUEST_POOL_VB,
    spentVb,
    remainingVb: Math.max(0, WEEKLY_QUEST_POOL_VB - spentVb),
    weekStart,
  };
}
