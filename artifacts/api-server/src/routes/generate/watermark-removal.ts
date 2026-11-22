import { randomUUID, createHash } from "crypto";
import { execFile } from "child_process";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { NextFunction, Request, Response, Router } from "express";
import multer from "multer";
import { z } from "zod";
import { requireAuth } from "../../middlewares/require-auth";
import {
  chargeCredits,
  refundCredits,
  OutOfCreditsError,
  LedgerWriteError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import { deterministicJobId, findJobCreateReplay, storeCompletedJobResult } from "./ca6-replay-guard";
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { DurableJobStore } from "../../lib/durable-job-store";
import { logger } from "../../lib/logger";
import { HouseJobError, memberJobError } from "../../lib/job-error";

const router = Router();
const execFileAsync = promisify(execFile);

export const WATERMARK_REMOVAL_CREDIT_COST = 200;
const MAX_BYTES = 80 * 1024 * 1024; // 80 MB, same guard as clip uploads

/**
 * Watermark region presets, expressed as percentages of the frame
 * (x, y = top-left corner; w, h = size). Converted to pixels after
 * ffprobe reports the actual video dimensions.
 */
type WatermarkPreset = "bottom-right" | "bottom-left" | "top-right" | "top-left" | "custom";

interface RegionPct { x: number; y: number; w: number; h: number; }

export const WATERMARK_PRESETS: Record<Exclude<WatermarkPreset, "custom">, RegionPct> = {
  "bottom-right": { x: 80, y: 85, w: 18, h: 12 },
  "bottom-left":  { x: 2,  y: 85, w: 18, h: 12 },
  "top-right":    { x: 80, y: 3,  w: 18, h: 12 },
  "top-left":     { x: 2,  y: 3,  w: 18, h: 12 },
};

/** Clamp a percentage to [0, 100]. */
function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

/**
 * Resolve the watermark region from the request. Returns a sanitized
 * percentage region, or null when the input is invalid.
 */
export function resolveRegion(preset: string, custom: unknown): RegionPct | null {
  if (preset === "custom") {
    if (typeof custom !== "object" || custom === null) return null;
    const c = custom as Record<string, unknown>;
    const x = Number(c.x); const y = Number(c.y);
    const w = Number(c.w); const h = Number(c.h);
    if (![x, y, w, h].every(Number.isFinite)) return null;
    if (w <= 0 || h <= 0) return null;
    if (x < 0 || y < 0 || x + w > 100 || y + h > 100) return null;
    return { x: clampPct(x), y: clampPct(y), w: clampPct(w), h: clampPct(h) };
  }
  const p = WATERMARK_PRESETS[preset as Exclude<WatermarkPreset, "custom">];
  return p ? { ...p } : null;
}

/**
 * Build the ffmpeg delogo filter. Percentages are converted to integer
 * pixels from the probed frame dimensions. delogo interpolates the region
 * from surrounding pixels — effective on static corner watermarks, not on
 * moving or large complex ones.
 */
export function buildDelogoFilter(region: RegionPct, frameW: number, frameH: number): string {
  const x = Math.round((region.x / 100) * frameW);
  const y = Math.round((region.y / 100) * frameH);
  const w = Math.max(1, Math.round((region.w / 100) * frameW));
  const h = Math.max(1, Math.round((region.h / 100) * frameH));
  return `delogo=x=${x}:y=${y}:w=${w}:h=${h}:show=0`;
}

export function buildFfmpegArgs(inputPath: string, outputPath: string, filter: string): string[] {
  return [
    "-y",
    "-i", inputPath,
    "-vf", filter,
    "-c:v", "libx264",
    "-preset", "fast",
    "-crf", "18",
    "-pix_fmt", "yuv420p",
    "-c:a", "copy",
    outputPath,
  ];
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Only video files are allowed"));
    }
  },
});

/* ── Request body validation (multipart: fields arrive as strings) ───── */

const watermarkRemovalSchema = z.object({
  preset: z.string().optional(),
  custom: z.string().optional(),
});

/* ── Server-owned background jobs (in-memory; not tab-dependent) ───── */

type WatermarkJobStatus = "queued" | "processing" | "done" | "failed";

export interface WatermarkJob {
  id: string;
  userId: string;
  status: WatermarkJobStatus;
  preset: WatermarkPreset;
  region: RegionPct;
  sourceName: string;
  outputUrl: string | null;
  outputRef: string | null;
  error: string | null;
  creditsCharged: number;
  createdAt: number;
  /* CA-6: the charge's idempotency key + the create-time balance, so
     the async runner can void on refund and the create body can be
     stored/replayed verbatim. */
  idempotencyKey?: string;
  creditsRemaining?: number;
  /** Durable jobs (0335): the exactly-once refund claim — claimed in
   *  the persisted row before any refund moves. */
  creditsRefunded?: boolean;
}

const jobs = new Map<string, WatermarkJob>();
attachJobMapTtl(jobs); // 2026-10-12 OOM fix: TTL eviction (lib/job-map-sweeper)

/* ── Durable job storage (migration 0335) ─────────────────────────
   The Map above is the working cache; generation_jobs is the
   record. Jobs persist at creation, mirror on settle, and a lookup
   that misses the Map rehydrates from the table — a job survives
   a server restart. The worker's input is an in-memory upload
   BUFFER, which no restart can bring back, so a rehydrated
   in-flight job SETTLES instead of resuming: failed + refunded
   exactly once (claim first), never silently lost with its charge
   standing. Fail-open throughout (lib/generation-jobs). */
const jobStore = new DurableJobStore<WatermarkJob>(jobs, {
  rail: "watermark-removal",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "done" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: (j) => j.creditsCharged,
  chargeKeyOf: (j) => j.idempotencyKey ?? null,
  refundAction: "Watermark Removal — Refund (job failed)",
  settleError: "Watermark removal was interrupted by a server restart — your Visual Bucs were refunded.",
  /* The upload BUFFER never survives a restart, so a rehydrated
     in-flight job cannot resume — settle it (store contract:
     resume returning false settles with the refund above). */
  resume: async () => false,
});


/** Test hook: clear the in-memory job store. */
export function __clearWatermarkJobs(): void {
  jobs.clear();
}

/* ── ffprobe: read frame dimensions before computing pixel region ────── */

interface FrameSize { width: number; height: number; }

async function probeFrameSize(inputPath: string): Promise<FrameSize | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height",
      "-of", "csv=p=0",
      inputPath,
    ], { timeout: 30_000 });
    const [w, h] = stdout.trim().split(",").map((s) => parseInt(s, 10));
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) return { width: w, height: h };
    return null;
  } catch {
    return null;
  }
}

/* ── Background worker ──────────────────────────────────────────────── */

/** Exported for tests. */
export async function runWatermarkJob(job: WatermarkJob, inputBuffer: Buffer, originalName: string): Promise<void> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "delogo-"));
  const ext = (originalName.split(".").pop() ?? "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
  const inputPath = join(workDir, `input.${ext}`);
  const outputPath = join(workDir, `clean-${job.id}.mp4`);

  try {
    job.status = "processing";
    await fs.writeFile(inputPath, inputBuffer);

    const size = await probeFrameSize(inputPath);
    if (!size) {
      throw new HouseJobError("Could not read this video's dimensions — the file may be corrupt.");
    }
    const filter = buildDelogoFilter(job.region, size.width, size.height);

    await execFileAsync("ffmpeg", buildFfmpegArgs(inputPath, outputPath, filter), {
      timeout: 600_000, // 10 min cap for CPU processing
    });

    const outBuffer = await fs.readFile(outputPath);
    const objectName = `delogo/${job.userId}/${Date.now()}-${job.id}.mp4`;
    const ref = await uploadMediaToSupabaseStorage(objectName, outBuffer, "video/mp4");
    const url = await refreshSupabaseStorageUrl(ref);

    job.status = "done";
    job.outputUrl = url;
    job.outputRef = ref;
    /* CA-6: persist the create body durably at success so a replayed
       create after a restart is served from the store. Fail-open. */
    if (job.idempotencyKey) {
      await storeCompletedJobResult("watermark-removal", job.idempotencyKey, job.userId, {
        jobId: job.id,
        status: "queued",
        preset: job.preset,
        creditsCharged: job.creditsCharged,
        creditsRemaining: job.creditsRemaining,
      });
    }
  } catch (err) {
    job.status = "failed";
    job.error = memberJobError(err, "Watermark removal failed");
    logger.error({ err, jobId: job.id }, "[watermark-removal] job failed");
    /* Durable (0335): claim the refund BEFORE it moves — a job whose
       refund already landed never refunds twice. */
    const claimed = await jobStore.claimRefund(job);
    if (claimed) {
      // Refund: the user paid for an output they didn't get.
      let refunded = true;
      try {
        await refundCredits(job.userId, job.creditsCharged, {
          action: "Watermark Removal — Refund (job failed)",
        });
      } catch (refundErr) {
        refunded = false;
        // Logged inside refundCredits; don't mask the original failure.
        void refundErr;
      }
      /* CA-6: a landed refund voids the key, so the retry re-charges. */
      if (refunded && job.idempotencyKey) {
        await voidChargeIdempotencyKey(job.idempotencyKey).catch(() => false);
        await storeCompletedJobResult("watermark-removal", job.idempotencyKey, job.userId, null);
      }
    }
  } finally {
    void jobStore.sync(job); // durable: the settled state is the post-restart record
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ── Routes ─────────────────────────────────────────────────────────── */

/**
 * POST /api/watermark-removal
 *
 * Removes a static watermark/logo from the user's own video using the
 * ffmpeg delogo filter, which interpolates the region from surrounding
 * pixels. Honest framing (also in the UI): this works well on small,
 * static corner watermarks. It will NOT cleanly remove large, moving,
 * or semi-transparent animated watermarks — those smear instead.
 *
 * Flow: upload video + preset (or custom x/y/w/h percentages) →
 * charge 2 credits → server-owned background job →
 * poll GET /api/watermark-removal/:jobId → download/stream result.
 * Failed jobs are refunded automatically.
 */
router.post("/watermark-removal", requireAuth, upload.single("video"), async (req, res) => {
  const parsed = watermarkRemovalSchema.safeParse(req.body ?? {});
  const body = parsed.success ? parsed.data : {};
  let custom: unknown = null;
  if (typeof body.custom === "string") {
    try { custom = JSON.parse(body.custom); } catch { custom = null; }
  }
  const preset = body.preset ?? "";
  const region = resolveRegion(preset, custom);
  if (!region) {
    res.status(400).json({
      error: "INVALID_REGION",
      message: "Pick a watermark location preset, or provide a custom region (x, y, w, h as 0–100 percentages within the frame).",
    });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: "No video file provided" });
    return;
  }

  /* CA-6 replay protection (charge audit B6, Pattern B): server-derived
     key over the uploaded video's bytes + the resolved region; the job
     id is DETERMINISTIC from the key, so a replayed create finds the
     existing job instead of minting (and charging for) a second one.
     A failed job's refund voids the key in the runner. Fresh
     responses are byte-identical. */
  const idempotencyKey = buildChargeIdempotencyKey("watermark-removal", req.userId!, null, {
    preset,
    region,
    fileHash: createHash("sha256").update(req.file.buffer).digest("hex"),
  });
  /* Durable (0335): rehydrate a persisted job for this exact ask
     into the Map first, so the replay check below sees it even
     after a restart. */
  await jobStore.find(deterministicJobId(idempotencyKey));
  const replay = await findJobCreateReplay("watermark-removal", idempotencyKey, req.userId!, jobs, (j) => ({
    jobId: j.id,
    status: j.status,
    preset: j.preset,
    creditsCharged: WATERMARK_REMOVAL_CREDIT_COST,
    creditsRemaining: j.creditsRemaining,
  }));
  if (replay) {
    res.status(202).json({ ...replay, replayed: true });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < WATERMARK_REMOVAL_CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to remove watermarks.",
    });
    return;
  }

  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, WATERMARK_REMOVAL_CREDIT_COST, {
      action: `Watermark Removal (${preset === "custom" ? "custom region" : preset})`,
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to remove watermarks.",
      });
      return;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
      return;
    }
    throw err;
  }

  /* Concurrent twin: the ledger deduped this charge — answer with
     the twin's job instead of starting a second run. */
  const twin = await jobStore.find(deterministicJobId(idempotencyKey)); // Map first, durable store on a miss (0335)
  if (twin && twin.userId === req.userId! && twin.status !== "failed") {
    res.status(202).json({
      jobId: twin.id,
      status: twin.status,
      preset: twin.preset,
      creditsCharged: WATERMARK_REMOVAL_CREDIT_COST,
      creditsRemaining: twin.creditsRemaining,
      replayed: true,
    });
    return;
  }

  const job: WatermarkJob = {
    id: deterministicJobId(idempotencyKey),
    userId: req.userId!,
    status: "queued",
    preset: preset as WatermarkPreset,
    region,
    sourceName: req.file.originalname,
    outputUrl: null,
    outputRef: null,
    error: null,
    creditsCharged: WATERMARK_REMOVAL_CREDIT_COST,
    createdAt: Date.now(),
    idempotencyKey,
    creditsRemaining,
    creditsRefunded: false,
  };
  jobs.set(job.id, job);
  await jobStore.persist(job); // durable (0335): the row lands before the worker fires

  // Server-owned: runs detached from the request/tab lifecycle.
  void runWatermarkJob(job, req.file.buffer, req.file.originalname);

  res.status(202).json({
    jobId: job.id,
    status: job.status,
    preset: job.preset,
    creditsCharged: WATERMARK_REMOVAL_CREDIT_COST,
    creditsRemaining,
  });
});

/**
 * GET /api/watermark-removal/:jobId
 *
 * Poll job status. Returns outputUrl when done (a signed, reviewable URL
 * for the cleaned video retained in Supabase storage).
 */
router.get("/watermark-removal/:jobId", requireAuth, async (req, res) => {
  const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
  const job = await jobStore.find(jobId); // Map first, durable store on a miss (0335)
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json({
    jobId: job.id,
    status: job.status,
    preset: job.preset,
    sourceName: job.sourceName,
    outputUrl: job.outputUrl,
    error: job.error,
    createdAt: job.createdAt,
  });
});

/** Turn multer upload errors into clean JSON the frontend can display. */
router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({
        error: "FILE_TOO_LARGE",
        message: "This video exceeds the 80 MB upload limit. Please use a smaller file.",
      });
      return;
    }
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof Error) {
    res.status(400).json({ error: err.message });
    return;
  }
  next(err);
});

export default router;
