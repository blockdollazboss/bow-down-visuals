import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Stack-100 #3 Lane D, second pass (N-01…N-06) — honesty pins for defects
 * found by the late FE panel audit and re-verified line-by-line in this
 * lane before fixing. Each pin guards a place where the editor used to
 * claim something false: a fabricated video URL, a fake generation job,
 * un-applied recipe cuts counted as applied, clip-presence presented as
 * face detection, a stale "preview only" status, a "next phase" caption
 * for an export that exists, and a hardcoded 10s keyframe scale.
 */
const studio = readFileSync(new URL("./sections/StudioEditorSection.tsx", import.meta.url), "utf8");
const recipes = readFileSync(new URL("./sections/TimelineTemplatesSection.tsx", import.meta.url), "utf8");
const lipSection = readFileSync(new URL("./sections/LipSyncSection.tsx", import.meta.url), "utf8");
const autoAiEdit = readFileSync(new URL("./sections/AutoAiEditSection.tsx", import.meta.url), "utf8");
const transport = readFileSync(new URL("./music/PreviewTransport.tsx", import.meta.url), "utf8");
const keyframes = readFileSync(new URL("./sections/KeyframesSection.tsx", import.meta.url), "utf8");
const threeSecondLab = readFileSync(new URL("./sections/ThreeSecondLabSection.tsx", import.meta.url), "utf8");
/* Stack-50 Wave 6 C6-05 keyed the N-01/N-02/N-05 honesty sentences into
   studioEditorSection.* / autoAiEditSection.*; the sentences now live in
   the en catalog. The pins below prove both halves: the keyed usage in
   source AND the honest sentence verbatim in the catalog value. */
const enCatalog = JSON.parse(readFileSync(new URL("../../locales/en.json", import.meta.url), "utf8")) as Record<string, any>;

describe("editor honesty fixes (N-series)", () => {
  it("N-01: Studio Editor never fabricates a placeholder video URL", () => {
    expect(studio).not.toContain("storage.bowdownvisuals.com/placeholders");
    expect(studio).not.toContain("placeholderCreated = true");
    expect(studio).toContain('t("studioEditorSection.errPlaceholder")');
    expect((enCatalog.studioEditorSection as Record<string, string>).errPlaceholder).toContain("Placeholder videos aren't generated yet");
  });

  it("N-02: Studio Editor never invents a regeneration job", () => {
    expect(studio).not.toContain("gen_${Math.random()");
    expect(studio).not.toContain("res.regenerateStarted = true");
    expect(studio).toContain('t("studioEditorSection.errRegenUnavailable")');
    expect((enCatalog.studioEditorSection as Record<string, string>).errRegenUnavailable).toContain("Clip regeneration isn't available in this panel");
  });

  it("N-03: recipe cut ops are planned, not counted as applied", () => {
    const cutCase = recipes.slice(recipes.indexOf('case "cut"'), recipes.indexOf('case "setAudio"'));
    expect(cutCase).toContain("cutTimes.push");
    expect(cutCase).not.toContain("applied++");
  });

  it("N-04: LipSyncSection does not present clip presence as face detection", () => {
    expect(lipSection).not.toContain("high (mock)");
    expect(lipSection).not.toContain("No clear face found");
    expect(lipSection).toContain("video clip attached");
    expect(lipSection).toContain('value={faceCheckNote}');
    expect(lipSection).toContain('t("lipSyncSection.not_available")');
    expect((enCatalog.lipSyncSection as Record<string, string>).not_available).toBe("not available");
  });

  it("N-05: AutoAiEdit no longer claims transitions are preview-only", () => {
    expect(autoAiEdit).not.toContain('"no (preview only)"');
    expect(autoAiEdit).toContain('t("autoAiEditSection.valExportBurned")');
    expect((enCatalog.autoAiEditSection as Record<string, string>).valExportBurned).toBe("yes — burned into export");
  });

  it("N-06: PreviewTransport no longer promises export 'in the next phase'", () => {
    expect(transport).not.toContain("comes in the next phase");
    expect(transport).toContain('t("previewTransport.thisIsBrowserPreviewFor")');
    expect((enCatalog.previewTransport as Record<string, string>).thisIsBrowserPreviewFor).toContain(
      "use the Export tab in this studio",
    );
  });

  it("N-06b: Keyframes scale to the scene's real duration, labelled at start", () => {
    expect(keyframes).not.toContain("const clipDuration = 10;");
    expect(keyframes).toContain("parseRawSceneDuration(activeScene.timestamp)");
    expect(keyframes).not.toContain("Add at playhead");
    /* Stack-50 Wave 7 C01 keyed the label into keyframesSection.*; pin both
       halves (keyed usage + catalog sentence) per the N-01/N-02 pattern. */
    expect(keyframes).toContain('t("keyframesSection.addAtStart"');
    expect((enCatalog.keyframesSection as Record<string, string>).addAtStart).toContain("Add at start");
  });

  it("N-08: 3-Second Lab never overrides its price — the registry (rail-pinned 200 VB) speaks", () => {
    // The section once passed overrideCost: 2 (pre-x100 figure), so the
    // confirm dialog and the spent toast claimed 2 VB while the rail
    // charged OPENINGS_CREDITS = 200. With no override, useConfirmedApi
    // falls back to the credit-costs registry, whose 200 is pinned to the
    // rail constant by credit-costs-rail-truth.test.ts.
    expect(threeSecondLab).not.toContain("overrideCost");
    expect(threeSecondLab).not.toContain("const COST = 2");
  });
});
