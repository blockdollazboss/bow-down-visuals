/**
 * W7-C03 — display-only keying of the Effects stored setting-value names.
 * TRANSITIONS (31) / EFFECTS (21) / COLOR_GRADES (9) / OVERLAYS (22) =
 * 83 keys under editorDisplayValues.*, with literal value->key maps in
 * editor-settings.ts. The stored values stay English forever (saved
 * projects, payloads); only renders map through the keys. The 9
 * color-grade keys also serve GRADE_PRESET_CORRECTIONS (same strings,
 * counted once). en source; non-en byte-identical English-verbatim
 * UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COLOR_GRADE_LABEL_KEYS, COLOR_GRADES, EFFECT_LABEL_KEYS, EFFECTS,
  GRADE_PRESET_CORRECTIONS, OVERLAY_LABEL_KEYS, OVERLAYS,
  TRANSITION_LABEL_KEYS, TRANSITIONS,
} from "./editor-settings";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat.editorDisplayValues ?? {}, "editorDisplayValues");
}

describe("W7-C03 editorDisplayValues maps", () => {
  it("83 keys total: 31 transitions + 21 effects + 9 color grades + 22 overlays", () => {
    expect(Object.keys(TRANSITION_LABEL_KEYS).length).toBe(31);
    expect(Object.keys(EFFECT_LABEL_KEYS).length).toBe(21);
    expect(Object.keys(COLOR_GRADE_LABEL_KEYS).length).toBe(9);
    expect(Object.keys(OVERLAY_LABEL_KEYS).length).toBe(22);
    expect(Object.keys(CATS.en!).length).toBe(83);
  });

  it("every stored value maps to a key whose en text is the value itself; stored arrays unchanged", () => {
    for (const [values, map] of [[TRANSITIONS, TRANSITION_LABEL_KEYS], [EFFECTS, EFFECT_LABEL_KEYS], [COLOR_GRADES, COLOR_GRADE_LABEL_KEYS], [OVERLAYS, OVERLAY_LABEL_KEYS]] as const) {
      for (const v of values) {
        expect(map[v], v).toBeTypeOf("string");
        expect(CATS.en![map[v]!], v).toBe(v);
      }
    }
    // GRADE_PRESET_CORRECTIONS keys are exactly the COLOR_GRADES strings.
    expect(Object.keys(GRADE_PRESET_CORRECTIONS).sort()).toEqual([...COLOR_GRADES].sort());
  });

  it("all 10 catalogs carry the same 83 keys, non-en verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("renders map through the keys", () => {
    const fx = read("../components/editor/sections/EffectsSection.tsx");
    expect(fx).toContain("t(EFFECT_LABEL_KEYS[fx])");
    expect(fx).toContain("t(COLOR_GRADE_LABEL_KEYS[grade])");
    expect(fx).toContain("t(OVERLAY_LABEL_KEYS[ov])");
    expect(fx).toContain("optionLabels=");
    const pro = read("../components/editor/sections/ProToolsSection.tsx");
    expect(pro).toContain("t(COLOR_GRADE_LABEL_KEYS[name])");
    const dock = read("../components/editor/TimelineDock.tsx");
    expect(dock).toContain("t(TRANSITION_LABEL_KEYS[tr])");
    expect(dock).toContain("t(COLOR_GRADE_LABEL_KEYS[g])");
    const ai = read("../components/editor/sections/AutoAiEditSection.tsx");
    expect(ai).toContain("t(TRANSITION_LABEL_KEYS[opt])");
    const controls = read("../components/editor/controls.tsx");
    expect(controls).toContain("optionLabels?.[o] ?? o");
  });
});
