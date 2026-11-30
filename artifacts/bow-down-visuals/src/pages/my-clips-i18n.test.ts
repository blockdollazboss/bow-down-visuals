import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./my-clips.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["myClips"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("myClips i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (107 keys)", () => { expect(nsKeys.length).toBe(107); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["aiMusicCreatorTipsBehind", "aiWrites10ClickRanked", "attachedToScene", "close", "commaSeparated", "copy", "couldnTLoadYourProjects", "deleteClip", "description", "descriptionQuality", "eGAIMusicProduction", "failedToLoadClips", "failedToLoadProjects", "fillInTitleDescriptionAnd", "fix", "fixBeforePublishing", "fixWithTitleStudio", "fullDescriptionTimestampsCTATemplate", "hasCaptions", "hasChapters", "hidePrompt", "keywordCoverage", "lengthClipSGenerated", "loading", "lockedInPublishItPackaging", "madeAs", "mySceneClip", "n75VisualBucsTitleDescription", "needsWorkBeforePublishingFix", "niche", "no", "notEnoughVisualBucs", "onAnyClipToLink", "onSceneCard", "openVisualVibesLoadYour", "optimizedFirst150Chars", "optimizedTitle", "packagingComplete", "pasteFullDescriptionAsIt", "publishReadiness", "rewriteDescriptionInTitleStudio", "rewritesReadyToUse", "sceneClip", "scenes", "scoreAgainWithNewInputs", "scoreMySEO75Visual", "scoreThisClipSPublish", "scoreTooLowFixIt", "scoring", "seoScore", "seoScoreCosts75Visual", "seoScoreFailed", "showPrompt", "solidBonesButFewFixes", "somethingWentWrongOnOur", "tagRelevance", "tags", "tagsCommaSeparated", "title2", "titleAsItWillAppear", "titleStrength", "tryAgain", "unknownError", "videoSEOScore"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["aiMusicCreatorTipsBehind", "aiWrites10ClickRanked", "attachedToScene", "close", "commaSeparated", "copy", "couldnTLoadYourProjects", "deleteClip", "description", "descriptionQuality", "eGAIMusicProduction", "failedToLoadClips", "failedToLoadProjects", "fillInTitleDescriptionAnd", "fix", "fixBeforePublishing", "fixWithTitleStudio", "fullDescriptionTimestampsCTATemplate", "hasCaptions", "hasChapters", "hidePrompt", "keywordCoverage", "lengthClipSGenerated", "loading", "lockedInPublishItPackaging", "madeAs", "mySceneClip", "n75VisualBucsTitleDescription", "needsWorkBeforePublishingFix", "niche", "no", "notEnoughVisualBucs", "onAnyClipToLink", "onSceneCard", "openVisualVibesLoadYour", "optimizedFirst150Chars", "optimizedTitle", "packagingComplete", "pasteFullDescriptionAsIt", "publishReadiness", "rewriteDescriptionInTitleStudio", "rewritesReadyToUse", "sceneClip", "scenes", "scoreAgainWithNewInputs", "scoreMySEO75Visual", "scoreThisClipSPublish", "scoreTooLowFixIt", "scoring", "seoScore", "seoScoreCosts75Visual", "seoScoreFailed", "showPrompt", "solidBonesButFewFixes", "somethingWentWrongOnOur", "tagRelevance", "tags", "tagsCommaSeparated", "title2", "titleAsItWillAppear", "titleStrength", "tryAgain", "unknownError", "videoSEOScore"]) expect(SRC.includes(`myClips.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("on any clip to link it to a scene in Visual Vibes \u2014 no Visual Bucs charged. Open Visual Vibes afterwards to see")).toBe(false);
    expect(SRC.includes("Something went wrong on our end \u2014 your projects are safe, this list just couldn't reach them.")).toBe(false);
    expect(SRC.includes("Fill in the title, description, and niche so the score is accurate.")).toBe(false);
    expect(SRC.includes("Needs work before publishing \u2014 fix the high-severity issues first.")).toBe(false);
    expect(SRC.includes("Open Visual Vibes, load your scenes, then come back and attach.")).toBe(false);
    expect(SRC.includes("75 Visual Bucs \u2014 title + description + tags + chapters")).toBe(false);
  });
});
