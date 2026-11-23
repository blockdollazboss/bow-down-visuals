/**
 * W7-C02 — ProTools shared speed defs display keying.
 * SPEED_PRESETS (6 labels, keyed by numeric value) and
 * SPEED_CURVE_PRESETS (10 x label+blurb, keyed by stable id) now carry
 * labelKey/blurbKey under proToolsSection.speedPresets.* /
 * proToolsSection.speedCurves.* — display-only; the stored numeric
 * values, curve points and English label/blurb data fields are
 * unchanged. en source; non-en byte-identical English-verbatim
 * UNREVIEWED (namespace parity is pinned in pro-tools-section-i18n).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SPEED_CURVE_PRESETS, SPEED_PRESETS } from "./editor-settings";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const en = JSON.parse(read(`../locales/en.json`)) as { proToolsSection: Record<string, unknown> };

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const EN = flat(en.proToolsSection, "proToolsSection");

describe("W7-C02 speed def keys", () => {
  it("26 keys: 6 preset labels + 10x(label+blurb), en values equal the def data strings", () => {
    let n = 0;
    for (const p of SPEED_PRESETS) {
      expect(EN[p.labelKey], p.labelKey).toBe(p.label);
      n++;
    }
    for (const c of SPEED_CURVE_PRESETS) {
      expect(EN[c.labelKey], c.labelKey).toBe(c.label);
      expect(EN[c.blurbKey], c.blurbKey).toBe(c.blurb);
      n += 2;
    }
    expect(n).toBe(26);
    expect(Object.keys(EN).filter((k) => k.startsWith("proToolsSection.speedPresets.") || k.startsWith("proToolsSection.speedCurves.")).length).toBe(26);
  });

  it("renders map through the keys (ProToolsSection chips + SpeedSegmentsPanel preset buttons)", () => {
    const pro = read("../components/editor/sections/ProToolsSection.tsx");
    expect(pro).toContain("{t(p.labelKey)}");
    expect(pro).toContain("{t(c.labelKey)}");
    expect(pro).toContain("title={t(c.blurbKey)}");
    const seg = read("../components/editor/sections/SpeedSegmentsPanel.tsx");
    expect(seg).toContain('label: t(c.labelKey)');
  });
});
