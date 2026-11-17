/**
 * dub-caption-languages.ts — THE canonical language catalog for every
 * dubbing / caption-translation / video-translation surface.
 *
 * Before this module the rail carried THREE divergent lists:
 *   - video-translator TARGET_LANGUAGES: 14 (no English)
 *   - video-dub DUB_LANGUAGES:            11 (no nl/pl/ru/tr)
 *   - translate-captions SUPPORTED:      10 (no en/nl/pl/ru/tr, and no
 *     validation — unknown codes were silently skipped after charging)
 *
 * The first canonical set was the UNION of those three lists: 15
 * languages. Every language any part of the rail already supported was
 * supported everywhere, and no surface could drift from the others
 * again — the routes re-export this list and the frontend mirrors it
 * (parity is pinned by tests on both sides).
 *
 * WIDENING 15 → 29 (Stack 20, item 4 — 2026-11-17): the set is now the
 * ElevenLabs Multilingual v2 language list, verified against
 * ElevenLabs' own model documentation
 * (https://elevenlabs.io/docs/models — "Eleven Multilingual v2",
 * 29 languages; list cross-checked 2026-11-17). Why this list and not
 * a bigger one: the dub/translator TTS rail calls ElevenLabs with an
 * env-overridable model (ELEVENLABS_TTS_MODEL, default eleven_v4), and
 * the translation step runs through GPT, which publishes no language
 * list. The Multilingual v2 set is the intersection that EVERY current
 * ElevenLabs multilingual model supports — it is a subset of Flash
 * v2.5 (32), Eleven v3 (74) and Eleven v4 (87) — so every code below
 * works no matter which model the env selects. Codes NOT in the v2
 * set (e.g. Hungarian, Norwegian, Vietnamese — Flash/v3/v4 only) stay
 * out: they would break if the rail were pointed at Multilingual v2.
 * The 14 added codes: bg cs da el fi fil hr id ms ro sk sv ta uk.
 * Nothing previously supported was dropped.
 *
 * Code form: ISO 639-1 lowercase, with ONE provider exception —
 * Filipino has no ISO 639-1 code, so it carries ElevenLabs' documented
 * code "fil". Validation accepts exactly the codes below, nothing else.
 *
 * Display names: `label` is the English name, `nativeLabel` is the
 * language's own name for itself (autonym) for picker display.
 * Mode words: the AI-mode words (Turbo / Advanced) stay as loanwords
 * in every locale catalog in this repo, so they are intentionally NOT
 * per-language here either.
 */

interface DubCaptionLanguage {
  /** ISO 639-1 code, lowercase — the only form validation accepts.
   *  Sole exception: "fil" (Filipino), ElevenLabs' documented code. */
  code: string;
  /** English display name. */
  label: string;
  /** The language's own name for itself (autonym). */
  nativeLabel: string;
  /** BCP-47 hint passed to the multilingual TTS rail (ElevenLabs). */
  elevenLabsCode: string;
}

export const DUB_CAPTION_LANGUAGES: readonly DubCaptionLanguage[] = [
  { code: "en", label: "English", nativeLabel: "English", elevenLabsCode: "en" },
  { code: "es", label: "Spanish", nativeLabel: "Español", elevenLabsCode: "es" },
  { code: "fr", label: "French", nativeLabel: "Français", elevenLabsCode: "fr" },
  { code: "pt", label: "Portuguese", nativeLabel: "Português", elevenLabsCode: "pt" },
  { code: "de", label: "German", nativeLabel: "Deutsch", elevenLabsCode: "de" },
  { code: "it", label: "Italian", nativeLabel: "Italiano", elevenLabsCode: "it" },
  { code: "nl", label: "Dutch", nativeLabel: "Nederlands", elevenLabsCode: "nl" },
  { code: "pl", label: "Polish", nativeLabel: "Polski", elevenLabsCode: "pl" },
  { code: "ja", label: "Japanese", nativeLabel: "日本語", elevenLabsCode: "ja" },
  { code: "ko", label: "Korean", nativeLabel: "한국어", elevenLabsCode: "ko" },
  { code: "zh", label: "Chinese (Mandarin)", nativeLabel: "中文", elevenLabsCode: "zh" },
  { code: "hi", label: "Hindi", nativeLabel: "हिन्दी", elevenLabsCode: "hi" },
  { code: "ar", label: "Arabic", nativeLabel: "العربية", elevenLabsCode: "ar" },
  { code: "ru", label: "Russian", nativeLabel: "Русский", elevenLabsCode: "ru" },
  { code: "tr", label: "Turkish", nativeLabel: "Türkçe", elevenLabsCode: "tr" },
  { code: "bg", label: "Bulgarian", nativeLabel: "Български", elevenLabsCode: "bg" },
  { code: "cs", label: "Czech", nativeLabel: "Čeština", elevenLabsCode: "cs" },
  { code: "da", label: "Danish", nativeLabel: "Dansk", elevenLabsCode: "da" },
  { code: "el", label: "Greek", nativeLabel: "Ελληνικά", elevenLabsCode: "el" },
  { code: "fi", label: "Finnish", nativeLabel: "Suomi", elevenLabsCode: "fi" },
  { code: "fil", label: "Filipino", nativeLabel: "Filipino", elevenLabsCode: "fil" },
  { code: "hr", label: "Croatian", nativeLabel: "Hrvatski", elevenLabsCode: "hr" },
  { code: "id", label: "Indonesian", nativeLabel: "Bahasa Indonesia", elevenLabsCode: "id" },
  { code: "ms", label: "Malay", nativeLabel: "Bahasa Melayu", elevenLabsCode: "ms" },
  { code: "ro", label: "Romanian", nativeLabel: "Română", elevenLabsCode: "ro" },
  { code: "sk", label: "Slovak", nativeLabel: "Slovenčina", elevenLabsCode: "sk" },
  { code: "sv", label: "Swedish", nativeLabel: "Svenska", elevenLabsCode: "sv" },
  { code: "ta", label: "Tamil", nativeLabel: "தமிழ்", elevenLabsCode: "ta" },
  { code: "uk", label: "Ukrainian", nativeLabel: "Українська", elevenLabsCode: "uk" },
] as const;

export const DUB_CAPTION_LANGUAGE_CODES: readonly string[] =
  DUB_CAPTION_LANGUAGES.map((l) => l.code);

/** Exact-match validation: codes are lowercase, as the UI sends. */
export function isDubCaptionLanguage(code: string): boolean {
  return DUB_CAPTION_LANGUAGES.some((l) => l.code === code);
}

export function findDubCaptionLanguage(code: string): DubCaptionLanguage | undefined {
  return DUB_CAPTION_LANGUAGES.find((l) => l.code === code);
}

export function dubCaptionLanguageLabel(code: string): string {
  return findDubCaptionLanguage(code)?.label ?? code;
}

/** The subset of `codes` that is NOT in the canonical catalog (order kept). */
export function unsupportedDubCaptionLanguages(codes: readonly string[]): string[] {
  return codes.filter((c) => !isDubCaptionLanguage(c));
}
