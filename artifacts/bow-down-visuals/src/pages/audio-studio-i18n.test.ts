/**
 * audio-studio i18n keying (Stack-50 Wave 9, W9-C03).
 * Per-surface namespace audioStudio.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy likewise verbatim in every catalog).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./audio-studio.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["audioStudio"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }
describe("audio-studio is wired to the audioStudio namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["— raw levels (the master is supposed to be louder)", ". Position is preserved when you flip.", ") so you're judging tone, not volume", "(optional — match its loudness)", "the processed version", "MB — click to change"]) expect(src.includes(literal), literal).toBe(false);
  });
});
describe("audioStudio catalog parity", () => {
  it("en carries the full namespace (73 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(73); });
  it("every catalog same key set", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["afterAtToFixedDB", "audioCleanupMode", "bass", "beat", "beforeAtToFixedDB", "chain", "cleanedAudio", "db", "dbtp", "drums", "expressMasteringPreset", "fx", "guitar", "hubassetdefaultnameVocals", "instrumental", "keys", "kicker", "levelMatched", "library.addStem", "loudnessMatched", "lu", "master", "mb", "mbClickToChange", "mixMaster", "mixmasterOutput", "optionalMatchItsLoudness", "positionIsPreservedWhenYou", "processedVersion", "rawLevelsMasterIsSupposed", "removeFile", "removeStem", "soYouReJudgingTone", "stem", "stemsDetected", "strings", "usedAsTarget", "vb", "vocalLevel", "vocalRemoval", "vocals", "yourOriginal"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key referenced by this surface resolves in en", () => {
    const refs = new Set([...src.matchAll(/audioStudio\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("every new key from this landing is referenced by the surface", () => {
    for (const k of ["afterAtToFixedDB", "audioCleanupMode", "bass", "beat", "beforeAtToFixedDB", "chain", "cleanedAudio", "db", "dbtp", "drums", "expressMasteringPreset", "fx", "guitar", "hubassetdefaultnameVocals", "instrumental", "keys", "kicker", "levelMatched", "library.addStem", "loudnessMatched", "lu", "master", "mb", "mbClickToChange", "mixMaster", "mixmasterOutput", "optionalMatchItsLoudness", "positionIsPreservedWhenYou", "processedVersion", "rawLevelsMasterIsSupposed", "removeFile", "removeStem", "soYouReJudgingTone", "stem", "stemsDetected", "strings", "usedAsTarget", "vb", "vocalLevel", "vocalRemoval", "vocals", "yourOriginal"]) expect(src.includes(`audioStudio.${k}`), k).toBe(true);
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
