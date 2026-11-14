/**
 * moderation-enforcement.ts — the ladder behind the Moderation and
 * Takedown Rules (migration 0341, Nov 14, 2026).
 *
 * The approved rules promise warning → 7-day posting pause → 30-day
 * posting pause → account closure. The bench records each human
 * admin's decision in moderation_actions (routes/admin.ts); THIS
 * module is the half that makes those decisions bind:
 *
 * - deriveModerationState: a member's ladder state computed from
 *   their action rows in order — warnings and pauses counted, the
 *   active pause read off the latest pause that no lift/closure
 *   superseded, closure read off the latest close/reopen. Nothing
 *   is stored as a counter, so the record and the state can never
 *   disagree (the removal rail's derive-don't-store discipline).
 * - Expiry is a timestamp comparison: a pause whose pause_ends_at
 *   has passed simply no longer binds. No cron, no sweeper.
 * - postingGate: the ONE shared write-path check. Every posting
 *   surface the report rail covers mounts it (posts + replies in
 *   routes/social.ts, wall + media comments in
 *   routes/creator-platform.ts, shorts in routes/shorts.ts, group
 *   posts + forum threads/replies in routes/community.ts), so a
 *   pause binds identically everywhere instead of per-route copies
 *   drifting apart.
 *
 * A pause is on POSTING ONLY (the rules' own terms): this gate
 * never touches reads, purchases, messages, or account access.
 *
 * Failure posture: if the state read itself fails — including on a
 * database where migration 0341 has not landed yet — the gate logs
 * and lets the write through. A moderation pause is a policy state,
 * not an auth or money gate; taking every posting surface down
 * because the enforcement table is unreachable would be the worse
 * failure, and the pre-0341 behavior of the site is exactly
 * "no pauses exist". Admins are exempt (lib/admin.ts doctrine:
 * ADMIN_EMAILS accounts carry no customer policy restrictions —
 * and the bench refuses to record actions against them anyway).
 */
import type { Request, Response, NextFunction } from "express";
import { asc, eq, inArray } from "drizzle-orm";
import { db, moderationActionsTable, type ModerationActionRow } from "@workspace/db";
import { isAdminRequest } from "./admin";

export interface ModerationState {
  /** Recorded warnings (the ladder's first rung), all time. */
  warnings: number;
  /** Recorded posting pauses (7d + 30d), all time. */
  pauses: number;
  /** The end of the currently-binding pause, or null. */
  activePauseEndsAt: Date | null;
  /** True while the account stands closed (the final rung). */
  closed: boolean;
}

export const EMPTY_MODERATION_STATE: ModerationState = {
  warnings: 0,
  pauses: 0,
  activePauseEndsAt: null,
  closed: false,
};

/** Pure derivation over one member's action rows (any order — the
 *  rows are sorted by createdAt here so callers can't get it wrong). */
export function deriveModerationState(
  rows: readonly ModerationActionRow[],
  now: Date = new Date(),
): ModerationState {
  const ordered = [...rows].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  let warnings = 0;
  let pauses = 0;
  let pauseEnd: Date | null = null;
  let closed = false;
  for (const row of ordered) {
    switch (row.action) {
      case "warn":
        warnings += 1;
        break;
      case "pause_7d":
      case "pause_30d":
        pauses += 1;
        pauseEnd = row.pauseEndsAt ? new Date(row.pauseEndsAt) : null;
        break;
      case "lift_pause":
        pauseEnd = null;
        break;
      case "close_account":
        closed = true;
        pauseEnd = null;
        break;
      case "reopen_account":
        closed = false;
        break;
    }
  }
  /* Expiry is automatic: a pause whose end has passed no longer
     binds, whether or not any later row mentions it. */
  if (pauseEnd && pauseEnd.getTime() <= now.getTime()) pauseEnd = null;
  return { warnings, pauses, activePauseEndsAt: pauseEnd, closed };
}

/** One member's ladder state, read from their durable record. */
export async function getModerationState(
  userId: string,
  now: Date = new Date(),
): Promise<ModerationState> {
  const rows = await db
    .select()
    .from(moderationActionsTable)
    .where(eq(moderationActionsTable.subjectUserId, userId))
    .orderBy(asc(moderationActionsTable.createdAt));
  return deriveModerationState(rows, now);
}

/** Ladder states for many members in one read (the admin queue
 *  enriches each row with its content owner's state). Members with
 *  no record get the empty state. */
export async function getModerationStates(
  userIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, ModerationState>> {
  const out = new Map<string, ModerationState>();
  const unique = [...new Set(userIds)];
  for (const id of unique) out.set(id, EMPTY_MODERATION_STATE);
  if (unique.length === 0) return out;
  const rows = await db
    .select()
    .from(moderationActionsTable)
    .where(inArray(moderationActionsTable.subjectUserId, [...unique]))
    .orderBy(asc(moderationActionsTable.createdAt));
  const bySubject = new Map<string, ModerationActionRow[]>();
  for (const row of rows) {
    const list = bySubject.get(row.subjectUserId) ?? [];
    list.push(row);
    bySubject.set(row.subjectUserId, list);
  }
  for (const [id, list] of bySubject) out.set(id, deriveModerationState(list, now));
  return out;
}

export function moderationStateDto(state: ModerationState) {
  return {
    warnings: state.warnings,
    pauses: state.pauses,
    closed: state.closed,
    activePauseEndsAt: state.activePauseEndsAt ? state.activePauseEndsAt.toISOString() : null,
  };
}

/** "November 21, 2026" — the date form the refusal copy names. */
export function formatPauseEnd(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

/** The refusal a paused member sees — it names the pause and its
 *  end date, and says plainly what still works (the rules' terms:
 *  a pause is on posting only). */
export function pauseRefusalMessage(endsAt: Date): string {
  return (
    `Your account is paused from posting until ${formatPauseEnd(endsAt)} ` +
    "under the Moderation and Takedown Rules. You can still browse, buy, and use the " +
    "rest of your account — the pause is on posting only."
  );
}

/** The refusal a closed account sees. The appeal path is the
 *  published policy's own: appeals@bowdownvisuals.com, 14 days. */
export const CLOSED_REFUSAL_MESSAGE =
  "This account has been closed under the Moderation and Takedown Rules, so posting " +
  "is turned off. If you believe this was a mistake, you can appeal within 14 days " +
  "at appeals@bowdownvisuals.com.";

/** The refusal for this member right now, or null when they may
 *  post. Closure outranks a pause (it is the later, final rung). */
export function refusalForState(state: ModerationState): { code: string; message: string } | null {
  if (state.closed) return { code: "account_closed", message: CLOSED_REFUSAL_MESSAGE };
  if (state.activePauseEndsAt) {
    return { code: "posting_paused", message: pauseRefusalMessage(state.activePauseEndsAt) };
  }
  return null;
}

export async function postingRefusalFor(
  userId: string,
  now: Date = new Date(),
): Promise<{ code: string; message: string } | null> {
  return refusalForState(await getModerationState(userId, now));
}

/**
 * The shared write-path gate. Mount AFTER requireAuth on posting
 * routes only. Answers 403 with the pause/closure copy (the API
 * refusal IS the member-facing surface — posting UIs show API
 * errors rather than inventing their own).
 */
export async function postingGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const userId = req.userId;
  if (!userId || isAdminRequest(req)) {
    next();
    return;
  }
  try {
    const refusal = await postingRefusalFor(userId);
    if (refusal) {
      res.status(403).json({ error: refusal.message, code: refusal.code });
      return;
    }
  } catch (err) {
    req.log?.error?.({ err, userId }, "moderation: posting gate state read failed — allowing the write");
  }
  next();
}
