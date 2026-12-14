/**
 * transcription-chunking.ts — chunk → transcribe → stitch for songs
 * over the transcription provider's per-request size limit.
 *
 * Until this module, a song file over the 25 MB provider limit failed
 * outright on the song transcription rails (routes/transcribe.ts):
 * /transcribe-url answered 413 FILE_TOO_LARGE and /transcribe rejected
 * the upload at the multer cap, and the song workflow's only answer
 * was "paste your lyrics manually" under a promise that auto-chunking
 * was "coming soon". This module IS that auto-chunking, built on the
 * pattern the streamer rail already proved (lib/clipper-scan.ts):
 * normalize the audio once with ffmpeg, split the normalized file
 * into sequential chunks that each sit under the provider limit,
 * transcribe the chunks IN ORDER, and stitch the results back
 * together — rebasing every word/segment timestamp by its chunk
 * offset so the timed result reads as one transcription of the
 * whole song.
 *
 * PRICING IS UNTOUCHED BY DESIGN: the caller prices and charges ONCE
 * from the full file's server-measured duration
 * (lib/transcription-pricing.ts — 100 VB flat ≤5 min, +20 VB per
 * additional minute rounded up) before calling into here, and refunds
 * that same single charge if anything in here throws. Chunking adds
 * provider calls, never extra charges: there is no credit code in
 * this file at all.
 *
 * Failure honesty: if the audio cannot be probed, normalized, split,
 * or ANY chunk fails to transcribe, the whole call throws — a partial
 * transcript is never stitched together and presented as the song.
 * The caller refunds and the client keeps the paste-your-lyrics
 * fallback for that genuine failure.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import {
  buildSegmentsFromWords,
  transcribeAudioTimed,
  type TimedTranscription,
  type TimedWord,
  type TranscriptionProvenance,
} from "./transcription";
import { probeAudioDurationSeconds } from "./transcription-pricing";

const execFileAsync = promisify(execFile);

/**
 * Per-request byte cap for one transcription chunk. The provider's
 * hard limit is 25 MB; chunks are planned under 24 MB (the streamer
 * rail's chunk cap) so a chunk never rides the exact edge.
 */
export const TRANSCRIBE_CHUNK_MAX_BYTES = 24 * 1024 * 1024;

/** One planned chunk: a slice of the (normalized) audio timeline. */
export interface AudioChunkPlan {
  index: number;
  /** Start of this chunk on the song's timeline, seconds. */
  startSec: number;
  /** Length of this chunk, seconds (the last chunk may run shorter). */
  durationSec: number;
}

/**
 * Plan the chunks for an audio file. Pure — exported for tests.
 *
 * A file at or under the byte cap is a single chunk covering the
 * whole timeline (the caller then skips splitting entirely). Over
 * the cap, the timeline is cut into `ceil(size / cap)` EQUAL slices:
 * equal slices keep every chunk's byte share at or under the cap for
 * the constant-bitrate normalized audio the splitter produces, and
 * equal offsets make the stitch arithmetic exact.
 *
 * Returns null when the file is over the cap but its duration is
 * unknown — without a duration there is no honest way to slice the
 * timeline, and the caller must fail (and refund) rather than guess.
 */
export function planAudioChunks(input: {
  totalBytes: number;
  durationSec: number | null | undefined;
  maxBytes?: number;
}): AudioChunkPlan[] | null {
  const maxBytes = input.maxBytes ?? TRANSCRIBE_CHUNK_MAX_BYTES;
  const duration =
    typeof input.durationSec === "number" &&
    Number.isFinite(input.durationSec) &&
    input.durationSec > 0
      ? input.durationSec
      : null;
  if (input.totalBytes <= maxBytes) {
    return [{ index: 0, startSec: 0, durationSec: duration ?? 0 }];
  }
  if (duration === null) return null;
  const chunkCount = Math.ceil(input.totalBytes / maxBytes);
  const chunkDur = duration / chunkCount;
  const plan: AudioChunkPlan[] = [];
  for (let i = 0; i < chunkCount; i++) {
    plan.push({
      index: i,
      startSec: i * chunkDur,
      durationSec: Math.min(chunkDur, duration - i * chunkDur),
    });
  }
  return plan;
}

/** A chunk's timed transcription plus where the chunk starts. */
export interface TimedChunkPart {
  offsetSec: number;
  transcription: TimedTranscription;
}

/**
 * Stitch per-chunk timed transcriptions into one transcription of
 * the whole song. Pure — exported for tests.
 *
 * Words are rebased by each chunk's offset and re-sorted, then the
 * segments are RE-DERIVED from the full rebased word stream (the
 * shared seam's rules) instead of rebasing per-chunk segments: a
 * lyric line that crosses a chunk boundary then stays one segment,
 * and segment ids stay sequential over the whole song. Words are
 * owned by word start (see the loop below), so the splitter's
 * boundary overlap never duplicates a word in the stitch. Text is
 * the chunks' texts joined in chunk order; when a chunk carries no
 * text of its own — or lost its overlapped tail words to the next
 * chunk — its kept words stand in (the seam's own fallback).
 * Duration is the furthest point any chunk reaches; language is
 * the first chunk's detected language.
 */
export function stitchTimedTranscriptions(
  parts: TimedChunkPart[],
): TimedTranscription {
  const ordered = [...parts].sort((a, b) => a.offsetSec - b.offsetSec);
  const words: TimedWord[] = [];
  const texts: string[] = [];
  let duration: number | null = null;
  let language: string | null = null;
  for (const [position, part] of ordered.entries()) {
    const t = part.transcription;
    if (language === null && t.language) language = t.language;
    /* Word ownership by word START: the splitter gives each chunk a
       short tail past its window (so a word sung across the boundary
       is captured whole), which means the next chunk transcribes
       those same seconds again. A word belongs to the chunk whose
       window its rebased start falls in — words starting at or after
       the NEXT chunk's offset are that chunk's to report, so the
       overlapped seconds are kept exactly once. When a chunk loses
       words this way, its text is rebuilt from the words it kept
       (the seam's own fallback) instead of joining its raw text,
       which would repeat the overlapped words in the transcript. */
    const nextOffset =
      position + 1 < ordered.length ? ordered[position + 1]!.offsetSec : null;
    const kept: TimedWord[] = [];
    let droppedAny = false;
    for (const w of t.words ?? []) {
      const rebased = {
        word: w.word,
        start: w.start + part.offsetSec,
        end: w.end + part.offsetSec,
      };
      if (nextOffset !== null && rebased.start >= nextOffset) {
        droppedAny = true;
        continue;
      }
      kept.push(rebased);
      words.push(rebased);
    }
    const text = droppedAny
      ? kept.map((w) => w.word).join(" ").trim()
      : (t.text ?? "").trim() || kept.map((w) => w.word).join(" ").trim();
    if (text) texts.push(text);
    const chunkEnd =
      part.offsetSec +
      (typeof t.duration === "number" && Number.isFinite(t.duration)
        ? t.duration
        : 0);
    if (chunkEnd > 0 && (duration === null || chunkEnd > duration)) {
      duration = chunkEnd;
    }
  }
  words.sort((a, b) => a.start - b.start);
  if (duration === null && words.length > 0) {
    duration = words[words.length - 1]!.end;
  }
  return {
    text: texts.join(" "),
    duration,
    language,
    words,
    segments: buildSegmentsFromWords(words),
  };
}

/**
 * Join per-chunk plain transcript texts into one transcript, in
 * chunk order. Pure — exported for tests. Empty chunks contribute
 * nothing; the join is a single space (the plain rail returns prose
 * text, and a chunk boundary mid-sentence must not invent a line
 * break the singer never took).
 */
export function joinTranscriptTexts(texts: string[]): string {
  return texts
    .map((t) => (t ?? "").trim())
    .filter((t) => t.length > 0)
    .join(" ");
}

/* ── ffmpeg splitting ────────────────────────────────────────────────
   The splitter normalizes FIRST (mono MP3 at a fixed bitrate, the
   streamer rail's extraction settings at a lyric-friendly bitrate):
   normalization is what makes the byte→time math in planAudioChunks
   true — a constant-bitrate file's bytes are proportional to its
   seconds, so equal time slices are equal byte shares. It also
   shrinks most oversize uploads (uncompressed WAV, high-bitrate
   masters) under the cap outright, in which case no chunking is
   needed at all. Speech-to-text models are trained on exactly this
   kind of audio; nothing the transcribers read is lost. */

const NORMALIZE_TIMEOUT_MS = 600_000;
const SPLIT_TIMEOUT_MS = 120_000;
const NORMALIZED_BITRATE = "64k";

/** One split piece of audio, with its place on the song's timeline. */
export interface AudioChunk {
  buffer: Buffer;
  offsetSec: number;
  durationSec: number;
}

/** Injectable seams — production uses ffmpeg + the timed seam. */
export interface SplitAudioDeps {
  probeDurationSec: (buffer: Buffer, filename: string) => Promise<number | null>;
  normalizeAndSplit: (input: {
    buffer: Buffer;
    filename: string;
    durationSec: number;
  }) => Promise<AudioChunk[]>;
}

async function normalizeAndSplitDefault(input: {
  buffer: Buffer;
  filename: string;
  durationSec: number;
}): Promise<AudioChunk[]> {
  const workDir = await mkdtemp(join(tmpdir(), "transcribe-chunks-"));
  try {
    const rawExt = extname(input.filename).toLowerCase();
    const ext = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : ".bin";
    const inPath = join(workDir, `input${ext}`);
    await writeFile(inPath, input.buffer);
    const normalizedPath = join(workDir, "normalized.mp3");
    await execFileAsync(
      "ffmpeg",
      [
        "-v", "error",
        "-i", inPath,
        "-vn", "-ac", "1", "-ar", "16000", "-b:a", NORMALIZED_BITRATE,
        "-y", normalizedPath,
      ],
      { timeout: NORMALIZE_TIMEOUT_MS },
    );
    const normalized = await readFile(normalizedPath);
    /* Normalization alone brought the file under the cap (the common
       oversize case) — one chunk, no slicing. */
    if (normalized.length <= TRANSCRIBE_CHUNK_MAX_BYTES) {
      return [{ buffer: normalized, offsetSec: 0, durationSec: input.durationSec }];
    }
    /* Plan against the NORMALIZED size: the equal slices are cut
       from this constant-bitrate file, so these are the offsets the
       stitch must use. */
    const plan = planAudioChunks({
      totalBytes: normalized.length,
      durationSec: input.durationSec,
    });
    if (!plan) {
      throw new Error(
        "Could not measure this song's length, so it cannot be split for transcription.",
      );
    }
    const chunks: AudioChunk[] = [];
    for (const chunk of plan) {
      const outPath = join(workDir, `chunk-${chunk.index}.mp3`);
      await execFileAsync(
        "ffmpeg",
        [
          "-v", "error",
          "-ss", String(chunk.startSec),
          "-t", String(chunk.durationSec + 1),
          "-i", normalizedPath,
          "-c", "copy",
          "-y", outPath,
        ],
        { timeout: SPLIT_TIMEOUT_MS },
      );
      const buf = await readFile(outPath);
      if (buf.length > TRANSCRIBE_CHUNK_MAX_BYTES) {
        throw new Error(
          "A split piece of this song is still over the size limit for transcription.",
        );
      }
      chunks.push({
        buffer: buf,
        offsetSec: chunk.startSec,
        durationSec: chunk.durationSec,
      });
    }
    return chunks;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const defaultSplitDeps: SplitAudioDeps = {
  probeDurationSec: (buffer, filename) =>
    probeAudioDurationSeconds(buffer, filename),
  normalizeAndSplit: normalizeAndSplitDefault,
};

/**
 * Split an in-memory audio file into per-chunk buffers, each under
 * the provider cap, in timeline order, with each chunk's offset.
 * A file already under the cap comes back as a single chunk holding
 * the ORIGINAL bytes untouched — the small-file path is byte-for-byte
 * the old behavior. Throws when an oversize file's duration cannot
 * be measured (no honest slicing exists) or ffmpeg fails.
 */
export async function splitAudioIntoChunks(
  input: { buffer: Buffer; filename: string },
  deps: SplitAudioDeps = defaultSplitDeps,
): Promise<AudioChunk[]> {
  if (input.buffer.length <= TRANSCRIBE_CHUNK_MAX_BYTES) {
    return [{ buffer: input.buffer, offsetSec: 0, durationSec: 0 }];
  }
  const durationSec = await deps.probeDurationSec(input.buffer, input.filename);
  if (
    durationSec === null ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    !planAudioChunks({ totalBytes: input.buffer.length, durationSec })
  ) {
    throw new Error(
      "Could not measure this song's length, so it cannot be split for transcription.",
    );
  }
  return deps.normalizeAndSplit({
    buffer: input.buffer,
    filename: input.filename,
    durationSec,
  });
}

/** Injectable seams for the chunked timed transcription. */
export interface ChunkedTimedDeps {
  split: typeof splitAudioIntoChunks;
  transcribeOne: typeof transcribeAudioTimed;
}

const defaultChunkedTimedDeps: ChunkedTimedDeps = {
  split: splitAudioIntoChunks,
  transcribeOne: transcribeAudioTimed,
};

/**
 * Transcribe a (possibly oversize) audio file with word + segment
 * timestamps: split under the provider cap, transcribe each chunk in
 * order via the shared timed seam, stitch with timestamps preserved.
 * A file under the cap is a single seam call on the original bytes —
 * identical to the pre-chunking behavior. ANY chunk failure throws,
 * so the caller's charge is refunded and no partial transcript is
 * ever returned.
 */
export async function transcribeAudioTimedChunked(
  input: {
    buffer: Buffer;
    filename: string;
    mimeType?: string;
    language?: string;
    signal?: AbortSignal;
    /**
     * Per-chunk timeout: each chunk call gets a FRESH budget of this
     * size (combined with `signal` when both are given), so a long
     * song split into many chunks is bounded per chunk — the way the
     * single-pass call was bounded per song — instead of one shared
     * budget silently shrinking as the chunk count grows.
     */
    chunkTimeoutMs?: number;
    /**
     * Engine-routing provenance, passed through to every chunk's seam
     * call (each chunk is its own provider request, so the free-tier
     * cap counts chunks individually). Defaults to the seam's own
     * default — customer audio — when omitted.
     */
    provenance?: TranscriptionProvenance;
  },
  deps: ChunkedTimedDeps = defaultChunkedTimedDeps,
): Promise<TimedTranscription> {
  const chunks = await deps.split({
    buffer: input.buffer,
    filename: input.filename,
  });
  if (chunks.length === 1) {
    return deps.transcribeOne({
      buffer: chunks[0]!.buffer,
      filename: input.filename,
      mimeType: input.mimeType,
      language: input.language,
      provenance: input.provenance,
      /* The single-chunk path keeps the caller's exact bound: their
         signal when they passed one, otherwise the per-chunk budget
         as a fresh timeout — identical to the pre-chunking call. */
      signal:
        input.signal ??
        (input.chunkTimeoutMs ? AbortSignal.timeout(input.chunkTimeoutMs) : undefined),
    });
  }
  const parts: TimedChunkPart[] = [];
  for (const [i, chunk] of chunks.entries()) {
    const timeoutSignal = input.chunkTimeoutMs
      ? AbortSignal.timeout(input.chunkTimeoutMs)
      : undefined;
    const signal =
      input.signal && timeoutSignal
        ? AbortSignal.any([input.signal, timeoutSignal])
        : (timeoutSignal ?? input.signal);
    const transcription = await deps.transcribeOne({
      buffer: chunk.buffer,
      filename: `chunk-${i}.mp3`,
      mimeType: "audio/mpeg",
      language: input.language,
      signal,
      provenance: input.provenance,
    });
    parts.push({ offsetSec: chunk.offsetSec, transcription });
  }
  return stitchTimedTranscriptions(parts);
}

/** Injectable seams for the chunked plain transcription. */
export interface ChunkedPlainDeps {
  split: typeof splitAudioIntoChunks;
  /** One plain transcription call for one under-cap buffer. */
  transcribeOne: (input: { buffer: Buffer; filename: string }) => Promise<string>;
}

/**
 * The plain-text twin of transcribeAudioTimedChunked, for the rail
 * that returns transcript text only: split under the provider cap,
 * transcribe each chunk in order with the caller's own plain call,
 * join the texts in order. A file under the cap is a single call on
 * the original bytes. ANY chunk failure throws — the caller refunds
 * and no partial transcript is returned.
 */
export async function transcribeAudioPlainChunked(
  input: { buffer: Buffer; filename: string },
  deps: ChunkedPlainDeps,
): Promise<string> {
  const chunks = await deps.split({
    buffer: input.buffer,
    filename: input.filename,
  });
  if (chunks.length === 1) {
    return deps.transcribeOne({
      buffer: chunks[0]!.buffer,
      filename: input.filename,
    });
  }
  const texts: string[] = [];
  for (const [i, chunk] of chunks.entries()) {
    texts.push(
      await deps.transcribeOne({ buffer: chunk.buffer, filename: `chunk-${i}.mp3` }),
    );
  }
  return joinTranscriptTexts(texts);
}
