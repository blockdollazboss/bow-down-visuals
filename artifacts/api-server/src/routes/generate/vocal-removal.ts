import { randomUUID, createHash } from "crypto";
import { execFile } from "child_process";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import multer from "multer";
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
import { separateVocalStems, cleanupWorkdir } from "../../lib/stem-separation";
import { transcribeAudioTimed } from "../../lib/transcription";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { DurableJobStore } from "../../lib/durable-job-store";
import { logger } from "../../lib/logger";
import { memberJobError } from "../../lib/job-error";

const router = Router();
const execFileAsync = promisify(execFile);

export const VOCAL_REMOVAL_CREDIT_COST = 300;
/** 25 MB — the size cap this route enforces so karaoke transcription never 413s. */
const MAX_BYTES = 25 * 1024 * 1024;

/* ── Server-owned background jobs (in-memory; not tab-dependent) ───── */

type VocalRemovalJobStatus = "queued" | "processing" | "done" | "failed";

export interface KaraokeWord {
  word: string;
  start: number;
  end: number;
}

export interface VocalRemovalJob {
  id: string;
  userId: string;
  status: VocalRemovalJobStatus;
  sourceName: string;
  karaokeRequested: boolean;
  instrumentalUrl: string | null;
  instrumentalRef: string | null;
  acapellaUrl: string | null;
  acapellaRef: string | null;
  /** Signed URL for the Whisper word-timing JSON (karaoke), null when skipped. */
  karaokeUrl: string | null;
  karaokeRef: string | null;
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

const jobs = new Map<string, VocalRemovalJob>();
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
const jobStore = new DurableJobStore<VocalRemovalJob>(jobs, {
  rail: "vocal-removal",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "done" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: (j) => j.creditsCharged,
  chargeKeyOf: (j) => j.idempotencyKey ?? null,
  refundAction: "Vocal Removal — Refund (job failed)",
  settleError: "Vocal removal was interrupted by a server restart — your Visual Bucs were refunded.",
  /* The upload BUFFER never survives a restart, so a rehydrated
     in-flight job cannot resume — settle it (store contract:
     resume returning false settles with the refund above). */
  resume: async () => false,
});


/** Test hook: clear the in-memory job store. */
export function __clearVocalRemovalJobs(): void {
  jobs.clear();
}

/* ── ffmpeg helpers ─────────────────────────────────────────────────── */

/**
 * Convert a wav stem to MP3. 256k VBR-ish: transparent for karaoke and
 * casual listening, ~2 MB/min instead of ~10 MB/min for 16-bit WAV.
 * Key and tempo are untouched — Demucs is true source separation, and
 * this transcode is sample-accurate (no time-stretch, no pitch shift).
 */
export function buildStemMp3Args(inputPath: string, outputPath: string): string[] {
  return [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-i", inputPath,
    "-c:a", "libmp3lame",
    "-b:a", "256k",
    "-ar", "44100",
    outputPath,
  ];
}

/**
 * Normalize timed-transcription word segments into a flat,
 * time-sorted karaoke word list. Drops empty words and clamps negative
 * timestamps (transcribers occasionally emit -0.01 starts on the first word).
 * Exported for tests.
 */
export function buildKaraokeWords(
  segments: Array<{ words?: Array<{ word?: string; start?: number; end?: number }> }>,
): KaraokeWord[] {
  const words: KaraokeWord[] = [];
  for (const seg of segments) {
    for (const w of seg.words ?? []) {
      const word = (w.word ?? "").trim();
      if (!word) continue;
      const start = Math.max(0, Number(w.start) || 0);
      const end = Math.max(start, Number(w.end) || 0);
      words.push({ word, start, end });
    }
  }
  words.sort((a, b) => a.start - b.start);
  return words;
}

/* ── Background worker ─────────────────────────────────────────────── */

/**
 * Run timed transcription with word-level timestamps on the acapella for karaoke.
 * Returns the word list, or null when transcription is unavailable —
 * karaoke is a bonus; the stems are the product and must not fail
 * because transcription did.
 */
async function transcribeKaraokeWords(acapellaMp3: Buffer, fileName: string): Promise<KaraokeWord[] | null> {
  try {
    const result = await transcribeAudioTimed({
      buffer: acapellaMp3,
      filename: fileName,
      mimeType: "audio/mpeg",
      signal: AbortSignal.timeout(240_000),
    });
    const segments = result.segments ?? [];
    const words = buildKaraokeWords(segments);
    return words.length > 0 ? words : null;
  } catch {
    return null;
  }
}

/** Exported for tests. */
export async function runVocalRemovalJob(
  job: VocalRemovalJob,
  inputBuffer: Buffer,
  originalName: string,
): Promise<void> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "vocalrem-"));
  const ext = (originalName.split(".").pop() ?? "mp3").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp3";
  const inputPath = join(workDir, `input.${ext}`);
  const instrumentalMp3Path = join(workDir, `instrumental-${job.id}.mp3`);
  const acapellaMp3Path = join(workDir, `acapella-${job.id}.mp3`);

  try {
    job.status = "processing";
    await fs.writeFile(inputPath, inputBuffer);

    // True stem separation via Demucs (mdx_extra_q). Key and tempo are
    // preserved by construction — separation reassigns time-frequency
    // bins, it never time-stretches or pitch-shifts.
    const stems = await separateVocalStems(inputBuffer);
    try {
      await execFileAsync("ffmpeg", buildStemMp3Args(stems.vocalsPath, acapellaMp3Path), {
        timeout: 300_000,
      });
      await execFileAsync("ffmpeg", buildStemMp3Args(stems.instrumentalPath, instrumentalMp3Path), {
        timeout: 300_000,
      });
    } finally {
      await cleanupWorkdir(stems.workdir);
    }

    const [instrumentalBuf, acapellaBuf] = await Promise.all([
      fs.readFile(instrumentalMp3Path),
      fs.readFile(acapellaMp3Path),
    ]);

    const stamp = `${Date.now()}-${job.id}`;
    const [instrumentalRef, acapellaRef] = await Promise.all([
      uploadMediaToSupabaseStorage(`vocal-removal/${job.userId}/${stamp}-instrumental.mp3`, instrumentalBuf, "audio/mpeg"),
      uploadMediaToSupabaseStorage(`vocal-removal/${job.userId}/${stamp}-acapella.mp3`, acapellaBuf, "audio/mpeg"),
    ]);
    const [instrumentalUrl, acapellaUrl] = await Promise.all([
      refreshSupabaseStorageUrl(instrumentalRef),
      refreshSupabaseStorageUrl(acapellaRef),
    ]);

    job.instrumentalRef = instrumentalRef;
    job.instrumentalUrl = instrumentalUrl;
    job.acapellaRef = acapellaRef;
    job.acapellaUrl = acapellaUrl;

    // Karaoke bonus: word-synced lyrics from the acapella. Skipped
    // gracefully on any failure — the stems are the product.
    if (job.karaokeRequested) {
      const words = await transcribeKaraokeWords(acapellaBuf, `acapella-${job.id}.mp3`);
      if (words) {
        const karaokeRef = await uploadMediaToSupabaseStorage(
          `vocal-removal/${job.userId}/${stamp}-karaoke.json`,
          Buffer.from(JSON.stringify({ words }), "utf8"),
          "application/json",
        );
        job.karaokeRef = karaokeRef;
        job.karaokeUrl = await refreshSupabaseStorageUrl(karaokeRef);
      }
    }

    job.status = "done";
    /* CA-6: persist the create body durably at success so a replayed
       create after a restart is served from the store. Fail-open. */
    if (job.idempotencyKey) {
      await storeCompletedJobResult("vocal-removal", job.idempotencyKey, job.userId, {
        jobId: job.id,
        status: "queued",
        karaokeRequested: job.karaokeRequested,
        creditsCharged: job.creditsCharged,
        creditsRemaining: job.creditsRemaining,
      });
    }
  } catch (err) {
    job.status = "failed";
    job.error = memberJobError(err, "Vocal removal failed");
    logger.error({ err, jobId: job.id }, "[vocal-removal] job failed");
    /* Durable (0335): claim the refund BEFORE it moves — a job whose
       refund already landed never refunds twice. */
    const claimed = await jobStore.claimRefund(job);
    if (claimed) {
      // Refund: the user paid for stems they didn't get.
      let refunded = true;
      try {
        await refundCredits(job.userId, job.creditsCharged, {
          action: "Vocal Removal — Refund (job failed)",
        });
      } catch (refundErr) {
        refunded = false;
        // Logged inside refundCredits; don't mask the original failure.
        void refundErr;
      }
      /* CA-6: a landed refund voids the key, so the retry re-charges. */
      if (refunded && job.idempotencyKey) {
        await voidChargeIdempotencyKey(job.idempotencyKey).catch(() => false);
        await storeCompletedJobResult("vocal-removal", job.idempotencyKey, job.userId, null);
      }
    }
  } finally {
    void jobStore.sync(job); // durable: the settled state is the post-restart record
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ── Routes ─────────────────────────────────────────────────────────── */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    const ok =
      file.mimetype.startsWith("audio/") ||
      file.originalname.toLowerCase().endsWith(".mp3") ||
      file.originalname.toLowerCase().endsWith(".wav");
    if (ok) cb(null, true);
    else cb(new Error("Only audio files (MP3, WAV) are allowed"));
  },
});

/**
 * POST /api/vocal-removal
 *
 * Split any song into instrumental + acapella with Demucs stem separation
 * (true source separation — key and tempo are preserved, not filtered).
 * Optional karaoke mode adds Whisper word-timing lyrics synced to the
 * instrumental.
 *
 * Flow: upload audio (+ karaoke flag) → charge 3 credits →
 * server-owned background job → poll GET /api/vocal-removal/:jobId →
 * download/stream both stems. Failed jobs are refunded automatically.
 */
/* ── Request validation ── */
const vocalRemovalSchema = z.object({
  karaoke: z.union([z.string().max(10), z.boolean()]).optional(),
});

router.post("/vocal-removal", requireAuth, upload.single("audio"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No audio file provided" });
    return;
  }
  const bodyParsed = vocalRemovalSchema.safeParse(req.body ?? {});
  if (!bodyParsed.success) {
    res.status(400).json({
      error: "Invalid vocal removal request.",
      details: bodyParsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const karaoke = bodyParsed.data.karaoke;
  const karaokeRequested = karaoke === "true" || karaoke === true;

  /* CA-6 replay protection (charge audit B6, Pattern B): server-derived
     key over the uploaded audio's bytes + the karaoke flag; the job id
     is DETERMINISTIC from the key, so a replayed create finds the
     existing job instead of minting (and charging for) a second one.
     A failed job's refund voids the key in the runner. Fresh
     responses are byte-identical. */
  const idempotencyKey = buildChargeIdempotencyKey("vocal-removal", req.userId!, null, {
    karaokeRequested,
    fileHash: createHash("sha256").update(req.file.buffer).digest("hex"),
  });
  /* Durable (0335): rehydrate a persisted job for this exact ask
     into the Map first, so the replay check below sees it even
     after a restart. */
  await jobStore.find(deterministicJobId(idempotencyKey));
  const replay = await findJobCreateReplay("vocal-removal", idempotencyKey, req.userId!, jobs, (j) => ({
    jobId: j.id,
    status: j.status,
    karaokeRequested: j.karaokeRequested,
    creditsCharged: VOCAL_REMOVAL_CREDIT_COST,
    creditsRemaining: j.creditsRemaining,
  }));
  if (replay) {
    res.status(202).json({ ...replay, replayed: true });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < VOCAL_REMOVAL_CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to remove vocals.",
    });
    return;
  }

  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, VOCAL_REMOVAL_CREDIT_COST, {
      action: `Vocal Removal${karaokeRequested ? " + Karaoke" : ""}`,
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to remove vocals.",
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
      karaokeRequested: twin.karaokeRequested,
      creditsCharged: VOCAL_REMOVAL_CREDIT_COST,
      creditsRemaining: twin.creditsRemaining,
      replayed: true,
    });
    return;
  }

  const job: VocalRemovalJob = {
    id: deterministicJobId(idempotencyKey),
    userId: req.userId!,
    status: "queued",
    sourceName: req.file.originalname,
    karaokeRequested,
    instrumentalUrl: null,
    instrumentalRef: null,
    acapellaUrl: null,
    acapellaRef: null,
    karaokeUrl: null,
    karaokeRef: null,
    error: null,
    creditsCharged: VOCAL_REMOVAL_CREDIT_COST,
    createdAt: Date.now(),
    idempotencyKey,
    creditsRemaining,
    creditsRefunded: false,
  };
  jobs.set(job.id, job);
  await jobStore.persist(job); // durable (0335): the row lands before the worker fires

  // Server-owned: runs detached from the request/tab lifecycle.
  void runVocalRemovalJob(job, req.file.buffer, req.file.originalname);

  res.status(202).json({
    jobId: job.id,
    status: job.status,
    karaokeRequested: job.karaokeRequested,
    creditsCharged: VOCAL_REMOVAL_CREDIT_COST,
    creditsRemaining,
  });
});

/**
 * GET /api/vocal-removal/:jobId
 *
 * Poll job status. Returns instrumentalUrl + acapellaUrl (and karaokeUrl
 * when karaoke was requested and transcription succeeded) once done —
 * signed, reviewable URLs retained in Supabase storage.
 */
router.get("/vocal-removal/:jobId", requireAuth, async (req, res) => {
  const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
  const job = await jobStore.find(jobId); // Map first, durable store on a miss (0335)
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json({
    jobId: job.id,
    status: job.status,
    sourceName: job.sourceName,
    karaokeRequested: job.karaokeRequested,
    instrumentalUrl: job.instrumentalUrl,
    acapellaUrl: job.acapellaUrl,
    karaokeUrl: job.karaokeUrl,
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
        message: "This audio exceeds the 25 MB upload limit. Please use a smaller file.",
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
