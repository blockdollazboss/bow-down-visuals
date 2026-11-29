import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./BgStudio.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["bgStudio"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("bgStudio i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (61 keys)", () => { expect(nsKeys.length).toBe(61); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["backgroundRemoval", "beach", "canvasUnavailable", "cityNight", "concertStage", "conicGradientB9b9b925Dcdcdc", "couldNotLoadImage", "fireStage", "goldLuxury", "midnight", "neonNight", "ocean", "photoBackdrop", "portraitRender", "recordBooth", "rose", "studio", "studioGrey", "sunset", "turboRender", "uploadFailed2", "violetHaze"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["backgroundRemoval", "beach", "canvasUnavailable", "cityNight", "concertStage", "conicGradientB9b9b925Dcdcdc", "couldNotLoadImage", "fireStage", "goldLuxury", "midnight", "neonNight", "ocean", "photoBackdrop", "portraitRender", "recordBooth", "rose", "studio", "studioGrey", "sunset", "turboRender", "uploadFailed2", "violetHaze"]) expect(SRC.includes(`bgStudio.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("conic-gradient(#b9b9b9 25%, #dcdcdc 0 50%, #b9b9b9 0 75%, #dcdcdc 0)")).toBe(false);
    expect(SRC.includes("Could not load image.")).toBe(false);
    expect(SRC.includes("Canvas unavailable.")).toBe(false);
    expect(SRC.includes("Background Removal")).toBe(false);
    expect(SRC.includes("Portrait Render")).toBe(false);
    expect(SRC.includes("Photo Backdrop")).toBe(false);
  });
});
