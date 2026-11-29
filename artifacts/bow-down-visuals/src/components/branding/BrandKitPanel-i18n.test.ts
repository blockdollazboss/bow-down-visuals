import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./BrandKitPanel.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["brandKitPanel"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("brandKitPanel i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (20 keys)", () => { expect(nsKeys.length).toBe(20); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](brandKitPanel)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(20);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("True-vector brand sheet \u2014 your words, colors and fonts as real SVG text and shapes")).toBe(false);
    expect(SRC.includes("Royal, bold, gold-on-black luxury with a street edge")).toBe(false);
    expect(SRC.includes("e.g. Gold-standard creator studio.")).toBe(false);
    expect(SRC.includes("e.g. 100k streams in year one")).toBe(false);
    expect(SRC.includes("Music, gaming, fitness\u2026")).toBe(false);
    expect(SRC.includes("Loading your library\u2026")).toBe(false);
  });
});
