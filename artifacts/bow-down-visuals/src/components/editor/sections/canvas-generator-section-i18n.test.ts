/**
 * CanvasGeneratorSection i18n keying (Stack-50 Wave 7, W7-C01).
 * Per-section namespace canvasGeneratorSection.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation). Fallback style defs keyed display-only via labelKey/blurbKey (server style list is API data, renders raw). The 2 share-payload templates are KEYED as content keys (lane decision, recorded in the cert). Hub asset label/detail stay English stored data.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./CanvasGeneratorSection.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { canvasGeneratorSection?: unknown }; CATS[loc] = flatten(cat.canvasGeneratorSection ?? {}); }
describe("CanvasGeneratorSection is wired to the canvasGeneratorSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("fallback style defs carry display keys; server styles render their own data raw", () => {
    expect(src).toContain('labelKey: "canvasGeneratorSection.styleZoomLabel"');
    expect(src).toContain("s.labelKey ? t(s.labelKey) : s.label");
    expect(src).toContain("s.blurbKey ? t(s.blurbKey) : s.blurb");
  });
  it("the share payload templates are keyed as content keys (lane decision: KEY)", () => {
    expect(src).toContain('t("canvasGeneratorSection.shareTextBase")');
    expect(src).toContain('t("canvasGeneratorSection.shareTitle")');
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="Spotify Canvas Generator"', '"Canvas generation failed. Your Visual Bucs were refunded."', ">Loop style<", 'placeholder="Midnight Gold"']) expect(src.includes(literal), literal).toBe(false);
  });
  it("money strings verbatim, figures untouched; hub asset label/detail stay English data", () => {
    expect(CATS.en!["generateBtn"]).toBe("Generate Canvas — {{cost}} VB");
    expect(src).toContain("label: `Spotify Canvas — ${label}`");
  });

});
describe("canvasGeneratorSection catalog parity", () => {
  it("en carries the full namespace (42 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(42); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/canvasGeneratorSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(42);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
