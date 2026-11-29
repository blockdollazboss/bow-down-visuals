import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./movies.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["movies"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("movies i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (54 keys)", () => { expect(nsKeys.length).toBe(54); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["createPublishAndPromoteAI", "movieConcept", "movieSeriesConcept", "movies", "streamClipDetection"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["createPublishAndPromoteAI", "movieConcept", "movieSeriesConcept", "movies", "streamClipDetection"]) expect(SRC.includes(`movies.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Create, publish and promote AI-assisted movies and web series with the Bow Down Visuals creator studio.")).toBe(false);
    expect(SRC.includes("Stream Clip Detection")).toBe(false);
    expect(SRC.includes("Movie/Series Concept")).toBe(false);
    expect(SRC.includes("Posting Strategy")).toBe(false);
    expect(SRC.includes("Character Bible")).toBe(false);
    expect(SRC.includes("Stream Summary")).toBe(false);
  });
});
