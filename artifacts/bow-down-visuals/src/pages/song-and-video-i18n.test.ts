import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./song-and-video.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["songAndVideo"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("songAndVideo i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (206 keys)", () => { expect(nsKeys.length).toBe(206); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["analyzingYourSongAndBuilding", "applyingAutomaticAIEdit", "confidentMelodic", "couldNotGenerateScenesFrom", "couldNotSaveYourProject", "creating", "modernTrapInfluenced", "mySong", "newSong", "savingYourProject", "somethingWentWrongPleaseTry", "songVideoStudio", "standard3Min", "transcribeAudio", "transcriptionFailed", "turboModeCreation", "turboModeVideo", "weCouldnTAutoTranscribe", "writingYourSongAndVideo"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["analyzingYourSongAndBuilding", "applyingAutomaticAIEdit", "confidentMelodic", "couldNotGenerateScenesFrom", "couldNotSaveYourProject", "creating", "modernTrapInfluenced", "mySong", "newSong", "savingYourProject", "somethingWentWrongPleaseTry", "songVideoStudio", "standard3Min", "transcribeAudio", "transcriptionFailed", "turboModeCreation", "turboModeVideo", "weCouldnTAutoTranscribe", "writingYourSongAndVideo"]) expect(SRC.includes(`songAndVideo.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("We couldn't auto-transcribe this audio. Please paste your lyrics in the box below to continue.")).toBe(false);
    expect(SRC.includes("Could not generate scenes from that input. Try adding a bit more detail.")).toBe(false);
    expect(SRC.includes("Analyzing your song and building scenes\u2026")).toBe(false);
    expect(SRC.includes("Something went wrong. Please try again.")).toBe(false);
    expect(SRC.includes("Writing your song and video plan\u2026")).toBe(false);
    expect(SRC.includes("Could not save your project.")).toBe(false);
  });
});
