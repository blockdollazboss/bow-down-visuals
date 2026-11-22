/**
 * AutoDirectorPanel i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The panel was hardcoded English with no catalog namespace. It is now
 * keyed into `autoDirectorPanel.*` across all 10 catalogs (en source;
 * the 9 non-en catalogs carry the English text verbatim, UNREVIEWED,
 * per the house pattern — no agent translation). The price-bearing
 * generate button ("Generate plan from song · 200 Visual Bucs") is
 * keyed VERBATIM — figure untouched, never reworded.
 *
 * Data strings that are not UI copy stay English by design: the
 * DEFAULT_NEGATIVE_PROMPT payload, API fallbacks ("Untitled",
 * "Unknown Artist", `Scene ${i + 1}` section names), and the stored
 * videoStyle default value.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./AutoDirectorPanel.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { autoDirectorPanel?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.autoDirectorPanel ?? {};
}

describe("AutoDirectorPanel is wired to the autoDirectorPanel namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("reuses the literally identical common.copy string instead of duplicating it", () => {
    expect(src).toContain('t("common.copy")');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      ">Turbo Director</span>",
      "Generate plan from song · 200 Visual Bucs\"",
      '"Plan generation failed"',
      '"Not signed in — please refresh and sign in."',
      ">Video prompt — the money shot</span>",
      "Add at least one scene with a video prompt before applying.",
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("autoDirectorPanel catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (52 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(52);
  });

  it("every catalog carries the same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
      }
    }
  });

  it("every literal autoDirectorPanel key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/autoDirectorPanel\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(52);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("the price-bearing generate string is keyed verbatim, figure untouched", () => {
    expect(CATS.en!.generatePlan).toBe("Generate plan from song · 200 Visual Bucs");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
    expect(src).toContain('"autoDirectorPanel.appliedOne"');
    expect(src).toContain('"autoDirectorPanel.scenesHeaderOther"');
    expect(src).toContain('"autoDirectorPanel.applyOther"');
  });
});
