/**
 * StemFxChainEditor i18n keying (Stack-50 Wave 9, W9-C03).
 * Per-surface namespace stemFxChainEditor.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy likewise verbatim in every catalog).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./StemFxChainEditor.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["stemFxChainEditor"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }
describe("StemFxChainEditor is wired to the stemFxChainEditor namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["No chain yet — this stem uses the preset effects above. Add a step and the chain takes over: parametric EQ, compression and more, in the order you set.", "Chain active — exports and the preview render this chain", "the preset effects above. Steps run top to bottom.", "Move earlier in the chain", "Move later in the chain", "FX chain — add:"]) expect(src.includes(literal), literal).toBe(false);
  });
});
describe("stemFxChainEditor catalog parity", () => {
  it("en carries the full namespace (29 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(29); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/stemFxChainEditor\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(29);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
