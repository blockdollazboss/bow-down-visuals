import { randomUUID } from "crypto";
import { promises as fs, createWriteStream } from "fs";
import { pipeline } from "stream/promises";
import { tmpdir } from "os";
import { join } from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { desc, eq } from "drizzle-orm";
import {
  db,
  autoClipperScansTable,
  liveStreamsTable,
  type AutoClipperScanCredit,
  type AutoClipperScanMoment,
  type AutoClipperScanTranscript,
} from "@workspace/db";
import { logger } from "./logger";
import {
  chargeCredits,
  refundCreditsGuaranteed,
  buildChargeIdempotencyKey,
} from "./credits";
import { transcribeAudioTimed, buildSegmentsFromWords, type TimedWord } from "./transcription";
import {
  detectSemanticHighlights,
  SEMANTIC_VIBES,
  type SemanticHighlight,
  type SemanticVibe,
} from "./semantic-highlights";
import { DurableJobStore } from "./durable-job-store";
import { detectEnergyPeaks, LOUD_PEAK_LABEL, type EnergyPeak } from "./clipper-energy";
import {
  drizzleAutoHighlightsStore,
  roomHighlightCandidates,
  type AutoHighlightsStore,
  type HighlightCandidate,
  type HighlightStreamRow,
} from "./auto-highlights";
import { refreshSupabaseStorageUrl } from "./objectStorage";

/* ─── Auto-Clipper long scan (step 2) ───────────────────────────────────
   The scan half of the Auto-Clipper (scope §1–§4): a member hands over
   an already-resolved source (step 1's resolve output — a Twitch /
   YouTube link, an upload, or one of their own Bow Down broadcasts)
   and this job reads the WHOLE thing in the background:

     fetching-audio → transcribing → energy → scoring → done

   It rides DurableJobStore (rail 'auto-clipper-scan', migration 0335)
   so a server restart reloads a non-terminal job and resumes it —
   charged exactly once, at submit. The scan's own record persists in
   auto_clipper_scans (migration 0340): the word-timed transcript
   lives there so Quick Find re-asks (step 3) never re-transcribe,
   and the moments + source credit live there past the job TTL.

   The brain is the house's own pieces only (scope §3):
   - WORDS: Scribe v2 word-timed transcription over the full input
     (the streamer rail's chunked pattern — chunked audio, re-based
     timestamps), then lib/semantic-highlights runs PER WINDOW over
     the whole transcript. There is NO 12,000-char truncation here:
     that wall is exactly what this rail exists to remove.
   - ENERGY: ffmpeg ebur128 loudness peaks (lib/clipper-energy.ts).
     A peak coinciding with a words candidate raises its rank; a
     peak with no words becomes a moment labeled exactly
     'loud peak' with quote = null.
   - HONEST LABELS: external sources carry words + energy labels
     ONLY, and no quote is ever invented for a moment the words
     didn't produce.
   - THE ROOM (step 8, only where it truly exists): when the
     source is the member's OWN Bow Down broadcast (kind
     'bdv-live' + the stream's id), the stream's own chat / tip /
     viewer rows are read through Auto-Highlights
     (lib/auto-highlights.ts — its per-creator gate, its signal
     math, its number-rendered titles/reasons, verbatim) and the
     candidates merge into this scan's moments with the 'room'
     signal. Any gate missing — not their stream, gate off, no
     timeline, no signal rows — and the scan is words + energy
     only, with nothing about the room claimed.

   An empty find (zero surviving candidates) is an honest outcome,
   not a failure dressed as weak clips: status 'empty' + FULL
   refund. A failed job refunds in full too. Both refunds ride
   refundCreditsGuaranteed (the charge-on-failure pattern) behind
   the exactly-once claim in the job row.

   Every external seam (downloader, transcription, the text model,
   the energy pass, the ledger, the record store) is injectable —
   tests exercise the whole job through fakes, never live providers
   or live downloads. */

const execFileAsync = promisify(execFile);

/* ── Pricing ─────────────────────────────────────────────────────────────
   The scan price (scope §4 recommendation, owner-approved to proceed
   on the recommendation, flagged changeable): 300 VB for the first
   hour + 150 VB per additional STARTED hour. The base entry is
   pinned the way the streamer rail pins its analyze price — an
   env-overridable constant the API charges from
   (AUTO_CLIPPER_SCAN_CREDITS, default 300). The two constants live
   HERE, in one named place, and every charge goes through the one
   helper below. */
export const AUTO_CLIPPER_SCAN_BASE_VB =
  Number(process.env["AUTO_CLIPPER_SCAN_CREDITS"]) || 300;
export const AUTO_CLIPPER_SCAN_EXTRA_HOUR_VB = 150;

/**
 * The Auto-Clipper scan price in Visual Bucs for a source of
 * `durationSec` seconds: base for the first hour, plus the
 * per-hour rate for each additional started hour. Pure.
 *
 * NOTE (price provenance): this price carries the scope §4
 * RECOMMENDATION the owner approved proceeding on — it is a
 * one-line change here (the two constants above) when the owner
 * rules otherwise. Every other rail's price is untouched.
 */
export function autoClipperScanPriceVb(durationSec: number): number {
  const hours = Math.max(1, Math.ceil(durationSec / 3600));
  return AUTO_CLIPPER_SCAN_BASE_VB + AUTO_CLIPPER_SCAN_EXTRA_HOUR_VB * (hours - 1);
}

/* ── Contract (step 1 → step 2) ────────────────────────────────────────── */

export type AutoClipperSourceKind = "twitch" | "youtube" | "upload" | "bdv-live";

export interface AutoClipperSource {
  kind: AutoClipperSourceKind;
  sourceUrl: string | null;
  title: string;
  creatorName: string | null;
  durationSec: number;
  /** For 'upload' / 'bdv-live': identifies the stored file. */
  storageRef?: string;
  /** For 'bdv-live' only: the live_streams row this broadcast is.
   *  The step-8 room bridge keys off it — without it (or on any
   *  other kind) no room signals are ever read. */
  liveStreamId?: string;
}

export interface AutoClipperDirection {
  vibe?: string;
  text?: string;
}

export type AutoClipperScanStatus = "running" | "ready" | "empty" | "failed";
export type AutoClipperScanStage =
  | "fetching-audio"
  | "transcribing"
  | "energy"
  | "scoring"
  | "done";

export interface AutoClipperScanProgress {
  /** Real measured progress — minutes of audio transcribed so far. */
  minutesTranscribed: number;
  windowsScored: number;
  windowsTotal: number;
}

export type AutoClipperMoment = AutoClipperScanMoment;
export type AutoClipperTranscript = AutoClipperScanTranscript;

/** The scan record — auto_clipper_scans' shape (migration 0340),
 *  plus the live progress the job row carries while it runs. */
export interface AutoClipperScanRecord {
  id: string;
  userId: string;
  sourceKind: AutoClipperSourceKind;
  sourceUrl: string | null;
  sourceTitle: string;
  sourceCreator: string | null;
  durationSec: number;
  status: AutoClipperScanStatus;
  stage: AutoClipperScanStage;
  progress: AutoClipperScanProgress;
  transcript: AutoClipperTranscript | null;
  moments: AutoClipperMoment[];
  credit: AutoClipperScanCredit;
  priceVb: number;
  creditsCharged: number;
  chargeKey: string | null;
  creditsRefunded: boolean;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

interface AutoClipperScanJob {
  id: string;
  userId: string;
  createdAt: number;
  status: AutoClipperScanStatus;
  stage: AutoClipperScanStage;
  progress: AutoClipperScanProgress;
  source: AutoClipperSource;
  direction: AutoClipperDirection;
  transcript: AutoClipperTranscript | null;
  energyPeaks: EnergyPeak[] | null;
  moments: AutoClipperMoment[];
  credit: AutoClipperScanCredit;
  priceVb: number;
  creditsCharged: number;
  chargeKey: string | null;
  creditsRefunded?: boolean;
  error: string | null;
}

/* ── Injectable seams ──────────────────────────────────────────────────── */

export interface ClipperScanDeps {
  /** Fetch the source's media (audio-first for links) into workDir;
   *  returns the local media path the later stages read. */
  fetchAudio: (job: AutoClipperScanJob, workDir: string) => Promise<string>;
  /** Transcribe the media over its FULL length, reporting real
   *  minutes-transcribed progress. */
  transcribe: (
    job: AutoClipperScanJob,
    mediaPath: string,
    reportMinutes: (minutes: number) => void,
  ) => Promise<AutoClipperTranscript>;
  /** Score ONE window of timestamped transcript with the detector. */
  detectWindow: (
    windowTranscript: string,
    opts: { direction: AutoClipperDirection; durationSec: number },
  ) => Promise<SemanticHighlight[]>;
  /** The ebur128 energy pass over the media. */
  energyPeaks: (job: AutoClipperScanJob, mediaPath: string) => Promise<EnergyPeak[]>;
  /** The step-8 room bridge: Auto-Highlights candidates for the
   *  scan's own Bow Down broadcast. Consulted ONLY for kind
   *  'bdv-live' with a liveStreamId; every gate (ownership, the
   *  creator's auto-highlights switch, real signal rows) lives
   *  behind this seam, and any miss returns []. */
  roomProposals: (job: AutoClipperScanJob) => Promise<HighlightCandidate[]>;
  /** Reserve the scan price (the ledger's charge, CA idempotency key). */
  charge: (userId: string, amountVb: number, idempotencyKey: string) => Promise<number>;
  /** Guaranteed full refund (non-swallowing, one loud retry, voids
   *  the charge key only when the refund landed). */
  refund: (
    userId: string,
    amountVb: number,
    idempotencyKey: string | null,
    action: string,
  ) => Promise<boolean>;
  /** The auto_clipper_scans record store (fail-open in production). */
  persistRecord: (record: AutoClipperScanRecord) => Promise<void>;
  loadRecord: (id: string) => Promise<AutoClipperScanRecord | null>;
  listRecords: (userId: string) => Promise<AutoClipperScanRecord[]>;
}

/* ── Default seam: the record store over auto_clipper_scans ──────────────
   Fail-open like every stored-result layer in the house: a missing
   table (0340 not yet applied) or a failed write degrades to the
   in-process + generation_jobs behavior and can never error the
   rail or double-charge. */

type ScanRow = typeof autoClipperScansTable.$inferSelect;

function rowToRecord(row: ScanRow): AutoClipperScanRecord {
  return {
    id: row.id,
    userId: row.userId,
    sourceKind: row.sourceKind as AutoClipperSourceKind,
    sourceUrl: row.sourceUrl ?? null,
    sourceTitle: row.sourceTitle,
    sourceCreator: row.sourceCreator ?? null,
    durationSec: row.durationSec,
    status: row.status as AutoClipperScanStatus,
    stage: row.stage as AutoClipperScanStage,
    progress: { minutesTranscribed: 0, windowsScored: 0, windowsTotal: 0 },
    transcript: row.transcript ?? null,
    moments: row.moments ?? [],
    credit: row.credit ?? { creatorName: null, sourceUrl: null },
    priceVb: row.priceVb,
    creditsCharged: row.creditsCharged,
    chargeKey: row.chargeKey ?? null,
    creditsRefunded: row.creditsRefunded,
    error: row.error ?? null,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

async function persistRecordToDb(record: AutoClipperScanRecord): Promise<void> {
  try {
    const values = {
      id: record.id,
      userId: record.userId,
      sourceKind: record.sourceKind,
      sourceUrl: record.sourceUrl,
      sourceTitle: record.sourceTitle,
      sourceCreator: record.sourceCreator,
      durationSec: record.durationSec,
      status: record.status,
      stage: record.stage,
      transcript: record.transcript,
      moments: record.moments,
      credit: record.credit,
      priceVb: record.priceVb,
      creditsCharged: record.creditsCharged,
      chargeKey: record.chargeKey,
      creditsRefunded: record.creditsRefunded,
      error: record.error,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
    };
    await db
      .insert(autoClipperScansTable)
      .values(values)
      .onConflictDoUpdate({
        target: autoClipperScansTable.id,
        set: {
          status: values.status,
          stage: values.stage,
          transcript: values.transcript,
          moments: values.moments,
          creditsRefunded: values.creditsRefunded,
          error: values.error,
          updatedAt: values.updatedAt,
        },
      });
  } catch (err) {
    logger.warn(
      { err, scanId: record.id },
      "[auto-clipper] scan record persist failed — continuing fail-open (job row still carries the scan)",
    );
  }
}

async function loadRecordFromDb(id: string): Promise<AutoClipperScanRecord | null> {
  try {
    const [row] = await db
      .select()
      .from(autoClipperScansTable)
      .where(eq(autoClipperScansTable.id, id))
      .limit(1);
    return row ? rowToRecord(row) : null;
  } catch (err) {
    logger.warn({ err, scanId: id }, "[auto-clipper] scan record load failed — fail-open");
    return null;
  }
}

async function listRecordsFromDb(userId: string): Promise<AutoClipperScanRecord[]> {
  try {
    const rows = await db
      .select()
      .from(autoClipperScansTable)
      .where(eq(autoClipperScansTable.userId, userId))
      .orderBy(desc(autoClipperScansTable.createdAt))
      .limit(100);
    return rows.map(rowToRecord);
  } catch (err) {
    logger.warn({ err, userId }, "[auto-clipper] scan record list failed — fail-open");
    return [];
  }
}

/* ── Default seam: audio-first fetch ─────────────────────────────────────
   Link kinds go through yt-dlp's AUDIO pattern from the media
   importer (bestaudio → mp3: the scan needs ears, not eyes — tens
   of MB for hours of audio). Upload / Bow Down-live sources read
   their stored file: a direct URL is fetched, a storage ref is
   resolved through the house's signed-URL refresh first. */

const YTDLP_TIMEOUT_MS = 8 * 60_000; // the importer's per-stage ceiling
const STORAGE_FETCH_TIMEOUT_MS = 8 * 60_000;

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

/** Build the yt-dlp argument list for a scan's audio-first fetch —
 *  the media importer's audio shape. Exported for tests. */
export function buildScanAudioYtDlpArgs(sourceUrl: string, outputTemplate: string): string[] {
  return [
    "--no-playlist",
    "--no-warnings",
    "--no-progress",
    "--socket-timeout", "30",
    "--retries", "3",
    "-f", "bestaudio/best",
    "--extract-audio",
    "--audio-format", "mp3",
    "--audio-quality", "5",
    "-o", outputTemplate,
    sourceUrl,
  ];
}

async function fetchAudioDefault(job: AutoClipperScanJob, workDir: string): Promise<string> {
  const { source } = job;
  if (source.kind === "upload" || source.kind === "bdv-live") {
    const ref = source.storageRef ?? source.sourceUrl;
    if (!ref) throw new Error("This source has no stored file to scan.");
    const url = /^https?:\/\//i.test(ref) ? ref : await refreshSupabaseStorageUrl(ref);
    const resp = await fetch(url, { signal: AbortSignal.timeout(STORAGE_FETCH_TIMEOUT_MS) });
    if (!resp.ok || !resp.body) {
      throw new Error(`Could not fetch the stored source (${resp.status}).`);
    }
    const dest = join(workDir, "source-media");
    await pipeline(resp.body as Parameters<typeof pipeline>[0], createWriteStream(dest));
    return dest;
  }
  if (!source.sourceUrl) throw new Error("This source has no link to scan.");
  const ytdlp = await findYtDlp();
  if (!ytdlp) {
    throw new Error("The media downloader isn't available on this server right now — try again later.");
  }
  const outTemplate = join(workDir, "audio.%(ext)s");
  await execFileAsync(ytdlp.cmd, [...ytdlp.args, ...buildScanAudioYtDlpArgs(source.sourceUrl, outTemplate)], {
    timeout: YTDLP_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  const entries = await fs.readdir(workDir);
  const audio = entries.find((e) => e.startsWith("audio."));
  if (!audio) throw new Error("The downloader produced no audio file for this source.");
  return join(workDir, audio);
}

/* ── Default seam: chunked timed transcription ───────────────────────────
   The streamer rail's pattern, over the FULL input: extract compact
   mono audio, split it under the provider's per-request limit into
   sequential chunks, transcribe each with Scribe v2 word timings
   (lib/transcription), and re-base every word/segment timestamp by
   its chunk offset. Nothing is truncated. */

/** Scribe's per-request comfort limit — the streamer rail's chunk cap. */
const TRANSCRIBE_CHUNK_MAX_BYTES = 24 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 240_000;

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

async function transcribeDefault(
  job: AutoClipperScanJob,
  mediaPath: string,
  reportMinutes: (minutes: number) => void,
): Promise<AutoClipperTranscript> {
  const workDir = await fs.mkdtemp(join(tmpdir(), "clipper-transcribe-"));
  try {
    const durationSec =
      (await probeDurationSec(mediaPath)) ?? job.source.durationSec ?? 0;
    const audioPath = join(workDir, "audio.mp3");
    await execFileAsync("ffmpeg", [
      "-v", "error",
      "-i", mediaPath,
      "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
      "-y", audioPath,
    ], { timeout: 600_000 });
    const audioStat = await fs.stat(audioPath);

    const chunkPaths: Array<{ path: string; offsetSec: number }> = [];
    if (audioStat.size <= TRANSCRIBE_CHUNK_MAX_BYTES) {
      chunkPaths.push({ path: audioPath, offsetSec: 0 });
    } else {
      const chunkCount = Math.ceil(audioStat.size / TRANSCRIBE_CHUNK_MAX_BYTES);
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

    const words: TimedWord[] = [];
    const segments: Array<{ start: number; end: number; text: string }> = [];
    for (const [i, chunk] of chunkPaths.entries()) {
      const buf = await fs.readFile(chunk.path);
      const out = await transcribeAudioTimed({
        buffer: buf,
        filename: `chunk-${i}.mp3`,
        mimeType: "audio/mpeg",
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      });
      for (const w of out.words ?? []) {
        words.push({ word: w.word, start: w.start + chunk.offsetSec, end: w.end + chunk.offsetSec });
      }
      for (const s of out.segments ?? []) {
        const text = (s.text ?? "").trim();
        if (text) segments.push({ start: s.start + chunk.offsetSec, end: s.end + chunk.offsetSec, text });
      }
      const coveredSec =
        chunk.offsetSec + (durationSec > 0 ? durationSec / chunkPaths.length : 0);
      reportMinutes(Math.round((coveredSec / 60) * 10) / 10);
    }
    words.sort((a, b) => a.start - b.start);
    segments.sort((a, b) => a.start - b.start);
    return { words, segments, durationSec };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ── Default seams: scoring + energy + ledger ──────────────────────────── */

async function detectWindowDefault(
  windowTranscript: string,
  opts: { direction: AutoClipperDirection; durationSec: number },
): Promise<SemanticHighlight[]> {
  const vibe =
    opts.direction.vibe &&
    (SEMANTIC_VIBES as readonly string[]).includes(opts.direction.vibe)
      ? (opts.direction.vibe as SemanticVibe)
      : undefined;
  return detectSemanticHighlights(windowTranscript, {
    clipLength: 30,
    maxClips: 3,
    durationSec: opts.durationSec,
    query: opts.direction.text?.trim() ? opts.direction.text.trim() : undefined,
    vibe,
  });
}

/* ── Default seam: the step-8 room bridge ────────────────────────────────
   The bridge fires only where the room truly exists, and every
   condition is checked here, in order:
     1. the source kind is 'bdv-live' and carries the stream's id;
     2. that stream row exists and is the scanning member's OWN
        (live_streams.user_id === the scan's user) — a borrowed id
        reads nothing;
     3. the creator's auto_highlights gate is on, the stream has a
        usable timeline, and its chat / tip / viewer rows carry
        real signal — all inside roomHighlightCandidates, the same
        function the live-highlights proposal flow renders from.
   Any miss returns [] and the scan proceeds words + energy only.
   A bridge error degrades the same way (fail-open, logged): the
   room is polish on the scan, never a reason to fail it. */

export interface RoomBridgeDeps {
  loadStream: (streamId: string) => Promise<HighlightStreamRow | null>;
  store: AutoHighlightsStore;
  prefsFor?: (userId: string) => Promise<{ auto_highlights_enabled: boolean }>;
}

const defaultRoomBridgeDeps: RoomBridgeDeps = {
  loadStream: async (streamId) => {
    const rows = await db
      .select({
        id: liveStreamsTable.id,
        user_id: liveStreamsTable.user_id,
        started_at: liveStreamsTable.started_at,
        ended_at: liveStreamsTable.ended_at,
      })
      .from(liveStreamsTable)
      .where(eq(liveStreamsTable.id, streamId))
      .limit(1);
    const row = rows[0];
    return row ? { ...row, user_id: String(row.user_id) } : null;
  },
  store: drizzleAutoHighlightsStore,
};

/** The bridge's gate chain, exported so tests drive it with fakes
 *  (a planted stream row + planted signal rows) end to end. */
export async function roomCandidatesForScan(
  job: Pick<AutoClipperScanJob, "userId" | "source">,
  bridge: RoomBridgeDeps = defaultRoomBridgeDeps,
): Promise<HighlightCandidate[]> {
  if (job.source.kind !== "bdv-live") return [];
  const streamId = job.source.liveStreamId;
  if (!streamId) return [];
  const stream = await bridge.loadStream(streamId);
  if (!stream) return [];
  if (stream.user_id !== job.userId) return [];
  return roomHighlightCandidates(bridge.store, stream, bridge.prefsFor);
}

async function roomProposalsDefault(job: AutoClipperScanJob): Promise<HighlightCandidate[]> {
  try {
    return await roomCandidatesForScan(job);
  } catch (err) {
    logger.warn(
      { err, scanId: job.id },
      "[auto-clipper] room bridge failed — scan proceeds with words + energy only",
    );
    return [];
  }
}

const defaultDeps: ClipperScanDeps = {
  fetchAudio: fetchAudioDefault,
  transcribe: transcribeDefault,
  detectWindow: detectWindowDefault,
  energyPeaks: async (_job, mediaPath) => detectEnergyPeaks(mediaPath),
  roomProposals: roomProposalsDefault,
  charge: (userId, amountVb, idempotencyKey) =>
    chargeCredits(
      userId,
      amountVb,
      { action: "Auto-Clipper — Scan" },
      { idempotencyKey },
    ),
  refund: (userId, amountVb, idempotencyKey, action) =>
    refundCreditsGuaranteed(userId, amountVb, { action }, { idempotencyKey }),
  persistRecord: persistRecordToDb,
  loadRecord: loadRecordFromDb,
  listRecords: listRecordsFromDb,
};

let deps: ClipperScanDeps = defaultDeps;

/** Test seam: swap any of the scan's external dependencies for
 *  fakes. Pass null to restore the production defaults. */
export function __setClipperScanDepsForTests(
  partial: Partial<ClipperScanDeps> | null,
): void {
  deps = partial ? { ...defaultDeps, ...partial } : defaultDeps;
}

/* ── Windowing + merge/rank (pure, exported for tests) ─────────────────── */

/** Scoring window length: the detector runs per 10-minute window
 *  across the WHOLE transcript — the replacement for the streamer
 *  rail's 12,000-char truncation. */
export const SCAN_WINDOW_SEC = 600;

/** [mm:ss] with TOTAL minutes (41:00, not 00:41:00) — the marker
 *  shape the detector's prompt bases startSec on. */
export function formatScanTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

/** Render segments as a timestamped transcript — NO truncation. */
export function buildWindowTranscript(
  segments: Array<{ start: number; end: number; text: string }>,
): string {
  return segments.map((s) => `[${formatScanTimestamp(s.start)}] ${s.text}`).join("\n");
}

/** Split segments into scoring windows by start time. */
export function splitSegmentsIntoWindows(
  segments: Array<{ start: number; end: number; text: string }>,
  windowSec: number = SCAN_WINDOW_SEC,
): Array<Array<{ start: number; end: number; text: string }>> {
  const windows = new Map<number, Array<{ start: number; end: number; text: string }>>();
  for (const seg of segments) {
    const idx = Math.max(0, Math.floor(seg.start / windowSec));
    const arr = windows.get(idx) ?? [];
    arr.push(seg);
    windows.set(idx, arr);
  }
  return [...windows.entries()].sort((a, b) => a[0] - b[0]).map(([, arr]) => arr);
}

interface RankedCandidate {
  moment: AutoClipperMoment;
  directionMatch: boolean;
}

function directionMatches(
  moment: Pick<AutoClipperMoment, "title" | "reason" | "quote" | "signals">,
  direction: AutoClipperDirection,
): boolean {
  const text = direction.text?.trim().toLowerCase();
  if (!text) {
    // A vibe / default direction was the detector's instruction —
    // every words candidate it returned is a direction answer.
    // Energy alone can never match a direction.
    return moment.signals.includes("words");
  }
  const haystack = `${moment.title} ${moment.reason} ${moment.quote ?? ""}`.toLowerCase();
  const tokens = text.split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
  if (tokens.length === 0) return moment.signals.includes("words");
  return tokens.some((t) => haystack.includes(t));
}

function windowsOverlapSec(
  a: { startSec: number; endSec: number },
  b: { startSec: number; endSec: number },
): number {
  return Math.max(0, Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec));
}

/**
 * Merge + rank the scan's candidates (scope §3):
 *  - a loud peak coinciding with a words candidate adds the energy
 *    signal to that candidate (agreement raises its rank);
 *  - a peak with no words becomes its own moment, labeled exactly
 *    'loud peak', quote null, score null;
 *  - a room candidate (step 8 — own Bow Down broadcasts only, the
 *    caller gates it) whose window overlaps a words candidate by
 *    more than half the shorter window folds into it: the moment
 *    carries both signals and the room's number-rendered reason is
 *    appended verbatim after the words reason, so both provenances
 *    stay readable. A room candidate with no words overlap stands
 *    on its own with signals ['room'], its Auto-Highlights title +
 *    reason verbatim, quote null, and score null (its weighted
 *    signal score is not a model score and is never dressed as
 *    one);
 *  - overlapping candidates dedupe (the higher-ranked survives);
 *  - rank order: score (null last), then signal agreement
 *    (words+energy above either alone), then direction match.
 * Pure — exported for tests.
 */
export function mergeAndRankMoments(
  wordsCandidates: SemanticHighlight[],
  peaks: EnergyPeak[],
  direction: AutoClipperDirection,
  roomCandidates: HighlightCandidate[] = [],
): AutoClipperMoment[] {
  const ranked: RankedCandidate[] = wordsCandidates.map((h) => {
    const moment: AutoClipperMoment = {
      id: h.id,
      startSec: h.startSec,
      endSec: h.endSec,
      title: h.title,
      reason: h.reason,
      quote: h.quote ? h.quote : null,
      score: h.score,
      signals: ["words"],
      label: null,
    };
    return { moment, directionMatch: directionMatches(moment, direction) };
  });

  for (const peak of peaks) {
    const hit = ranked.find(
      (c) =>
        peak.peakSec >= c.moment.startSec - 3 &&
        peak.peakSec <= c.moment.endSec + 3,
    );
    if (hit) {
      if (!hit.moment.signals.includes("energy")) {
        hit.moment.signals = [...hit.moment.signals, "energy"];
      }
      continue;
    }
    const moment: AutoClipperMoment = {
      id: randomUUID(),
      startSec: peak.startSec,
      endSec: peak.endSec,
      title: "Loud peak",
      reason: `The audio peaks at ${peak.peakLufs} LUFS here — the loudest stretch around it.`,
      quote: null,
      score: null,
      signals: ["energy"],
      label: LOUD_PEAK_LABEL,
    };
    ranked.push({ moment, directionMatch: directionMatches(moment, direction) });
  }

  for (const cand of roomCandidates) {
    const hit = ranked.find((c) => {
      if (!c.moment.signals.includes("words")) return false;
      const overlap = windowsOverlapSec(c.moment, cand);
      const shorter = Math.min(
        c.moment.endSec - c.moment.startSec,
        cand.endSec - cand.startSec,
      );
      return shorter > 0 && overlap / shorter > 0.5;
    });
    if (hit) {
      if (!hit.moment.signals.includes("room")) {
        hit.moment.signals = [...hit.moment.signals, "room"];
      }
      if (!hit.moment.reason.includes(cand.reason)) {
        hit.moment.reason = hit.moment.reason
          ? `${hit.moment.reason} ${cand.reason}`
          : cand.reason;
      }
      continue;
    }
    const moment: AutoClipperMoment = {
      id: randomUUID(),
      startSec: cand.startSec,
      endSec: cand.endSec,
      title: cand.title,
      reason: cand.reason,
      quote: null,
      score: null,
      signals: ["room"],
      label: null,
    };
    ranked.push({ moment, directionMatch: directionMatches(moment, direction) });
  }

  const byRank = (a: RankedCandidate, b: RankedCandidate): number => {
    const sa = a.moment.score;
    const sb = b.moment.score;
    if (sa != null && sb != null && sa !== sb) return sb - sa;
    if (sa != null && sb == null) return -1;
    if (sa == null && sb != null) return 1;
    const agree = b.moment.signals.length - a.moment.signals.length;
    if (agree !== 0) return agree;
    if (a.directionMatch !== b.directionMatch) return a.directionMatch ? -1 : 1;
    return a.moment.startSec - b.moment.startSec;
  };
  ranked.sort(byRank);

  const kept: RankedCandidate[] = [];
  for (const cand of ranked) {
    const dupe = kept.some((k) => {
      const overlap = windowsOverlapSec(k.moment, cand.moment);
      const shorter = Math.min(
        k.moment.endSec - k.moment.startSec,
        cand.moment.endSec - cand.moment.startSec,
      );
      return shorter > 0 && overlap / shorter > 0.5;
    });
    if (!dupe) kept.push(cand);
  }
  kept.sort(byRank);
  return kept.map((c) => c.moment);
}

/* ── The job ───────────────────────────────────────────────────────────── */

const scanJobs = new Map<string, AutoClipperScanJob>();
const runningScans = new Set<string>();

export function recordFromJob(job: AutoClipperScanJob): AutoClipperScanRecord {
  return {
    id: job.id,
    userId: job.userId,
    sourceKind: job.source.kind,
    sourceUrl: job.source.sourceUrl,
    sourceTitle: job.source.title,
    sourceCreator: job.source.creatorName,
    durationSec: job.source.durationSec,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    transcript: job.transcript,
    moments: job.moments,
    credit: job.credit,
    priceVb: job.priceVb,
    creditsCharged: job.creditsCharged,
    chargeKey: job.chargeKey,
    creditsRefunded: job.creditsRefunded ?? false,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: Date.now(),
  };
}

async function syncScan(job: AutoClipperScanJob): Promise<void> {
  await scanJobStore.sync(job);
  await deps.persistRecord(recordFromJob(job));
}

function setStage(job: AutoClipperScanJob, stage: AutoClipperScanStage): void {
  job.stage = stage;
  void syncScan(job);
}

/**
 * The exactly-once full refund (failure OR empty find): the claim
 * lands in the job row BEFORE the refund moves (the DurableJobStore
 * avatar rule), and the refund itself is the guaranteed,
 * non-swallowing form — a landed refund voids the charge key, so
 * a retry after a refunded scan charges fresh.
 */
async function settleScanRefund(
  job: AutoClipperScanJob,
  reason: "failed" | "empty",
): Promise<void> {
  if (job.creditsCharged <= 0) return;
  const claimed = await scanJobStore.claimRefund(job);
  if (!claimed) return; // already claimed — exactly once, never twice
  const action =
    reason === "empty"
      ? "Auto-Clipper — Refund (no moments found)"
      : "Auto-Clipper — Refund (scan failed)";
  const landed = await deps.refund(job.userId, job.creditsCharged, job.chargeKey, action);
  if (!landed) {
    logger.error(
      { scanId: job.id, userId: job.userId, amount: job.creditsCharged },
      "[auto-clipper] CRITICAL: scan refund did not land after its guaranteed retry — manual reconciliation required",
    );
  }
}

async function runScanJob(job: AutoClipperScanJob): Promise<void> {
  if (job.status === "ready" || job.status === "empty" || job.status === "failed") return;
  if (runningScans.has(job.id)) return;
  runningScans.add(job.id);
  let workDir: string | null = null;
  try {
    workDir = await fs.mkdtemp(join(tmpdir(), "clipper-scan-"));
    let mediaPath: string | null = null;
    // A resumed job whose transcript AND peaks already persisted
    // skips straight to scoring — the expensive stages never re-run.
    if (!job.transcript || !job.energyPeaks) {
      setStage(job, "fetching-audio");
      mediaPath = await deps.fetchAudio(job, workDir);
    }
    if (!job.transcript) {
      setStage(job, "transcribing");
      job.transcript = await deps.transcribe(job, mediaPath!, (minutes) => {
        job.progress.minutesTranscribed = minutes;
        void syncScan(job);
      });
      await syncScan(job); // the transcript is durable before later stages run
    }
    if (!job.energyPeaks) {
      setStage(job, "energy");
      job.energyPeaks = await deps.energyPeaks(job, mediaPath!);
      await syncScan(job);
    }

    setStage(job, "scoring");
    const segments =
      job.transcript.segments.length > 0
        ? job.transcript.segments
        : buildSegmentsFromWords(job.transcript.words).map((s) => ({
            start: s.start,
            end: s.end,
            text: s.text,
          }));
    const windows = splitSegmentsIntoWindows(segments);
    job.progress.windowsTotal = windows.length;
    const wordsCandidates: SemanticHighlight[] = [];
    for (const windowSegments of windows) {
      const found = await deps.detectWindow(buildWindowTranscript(windowSegments), {
        direction: job.direction,
        durationSec: job.source.durationSec,
      });
      wordsCandidates.push(...found);
      job.progress.windowsScored += 1;
      await syncScan(job); // windows-scored progress is real, per window
    }

    // The room (step 8): only an own Bow Down broadcast can have
    // one — the seam is not even consulted for any other kind, so
    // an external source can never gain a room label here.
    let roomCandidates: HighlightCandidate[] = [];
    if (job.source.kind === "bdv-live" && job.source.liveStreamId) {
      roomCandidates = await deps.roomProposals(job).catch((err) => {
        logger.warn(
          { err, scanId: job.id },
          "[auto-clipper] room bridge failed — scan proceeds with words + energy only",
        );
        return [] as HighlightCandidate[];
      });
    }

    job.moments = mergeAndRankMoments(wordsCandidates, job.energyPeaks, job.direction, roomCandidates);
    job.stage = "done";
    if (job.moments.length === 0) {
      job.status = "empty";
      await settleScanRefund(job, "empty");
    } else {
      job.status = "ready";
    }
    await syncScan(job);
  } catch (err) {
    job.status = "failed";
    job.error = err instanceof Error ? err.message : "The scan failed.";
    logger.error({ err, scanId: job.id }, "[auto-clipper] scan job failed — refunding in full");
    await settleScanRefund(job, "failed").catch(() => {});
    await syncScan(job).catch(() => {});
  } finally {
    runningScans.delete(job.id);
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ── Durable job storage (migration 0335) ────────────────────────────────
   The Map is the working cache; generation_jobs is the record. A
   lookup that misses the Map rehydrates the job and RESUMES its
   worker — the job's inputs (the resolved source + direction)
   ride on the record itself, so a resume is always possible and
   the settle path below should never fire; it exists for the
   store contract. TTL is 24h, not the sweeper's 2h: a scan of an
   hours-long stream must outlive the short-generation clock. */
const scanJobStore = new DurableJobStore<AutoClipperScanJob>(scanJobs, {
  rail: "auto-clipper-scan",
  statusOf: (j) => j.status,
  isTerminalStatus: (s) => s === "ready" || s === "empty" || s === "failed",
  setFailed: (j, error) => {
    j.status = "failed";
    j.error = error;
  },
  amountOf: (j) => j.creditsCharged,
  chargeKeyOf: (j) => j.chargeKey ?? null,
  refundAction: "Auto-Clipper — Refund (scan failed)",
  settleError: "The scan was interrupted by a server restart — your Visual Bucs were refunded.",
  resume: async (j) => {
    void runScanJob(j);
    return true; // the worker settles the job itself (store contract)
  },
  ttlMs: 24 * 60 * 60 * 1000,
});

export function getAutoClipperScanJob(id: string): AutoClipperScanJob | undefined {
  return scanJobs.get(id);
}

/** Test hook: simulate a restart — the in-process cache empties,
 *  the durable rows (job store + scan records) survive. */
export function __resetAutoClipperScansForTests(): void {
  scanJobs.clear();
  runningScans.clear();
}

/* ── Submit + reads (the route's surface) ──────────────────────────────── */

export interface SubmitScanResult {
  scan: AutoClipperScanRecord;
  priceVb: number;
  creditsRemaining: number;
  replayed: boolean;
}

/**
 * Submit a scan: price from the source's duration, reserve the
 * charge with its CA idempotency key, persist the scan row + the
 * durable job, and fire the worker detached. A twin submit (same
 * source + direction) collapses onto the existing scan — the
 * ledger suppresses the duplicate charge and the existing job is
 * returned, never a second scan.
 *
 * The price below carries the scope §4 recommendation the owner
 * approved proceeding on (see autoClipperScanPriceVb) — a one-line
 * change when the owner rules otherwise.
 */
export async function submitAutoClipperScan(
  userId: string,
  source: AutoClipperSource,
  direction: AutoClipperDirection,
): Promise<SubmitScanResult> {
  const priceVb = autoClipperScanPriceVb(source.durationSec);
  const chargeKey = buildChargeIdempotencyKey("auto-clipper-scan", userId, null, {
    source,
    direction,
  });
  const creditsRemaining = await deps.charge(userId, priceVb, chargeKey);

  const existing =
    [...scanJobs.values()].find(
      (j) => j.chargeKey === chargeKey && j.status !== "failed",
    ) ??
    (await scanJobStore
      .findByChargeKey(chargeKey)
      .then((j) => (j && j.status !== "failed" ? j : undefined)));
  if (existing) {
    return { scan: recordFromJob(existing), priceVb: existing.priceVb, creditsRemaining, replayed: true };
  }

  const job: AutoClipperScanJob = {
    id: randomUUID(),
    userId,
    createdAt: Date.now(),
    status: "running",
    stage: "fetching-audio",
    progress: { minutesTranscribed: 0, windowsScored: 0, windowsTotal: 0 },
    source,
    direction,
    transcript: null,
    energyPeaks: null,
    moments: [],
    credit: { creatorName: source.creatorName, sourceUrl: source.sourceUrl },
    priceVb,
    creditsCharged: priceVb,
    chargeKey,
    creditsRefunded: false,
    error: null,
  };
  scanJobs.set(job.id, job);
  await scanJobStore.persist(job); // the job row lands before the worker fires
  await deps.persistRecord(recordFromJob(job));
  void runScanJob(job);
  return { scan: recordFromJob(job), priceVb, creditsRemaining, replayed: false };
}

/** Owner-scoped scan read: the job store first (a non-terminal
 *  rehydrated job resumes), the scan record as the durable answer. */
export async function getAutoClipperScan(
  id: string,
  userId: string,
): Promise<AutoClipperScanRecord | null> {
  const job = await scanJobStore.find(id);
  if (job) {
    if (job.userId !== userId) return null;
    return recordFromJob(job);
  }
  const record = await deps.loadRecord(id);
  if (!record || record.userId !== userId) return null;
  return record;
}

/** The member's scans, newest first — live jobs merged over the
 *  persisted records so an in-flight scan always lists. */
export async function listAutoClipperScans(
  userId: string,
): Promise<AutoClipperScanRecord[]> {
  const records = await deps.listRecords(userId);
  const byId = new Map(records.map((r) => [r.id, r]));
  for (const job of scanJobs.values()) {
    if (job.userId === userId) byId.set(job.id, recordFromJob(job));
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/* ── Quick Find (step 3) ─────────────────────────────────────────────────
   The describe-a-moment re-ask over a COMPLETED scan (scope §3's
   "Quick Find", §8 step 4): the member's description becomes the
   semantic detector's direction and runs per window over the
   scan's PERSISTED word-timed transcript — the words the scan
   already paid to transcribe. A find therefore NEVER charges,
   NEVER refunds, and NEVER re-transcribes: it reads the stored
   transcript and calls the text model only, through the same
   injectable detectWindow seam the scan scores with.

   Honesty rules, same as the scan's:
   - a candidate is returned only when it is CONFIRMED against the
     transcript text — the words it rests on must actually be in
     the stored words inside (or right beside) its window. A match
     whose supporting words aren't in the transcript is discarded,
     never approximated into existence.
   - zero confirmed matches is an honest "not in this one"
     (matches: [] + notFound at the route), never invented windows.
   - find results are a separate list: the scan record's stored
     moments are the scan's truth and are NOT mutated here — the
     page merges the two lists client-side. */

/** Cap on returned matches — a described moment is a pinpoint ask,
 *  and the Smart Clips propose flow caps its proposals at 10 too. */
export const QUICK_FIND_MAX_MATCHES = 10;

/** ± seconds of slack when checking a candidate's window against
 *  the spoken words — the detector's windows are normalized to a
 *  clip length, so a quote can sit a breath outside the edges. */
const FIND_CONFIRM_SLACK_SEC = 5;

function normalizeSpokenText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The normalized spoken text inside [startSec, endSec] (± slack),
 *  from the transcript's WORD timings — the persisted truth. Falls
 *  back to segment text when a transcript carries no words. */
function spokenTextInWindow(
  transcript: AutoClipperTranscript,
  startSec: number,
  endSec: number,
): string {
  const lo = startSec - FIND_CONFIRM_SLACK_SEC;
  const hi = endSec + FIND_CONFIRM_SLACK_SEC;
  if (transcript.words.length > 0) {
    return normalizeSpokenText(
      transcript.words
        .filter((w) => w.end >= lo && w.start <= hi)
        .map((w) => w.word)
        .join(" "),
    );
  }
  return normalizeSpokenText(
    transcript.segments
      .filter((s) => s.end >= lo && s.start <= hi)
      .map((s) => s.text)
      .join(" "),
  );
}

/**
 * Confirm one detector candidate against the transcript text
 * (scope §3: "matches are confirmed against the transcript text
 * before they're shown"). The candidate's quote — the line it
 * claims to rest on — must appear in the words actually spoken in
 * its window. A candidate with no quote is confirmed only by words
 * genuinely spoken inside its window; a window over silence (or
 * words that were never said) confirms nothing. Pure — exported
 * for tests.
 */
export function confirmFindCandidate(
  candidate: Pick<SemanticHighlight, "startSec" | "endSec" | "quote">,
  transcript: AutoClipperTranscript,
): boolean {
  const spoken = spokenTextInWindow(transcript, candidate.startSec, candidate.endSec);
  if (!spoken) return false; // nothing was said there — nothing to rest on
  const quote = candidate.quote ? normalizeSpokenText(candidate.quote) : "";
  if (!quote) return true; // no line claimed; spoken words in the window are the support
  return spoken.includes(quote);
}

export type AutoClipperFindOutcome =
  | { kind: "ok"; matches: AutoClipperMoment[] }
  | { kind: "missing" }
  | { kind: "running"; stage: AutoClipperScanStage }
  | { kind: "failed"; error: string | null };

/**
 * Quick Find over one scan, owner-scoped exactly like the reads
 * (another member's scan is "missing", never a leak). Runs only
 * over a completed scan: 'ready' searches the moments' source
 * words; 'empty' searches too — an empty scan's transcript is
 * real, and a find over it honestly answers not-found. A running
 * scan and a failed scan are reported as their own states, never
 * searched half-way. The scan record is read, never written.
 */
export async function findInAutoClipperScan(
  id: string,
  userId: string,
  description: string,
): Promise<AutoClipperFindOutcome> {
  const record = await getAutoClipperScan(id, userId);
  if (!record) return { kind: "missing" };
  if (record.status === "running") return { kind: "running", stage: record.stage };
  if (record.status === "failed") return { kind: "failed", error: record.error };

  const transcript = record.transcript;
  if (!transcript) {
    // A completed scan always persists its transcript before
    // scoring; a record without one has no words to search, and
    // the honest answer is the same not-found a wordless scan gives.
    return { kind: "ok", matches: [] };
  }
  const segments =
    transcript.segments.length > 0
      ? transcript.segments
      : buildSegmentsFromWords(transcript.words).map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
        }));
  const windows = splitSegmentsIntoWindows(segments);
  const candidates: SemanticHighlight[] = [];
  for (const windowSegments of windows) {
    const found = await deps.detectWindow(buildWindowTranscript(windowSegments), {
      direction: { text: description },
      durationSec: record.durationSec,
    });
    candidates.push(...found);
  }
  const confirmed = candidates.filter((c) => confirmFindCandidate(c, transcript));
  const matches = mergeAndRankMoments(confirmed, [], { text: description }).slice(
    0,
    QUICK_FIND_MAX_MATCHES,
  );
  return { kind: "ok", matches };
}

/** Test hook: run a scan job to completion in-process (the worker
 *  normally runs detached from the submit request). */
export async function __runAutoClipperScanForTests(id: string): Promise<void> {
  const job = scanJobs.get(id);
  if (job) await runScanJob(job);
}
