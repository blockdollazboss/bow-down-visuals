/**
 * PreProductionSection i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The section was hardcoded English with no catalog namespace. It is
 * now keyed into `preProductionSection.*` across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation).
 * Price-bearing strings ("Generate Bible (100 Visual Bucs)", the
 * 200-Visual-Bucs frame buttons, …) are keyed VERBATIM — figures
 * untouched, never reworded.
 *
 * Two def mechanisms, per house precedent:
 * - BIBLE_FIELDS carries labelKey/hintKey (like captionTemplates defs),
 *   rendered t(f.labelKey) / t(f.hintKey).
 * - ASSET_CATEGORIES values are STORED on assets and sent to the API,
 *   so they stay English forever; only their display is keyed through
 *   ASSET_CATEGORY_KEYS (display-only, like C6-02's value defs).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./PreProductionSection.tsx");
const settings = read("../../../lib/editor-settings.ts");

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
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { preProductionSection?: unknown };
  CATS[loc] = flatten(cat.preProductionSection ?? {});
}

describe("PreProductionSection is wired to the preProductionSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("BIBLE_FIELDS defs carry labelKey/hintKey and render through t()", () => {
    expect(src).toContain('labelKey: "preProductionSection.fields.concept.label"');
    expect(src).toContain('hintKey: "preProductionSection.fields.doNotChange.hint"');
    expect(src).toContain("{t(f.labelKey)}");
    expect(src).toContain("placeholder={t(f.hintKey)}");
    expect(src).not.toContain('label: "Concept / Logline"');
  });

  it("asset categories stay stored English values; display goes through ASSET_CATEGORY_KEYS", () => {
    expect(src).toContain('const ASSET_CATEGORIES = ["Prop", "Wardrobe", "Location", "Vehicle", "Set Piece", "Other"] as const;');
    expect(src).toContain('"Set Piece": "preProductionSection.categories.setPiece"');
    expect(src).toContain("{t(ASSET_CATEGORY_KEYS[c])}");
    expect(src).toContain("{t(ASSET_CATEGORY_KEYS[a.category])}");
    // the stored union in lib is untouched
    expect(settings).toContain('category: "Prop" | "Wardrobe" | "Location" | "Vehicle" | "Set Piece" | "Other";');
  });

  it("reuses the literally identical common.download string instead of duplicating it", () => {
    expect(src).toContain('t("common.download")');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      ">Pre-Production</h3>",
      '"Bible generation failed."',
      '"Storyboard generation failed."',
      "Generate Bible (100 Visual Bucs)\"",
      "Retry (200 Visual Bucs)\"",
      'label: "Do Not Change (continuity lock)"',
      'title="Remove shot"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("preProductionSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (61 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(61);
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

  it("every literal preProductionSection key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/preProductionSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(61);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("price-bearing strings are keyed verbatim, figures untouched", () => {
    expect(CATS.en!["generateBible"]).toBe("Generate Bible (100 Visual Bucs)");
    expect(CATS.en!["generateStoryboard"]).toBe("Generate Storyboard (100 Visual Bucs)");
    expect(CATS.en!["frameGenerate"]).toBe("Generate (200 Visual Bucs)");
    expect(CATS.en!["frameRetry"]).toBe("Retry (200 Visual Bucs)");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
