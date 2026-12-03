import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { pgSslConfig } from "@workspace/db";
import { logger } from "./logger";

/**
 * Durable lip-sync job store.
 *
 * Lip-sync jobs used to live in a module-level Map inside the lip-sync
 * route. Every backend restart, redeploy, or crash wiped in-flight jobs —
 * and because lip-sync generations can run for many minutes, the browser tab had
 * to stay open polling or the job was lost. Job records now live in the
 * `lip_sync_jobs` table (created via drizzle-kit push on boot):
 *
 * - POST /lip-sync/preview inserts a `queued` row and returns immediately;
 * - the background poller (lib/job-poller.ts) claims queued rows,
 *   submits them to the lip-sync provider, then polls it on a backoff
 *   schedule until completion or failure — no tab required;
 * - jobs left in `submitting` by a dead process are re-queued on boot,
 *   jobs in `polling` keep their provider_job_id and polling resumes;
 * - `history_recorded` gates the generation_history insert so a recovered
 *   job can never attach its video to the project twice.
 */

type LipSyncJobState = "queued" | "submitting" | "polling" | "done" | "failed";

/**
 * The BASE up-front charge a job in this table carries, in Visual Bucs
 * (owner ruling, stack1400): a clip of ≤50s costs 300 VB. POST
 * /lip-sync/preview and each run-all scene charge via
 * lipSyncChargeForDurationSec BEFORE the job row exists
 * (routes/lip-sync.ts keeps the route-side constant
 * LIP_SYNC_PREVIEW_CREDIT_COST at this same base figure — the two are
 * pinned equal by lip-sync-failure-refund.test.ts). A job that
 * terminally fails refunds exactly the amount IT was charged, exactly
 * once (charge_refunded) — see lipSyncChargeForJob.
 */
export const LIP_SYNC_JOB_CHARGE_CREDITS = 300;

/** Long-clip tier (owner ruled 2026-11-02): a clip longer than 50s and
 *  no longer than 60s (the provider limit, PROVIDER_LIMIT_SEC) costs
 *  600 VB — WaveSpeed is ~$1.80/min, so the flat 300 VB breaks even at
 *  exactly 50.0s. Clips over 60s keep the pre-tier behaviour: the
 *  preview rail charges the base amount and the poller then fails the
 *  job over the provider limit (refunding that base charge), and
 *  run-all skips over-limit scenes before any charge. */
export const LIP_SYNC_LONG_CLIP_THRESHOLD_SEC = 50;
export const LIP_SYNC_LONG_CLIP_MAX_SEC = 60;
export const LIP_SYNC_LONG_CLIP_CREDIT_COST = 600;

/**
 * The duration price table lipSyncChargeForDurationSec derives from —
 * the single source of truth for the tier, in the same
 * `{ maxLengthMs, cost }` shape as SONG_PRICE_TIERS so the operator
 * knowledge generator (scripts/generate-operator-knowledge.mjs,
 * TIERED_PRICE_LINKS) can extract it and quote the tier instead of the
 * flat base figure. The rows must stay in lock-step with the constants
 * above (300 base / 50s threshold / 60s max / 600 long-clip); the
 * stack1400 KB-tier tests pin them equal. NOTE the table only spans
 * the priced range: a clip over 60s is NOT charged the top tier — it
 * keeps the pre-tier behaviour described above (base charge, then the
 * job fails over the provider limit and refunds it).
 */
export const LIP_SYNC_PRICE_TIERS = [
  { maxLengthMs: 50_000, cost: 300 },
  { maxLengthMs: 60_000, cost: 600 },
] as const;

/**
 * The honest up-front lip-sync charge for a clip of `durationSec`
 * seconds (the real window being synced: sceneEndSec − sceneStartSec
 * on the preview rail, the scene window on run-all):
 *   duration ≤ 50s          → 300 VB
 *   50s < duration ≤ 60s    → 600 VB
 *   duration > 60s / invalid → 300 VB (existing behaviour, unchanged)
 */
export function lipSyncChargeForDurationSec(durationSec: unknown): number {
  const d = typeof durationSec === "number" ? durationSec : Number(durationSec);
  if (!Number.isFinite(d)) return LIP_SYNC_JOB_CHARGE_CREDITS;
  const durationMs = d * 1000;
  for (const tier of LIP_SYNC_PRICE_TIERS) {
    if (durationMs <= tier.maxLengthMs) return tier.cost;
  }
  return LIP_SYNC_JOB_CHARGE_CREDITS;
}

/**
 * The amount a specific job was actually charged — the figure its
 * failure refund must restore and its failure tell must name. New
 * jobs record the charge in params.creditsCharged at enqueue (the
 * tier makes the amount duration-dependent, so no single constant is
 * truthful any more). Jobs created before the tier carry no record:
 * they were all charged the flat base amount, so the fallback is
 * LIP_SYNC_JOB_CHARGE_CREDITS — never a re-computed tier, which would
 * over-refund a legacy 55s job that only ever paid 300.
 */
export function lipSyncChargeForJob(
  job: Pick<LipSyncJob, "params"> | { params: LipSyncJobParams },
): number {
  const recorded = job.params?.creditsCharged;
  if (typeof recorded === "number" && Number.isFinite(recorded) && recorded > 0) {
    return recorded;
  }
  return LIP_SYNC_JOB_CHARGE_CREDITS;
}

interface LipSyncJobParams {
  clipUrl: string;
  audioUrl: string;
  sceneStartSec: number;
  sceneEndSec: number;
  provider?: string | null;
  /* A-09 (Stack-100 #3): the editor's four lip-sync controls, persisted
     with the job instead of being silently discarded at the route.
     - audioSourceType: already honored client-side — the submitted
       audioUrl IS the chosen stem (vocal stem vs full mix); recorded
       here as the job's provenance.
     - strength: recorded as the creator's intent — the live model
       exposes no strength dial to send (stack1400 removed the former
       route's temperature mapping with that route).
     - preserveFaceIdentity / preserveArtistLook: the live model
       exposes no such options — it preserves identity and look
       intrinsically. Recorded as the creator's stated intent; the UI
       labels them honestly as always-on. */
  audioSourceType?: string | null;
  strength?: string | null;
  preserveFaceIdentity?: boolean | null;
  preserveArtistLook?: boolean | null;
  /* The exact Visual Bucs charged for THIS job at enqueue, computed
     from the clip's real duration by lipSyncChargeForDurationSec
     (stack1400 duration tier). The failure refund restores exactly
     this amount via lipSyncChargeForJob. Absent on pre-tier jobs. */
  creditsCharged?: number | null;
  /* The idempotency key the job's up-front charge landed under, when
     the charging rail's key is stable per intent (the preview rail's
     `lip-sync-preview` key). The poller's failure refund voids it
     once the refund lands (lib/job-poller.ts), so a retry of the
     same scene charges fresh instead of being suppressed as a
     replay and delivered free — the avatar-presenter discipline of
     carrying the charge key on the job. Absent on run-all sub-jobs:
     their keys embed the per-run runId, a re-run builds a fresh key
     by construction, and the poller leaves them untouched. */
  chargeIdempotencyKey?: string | null;
}

interface LipSyncJobError {
  message: string;
  code?: string;
  providerStatus?: unknown;
}

export interface LipSyncJob {
  id: string;
  userId: string;
  projectId: string | null;
  sceneId: string | null;
  /** The Creative Vault character this job was made as (0142, G8). */
  artistVaultId: string | null;
  state: LipSyncJobState;
  params: LipSyncJobParams;
  providerJobId: string | null;
  resultUrl: string | null;
  /** Provider result metadata (0230): provider/model + probed input and
      output dimensions + resolutionReduced — the record that keeps a
      smaller-than-submitted provider output from ever being silent. */
  resultMeta: Record<string, unknown> | null;
  error: LipSyncJobError | null;
  attempts: number;
  polls: number;
  consecutivePollErrors: number;
  nextPollAt: number | null;
  /** Not-before timestamp for the next submit attempt after a transient provider rejection. */
  nextAttemptAt: number | null;
  /** Consecutive transient submit deferrals (429/plan-limit); backoff grows 5→10→20→40 min. */
  submitDeferrals: number;
  historyRecorded: boolean;
  /** Exactly-once gate (0311): the failure refund fires only on the
   *  false→true flip, and a claim whose refund doesn't land is
   *  released — so true means the refund actually completed. */
  chargeRefunded: boolean;
  createdAt: number;
  updatedAt: number;
}

let _pool: Pool | null = null;

/* Test seam: __setLipSyncJobsDb lets the $0 verification suite run every
   query below against an in-memory Postgres without touching production.
   Never used outside tests. */
type DrizzleDb = ReturnType<typeof drizzle>;
let _dbOverride: DrizzleDb | null = null;
export function __setLipSyncJobsDb(db: DrizzleDb | null): void {
  _dbOverride = db;
}

function getPool(): Pool {
  if (!_pool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) {
      throw new Error("DATABASE_URL is not configured — cannot access lip_sync_jobs.");
    }
    _pool = new Pool({ connectionString, max: 5, ssl: pgSslConfig(connectionString) });
  }
  return _pool;
}

function db(): DrizzleDb {
  return _dbOverride ?? drizzle(getPool());
}

const JOB_COLUMNS = sql`id, user_id, project_id, scene_id, artist_vault_id, state, params, provider_job_id, result_url, result_meta, error, attempts, polls, consecutive_poll_errors, next_poll_at, next_attempt_at, submit_deferrals, history_recorded, charge_refunded, created_at, updated_at`;

function asRecord(v: unknown): Record<string, unknown> | null {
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

function toLipSyncJob(row: Record<string, unknown>): LipSyncJob {
  const params = asRecord(row["params"]) as unknown as LipSyncJobParams | null;
  return {
    id: String(row["id"]),
    userId: String(row["user_id"]),
    projectId: row["project_id"] != null ? String(row["project_id"]) : null,
    sceneId: row["scene_id"] != null ? String(row["scene_id"]) : null,
    artistVaultId: row["artist_vault_id"] != null ? String(row["artist_vault_id"]) : null,
    state: row["state"] as LipSyncJobState,
    params: params ?? { clipUrl: "", audioUrl: "", sceneStartSec: 0, sceneEndSec: 0 },
    providerJobId: row["provider_job_id"] != null ? String(row["provider_job_id"]) : null,
    resultUrl: row["result_url"] != null ? String(row["result_url"]) : null,
    resultMeta: asRecord(row["result_meta"]),
    error: asRecord(row["error"]) as LipSyncJobError | null,
    attempts: Number(row["attempts"] ?? 0),
    polls: Number(row["polls"] ?? 0),
    consecutivePollErrors: Number(row["consecutive_poll_errors"] ?? 0),
    nextPollAt: row["next_poll_at"] != null ? new Date(row["next_poll_at"] as string).getTime() : null,
    nextAttemptAt: row["next_attempt_at"] != null ? new Date(row["next_attempt_at"] as string).getTime() : null,
    submitDeferrals: Number(row["submit_deferrals"] ?? 0),
    historyRecorded: row["history_recorded"] === true,
    chargeRefunded: row["charge_refunded"] === true,
    createdAt: new Date(row["created_at"] as string).getTime(),
    updatedAt: new Date(row["updated_at"] as string).getTime(),
  };
}

interface CreateLipSyncJobInput {
  userId: string;
  projectId?: string | null;
  sceneId?: string | null;
  artistVaultId?: string | null;
  params: LipSyncJobParams;
}

/** Create the durable job row. Returns the job (state=queued). */
export async function createLipSyncJob(input: CreateLipSyncJobInput): Promise<LipSyncJob> {
  const d = db();
  // Best-effort prune of old terminal jobs; never blocks creation.
  d.execute(
    sql`DELETE FROM lip_sync_jobs WHERE state IN ('done', 'failed') AND created_at < now() - interval '7 days'`,
  ).catch((err) => logger.warn({ err }, "[lip-sync-jobs] prune failed"));
  const id = randomUUID();
  const res = await d.execute(sql`
    INSERT INTO lip_sync_jobs (id, user_id, project_id, scene_id, artist_vault_id, params)
    VALUES (
      ${id},
      ${input.userId},
      ${input.projectId ?? null},
      ${input.sceneId ?? null},
      ${input.artistVaultId ?? null},
      ${JSON.stringify(input.params ?? {})}::jsonb
    )
    RETURNING ${JOB_COLUMNS}
  `);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new Error("createLipSyncJob: INSERT returned no row");
  return toLipSyncJob(row);
}

export async function getLipSyncJob(id: string): Promise<LipSyncJob | undefined> {
  if (!id || typeof id !== "string") return undefined;
  const res = await db().execute(sql`SELECT ${JOB_COLUMNS} FROM lip_sync_jobs WHERE id = ${id} LIMIT 1`);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  return row ? toLipSyncJob(row) : undefined;
}

/**
 * Claim a queued job for submit: queued → submitting, attempts + 1.
 * Single atomic UPDATE — even if two processes race (overlapping deploys),
 * exactly one wins. Returns undefined when the job is gone or not queued.
 */
export async function claimJobForSubmit(id: string): Promise<LipSyncJob | undefined> {
  const res = await db().execute(sql`
    UPDATE lip_sync_jobs
    SET state = 'submitting', attempts = attempts + 1, updated_at = now()
    WHERE id = ${id} AND state = 'queued'
      AND (next_attempt_at IS NULL OR next_attempt_at <= now())
    RETURNING ${JOB_COLUMNS}
  `);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  return row ? toLipSyncJob(row) : undefined;
}

/** Claim up to `limit` queued jobs for submit workers (oldest first). Skips jobs in a transient-rejection backoff window. */
export async function claimQueuedJobs(limit: number): Promise<LipSyncJob[]> {
  const res = await db().execute(sql`
    UPDATE lip_sync_jobs
    SET state = 'submitting', attempts = attempts + 1, updated_at = now()
    WHERE id IN (
      SELECT id FROM lip_sync_jobs
      WHERE state = 'queued'
        AND (next_attempt_at IS NULL OR next_attempt_at <= now())
      ORDER BY created_at ASC
      LIMIT ${limit}
    )
    RETURNING ${JOB_COLUMNS}
  `);
  return (res.rows as Record<string, unknown>[]).map(toLipSyncJob);
}

/**
 * Peek at the oldest due queued jobs WITHOUT claiming them. The poller
 * checks each job's provider key before claiming, so a job whose route
 * is not configured stays queued and untouched (no attempt burned) —
 * with two providers behind the switch, the old claim-first flow could
 * strand the other provider's jobs inside a worker that cannot run them.
 */
export async function peekQueuedJobs(limit: number): Promise<LipSyncJob[]> {
  const res = await db().execute(sql`
    SELECT ${JOB_COLUMNS} FROM lip_sync_jobs
    WHERE state = 'queued'
      AND (next_attempt_at IS NULL OR next_attempt_at <= now())
    ORDER BY created_at ASC
    LIMIT ${limit}
  `);
  return (res.rows as Record<string, unknown>[]).map(toLipSyncJob);
}

/**
 * Merge a patch into the job's result_meta. Used at submit (provider,
 * model, probed input dimensions) and at completion (output dimensions
 * + resolutionReduced). Never overwrites sibling keys.
 *
 * Read-modify-write in JS rather than a SQL `||` merge: the writers are
 * phase-exclusive by the job state machine (the submit worker owns the
 * job while `submitting`, one poll worker owns it while `polling`), and
 * the pg-mem verification harness cannot execute jsonb `||` — a plain
 * parameterized UPDATE behaves identically on both.
 */
export async function mergeLipSyncJobResultMeta(
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const current = await getLipSyncJob(id).catch(() => undefined);
  const merged = { ...(current?.resultMeta ?? {}), ...(patch ?? {}) };
  await db().execute(sql`
    UPDATE lip_sync_jobs
    SET result_meta = ${JSON.stringify(merged)}::jsonb,
        updated_at = now()
    WHERE id = ${id}
  `);
}

/** Submit accepted by the provider: submitting → polling with the provider job id. */
export async function markJobSubmitted(id: string, providerJobId: string, nextPollInMs: number): Promise<void> {
  const nextPollAt = new Date(Date.now() + nextPollInMs).toISOString();
  await db().execute(sql`
    UPDATE lip_sync_jobs
    SET state = 'polling',
        provider_job_id = ${providerJobId},
        consecutive_poll_errors = 0,
        next_poll_at = ${nextPollAt}::timestamptz,
        updated_at = now()
    WHERE id = ${id} AND state = 'submitting'
  `);
}

/**
 * Record a provider poll.
 * - ok: polls + 1, transport errors reset, next poll scheduled with backoff.
 * - transport failure: consecutive_poll_errors + 1 (job fails at the caller's limit).
 */
export async function recordJobPoll(
  id: string,
  poll: { ok: true; nextPollInMs: number } | { ok: false; error: string; nextPollInMs: number },
): Promise<void> {
  const nextPollAt = new Date(Date.now() + poll.nextPollInMs).toISOString();
  if (poll.ok) {
    await db().execute(sql`
      UPDATE lip_sync_jobs
      SET polls = polls + 1,
          consecutive_poll_errors = 0,
          next_poll_at = ${nextPollAt}::timestamptz,
          updated_at = now()
      WHERE id = ${id} AND state = 'polling'
    `);
  } else {
    await db().execute(sql`
      UPDATE lip_sync_jobs
      SET polls = polls + 1,
          consecutive_poll_errors = consecutive_poll_errors + 1,
          error = ${JSON.stringify({ message: poll.error, code: "provider_poll_error" })}::jsonb,
          next_poll_at = ${nextPollAt}::timestamptz,
          updated_at = now()
      WHERE id = ${id} AND state = 'polling'
    `);
  }
}

/** Jobs whose backoff window has elapsed, oldest first. */
export async function getJobsDueForPoll(limit: number): Promise<LipSyncJob[]> {
  const res = await db().execute(sql`
    SELECT ${JOB_COLUMNS} FROM lip_sync_jobs
    WHERE state = 'polling'
      AND provider_job_id IS NOT NULL
      AND (next_poll_at IS NULL OR next_poll_at <= now())
    ORDER BY next_poll_at ASC NULLS FIRST
    LIMIT ${limit}
  `);
  return (res.rows as Record<string, unknown>[]).map(toLipSyncJob);
}

/** Mark a job done with the provider's output URL (and, when the caller
    probed the output, the resolution metadata merged in the same write). */
export async function completeLipSyncJob(
  id: string,
  resultUrl: string,
  resultMeta?: Record<string, unknown>,
): Promise<void> {
  await db().execute(sql`
    UPDATE lip_sync_jobs
    SET state = 'done', result_url = ${resultUrl}, updated_at = now()
    WHERE id = ${id} AND state IN ('submitting', 'polling')
  `);
  if (resultMeta) {
    await mergeLipSyncJobResultMeta(id, resultMeta);
  }
}

export async function failLipSyncJob(id: string, error: LipSyncJobError): Promise<void> {
  await db().execute(sql`
    UPDATE lip_sync_jobs
    SET state = 'failed',
        error = ${JSON.stringify(error ?? {})}::jsonb,
        updated_at = now()
    WHERE id = ${id}
  `);
}

/**
 * Re-queue a job whose submit worker died: submitting → queued (or failed
 * when it already burned its attempts). Returns the attempts count so the
 * caller can decide whether to notify.
 */
export async function requeueSubmitJob(id: string, maxAttempts: number): Promise<number> {
  const res = await db().execute(sql`
    UPDATE lip_sync_jobs
    SET state = CASE WHEN attempts >= ${maxAttempts} THEN 'failed' ELSE 'queued' END,
        error = CASE WHEN attempts >= ${maxAttempts}
          THEN ${JSON.stringify({ message: "Lip-sync submit was interrupted by a server restart and could not be recovered.", code: "interrupted" })}::jsonb
          ELSE error END,
        updated_at = now()
    WHERE id = ${id} AND state = 'submitting'
    RETURNING attempts
  `);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  return row ? Number(row["attempts"] ?? 0) : 0;
}

/**
 * Defer a job after a TRANSIENT provider rejection (HTTP 429 / plan-concurrency
 * limit): submitting → queued with a not-before timestamp, so the poller skips
 * it until the backoff window elapses. Transient waits do NOT burn the submit
 * attempts budget (the claim's +1 is neutralized) — they are waiting, not
 * failing. After `maxDeferrals` consecutive deferrals (~24h at the capped
 * 40-minute backoff) the job fails with provider_busy_timeout.
 *
 * Single atomic UPDATE — exactly one outcome per call. Returns null when the
 * job is not in `submitting` (nothing was deferred).
 */
export async function deferSubmitJob(
  id: string,
  backoffMs: number,
  maxDeferrals: number,
  timeoutErrorOverride?: LipSyncJobError,
): Promise<{ deferrals: number; failed: boolean } | null> {
  const nextAttemptAt = new Date(Date.now() + Math.max(backoffMs, 0)).toISOString();
  const timeoutError: LipSyncJobError = timeoutErrorOverride ?? {
    message:
      "The lip-sync provider was at its concurrency limit for ~24 hours and the job was not submitted. Try again later.",
    code: "provider_busy_timeout",
  };
  const res = await db().execute(sql`
    UPDATE lip_sync_jobs
    SET state = CASE WHEN submit_deferrals + 1 >= ${maxDeferrals} THEN 'failed' ELSE 'queued' END,
        next_attempt_at = CASE
          WHEN submit_deferrals + 1 >= ${maxDeferrals} THEN NULL
          ELSE ${nextAttemptAt}::timestamptz END,
        submit_deferrals = submit_deferrals + 1,
        attempts = GREATEST(attempts - 1, 0),
        error = CASE
          WHEN submit_deferrals + 1 >= ${maxDeferrals} THEN ${JSON.stringify(timeoutError)}::jsonb
          ELSE error END,
        updated_at = now()
    WHERE id = ${id} AND state = 'submitting'
    RETURNING submit_deferrals, state
  `);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    deferrals: Number(row["submit_deferrals"] ?? 0),
    failed: String(row["state"]) === "failed",
  };
}

/**
 * Idempotency gate for the generation_history insert: only the worker that
 * flips history_recorded false→true proceeds. A recovered job can never
 * attach its video to the project twice.
 */
export async function markHistoryRecorded(id: string): Promise<boolean> {
  const res = await db().execute(sql`
    UPDATE lip_sync_jobs
    SET history_recorded = true, updated_at = now()
    WHERE id = ${id} AND history_recorded = false
    RETURNING id
  `);
  return res.rows.length > 0;
}

/**
 * Idempotency gate for the failure refund (migration 0311): only the
 * worker that flips charge_refunded false→true on an already-failed
 * job performs the refund of the job's up-front charge. A replayed
 * failure path, a second poller, or a boot-recovery pass over the same
 * job can never refund it twice.
 *
 * The flip is a CLAIM, not a completion record: the winner owes the
 * gate a release (releaseLipSyncChargeRefundClaim) whenever its
 * refund does not land, so charge_refunded only ever reads true for
 * a job whose refund actually completed — the same claim/re-arm
 * discipline as the export rail's claimChargeRelease. A claim whose
 * refund is still owed is retried by the poller's refund sweep while
 * the failure is recent (getFailedUnrefundedLipSyncJobs).
 */
export async function claimLipSyncChargeRefund(id: string): Promise<boolean> {
  const res = await db().execute(sql`
    UPDATE lip_sync_jobs
    SET charge_refunded = true, updated_at = now()
    WHERE id = ${id} AND state = 'failed' AND charge_refunded = false
    RETURNING id
  `);
  return res.rows.length > 0;
}

/**
 * Release a refund claim whose refund did NOT land (the refund write
 * threw after the flip): charge_refunded returns to false, so the
 * durable record never claims a refund that didn't happen and the
 * job is claimable again by the next retry. Guarded on the same
 * failed + claimed state the claim required — a release can never
 * un-record a refund another worker completed, because a completed
 * refund's claim is never released (its caller returns success
 * instead of releasing).
 */
export async function releaseLipSyncChargeRefundClaim(id: string): Promise<boolean> {
  const res = await db().execute(sql`
    UPDATE lip_sync_jobs
    SET charge_refunded = false, updated_at = now()
    WHERE id = ${id} AND state = 'failed' AND charge_refunded = true
    RETURNING id
  `);
  return res.rows.length > 0;
}

/**
 * The refund sweep's candidate set: terminally failed jobs whose
 * up-front charge has not been refunded — the refund was never
 * attempted (the process died between the failure write and the
 * refund) or its claim was released after a failed refund write.
 * Most-recently-updated first, so a bounded batch always covers the
 * freshest failures; the caller applies the recency window (older
 * rows are the pre-refund-fix history a backfill decision owns, not
 * this sweep).
 */
export async function getFailedUnrefundedLipSyncJobs(limit: number): Promise<LipSyncJob[]> {
  const res = await db().execute(sql`
    SELECT ${JOB_COLUMNS} FROM lip_sync_jobs
    WHERE state = 'failed' AND charge_refunded = false
    ORDER BY updated_at DESC
    LIMIT ${Math.max(1, Math.floor(limit))}
  `);
  return (res.rows as Record<string, unknown>[]).map(toLipSyncJob);
}

/**
 * Boot recovery: jobs left in `submitting` belong to a dead worker — the
 * trim/submit died with it, but the full request params are persisted, so
 * the job simply goes back to `queued`. Jobs in `polling` keep their
 * provider_job_id; the poller resumes checking them (next_poll_at is
 * clamped to now so they are picked up on the first tick).
 */
export async function recoverInterruptedLipSyncJobs(maxAttempts: number): Promise<LipSyncJob[]> {
  const newlyFailed: LipSyncJob[] = [];
  let rows: Record<string, unknown>[];
  try {
    const res = await db().execute(sql`
      SELECT ${JOB_COLUMNS} FROM lip_sync_jobs
      WHERE state IN ('queued', 'submitting', 'polling')
      ORDER BY created_at ASC
    `);
    rows = res.rows as Record<string, unknown>[];
  } catch (err) {
    // Table may not exist yet on the very first boot before drizzle-kit push
    // finishes — log and continue; the next boot will recover.
    logger.warn({ err }, "[lip-sync-jobs] recovery select failed; skipping");
    return newlyFailed;
  }
  for (const r of rows) {
    const job = toLipSyncJob(r);
    try {
      if (job.state === "submitting") {
        if (job.attempts >= maxAttempts) {
          await failLipSyncJob(job.id, {
            message: "This lip-sync job was interrupted by a server restart and could not be recovered.",
            code: "interrupted",
          });
          newlyFailed.push(job);
          logger.warn({ jobId: job.id }, "[lip-sync-jobs] interrupted submit exceeded retry limit; marked failed");
        } else {
          await db().execute(sql`
            UPDATE lip_sync_jobs SET state = 'queued', updated_at = now()
            WHERE id = ${job.id}
          `);
          logger.info({ jobId: job.id, attempts: job.attempts }, "[lip-sync-jobs] re-queued interrupted submit");
        }
      } else if (job.state === "polling") {
        // Resume polling immediately: clamp a future next_poll_at back to now.
        // (Written as CASE WHEN rather than LEAST(…, now()) — identical on
        // Postgres, and pg-mem cannot resolve LEAST on timestamptz.)
        await db().execute(sql`
          UPDATE lip_sync_jobs
          SET next_poll_at = CASE
                WHEN next_poll_at IS NULL OR next_poll_at > now() THEN now()
                ELSE next_poll_at END,
              updated_at = now()
          WHERE id = ${job.id}
        `);
        logger.info({ jobId: job.id }, "[lip-sync-jobs] resumed polling interrupted job");
      }
    } catch (err) {
      logger.error({ err, jobId: job.id }, "[lip-sync-jobs] recovery failed for job");
    }
  }
  /* The jobs this pass terminally failed — the caller (job-poller)
     refunds their up-front charges through the charge_refunded gate. */
  return newlyFailed;
}

/** Kept for callers that need a job id without a DB round-trip. */
/* Removed 2026-10-10: newLipSyncJobId was dead (zero imports). */
