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
  refundCreditsGuaranteed,
  OutOfCreditsError,
  LedgerWriteError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";
import { DurableJobStore } from "../../lib/durable-job-store";

/* CA-5 (EXPOSED-REPLAY): server-derived keys for the four repurposer charges. */
const REPLAY_NOTE_ANALYZE =
  "This is the repurpose pack you already made for this video — a different video makes a fresh pack.";
const REPLAY_NOTE_TEXT =
  "This is the text pack you already made for this content — change the source or tone for a fresh one.";
const REPLAY_NOTE_REROLL =
  "This is the same re-roll you already got for this request — shown again free, not a new roll.";
const REPLAY_NOTE_THUMB =
  "This is the thumbnail you already made for this prompt — tweak the prompt for a fresh one.";

/* Streaming sha256 of an uploaded file's bytes — the file-defined ask's
   fingerprint (thumbnail-generator precedent), without buffering the file. */
async function hashFileBytes(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";
import { r2Upload } from "../../lib/r2-client";
import {
  attributionOptIn,
  resolveAttributionFont,
  attributionDrawtext,
} from "../../lib/attribution";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { tmpUploadStorage, createAdminAwareUpload } from "../../lib/upload-storage";
import { uploadFileStreamToSupabaseStorage, SUPABASE_CLIPS_BUCKET } from "../../lib/objectStorage";
import { fetchPublicUrl } from "../../lib/safe-fetch";

const router = Router();
const execFileAsync = promisify(execFile);

/* ── Pricing ─────────────────────────────────────────────────────────────
   500 Visual Bucs for the full repurpose pack: Timed transcription +
   GPT-6 master analysis (3 clip moments, 5 caption+hashtag sets, 4
   platform descriptions, 3 thumbnail prompts) + server-side ffmpeg
   auto-cutting of 3 vertical clips + 3 AI thumbnail images. 100 Visual
   Bucs per individual re-roll (text block or thumbnail image). Both
   env-overridable. */
export const REPURPOSE_PACK_CREDITS =
  Number(process.env["REPURPOSE_PACK_CREDITS"]) || 500;
export const REPURPOSE_REROLL_CREDITS =
  Number(process.env["REPURPOSE_REROLL_CREDITS"]) || 100;

/** Cap uploads at 80 MB — same guard as the clip upload route. */
const VIDEO_MAX_BYTES = 80 * 1024 * 1024;
/** Whisper's hard per-request file limit. Larger audio is chunked. */
const WHISPER_MAX_BYTES = 24 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 240_000;

const IMAGE_MODEL = process.env["OPENAI_IMAGE_MODEL_25"] || "gpt-image-2.5-sunburst";
const REPURPOSE_BUCKET = "artist-references";
const CLIP_LENGTH_SEC = 30;

/* ── Types ─────────────────────────────────────────────────────────────── */

interface RepurposeMoment {
  id: string;
  startSec: number;
  endSec: number;
  title: string;
  reason: string;
  quote: string;
}

export interface CaptionSet {
  caption: string;
  hashtags: string[];
}

export interface PlatformDescriptions {
  tiktok: string;
  reels: string;
  shorts: string;
  x: string;
}

interface RepurposeAnalysis {
  videoTitle: string;
  summary: string;
  moments: RepurposeMoment[];
  captions: CaptionSet[];
  descriptions: PlatformDescriptions;
  thumbnailPrompts: string[];
}

const REROLL_KINDS = ["captions", "descriptions", "moments", "thumbnailPrompts"] as const;
type RerollKind = (typeof REROLL_KINDS)[number];

const analyzeBodySchema = z.object({
  videoUrl: z.string().url().max(2000).optional(),
  attribution: attributionOptIn(),
});

const rerollBodySchema = z.object({
  transcript: z.string().min(1).max(15000),
  kind: z.enum(REROLL_KINDS),
});

const rerollThumbnailSchema = z.object({
  prompt: z.string().min(1).max(1000),
});

const upload = createAdminAwareUpload({
  storage: tmpUploadStorage,
  limits: { fileSize: VIDEO_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Only video files are allowed"));
    }
  },
});

/* ── Pure helpers (exported for tests) ─────────────────────────────────── */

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
    "-movflags", "+faststart",
    "-y",
    outputPath,
  ];
}

/** Render segments as a timestamped transcript for the analysis model. */
export function buildTimestampedTranscript(
  segments: Array<{ start: number; end: number; text: string }>,
  maxChars = 12000,
): string {
  const lines = segments.map((s) => `[${formatTimestamp(s.start)}] ${s.text}`);
  let out = lines.join("\n");
  if (out.length > maxChars) {
    out = out.slice(0, maxChars) + "\n…(transcript truncated)";
  }
  return out;
}

function clampStr(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function parseMoments(raw: unknown, durationSec: number): RepurposeMoment[] {
  const arr = Array.isArray(raw) ? raw : [];
  const out: RepurposeMoment[] = [];
  for (const h of arr) {
    if (!h || typeof h !== "object") continue;
    const o = h as Record<string, unknown>;
    const startSec = typeof o["startSec"] === "number" ? o["startSec"] : NaN;
    let endSec = typeof o["endSec"] === "number" ? o["endSec"] : NaN;
    const title = clampStr(o["title"], 120);
    const reason = clampStr(o["reason"], 300);
    const quote = clampStr(o["quote"], 200);
    if (!Number.isFinite(startSec) || startSec < 0 || !title) continue;
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      endSec = startSec + CLIP_LENGTH_SEC;
    }
    if (Math.abs(endSec - startSec - CLIP_LENGTH_SEC) > 12) {
      endSec = startSec + CLIP_LENGTH_SEC;
    }
    if (durationSec > 0 && endSec > durationSec) {
      endSec = durationSec;
      if (endSec - startSec < 5) continue;
    }
    if (out.some((e) => Math.abs(e.startSec - startSec) < 5)) continue;
    out.push({
      id: randomUUID(),
      startSec: Math.round(startSec * 10) / 10,
      endSec: Math.round(endSec * 10) / 10,
      title,
      reason,
      quote,
    });
    if (out.length >= 3) break;
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

function parseCaptions(raw: unknown): CaptionSet[] {
  const arr = Array.isArray(raw) ? raw : [];
  const out: CaptionSet[] = [];
  for (const c of arr) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    const caption = clampStr(o["caption"], 500);
    const tags = Array.isArray(o["hashtags"])
      ? o["hashtags"]
          .filter((t): t is string => typeof t === "string")
          .map((t) => t.replace(/^#+/, "").trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 12)
      : [];
    if (!caption) continue;
    out.push({ caption, hashtags: tags });
    if (out.length >= 5) break;
  }
  return out;
}

function parseDescriptions(raw: unknown): PlatformDescriptions {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    tiktok: clampStr(o["tiktok"], 1500),
    reels: clampStr(o["reels"], 1500),
    shorts: clampStr(o["shorts"], 1500),
    x: clampStr(o["x"], 400),
  };
}

function parseThumbnailPrompts(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : [];
  return arr
    .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    .map((p) => p.trim().slice(0, 1000))
    .slice(0, 3);
}

/**
 * Parse the GPT-6 master analysis JSON into a RepurposeAnalysis.
 * Never throws on malformed model output — returns null so the caller
 * can refund instead of charging for garbage.
 */
export function parseAnalysis(raw: string, durationSec: number): RepurposeAnalysis | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const moments = parseMoments(j["moments"], durationSec);
  const captions = parseCaptions(j["captions"]);
  const thumbnailPrompts = parseThumbnailPrompts(j["thumbnailPrompts"]);
  if (moments.length === 0 || captions.length === 0 || thumbnailPrompts.length === 0) {
    return null;
  }
  return {
    videoTitle: clampStr(j["videoTitle"], 120) || "Untitled video",
    summary: clampStr(j["summary"], 600),
    moments,
    captions,
    descriptions: parseDescriptions(j["descriptions"]),
    thumbnailPrompts,
  };
}

/** Parse a single re-rolled text block. Never throws — null on garbage. */
export function parseReroll(raw: string, kind: RerollKind, durationSec: number): unknown {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (kind) {
    case "moments": {
      const m = parseMoments(j["moments"], durationSec);
      return m.length > 0 ? m : null;
    }
    case "captions": {
      const c = parseCaptions(j["captions"]);
      return c.length > 0 ? c : null;
    }
    case "descriptions":
      return parseDescriptions(j["descriptions"]);
    case "thumbnailPrompts": {
      const t = parseThumbnailPrompts(j["thumbnailPrompts"]);
      return t.length > 0 ? t : null;
    }
  }
}

/* ── GPT-6 prompts ─────────────────────────────────────────────────────── */

const MASTER_SYSTEM_PROMPT = `You are an expert short-form content strategist for creators. Given a timestamped transcript of a video ([mm:ss] markers), produce a complete repurposing pack: the 3 best clip-worthy moments, 5 ready-to-post caption+hashtag sets, platform-optimized descriptions for TikTok / Instagram Reels / YouTube Shorts / X, and 3 thumbnail image prompts.

Rules:
- Clip moments: self-contained ~${CLIP_LENGTH_SEC}s windows (set endSec ≈ startSec + ${CLIP_LENGTH_SEC}), each with a clear payoff inside the window. Base startSec on the [mm:ss] markers — never invent moments not in the transcript.
- Captions: 1-3 punchy lines each, written in the creator's voice, zero corporate speak. Hashtags WITHOUT the # symbol, no duplicates across the set.
- Descriptions: TikTok = punchy with inline hashtags + CTA; Reels = IG-flavored with hashtags; Shorts = title line + description with hashtags; X = under 280 characters, no hashtag stuffing.
- Thumbnail prompts: vivid, high-contrast, click-worthy image prompts for a 9:16 vertical thumbnail. No text in the image unless it's 1-3 bold words.

Return ONLY JSON:
{"videoTitle": "<suggested title, under 60 chars>",
 "summary": "<2-3 sentence summary of the video>",
 "moments": [{"startSec": <number>, "endSec": <number>, "title": "<punchy clip title>", "reason": "<why this slaps>", "quote": "<memorable line>"}],
 "captions": [{"caption": "<caption text>", "hashtags": ["tag1", "tag2"]}],
 "descriptions": {"tiktok": "...", "reels": "...", "shorts": "...", "x": "..."},
 "thumbnailPrompts": ["<prompt 1>", "<prompt 2>", "<prompt 3>"]}`;

const REROLL_PROMPTS: Record<RerollKind, string> = {
  moments: `Find 3 FRESH clip-worthy moments DIFFERENT from any previous picks. Same rules: self-contained ~${CLIP_LENGTH_SEC}s windows, payoff inside the window, startSec from [mm:ss] markers. Return ONLY JSON: {"moments": [{"startSec": <number>, "endSec": <number>, "title": "...", "reason": "...", "quote": "..."}]}`,
  captions: `Write 5 FRESH caption+hashtag sets DIFFERENT from any previous ones. 1-3 punchy lines each, creator's voice, zero corporate speak. Hashtags without # symbol. Return ONLY JSON: {"captions": [{"caption": "...", "hashtags": ["..."]}]}`,
  descriptions: `Write FRESH platform descriptions DIFFERENT from any previous ones. TikTok = punchy + inline hashtags + CTA; Reels = IG-flavored + hashtags; Shorts = title line + description + hashtags; X = under 280 chars. Return ONLY JSON: {"descriptions": {"tiktok": "...", "reels": "...", "shorts": "...", "x": "..."}}`,
  thumbnailPrompts: `Write 3 FRESH thumbnail image prompts DIFFERENT from any previous ones. Vivid, high-contrast, click-worthy, 9:16 vertical. No text unless 1-3 bold words. Return ONLY JSON: {"thumbnailPrompts": ["...", "...", "..."]}`,
};

async function callTextModel(
  messages: Array<{ role: string; content: string }>,
  maxTokens: number,
): Promise<string> {
  const completion = await getOpenAI().chat.completions.create({
    model: getTextModel(),
    messages: messages as Array<{ role: "system" | "user"; content: string }>,
    response_format: { type: "json_object" },
    max_completion_tokens: maxTokens,
  });
  return completion.choices[0]?.message?.content ?? "{}";
}

/* ── Transcription (ffmpeg + Whisper, chunked past 24MB) ───────────────── */

interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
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
  const workDir = await fs.mkdtemp(join(tmpdir(), "repurpose-"));
  const ext = (originalName.split(".").pop() ?? "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
  const inputPath = join(workDir, `input.${ext}`);
  try {
    await fs.copyFile(videoPath, inputPath); // 2026-10-12 OOM fix: disk-to-disk, never a RAM Buffer
    const durationSec = (await probeDurationSec(inputPath)) ?? 0;

    const audioPath = join(workDir, "audio.mp3");
    await execFileAsync("ffmpeg", [
      "-v", "error",
      "-i", inputPath,
      "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
      "-y", audioPath,
    ], { timeout: 300_000 });
    const audioStat = await fs.stat(audioPath);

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

/* ── Background jobs (server-owned, durable under 0335) ────────────────── */

interface JobClip {
  title: string;
  startSec: number;
  endSec: number;
  outputUrl: string | null;
  outputRef: string | null;
}

interface JobThumb {
  prompt: string;
  imageUrl: string | null;
  imageRef: string | null;
}

export interface RepurposeJob {
  id: string;
  userId: string;
  kind: "clips" | "thumbnails";
  status: "queued" | "processing" | "done" | "failed";
  clips: JobClip[];
  thumbnails: JobThumb[];
  error: string | null;
  createdAt: number;
  /** Virality: opt-in "Made with Bow Down Visuals" tag burned into the cut clips (paid export → opt-in). */
  attribution?: boolean;
  /** Durable jobs (0335): the exactly-once refund claim field the
   *  store contract carries. These jobs are INCLUDED in the pack
   *  charge (no per-job charge), so the store's amount is 0 and no
   *  refund ever moves from a job settle — the field exists so the
   *  persisted shape matches every other converted rail. */
  creditsRefunded?: boolean;
  /** Durable jobs (0335): the clip worker's input — the durable
   *  storage ref of the source video, re-passed to the worker on a
   *  restart resume. Thumbnail jobs need only their prompts, which
   *  already ride on the job. */
  workerInput?: { videoRef: string };
}

const repurposeJobs = new Map<string, RepurposeJob>();
attachJobMapTtl(repurposeJobs); // 2026-10-12 OOM fix: TTL eviction (lib/job-map-sweeper)

/* ── Durable job storage (migration 0335) ─────────────────────────
   The Map above is the working cache; generation_jobs is the
   record. Jobs persist at creation, mirror on settle, and a lookup
   that misses the Map rehydrates from the table — a job survives a
   server restart. A clips job resumes from its persisted storage
   ref; a thumbnails job resumes from its persisted prompts. A job
   whose inputs did not survive settles failed — with NO refund:
   these jobs carry no charge of their own (they are included in
   the analyze pack's 500, which the synchronous analyze flow
   already settled before the jobs were minted), so amountOf is 0
   and the store's settle only marks the job failed. Fail-open
   throughout (lib/generation-jobs). */
const repurposeJobStore = new DurableJobStore<RepurposeJob>(repurposeJobs, {
  rail: "repurpose",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "done" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: () => 0, // included in the pack — no per-job charge to refund
  chargeKeyOf: () => null,
  refundAction: "Content Repurposer — Refund (job failed)",
  settleError: "This job was interrupted by a server restart and couldn't be finished.",
  resume: async (j) => {
    if (j.kind === "clips") {
      if (!j.workerInput) return false; // source ref gone — the store settles instead
      await runClipJob(j, j.workerInput.videoRef);
      return true; // the worker settled the job itself (store contract)
    }
    await runThumbnailJob(j);
    return true;
  },
});

/** Test hook: simulate a restart — the new process's empty Map over
 *  the same durable table. */
export function __resetRepurposeJobs(): void {
  repurposeJobs.clear();
}

/** Test hook: register a job directly + persist its row (no worker
 *  fires — recovery is what a later lookup triggers). */
export function __putRepurposeJob(job: RepurposeJob): void {
  repurposeJobs.set(job.id, job);
  void repurposeJobStore.persist(job);
}

async function runClipJob(job: RepurposeJob, videoRef: string): Promise<void> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "repcut-"));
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
        }),
        { timeout: 600_000 },
      );
      const outBuffer = await fs.readFile(outputPath);
      const objectName = `repurpose/${job.userId}/${job.id}-clip-${i}.mp4`;
      const ref = await uploadMediaToSupabaseStorage(objectName, outBuffer, "video/mp4");
      clip.outputRef = ref;
      clip.outputUrl = await refreshSupabaseStorageUrl(ref);
    }
    job.status = "done";
  } catch (err) {
    job.status = "failed";
    job.error = memberJobError(err, "Clip cutting failed");
    logger.error({ err, jobId: job.id }, "[repurpose] clip job failed");
  } finally {
    void repurposeJobStore.sync(job); // durable: the settled state is the post-restart record
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runThumbnailJob(job: RepurposeJob): Promise<void> {
  try {
    job.status = "processing";
    for (const [i, thumb] of job.thumbnails.entries()) {
      const imageResp = await getOpenAI().images.generate({
        model: IMAGE_MODEL,
        prompt: thumb.prompt.slice(0, 4000),
        size: "1024x1536",
        quality: "high",
        n: 1,
      });
      const b64 = imageResp.data?.[0]?.b64_json;
      if (!b64) throw new Error("Image generation returned no image data");
      const filePath = `${job.userId}/repurpose/${job.id}-thumb-${i}.png`;
      const publicUrl = await r2Upload(filePath, Buffer.from(b64, "base64"), "image/png");
      thumb.imageRef = filePath;
      thumb.imageUrl = publicUrl;
    }
    job.status = "done";
  } catch (err) {
    job.status = "failed";
    job.error = memberJobError(err, "Thumbnail generation failed");
    logger.error({ err, jobId: job.id }, "[repurpose] thumbnail job failed");
  } finally {
    void repurposeJobStore.sync(job); // durable: the settled state is the post-restart record
  }
}

/* ── POST /api/repurpose/analyze — the full 500-Bucs pack ────────────────
   Upload a video (or pass a Supabase storage videoUrl). Charges 500
   Visual Bucs up front, then: transcribes with Whisper, runs the GPT-6
   master analysis (moments, captions, descriptions, thumbnail prompts),
   and kicks off two server-owned background jobs (clip cutting +
   thumbnail generation) that are INCLUDED in the 500. Refunds on
   no-speech, bad AI output, or any provider failure — the user never
   pays for a pack they didn't get. */
router.post(
  "/repurpose/analyze",
  requireAuth,
  publicApiLimiter,
  upload.single("video"),
  async (req: Request, res: Response) => {
    const parsed = analyzeBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid repurpose request.",
        details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      });
      return;
    }
    const { videoUrl, attribution } = parsed.data;

    /* CA-5: durable replay pre-check BEFORE any download, transcription or
       funding — an identical re-ask returns the pack already made, free.
       The ask is defined by the video itself: the uploaded bytes (hashed)
       or the source URL, plus the attribution choice baked into the clips. */
    let fileBytesHash: string | null = null;
    if (req.file) {
      try {
        fileBytesHash = await hashFileBytes(req.file.path);
      } catch {
        res.status(500).json({ error: "Could not read the uploaded video." });
        return;
      }
      const uploadedPath = req.file.path;
      res.once("close", () => { void fs.unlink(uploadedPath).catch(() => {}); });
    }
    const idempotencyKey = buildChargeIdempotencyKey("repurpose-analyze", req.userId!, null, {
      videoUrl: videoUrl ?? null,
      fileBytesHash,
      attribution: attribution ?? null,
    });
    const durablePack = await findStoredGenerationResult("repurpose-analyze", idempotencyKey, req.userId!);
    if (durablePack && typeof durablePack["clipJobId"] === "string") {
      res.json({ ...durablePack, replayed: true, replayNote: REPLAY_NOTE_ANALYZE });
      return;
    }

    let videoPath: string | null = null;
    let originalName = "video.mp4";
    if (req.file) {
      videoPath = req.file.path;
      originalName = req.file.originalname || originalName;
    } else if (videoUrl) {
      // SSRF guard — only our own storage (Supabase or R2).
      const supabaseUrl = process.env["SUPABASE_URL"] ?? "";
      const r2PublicUrl = process.env["R2_PUBLIC_URL"] ?? "";
      try {
        const parsedUrl = new URL(videoUrl);
        const allowedHostnames = new Set<string>();
        if (supabaseUrl) allowedHostnames.add(new URL(supabaseUrl).hostname);
        if (r2PublicUrl) allowedHostnames.add(new URL(r2PublicUrl).hostname);
        // R2 public dev URL host is stable; also allow it when configured via bucket name
        if (parsedUrl.hostname.endsWith(".r2.dev")) allowedHostnames.add(parsedUrl.hostname);
        if (allowedHostnames.size > 0 && !allowedHostnames.has(parsedUrl.hostname)) {
          res.status(400).json({ error: "videoUrl must be from your project storage." });
          return;
        }
      } catch {
        res.status(400).json({ error: "Invalid videoUrl." });
        return;
      }
      try {
        videoPath = await downloadUrlToTempFile(videoUrl, "repurpose-dl");
        const { size } = await fs.stat(videoPath);
        if (size > VIDEO_MAX_BYTES) {
          await fs.unlink(videoPath).catch(() => {});
          res.status(413).json({ error: "FILE_TOO_LARGE", message: "This video exceeds the 80 MB limit." });
          return;
        }
      } catch (err) {
        logger.error({ err }, "[repurpose] failed to fetch videoUrl");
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

    const balance = req.userCredits ?? 0;
    if (balance < REPURPOSE_PACK_CREDITS) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to repurpose videos.",
      });
      return;
    }
    let creditsRemaining = balance;
    try {
      creditsRemaining = await chargeCredits(req.userId!, REPURPOSE_PACK_CREDITS, {
        action: "Content Repurposer — full repurpose pack",
      }, { idempotencyKey });
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: "You're out of Visual Bucs — top up to repurpose videos.",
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
        await refundCredits(req.userId!, REPURPOSE_PACK_CREDITS, {
          action: "Content Repurposer — Refund (pack failed)",
        });
      } catch {
        refunded = false;
        /* refund logged inside refundCredits */
      }
      if (refunded) {
        await voidChargeIdempotencyKey(idempotencyKey).catch(() => false);
      }
      res.status(status).json({ error, ...(message ? { message } : {}) });
    };

    try {
      // Store the source video so the background jobs can fetch it later.
      const ext = (originalName.split(".").pop() ?? "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
      const objectName = `repurpose/${req.userId}/${Date.now()}-${randomUUID()}.${ext}`;
      const videoRef = await uploadFileStreamToSupabaseStorage(SUPABASE_CLIPS_BUCKET, objectName, videoPath, "video/mp4");

      const { segments, durationSec } = await transcribeVideoFile(videoPath, originalName);
      if (segments.length === 0) {
        await refundAndFail(422, "NO_SPEECH", "No speech detected in this video — repurposing needs audio with talking.");
        return;
      }
      const transcript = buildTimestampedTranscript(segments);

      const raw = await callTextModel(
        [
          { role: "system", content: MASTER_SYSTEM_PROMPT },
          { role: "user", content: `Repurpose this video (transcript below):\n\n${transcript}` },
        ],
        4000,
      );
      const analysis = parseAnalysis(raw, durationSec);
      if (!analysis) {
        await refundAndFail(502, "ANALYZE_FAILED", "The AI couldn't build a repurpose pack from this video — you were not charged.");
        return;
      }

      // Kick off the two background jobs included in the 5-credit pack.
      const clipJob: RepurposeJob = {
        id: randomUUID(),
        userId: req.userId!,
        kind: "clips",
        status: "queued",
        clips: analysis.moments.map((m) => ({
          title: m.title,
          startSec: m.startSec,
          endSec: m.endSec,
          outputUrl: null,
          outputRef: null,
        })),
        thumbnails: [],
        error: null,
        createdAt: Date.now(),
        attribution,
        /* Durable (0335): the source video's storage ref rides on the
           job so a restart resume re-runs the cut against it. */
        workerInput: { videoRef },
      };
      const thumbJob: RepurposeJob = {
        id: randomUUID(),
        userId: req.userId!,
        kind: "thumbnails",
        status: "queued",
        clips: [],
        thumbnails: analysis.thumbnailPrompts.map((p) => ({ prompt: p, imageUrl: null, imageRef: null })),
        error: null,
        createdAt: Date.now(),
      };
      repurposeJobs.set(clipJob.id, clipJob);
      repurposeJobs.set(thumbJob.id, thumbJob);
      // Durable (0335): both rows land before the workers fire.
      await repurposeJobStore.persist(clipJob);
      await repurposeJobStore.persist(thumbJob);
      // Server-owned: run detached from the request/tab lifecycle.
      void runClipJob(clipJob, videoRef);
      void runThumbnailJob(thumbJob);

      const body = {
        videoRef,
        durationSec: Math.round(durationSec),
        transcript,
        analysis: {
          videoTitle: analysis.videoTitle,
          summary: analysis.summary,
          moments: analysis.moments,
          captions: analysis.captions,
          descriptions: analysis.descriptions,
          thumbnailPrompts: analysis.thumbnailPrompts,
        },
        clipJobId: clipJob.id,
        thumbnailJobId: thumbJob.id,
        creditsUsed: REPURPOSE_PACK_CREDITS,
        creditsRemaining,
      };
      /* Persist BEFORE answering (fail-open inside the helper) — the stored
         body carries the SAME job ids, so a replay rejoins the same jobs
         instead of minting a second pair. */
      await storeGenerationResult("repurpose-analyze", idempotencyKey, req.userId!, { ...body });
      res.json(body);
    } catch (err) {
      if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
        logger.warn({ err }, "[repurpose] provider rate limit");
        await refundAndFail(503, "PROVIDER_BUSY", "The AI is catching its breath — try again in a moment.");
        return;
      }
      logger.error({ err }, "[repurpose] analysis failed");
      await refundAndFail(502, "ANALYZE_FAILED", "Repurposing failed — you were not charged.");
    }
  },
);

/* ── POST /api/repurpose — 200-credit text repurposer ───────────────────
   Takes a videoUrl (auto-transcribed with Whisper) OR a raw transcript and
   returns copy for 5 platforms in one shot: a 5-tweet X thread, a LinkedIn
   post, an Instagram caption, a 30s TikTok script, and a blog post outline.
   Refunds when transcription finds no speech or the model output is unusable. */

const REPURPOSE_TEXT_CREDITS =
  Number(process.env["REPURPOSE_TEXT_CREDITS"]) || 200;

const repurposeTextSchema = z
  .object({
    videoUrl: z.string().trim().min(1).max(2048).optional(),
    transcript: z.string().trim().min(20).max(30000).optional(),
    /** Optional tone hint, e.g. "witty", "professional" */
    tone: z.string().trim().max(60).optional().default(""),
  })
  .refine((v) => !!v.videoUrl || !!v.transcript, {
    message: "Provide either videoUrl or transcript.",
  });

const repurposeTextOutputSchema = z.object({
  twitterThread: z.array(z.string()).min(5).max(5),
  linkedinPost: z.string().min(1).max(5000),
  instagramCaption: z.string().min(1).max(2200),
  tiktokScript: z.string().min(1).max(3000),
  blogOutline: z.array(z.string()).min(5).max(12),
});

const REPURPOSE_TEXT_SYSTEM_PROMPT = `You are a social-media repurposing expert. Repurpose the given source content into native copy for 5 platforms. Keep the core message and key facts faithful to the source.

Rules:
- twitterThread: EXACTLY 5 tweets, each <= 280 chars, prefixed "1/ ", "2/ ", etc. Hook in tweet 1, payoff spread across 2-4, CTA in tweet 5.
- linkedinPost: professional post with a strong hook line, short paragraphs, and a question/CTA at the end.
- instagramCaption: casual caption with 2-4 emojis and 8-12 hashtags (WITHOUT the # symbol) at the end.
- tiktokScript: a 30-second TikTok/Reels script — spoken lines plus on-screen text cues in [brackets], with a hook in the first 3 seconds.
- blogOutline: 5-8 H2-style section headlines forming a complete post outline.

Return ONLY JSON:
{"twitterThread": ["...", "...", "...", "...", "..."],
 "linkedinPost": "...",
 "instagramCaption": "...",
 "tiktokScript": "...",
 "blogOutline": ["...", "...", "..."]}`;

router.post("/repurpose", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = repurposeTextSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid repurpose request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }

  /* CA-5: durable replay pre-check BEFORE funding — an identical re-ask
     returns the text pack already made, free. */
  const idempotencyKey = buildChargeIdempotencyKey("repurpose-text", req.userId!, null, {
    videoUrl: parsed.data.videoUrl ?? null,
    transcript: parsed.data.transcript ?? null,
    tone: parsed.data.tone,
  });
  const durableText = await findStoredGenerationResult("repurpose-text", idempotencyKey, req.userId!);
  if (durableText && Array.isArray(durableText["twitterThread"])) {
    res.json({ ...durableText, replayed: true, replayNote: REPLAY_NOTE_TEXT });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < REPURPOSE_TEXT_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to repurpose content.",
    });
    return;
  }
  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, REPURPOSE_TEXT_CREDITS, {
      action: "Content Repurposer — 5-platform text pack",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to repurpose content.",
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
      await refundCredits(req.userId!, REPURPOSE_TEXT_CREDITS, {
        action: "Content Repurposer — Refund (text pack failed)",
      });
    } catch { refunded = false; /* refund logged inside refundCredits */ }
    if (refunded) {
      await voidChargeIdempotencyKey(idempotencyKey).catch(() => false);
    }
    res.status(status).json({ error, ...(message ? { message } : {}) });
  };

  try {
    let transcriptText: string;
    if (parsed.data.transcript) {
      transcriptText = parsed.data.transcript;
    } else {
      const videoUrl = parsed.data.videoUrl!;
      let videoPath: string;
      try {
        videoPath = await downloadUrlToTempFile(videoUrl, "repurpose-text-dl");
        const { size } = await fs.stat(videoPath);
        if (size > VIDEO_MAX_BYTES) {
          await fs.unlink(videoPath).catch(() => {});
          await refundAndFail(413, "FILE_TOO_LARGE", "This video exceeds the 80 MB limit.");
          return;
        }
      } catch (err) {
        logger.error({ err }, "[repurpose] text pack — failed to fetch videoUrl");
        await refundAndFail(502, "VIDEO_FETCH_FAILED", "Could not download the video URL.");
        return;
      }
      res.once("close", () => { void fs.unlink(videoPath).catch(() => {}); });
      const { segments } = await transcribeVideoFile(videoPath, "video.mp4");
      if (segments.length === 0) {
        await refundAndFail(422, "NO_SPEECH", "No speech detected in this video — repurposing needs audio with talking.");
        return;
      }
      transcriptText = buildTimestampedTranscript(segments);
    }

    const tone = parsed.data.tone ? `\n\nWrite everything in a ${parsed.data.tone} tone.` : "";
    const raw = await callTextModel(
      [
        { role: "system", content: REPURPOSE_TEXT_SYSTEM_PROMPT },
        { role: "user", content: `Repurpose this content:${tone}\n\n${transcriptText}` },
      ],
      4000,
    );

    let out: Record<string, unknown>;
    try {
      out = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      await refundAndFail(502, "REPURPOSE_FAILED", "The AI couldn't repurpose this content — you were not charged.");
      return;
    }
    const validated = repurposeTextOutputSchema.safeParse(out);
    if (!validated.success) {
      await refundAndFail(502, "REPURPOSE_FAILED", "The AI couldn't repurpose this content — you were not charged.");
      return;
    }

    const body = {
      twitterThread: validated.data.twitterThread,
      linkedinPost: validated.data.linkedinPost,
      instagramCaption: validated.data.instagramCaption,
      tiktokScript: validated.data.tiktokScript,
      blogOutline: validated.data.blogOutline,
      creditsUsed: REPURPOSE_TEXT_CREDITS,
      creditsRemaining,
    };
    /* Persist BEFORE answering (fail-open inside the helper). */
    await storeGenerationResult("repurpose-text", idempotencyKey, req.userId!, { ...body });
    res.json(body);
  } catch (err) {
    if (err instanceof OpenAI.APIError && (err.status === 429 || err.code === "insufficient_quota")) {
      logger.warn({ err }, "[repurpose] text pack — provider rate limit");
      await refundAndFail(503, "PROVIDER_BUSY", "The AI is catching its breath — try again in a moment.");
      return;
    }
    logger.error({ err }, "[repurpose] text pack failed");
    await refundAndFail(502, "REPURPOSE_FAILED", "Repurposing failed — you were not charged.");
  }
});

/* ── GET /api/repurpose/jobs/:jobId — poll a clip or thumbnail job ─────── */
router.get("/repurpose/jobs/:jobId", requireAuth, async (req: Request, res: Response) => {
  const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
  const job = await repurposeJobStore.find(jobId); // Map first, durable store on a miss (0335)
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  res.json({
    jobId: job.id,
    kind: job.kind,
    status: job.status,
    clips: job.clips,
    thumbnails: job.thumbnails,
    error: job.error,
    createdAt: job.createdAt,
  });
});

/* ── POST /api/repurpose/reroll — 1 credit per fresh text block ───────────
   The client sends back the transcript from the analyze response (stateless
   — no server-side transcript storage). Refunds when the model returns
   unusable output. */
router.post("/repurpose/reroll", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = rerollBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid re-roll request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { transcript, kind } = parsed.data;
  const durationSec = Number(req.body?.durationSec) > 0 ? Number(req.body.durationSec) : 0;

  /* CA-5: durable replay pre-check BEFORE funding — a replayed request
     returns the roll already made instead of charging for a second one. */
  const idempotencyKey = buildChargeIdempotencyKey("repurpose-reroll", req.userId!, null, {
    transcript,
    kind,
    durationSec,
  });
  const durableRoll = await findStoredGenerationResult("repurpose-reroll", idempotencyKey, req.userId!);
  if (durableRoll && typeof durableRoll["kind"] === "string" && "result" in durableRoll) {
    res.json({ ...durableRoll, replayed: true, replayNote: REPLAY_NOTE_REROLL });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < REPURPOSE_REROLL_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to re-roll.",
    });
    return;
  }
  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, REPURPOSE_REROLL_CREDITS, {
      action: `Content Repurposer — re-roll ${kind}`,
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to re-roll.",
      });
      return;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
      return;
    }
    throw err;
  }

  try {
    const raw = await callTextModel(
      [
        { role: "system", content: REROLL_PROMPTS[kind] },
        { role: "user", content: `Transcript:\n\n${transcript}` },
      ],
      2500,
    );
    const out = parseReroll(raw, kind, durationSec);
    if (out === null) {
      /* CA-5: a landed refund also VOIDS the charge's idempotency key. */
      const refunded = await refundCreditsGuaranteed(req.userId!, REPURPOSE_REROLL_CREDITS, {
        action: "Content Repurposer — Refund (re-roll failed)",
      });
      if (refunded) {
        await voidChargeIdempotencyKey(idempotencyKey).catch(() => false);
      }
      res.status(502).json({ error: "REROLL_FAILED", message: "The re-roll came back empty — you were not charged." });
      return;
    }
    const body = { kind, result: out, creditsUsed: REPURPOSE_REROLL_CREDITS, creditsRemaining };
    /* Persist BEFORE answering (fail-open inside the helper). */
    await storeGenerationResult("repurpose-reroll", idempotencyKey, req.userId!, { ...body });
    res.json(body);
  } catch (err) {
    logger.error({ err }, "[repurpose] re-roll failed");
    /* CA-5: a landed refund also VOIDS the charge's idempotency key. */
    const refunded = await refundCreditsGuaranteed(req.userId!, REPURPOSE_REROLL_CREDITS, {
      action: "Content Repurposer — Refund (re-roll failed)",
    });
    if (refunded) {
      await voidChargeIdempotencyKey(idempotencyKey).catch(() => false);
    }
    res.status(502).json({ error: "REROLL_FAILED", message: "Re-roll failed — you were not charged." });
  }
});

/* ── POST /api/repurpose/reroll-thumbnail — 1 credit per fresh image ───── */
router.post("/repurpose/reroll-thumbnail", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = rerollThumbnailSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid thumbnail re-roll request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { prompt } = parsed.data;

  /* CA-5: durable replay pre-check BEFORE funding — an identical re-ask
     returns the thumbnail already made, free. */
  const idempotencyKey = buildChargeIdempotencyKey("repurpose-reroll-thumbnail", req.userId!, null, {
    prompt,
  });
  const durableThumb = await findStoredGenerationResult("repurpose-reroll-thumbnail", idempotencyKey, req.userId!);
  if (durableThumb && typeof durableThumb["imageUrl"] === "string") {
    res.json({ ...durableThumb, replayed: true, replayNote: REPLAY_NOTE_THUMB });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < REPURPOSE_REROLL_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to re-roll.",
    });
    return;
  }
  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, REPURPOSE_REROLL_CREDITS, {
      action: "Content Repurposer — re-roll thumbnail",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to re-roll.",
      });
      return;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
      return;
    }
    throw err;
  }

  try {
    const imageResp = await getOpenAI().images.generate({
      model: IMAGE_MODEL,
      prompt: prompt.slice(0, 4000),
      size: "1024x1536",
      quality: "high",
      n: 1,
    });
    const b64 = imageResp.data?.[0]?.b64_json;
    if (!b64) throw new Error("Image generation returned no image data");
    const filePath = `${req.userId}/repurpose/reroll-${randomUUID()}.png`;
    const publicUrl = await r2Upload(filePath, Buffer.from(b64, "base64"), "image/png");
    const body = {
      imageUrl: publicUrl,
      imageRef: filePath,
      creditsUsed: REPURPOSE_REROLL_CREDITS,
      creditsRemaining,
    };
    /* Persist BEFORE answering (fail-open inside the helper). */
    await storeGenerationResult("repurpose-reroll-thumbnail", idempotencyKey, req.userId!, { ...body });
    res.json(body);
  } catch (err) {
    logger.error({ err }, "[repurpose] thumbnail re-roll failed");
    /* CA-5: a landed refund also VOIDS the charge's idempotency key. */
    const refunded = await refundCreditsGuaranteed(req.userId!, REPURPOSE_REROLL_CREDITS, {
      action: "Content Repurposer — Refund (thumbnail re-roll failed)",
    });
    if (refunded) {
      await voidChargeIdempotencyKey(idempotencyKey).catch(() => false);
    }
    res.status(502).json({ error: "THUMBNAIL_FAILED", message: "Thumbnail re-roll failed — you were not charged." });
  }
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
