/**
 * lyric-video-bench — Stack-50 world-tools (census item 5)
 * seam pins. The bench is a World face over the /lyric-video
 * page's seam: same rails, the registry's 200 for the align
 * (held equal to the page lib's ALIGN_CREDITS), the page's
 * own 500 for the render (RENDER_CREDITS — the figure its
 * button states and the server charges), the page's
 * paid-failure verdict on both steps, its timing gate, and
 * answers that count only in the page's own shapes.
 */
import { describe, expect, it } from "vitest";
import { getCreditCost } from "@/lib/credit-costs";
import { ALIGN_CREDITS, RENDER_CREDITS, type LyricVideoLine } from "@/lib/lyric-video";
import {
  WORLD_LYRIC_ALIGN_COST,
  WORLD_LYRIC_ALIGN_FEATURE,
  WORLD_LYRIC_ALIGN_PATH,
  WORLD_LYRIC_ALIGN_REGISTRY_COST,
  WORLD_LYRIC_MAX_AUDIO_BYTES,
  WORLD_LYRIC_RENDER_COST,
  WORLD_LYRIC_RENDER_FEATURE,
  WORLD_LYRIC_RENDER_PATH,
  WORLD_LYRIC_RENDER_POLL_MS,
  WORLD_LYRIC_SONGS_PATH,
  buildLyricRenderBody,
  firstLyricTimingError,
  isLyricPaidFailure,
  parseLyricAlign,
  parseLyricRenderJob,
  parseLyricSongs,
  worldLyricRenderJobPath,
} from "./lyric-video-bench";

const line = (startSec: number, endSec: number): LyricVideoLine => ({
  text: "line",
  startSec,
  endSec,
  words: [],
  matched: true,
});

describe("the rails + the price pins", () => {
  it("rides the page's exact rails", () => {
    expect(WORLD_LYRIC_ALIGN_PATH).toBe("/api/lyric-video/align");
    expect(WORLD_LYRIC_RENDER_PATH).toBe("/api/lyric-video/render");
    expect(WORLD_LYRIC_SONGS_PATH).toBe("/api/songs");
    expect(worldLyricRenderJobPath("r-1")).toBe("/api/lyric-video/render/r-1");
    expect(WORLD_LYRIC_RENDER_POLL_MS).toBe(4000);
  });

  it("the align is the registry's 200 — and the page lib's 200 is the same 200", () => {
    expect(WORLD_LYRIC_ALIGN_REGISTRY_COST).toBe(200);
    expect(getCreditCost(WORLD_LYRIC_ALIGN_PATH)?.cost).toBe(200);
    expect(WORLD_LYRIC_ALIGN_COST).toBe(ALIGN_CREDITS);
    expect(WORLD_LYRIC_ALIGN_COST).toBe(WORLD_LYRIC_ALIGN_REGISTRY_COST);
    expect(WORLD_LYRIC_ALIGN_FEATURE).toBe("AI Lyric Alignment (synced lyrics)");
    expect(WORLD_LYRIC_ALIGN_FEATURE).toBe(getCreditCost(WORLD_LYRIC_ALIGN_PATH)?.feature);
  });

  it("the render figure is the page lib's own 500 — the server's charge, never retyped", () => {
    expect(WORLD_LYRIC_RENDER_COST).toBe(500);
    expect(WORLD_LYRIC_RENDER_COST).toBe(RENDER_CREDITS);
    expect(WORLD_LYRIC_RENDER_FEATURE).toBe("Lyric Video Render");
    /* Stack-50 Wave 3 (A-18) registered the render rail at the
       same 500 the bench already confirmed via overrideCost —
       the registry row now records the server's charge at the
       figure the page lib always carried (no price changes). */
    expect(getCreditCost(WORLD_LYRIC_RENDER_PATH)?.cost).toBe(500);
    expect(getCreditCost(WORLD_LYRIC_RENDER_PATH)?.feature).toBe(
      "Lyric Video Render",
    );
  });

  it("carries the page's 25 MB upload cap", () => {
    expect(WORLD_LYRIC_MAX_AUDIO_BYTES).toBe(25 * 1024 * 1024);
  });
});

describe("the library read — a failed load is not an empty library", () => {
  it("keeps only song-shaped rows", () => {
    expect(
      parseLyricSongs({
        songs: [
          { id: "s1", title: "Anthem", audio_url: "https://x/a.mp3" },
          { id: "s2", title: "Second" },
          { title: "no id" },
          "junk",
        ],
      }),
    ).toEqual([
      { id: "s1", title: "Anthem", audio_url: "https://x/a.mp3" },
      { id: "s2", title: "Second" },
    ]);
  });

  it("a non-array payload is a failed load (null), never []", () => {
    expect(parseLyricSongs({})).toBeNull();
    expect(parseLyricSongs(null)).toBeNull();
    expect(parseLyricSongs({ songs: "nope" })).toBeNull();
    expect(parseLyricSongs({ songs: [] })).toEqual([]);
  });
});

describe("the align read — the page's success shape only", () => {
  it("counts only with timed lines AND an audio ref", () => {
    const lines = [line(0, 2)];
    expect(
      parseLyricAlign({ audioRef: "ref-1", lines, matchRate: 0.9, durationSec: 120, creditsRemaining: 42 }),
    ).toEqual({ audioRef: "ref-1", lines, matchRate: 0.9, durationSec: 120, creditsRemaining: 42 });
    expect(parseLyricAlign({ lines })).toBeNull();
    expect(parseLyricAlign({ audioRef: "ref-1" })).toBeNull();
    expect(parseLyricAlign({ audioRef: "", lines })).toBeNull();
    expect(parseLyricAlign(null)).toBeNull();
  });

  it("missing figures read as null, never invented", () => {
    expect(parseLyricAlign({ audioRef: "r", lines: [] })).toEqual({
      audioRef: "r",
      lines: [],
      matchRate: null,
      durationSec: null,
      creditsRemaining: null,
    });
  });
});

describe("the render job read + the paid-failure verdict", () => {
  it("parses the job in the page's shape, defended", () => {
    expect(parseLyricRenderJob({ jobId: "j", status: "done", outputUrl: "https://x/v.mp4", error: null })).toEqual({
      jobId: "j",
      status: "done",
      outputUrl: "https://x/v.mp4",
      error: null,
    });
    expect(parseLyricRenderJob({ status: "weird" })).toEqual({
      jobId: null,
      status: null,
      outputUrl: null,
      error: null,
    });
    expect(parseLyricRenderJob(null).jobId).toBeNull();
  });

  it("a 402 or an out_of_credits body is the paid failure — on either step", () => {
    expect(isLyricPaidFailure(402, {})).toBe(true);
    expect(isLyricPaidFailure(200, { error: "out_of_credits" })).toBe(true);
    expect(isLyricPaidFailure(402, null)).toBe(true);
    expect(isLyricPaidFailure(500, { error: "boom" })).toBe(false);
    expect(isLyricPaidFailure(200, {})).toBe(false);
  });
});

describe("the timing gate + the render body", () => {
  it("the first invalid line's own words stop the render", () => {
    expect(firstLyricTimingError([line(0, 2), line(3, 5)])).toBeNull();
    expect(firstLyricTimingError([line(2, 2)])).toBe("End time must be after start time.");
    expect(firstLyricTimingError([line(-1, 2)])).toBe("Times can't be negative.");
    expect(firstLyricTimingError([])).toBeNull();
  });

  it("the render body is the page's exact payload", () => {
    const lines = [line(0, 2)];
    expect(
      buildLyricRenderBody({ audioRef: "ref", lines, style: "neon", aspect: "9:16", attribution: true }),
    ).toEqual({ audioRef: "ref", lines, style: "neon", aspect: "9:16", attribution: true });
  });
});
