/**
 * EffectsSection i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The section was hardcoded English with no catalog namespace. Its own
 * copy is now keyed into `effectsSection.*` across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation).
 *
 * Stored setting VALUES that render as chips/options — EFFECTS,
 * COLOR_GRADES, OVERLAYS, TRANSITIONS names — are data, not copy, and
 * stay raw (they are written into saved projects). The two debug
 * panels (Watermark Logo Status rows, Overlay Debug rows) are
 * debug-class surface: their titles are keyed, their lowercase mono
 * row internals stay English as the named debug residue. Watermark
 * position/size/strength display words are display-only compositions
 * over stored values (effectsSection.positions.* / .sizes.* /
 * .strength.* template prefixes — the CameraMovePlanner composition
 * precedent).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./EffectsSection.tsx");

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
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { effectsSection?: unknown };
  CATS[loc] = flatten(cat.effectsSection ?? {});
}

const COMPOSED_PREFIXES = ["positions.", "sizes.", "strength."];

describe("EffectsSection is wired to the effectsSection namespace", () => {
  it("imports and calls useTranslation in both components", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src.match(/const \{ t \} = useTranslation\(\);/g)?.length).toBe(2);
  });

  it("one-click look presets carry labelKey; their effect lists stay data", () => {
    expect(src).toContain('labelKey: "effectsSection.looks.cinematic"');
    expect(src).toContain("{t(preset.labelKey)}");
    expect(src).toContain('effects: ["Cinematic Bars", "Teal & Orange", "Film Grain"]');
  });

  it("watermark position/size/strength render via composition prefixes over stored values", () => {
    expect(src).toContain("effectsSection.positions.${pos ===");
    expect(src).toContain("effectsSection.sizes.${s}");
    expect(src).toContain("effectsSection.strength.${mode ===");
  });

  it("reuses the literally identical captionStyler.positionLabel instead of duplicating it", () => {
    expect(src).toContain('t("captionStyler.positionLabel")');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      'title="One-Click Looks"',
      'title="Global Effects"',
      '"Background removal failed."',
      'label: "🎬 Cinematic"',
      ">Reset All Effects",
      'aria-label="Scene for background removal"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("effectsSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (81 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(81);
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

  it("every catalog key is referenced literally or under a composition prefix, and every literal ref resolves", () => {
    const refs = new Set([...src.matchAll(/effectsSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    for (const r of refs) {
      if (COMPOSED_PREFIXES.some((p) => r === p.slice(0, -1) || r.startsWith(p))) continue;
      expect(CATS.en![r], r).toBeTypeOf("string");
    }
    for (const k of Object.keys(CATS.en!)) {
      const covered = refs.has(k) || COMPOSED_PREFIXES.some((p) => k.startsWith(p));
      expect(covered, k).toBe(true);
    }
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
