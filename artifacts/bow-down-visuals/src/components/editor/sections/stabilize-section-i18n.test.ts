/**
 * StabilizeSection i18n keying (Stack-50 Wave 7, W7-C01).
 * Per-section namespace stabilizeSection.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation). Shake/smoothness option labels + band descriptions keyed; money verbatim (stabilize price, no-spend error, smoothed-out toast).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./StabilizeSection.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { stabilizeSection?: unknown }; CATS[loc] = flatten(cat.stabilizeSection ?? {}); }
describe("StabilizeSection is wired to the stabilizeSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("reuses common.download instead of duplicating it", () => {
    expect(src).toContain('t("common.download")');
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="Stabilize"', '"Stabilization failed — no Visual Bucs were spent."', 'aria-label="Smoothness"', ">Clip to stabilize<"]) expect(src.includes(literal), literal).toBe(false);
  });
  it("money strings verbatim, figures untouched", () => {
    expect(CATS.en!["errStabilize"]).toBe("Stabilization failed — no Visual Bucs were spent.");
    expect(CATS.en!["toastStabilizedDesc"]).toBe("Shake smoothed out — {{cost}} Visual Bucs.");
    expect(CATS.en!["stabilizeBtn"]).toBe("Stabilize · {{cost}} VB");
  });

});
describe("stabilizeSection catalog parity", () => {
  it("en carries the full namespace (32 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(32); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/stabilizeSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(32);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
