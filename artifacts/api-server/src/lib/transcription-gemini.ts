/**
 * transcription-gemini.ts — the Gemini Transcribe 1 engine behind the
 * shared timed-transcription seam (lib/transcription.ts).
 *
 * WHY THIS ENGINE EXISTS: whisper-1 is removed from the OpenAI API on
 * 2027-02-26 and its successor returns no timestamps, so timed
 * transcription already moved to ElevenLabs Scribe at the seam. Google
 * published `gemini-transcribe-1` on 2026-12-10 (word-level timestamps,
 * up to 8h of audio per request, 93 languages) and lists it FREE of
 * charge on the Gemini API free tier — probed live on this project's
 * existing no-billing key on 2026-12-14 (one real 3.22s clip,
 * transcribed word-for-word). This module is the client for it.
 *
 * THE PRIVACY GATE (the reason this file is shaped the way it is):
 * Google's free-tier terms let Google use submitted content to improve
 * its products. So free-tier Gemini transcription is for PUBLIC-SAFE
 * audio ONLY — the same split the house already applies to every
 * free-tier Gemini surface (Decisions API ruling: free-tier inputs may
 * be learned from → our own / public-safe content only, never customer
 * content). The seam therefore routes a call here only when the caller
 * marked the audio `provenance: "public-safe"` — audio that is public
 * by construction. Customer audio (uploads tied to a user's projects
 * or library, their storage files, their voice messages) is NEVER
 * sent here: the seam's provenance defaults to "customer", an unmarked
 * call site can never reach this engine, and the eligibility decision
 * is the single named function below (geminiTranscribeEligibility),
 * unit-tested in both directions. A survey of every current timed-seam
 * caller (2026-12-14, in the build record) found all of them carry
 * customer audio, so today no call site passes the public-safe mark —
 * this engine activates for the first surface whose audio is public
 * by construction, and for nothing else.
 *
 * CAPS: the free tier allows 30 requests/min and 300 requests/day.
 * Every call reserves a slot in the cap store BEFORE the request goes
 * out (a failed request still consumed Google quota, so the slot is
 * not handed back). At the cap the client throws
 * GeminiTranscribeCapError and the seam falls back to Scribe — a
 * paying customer's transcription never fails because the free engine
 * is busy. The default store is in-memory (the AI router's budget
 * store shipped the same way, with a durable store as its named
 * follow-on); setGeminiTranscribeCapStore() is the plug point. The
 * counters need no database migration.
 *
 * FLAG: GEMINI_TRANSCRIBE_ENABLED=1 turns this engine on (the house
 * env-gate shape — DISCORD_BOT_ENABLED, LULU_LIVE_ENABLED). Default
 * OFF: with the flag unset the seam behaves exactly as it did before
 * this module existed, even for public-safe audio.
 *
 * REQUEST SHAPE: short audio goes inline in one generateContent call;
 * long audio goes through the Files API (upload, wait for ACTIVE,
 * generateContent against the file, best-effort delete after). The
 * split is GOOGLE'S documented 20 MB ceiling on a generateContent
 * request: base64 inflates bytes by 4/3, so the inline ceiling is
 * 10 MB of raw audio (≈13.3 MB encoded, leaving room for the JSON
 * envelope); anything larger takes the Files path, whose ceiling
 * (2 GB / 8h) sits far above anything the seam will ever see
 * (the chunking layer already slices at 24 MB).
 *
 * This is a dedicated transcription model, NOT a chat model —
 * proven live on 2026-12-14 with the project's own key: it rejects
 * JSON mode outright (HTTP 400 "JSON mode is not enabled for this
 * model") and ignores transcript-shaping prompts (a plain call
 * returns bare transcript text). Transcription behavior is configured
 * instead, via generationConfig.audioTranscriptionConfig
 * { mode: "VERBATIM", wordTimestamp: true } — VERBATIM is the honest
 * mode for captions/lyrics (SMART rewrites the words). The response
 * parts then carry an audioTranscription payload: the transcript
 * text, a BCP-47 languageCode, and force-aligned words whose
 * startOffset/endOffset are Duration strings ("0.160s", "3s"). The
 * parser below validates that payload strictly and returns the
 * Scribe-shaped raw response, so the seam's ONE adapter
 * (adaptScribeTranscription) cleans, sorts and derives segments
 * identically for both engines. A reply without usable word timings
 * throws — the seam falls back to Scribe rather than fabricating
 * timestamps. Speaker diarization is not requested: no consumer of
 * the shared shape exposes speakers today, so there is nowhere honest
 * to pass labels through to.
 */

import type { TranscriptionProvenance } from "./transcription";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_UPLOAD_BASE = "https://generativelanguage.googleapis.com/upload/v1beta";

/** Free-tier request ceilings for gemini-transcribe-1 (Google's
 *  published numbers, probed 2026-12-14). */
export const GEMINI_TRANSCRIBE_DAILY_REQUEST_LIMIT = 300;
export const GEMINI_TRANSCRIBE_MINUTE_REQUEST_LIMIT = 30;

/** Raw-audio ceiling for the inline generateContent path — see the
 *  header for the 20 MB / base64 arithmetic. Larger buffers take the
 *  Files API path. */
export const GEMINI_TRANSCRIBE_INLINE_MAX_BYTES = 10 * 1024 * 1024;

const FILE_POLL_INTERVAL_MS = 2_000;
const DEFAULT_TIMEOUT_MS = 600_000;

/** The transcription model — env-overridable like its siblings
 *  (ELEVENLABS_SCRIBE_MODEL, OPENAI_TRANSCRIBE_MODEL). */
export function getGeminiTranscribeModel(): string {
  return process.env["GEMINI_TRANSCRIBE_MODEL"] || "gemini-transcribe-1";
}

/** The feature flag — OFF unless GEMINI_TRANSCRIBE_ENABLED is exactly
 *  "1" (house env-gate shape). Read at call time so a flip never
 *  needs a code change. */
export function isGeminiTranscribeEnabled(): boolean {
  return process.env["GEMINI_TRANSCRIBE_ENABLED"] === "1";
}

/**
 * THE privacy gate, as one named pure decision: may this audio go to
 * Google's free tier? Eligible only when ALL of these hold —
 *   1. the feature flag is on,
 *   2. the caller marked the audio public-safe by construction,
 *   3. the server-side Gemini key is configured.
 * Every other combination is ineligible, with the reason named so the
 * seam's logs (and these tests) can say exactly which fence held.
 * Cap headroom is deliberately NOT part of this decision — it is a
 * runtime condition, checked by the cap store at reservation time.
 */
export function geminiTranscribeEligibility(input: {
  provenance?: TranscriptionProvenance;
  enabled?: boolean;
  apiKeyConfigured?: boolean;
}): { eligible: boolean; reason: string } {
  const enabled = input.enabled ?? isGeminiTranscribeEnabled();
  if (!enabled) return { eligible: false, reason: "flag-off" };
  if (input.provenance !== "public-safe") {
    return { eligible: false, reason: "provenance-not-public-safe" };
  }
  const apiKeyConfigured =
    input.apiKeyConfigured ?? Boolean(process.env["GEMINI_API_KEY"]);
  if (!apiKeyConfigured) return { eligible: false, reason: "api-key-missing" };
  return { eligible: true, reason: "eligible" };
}

/* ── Daily / minute cap ────────────────────────────────────────────── */

/** Thrown when the free-tier cap is already spent — the seam treats
 *  this as "use the standard engine", never as a failed
 *  transcription. */
export class GeminiTranscribeCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiTranscribeCapError";
  }
}

/**
 * The cap store seam: one atomic check-and-reserve. Returns true when
 * the caller may make one Gemini request at `nowMs`, false when the
 * daily or per-minute window is full. A reservation is consumed by
 * the attempt, pass or fail (Google counted the request either way).
 */
export interface GeminiTranscribeCapStore {
  tryReserve(nowMs: number): boolean;
}

/** In-memory default store (see the header for why this needs no
 *  migration and what its restart caveat is). */
export class InMemoryGeminiTranscribeCapStore implements GeminiTranscribeCapStore {
  private dayKey = "";
  private dayCount = 0;
  private minuteStamps: number[] = [];

  tryReserve(nowMs: number): boolean {
    const dayKey = new Date(nowMs).toISOString().slice(0, 10);
    if (dayKey !== this.dayKey) {
      this.dayKey = dayKey;
      this.dayCount = 0;
    }
    const windowStart = nowMs - 60_000;
    this.minuteStamps = this.minuteStamps.filter((t) => t > windowStart);
    if (this.dayCount >= GEMINI_TRANSCRIBE_DAILY_REQUEST_LIMIT) return false;
    if (this.minuteStamps.length >= GEMINI_TRANSCRIBE_MINUTE_REQUEST_LIMIT) {
      return false;
    }
    this.dayCount += 1;
    this.minuteStamps.push(nowMs);
    return true;
  }
}

let capStore: GeminiTranscribeCapStore = new InMemoryGeminiTranscribeCapStore();

/** Plug a different cap store (durable follow-on, tests). Passing
 *  null restores a FRESH in-memory default. */
export function setGeminiTranscribeCapStore(
  store: GeminiTranscribeCapStore | null,
): void {
  capStore = store ?? new InMemoryGeminiTranscribeCapStore();
}

export function getGeminiTranscribeCapStore(): GeminiTranscribeCapStore {
  return capStore;
}

/* ── Response adaptation ───────────────────────────────────────────── */

/** The raw shape the seam's adapter already reads (Scribe-shaped). */
export interface GeminiRawTranscription {
  text?: string;
  language_code?: string;
  audio_duration_secs?: number;
  words?: Array<{
    text?: string;
    start?: number;
    end?: number;
    type?: string;
  }>;
}

/**
 * Parse one word-offset value into seconds. The API serializes
 * offsets as Duration strings ("0.160s", "3s") — the shape the live
 * smoke on 2026-12-14 actually returned. Bare numbers and
 * {seconds, nanos} objects are accepted defensively; anything else
 * is unusable (null), never guessed.
 */
export function parseGeminiOffsetSeconds(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const m = /^(-?\d+(?:\.\d+)?)s$/.exec(value.trim());
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>;
    const seconds =
      typeof rec["seconds"] === "number"
        ? rec["seconds"]
        : typeof rec["seconds"] === "string"
          ? Number(rec["seconds"])
          : NaN;
    const nanos = typeof rec["nanos"] === "number" ? rec["nanos"] : 0;
    if (!Number.isFinite(seconds)) return null;
    return seconds + nanos / 1e9;
  }
  return null;
}

interface GeminiAudioTranscription {
  text?: string;
  languageCode?: string;
  words?: Array<{
    word?: string;
    startOffset?: unknown;
    endOffset?: unknown;
  }>;
}

interface GeminiPart {
  text?: string;
  audioTranscription?: GeminiAudioTranscription;
}

/**
 * Validate a generateContent response and shape it into the raw
 * response the seam's adapter consumes. Pure — exported for tests.
 *
 * The transcript lives in each part's audioTranscription payload
 * (the part's own text field mirrors it). Long audio can return
 * several parts; their texts join in order and their words
 * concatenate. Strict where honesty requires it: a timed transcript
 * lives or dies on its word timings, so a response with NO usable
 * word (non-empty text + parseable finite offsets) throws — the
 * caller falls back to the standard engine instead of shipping
 * invented timings. Individual malformed words are dropped, the same
 * cleaning the Scribe adapter applies; clamping/sorting/duration
 * fallback happen in that adapter, identically for both engines.
 * No duration is reported here — the payload carries none, and the
 * seam adapter falls back to the last word's end, exactly as it does
 * for a Scribe reply without a duration.
 */
export function parseGeminiTranscriptionResponse(data: {
  candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
}): GeminiRawTranscription {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const words: NonNullable<GeminiRawTranscription["words"]> = [];
  const texts: string[] = [];
  let language: string | undefined;
  for (const part of parts) {
    const tx = part.audioTranscription;
    if (!tx) continue;
    const text = (tx.text ?? part.text ?? "").trim();
    if (text) texts.push(text);
    if (!language && typeof tx.languageCode === "string" && tx.languageCode.trim()) {
      language = tx.languageCode.trim();
    }
    for (const w of tx.words ?? []) {
      const word = typeof w.word === "string" ? w.word.trim() : "";
      const start = parseGeminiOffsetSeconds(w.startOffset);
      const end = parseGeminiOffsetSeconds(w.endOffset);
      if (!word || start === null || end === null) continue;
      words.push({ text: word, start, end, type: "word" });
    }
  }
  if (words.length === 0) {
    throw new Error(
      "Gemini transcription returned no usable word timings — refusing to fabricate a timed transcript.",
    );
  }
  return {
    text: texts.join(" "),
    ...(language ? { language_code: language } : {}),
    words,
  };
}

/* ── Client ────────────────────────────────────────────────────────── */

export interface GeminiTranscribeDeps {
  fetchImpl?: typeof fetch;
  apiKey?: () => string | undefined;
  capStore?: GeminiTranscribeCapStore;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Test seam for the inline/Files split — production uses
   *  GEMINI_TRANSCRIBE_INLINE_MAX_BYTES. */
  inlineMaxBytes?: number;
}

export interface GeminiTranscribeInput {
  buffer: Buffer;
  filename: string;
  mimeType?: string;
  /** ISO language code; omit for auto-detect. */
  language?: string;
  signal?: AbortSignal;
}

/** The seam's language hints are ISO codes ("en", "es"); Gemini's
 *  transcription config takes BCP-47 hints. A bare primary tag IS
 *  valid BCP-47, so a well-formed hint passes through as the single
 *  hint; anything malformed is dropped (auto-detect) rather than
 *  sent to fail the whole request — a failed request still falls
 *  back to Scribe at the seam, but a dropped hint costs nothing. */
const BCP47_HINT = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export function geminiLanguageHints(language?: string): string[] | undefined {
  if (!language || !BCP47_HINT.test(language)) return undefined;
  return [language];
}

interface GeminiFileResource {
  name?: string;
  uri?: string;
  state?: string;
  mimeType?: string;
}

/** Upload via the Files API (resumable), wait until the file is
 *  ACTIVE, and return its resource. Audio over the inline ceiling
 *  takes this path. */
async function uploadToFilesApi(
  input: GeminiTranscribeInput,
  deps: Required<Pick<GeminiTranscribeDeps, "fetchImpl" | "sleep">> &
    GeminiTranscribeDeps,
  apiKey: string,
  signal: AbortSignal,
): Promise<GeminiFileResource> {
  const fetchImpl = deps.fetchImpl;
  const mimeType = input.mimeType ?? "audio/mpeg";
  const startRes = await fetchImpl(`${GEMINI_UPLOAD_BASE}/files`, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(input.buffer.length),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: input.filename } }),
    signal,
  });
  if (!startRes.ok) {
    const detail = await startRes.text().catch(() => "");
    throw new Error(
      `Gemini file upload could not start (${startRes.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
    );
  }
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new Error("Gemini file upload returned no upload URL.");
  }
  const uploadRes = await fetchImpl(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(input.buffer.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: Uint8Array.from(input.buffer),
    signal,
  });
  if (!uploadRes.ok) {
    const detail = await uploadRes.text().catch(() => "");
    throw new Error(
      `Gemini file upload failed (${uploadRes.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
    );
  }
  let file = ((await uploadRes.json()) as { file?: GeminiFileResource }).file;
  if (!file?.name || !file?.uri) {
    throw new Error("Gemini file upload returned no file resource.");
  }
  /* Files land in PROCESSING; generateContent needs ACTIVE. Poll on
     the caller's signal so the seam's timeout bounds the wait. */
  while (file.state === "PROCESSING") {
    await deps.sleep(FILE_POLL_INTERVAL_MS);
    if (signal.aborted) {
      throw new Error("Gemini file processing aborted.");
    }
    const pollRes = await fetchImpl(`${GEMINI_API_BASE}/${file.name}`, {
      headers: { "x-goog-api-key": apiKey },
      signal,
    });
    if (!pollRes.ok) {
      throw new Error(`Gemini file status check failed (${pollRes.status})`);
    }
    file = (await pollRes.json()) as GeminiFileResource;
  }
  if (file.state !== "ACTIVE") {
    throw new Error(
      `Gemini file processing ended in state ${file.state ?? "unknown"}.`,
    );
  }
  return file;
}

/**
 * Transcribe one audio buffer on gemini-transcribe-1 and return the
 * Scribe-shaped raw response for the seam's adapter. Reserves a cap
 * slot first (GeminiTranscribeCapError when the free tier is spent
 * for the day/minute); throws on any provider failure. Callers must
 * have passed geminiTranscribeEligibility first — this function does
 * not re-check provenance, by design: the seam is the one routing
 * point, and it never calls here for customer audio.
 */
export async function transcribeAudioTimedViaGemini(
  input: GeminiTranscribeInput,
  deps: GeminiTranscribeDeps = {},
): Promise<GeminiRawTranscription> {
  const apiKey = (deps.apiKey ?? (() => process.env["GEMINI_API_KEY"]))();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured — Gemini transcription is unavailable on this server.",
    );
  }
  const store = deps.capStore ?? getGeminiTranscribeCapStore();
  const now = (deps.now ?? Date.now)();
  if (!store.tryReserve(now)) {
    throw new GeminiTranscribeCapError(
      "Gemini free-tier transcription cap reached (300/day, 30/min) — the standard timed engine takes this call.",
    );
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const inlineMaxBytes =
    deps.inlineMaxBytes ?? GEMINI_TRANSCRIBE_INLINE_MAX_BYTES;
  const mimeType = input.mimeType ?? "audio/mpeg";
  const signal = input.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const model = getGeminiTranscribeModel();

  let audioPart: Record<string, unknown>;
  let uploadedFileName: string | null = null;
  if (input.buffer.length <= inlineMaxBytes) {
    audioPart = {
      inlineData: { mimeType, data: input.buffer.toString("base64") },
    };
  } else {
    const file = await uploadToFilesApi(
      input,
      { ...deps, fetchImpl, sleep },
      apiKey,
      signal,
    );
    uploadedFileName = file.name ?? null;
    audioPart = {
      fileData: { mimeType: file.mimeType ?? mimeType, fileUri: file.uri },
    };
  }

  try {
    const res = await fetchImpl(
      `${GEMINI_API_BASE}/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [audioPart] }],
          generationConfig: {
            audioTranscriptionConfig: {
              mode: "VERBATIM",
              wordTimestamp: true,
              ...(geminiLanguageHints(input.language)
                ? { languageCodes: geminiLanguageHints(input.language) }
                : {}),
            },
          },
        }),
        signal,
      },
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `Gemini transcription failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      );
    }
    const data = (await res.json()) as Parameters<
      typeof parseGeminiTranscriptionResponse
    >[0];
    return parseGeminiTranscriptionResponse(data);
  } finally {
    /* Best-effort cleanup: an uploaded file was working state, not a
       deliverable — delete it so nothing lingers on Google's side.
       A failed delete never fails the transcription. */
    if (uploadedFileName) {
      void fetchImpl(`${GEMINI_API_BASE}/${uploadedFileName}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": apiKey },
      }).catch(() => {});
    }
  }
}
