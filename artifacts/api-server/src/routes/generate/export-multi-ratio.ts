import { Router } from "express";
import { z } from "zod";
import { execFile, spawn } from "child_process";
import { promisify } from "util";
import { writeFile, readFile, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
import { requireAuth } from "../../middlewares/require-auth";
import { chargeCredits, refundCredits, OutOfCreditsError, buildChargeIdempotencyKey, voidChargeIdempotencyKey } from "../../lib/credits";
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";
import { enqueueExport } from "../../lib/export-jobs";
import { logger } from "../../lib/logger";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { stampVideoFileWithDisclosure } from "../../lib/disclosure-metadata";
import { aiDisclosureMetadataText, PROVENANCE_PLATFORM } from "../../lib/provenance";
import { fetchPublicUrl } from "../../lib/safe-fetch";
import { memberJobError } from "../../lib/job-error";

const router = Router();
const execFileAsync = promisify(execFile);

/* ─── Multi-ratio export ───
   One-click "Export for all platforms": takes a finished video and renders
   one file per requested aspect ratio — 16:9 (1280×720, YouTube),
   9:16 (720×1280, TikTok/Reels/Shorts), 1:1 (1080×1080, feed posts),
   4:5 (1080×1350, portrait feed). Each ratio is rendered to its OWN
   exact canvas (unlike auto-reframe, which always outputs 1080×1920).

   Two reframe modes:
   - "pad" (default): smart padding — the full frame is scaled to FIT inside
     the target canvas and centered over a blurred full-bleed copy of
     itself. Nothing is ever cropped.
   - "crop": center-crop to the target aspect, then scale to the target
     canvas. Fills the frame, edges are cut.

   100 Visual Bucs per ratio (env MULTI_RATIO_CREDITS_PER_RATIO).
   Charged up front after a 402 pre-check; every ratio that fails is
   automatically refunded (100 each) when the job settles. */

const COST_PER_RATIO = Number(process.env["MULTI_RATIO_CREDITS_PER_RATIO"]) || 100;

const RATIO_PRESETS = {
  "16:9": { width: 1280, height: 720,  label: "Landscape", platform: "youtube",   platformLabel: "YouTube",            blurb: "YouTube, TV, widescreen players" },
  "9:16": { width: 720,  height: 1280, label: "Vertical",  platform: "tiktok",    platformLabel: "TikTok · Reels · Shorts", blurb: "TikTok, Reels, YouTube Shorts" },
  "1:1":  { width: 1080, height: 1080, label: "Square",    platform: "instagram", platformLabel: "Instagram feed",     blurb: "Instagram / Facebook feed posts" },
  "4:5":  { width: 1080, height: 1350, label: "Portrait",  platform: "instagram", platformLabel: "Portrait feed",      blurb: "Instagram / Facebook portrait feed" },
} as const;

type RatioKey = keyof typeof RATIO_PRESETS;
type ReframeMode = "pad" | "crop";

const multiRatioSchema = z.object({
  videoUrl: z.string().trim().min(1).max(2048),
  ratios: z
    .array(z.string())
    .min(1, "Pick at least one ratio.")
    .max(4, "At most 4 ratios per export.")
    .refine(
      (arr): arr is RatioKey[] => arr.every((v) => v in RATIO_PRESETS),
      { message: `ratios must be a subset of: ${Object.keys(RATIO_PRESETS).join(", ")}` },
    ),
  mode: z.enum(["pad", "crop"]).optional().default("pad"),
  /** Optional label used by the UI handoffs (caption topic). */
  topic: z.string().trim().max(200).optional(),
  /* Virality attribution: burn "Made with Bow Down Visuals" into every
     ratio. Free/bonus exports carry it by policy; paid exports get it as
     an opt-in (paired with the watermark-removal upsell for removal). */
  attribution: z.boolean().optional().default(false),
  /** AI disclosure (lane F7 kit, more-provenance follow-up): absent = ON —
   *  each rendered ratio is stamped with the disclosure in its container
   *  metadata before upload; only an explicit false opts out. */
  aiDisclosure: z.boolean().optional(),
});

type RatioJobState = "queued" | "rendering" | "done" | "failed";

interface RatioResult {
  ratio: RatioKey;
  width: number;
  height: number;
  label: string;
  platform: string;
  platformLabel: string;
  state: RatioJobState;
  /** 0–100, parsed live from ffmpeg's progress pipe. */
  progress: number;
  url?: string;
  storageRef?: string;
  error?: string;
  /** AI-disclosure stamp outcome for this ratio's file — set when the
      render finishes: "embedded" (stamped pre-upload), "off" (creator
      opted out), "stamp_failed" (stamp failed; the unstamped render
      still shipped — a stamp never fails the export). */
  aiDisclosure?: "embedded" | "off" | "stamp_failed";
}

interface MultiRatioJob {
  id: string;
  userId: string;
  videoUrl: string;
  mode: ReframeMode;
  attribution: boolean;
  /** AI-disclosure toggle as requested (absent in the request = true). */
  aiDisclosure: boolean;
  topic?: string;
  costTotal: number;
  costPerRatio: number;
  ratios: RatioResult[];
  state: "queued" | "active" | "done" | "failed";
  createdAt: number;
  updatedAt: number;
  error?: string;
  refunded?: number;
  /** Duplicate-submit guard (stack300 item 64): derived from
   *  (user + params hash) at creation and stored on the durable row;
   *  a duplicate POST inside the dedup window returns this job. */
  attemptKey?: string | null;
}

/* Job store (Stack-100 #3, A-08): the live working copy stays in this
   Map, but every job is ALSO a multi_ratio_jobs row (migration 0218),
   written at creation and on every transition. The full cost is charged
   up front, so the row is the money record: if the process dies
   mid-render, boot recovery (recoverInterruptedMultiRatioJobs) settles
   the row — refunding every ratio that never completed — instead of the
   charge stranding with no job to poll. Outputs are durable in storage
   and their URLs live on the row's ratios, so a post-restart poll still
   delivers finished ratios. */
const jobs = new Map<string, MultiRatioJob>();
attachJobMapTtl(jobs); // 2026-10-12 OOM fix: TTL eviction (lib/job-map-sweeper)
const JOB_TTL_MS = 2 * 60 * 60 * 1000;

function pruneJobs(): void {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if ((job.state === "done" || job.state === "failed") && now - job.updatedAt > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
  void db
    .execute(sql`
      DELETE FROM multi_ratio_jobs
      WHERE state IN ('done', 'failed') AND updated_at < now() - interval '2 hours'
    `)
    .catch(() => undefined);
}

/**
 * Postgres unique_violation (SQLSTATE 23505) — raised when an insert
 * hits migration 0331's partial UNIQUE index on (user_id,
 * attempt_key). Drivers nest the pg error differently (top level, or
 * under `cause` via drizzle), so check both the code and the message.
 */
function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; cause?: unknown };
  if (e.code === "23505") return true;
  if (typeof e.message === "string" && e.message.includes("violates unique constraint")) return true;
  if (e.cause && e.cause !== err) return isUniqueViolation(e.cause);
  return false;
}

type InsertOutcome = "inserted" | "conflict" | "failed";

/**
 * Insert the durable money-record row. Three outcomes:
 * - "inserted" — the row stands; the job may start.
 * - "conflict" — a concurrent identical POST won the insert race
 *   (stack400 C-04: migration 0331's partial UNIQUE index on
 *   (user_id, attempt_key) for in-flight states; the ON CONFLICT
 *   (id) clause below arbitrates ONLY the fresh random id, so an
 *   attempt-key violation still raises). The caller returns the
 *   winner's job — this request's charge carried the same attempt
 *   key, so the ledger suppressed it as a replay: nothing was
 *   charged twice and nothing needs refunding.
 * - "failed" — the row could not be written; the caller must
 *   compensate the up-front charge (stack300 item 65): a charge with
 *   no row is a charge boot recovery can never refund.
 */
async function insertMultiRatioRow(job: MultiRatioJob): Promise<InsertOutcome> {
  try {
    await db.execute(sql`
      INSERT INTO multi_ratio_jobs
        (id, user_id, video_url, cost_total, cost_per_ratio, ratios, state, error, refunded, attempt_key)
      VALUES (${job.id}, ${job.userId}, ${job.videoUrl}, ${job.costTotal}, ${job.costPerRatio},
              ${JSON.stringify(job.ratios)}::jsonb, ${job.state}, ${job.error ?? null}, ${job.refunded ?? null},
              ${job.attemptKey ?? null})
      ON CONFLICT (id) DO NOTHING
    `);
    return "inserted";
  } catch (err) {
    if (isUniqueViolation(err)) return "conflict";
    logger.error({ err, jobId: job.id }, "[export-multi-ratio] job row insert failed");
    return "failed";
  }
}

async function persistMultiRatioJob(job: MultiRatioJob): Promise<void> {
  try {
    await db.execute(sql`
      UPDATE multi_ratio_jobs
      SET ratios = ${JSON.stringify(job.ratios)}::jsonb, state = ${job.state},
          error = ${job.error ?? null}, refunded = ${job.refunded ?? null}, updated_at = now()
      WHERE id = ${job.id}
    `);
  } catch (err) {
    logger.error({ err, jobId: job.id }, "[export-multi-ratio] job row update failed");
  }
}

function multiRatioRowToJob(row: Record<string, unknown>): MultiRatioJob {
  return {
    id: String(row["id"]),
    userId: String(row["user_id"]),
    videoUrl: String(row["video_url"]),
    /* Render inputs are process-local (not columns); a row read back is
       only ever terminal or about to be settled by recovery, never
       re-rendered, so the defaults below are display-only. */
    mode: "pad",
    attribution: false,
    /* The disclosure toggle is likewise process-local; recovered rows
       are never re-rendered, and each ratio's own stamp outcome is
       already recorded on the ratio itself. Creation default: on. */
    aiDisclosure: true,
    topic: undefined,
    costTotal: Number(row["cost_total"] ?? 0),
    costPerRatio: Number(row["cost_per_ratio"] ?? 0),
    ratios: (row["ratios"] ?? []) as RatioResult[],
    state: (row["state"] as MultiRatioJob["state"]) ?? "queued",
    createdAt: new Date(String(row["created_at"])).getTime(),
    updatedAt: new Date(String(row["updated_at"])).getTime(),
    error: (row["error"] as string | null) ?? undefined,
    refunded: row["refunded"] == null ? undefined : Number(row["refunded"]),
    attemptKey: row["attempt_key"] != null ? String(row["attempt_key"]) : null,
  };
}

async function loadMultiRatioJob(id: string): Promise<MultiRatioJob | null> {
  try {
    const r = await db.execute(sql`SELECT * FROM multi_ratio_jobs WHERE id = ${id} LIMIT 1`);
    const row = r.rows[0] as Record<string, unknown> | undefined;
    return row ? multiRatioRowToJob(row) : null;
  } catch {
    return null;
  }
}

/** Duplicate-submit window (item 64): the terminal-prune horizon. */
const DEDUP_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Item 64: find this user's still-in-flight job for the same start
 * attempt — the live Map first (same process), then the durable rows
 * (a retry that lands after a restart still dedups). Scoped to the
 * owner: an attempt key never leaks another user's job.
 */
async function findActiveMultiRatioJobByAttemptKey(
  userId: string,
  attemptKey: string,
): Promise<MultiRatioJob | null> {
  const cutoff = Date.now() - DEDUP_WINDOW_MS;
  for (const job of jobs.values()) {
    if (
      job.userId === userId &&
      job.attemptKey === attemptKey &&
      (job.state === "queued" || job.state === "active") &&
      job.createdAt > cutoff
    ) {
      return job;
    }
  }
  try {
    const r = await db.execute(sql`
      SELECT * FROM multi_ratio_jobs
      WHERE user_id = ${userId} AND attempt_key = ${attemptKey}
        AND state IN ('queued', 'active')
        AND created_at > now() - interval '2 hours'
      ORDER BY created_at DESC
      LIMIT 1
    `);
    const row = r.rows[0] as Record<string, unknown> | undefined;
    return row ? multiRatioRowToJob(row) : null;
  } catch {
    return null;
  }
}

/**
 * C-04 insert-conflict companion: find this user's job for the same
 * attempt key in ANY state. An insert conflict proves the winner
 * was in flight at insert time, but by the time the loser looks, a
 * fast-settling winner can already be terminal — the duplicate
 * answer is still that job (its charge is the one standing; this
 * request's keyed charge was suppressed as its replay).
 */
async function findMultiRatioJobByAttemptKeyAnyState(
  userId: string,
  attemptKey: string,
): Promise<MultiRatioJob | null> {
  const cutoff = Date.now() - DEDUP_WINDOW_MS;
  for (const job of jobs.values()) {
    if (job.userId === userId && job.attemptKey === attemptKey && job.createdAt > cutoff) {
      return job;
    }
  }
  try {
    const r = await db.execute(sql`
      SELECT * FROM multi_ratio_jobs
      WHERE user_id = ${userId} AND attempt_key = ${attemptKey}
        AND created_at > now() - interval '2 hours'
      ORDER BY created_at DESC
      LIMIT 1
    `);
    const row = r.rows[0] as Record<string, unknown> | undefined;
    return row ? multiRatioRowToJob(row) : null;
  } catch {
    return null;
  }
}

/* The one settlement path (A-08): refunds every ratio that never
   completed and lands the terminal state — called by the worker when a
   job finishes (normally or by exception) AND by boot recovery for
   rows a dead process left queued/active. Exactly-once rests on the
   state guard: a settled job is terminal, and settle no-ops on
   terminal jobs. */
async function settleMultiRatioJob(
  job: MultiRatioJob,
  opts: { interrupted?: boolean; error?: string } = {},
): Promise<void> {
  if (job.state === "done" || job.state === "failed") return;
  const notDone = job.ratios.filter((r) => r.state !== "done").length;
  const refund = notDone * job.costPerRatio;
  if (refund > 0) {
    /* Item 66: `refunded` may only move when the refund actually
       landed. The old code swallowed a refund failure and still
       recorded the money as refunded — an invisible, permanent lie
       on the money record. On failure: log CRITICAL (the main export
       rail's standard), persist the honest state, and leave the job
       NON-TERMINAL so boot recovery re-runs settlement and retries
       the refund instead of the loss being final. */
    try {
      await refundCredits(job.userId, refund, {
        action: job.ratios.some((r) => r.state === "done")
          ? "Multi-Ratio Export — Partial Refund"
          : "Multi-Ratio Export — Full Refund",
      });
    } catch (err) {
      logger.error(
        { err, jobId: job.id, userId: job.userId, refund },
        "[export-multi-ratio] CRITICAL: settlement refund failed — job left non-terminal so recovery retries the refund; manual reconciliation required if this persists",
      );
      await persistMultiRatioJob(job);
      return;
    }
    job.refunded = (job.refunded ?? 0) + refund;
    /* C-04: money came back for this attempt — void the charge's
       idempotency key (the Lane V3 F1 pattern) so a fresh identical
       POST charges again instead of being suppressed as a replay of
       a charge that no longer stands (and then settling refunds
       against money never taken). Best-effort by design:
       voidChargeIdempotencyKey never throws, and a failed void is
       logged CRITICAL inside it. */
    if (job.attemptKey) {
      await voidChargeIdempotencyKey(job.attemptKey);
    }
  }
  if (opts.interrupted) {
    job.state = "failed";
    job.error = "interrupted_by_restart";
  } else if (job.ratios.some((r) => r.state === "done")) {
    job.state = "done";
  } else {
    job.state = "failed";
    job.error = opts.error ?? job.ratios.find((r) => r.error)?.error ?? "All ratio renders failed.";
  }
  job.updatedAt = Date.now();
  await persistMultiRatioJob(job);
}

/* Boot recovery (A-08): settle every job a previous process left
   queued/active — refund the ratios that never completed, keep the
   finished ratios' durable URLs on the row, mark it failed
   'interrupted_by_restart'. Called once from index.ts after listen. */
export async function recoverInterruptedMultiRatioJobs(): Promise<void> {
  try {
    const r = await db.execute(sql`
      SELECT * FROM multi_ratio_jobs WHERE state IN ('queued', 'active')
      ORDER BY created_at ASC LIMIT 100
    `);
    for (const row of r.rows as Record<string, unknown>[]) {
      const job = multiRatioRowToJob(row);
      await settleMultiRatioJob(job, { interrupted: true });
      logger.info({ jobId: job.id, refunded: job.refunded ?? 0 }, "[export-multi-ratio] recovered interrupted job");
    }
  } catch (err) {
    logger.error({ err }, "[export-multi-ratio] boot recovery failed");
  }
}

function publicJob(job: MultiRatioJob) {
  const done = job.ratios.filter((r) => r.state === "done").length;
  const failed = job.ratios.filter((r) => r.state === "failed").length;
  const total = job.ratios.length;
  const avg =
    total === 0 ? 0 : Math.round(job.ratios.reduce((s, r) => s + r.progress, 0) / total);
  return {
    jobId: job.id,
    state: job.state,
    mode: job.mode,
    attribution: job.attribution,
    aiDisclosure: job.aiDisclosure,
    topic: job.topic ?? null,
    costPerRatio: job.costPerRatio,
    costTotal: job.costTotal,
    refunded: job.refunded ?? 0,
    progress: job.state === "done" ? 100 : job.state === "failed" ? 0 : avg,
    completedRatios: done,
    failedRatios: failed,
    totalRatios: total,
    error: job.error ?? null,
    ratios: job.ratios.map((r) => ({
      ratio: r.ratio,
      width: r.width,
      height: r.height,
      label: r.label,
      platform: r.platform,
      platformLabel: r.platformLabel,
      state: r.state,
      progress: r.progress,
      url: r.url ?? null,
      error: r.error ?? null,
      aiDisclosure: r.aiDisclosure ?? null,
    })),
  };
}

router.get("/multi-ratio/ratios", requireAuth, (_req, res) => {
  res.json({
    costPerRatio: COST_PER_RATIO,
    ratios: Object.entries(RATIO_PRESETS).map(([key, v]) => ({
      key,
      width: v.width,
      height: v.height,
      label: v.label,
      platform: v.platform,
      platformLabel: v.platformLabel,
      blurb: v.blurb,
    })),
  });
});

router.post("/export-multi-ratio", requireAuth, async (req, res) => {
  const parsed = multiRatioSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }

  const ratios = [...new Set(parsed.data.ratios)]; // de-dupe
  const costTotal = ratios.length * COST_PER_RATIO;

  /* Item 64: duplicate-submit guard — BEFORE any charge. The attempt
     key is derived from (user + params hash), or taken from the
     client's Idempotency-Key header when it sends one. A duplicate
     POST while the original job is queued/active returns THAT job:
     no second charge, no second render. */
  const attemptKey = buildChargeIdempotencyKey(
    "multi_ratio_export",
    req.userId!,
    req.header("Idempotency-Key") ?? null,
    {
      videoUrl: parsed.data.videoUrl,
      ratios,
      mode: parsed.data.mode,
      attribution: parsed.data.attribution,
      aiDisclosure: parsed.data.aiDisclosure !== false,
      topic: parsed.data.topic ?? null,
    },
  );
  const existing = await findActiveMultiRatioJobByAttemptKey(req.userId!, attemptKey);
  if (existing) {
    res.status(202).json({
      ...publicJob(existing),
      creditsRemaining: req.userCredits ?? 0,
      duplicate: true,
    });
    return;
  }

  const currentCredits = req.userCredits ?? 0;
  if (currentCredits < costTotal) {
    res.status(402).json({
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating.",
      creditsRequired: costTotal,
    });
    return;
  }

  /* C-04: the charge carries the attempt key as its idempotencyKey —
     the credits ledger then suppresses a concurrent duplicate's
     charge as a replay of the winner's, so the pair lands exactly
     one charge even before the job-row constraint (migration 0331)
     is consulted. */
  let creditsAfter: number;
  try {
    creditsAfter = await chargeCredits(req.userId!, costTotal, {
      action: `Multi-Ratio Export (${ratios.join(", ")})`,
    }, { idempotencyKey: attemptKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({ error: "out_of_credits", message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating." });
      return;
    }
    throw err;
  }

  const job: MultiRatioJob = {
    id: randomUUID(),
    userId: req.userId!,
    videoUrl: parsed.data.videoUrl,
    mode: parsed.data.mode,
    attribution: parsed.data.attribution,
    aiDisclosure: parsed.data.aiDisclosure !== false,
    topic: parsed.data.topic,
    costTotal,
    costPerRatio: COST_PER_RATIO,
    ratios: ratios.map((ratio) => {
      const preset = RATIO_PRESETS[ratio];
      return {
        ratio,
        width: preset.width,
        height: preset.height,
        label: preset.label,
        platform: preset.platform,
        platformLabel: preset.platformLabel,
        state: "queued" as const,
        progress: 0,
      };
    }),
    state: "queued",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    attemptKey,
  };

  const insertOutcome = await insertMultiRatioRow(job);
  if (insertOutcome === "conflict") {
    /* C-04: a concurrent identical POST won the insert race — its
       job is the answer, exactly like the dedup lookup hit above.
       This request never charged separately (its keyed charge was
       suppressed as a replay of the winner's), so there is nothing
       to refund and nothing to render twice. */
    const winner = await findMultiRatioJobByAttemptKeyAnyState(req.userId!, attemptKey);
    if (winner) {
      res.status(202).json({
        ...publicJob(winner),
        creditsRemaining: creditsAfter,
        duplicate: true,
      });
      return;
    }
    /* The winner vanished between the conflict and the lookup
       (settled AND pruned inside the same instant — a crack in the
       race, not a state the money can be wrong in: the conflict
       proves this charge was suppressed, so no charge stands for
       this request). Refuse honestly rather than invent a job. */
    res.status(503).json({
      error: "export_unavailable",
      message: "The export could not be started and no charge was taken. Please try again.",
    });
    return;
  }
  if (insertOutcome === "failed") {
    /* Item 65: the durable row is the money record boot recovery
       settles from. If it cannot be written, the up-front charge
       would strand with no row to refund from — so compensate NOW,
       in the live request: refund in full and refuse the start
       honestly. If the compensating refund itself fails, log
       CRITICAL for manual reconciliation (the main export rail's
       standard) rather than letting the charge vanish silently. */
    let refundedNow = true;
    try {
      await refundCredits(req.userId!, costTotal, {
        action: "Multi-Ratio Export — Refund (job record failed)",
      });
    } catch (refundErr) {
      refundedNow = false;
      logger.error(
        { err: refundErr, jobId: job.id, userId: req.userId, costTotal },
        "[export-multi-ratio] CRITICAL: job row insert failed AND the compensating refund failed — manual reconciliation required",
      );
    }
    if (refundedNow) {
      /* C-04: the refunded charge's key is void — otherwise a retry
         of this same request would be suppressed as a replay and
         render against money that was given back. */
      await voidChargeIdempotencyKey(attemptKey);
    }
    res.status(503).json({
      error: "export_unavailable",
      message: refundedNow
        ? "The export could not be started, so your Visual Bucs were refunded in full. Please try again."
        : "The export could not be started. Your charge has been flagged for restoration — if it is not back in your balance shortly, contact support.",
    });
    return;
  }

  jobs.set(job.id, job);
  pruneJobs();

  // Background render through the shared single-slot export queue so a
  // multi-ratio batch never starves (or stampedes) the render box.
  enqueueExport(() => runMultiRatioJob(job.id));

  res.status(202).json({ ...publicJob(job), creditsRemaining: creditsAfter });
});

router.get("/export-multi-ratio/job/:jobId", requireAuth, async (req, res) => {
  const jobIdParam = req.params.jobId;
  let job = typeof jobIdParam === "string" ? jobs.get(jobIdParam) : undefined;
  if (!job && typeof jobIdParam === "string") {
    /* Not in this process's memory — the durable row (A-08) still
       answers, e.g. after a restart settled or finished the job. */
    job = (await loadMultiRatioJob(jobIdParam)) ?? undefined;
  }
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Job not found." });
    return;
  }
  res.json(publicJob(job));
});

/* ─── Worker ─────────────────────────────────────────────────── */

async function probeDurationSeconds(mediaPath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=nw=1:nk=1",
      mediaPath,
    ], { timeout: 60_000 });
    const n = parseFloat(String(stdout).trim());
    return isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Smart-pad filter: blurred full-bleed background + source fit inside. */
function padFilter(width: number, height: number): string {
  return (
    `[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,` +
    `crop=${width}:${height},boxblur=20:1[bg];` +
    `[0:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,format=rgba[fg];` +
    `[bg][fg]overlay=(W-w)/2:(H-h)/2`
  );
}

/* Attribution burn-in: gold "Made with Bow Down Visuals" tag, bottom-center,
   small and semi-transparent — the standing attribution playbook for
   free/bonus exports; opt-in here because multi-ratio is a paid export. */
const ATTRIBUTION_FONT_CANDIDATES = [
  "/usr/share/fonts/bdv/Poppins-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
];

async function resolveAttributionFont(): Promise<string | null> {
  const { access } = await import("fs/promises");
  for (const p of ATTRIBUTION_FONT_CANDIDATES) {
    try {
      await access(p);
      return p;
    } catch {
      /* try next */
    }
  }
  return null;
}

function escapeDrawtext(t: string): string {
  return t
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/:/g, "\\:")
    .replace(/%/g, "%%");
}

function attributionDrawtext(fontfile: string, width: number): string {
  const size = Math.max(14, Math.round(width / 40));
  return `drawtext=fontfile='${fontfile}':text='${escapeDrawtext("Made with Bow Down Visuals")}':` +
    `fontsize=${size}:fontcolor=0xFFD75E@0.75:x=(w-text_w)/2:y=h-${size + 18}:` +
    `borderw=1:bordercolor=0x000000@0.6`;
}

/** Center-crop filter: crop to target aspect, then scale to exact canvas. */
function cropFilter(width: number, height: number): string {
  const target = width / height;
  const t = target.toFixed(6);
  return (
    `crop='if(gt(iw/ih,${t}),ih*${t},iw)':'if(gt(iw/ih,${t}),ih,iw/${t})',` +
    `scale=${width}:${height},setsar=1`
  );
}

function runFfmpegWithProgress(
  inputPath: string,
  filter: string,
  outputPath: string,
  durationSec: number,
  onProgress: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-y", "-i", inputPath,
      "-filter_complex", filter,
      "-c:v", "libx264", "-preset", "fast", "-crf", "18",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k",
      "-progress", "pipe:1",
      "-nostats",
      outputPath,
    ]);
    let stderrTail = "";
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      for (const line of text.split("\n")) {
        const m = line.match(/^out_time_ms=(\d+)/);
        if (m && durationSec > 0) {
          const pct = Math.min(99, Math.round((Number(m[1]) / 1_000_000 / durationSec) * 100));
          onProgress(pct);
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    });
    child.on("error", (err) => done(err));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done(new Error("Render timed out."));
    }, 30 * 60 * 1000);
    timer.unref?.();
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) done();
      else done(new Error(`ffmpeg exited with code ${code}: ${stderrTail.slice(-500)}`));
    });
  });
}

async function runMultiRatioJob(jobId: string): Promise<void> {
  const job = jobs.get(jobId);
  if (!job || job.state !== "queued") return;
  job.state = "active";
  job.updatedAt = Date.now();
  void persistMultiRatioJob(job);

  const workDir = await mkdtemp(join(tmpdir(), "multi-ratio-"));
  const inputPath = join(workDir, "input.mp4");
  let settled = false;

  try {
    const vidRes = await fetchPublicUrl(job.videoUrl, { signal: AbortSignal.timeout(180_000) });
    if (!vidRes.ok) throw new Error("Could not download the source video.");
    await writeFile(inputPath, Buffer.from(await vidRes.arrayBuffer()));

    const durationSec = await probeDurationSeconds(inputPath);
    const attributionFont = job.attribution ? await resolveAttributionFont() : null;

    for (const ratio of job.ratios) {
      ratio.state = "rendering";
      ratio.progress = 1;
      job.updatedAt = Date.now();
      const outputPath = join(workDir, `out-${ratio.ratio.replace(":", "x")}.mp4`);
      try {
        let filter = job.mode === "crop"
          ? cropFilter(ratio.width, ratio.height)
          : padFilter(ratio.width, ratio.height);
        if (job.attribution && attributionFont) {
          filter += `,${attributionDrawtext(attributionFont, ratio.width)}`;
        }
        await runFfmpegWithProgress(
          inputPath, filter, outputPath, durationSec,
          (pct) => { ratio.progress = pct; },
        );
        /* AI-disclosure stamp (lane F7 kit): DEFAULT ON — the rendered
           ratio is remuxed by stream copy (no re-encode) with the
           disclosure in its container metadata BEFORE upload. A failed
           stamp NEVER fails the ratio: the unstamped render ships and
           the job reports stamp_failed honestly. */
        let uploadPath = outputPath;
        if (!job.aiDisclosure) {
          ratio.aiDisclosure = "off";
        } else {
          const stampedPath = join(workDir, `disclosed-${ratio.ratio.replace(":", "x")}.mp4`);
          const stamped = await stampVideoFileWithDisclosure(outputPath, stampedPath, {
            text: aiDisclosureMetadataText({ createdWith: { tool: "Multi-Ratio Export", model: null, platform: PROVENANCE_PLATFORM } }),
            tool: "Multi-Ratio Export",
          });
          if (stamped) {
            uploadPath = stampedPath;
            ratio.aiDisclosure = "embedded";
          } else {
            ratio.aiDisclosure = "stamp_failed";
            logger.warn({ jobId, ratio: ratio.ratio }, "[export-multi-ratio] AI-disclosure stamp failed; shipping unstamped");
          }
        }
        const buffer = await readFile(uploadPath);
        const slug = ratio.ratio.replace(":", "x");
        const objectName = `multi-ratio/${job.userId}/${job.id}/${slug}.mp4`;
        const storageRef = await uploadMediaToSupabaseStorage(objectName, buffer, "video/mp4");
        const url = await refreshSupabaseStorageUrl(storageRef);
        ratio.state = "done";
        ratio.progress = 100;
        ratio.url = url;
        ratio.storageRef = storageRef;
      } catch (err) {
        /* W9-A03: the raw seam error is ffmpeg stderr (command line +
           /tmp paths) — it goes to the server log only. The stored
           ratio.error carries house copy only. */
        const message = memberJobError(err, "Render failed.");
        logger.error({ err, jobId, ratio: ratio.ratio }, "[export-multi-ratio] ratio failed");
        ratio.state = "failed";
        ratio.progress = 0;
        ratio.error = message;
      } finally {
        job.updatedAt = Date.now();
        void persistMultiRatioJob(job);
      }
    }

    /* Settle (A-08): refund every ratio that never completed and land
       the terminal state on the durable row — the same function boot
       recovery calls for jobs a dead process left behind. */
    settled = true;
    await settleMultiRatioJob(job);
  } catch (err) {
    /* W9-A03: the raw seam error is Node fetch prose (or ffmpeg
       stderr) — it goes to the server log only. The stored job.error
       carries house copy only. */
    const message = memberJobError(err, "Multi-ratio export failed.");
    logger.error({ err, jobId }, "[export-multi-ratio] job failed");
    if (!settled) {
      /* Never settled (e.g. the source download failed before any
         ratio rendered): settle refunds everything not done — which
         here is the full charge. */
      await settleMultiRatioJob(job, { error: message });
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export default router;
