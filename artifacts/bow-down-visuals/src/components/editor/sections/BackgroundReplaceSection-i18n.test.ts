import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./BackgroundReplaceSection.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["wave9", "bgReplace"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("wave9.bgReplace i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  /* Stack-50 Wave 9 added the ai sub-namespace (confirmFeature,
     generateError, generatedTitle, notConfigured — all referenced
     in source) so the flattened namespace grew 43 → 47 keys. */
  it("en carries the full namespace (47 keys)", () => { expect(nsKeys.length).toBe(47); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["beachSunset", "describeYourBackground", "goldenPalace", "neonCity", "noWindow", "uploadCustomBackgroundImage"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["beachSunset", "describeYourBackground", "goldenPalace", "neonCity", "noWindow", "uploadCustomBackgroundImage"]) expect(SRC.includes(`wave9.bgReplace.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Upload custom background image")).toBe(false);
    expect(SRC.includes("Golden Palace")).toBe(false);
    expect(SRC.includes("Beach Sunset")).toBe(false);
    expect(SRC.includes("no window")).toBe(false);
    expect(SRC.includes("Neon City")).toBe(false);
  });
});
