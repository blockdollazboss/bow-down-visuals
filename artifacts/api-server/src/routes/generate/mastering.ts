import { randomUUID, createHash } from "crypto";
import { execFile } from "child_process";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { Request, Response, Router } from "express";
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
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { DurableJobStore } from "../../lib/durable-job-store";
import { tmpUploadStorage, createAdminAwareUpload } from "../../lib/upload-storage";
import { librarySongTitle, recordLibrarySong } from "../../lib/library-song";
import { logger } from "../../lib/logger";
import { HouseJobError, memberJobError } from "../../lib/job-error";

const router = Router();
const execFileAsync = promisify(execFile);

export const MASTERING_CREDIT_COST = 400;
const MASTERING_MAX_BYTES = 100 * 1024 * 1024; // 100 MB
const FFMPEG_TIMEOUT_MS = 600_000; // 10 min cap per pass

import {
  MASTERING_PRESETS,
  resolveMasteringPreset,
  buildPreChain,
  parseLoudnormJson,
  buildLoudnormSecondPass,
  buildFullChain,
  type MasteringPreset,
  type MasteringPresetDef,
  type LoudnormMeasurement,
} from "./mastering-chain";
export {
  MASTERING_PRESETS,
  resolveMasteringPreset,
  buildPreChain,
  parseLoudnormJson,
  buildLoudnormSecondPass,
  buildFullChain,
  type MasteringPreset,
  type MasteringPresetDef,
  type LoudnormMeasurement,
};

const upload = createAdminAwareUpload({
  storage: tmpUploadStorage,
  limits: { fileSize: MASTERING_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    const name = (file.originalname || "").toLowerCase();
    const okMime = file.mimetype.startsWith("audio/");
    const okExt = /\.(wav|mp3|aiff|aif|flac|m4a|ogg)$/.test(name);
    if (okMime || okExt) cb(null, true);
    else cb(new Error("Only audio files (WAV, MP3, AIFF, FLAC, M4A, OGG) are allowed"));
  },
});

/* ── Server-owned background jobs (in-memory; not tab-dependent) ───── */

/* ── Request body validation (multipart: fields arrive as strings) ───── */

const masteringSchema = z.object({
  preset: z.string().optional(),
  /** When the input was picked from the caller's song library, its id —
   *  the master lands back in the library chained to it. */
  sourceSongId: z.string().max(64).optional(),
});

type MasteringJobStatus = "queued" | "processing" | "done" | "failed";

export interface MasteringJob {
  id: string;
  userId: string;
  status: MasteringJobStatus;
  preset: MasteringPreset;
  sourceName: string;
  inputLufs: number | null;
  inputTruePeak: number | null;
  inputLra: number | null;
  targetLufs: number;
  targetTruePeak: number;
  outputLufs: number | null;
  wavUrl: string | null;
  wavRef: string | null;
  mp3Url: string | null;
  mp3Ref: string | null;
  error: string | null;
  creditsCharged: number;
  createdAt: number;
  /** Library song the input came from, when it came from the library. */
  sourceSongId: string | null;
  /** Library row recorded for the finished master (DE-6 round-trip). */
  librarySongId: string | null;
  /** CA-4: the charge's idempotency key — the runner voids it when it
   *  refunds a failed job, so a refunded retry charges fresh. */
  chargeKey: string;
  /** Durable jobs (0335): the exactly-once refund claim — claimed in
   *  the persisted row before any refund moves. */
  creditsRefunded?: boolean;
  /** Durable jobs (0335): the worker's inputs, persisted with the job
   *  so a worker resumed after a restart re-runs the exact ask. The
   *  upload is disk-backed; if the file did not survive, the job
   *  settles (failed + refunded exactly once). */
  workerInput?: { uploadedPath: string; originalName: string };
}

const jobs = new Map<string, MasteringJob>();
attachJobMapTtl(jobs); // 2026-10-12 OOM fix: TTL eviction (lib/job-map-sweeper)

/* ── Durable job storage (migration 0335) ─────────────────────────
   The Map above is the working cache; generation_jobs is the
   record. Jobs persist at creation, mirror on settle, and a lookup
   that misses the Map rehydrates from the table — a job survives
   a server restart: its worker resumes from the persisted upload
   path when the file survived, and settles (failed + refunded
   exactly once, claim first) when it did not. Fail-open throughout
   (lib/generation-jobs). */
const jobStore = new DurableJobStore<MasteringJob>(jobs, {
  rail: "mastering",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "done" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: (j) => j.creditsCharged,
  chargeKeyOf: (j) => j.chargeKey,
  refundAction: "AI Mastering — Refund (job failed)",
  settleError: "Mastering was interrupted by a server restart — your Visual Bucs were refunded.",
  resume: async (job) => {
    const input = job.workerInput;
    if (!input) return false;
    const survived = await fs.access(input.uploadedPath).then(
      () => true,
      () => false,
    );
    if (!survived) return false;
    void runMasteringJob(job, input.uploadedPath, input.originalName);
    return true;
  },
});

function getMasteringJob(id: string): MasteringJob | undefined {
  return jobs.get(id);
}

/** Test hook: clear the in-memory job store. */
export function __clearMasteringJobs(): void {
  jobs.clear();
}

/* ── ffmpeg passes ─────────────────────────────────────────────────── */

/** Pass 1: run the pre-chain + loudnorm in measure mode, parse the JSON. */
async function measureLoudness(inputPath: string, preset: MasteringPreset): Promise<LoudnormMeasurement> {
  const filter = `${buildPreChain(preset)},loudnorm=print_format=json`;
  // Note: the measure pass may exit 0 OR nonzero depending on ffmpeg build —
  // the JSON is on stderr either way, so read it from both outcomes.
  let stderr = "";
  try {
    const result = (await execFileAsync("ffmpeg", ["-hide_banner", "-i", inputPath, "-af", filter, "-f", "null", "-"], {
      timeout: FFMPEG_TIMEOUT_MS,
    })) as unknown as { stderr?: string };
    stderr = result?.stderr ?? "";
  } catch (err) {
    stderr = (err as { stderr?: string })?.stderr ?? "";
  }
  const m = parseLoudnormJson(stderr);
  if (!m) {
    throw new HouseJobError("Could not analyze the mix loudness — the file may be corrupt or silent.");
  }
  return m;
}

/** Pass 2: render one output with the full chain. */
async function renderMaster(
  inputPath: string,
  outputPath: string,
  fullChain: string,
  codecArgs: string[],
): Promise<void> {
  await execFileAsync(
    "ffmpeg",
    ["-hide_banner", "-y", "-i", inputPath, "-af", fullChain, "-ar", "48000", ...codecArgs, outputPath],
    { timeout: FFMPEG_TIMEOUT_MS },
  );
}

/** Best-effort: measure the rendered master's integrated loudness for the A/B stats. */
async function measureOutputLufs(outputPath: string): Promise<number | null> {
  let stderr = "";
  try {
    const result = (await execFileAsync(
      "ffmpeg",
      ["-hide_banner", "-i", outputPath, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
      { timeout: FFMPEG_TIMEOUT_MS },
    )) as unknown as { stderr?: string };
    stderr = result?.stderr ?? "";
  } catch (err) {
    stderr = (err as { stderr?: string })?.stderr ?? "";
  }
  return parseLoudnormJson(stderr)?.inputIntegrated ?? null;
}

/* ── Background worker ──────────────────────────────────────────────── */

/** Exported for tests. */
export async function runMasteringJob(job: MasteringJob, uploadedPath: string, originalName: string): Promise<void> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "mastering-"));
  const ext = (originalName.split(".").pop() ?? "wav").toLowerCase().replace(/[^a-z0-9]/g, "") || "wav";
  const inputPath = join(workDir, `input.${ext}`);
  const wavPath = join(workDir, `mastered-${job.preset}.wav`);
  const mp3Path = join(workDir, `mastered-${job.preset}.mp3`);

  try {
    job.status = "processing";
    await fs.copyFile(uploadedPath, inputPath); // 2026-10-12 OOM fix: upload is disk-backed, never a RAM Buffer

    // Pass 1 — measure the processed mix.
    const measurement = await measureLoudness(inputPath, job.preset);
    job.inputLufs = measurement.inputIntegrated;
    job.inputTruePeak = measurement.inputTruePeak;
    job.inputLra = measurement.inputLra;

    // Pass 2 — render WAV (24-bit) + MP3 (320k) with the measured loudnorm.
    const fullChain = buildFullChain(job.preset, measurement);
    await renderMaster(inputPath, wavPath, fullChain, ["-c:a", "pcm_s24le"]);
    await renderMaster(inputPath, mp3Path, fullChain, ["-c:a", "libmp3lame", "-b:a", "320k"]);

    // Best-effort output loudness for the before/after stats.
    job.outputLufs = await measureOutputLufs(wavPath);

    const stamp = `${job.userId}/${Date.now()}-${job.id}`;
    const wavBuffer = await fs.readFile(wavPath);
    const mp3Buffer = await fs.readFile(mp3Path);
    const wavRef = await uploadMediaToSupabaseStorage(`mastered/${stamp}.wav`, wavBuffer, "audio/wav");
    const mp3Ref = await uploadMediaToSupabaseStorage(`mastered/${stamp}.mp3`, mp3Buffer, "audio/mpeg");
    job.wavUrl = await refreshSupabaseStorageUrl(wavRef);
    job.mp3Url = await refreshSupabaseStorageUrl(mp3Ref);
    job.wavRef = wavRef;
    job.mp3Ref = mp3Ref;

    /* Linkage (DE-6): the finished master lands in the caller's song
       library (the MP3 is the library's playable copy), chained to the
       library song it started from when the input was one. A
       library-write failure never fails a delivered job. */
    job.librarySongId = await recordLibrarySong({
      userId: job.userId,
      title: librarySongTitle(job.sourceName, "Master"),
      audioUrl: job.mp3Url,
      audioPath: mp3Ref,
      source: "master",
      parentSongId: job.sourceSongId,
    });

    job.status = "done";
  } catch (err) {
    job.status = "failed";
    logger.error({ err, jobId: job.id }, "[mastering] job failed");
    job.error = memberJobError(err, "Mastering failed");
    /* Durable (0335): claim the refund BEFORE it moves — a job whose
       refund already landed never refunds twice. */
    const claimed = await jobStore.claimRefund(job);
    if (claimed) {
      // Refund: the user paid for a master they didn't get.
      let refunded = true;
      try {
        await refundCredits(job.userId, job.creditsCharged, {
          action: "AI Mastering — Refund (job failed)",
        });
      } catch (refundErr) {
        // Logged inside refundCredits; don't mask the original failure.
        refunded = false;
        void refundErr;
      }
      /* Void only when the refund landed — a refunded retry charges
         fresh; an unrefunded key stays landed. */
      if (refunded) {
        await voidChargeIdempotencyKey(job.chargeKey).catch(() => {});
      }
    }
  } finally {
    void jobStore.sync(job); // durable: the settled state is the post-restart record
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    await fs.unlink(uploadedPath).catch(() => {});
  }
}

/* ── Routes ─────────────────────────────────────────────────────────── */

/**
 * POST /api/mastering
 *
 * Real DSP mastering chain (ffmpeg): subsonic cleanup → glue compression →
 * sweetening EQ → stereo widening → two-pass EBU R128 loudness normalization
 * with true-peak limiting. Outputs 24-bit WAV + 320kbps MP3.
 *
 * Flow: upload mix + preset → charge 4 credits → server-owned background
 * job → poll GET /api/mastering/:jobId → A/B + download. Failed jobs are
 * refunded automatically.
 */
router.post("/mastering", requireAuth, upload.single("audio"), async (req: Request, res: Response) => {
  const parsed = masteringSchema.safeParse(req.body ?? {});
  const preset = parsed.success ? resolveMasteringPreset(parsed.data.preset) : null;
  if (!preset) {
    res.status(400).json({
      error: "INVALID_PRESET",
      message: "Preset must be one of: streaming, club, radio, lofi.",
    });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: "No audio file provided" });
    return;
  }

  /* Idempotency (CA-4, Pattern B): the job's identity DERIVES from
     the server-derived charge key (avatar-presenter precedent) — the
     ask is the uploaded bytes + parsed preset/source, so hash them.
     A duplicate (concurrent or sequential) computes the same jobId,
     finds the existing job, and answers from it with replayed: true
     and NO new charge; a FAILED job whose charge was refunded+voided
     falls through to a fresh attempt under the same derived id. */
  const fileBytes = await fs.readFile(req.file.path);
  const fileHash = createHash("sha256").update(fileBytes).digest("hex").slice(0, 32);
  const idempotencyKey = buildChargeIdempotencyKey(
    "mastering", req.userId!,
    (req.body as Record<string, unknown> | undefined)?.["idempotencyKey"],
    {
      fileHash,
      preset,
      sourceSongId: parsed.success ? parsed.data.sourceSongId ?? null : null,
      originalName: req.file.originalname,
    },
  );
  const jobId = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 32);
  const existingJob = await jobStore.find(jobId); // Map first, durable store on a miss (0335)
  if (existingJob && existingJob.userId === req.userId! && existingJob.status !== "failed") {
    res.status(202).json({
      jobId: existingJob.id,
      status: existingJob.status,
      preset: existingJob.preset,
      creditsCharged: MASTERING_CREDIT_COST,
      creditsRemaining: req.userCredits ?? 0,
      replayed: true,
    });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < MASTERING_CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to master your track.",
    });
    return;
  }

  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, MASTERING_CREDIT_COST, {
      action: `AI Mastering (${MASTERING_PRESETS[preset].label})`,
    }, { idempotencyKey: `mastering:${jobId}` });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to master your track.",
      });
      return;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
      return;
    }
    throw err;
  }

  const job: MasteringJob = {
    id: jobId,
    userId: req.userId!,
    status: "queued",
    preset,
    sourceName: req.file.originalname,
    inputLufs: null,
    inputTruePeak: null,
    inputLra: null,
    targetLufs: MASTERING_PRESETS[preset].targetLufs,
    targetTruePeak: MASTERING_PRESETS[preset].targetTruePeak,
    outputLufs: null,
    wavUrl: null,
    wavRef: null,
    mp3Url: null,
    mp3Ref: null,
    error: null,
    creditsCharged: MASTERING_CREDIT_COST,
    createdAt: Date.now(),
    sourceSongId: parsed.success ? parsed.data.sourceSongId ?? null : null,
    librarySongId: null,
    chargeKey: `mastering:${jobId}`,
    creditsRefunded: false,
    workerInput: { uploadedPath: req.file.path, originalName: req.file.originalname },
  };
  jobs.set(job.id, job);
  await jobStore.persist(job); // durable (0335): the row lands before the worker fires

  // Server-owned: runs detached from the request/tab lifecycle.
  void runMasteringJob(job, req.file.path, req.file.originalname);

  res.status(202).json({
    jobId: job.id,
    status: job.status,
    preset: job.preset,
    creditsCharged: MASTERING_CREDIT_COST,
    creditsRemaining,
  });
});

/**
 * GET /api/mastering/:jobId
 *
 * Poll job status. Returns the before/after loudness stats and download
 * URLs when done (reviewable output, never faked).
 */
router.get("/mastering/:jobId", requireAuth, async (req: Request, res: Response) => {
  const job = await jobStore.find(req.params.jobId as string); // Map first, durable store on a miss (0335)
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json({
    jobId: job.id,
    status: job.status,
    preset: job.preset,
    sourceName: job.sourceName,
    stats: {
      inputLufs: job.inputLufs,
      inputTruePeak: job.inputTruePeak,
      inputLra: job.inputLra,
      targetLufs: job.targetLufs,
      targetTruePeak: job.targetTruePeak,
      outputLufs: job.outputLufs,
    },
    wavUrl: job.wavUrl,
    mp3Url: job.mp3Url,
    songId: job.librarySongId,
    error: job.error,
    creditsCharged: job.creditsCharged,
  });
});

export default router;
