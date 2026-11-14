import { pgTable, uuid, text, timestamp, check, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * Moderation ladder enforcement (migration 0341, Nov 14, 2026).
 *
 * The owner-approved Moderation and Takedown Rules promise a ladder —
 * warning → 7-day posting pause → 30-day posting pause → account
 * closure — but until this table the ladder was policy text with no
 * machinery: an admin could uphold a report (content_reports →
 * "actioned") and nothing behind it could pause or close anyone.
 *
 * moderation_actions is the ladder's durable record: ONE APPEND-ONLY
 * row per enforcement decision a human admin takes on the bench
 * (POST /api/admin/reports/:id/actions, beside the queue it serves).
 * Who acted (the admin's allowlist email, the same identity the
 * content-removal rail records), when, against whom, and which report
 * prompted it (report_id — NULL for a history row not tied to one
 * report) are all on the row. Nothing here is automatic: the approved
 * rules say every report is reviewed by a person, so every row is a
 * person's decision. Filing a report still never acts on anyone.
 *
 * THE LADDER IS DERIVED, NEVER STORED AS A COUNTER: a member's state
 * (warnings count, pauses count, the active pause and its end,
 * closed-or-not) is computed from their rows in order by
 * lib/moderation-enforcement.ts in the api-server — the same
 * derive-don't-store discipline as the removal rail (a state on the
 * row, restorable). Pauses EXPIRE BY TIMESTAMP: a pause row carries
 * pause_ends_at and simply stops binding once it passes — no cron,
 * no sweeper. lift_pause ends an active pause early; reopen_account
 * reverses a closure (and lifts the Supabase ban the closure set, the
 * ban rail's existing mechanism). Closure is otherwise the final
 * rung: while closed, posting is refused at the same gate.
 *
 * A PAUSE IS ON POSTING ONLY (the approved rules' terms): reading,
 * buying, messages, and account access are untouched — enforcement
 * lives exclusively in the shared write-path gate the posting
 * surfaces share (posts, comments, shorts, group posts).
 */

export const MODERATION_ACTIONS = [
  "warn",
  "pause_7d",
  "pause_30d",
  "lift_pause",
  "close_account",
  "reopen_account",
] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** Pause lengths in days, keyed by the pause actions. */
export const MODERATION_PAUSE_DAYS: Partial<Record<ModerationAction, number>> = {
  pause_7d: 7,
  pause_30d: 30,
};

export const moderationActionsTable = pgTable("moderation_actions", {
  id:            uuid("id").primaryKey().defaultRandom(),
  subjectUserId: uuid("subject_user_id").notNull(),
  reportId:      uuid("report_id"),
  action:        text("action").notNull(),
  note:          text("note"),
  adminEmail:    text("admin_email").notNull(),
  adminUserId:   uuid("admin_user_id"),
  pauseEndsAt:   timestamp("pause_ends_at", { withTimezone: true }),
  createdAt:     timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("moderation_actions_action_check", sql`${t.action} IN ('warn', 'pause_7d', 'pause_30d', 'lift_pause', 'close_account', 'reopen_account')`),
  index("moderation_actions_subject_idx").on(t.subjectUserId, t.createdAt),
  index("moderation_actions_report_idx").on(t.reportId),
]);

const insertModerationActionSchema = createInsertSchema(moderationActionsTable).omit({ id: true, createdAt: true });
export type InsertModerationAction = z.infer<typeof insertModerationActionSchema>;
export type ModerationActionRow = typeof moderationActionsTable.$inferSelect;
