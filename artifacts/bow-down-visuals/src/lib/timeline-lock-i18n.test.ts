/**
 * W7-C04 — TIMELINE_LOCKED_MESSAGE keying.
 * The one member-facing lock sentence now lives at `timelineLock.message`
 * in all 10 catalogs (en source; non-en byte-identical English-verbatim
 * UNREVIEWED). The lib constant stays as the English source/fallback;
 * renders go through timelineLockedMessage() (lib + dock + page) or
 * t("timelineLock.message") in StudioEditorSection.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const EN_TEXT = "Timeline is locked — unlock it in the Studio tab to edit clips.";

describe("W7-C04 timelineLock.message", () => {
  it("exists verbatim in all 10 catalogs", () => {
    for (const loc of LOCALES) {
      const cat = JSON.parse(read(`../locales/${loc}.json`)) as { timelineLock?: { message?: string } };
      expect(cat.timelineLock?.message, loc).toBe(EN_TEXT);
    }
  });

  it("lib exposes the keyed accessor and keeps the English const", () => {
    const lib = read("./timeline-lock.ts");
    expect(lib).toContain("i18n.t(\"timelineLock.message\")");
    expect(lib).toContain("export const TIMELINE_LOCKED_MESSAGE =");
  });

  it("all render sites consume the keyed form", () => {
    expect(read("../components/editor/TimelineDock.tsx")).toContain("timelineLockedMessage()");
    expect(read("../components/editor/TimelineDock.tsx")).not.toContain("TIMELINE_LOCKED_MESSAGE");
    expect(read("../pages/video-editor.tsx")).toContain("timelineLockedMessage()");
    expect(read("./audio-context-menu.ts")).toContain("timelineLockedMessage()");
    expect(read("../components/editor/sections/StudioEditorSection.tsx")).toContain('t("timelineLock.message")');
  });
});
