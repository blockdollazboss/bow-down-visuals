/**
 * video-translator lib — shared frontend helpers for the AI Video Translator.
 *
 * Mirrors the backend pricing (500 Visual Bucs/min/language — the rail's
 * VIDEO_TRANSLATOR_CREDITS_PER_MINUTE default) so the UI cost preview
 * matches the charge. If the backend default changes, update both.
 * (Corrected Stack-100 #3 Lane D: the constant still carried the
 * pre-x100-rescale figure 5, so the preview under-quoted the real
 * charge 100x — e.g. 20 shown for a 2,000 VB job.)
 */

export interface TargetLanguage {
  code: string;
  label: string;
  /** The language's own name for itself (autonym). */
  nativeLabel: string;
}

/**
 * Mirror of the ONE canonical catalog — api-server
 * lib/dub-caption-languages.ts (DUB_CAPTION_LANGUAGES), shared by the
 * video translator, video dub, and caption translation. Widened
 * 15 → 29 (Stack 20 item 4, 2026-11-17) to the provider-verified
 * ElevenLabs Multilingual v2 list — see the canonical file for the
 * source. Parity is pinned by lib/video-translator.test.ts; change
 * both sides together.
 */
export const TARGET_LANGUAGES: TargetLanguage[] = [
  { code: "en", label: "English", nativeLabel: "English" },
  { code: "es", label: "Spanish", nativeLabel: "Español" },
  { code: "fr", label: "French", nativeLabel: "Français" },
  { code: "pt", label: "Portuguese", nativeLabel: "Português" },
  { code: "de", label: "German", nativeLabel: "Deutsch" },
  { code: "it", label: "Italian", nativeLabel: "Italiano" },
  { code: "nl", label: "Dutch", nativeLabel: "Nederlands" },
  { code: "pl", label: "Polish", nativeLabel: "Polski" },
  { code: "ja", label: "Japanese", nativeLabel: "日本語" },
  { code: "ko", label: "Korean", nativeLabel: "한국어" },
  { code: "zh", label: "Chinese (Mandarin)", nativeLabel: "中文" },
  { code: "hi", label: "Hindi", nativeLabel: "हिन्दी" },
  { code: "ar", label: "Arabic", nativeLabel: "العربية" },
  { code: "ru", label: "Russian", nativeLabel: "Русский" },
  { code: "tr", label: "Turkish", nativeLabel: "Türkçe" },
  { code: "bg", label: "Bulgarian", nativeLabel: "Български" },
  { code: "cs", label: "Czech", nativeLabel: "Čeština" },
  { code: "da", label: "Danish", nativeLabel: "Dansk" },
  { code: "el", label: "Greek", nativeLabel: "Ελληνικά" },
  { code: "fi", label: "Finnish", nativeLabel: "Suomi" },
  { code: "fil", label: "Filipino", nativeLabel: "Filipino" },
  { code: "hr", label: "Croatian", nativeLabel: "Hrvatski" },
  { code: "id", label: "Indonesian", nativeLabel: "Bahasa Indonesia" },
  { code: "ms", label: "Malay", nativeLabel: "Bahasa Melayu" },
  { code: "ro", label: "Romanian", nativeLabel: "Română" },
  { code: "sk", label: "Slovak", nativeLabel: "Slovenčina" },
  { code: "sv", label: "Swedish", nativeLabel: "Svenska" },
  { code: "ta", label: "Tamil", nativeLabel: "தமிழ்" },
  { code: "uk", label: "Ukrainian", nativeLabel: "Українська" },
];

export const TRANSLATOR_CREDITS_PER_MIN_PER_LANG = 500;
export const TRANSLATOR_MAX_LANGUAGES = 6;
export const TRANSLATOR_MAX_BYTES = 80 * 1024 * 1024; // 80 MB

export function isSupportedLanguage(code: string): boolean {
  return TARGET_LANGUAGES.some((l) => l.code === code);
}

export function languageLabel(code: string): string {
  return TARGET_LANGUAGES.find((l) => l.code === code)?.label ?? code;
}

/**
 * Estimate the credit cost. Duration comes from the video element's
 * metadata when available; falls back to a 1-minute floor so the preview
 * never promises less than the charge.
 */
export function estimateTranslateCost(durationSec: number | null, languageCount: number): {
  billableMinutes: number;
  credits: number;
} {
  const secs = durationSec && durationSec > 0 ? durationSec : 60;
  const billableMinutes = Math.max(1, Math.ceil(secs / 60));
  return {
    billableMinutes,
    credits: billableMinutes * languageCount * TRANSLATOR_CREDITS_PER_MIN_PER_LANG,
  };
}

export function formatDuration(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export type TranslateJobStatus = "queued" | "processing" | "done" | "failed";

export interface TranslatedOutput {
  language: string;
  label: string;
  videoUrl: string | null;
  videoRef: string | null;
  srtUrl: string | null;
  srtRef: string | null;
  error: string | null;
}

export interface TranslateJobState {
  jobId: string;
  status: TranslateJobStatus;
  languages: string[];
  sourceName: string;
  durationSec: number | null;
  outputs: TranslatedOutput[];
  error: string | null;
  createdAt: number;
}

export const JOB_POLL_MS = 4000;

export const HONESTY_NOTE = "AI dubbing, not human translation — review before publishing.";

/**
 * Which voice a voice picker opens on (EVERYTHING-SMART audit,
 * stack900 K1). The Voiceover desk already does this right — prefer
 * the creator's own cloned vault voice ("the user cloned it for
 * exactly this") — while the Translator opened on whatever voice the
 * API listed first. One rule for every picker: the creator's own
 * voice when it is in the list, else the first listed voice, else "".
 */
export function pickDefaultVoiceId(
  voices: Array<{ voice_id: string }>,
  preferredVoiceId: string | null | undefined,
): string {
  if (preferredVoiceId && voices.some((v) => v.voice_id === preferredVoiceId)) {
    return preferredVoiceId;
  }
  return voices[0]?.voice_id ?? "";
}
