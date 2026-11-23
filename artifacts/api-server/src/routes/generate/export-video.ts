import { fetchPublicUrl } from "../../lib/safe-fetch";
import { Router } from "express";
import { z } from "zod";
import { execFile } from "child_process";
import { promisify } from "util";
import { createReadStream, createWriteStream, readFileSync, writeFileSync, unlinkSync, existsSync, statSync } from "fs";
import { pipeline } from "stream/promises";
import { randomUUID, createHash } from "crypto";
import path from "path";
import os from "os";
import { requireAuth } from "../../middlewares/require-auth";
import { ensureVideoExportsBucket, uploadFileStreamToSupabaseStorage, refreshSupabaseStorageUrl, VIDEO_EXPORTS_BUCKET } from "../../lib/objectStorage";
import { recordCreditUsageStrict, type CreditUsageRecord } from "../../lib/payment-record";
import { getPreparedExport, deletePreparedExport, acquirePreparedExport, releasePreparedExport, rehydratePreparedExports } from "../../lib/prepared-exports";
import { buildAssContent, type CaptionBurnConfig } from "../../lib/caption-ass";
import { getSupabaseAdmin } from "../../lib/supabase-admin";
import { OutOfCreditsError, refundCredits, buildChargeIdempotencyKey, type CreditPoolSplit } from "../../lib/credits";
import { buildEffectStack } from "./effects-ffmpeg";
import { buildAdjustmentGraph, type AdjustmentExportItem } from "./lane-export";
import { buildDuckingMixFilter, duckingParamsFromSimple } from "./ducking-filter";
import { buildProToolsFilterChain, buildSpeedCurveFilter, buildSpeedSegmentsFilter, buildKeyframeFilter, type ProToolsFilterInput } from "./pro-tools-ffmpeg";
import { fileURLToPath } from "url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../../lib/logger";
import { recordCreation } from "../../lib/retention";
import { stampVideoFileWithDisclosure } from "../../lib/disclosure-metadata";
import { stampVideoFileWithSourceCredit } from "../../lib/source-credit";
import { getActiveProducerTag } from "./producer-tag-lifecycle";
import { probeDurationSeconds } from "./podcast";
import { aiDisclosureMetadataText, PROVENANCE_PLATFORM } from "../../lib/provenance";
import { drizzleProxyStore, resolveExportSources } from "../../lib/proxy-editing";
import {
  createExportJob,
  findActiveExportJobByAttemptKey,
  getExportJob,
  claimJobForRun,
  updateJobStage,
  completeJob,
  failJob,
  chargeCreditsForJob,
  reserveCreditsForJob,
  releaseJobReservation,
  clearJobChargeFlag,
  cancelExportJob,
  recoverInterruptedJobs,
  enqueueExport,
  describeJobProgress,
  type ExportJob,
  type ExportJobError,
  type ExportStatusRef,
} from "../../lib/export-jobs";

const execFileAsync = promisify(execFile);
const router = Router();
// (Replit sidecar removed — it doesn't exist on Render)

const IS_DEV = process.env["NODE_ENV"] === "development";

/**
 * Resolve the workspace root regardless of the process's current working
 * directory. The api-server is esbuild-bundled to a single file at
 * `artifacts/api-server/dist/index.mjs`, so this module's own location is
 * always `<workspaceRoot>/artifacts/api-server/dist` — three levels up from
 * there lands on the monorepo root, independent of `process.cwd()` (which
 * some launchers set to `artifacts/api-server`, breaking
 * `path.join(process.cwd(), "artifacts/...")` lookups).
 *
 * Lane-3 hardening: the fixed three-level hop silently breaks under any
 * other execution layout (tsx/vitest run the module from
 * `src/routes/generate/`, one level deeper, so the hop landed on
 * `artifacts/api-server/` and the house-watermark path resolved to a
 * nonexistent `artifacts/api-server/artifacts/...` — every branded export
 * then died at the pre-spawn check). Walk up from this module's directory
 * to the first ancestor that actually contains the frontend's public
 * assets; the legacy three-level resolution remains the fallback.
 */
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
function resolveWorkspaceRoot(moduleDir: string): string {
  let dir = moduleDir;
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "artifacts", "bow-down-visuals", "public"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(moduleDir, "../../../");
}
const WORKSPACE_ROOT = resolveWorkspaceRoot(MODULE_DIR);

/* ── Export status tracking ─────────────────────────── */
interface ExportStatusInfo {
  clipsValidated:   number | null;
  invalidClips:     string[];
  clipsNormalized:  number | null;
  rangeReceived:    string | null;
  ffmpegStage:      string;
  ffmpegExitCode:   number | null;
  stderrTail:       string[];
  outputVerified:   boolean;
}

function makeStatus(): ExportStatusInfo {
  return {
    clipsValidated:  null,
    invalidClips:    [],
    clipsNormalized: null,
    rangeReceived:   null,
    ffmpegStage:     "pending",
    ffmpegExitCode:  null,
    stderrTail:      [],
    outputVerified:  false,
  };
}

/* ── Branding / card helpers ─────────────────────────── */

const SANS_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";

function escapeDrawtext(t: string): string {
  return t
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/:/g, "\\:")
    .replace(/%/g, "%%");
}

interface CardColors {
  artistColor: string;
  titleColor: string;
  taglineColor: string;
  uppercase: boolean;
  borderW: number;
  borderColor: string;
}

const CARD_COLORS: Record<string, CardColors> = {
  "luxury-dark":   { artistColor: "0xFFD700", titleColor: "0xFFFFFF", taglineColor: "0xCCCCCC", uppercase: false, borderW: 2, borderColor: "0x000000" },
  "drill-street":  { artistColor: "0xFFFFFF", titleColor: "0xFF3030", taglineColor: "0xCCCCCC", uppercase: true,  borderW: 3, borderColor: "0xFF0000" },
  "rnb-smooth":    { artistColor: "0xE8B4CB", titleColor: "0xDDA0DD", taglineColor: "0xCC88CC", uppercase: false, borderW: 1, borderColor: "0x000000" },
  "club-neon":     { artistColor: "0x00FFCC", titleColor: "0xFF00FF", taglineColor: "0xFFFFFF", uppercase: false, borderW: 2, borderColor: "0x000000" },
  "kids-bright":   { artistColor: "0xFFFF00", titleColor: "0x00FF88", taglineColor: "0xFFFFFF", uppercase: false, borderW: 3, borderColor: "0x000000" },
  "clean-minimal": { artistColor: "0x111111", titleColor: "0x444444", taglineColor: "0x777777", uppercase: false, borderW: 0, borderColor: "0xFFFFFF" },
};

const CARD_BG_HEX: Record<string, string> = {
  "luxury-dark":   "0x0a0a0a",
  "drill-street":  "0x0d0d0d",
  "rnb-smooth":    "0x1a0a2e",
  "club-neon":     "0x000000",
  "kids-bright":   "0x1a2040",
  "clean-minimal": "0xF5F5F5",
};

const OUTRO_CTA_TEXT_MAP: Record<string, string> = {
  "stream-now":        "Stream now",
  "follow-for-more":   "Follow for more",
  "new-music-out-now": "New music out now",
  "watch-full-video":  "Watch the full video",
  "created-with-bdv":  "Created with Bow Down Visuals",
};

interface IntroConfig  { artistName: string; songTitle: string; tagline: string; stylePreset: string; }
interface OutroConfig  { textLine1: string; textLine2: string; ctaPreset: string; customCtaText: string; stylePreset: string; }
interface TitleConfig  { showArtistName: boolean; artistNameText: string; showSongTitle: boolean; songTitleText: string; stylePreset: string; }
interface WmConfig     { bdvWatermark: boolean; customLogoUrl?: string | null; position: string; opacity: string; size: string; }

function buildCardDrawtext(c: IntroConfig, targetW: number, targetH: number): string {
  const col = CARD_COLORS[c.stylePreset] ?? CARD_COLORS["luxury-dark"]!;
  const d = Math.min(targetW, targetH);
  const aSize = Math.round(d * 0.07);
  const tSize = Math.round(d * 0.05);
  const gSize = Math.round(d * 0.034);
  const parts: string[] = [];
  if (c.artistName?.trim()) {
    const txt = col.uppercase ? escapeDrawtext(c.artistName.toUpperCase()) : escapeDrawtext(c.artistName);
    parts.push(`drawtext=fontfile='${SANS_BOLD}':text='${txt}':fontsize=${aSize}:fontcolor=${col.artistColor}:x=(w-text_w)/2:y=h/2-${Math.round(d*0.12)}:borderw=${col.borderW}:bordercolor=${col.borderColor}`);
  }
  if (c.songTitle?.trim()) {
    const txt = col.uppercase ? escapeDrawtext(c.songTitle.toUpperCase()) : escapeDrawtext(c.songTitle);
    parts.push(`drawtext=fontfile='${SANS_BOLD}':text='${txt}':fontsize=${tSize}:fontcolor=${col.titleColor}:x=(w-text_w)/2:y=h/2:borderw=${Math.max(0,col.borderW-1)}:bordercolor=${col.borderColor}`);
  }
  if (c.tagline?.trim()) {
    parts.push(`drawtext=fontfile='${SANS_BOLD}':text='${escapeDrawtext(c.tagline)}':fontsize=${gSize}:fontcolor=${col.taglineColor}@0.80:x=(w-text_w)/2:y=h/2+${Math.round(d*0.10)}`);
  }
  return parts.length ? parts.join(",") : "copy";
}

function buildOutroDrawtext(c: OutroConfig, targetW: number, targetH: number): string {
  const col = CARD_COLORS[c.stylePreset] ?? CARD_COLORS["luxury-dark"]!;
  const d = Math.min(targetW, targetH);
  const l1 = Math.round(d * 0.055);
  const l2 = Math.round(d * 0.042);
  const ct = Math.round(d * 0.034);
  const ctaText = c.ctaPreset === "custom" ? c.customCtaText : (OUTRO_CTA_TEXT_MAP[c.ctaPreset] ?? "");
  const parts: string[] = [];
  if (c.textLine1?.trim()) parts.push(`drawtext=fontfile='${SANS_BOLD}':text='${escapeDrawtext(c.textLine1)}':fontsize=${l1}:fontcolor=${col.artistColor}:x=(w-text_w)/2:y=h/2-${Math.round(d*0.10)}:borderw=${col.borderW}:bordercolor=${col.borderColor}`);
  if (c.textLine2?.trim()) parts.push(`drawtext=fontfile='${SANS_BOLD}':text='${escapeDrawtext(c.textLine2)}':fontsize=${l2}:fontcolor=${col.titleColor}:x=(w-text_w)/2:y=h/2+${Math.round(d*0.01)}`);
  if (ctaText.trim())      parts.push(`drawtext=fontfile='${SANS_BOLD}':text='${escapeDrawtext(ctaText)}':fontsize=${ct}:fontcolor=${col.taglineColor}@0.80:x=(w-text_w)/2:y=h/2+${Math.round(d*0.12)}`);
  return parts.length ? parts.join(",") : "copy";
}

const TITLE_COLORS: Record<string, { n: string; t: string }> = {
  "clean-white": { n: "0xFFFFFF", t: "0xCCCCCC" },
  "luxury-gold": { n: "0xFFD700", t: "0xFFFFFF" },
  "minimal":     { n: "0xFFFFFF", t: "0xAAAAAA" },
};

function buildTitleFilters(cfg: TitleConfig | null | undefined, tW: number, tH: number, dur: number): string[] {
  if (!cfg || (!cfg.showArtistName && !cfg.showSongTitle)) return [];
  const col = TITLE_COLORS[cfg.stylePreset] ?? TITLE_COLORS["clean-white"]!;
  const d = Math.min(tW, tH);
  const ns = Math.round(d * 0.038);
  const ts = Math.round(d * 0.030);
  const mb = Math.round(tH * 0.08);
  const mx = Math.round(d * 0.028); // horizontal margin, scales with resolution (was fixed 30px)
  const sd = Math.min(5, dur).toFixed(3);
  const out: string[] = [];
  if (cfg.showArtistName && cfg.artistNameText?.trim()) {
    out.push(`drawtext=fontfile='${SANS_BOLD}':text='${escapeDrawtext(cfg.artistNameText)}':fontsize=${ns}:fontcolor=${col.n}:x=${mx}:y=h-${mb+ns+12}:borderw=2:bordercolor=0x000000:enable='between(t\\,0\\,${sd})'`);
  }
  if (cfg.showSongTitle && cfg.songTitleText?.trim()) {
    out.push(`drawtext=fontfile='${SANS_BOLD}':text='${escapeDrawtext(cfg.songTitleText)}':fontsize=${ts}:fontcolor=${col.t}:x=${mx}:y=h-${mb}:borderw=2:bordercolor=0x000000:enable='between(t\\,0\\,${sd})'`);
  }
  return out;
}

// Watermark/logo corner margin as a fraction of the shorter frame dimension, so the
// logo sits a consistent relative distance from the edge across all aspect ratios
// (9:16, 16:9, 1:1, 4:5) instead of a fixed pixel offset that drifts on portrait/landscape.
function buildWmPos(position: string, targetW: number, targetH: number, marginFrac = 0.022): string {
  const m = Math.round(Math.min(targetW, targetH) * marginFrac);
  switch (position) {
    case "top-left":    return `${m}:${m}`;
    case "top-right":   return `W-w-${m}:${m}`;
    case "bottom-left": return `${m}:H-h-${m}`;
    default:            return `W-w-${m}:H-h-${m}`;
  }
}

/* ── Aspect ratio dimensions ──────────────────────────── */
const ASPECT_DIMS: Record<string, [number, number]> = {
  "9:16": [1080, 1920],
  "16:9": [1920, 1080],
  "1:1":  [1080, 1080],
  "4:5":  [1080, 1350],
};
const TARGET_FPS = 30;
const FFMPEG_TIMEOUT_MS = 8 * 60 * 1000;

/* ── Export quality controls (Feature Wave 6, worker 10) ────────────────
 * The quality dialog docks inside the Video Editor Export tab and extends
 * this same pipeline — no fork. When `quality.enabled` is set, the final
 * FFmpeg pass is parameterized by these settings; every default matches the
 * legacy hardcoded behavior (1080p-ish dims, CRF 18 delivery / CRF 20
 * normalize, 30 fps, ultrafast, MP4). */
const QUALITY_RESOLUTION_SCALE: Record<string, number> = {
  "720p":  720 / 1080,
  "1080p": 1,
  "4k":    2,
};

interface QualityOptions {
  enabled: boolean;
  /** "720p" | "1080p" | "4k" */
  resolution: string;
  /** Quality slider 0–100 (higher = better). */
  quality: number;
  /** 24 | 30 | 60 */
  fps: number;
  /** "mp4" | "mov" */
  container: string;
  /** "h264" (default, legacy) | "prores" (ProRes 422 HQ) | "dnxhr" (DNxHR HQ).
   *  Pro codecs always deliver in a MOV container and skip the x264 VBV
   *  bitrate budget — they are fixed-bitrate finishing codecs, and the final
   *  upload rides R2, which has no per-file size ceiling. */
  codec: string;
}

/** Video codec choices on the export rail. "h264" is the legacy default. */
const EXPORT_VIDEO_CODECS = ["h264", "prores", "dnxhr"] as const;

export function isProCodec(codec: string | null | undefined): boolean {
  return codec === "prores" || codec === "dnxhr";
}

/** FFmpeg encoder args for the pro finishing codecs (empty for h264 — the
 *  caller uses its x264 block). ProRes reuses the tree's existing prores_ks
 *  encoder pattern (routes/generate/video-background-removal.ts renders
 *  ProRes 4444 with it); profile 3 is 422 HQ, the standard finishing
 *  deliverable. DNxHR HQ is Avid's equivalent 422 finishing codec. */
export function proVideoCodecArgs(codec: string | null | undefined): string[] {
  if (codec === "prores") {
    return ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"];
  }
  if (codec === "dnxhr") {
    return ["-c:v", "dnxhd", "-profile:v", "dnxhr_hq", "-pix_fmt", "yuv422p"];
  }
  return [];
}

/** Nominal bitrate (Mbps) of a pro codec at a given frame size/rate, scaled
 *  linearly from the published 1920×1080@30 anchors (ProRes 422 HQ ≈ 220,
 *  DNxHR HQ ≈ 175). Used only for the size estimate — the codecs themselves
 *  are fixed-bitrate and ignore the x264 VBV budget. */
function proCodecBitrateMbps(codec: string, width: number, height: number, fps: number): number {
  const anchor = codec === "prores" ? 220 : 175;
  return (anchor * (width * height)) / (1920 * 1080) * (fps / 30);
}

/** Aspect-ratio base dims scaled to the requested resolution, kept even
 *  (x264 requires even dimensions). */
export function resolveQualityDims(aspectRatio: string, resolution: string): [number, number] {
  const [bw, bh] = ASPECT_DIMS[aspectRatio] ?? ASPECT_DIMS["9:16"]!;
  const scale = QUALITY_RESOLUTION_SCALE[resolution] ?? 1;
  const even = (v: number): number => Math.max(2, Math.round((v * scale) / 2) * 2);
  return [even(bw), even(bh)];
}

/** Quality slider (0–100) → x264 CRF. 80 maps to 18, matching the legacy
 *  delivery pass; 100 → 16 (max), 0 → 26 (draft). */
export function crfForQuality(q: number): number {
  const clamped = Math.min(100, Math.max(0, q));
  return Math.min(26, Math.max(16, Math.round(26 - (clamped / 100) * 10)));
}

/** Normalize possibly-absent quality options into a complete, safe object. */
export function normalizeQualityOptions(raw: QualityOptions | null | undefined): QualityOptions {
  const r = (raw ?? {}) as Partial<QualityOptions>;
  const resolution = ["720p", "1080p", "4k"].includes(r.resolution ?? "")
    ? (r.resolution as string) : "1080p";
  const fps = [24, 30, 60].includes(Number(r.fps)) ? Number(r.fps) : 30;
  const codec = (EXPORT_VIDEO_CODECS as readonly string[]).includes(r.codec ?? "")
    ? (r.codec as string) : "h264";
  // Pro finishing codecs only exist as MOV deliverables.
  const container = isProCodec(codec) ? "mov" : r.container === "mov" ? "mov" : "mp4";
  const quality = Number.isFinite(Number(r.quality))
    ? Math.min(100, Math.max(0, Number(r.quality))) : 80;
  return { enabled: r.enabled === true, resolution, quality, fps, container, codec };
}

interface QualityEstimateInput {
  aspectRatio?: string;
  resolution?: string;
  quality?: number;
  fps?: number;
  container?: string;
  codec?: string;
  durationSec: number;
  hasAudio?: boolean;
}

interface QualityEstimate {
  bytes: number;
  sizeLabel: string;
  renderSec: number;
  renderLabel: string;
  /** True when the estimate hit the Supabase per-file ceiling and was capped. */
  capped: boolean;
  settings: {
    width: number;
    height: number;
    fps: number;
    crf: number;
    container: string;
    resolution: string;
    quality: number;
    /** "h264" | "prores" | "dnxhr" — crf is 0 (not applicable) for pro codecs. */
    codec: string;
  };
}

/** Estimate the final file size + render time for a set of quality settings.
 *  Size model: video bitrate ≈ pixels × fps × bits-per-pixel(CRF), with the
 *  classic x264 rule of thumb (bitrate halves per +6 CRF, anchored at
 *  ~0.10 bpp for CRF 18 on 1080p30 — calibrated against real exports),
 *  then clamped to the same VBV ceiling the render applies so the estimate
 *  stays honest for long/high-res exports. Render model: the delivery pass
 *  is single-threaded x264 (~0.05–0.1x realtime at 1080p), so render time
 *  scales with pixel count and fps plus a fixed pipeline overhead. */
export function estimateExportQuality(input: QualityEstimateInput): QualityEstimate {
  const q = normalizeQualityOptions({
    enabled: true,
    resolution: input.resolution,
    quality: input.quality,
    fps: input.fps,
    container: input.container,
    codec: input.codec,
  } as QualityOptions);
  const durationSec = Math.max(0.25, input.durationSec);
  const [w, h] = resolveQualityDims(input.aspectRatio ?? "9:16", q.resolution);
  const pro = isProCodec(q.codec);
  // Pro codecs are fixed-bitrate: no CRF, and no VBV cap — the final upload
  // rides R2 (no per-file ceiling), so the estimate is the codec's real rate.
  const crf = pro ? 0 : crfForQuality(q.quality);
  // bits per pixel per frame: 0.10 at CRF 18, halves every +6 CRF.
  const bpp = 0.10 * Math.pow(2, (18 - crfForQuality(q.quality)) / 6);
  let videoKbps = pro
    ? proCodecBitrateMbps(q.codec, w, h, q.fps) * 1000
    : (w * h * q.fps * bpp) / 1000;
  // Same VBV ceiling the render applies (keeps uploads under Supabase's
  // per-file ceiling): 45 MB video+audio budget minus overhead.
  const AUDIO_BPS = 192000;
  const maxBytes = 45 * 1024 * 1024;
  const overheadBytes = 2 * 1024 * 1024;
  const budgetKbps = Math.floor(
    ((((maxBytes - (AUDIO_BPS / 8) * durationSec - overheadBytes) * 8) / Math.max(1, durationSec)) / 1000),
  );
  const capped = !pro && videoKbps > budgetKbps && budgetKbps > 0;
  if (capped) videoKbps = budgetKbps;
  const audioKbps = input.hasAudio === false ? 0 : AUDIO_BPS / 1000;
  const bytes = Math.round((((videoKbps * 1000) / 8) + (audioKbps * 1000) / 8) * durationSec);
  const sizeLabel = bytes >= 10 * 1024 * 1024
    ? `≈ ${Math.round(bytes / 1024 / 1024)} MB`
    : bytes >= 1024 * 1024
      ? `≈ ${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `≈ ${Math.round(bytes / 1024)} KB`;
  // Render: single-threaded x264 ≈ 12x realtime at 1080p30, scaling with
  // pixels (720p ≈ 6x, 4K ≈ 45x) and fps, +45s fixed pipeline overhead.
  const pixelScale = (w * h) / (1080 * 1920);
  const renderSec = Math.round(durationSec * 12 * pixelScale * Math.pow(q.fps / 30, 0.7) + 45);
  const renderLabel = renderSec >= 120
    ? `~${Math.round(renderSec / 60)} min render`
    : renderSec >= 60
      ? `~1 min render`
      : `~${Math.max(10, Math.round(renderSec / 5) * 5)} sec render`;
  return {
    bytes,
    sizeLabel,
    renderSec,
    renderLabel,
    capped,
    settings: { width: w, height: h, fps: q.fps, crf, container: q.container, resolution: q.resolution, quality: q.quality, codec: q.codec },
  };
}

/* ── helpers ─────────────────────────────────────────── */

async function downloadToFile(url: string, dest: string): Promise<void> {
  const res = await fetchPublicUrl(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}): ${url.slice(0, 100)}`);
  const ws = createWriteStream(dest);
  await pipeline(res.body as Parameters<typeof pipeline>[0], ws);
}

/**
 * #159: mix the creator's producer tag over the opening seconds of a
 * finished export — the program audio ducks to 0.35 under the tag, the
 * video stream is copied untouched, the tag is trimmed to at most 4 s
 * with a short fade-out. Returns false on any failure (the caller ships
 * the unstamped file — stamping never fails an export).
 */
async function stampProducerTagIntoVideo(
  videoPath: string,
  tagPath: string,
  outPath: string,
  tagSeconds: number,
): Promise<boolean> {
  const tagDur = Math.min(Math.max(tagSeconds, 0.5), 4);
  const fadeStart = Math.max(0, tagDur - 0.8).toFixed(2);
  const filter =
    `[1:a]atrim=0:${tagDur.toFixed(2)},asetpts=PTS-STARTPTS,afade=t=out:st=${fadeStart}:d=0.8,volume=0.9[tag];` +
    `[0:a]volume='if(lt(t,${tagDur.toFixed(2)}),0.35,1)':eval=frame[main];` +
    `[main][tag]amix=inputs=2:duration=first:dropout_transition=0,alimiter=limit=0.95[aout]`;
  try {
    await execFileAsync(
      "ffmpeg",
      [
        "-y", "-i", videoPath, "-i", tagPath,
        "-filter_complex", filter,
        "-map", "0:v", "-map", "[aout]",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart",
        outPath,
      ],
      { timeout: 300_000 },
    );
    return existsSync(outPath) && statSync(outPath).size > 1024;
  } catch {
    return false;
  }
}

interface VideoInfo {
  hasVideo: boolean;
  hasAudio: boolean;
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  fileSize: number;
}

async function probeVideo(filePath: string): Promise<VideoInfo> {
  const fileSize = existsSync(filePath) ? statSync(filePath).size : 0;
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "quiet", "-print_format", "json", "-show_streams", "-show_format", filePath],
      { timeout: 30_000 },
    );
    const info = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        duration?: string;
      }>;
      format?: { duration?: string };
    };
    const vs = info.streams?.find((s) => s.codec_type === "video");
    const as_ = info.streams?.find((s) => s.codec_type === "audio");
    const duration = parseFloat(info.format?.duration ?? vs?.duration ?? "0");
    if (!vs) return { hasVideo: false, hasAudio: !!as_, duration: 0, width: 0, height: 0, fps: 0, codec: "", fileSize };
    let fps = 0;
    if (vs.r_frame_rate) {
      const [num, den] = vs.r_frame_rate.split("/").map(Number);
      if (num && den) fps = Math.round((num / den) * 100) / 100;
    }
    return {
      hasVideo: true,
      hasAudio: !!as_,
      duration: isNaN(duration) ? 0 : duration,
      width: vs.width ?? 0,
      height: vs.height ?? 0,
      fps,
      codec: vs.codec_name ?? "",
      fileSize,
    };
  } catch {
    return { hasVideo: false, hasAudio: false, duration: 0, width: 0, height: 0, fps: 0, codec: "", fileSize };
  }
}

/** Probe a still image's codec for the feed pre-scale identity gate
 *  (§4.5 watermark, §4.6 overlay images): the first video stream's
 *  codec_name ("png", "mjpeg", "webp", …), or "" when the probe
 *  fails — callers treat "" as outside the byte-identical class and
 *  feed the full-size original (fail-safe toward today's behavior). */
async function probeStillImageCodec(filePath: string): Promise<string> {
  try {
    const probe = await execFileAsync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", filePath],
      { timeout: 10_000 },
    );
    return probe.stdout.trim().split("\n")[0] ?? "";
  } catch {
    return "";
  }
}

/** Normalize one clip to target resolution/fps/codec so all clips are concat-compatible.
 *  `crf` parameterizes the encode quality (default 20 = legacy behavior);
 *  the quality dialog passes deliveryCrf + 2 for a slightly cleaner intermediate. */
async function normalizeClip(
  inputPath: string,
  outputPath: string,
  targetW: number,
  targetH: number,
  targetFps: number,
  fitMode?: string,
  crf: number = 20,
): Promise<string> {
  let args: string[];
  const crfStr = String(crf);

  if (fitMode === "blur") {
    // Blur Background: split → (scale-up+crop+boxblur as bg) + (scale-to-fit as fg) → overlay
    // The background is scaled to fill then heavily blurred; the foreground is letterboxed
    // and composited centered over it, matching the master player's CSS blur preview.
    const fc = [
      `[0:v]split=2[bg][fg]`,
      `[bg]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},boxblur=luma_radius=20:luma_power=5[blurred]`,
      `[fg]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,setsar=1[scaled]`,
      `[blurred][scaled]overlay=(W-w)/2:(H-h)/2,fps=fps=${targetFps},setsar=1[out]`,
    ].join(";");
    args = [
      "-threads", "2", // bound RAM: small instances OOM with FFmpeg's default thread count
      "-i", inputPath,
      "-filter_complex", fc,
      "-map", "[out]",
      "-c:v", "libx264",
      "-threads", "2", // output position: bounds the ENCODER (input-position -threads only throttles the decoder)
      "-preset", "ultrafast",
      "-crf", crfStr,
      "-pix_fmt", "yuv420p",
      "-video_track_timescale", "90000",
      "-an",
      "-movflags", "+faststart",
      "-y", outputPath,
    ];
  } else if (fitMode === "fill") {
    // Fill / Crop: scale up so the shorter dimension matches, then center-crop to
    // the target canvas — mirrors the master player's object-cover CSS behaviour.
    // No black bars; content fills the full frame.
    args = [
      "-threads", "2", // bound RAM: small instances OOM with FFmpeg's default thread count
      "-i", inputPath,
      "-vf", [
        `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase`,
        `crop=${targetW}:${targetH}`,
        "setsar=1",
        `fps=fps=${targetFps}`,
      ].join(","),
      "-c:v", "libx264",
      "-threads", "2", // output position: bounds the ENCODER (input-position -threads only throttles the decoder)
      "-preset", "ultrafast",
      "-crf", crfStr,
      "-pix_fmt", "yuv420p",
      "-video_track_timescale", "90000",
      "-an",
      "-movflags", "+faststart",
      "-y", outputPath,
    ];
  } else {
    // "fit" or absent: letterbox with black bars — scale down so the entire frame
    // fits within the target canvas, pad remaining space with black.
    args = [
      "-threads", "2", // bound RAM: small instances OOM with FFmpeg's default thread count
      "-i", inputPath,
      "-vf", [
        `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`,
        `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black`,
        "setsar=1",
        `fps=fps=${targetFps}`,
      ].join(","),
      "-c:v", "libx264",
      "-threads", "2", // output position: bounds the ENCODER (input-position -threads only throttles the decoder)
      "-preset", "ultrafast",
      "-crf", crfStr,
      "-pix_fmt", "yuv420p",
      "-video_track_timescale", "90000",
      "-an",
      "-movflags", "+faststart",
      "-y", outputPath,
    ];
  }

  try {
    const { stderr } = await execFileAsync("ffmpeg", args, { timeout: 120_000 });
    return stderr;
  } catch (e: unknown) {
    const stderr = (e as { stderr?: string }).stderr ?? "";
    const msg    = e instanceof Error ? e.message : String(e);
    throw new Error(`Clip normalization failed: ${msg.slice(0, 200)}\nStderr: ${stderr.slice(-400)}`);
  }
}

/* ── Phase-1 segmented stitch (low-memory) ─────────────────────────────────
 * Stitches the normalized clips with their xfade transitions without ever
 * holding more than 2 short inputs inside one FFmpeg process.
 *
 * History: the original single-pass stitch opened all N clips as simultaneous
 * 1080x1920 inputs plus an xfade chain and OOM-killed 512MB instances
 * mid-render. The pairwise chain that replaced it re-encodes the accumulated
 * timeline at every step — O(n²) work, up to 6 lossy generations — and still
 * OOM'd on the final (longest) step. This version builds each timeline piece
 * exactly once, renders every transition as its own tiny 2-input xfade, and
 * joins the pieces with the concat demuxer (stream copy: no re-encode).
 * Peak RAM per FFmpeg invocation is ~2 short decodes; total encode work is
 * linear in the timeline length; each pixel is encoded at most twice
 * (piece + delivery pass).
 *
 * Timeline math — d_j = transition INTO clip j (0 = Cut/missing/degenerate),
 * c_j = normalized clip duration, p_j = trailing freeze-frame pad:
 *   E_j   = clip_j[d_j : c_j] ++ freeze(p_j)            (full piece file)
 *   T_j   = xfade( tail_dj(E_{j-1}), head_dj(clip_j) )  (transition, dur d_j)
 *   seg_j = E_j[0 : Ec_j − d_{j+1}]                      (overlap trimmed off)
 *   out   = seg_0 ++ T_1 ++ seg_1 ++ … ++ T_{n−1} ++ seg_{n−1}
 * Total = Σc_j − Σd_j + Σp_j — identical to the old chain.
 */
const PHASE1_XFADE_MAP: Record<string, string> = {
  "Crossfade":     "fade",
  "Fade to Black": "fadeblack",
  "Slide":         "slideleft",
  "Whip Pan":      "slideright",
  "Zoom":          "zoomin",
  "Blur Dissolve": "hblur",
  "Flash":         "fadewhite",
  "Glitch":        "pixelize",
  "Light Leak":    "fadewhite",
  "Spin":          "circlecrop",
  "Zoom Blur":           "zoomin",
  "Film Burn":           "fadewhite",
  "RGB Split":           "dissolve",
  "Morph":               "dissolve",
  "Page Peel":           "dissolve",
  "Cube Rotate":         "dissolve",
  "Ripple":              "dissolve",
  "Shatter":             "pixelize",
  "Iris In":             "circleclose",
  "Iris Out":            "circleopen",
  "Cross Zoom":          "zoomin",
  "Slide Mosaic":        "slideleft",
  "Chromatic Aberration":"dissolve",
  "Lens Distortion":     "zoomin",
  "Water Drop":          "circleopen",
  "Paint Splash":        "dissolve",
  "Pixelize":            "pixelize",
  "Circle Open":         "circleopen",
  "Circle Close":        "circleclose",
  "Radial Wipe":         "radial",
};

async function stitchClipsPairwise(args: {
  log: ExportJobContext["log"];
  tmpDir: string;
  tmpFiles: string[];
  exportId: string;
  /** Normalized clip files, selected order. */
  clipPaths: string[];
  /** Trailing freeze-frame pad per selected position (gap before the NEXT clip). */
  trailingPads: number[];
  /** clipTransitions entry per selected position (transition INTO that clip). */
  transitions: ({ type: string; duration: number } | null)[];
  onStage: (stage: string) => void;
}): Promise<{ path: string; duration: number }> {
  const { log, tmpDir, tmpFiles, exportId, clipPaths, trailingPads, transitions, onStage } = args;
  const n = clipPaths.length;
  if (n < 2) throw new Error("stitchClipsPairwise needs at least 2 clips");

  const forgetFile = (p: string) => {
    try { if (existsSync(p)) unlinkSync(p); } catch { /* best-effort */ }
    const ti = tmpFiles.indexOf(p);
    if (ti >= 0) tmpFiles.splice(ti, 1);
  };
  const track = (p: string): string => { tmpFiles.push(p); return p; };

  // Identical encoding on every intermediate so the final concat demuxer can
  // stream-copy the pieces together with no re-encode.
  // NOTE on -threads placement: an input-position "-threads" (before -i) only
  // throttles the DECODER — the libx264 encoder ignores it and runs at auto
  // threads (1.5x host cores), which OOM-killed the 512MB instance. The
  // encoder must be constrained by an output-position -threads (after -i,
  // before the output path), which is what this tail provides.
  const pieceEncodeTail = (outPath: string): string[] => [
    "-c:v", "libx264",
    "-threads", "2", // output position: bounds the ENCODER (see note above)
    "-preset", "ultrafast",
    "-crf", "18", // intermediate; the delivery pass re-encodes to the final CRF
    "-pix_fmt", "yuv420p",
    // CRITICAL: normalizeClip() writes 90000 tbn; keep every intermediate on
    // the same timebase or xfade/concat die with "timebase do not match".
    "-video_track_timescale", "90000",
    "-an",
    "-y", outPath,
  ];

  // Duration-scaled timeout: production encodes can run as slow as ~0.13x
  // realtime on throttled instances, so allow 10x media duration with a
  // 10-minute floor. A previous 4x/3min timeout SIGTERM-killed a healthy
  // encode at 95% completion (clean stderr, exitCode null, no OOM).
  const runFfmpeg = async (ffArgs: string[], mediaDur: number, what: string): Promise<void> => {
    const outPath = ffArgs[ffArgs.length - 1]!;
    const stepTimeout = Math.max(600_000, Math.ceil(mediaDur * 10) * 1000);
    try {
      await execFileAsync("ffmpeg", ffArgs, { timeout: stepTimeout });
    } catch (e: unknown) {
      const err = e as { stderr?: string; killed?: boolean; signal?: string | null; code?: number | null };
      const stderr = err.stderr ?? "";
      const msg = e instanceof Error ? e.message : String(e);
      // execFileAsync sets killed=true when its own `timeout` fires — mark it
      // explicitly so a timeout kill is never again mistaken for a crash/OOM.
      const timedOut = err.killed === true;
      if (timedOut) {
        log.error({ what, stepTimeoutMs: stepTimeout, signal: err.signal ?? null },
          "[export][phase1] ffmpeg step TIMEOUT killing ffmpeg");
      }
      log.error({ what, ffmpegArgs: ffArgs, stderr, killed: err.killed ?? null, signal: err.signal ?? null, code: err.code ?? null },
        "[export][phase1] ffmpeg step failed");
      throw new Error(
        `${what} failed${timedOut ? " (ffmpeg timeout)" : ""}: ${msg.slice(0, 200)}\n` +
        `Stderr: ${stderr.slice(-2000)}`,
      );
    }
    if (!existsSync(outPath) || statSync(outPath).size < 1024) {
      throw new Error(`${what} produced no output file`);
    }
  };

  // Pre-probe every normalized input up front. The normalized (video-only)
  // files are the source of truth for durations — the container durations
  // probed from the pre-normalize sources can be longer when a source
  // carries an audio stream beyond its video. Fail fast here with a clear
  // message instead of a cryptic mid-stitch ffmpeg error.
  const probedDurs: number[] = [];
  for (let j = 0; j < n; j++) {
    const info = await probeVideo(clipPaths[j]!);
    if (!(info.duration > 0)) {
      throw new Error(
        `Scene stitch pre-check failed: normalized clip ${j + 1}/${n} has no probed duration ` +
        `(${clipPaths[j]}). The source clip may be corrupt or the normalize step produced no video.`,
      );
    }
    probedDurs.push(info.duration);
  }
  log.info({ clips: n, durations: probedDurs.map((d) => Number(d.toFixed(2))) }, "[export][phase1] inputs probed");

  const f3 = (v: number): string => v.toFixed(3);
  const transDur: number[] = new Array(n).fill(0);    // d_j: transition INTO clip j
  const transXf: string[] = new Array(n).fill("fade"); // xfade name per j (j>=1, when d_j>0)
  const piecePath: (string | null)[] = new Array(n).fill(null); // E_j files
  const pieceDur: number[] = new Array(n).fill(0);               // Ec_j probed
  const segPaths: string[] = [];                    // final concat bodies, in order
  const transPaths: (string | null)[] = new Array(n).fill(null); // T_j files (j>=1)

  // Resolve d_j (transition INTO clip j) with the old chain's safety clamps:
  // never take more than 80% of either side, and never more head than the
  // clip has. Needs E_{j-1}'s probed duration, so called as pieces are built.
  const resolveTransition = (j: number): void => {
    const trans = transitions[j] ?? null;
    let d = 0;
    if (trans && trans.type !== "Cut") {
      const wantDur = Number(trans.duration);
      const aAvail = pieceDur[j - 1]!;
      const bAvail = probedDurs[j]!;
      const clamp = Math.min(wantDur, aAvail * 0.8, bAvail * 0.8);
      if (Number.isFinite(clamp) && clamp > 0) {
        d = Number(clamp.toFixed(3));
        transXf[j] = PHASE1_XFADE_MAP[trans.type] ?? "fade";
      } else {
        log.warn({ step: j, type: trans.type, duration: trans.duration },
          "[export][phase1] transition math degenerate — falling back to hard cut");
      }
    }
    transDur[j] = d;
  };

  // L1 — full piece: clip content minus incoming-transition head, plus trailing pad.
  const buildPiece = async (j: number): Promise<void> => {
    const d = transDur[j]!;
    const c = probedDurs[j]!;
    const p = trailingPads[j] ?? 0;
    onStage(`stitching scene ${j + 1}/${n}`);
    const outPath = track(path.join(tmpDir, `bdv-piece-${exportId}-${j}.mp4`));
    const padF = p > 0 ? `,tpad=stop_mode=clone:stop_duration=${f3(p)}` : "";
    const fc = `[0:v]trim=start=${f3(d)}:end=${f3(c)},setpts=PTS-STARTPTS${padF}[out]`;
    log.info({ piece: j, headTrim: d, srcDur: Number(c.toFixed(3)), pad: p }, "[export][phase1] building piece");
    await runFfmpeg(["-threads", "2", "-i", clipPaths[j]!, "-filter_complex", fc, "-map", "[out]",
      ...pieceEncodeTail(outPath)], c, `Scene ${j + 1} piece`);
    const info = await probeVideo(outPath);
    if (!(info.duration > 0)) throw new Error(`Scene ${j + 1} piece has no probed duration`);
    piecePath[j] = outPath;
    pieceDur[j] = info.duration;
  };

  // L2 — transition clip: xfade of E_{j-1}'s tail with clip_j's head.
  // The A-side trim starts a hair early (one extra frame): xfade only consumes
  // the first `d` seconds at offset 0, so overshoot is harmless, but a probed
  // duration that overshoots reality by even a frame would starve the filter.
  // The B-side gets 0.1s of headroom past `d`, then the xfade output is trimmed
  // back to exactly `d`: ffmpeg 5.x's xfade hangs forever when its second input
  // ends exactly at offset+duration (it renders the transition frames, then spins
  // waiting for a frame that never comes). The output trim keeps the concat
  // timeline math exact. d is clamped to <= 80% of the clip, so d+0.1 of B-side
  // always exists (and trim just yields what's there in any degenerate case).
  // ── Custom cinematic transitions ──────────────────────────────────────
  // xfade's built-in set can't do a real glitch (RGB-split bursts + slice
  // displacement + noise around a hard cut) or a real light leak (warm bloom
  // wash + drifting hotspot over a dissolve). Both are built here as bespoke
  // filter graphs; every other transition type keeps the xfade path below.
  // All filters used exist in ffmpeg 5.x (Render) — verified against 5.x docs.
  const buildGlitchTransition = async (j: number, d: number, aPath: string, aDur: number, outPath: string): Promise<void> => {
    const c = d / 2; // hard cut point: A-tail (c) + B-head (c), glitch bursts around it
    const fc =
      `[0:v]trim=start=${f3(Math.max(0, aDur - c))}:end=${f3(aDur)},setpts=PTS-STARTPTS[ah];` +
      `[1:v]trim=start=0:end=${f3(c)},setpts=PTS-STARTPTS[bh];` +
      `[ah][bh]concat=n=2:v=1:a=0[base];` +
      // RGB-split bursts, stepped in intensity toward the cut (gbrp sandwich:
      // rgbashift is only guaranteed on packed RGB in ffmpeg 5.x)
      `[base]format=gbrp,` +
      `rgbashift=rh=14:bh=-14:enable='between(t,${f3(c - 0.35 * d)},${f3(c - 0.20 * d)})',` +
      `rgbashift=rh=30:rv=8:bh=-30:bv=-8:enable='between(t,${f3(c - 0.14 * d)},${f3(c - 0.02 * d)})',` +
      `rgbashift=rh=30:bh=-30:enable='between(t,${f3(c + 0.02 * d)},${f3(c + 0.14 * d)})',` +
      `rgbashift=rh=12:bh=-12:enable='between(t,${f3(c + 0.20 * d)},${f3(c + 0.35 * d)})',` +
      `format=yuv420p[g4];` +
      // Film-grain noise across the burst windows
      `[g4]noise=alls=18:allf=t:enable='between(t,${f3(c - 0.35 * d)},${f3(c - 0.02 * d)})+between(t,${f3(c + 0.02 * d)},${f3(c + 0.35 * d)})'[g5];` +
      // White flash frame straddling the cut
      `[g5]eq=brightness=0.35:enable='between(t,${f3(c - 0.03)},${f3(c + 0.03)})'[g6];` +
      // Displaced slice band during the hot zone
      `[g6]split=2[g6a][g6b];` +
      `[g6a]crop=iw:ih*0.22:0:ih*0.39[slice];` +
      `[g6b][slice]overlay=26:H*0.39:enable='between(t,${f3(c - 0.14 * d)},${f3(c + 0.14 * d)})'[g7];` +
      `[g7]trim=end=${f3(d)},setpts=PTS-STARTPTS[out]`;
    log.info({ trans: j, type: "glitch", dur: d }, "[export][phase1] building custom glitch transition");
    await runFfmpeg(["-threads", "2", "-i", aPath, "-i", clipPaths[j]!, "-filter_complex", fc, "-map", "[out]",
      ...pieceEncodeTail(outPath)], d * 2 + 1, `Scene ${j + 1} glitch transition`);
    transPaths[j] = outPath;
  };

  const buildLightLeakTransition = async (j: number, d: number, aPath: string, aDur: number, outPath: string): Promise<void> => {
    const fc =
      `[0:v]trim=start=${f3(Math.max(0, aDur - d - 0.05))},setpts=PTS-STARTPTS[a];` +
      `[1:v]trim=end=${f3(d + 0.1)},setpts=PTS-STARTPTS[b];` +
      `[a][b]xfade=transition=fade:duration=${f3(d)}:offset=0[x0];` +
      `[x0]trim=end=${f3(d)},setpts=PTS-STARTPTS[x];` +
      // Warm wash: full-frame amber, blurred soft, swells to 42% opacity mid-transition
      `color=c=0xff7a1a:size=64x36:d=${f3(d)}:r=30,format=rgba[washsrc];` +
      `[washsrc][x]scale2ref=w=iw:h=ih[washfit][x2];` +
      `[washfit]gblur=sigma=25,fade=t=in:st=0:d=${f3(d / 2)}:alpha=1,fade=t=out:st=${f3(d / 2)}:d=${f3(d / 2)}:alpha=1,colorchannelmixer=aa=0.42[wash];` +
      `[x2][wash]overlay=0:0:format=yuv420[xw];` +
      // Hotspot: soft radial blob (geq falloff — no hard edges), drifts left→right
      // and upward while swelling to 80% opacity, then decays
      `nullsrc=size=128x128:d=${f3(d)}:r=30,format=rgba,geq=r='255':g='217':b='176':a='255*exp(-(pow(X-64,2)+pow(Y-64,2))/(2*pow(30,2)))'[hotsrc];` +
      `[hotsrc][xw]scale2ref=w=iw/2.2:h=ih/2.2[hotfit][xw2];` +
      `[hotfit]fade=t=in:st=${f3(d * 0.125)}:d=${f3(d * 0.375)}:alpha=1,fade=t=out:st=${f3(d * 0.5)}:d=${f3(d * 0.375)}:alpha=1,colorchannelmixer=aa=0.8[hot];` +
      `[xw2][hot]overlay='(W-w)*(t/${f3(d)})':'H*0.7*(1-t/${f3(d)})':format=yuv420[leak];` +
      `[leak]eq=saturation=1.25:brightness=0.03,trim=end=${f3(d)},setpts=PTS-STARTPTS[out]`;
    log.info({ trans: j, type: "light-leak", dur: d }, "[export][phase1] building custom light-leak transition");
    await runFfmpeg(["-threads", "2", "-i", aPath, "-i", clipPaths[j]!, "-filter_complex", fc, "-map", "[out]",
      ...pieceEncodeTail(outPath)], d * 2 + 1, `Scene ${j + 1} light-leak transition`);
    transPaths[j] = outPath;
  };

  const buildTransition = async (j: number): Promise<void> => {
    const d = transDur[j]!;
    if (!(d > 0)) return; // hard cut — no transition file
    const aPath = piecePath[j - 1]!;
    const aDur = pieceDur[j - 1]!;
    const outPath = track(path.join(tmpDir, `bdv-trans-${exportId}-${j}.mp4`));
    const tType = transitions[j]?.type ?? "Crossfade";
    if (tType === "Glitch") { await buildGlitchTransition(j, d, aPath, aDur, outPath); return; }
    if (tType === "Light Leak") { await buildLightLeakTransition(j, d, aPath, aDur, outPath); return; }
    const fc =
      `[0:v]trim=start=${f3(Math.max(0, aDur - d - 0.05))},setpts=PTS-STARTPTS[a];` +
      `[1:v]trim=end=${f3(d + 0.1)},setpts=PTS-STARTPTS[b];` +
      `[a][b]xfade=transition=${transXf[j]}:duration=${f3(d)}:offset=0[x];` +
      `[x]trim=end=${f3(d)},setpts=PTS-STARTPTS[out]`;
    log.info({ trans: j, type: transXf[j], dur: d }, "[export][phase1] building transition");
    await runFfmpeg(["-threads", "2", "-i", aPath, "-i", clipPaths[j]!, "-filter_complex", fc, "-map", "[out]",
      ...pieceEncodeTail(outPath)], d * 2 + 1, `Scene ${j + 1} transition`);
    transPaths[j] = outPath;
  };

  // L3 — concat body: piece minus the tail consumed by the NEXT transition.
  // Frees the full piece file once the trimmed body exists.
  const buildSeg = async (j: number): Promise<void> => {
    const ePath = piecePath[j]!;
    const eDur = pieceDur[j]!;
    const nextD = j + 1 < n ? transDur[j + 1]! : 0;
    if (!(nextD > 0)) { segPaths.push(ePath); piecePath[j] = null; return; }
    const outPath = track(path.join(tmpDir, `bdv-seg-${exportId}-${j}.mp4`));
    const fc = `[0:v]trim=end=${f3(eDur - nextD)},setpts=PTS-STARTPTS[out]`;
    await runFfmpeg(["-threads", "2", "-i", ePath, "-filter_complex", fc, "-map", "[out]",
      ...pieceEncodeTail(outPath)], eDur, `Scene ${j + 1} segment`);
    forgetFile(ePath);
    piecePath[j] = null;
    segPaths.push(outPath);
  };

  // transDur[0] stays 0: nothing transitions INTO the first clip.
  await buildPiece(0);
  for (let j = 1; j < n; j++) {
    resolveTransition(j);  // needs E_{j-1}'s probed duration
    await buildPiece(j);   // needs d_j for the head trim
    await buildTransition(j);
    await buildSeg(j - 1); // needs d_j for the tail trim; E_{j-1} is spent after
  }
  // Last piece doubles as its own segment (no outgoing transition).
  segPaths.push(piecePath[n - 1]!);
  piecePath[n - 1] = null;

  // L4 — join everything with the concat demuxer (stream copy, no re-encode).
  // Every piece shares codec/pix_fmt/resolution/fps/timebase, so this is valid.
  const listPath = track(path.join(tmpDir, `bdv-concat-${exportId}.txt`));
  const listLines: string[] = [];
  for (let j = 0; j < n; j++) {
    listLines.push(`file '${segPaths[j]}'`);
    if (j + 1 < n && transPaths[j + 1]) listLines.push(`file '${transPaths[j + 1]}'`);
  }
  writeFileSync(listPath, listLines.join("\n") + "\n");
  const stitchedPath = track(path.join(tmpDir, `bdv-stitched-${exportId}.mp4`));
  onStage(`joining ${n} scenes`);
  try {
    await execFileAsync("ffmpeg",
      ["-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", "-movflags", "+faststart", "-y", stitchedPath],
      { timeout: 600_000 });
  } catch (e: unknown) {
    const err = e as { stderr?: string };
    log.error({ stderr: err.stderr ?? String(e) }, "[export][phase1] concat failed");
    throw new Error(`Scene concat failed: ${(err.stderr ?? String(e)).slice(-2000)}`);
  }
  if (!existsSync(stitchedPath) || statSync(stitchedPath).size < 1024) {
    throw new Error("Scene concat produced no output file");
  }
  // Release the per-piece files; the stitched file is all phase 2 needs.
  for (const p of segPaths) forgetFile(p);
  for (let j = 1; j < n; j++) if (transPaths[j]) forgetFile(transPaths[j]!);
  forgetFile(listPath);

  const predicted = probedDurs.reduce((a, b) => a + b, 0)
    - transDur.reduce((a, b) => a + b, 0)
    + trailingPads.reduce((a, b) => a + (b ?? 0), 0);
  const info = await probeVideo(stitchedPath);
  log.info({
    pieces: n,
    transitions: transDur.filter((d) => d > 0).length,
    predictedDuration: predicted.toFixed(3),
    actualDuration: info.duration.toFixed(3),
  }, "[export][phase1] stitch complete");
  return { path: stitchedPath, duration: info.duration > 0 ? info.duration : predicted };
}


function cleanup(...files: string[]) {
  for (const f of files) {
    try { if (existsSync(f)) unlinkSync(f); } catch { /* best-effort */ }
  }
}

/* ── POST /api/export-final-video ────────────────────── */
/** Exported for the one-click lip-sync run-all flow (routes/lip-sync.ts). */
export const EXPORT_CREDIT_COST = 400;
/** Cost for a quality-controlled export (Feature Wave 6) — 4K costs the
 *  same. Stack-100 #3 ruling A-02 (owner-approved 2026-10-24): a quality
 *  export produces the SAME clean output as the standard export, so it
 *  prices at the SAME 400 VB clean-export price — the old flat 150 VB was
 *  a loophole door to identical clean output. Branded (watermarked)
 *  output is free on both doors (ruling A-01); the charge only ever
 *  stands for clean output. */
export const QUALITY_EXPORT_COST = 400;

/* Quality controls for POST /export-final-video and POST /export-quality.
 * All optional with legacy-matching defaults, so the plain one-click export
 * is byte-identical to before. */
const qualityOptionsSchema = z.object({
  enabled: z.boolean().default(false),
  resolution: z.enum(["720p", "1080p", "4k"]).default("1080p"),
  quality: z.number().min(0).max(100).default(80),
  fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).default(30),
  container: z.enum(["mp4", "mov"]).default("mp4"),
  /** Pro finishing codecs (Pro Finishing Door): "prores" = ProRes 422 HQ,
   *  "dnxhr" = DNxHR HQ. Both force a MOV container in normalize. Rides the
   *  route's existing flat charge — no separate price. */
  codec: z.enum(["h264", "prores", "dnxhr"]).default("h264"),
});

/* Request-body schema for POST /export-final-video.
 * Defaults mirror the destructuring fallbacks in executeExport. Deeply
 * nested opaque configs (captions, branding, per-clip settings, overlay
 * items) are accepted as-is — validated structurally, not deeply. */
const exportFinalVideoSchema = z.object({
  projectId: z.string().min(1),
  clipUrls: z.array(z.string()).min(1),
  audioUrl: z.string().nullish(),
  timelineOrder: z.array(z.string()).optional(),
  testMode: z.boolean().optional(),
  aspectRatio: z.string().default("9:16"),
  fadeAudioInSec: z.number().default(0),
  fadeAudioOutSec: z.number().default(0),
  loopAudio: z.boolean().default(false),
  audioStartSec: z.number().default(0),
  matchVideoLength: z.boolean().default(true),
  addWatermark: z.boolean().default(false),
  /** AI disclosure (lane F7): absent = ON (the disclosure is stamped into
   *  the exported file's metadata); only an explicit false opts out. */
  aiDisclosure: z.boolean().optional(),
  /** Source credit (Auto-Clipper step 6, scope §5 shape 1): the
   *  credit stamped on the clip's cut job from its scan's server-side
   *  record, carried through by the clipper page. When it names a
   *  creator, the credit line is stamped into the exported file's
   *  container metadata (step 7d) — SEPARATE from the AI disclosure
   *  and from the "Made with Bow Down Visuals" watermark, neither of
   *  which it replaces. Absent/null = no source credit to carry. */
  sourceCredit: z
    .object({
      creatorName: z.string().min(1).max(200),
      sourceUrl: z.string().max(2000).nullish(),
    })
    .nullish(),
  customWatermarkUrl: z.string().nullish(),
  watermarkTheme: z.enum(["light", "dark"]).default("dark"),
  watermarkPosition: z.string().default("bottom-right"),
  watermarkSize: z.string().default("medium"),
  watermarkMargin: z.number().default(16),
  audioSource: z.string().default("uploaded"),
  captions: z.any().optional(),
  branding: z.any().optional(),
  exportRangeStart: z.number().nullish(),
  exportRangeEnd: z.number().nullish(),
  /** If set, use pre-downloaded clip files from a prior /api/prepare-export-files call. */
  prepareId: z.string().nullish(),
  /** Per-clip transition — index matches clipUrls. null/absent = Cut. */
  clipTransitions: z.any().optional(),
  /** Per-clip Pro Tools settings — index matches clipUrls. null/absent = neutral. */
  clipProTools: z.any().optional(),
  /** Seconds of freeze-frame padding to hold BEFORE each clip (index-aligned with clipUrls). */
  manualGapsBeforeSec: z.array(z.number().nullable()).nullish(),
  /** Global Auto AI effects — mirrors settings.effects. */
  effects: z.array(z.string()).nullish(),
  /** Active overlay effect names from settings.overlays. */
  overlayEffects: z.array(z.string()).nullish(),
  /** Per-overlay intensity (0–100) keyed by overlay name. */
  overlayEffectIntensity: z.any().optional(),
  /** How source clips fill the target canvas: "fill" | "fit" | "blur". */
  fitMode: z.string().nullish(),
  /** Structured overlay items to burn into the video. */
  overlayItems: z.any().optional(),
  /** Adjustment-lane clips (Stack 5 #6): windowed global grade/effects. */
  adjustmentItems: z.any().optional(),
  /** Audio ducking (Stack 5 #5): duck the song under a voice track at export. */
  ducking: z.any().optional(),
  /** Export quality controls (resolution / quality slider / fps / container).
   *  Optional — defaults match the legacy hardcoded encode exactly. */
  quality: qualityOptionsSchema.nullish(),
});

export interface ExportRequestBody {
    projectId: string;
    clipUrls: string[];
    audioUrl?: string | null;
    timelineOrder?: string[];
    testMode?: boolean;
    aspectRatio?: string;
    fadeAudioInSec?: number;
    fadeAudioOutSec?: number;
    loopAudio?: boolean;
    /** Offset (seconds) into the audio track where playback begins at video time 0.
     *  Mirrors settings.musicStudio.videoAudio.startSec and the master player. */
    audioStartSec?: number;
    /** Trim the audio so it never runs past the video length (studio "match length"). */
    matchVideoLength?: boolean;
    addWatermark?: boolean;
    /** AI disclosure toggle (lane F7) — undefined means ON. */
    aiDisclosure?: boolean;
    /** Source credit (Auto-Clipper step 6) — the clip's source
     *  creator, stamped into the export's container metadata (7d)
     *  when it names one; separate from the disclosure + watermark. */
    sourceCredit?: { creatorName: string; sourceUrl?: string | null } | null;
    customWatermarkUrl?: string | null;
    /** Theme-matched default watermark: "light" = bronze logo, "dark" = gold logo. */
    watermarkTheme?: "light" | "dark";
    /** Legacy (non-branding) watermark placement — mirrors settings.watermarkPosition. */
    watermarkPosition?: string;
    /** Legacy (non-branding) watermark size — mirrors settings.watermarkSize. */
    watermarkSize?: string;
    /** Legacy (non-branding) watermark corner offset (px, at a 1000px-reference shorter
     *  dimension) — mirrors settings.watermarkMargin. Converted to a %-of-resolution
     *  margin so it matches how the Master Player preview scales it. */
    watermarkMargin?: number;
    audioSource?: string;
    captions?: CaptionBurnConfig | null;
    branding?: {
      introCard?:   IntroConfig  & { enabled?: boolean; duration?: number };
      outroCard?:   OutroConfig  & { enabled?: boolean; duration?: number };
      watermark?:   WmConfig     & { enabled?: boolean };
      titleOverlay?: TitleConfig;
    } | null;
    exportRangeStart?: number | null;
    exportRangeEnd?: number | null;
    /** If set, use pre-downloaded clip files from a prior /api/prepare-export-files call. */
    prepareId?: string | null;
    /** Per-clip transition — index matches clipUrls. null/absent = Cut. */
    clipTransitions?: ({ type: string; duration: number } | null)[] | null;
    /** Per-clip Pro Tools settings (color correction, chroma key, speed,
     *  reverse, rotate/flip, crop) — index matches clipUrls. null/absent =
     *  neutral (no extra filter pass). Applied per clip BEFORE normalization
     *  so speed-changed durations and crop/rotate dims flow through the
     *  pipeline's duration probing and concat-compat scaling. */
    clipProTools?: (ProToolsFilterInput | null)[] | null;
    /** Freeform/manual layout: seconds of freeze-frame padding to hold immediately
     *  BEFORE each clip (index-aligned with clipUrls, already in playback order) —
     *  index 0's value is the leading gap before the first clip ever appears
     *  (rendered as a black lead-in), later indices are the gap since the previous
     *  clip (rendered as that previous clip's frozen last frame). 0/absent = no gap. */
    manualGapsBeforeSec?: (number | null)[] | null;
    /** Global Auto AI effects (color grade, film grain, glow, blur, vignette,
     *  B&W, neon glow, VHS, cinematic bars, etc.) — mirrors settings.effects
     *  and the master player's live CSS preview. Translated to FFmpeg via the
     *  shared buildEffectStack() (effects-ffmpeg.ts). */
    effects?: string[] | null;
    /** Active overlay effect names from settings.overlays (e.g. "Light Leaks",
     *  "Animated Waveform", "Logo / Watermark"). Burned into the export via
     *  dedicated FFmpeg filter chains. */
    overlayEffects?: string[] | null;
    /** Per-overlay intensity (0–100) keyed by overlay name, from settings.overlayIntensity. */
    overlayEffectIntensity?: Record<string, number> | null;
    /** How source clips fill the target canvas during normalization.
     *  "fill" = crop to fill (default), "fit" = letterbox with black bars,
     *  "blur" = blurred zoomed-in background behind letterboxed foreground. */
    fitMode?: string | null;
    /** Adjustment-lane clips (Stack 5 #6) — windowed grade over the cut. */
    adjustmentItems?: AdjustmentExportItem[] | null;
    /** Audio ducking (Stack 5 #5). voiceUrl is REQUIRED when enabled —
     *  export fails loudly without a voice source rather than silently
     *  rendering unducked audio the editor promised would duck. */
    ducking?: { enabled?: boolean; amount?: number; sensitivity?: number; voiceUrl?: string | null } | null;
    /** Structured overlay items to burn into the video. */
    overlayItems?: {
      type: string;
      content?: string;
      startSec?: number;
      endSec?: number;
      color?: string;
      textColor?: string;
      fontSize?: number;
      opacity?: number;
      position?: string;
      /** URL for "image" / "watermark" overlay items (e.g. a user-uploaded logo). */
      source?: string | null;
      /** 1–200, interpreted as % width for images. */
      size?: number;
      /** CSS animation shorthand for motion graphics (e.g. "mg-fade-up 0.6s ease-out both"). */
      motionCss?: string;
    }[] | null;
    /** Export quality controls (Feature Wave 6). When `enabled`, the final
     *  FFmpeg pass is parameterized by these settings; defaults match the
     *  legacy hardcoded encode. */
    quality?: QualityOptions | null;
}

/** Exported for the one-click lip-sync run-all flow (routes/lip-sync.ts). */
export interface ExportJobContext {
  body: ExportRequestBody;
  userId: string;
  userPlan?: string;
  userSupabase?: SupabaseClient;
  log: { info: (...args: any[]) => void; warn: (...args: any[]) => void; error: (...args: any[]) => void };
  statusRef: ExportStatusRef;
}
/**
 * The full export render, detached from any HTTP request lifecycle.
 * Runs in the background via the export job queue; progress is observable
 * through ctx.statusRef (mirrored from exportStatus.ffmpegStage).
 * Resolves with the exact payload the old synchronous route returned;
 * rejects with a structured { status, message, code?, ... } on failure.
 */
async function executeExport(ctx: ExportJobContext): Promise<Record<string, unknown>> {
  const {
    projectId,
    clipUrls,
    audioUrl,
    timelineOrder,
    testMode,
    aspectRatio = "9:16",
    fadeAudioInSec = 0,
    fadeAudioOutSec = 0,
    loopAudio = false,
    audioStartSec = 0,
    matchVideoLength = true,
    addWatermark = false,
    aiDisclosure,
    sourceCredit,
    customWatermarkUrl,
    watermarkTheme = "dark",
    watermarkPosition = "bottom-right",
    watermarkSize = "medium",
    watermarkMargin = 16,
    audioSource = "uploaded",
    captions,
    branding,
    exportRangeStart,
    exportRangeEnd,
    prepareId,
    clipTransitions,
    clipProTools,
    overlayItems,
    adjustmentItems,
    ducking,
    manualGapsBeforeSec,
    effects,
    overlayEffects,
    overlayEffectIntensity,
    fitMode,
    quality: rawQuality,
  } = ctx.body;

  /* ── Export quality controls (Feature Wave 6): parameterize the final
   *  encode. Defaults match the legacy hardcoded behavior exactly, so the
   *  plain one-click export renders byte-identical output. ── */
  const quality = normalizeQualityOptions(rawQuality);
  const [TARGET_W, TARGET_H] = resolveQualityDims(aspectRatio, quality.resolution);
  const TARGET_FPS = quality.fps; // shadows the module default within this scope
  const deliveryCrf = crfForQuality(quality.quality);
  const proCodec = isProCodec(quality.codec);
  const outExt = quality.container === "mov" ? "mov" : "mp4";
  const outContentType = quality.container === "mov" ? "video/quicktime" : "video/mp4";

  const exportId = randomUUID();
  const tmpDir = os.tmpdir();
  const tmpFiles: string[] = [];
  const exportStatus = makeStatus();
  ctx.statusRef.current = exportStatus;
  let preparedExportAcquired = false;

  try {
    /* ── Watermark decision (stack400 lane 3): the export-time toggle is
       authoritative. addWatermark === false is a CLEAN export — priced
       400 VB by the rail (A-02) — on every plan; the old plan gate made
       clean unreachable for free/trial users at any price, and the
       default-on branding block (§2d) overrode the toggle entirely, so
       the Export tab's switch changed nothing. Only a request that omits
       the flag entirely keeps the legacy plan default (free/trial
       branded, subscribers clean). Mirrors predictExportWatermarked. ── */
    const FREE_PLANS = ["", "free", "trial", "none", "null"];
    const userPlan = (ctx.userPlan ?? "free").toLowerCase().trim();
    const isSubscriber = !FREE_PLANS.includes(userPlan);
    const effectiveAddWatermark = typeof addWatermark === "boolean" ? addWatermark : !isSubscriber;

    ctx.log.info({
      clipCount: clipUrls.length,
      aspectRatio,
      resolution: `${TARGET_W}x${TARGET_H}`,
      quality: quality.enabled ? {
        resolution: quality.resolution,
        slider: quality.quality,
        crf: deliveryCrf,
        fps: quality.fps,
        container: quality.container,
        codec: quality.codec,
      } : "legacy-defaults",
      audioSource,
      hasAudio: !!audioUrl,
      fadeAudioInSec,
      fadeAudioOutSec,
      loopAudio,
      audioStartSec,
      matchVideoLength,
      addWatermark: effectiveAddWatermark,
      addWatermarkRequested: addWatermark,
      userPlan,
      testMode: !!testMode,
      exportRangeStart,
      exportRangeEnd,
    }, "[export] starting");

    /* ── 1: Download every clip (or reuse prepared files) ── */
    const clipPaths: string[] = [];
    const clipInfos: VideoInfo[] = [];

    const preparedEntry = prepareId ? getPreparedExport(prepareId) : null;

    // ── HARD STOP: if prepareId was supplied, ALL clips must be file-verified ──
    if (prepareId) {
      if (!preparedEntry) {
        throw { status: 400,
          error: "Prepare session expired or not found (likely the server restarted or 30+ minutes passed since preparing). Click 'Prepare Export Files Only' again before exporting.",
          code: "PREPARE_STALE",
          exportStatus,
        };
      }
      if (!preparedEntry.allReady) {
        const failed = preparedEntry.clips
          .filter((c) => !c.readyForFFmpeg)
          .map((c) => `Scene ${c.sceneNumber}${c.error ? `: ${c.error.slice(0, 80)}` : ""}`);
        throw { status: 400,
          error: `FFmpeg blocked — ${failed.length} clip${failed.length !== 1 ? "s" : ""} failed preparation: ${failed.join(" | ")}. Fix the errors and re-prepare before exporting.`,
          exportStatus,
        };
      }
      // Double-check every prepared file still exists on disk
      for (const pc of preparedEntry.clips) {
        if (!existsSync(pc.localPath)) {
          throw { status: 400,
            error: `Scene ${pc.sceneNumber} prepared file is gone from disk (${pc.localPath}) — likely the server restarted since preparing. Re-prepare before exporting.`,
            code: "PREPARE_STALE",
            exportStatus,
          };
        }
      }
      // ── Audio hard stop: if audio was requested it must be ready + on disk ──
      if (preparedEntry.audio?.requested) {
        if (!preparedEntry.audio.ready) {
          throw { status: 400,
            error: `FFmpeg blocked — project audio failed preparation: ${preparedEntry.audio.error ?? "unknown error"}. Re-prepare before exporting.`,
            exportStatus,
          };
        }
        if (!existsSync(preparedEntry.audio.localPath)) {
          throw { status: 400,
            error: `Prepared audio file is gone from disk (${preparedEntry.audio.localPath}) — likely the server restarted since preparing. Re-prepare before exporting.`,
            code: "PREPARE_STALE",
            exportStatus,
          };
        }
      }

      // ── Source-identity hard stop: prepared files must match the EXACT clips/audio being exported ──
      if (preparedEntry.clips.length !== clipUrls.length) {
        throw { status: 400,
          error: `FFmpeg blocked — clip selection changed since preparation (prepared ${preparedEntry.clips.length}, exporting ${clipUrls.length}). Re-prepare before exporting.`,
          code: "PREPARE_STALE",
          exportStatus,
        };
      }
      for (let i = 0; i < clipUrls.length; i++) {
        if (preparedEntry.clips[i]!.resolvedUrl !== clipUrls[i]) {
          throw { status: 400,
            error: `FFmpeg blocked — clip ${i + 1} source changed since preparation. Re-prepare before exporting so the export uses the same clips as the player.`,
            code: "PREPARE_STALE",
            exportStatus,
          };
        }
      }
      const requestedAudio = !!audioUrl?.trim();
      if (requestedAudio) {
        if (!preparedEntry.audio?.requested) {
          throw { status: 400,
            error: `FFmpeg blocked — audio was added after preparation. Re-prepare before exporting so the export includes the player's audio.`,
            code: "PREPARE_STALE",
            exportStatus,
          };
        }
        if (preparedEntry.audio.sourceUrl !== audioUrl) {
          throw { status: 400,
            error: `FFmpeg blocked — audio source changed since preparation. Re-prepare before exporting so the export uses the same audio as the player.`,
            code: "PREPARE_STALE",
            exportStatus,
          };
        }
      }
    }

    const usePrepared = !!(
      preparedEntry &&
      preparedEntry.projectId === projectId &&
      preparedEntry.allReady &&
      preparedEntry.clips.length === clipUrls.length
    );

    // ── Guard against concurrent/duplicate export requests for the same
    // prepareId deleting files this request still needs mid-run. Acquired
    // here (right after every hard-stop check has passed) and released in
    // the outer `finally` block, which is the only place cleanup happens.
    if (usePrepared && preparedEntry && prepareId) {
      acquirePreparedExport(prepareId);
      preparedExportAcquired = true;
    }

    if (usePrepared && preparedEntry) {
      ctx.log.info({ prepareId, clipCount: preparedEntry.clips.length }, "[export] using pre-downloaded clips from prepare step");
      for (const pc of preparedEntry.clips) {
        if (!existsSync(pc.localPath)) {
          throw new Error(
            `Scene ${pc.sceneNumber} prepared file is no longer available (${pc.localPath}). ` +
            `Please click "Prepare Export Files" again before exporting.`,
          );
        }
        const sz = statSync(pc.localPath).size;
        if (sz < 2048) {
          throw new Error(`Scene ${pc.sceneNumber} prepared file is too small (${sz} bytes). Please re-prepare.`);
        }
        clipPaths.push(pc.localPath);
        clipInfos.push({
          hasVideo: true,
          hasAudio: false,
          duration: pc.duration,
          width: pc.width,
          height: pc.height,
          fps: pc.fps,
          codec: pc.codec,
          fileSize: sz,
        });
        ctx.log.info({ scene: pc.sceneNumber, fileSize: sz, duration: pc.duration.toFixed(2) }, "[export] pre-prepared clip accepted ✓");
      }
      // NOTE: do NOT delete prepared files here — they are still needed for dedup check and normalization.
      // Cleanup happens in the finally block below.
    } else {
      if (prepareId && !preparedEntry) {
        ctx.log.warn({ prepareId }, "[export] prepareId not found in registry — falling back to live download");
      }
      exportStatus.ffmpegStage = "downloading clips";

      for (let i = 0; i < clipUrls.length; i++) {
        const url = clipUrls[i]!;
        if (!url.startsWith("http")) throw new Error(`Clip ${i + 1}: invalid URL — "${url.slice(0, 60)}"`);

        const dest = path.join(tmpDir, `bdv-clip-${exportId}-${i}.mp4`);
        tmpFiles.push(dest);

        ctx.log.info({ i: i + 1, url: url.slice(0, 80) }, "[export] downloading clip");

        try {
          await downloadToFile(url, dest);
        } catch (dlErr) {
          throw new Error(`Clip ${i + 1} could not be downloaded: ${dlErr instanceof Error ? dlErr.message : String(dlErr)}`);
        }

        const dlSize = statSync(dest).size;
        ctx.log.info({ i: i + 1, fileSize: dlSize }, "[export] clip downloaded");
        if (dlSize < 2048) {
          throw new Error(
            `Scene ${i + 1} clip download appears incomplete — file is only ${dlSize} bytes. ` +
            `URL: ${url.slice(0, 80)}`,
          );
        }

        const info = await probeVideo(dest);
        ctx.log.info({
          scene: i + 1,
          hasVideo: info.hasVideo,
          hasAudio: info.hasAudio,
          codec: info.codec,
          resolution: `${info.width}x${info.height}`,
          fps: info.fps,
          duration: info.duration.toFixed(2),
          fileSize: info.fileSize,
        }, "[export] clip validated");

        if (info.fileSize < 1024) {
          const msg = `Scene ${i + 1} has an invalid video file and must be regenerated. (file too small: ${info.fileSize} bytes)`;
          exportStatus.invalidClips.push(`Scene ${i + 1}: file too small`);
          throw new Error(msg);
        }
        if (!info.hasVideo) {
          const msg = `Scene ${i + 1} has an invalid video file and must be regenerated. (no video stream found)`;
          exportStatus.invalidClips.push(`Scene ${i + 1}: no video stream`);
          throw new Error(msg);
        }
        if (info.duration <= 0) {
          const msg = `Scene ${i + 1} has an invalid video file and must be regenerated. (zero duration)`;
          exportStatus.invalidClips.push(`Scene ${i + 1}: zero duration`);
          throw new Error(msg);
        }

        clipPaths.push(dest);
        clipInfos.push(info);
      }
    }

    exportStatus.clipsValidated = clipInfos.length;
    ctx.log.info({ clipsValidated: clipInfos.length }, "[export] all clips validated");

    /* ── Freeform layout: gap-before padding held as freeze-frame ──
     *  (mirrors the editor preview's gap behavior). Index-aligned with clipUrls.
     *  gapsBefore[0] is the leading gap before the first clip ever appears
     *  (rendered as a black lead-in); gapsBefore[i>0] is the gap since the
     *  previous clip (rendered as that previous clip's frozen last frame). */
    const gapsBefore: number[] = clipUrls.map((_, i) => {
      const g = Array.isArray(manualGapsBeforeSec) ? manualGapsBeforeSec[i] : null;
      return typeof g === "number" && isFinite(g) && g > 0 ? g : 0;
    });
    let effectiveClipDurations = clipInfos.map((c, i) => c.duration + (gapsBefore[i] ?? 0));

    /* ── Compute total video duration (clips + optional intro/outro cards) ── */
    const totalClipsDuration = effectiveClipDurations.reduce((sum, d) => sum + d, 0);
    const introEnabled = !!(branding?.introCard?.enabled);
    const outroEnabled = !!(branding?.outroCard?.enabled);
    const introDuration = introEnabled ? (branding!.introCard!.duration ?? 3) : 0;
    const outroDuration = outroEnabled ? (branding!.outroCard!.duration ?? 3) : 0;
    const totalVideoDuration = totalClipsDuration + introDuration + outroDuration;

    /* ── Compute clip timeline positions ── */
    const clipTimelineStarts: number[] = [];
    let clipCursor = introDuration;
    for (let i = 0; i < clipInfos.length; i++) {
      clipTimelineStarts.push(clipCursor);
      clipCursor += effectiveClipDurations[i]!;
    }

    /* ── Resolve export range ── */
    const useRange = (
      typeof exportRangeStart === "number" &&
      typeof exportRangeEnd   === "number" &&
      exportRangeEnd > exportRangeStart &&
      exportRangeStart >= 0
    );
    const effectiveStart    = useRange ? Math.max(0, exportRangeStart!)                  : 0;
    const effectiveEnd      = useRange ? Math.min(exportRangeEnd!, totalVideoDuration)    : totalVideoDuration;
    const effectiveDuration = Math.max(0.5, effectiveEnd - effectiveStart);

    exportStatus.rangeReceived = useRange
      ? `${effectiveStart.toFixed(3)}s → ${effectiveEnd.toFixed(3)}s (${effectiveDuration.toFixed(3)}s)`
      : "full";

    if (useRange) {
      ctx.log.info({ effectiveStart, effectiveEnd, effectiveDuration: effectiveDuration.toFixed(3) }, "[export] range export active");
    }

    /* ── Determine which clips overlap the export range ── */
    // Clips not in range are skipped (not downloaded for normalize) saving time on test exports.
    const includeIntro = introEnabled && effectiveStart < introDuration;
    const includeOutro = outroEnabled && effectiveEnd > (introDuration + totalClipsDuration);
    let selectedClipOrigIndices: number[] = [];
    for (let i = 0; i < clipInfos.length; i++) {
      const cStart = clipTimelineStarts[i]!;
      const cEnd   = cStart + effectiveClipDurations[i]!;
      if (!useRange || (cEnd > effectiveStart && cStart < effectiveEnd)) {
        selectedClipOrigIndices.push(i);
      }
    }
    ctx.log.info({
      totalClips: clipInfos.length,
      selectedClips: selectedClipOrigIndices.length,
      includeIntro,
      includeOutro,
    }, "[export] clip range selection");

    /* ── Compute output-relative range seek (after filtering) ── */
    // The concat of [includeIntro?][selectedClips] has a different "t=0" than the full timeline.
    let outputTimelineOffset = 0; // where in the full timeline our concat output begins
    if (includeIntro) {
      outputTimelineOffset = 0;
    } else if (selectedClipOrigIndices.length > 0) {
      outputTimelineOffset = clipTimelineStarts[selectedClipOrigIndices[0]!]!;
    }
    const rangeRelativeStart = useRange ? Math.max(0, effectiveStart - outputTimelineOffset) : 0;

    if (IS_DEV) {
      ctx.log.info({
        clips: clipInfos.map((c, i) => ({
          scene: i + 1,
          inRange: selectedClipOrigIndices.includes(i),
          resolution: `${c.width}x${c.height}`,
          fps: c.fps,
          duration: `${c.duration.toFixed(2)}s`,
          codec: c.codec,
          hasAudio: c.hasAudio,
          fileSize: c.fileSize,
        })),
        totalDuration: `${totalVideoDuration.toFixed(2)}s`,
        targetResolution: `${TARGET_W}x${TARGET_H}@${TARGET_FPS}fps`,
        audioSource,
        rangeRelativeStart: rangeRelativeStart.toFixed(3),
        outputTimelineOffset: outputTimelineOffset.toFixed(3),
      }, "[export][debug] clip details");
    }

    /* ── 1b: Dedup check ── */
    const clipFingerprints: string[] = [];
    for (const cp of clipPaths) {
      const size = statSync(cp).size;
      const head = readFileSync(cp).subarray(0, 65536);
      const fp   = createHash("sha256").update(head).digest("hex").slice(0, 16) + `_${size}`;
      clipFingerprints.push(fp);
    }
    const uniqueFingerprints = new Set(clipFingerprints);
    const identicalClipsDetected = uniqueFingerprints.size < clipPaths.length;
    if (identicalClipsDetected) {
      ctx.log.warn({ fingerprints: clipFingerprints }, "[export] identical clips detected");
    } else {
      ctx.log.info({ fingerprints: clipFingerprints }, "[export] all clips are distinct");
    }

    /* ── 1c: Normalize selected clips to target format ── */
    // Pre-normalizing ensures all clips are concat-compatible: same resolution, fps, codec, pix_fmt.
    // Only clips overlapping the export range are normalized (saves time on short test exports).
    let normalizedPaths: string[] = []; // aligned 1:1 with selectedClipOrigIndices
    for (let j = 0; j < selectedClipOrigIndices.length; j++) {
      const origIdx  = selectedClipOrigIndices[j]!;
      const srcPath  = clipPaths[origIdx]!;
      const normPath = path.join(tmpDir, `bdv-norm-${exportId}-${origIdx}.mp4`);
      tmpFiles.push(normPath);

      // ── 1c-i: Pro Tools per-clip filter pass (color correction, chroma key,
      //    speed, reverse, rotate/flip, crop). Runs BEFORE normalizeClip so
      //    speed-changed durations are probed correctly downstream and
      //    crop/rotate dimension changes are absorbed by normalizeClip's
      //    scale-to-target. Skipped entirely when the clip's tools are neutral.
      let ptSrcPath = srcPath;
      const proToolsInput = Array.isArray(clipProTools) ? clipProTools[origIdx] : null;

      // ── 1c-h: Speed curve pre-pass (CapCut-style variable speed).
      //    Splits the clip into segments, applies per-segment setpts, concats.
      //    Runs BEFORE the regular pro-tools chain so other filters see the
      //    time-remapped clip. Skipped when no curve is set.
      const speedCurve = (proToolsInput as { speedCurve?: { t: number; speed: number }[] | null } | null)?.speedCurve;
      // ── 1c-g: Custom speed segments (Stack 5 #4) take precedence over the
      //    preset curve — same split/trim/setpts/concat machinery, per-segment
      //    windows instead of sampled curve points.
      const speedSegments = (proToolsInput as { speedSegments?: { startT: number; endT: number; speed: number }[] | null } | null)?.speedSegments;
      if (speedSegments && speedSegments.length >= 1 && !speedCurve) {
        try {
          const probeOut = await execFileAsync("ffprobe", [
            "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", srcPath,
          ], { timeout: 30_000 });
          const durationSec = parseFloat(probeOut.stdout.trim());
          if (Number.isFinite(durationSec) && durationSec > 0) {
            const segFilter = buildSpeedSegmentsFilter(speedSegments, durationSec);
            if (segFilter) {
              const segPath = path.join(tmpDir, `bdv-speedseg-${exportId}-${origIdx}.mp4`);
              tmpFiles.push(segPath);
              exportStatus.ffmpegStage = `speed segments clip ${j + 1}/${selectedClipOrigIndices.length}`;
              ctx.log.info({ scene: origIdx + 1, segments: speedSegments.length }, "[export] applying custom speed segments");
              await execFileAsync("ffmpeg", [
                "-threads", "2", "-i", srcPath,
                "-filter_complex", segFilter, "-map", "[ptout]",
                "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-crf", "18",
                "-pix_fmt", "yuv420p", "-video_track_timescale", "90000",
                "-an", "-movflags", "+faststart", "-y", segPath,
              ], { timeout: 300_000 });
              if (existsSync(segPath) && statSync(segPath).size >= 1024) {
                ptSrcPath = segPath;
                if (proToolsInput) (proToolsInput as { speed?: number }).speed = 1;
              }
            }
          }
        } catch (e: unknown) {
          const err = e as { stderr?: string };
          ctx.log.error({ stderr: err.stderr ?? String(e) }, "[export] speed segments pass failed — continuing with flat speed");
        }
      }

      if (speedCurve && speedCurve.length >= 2) {
        try {
          const probeOut = await execFileAsync("ffprobe", [
            "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", srcPath,
          ], { timeout: 30_000 });
          const durationSec = parseFloat(probeOut.stdout.trim());
          if (Number.isFinite(durationSec) && durationSec > 0) {
            const curveFilter = buildSpeedCurveFilter(speedCurve, durationSec);
            if (curveFilter) {
              const curvePath = path.join(tmpDir, `bdv-curve-${exportId}-${origIdx}.mp4`);
              tmpFiles.push(curvePath);
              exportStatus.ffmpegStage = `speed curve clip ${j + 1}/${selectedClipOrigIndices.length}`;
              ctx.log.info({ scene: origIdx + 1 }, "[export] applying speed curve");
              await execFileAsync("ffmpeg", [
                "-threads", "2", "-i", srcPath,
                "-filter_complex", curveFilter, "-map", "[ptout]",
                "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-crf", "18",
                "-pix_fmt", "yuv420p", "-video_track_timescale", "90000",
                "-an", "-movflags", "+faststart", "-y", curvePath,
              ], { timeout: 300_000 });
              if (existsSync(curvePath) && statSync(curvePath).size >= 1024) {
                ptSrcPath = curvePath;
                // Curve handled the speed — don't also apply flat speed.
                if (proToolsInput) (proToolsInput as { speed?: number }).speed = 1;
              }
            }
          }
        } catch (e: unknown) {
          const err = e as { stderr?: string };
          ctx.log.error({ stderr: err.stderr ?? String(e) }, "[export] speed curve pass failed — continuing with flat speed");
        }
      }

      const ptChain = proToolsInput ? buildProToolsFilterChain(proToolsInput) : "";

      // ── 1c-i: Keyframe pre-pass (CapCut-style animation).
      //    Applies keyframed transforms via segmentation. Runs BEFORE the
      //    regular pro-tools chain. Skipped when no keyframes are set.
      const keyframes = (proToolsInput as { keyframes?: { id: string; time: number; x: number; y: number; scale: number; rotation: number; opacity: number }[] | null } | null)?.keyframes;
      if (keyframes && keyframes.length >= 1) {
        try {
          const probeOut = await execFileAsync("ffprobe", [
            "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", ptSrcPath,
          ], { timeout: 30_000 });
          const durationSec = parseFloat(probeOut.stdout.trim());
          if (Number.isFinite(durationSec) && durationSec > 0) {
            const kfFilter = buildKeyframeFilter(keyframes, durationSec);
            if (kfFilter) {
              const kfPath = path.join(tmpDir, `bdv-keyframes-${exportId}-${origIdx}.mp4`);
              tmpFiles.push(kfPath);
              exportStatus.ffmpegStage = `keyframes clip ${j + 1}/${selectedClipOrigIndices.length}`;
              ctx.log.info({ scene: origIdx + 1, keyframeCount: keyframes.length }, "[export] applying keyframes");
              await execFileAsync("ffmpeg", [
                "-threads", "2", "-i", ptSrcPath,
                "-filter_complex", kfFilter, "-map", "[ptout]",
                "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-crf", "18",
                "-pix_fmt", "yuv420p", "-video_track_timescale", "90000",
                "-an", "-movflags", "+faststart", "-y", kfPath,
              ], { timeout: 300_000 });
              if (existsSync(kfPath) && statSync(kfPath).size >= 1024) {
                ptSrcPath = kfPath;
              }
            }
          }
        } catch (e: unknown) {
          const err = e as { stderr?: string };
          ctx.log.error({ stderr: err.stderr ?? String(e) }, "[export] keyframe pass failed — continuing without keyframes");
        }
      }

      if (ptChain) {
        const ptPath = path.join(tmpDir, `bdv-protools-${exportId}-${origIdx}.mp4`);
        tmpFiles.push(ptPath);
        exportStatus.ffmpegStage = `pro tools clip ${j + 1}/${selectedClipOrigIndices.length}`;
        ctx.log.info({ scene: origIdx + 1, filter: ptChain }, "[export] applying pro-tools filter chain");
        try {
          // Same intermediate encoding as pieceEncodeTail() (libx264 ultrafast,
          // 90000 timescale) so downstream concat/xfade timebases match.
          await execFileAsync("ffmpeg", [
            "-threads", "2", "-i", ptSrcPath,
            "-filter_complex", ptChain, "-map", "[ptout]",
            "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-crf", "18",
            "-pix_fmt", "yuv420p", "-video_track_timescale", "90000",
            "-an", "-movflags", "+faststart", "-y", ptPath,
          ], { timeout: 300_000 });
        } catch (e: unknown) {
          const err = e as { stderr?: string };
          ctx.log.error({ stderr: err.stderr ?? String(e) }, "[export] pro-tools pass failed");
          throw new Error(`Scene ${origIdx + 1} pro-tools filter failed: ${(err.stderr ?? String(e)).slice(-2000)}`);
        }
        if (!existsSync(ptPath) || statSync(ptPath).size < 1024) {
          throw new Error(`Scene ${origIdx + 1} pro-tools pass produced no video — output file missing or empty`);
        }
        ptSrcPath = ptPath;
      }

      exportStatus.ffmpegStage = `normalizing clip ${j + 1}/${selectedClipOrigIndices.length}`;
      ctx.log.info({ scene: origIdx + 1, normPath }, "[export] normalizing clip");

      await normalizeClip(ptSrcPath, normPath, TARGET_W, TARGET_H, TARGET_FPS, fitMode ?? undefined, deliveryCrf + 2);

      if (!existsSync(normPath) || statSync(normPath).size < 1024) {
        throw new Error(`Scene ${origIdx + 1} failed to normalize — output file missing or empty`);
      }
      normalizedPaths.push(normPath);
    }
    exportStatus.clipsNormalized = normalizedPaths.length;
    ctx.log.info({ clipsNormalized: normalizedPaths.length }, "[export] all clips normalized");

    /* ── 1d: Pre-FFmpeg preflight — verify every normalized file exists ── */
    for (let j = 0; j < normalizedPaths.length; j++) {
      const np      = normalizedPaths[j]!;
      const origIdx = selectedClipOrigIndices[j]!;
      if (!existsSync(np)) {
        throw new Error(
          `Scene ${origIdx + 1} local export file missing (${path.basename(np)}). ` +
          `The normalization step may have failed silently.`,
        );
      }
      const npSize = statSync(np).size;
      if (npSize < 1024) {
        throw new Error(
          `Scene ${origIdx + 1} normalized file is too small (${npSize} bytes) — ` +
          `the source clip may be corrupt. Try re-generating this clip.`,
        );
      }
      ctx.log.info(
        { scene: origIdx + 1, file: path.basename(np), bytes: npSize },
        "[export] pre-flight: clip verified ✓",
      );
    }
    ctx.log.info(
      { count: normalizedPaths.length },
      "[export] pre-flight passed — all normalized clips present and valid",
    );

    /* ── 1e: Phase-1 pairwise stitch (low-memory) ──
     * The old single-pass stitch opened every clip as a simultaneous FFmpeg
     * input (7x 1080x1920 decoders + xfade chain) and OOM-killed small
     * instances. Phase 1 stitches pairwise (2 inputs max) into one silent
     * intermediate; phase 2 (the existing pipeline below) then treats it as
     * a single clip and applies effects/titles/overlays/captions/audio.
     * Stash the range's first original index BEFORE re-pointing the clip
     * variables at the stitched file — the leading-gap calc needs it. */
    const rangeFirstOrigIdx = selectedClipOrigIndices[0];
    if (normalizedPaths.length > 1) {
      const n = normalizedPaths.length;
      const stitched = await stitchClipsPairwise({
        log: ctx.log,
        tmpDir,
        tmpFiles,
        exportId,
        clipPaths: [...normalizedPaths],
        trailingPads: selectedClipOrigIndices.map((o, p) =>
          p + 1 < n ? (gapsBefore[selectedClipOrigIndices[p + 1]!] ?? 0) : 0,
        ),
        transitions: selectedClipOrigIndices.map((o) => clipTransitions?.[o] ?? null),
        onStage: (s) => { exportStatus.ffmpegStage = s; },
      });
      ctx.log.info(
        { stitched: path.basename(stitched.path), duration: stitched.duration.toFixed(3) },
        "[export] phase-1 stitch done — phase 2 sees a single clip",
      );
      // Phase 2 only needs the stitched file — release the per-clip normalized
      // files now so peak disk stays flat vs the old single-pass pipeline.
      for (const p of normalizedPaths) {
        try { unlinkSync(p); } catch { /* best-effort */ }
        const ti = tmpFiles.indexOf(p);
        if (ti >= 0) tmpFiles.splice(ti, 1);
      }
      normalizedPaths = [stitched.path];
      selectedClipOrigIndices = [0];
      effectiveClipDurations = [stitched.duration];
    }

    /* ── 2: Resolve audio (reuse prepared file or download fresh) ── */
    /* Stage honesty (lane 3): without these updates the persisted stage
       sits on "normalizing clip N/N" (55%) across the whole audio fetch +
       render-plan stretch, so any failure here reports as a normalize
       failure. Name each stretch as it starts. */
    exportStatus.ffmpegStage = "fetching audio";
    let audioPath: string | null = null;
    // Theme-aware default watermark: light theme gets the bronze-on-transparent
    // logo, dark theme gets the gold-on-transparent logo. The dark mark feeds
    // as bdv-watermark-dark.png — a pixel-identical PNG re-encode of the house
    // WebP (decoded raw-RGBA dumps byte-equal, md5-verified) — so the §4.5
    // pre-scale's PNG gate admits it and dark branded exports get the memory
    // win (owner ruling, Oct 29: "Swap the dark mark to PNG"). Per the
    // dark-mark measurement, the format swap itself shifts the rendered mark
    // ≤20/255 per channel inside its own box — measured, reported, and
    // accepted by the owner. bdv-watermark.webp stays in place: the photo
    // editor and the frontend watermark helper still reference it.
    const DEFAULT_WATERMARK = path.join(WORKSPACE_ROOT, "artifacts/bow-down-visuals/public",
      watermarkTheme === "light" ? "bdv-watermark-light.png" : "bdv-watermark-dark.png");

    if (!testMode && usePrepared && preparedEntry?.audio?.ready && existsSync(preparedEntry.audio.localPath)) {
      // Use the EXACT audio file already downloaded + ffprobe-verified in prepare step
      audioPath = preparedEntry.audio.localPath;
      ctx.log.info({
        audioPath,
        fileSize: preparedEntry.audio.fileSize,
        duration: preparedEntry.audio.duration.toFixed(2),
      }, "[export] using pre-downloaded audio from prepare step ✓");
    } else if (!testMode && !!audioUrl?.trim()) {
      const ext = audioUrl!.includes(".mp3") ? ".mp3" : audioUrl!.includes(".ogg") ? ".ogg" : audioUrl!.includes(".wav") ? ".wav" : ".aac";
      audioPath = path.join(tmpDir, `bdv-audio-${exportId}${ext}`);
      tmpFiles.push(audioPath);
      ctx.log.info({ audioUrl: audioUrl!.slice(0, 80), audioSource }, "[export] downloading audio");
      await downloadToFile(audioUrl!, audioPath);
      const audioSize = statSync(audioPath).size;
      ctx.log.info({ audioSize, audioSource }, "[export] audio downloaded");
    }

    /* ── 2a: Audio ducking pre-pass (Stack 5 #5) ──
     * The music lane's ducking control: mix the song under the voice track
     * with sidechaincompress BEFORE the main encode, replacing audioPath
     * with the ducked mix. HONEST FAILURE: ducking was promised in the
     * editor, so a missing voice source or missing song fails the export
     * loudly instead of silently shipping unducked audio. */
    if (ducking?.enabled) {
      const voiceUrl = typeof ducking.voiceUrl === "string" ? ducking.voiceUrl : "";
      if (!audioPath) {
        throw new Error("Audio ducking is on but this export has no song/music track to duck. Add music or turn ducking off in the Timeline lanes.");
      }
      if (!voiceUrl.startsWith("http")) {
        throw new Error("Audio ducking is on but no voice track is set. Pick a voice track in the Timeline lanes (a vocal stem or your uploaded voice) or turn ducking off.");
      }
      const voiceExt = voiceUrl.includes(".mp3") ? ".mp3" : voiceUrl.includes(".wav") ? ".wav" : voiceUrl.includes(".ogg") ? ".ogg" : ".aac";
      const voicePath = path.join(tmpDir, `bdv-duck-voice-${exportId}${voiceExt}`);
      const duckedPath = path.join(tmpDir, `bdv-ducked-${exportId}.mp3`);
      tmpFiles.push(voicePath, duckedPath);
      exportStatus.ffmpegStage = "audio ducking";
      await downloadToFile(voiceUrl, voicePath);
      const params = duckingParamsFromSimple(
        typeof ducking.amount === "number" ? ducking.amount : 60,
        typeof ducking.sensitivity === "number" ? ducking.sensitivity : 50,
      );
      await execFileAsync("ffmpeg", [
        "-y", "-i", audioPath, "-i", voicePath,
        "-filter_complex", buildDuckingMixFilter(params),
        "-map", "[aout]", "-c:a", "libmp3lame", "-b:a", "192k",
        duckedPath,
      ], { timeout: 300_000 });
      if (!existsSync(duckedPath) || statSync(duckedPath).size < 1024) {
        throw new Error("Audio ducking failed — the ducked mix came out empty. The export was stopped rather than shipping unducked audio.");
      }
      audioPath = duckedPath;
      ctx.log.info({ amount: ducking.amount }, "[export] audio ducking applied (music lane)");
    }

    /* ── 2b: Resolve watermark image path ── */
    let watermarkPath: string | null = null;
    if (effectiveAddWatermark) {
      if (customWatermarkUrl?.startsWith("http")) {
        const wmExt = /\.(jpe?g)($|\?)/.test(customWatermarkUrl) ? ".jpg"
          : /\.webp($|\?)/.test(customWatermarkUrl) ? ".webp" : ".png";
        const wmDest = path.join(tmpDir, `bdv-wm-${exportId}${wmExt}`);
        tmpFiles.push(wmDest);
        try {
          await downloadToFile(customWatermarkUrl, wmDest);
          watermarkPath = wmDest;
          ctx.log.info({ bytes: statSync(wmDest).size }, "[export] custom watermark downloaded");
        } catch (wmErr) {
          ctx.log.warn({ err: String(wmErr) }, "[export] custom watermark download failed, falling back to default");
          watermarkPath = DEFAULT_WATERMARK;
        }
      } else {
        watermarkPath = DEFAULT_WATERMARK;
      }
      if (IS_DEV) ctx.log.info({ watermarkPath }, "[export][debug] watermark resolved");
    }

    /* ── 2c: Write ASS caption file if captions are active ── */
    let captionsAssPath: string | null = null;
    const captionsActive =
      captions &&
      captions.mode !== "none" &&
      (captions.lines.length > 0 || captions.showArtistName || captions.showSongTitle);

    if (captionsActive) {
      // Caption times are relative to clips (after any intro card).
      // For range exports we shift back by rangeRelativeStart so captions align with the trimmed output.
      // rangeRelativeStart already accounts for skipped intro/clips, so this covers all cases.
      const captionTimeOffset = (includeIntro ? introDuration : 0) - rangeRelativeStart;
      const assContent = buildAssContent(captions!, TARGET_W, TARGET_H, totalClipsDuration, captionTimeOffset);
      if (assContent.trim()) {
        captionsAssPath = path.join(tmpDir, `bdv-captions-${exportId}.ass`);
        tmpFiles.push(captionsAssPath);
        writeFileSync(captionsAssPath, assContent, "utf8");
        ctx.log.info(
          { captionsAssPath, lines: captions!.lines.length, mode: captions!.mode, captionTimeOffset },
          "[export] ASS captions file written",
        );
      }
    }

    /* ── 2d: Resolve branding watermark — it supplies the ARTWORK when a
       watermark is burned; whether one is burned is the export-time
       decision (effectiveAddWatermark) alone (stack400 lane 3). Before
       this, the default-on branding block overrode the Export tab's
       toggle, so no request from the editor could ever render clean. ── */
    const useBrandingWm = !!(branding?.watermark?.enabled) && effectiveAddWatermark;
    let brandingWmPath: string | null = null;
    if (useBrandingWm) {
      const bwm = branding!.watermark!;
      if (bwm.customLogoUrl?.startsWith("http")) {
        const wmExt2 = /\.(jpe?g)($|\?)/.test(bwm.customLogoUrl) ? ".jpg"
          : /\.webp($|\?)/.test(bwm.customLogoUrl) ? ".webp" : ".png";
        const bwmDest = path.join(tmpDir, `bdv-bwm-${exportId}${wmExt2}`);
        tmpFiles.push(bwmDest);
        try {
          await downloadToFile(bwm.customLogoUrl, bwmDest);
          brandingWmPath = bwmDest;
          ctx.log.info({ bytes: statSync(bwmDest).size }, "[export] branding custom logo downloaded");
        } catch (e) {
          ctx.log.warn({ err: String(e) }, "[export] branding logo failed, using BDV default");
          brandingWmPath = bwm.bdvWatermark !== false ? DEFAULT_WATERMARK : null;
        }
      } else if (bwm.bdvWatermark !== false) {
        brandingWmPath = DEFAULT_WATERMARK;
      }
    }
    // Branding artwork when the branding watermark is in play; otherwise
    // the legacy toggle's image (custom upload or the house default).
    const activeWmPath = useBrandingWm ? brandingWmPath : (effectiveAddWatermark ? watermarkPath : null);

    /* ── 2e: Download "image"/"watermark" overlay item sources (e.g. a user's logo
     *  placed via the structured overlay editor) so they can be burned in with
     *  the FFmpeg `overlay` filter — previously these were silently dropped. ── */
    const overlayImagePaths: (string | null)[] = [];
    if (Array.isArray(overlayItems)) {
      for (let i = 0; i < overlayItems.length; i++) {
        const ov = overlayItems[i]!;
        if ((ov.type === "image" || ov.type === "watermark") && ov.source?.startsWith("http")) {
          const ext = /\.(jpe?g)($|\?)/.test(ov.source) ? ".jpg"
            : /\.webp($|\?)/.test(ov.source) ? ".webp" : ".png";
          const dest = path.join(tmpDir, `bdv-ovimg-${exportId}-${i}${ext}`);
          tmpFiles.push(dest);
          try {
            await downloadToFile(ov.source, dest);
            overlayImagePaths[i] = dest;
            ctx.log.info({ idx: i, bytes: statSync(dest).size }, "[export] overlay image downloaded");
          } catch (e) {
            ctx.log.warn({ err: String(e), idx: i }, "[export] overlay image download failed, skipping");
            overlayImagePaths[i] = null;
          }
        } else {
          overlayImagePaths[i] = null;
        }
      }
    }

    /* ── 3: Plan FFmpeg input indices ── */
    exportStatus.ffmpegStage = "building render";
    // Clips fed to FFmpeg are the pre-normalized subset (only those overlapping the range).
    // Freeform layout: a leading gap before the very first rendered clip has no
    // previous clip to freeze on, so it's rendered as its own black lavfi segment
    // (mirrors the editor preview, which shows nothing until the first clip's
    // manual position is reached).
    const leadingGapSec = normalizedPaths.length > 0
      ? Math.max(0, gapsBefore[rangeFirstOrigIdx!] ?? 0)
      : 0;
    let nextIdx = 0;
    const introInputIdx = includeIntro ? nextIdx++ : -1;
    const leadGapInputIdx = leadingGapSec > 0 ? nextIdx++ : -1;
    const clipBaseIdx   = nextIdx;
    nextIdx += normalizedPaths.length;           // only selected/normalized clips
    const outroInputIdx = includeOutro ? nextIdx++ : -1;
    const audioInputIdx = audioPath ? nextIdx++ : -1;
    const wmInputIdx    = activeWmPath ? nextIdx++ : -1;
    // One FFmpeg input per successfully-downloaded overlay image, index-aligned with overlayItems.
    const overlayImgInputIdx: number[] = overlayImagePaths.map((p) => (p ? nextIdx++ : -1));
    // Display width the filter graph scales each overlay image to,
    // index-aligned with overlayItems (0 = no image input for that
    // item). Hoisted so the feed pre-scale below (§4.6) uses the exact
    // width the graph targets — one source of truth for the display
    // size, mirroring wmDisplayWidth for the watermark (§3b/§4.5).
    // ov.size is a 5–90% width, matching the live preview's clamp
    // (OverlayLayer.tsx).
    const overlayImgWidths: number[] = overlayImagePaths.map((p, i) => {
      if (!p) return 0;
      const widthPct = Math.max(5, Math.min(90, overlayItems![i]!.size ?? 20));
      return Math.round(TARGET_W * (widthPct / 100));
    });

    /* ── 3b: Build video filter_complex ── */
    // Clips are already normalized to target resolution/fps/codec — no scale filter needed.
    const filterParts: string[] = [];

    // Resolve overlay effects helpers (used for wmAlpha override + filter injection below)
    const overlayEffectsArr: string[] = Array.isArray(overlayEffects) ? overlayEffects : [];
    const overlayIntensityMap: Record<string, number> =
      overlayEffectIntensity && typeof overlayEffectIntensity === "object" && !Array.isArray(overlayEffectIntensity)
        ? (overlayEffectIntensity as Record<string, number>)
        : {};
    // When Animated Waveform is active the audio stream is routed through the
    // filter_complex via asplit; this label tracks the filter_complex audio output
    // so the -map and -af sections below can switch accordingly.
    let audioOutputFcLabel: string | null = null;

    // Reset timestamps for each normalized clip. Freeform-layout gaps BETWEEN clips
    // are represented by padding the PRECEDING clip with a frozen copy of its last
    // frame (tpad), mirroring the editor preview's "hold last frame during gap"
    // behavior — gapsBefore[nextOrigIdx] becomes trailing padding on this clip.
    for (let i = 0; i < normalizedPaths.length; i++) {
      const nextOrigIdx = i + 1 < normalizedPaths.length ? selectedClipOrigIndices[i + 1]! : -1;
      const gap = nextOrigIdx >= 0 ? (gapsBefore[nextOrigIdx] ?? 0) : 0;
      const padSuffix = gap > 0 ? `,tpad=stop_mode=clone:stop_duration=${gap.toFixed(3)}` : "";
      filterParts.push(`[${clipBaseIdx + i}:v]setpts=PTS-STARTPTS${padSuffix}[v${i}]`);
    }

    // Leading gap before the very first rendered clip: no previous clip exists to
    // freeze on, so hold a plain black frame instead (mirrors the editor preview,
    // which shows nothing until the first clip's manual position is reached).
    if (leadGapInputIdx >= 0) {
      filterParts.push(`[${leadGapInputIdx}:v]setpts=PTS-STARTPTS[leadgap]`);
    }

    // Intro card with optional drawtext (lavfi color source, already at target res)
    if (introInputIdx >= 0) {
      const dt = buildCardDrawtext(branding!.introCard as IntroConfig, TARGET_W, TARGET_H);
      filterParts.push(`[${introInputIdx}:v]${dt}[intro_card]`);
    }

    // Outro card with optional drawtext
    if (outroInputIdx >= 0) {
      const dt = buildOutroDrawtext(branding!.outroCard as OutroConfig, TARGET_W, TARGET_H);
      filterParts.push(`[${outroInputIdx}:v]${dt}[outro_card]`);
    }

    // ── Xfade map: transition name → FFmpeg xfade transition ──
    const XFADE_MAP: Record<string, string> = {
      "Crossfade":    "fade",
      "Fade to Black":"fadeblack",
      "Slide":        "slideleft",
      "Whip Pan":     "slideright",
      "Zoom":         "zoomin",
      "Blur Dissolve":"hblur",
      "Flash":        "fadewhite",
      "Glitch":       "pixelize",
      "Light Leak":   "fadewhite",
      "Spin":         "circlecrop",
    };

    const activeTransitions = Array.isArray(clipTransitions) ? clipTransitions : null;
    const hasAnyXfade = activeTransitions !== null &&
      normalizedPaths.length > 1 &&
      selectedClipOrigIndices.some((origIdx, j) =>
        j > 0 && activeTransitions[origIdx] != null && activeTransitions[origIdx]!.type !== "Cut",
      );

    // Build clip chain — either incremental xfade or plain concat between selected clips
    if (hasAnyXfade) {
      let chainLabel = "v0";
      let accDuration = effectiveClipDurations[selectedClipOrigIndices[0]!]!;
      for (let j = 1; j < normalizedPaths.length; j++) {
        const origIdx  = selectedClipOrigIndices[j]!;
        const trans    = activeTransitions![origIdx] ?? null;
        const clipDur  = effectiveClipDurations[origIdx]!;
        const isLast   = j === normalizedPaths.length - 1;
        const outLabel = isLast ? "vclips" : `vxf${j}`;
        if (trans && trans.type !== "Cut") {
          const xft      = XFADE_MAP[trans.type] ?? "fade";
          const transDur = Number(Math.min(trans.duration, accDuration * 0.8, clipDur * 0.8).toFixed(3));
          const offset   = Number(Math.max(0, accDuration - transDur).toFixed(3));
          filterParts.push(`[${chainLabel}][v${j}]xfade=transition=${xft}:duration=${transDur}:offset=${offset}[${outLabel}]`);
          accDuration = offset + clipDur;
        } else {
          filterParts.push(`[${chainLabel}][v${j}]concat=n=2:v=1:a=0[${outLabel}]`);
          accDuration += clipDur;
        }
        chainLabel = outLabel;
      }
      if (normalizedPaths.length === 1) {
        filterParts.push(`[v0]copy[vclips]`);
      }
    }

    // Assemble intro / clip-chain / outro → vconcat
    let workLabel = "vconcat";
    if (hasAnyXfade) {
      const outerSegs: string[] = [];
      if (introInputIdx >= 0) outerSegs.push("[intro_card]");
      if (leadGapInputIdx >= 0) outerSegs.push("[leadgap]");
      outerSegs.push("[vclips]");
      if (outroInputIdx >= 0) outerSegs.push("[outro_card]");
      if (outerSegs.length === 1) {
        filterParts.push(`[vclips]copy[vconcat]`);
      } else {
        filterParts.push(`${outerSegs.join("")}concat=n=${outerSegs.length}:v=1:a=0[vconcat]`);
      }
    } else {
      const segments: string[] = [];
      if (introInputIdx >= 0) segments.push("[intro_card]");
      if (leadGapInputIdx >= 0) segments.push("[leadgap]");
      for (let i = 0; i < normalizedPaths.length; i++) segments.push(`[v${i}]`);
      if (outroInputIdx >= 0) segments.push("[outro_card]");
      filterParts.push(`${segments.join("")}concat=n=${segments.length}:v=1:a=0[vconcat]`);
    }

    // ── Global Auto AI effects (color grade, film grain, glow, blur, vignette,
    //    B&W, neon glow, VHS, cinematic bars, etc.) — translated via the shared
    //    buildEffectStack in effects-ffmpeg.ts. Animated overlays
    //    (Smoke/Rain/Sparks/etc.) are intentionally not in this map and stay
    //    preview-only. ──
    if (Array.isArray(effects) && effects.length > 0) {
      const effectStack = buildEffectStack(effects, effectiveDuration);
      if (effectStack.filter) {
        filterParts.push(`[${workLabel}]${effectStack.filter}[veffects]`);
        workLabel = "veffects";
        ctx.log.info({
          applied: effectStack.applied,
          unsupported: effectStack.unsupported,
          conflict: effectStack.conflict,
        }, "[export] effects filter chain applied");
      }
    }

    // ── Adjustment lane (Stack 5 #6): windowed grade/effects over the cut,
    //    applied right after the global effects stack (see lane-export.ts).
    if (Array.isArray(adjustmentItems) && adjustmentItems.length > 0) {
      const adj = buildAdjustmentGraph(adjustmentItems, workLabel, effectiveDuration);
      for (const frag of adj.fragments) filterParts.push(frag);
      if (adj.applied > 0) {
        workLabel = adj.outLabel;
        ctx.log.info({ adjustmentClips: adj.applied }, "[export] adjustment lane applied");
      }
    }

    // Title overlay drawtext chain (artist name + song title in lower-left)
    const titleFilters = buildTitleFilters(
      branding?.titleOverlay as TitleConfig | undefined ?? null,
      TARGET_W, TARGET_H, effectiveDuration,
    );
    for (let i = 0; i < titleFilters.length; i++) {
      const nextLabel = `vtitle${i}`;
      filterParts.push(`[${workLabel}]${titleFilters[i]}[${nextLabel}]`);
      workLabel = nextLabel;
    }

    // ── Structured overlay items: drawtext (text/lower-third), drawbox (color),
    //    and overlay (image/watermark — e.g. a user-uploaded logo) ──
    if (Array.isArray(overlayItems) && overlayItems.length > 0) {
      // Margins scale with the shorter frame dimension so text/logo placement stays
      // proportionally consistent across all export aspect ratios (was fixed px).
      const shortDim = Math.min(TARGET_W, TARGET_H);
      const em = Math.round(shortDim * 0.028);  // edge margin (was 30/50px)
      const bm = Math.round(shortDim * 0.074);  // bottom margin (was 80px)
      const OVERLAY_POS: Record<string, { x: string; y: string }> = {
        "top-left":     { x: `${em}`,           y: `${em}` },
        "top-center":   { x: "(w-text_w)/2",    y: `${em}` },
        "top-right":    { x: `w-text_w-${em}`,  y: `${em}` },
        "center-left":  { x: `${em}`,           y: "(h-text_h)/2" },
        "center":       { x: "(w-text_w)/2",    y: "(h-text_h)/2" },
        "center-right": { x: `w-text_w-${em}`,  y: "(h-text_h)/2" },
        "bottom-left":  { x: `${em}`,           y: `h-text_h-${bm}` },
        "bottom-center":{ x: "(w-text_w)/2",    y: `h-text_h-${bm}` },
        "bottom-right": { x: `w-text_w-${em}`,  y: `h-text_h-${bm}` },
      };
      // Same corner anchors expressed for the `overlay` filter, where W/H are the
      // main video dims and w/h are the overlay (image) dims.
      const IMG_OVERLAY_POS: Record<string, { x: string; y: string }> = {
        "top-left":     { x: `${em}`,          y: `${em}` },
        "top-center":   { x: "(W-w)/2",        y: `${em}` },
        "top-right":    { x: `W-w-${em}`,      y: `${em}` },
        "center-left":  { x: `${em}`,          y: "(H-h)/2" },
        "center":       { x: "(W-w)/2",        y: "(H-h)/2" },
        "center-right": { x: `W-w-${em}`,      y: "(H-h)/2" },
        "bottom-left":  { x: `${em}`,          y: `H-h-${bm}` },
        "bottom-center":{ x: "(W-w)/2",        y: `H-h-${bm}` },
        "bottom-right": { x: `W-w-${em}`,      y: `H-h-${bm}` },
      };
      /* ── Motion graphics → ffmpeg: parse the CSS animation name/duration from
       * motionCss and generate animated drawtext expressions. Approximations —
       * scale/rotate/blur can't be done in drawtext, so we do fade + slide,
       * which reads as the same entrance energy in the export. ── */
      function motionExpr(motionCss: string | undefined, startSec: number, baseX: string, baseY: string): { x: string; y: string; alpha: string } {
        if (!motionCss) return { x: baseX, y: baseY, alpha: "1" };
        const m = motionCss.match(/(mg-[a-z-]+)\s+([\d.]+)s/);
        if (!m) return { x: baseX, y: baseY, alpha: "1" };
        const name = m[1]!;
        const dur = Math.max(0.2, Math.min(2.0, parseFloat(m[2]!)));
        const t = `(t-${startSec.toFixed(3)})`;
        const prog = `min(1\\,max(0\\,${t}/${dur.toFixed(2)}))`; // 0→1 over duration
        const fadeIn = `min(1\\,${t}/0.35)`; // quick fade
        switch (name) {
          case "mg-slide-up":
          case "mg-fade-up":
            return {
              x: baseX,
              y: `'${baseY}+48*(1-${prog})'`.replace(/^'|'$/g, ""),
              alpha: fadeIn,
            };
          case "mg-kinetic-slam":
            return { x: baseX, y: baseY, alpha: `'min(1\\,${t}/0.25)'`.replace(/^'|'$/g, "") };
          case "mg-bar-slide":
            return {
              x: `'${baseX}-W*(1-${prog})'`.replace(/^'|'$/g, ""),
              y: baseY,
              alpha: fadeIn,
            };
          case "mg-zoom-flash":
            // fade in then out
            return { x: baseX, y: baseY, alpha: `'if(lt(${t}\\,${dur.toFixed(2)})\\,${fadeIn}\\,max(0\\,1-(${t}-${dur.toFixed(2)})/0.4))'`.replace(/^'|'$/g, "") };
          case "mg-whoosh-wipe":
            return {
              x: `'${baseX}-W*1.2+W*2.4*${prog}'`.replace(/^'|'$/g, ""),
              y: baseY,
              alpha: `'if(between(${t}\\,0\\,${dur.toFixed(2)})\\,1\\,0)'`.replace(/^'|'$/g, ""),
            };
          default:
            // mg-typewriter, mg-gold-shimmer, mg-bell-ring, mg-sub-pulse,
            // mg-crown-reveal, mg-sparkle, mg-blink-caret → simple fade
            return { x: baseX, y: baseY, alpha: fadeIn };
        }
      }

      let ovIdx = 0;
      for (const ov of overlayItems) {
        const enableClause = (typeof ov.startSec === "number" && typeof ov.endSec === "number")
          ? `enable='between(t\\,${ov.startSec.toFixed(3)}\\,${ov.endSec.toFixed(3)})'`
          : "";
        const nextLabel = `vov${ovIdx}`;

        if (ov.type === "text" || ov.type === "lower-third") {
          if (!ov.content?.trim()) { ovIdx++; continue; }
          const pos   = OVERLAY_POS[ov.position ?? "bottom-center"] ?? OVERLAY_POS["bottom-center"]!;
          const fs    = ov.fontSize ?? (ov.type === "lower-third" ? 36 : 40);
          const fc    = ov.textColor ?? "#FFFFFF";
          const baseAlpha = (ov.opacity ?? 1.0);
          const bg    = ov.type === "lower-third"
            ? `:box=1:boxcolor=black@0.65:boxborderw=12`
            : `:borderw=3:bordercolor=0x000000`;
          const txt   = escapeDrawtext(ov.content);
          // Motion graphics: animate x/y/alpha from motionCss
          const startSec = typeof ov.startSec === "number" ? ov.startSec : 0;
          const motion = motionExpr(ov.motionCss, startSec, pos.x, pos.y);
          // Combine base opacity with motion alpha
          const alphaExpr = motion.alpha === "1"
            ? baseAlpha.toFixed(2)
            : `'${baseAlpha.toFixed(2)}*(${motion.alpha})'`;
          filterParts.push(
            `[${workLabel}]drawtext=fontfile='${SANS_BOLD}':text='${txt}':${enableClause}` +
            `:x=${motion.x}:y=${motion.y}:fontsize=${fs}:fontcolor=${fc}@${alphaExpr}${bg}[${nextLabel}]`,
          );
          workLabel = nextLabel;
        } else if (ov.type === "color") {
          const col   = (ov.color ?? "#000000").replace("#", "0x");
          const alpha = (ov.opacity ?? 0.4).toFixed(2);
          filterParts.push(
            `[${workLabel}]drawbox=${enableClause}:x=0:y=0:w=iw:h=ih:color=${col}@${alpha}:t=fill[${nextLabel}]`,
          );
          workLabel = nextLabel;
        } else if (ov.type === "image" || ov.type === "watermark") {
          const imgIdx = overlayImgInputIdx[ovIdx] ?? -1;
          if (imgIdx < 0) { ovIdx++; continue; } // source missing/failed to download
          const pos     = IMG_OVERLAY_POS[ov.position ?? "bottom-right"] ?? IMG_OVERLAY_POS["bottom-right"]!;
          // Display width hoisted at §3 (overlayImgWidths) so the §4.6
          // feed pre-scale targets the exact width this scale applies.
          const imgW     = overlayImgWidths[ovIdx] ?? 0;
          const alpha    = (ov.opacity != null ? ov.opacity / 100 : 1.0).toFixed(2);
          const scaledLabel = `ovimg${ovIdx}`;
          filterParts.push(`[${imgIdx}:v]scale=${imgW}:-2,format=rgba,colorchannelmixer=aa=${alpha}[${scaledLabel}]`);
          filterParts.push(
            `[${workLabel}][${scaledLabel}]overlay=${pos.x}:${pos.y}:format=auto${enableClause ? `:${enableClause}` : ""}[${nextLabel}]`,
          );
          workLabel = nextLabel;
        }
        // vignette, film-grain, light-leak, particles: too complex for drawtext/overlay
        // to replicate the CSS preview faithfully — intentionally skipped in export.
        ovIdx++;
      }
    }

    // ── Light Leaks overlay: warm-tinted semi-transparent drawbox ──
    // Approximates the CSS Light Leaks effect at the user-configured intensity.
    if (overlayEffectsArr.includes("Light Leaks")) {
      const leakOpacity = ((overlayIntensityMap["Light Leaks"] ?? 20) / 100).toFixed(2);
      filterParts.push(
        `[${workLabel}]drawbox=x=0:y=0:w=iw:h=ih:color=0xFF7733@${leakOpacity}:t=fill[vleak]`,
      );
      workLabel = "vleak";
      ctx.log.info({ leakOpacity }, "[export] light leaks overlay injected");
    }

    // ── Lens Flare overlay: anamorphic-style horizontal streak + hotspot ──
    // Approximates a cinematic lens flare: a soft horizontal light streak
    // across the upper third plus a bright hotspot. Intensity scales opacity.
    if (overlayEffectsArr.includes("Lens Flare")) {
      const flareOpacity = ((overlayIntensityMap["Lens Flare"] ?? 20) / 100).toFixed(2);
      const streakY = Math.round(TARGET_H * 0.32);
      const streakH = Math.max(2, Math.round(TARGET_H * 0.008));
      const hotX = Math.round(TARGET_W * 0.72);
      const hotY = Math.round(TARGET_H * 0.28);
      const hotSize = Math.round(Math.min(TARGET_W, TARGET_H) * 0.06);
      filterParts.push(
        `[${workLabel}]drawbox=x=0:y=${streakY}:w=iw:h=${streakH}:color=0xFFF4E0@${flareOpacity}:t=fill,` +
        `drawbox=x=${hotX - hotSize}:y=${hotY - hotSize}:w=${hotSize * 2}:h=${hotSize * 2}:color=0xFFFFFF@${flareOpacity}:t=fill,` +
        `boxblur=lr=${Math.round(hotSize / 2)}:lp=${Math.round(hotSize / 4)}[vflare]`,
      );
      workLabel = "vflare";
      ctx.log.info({ flareOpacity }, "[export] lens flare overlay injected");
    }

    // ── Animated Waveform overlay: audio-driven showwaves at bottom of frame ──
    // The audio stream must be split via asplit before referencing it in the
    // filter_complex. Without asplit, FFmpeg throws a "stream already used" error
    // when the same audio input appears both inside filter_complex (for showwaves)
    // and in a direct `-map audioInputIdx:a` outside it. asplit forks the stream:
    // [audiofmap] → audio output map, [audiowave] → showwaves visualization.
    // All audio filters (atrim/afade/loop) are inlined in filter_complex here
    // (not via -af) because FFmpeg forbids combining -af with a stream already
    // mapped from a complex filtergraph (exit 234).
    if (overlayEffectsArr.includes("Animated Waveform") && !audioPath) {
      ctx.log.warn(
        { overlayEffects: overlayEffectsArr, audioUrl: audioUrl?.slice(0, 80) ?? null },
        "[export] Animated Waveform overlay is active but no audio was resolved — waveform will be skipped. " +
        "Ensure audio source is not 'none' and a valid audio URL is forwarded to the export request.",
      );
    }
    if (overlayEffectsArr.includes("Animated Waveform") && audioPath && audioInputIdx >= 0) {
      const waveOpacity = ((overlayIntensityMap["Animated Waveform"] ?? 20) / 100).toFixed(2);
      const waveH       = Math.round(TARGET_H * 0.08);   // ~8% of frame height
      const wavePosY    = TARGET_H - waveH - Math.round(TARGET_H * 0.06);

      // Build audio filter chain to inline in filter_complex for the waveform path.
      // FFmpeg forbids combining -af with a stream mapped from filter_complex, so
      // all audio filters must live here. atrim duration = effectiveDuration +
      // rangeRelativeStart so there is enough audio for the output-side -ss seek
      // to consume and still leave a full effectiveDuration of audio in the output.
      const wfAtrimDur = (effectiveDuration + rangeRelativeStart).toFixed(3);
      const wfAudioParts: string[] = [];
      if (loopAudio) {
        wfAudioParts.push(`aloop=loop=-1:size=2147483647`);
        wfAudioParts.push(`atrim=duration=${wfAtrimDur}`);
        wfAudioParts.push(`asetpts=PTS-STARTPTS`);
      } else if (matchVideoLength) {
        wfAudioParts.push(`atrim=duration=${wfAtrimDur}`);
        wfAudioParts.push(`asetpts=PTS-STARTPTS`);
      }
      if (fadeAudioInSec > 0) {
        // Start the fade-in at rangeRelativeStart (not 0) so that after the
        // output-side -ss seek discards the first rangeRelativeStart seconds,
        // the user hears the full fade-in from the very beginning of the output.
        // For full-video exports rangeRelativeStart=0, so this is a no-op there.
        const wfFadeInStart = rangeRelativeStart;
        wfAudioParts.push(`afade=t=in:st=${wfFadeInStart.toFixed(3)}:d=${fadeAudioInSec.toFixed(3)}`);
      }
      if (fadeAudioOutSec > 0 && effectiveDuration > fadeAudioOutSec * 2) {
        // Fade-out st is adjusted for the pre-seek window so it lands at the
        // correct moment after the output-side -ss rangeRelativeStart seek.
        const wfFadeOutStart = Math.max(0, effectiveDuration + rangeRelativeStart - fadeAudioOutSec);
        wfAudioParts.push(`afade=t=out:st=${wfFadeOutStart.toFixed(3)}:d=${fadeAudioOutSec.toFixed(3)}`);
      }

      // asplit → [audiofmap] (output branch) + [audiowave] (showwaves)
      filterParts.push(`[${audioInputIdx}:a]asplit=2[audiofmap][audiowave]`);
      if (wfAudioParts.length > 0) {
        filterParts.push(`[audiofmap]${wfAudioParts.join(",")}[audioout_fc]`);
        audioOutputFcLabel = "audioout_fc";
      } else {
        audioOutputFcLabel = "audiofmap";
      }

      filterParts.push(
        `[audiowave]showwaves=s=${TARGET_W}x${waveH}:mode=line:rate=${TARGET_FPS}:colors=white[waveraw]`,
      );
      filterParts.push(
        `[waveraw]colorkey=color=0x000000:similarity=0.15:blend=0.0,format=rgba,colorchannelmixer=aa=${waveOpacity}[wavefinal]`,
      );
      filterParts.push(
        `[${workLabel}][wavefinal]overlay=0:${wavePosY}:format=auto[vwaved]`,
      );
      workLabel = "vwaved";
      ctx.log.info({ waveOpacity, waveH, wavePosY, audioOutputFcLabel }, "[export] animated waveform overlay injected");
    }

    // ── Watermark overlay — applied LAST so it is the topmost visual layer.
    // Nothing is composited on top of it after this point. ──
    // Hoisted so the feed pre-scale below (§4.5) uses the exact width the
    // graph scales to — one source of truth for the display size.
    let wmDisplayWidth = 0;
    if (wmInputIdx >= 0 && activeWmPath) {
      const bwm = useBrandingWm ? branding!.watermark : null;
      // Size as a % of TARGET_W so the logo occupies a consistent relative footprint
      // across all export aspect ratios/resolutions.
      const wmSizeMap: Record<string, number> = { small: 0.10, medium: 0.15, large: 0.20 };
      const wmW = bwm
        ? Math.round(TARGET_W * (wmSizeMap[bwm.size] ?? 0.15))
        : Math.round(TARGET_W * (wmSizeMap[watermarkSize] ?? 0.15));
      wmDisplayWidth = wmW;
      // If "Logo / Watermark" is in overlayEffects with an explicit intensity, use that
      // alpha so the burned watermark matches the editor overlay panel at that opacity.
      const wmOverlayIntensityVal = overlayIntensityMap["Logo / Watermark"] ?? overlayIntensityMap["Watermark"];
      const wmAlpha = wmOverlayIntensityVal != null
        ? (wmOverlayIntensityVal / 100).toFixed(2)
        : bwm
        ? ({ low: "0.30", medium: "0.60", high: "0.90" }[bwm.opacity] ?? "0.60")
        : "0.90";
      // Legacy margin is stored as px at a 1000px-reference shorter dimension (same
      // reference the preview's WatermarkEffect uses), converted to a %-of-resolution
      // fraction; branding watermark keeps its existing fixed 2.2% margin.
      const wmPos = bwm
        ? buildWmPos(bwm.position, TARGET_W, TARGET_H)
        : buildWmPos(watermarkPosition, TARGET_W, TARGET_H, watermarkMargin / 1000);
      filterParts.push(`[${wmInputIdx}:v]scale=${wmW}:-2,format=rgba,colorchannelmixer=aa=${wmAlpha}[wm]`);
      filterParts.push(`[${workLabel}][wm]overlay=${wmPos}:format=auto[vwmed]`);
      workLabel = "vwmed";
    }

    // Rename workLabel → vout
    if (workLabel !== "vout") {
      filterParts.push(`[${workLabel}]copy[vout]`);
    }

    /* ── 3c: Inject ASS subtitle filter if captions were written ── */
    let voutLabel = "vout";
    if (captionsAssPath) {
      const escapedPath = captionsAssPath
        .replace(/\\/g, "\\\\")
        .replace(/:/g, "\\:")
        .replace(/'/g, "\\'");
      filterParts.push(`[vout]subtitles='${escapedPath}'[vfinal]`);
      voutLabel = "vfinal";
      ctx.log.info({ voutLabel, escapedPath }, "[export] ASS subtitle filter injected");
    }

    const filterComplex = filterParts.join(";");

    /* ── 4: Build audio filter chain ── */
    const audioFilterParts: string[] = [];
    if (audioPath) {
      if (loopAudio) {
        audioFilterParts.push(`aloop=loop=-1:size=2147483647`);
        audioFilterParts.push(`atrim=duration=${effectiveDuration.toFixed(3)}`);
        audioFilterParts.push(`asetpts=PTS-STARTPTS`);
      } else if (matchVideoLength) {
        // "Match video length" (studio default): trim the audio so it never plays
        // past the video. No looping — a shorter track simply ends and the rest is silent.
        audioFilterParts.push(`atrim=duration=${effectiveDuration.toFixed(3)}`);
        audioFilterParts.push(`asetpts=PTS-STARTPTS`);
      }
      if (fadeAudioInSec > 0) {
        audioFilterParts.push(`afade=t=in:st=0:d=${fadeAudioInSec.toFixed(3)}`);
      }
      if (fadeAudioOutSec > 0 && effectiveDuration > fadeAudioOutSec * 2) {
        const fadeOutStart = Math.max(0, effectiveDuration - fadeAudioOutSec);
        audioFilterParts.push(`afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeAudioOutSec.toFixed(3)}`);
      }
    }

    /* ── 4.5: Watermark feed pre-scale (stack700 export-memory) ──────
     * The watermark enters the render as a `-loop 1` still input, and
     * the filter graph scales it to wmDisplayWidth — but decoded frames
     * QUEUE ahead of that scale filter at the SOURCE's full size. The
     * house mark is 1600×1600, so every queued RGBA frame costs
     * ~10 MB, and the still decoder runs far ahead of the single-
     * threaded encoder: bisecting the gate re-run #3 pass-A graph
     * locally put the watermark leg at ~109 MB of ffmpeg's 262 MB
     * peak (encode-only 119 MB; +effects 153 MB; +watermark 262 MB).
     * That queue is the margin that carried Node's ~280 MB baseline +
     * ffmpeg over the 512 MB container line and killed the container
     * seconds after "pass A starting" — RSS reaches its plateau
     * within the first seconds of the spawn (measured), and the
     * memory watchdog cannot see it (it samples only this process,
     * never children). Feeding the graph a copy already at display
     * width makes the in-graph scale an exact identity — output is
     * byte-identical (md5-verified locally against the full-size
     * feed) — and drops the measured peak to ~205 MB. Best-effort:
     * any failure here feeds the original image; the render itself
     * is never put at risk for a memory optimisation.
     *
     * IDENTITY GATE (stack700 watermark-png-gate) — only PNG sources
     * are pre-scaled, the §4.6 discipline applied to this leg. The
     * byte-identity above was proven for PNG sources; the watermark
     * leg also accepts lossy sources — the dark house mark itself is
     * WebP (bdv-watermark.webp) and custom logos download as .jpg /
     * .webp (§2b/§2d) — and for those the in-graph scaler negotiates
     * a different intermediate format than a standalone pre-scale,
     * so the pre-scaled render DRIFTS from today's bytes (md5-
     * verified locally on the actual dark mark: full-size feed and
     * pre-scaled feed produce different output; the PNG light mark
     * is byte-identical). Lossy sources therefore keep the full-size
     * feed EXACTLY — the pre-stack700 render path, no output change —
     * and the skip is logged so the residual memory exposure (the
     * dark mark's queue leg) stays visible rather than silently
     * trading quality for headroom.
     *
     * DARK-MARK SWAP (owner ruling, Oct 29) — that residual is now
     * closed for the house dark mark: §2 feeds it as
     * bdv-watermark-dark.png, a PNG re-encode carrying the WebP's
     * exact decoded pixels (raw RGBA dumps byte-identical), so this
     * gate admits it and dark branded exports pre-scale like light
     * ones (measured encoder peak 270→215 MB). The swap's own cost —
     * the rendered mark shifts ≤20/255 per channel inside its box,
     * because feeding PNG vs WebP negotiates the in-graph scaler
     * path — was measured, reported, and accepted by the owner. The
     * gate still guards the remaining lossy sources (custom .jpg /
     * .webp logos), whose full-size feed is unchanged. */
    let wmFeedPath: string | null = activeWmPath;
    if (wmInputIdx >= 0 && activeWmPath && wmDisplayWidth > 0) {
      const wmCodec = await probeStillImageCodec(activeWmPath);
      if (wmCodec !== "png") {
        ctx.log.info(
          { wmCodec: wmCodec || "unknown" },
          "[export] watermark not pre-scaled — source format outside the byte-identical class (feeding full-size)",
        );
      } else {
        const scaledWmPath = path.join(tmpDir, `bdv-wm-feed-${exportId}.png`);
        try {
          await execFileAsync(
            "ffmpeg",
            ["-y", "-i", activeWmPath, "-vf", `scale=${wmDisplayWidth}:-2`, "-pix_fmt", "rgba", scaledWmPath],
            { timeout: 30_000 },
          );
          tmpFiles.push(scaledWmPath);
          wmFeedPath = scaledWmPath;
          ctx.log.info({ wmDisplayWidth }, "[export] watermark pre-scaled to display width for the render feed");
        } catch (e) {
          ctx.log.warn({ err: String(e) }, "[export] watermark pre-scale failed — feeding the full-size image (render unaffected)");
        }
      }
    }

    /* ── 4.6: Overlay image feed pre-scale (stack700 overlay-prescale) ──
     * The structured overlay images share the watermark's queue
     * mechanism (§4.5): each enters the render as a `-loop 1` still
     * input and is scaled inside the graph to its display width
     * (overlayImgWidths, §3), but decoded frames QUEUE ahead of that
     * scale filter at the SOURCE's full size — and overlay sources are
     * arbitrary user uploads, not a known house asset. A 4000×4000
     * logo queues ~64 MB per RGBA frame ahead of a scale down to a
     * few hundred px, stacked on the same pass-A spike the restart
     * hunt proved crosses the 512 MB container line (measured locally:
     * one 4000×4000 PNG logo loop alone peaks ffmpeg at ~545 MB;
     * pre-scaled, ~177 MB).
     *
     * IDENTITY GATE — only PNG sources are pre-scaled. Feeding a copy
     * already at display width makes the in-graph scale an identity
     * ONLY when the scaler sees the same working format in both
     * paths, and that is proven (md5, local ffmpeg) for PNG sources
     * in every encoding a logo carries (rgba, pal8, rgb24 all
     * reproduce the full-size render byte-for-byte). For JPEG and
     * WebP sources the in-graph scaler negotiates a different
     * intermediate format than a standalone pre-scale does, and BOTH
     * candidate chains (format-before-scale, format-after-scale)
     * produce different bytes than today's full-size render — so
     * lossy sources keep today's full-size feed EXACTLY (no output
     * change, no regression) until a chain proves identical for them;
     * the skip is logged so the residual exposure stays visible.
     * Best-effort per item: a probe or pre-scale failure feeds that
     * item's original image; the render itself is never put at risk
     * for a memory optimisation. */
    const overlayFeedPaths: (string | null)[] = [...overlayImagePaths];
    for (let i = 0; i < overlayImagePaths.length; i++) {
      const srcPath = overlayImagePaths[i];
      const feedW = overlayImgWidths[i] ?? 0;
      if (!srcPath || feedW <= 0) continue;
      // Probe failure → "" → the item feeds its original below
      // (fail-safe toward today's behavior).
      const srcCodec = await probeStillImageCodec(srcPath);
      if (srcCodec !== "png") {
        ctx.log.info(
          { idx: i, srcCodec: srcCodec || "unknown" },
          "[export] overlay image not pre-scaled — source format outside the byte-identical class (feeding full-size)",
        );
        continue;
      }
      const scaledOvPath = path.join(tmpDir, `bdv-ovimg-feed-${exportId}-${i}.png`);
      try {
        await execFileAsync(
          "ffmpeg",
          ["-y", "-i", srcPath, "-vf", `scale=${feedW}:-2`, "-pix_fmt", "rgba", scaledOvPath],
          { timeout: 30_000 },
        );
        tmpFiles.push(scaledOvPath);
        overlayFeedPaths[i] = scaledOvPath;
        ctx.log.info({ idx: i, feedW }, "[export] overlay image pre-scaled to display width for the render feed");
      } catch (e) {
        ctx.log.warn({ err: String(e), idx: i }, "[export] overlay image pre-scale failed — feeding the full-size image (render unaffected)");
      }
    }

    /* ── 5: Build FFmpeg args ── */
    // Input ordering: intro? → normalizedClips → outro? → audio? → watermark?
    const outputPath = path.join(tmpDir, `bdv-export-${exportId}.${outExt}`);
    tmpFiles.push(outputPath);

    const ffmpegArgs: string[] = [];
    // Bound FFmpeg's thread count: 7 simultaneous 1080x1920 inputs + xfade
    // filter graph OOMs small instances at the default thread count.
    ffmpegArgs.push("-threads", "2");

    // Intro lavfi color source (already at target size + fps)
    if (introInputIdx >= 0) {
      const bgColor = CARD_BG_HEX[branding!.introCard!.stylePreset] ?? "0x0a0a0a";
      ffmpegArgs.push("-f", "lavfi", "-i", `color=c=${bgColor}:s=${TARGET_W}x${TARGET_H}:d=${introDuration}:r=${TARGET_FPS}`);
    }
    // Leading-gap black lavfi source (freeform layout only, before the first clip)
    if (leadGapInputIdx >= 0) {
      ffmpegArgs.push("-f", "lavfi", "-i", `color=c=0x000000:s=${TARGET_W}x${TARGET_H}:d=${leadingGapSec.toFixed(3)}:r=${TARGET_FPS}`);
    }
    // Normalized clip inputs
    for (const np of normalizedPaths) {
      ffmpegArgs.push("-i", np);
    }
    // Outro lavfi color source
    if (outroInputIdx >= 0) {
      const bgColor = CARD_BG_HEX[branding!.outroCard!.stylePreset] ?? "0x0a0a0a";
      ffmpegArgs.push("-f", "lavfi", "-i", `color=c=${bgColor}:s=${TARGET_W}x${TARGET_H}:d=${outroDuration}:r=${TARGET_FPS}`);
    }
    // Audio (seek into the track first so it starts at the studio offset).
    // The output-side `-ss rangeRelativeStart` (below) handles aligning the
    // audio with the range-trimmed video — it applies to ALL output streams
    // simultaneously, including directly-mapped and filter_complex-mapped audio.
    // Do NOT add effectiveStart here; that would double-seek the audio.
    if (audioPath) {
      const audioSeekSec = audioStartSec ?? 0;
      if (audioSeekSec > 0) {
        ffmpegArgs.push("-ss", audioSeekSec.toFixed(3));
      }
      ffmpegArgs.push("-i", audioPath);
    }
    // Watermark still image (looped) — the §4.5 pre-scaled feed copy
    // when it exists, else the original image.
    if (wmInputIdx >= 0 && wmFeedPath) {
      ffmpegArgs.push("-loop", "1", "-i", wmFeedPath);
    }
    // Structured overlay images (e.g. a user-uploaded logo placed via the
    // overlay editor) — the §4.6 pre-scaled feed copy when it exists,
    // else the full-size download.
    for (let i = 0; i < overlayFeedPaths.length; i++) {
      const imgPath = overlayFeedPaths[i];
      if (imgPath) ffmpegArgs.push("-loop", "1", "-i", imgPath);
    }

    ffmpegArgs.push("-filter_complex", filterComplex);
    ffmpegArgs.push("-map", `[${voutLabel}]`);

    if (audioPath && audioInputIdx >= 0) {
      // When Animated Waveform is active the audio was split inside filter_complex;
      // map the filter_complex output label instead of the raw input stream.
      ffmpegArgs.push("-map", audioOutputFcLabel ? `[${audioOutputFcLabel}]` : `${audioInputIdx}:a`);
    }

    /* ── Bitrate budget: keep the final MP4 under Supabase's per-file ceiling ──
     * Supabase enforces a plan-level per-file size ceiling (50 MB on the free
     * tier). A bucket file_size_limit can only lower it, never raise it —
     * attempts to set it above the ceiling are rejected with 413, and a null
     * limit inherits the ceiling. A fixed CRF alone can blow past it (61 MB
     * observed for a 41 s export), so cap the video bitrate via VBV
     * (-maxrate/-bufsize) on Pass A (the actual x264 encode — Pass B only
     * stream-copies the video while muxing audio) to keep the final file
     * comfortably under 45 MB. CRF 18 still governs quality below the cap. */
    const EXPORT_MAX_BYTES = 45 * 1024 * 1024;
    const EXPORT_AUDIO_BPS = 192000; // must match the -b:a value below
    const EXPORT_OVERHEAD_BYTES = 2 * 1024 * 1024; // moov/faststart + container
    const exportVideoBudgetBytes = Math.max(
      1,
      EXPORT_MAX_BYTES - (EXPORT_AUDIO_BPS / 8) * effectiveDuration - EXPORT_OVERHEAD_BYTES,
    );
    const exportMaxVideoKbps = Math.floor(
      ((exportVideoBudgetBytes * 8) / Math.max(1, effectiveDuration)) / 1000,
    );
    ctx.log.info(
      { exportMaxVideoKbps, effectiveDuration: effectiveDuration.toFixed(2) },
      "[export] final video bitrate budget",
    );

    ffmpegArgs.push(
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "22",
      "-maxrate", `${exportMaxVideoKbps}k`,
      "-bufsize", `${exportMaxVideoKbps * 2}k`,
      "-pix_fmt", "yuv420p",
    );

    if (audioPath) {
      // When waveform is active, audio is mapped from filter_complex ([audiofmap]/
      // [audioout_fc]). FFmpeg forbids combining -af (simple filter) with a stream
      // that already comes from a complex filtergraph — the filters were already
      // inlined in filter_complex above. Only apply -af for the non-waveform path.
      if (!audioOutputFcLabel && audioFilterParts.length > 0) {
        ffmpegArgs.push("-af", audioFilterParts.join(","));
      }
      ffmpegArgs.push("-c:a", "aac", "-b:a", "192k");
    } else {
      ffmpegArgs.push("-an");
    }

    // Seek to range-relative start within the concat output, cap at effective duration.
    if (rangeRelativeStart > 0) {
      ffmpegArgs.push("-ss", rangeRelativeStart.toFixed(3));
    }
    ffmpegArgs.push("-t", effectiveDuration.toFixed(3));

    ffmpegArgs.push("-movflags", "+faststart", "-y", outputPath);

    if (IS_DEV) {
      ctx.log.info({
        filterComplex,
        audioFilter: audioFilterParts.join(",") || "(none)",
        ffmpegCommand: `ffmpeg ${ffmpegArgs.map(a => a.includes(" ") ? `"${a}"` : a).join(" ")}`,
        selectedClips: selectedClipOrigIndices.map(i => `scene-${i+1}`),
        rangeRelativeStart: rangeRelativeStart.toFixed(3),
        effectiveDuration: effectiveDuration.toFixed(3),
      }, "[export][debug] FFmpeg command");
    }

    /* ── 5.5: Final pre-spawn existence check ──────────────────────────
     * Every concrete file FFmpeg is about to open, re-verified right
     * before spawning. Prepared/normalized files can theoretically vanish
     * between earlier checks and this point (e.g. an unexpected disk
     * cleanup); catching it here gives a specific, actionable error
     * instead of a raw FFmpeg exit-254 stderr dump.
     */
    const preSpawnInputs: { label: string; path: string }[] = [
      ...normalizedPaths.map((p, i) => ({
        label: `Scene ${selectedClipOrigIndices[i]! + 1} normalized clip`,
        path: p,
      })),
      ...(audioPath ? [{ label: "Audio track", path: audioPath }] : []),
      ...(wmInputIdx >= 0 && activeWmPath ? [{ label: "Watermark image", path: wmFeedPath ?? activeWmPath }] : []),
      ...overlayFeedPaths
        .map((p, i) => (p ? { label: `Overlay image #${i + 1}`, path: p } : null))
        .filter((x): x is { label: string; path: string } => x !== null),
      ...(captionsAssPath ? [{ label: "Caption/subtitle file", path: captionsAssPath }] : []),
    ];
    const missingInputs = preSpawnInputs.filter((f) => !existsSync(f.path));
    if (missingInputs.length > 0) {
      const detail = missingInputs.map((f) => `${f.label} (${f.path})`).join("; ");
      ctx.log.error({ missingInputs }, "[export] pre-spawn check found missing input(s) — aborting before FFmpeg");
      /* A missing file that lives under the workspace root is one of the
         server's OWN assets (the house watermark) — it was never part of
         the user's prepared session, and telling the user to re-prepare
         sends them in circles (lane 3: this exact misdiagnosis hid a
         watermark-path resolution failure). Name it as the server-side
         problem it is. */
      const missingServerAssets = missingInputs.filter((f) => f.path.startsWith(WORKSPACE_ROOT));
      if (missingServerAssets.length > 0) {
        const assetDetail = missingServerAssets.map((f) => `${f.label} (${f.path})`).join("; ");
        throw new Error(
          `Export blocked — a server-side asset is missing: ${assetDetail}. ` +
          `This is a problem with the site's own files, not with your project — re-preparing will not fix it. ` +
          `Please try again later; the team has been notified via the server logs.`,
        );
      }
      throw new Error(
        `Export blocked — ${missingInputs.length} input file${missingInputs.length !== 1 ? "s" : ""} ` +
        `disappeared right before rendering: ${detail}. This usually means the prepared session was ` +
        `cleaned up mid-export (e.g. by a duplicate export click). Click "Prepare Export Files Only" again, then export once.`,
      );
    }
    ctx.log.info({ inputCount: preSpawnInputs.length }, "[export] pre-spawn check passed — all inputs present");

    /* ── 6: Run FFmpeg in two passes (memory) ─────────────────────────
     * Render's 512MB instance OOM-killed the service during the old single
     * pass, which decoded + filtered + libx264-encoded 1080x1920 video AND
     * decoded/filtered/AAC-encoded the audio in one FFmpeg process. Split:
     *   Pass A (video only): stitched video → subtitles/watermark/effects/
     *     overlays → CRF 18 intermediate. No audio processing at all.
     *   Pass B (audio + mux): Pass-A intermediate + audio → -af audio chain,
     *     AAC encode, video stream-COPIED → final MP4. No x264, no decode.
     * Peak RSS becomes max(pass A, pass B) instead of both pipelines at once.
     * Pass A reuses the single-pass inputs + filter_complex verbatim (the
     * audio input stays present-but-unmapped, so filter_complex input indices
     * never shift). The range trim (-ss/-t) is applied in pass A exactly as
     * the single pass did; pass B bakes the identical audio window [R, D]
     * into -af via atrim=start (an output -ss in pass B would re-trim the
     * already-trimmed video). Exception: Animated Waveform's showwaves video
     * filter consumes the audio stream, so audio stays inside pass A for that
     * path and pass B is a pure remux. Each pass eagerly deletes its consumed
     * intermediate on success. */
    exportStatus.ffmpegStage = "combining";
    const isWaveformPath = !!audioOutputFcLabel;
    // Pro finishing codecs live in a QuickTime intermediate so Pass B's
    // stream-copy lands them in the final MOV untouched; h264 keeps the
    // legacy MP4 intermediate.
    const passAPath = path.join(tmpDir, `bdv-export-${exportId}-passA.${proCodec ? "mov" : "mp4"}`);
    tmpFiles.push(passAPath);

    // Shared per-pass failure diagnostics (mirrors the old single-pass behavior).
    const failPass = (
      passLabel: string,
      ffErr: unknown,
      passArgs: string[],
      checkInputs: { label: string; path: string }[],
    ): never => {
      const stderr = (ffErr as { stderr?: string }).stderr ?? "";
      const exitCode = (ffErr as { code?: number }).code ?? -1;
      const killed = (ffErr as { killed?: boolean }).killed ?? false;
      const signal = (ffErr as { signal?: string }).signal ?? null;
      exportStatus.ffmpegExitCode = exitCode;
      const stderrLines = stderr.split("\n").filter(Boolean);
      const stderrTail = stderrLines.slice(-20);
      exportStatus.stderrTail = stderrTail;

      ctx.log.error({
        pass: passLabel,
        exitCode,
        killed,
        signal,
        stderrTail: stderrTail.join("\n"),
        command: `ffmpeg ${passArgs.slice(0, 6).join(" ")} ...`,
      }, `[export] FFmpeg ${passLabel} failed`);

      // Find the most specific error line in stderr
      const errorLine = stderrLines
        .filter(l => l.includes("Error") || l.includes("error") || l.includes("Invalid") || l.includes("No such") || l.includes("failed"))
        .pop() ?? stderrTail.at(-1) ?? "";

      const baseMsg = ffErr instanceof Error ? ffErr.message : String(ffErr);

      // "No such file or directory" from FFmpeg means one of our own input
      // paths was bad or vanished — despite the pre-spawn check just above.
      // Name the exact missing file(s) here too, since a TOCTOU gap (file
      // deleted in the few ms between our check and FFmpeg's open()) is
      // still theoretically possible.
      const looksLikeMissingFile = /No such file or directory/i.test(errorLine || baseMsg);
      if (looksLikeMissingFile) {
        const stillMissing = checkInputs.filter((f) => !existsSync(f.path));
        const missingDetail = stillMissing.length > 0
          ? stillMissing.map((f) => `${f.label} (${f.path})`).join("; ")
          : "an input file that was present moments earlier but is now gone";
        throw Object.assign(
          new Error(
            `FFmpeg ${passLabel} couldn't find one of its input files: ${missingDetail}. This usually means the prepared ` +
            `session was cleaned up while this export was still running. Click "Prepare Export Files Only" again, then export once (avoid double-clicking Export).`,
          ),
          { ffmpegExitCode: exitCode, ffmpegStderr: stderr, stderrTail },
        );
      }

      throw Object.assign(new Error(`FFmpeg ${passLabel} failed (exit ${exitCode}): ${errorLine || baseMsg.slice(0, 200)}`), {
        ffmpegExitCode: exitCode,
        ffmpegStderr: stderr,
        stderrTail,
      });
    };

    const runPass = async (
      passLabel: string,
      passArgs: string[],
      checkInputs: { label: string; path: string }[],
      timeoutMs: number = FFMPEG_TIMEOUT_MS,
    ): Promise<void> => {
      try {
        const result = await execFileAsync("ffmpeg", passArgs, { timeout: timeoutMs });
        exportStatus.ffmpegExitCode = 0;
        if (IS_DEV && result.stderr) {
          ctx.log.info({ pass: passLabel, stderrTail: result.stderr.split("\n").slice(-10).join("\n") }, "[export] FFmpeg stderr tail");
        }
      } catch (ffErr: unknown) {
        failPass(passLabel, ffErr, passArgs, checkInputs);
      }
    };

    const eagerUnlink = (p: string, why: string): void => {
      try { unlinkSync(p); } catch { /* best-effort */ }
      const ti = tmpFiles.indexOf(p);
      if (ti >= 0) tmpFiles.splice(ti, 1);
      ctx.log.info({ file: path.basename(p) }, `[export] ${why} — intermediate released eagerly`);
    };

    /* ── Pass A: video-only encode ── */
    const fcIdx = ffmpegArgs.indexOf("-filter_complex");
    
    const passABase = ffmpegArgs.slice(0, fcIdx + 2);
    // Single-thread the big 1080x1920 Pass-A encode: x264's frame buffers scale
    // with thread count, and we are fighting for every MB on a 512MB instance.
    // (Output is bit-identical in quality settings; just slower.)
    const tIdx = passABase.indexOf("-threads");
    if (tIdx >= 0 && tIdx + 1 < passABase.length) passABase[tIdx + 1] = "1";
    const passAArgs: string[] = [
      // Bound the filter graph itself (stack600 rung 4): the decoder (above)
      // and the encoder (below) are already single-threaded, but the
      // -filter_complex graph defaulted to one thread per host core, and
      // every graph thread queues its own 1080x1920 frame buffers through
      // the effects chain — the last uncapped memory multiplier in this
      // spawn. Gate re-run #3's four deaths all landed exactly here: calm
      // Node heap (~0.33 ratio), no ffmpeg stderr or exit code, the whole
      // container gone at "pass A starting" — Node's ~280MB baseline plus
      // this spike over the 512MB container line. Serial filtering costs
      // time, not quality: the graph, CRF, preset, and bitrate budget are
      // all untouched.
      "-filter_complex_threads", "1",
      ...passABase, // inputs + "-filter_complex" + graph (indices preserved)
      "-map", `[${voutLabel}]`,
      ...(isWaveformPath ? ["-map", `[${audioOutputFcLabel}]`] : []),
      ...(proCodec
        ? [
            // Pro Finishing Door: ProRes 422 HQ / DNxHR HQ. Fixed-bitrate
            // finishing codecs — no CRF, no preset, and no VBV budget (that
            // budget exists to keep x264 under the old upload ceiling; the
            // final file rides R2, which has none). Pass B stream-copies
            // this encode into the final MOV, so the codec carries through.
            ...proVideoCodecArgs(quality.codec),
          ]
        : [
            "-c:v", "libx264",
            // OUTPUT-position -threads: this is what actually bounds the ENCODER.
            // (The "-threads 1" patched into passABase above sits before -i, so it
            // only throttles the decoder — libx264 was still spawning 1.5x host
            // cores and OOM-killing the 512MB instance within a minute of pass A.)
            "-threads", "1",
            "-preset", "ultrafast",
            // Quality dialog (Feature Wave 6): CRF is parameterized; 18 is the
            // legacy default. Normalize intermediates sit one generation above this.
            "-crf", String(deliveryCrf),
            // Bitrate budget (computed above): Pass A is the real x264 encode, so the
            // VBV cap must live here — not on the legacy single-pass ffmpegArgs,
            // which Pass A/B replaced. Pass B stream-copies this video, so the cap
            // carries through to the final MP4.
            "-maxrate", `${exportMaxVideoKbps}k`,
            "-bufsize", `${exportMaxVideoKbps * 2}k`,
            "-pix_fmt", "yuv420p",
          ]),
      "-video_track_timescale", "90000",
      ...(isWaveformPath
        ? ["-c:a", "aac", "-b:a", "192k"] // waveform audio already filtered inside filter_complex
        : ["-an"]),
      ...(rangeRelativeStart > 0 ? ["-ss", rangeRelativeStart.toFixed(3)] : []),
      "-t", effectiveDuration.toFixed(3),
      "-y", passAPath,
    ];
    ctx.log.info(
      { codec: quality.codec, crf: proCodec ? null : deliveryCrf, quality: quality.quality, resolution: quality.resolution, maxrateKbps: proCodec ? null : exportMaxVideoKbps, waveform: isWaveformPath, rangeStart: rangeRelativeStart.toFixed(3), duration: effectiveDuration.toFixed(3) },
      "[export] pass A (video) starting",
    );
    // Pass A is single-threaded 1080x1920 x264: on a throttled instance it can
    // run at ~0.05-0.1x realtime, so scale the timeout like the phase-1 steps
    // (10x media duration, 10-min floor) instead of the fixed 8 minutes —
    // otherwise our own timeout SIGTERM-kills a healthy encode near the end.
    const passATimeoutMs = Math.max(10 * 60 * 1000, effectiveDuration * 10 * 1000);
    await runPass("pass A (video)", passAArgs, preSpawnInputs, passATimeoutMs);
    if (!existsSync(passAPath)) throw new Error("FFmpeg pass A produced no output file");
    // Pass A consumed the phase-1 stitched intermediate — release it eagerly.
    for (const p of normalizedPaths) eagerUnlink(p, "pass A done");

    /* ── Pass B: audio + mux (video stream-copied — no decode, no x264) ── */
    const passBArgs: string[] = ["-threads", "2", "-i", passAPath];
    let passBAudioFilters: string[] | null = null;
    if (!isWaveformPath && audioPath) {
      if ((audioStartSec ?? 0) > 0) passBArgs.push("-ss", audioStartSec!.toFixed(3));
      passBArgs.push("-i", audioPath);
      // Reproduce the single-pass audio window exactly: the old pipeline ran
      // `-af <audioFilterParts>` + output `-ss R -t D`. The video is already
      // range-trimmed, so bake the same [R, D] window into -af via atrim=start
      // instead of an output -ss (which would trim the video a second time).
      const rangeAtrim = `atrim=start=${rangeRelativeStart.toFixed(3)}:duration=${Math.max(0, effectiveDuration - rangeRelativeStart).toFixed(3)}`;
      passBAudioFilters = [];
      let swapped = false;
      for (let k = 0; k < audioFilterParts.length; k++) {
        const part = audioFilterParts[k]!;
        if (!swapped && part.startsWith("atrim=")) {
          passBAudioFilters.push(rangeAtrim, "asetpts=PTS-STARTPTS");
          if (audioFilterParts[k + 1] === "asetpts=PTS-STARTPTS") k++;
          swapped = true;
        } else {
          passBAudioFilters.push(part);
        }
      }
      if (!swapped) passBAudioFilters.unshift(rangeAtrim, "asetpts=PTS-STARTPTS");
    }
    passBArgs.push("-map", "0:v");
    if (isWaveformPath) {
      passBArgs.push("-map", "0:a", "-c:v", "copy", "-c:a", "copy");
    } else if (audioPath) {
      passBArgs.push("-map", "1:a", "-af", passBAudioFilters!.join(","), "-c:v", "copy", "-c:a", "aac", "-b:a", "192k");
    } else {
      passBArgs.push("-c:v", "copy", "-an");
    }
    passBArgs.push("-movflags", "+faststart", "-y", outputPath);
    ctx.log.info(
      { waveform: isWaveformPath, hasAudio: !!audioPath, af: passBAudioFilters?.join(",") ?? "(none)" },
      "[export] pass B (audio+mux) starting",
    );
    await runPass(
      "pass B (audio+mux)",
      passBArgs,
      [
        { label: "Pass A video intermediate", path: passAPath },
        ...(!isWaveformPath && audioPath ? [{ label: "Audio track", path: audioPath }] : []),
      ],
    );
    // Pass B consumed the pass-A intermediate — release it eagerly.
    eagerUnlink(passAPath, "pass B done");
    /* ── end two-pass FFmpeg ── */

    /* ── 7: Verify output ── */
    if (!existsSync(outputPath)) throw new Error("FFmpeg produced no output file");

    const outSize = statSync(outputPath).size;
    if (IS_DEV) {
      ctx.log.info({ finalVideoBytes: outSize, finalVideoMB: (outSize / 1024 / 1024).toFixed(2) }, "[export][debug] output size");
    }

    if (outSize < 1024) {
      throw new Error(`Output file too small (${outSize} bytes) — FFmpeg may have failed silently`);
    }

    const outInfo = await probeVideo(outputPath);
    ctx.log.info({
      hasVideo: outInfo.hasVideo,
      hasAudio: outInfo.hasAudio,
      codec: outInfo.codec,
      resolution: `${outInfo.width}x${outInfo.height}`,
      duration: outInfo.duration.toFixed(2),
      fileSize: outInfo.fileSize,
    }, "[export] output verified");

    exportStatus.outputVerified = outInfo.hasVideo && outInfo.duration > 0;

    if (!outInfo.hasVideo) throw new Error("Output file has no video stream — FFmpeg may have produced a corrupt file");
    if (outInfo.duration <= 0) throw new Error("Output file has zero duration — FFmpeg may have produced a corrupt file");

    /* ── 7b: AI-disclosure stamp (Stack-100 #3 lane F7) ──────────────────
       DEFAULT ON: unless the request explicitly set aiDisclosure:false,
       the verified file is remuxed by stream copy (no re-encode, no
       quality change) with the disclosure in its container metadata —
       comment + description tags (the MP4 muxer drops a custom
       ai_disclosure key; see lib/disclosure-metadata.ts). A failed stamp NEVER
       fails the export: the unstamped file ships and the result reports
       aiDisclosure:"stamp_failed" honestly. */
    let aiDisclosureState: "embedded" | "off" | "stamp_failed" =
      aiDisclosure === false ? "off" : "embedded";
    let finalPath = outputPath;
    if (aiDisclosure !== false) {
      const stampedPath = path.join(tmpDir, `bdv-export-${exportId}-disclosed.${outExt}`);
      tmpFiles.push(stampedPath);
      const stamped = await stampVideoFileWithDisclosure(outputPath, stampedPath, {
        text: aiDisclosureMetadataText({ createdWith: { tool: "Video Editor", model: null, platform: PROVENANCE_PLATFORM } }),
        tool: "Video Editor",
      });
      if (stamped) {
        finalPath = stampedPath;
      } else {
        aiDisclosureState = "stamp_failed";
        ctx.log.warn({ exportId }, "[export] AI-disclosure stamp failed; shipping unstamped");
      }
    }

    /* ── 7c: Producer-tag stamp (#159 Your Own Tag) ──────────────────────
       When the creator has an ACTIVE approved tag and their stamp
       toggle is on, the tag is mixed over the opening seconds of the
       verified file (see stampProducerTagIntoVideo). Same fail-open
       contract as 7b: a failed stamp NEVER fails the export — the
       unstamped file ships and the result reports the state honestly. */
    let producerTagState: "stamped" | "off" | "none" | "no_audio" | "stamp_failed" = "none";
    try {
      const activeTag = await getActiveProducerTag(ctx.userId);
      if (activeTag) {
        if (!activeTag.stampEnabled) {
          producerTagState = "off";
        } else if (!outInfo.hasAudio) {
          producerTagState = "no_audio";
        } else {
          const tagPath = path.join(tmpDir, `bdv-export-${exportId}-tag.${activeTag.format === "wav" ? "wav" : "mp3"}`);
          tmpFiles.push(tagPath);
          const tagUrl = activeTag.storageRef
            ? await refreshSupabaseStorageUrl(activeTag.storageRef)
            : activeTag.audioUrl;
          if (!tagUrl) throw new Error("Active tag has no playable URL");
          await downloadToFile(tagUrl, tagPath);
          const tagSeconds = await probeDurationSeconds(tagPath);
          const taggedPath = path.join(tmpDir, `bdv-export-${exportId}-tagged.${outExt}`);
          tmpFiles.push(taggedPath);
          const stampedTag = await stampProducerTagIntoVideo(
            finalPath,
            tagPath,
            taggedPath,
            tagSeconds > 0 ? tagSeconds : 2,
          );
          if (stampedTag) {
            finalPath = taggedPath;
            producerTagState = "stamped";
          } else {
            producerTagState = "stamp_failed";
            ctx.log.warn({ exportId }, "[export] producer-tag stamp failed; shipping unstamped");
          }
        }
      }
    } catch (tagErr) {
      producerTagState = "stamp_failed";
      ctx.log.warn(
        { exportId, err: tagErr instanceof Error ? tagErr.message : String(tagErr) },
        "[export] producer-tag stamp errored; shipping unstamped",
      );
    }

    /* ── 7d: Source-credit stamp (Auto-Clipper step 6, §5 shape 1) ───
       When the request carries a source credit that names a creator
       (the credit the cut job was stamped with from its scan's
       server-side record, carried through by the clipper page), the
       credit line is written into the FINAL file's container
       metadata — title/comment/description/copyright — by stream
       copy, after every other pass so nothing overwrites it. It is
       SEPARATE from the 7b AI disclosure and the watermark: neither
       is replaced or altered. Same fail-open contract: a failed
       stamp never fails the export; the result reports
       sourceCredit:"stamp_failed" honestly. No credit in the
       request → "none", and nothing is stamped. */
    let sourceCreditState: "embedded" | "stamp_failed" | "none" = "none";
    if (sourceCredit?.creatorName) {
      const creditedPath = path.join(tmpDir, `bdv-export-${exportId}-credited.${outExt}`);
      tmpFiles.push(creditedPath);
      const stampedCredit = await stampVideoFileWithSourceCredit(finalPath, creditedPath, {
        creatorName: sourceCredit.creatorName,
        sourceUrl: sourceCredit.sourceUrl ?? null,
        external: true,
      });
      if (stampedCredit) {
        finalPath = creditedPath;
        sourceCreditState = "embedded";
      } else {
        sourceCreditState = "stamp_failed";
        ctx.log.warn({ exportId }, "[export] source-credit stamp failed; shipping unstamped");
      }
    }

    /* Fail fast on size: Supabase's plan-level per-file ceiling (50 MB on the
     * free tier) rejects oversized uploads with a cryptic 413. The bitrate
     * budget above should keep us under it — this is the backstop with a
     * clear, actionable message. */
    /* ── 8: Upload final MP4 to storage (R2, zero egress; private video-exports
     * "bucket" = `video-exports/` prefix in the single R2 bucket) ──
     * Fail fast here: ensureVideoExportsBucket is a no-op under R2 and
     * verifies the bucket when on the legacy Supabase path, so a throw names
     * the true root cause instead of letting the upload below die with a
     * confusing NoSuchBucket. */
    await ensureVideoExportsBucket();

    const objectName = `exports/${exportId}.${outExt}`;
    // Stream the upload — readFileSync on a multi-hundred-MB final MP4 OOMs
    // small instances. The file stays on disk; only small chunks are in RAM.
    // NOTE: the old 48 MB Supabase per-file cap is gone — R2 has no such
    // limit, so exports of any length can upload.
    const storageRef = await uploadFileStreamToSupabaseStorage(VIDEO_EXPORTS_BUCKET, objectName, finalPath, outContentType);
    // storageRef is `r2://video-exports/<name>` under R2 → mints an R2
    // presigned URL; legacy `supabase://` refs still re-sign from Supabase.
    const signedUrl = await refreshSupabaseStorageUrl(storageRef);
    if (!signedUrl || signedUrl === storageRef) throw new Error("Storage signed URL failed: no URL returned");
    ctx.log.info({ objectName, storageRef }, "[export] uploaded to storage");
    const objectPath = `/objects/exports/${exportId}.${outExt}`;

    /* ── 10: Save to project ── */
    if (!testMode) {
      const { data: fullProject, error: selectErr } = await ctx.userSupabase!
        .from("projects")
        .select("id, user_id, project_type, title, artist_name, song_title, genre, mood, style, platform, input_data, output_data, credits_used, created_at")
        .eq("id", projectId)
        .eq("user_id", ctx.userId)
        .single();

      if (selectErr || !fullProject) {
        ctx.log.warn({ err: selectErr?.message }, "[export] project not found for save");
      } else {
        const current = (fullProject.output_data as Record<string, unknown>) ?? {};
        const updatedOutputData = {
          ...current,
          final_video_url: storageRef,
          export_object_path: objectPath,
          export_status: "completed",
          export_created_at: new Date().toISOString(),
          timeline_order: timelineOrder ?? null,
          clips_used: clipUrls.length,
          audio_used: !!audioPath,
          audio_source: audioSource,
          aspect_ratio: aspectRatio,
          ai_disclosure: aiDisclosureState,
          producer_tag: producerTagState,
        };

        /* Update output_data in place. Previously this did a delete-then-insert, which could
         * permanently lose the project if the insert failed (or if it raced with another save)
         * between the delete and the re-insert — a plain UPDATE is atomic and can never drop
         * the row.
         *
         * NOTE: the projects table's RLS UPDATE policy is broken/missing (updates via the
         * user-scoped client silently no-op with 0 rows affected, no error). Ownership was
         * already verified above via the RLS-protected SELECT, so it's safe to use the
         * service-role client here — we still scope by both id and user_id explicitly. */
        const { error: updErr } = await getSupabaseAdmin()
          .from("projects")
          .update({ output_data: updatedOutputData })
          .eq("id", projectId)
          .eq("user_id", ctx.userId);

        if (updErr) {
          ctx.log.warn({ err: updErr.message }, "[export] update error during save");
        } else {
          ctx.log.info({ projectId, clips: clipUrls.length, audioSource }, "[export] project saved ok");
        }
      }
    }

    /* ── Credits are deducted by runExportJobInBackground after executeExport
     * resolves, via chargeCreditsForJob — a single transaction that flips
     * the job's credits_charged flag and drops the balance atomically, so a
     * crash or recovery can never double-charge. ── */

    exportStatus.ffmpegStage = "completed";

    return {
      url: signedUrl,
      objectPath,
      exportId,
      clipCount: selectedClipOrigIndices.length,
      audioIncluded: !!audioPath,
      audioSource,
      aspectRatio,
      duration: outInfo.duration,
      testMode: !!testMode,
      aiDisclosure: aiDisclosureState,
      /* Step 6: the source credit's carriage state for THIS export —
         "embedded" (in the file's metadata), "stamp_failed" (asked
         for, stamp failed, file shipped without it), "none". */
      sourceCredit: sourceCreditState,
      producerTag: producerTagState,
      /* A-01 settlement ground truth: true when a watermark image was
         actually burned into this render. The background worker settles
         the charge from THIS, never from the request-side prediction. */
      watermarked: activeWmPath !== null,
      exportStatus,
      quality: {
        enabled: quality.enabled,
        resolution: quality.resolution,
        width: TARGET_W,
        height: TARGET_H,
        fps: TARGET_FPS,
        crf: deliveryCrf,
        container: quality.container,
        codec: quality.codec,
      },
      debug: {
        identicalClipsDetected,
        fingerprints: clipFingerprints,
        ...(IS_DEV ? {
          clips: clipInfos,
          selectedClips: selectedClipOrigIndices.map(i => `scene-${i+1}`),
          output: { ...outInfo, fileSize: outSize },
          targetResolution: `${TARGET_W}x${TARGET_H}@${TARGET_FPS}fps`,
          effectiveDuration,
          rangeRelativeStart,
          audioFilters: audioFilterParts.join(",") || null,
          watermark: effectiveAddWatermark,
        } : {}),
      },
    };

  } catch (err: unknown) {
    /* Preserve STRUCTURED failures (export-honesty fix, Pass 3(a)): the
       prepare hard stops above throw plain objects
       { status, error, code } — they are NOT Errors, and the old catch
       read only `err instanceof Error`, laundering every one of them
       into a generic "Export failed" with its status forced to 500 and
       its code destroyed. That broke two things at once: the persisted
       job error (the only diagnostic reachable in production) and the
       client's PREPARE_STALE auto-recovery, which keys on
       job.error.code and could therefore never fire. Carry the thrown
       status/message/code through the rethrow so normalizeJobError
       persists the real failure; the generic fallback remains only for
       truly unknown throws. */
    const thrown = (err !== null && typeof err === "object") ? err as {
      status?: unknown; message?: unknown; error?: unknown; code?: unknown;
      ffmpegExitCode?: number; stderrTail?: string[]; ffmpegStderr?: string;
    } : {};
    const msg = err instanceof Error
      ? err.message
      : typeof thrown.error === "string" && thrown.error.length > 0
        ? thrown.error
        : typeof thrown.message === "string" && thrown.message.length > 0
          ? thrown.message
          : "Export failed";
    const status = typeof thrown.status === "number" ? thrown.status : 500;
    const code = typeof thrown.code === "string" ? thrown.code : undefined;
    const exitCode = thrown.ffmpegExitCode ?? null;
    /* Bounded production diagnostics: the persisted job error is the
       ONLY place these survive (Render logs are not reachable in the
       field) and the dialog's details disclosure reads exactly these
       fields — they must not be gated on IS_DEV. Cap the tail at the
       last 20 lines, each line clipped, so the job row stays small. */
    const stderrTail = (thrown.stderrTail ?? [])
      .slice(-20)
      .map((line) => (typeof line === "string" ? line.slice(0, 500) : ""));
    const fullStderr = thrown.ffmpegStderr ?? "";

    exportStatus.ffmpegStage    = "failed";
    if (exitCode !== null) exportStatus.ffmpegExitCode = exitCode;
    if (stderrTail.length)  exportStatus.stderrTail    = stderrTail;

    ctx.log.error({ err: msg, code, exitCode, stderrLines: stderrTail.length }, "[export] failed");
    throw {
      status,
      message: msg,
      ...(code ? { code } : {}),
      exportStatus,
      stderrTail,
      ffmpegExitCode: exitCode,
      ...(IS_DEV && fullStderr ? {
        ffmpegStderr: fullStderr.slice(-3000),
      } : {}),
    };
  } finally {
    cleanup(...tmpFiles);
    // Release the in-flight guard first — if another concurrent request for
    // the same prepareId is still running, this keeps its files alive; the
    // last request to release performs the actual directory removal.
    if (preparedExportAcquired && prepareId) {
      releasePreparedExport(prepareId);
    }
    // Clean up pre-downloaded prepare files (the whole export dir) after FFmpeg is done.
    if (prepareId) {
      deletePreparedExport(prepareId);
    }
  }
}

/** Normalize any render failure into the job-error shape the client understands. */
function normalizeJobError(err: unknown): ExportJobError {
  if (err && typeof err === "object" && "status" in err) {
    const e = err as {
      status?: number; message?: string; error?: string; code?: string;
      exportStatus?: unknown; stderrTail?: string[]; ffmpegExitCode?: number | null;
    };
    return {
      message: e.message ?? e.error ?? "Export failed",
      code: e.code,
      exportStatus: e.exportStatus,
      stderrTail: e.stderrTail,
      ffmpegExitCode: e.ffmpegExitCode ?? null,
    };
  }
  return { message: err instanceof Error ? err.message : "Export failed" };
}

const EXPORT_FREE_PLANS = ["", "free", "trial", "none", "null"];

/**
 * A-01/A-02/A-07: predict from the request whether the finished render
 * will carry a watermark, mirroring executeExport's own decision. ONE
 * truth table, owned by the export-time decision (stack400 lane 3):
 *  - `addWatermark === false` is an explicit export-time OFF and ALWAYS
 *    wins: the render is clean and prices at the ruled 400 VB (A-02 —
 *    same clean output, same price, on every plan). Before this fix the
 *    default-on branding block (and, for free/trial plans, the plan
 *    gate) silently overrode the toggle, so a clean export could never
 *    be priced or produced from the Export tab at all.
 *  - Otherwise an enabled branding watermark chooses the artwork (a
 *    custom logo URL, or the house watermark unless explicitly switched
 *    off with no logo).
 *  - `addWatermark === true` with no branding watermark → branded.
 *  - Flag omitted entirely → the legacy plan default (free/trial
 *    branded, subscribers clean), so API callers that never expressed a
 *    choice keep their historical behavior.
 * The prediction drives the route gates and the at-start reservation.
 * Settlement NEVER trusts it: the worker settles from the render's actual
 * output (executeExport reports `watermarked` from the watermark file it
 * really burned in) and refunds the hold in full if they disagree.
 */
export function predictExportWatermarked(
  body: { addWatermark?: boolean; branding?: unknown },
  userPlan: string | null | undefined,
): boolean {
  if (body.addWatermark === false) return false;
  const bwm = (
    body.branding as
      | { watermark?: { enabled?: unknown; customLogoUrl?: unknown; bdvWatermark?: unknown } }
      | null
      | undefined
  )?.watermark;
  if (bwm?.enabled) {
    if (typeof bwm.customLogoUrl === "string" && bwm.customLogoUrl.startsWith("http")) return true;
    return bwm.bdvWatermark !== false;
  }
  if (body.addWatermark === true) return true;
  const plan = (userPlan ?? "free").toLowerCase().trim();
  return EXPORT_FREE_PLANS.includes(plan);
}

/** Charge/reserve visibility for one export job (payfix lane 6, rung 3). */
export interface ExportChargeInfo {
  branded: boolean;
  cost: number;
  reservedAmount: number;
  chargedAmount: number;
  chargeState: "free" | "will-reserve" | "reserved" | "settled" | "released" | "none";
}

/**
 * Derive a job's honest charge picture from its row — no extra storage:
 * the price tier comes from the persisted request params (quality flag),
 * branded-ness from the same prediction the rail gated/reserved on (the
 * finished render's ACTUAL watermark state wins once the job is done),
 * and the money state from the credits_charged flag, which stands from
 * reserve-at-start until settle (done) or release (failed/cancelled
 * clear it). Returned on POST 202 and on every GET poll so the client
 * can show the A-07 hold while the render runs (Pass-3 defect c).
 */
export function buildExportChargeInfo(
  job: Pick<ExportJob, "state" | "creditsCharged" | "params" | "result">,
  userPlan: string | null | undefined,
): ExportChargeInfo {
  const body = (job.params ?? {}) as ExportRequestBody;
  const railCost = body.quality?.enabled === true ? QUALITY_EXPORT_COST : EXPORT_CREDIT_COST;
  const renderedWm = job.state === "done" ? (job.result as { watermarked?: unknown } | null)?.watermarked : undefined;
  const renderedBranded = typeof renderedWm === "boolean" ? renderedWm : null;
  const branded = renderedBranded ?? predictExportWatermarked(body, userPlan);
  if (branded) {
    return { branded: true, cost: 0, reservedAmount: 0, chargedAmount: 0, chargeState: "free" };
  }
  switch (job.state) {
    case "queued":
    case "active":
      return job.creditsCharged
        ? { branded: false, cost: railCost, reservedAmount: railCost, chargedAmount: 0, chargeState: "reserved" }
        : { branded: false, cost: railCost, reservedAmount: 0, chargedAmount: 0, chargeState: "will-reserve" };
    case "done":
      return job.creditsCharged
        ? { branded: false, cost: railCost, reservedAmount: 0, chargedAmount: railCost, chargeState: "settled" }
        : { branded: false, cost: railCost, reservedAmount: 0, chargedAmount: 0, chargeState: "none" };
    case "cancelled":
      /* The flag still standing means the release is in flight (the
         cancel endpoint / worker releases it exactly once); once it
         clears, the hold is released and nothing was charged. */
      return job.creditsCharged
        ? { branded: false, cost: railCost, reservedAmount: railCost, chargedAmount: 0, chargeState: "reserved" }
        : { branded: false, cost: railCost, reservedAmount: 0, chargedAmount: 0, chargeState: "released" };
    case "failed":
    default:
      return { branded: false, cost: railCost, reservedAmount: 0, chargedAmount: 0, chargeState: "released" };
  }
}

/** Run one export job in the background, mirroring render stages onto the job. */
/** Exported for the one-click lip-sync run-all flow (routes/lip-sync.ts). */
export async function runExportJobInBackground(jobId: string, ctx: ExportJobContext): Promise<void> {
  // Claim the durable job row first: on a restart this same jobId may be
  // re-queued by boot recovery, and the claim (attempts + 1) is what keeps
  // a poison job from looping forever.
  const claimed = await claimJobForRun(jobId).catch((err) => {
    ctx.log.error({ err, jobId }, "[export] failed to claim job row");
    return undefined;
  });
  if (!claimed) {
    ctx.log.warn({ jobId }, "[export] job not claimable (missing or already terminal); skipping run");
    return;
  }
  // Mirror the live FFmpeg stage into the durable row (≤ ~2s stale for pollers).
  let lastStage = "starting";
  const ticker = setInterval(() => {
    const s = ctx.statusRef.current?.ffmpegStage;
    if (s && s.length > 0 && s !== lastStage) {
      lastStage = s;
      updateJobStage(jobId, s).catch((err) =>
        ctx.log.warn({ err, jobId }, "[export] stage persist failed"),
      );
    }
  }, 2000);
  if (typeof (ticker as unknown as { unref?: unknown }).unref === "function") {
    (ticker as unknown as { unref: () => void }).unref();
  }
  /* Tracks any deduction currently standing for this job (an A-07
     reservation or a settled charge). If the completion save after the
     settle throws, the job is marked failed with the charge standing —
     refund it in that exact case (D5 sweep G2). */
  let exportChargedCost = 0;
  let exportChargedAction = "";
  /* True when the job's credits_charged flag stands because of a
     reservation — this run's, or an earlier crashed run's that boot
     recovery handed to this re-run. The settle below owns it either way. */
  let reservationStands = false;
  try {
    /* ── A-07: RESERVE the clean-export price at job start ──
     * Quality-controlled exports price at QUALITY_EXPORT_COST (== the
     * standard clean price since ruling A-02); the job's persisted params
     * carry the quality flag, so boot recovery re-runs reserve/settle the
     * same price — never double, never the wrong tier.
     * Predicted-branded renders reserve NOTHING: branded output is free
     * for everyone (ruling A-01), so there is no price to hold. */
    const isQualityExport = ctx.body.quality?.enabled === true;
    const railCost = isQualityExport ? QUALITY_EXPORT_COST : EXPORT_CREDIT_COST;
    const railAction = isQualityExport ? "Quality-Controlled Export" : "Final Video Export";
    const predictedBranded = predictExportWatermarked(ctx.body, ctx.userPlan);
    if (!IS_DEV && !predictedBranded) {
      try {
        const hold = await reserveCreditsForJob(jobId, ctx.userId, railCost);
        reservationStands = true;
        exportChargedCost = railCost;
        exportChargedAction = railAction;
        if (hold.reserved) {
          ctx.log.info({ userId: ctx.userId, creditsAfter: hold.creditsAfter, cost: railCost, action: railAction }, "[export] credits reserved at job start");
        } else {
          ctx.log.info({ jobId }, "[export] reservation already standing for job (recovery re-run); this run settles it");
        }
      } catch (reserveErr) {
        if (reserveErr instanceof OutOfCreditsError) {
          await failJob(jobId, {
            message: "Not enough Visual Bucs. Please Buy more Visual Bucs to continue.",
            code: "out_of_credits",
          });
          return;
        }
        throw reserveErr;
      }
    }

    let result: Record<string, unknown>;
    try {
      result = await executeExport(ctx);
    } catch (renderErr) {
      /* The render failed — release any standing reservation in full: a
         failed job never keeps the user's money. */
      if (reservationStands && exportChargedCost > 0) {
        const heldCost = exportChargedCost;
        const heldAction = exportChargedAction;
        exportChargedCost = 0;
        try {
          await releaseJobReservation(jobId, ctx.userId, heldCost, `${heldAction} — Refund (render failed)`);
        } catch (releaseErr) {
          ctx.log.error({ err: releaseErr, jobId }, "[export] CRITICAL: reservation release failed after render failure — manual reconciliation required");
        }
      }
      throw renderErr;
    }

    /* ── Cancel check (payfix lane 6): the user cancelled while the
       render ran. Discard the result, release any standing reservation
       exactly once (claim-gated inside releaseJobReservation — the
       cancel endpoint releases through the same gate, so the two can
       never both refund), and NEVER settle or complete a cancelled
       job. Cooperative: the in-flight render step finishes, but its
       output goes nowhere and no money moves for it. */
    const jobAfterRender = await getExportJob(jobId).catch(() => undefined);
    if (jobAfterRender?.state === "cancelled") {
      if (reservationStands && exportChargedCost > 0) {
        const heldCost = exportChargedCost;
        const heldAction = exportChargedAction;
        exportChargedCost = 0;
        try {
          await releaseJobReservation(jobId, ctx.userId, heldCost, `${heldAction} — Refund (export cancelled)`);
        } catch (releaseErr) {
          ctx.log.error({ err: releaseErr, jobId }, "[export] CRITICAL: reservation release failed after cancel — manual reconciliation required");
        }
      }
      ctx.log.info({ jobId }, "[export] job cancelled by user — result discarded, no charge settled");
      return;
    }

    /* Temporary-first (stack1100 Z1): the settle ledger rows carry the
       charge's recorded pool split (migration 0306), and the completion-
       save refund below restores it. The split lives on the job row —
       recorded by the reserve at job start, or by the fallback charge
       as it deducts — so it is read back here, fresh for both paths and
       for recovery re-runs whose in-process state is gone. The read is
       fully guarded: a missing split only degrades the ledger row to
       its historical shape, never the money. */
    const readJobSplit = async (): Promise<CreditPoolSplit | null> => {
      try {
        const job = await getExportJob(jobId);
        if (!job || job.creditsFromBonus == null) return null;
        return {
          fromBonus: job.creditsFromBonus,
          fromRegular: 0,
          bonusExpiresAt: job.creditsBonusExpiresAt,
        };
      } catch {
        return null;
      }
    };
    const settleSplitFields = async (): Promise<
      Pick<CreditUsageRecord, "bonusCreditsUsed" | "bonusExpiresAt">
    > => {
      const split = await readJobSplit();
      return split && split.fromBonus > 0
        ? { bonusCreditsUsed: split.fromBonus, bonusExpiresAt: split.bonusExpiresAt }
        : {};
    };

    /* ── Settle on success — the render's ACTUAL output decides (A-01) ──
     *  - Branded output → FREE for everyone: release any reservation in
     *    full, record no charge. No path charges the clean price for
     *    watermarked output.
     *  - Clean output with a reservation standing → the hold becomes the
     *    charge; only the ledger entry is written (money already moved).
     *  - Clean output with NO reservation (the prediction missed, e.g.
     *    the branding logo could not be applied) → the exactly-once
     *    charge-on-success fallback, unchanged. */
    if (!IS_DEV) {
      const renderedBranded = (result as { watermarked?: unknown }).watermarked === true;
      if (renderedBranded) {
        if (reservationStands && exportChargedCost > 0) {
          const heldCost = exportChargedCost;
          const heldAction = exportChargedAction;
          exportChargedCost = 0;
          try {
            await releaseJobReservation(jobId, ctx.userId, heldCost, `${heldAction} — Refund (branded export is free)`);
            ctx.log.info({ jobId, cost: heldCost }, "[export] branded export — reservation released in full, no charge");
          } catch (releaseErr) {
            ctx.log.error({ err: releaseErr, jobId }, "[export] CRITICAL: branded-export reservation release failed — manual reconciliation required");
          }
        }
      } else if (reservationStands) {
        // Strict ledger write: the export was delivered and the deduction
        // (the reservation) stands, so on failure the gap is logged
        // CRITICAL for manual reconciliation — never silently swallowed.
        try {
          await recordCreditUsageStrict({ userId: ctx.userId, action: railAction, creditsUsed: railCost, projectId: ctx.body.projectId ?? null, ...(await settleSplitFields()) });
        } catch (ledgerErr) {
          ctx.log.error({ err: ledgerErr, jobId }, "[export] CRITICAL: ledger write failed for settled reservation — export delivered, charge has no ledger trace");
        }
        ctx.log.info({ userId: ctx.userId, cost: railCost, action: railAction }, "[export] reservation settled as the export charge");
      } else {
        try {
          const { charged, creditsAfter } = await chargeCreditsForJob(jobId, ctx.userId, railCost);
          if (charged) {
            exportChargedCost = railCost;
            exportChargedAction = railAction;
            // Strict ledger write: the export was delivered, so on failure the
            // deduction stands and the gap is logged CRITICAL for manual
            // reconciliation — never silently swallowed.
            try {
              await recordCreditUsageStrict({ userId: ctx.userId, action: railAction, creditsUsed: railCost, projectId: ctx.body.projectId ?? null, ...(await settleSplitFields()) });
            } catch (ledgerErr) {
              ctx.log.error({ err: ledgerErr, jobId }, "[export] CRITICAL: ledger write failed after deduction — export delivered, charge has no ledger trace");
            }
            ctx.log.info({ userId: ctx.userId, creditsAfter, cost: railCost, action: railAction }, "[export] credits deducted");
          } else {
            ctx.log.warn({ jobId }, "[export] credits already charged for job; skipping duplicate deduction");
          }
        } catch (deductErr) {
          if (deductErr instanceof OutOfCreditsError) {
            await failJob(jobId, {
              message: "Not enough Visual Bucs. Please Buy more Visual Bucs to continue.",
              code: "out_of_credits",
            });
            return;
          }
          throw deductErr;
        }
      }
    }

    try {
      await completeJob(jobId, result);
    } catch (completeErr) {
      if (exportChargedCost > 0) {
        /* Charged, but the result never persisted — the job fails below
           with nothing delivered. Refund the exact charged amount and
           clear the charge flag so a recovery re-run can charge again
           exactly once. */
        try {
          const saveSplit = await readJobSplit();
          await refundCredits(ctx.userId, exportChargedCost, {
            action: `${exportChargedAction} — Refund (save failed)`,
            projectId: ctx.body.projectId ?? null,
          }, saveSplit ? { split: saveSplit } : undefined);
          await clearJobChargeFlag(jobId);
        } catch (refundErr) {
          ctx.log.error({ err: refundErr, jobId }, "[export] CRITICAL: refund failed after completion-save failure — manual reconciliation required");
        }
      }
      throw completeErr;
    }
    // Retention hook: a finished export counts as a creation day + feeds the export quest.
    void recordCreation(ctx.userId, "export");
  } catch (err) {
    ctx.log.error({ err: err instanceof Error ? err.message : err, jobId }, "[export] background job failed");
    await failJob(jobId, normalizeJobError(err)).catch((persistErr) =>
      ctx.log.error({ persistErr, jobId }, "[export] failed to persist job failure"),
    );
  } finally {
    clearInterval(ticker);
  }
}

/** Shared preflight for both export routes (one-click + quality-controlled).
 *  Returns a { status, json } error response to send, or null when valid. */
function preflightExportBody(body: {
  projectId?: string | null;
  clipUrls?: unknown;
  exportRangeStart?: number | null;
  exportRangeEnd?: number | null;
}): { status: number; json: Record<string, unknown> } | null {
  const { projectId, clipUrls, exportRangeStart, exportRangeEnd } = body;

  if (!projectId?.trim()) {
    return { status: 400, json: { error: "projectId is required" } };
  }
  if (!Array.isArray(clipUrls) || clipUrls.length === 0) {
    return { status: 400, json: { error: "clipUrls must be a non-empty array" } };
  }

  /* ── Custom export range validation ──
   * A range is only meaningful when BOTH start/end are provided as finite numbers.
   * Reject invalid or near-zero-duration ranges here (e.g. a "custom" range left at
   * 00:00.000/00:00.000) instead of letting FFmpeg fail deep in the pipeline with a
   * cryptic exit code (234). Mirrors the client-side guard in FinalVideoExport.tsx. */
  const MIN_EXPORT_RANGE_DURATION_SEC = 0.25;
  if ((exportRangeStart !== null && exportRangeStart !== undefined) || (exportRangeEnd !== null && exportRangeEnd !== undefined)) {
    const startNum = typeof exportRangeStart === "number" ? exportRangeStart : NaN;
    const endNum   = typeof exportRangeEnd   === "number" ? exportRangeEnd   : NaN;
    const rangeIsUsable =
      Number.isFinite(startNum) &&
      Number.isFinite(endNum) &&
      startNum >= 0 &&
      endNum - startNum >= MIN_EXPORT_RANGE_DURATION_SEC;
    if (!rangeIsUsable) {
      return {
        status: 400,
        json: {
          error: `Invalid export range: start=${exportRangeStart ?? "null"}, end=${exportRangeEnd ?? "null"}. ` +
            `The range must have a valid start (>= 0) and an end at least ${MIN_EXPORT_RANGE_DURATION_SEC}s after the start.`,
          code: "INVALID_EXPORT_RANGE",
        },
      };
    }
  }
  return null;
}

/** Shared async-job kickoff: persist the job row, return 202, and enqueue the
 *  background render. Both export routes use the same pipeline. */
async function startExportJob(
  req: {
    userId?: string;
    userPlan?: string;
    userSupabase?: SupabaseClient;
    log?: ExportJobContext["log"];
    header?: (name: string) => string | undefined;
  },
  res: { status: (code: number) => { json: (body: unknown) => void } },
  body: ExportRequestBody,
): Promise<void> {
  /* ── Proxy relink (board 184): EXPORT ALWAYS RENDERS FROM ORIGINALS.
   * If any clip URL is a known proxy for this user, swap it back to its
   * original before the job is persisted — the persisted body is what
   * the render reads, so no downstream path can ever render a proxy.
   * A relink lookup failure must never lose the user's originals list:
   * on error we proceed with the URLs as sent (they are the editor's
   * timeline URLs, which are originals unless a proxy was substituted). */
  try {
    const relinked = await resolveExportSources(drizzleProxyStore, req.userId!, body.clipUrls);
    if (relinked.relinked > 0) {
      body = { ...body, clipUrls: relinked.urls };
      logger.info({ userId: req.userId, relinked: relinked.relinked }, "[export] proxy URLs relinked to originals");
    }
    if (Array.isArray(body.timelineOrder) && body.timelineOrder.length > 0) {
      const tl = await resolveExportSources(drizzleProxyStore, req.userId!, body.timelineOrder);
      if (tl.relinked > 0) body = { ...body, timelineOrder: tl.urls };
    }
  } catch (err) {
    logger.warn({ err, userId: req.userId }, "[export] proxy relink check failed — proceeding with sent URLs");
  }
  /* ── Duplicate-submit guard (stack300 item 64) ──
   * A network retry, double-tab, or re-tap after a lost 202 used to
   * create a second job — and a second A-07 reservation — for the
   * same render. The attempt key is derived from (user + project +
   * final params hash), computed AFTER the proxy relink above so a
   * retry that relinks identically matches; a client-sent
   * Idempotency-Key header wins when present. The key rides inside
   * the persisted params, so the guard survives restarts exactly
   * like the job does. A duplicate while the original is queued or
   * active returns THAT job — no new row, no new reservation, and
   * no second enqueue (the original worker or boot recovery owns
   * the render). */
  const attemptKey = buildChargeIdempotencyKey(
    "video_export",
    req.userId!,
    req.header?.("Idempotency-Key") ?? null,
    { projectId: body.projectId.trim(), body },
  );
  const existing = await findActiveExportJobByAttemptKey(req.userId!, attemptKey).catch((err) => {
    logger.warn({ err, userId: req.userId }, "[export] attempt dedup lookup failed — proceeding with a new job");
    return undefined;
  });
  if (existing) {
    res.status(202).json({
      jobId: existing.id,
      status: existing.state,
      charge: buildExportChargeInfo(existing, req.userPlan),
      duplicate: true,
    });
    return;
  }

  const job = await createExportJob(req.userId!, body.projectId.trim(), { ...body, attemptKey });
  /* Charge info rides the 202 (payfix lane 6): branded = 0/free, clean =
     400 with the reserve state the client should expect at job start. */
  res.status(202).json({ jobId: job.id, status: job.state, charge: buildExportChargeInfo(job, req.userPlan) });

  const ctx: ExportJobContext = {
    body,
    userId: req.userId!,
    userPlan: req.userPlan,
    userSupabase: req.userSupabase,
    log: req.log ?? logger,
    statusRef: { current: null },
  };
  enqueueExport(() => runExportJobInBackground(job.id, ctx));
}

router.post("/export-final-video", requireAuth, async (req, res) => {
  const bodyParse = exportFinalVideoSchema.safeParse(req.body ?? {});
  if (!bodyParse.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: bodyParse.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const body = bodyParse.data;

  const preflight = preflightExportBody(body);
  if (preflight) {
    res.status(preflight.status).json(preflight.json);
    return;
  }

  /* ── Credit check ──
   * Branded (watermarked) exports are FREE (ruling A-01): a request whose
   * render will carry a watermark is never gated on the clean price —
   * nobody is charged (or blocked) as if branded output were clean. A
   * predicted-clean render — the export-time toggle OFF, on any plan
   * (lane 3) — gates on EXPORT_CREDIT_COST (400 Visual Bucs), which the
   * worker then reserves at job start (ruling A-07). */
  const currentCredits = req.userCredits ?? 0;
  if (!IS_DEV && !predictExportWatermarked(body, req.userPlan) && currentCredits < EXPORT_CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Please Buy more Visual Bucs to continue.",
    });
    return;
  }

  if (!req.userId) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  /* ── Async export job ──
   * The full render (download + normalize + FFmpeg + upload) takes minutes —
   * far longer than a hosting proxy keeps an HTTP request open (the old
   * synchronous design died with a 502 on real exports). The job is recorded
   * in the export_jobs table and the render runs in the background, so a
   * server restart can no longer lose it: boot recovery re-queues
   * interrupted jobs and the client keeps polling the same jobId.
   * The clean-export price is RESERVED when the job starts
   * (reserveCreditsForJob, ruling A-07) and settled against the render's
   * actual output — branded output releases the hold in full (A-01). */
  await startExportJob(req, res, body);
});

/* ── POST /api/export-quality ─────────────────────────────────────────
 * Quality-controlled export (Feature Wave 6): the same single pipeline as
 * POST /export-final-video — NOT a fork — with the `quality` options forced
 * on, charged at QUALITY_EXPORT_COST — the same 400 Visual Bucs as the
 * standard clean export since ruling A-02 (4K included; same clean output,
 * same price). Branded output is free here too (A-01).
 * Credits: 402 pre-check up front for predicted-clean renders; the worker
 * reserves the price at job start (A-07) and settles against the actual
 * output, so a failed render releases the hold — never charges. */
router.post("/export-quality", requireAuth, async (req, res) => {
  const bodyParse = exportFinalVideoSchema.safeParse(req.body ?? {});
  if (!bodyParse.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: bodyParse.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const body = bodyParse.data;

  const preflight = preflightExportBody(body);
  if (preflight) {
    res.status(preflight.status).json(preflight.json);
    return;
  }

  /* ── Credit check: a quality-controlled export costs the same as the
   * standard clean export (QUALITY_EXPORT_COST, ruling A-02); a
   * predicted-branded render is free and never gated (ruling A-01). ── */
  const currentCredits = req.userCredits ?? 0;
  if (!IS_DEV && !predictExportWatermarked(body, req.userPlan) && currentCredits < QUALITY_EXPORT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Quality export costs 400 Visual Bucs — top up to continue.",
    });
    return;
  }

  if (!req.userId) {
    res.status(401).json({ error: "Not authenticated" });
    return;
  }

  // Quality mode is always on for this route; normalize fills safe defaults
  // for anything the client omitted (matching legacy behavior).
  const nq = normalizeQualityOptions(body.quality);
  body.quality = {
    enabled: true,
    resolution: nq.resolution as "720p" | "1080p" | "4k",
    quality: nq.quality,
    fps: nq.fps as 24 | 30 | 60,
    container: nq.container as "mp4" | "mov",
    codec: nq.codec as "h264" | "prores" | "dnxhr",
  };

  await startExportJob(req, res, body);
});

/* ── POST /api/export-quality/estimate ────────────────────────────────
 * Free, instant size + render-time estimate for a set of quality settings —
 * called by the Quality dialog before the user confirms. No credits move. */
const exportQualityEstimateSchema = z.object({
  aspectRatio: z.string().default("9:16"),
  durationSec: z.number().min(0.25).max(4 * 3600),
  hasAudio: z.boolean().default(true),
  quality: qualityOptionsSchema.nullish(),
});

router.post("/export-quality/estimate", requireAuth, async (req, res) => {
  const parsed = exportQualityEstimateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid estimate request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const d = parsed.data;
  res.json(estimateExportQuality({
    aspectRatio: d.aspectRatio,
    durationSec: d.durationSec,
    hasAudio: d.hasAudio,
    resolution: d.quality?.resolution,
    quality: d.quality?.quality,
    fps: d.quality?.fps,
    container: d.quality?.container,
    codec: d.quality?.codec,
  }));
});

router.get("/export-video-job/:jobId", requireAuth, async (req, res) => {
  const rawId = req.params.jobId;
  const jobId = Array.isArray(rawId) ? (rawId[0] ?? "") : (rawId ?? "");
  const job = await getExportJob(jobId).catch(() => undefined);
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Export job not found" });
    return;
  }
  const { stage, progress } = describeJobProgress(job);
  /* The stored result.url is a signed URL minted at completion (24h TTL) —
     re-sign it from its storage bucket on every poll so a finished export's
     download link can never expire (mirror-on-save law, read half). */
  const result = job.result as { url?: unknown } | undefined;
  const freshResult =
    job.state === "done" && result && typeof result.url === "string"
      ? { ...result, url: await refreshSupabaseStorageUrl(result.url) }
      : result;
  res.json({
    jobId: job.id,
    status: job.state,
    stage,
    progress,
    /* Reserve visibility on every poll (payfix lane 6, defect c). */
    charge: buildExportChargeInfo(job, req.userPlan),
    ...(job.state === "done" ? { result: freshResult } : {}),
    ...(job.state === "failed" ? { error: job.error } : {}),
  });
});

/* ── POST /api/export-video-job/:jobId/cancel ────────────────────────
 * Mid-job cancel (payfix lane 6). Marks the durable row cancelled
 * (atomic, queued/active only — a job that already finished keeps its
 * terminal state and its charge). The worker cooperates: it cannot
 * claim a cancelled queued job, completeJob/failJob cannot overwrite
 * the cancelled state, and the settle path re-reads the row and
 * discards the result instead of charging. Any standing A-07
 * reservation is released here in full through the claim-gated
 * releaseJobReservation, so endpoint + worker together refund
 * EXACTLY ONCE. Idempotent: cancelling a terminal job just reports it. */
router.post("/export-video-job/:jobId/cancel", requireAuth, async (req, res) => {
  const rawId = req.params.jobId;
  const jobId = Array.isArray(rawId) ? (rawId[0] ?? "") : (rawId ?? "");
  const job = await getExportJob(jobId).catch(() => undefined);
  if (!job || job.userId !== req.userId) {
    res.status(404).json({ error: "Export job not found" });
    return;
  }
  if (job.state === "done" || job.state === "failed" || job.state === "cancelled") {
    res.json({ jobId: job.id, status: job.state, charge: buildExportChargeInfo(job, req.userPlan) });
    return;
  }
  const cancelled = await cancelExportJob(jobId).catch(() => undefined);
  if (!cancelled) {
    // Raced to a terminal state between the read and the update.
    const fresh = await getExportJob(jobId).catch(() => undefined);
    res.json({
      jobId,
      status: fresh?.state ?? job.state,
      charge: buildExportChargeInfo(fresh ?? job, req.userPlan),
    });
    return;
  }
  /* Release the standing reservation in full — a cancelled job never
     keeps the user's money. Claim-gated: if the worker reaches its own
     cancel release first (or after), only one refund ever lands. The
     cost is the rail price for this job's tier; branded jobs never
     reserved, and their flag never stands, so this is a no-op for them. */
  if (cancelled.creditsCharged) {
    const info = buildExportChargeInfo(cancelled, req.userPlan);
    if (!info.branded && info.cost > 0) {
      const action = cancelled.params && (cancelled.params as ExportRequestBody).quality?.enabled === true
        ? "Quality-Controlled Export"
        : "Final Video Export";
      try {
        await releaseJobReservation(jobId, req.userId!, info.cost, `${action} — Refund (export cancelled)`);
      } catch (releaseErr) {
        req.log?.error({ err: releaseErr, jobId }, "[export] CRITICAL: reservation release failed on cancel — manual reconciliation required");
      }
    }
  }
  const fresh = await getExportJob(jobId).catch(() => undefined);
  res.json({
    jobId,
    status: "cancelled",
    charge: buildExportChargeInfo(fresh ?? cancelled, req.userPlan),
  });
});

/**
 * Prepare sessions live only in the memory of the process that created
 * them (lib/prepared-exports keeps an in-memory registry), so a job
 * recovered after a restart can NEVER resolve its persisted prepareId —
 * the registry it points into died with the previous process. Feeding
 * the id to the re-run walks it straight into executeExport's
 * PREPARE_STALE hard stop, which fires only when an id is supplied
 * (gate re-run #3: two branded jobs died exactly this way after
 * mid-render restarts). Dropping the id lets the same re-run take the
 * live-download path over the persisted clip URLs and actually finish.
 * Every other param is carried over untouched, and the caller's params
 * object (the persisted job row's copy) is never mutated.
 */
export function dropPrepareIdForRecovery(params: ExportRequestBody): ExportRequestBody {
  if (params == null || typeof params !== "object" || !("prepareId" in params)) return params;
  const copy = { ...params };
  delete copy.prepareId;
  return copy;
}

/**
 * Boot recovery: re-queue export jobs orphaned by a previous process.
 * Called once from index.ts after the server starts listening. Each
 * recovered job re-runs from scratch with its persisted request params;
 * a fresh statusRef is used because the old process's live render state
 * died with it. The service-role client stands in for the user's scoped
 * client — ownership was verified when the job was created.
 */
export async function recoverInterruptedExportJobs(): Promise<void> {
  // Rebuild the prepared-export registry from the on-disk session seeds
  // before re-driving any job: prepare sessions whose files survived the
  // restart become usable again for fresh exports in this process.
  // Best-effort — job recovery must proceed even if a seed is unreadable.
  try {
    const restored = rehydratePreparedExports();
    if (restored > 0) {
      logger.info({ restored }, "[export] rehydrated prepared-export sessions from disk");
    }
  } catch (err) {
    logger.warn({ err }, "[export] prepared-export rehydration failed; continuing without it");
  }
  await recoverInterruptedJobs(async (job) => {
    const admin = getSupabaseAdmin();
    let plan = "free";
    try {
      const { data: profile } = await admin
        .from("profiles")
        .select("plan")
        .eq("id", job.userId)
        .single();
      if (profile?.plan) plan = profile.plan;
    } catch {
      /* keep "free" — watermark gating fails closed */
    }
    const ctx: ExportJobContext = {
      body: dropPrepareIdForRecovery((job.params ?? {}) as ExportRequestBody),
      userId: job.userId,
      userPlan: plan,
      userSupabase: admin,
      log: logger,
      statusRef: { current: null },
    };
    enqueueExport(() => runExportJobInBackground(job.id, ctx));
  });
}

export default router;
