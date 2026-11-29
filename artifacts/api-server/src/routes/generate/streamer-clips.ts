import { Router, type Request, type Response, type NextFunction } from "express";
import { randomUUID, createHash } from "crypto";
import { promises as fs, createWriteStream, createReadStream } from "fs";
import { pipeline } from "stream/promises";
import { tmpdir } from "os";
import { join } from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import multer from "multer";
import { z } from "zod";
import OpenAI from "openai";
import { transcribeAudioTimed } from "../../lib/transcription";
import { getOpenAI, getTextModel } from "../../lib/ai-clients";
import { publicApiLimiter } from "../../lib/rate-limit";
import { logger } from "../../lib/logger";
import { HouseJobError, memberJobError } from "../../lib/job-error";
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
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";

/* CA-5 (EXPOSED-REPLAY): replay notes for the two streamer-clips rails. */
const REPLAY_NOTE_ANALYZE =
  "This is the highlight analysis you already got for this video — a different video or vibe makes a fresh one.";
const REPLAY_NOTE_CUT =
  "This cut is already on its way for this request — this is the same job, not a new charge.";

/* CA-5: sha256 of a temp file's bytes, streamed (VODs run to 80 MB —
   never buffered whole for a hash). */
async function hashTempFileBytes(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";
import {
  attributionOptIn,
  resolveAttributionFont,
  attributionDrawtext,
} from "../../lib/attribution";
import {
  resolveScanSourceCredit,
  sourceCreditMetadataArgs,
  type StampedSourceCredit,
} from "../../lib/source-credit";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { DurableJobStore } from "../../lib/durable-job-store";
import { tmpUploadStorage, createAdminAwareUpload } from "../../lib/upload-storage";
import { uploadFileStreamToSupabaseStorage, SUPABASE_CLIPS_BUCKET } from "../../lib/objectStorage";
import { fetchPublicUrl } from "../../lib/safe-fetch";

const router = Router();
const execFileAsync = promisify(execFile);

/* ── Pricing ─────────────────────────────────────────────────────────────
   3 credits per AI analysis (Timed transcription + GPT-6 highlight
   detection — real provider spend on every run), 2 credits per rendered
   vertical clip (server-side ffmpeg encode + storage). Both
   env-overridable without a deploy. */
const ANALYZE_CREDIT_COST = Number(process.env["STREAMER_CLIPS_ANALYZE_CREDITS"]) || 300;
const CUT_CREDIT_COST = Number(process.env["STREAMER_CLIPS_CUT_CREDITS"]) || 200;

/** Cap VOD uploads at 80 MB — same guard as the clip upload route. */
const VOD_MAX_BYTES = 80 * 1024 * 1024;
/** Whisper's hard per-request file limit. Larger audio is chunked. */
const WHISPER_MAX_BYTES = 24 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 240_000;

const VIBES = ["funny", "hype", "wholesome"] as const;
type Vibe = (typeof VIBES)[number];

const VIBE_DIRECTION: Record<Vibe, string> = {
  funny:
    "the funniest moments — jokes that land, fails, unexpected chaos, chat-roasting, genuine laugh-out-loud reactions",
  hype:
    "the highest-energy moments — clutch plays, big wins, celebrations, crowd-pumping reactions, goosebump peaks",
  wholesome:
    "the most heartwarming moments — kindness, gratitude, sweet interactions, feel-good wins, genuine smiles",
};

interface ClipHighlight {
  id: string;
  startSec: number;
  endSec: number;
  title: string;
  reason: string;
  quote: string;
}

const analyzeBodySchema = z.object({
  videoUrl: z.string().url().max(2000).optional(),
  clipLength: z.coerce.number().int().refine((n) => [15, 30, 60].includes(n), {
    message: "clipLength must be 15, 30, or 60",
  }).default(30),
  maxClips: z.coerce.number().int().min(1).max(8).default(5),
  vibe: z.enum(VIBES).default("hype"),
});

const cutClipSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  title: z.string().max(120).optional().default(""),
});

const cutBodySchema = z.object({
  videoRef: z.string().min(1).max(2000),
  clips: z.array(cutClipSchema).min(1).max(5),
  attribution: attributionOptIn(),
  /* Step 6 (attribution carriage): the Auto-Clipper scan this cut
     comes from. The scan ID is ALL the client sends — the source
     credit itself is read server-side from the scan's own record
     (lib/source-credit.ts); a creator name in the request body is
     never read, so a forged one changes nothing. */
  scanId: z.string().min(1).max(200).optional(),
});

const upload = createAdminAwareUpload({
  storage: tmpUploadStorage,
  limits: { fileSize: VOD_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Only video files are allowed"));
    }
  },
});

/* ── ffmpeg helpers (exported for tests) ───────────────────────────────── */

export function formatTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

/** Options for the optional attribution tag burn. */
export interface ClipCutAttributionOpts {
  /** Virality: burn the gold "Made with Bow Down Visuals" tag (opt-in; paid export). */
  attribution?: boolean;
  /** Resolved fontfile for the attribution tag; falls back to no tag when null. */
  attributionFontfile?: string | null;
  /* Step 6: the job's server-stamped source credit (from the scan
     record — never client-supplied). When it names a creator, the
     credit line is written into the cut file's container metadata
     (title/comment/description/copyright) — SEPARATE from the
     opt-in "Made with Bow Down Visuals" burn above, which it never
     replaces. Null / unknown credits stamp nothing. */
  sourceCredit?: StampedSourceCredit | null;
  /** The clip's own title, for the metadata title field. */
  clipTitle?: string;
}

/** Build ffmpeg args that cut [startSec, endSec) and reframe to 720x1280 vertical. */
export function buildClipCutArgs(
  inputPath: string,
  outputPath: string,
  startSec: number,
  endSec: number,
  opts: ClipCutAttributionOpts = {},
): string[] {
  const dur = Math.max(1, endSec - startSec);
  let vf = "crop=ih*9/16:ih,scale=720:1280:flags=lanczos";
  // Virality: optional gold "Made with Bow Down Visuals" tag, bottom-center.
  if (opts.attribution && opts.attributionFontfile) {
    vf += `,${attributionDrawtext(opts.attributionFontfile, 720)}`;
  }
  return [
    "-ss", String(startSec),
    "-t", String(dur),
    "-i", inputPath,
    "-vf", vf,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-c:a", "aac",
    "-b:a", "128k",
    ...sourceCreditMetadataArgs(opts.sourceCredit, opts.clipTitle),
    "-movflags", "+faststart",
    "-y",
    outputPath,
  ];
}

async function probeDurationSec(inputPath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "csv=p=0",
      inputPath,
    ], { timeout: 30_000 });
    const d = parseFloat(stdout.trim());
    return Number.isFinite(d) && d > 0 ? d : null;
  } catch {
    return null;
  }
}

interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

/**
 * Transcribe a video buffer with Whisper. Audio is extracted with ffmpeg
 * first (mono 16kHz keeps chunks small); audio larger than the transcription limit
 * is split into sequential chunks and timestamps are offset back.
 * Exported for tests (pure-ish orchestration; network calls mocked).
 */

/** 2026-10-12 OOM fix: stream a remote video to a temp file instead of
 *  buffering it in RAM. Caller owns the file and must unlink it. */
async function downloadUrlToTempFile(url: string, prefix: string): Promise<string> {
  const resp = await fetchPublicUrl(url, { signal: AbortSignal.timeout(120_000) });
  if (!resp.ok) throw new Error(`fetch failed: ${resp.status}`);
  if (!resp.body) throw new Error("fetch returned no body");
  const dest = join(tmpdir(), `${prefix}-${randomUUID()}.mp4`);
  try {
    await pipeline(resp.body as Parameters<typeof pipeline>[0], createWriteStream(dest));
  } catch (err) {
    await fs.unlink(dest).catch(() => {});
    throw err;
  }
  return dest;
}

export async function transcribeVideoFile(
  videoPath: string,
  originalName: string,
  transcribeFn?: (audio: { buffer: Buffer; name: string }) => Promise<{ segments: TranscriptSegment[] }>,
): Promise<{ segments: TranscriptSegment[]; durationSec: number }> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "clipmaker-"));
  const ext = (originalName.split(".").pop() ?? "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
  const inputPath = join(workDir, `input.${ext}`);
  try {
    await fs.copyFile(videoPath, inputPath); // 2026-10-12 OOM fix: disk-to-disk, never a RAM Buffer
    const durationSec = (await probeDurationSec(inputPath)) ?? 0;

    // Extract compact mono audio for transcription.
    const audioPath = join(workDir, "audio.mp3");
    await execFileAsync("ffmpeg", [
      "-v", "error",
      "-i", inputPath,
      "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
      "-y", audioPath,
    ], { timeout: 300_000 });
    const audioStat = await fs.stat(audioPath);

    // Split oversized audio into sequential chunks under the transcription limit.
    const chunkPaths: Array<{ path: string; offsetSec: number }> = [];
    if (audioStat.size <= WHISPER_MAX_BYTES) {
      chunkPaths.push({ path: audioPath, offsetSec: 0 });
    } else {
      const chunkCount = Math.ceil(audioStat.size / WHISPER_MAX_BYTES);
      const chunkDur = durationSec > 0 ? durationSec / chunkCount : 600;
      for (let i = 0; i < chunkCount; i++) {
        const p = join(workDir, `audio-${i}.mp3`);
        await execFileAsync("ffmpeg", [
          "-v", "error",
          "-ss", String(i * chunkDur),
          "-t", String(chunkDur + 1),
          "-i", audioPath,
          "-c", "copy",
          "-y", p,
        ], { timeout: 120_000 });
        chunkPaths.push({ path: p, offsetSec: i * chunkDur });
      }
    }

    const transcribe = transcribeFn ?? (async ({ buffer: b, name }) => {
      const out = await transcribeAudioTimed({
        buffer: b,
        filename: name,
        mimeType: "audio/mpeg",
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      });
      const segs = (out.segments ?? [])
        .map((s) => ({ start: s.start, end: s.end, text: (s.text ?? "").trim() }))
        .filter((s) => s.text.length > 0);
      return { segments: segs };
    });

    const segments: TranscriptSegment[] = [];
    for (const [i, chunk] of chunkPaths.entries()) {
      const buf = await fs.readFile(chunk.path);
      const { segments: segs } = await transcribe({ buffer: buf, name: `chunk-${i}.mp3` });
      for (const s of segs) {
        segments.push({ start: s.start + chunk.offsetSec, end: s.end + chunk.offsetSec, text: s.text });
      }
    }
    segments.sort((a, b) => a.start - b.start);
    return { segments, durationSec };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Render segments as a timestamped transcript for the highlight model. */
export function buildTimestampedTranscript(segments: TranscriptSegment[], maxChars = 12000): string {
  const lines = segments.map((s) => `[${formatTimestamp(s.start)}] ${s.text}`);
  let out = lines.join("\n");
  if (out.length > maxChars) {
    out = out.slice(0, maxChars) + "\n…(transcript truncated)";
  }
  return out;
}

/**
 * Ask GPT-6 for highlight moments. Pure parsing is exported for tests;
 * the model call itself is injected for testability.
 */
export function parseHighlights(
  raw: string,
  opts: { clipLength: number; maxClips: number; durationSec: number },
): ClipHighlight[] {
  let arr: unknown[] = [];
  try {
    const parsed = JSON.parse(raw) as { highlights?: unknown };
    if (Array.isArray(parsed.highlights)) arr = parsed.highlights;
  } catch {
    return [];
  }
  const out: ClipHighlight[] = [];
  for (const h of arr) {
    if (!h || typeof h !== "object") continue;
    const o = h as Record<string, unknown>;
    const startSec = typeof o["startSec"] === "number" ? o["startSec"] : NaN;
    let endSec = typeof o["endSec"] === "number" ? o["endSec"] : NaN;
    const title = typeof o["title"] === "string" ? o["title"].trim().slice(0, 120) : "";
    const reason = typeof o["reason"] === "string" ? o["reason"].trim().slice(0, 300) : "";
    const quote = typeof o["quote"] === "string" ? o["quote"].trim().slice(0, 200) : "";
    if (!Number.isFinite(startSec) || startSec < 0 || !title) continue;
    // Normalize the window to the requested clip length.
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      endSec = startSec + opts.clipLength;
    }
    const want = opts.clipLength;
    const got = endSec - startSec;
    if (Math.abs(got - want) > 12) {
      endSec = startSec + want;
    }
    if (opts.durationSec > 0 && endSec > opts.durationSec) {
      endSec = opts.durationSec;
      if (endSec - startSec < 5) continue;
    }
    // Dedupe against near-identical starts.
    if (out.some((e) => Math.abs(e.startSec - startSec) < 5)) continue;
    out.push({
      id: randomUUID(),
      startSec: Math.round(startSec * 10) / 10,
      endSec: Math.round(endSec * 10) / 10,
      title,
      reason,
      quote,
    });
    if (out.length >= opts.maxClips) break;
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

export async function detectHighlights(
  transcript: string,
  opts: { clipLength: number; maxClips: number; vibe: Vibe; durationSec: number },
  modelCall?: (messages: Array<{ role: string; content: string }>) => Promise<string>,
): Promise<ClipHighlight[]> {
  const call = modelCall ?? (async (messages) => {
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: messages as Array<{ role: "system" | "user"; content: string }>,
      response_format: { type: "json_object" },
      max_completion_tokens: 2000,
    });
    return completion.choices[0]?.message?.content ?? "{}";
  });
  const raw = await call([
    {
      role: "system",
      content:
        `You are an expert short-form video editor for streamers. ` +
        `Given a timestamped transcript of a stream VOD, find the best clip-worthy moments: ` +
        `${VIBE_DIRECTION[opts.vibe]}. ` +
        `Each highlight should be a self-contained moment about ${opts.clipLength} seconds long ` +
        `(set endSec ≈ startSec + ${opts.clipLength}). Prefer moments with a clear payoff inside ` +
        `the window — reaction, punchline, or result. Never invent moments that are not in the ` +
        `transcript; base startSec on the [mm:ss] markers. Return at most ${opts.maxClips} highlights, ` +
        `ranked best-first. ` +
        `Return ONLY JSON: {"highlights": [{"startSec": <number>, "endSec": <number>, ` +
        `"title": "<punchy clip title>", "reason": "<one line: why this slaps>", ` +
        `"quote": "<short memorable line from the moment>"}]}`,
    },
    { role: "user", content: `Find the best ${opts.vibe} moments in this stream transcript:\n\n${transcript}` },
  ]);
  return parseHighlights(raw, opts);
}

/* ── POST /api/streamer-clips/analyze ────────────────────────────────────
   Upload a VOD (or pass a Supabase storage videoUrl), get AI-found
   highlights. 3 credits. The source video is stored so the cut step can
   fetch it later; the stored ref is returned to the client. */
router.post(
  "/streamer-clips/analyze",
  requireAuth,
  publicApiLimiter,
  upload.single("video"),
  async (req: Request, res: Response) => {
    const parsed = analyzeBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid analyze request.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const { videoUrl, clipLength, maxClips, vibe } = parsed.data;

    let videoPath: string | null = null;
    let originalName = "vod.mp4";
    if (req.file) {
      videoPath = req.file.path;
      originalName = req.file.originalname || originalName;
    } else if (videoUrl) {
      // SSRF guard — only our own Supabase storage, same as /transcribe-url.
      const supabaseUrl = process.env["SUPABASE_URL"] ?? "";
      try {
        const parsedUrl = new URL(videoUrl);
        if (supabaseUrl) {
          const allowed = new URL(supabaseUrl).hostname;
          if (parsedUrl.hostname !== allowed) {
            res.status(400).json({ error: "videoUrl must be from your project storage." });
            return;
          }
        }
      } catch {
        res.status(400).json({ error: "Invalid videoUrl." });
        return;
      }
      try {
        videoPath = await downloadUrlToTempFile(videoUrl, "streamer-dl");
        const { size } = await fs.stat(videoPath);
        if (size > VOD_MAX_BYTES) {
          await fs.unlink(videoPath).catch(() => {});
          res.status(413).json({ error: "FILE_TOO_LARGE", message: "This video exceeds the 80 MB limit." });
          return;
        }
      } catch (err) {
        logger.error({ err }, "[streamer-clips] failed to fetch videoUrl");
        res.status(502).json({ error: "Could not download the video URL." });
        return;
      }
    } else {
      res.status(400).json({ error: "Upload a video file or provide videoUrl." });
      return;
    }

    // 2026-10-12 OOM fix: remove the temp/upload file when the response
    // closes — covers every exit this handler can take from here on.
    if (videoPath) {
      const p = videoPath;
      res.once("close", () => { void fs.unlink(p).catch(() => {}); });
    }

    /* CA-5: durable replay pre-check BEFORE funding — the intent is the
       video's bytes (streamed hash of the temp file on disk, whichever
       path brought it here) plus the analysis knobs. A hash failure
       answers 500 BEFORE any charge — never fall back to a null hash
       (two different videos must never collide). */
    let analyzeKey: string;
    try {
      const videoBytesHash = await hashTempFileBytes(videoPath);
      analyzeKey = buildChargeIdempotencyKey("streamer-clips-analyze", req.userId!, null, {
        videoBytesHash,
        clipLength,
        maxClips,
        vibe,
      });
    } catch {
      res.status(500).json({ error: "Could not read the video file." });
      return;
    }
    const analyzeStored = await findStoredGenerationResult("streamer-clips-analyze", analyzeKey, req.userId!);
    if (analyzeStored && Array.isArray(analyzeStored["highlights"])) {
      res.json({ ...analyzeStored, replayed: true, replayNote: REPLAY_NOTE_ANALYZE });
      return;
    }

    const balance = req.userCredits ?? 0;
    if (balance < ANALYZE_CREDIT_COST) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to analyze VODs.",
      });
      return;
    }
    let creditsRemaining = balance;
    try {
      creditsRemaining = await chargeCredits(req.userId!, ANALYZE_CREDIT_COST, {
        action: "Streamer Clips — AI highlight analysis",
      }, { idempotencyKey: analyzeKey });
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: "You're out of Visual Bucs — top up to analyze VODs.",
        });
        return;
      }
      if (err instanceof LedgerWriteError) {
        res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
        return;
      }
      throw err;
    }

    const refundAndFail = async (status: number, error: string, message?: string) => {
      /* CA-5: a landed refund also VOIDS the charge's idempotency key. */
      let refunded = true;
      try {
        await refundCredits(req.userId!, ANALYZE_CREDIT_COST, {
          action: "Streamer Clips — Refund (analysis failed)",
        });
      } catch {
        refunded = false;
        /* refund logged inside refundCredits */
      }
      if (refunded) {
        await voidChargeIdempotencyKey(analyzeKey).catch(() => false);
      }
      res.status(status).json({ error, ...(message ? { message } : {}) });
    };

    try {
      // Store the source VOD so the cut step can fetch it later.
      const ext = (originalName.split(".").pop() ?? "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
      const objectName = `streamer-clips/${req.userId}/${Date.now()}-${randomUUID()}.${ext}`;
      const videoRef = await uploadFileStreamToSupabaseStorage(SUPABASE_CLIPS_BUCKET, objectName, videoPath, "video/mp4");
      const signedUrl = await refreshSupabaseStorageUrl(videoRef);

      const { segments, durationSec } = await transcribeVideoFile(videoPath, originalName);
      if (segments.length === 0) {
        await refundAndFail(422, "NO_SPEECH", "No speech detected in this video — highlights need audio with talking.");
        return;
      }
      const transcript = buildTimestampedTranscript(segments);
      const highlights = await detectHighlights(transcript, { clipLength, maxClips, vibe, durationSec });
      if (highlights.length === 0) {
        await refundAndFail(502, "NO_HIGHLIGHTS", "The AI couldn't find clip-worthy moments in this VOD. Try a different vibe.");
        return;
      }

      const analyzeBody = {
        videoRef,
        videoUrl: signedUrl,
        durationSec: Math.round(durationSec),
        highlights,
        creditsUsed: ANALYZE_CREDIT_COST,
        creditsRemaining,
      };
      /* Persist BEFORE answering (fail-open inside the helper) — the
         stored body carries the SAME videoRef, so a replay rejoins the
         stored source instead of uploading it again. */
      await storeGenerationResult("streamer-clips-analyze", analyzeKey, req.userId!, { ...analyzeBody });
      res.json(analyzeBody);
    } catch (err) {
      if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
        logger.warn({ err }, "[streamer-clips] provider rate limit");
        await refundAndFail(503, "PROVIDER_BUSY", "The AI is catching its breath — try again in a moment.");
        return;
      }
      logger.error({ err }, "[streamer-clips] analysis failed");
      await refundAndFail(502, "ANALYZE_FAILED", "Highlight analysis failed — you were not charged.");
    }
  },
);

/* ── Clip cutting: server-owned background job ─────────────────────────── */

interface CutClipResult {
  title: string;
  startSec: number;
  endSec: number;
  outputUrl: string | null;
  outputRef: string | null;
}

interface CutJob {
  id: string;
  userId: string;
  status: "queued" | "processing" | "done" | "failed";
  clips: CutClipResult[];
  error: string | null;
  creditsCharged: number;
  createdAt: number;
  /** Virality: opt-in "Made with Bow Down Visuals" tag burned into the cut clips (paid export → opt-in). */
  attribution?: boolean;
  /* Step 6: the source credit stamped at cut time from the scan's
     server-side record (lib/source-credit.ts) — rides the durable
     job payload, the cut file's metadata, and the job-status read
     the clipper page builds its finished clips from. Null for cuts
     not from an external scan (own content, Auto-Highlights). */
  sourceCredit?: StampedSourceCredit | null;
  /* CA-5: the charge's idempotency key — the detached cut-failure refund
     VOIDS it so a failed cut's re-ask charges fresh. */
  chargeKey?: string;
  /* CA-5: the exact 202 body answered at creation (HTTP starts only).
     Stored durably ONLY when the cut completes (runCutJob) — a failed
     cut refunds + voids and must never leave a stored body behind. */
  chargeBody?: Record<string, unknown>;
  /** Durable jobs (0335): the exactly-once refund claim — claimed in
   *  the persisted row before any refund moves. */
  creditsRefunded?: boolean;
  /** Durable jobs (0335): the worker's video input — a durable
   *  storage ref, re-passed to the worker on a restart resume. */
  workerInput?: { videoRef: string };
}

const cutJobs = new Map<string, CutJob>();
attachJobMapTtl(cutJobs); // 2026-10-12 OOM fix: TTL eviction (lib/job-map-sweeper)

/* ── Durable job storage (migration 0335) ─────────────────────────
   The Map above is the working cache; generation_jobs is the
   record. Cut jobs persist at creation, mirror on settle, and a
   lookup that misses the Map rehydrates from the table — a job
   survives a server restart. The worker's input is a durable
   storage ref (videoRef), so a rehydrated in-flight job RESUMES
   the cut; if the ref is gone the resume throws and the job
   settles instead: failed + refunded exactly once (claim first).
   Fail-open throughout (lib/generation-jobs). */
const cutJobStore = new DurableJobStore<CutJob>(cutJobs, {
  rail: "streamer-clips-cut",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "done" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: (j) => j.creditsCharged,
  chargeKeyOf: (j) => j.chargeKey ?? null,
  refundAction: "Streamer Clips — Refund (cut failed)",
  settleError: "Clip cutting was interrupted by a server restart — your Visual Bucs were refunded.",
  resume: async (j) => {
    if (!j.workerInput) throw new Error("streamer-clips cut job has no persisted worker input");
    await runCutJob(j, j.workerInput.videoRef);
    return true; // the worker settled the job itself (store contract)
  },
});
export function getStreamerClipJob(id: string): CutJob | undefined {
  return cutJobs.get(id);
}

async function runCutJob(job: CutJob, videoRef: string): Promise<void> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "clipcut-"));
  try {
    job.status = "processing";
    // Virality: resolve the attribution font once for the burn (opt-in; paid export).
    const attributionFontfile = job.attribution ? await resolveAttributionFont() : null;
    const signedUrl = await refreshSupabaseStorageUrl(videoRef);
    const resp = await fetch(signedUrl, { signal: AbortSignal.timeout(300_000) });
    if (!resp.ok) throw new HouseJobError(`Could not download source video (${resp.status})`);
    const inputPath = join(workDir, "source.mp4");
    await fs.writeFile(inputPath, Buffer.from(await resp.arrayBuffer()));

    for (const [i, clip] of job.clips.entries()) {
      const outputPath = join(workDir, `clip-${i}.mp4`);
      await execFileAsync(
        "ffmpeg",
        buildClipCutArgs(inputPath, outputPath, clip.startSec, clip.endSec, {
          attribution: job.attribution,
          attributionFontfile,
          sourceCredit: job.sourceCredit ?? null,
          clipTitle: clip.title,
        }),
        { timeout: 600_000 },
      );
      const outBuffer = await fs.readFile(outputPath);
      const objectName = `streamer-clips/${job.userId}/${job.id}-${i}.mp4`;
      const ref = await uploadMediaToSupabaseStorage(objectName, outBuffer, "video/mp4");
      clip.outputRef = ref;
      clip.outputUrl = await refreshSupabaseStorageUrl(ref);
    }
    job.status = "done";
    /* CA-5: persist the creation body ONLY now that the cut actually
       landed — a replay from here on rejoins this job free. A failed cut
       stores nothing, so its refunded + voided key re-asks fresh. */
    if (job.chargeKey && job.chargeBody) {
      await storeGenerationResult("streamer-clips-cut", job.chargeKey, job.userId, { ...job.chargeBody });
    }
  } catch (err) {
    job.status = "failed";
    job.error = memberJobError(err, "Clip cutting failed");
    logger.error({ err, jobId: job.id }, "[streamer-clips] cut job failed");
    /* Durable (0335): claim the refund BEFORE it moves — a job whose
       refund already landed never refunds twice. */
    const claimed = await cutJobStore.claimRefund(job);
    if (claimed) {
      /* CA-5: a landed refund also VOIDS the charge's idempotency key. */
      let refunded = true;
      try {
        await refundCredits(job.userId, job.creditsCharged, {
          action: "Streamer Clips — Refund (cut failed)",
        });
      } catch {
        refunded = false;
        /* logged inside refundCredits */
      }
      if (refunded && job.chargeKey) {
        await voidChargeIdempotencyKey(job.chargeKey).catch(() => false);
      }
    }
  } finally {
    void cutJobStore.sync(job); // durable: the settled state is the post-restart record
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

interface StreamerCutJobStart {
  job: CutJob;
  creditsRemaining: number;
  creditsCharged: number;
}

/**
 * Start a cut job on the house rail: charge the per-clip price up
 * front (refunded by runCutJob on failure), register the job, and
 * run it detached. Shared by POST /streamer-clips/cut and by
 * Auto-Highlights (#172), whose approved proposals cut the stream's
 * own recording through this same rail — one price, one job model.
 * Throws OutOfCreditsError / LedgerWriteError from the charge.
 */
export async function startStreamerCutJob(
  userId: string,
  videoRef: string,
  clips: Array<{ startSec: number; endSec: number; title?: string }>,
  attribution?: boolean,
  /* Step 6: the server-stamped source credit for cuts from an
     Auto-Clipper scan (resolved by the caller from the scan record
     via lib/source-credit.ts — never from the request body). */
  sourceCredit?: StampedSourceCredit | null,
): Promise<StreamerCutJobStart> {
  const cost = CUT_CREDIT_COST * clips.length;
  /* CA-5: the cut's idempotency key derives from the exact job request
     (source ref + clip list + attribution), so a replayed cut start is
     suppressed by the durable ledger key inside chargeCredits itself —
     one charge, and the EXISTING job is returned instead of minting a
     second. Auto-Highlights (#172) starts cuts with distinct clips per
     proposal, so legitimate distinct starts never collide. Step 6: the
     stamped credit joins the key — the same windows cut from a
     different source are a different job with a different credit. */
  const cutKey = buildChargeIdempotencyKey("streamer-clips-cut", userId, null, {
    videoRef,
    clips,
    attribution: attribution ?? null,
    sourceCredit: sourceCredit ?? null,
  });
  const creditsRemaining = await chargeCredits(userId, cost, {
    action: `Streamer Clips — cut ${clips.length} clip${clips.length > 1 ? "s" : ""}`,
  }, { idempotencyKey: cutKey });
  const existing =
    [...cutJobs.values()].find(
      (j) => j.chargeKey === cutKey && j.status !== "failed",
    ) ??
    /* Durable (0335): after a restart the in-process scan misses —
       the persisted row answers by charge key instead. */
    (await cutJobStore.findByChargeKey(cutKey).then((j) =>
      j && j.status !== "failed" ? j : undefined,
    ));
  if (existing) {
    return { job: existing, creditsRemaining, creditsCharged: cost };
  }
  const job: CutJob = {
    id: randomUUID(),
    userId,
    status: "queued",
    clips: clips.map((c) => ({
      title: c.title || `Clip ${formatTimestamp(c.startSec)}`,
      startSec: c.startSec,
      endSec: c.endSec,
      outputUrl: null,
      outputRef: null,
    })),
    error: null,
    creditsCharged: cost,
    createdAt: Date.now(),
    attribution,
    sourceCredit: sourceCredit ?? null,
    chargeKey: cutKey,
    creditsRefunded: false,
    workerInput: { videoRef },
  };
  cutJobs.set(job.id, job);
  await cutJobStore.persist(job); // durable (0335): the row lands before the worker fires
  // Server-owned: runs detached from the request/tab lifecycle.
  void runCutJob(job, videoRef);
  return { job, creditsRemaining, creditsCharged: cost };
}

/**
 * POST /api/streamer-clips/cut
 *
 * Cut selected highlights into vertical 9:16 clips with server-side ffmpeg.
 * 2 credits per clip, charged up front; failed jobs are refunded.
 * Returns 202 + jobId — poll GET /api/streamer-clips/cut/:jobId.
 */
router.post("/streamer-clips/cut", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = cutBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid cut request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { videoRef, clips, attribution, scanId } = parsed.data;
  for (const c of clips) {
    const dur = c.endSec - c.startSec;
    if (!(dur >= 5 && dur <= 90) || !Number.isFinite(c.startSec)) {
      res.status(400).json({
        error: "Each clip must be 5–90 seconds long with a valid start time.",
      });
      return;
    }
  }

  /* Step 6: stamp the source credit from the scan's SERVER-SIDE
     record before anything is charged. The request carries only the
     scan id — a creator name in the body is never read. A scan id
     that doesn't resolve to this member's scan is a plain 400: the
     cut never silently loses a credit it was asked to carry, and
     never borrows another member's. Own-source scans (upload / Bow
     Down broadcast) resolve to null — no credit, by design. */
  let sourceCredit: StampedSourceCredit | null = null;
  if (scanId) {
    const resolved = await resolveScanSourceCredit(scanId, req.userId!);
    if (resolved === undefined) {
      res.status(400).json({ error: "That scan couldn't be found, so this cut can't carry its source credit." });
      return;
    }
    sourceCredit = resolved;
  }

  /* CA-5: durable replay pre-check BEFORE funding — the stored 202 body
     carries the SAME cut job id (startStreamerCutJob also dedupes by the
     same key for non-HTTP callers). */
  const cutKey = buildChargeIdempotencyKey("streamer-clips-cut", req.userId!, null, {
    videoRef,
    clips,
    attribution: attribution ?? null,
    sourceCredit: sourceCredit ?? null,
  });
  const cutStored = await findStoredGenerationResult("streamer-clips-cut", cutKey, req.userId!);
  if (cutStored && typeof cutStored["jobId"] === "string" && cutStored["jobId"] !== "") {
    res.status(202).json({ ...cutStored, replayed: true, replayNote: REPLAY_NOTE_CUT });
    return;
  }

  const cost = CUT_CREDIT_COST * clips.length;
  const balance = req.userCredits ?? 0;
  if (balance < cost) {
    res.status(402).json({
      error: "out_of_credits",
      message: `Cutting ${clips.length} clip${clips.length > 1 ? "s" : ""} costs ${cost} credits — top up to continue.`,
    });
    return;
  }
  let started: StreamerCutJobStart;
  try {
    started = await startStreamerCutJob(req.userId!, videoRef, clips, attribution, sourceCredit);
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to cut clips.",
      });
      return;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
      return;
    }
    throw err;
  }

  const cutBody = {
    jobId: started.job.id,
    status: started.job.status,
    clipCount: started.job.clips.length,
    creditsCharged: started.creditsCharged,
    creditsRemaining: started.creditsRemaining,
    /* Step 6: the credit stamped on the job, echoed so the caller
       renders the same credit the server recorded. */
    sourceCredit: started.job.sourceCredit ?? null,
  };
  /* Attach the creation body to a NEWLY minted job — runCutJob stores it
     durably when the cut lands, so a failed cut (refunded + voided)
     never leaves a stored body behind for its key. A dedupe-hit job
     already carries its own body from its original start. */
  const mintedHere = started.job.chargeBody === undefined;
  if (mintedHere) {
    started.job.chargeBody = cutBody;
  }
  res.status(202).json(cutBody);
});

/** GET /api/streamer-clips/cut/:jobId — poll cut job status. */
router.get("/streamer-clips/cut/:jobId", requireAuth, async (req: Request, res: Response) => {
  const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
  const job = await cutJobStore.find(jobId); // Map first, durable store on a miss (0335)
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json({
    jobId: job.id,
    status: job.status,
    clips: job.clips,
    /* Step 6: the job's stamped source credit (null = own content /
       no external source; external + creatorName null = "source
       unknown" on the surfaces). */
    sourceCredit: job.sourceCredit ?? null,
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
