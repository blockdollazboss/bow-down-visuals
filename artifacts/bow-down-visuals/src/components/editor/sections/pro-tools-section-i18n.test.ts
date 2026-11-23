/**
 * ProToolsSection i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The section was hardcoded English with no catalog namespace. Its own
 * copy is now keyed into `proToolsSection.*` across all 10 catalogs
 * (en source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation).
 * Price-bearing strings ("Auto-Grade · 100 Visual Bucs", the
 * 300-Visual-Bucs slow-mo heading, …) are keyed VERBATIM — figures
 * untouched, never reworded.
 *
 * The local SLIDERS def carries labelKey (rendered t(labelKey); the
 * settings keys themselves are untouched). Shared lib defs that render
 * here but are the §1-style shared-def class — SPEED_PRESETS,
 * SPEED_CURVE_PRESETS, CROP_ASPECTS, and the GRADE_PRESET_CORRECTIONS
 * names (which are also stored setting values) — are NOT keyed by this
 * landing and remain the named shared-def backlog, exactly as the
 * caption defs were left by C5-05 for C6-01/C6-02.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./ProToolsSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else if (typeof obj === "string") {
    out[prefix] = obj;
  }
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { proToolsSection?: unknown };
  CATS[loc] = flatten(cat.proToolsSection ?? {});
}

describe("ProToolsSection is wired to the proToolsSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("SLIDERS defs carry labelKey and render through t()", () => {
    expect(src).toContain('labelKey: "proToolsSection.sliders.temperature"');
    expect(src).toContain("label={t(labelKey)}");
    expect(src).not.toContain('label: "Warmth"');
  });

  it("reuses the literally identical common.download string instead of duplicating it", () => {
    expect(src).toContain('t("common.download")');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      'title="Color Correction"',
      '"Auto-grade failed"',
      "Auto-Grade · 100 Visual Bucs\n",
      'label: "Brightness"',
      ">Reset sliders",
      'aria-label="Chroma key color"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("proToolsSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (132 keys, flattened — 106 + W7-C02 speed defs)", () => {
    expect(Object.keys(CATS.en!).length).toBe(132);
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

  it("every literal proToolsSection key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/proToolsSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(106);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("price-bearing strings are keyed verbatim, figures untouched", () => {
    expect(CATS.en!["autoGradeBtn"]).toBe("Auto-Grade · 100 Visual Bucs");
    expect(CATS.en!["slowMoPrice"]).toBe(" · 300 Visual Bucs");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
