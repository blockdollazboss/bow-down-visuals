import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./ai-page-designer.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["aiPageDesigner"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("aiPageDesigner i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (67 keys)", () => { expect(nsKeys.length).toBe(67); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](aiPageDesigner)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(67);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Everything on this site is built for your kind of creator. Pick your lane \u2014 the whole page designs itself around it.")).toBe(false);
    expect(SRC.includes("e.g. Polished but real \u2014 aspirational mornings, honest reviews, brands love me\u2026")).toBe(false);
    expect(SRC.includes("e.g. Late-night conversation energy \u2014 curious, warm, the show everyone quotes\u2026")).toBe(false);
    expect(SRC.includes("e.g. High-octane neon arcade energy \u2014 clutch plays, loud chat, zero chill\u2026")).toBe(false);
    expect(SRC.includes("e.g. Dark luxury with gold accents \u2014 confident, cinematic, unforgettable\u2026")).toBe(false);
    expect(SRC.includes("One click, full page: theme, layout, section order \u2014 tuned for")).toBe(false);
  });
});
