import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { pgSslConfig } from "@workspace/db";
import { logger } from "./logger";
import { refreshSupabaseStorageUrl } from "./objectStorage";
import { notifyUserEvent, type UserEventInput } from "./push-events";

/**
 * Exactly-once job completion/failure notifications.
 *
 * When a lip-sync or export job reaches a terminal state, the background
 * poller calls `notifyJobCompletion` / `notifyJobFailed`. The
 * UNIQUE(job_type, job_id) constraint on `job_notifications` is the
 * exactly-once gate — INSERT … ON CONFLICT DO NOTHING — so a job can
 * never produce a second ping no matter how many times the poller, boot
 * recovery, or a relay re-checks it.
 *
 * Delivery channels are chosen with JOB_NOTIFY_CHANNEL (no code changes):
 * - `relay`   (default) — the row waits in the table; an external relay
 *               (the assistant's scheduled check) fetches it via
 *               GET /api/job-notifications/pending and ACKs it after the
 *               user has been pinged in chat. Switching the relay's
 *               destination to Discord later needs no server changes.
 * - `discord` — the server POSTs the ping straight to
 *               JOB_NOTIFY_DISCORD_WEBHOOK_URL and marks it delivered.
 * - `log`     — dev fallback: logged and marked delivered.
 * - `none`    — stored but never delivered.
 */

type JobType = "lip_sync" | "export" | "sale" | "music_export" | "multi_ratio";
type JobCompletionStatus = "completed" | "failed";
type NotifyChannel = "relay" | "discord" | "log" | "none";

interface JobNotificationInput {
  jobType: JobType;
  jobId: string;
  userId: string;
  projectId?: string | null;
  status: JobCompletionStatus;
  title: string;
  message: string;
  videoUrl?: string | null;
}

interface JobNotification extends JobNotificationInput {
  id: string;
  deliveredAt: number | null;
  deliveryChannel: string | null;
  deliveryAttempts: number;
  createdAt: number;
}

let _pool: Pool | null = null;

type DrizzleDb = ReturnType<typeof drizzle>;
let _dbOverride: DrizzleDb | null = null;
/** Test seam — never used outside tests. */
export function __setJobNotificationsDb(db: DrizzleDb | null): void {
  _dbOverride = db;
}

type ExportEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _exportEventNotifier: ExportEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setExportEventNotifier(fn: ExportEventNotifier | null): void {
  _exportEventNotifier = fn ?? notifyUserEvent;
}

function getPool(): Pool {
  if (!_pool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) {
      throw new Error("DATABASE_URL is not configured — cannot access job_notifications.");
    }
    _pool = new Pool({ connectionString, max: 5, ssl: pgSslConfig(connectionString) });
  }
  return _pool;
}

function db(): DrizzleDb {
  return _dbOverride ?? drizzle(getPool());
}

const NOTIF_COLUMNS = sql`id, job_type, job_id, user_id, project_id, status, title, message, video_url, delivered_at, delivery_channel, delivery_attempts, created_at`;

function toNotification(row: Record<string, unknown>): JobNotification {
  return {
    id: String(row["id"]),
    jobType: row["job_type"] as JobType,
    jobId: String(row["job_id"]),
    userId: String(row["user_id"]),
    projectId: row["project_id"] != null ? String(row["project_id"]) : null,
    status: row["status"] as JobCompletionStatus,
    title: String(row["title"] ?? ""),
    message: String(row["message"] ?? ""),
    videoUrl: row["video_url"] != null ? String(row["video_url"]) : null,
    deliveredAt: row["delivered_at"] != null ? new Date(row["delivered_at"] as string).getTime() : null,
    deliveryChannel: row["delivery_channel"] != null ? String(row["delivery_channel"]) : null,
    deliveryAttempts: Number(row["delivery_attempts"] ?? 0),
    createdAt: new Date(row["created_at"] as string).getTime(),
  };
}

export function getNotifyChannel(): NotifyChannel {
  const raw = (process.env["JOB_NOTIFY_CHANNEL"] ?? "relay").toLowerCase().trim();
  if (raw === "discord" || raw === "log" || raw === "none" || raw === "relay") return raw;
  logger.warn({ raw }, "[job-notifications] unknown JOB_NOTIFY_CHANNEL; falling back to relay");
  return "relay";
}

/**
 * Record a job's terminal outcome. Returns true when this call created the
 * notification, false when one already existed (exactly-once).
 * Depending on JOB_NOTIFY_CHANNEL, delivery may happen inline (discord/log)
 * or be left for the relay.
 */
export async function createJobNotification(input: JobNotificationInput): Promise<boolean> {
  const id = randomUUID();
  const res = await db().execute(sql`
    INSERT INTO job_notifications (id, job_type, job_id, user_id, project_id, status, title, message, video_url)
    VALUES (
      ${id},
      ${input.jobType},
      ${input.jobId},
      ${input.userId},
      ${input.projectId ?? null},
      ${input.status},
      ${input.title},
      ${input.message},
      ${input.videoUrl ?? null}
    )
    ON CONFLICT DO NOTHING
    RETURNING ${NOTIF_COLUMNS}
  `);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    // A notification already exists for this job — exactly-once held.
    return false;
  }
  const notification = toNotification(row);
  logger.info(
    { jobType: input.jobType, jobId: input.jobId, status: input.status },
    "[job-notifications] recorded",
  );
  const channel = getNotifyChannel();
  if (channel === "discord" || channel === "log") {
    await dispatchDirect(notification, channel).catch((err) =>
      logger.error({ err, id: notification.id }, "[job-notifications] direct dispatch failed; left for relay"),
    );
  }
  return true;
}

/** Convenience wrapper for failures — surfaces the last error as the message. */
export async function notifyJobFailed(input: Omit<JobNotificationInput, "status">): Promise<boolean> {
  return createJobNotification({ ...input, status: "failed" });
}

/** Oldest undelivered notifications, for the relay. */
export async function listPendingNotifications(limit = 20): Promise<JobNotification[]> {
  const res = await db().execute(sql`
    SELECT ${NOTIF_COLUMNS} FROM job_notifications
    WHERE delivered_at IS NULL
    ORDER BY created_at ASC
    LIMIT ${Math.max(1, Math.min(limit, 50))}
  `);
  const notifications = (res.rows as Record<string, unknown>[]).map(toNotification);
  /* Stored video values may be storage refs (mirrored at save) or signed
     URLs copied from a job result — mint a fresh playable URL per read so
     the relay never pings a dead link. */
  for (const n of notifications) {
    if (n.videoUrl) n.videoUrl = await refreshSupabaseStorageUrl(n.videoUrl);
  }
  return notifications;
}

/**
 * Retention for delivered notifications, in days. The notification file
 * itself suggests no window and the sibling job stores disagree (export
 * jobs prune at 2 hours, lip-sync/vault jobs at 7 days), so delivered
 * rows — the exactly-once audit trail — get the conservative 30 days.
 * The clock runs from `delivered_at`, never `created_at`: a row that sat
 * undelivered for weeks and was only just pinged is not old yet.
 */
export const DELIVERED_NOTIFICATION_RETENTION_DAYS = 30;

/**
 * Prune delivered notifications past the retention window. Rows with
 * `delivered_at IS NULL` are NEVER touched, whatever their age — an
 * undelivered row is still owed to the user. Returns how many rows were
 * deleted. Runs on the job-poller tick (see lib/job-poller.ts), in the
 * same best-effort spirit as the sibling job-store prunes.
 */
export async function pruneDeliveredJobNotifications(): Promise<number> {
  const res = await db().execute(sql`
    DELETE FROM job_notifications
    WHERE delivered_at IS NOT NULL
      AND delivered_at < now() - interval '30 days'
    RETURNING id
  `);
  const pruned = res.rows.length;
  if (pruned > 0) {
    logger.info({ pruned }, "[job-notifications] pruned delivered notifications past retention");
  }
  return pruned;
}

/**
 * Atomically mark a notification delivered. Returns false when the row is
 * missing or was already delivered — two relays racing the same row still
 * produce exactly one user-facing ping.
 */
export async function ackJobNotification(id: string, channel: string): Promise<boolean> {
  const res = await db().execute(sql`
    UPDATE job_notifications
    SET delivered_at = now(), delivery_channel = ${channel}
    WHERE id = ${id} AND delivered_at IS NULL
    RETURNING id
  `);
  return res.rows.length > 0;
}

/** Direct (non-relay) delivery: Discord webhook or dev log. */
async function dispatchDirect(n: JobNotification, channel: "discord" | "log"): Promise<void> {
  if (channel === "log") {
    logger.info(
      { jobType: n.jobType, jobId: n.jobId, status: n.status, title: n.title },
      `[job-notifications] ${n.title} — ${n.message}`,
    );
    await ackJobNotification(n.id, "log");
    return;
  }
  const webhookUrl = process.env["JOB_NOTIFY_DISCORD_WEBHOOK_URL"];
  if (!webhookUrl) {
    logger.warn("[job-notifications] JOB_NOTIFY_CHANNEL=discord but JOB_NOTIFY_DISCORD_WEBHOOK_URL is not set; leaving for relay");
    return;
  }
  const emoji = n.status === "completed" ? "✅" : "❌";
  const body = {
    content: `${emoji} **${n.title}**\n${n.message}${n.videoUrl ? `\n${n.videoUrl}` : ""}`,
  };
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Discord webhook HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  await ackJobNotification(n.id, "discord");
  logger.info({ id: n.id }, "[job-notifications] delivered via Discord webhook");
}

/**
 * Backfill "it's ready" pings for terminal export jobs.
 *
 * Export renders already run server-side to completion with durable state
 * (lib/export-jobs.ts) — the tab could always close — but nothing ever
 * pinged the user when one finished. Each poller tick picks up export_jobs
 * rows in done/failed (last 24h) that have no notification yet and records
 * exactly one (the UNIQUE constraint holds even if two ticks race).
 * Each fresh landing also fires the device-push event (bell + category-
 * gated ping via push-events) — exactly once, on the same landing.
 * Returns how many notifications were created.
 */
export async function notifyTerminalExportJobs(): Promise<number> {
  let rows: Record<string, unknown>[];
  try {
    const res = await db().execute(sql`
      SELECT j.id, j.user_id, j.project_id, j.state, j.result, j.error
      FROM export_jobs j
      LEFT JOIN job_notifications n
        ON n.job_type = 'export' AND n.job_id = j.id::text
      WHERE j.state IN ('done', 'failed')
        AND n.id IS NULL
        AND j.updated_at > now() - interval '24 hours'
      LIMIT 20
    `);
    rows = res.rows as Record<string, unknown>[];
  } catch (err) {
    // export_jobs may not exist yet on a fresh database — non-fatal.
    logger.warn({ err }, "[job-notifications] export backfill select failed; skipping");
    return 0;
  }
  let created = 0;
  for (const r of rows) {
    const jobId = String(r["id"]);
    const state = String(r["state"]);
    const userId = String(r["user_id"]);
    const projectId = r["project_id"] != null ? String(r["project_id"]) : null;
    try {
      let title: string;
      let message: string;
      let videoUrl: string | null = null;
      if (state === "done") {
        const result = asJsonRecord(r["result"]);
        videoUrl = typeof result?.["url"] === "string" ? (result["url"] as string) : null;
        title = "Export ready";
        message = "Your video export finished.";
      } else {
        const errRec = asJsonRecord(r["error"]);
        const raw =
          typeof errRec?.["message"] === "string" && errRec["message"]
            ? String(errRec["message"])
            : "The export failed.";
        title = "Export failed";
        message = raw.length > 500 ? `${raw.slice(0, 500)}…` : raw;
      }
      const ok = await createJobNotification({
        jobType: "export",
        jobId,
        userId,
        projectId,
        status: state === "done" ? "completed" : "failed",
        title,
        message,
        videoUrl,
      });
      if (ok) {
        created++;
        /* Device-push rail (Stack500 push foundation, exports wired
           stack600): the same exactly-once landing also lands the
           owner's bell row and — when their "money" push category is
           on (the default; the spec assigns exports to money, the
           paid-work rail) — pings their devices. This is the ONLY
           export hook: terminal transitions reach here once via the
           backfill's LEFT JOIN, createJobNotification's UNIQUE gate
           makes `ok` true exactly once per job, and a boot-recovery
           re-run of an interrupted (non-terminal) job produces no row
           until it truly finishes — so recovery can never double-fire.
           Best-effort: notifyUserEvent never throws, and this catch
           keeps a notifier failure from failing the backfill. */
        try {
          await _exportEventNotifier({
            userId,
            category: "money",
            kind: state === "done" ? "export_done" : "export_failed",
            title,
            body:
              state === "done"
                ? "Your video export finished — tap to open the project and download it."
                : message,
            link: projectId ? `/video-editor?project=${projectId}` : "/my-projects?tab=history",
          });
        } catch (err) {
          logger.warn({ err, jobId }, "[job-notifications] export push event failed (non-fatal)");
        }
      }
    } catch (err) {
      logger.warn({ err, jobId }, "[job-notifications] export backfill notification failed");
    }
  }
  return created;
}

/**
 * Backfill "it's ready" pings for terminal MUSIC (mix) export jobs
 * (stack300 item 73).
 *
 * Music-export and multi-ratio renders run server-side to completion
 * with durable rows, exactly like video exports — but nothing ever
 * pinged the user when one finished or failed: close the tab during a
 * minutes-long mix and the result arrived in silence. Same exactly-once
 * mechanics as notifyTerminalExportJobs: the poller picks up terminal
 * rows from the last 24h with no notification yet, the UNIQUE gate
 * makes the landing exactly-once, and each fresh landing also fires
 * the device-push event on the same gate.
 */
export async function notifyTerminalMusicExportJobs(): Promise<number> {
  let rows: Record<string, unknown>[];
  try {
    const res = await db().execute(sql`
      SELECT j.id, j.user_id, j.state, j.result, j.error
      FROM music_export_jobs j
      LEFT JOIN job_notifications n
        ON n.job_type = 'music_export' AND n.job_id = j.id::text
      WHERE j.state IN ('done', 'failed')
        AND n.id IS NULL
        AND j.updated_at > now() - interval '24 hours'
      LIMIT 20
    `);
    rows = res.rows as Record<string, unknown>[];
  } catch (err) {
    // music_export_jobs may not exist yet on a fresh database — non-fatal.
    logger.warn({ err }, "[job-notifications] music export backfill select failed; skipping");
    return 0;
  }
  let created = 0;
  for (const r of rows) {
    const jobId = String(r["id"]);
    const state = String(r["state"]);
    const userId = String(r["user_id"]);
    try {
      let title: string;
      let message: string;
      let mediaUrl: string | null = null;
      if (state === "done") {
        const result = asJsonRecord(r["result"]);
        mediaUrl = typeof result?.["url"] === "string" ? (result["url"] as string) : null;
        title = "Music export ready";
        message = "Your mix export finished.";
      } else {
        const raw =
          typeof r["error"] === "string" && r["error"] ? String(r["error"]) : "The music export failed.";
        title = "Music export failed";
        message = raw.length > 500 ? `${raw.slice(0, 500)}…` : raw;
      }
      const ok = await createJobNotification({
        jobType: "music_export",
        jobId,
        userId,
        projectId: null,
        status: state === "done" ? "completed" : "failed",
        title,
        message,
        videoUrl: mediaUrl,
      });
      if (ok) {
        created++;
        try {
          await _exportEventNotifier({
            userId,
            category: "money",
            kind: state === "done" ? "music_export_done" : "music_export_failed",
            title,
            body:
              state === "done"
                ? "Your mix export finished — tap to open the Audio Studio and download it."
                : message,
            link: "/audio-studio",
          });
        } catch (err) {
          logger.warn({ err, jobId }, "[job-notifications] music export push event failed (non-fatal)");
        }
      }
    } catch (err) {
      logger.warn({ err, jobId }, "[job-notifications] music export backfill notification failed");
    }
  }
  return created;
}

/**
 * Backfill "it's ready" pings for terminal MULTI-RATIO export jobs
 * (stack300 item 73). Same exactly-once mechanics as the export and
 * music-export backfills above.
 */
export async function notifyTerminalMultiRatioJobs(): Promise<number> {
  let rows: Record<string, unknown>[];
  try {
    const res = await db().execute(sql`
      SELECT j.id, j.user_id, j.state, j.ratios, j.error
      FROM multi_ratio_jobs j
      LEFT JOIN job_notifications n
        ON n.job_type = 'multi_ratio' AND n.job_id = j.id::text
      WHERE j.state IN ('done', 'failed')
        AND n.id IS NULL
        AND j.updated_at > now() - interval '24 hours'
      LIMIT 20
    `);
    rows = res.rows as Record<string, unknown>[];
  } catch (err) {
    // multi_ratio_jobs may not exist yet on a fresh database — non-fatal.
    logger.warn({ err }, "[job-notifications] multi-ratio backfill select failed; skipping");
    return 0;
  }
  let created = 0;
  for (const r of rows) {
    const jobId = String(r["id"]);
    const state = String(r["state"]);
    const userId = String(r["user_id"]);
    try {
      let title: string;
      let message: string;
      let mediaUrl: string | null = null;
      if (state === "done") {
        const ratios = Array.isArray(r["ratios"]) ? (r["ratios"] as Record<string, unknown>[]) : [];
        const firstDone = ratios.find((x) => x["state"] === "done" && typeof x["url"] === "string");
        mediaUrl = firstDone ? String(firstDone["url"]) : null;
        title = "Multi-ratio export ready";
        message = "Your multi-ratio export finished.";
      } else {
        const rawErr = typeof r["error"] === "string" ? String(r["error"]) : "";
        const raw =
          rawErr === "interrupted_by_restart"
            ? "This export was interrupted by a server restart. Every unfinished ratio was refunded."
            : rawErr || "The multi-ratio export failed.";
        title = "Multi-ratio export failed";
        message = raw.length > 500 ? `${raw.slice(0, 500)}…` : raw;
      }
      const ok = await createJobNotification({
        jobType: "multi_ratio",
        jobId,
        userId,
        projectId: null,
        status: state === "done" ? "completed" : "failed",
        title,
        message,
        videoUrl: mediaUrl,
      });
      if (ok) {
        created++;
        try {
          await _exportEventNotifier({
            userId,
            category: "money",
            kind: state === "done" ? "multi_ratio_done" : "multi_ratio_failed",
            title,
            body:
              state === "done"
                ? "Your multi-ratio export finished — tap to open the Video Editor and download it."
                : message,
            link: "/video-editor",
          });
        } catch (err) {
          logger.warn({ err, jobId }, "[job-notifications] multi-ratio push event failed (non-fatal)");
        }
      }
    } catch (err) {
      logger.warn({ err, jobId }, "[job-notifications] multi-ratio backfill notification failed");
    }
  }
  return created;
}

function asJsonRecord(v: unknown): Record<string, unknown> | null {
  if (v == null) return null;
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v) as unknown;
      return typeof p === "object" && p !== null ? (p as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof v === "object" ? (v as Record<string, unknown>) : null;
}
