/**
 * BrandingSection i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The section was hardcoded English with no catalog namespace. It is
 * now keyed into `brandingSection.*` across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation).
 *
 * Def mechanisms, per house precedent:
 * - The local option lists (durations / positions / opacity / sizes /
 *   title styles) carry labelKey, mapped to {value,label} for the
 *   Segmented control or rendered t(p.labelKey). Option VALUES stay
 *   English (they are stored settings).
 * - The shared lib defs that render ONLY here — INTRO_STYLE_DEFS
 *   (nameKey/descKey) and OUTRO_CTA_PRESETS (labelKey) in
 *   editor-settings.ts — are keyed under this namespace the same way
 *   (the captionTemplates def precedent). Their `accent` class strings
 *   and preset ids are not text and are never keyed.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./BrandingSection.tsx");
const lib = read("../../../lib/editor-settings.ts");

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
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { brandingSection?: unknown };
  CATS[loc] = flatten(cat.brandingSection ?? {});
}

describe("BrandingSection is wired to the brandingSection namespace", () => {
  it("imports and calls useTranslation in both components", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src.match(/const \{ t \} = useTranslation\(\);/g)?.length).toBe(2);
  });

  it("option lists carry labelKey; values stay English", () => {
    expect(src).toContain('labelKey: "brandingSection.positions.topLeft"');
    expect(src).toContain('labelKey: "brandingSection.durations.s5"');
    expect(src).toContain('options={durationOptions}');
    expect(src).toContain("{t(p.labelKey)}");
  });

  it("lib defs carry keys and render through t()", () => {
    expect(lib).toContain('nameKey: "brandingSection.introStyles.luxury-dark.name"');
    expect(lib).toContain('labelKey: "brandingSection.ctaPresets.stream-now.label"');
    expect(src).toContain("{t(p.nameKey)}");
    expect(src).toContain("{t(p.descKey)}");
    expect(src).toContain("{t(cta.labelKey)}");
    expect(lib).not.toContain('name: "Luxury Dark"');
    expect(lib).not.toContain('label: "Stream now"');
  });

  it("reuses the literally identical captionStyler.positionLabel instead of duplicating it", () => {
    expect(src).toContain('t("captionStyler.positionLabel")');
    expect(CATS.en!["positionLabel"]).toBeUndefined();
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      'title="Watermark & Logo"',
      '"Upload a PNG, JPG, or WebP image."',
      'label: "↖ Top Left"',
      ">Enable Intro Card</p>",
      'placeholder="Type your custom call-to-action…"',
      'aria-label="Remove custom logo"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("brandingSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (84 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(84);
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

  it("every literal brandingSection key in the component + lib defs resolves in en", () => {
    const refs = new Set(
      [...(src + lib).matchAll(/brandingSection\.([A-Za-z0-9.-]+)/g)].map((m) => m[1]!),
    );
    expect(refs.size).toBe(84);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
