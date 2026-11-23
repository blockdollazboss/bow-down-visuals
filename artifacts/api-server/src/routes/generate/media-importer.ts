import { createHash } from "crypto";
import { execFile } from "child_process";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { Router } from "express";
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
import { logger } from "../../lib/logger";
import { HouseJobError, memberJobError } from "../../lib/job-error";
import { fetchPublicUrl, isPublicIp, UnsafeUrlError } from "../../lib/safe-fetch";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { DurableJobStore } from "../../lib/durable-job-store";

const router = Router();
const execFileAsync = promisify(execFile);

/* ─── Pricing ───────────────────────────────────────────────────────────
   2 credits per import — covers server bandwidth, yt-dlp/ffmpeg CPU time,
   and Supabase storage. Env-overridable without a deploy. */
export const MEDIA_IMPORT_CREDIT_COST = Number(process.env["MEDIA_IMPORT_CREDIT_COST"]) || 200;

/** Hard cap on the downloaded file — protects disk and the Supabase upload. */
export const MAX_IMPORT_BYTES = 500 * 1024 * 1024; // 500 MB

/** Per-stage timeouts so a hung download can't wedge a worker forever. */
const YTDLP_TIMEOUT_MS = 8 * 60_000;   // 8 min for the download itself
const FFMPEG_TIMEOUT_MS = 5 * 60_000;  // 5 min for audio extraction

/* ─── Auto-Clipper job caps ─────────────────────────────────────────────
   Hours-long stream VODs don't fit the song-sized caps above. Jobs
   flagged for the Auto-Clipper (job.clipper) get these raised caps —
   and ONLY those jobs; every existing caller keeps the defaults. */
export const CLIPPER_MAX_IMPORT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
export const CLIPPER_YTDLP_TIMEOUT_MS = 30 * 60_000;            // 30 min

interface ImportCaps {
  maxBytes: number;
  timeoutMs: number;
  /** Human label for the size cap, used in over-limit error copy. */
  maxLabel: string;
}

const STANDARD_CAPS: ImportCaps = {
  maxBytes: MAX_IMPORT_BYTES,
  timeoutMs: YTDLP_TIMEOUT_MS,
  maxLabel: "500 MB",
};

const CLIPPER_CAPS: ImportCaps = {
  maxBytes: CLIPPER_MAX_IMPORT_BYTES,
  timeoutMs: CLIPPER_YTDLP_TIMEOUT_MS,
  maxLabel: "2 GB",
};

/** The caps a job runs under — raised only for clipper-flagged jobs. */
export function capsForImportJob(job: { clipper?: boolean }): ImportCaps {
  return job.clipper ? CLIPPER_CAPS : STANDARD_CAPS;
}

/* ─── URL validation ────────────────────────────────────────────────────
   Two accepted classes:
   1. Platform URLs (YouTube, SoundCloud, TikTok, Instagram, X, Vimeo,
      Twitch) → downloaded with yt-dlp.
   2. Direct media links (.mp3/.mp4/.wav/.m4a/.webm/.mov/.ogg/.flac)
      → fetched directly with a content-type sanity check.

   Everything else is rejected.

   Scope (owner ruling, Nov 14, 2026): public sources are in scope for
   the Auto-Clipper — including other creators' public streams and
   videos, not just the member's own uploads. Attribution is carried by
   design: every import captures the source creator's name, the
   canonical source URL, and the duration (see the yt-dlp --print
   fields below), and clips keep that credit end-to-end. A creator who
   objects has the DMCA rail (POST /api/dmca/report, worked in the
   admin moderation bench) as the objection path. Public links only —
   nothing here signs in anywhere to fetch a source. */

const PLATFORM_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be",
  "music.youtube.com",
  "soundcloud.com", "www.soundcloud.com", "on.soundcloud.com",
  "tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com",
  "instagram.com", "www.instagram.com",
  "twitter.com", "www.twitter.com", "x.com", "www.x.com",
  "vimeo.com", "www.vimeo.com", "player.vimeo.com",
  "twitch.tv", "www.twitch.tv",
]);

const DIRECT_MEDIA_EXTENSIONS = new Set([
  "mp3", "mp4", "m4a", "wav", "webm", "mov", "ogg", "oga", "flac", "aac", "opus",
]);

type ImportSource = "platform" | "direct";

interface ValidatedUrl {
  source: ImportSource;
  /** Canonical URL string safe to pass to the downloader. */
  url: string;
  /** Lowercase host, for logging. */
  host: string;
}

/**
 * Validate an import URL. Returns the classified URL, or null with a
 * human-readable reason when the URL isn't acceptable.
 */
export function validateImportUrl(raw: string): { ok: true; value: ValidatedUrl } | { ok: false; reason: string } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { ok: false, reason: "Paste a link to import." };
  if (trimmed.length > 2048) return { ok: false, reason: "That link is too long to be a media URL." };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "That doesn't look like a valid URL — include the https:// part." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "Only http(s) links can be imported." };
  }
  // Block localhost / private-network targets — no SSRF through the
  // importer. W8-D02: IP literals are judged by the house guard's
  // isPublicIp (the full private / loopback / link-local / reserved
  // classification — the old hand-rolled list missed 169.254.169.254,
  // the cloud metadata address). WHATWG URL parsing canonicalizes
  // decimal/hex IPv4 literals into dotted form in `hostname`, so
  // non-canonical spellings land in the same check. Hostnames are
  // judged at fetch time: fetchDirectMedia goes through fetchPublicUrl,
  // which resolves the name and refuses any non-public answer, and
  // re-validates every redirect hop.
  const host = parsed.hostname.toLowerCase();
  const bareHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const isIpLiteral = /^[0-9.]+$/.test(bareHost) || bareHost.includes(":");
  if (
    host === "localhost" || host.endsWith(".localhost") ||
    (isIpLiteral && !isPublicIp(bareHost))
  ) {
    return { ok: false, reason: "That address can't be imported." };
  }

  if (PLATFORM_HOSTS.has(host)) {
    return { ok: true, value: { source: "platform", url: parsed.toString(), host } };
  }

  const ext = (parsed.pathname.split(".").pop() ?? "").toLowerCase().split("?")[0];
  if (DIRECT_MEDIA_EXTENSIONS.has(ext)) {
    return { ok: true, value: { source: "direct", url: parsed.toString(), host } };
  }

  return {
    ok: false,
    reason:
      "This link isn't from a supported source. Import from YouTube, SoundCloud, TikTok, Instagram, X, Vimeo, Twitch, " +
      "or paste a direct link to an audio/video file (MP3, MP4, WAV, …).",
  };
}

export type ImportFormat = "video" | "audio";

export function resolveImportFormat(raw: unknown): ImportFormat | null {
  if (raw === "video" || raw === "audio") return raw;
  return null;
}

/* ─── yt-dlp ────────────────────────────────────────────────────────────
   Prefer the standalone binary; fall back to `python3 -m yt_dlp` (the
   Docker image pip-installs yt-dlp into the system python). */

async function findYtDlp(): Promise<{ cmd: string; args: string[] } | null> {
  for (const candidate of [
    { cmd: "yt-dlp", args: [] as string[] },
    { cmd: "python3", args: ["-m", "yt_dlp"] },
  ]) {
    try {
      await execFileAsync(candidate.cmd, [...candidate.args, "--version"], { timeout: 15_000 });
      return candidate;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

export interface YtDlpArgsOptions {
  /**
   * Audio-first fetch (Auto-Clipper scan jobs): select the audio-only
   * format — no video stream is downloaded. The worker normalizes the
   * result to MP3 like any other audio import.
   */
  mode?: "audio";
  /** Byte cap for --max-filesize. Defaults to MAX_IMPORT_BYTES. */
  maxBytes?: number;
}

/**
 * Build the yt-dlp argument list for a platform import.
 * - video: best MP4 (or best available) with metadata + thumbnail embedded.
 * - audio: best audio, converted to MP3.
 * - mode "audio" (clipper scans): the audio-only format, unconverted —
 *   the scan needs ears, not eyes.
 * Never writes playlists, never exceeds the byte cap, no login cookies.
 *
 * Metadata prints, in order (parsed by parseYtDlpPrintMeta): title,
 * uploader/channel, canonical webpage URL, duration in seconds, then
 * the "NA" sentinel the parser tolerates missing fields against.
 */
export function buildYtDlpArgs(
  validatedUrl: string,
  format: ImportFormat,
  outputTemplate: string,
  opts: YtDlpArgsOptions = {},
): string[] {
  const args = [
    "--no-playlist",
    "--no-warnings",
    "--no-progress",
    "--max-filesize", `${opts.maxBytes ?? MAX_IMPORT_BYTES}`,
    "--socket-timeout", "30",
    "--retries", "3",
    "--print", "%(title)s",
    "--print", "%(uploader)s",
    "--print", "%(webpage_url)s",
    "--print", "%(duration)s",
    "--print", "NA",
    "-o", outputTemplate,
  ];
  if (opts.mode === "audio") {
    args.push("-f", "bestaudio/best");
  } else if (format === "audio") {
    args.push(
      "-f", "bestaudio/best",
      "--extract-audio",
      "--audio-format", "mp3",
      "--audio-quality", "0",
    );
  } else {
    // Prefer MP4 for browser playback; fall back to whatever is best.
    args.push("-f", "best[ext=mp4]/best", "--merge-output-format", "mp4");
  }
  args.push(validatedUrl);
  return args;
}

/** Source metadata captured from yt-dlp's --print fields at import. */
export interface YtDlpPrintMeta {
  title: string | null;
  /** Uploader / channel name — the attribution credit. */
  creatorName: string | null;
  /** Canonical source URL as the platform itself reports it. */
  canonicalUrl: string | null;
  /** Source duration in seconds, when the platform reports one. */
  durationSec: number | null;
}

/**
 * Parse the --print block buildYtDlpArgs requests. Fields yt-dlp can't
 * fill print as "NA" and map to null — never guessed.
 */
export function parseYtDlpPrintMeta(stdout: string): YtDlpPrintMeta {
  const lines = (stdout ?? "").split("\n").map((s) => s.trim());
  const field = (i: number): string | null => {
    const v = lines[i];
    return v && v !== "NA" ? v : null;
  };
  const rawDuration = field(3);
  const durationNum = rawDuration === null ? NaN : Number(rawDuration);
  return {
    title: field(0),
    creatorName: field(1),
    canonicalUrl: field(2),
    durationSec: Number.isFinite(durationNum) && durationNum >= 0 ? Math.round(durationNum) : null,
  };
}

/** Sanitize a filename for the Supabase object name. */
export function sanitizeFileName(name: string): string {
  return name
    .replace(/[^\w\-. ]+/g, "")
    .replace(/^[.\s]+/, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 120) || "import";
}

type MediaImportJobStatus = "queued" | "processing" | "done" | "failed";

export interface MediaImportJob {
  id: string;
  userId: string;
  status: MediaImportJobStatus;
  source: ImportSource;
  sourceUrl: string;
  sourceHost: string;
  format: ImportFormat;
  title: string | null;
  /** Source creator (uploader/channel) captured from yt-dlp metadata —
   *  the Auto-Clipper's attribution credit. Null when not captured. */
  creatorName?: string | null;
  /** Canonical source URL as reported by the platform, when captured. */
  canonicalSourceUrl?: string | null;
  /** Source duration in seconds, when captured. */
  durationSec?: number | null;
  /** Auto-Clipper scan job: raised size/timeout caps apply. */
  clipper?: boolean;
  /** Auto-Clipper scan job: audio-first fetch (audio-only format). */
  mode?: "audio";
  mediaType: "video" | "audio" | null;
  outputUrl: string | null;
  outputRef: string | null;
  fileSize: number | null;
  error: string | null;
  creditsCharged: number;
  createdAt: number;
  /** CA-4: the charge's idempotency key — the runner voids it when it
   *  refunds a failed job, so a refunded retry charges fresh. */
  chargeKey: string;
  /** Durable jobs (0335): the exactly-once refund claim — claimed in
   *  the persisted row before any refund moves. */
  creditsRefunded?: boolean;
}

const jobs = new Map<string, MediaImportJob>();
attachJobMapTtl(jobs); // 2026-10-12 OOM fix: TTL eviction (lib/job-map-sweeper)

/* ── Durable job storage (migration 0335) ─────────────────────────
   The Map above is the working cache; generation_jobs is the
   record. Jobs persist at creation, mirror on settle, and a lookup
   that misses the Map rehydrates from the table — a job survives
   a server restart. This worker needs only the job record (the
   source URL rides on it), so a rehydrated in-flight job simply
   resumes. Fail-open throughout (lib/generation-jobs). */
const jobStore = new DurableJobStore<MediaImportJob>(jobs, {
  rail: "media-importer",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "done" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: (j) => j.creditsCharged,
  chargeKeyOf: (j) => j.chargeKey,
  refundAction: "Media Import — Refund (job failed)",
  settleError: "Media import was interrupted by a server restart — your Visual Bucs were refunded.",
  resume: async (job) => {
    void runMediaImportJob(job);
    return true;
  },
});

export function getMediaImportJob(id: string): MediaImportJob | undefined {
  return jobs.get(id);
}

/**
 * The source record downstream consumers (the Auto-Clipper's scan,
 * attribution carriage) read off a finished import: the title, the
 * source creator's name, the canonical source URL (the platform's own
 * URL when captured, else the validated URL the member pasted), and
 * the duration. Uncaptured fields are null — never guessed.
 */
export function importJobSourceMeta(job: MediaImportJob): {
  title: string | null;
  creatorName: string | null;
  sourceUrl: string;
  durationSec: number | null;
} {
  return {
    title: job.title,
    creatorName: job.creatorName ?? null,
    sourceUrl: job.canonicalSourceUrl ?? job.sourceUrl,
    durationSec: job.durationSec ?? null,
  };
}

/** Test hook: clear the in-memory job store. */
export function __clearMediaImportJobs(): void {
  jobs.clear();
}

/* ─── Direct media fetch ──────────────────────────────────────────────── */

async function fetchDirectMedia(url: string, workDir: string, jobId: string, caps: ImportCaps = STANDARD_CAPS): Promise<{ path: string; size: number; contentType: string | null }> {
  // W8-D02: through the house SSRF guard — the host is DNS-resolved and
  // every answer must be public, and each redirect hop is re-validated
  // before it is fetched (the old redirect:"follow" let an allowed
  // public URL bounce the fetch onto an internal address).
  let res: Response;
  try {
    res = await fetchPublicUrl(url, {
      headers: { "User-Agent": "BowDownVisuals-MediaImporter/1.0" },
      signal: AbortSignal.timeout(caps.timeoutMs),
    });
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      throw new HouseJobError("That address can't be imported.");
    }
    throw err;
  }
  if (!res.ok || !res.body) {
    throw new HouseJobError(`Couldn't download that file (HTTP ${res.status}). Check the link and try again.`);
  }
  const contentType = res.headers.get("content-type");
  const lengthHeader = res.headers.get("content-length");
  if (lengthHeader && Number(lengthHeader) > caps.maxBytes) {
    throw new HouseJobError(`That file is over the ${caps.maxLabel} import limit.`);
  }
  const ext = (new URL(url).pathname.split(".").pop() ?? "bin").toLowerCase().split("?")[0] || "bin";
  const outPath = join(workDir, `direct-${jobId}.${ext.replace(/[^a-z0-9]/g, "") || "bin"}`);

  // Stream to disk with a running byte cap — never buffer unboundedly.
  const { createWriteStream } = await import("fs");
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(outPath);
    const reader = res.body!.getReader();
    const pump = (): void => {
      reader.read().then(({ done, value }) => {
        if (done) { stream.end(); resolve(); return; }
        bytes += value.byteLength;
        if (bytes > caps.maxBytes) {
          stream.destroy();
          reject(new Error(`That file is over the ${caps.maxLabel} import limit.`));
          return;
        }
        stream.write(Buffer.from(value), (err) => {
          if (err) { reject(err); return; }
          pump();
        });
      }).catch(reject);
    };
    pump();
    stream.on("error", reject);
  });

  return { path: outPath, size: bytes, contentType };
}

/* ─── Background worker ───────────────────────────────────────────────── */

async function transcodeToMp3(inputPath: string, outputPath: string): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-y", "-i", inputPath,
    "-vn", "-c:a", "libmp3lame", "-b:a", "192k",
    outputPath,
  ], { timeout: FFMPEG_TIMEOUT_MS });
}

/** Exported for tests. */
export async function runMediaImportJob(job: MediaImportJob): Promise<void> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "media-import-"));
  const caps = capsForImportJob(job);
  try {
    job.status = "processing";

    let localPath: string;
    let fileSize: number;

    if (job.source === "platform") {
      const ytdlp = await findYtDlp();
      if (!ytdlp) {
        throw new HouseJobError("The media downloader isn't available on this server right now — try again later.");
      }
      const outTemplate = join(workDir, `dl-${job.id}.%(ext)s`);
      const args = buildYtDlpArgs(job.sourceUrl, job.format, outTemplate, {
        mode: job.mode,
        maxBytes: caps.maxBytes,
      });
      let stdout = "";
      try {
        const result = await execFileAsync(ytdlp.cmd, [...ytdlp.args, ...args], {
          timeout: caps.timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
        });
        stdout = result.stdout ?? "";
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/max-filesize|File is too big/i.test(msg)) {
          throw new HouseJobError(`That media is over the ${caps.maxLabel} import limit.`);
        }
        if (/private|login|sign in|age/i.test(msg)) {
          throw new HouseJobError("That link needs a login or is age/private — import only content you can access publicly.");
        }
        if (/unsupported url|no video/i.test(msg)) {
          throw new HouseJobError("Couldn't find playable media at that link. Check the URL and try again.");
        }
        throw new HouseJobError("The download failed — the link may be private, removed, or region-locked.");
      }
      // yt-dlp --print emits the source metadata first: title, then the
      // uploader/channel, canonical URL, and duration the Auto-Clipper's
      // attribution and source card are made of.
      const meta = parseYtDlpPrintMeta(stdout);
      if (meta.title) job.title = meta.title.slice(0, 200);
      if (meta.creatorName) job.creatorName = meta.creatorName.slice(0, 200);
      if (meta.canonicalUrl && meta.canonicalUrl.length <= 2048) job.canonicalSourceUrl = meta.canonicalUrl;
      if (meta.durationSec !== null) job.durationSec = meta.durationSec;

      const files = (await fs.readdir(workDir)).filter((f) => f.startsWith(`dl-${job.id}.`));
      if (files.length === 0) {
        throw new HouseJobError("The download finished but produced no file — try a different link.");
      }
      localPath = join(workDir, files[0]!);
      const stat = await fs.stat(localPath);
      fileSize = stat.size;
      if (job.mode === "audio" && !/\.mp3$/i.test(localPath)) {
        // Audio-first fetch keeps the native audio container — normalize
        // to MP3 so the scan hears the same file every other rail uses.
        const mp3Path = join(workDir, `audio-${job.id}.mp3`);
        await transcodeToMp3(localPath, mp3Path);
        localPath = mp3Path;
        fileSize = (await fs.stat(localPath)).size;
      }
    } else {
      const fetched = await fetchDirectMedia(job.sourceUrl, workDir, job.id, caps);
      localPath = fetched.path;
      fileSize = fetched.size;
      if ((job.format === "audio" || job.mode === "audio") && !/\.(mp3|m4a|aac|opus)$/i.test(localPath)) {
        // Normalize direct audio downloads to MP3 for the song library.
        const mp3Path = join(workDir, `audio-${job.id}.mp3`);
        await transcodeToMp3(localPath, mp3Path);
        localPath = mp3Path;
        fileSize = (await fs.stat(localPath)).size;
      }
    }

    if (fileSize <= 0) throw new HouseJobError("The downloaded file was empty — try a different link.");

    const mediaType: "video" | "audio" = job.format === "audio" || job.mode === "audio" ? "audio" : "video";
    job.mediaType = mediaType;
    const outExt = mediaType === "audio" ? "mp3" : "mp4";
    const mime = mediaType === "audio" ? "audio/mpeg" : "video/mp4";
    const title = job.title ?? "import";
    const objectName = `media-imports/${job.userId}/${Date.now()}-${job.id}-${sanitizeFileName(title)}.${outExt}`;
    const buffer = await fs.readFile(localPath);
    const ref = await uploadMediaToSupabaseStorage(objectName, buffer, mime);
    const url = await refreshSupabaseStorageUrl(ref);

    job.status = "done";
    job.outputUrl = url;
    job.outputRef = ref;
    job.fileSize = fileSize;
  } catch (err) {
    job.status = "failed";
    job.error = memberJobError(err, "Import failed");
    logger.warn({ err, jobId: job.id }, "[media-importer] job failed");
    /* Durable (0335): claim the refund BEFORE it moves — a job whose
       refund already landed never refunds twice. */
    const claimed = await jobStore.claimRefund(job);
    if (claimed) {
      let refunded = true;
      try {
        await refundCredits(job.userId, job.creditsCharged, {
          action: "Media Import — Refund (job failed)",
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
  }
}

/* ─── Routes ──────────────────────────────────────────────────────────── */

const importSchema = z.object({
  url: z.string().min(1, "Paste a link to import.").max(2048),
  format: z.enum(["video", "audio"]),
  // The user must actively confirm they have the rights to this content.
  rightsConfirmed: z.boolean().refine((v) => v === true, {
    message: "Please confirm you own this content or have the rights to import it.",
  }),
  /* Auto-Clipper scan jobs only: raised size/timeout caps, and the
     audio-first fetch mode (the scan needs the audio track first).
     Absent for every existing caller — defaults are unchanged. */
  clipper: z.boolean().optional(),
  mode: z.enum(["audio"]).optional(),
});

/**
 * POST /api/media-import { url, format, rightsConfirmed }
 *
 * Imports media from a supported platform link (yt-dlp) or a direct
 * media file link into the user's library.
 *
 * Flow: validate URL → charge 2 credits → server-owned background job →
 * poll GET /api/media-import/:jobId → preview/download the imported file.
 * Failed jobs are refunded automatically.
 *
 * Scope framing (owner ruling, Nov 14, 2026): public sources are in
 * scope — a member's own uploads and backups, royalty-free material,
 * and other creators' public streams and videos for the Auto-Clipper.
 * Attribution is carried by design (creator name + canonical source
 * URL are captured on every job), and the DMCA rail is the objection
 * path for any creator who objects.
 */
router.post("/media-import", requireAuth, async (req, res) => {
  const parsed = importSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "INVALID_REQUEST",
      message: parsed.error.issues[0]?.message ?? "Invalid import request.",
    });
    return;
  }
  const { url, format } = parsed.data;
  const clipper = parsed.data.clipper === true;
  const mode = parsed.data.mode;

  const validated = validateImportUrl(url);
  if (!validated.ok) {
    res.status(400).json({ error: "UNSUPPORTED_URL", message: validated.reason });
    return;
  }

  /* Idempotency (CA-4, Pattern B): the job's identity DERIVES from
     the server-derived charge key (avatar-presenter precedent) — the
     ask is the validated import URL + format. A duplicate (concurrent
     or sequential) computes the same jobId, finds the existing job,
     and answers from it with replayed: true and NO new charge; a
     FAILED job whose charge was refunded+voided falls through. */
  const idempotencyKey = buildChargeIdempotencyKey(
    "media-importer", req.userId!,
    (req.body as Record<string, unknown> | undefined)?.["idempotencyKey"],
    {
      url: validated.value.url, format, source: validated.value.source, host: validated.value.host,
      /* Clipper flags join the ask only when set, so existing callers'
         derived job ids are unchanged. */
      ...(clipper ? { clipper: true } : {}),
      ...(mode ? { mode } : {}),
    },
  );
  const jobId = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 32);
  const existingJob = await jobStore.find(jobId); // Map first, durable store on a miss (0335)
  if (existingJob && existingJob.userId === req.userId! && existingJob.status !== "failed") {
    res.status(202).json({
      jobId: existingJob.id,
      status: existingJob.status,
      creditsUsed: MEDIA_IMPORT_CREDIT_COST,
      creditsRemaining: req.userCredits ?? 0,
      message: "Import already running for this exact request.",
      replayed: true,
    });
    return;
  }

  const balance = req.userCredits ?? 0;
  if (balance < MEDIA_IMPORT_CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You're out of Visual Bucs — top up to import media.",
    });
    return;
  }

  let creditsRemaining = balance;
  try {
    creditsRemaining = await chargeCredits(req.userId!, MEDIA_IMPORT_CREDIT_COST, {
      action: `Media Import (${validated.value.host}, ${format})`,
    }, { idempotencyKey: `media-importer:${jobId}` });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You're out of Visual Bucs — top up to import media.",
      });
      return;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
      return;
    }
    throw err;
  }

  const job: MediaImportJob = {
    id: jobId,
    userId: req.userId!,
    status: "queued",
    source: validated.value.source,
    sourceUrl: validated.value.url,
    sourceHost: validated.value.host,
    format,
    title: null,
    creatorName: null,
    canonicalSourceUrl: null,
    durationSec: null,
    ...(clipper ? { clipper: true } : {}),
    ...(mode ? { mode } : {}),
    mediaType: null,
    outputUrl: null,
    outputRef: null,
    fileSize: null,
    error: null,
    creditsCharged: MEDIA_IMPORT_CREDIT_COST,
    createdAt: Date.now(),
    chargeKey: `media-importer:${jobId}`,
    creditsRefunded: false,
  };
  jobs.set(job.id, job);
  await jobStore.persist(job); // durable (0335): the row lands before the worker fires

  // Fire-and-forget: the job is server-owned, the tab can close.
  void runMediaImportJob(job);

  res.status(202).json({
    jobId: job.id,
    status: job.status,
    creditsUsed: MEDIA_IMPORT_CREDIT_COST,
    creditsRemaining,
    message: "Import started — we'll grab your media and drop it in your library.",
  });
});

/**
 * GET /api/media-import/:jobId → { status, title, mediaType, outputUrl,
 * fileSize, error }
 *
 * Poll this until status is "done" or "failed".
 */
router.get("/media-import/:jobId", requireAuth, async (req, res) => {
  const rawId = req.params.jobId;
  const jobId = Array.isArray(rawId) ? rawId[0] : rawId;
  const job = await jobStore.find(jobId ?? ""); // Map first, durable store on a miss (0335)
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Import job not found." });
    return;
  }
  res.json({
    jobId: job.id,
    status: job.status,
    title: job.title,
    /* Source record (Auto-Clipper attribution + source card): the
       creator's name, the canonical source URL, and the duration,
       captured from yt-dlp metadata — null until/unless captured. */
    creatorName: job.creatorName ?? null,
    sourceUrl: job.canonicalSourceUrl ?? job.sourceUrl,
    durationSec: job.durationSec ?? null,
    mediaType: job.mediaType,
    format: job.format,
    outputUrl: job.outputUrl,
    fileSize: job.fileSize,
    error: job.error,
  });
});

export default router;
