/**
 * W8-C15 — TimelineDock remainder keyed into timelineDock.* (151 keys).
 * The 6 audio-fit sync-mode defs became labelKey/shortKey/descKey maps
 * (stored mode ids stay English), clip/song context menus, clip-action
 * toasts, disabledTitle reasons, transport + sync-panel + slider
 * chrome. The song-menu builder (lib/audio-context-menu) reads the
 * same keys through a defaultValue fallback so uninitialised i18n
 * renders the English source. The freeze flow stays in videoEditor.*
 * (earlier waves) and the lock sentence in timelineLock.* (W7-C04).
 * en source; non-en byte-identical English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "timelineDock";
const EXPECTED_KEYS = 161;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat[NS] ?? {}, NS);
}
const SRC = read("./TimelineDock.tsx");
const LIB = read("../../lib/audio-context-menu.ts");
const BOTH = `${SRC}\n${LIB}`;

describe("W8-C15 timelineDock i18n", () => {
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

  it("literal key references across dock + song-menu lib equal the catalog key set", () => {
    const refs = new Set([...BOTH.matchAll(/timelineDock\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("sync-mode defs are key maps; the stored ids stay English", () => {
    for (const id of ["keep-as-is", "trim-audio", "extend-video", "loop-clips", "auto-fit", "fade-audio"])
      expect(SRC).toContain(`id: "${id}"`);
    expect(SRC).toContain('labelKey: "timelineDock.syncKeepLabel"');
    expect(SRC).toContain("SYNC_MODES.map((m) => ({ id: m.id, label: t(m.labelKey) }))");
    expect(CATS.en!["timelineDock.syncAutoFitDesc"]).toBe("Clips are evenly distributed across the entire song duration. No gaps, no overlap.");
  });

  it("count lines select the full key literally (no plural families)", () => {
    expect(SRC).toContain('idxs.length > 1 ? "timelineDock.deletedBatchOther" : "timelineDock.deletedBatchOne"');
    expect(SRC).toContain('idxs.length > 1 ? "timelineDock.duplicatedBatchOther" : "timelineDock.duplicatedBatchOne"');
    expect(Object.keys(CATS.en!).some((k) => k.endsWith("_one") || k.endsWith("_other"))).toBe(false);
  });

  it("the song-menu lib falls back to the English source when i18n is uninitialised", () => {
    expect(LIB).toContain('if (typeof v === "string" && v && v !== key) return v;');
    expect(LIB).toContain('td("timelineDock.songVolumeLabel", "Song volume — {{volume}}%", { volume: state.volume })');
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const lit of [
      '"Timeline locked"', '"Clip split"', '"Duplicate clip"', '"Not available"',
      '"Move the playhead over this clip to split it"', '"Add a song to see the waveform"',
    ]) expect(SRC, lit).not.toContain(lit);
    expect(LIB).not.toContain('label: "Crop song"');
  });
});
