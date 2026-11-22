import { randomUUID, createHash } from "crypto";
import { execFile } from "child_process";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { Request, Response, Router, NextFunction } from "express";
import { z } from "zod";
import multer from "multer";
import { createAdminAwareUpload, ADMIN_UPLOAD_MAX_BYTES } from "../../lib/upload-storage";
import { isAdminRequest } from "../../lib/admin";
import { requireAuth } from "../../middlewares/require-auth";
import {
  chargeCredits,
  refundCredits,
  OutOfCreditsError,
  LedgerWriteError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import { promises as fsp } from "fs";
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";
import {
  GENRE_PRESETS,
  LOUDNESS_TARGETS,
  resolveGenre,
  resolveIntensity,
  resolveLoudness,
  detectStemType,
  buildMasterPreChain,
  buildMixFilterComplex,
  buildLoudnormRender,
  parseLoudnormJson,
  type MixMasterGenre,
  type MixMasterIntensity,
  type MixMasterLoudness,
  type StemType,
  type LoudnormMeasurement,
} from "./mix-master-chain";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { DurableJobStore } from "../../lib/durable-job-store";
import { librarySongTitle, recordLibrarySong } from "../../lib/library-song";
import { logger } from "../../lib/logger";
import { HouseJobError, memberJobError } from "../../lib/job-error";

const router = Router();
const execFileAsync = promisify(execFile);

const MIX_MASTER_CREDIT_COST = 800;
const MIX_STEMS_CREDIT_COST = 1500;
const MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MB per file
const MAX_STEMS = 12;
const FFMPEG_TIMEOUT_MS = 900_000; // 15 min cap per pass (stem mixes are heavy)

/* Disk storage: 12 stems × 100 MB must never sit in Node heap. */
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, tmpdir()),
  filename: (_req, file, cb) => {
    const safe = (file.originalname || "audio").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    cb(null, `mixmaster-${randomUUID()}-${safe}`);
  },
});

function audioFileFilter(_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) {
  const name = (file.originalname || "").toLowerCase();
  const okMime = file.mimetype.startsWith("audio/");
  const okExt = /\.(wav|mp3|aiff|aif|flac|m4a|ogg)$/.test(name);
  if (okMime || okExt) cb(null, true);
  else cb(new Error("Only audio files (WAV, MP3, AIFF, FLAC, M4A, OGG) are allowed"));
}

const upload = createAdminAwareUpload({
  storage,
  limits: { fileSize: MAX_FILE_BYTES },
  fileFilter: audioFileFilter,
});

/**
 * Multer `.fields()` wrapped so middleware-level failures (file too large,
 * rejected file type, too many files) clean up any partial disk uploads
 * and return JSON instead of Express's default HTML error page.
 */
function fieldsUpload(fields: multer.Field[]) {
  const mw = upload.fields(fields);
  return (req: Request, res: Response, next: NextFunction) => {
    mw(req, res, (err: unknown) => {
      if (err) {
        const files = req.files as Record<string, Express.Multer.File[]> | undefined;
        for (const list of Object.values(files ?? {})) cleanupUploads(list);
        const code = (err as { code?: string })?.code;
        const message = err instanceof Error ? err.message : "Upload failed";
        const limitBytes = isAdminRequest(req) ? ADMIN_UPLOAD_MAX_BYTES : MAX_FILE_BYTES;
        res.status(code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
          error: "UPLOAD_FAILED",
          message: code === "LIMIT_FILE_SIZE"
            ? `A file exceeds the ${limitBytes / 1024 / 1024} MB limit.`
            : message,
        });
        return;
      }
      next();
    });
  };
}

/* ── Server-owned background jobs (in-memory; not tab-dependent) ───── */

type MixMasterJobKind = "master" | "mix";
type MixMasterJobStatus = "queued" | "processing" | "done" | "failed";

interface MixMasterJob {
  id: string;
  userId: string;
  kind: MixMasterJobKind;
  status: MixMasterJobStatus;
  genre: MixMasterGenre;
  intensity: MixMasterIntensity;
  loudness: MixMasterLoudness;
  sourceName: string;
  stemNames: string[];
  stemTypes: StemType[];
  inputLufs: number | null;
  inputTruePeak: number | null;
  inputLra: number | null;
  targetLufs: number;
  targetTruePeak: number;
  referenceLufs: number | null;
  outputLufs: number | null;
  outputTruePeak: number | null;
  wavUrl: string | null;
  mp3Url: string | null;
  error: string | null;
  creditsCharged: number;
  createdAt: number;
  /** Library song the master input came from (master jobs only; a mix
   *  has many parents, so mixes record no single parent). */
  sourceSongId: string | null;
  /** Library row recorded for the finished output (DE-6 round-trip). */
  librarySongId: string | null;
  /** CA-4: the charge's idempotency key — refundJob voids it (only
   *  when the refund landed) so a refunded retry charges fresh. */
  chargeKey: string;
  /** Durable jobs (0335): the exactly-once refund claim — claimed in
   *  the persisted row before any refund moves. */
  creditsRefunded?: boolean;
  /** Durable jobs (0335): the worker's inputs, persisted with the job
   *  so a worker resumed after a restart re-runs the exact ask. The
   *  uploads are disk-backed; if any file did not survive, the job
   *  settles (failed + refunded exactly once). */
  workerInput?:
    | { kind: "master"; inputPath: string; referencePath: string | null }
    | { kind: "mix"; stemPaths: string[]; referencePath: string | null; vocalLevelDb: number };
}

const jobs = new Map<string, MixMasterJob>();
attachJobMapTtl(jobs); // 2026-10-12 OOM fix: TTL eviction (lib/job-map-sweeper)

/* ── Durable job storage (migration 0335) ─────────────────────────
   The Map above is the working cache; generation_jobs is the
   record. Jobs persist at creation, mirror on settle, and a lookup
   that misses the Map rehydrates from the table — a job survives
   a server restart: its worker resumes from the persisted upload
   paths when the files survived, and settles (failed + refunded
   exactly once, claim first) when they did not. Fail-open
   throughout (lib/generation-jobs). */
const jobStore = new DurableJobStore<MixMasterJob>(jobs, {
  rail: "mix-master",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "done" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: (j) => j.creditsCharged,
  chargeKeyOf: (j) => j.chargeKey,
  refundAction: (j) => `AI ${j.kind === "master" ? "Master" : "Mix"} — Refund (job failed)`,
  settleError: "This job was interrupted by a server restart — your Visual Bucs were refunded.",
  resume: async (job) => {
    const input = job.workerInput;
    if (!input) return false;
    const paths =
      input.kind === "master"
        ? [input.inputPath, ...(input.referencePath ? [input.referencePath] : [])]
        : [...input.stemPaths, ...(input.referencePath ? [input.referencePath] : [])];
    for (const p of paths) {
      const survived = await fs.access(p).then(
        () => true,
        () => false,
      );
      if (!survived) return false;
    }
    if (input.kind === "master") {
      void runMasterJob(job, input.inputPath, input.referencePath);
    } else {
      void runMixJob(job, input.stemPaths, input.referencePath, input.vocalLevelDb);
    }
    return true;
  },
});

function getMixMasterJob(id: string): MixMasterJob | undefined {
  return jobs.get(id);
}

/** Test hook: clear the in-memory job store. */

/* ── ffmpeg passes ─────────────────────────────────────────────────── */

/** Run ffmpeg, returning stderr (loudnorm prints its JSON there) without throwing. */
async function runFfmpegCapture(args: string[]): Promise<string> {
  try {
    const result = (await execFileAsync("ffmpeg", args, {
      timeout: FFMPEG_TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
    })) as unknown as { stderr?: string };
    return result?.stderr ?? "";
  } catch (err) {
    return (err as { stderr?: string })?.stderr ?? "";
  }
}

/** Measure a plain file's loudness (used for reference tracks + output verification). */
async function measureFile(filePath: string): Promise<LoudnormMeasurement | null> {
  const stderr = await runFfmpegCapture([
    "-hide_banner", "-i", filePath,
    "-af", "loudnorm=print_format=json",
    "-f", "null", "-",
  ]);
  return parseLoudnormJson(stderr);
}

/** Master pipeline, pass 1: pre-chain + loudnorm in measure mode. */
async function measureMaster(
  inputPath: string,
  genre: MixMasterGenre,
  intensity: MixMasterIntensity,
): Promise<LoudnormMeasurement> {
  const filter = `${buildMasterPreChain(genre, intensity)},loudnorm=print_format=json`;
  const stderr = await runFfmpegCapture(["-hide_banner", "-i", inputPath, "-af", filter, "-f", "null", "-"]);
  const m = parseLoudnormJson(stderr);
  if (!m) throw new HouseJobError("Could not analyze the mix loudness — the file may be corrupt or silent.");
  return m;
}

/** Master pipeline, pass 2: render WAV + MP3 in one ffmpeg call (asplit feeds both outputs). */
async function renderMasterOutputs(
  inputPath: string,
  wavPath: string,
  mp3Path: string,
  fullChain: string,
): Promise<void> {
  await execFileAsync(
    "ffmpeg",
    [
      "-hide_banner", "-y", "-i", inputPath,
      "-filter_complex", `[0:a]${fullChain},asplit=2[o1][o2]`,
      "-map", "[o1]", "-ar", "48000", "-c:a", "pcm_s24le", wavPath,
      "-map", "[o2]", "-ar", "48000", "-c:a", "libmp3lame", "-b:a", "320k", mp3Path,
    ],
    { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
  );
}

/** Mix pipeline: build the filter_complex for a measure or render pass. */
function buildMixGraph(
  stemTypes: StemType[],
  genre: MixMasterGenre,
  intensity: MixMasterIntensity,
  vocalLevelDb: number,
  loudnormTail: string,
  splitOutputs = 1,
): { graph: string; outputs: string[] } {
  const preChain = buildMasterPreChain(genre, intensity);
  return buildMixFilterComplex(stemTypes, genre, intensity, vocalLevelDb, preChain, loudnormTail, splitOutputs);
}

/** Mix pipeline, pass 1: full graph with loudnorm in measure mode. */
async function measureMix(
  stemPaths: string[],
  stemTypes: StemType[],
  genre: MixMasterGenre,
  intensity: MixMasterIntensity,
  vocalLevelDb: number,
): Promise<LoudnormMeasurement> {
  const { graph, outputs } = buildMixGraph(stemTypes, genre, intensity, vocalLevelDb, "loudnorm=print_format=json");
  const args = ["-hide_banner", "-y"];
  for (const p of stemPaths) args.push("-i", p);
  args.push("-filter_complex", graph, "-map", outputs[0], "-f", "null", "-");
  const stderr = await runFfmpegCapture(args);
  const m = parseLoudnormJson(stderr);
  if (!m) {
    throw new HouseJobError(
      "Could not analyze the stem mix — one of the files may be corrupt, silent, or an unsupported format.",
    );
  }
  return m;
}

/** Mix pipeline, pass 2: render WAV + MP3 in one ffmpeg call (asplit feeds both outputs). */
async function renderMixOutputs(
  stemPaths: string[],
  stemTypes: StemType[],
  genre: MixMasterGenre,
  intensity: MixMasterIntensity,
  vocalLevelDb: number,
  renderTail: string,
  wavPath: string,
  mp3Path: string,
): Promise<void> {
  const { graph, outputs } = buildMixGraph(stemTypes, genre, intensity, vocalLevelDb, renderTail, 2);
  const args = ["-hide_banner", "-y"];
  for (const p of stemPaths) args.push("-i", p);
  args.push(
    "-filter_complex", graph,
    "-map", outputs[0], "-ar", "48000", "-c:a", "pcm_s24le", wavPath,
    "-map", outputs[1], "-ar", "48000", "-c:a", "libmp3lame", "-b:a", "320k", mp3Path,
  );
  await execFileAsync("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
}

/** Reference track: measure its integrated loudness and derive an honest target. */
async function resolveTargetFromReference(
  referencePath: string | null,
  fallback: MixMasterLoudness,
): Promise<{ targetLufs: number; targetTruePeak: number; targetLra: number; referenceLufs: number | null }> {
  const def = LOUDNESS_TARGETS[fallback];
  if (!referencePath) {
    return { targetLufs: def.targetLufs, targetTruePeak: def.targetTruePeak, targetLra: def.targetLra, referenceLufs: null };
  }
  const m = await measureFile(referencePath);
  if (!m) {
    return { targetLufs: def.targetLufs, targetTruePeak: def.targetTruePeak, targetLra: def.targetLra, referenceLufs: null };
  }
  const clamped = Math.min(-6, Math.max(-16, m.inputIntegrated));
  return {
    targetLufs: Math.round(clamped * 10) / 10,
    targetTruePeak: def.targetTruePeak,
    targetLra: def.targetLra,
    referenceLufs: m.inputIntegrated,
  };
}

async function refundJob(job: MixMasterJob, err: unknown): Promise<void> {
  job.status = "failed";
  logger.error({ err, jobId: job.id }, "[mix-master] job failed");
  job.error = memberJobError(err, "Processing failed");
  /* Durable (0335): claim the refund BEFORE it moves — a job whose
     refund already landed never refunds twice. */
  const claimed = await jobStore.claimRefund(job);
  if (!claimed) return;
  let refunded = true;
  try {
    await refundCredits(job.userId, job.creditsCharged, {
      action: `AI ${job.kind === "master" ? "Master" : "Mix"} — Refund (job failed)`,
    });
  } catch (refundErr) {
    refunded = false;
    void refundErr; // logged inside refundCredits; don't mask the original failure
  }
  /* Void the charge's key only when the refund landed (CA-4): a
     refunded retry charges fresh, never replays free. */
  if (refunded) {
    await voidChargeIdempotencyKey(job.chargeKey).catch(() => {});
  }
}

/* ── Background workers ────────────────────────────────────────────── */

async function runMasterJob(
  job: MixMasterJob,
  inputPath: string,
  referencePath: string | null,
): Promise<void> {
  const workDir = join(tmpdir(), `mixmaster-${job.id}`);
  const wavPath = join(workDir, "mastered.wav");
  const mp3Path = join(workDir, "mastered.mp3");
  try {
    job.status = "processing";
    await fs.mkdir(workDir, { recursive: true });

    const target = await resolveTargetFromReference(referencePath, job.loudness);
    job.targetLufs = target.targetLufs;
    job.targetTruePeak = target.targetTruePeak;
    job.referenceLufs = target.referenceLufs;

    const measurement = await measureMaster(inputPath, job.genre, job.intensity);
    job.inputLufs = measurement.inputIntegrated;
    job.inputTruePeak = measurement.inputTruePeak;
    job.inputLra = measurement.inputLra;

    const fullChain = `${buildMasterPreChain(job.genre, job.intensity)},${buildLoudnormRender(
      target.targetLufs, target.targetTruePeak, target.targetLra, measurement,
    )}`;
    await renderMasterOutputs(inputPath, wavPath, mp3Path, fullChain);

    const outMeasure = await measureFile(wavPath);
    job.outputLufs = outMeasure?.inputIntegrated ?? null;
    job.outputTruePeak = outMeasure?.inputTruePeak ?? null;

    const stamp = `${job.userId}/${Date.now()}-${job.id}`;
    const [wavBuffer, mp3Buffer] = await Promise.all([fs.readFile(wavPath), fs.readFile(mp3Path)]);
    const wavRef = await uploadMediaToSupabaseStorage(`mix-master/${stamp}.wav`, wavBuffer, "audio/wav");
    const mp3Ref = await uploadMediaToSupabaseStorage(`mix-master/${stamp}.mp3`, mp3Buffer, "audio/mpeg");
    job.wavUrl = await refreshSupabaseStorageUrl(wavRef);
    job.mp3Url = await refreshSupabaseStorageUrl(mp3Ref);

    /* Linkage (DE-6): the finished master lands in the caller's song
       library, chained to the library song it started from when the
       input was one. A library-write failure never fails a delivered
       job — recordLibrarySong logs and returns null. */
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
    await refundJob(job, err);
  } finally {
    void jobStore.sync(job); // durable: the settled state is the post-restart record
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    await fs.unlink(inputPath).catch(() => {});
    if (referencePath) await fs.unlink(referencePath).catch(() => {});
  }
}

async function runMixJob(
  job: MixMasterJob,
  stemPaths: string[],
  referencePath: string | null,
  vocalLevelDb: number,
): Promise<void> {
  const workDir = join(tmpdir(), `mixmaster-${job.id}`);
  const wavPath = join(workDir, "mixed-mastered.wav");
  const mp3Path = join(workDir, "mixed-mastered.mp3");
  try {
    job.status = "processing";
    await fs.mkdir(workDir, { recursive: true });

    const target = await resolveTargetFromReference(referencePath, job.loudness);
    job.targetLufs = target.targetLufs;
    job.targetTruePeak = target.targetTruePeak;
    job.referenceLufs = target.referenceLufs;

    const measurement = await measureMix(stemPaths, job.stemTypes, job.genre, job.intensity, vocalLevelDb);
    job.inputLufs = measurement.inputIntegrated;
    job.inputTruePeak = measurement.inputTruePeak;
    job.inputLra = measurement.inputLra;

    const renderTail = buildLoudnormRender(
      target.targetLufs, target.targetTruePeak, target.targetLra, measurement,
    );
    await renderMixOutputs(stemPaths, job.stemTypes, job.genre, job.intensity, vocalLevelDb, renderTail, wavPath, mp3Path);

    const outMeasure = await measureFile(wavPath);
    job.outputLufs = outMeasure?.inputIntegrated ?? null;
    job.outputTruePeak = outMeasure?.inputTruePeak ?? null;

    const stamp = `${job.userId}/${Date.now()}-${job.id}`;
    const [wavBuffer, mp3Buffer] = await Promise.all([fs.readFile(wavPath), fs.readFile(mp3Path)]);
    const wavRef = await uploadMediaToSupabaseStorage(`mix-master/${stamp}.wav`, wavBuffer, "audio/wav");
    const mp3Ref = await uploadMediaToSupabaseStorage(`mix-master/${stamp}.mp3`, mp3Buffer, "audio/mpeg");
    job.wavUrl = await refreshSupabaseStorageUrl(wavRef);
    job.mp3Url = await refreshSupabaseStorageUrl(mp3Ref);

    /* Linkage (DE-6): the finished mix lands in the caller's song
       library. A mix has many parents (its stems), so no single
       parent_song_id is recorded. A library-write failure never fails
       a delivered job. */
    job.librarySongId = await recordLibrarySong({
      userId: job.userId,
      title: librarySongTitle(job.stemNames[0] ?? job.sourceName, "Mix"),
      audioUrl: job.mp3Url,
      audioPath: mp3Ref,
      source: "mix",
      parentSongId: null,
    });

    job.status = "done";
  } catch (err) {
    await refundJob(job, err);
  } finally {
    void jobStore.sync(job); // durable: the settled state is the post-restart record
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    for (const p of stemPaths) await fs.unlink(p).catch(() => {});
    if (referencePath) await fs.unlink(referencePath).catch(() => {});
  }
}

/* ── Shared request helpers ────────────────────────────────────────── */

/* Multer delivers body fields as strings — coerce the numeric knob.
 * Genre/intensity/loudness enums are still resolved + reported by
 * parseCommonFields below (keeps the existing INVALID_PARAMS messages). */
const mixMasterBodySchema = z.object({
  genre: z.string().optional(),
  intensity: z.string().optional(),
  loudness: z.string().optional(),
  vocalLevelDb: z.coerce.number().optional(),
  /** Master jobs: id of the library song the input was picked from. */
  sourceSongId: z.string().max(64).optional(),
});

function parseCommonFields(body: z.infer<typeof mixMasterBodySchema> | undefined): {
  genre: MixMasterGenre;
  intensity: MixMasterIntensity;
  loudness: MixMasterLoudness;
  vocalLevelDb: number;
} | { error: string } {
  const genre = resolveGenre(body?.genre);
  if (!genre) return { error: "Genre must be one of: " + Object.keys(GENRE_PRESETS).join(", ") + "." };
  const intensity = resolveIntensity(body?.intensity) ?? "balanced";
  const loudness = resolveLoudness(body?.loudness) ?? "streaming";
  const rawVocal = Number(body?.vocalLevelDb);
  const vocalLevelDb = Number.isFinite(rawVocal) ? Math.min(4, Math.max(-6, rawVocal)) : 0;
  return { genre, intensity, loudness, vocalLevelDb };
}

function invalidBodyDetails(error: z.ZodError) {
  return error.issues.map((i) => ({ field: i.path.join("."), message: i.message }));
}

async function chargeOr402(
  req: Request,
  res: Response,
  cost: number,
  action: string,
  idempotencyKey?: string,
): Promise<number | null> {
  const balance = req.userCredits ?? 0;
  if (balance < cost) {
    res.status(402).json({
      error: "out_of_credits",
      message: `You need ${cost} credits for this — top up to continue.`,
    });
    return null;
  }
  try {
    return await chargeCredits(req.userId!, cost, { action }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({ error: "out_of_credits", message: "You're out of Visual Bucs — top up to continue." });
      return null;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
      return null;
    }
    throw err;
  }
}

function cleanupUploads(files: Express.Multer.File[] | undefined): void {
  for (const f of files ?? []) fs.unlink(f.path).catch(() => {});
}

function jobResponse(job: MixMasterJob) {
  return {
    jobId: job.id,
    status: job.status,
    kind: job.kind,
    genre: job.genre,
    intensity: job.intensity,
    sourceName: job.sourceName,
    stemNames: job.stemNames,
    stemTypes: job.stemTypes,
    stats: {
      inputLufs: job.inputLufs,
      inputTruePeak: job.inputTruePeak,
      inputLra: job.inputLra,
      targetLufs: job.targetLufs,
      targetTruePeak: job.targetTruePeak,
      referenceLufs: job.referenceLufs,
      outputLufs: job.outputLufs,
      outputTruePeak: job.outputTruePeak,
    },
    wavUrl: job.wavUrl,
    mp3Url: job.mp3Url,
    songId: job.librarySongId,
    error: job.error,
    creditsCharged: job.creditsCharged,
  };
}

/* ── Routes ────────────────────────────────────────────────────────── */

/**
 * POST /api/mix-master/master
 *
 * AI Master: single mixed stereo file in → radio-ready master out.
 * Real DSP: subsonic cleanup → glue compression → genre sweetening EQ →
 * stereo widening → two-pass EBU R128 loudness normalization with
 * true-peak limiting. Outputs 24-bit WAV + 320kbps MP3.
 * Optional reference track: its loudness becomes the target.
 *
 * Flow: upload + genre/intensity/loudness → charge 8 credits →
 * server-owned background job → poll GET /api/mix-master/job/:id.
 * Failed jobs are refunded automatically.
 */
router.post(
  "/mix-master/master",
  requireAuth,
  fieldsUpload([
    { name: "audio", maxCount: 1 },
    { name: "reference", maxCount: 1 },
  ]),
  async (req: Request, res: Response) => {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const audio = files?.["audio"]?.[0];
    const reference = files?.["reference"]?.[0] ?? null;

    const bodyParse = mixMasterBodySchema.safeParse(req.body ?? {});
    if (!bodyParse.success) {
      cleanupUploads(files?.["audio"]);
      if (reference) cleanupUploads([reference]);
      res.status(400).json({ error: "Invalid request.", details: invalidBodyDetails(bodyParse.error) });
      return;
    }
    const parsed = parseCommonFields(bodyParse.data);
    if ("error" in parsed) {
      cleanupUploads(files?.["audio"]);
      if (reference) cleanupUploads([reference]);
      res.status(400).json({ error: "INVALID_PARAMS", message: parsed.error });
      return;
    }
    if (!audio) {
      if (reference) cleanupUploads([reference]);
      res.status(400).json({ error: "No audio file provided" });
      return;
    }

    /* Idempotency (CA-4, Pattern B): the job's identity DERIVES from
       the server-derived charge key (avatar-presenter precedent) —
       the ask is the uploaded bytes + parsed mix fields. Hashes are
       derived BEFORE the charge (uploads are cleaned up on every
       charge-failure exit). A duplicate computes the same jobId,
       finds the existing job, and answers from it with replayed:
       true and NO new charge; a FAILED job whose charge was refunded
       + voided falls through to a fresh attempt under the same id. */
    const masterIntent = {
      audioHash: createHash("sha256").update(await fsp.readFile(audio.path)).digest("hex").slice(0, 32),
      referenceHash: reference
        ? createHash("sha256").update(await fsp.readFile(reference.path)).digest("hex").slice(0, 32)
        : null,
      genre: parsed.genre,
      intensity: parsed.intensity,
      loudness: parsed.loudness,
      vocalLevelDb: parsed.vocalLevelDb,
      sourceSongId: bodyParse.data.sourceSongId ?? null,
    };
    const masterKey = buildChargeIdempotencyKey(
      "mix-master-master", req.userId!,
      (req.body as Record<string, unknown> | undefined)?.["idempotencyKey"],
      masterIntent,
    );
    const masterJobId = createHash("sha256").update(masterKey).digest("hex").slice(0, 32);
    const existingMaster = await jobStore.find(masterJobId); // Map first, durable store on a miss (0335)
    if (existingMaster && existingMaster.userId === req.userId! && existingMaster.status !== "failed") {
      cleanupUploads(files?.["audio"]);
      if (reference) cleanupUploads([reference]);
      res.status(202).json({
        jobId: existingMaster.id,
        status: existingMaster.status,
        kind: existingMaster.kind,
        creditsCharged: MIX_MASTER_CREDIT_COST,
        creditsRemaining: req.userCredits ?? 0,
        replayed: true,
      });
      return;
    }

    const creditsRemaining = await chargeOr402(
      req, res, MIX_MASTER_CREDIT_COST,
      `AI Master (${GENRE_PRESETS[parsed.genre].label})`,
      `mix-master-master:${masterJobId}`,
    );
    if (creditsRemaining === null) {
      cleanupUploads(files?.["audio"]);
      if (reference) cleanupUploads([reference]);
      return;
    }

    const job: MixMasterJob = {
      id: masterJobId,
      userId: req.userId!,
      kind: "master",
      status: "queued",
      genre: parsed.genre,
      intensity: parsed.intensity,
      loudness: parsed.loudness,
      sourceName: audio.originalname,
      stemNames: [],
      stemTypes: [],
      inputLufs: null,
      inputTruePeak: null,
      inputLra: null,
      targetLufs: GENRE_PRESETS[parsed.genre].targetLufsOverride ?? LOUDNESS_TARGETS[parsed.loudness].targetLufs,
      targetTruePeak: LOUDNESS_TARGETS[parsed.loudness].targetTruePeak,
      referenceLufs: null,
      outputLufs: null,
      outputTruePeak: null,
      wavUrl: null,
      mp3Url: null,
      error: null,
      creditsCharged: MIX_MASTER_CREDIT_COST,
      createdAt: Date.now(),
      sourceSongId: bodyParse.data.sourceSongId ?? null,
      librarySongId: null,
      chargeKey: `mix-master-master:${masterJobId}`,
      creditsRefunded: false,
      workerInput: { kind: "master", inputPath: audio.path, referencePath: reference ? reference.path : null },
    };
    jobs.set(job.id, job);
    await jobStore.persist(job); // durable (0335): the row lands before the worker fires

    // Server-owned: runs detached from the request/tab lifecycle.
    void runMasterJob(job, audio.path, reference ? reference.path : null);

    res.status(202).json({
      jobId: job.id,
      status: job.status,
      kind: job.kind,
      creditsCharged: MIX_MASTER_CREDIT_COST,
      creditsRemaining,
    });
  },
);

/**
 * POST /api/mix-master/mix
 *
 * AI Mix: up to 12 stems in → genre-aware mixdown → mastered out.
 * Stem types are auto-detected from filenames. Per-stem chain: gain
 * staging → high-pass (never on bass) → tone EQ → compression on
 * vocals/drums → small-room space on vocals → genre panning → amix bus →
 * the full master chain. Outputs 24-bit WAV + 320kbps MP3.
 *
 * Flow: upload stems + options → charge 15 credits → server-owned
 * background job → poll GET /api/mix-master/job/:id. Refund on failure.
 */
router.post(
  "/mix-master/mix",
  requireAuth,
  fieldsUpload([
    { name: "stems", maxCount: MAX_STEMS },
    { name: "reference", maxCount: 1 },
  ]),
  async (req: Request, res: Response) => {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const stems = files?.["stems"] ?? [];
    const reference = files?.["reference"]?.[0] ?? null;
    const fail = (status: number, body: object) => {
      cleanupUploads(stems);
      if (reference) cleanupUploads([reference]);
      res.status(status).json(body);
    };

    const parsedBody = mixMasterBodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      fail(400, { error: "Invalid request.", details: invalidBodyDetails(parsedBody.error) });
      return;
    }
    const parsed = parseCommonFields(parsedBody.data);
    if ("error" in parsed) {
      fail(400, { error: "INVALID_PARAMS", message: parsed.error });
      return;
    }
    if (stems.length === 0) {
      fail(400, { error: "Upload at least one stem to mix." });
      return;
    }
    if (stems.length > MAX_STEMS) {
      fail(400, { error: `Too many stems — the limit is ${MAX_STEMS}.` });
      return;
    }

    const stemTypes = stems.map((s) => detectStemType(s.originalname));

    /* Idempotency (CA-4, Pattern B): same derived-identity shape as
       the master route — the ask is the stem bytes + types + parsed
       mix fields. */
    const stemHashes: string[] = [];
    for (const s of stems) {
      stemHashes.push(createHash("sha256").update(await fsp.readFile(s.path)).digest("hex").slice(0, 32));
    }
    const mixIntent = {
      stemHashes,
      stemTypes,
      genre: parsed.genre,
      intensity: parsed.intensity,
      loudness: parsed.loudness,
      vocalLevelDb: parsed.vocalLevelDb,
      referenceHash: reference
        ? createHash("sha256").update(await fsp.readFile(reference.path)).digest("hex").slice(0, 32)
        : null,
    };
    const mixKey = buildChargeIdempotencyKey(
      "mix-master-mix", req.userId!,
      (req.body as Record<string, unknown> | undefined)?.["idempotencyKey"],
      mixIntent,
    );
    const mixJobId = createHash("sha256").update(mixKey).digest("hex").slice(0, 32);
    const existingMix = await jobStore.find(mixJobId); // Map first, durable store on a miss (0335)
    if (existingMix && existingMix.userId === req.userId! && existingMix.status !== "failed") {
      cleanupUploads(stems);
      if (reference) cleanupUploads([reference]);
      res.status(202).json({
        jobId: existingMix.id,
        status: existingMix.status,
        kind: existingMix.kind,
        stemTypes,
        creditsCharged: MIX_STEMS_CREDIT_COST,
        creditsRemaining: req.userCredits ?? 0,
        replayed: true,
      });
      return;
    }

    const creditsRemaining = await chargeOr402(
      req, res, MIX_STEMS_CREDIT_COST,
      `AI Mix (${stems.length} stems, ${GENRE_PRESETS[parsed.genre].label})`,
      `mix-master-mix:${mixJobId}`,
    );
    if (creditsRemaining === null) {
      cleanupUploads(stems);
      if (reference) cleanupUploads([reference]);
      return;
    }

    const job: MixMasterJob = {
      id: mixJobId,
      userId: req.userId!,
      kind: "mix",
      status: "queued",
      genre: parsed.genre,
      intensity: parsed.intensity,
      loudness: parsed.loudness,
      sourceName: `${stems.length} stems`,
      stemNames: stems.map((s) => s.originalname),
      stemTypes,
      inputLufs: null,
      inputTruePeak: null,
      inputLra: null,
      targetLufs: GENRE_PRESETS[parsed.genre].targetLufsOverride ?? LOUDNESS_TARGETS[parsed.loudness].targetLufs,
      targetTruePeak: LOUDNESS_TARGETS[parsed.loudness].targetTruePeak,
      referenceLufs: null,
      outputLufs: null,
      outputTruePeak: null,
      wavUrl: null,
      mp3Url: null,
      error: null,
      creditsCharged: MIX_STEMS_CREDIT_COST,
      createdAt: Date.now(),
      sourceSongId: null,
      librarySongId: null,
      chargeKey: `mix-master-mix:${mixJobId}`,
      creditsRefunded: false,
      workerInput: {
        kind: "mix",
        stemPaths: stems.map((s) => s.path),
        referencePath: reference ? reference.path : null,
        vocalLevelDb: parsed.vocalLevelDb,
      },
    };
    jobs.set(job.id, job);
    await jobStore.persist(job); // durable (0335): the row lands before the worker fires

    void runMixJob(job, stems.map((s) => s.path), reference ? reference.path : null, parsed.vocalLevelDb);

    res.status(202).json({
      jobId: job.id,
      status: job.status,
      kind: job.kind,
      stemTypes,
      creditsCharged: MIX_STEMS_CREDIT_COST,
      creditsRemaining,
    });
  },
);

/**
 * GET /api/mix-master/job/:id
 *
 * Poll job status. Returns the Master Report stats and download URLs
 * when done (reviewable output, never faked).
 */
router.get("/mix-master/job/:id", requireAuth, async (req: Request, res: Response) => {
  const job = await jobStore.find(req.params["id"] as string); // Map first, durable store on a miss (0335)
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json(jobResponse(job));
});

export default router;
