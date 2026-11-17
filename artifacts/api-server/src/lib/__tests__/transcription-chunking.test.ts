/**
 * Pins for large-song transcription auto-chunking
 * (lib/transcription-chunking.ts).
 *
 * Songs over the provider's 25 MB per-request limit used to fail
 * into the paste-your-lyrics workaround. The chunking module splits
 * them under the cap, transcribes the chunks in order, and stitches
 * the results back into one transcription. These tests pin:
 *   - the chunk plan (under-cap = one chunk; over-cap = equal slices
 *     whose byte shares sit under the cap; unmeasurable duration on
 *     an oversize file = no plan, never a guess),
 *   - the stitch (chunk order preserved even if parts arrive out of
 *     order, word/segment timestamps rebased by chunk offsets,
 *     segments re-derived across chunk boundaries, duration/language
 *     carried from the whole),
 *   - the plain-text join (order, empty chunks skipped),
 *   - the chunked runners (under-cap = ONE call on the original
 *     bytes; over-cap = one call per chunk in order; ANY chunk
 *     failure throws so the caller refunds — no partial transcript),
 * with the splitter and the provider seam stubbed — no ffmpeg, no
 * live calls. The real ffmpeg splitter is exercised separately by
 * the route-level suite where ffmpeg is available.
 */
import { describe, it, expect, vi } from "vitest";
import {
  TRANSCRIBE_CHUNK_MAX_BYTES,
  joinTranscriptTexts,
  planAudioChunks,
  splitAudioIntoChunks,
  stitchTimedTranscriptions,
  transcribeAudioPlainChunked,
  transcribeAudioTimedChunked,
  type AudioChunk,
  type SplitAudioDeps,
} from "../transcription-chunking";
import type { TimedTranscription } from "../transcription";

const MB = 1024 * 1024;

/* ── plan ──────────────────────────────────────────────────────────── */

describe("planAudioChunks", () => {
  it("a file at or under the cap is a single chunk", () => {
    expect(planAudioChunks({ totalBytes: 10 * MB, durationSec: 300 })).toEqual([
      { index: 0, startSec: 0, durationSec: 300 },
    ]);
    expect(
      planAudioChunks({ totalBytes: TRANSCRIBE_CHUNK_MAX_BYTES, durationSec: 60 }),
    ).toHaveLength(1);
  });

  it("an oversize file splits into equal slices covering the whole timeline", () => {
    const plan = planAudioChunks({ totalBytes: 50 * MB, durationSec: 600 })!;
    expect(plan).toHaveLength(3); // ceil(50/24)
    expect(plan[0]).toEqual({ index: 0, startSec: 0, durationSec: 200 });
    expect(plan[1]).toEqual({ index: 1, startSec: 200, durationSec: 200 });
    expect(plan[2]).toEqual({ index: 2, startSec: 400, durationSec: 200 });
    // Every slice's byte share sits under the cap.
    for (const c of plan) {
      expect((50 * MB * c.durationSec) / 600).toBeLessThanOrEqual(
        TRANSCRIBE_CHUNK_MAX_BYTES,
      );
    }
  });

  it("the last slice runs to the end of the song, never past it", () => {
    const plan = planAudioChunks({ totalBytes: 49 * MB, durationSec: 100 })!;
    const last = plan[plan.length - 1]!;
    expect(last.startSec + last.durationSec).toBeCloseTo(100);
  });

  it("an oversize file with an unmeasurable duration has NO plan", () => {
    for (const durationSec of [null, undefined, 0, -5, Number.NaN]) {
      expect(planAudioChunks({ totalBytes: 50 * MB, durationSec })).toBeNull();
    }
  });

  it("an under-cap file needs no duration to plan", () => {
    expect(planAudioChunks({ totalBytes: 1 * MB, durationSec: null })).toEqual([
      { index: 0, startSec: 0, durationSec: 0 },
    ]);
  });
});

/* ── stitch ────────────────────────────────────────────────────────── */

const timed = (
  text: string,
  words: Array<{ word: string; start: number; end: number }>,
  duration: number,
  language: string | null = "en",
): TimedTranscription => ({
  text,
  duration,
  language,
  words,
  segments: [],
});

describe("stitchTimedTranscriptions", () => {
  it("joins chunk texts in chunk order and rebases every timestamp", () => {
    const out = stitchTimedTranscriptions([
      {
        offsetSec: 200,
        transcription: timed(
          "second line",
          [
            { word: "second", start: 0, end: 0.5 },
            { word: "line", start: 0.6, end: 1 },
          ],
          200,
        ),
      },
      {
        offsetSec: 0,
        transcription: timed(
          "first line",
          [
            { word: "first", start: 0, end: 0.4 },
            { word: "line", start: 0.5, end: 0.9 },
          ],
          200,
        ),
      },
    ]);
    // Parts arrived out of order — the stitch sorts by offset.
    expect(out.text).toBe("first line second line");
    expect(out.words.map((w) => [w.word, w.start, w.end])).toEqual([
      ["first", 0, 0.4],
      ["line", 0.5, 0.9],
      ["second", 200, 200.5],
      ["line", 200.6, 201],
    ]);
    expect(out.duration).toBe(400);
    expect(out.language).toBe("en");
  });

  it("re-derives segments from the whole word stream — a line crossing a boundary stays one segment", () => {
    // "held" starts in the first chunk's window and is still sounding
    // across the boundary at 10s; "note" follows it in the second
    // chunk with no pause — one line, so one segment spanning both.
    const out = stitchTimedTranscriptions([
      {
        offsetSec: 0,
        transcription: timed(
          "held",
          [{ word: "held", start: 9.5, end: 10.4 }],
          10,
        ),
      },
      {
        offsetSec: 10,
        transcription: timed(
          "note",
          [{ word: "note", start: 0.5, end: 1.1 }],
          10,
        ),
      },
    ]);
    expect(out.segments).toHaveLength(1);
    expect(out.segments[0]).toMatchObject({ id: 0, start: 9.5, end: 11.1, text: "held note" });
  });

  it("boundary overlap is kept exactly once — words are owned by word start", () => {
    // The splitter's first chunk runs 1s past its window, so it also
    // transcribes the word that starts the second chunk's window.
    const out = stitchTimedTranscriptions([
      {
        offsetSec: 0,
        transcription: timed(
          "first shared",
          [
            { word: "first", start: 0, end: 0.4 },
            { word: "shared", start: 10, end: 10.5 },
          ],
          11,
        ),
      },
      {
        offsetSec: 10,
        transcription: timed(
          "shared word",
          [
            { word: "shared", start: 0, end: 0.5 },
            { word: "word", start: 0.6, end: 1 },
          ],
          10,
        ),
      },
    ]);
    expect(out.words.map((w) => [w.word, w.start])).toEqual([
      ["first", 0],
      ["shared", 10],
      ["word", 10.6],
    ]);
    // The first chunk lost its overlapped word, so its text is
    // rebuilt from the words it kept — no duplicated "shared".
    expect(out.text).toBe("first shared word");
  });

  it("a chunk with no text of its own contributes its words", () => {
    const out = stitchTimedTranscriptions([
      {
        offsetSec: 0,
        transcription: timed("", [{ word: "ghost", start: 0, end: 0.3 }], 5),
      },
    ]);
    expect(out.text).toBe("ghost");
    expect(out.duration).toBe(5);
  });

  it("empty parts stitch to an empty transcription", () => {
    const out = stitchTimedTranscriptions([]);
    expect(out).toEqual({ text: "", duration: null, language: null, words: [], segments: [] });
  });
});

/* ── plain join ────────────────────────────────────────────────────── */

describe("joinTranscriptTexts", () => {
  it("joins in order with a single space and skips empty chunks", () => {
    expect(joinTranscriptTexts(["  first part ", "", "second part", "  "])).toBe(
      "first part second part",
    );
    expect(joinTranscriptTexts([])).toBe("");
  });
});

/* ── split (deps stubbed) ──────────────────────────────────────────── */

const stubSplitDeps = (over: Partial<SplitAudioDeps> = {}): SplitAudioDeps => ({
  probeDurationSec: async () => 600,
  normalizeAndSplit: async () => [
    { buffer: Buffer.from("c0"), offsetSec: 0, durationSec: 300 },
    { buffer: Buffer.from("c1"), offsetSec: 300, durationSec: 300 },
  ],
  ...over,
});

describe("splitAudioIntoChunks", () => {
  it("an under-cap file passes through as ONE chunk of the original bytes — no probe, no ffmpeg", async () => {
    const deps = stubSplitDeps({
      probeDurationSec: vi.fn(async () => {
        throw new Error("probe must not run for under-cap files");
      }),
      normalizeAndSplit: vi.fn(async () => {
        throw new Error("splitter must not run for under-cap files");
      }),
    });
    const buf = Buffer.from("small-song");
    const out = await splitAudioIntoChunks({ buffer: buf, filename: "a.mp3" }, deps);
    expect(out).toHaveLength(1);
    expect(out[0]!.buffer).toBe(buf);
    expect(out[0]!.offsetSec).toBe(0);
  });

  it("an oversize file with an unmeasurable duration throws — no guessed slicing", async () => {
    const big = Buffer.alloc(TRANSCRIBE_CHUNK_MAX_BYTES + 1, 1);
    await expect(
      splitAudioIntoChunks(
        { buffer: big, filename: "big.mp3" },
        stubSplitDeps({ probeDurationSec: async () => null }),
      ),
    ).rejects.toThrow("cannot be split");
  });

  it("an oversize file returns the splitter's chunks with their offsets", async () => {
    const big = Buffer.alloc(TRANSCRIBE_CHUNK_MAX_BYTES + 1, 1);
    const out = await splitAudioIntoChunks(
      { buffer: big, filename: "big.wav" },
      stubSplitDeps(),
    );
    expect(out.map((c) => c.offsetSec)).toEqual([0, 300]);
  });
});

/* ── chunked runners ───────────────────────────────────────────────── */

const twoChunks: AudioChunk[] = [
  { buffer: Buffer.from("c0"), offsetSec: 0, durationSec: 300 },
  { buffer: Buffer.from("c1"), offsetSec: 300, durationSec: 300 },
];

describe("transcribeAudioTimedChunked", () => {
  it("under-cap: exactly one seam call, on the original bytes and filename", async () => {
    const seen: Array<{ filename: string; size: number }> = [];
    const out = await transcribeAudioTimedChunked(
      { buffer: Buffer.from("song"), filename: "song.mp3", mimeType: "audio/mpeg" },
      {
        split: splitAudioIntoChunks,
        transcribeOne: async (input) => {
          seen.push({ filename: input.filename, size: input.buffer.length });
          return timed("whole song", [{ word: "whole", start: 0, end: 0.5 }], 42);
        },
      },
    );
    expect(seen).toEqual([{ filename: "song.mp3", size: 4 }]);
    expect(out.text).toBe("whole song");
    expect(out.duration).toBe(42);
  });

  it("over-cap: one seam call per chunk, in order, stitched with rebased timestamps", async () => {
    const order: string[] = [];
    const out = await transcribeAudioTimedChunked(
      { buffer: Buffer.alloc(10, 1), filename: "big.mp3" },
      {
        split: async () => twoChunks,
        transcribeOne: async (input) => {
          order.push(input.filename);
          const isFirst = input.filename === "chunk-0.mp3";
          return timed(
            isFirst ? "part one" : "part two",
            [{ word: isFirst ? "one" : "two", start: 1, end: 2 }],
            300,
          );
        },
      },
    );
    expect(order).toEqual(["chunk-0.mp3", "chunk-1.mp3"]);
    expect(out.text).toBe("part one part two");
    expect(out.words.map((w) => [w.word, w.start])).toEqual([
      ["one", 1],
      ["two", 301],
    ]);
    expect(out.duration).toBe(600);
  });

  it("a failure on ANY chunk throws the whole call — no partial stitch", async () => {
    await expect(
      transcribeAudioTimedChunked(
        { buffer: Buffer.alloc(10, 1), filename: "big.mp3" },
        {
          split: async () => twoChunks,
          transcribeOne: async (input) => {
            if (input.filename === "chunk-1.mp3") throw new Error("chunk boom");
            return timed("part one", [], 300);
          },
        },
      ),
    ).rejects.toThrow("chunk boom");
  });
});

/* ── real ffmpeg splitter (no stubs) ───────────────────────────────── */

describe("splitAudioIntoChunks — real ffmpeg", () => {
  it(
    "an oversize uncompressed song normalizes to ONE under-cap chunk (the common oversize case)",
    async () => {
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const { mkdtemp, readFile, rm } = await import("node:fs/promises");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const run = promisify(execFile);
      const dir = await mkdtemp(join(tmpdir(), "chunking-it-"));
      try {
        const wavPath = join(dir, "song.wav");
        // 810s of 16kHz mono WAV ≈ 25.9 MB — over the provider cap.
        await run("ffmpeg", [
          "-v", "error",
          "-f", "lavfi",
          "-i", "sine=frequency=440:sample_rate=16000",
          "-t", "810",
          "-ac", "1",
          "-y", wavPath,
        ]);
        const wav = await readFile(wavPath);
        expect(wav.length).toBeGreaterThan(TRANSCRIBE_CHUNK_MAX_BYTES);
        const chunks = await splitAudioIntoChunks({ buffer: wav, filename: "song.wav" });
        expect(chunks).toHaveLength(1);
        expect(chunks[0]!.offsetSec).toBe(0);
        expect(chunks[0]!.buffer.length).toBeLessThanOrEqual(TRANSCRIBE_CHUNK_MAX_BYTES);
        // The chunk is real MP3 audio (ID3 or frame sync), not the WAV.
        const head = chunks[0]!.buffer.subarray(0, 3).toString("latin1");
        expect(head === "ID3" || chunks[0]!.buffer[0] === 0xff).toBe(true);
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
    120_000,
  );
});

describe("transcribeAudioPlainChunked", () => {
  it("joins chunk texts in order; under-cap is a single call", async () => {
    const joined = await transcribeAudioPlainChunked(
      { buffer: Buffer.alloc(10, 1), filename: "big.mp3" },
      {
        split: async () => twoChunks,
        transcribeOne: async (input) =>
          input.filename === "chunk-0.mp3" ? "first half" : "second half",
      },
    );
    expect(joined).toBe("first half second half");

    let calls = 0;
    const single = await transcribeAudioPlainChunked(
      { buffer: Buffer.from("song"), filename: "song.mp3" },
      {
        split: splitAudioIntoChunks,
        transcribeOne: async (input) => {
          calls++;
          expect(input.filename).toBe("song.mp3");
          return "whole";
        },
      },
    );
    expect(single).toBe("whole");
    expect(calls).toBe(1);
  });

  it("a chunk failure throws — the caller refunds instead of returning half a song", async () => {
    await expect(
      transcribeAudioPlainChunked(
        { buffer: Buffer.alloc(10, 1), filename: "big.mp3" },
        {
          split: async () => twoChunks,
          transcribeOne: async (input) => {
            if (input.filename === "chunk-1.mp3") throw new Error("plain boom");
            return "first half";
          },
        },
      ),
    ).rejects.toThrow("plain boom");
  });
});
