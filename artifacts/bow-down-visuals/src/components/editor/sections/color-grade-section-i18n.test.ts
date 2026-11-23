/**
 * ColorGradeSection i18n keying (Stack-50 Wave 7, W7-C01).
 * Per-section namespace colorGradeSection.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation). Wheel axis labels/hints via labelKey/hintKey. Server preset names/descriptions are API data and stay unkeyed (only the title template around the blurb is keyed). Money verbatim.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./ColorGradeSection.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { colorGradeSection?: unknown }; CATS[loc] = flatten(cat.colorGradeSection ?? {}); }
describe("ColorGradeSection is wired to the colorGradeSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("wheel defs carry labelKey/hintKey and render through t()", () => {
    expect(src).toContain('labelKey: "colorGradeSection.wheelTemperature"');
    expect(src).toContain("aria-label={t(labelKey)}");
    expect(src).not.toContain('label: "Temperature"');
  });
  it("reuses common.download and common.retry instead of duplicating them", () => {
    expect(src).toContain('t("common.download")');
    expect(src).toContain('t("common.retry")');
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="Color Grading"', '"Color grade failed — no Visual Bucs were spent."', ">One-tap grades", 'alt="Manual grade live preview"']) expect(src.includes(literal), literal).toBe(false);
  });
  it("money strings verbatim, figures untouched; server preset names/descs stay API data", () => {
    expect(CATS.en!["errGrade"]).toBe("Color grade failed — no Visual Bucs were spent.");
    expect(CATS.en!["burnManualBtn"]).toBe("Burn in manual look · {{cost}} VB");
    expect(src).toContain("{p.label}");
    expect(src).toContain("{p.blurb}");
  });

});
describe("colorGradeSection catalog parity", () => {
  it("en carries the full namespace (47 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(47); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/colorGradeSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(47);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
