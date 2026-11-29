import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./thumbnail-studio.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["thumbnailStudio"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("thumbnailStudio i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (26 keys)", () => { expect(nsKeys.length).toBe(26); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["advanced", "aiTestWinner", "bTestWinner", "deleteFailed", "gaming", "generatedCoverVariation", "improvedThumbnailTitle", "luxury2", "pickStyleWeLlHandle", "shockFace", "shortsCover", "thumbnail", "thumbnailMaker", "thumbnailVVariation", "thumbnails", "turbo", "viralYouTube", "vlog"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["advanced", "aiTestWinner", "bTestWinner", "deleteFailed", "gaming", "generatedCoverVariation", "improvedThumbnailTitle", "luxury2", "pickStyleWeLlHandle", "shockFace", "shortsCover", "thumbnail", "thumbnailMaker", "thumbnailVVariation", "thumbnails", "turbo", "viralYouTube", "vlog"]) expect(SRC.includes(`thumbnailStudio.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Pick a style \u2014 we'll handle the rest. One click, done.")).toBe(false);
    expect(SRC.includes("Thumbnail Maker")).toBe(false);
    expect(SRC.includes("\ud83d\udd25 Viral YouTube")).toBe(false);
    expect(SRC.includes("A/B test winner")).toBe(false);
    expect(SRC.includes("\u26a1 Shorts Cover")).toBe(false);
    expect(SRC.includes("AI test winner")).toBe(false);
  });
});
