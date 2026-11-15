/**
 * translator-bench — Stack-50 world-tools (census item 3)
 * seam pins. The bench is a World face over the /translate
 * page's seam: same rails, the registry's 500 as the rail's
 * identity pin, the page's own estimate as the confirmed
 * figure (billable minutes × languages × 500, computed by
 * the page's own helper), the registry's feature words on
 * the confirmation, the page's language cap, and job answers
 * that count only in the job's own shape.
 */
import { describe, expect, it } from "vitest";
import { getCreditCost } from "@/lib/credit-costs";
import {
  estimateTranslateCost,
  type TranslateJobState,
} from "@/lib/video-translator";
import {
  WORLD_TRANSLATOR_FEATURE,
  WORLD_TRANSLATOR_PATH,
  WORLD_TRANSLATOR_REGISTRY_COST,
  WORLD_TRANSLATOR_VOICES_PATH,
  parseTranslatorJob,
  parseTranslatorVoices,
  partitionTranslatorOutputs,
  toggleTranslatorLanguage,
  translatorQuote,
  worldTranslatorJobPath,
} from "./translator-bench";

describe("the rails + the identity pin", () => {
  it("rides the page's exact rails", () => {
    expect(WORLD_TRANSLATOR_PATH).toBe("/api/video-translator/translate");
    expect(WORLD_TRANSLATOR_VOICES_PATH).toBe("/api/voices");
    expect(worldTranslatorJobPath("job-9")).toBe("/api/video-translator/jobs/job-9");
  });

  it("the registry row for the rail is 500 per minute per language — read, never retyped", () => {
    expect(WORLD_TRANSLATOR_REGISTRY_COST).toBe(500);
    expect(getCreditCost(WORLD_TRANSLATOR_PATH)?.cost).toBe(500);
    expect(WORLD_TRANSLATOR_REGISTRY_COST).toBe(getCreditCost(WORLD_TRANSLATOR_PATH)?.cost);
  });

  it("the confirmation carries the registry's own feature words — the string the page passes", () => {
    expect(WORLD_TRANSLATOR_FEATURE).toBe("Video Translator (500 VB per minute per language)");
    expect(WORLD_TRANSLATOR_FEATURE).toBe(getCreditCost(WORLD_TRANSLATOR_PATH)?.feature);
  });
});

describe("the quote — the page's estimate, word for word", () => {
  it("matches estimateTranslateCost on every input shape", () => {
    for (const [secs, langs] of [[null, 1], [30, 2], [61, 3], [600, 6], [0, 1]] as const) {
      expect(translatorQuote(secs, langs)).toEqual(estimateTranslateCost(secs, langs));
    }
  });

  it("quotes 500 per billable minute per language, with the 1-minute floor", () => {
    expect(translatorQuote(30, 1)).toEqual({ billableMinutes: 1, credits: 500 });
    expect(translatorQuote(61, 2)).toEqual({ billableMinutes: 2, credits: 2000 });
    expect(translatorQuote(null, 3)).toEqual({ billableMinutes: 1, credits: 1500 });
  });
});

describe("the language toggle — the page's cap rule", () => {
  it("unpicks a picked language and picks a new one under the cap", () => {
    expect(toggleTranslatorLanguage(["es"], "es")).toEqual([]);
    expect(toggleTranslatorLanguage(["es"], "fr")).toEqual(["es", "fr"]);
  });

  it("refuses a seventh language and any code outside the catalog", () => {
    const six = ["en", "es", "fr", "de", "it", "pt"];
    expect(toggleTranslatorLanguage(six, "ja")).toEqual(six);
    expect(toggleTranslatorLanguage(["es"], "xx")).toEqual(["es"]);
  });
});

describe("the voices read", () => {
  it("keeps only voice-shaped rows", () => {
    expect(
      parseTranslatorVoices({
        voices: [
          { voice_id: "v1", name: "King" },
          { voice_id: "v2", preview_url: "https://x/p.mp3" },
          { name: "no id" },
          "junk",
          null,
        ],
      }),
    ).toEqual([
      { voice_id: "v1", name: "King" },
      { voice_id: "v2", preview_url: "https://x/p.mp3" },
    ]);
  });

  it("a malformed payload is an empty list, never a crash", () => {
    expect(parseTranslatorVoices({})).toEqual([]);
    expect(parseTranslatorVoices(null)).toEqual([]);
    expect(parseTranslatorVoices({ voices: "nope" })).toEqual([]);
  });
});

describe("the job read + the output partition", () => {
  const job: TranslateJobState = {
    jobId: "j1",
    status: "done",
    languages: ["es", "fr", "de"],
    sourceName: "clip.mp4",
    durationSec: 62,
    error: null,
    createdAt: 1,
    outputs: [
      { language: "es", label: "Spanish", videoUrl: "https://x/es.mp4", videoRef: null, srtUrl: "https://x/es.srt", srtRef: null, error: null },
      { language: "fr", label: "French", videoUrl: null, videoRef: null, srtUrl: null, srtRef: null, error: "dub failed" },
      { language: "de", label: "German", videoUrl: null, videoRef: null, srtUrl: null, srtRef: null, error: null },
    ],
  };

  it("a job counts only in its own shape", () => {
    expect(parseTranslatorJob(job)).toEqual(job);
    expect(parseTranslatorJob({ ...job, jobId: "" })).toBeNull();
    expect(parseTranslatorJob({ ...job, outputs: undefined })).toBeNull();
    expect(parseTranslatorJob({ ...job, status: "weird" })).toBeNull();
    expect(parseTranslatorJob(null)).toBeNull();
    expect(parseTranslatorJob("job")).toBeNull();
  });

  it("partitions done / failed / working exactly as the page does", () => {
    const parts = partitionTranslatorOutputs(job);
    expect(parts.done.map((o) => o.language)).toEqual(["es"]);
    expect(parts.failed.map((o) => o.language)).toEqual(["fr"]);
    expect(parts.working.map((o) => o.language)).toEqual(["de"]);
    expect(partitionTranslatorOutputs(null)).toEqual({ done: [], failed: [], working: [] });
  });
});
