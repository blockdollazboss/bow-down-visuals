/**
 * AiAudio i18n keying (Stack-50 Wave 9, W9-C03).
 * Per-surface namespace aiAudio.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy likewise verbatim in every catalog).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./AiAudio.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["aiAudio"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }
describe("AiAudio is wired to the aiAudio namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["This browser can't decode audio for WAV export.", "808 bass effects", "808 bass volume", "Unmute 808 bass", "Mute 808 bass", "Master volume"]) expect(src.includes(literal), literal).toBe(false);
  });
});
describe("aiAudio catalog parity", () => {
  it("en carries the full namespace (41 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(41); });
  it("every catalog same key set", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["bassNameStepS", "bpm", "bpm2", "db", "downloadFailedStatus", "drum", "genreBpmBPMMusicalKey", "high", "humanizeTiming", "humanizeVelocity", "hz", "low", "masterVolume", "mid", "mp3", "ms", "mute808Bass", "n808BassEffects", "n808BassPan", "n808BassVolume", "s", "sample", "sampleBpmBPM", "sfxCategoryDurationSecondsS", "swing", "thisBrowserCanTDecode", "unmute808Bass", "wav", "wav2"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key referenced by this surface resolves in en", () => {
    const refs = new Set([...src.matchAll(/aiAudio\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("every new key from this landing is referenced by the surface", () => {
    for (const k of ["bassNameStepS", "bpm", "bpm2", "db", "downloadFailedStatus", "drum", "genreBpmBPMMusicalKey", "high", "humanizeTiming", "humanizeVelocity", "hz", "low", "masterVolume", "mid", "mp3", "ms", "mute808Bass", "n808BassEffects", "n808BassPan", "n808BassVolume", "s", "sample", "sampleBpmBPM", "sfxCategoryDurationSecondsS", "swing", "thisBrowserCanTDecode", "unmute808Bass", "wav", "wav2"]) expect(src.includes(`aiAudio.${k}`), k).toBe(true);
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
