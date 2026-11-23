/**
 * SceneStudio i18n keying (Stack-50 Wave 8, W8-C09).
 *
 * The scene/clip generation surface mixed member-facing copy with
 * API prompt data. KEYED into `sceneStudio.*` (150 keys; en source;
 * the 9 non-en catalogs carry the English text verbatim, UNREVIEWED,
 * per the house pattern — no agent translation): the inline generator
 * (states, outfit / identity / co-star pickers, consistency badges,
 * model + shape + draft controls, reference set, generate row), the
 * end-frame and location pickers, the scene card (status badges,
 * prompt fields, improve flow) and the studio shell (heading, counts,
 * improve-all / retry / save actions and their toasts). Money lines
 * (generate cost, enhance cost) are keyed VERBATIM only.
 * NOT KEYED (prompt/data class): buildConsistencyPrefix and every
 * prompt assembly (incl. the CO-STARS block), view-angle/expression
 * notation labels, the Task id readout (debug class), model ids and
 * ratio strings, lib-owned labels (CLIP_FORMAT_OPTIONS,
 * REFERENCE_ROLE_LABEL, feedFormatHint, reference-plan summary),
 * server notices (formatNotice, referenceNote), and the spend-confirm
 * feature labels (the C6-04 excluded class).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring
 * in source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./SceneStudio.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { sceneStudio?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.sceneStudio ?? {};
}

describe("SceneStudio is wired to the sceneStudio namespace", () => {
  it("imports useTranslation and keys the failure-style defs", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain('labelKey: "sceneStudio.failRateLimited"');
    expect(src).toContain('t("sceneStudio.generateCosts"');
  });

  it("no bare hardcoded copy remains from the keyed member surface (spot pins)", () => {
    for (const literal of [
      '"Generating scene clip…"',
      '"Scene Cards For Video Generation"',
      '<Sparkles className="h-4 w-4" /> Improve All Prompts',
      '"Weak Prompt"',
      '"Could not improve prompt"',
      '"Generate Scene Clip"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });

  it("money copy is keyed verbatim — figures untouched", () => {
    expect(CATS.en!.generateCosts).toBe("Generate costs {{cost}} Visual Bucs.");
    expect(CATS.en!.enhanceBtn).toBe("Enhance to 1080p ({{cost}} Bucs)");
  });

  it("prompt assemblies stay English by classification (spot pins)", () => {
    expect(src).toContain("CO-STARS IN THIS SCENE:");
    expect(src).toContain("SAME ARTIST AS REFERENCE PHOTO:");
  });
});

describe("sceneStudio catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (150 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(150);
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

  it("every literal sceneStudio key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/sceneStudio\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(150);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
