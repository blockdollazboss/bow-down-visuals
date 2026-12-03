/* ─── Translator bench in-world (Stack-50 world-tools,
   census item 3) ───────────────────────────────────────────
   The Video Translator native at the Video Desk — the
   /translate page's own flow on its own rails:

     POST /api/video-translator/translate (multipart: video,
          languages, voiceId, durationSec) → { jobId }
     GET  /api/video-translator/jobs/:id → TranslateJobState
     GET  /api/voices → { voices } (the dubbing-voice picker)

   This seam is a thin World face over lib/video-translator —
   the page's own helpers (the language catalog, the cost
   estimate, the job types) are reused whole, so the two
   surfaces can never drift on the rules:

   - The price is NEVER retyped here. The registry row
     (/api/video-translator/translate, 500) is read through
     getCreditCost only to pin the rail's identity in tests;
     the figure the member SEES and confirms is the page's
     own estimate — estimateTranslateCost(duration, language
     count) = billable minutes × languages × 500 — passed to
     confirmedFetch as overrideCost with the registry's own
     feature words, exactly as the page does. The server
     charges the same per-minute-per-language figure.
   - Declining the confirmation sends no request and charges
     nothing (confirmedFetch returns null); a 402 carries the
     page's own out-of-Bucs state; failed languages refund
     server-side, and the finished dubs flow into the hub
     project exactly as the page's do.
   - The language cap is the page's: at most
     TRANSLATOR_MAX_LANGUAGES targets, enforced by the same
     toggle rule.

   Copy: the bench renders the page's own translate.*
   catalog strings for every shared step; only the desk's
   title/subtitle lines are new, under worldTranslatorBench.*
   (English-verbatim in the other nine catalogs, UNREVIEWED —
   the house convention). */
import { getCreditCost } from "@/lib/credit-costs";
import {
  TARGET_LANGUAGES,
  TRANSLATOR_MAX_LANGUAGES,
  estimateTranslateCost,
  type TranslateJobState,
  type TranslatedOutput,
} from "@/lib/video-translator";

export const WORLD_TRANSLATOR_PATH = "/api/video-translator/translate";
export const WORLD_TRANSLATOR_VOICES_PATH = "/api/voices";

export function worldTranslatorJobPath(jobId: string): string {
  return `/api/video-translator/jobs/${jobId}`;
}

/** The registry's row for the rail (500 per minute per
 *  language) — the rail's identity pin. The confirmed figure
 *  is the estimate below, never this constant alone. */
export const WORLD_TRANSLATOR_REGISTRY_COST =
  getCreditCost(WORLD_TRANSLATOR_PATH)?.cost ?? -1;

/** The confirmation's feature name — the registry's own
 *  words, the exact string the 2D page passes as its
 *  overrideFeature for this same charge. */
export const WORLD_TRANSLATOR_FEATURE =
  getCreditCost(WORLD_TRANSLATOR_PATH)?.feature ??
  "Video Translator (500 VB per minute per language)";

/** The quote the member sees and confirms — the page's own
 *  estimate, computed by the page's own helper. */
export function translatorQuote(
  durationSec: number | null,
  languageCount: number,
): { billableMinutes: number; credits: number } {
  return estimateTranslateCost(durationSec, languageCount);
}

/** The page's language toggle: a picked language unpicks; a
 *  new one joins only under the cap. */
export function toggleTranslatorLanguage(
  selected: string[],
  code: string,
): string[] {
  if (selected.includes(code)) return selected.filter((c) => c !== code);
  if (selected.length >= TRANSLATOR_MAX_LANGUAGES) return selected;
  if (!TARGET_LANGUAGES.some((l) => l.code === code)) return selected;
  return [...selected, code];
}

export interface TranslatorVoice {
  voice_id: string;
  name?: string;
  preview_url?: string;
}

/** The voices read, defended the page's way: a non-array
 *  payload is an empty list, never a crash. */
export function parseTranslatorVoices(data: unknown): TranslatorVoice[] {
  const voices = (data as { voices?: unknown } | null)?.voices;
  if (!Array.isArray(voices)) return [];
  return voices.filter(
    (v): v is TranslatorVoice =>
      !!v && typeof v === "object" && typeof (v as TranslatorVoice).voice_id === "string",
  );
}

/** A job poll answer counts only with the job's own shape —
 *  an id and an outputs list; anything else is not a job the
 *  bench may present. */
export function parseTranslatorJob(data: unknown): TranslateJobState | null {
  if (!data || typeof data !== "object") return null;
  const job = data as Partial<TranslateJobState>;
  if (typeof job.jobId !== "string" || !job.jobId) return null;
  if (!Array.isArray(job.outputs)) return null;
  if (
    job.status !== "queued" &&
    job.status !== "processing" &&
    job.status !== "done" &&
    job.status !== "failed"
  ) {
    return null;
  }
  return job as TranslateJobState;
}

/** The page's own partition of a job's outputs: finished
 *  (carrying a video), failed (an error and no video), and
 *  still working (neither). */
export function partitionTranslatorOutputs(job: TranslateJobState | null): {
  done: TranslatedOutput[];
  failed: TranslatedOutput[];
  working: TranslatedOutput[];
} {
  const outputs = job?.outputs ?? [];
  return {
    done: outputs.filter((o) => !!o.videoUrl),
    failed: outputs.filter((o) => !o.videoUrl && !!o.error),
    working: outputs.filter((o) => !o.videoUrl && !o.error),
  };
}
