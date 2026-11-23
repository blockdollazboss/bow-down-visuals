/**
 * LutImportSection i18n keying (Stack-50 Wave 7, W7-C01).
 * Per-section namespace lutImportSection.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation). Money strings keyed VERBATIM (apply cost, no-spend error), figures untouched. Share title/text keyed as content keys (one en source for the native-share and social-href builders). Preset names/descriptions are API data and stay unkeyed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./LutImportSection.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { lutImportSection?: unknown }; CATS[loc] = flatten(cat.lutImportSection ?? {}); }
describe("LutImportSection is wired to the lutImportSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("reuses common.download and common.share instead of duplicating them", () => {
    expect(src).toContain('t("common.download")');
    expect(src).toContain('t("common.share")');
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="LUT Import"', '"LUT apply failed — no Visual Bucs were spent."', ">My LUTs<", 'aria-label="Delete this LUT"']) expect(src.includes(literal), literal).toBe(false);
  });
  it("money strings verbatim, figures untouched", () => {
    expect(CATS.en!["errApply"]).toBe("LUT apply failed — no Visual Bucs were spent.");
    expect(CATS.en!["applyBtn"]).toBe("Apply \"{{label}}\" · {{cost}} VB");
    expect(CATS.en!["toastAppliedDesc"]).toBe("{{lut}} applied — {{cost}} Visual Bucs.");
  });

});
describe("lutImportSection catalog parity", () => {
  it("en carries the full namespace (52 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(52); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/lutImportSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(52);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
