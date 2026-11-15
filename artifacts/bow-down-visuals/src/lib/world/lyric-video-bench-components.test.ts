/**
 * lyric-video-bench-components — Stack-50 world-tools
 * (census item 5) source-contract pins. The bench must stack
 * at the Song Desk as an ({ isLight }) bench, run BOTH paid
 * steps through confirmedFetch (align at the registry's
 * figure, render at the page lib's figure via overrideCost),
 * keep the page's timing editor + .lrc export, poll the
 * render job rail, and keep the library's honest load
 * states.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const bench = read("../../components/world/native/LyricVideoBench.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the bench shape + the Song Desk mount", () => {
  it("is a named ({ isLight }) bench rooted at its testid", () => {
    expect(bench).toContain("export function LyricVideoBench({ isLight }: { isLight: boolean })");
    expect(bench).toContain('data-testid="world-lyric-video-bench"');
  });

  it("StationPanel stacks it at the song-desk behind a DeskDoor", () => {
    expect(panel).toContain('const LyricVideoBench = lazy(() => import("@/components/world/native/LyricVideoBench")');
    expect(panel).toContain("<LyricVideoBench isLight={isLight} />");
    expect(panel).toContain('resetKey={`${station.id}:lyric-video`}');
  });
});

describe("both spends confirmed — no silent charge on either step", () => {
  it("the align runs through confirmedFetch on its rail (registry resolves the 200)", () => {
    expect(bench).toContain("confirmedFetch(WORLD_LYRIC_ALIGN_PATH, {");
    expect(bench).toContain('t("lyricVideo.alignLyrics", { credits: WORLD_LYRIC_ALIGN_COST })');
  });

  it("the render runs through confirmedFetch at the page's own 500 figure", () => {
    expect(bench).toContain("confirmedFetch(WORLD_LYRIC_RENDER_PATH, {");
    expect(bench).toContain("overrideCost: WORLD_LYRIC_RENDER_COST");
    expect(bench).toContain("overrideFeature: WORLD_LYRIC_RENDER_FEATURE");
    expect(bench).toContain("buildLyricRenderBody({ audioRef: alignment.audioRef, lines, style, aspect, attribution })");
  });

  it("declining either confirmation sends nothing", () => {
    expect(bench).toContain("if (!res) {");
    expect(bench).toContain("setAligning(false);");
    expect(bench).toContain("setRendering(false);");
  });

  it("the paid-failure verdict is the seam's, and the out-of-Bucs state is the page's", () => {
    expect(bench).toContain("isLyricPaidFailure(res.status, data)");
    expect(bench).toContain("<OutOfCredits />");
  });

  it("the render is gated by the page's timing validation before any spend", () => {
    expect(bench).toContain("firstLyricTimingError(lines)");
  });
});

describe("the page's own flow, kept whole", () => {
  it("the library load keeps its honest states — error + retry, never a fake empty", () => {
    expect(bench).toContain('data-testid="world-lyric-songs-error"');
    expect(bench).toContain('t("lyricVideo.songsLoadError")');
    expect(bench).toContain('t("lyricVideo.noSongs")');
    expect(bench).toContain("parseLyricSongs(data)");
  });

  it("the timing review is the page's editor — nudge, start/end, unmatched flags", () => {
    expect(bench).toContain('data-testid="world-lyric-timing"');
    expect(bench).toContain("nudgeLine(l, delta)");
    expect(bench).toContain("formatLyricTime(line.startSec)");
    expect(bench).toContain("parseLyricTime(e.target.value)");
    expect(bench).toContain("countUnmatchedLines(lines)");
  });

  it("the free .lrc export rides the page's own modal on the aligned lines", () => {
    expect(bench).toContain("<LrcExportModal");
    expect(bench).toContain("fromAlignedLines(lines)");
    expect(bench).toContain('t("lrcExport.downloadTimedLyrics")');
  });

  it("styles + aspects come from the page lib's catalog; the job polls its rail", () => {
    expect(bench).toContain("STYLE_META");
    expect(bench).toContain("worldLyricRenderJobPath(id)");
    expect(bench).toContain("WORLD_LYRIC_RENDER_POLL_MS");
    expect(bench).toContain("parseLyricRenderJob(data)");
  });

  it("the upload carries the page's 25 MB guard", () => {
    expect(bench).toContain("WORLD_LYRIC_MAX_AUDIO_BYTES");
    expect(bench).toContain('t("worldLyricVideoBench.audioTooLarge")');
  });
});

describe("light/dark parity — theme-switched surfaces", () => {
  it("the bench branches its surfaces on isLight", () => {
    expect(bench).toContain('isLight ? "text-[#6B5B36]" : "text-white/50"');
    expect(bench).toContain('isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"');
  });
});
