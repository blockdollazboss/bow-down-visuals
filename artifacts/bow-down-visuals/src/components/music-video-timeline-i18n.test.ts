/**
 * W8-C14 — MusicVideoTimeline keyed into musicVideoTimeline.* (79 keys).
 * Timeline save/approve/improve flows, Runway clip generator states,
 * scene-row chrome and status badges (status values display-keyed by
 * stored generationStatus; the stored values stay English). Excluded:
 * the [Runway] console/debug literals and DEV readouts, the stored
 * default scene prompt + negative prompt, the buildPrompt fallback
 * (API prompt data), and the autosave payload title. Save/Cancel reuse
 * common.save / common.cancel. en source; non-en byte-identical
 * English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "musicVideoTimeline";
const EXPECTED_KEYS = 82;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat[NS] ?? {}, NS);
}
const SRC = read("./MusicVideoTimeline.tsx");

describe("W8-C14 musicVideoTimeline i18n", () => {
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

  it("literal key references in the component equal the catalog key set", () => {
    const refs = new Set([...SRC.matchAll(/musicVideoTimeline\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("count lines select the full key literally (no plural families)", () => {
    expect(SRC).toContain('ok === 1 ? "musicVideoTimeline.enhancedCountOne" : "musicVideoTimeline.enhancedCountOther"');
    expect(SRC).toContain('fail === 1 ? "musicVideoTimeline.failedCountOne" : "musicVideoTimeline.failedCountOther"');
    expect(Object.keys(CATS.en!).some((k) => k.endsWith("_one") || k.endsWith("_other"))).toBe(false);
    /* The odd-but-shipped spacing of the enhanced line is preserved. */
    expect(CATS.en!["musicVideoTimeline.enhancedCountOther"]).toBe("Enhanced {{ok}} scenes .");
  });

  it("status badges key the same five states in both render sites", () => {
    for (const k of ["statusGenerating", "statusApproved", "statusCompleted", "statusFailed", "statusNotGenerated"]) {
      expect(SRC).toContain(`i18n.t("musicVideoTimeline.${k}")`);
      expect(SRC).toContain(`t("musicVideoTimeline.${k}")`);
    }
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const lit of [
      '"Music Video Timeline"', '"No scenes yet"', '"Generate Clip"', '"Weak Prompt"', '"Timeline Saved"',
      'saving ? "Saving..." : "Save Timeline"',
      "\n                    Improve All Prompts\n",
    ]) expect(SRC, lit).not.toContain(lit);
  });

  it("excluded classes stay English in source", () => {
    expect(SRC).toContain('console.log("[Runway] poll:"');
    expect(SRC).toContain('"cinematic music video scene, dramatic lighting, luxury aesthetic"');
    expect(SRC).toContain('negativePrompt: "distorted face, deformed hands');
    expect(SRC).toContain('title: scene.section || scene.timestamp || "Scene Clip",');
  });
});
