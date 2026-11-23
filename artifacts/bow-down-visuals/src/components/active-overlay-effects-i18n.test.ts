/**
 * W8-C16 — display-only keying of the ActiveOverlayEffects overlay names.
 * The stored overlay values stay English forever (saved projects,
 * payloads, intensity maps); only renders map through the W7-C03
 * editorDisplayValues.overlays.* keys. This commit wires the last raw
 * render sites: the per-overlay IntensityRow labels (EffectsSection),
 * the SOLO / test badges (ActiveOverlayEffects, 2 new keys under
 * activeOverlayEffects.*), and the VisualVibesSection vibeDesc fallback.
 * en source; non-en byte-identical English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OVERLAY_LABEL_KEYS, OVERLAYS } from "@/lib/editor-settings";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "activeOverlayEffects";
const EXPECTED_KEYS = 2;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const FULL: Record<string, Record<string, string>> = {};
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;
  FULL[loc] = flat(cat);
  CATS[loc] = flat(cat[NS] ?? {}, NS);
}
const SRC = read("./ActiveOverlayEffects.tsx");
/* The stored list is parsed from source — importing the .tsx into a node
   test is not possible, and the array must stay exactly these values. */
const VISUAL_EFFECTS: string[] = [
  ...(SRC.match(/export const VISUAL_EFFECTS = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g),
].map((m) => m[1]!);
const EFFECTS_SECTION = read("./editor/sections/EffectsSection.tsx");
const VIBES = read("./editor/sections/VisualVibesSection.tsx");

describe("W8-C16 activeOverlayEffects i18n", () => {
  it("namespace has exactly the expected key count in en", () => {
    expect(Object.keys(CATS.en!).length).toBe(EXPECTED_KEYS);
  });

  it("all 10 catalogs carry the namespace with exact key parity", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
  });

  it("non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
    for (const loc of LOCALES.slice(1))
      for (const k of Object.keys(CATS.en!)) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
  });

  it("every key is referenced from the component source", () => {
    const refs = new Set([...SRC.matchAll(/activeOverlayEffects\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("every stored VISUAL_EFFECTS value display-maps to a key whose en text is the value itself", () => {
    expect(VISUAL_EFFECTS.length).toBe(21);
    for (const v of VISUAL_EFFECTS) {
      const key = OVERLAY_LABEL_KEYS[v];
      expect(key, v).toBeTypeOf("string");
      expect(FULL.en![key!], v).toBe(v);
    }
    /* The full OVERLAYS set (incl. Logo / Watermark) stays covered too. */
    for (const v of OVERLAYS) expect(FULL.en![OVERLAY_LABEL_KEYS[v]!], v).toBe(v);
    /* Stored list itself unchanged — values stay English. */
    expect(VISUAL_EFFECTS).toContain("Light Leaks");
    expect(VISUAL_EFFECTS).toContain("Datamosh-lite");
  });

  it("the badges render keyed, with the solo name display-mapped (no raw literals left)", () => {
    expect(SRC).toContain('i18n.t("activeOverlayEffects.soloBadge"');
    expect(SRC).toContain('i18n.t("activeOverlayEffects.testActiveBadge")');
    expect(SRC).toContain("OVERLAY_LABEL_KEYS[soloPreviewOverlay]");
    expect(SRC).not.toContain("SOLO: {soloPreviewOverlay}");
    expect(SRC).not.toContain("OVERLAY TEST ACTIVE");
    expect(CATS.en!["activeOverlayEffects.soloBadge"]).toBe("SOLO: {{name}}");
    expect(CATS.en!["activeOverlayEffects.testActiveBadge"]).toBe("OVERLAY TEST ACTIVE");
  });

  it("the remaining raw render sites map through the label keys", () => {
    expect(EFFECTS_SECTION).toContain("label={OVERLAY_LABEL_KEYS[ov] ? t(OVERLAY_LABEL_KEYS[ov]) : ov}");
    expect(VIBES).toContain("EFFECT_LABEL_KEYS[v] ? i18n.t(EFFECT_LABEL_KEYS[v]) : v");
    expect(VIBES).toContain("OVERLAY_LABEL_KEYS[v] ? i18n.t(OVERLAY_LABEL_KEYS[v]) : v");
  });
});
