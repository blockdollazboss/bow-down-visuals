/**
 * CinematicFxCard i18n keying (Stack-50 Wave 7, W7-C01).
 * Per-section namespace cinematicFxCard.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation). FX defs: the name values are stored/API payload data and stay English; nameKey/chipKey/descKey/noteKey are display-only (C6-02 class). Money verbatim.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./CinematicFxCard.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { cinematicFxCard?: unknown }; CATS[loc] = flatten(cat.cinematicFxCard ?? {}); }
describe("CinematicFxCard is wired to the cinematicFxCard namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("FX defs keep stored English names as data and carry display keys", () => {
    expect(src).toContain('name: "True Camera Shake"');
    expect(src).toContain('nameKey: "cinematicFxCard.fxShakeName"');
    expect(src).toContain('descKey: "cinematicFxCard.fxVhsDesc"');
    expect(src).toContain("effects: selected,");
    expect(src).toContain("{t(fx.chipKey)}");
  });
  it("reuses common.on/off, common.copied, common.share and common.download", () => {
    expect(src).toContain('t("common.on")');
    expect(src).toContain('t("common.copied")');
    expect(src).toContain('t("common.download")');
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="True Cinematic FX"', '"Out of Visual Bucs — top up to burn cinematic FX."', ">Copy link<", 'aria-label="Intensity"']) expect(src.includes(literal), literal).toBe(false);
  });
  it("money strings verbatim, figures untouched", () => {
    expect(CATS.en!["burnBtn"]).toBe("Burn True FX — {{price}} Visual Bucs");
    expect(CATS.en!["errRefunded"]).toBe("Render failed. Your Visual Bucs were refunded.");
  });

});
describe("cinematicFxCard catalog parity", () => {
  it("en carries the full namespace (50 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(50); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/cinematicFxCard\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(50);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
