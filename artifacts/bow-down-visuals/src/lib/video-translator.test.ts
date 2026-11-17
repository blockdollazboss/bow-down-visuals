import { describe, expect, it } from "vitest";
import {
  TARGET_LANGUAGES,
  isSupportedLanguage,
  languageLabel,
  estimateTranslateCost,
  formatDuration,
  pickDefaultVoiceId,
  TRANSLATOR_CREDITS_PER_MIN_PER_LANG,
  TRANSLATOR_MAX_LANGUAGES,
} from "./video-translator";

describe("video-translator lib", () => {
  it("prices at 500 Visual Bucs per minute per language (rail truth)", () => {
    // Pin corrected Stack-100 #3 Lane D: the rail charges
    // VIDEO_TRANSLATOR_CREDITS_PER_MINUTE = 500 (api-server
    // routes/generate/video-translator.ts, pinned 500 in its own suite).
    // The old pin held the pre-x100-rescale figure 5, so the UI preview
    // under-quoted the real charge 100x.
    expect(TRANSLATOR_CREDITS_PER_MIN_PER_LANG).toBe(500);
  });

  it("caps at 6 languages per job", () => {
    expect(TRANSLATOR_MAX_LANGUAGES).toBe(6);
  });

  it("estimates cost from duration and language count", () => {
    // 90s, 2 languages → 2 min × 2 × 500 = 2000 (matches the rail's
    // estimateTranslateCost for the same inputs)
    expect(estimateTranslateCost(90, 2)).toEqual({ billableMinutes: 2, credits: 2000 });
  });

  it("floors unknown duration at the 1-minute estimate", () => {
    expect(estimateTranslateCost(null, 1).credits).toBe(500);
    expect(estimateTranslateCost(0, 3).billableMinutes).toBe(1);
  });

  it("validates language codes against the catalog", () => {
    expect(isSupportedLanguage("es")).toBe(true);
    expect(isSupportedLanguage("xx")).toBe(false);
  });

  it("labels known languages, passes through unknown codes", () => {
    expect(languageLabel("fr")).toBe("French");
    expect(languageLabel("xx")).toBe("xx");
  });

  it("covers the core creator languages", () => {
    const codes = TARGET_LANGUAGES.map((l) => l.code);
    for (const c of ["es", "fr", "pt", "de"]) expect(codes).toContain(c);
  });

  it("mirrors the canonical 29-language catalog (UI/API parity)", () => {
    // The ONE list: api-server lib/dub-caption-languages.ts. The video
    // translator, video dub, and caption translation all validate
    // against the same codes + labels; this pin fails if either side drifts.
    expect(TARGET_LANGUAGES.map((l) => l.code)).toEqual([
      "en", "es", "fr", "pt", "de", "it", "nl", "pl", "ja", "ko", "zh", "hi", "ar", "ru", "tr",
      "bg", "cs", "da", "el", "fi", "fil", "hr", "id", "ms", "ro", "sk", "sv", "ta", "uk",
    ]);
    expect(TARGET_LANGUAGES).toHaveLength(29);
    for (const lang of TARGET_LANGUAGES) {
      expect(lang.label.length).toBeGreaterThan(0);
      expect(lang.nativeLabel.length).toBeGreaterThan(0);
      expect(isSupportedLanguage(lang.code)).toBe(true);
    }
    // The widening gain on this surface: English.
    expect(languageLabel("en")).toBe("English");
    // Stack 20 item 4 widening gain (15 → 29, provider-verified):
    expect(languageLabel("uk")).toBe("Ukrainian");
    expect(languageLabel("fil")).toBe("Filipino");
    expect(TARGET_LANGUAGES.find((l) => l.code === "id")?.nativeLabel).toBe("Bahasa Indonesia");
    expect(TARGET_LANGUAGES.find((l) => l.code === "zh")?.label).toBe("Chinese (Mandarin)");
    expect(TARGET_LANGUAGES.find((l) => l.code === "es")?.nativeLabel).toBe("Español");
    // Garbage still rejected.
    expect(isSupportedLanguage("xx")).toBe(false);
    expect(isSupportedLanguage("klingon")).toBe(false);
  });

  it("formats durations for the UI", () => {
    expect(formatDuration(90)).toBe("1:30");
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(5)).toBe("0:05");
  });
});

describe("pickDefaultVoiceId (EVERYTHING-SMART, stack900 K1)", () => {
  const voices = [{ voice_id: "house-1" }, { voice_id: "clone-9" }, { voice_id: "house-2" }];

  it("prefers the creator's own cloned vault voice over the first listed", () => {
    expect(pickDefaultVoiceId(voices, "clone-9")).toBe("clone-9");
  });

  it("falls back to the first listed voice when the vault voice is absent or unset", () => {
    expect(pickDefaultVoiceId(voices, "not-in-list")).toBe("house-1");
    expect(pickDefaultVoiceId(voices, null)).toBe("house-1");
    expect(pickDefaultVoiceId(voices, undefined)).toBe("house-1");
  });

  it("returns an empty id for an empty list", () => {
    expect(pickDefaultVoiceId([], "clone-9")).toBe("");
  });
});
