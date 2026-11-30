import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./AiCaptionSuite.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["aiCaptionSuite"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("aiCaptionSuite i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (29 keys)", () => { expect(nsKeys.length).toBe(29); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("every catalog English-verbatim UNREVIEWED", () => {
    for (const loc of LOCALES) { for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every key referenced in the source", () => {
    const refs = new Set([...SRC.matchAll(/t\(["'](aiCaptionSuite)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(29);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Transcribing with Thy Cheat Code AI \u2014 this is the slow part, usually 1\u20133 minutes\u2026")).toBe(false);
    expect(SRC.includes("Aligning word-level timings for the karaoke effect\u2026")).toBe(false);
    expect(SRC.includes("Bold pop \u2014 big words, active word highlighted")).toBe(false);
    expect(SRC.includes("Small clean white text, stays out of the way")).toBe(false);
    expect(SRC.includes("Burning the preview captions into the video\u2026")).toBe(false);
    expect(SRC.includes("Extracting the audio track from your video\u2026")).toBe(false);
  });
});
