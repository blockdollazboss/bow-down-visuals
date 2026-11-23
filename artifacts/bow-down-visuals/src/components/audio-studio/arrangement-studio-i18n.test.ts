/**
 * ArrangementStudio i18n keying (Stack-50 Wave 8).
 * Per-surface namespace arrangementStudio.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy, where present, likewise verbatim).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./ArrangementStudio.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as { arrangementStudio?: unknown }; CATS[loc] = flatten(cat.arrangementStudio ?? {}); }
describe("ArrangementStudio is wired to the arrangementStudio namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["title: \"Sign in required\"", "\"Start a new arrangement? This one stays\"", "label=\"Freq Hz\"", "title=\"Delete track\""]) expect(src.includes(literal), literal).toBe(false);
  });
  it("stored data stays English (deliberate non-goals render raw)", () => {
    for (const literal of ["STEM_TYPES.map((st) => <option key={st} value={st} className=\"bg-[#171208]\">{st}</option>)"]) expect(src.includes(literal), literal).toBe(true);
  });
});
describe("arrangementStudio catalog parity", () => {
  it("en carries the full namespace (110 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(110); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/arrangementStudio\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(110);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
