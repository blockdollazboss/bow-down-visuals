/* ─── Lyric Video bench in-world (Stack-50 world-tools,
   census item 5) ──────────────────────────────────────────
   The Lyric Video maker native at the Song Desk — the
   /lyric-video page's own flow on its own rails:

     GET  /api/songs → { songs } (the library picker)
     POST /api/lyric-video/align (multipart: lyrics, audio
          file or songId) → { audioRef, lines, matchRate }
     POST /api/lyric-video/render { audioRef, lines, style,
          aspect, attribution } → { jobId }
     GET  /api/lyric-video/render/:id → the render job

   This seam is a thin World face over lib/lyric-video — the
   page's own helpers (timing format/parse/validate/nudge,
   the style catalog, the price constants) are reused whole,
   so the two surfaces can never drift on the rules:

   - Align: the registry row (/api/lyric-video/align, 200)
     is read through getCreditCost to pin the rail's
     identity; the lib's ALIGN_CREDITS is the same 200, and
     the test below holds them equal. The bench's align runs
     through confirmedFetch, so the member confirms the
     registry's 200 with the registry's own feature words
     before anything is sent.
   - Render: the server charges 500 (the page's
     RENDER_CREDITS, stated on the page's own render button).
     The registry carries no render row, so the bench passes
     that exact lib figure as overrideCost — the
     confirmation shows precisely what the server charges,
     never a different number. Declining sends nothing.
   - The page's paid-failure verdict is shared: a 402 or an
     out_of_credits body is the out-of-Bucs state, on both
     steps. A failed render refunds server-side; the page's
     words say so.
   - Timing review is free on the page and free here: the
     same nudge/parse/validate helpers gate the render —
     the first invalid line's own words stop it, exactly
     as the page stops it.

   Copy: the bench renders the page's own lyricVideo.*
   catalog strings for every shared step; only the desk's
   title/subtitle lines are new, under worldLyricVideoBench.*
   (English-verbatim in the other nine catalogs, UNREVIEWED —
   the house convention). */
import { getCreditCost } from "@/lib/credit-costs";
import {
  ALIGN_CREDITS,
  RENDER_CREDITS,
  validateLineTiming,
  type LyricVideoAspect,
  type LyricVideoLine,
  type LyricVideoStyleKey,
} from "@/lib/lyric-video";

export const WORLD_LYRIC_ALIGN_PATH = "/api/lyric-video/align";
export const WORLD_LYRIC_RENDER_PATH = "/api/lyric-video/render";
export const WORLD_LYRIC_SONGS_PATH = "/api/songs";

export function worldLyricRenderJobPath(jobId: string): string {
  return `/api/lyric-video/render/${jobId}`;
}

/** The page's render poll cadence (its own 4-second beat). */
export const WORLD_LYRIC_RENDER_POLL_MS = 4000;

/** The registry's row for the align rail (200) — the rail's
 *  identity pin, read through getCreditCost, never retyped. */
export const WORLD_LYRIC_ALIGN_REGISTRY_COST =
  getCreditCost(WORLD_LYRIC_ALIGN_PATH)?.cost ?? -1;

/** The confirmation's feature name for the align — the
 *  registry's own words. */
export const WORLD_LYRIC_ALIGN_FEATURE =
  getCreditCost(WORLD_LYRIC_ALIGN_PATH)?.feature ?? "AI Lyric Alignment (synced lyrics)";

/** The align figure the page's own lib states — pinned
 *  equal to the registry row by the seam test. */
export const WORLD_LYRIC_ALIGN_COST = ALIGN_CREDITS;

/** The render figure: the server's charge, stated by the
 *  page's lib (RENDER_CREDITS) and shown on its render
 *  button. The registry carries no render row, so the bench
 *  confirms exactly this figure via overrideCost. */
export const WORLD_LYRIC_RENDER_COST = RENDER_CREDITS;

/** The confirmation's feature name for the render. */
export const WORLD_LYRIC_RENDER_FEATURE = "Lyric Video Render";

/** The page's upload cap for a song file (25 MB). */
export const WORLD_LYRIC_MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export interface LyricSongEntry {
  id: string;
  title: string;
  audio_url?: string;
}

/** The library read, defended the page's way: anything but
 *  a songs array is a failed load (null), never an empty
 *  library presented as truth. */
export function parseLyricSongs(data: unknown): LyricSongEntry[] | null {
  const songs = (data as { songs?: unknown } | null)?.songs;
  if (!Array.isArray(songs)) return null;
  return songs.filter(
    (s): s is LyricSongEntry =>
      !!s &&
      typeof s === "object" &&
      typeof (s as LyricSongEntry).id === "string" &&
      typeof (s as LyricSongEntry).title === "string",
  );
}

export interface LyricAlignResult {
  audioRef: string;
  lines: LyricVideoLine[];
  matchRate: number | null;
  durationSec: number | null;
  creditsRemaining: number | null;
}

/** An align answer counts only with the page's own success
 *  shape — timed lines AND the audio ref the render rides. */
export function parseLyricAlign(data: unknown): LyricAlignResult | null {
  if (!data || typeof data !== "object") return null;
  const d = data as {
    audioRef?: unknown;
    lines?: unknown;
    matchRate?: unknown;
    durationSec?: unknown;
    creditsRemaining?: unknown;
  };
  if (typeof d.audioRef !== "string" || !d.audioRef) return null;
  if (!Array.isArray(d.lines)) return null;
  return {
    audioRef: d.audioRef,
    lines: d.lines as LyricVideoLine[],
    matchRate: typeof d.matchRate === "number" ? d.matchRate : null,
    durationSec: typeof d.durationSec === "number" ? d.durationSec : null,
    creditsRemaining: typeof d.creditsRemaining === "number" ? d.creditsRemaining : null,
  };
}

export interface LyricRenderJob {
  jobId: string | null;
  status: "queued" | "processing" | "done" | "failed" | null;
  outputUrl: string | null;
  error: string | null;
}

/** A render answer (start or poll) in the page's shape. */
export function parseLyricRenderJob(data: unknown): LyricRenderJob {
  const d = (data ?? {}) as {
    jobId?: unknown;
    status?: unknown;
    outputUrl?: unknown;
    error?: unknown;
  };
  return {
    jobId: typeof d.jobId === "string" && d.jobId ? d.jobId : null,
    status:
      d.status === "queued" || d.status === "processing" || d.status === "done" || d.status === "failed"
        ? d.status
        : null,
    outputUrl: typeof d.outputUrl === "string" && d.outputUrl ? d.outputUrl : null,
    error: typeof d.error === "string" && d.error ? d.error : null,
  };
}

/** The page's paid-failure verdict, shared by both steps:
 *  a 402 status or an out_of_credits body. */
export function isLyricPaidFailure(
  status: number,
  data: { error?: string | null } | null | undefined,
): boolean {
  return status === 402 || data?.error === "out_of_credits";
}

/** The render's timing gate — the page's own rule: the
 *  first line whose timing doesn't validate stops the
 *  render with that line's own words. */
export function firstLyricTimingError(lines: LyricVideoLine[]): string | null {
  for (const line of lines) {
    const err = validateLineTiming(line);
    if (err) return err;
  }
  return null;
}

/** The render request body — the page's exact payload. */
export function buildLyricRenderBody(args: {
  audioRef: string;
  lines: LyricVideoLine[];
  style: LyricVideoStyleKey;
  aspect: LyricVideoAspect;
  attribution: boolean;
}): {
  audioRef: string;
  lines: LyricVideoLine[];
  style: LyricVideoStyleKey;
  aspect: LyricVideoAspect;
  attribution: boolean;
} {
  return {
    audioRef: args.audioRef,
    lines: args.lines,
    style: args.style,
    aspect: args.aspect,
    attribution: args.attribution,
  };
}
