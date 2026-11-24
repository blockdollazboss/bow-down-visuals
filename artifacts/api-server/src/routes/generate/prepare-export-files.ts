import { Router } from "express";
import { z } from "zod";
import { execFile } from "child_process";
import { promisify } from "util";
import { createWriteStream, existsSync, mkdirSync, statSync } from "fs";
import { pipeline } from "stream/promises";
import { randomUUID } from "crypto";
import path from "path";
import os from "os";
import { requireAuth } from "../../middlewares/require-auth";
import { registerPreparedExport, PREPARE_TTL_MS, type PreparedClipEntry, type PreparedAudioEntry } from "../../lib/prepared-exports";
import { HouseJobError, memberJobError } from "../../lib/job-error";
import { refreshSupabaseStorageUrl } from "../../lib/objectStorage";
import { fetchPublicUrl } from "../../lib/safe-fetch";

const execFileAsync = promisify(execFile);
const router = Router();


const SUPABASE_HOST = (() => {
  const url = process.env["SUPABASE_URL"] ?? "";
  try { return new URL(url).host; } catch { return ""; }
})();

/** Priority order for URL field discovery — first non-empty http URL wins */
const URL_FIELD_PRIORITY = [
  "scene.demoClipUrl",
  "scene.clipUrl",
  "scene.clip_url",
  "scene.videoUrl",
  "scene.video_url",
  "scene.runwayOutputUrl",
  "scene.runway_output_url",
  "scene.generatedClipUrl",
  "scene.generated_clip_url",
  "clip.url",
  "clip.videoUrl",
  "clip.video_url",
  "clip.outputUrl",
  "clip.output_url",
  "clip.assetUrl",
  "clip.asset_url",
  "clip.runwayUrl",
  "clip.runway_url",
  "clip.storageUrl",
  "clip.storage_url",
];

function findSourceUrl(urlFields: Record<string, string>): { fieldName: string; url: string } | null {
  for (const field of URL_FIELD_PRIORITY) {
    const val = urlFields[field];
    if (val && val.startsWith("http")) {
      return { fieldName: field, url: val };
    }
  }
  // Fallback: try any remaining field not in the priority list
  for (const [field, val] of Object.entries(urlFields)) {
    if (val && val.startsWith("http")) {
      return { fieldName: field, url: val };
    }
  }
  return null;
}

function detectSourceType(url: string): string {
  if (SUPABASE_HOST && url.includes(SUPABASE_HOST)) return "supabase-storage";
  if (url.includes("dnznrvs05pmza.cloudfront.net")) return "runway-cloudfront";
  if (url.toLowerCase().includes("runway")) return "runway";
  return "http";
}

async function headCheck(url: string): Promise<{ status: number; ok: boolean }> {
  try {
    // SSRF guard (Aikido #7): caller-supplied URL — shared safe-fetch door.
    const r = await fetchPublicUrl(url, { method: "HEAD", signal: AbortSignal.timeout(15_000) });
    return { status: r.status, ok: r.ok };
  } catch {
    return { status: 0, ok: false };
  }
}

interface DownloadResult {
  status: number;
  contentType: string;
  bytesWritten: number;
}

async function downloadToFile(url: string, dest: string): Promise<DownloadResult> {
  // SSRF guard (Aikido #7): caller-supplied URL — shared safe-fetch door.
  // Failure copy is house text only: no upstream status, URL, or headers
  // are reflected back to the caller.
  const res = await fetchPublicUrl(url, { signal: AbortSignal.timeout(120_000) });
  const contentType = res.headers.get("content-type") ?? "";
  const status = res.status;

  if (!res.ok) {
    // W8-A02: house-authored — thrown as HouseJobError so the per-item
    // catch keeps this copy while mapping raw seam errors to a fallback.
    throw new HouseJobError(
      "Download failed. The clip URL may be expired or invalid. Re-generate this clip.",
    );
  }

  // Reject if the server returned HTML/JSON instead of video data
  const ctLower = contentType.toLowerCase();
  const isBadContent =
    ctLower.startsWith("text/") ||
    ctLower.startsWith("application/json") ||
    ctLower.startsWith("application/xml");
  if (isBadContent) {
    throw new HouseJobError(
      "URL returned something that is not video data. " +
      "The clip URL may be expired or invalid. Re-generate this clip.",
    );
  }

  const ws = createWriteStream(dest);
  await pipeline(res.body as Parameters<typeof pipeline>[0], ws);

  const bytesWritten = existsSync(dest) ? statSync(dest).size : 0;
  return { status, contentType, bytesWritten };
}

interface ProbeResult {
  valid: boolean;
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  error: string | null;
}

async function probeClip(filePath: string, onError?: (e: unknown) => void): Promise<ProbeResult> {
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
    if (!vs) return { valid: false, duration: 0, width: 0, height: 0, fps: 0, codec: "", error: "no video stream" };
    const dur = parseFloat(info.format?.duration ?? vs.duration ?? "0");
    if (isNaN(dur) || dur <= 0) return { valid: false, duration: 0, width: 0, height: 0, fps: 0, codec: "", error: "zero or invalid duration" };
    let fps = 0;
    if (vs.r_frame_rate) {
      const [num, den] = vs.r_frame_rate.split("/").map(Number);
      if (num && den) fps = Math.round((num / den) * 100) / 100;
    }
    return { valid: true, duration: dur, width: vs.width ?? 0, height: vs.height ?? 0, fps, codec: vs.codec_name ?? "", error: null };
  } catch (e) {
    /* W7-D05: the exec error text carries the ffprobe command line +
       internal temp path and flows into the member response — return
       the house probe string; the raw error goes to the caller's log. */
    onError?.(e);
    return { valid: false, duration: 0, width: 0, height: 0, fps: 0, codec: "", error: "could not read the clip" };
  }
}

interface AudioProbeResult {
  valid: boolean;
  duration: number;
  codec: string;
  error: string | null;
}

async function probeAudio(filePath: string, onError?: (e: unknown) => void): Promise<AudioProbeResult> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "quiet", "-print_format", "json", "-show_streams", "-show_format", filePath],
      { timeout: 30_000 },
    );
    const info = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string; codec_name?: string; duration?: string }>;
      format?: { duration?: string };
    };
    const as_ = info.streams?.find((s) => s.codec_type === "audio");
    if (!as_) return { valid: false, duration: 0, codec: "", error: "no audio stream" };
    const dur = parseFloat(info.format?.duration ?? as_.duration ?? "0");
    if (isNaN(dur) || dur <= 0) return { valid: false, duration: 0, codec: as_.codec_name ?? "", error: "zero or invalid audio duration" };
    return { valid: true, duration: dur, codec: as_.codec_name ?? "", error: null };
  } catch (e) {
    /* W7-D05: house probe string only (see probeClip); raw to log. */
    onError?.(e);
    return { valid: false, duration: 0, codec: "", error: "could not read the audio" };
  }
}

/** Download audio without rejecting non-video content-types (audio/* expected) */
async function downloadAudioToFile(url: string, dest: string): Promise<DownloadResult> {
  // SSRF guard (Aikido #7): caller-supplied URL — shared safe-fetch door,
  // house failure copy only (no upstream status/URL/headers reflected).
  const res = await fetchPublicUrl(url, { signal: AbortSignal.timeout(120_000) });
  const contentType = res.headers.get("content-type") ?? "";
  const status = res.status;
  if (!res.ok) {
    // W8-A02: house-authored (HouseJobError) — see downloadToFile.
    throw new HouseJobError(
      "Audio download failed. The audio URL may be expired or invalid.",
    );
  }
  const ctLower = contentType.toLowerCase();
  if (ctLower.startsWith("text/") || ctLower.startsWith("application/json") || ctLower.startsWith("application/xml")) {
    throw new HouseJobError(
      "Audio URL returned something that is not audio data. " +
      "The audio URL may be expired or invalid.",
    );
  }
  const ws = createWriteStream(dest);
  await pipeline(res.body as Parameters<typeof pipeline>[0], ws);
  const bytesWritten = existsSync(dest) ? statSync(dest).size : 0;
  return { status, contentType, bytesWritten };
}

async function tryFreshSignedUrl(url: string): Promise<{ url: string; changed: boolean }> {
  /* R2/Supabase storage layer: refreshSupabaseStorageUrl re-signs our
     own storage URLs (refs and previously-minted signed/public URLs for
     the known buckets) from R2 first, Supabase second, and returns the
     input unchanged for anything else — the same fail-soft contract
     this helper always had. The old implementation asked the Replit
     sidecar at 127.0.0.1:1106 to sign, which does not exist on Render,
     so on the live host it could only ever return the stale URL. */
  const fresh = await refreshSupabaseStorageUrl(url);
  return { url: fresh, changed: fresh !== url };
}

/* ── POST /api/prepare-export-files ─────────────────── */

interface ClipInput {
  sceneNumber: number;
  sceneTitle: string;
  clipId: string | null;
  provider: string | null;
  approved: boolean;
  selected: boolean;
  /** All candidate URL fields from the scene/clip object */
  urlFields: Record<string, string>;
}

const clipInputSchema = z.object({
  sceneNumber: z.number(),
  sceneTitle: z.string(),
  clipId: z.string().nullable(),
  provider: z.string().nullable(),
  approved: z.boolean(),
  selected: z.boolean(),
  urlFields: z.record(z.string(), z.string()),
});

const prepareExportFilesSchema = z.object({
  projectId: z.string().min(1),
  clips: z.array(clipInputSchema).min(1),
  /** Exact master-player audio URL — null when project has no audio */
  audioUrl: z.string().nullish(),
});

router.post("/prepare-export-files", requireAuth, async (req, res) => {
  const bodyParse = prepareExportFilesSchema.safeParse(req.body ?? {});
  if (!bodyParse.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: bodyParse.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { projectId, clips, audioUrl } = bodyParse.data;

  if (!projectId?.trim()) {
    res.status(400).json({ error: "projectId is required" });
    return;
  }
  if (!Array.isArray(clips) || clips.length === 0) {
    res.status(400).json({ error: "clips must be a non-empty array" });
    return;
  }

  try {
  const prepareId = randomUUID();
  /* W7-D07: the directory is named from the server-generated prepareId
     UUID only — the caller-supplied projectId is data (registry +
     response), never a path segment: a traversal-shaped projectId
     ("a/../../evil") previously steered this mkdir outside tmpdir. */
  const exportDir = path.join(os.tmpdir(), `export-${prepareId}`);
  mkdirSync(exportDir, { recursive: true });

  req.log.info({
    msg: "EXPORT DEBUG START",
    projectId,
    prepareId,
    totalScenes: clips.length,
    scenes: clips.map((c) => ({
      n: c.sceneNumber,
      title: c.sceneTitle.slice(0, 60),
      urlFieldKeys: Object.keys(c.urlFields),
    })),
  }, "EXPORT DEBUG START");

  const results: PreparedClipEntry[] = [];

  for (const clip of clips) {
    const entry: PreparedClipEntry = {
      sceneNumber: clip.sceneNumber,
      sceneTitle: clip.sceneTitle,
      clipDbId: clip.clipId ?? null,
      provider: clip.provider ?? null,
      approved: clip.approved,
      selected: clip.selected,
      sourceFieldName: "",
      originalUrl: "",
      resolvedUrl: "",
      sourceType: "",
      sourceUrlStartsWithHttp: false,
      sourceUrlDownloadable: false,
      localPath: "",
      fileWritten: false,
      fileExistsAfterWrite: false,
      fileSize: 0,
      duration: 0,
      width: 0,
      height: 0,
      fps: 0,
      codec: "",
      ffprobeValid: false,
      readyForFFmpeg: false,
      error: null,
      responseStatus: 0,
      contentType: "",
    };

    try {
      // ── URL discovery ──────────────────────────────────
      const found = findSourceUrl(clip.urlFields);

      if (!found) {
        const scannedFields = Object.keys(clip.urlFields).join(", ") || "(none)";
        throw new HouseJobError(
          `Scene ${clip.sceneNumber}: no downloadable URL found. ` +
          `Scanned fields: ${scannedFields}. ` +
          `All values were empty or did not start with http. ` +
          `Click Sync Missing Clips or regenerate this scene.`,
        );
      }

      entry.sourceFieldName = found.fieldName;
      entry.originalUrl = found.url;
      entry.resolvedUrl = found.url;
      entry.sourceType = detectSourceType(found.url);
      entry.sourceUrlStartsWithHttp = found.url.startsWith("http");

      req.log.info({
        msg: "EXPORT DEBUG SCENE",
        scene: clip.sceneNumber,
        sceneTitle: clip.sceneTitle.slice(0, 60),
        sourceField: found.fieldName,
        sourceUrl: found.url.slice(0, 120),
        sourceType: entry.sourceType,
        urlFieldsScanned: Object.keys(clip.urlFields),
      }, `Scene ${clip.sceneNumber} found source field: ${found.fieldName}`);

      // ── HEAD check ────────────────────────────────────
      const hc = await headCheck(found.url);
      entry.sourceUrlDownloadable = hc.ok;

      req.log.info({
        scene: clip.sceneNumber,
        headStatus: hc.status,
        headOk: hc.ok,
      }, `Scene ${clip.sceneNumber} HEAD check`);

      if (entry.sourceType === "supabase-storage") {
        const { url: freshUrl, changed } = await tryFreshSignedUrl(found.url);
        if (changed) {
          entry.resolvedUrl = freshUrl;
          req.log.info({ scene: clip.sceneNumber }, "[prepare] fresh signed URL generated for Supabase clip");
        } else if (!hc.ok) {
          req.log.warn({ scene: clip.sceneNumber, httpStatus: hc.status }, "[prepare] Supabase HEAD failed, using original URL");
        }
      } else if (!hc.ok) {
        req.log.warn({ scene: clip.sceneNumber, httpStatus: hc.status, type: entry.sourceType }, "[prepare] HEAD check non-200, will attempt download anyway");
      }

      // ── Download ──────────────────────────────────────
      const localPath = path.join(exportDir, `clip-scene-${clip.sceneNumber}.mp4`);

      req.log.info({
        scene: clip.sceneNumber,
        resolvedUrl: entry.resolvedUrl.slice(0, 120),
        localPath,
      }, `Scene ${clip.sceneNumber} source URL: ${entry.resolvedUrl.slice(0, 120)}`);

      let dlResult: DownloadResult;
      try {
        dlResult = await downloadToFile(entry.resolvedUrl, localPath);
        entry.fileWritten = true;
        entry.responseStatus = dlResult.status;
        entry.contentType = dlResult.contentType;
      } catch (dlErr) {
        entry.fileWritten = false;
        // W8-A02: the download seam can throw raw fetch / stream prose —
        // it goes to the log only. The member copy keeps downloadToFile's
        // own house sentence when that is what failed, else the house
        // download-failure sentence.
        req.log.warn({ err: dlErr, scene: clip.sceneNumber }, "[prepare] clip download failed");
        throw new HouseJobError(
          `Scene ${clip.sceneNumber} clip download failed: ${memberJobError(dlErr, "Download failed. The clip URL may be expired or invalid. Re-generate this clip.")}`,
        );
      }

      const fileExists = existsSync(localPath);
      entry.fileExistsAfterWrite = fileExists;

      req.log.info({
        scene: clip.sceneNumber,
        downloadStatus: dlResult.status,
        contentType: dlResult.contentType || "(none)",
        bytesWritten: dlResult.bytesWritten,
        localPath,
        fileWritten: entry.fileWritten,
        fileExistsAfterWrite: fileExists,
      }, `Scene ${clip.sceneNumber} download status: ${dlResult.status} content-type: ${dlResult.contentType || "(none)"} local path: ${localPath} bytes written: ${dlResult.bytesWritten}`);

      if (!fileExists) {
        throw new HouseJobError(`Scene ${clip.sceneNumber} local export file was not created after write.`);
      }

      const fileSize = statSync(localPath).size;
      entry.localPath = localPath;
      entry.fileSize = fileSize;

      req.log.info({
        scene: clip.sceneNumber,
        fileSize,
      }, `Scene ${clip.sceneNumber} file exists: true  file size: ${fileSize} bytes`);

      if (fileSize < 2048) {
        throw new HouseJobError(
          `Scene ${clip.sceneNumber} clip download appears incomplete — file is only ${fileSize} bytes.`,
        );
      }

      // ── ffprobe ───────────────────────────────────────
      const probe = await probeClip(localPath, (e) => req.log.error({ err: e, scene: clip.sceneNumber }, "[prepare] ffprobe clip probe failed"));
      entry.ffprobeValid = probe.valid;
      entry.duration = probe.duration;
      entry.width = probe.width;
      entry.height = probe.height;
      entry.fps = probe.fps;
      entry.codec = probe.codec;

      req.log.info({
        scene: clip.sceneNumber,
        ffprobeValid: probe.valid,
        duration: probe.valid ? probe.duration.toFixed(2) : "n/a",
        resolution: probe.valid ? `${probe.width}x${probe.height}` : "n/a",
        codec: probe.codec || "n/a",
      }, `Scene ${clip.sceneNumber} ffprobe valid: ${probe.valid}${probe.error ? ` error: ${probe.error}` : ""}`);

      if (!probe.valid) {
        // probe.error is house text only (W7-D05) — safe to carry.
        throw new HouseJobError(`Scene ${clip.sceneNumber} ffprobe invalid: ${probe.error}`);
      }

      entry.readyForFFmpeg = true;
      req.log.info({
        scene: clip.sceneNumber,
        fileSize,
        duration: probe.duration.toFixed(2),
        resolution: `${probe.width}x${probe.height}`,
      }, `Scene ${clip.sceneNumber} ready for FFmpeg: YES ✓`);

    } catch (e) {
      // W8-A02: only house-authored errors (HouseJobError) reach the
      // member response verbatim; anything else maps to the house
      // fallback and the raw error stays in this log line.
      entry.error = memberJobError(e, `Scene ${clip.sceneNumber} clip could not be prepared. Please try again.`);
      entry.readyForFFmpeg = false;
      req.log.warn({ scene: clip.sceneNumber, err: e, error: entry.error }, `Scene ${clip.sceneNumber} FAILED: ${entry.error}`);
    }

    results.push(entry);
  }

  /* ── Audio: download + ffprobe the SAME master-player audio URL ── */
  let audio: PreparedAudioEntry | null = null;
  const audioRequested = !!audioUrl && audioUrl.trim().startsWith("http");

  if (audioRequested) {
    const a: PreparedAudioEntry = {
      requested: true,
      sourceUrl: audioUrl!,
      localPath: "",
      fileWritten: false,
      fileExistsAfterWrite: false,
      fileSize: 0,
      duration: 0,
      ffprobeValid: false,
      ready: false,
      error: null,
      responseStatus: 0,
      contentType: "",
    };
    try {
      let resolvedAudio = audioUrl!;
      if (SUPABASE_HOST && resolvedAudio.includes(SUPABASE_HOST)) {
        const { url: freshUrl, changed } = await tryFreshSignedUrl(resolvedAudio);
        if (changed) resolvedAudio = freshUrl;
      }
      const ext = resolvedAudio.includes(".mp3") ? ".mp3"
        : resolvedAudio.includes(".ogg") ? ".ogg"
        : resolvedAudio.includes(".wav") ? ".wav" : ".aac";
      const audioPath = path.join(exportDir, `audio${ext}`);

      req.log.info({ audioUrl: resolvedAudio.slice(0, 120) }, "EXPORT DEBUG AUDIO download");
      const dl = await downloadAudioToFile(resolvedAudio, audioPath);
      a.fileWritten = true;
      a.responseStatus = dl.status;
      a.contentType = dl.contentType;

      const exists = existsSync(audioPath);
      a.fileExistsAfterWrite = exists;
      if (!exists) throw new HouseJobError("Audio file was not created after write.");

      a.localPath = audioPath;
      a.fileSize = statSync(audioPath).size;
      if (a.fileSize < 1024) throw new HouseJobError(`Audio download incomplete — only ${a.fileSize} bytes.`);

      const probe = await probeAudio(audioPath, (e) => req.log.error({ err: e }, "[prepare] ffprobe audio probe failed"));
      a.ffprobeValid = probe.valid;
      a.duration = probe.duration;
      if (!probe.valid) throw new HouseJobError(`Audio ffprobe invalid: ${probe.error}`);

      a.ready = true;
      req.log.info({
        audioStatus: dl.status,
        contentType: dl.contentType || "(none)",
        fileSize: a.fileSize,
        duration: probe.duration.toFixed(2),
      }, `EXPORT DEBUG AUDIO ready: YES ✓ status: ${dl.status} size: ${a.fileSize} bytes duration: ${probe.duration.toFixed(2)}`);
    } catch (e) {
      // W8-A02: house-only member copy (see the clip catch); raw to log.
      a.error = memberJobError(e, "Audio download failed. The audio URL may be expired or invalid.");
      a.ready = false;
      req.log.warn({ err: e, error: a.error }, `EXPORT DEBUG AUDIO FAILED: ${a.error}`);
    }
    audio = a;
  } else {
    req.log.info("EXPORT DEBUG AUDIO: no audio URL supplied — exporting video only");
  }

  const clipsReady = results.length > 0 && results.every((r) => r.readyForFFmpeg);
  const audioReady = !audioRequested || (audio?.ready ?? false);
  const allReady = clipsReady && audioReady;
  const readyCount = results.filter((r) => r.readyForFFmpeg).length;

  req.log.info({
    msg: "EXPORT DEBUG END",
    prepareId,
    allReady,
    clipsReady,
    audioReady,
    audioRequested,
    readyCount,
    total: results.length,
    failedScenes: results.filter((r) => !r.readyForFFmpeg).map((r) => r.sceneNumber),
  }, `EXPORT DEBUG END — clips: ${readyCount}/${results.length} audio: ${audioRequested ? (audioReady ? "ready" : "FAILED") : "none"} allReady: ${allReady}`);

  const createdAt = Date.now();
  registerPreparedExport(prepareId, {
    projectId,
    exportDir,
    clips: results,
    audio,
    allReady,
    createdAt,
  });

  /* W8-A02: server filesystem paths are internal detail — the response
     omits exportDir and each entry's localPath. The registry record
     above keeps them server-side for the export step; the FE
     diagnostics grid renders "—" for a missing localPath. */
  const memberClips = results.map(({ localPath: _serverPath, ...rest }) => rest);
  const memberAudio = audio
    ? (({ localPath: _serverPath, ...rest }) => rest)(audio)
    : null;
  res.json({
    prepareId,
    allReady,
    totalClips: results.length,
    readyClips: readyCount,
    clips: memberClips,
    audio: memberAudio,
    audioRequested,
    audioReady,
    createdAt,
    expiresAt: createdAt + PREPARE_TTL_MS,
  });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    req.log.error({ err: e }, "EXPORT DEBUG: prepare-export-files unexpected failure");
    if (!res.headersSent) {
      res.status(500).json({ error: "Prepare failed. Please try again." });
    }
  }
});

export default router;
