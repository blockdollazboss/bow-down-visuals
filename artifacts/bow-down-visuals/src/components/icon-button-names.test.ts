import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Stack50 Wave3 C-12 — icon-only buttons get accessible names ──
   Four icon-only buttons announced nothing: the Shorts comment Send
   button, both TimelinePreviewPlayer fullscreen toggles, and the
   TimelineDock transport play/pause button (whose Restart neighbour
   already carried aria-label + title). Each is now named, state-aware
   where the icon itself is state-aware. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const shorts = read("../pages/shorts.tsx");
const preview = read("./TimelinePreviewPlayer.tsx");
const dock = read("./editor/TimelineDock.tsx");

describe("icon-only buttons have accessible names (C-12)", () => {
  it("Shorts comment Send button is named", () => {
    expect(shorts).toContain('aria-label={t("shorts.sendComment")}');
  });

  it("both TimelinePreviewPlayer fullscreen toggles are named, state-aware", () => {
    const matches = preview.match(/aria-label=\{isFullscreen \? t\("timelinePreviewPlayer\.exitFullscreenLabel"\) : t\("timelinePreviewPlayer\.enterFullscreenLabel"\)\}/g) ?? [];
    expect(matches).toHaveLength(2);
  });

  it("TimelineDock play/pause matches its Restart neighbour (aria-label + title)", () => {
    expect(dock).toContain('aria-label={isPlaying ? t("timelineDock.pauseLabel") : t("timelineDock.playLabel")}');
    expect(dock).toContain('title={isPlaying ? t("timelineDock.pauseLabel") : t("timelineDock.playLabel")}');
    expect(dock).toContain('aria-label={t("timelineDock.restartLabel")}');
  });
});
