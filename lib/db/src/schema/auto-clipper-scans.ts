import { pgTable, text, integer, boolean, jsonb, timestamp, index } from "drizzle-orm/pg-core";

/**
 * Auto-Clipper scans (migration 0340, lane stack1600/ac-step2-scan).
 *
 * One row per long-scan: a member hands the clipper a stream or
 * long video (Twitch / YouTube link, an upload, or one of their
 * own Bow Down broadcasts) and the scan job — a durable job on
 * generation_jobs (0335), rail 'auto-clipper-scan' — reads the
 * whole thing in the background: fetch the audio, transcribe it
 * in chunks with word timings, listen for loud moments, score
 * the transcript in windows.
 *
 * This row is the scan's durable record, distinct from the job
 * row: the word-timed transcript persists here so a Quick Find
 * re-ask searches the stored words instead of re-transcribing;
 * the moments persist here past the job row's TTL; the credit
 * block carries the source creator name + canonical source URL
 * captured at resolve time (honest nulls — "source unknown" —
 * when nothing was captured, never a guessed name); and the
 * charge fields follow the house CA pattern (reserved price,
 * the charge's idempotency key, and the exactly-once refund
 * claim), so a failed scan and an empty find both refund in
 * full, exactly once.
 *
 * Status lifecycle: 'running' → 'ready' (moments found) |
 * 'empty' (nothing clip-worthy — refunded) | 'failed'
 * (refunded). `stage` names the running stage while status is
 * 'running' ('fetching-audio' | 'transcribing' | 'energy' |
 * 'scoring' | 'done').
 *
 * The rail treats this table fail-open, exactly like the
 * stored-result tables (0329 / 0330 / 0333): a missing table or
 * a failed write degrades to the in-process + generation_jobs
 * behavior and can never error the rail or double-charge.
 */
export interface AutoClipperScanTranscript {
  words: Array<{ word: string; start: number; end: number }>;
  segments: Array<{ start: number; end: number; text: string }>;
  durationSec: number;
}

export interface AutoClipperScanMoment {
  id: string;
  startSec: number;
  endSec: number;
  title: string;
  reason: string;
  /** The line the moment rests on — null for energy-only moments
   *  (a loud peak has no words; no quote is ever invented). */
  quote: string | null;
  /** Model-assessed strength 0–100, null when no model scored it. */
  score: number | null;
  /** The signals that actually produced this moment. External
   *  sources carry 'words' and/or 'energy' only. 'room' exists
   *  ONLY on a member's own Bow Down broadcast (source kind
   *  'bdv-live'), where the stream's own chat / tip / viewer rows
   *  were actually read by Auto-Highlights (step 8 bridge) — it
   *  never appears on a source whose room the site never read. */
  signals: Array<"words" | "energy" | "room">;
  /** The exact signal label for energy-only moments: 'loud peak'.
   *  Room moments carry no label: their title + reason ARE the
   *  Auto-Highlights rendering, verbatim from its numbers. */
  label: string | null;
}

export interface AutoClipperScanCredit {
  creatorName: string | null;
  sourceUrl: string | null;
}

export const autoClipperScansTable = pgTable(
  "auto_clipper_scans",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceUrl: text("source_url"),
    sourceTitle: text("source_title").notNull(),
    sourceCreator: text("source_creator"),
    durationSec: integer("duration_sec").notNull(),
    status: text("status").notNull().default("running"),
    stage: text("stage").notNull().default("fetching-audio"),
    transcript: jsonb("transcript").$type<AutoClipperScanTranscript>(),
    moments: jsonb("moments").notNull().$type<AutoClipperScanMoment[]>().default([]),
    credit: jsonb("credit").notNull().$type<AutoClipperScanCredit>().default({ creatorName: null, sourceUrl: null }),
    priceVb: integer("price_vb").notNull(),
    creditsCharged: integer("credits_charged").notNull().default(0),
    chargeKey: text("charge_key"),
    creditsRefunded: boolean("credits_refunded").notNull().default(false),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("auto_clipper_scans_user_idx").on(t.userId),
    index("auto_clipper_scans_created_idx").on(t.createdAt),
  ],
);
