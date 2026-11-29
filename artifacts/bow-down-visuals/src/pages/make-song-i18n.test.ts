import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./make-song.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["makeSong"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("makeSong i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (96 keys)", () => { expect(nsKeys.length).toBe(96); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["advanced", "createCompleteSongFromThis", "describeYourSong", "freeStartersTapFillsIn", "freeStartersTapFillsIn2", "fullJourney", "generateSong", "generating", "inspo", "itSSharkYourSignature", "justDescribeItAIWrites", "makeCoverSameSongNew", "songMaker", "songPackageIs", "songPresets", "turbo", "upbeatPopSongAboutSummer", "visualBucs", "visualBucsAndTurningIt", "visualBucsUpTo1"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["advanced", "createCompleteSongFromThis", "describeYourSong", "freeStartersTapFillsIn", "freeStartersTapFillsIn2", "fullJourney", "generateSong", "generating", "inspo", "itSSharkYourSignature", "justDescribeItAIWrites", "makeCoverSameSongNew", "songMaker", "songPackageIs", "songPresets", "turbo", "upbeatPopSongAboutSummer", "visualBucs", "visualBucsAndTurningIt", "visualBucsUpTo1"]) expect(SRC.includes(`makeSong.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Visual Bucs (up to 1 minute \u2014 longer audio is priced by length). Both charges are stated before they happen.")).toBe(false);
    expect(SRC.includes("Free starters \u2014 a tap fills in the description. Generating is the paid step, and only when you tap Generate.")).toBe(false);
    expect(SRC.includes("Create a complete song from this description. Write the lyrics and choose the style automatically.")).toBe(false);
    expect(SRC.includes("Free starters \u2014 a tap fills in the fields below. Nothing generates until you tap Create My Song.")).toBe(false);
    expect(SRC.includes("Just describe it \u2014 AI writes the lyrics, picks the style, and generates the song.")).toBe(false);
    expect(SRC.includes("Visual Bucs, and turning it into real audio is a second step at")).toBe(false);
  });
});
