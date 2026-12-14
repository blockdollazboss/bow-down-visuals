/**
 * Pins for the Gemini Transcribe 1 engine behind the timed seam
 * (lib/transcription-gemini.ts + the routing in lib/transcription.ts).
 *
 * The privacy gate is the heart of this file: Google's free tier may
 * learn from submitted content, so the tests assert BOTH directions
 * at the seam —
 *   public-safe + flag on  → the Gemini endpoint is called, Scribe is not;
 *   customer / unmarked / flag off / cap spent / Gemini down
 *                          → Scribe is called, Gemini is NEVER called
 *                            with customer audio (or the call falls
 *                            back to Scribe before any charge rail
 *                            above the seam can notice).
 * Plus the client itself: inline vs Files-API request shapes, the
 * JSON adapter's strictness (no usable word timings = throw, never
 * fabricated timings), and the 300/day + 30/min cap store.
 *
 * Fetch is stubbed everywhere — no live provider calls, $0.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  geminiLanguageHints,
  geminiTranscribeEligibility,
  getGeminiTranscribeModel,
  isGeminiTranscribeEnabled,
  parseGeminiOffsetSeconds,
  parseGeminiTranscriptionResponse,
  setGeminiTranscribeCapStore,
  transcribeAudioTimedViaGemini,
  GeminiTranscribeCapError,
  InMemoryGeminiTranscribeCapStore,
  GEMINI_TRANSCRIBE_DAILY_REQUEST_LIMIT,
  GEMINI_TRANSCRIBE_MINUTE_REQUEST_LIMIT,
} from "../transcription-gemini";
import { transcribeAudioTimed } from "../transcription";

const GEMINI_HOST = "generativelanguage.googleapis.com";
const SCRIBE_URL = "https://api.elevenlabs.io/v1/speech-to-text";

/* The response shape below is the REAL one — captured from a live
   free-tier call on 2026-12-14 (synthesized clip, "Bow Down Visuals
   launches on January 1st."): parts carry an audioTranscription
   payload whose word offsets are Duration strings. */
function geminiOkResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          content: {
            parts: [
              {
                text: "hello world",
                audioTranscription: {
                  text: "hello world",
                  languageCode: "en",
                  words: [
                    { word: "hello", startOffset: "0s", endOffset: "0.400s" },
                    { word: "world", startOffset: "0.500s", endOffset: "1s" },
                  ],
                },
              },
            ],
            role: "model",
          },
          finishReason: "STOP",
        },
      ],
      modelVersion: "gemini-transcribe-1",
    }),
    text: async () => "",
  };
}

function scribeOkResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      text: "scribe words",
      language_code: "en",
      audio_duration_secs: 1.5,
      words: [{ text: "scribe", start: 0, end: 0.5, type: "word" }],
    }),
    text: async () => "",
  };
}

/* ── the privacy gate (pure) ───────────────────────────────────────── */

describe("geminiTranscribeEligibility", () => {
  it("public-safe + flag on + key configured is eligible", () => {
    expect(
      geminiTranscribeEligibility({
        provenance: "public-safe",
        enabled: true,
        apiKeyConfigured: true,
      }),
    ).toEqual({ eligible: true, reason: "eligible" });
  });

  it("customer audio is never eligible, even with the flag on", () => {
    expect(
      geminiTranscribeEligibility({
        provenance: "customer",
        enabled: true,
        apiKeyConfigured: true,
      }),
    ).toEqual({ eligible: false, reason: "provenance-not-public-safe" });
  });

  it("unmarked audio (provenance omitted) is never eligible — fail closed", () => {
    expect(
      geminiTranscribeEligibility({ enabled: true, apiKeyConfigured: true }),
    ).toEqual({ eligible: false, reason: "provenance-not-public-safe" });
  });

  it("flag off blocks even public-safe audio", () => {
    expect(
      geminiTranscribeEligibility({
        provenance: "public-safe",
        enabled: false,
        apiKeyConfigured: true,
      }),
    ).toEqual({ eligible: false, reason: "flag-off" });
  });

  it("a missing key blocks public-safe audio", () => {
    expect(
      geminiTranscribeEligibility({
        provenance: "public-safe",
        enabled: true,
        apiKeyConfigured: false,
      }),
    ).toEqual({ eligible: false, reason: "api-key-missing" });
  });

  it("the flag defaults OFF and reads GEMINI_TRANSCRIBE_ENABLED at call time", () => {
    const saved = process.env["GEMINI_TRANSCRIBE_ENABLED"];
    delete process.env["GEMINI_TRANSCRIBE_ENABLED"];
    expect(isGeminiTranscribeEnabled()).toBe(false);
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "true";
    expect(isGeminiTranscribeEnabled()).toBe(false);
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "1";
    expect(isGeminiTranscribeEnabled()).toBe(true);
    if (saved === undefined) delete process.env["GEMINI_TRANSCRIBE_ENABLED"];
    else process.env["GEMINI_TRANSCRIBE_ENABLED"] = saved;
  });

  it("the model defaults to gemini-transcribe-1 and is env-overridable", () => {
    const saved = process.env["GEMINI_TRANSCRIBE_MODEL"];
    delete process.env["GEMINI_TRANSCRIBE_MODEL"];
    expect(getGeminiTranscribeModel()).toBe("gemini-transcribe-1");
    process.env["GEMINI_TRANSCRIBE_MODEL"] = "gemini-transcribe-next";
    expect(getGeminiTranscribeModel()).toBe("gemini-transcribe-next");
    if (saved === undefined) delete process.env["GEMINI_TRANSCRIBE_MODEL"];
    else process.env["GEMINI_TRANSCRIBE_MODEL"] = saved;
  });
});

/* ── the response parser ───────────────────────────────────────────── */

describe("parseGeminiOffsetSeconds", () => {
  it("parses Duration strings (the shape the live API returns)", () => {
    expect(parseGeminiOffsetSeconds("0.160s")).toBeCloseTo(0.16);
    expect(parseGeminiOffsetSeconds("3s")).toBe(3);
    expect(parseGeminiOffsetSeconds("1.280s")).toBeCloseTo(1.28);
  });

  it("accepts bare numbers and {seconds, nanos} objects defensively", () => {
    expect(parseGeminiOffsetSeconds(2.5)).toBe(2.5);
    expect(parseGeminiOffsetSeconds({ seconds: 2, nanos: 500_000_000 })).toBe(2.5);
    expect(parseGeminiOffsetSeconds({ seconds: "2", nanos: 0 })).toBe(2);
  });

  it("returns null for anything unparseable — never a guess", () => {
    expect(parseGeminiOffsetSeconds("soon")).toBeNull();
    expect(parseGeminiOffsetSeconds("")).toBeNull();
    expect(parseGeminiOffsetSeconds(undefined)).toBeNull();
    expect(parseGeminiOffsetSeconds(null)).toBeNull();
    expect(parseGeminiOffsetSeconds(NaN)).toBeNull();
    expect(parseGeminiOffsetSeconds({})).toBeNull();
  });
});

describe("geminiLanguageHints", () => {
  it("passes a well-formed code through as the single BCP-47 hint", () => {
    expect(geminiLanguageHints("en")).toEqual(["en"]);
    expect(geminiLanguageHints("en-US")).toEqual(["en-US"]);
    expect(geminiLanguageHints("pt-BR")).toEqual(["pt-BR"]);
  });

  it("drops malformed hints to auto-detect instead of failing the request", () => {
    expect(geminiLanguageHints(undefined)).toBeUndefined();
    expect(geminiLanguageHints("not a language!")).toBeUndefined();
    expect(geminiLanguageHints("e")).toBeUndefined();
  });
});

describe("parseGeminiTranscriptionResponse", () => {
  it("shapes the real response payload into the Scribe-shaped raw response", () => {
    const raw = parseGeminiTranscriptionResponse({
      candidates: [
        {
          content: {
            parts: [
              {
                text: "hello world",
                audioTranscription: {
                  text: "hello world",
                  languageCode: "en",
                  words: [
                    { word: "hello", startOffset: "0s", endOffset: "0.400s" },
                    { word: " world ", startOffset: "0.500s", endOffset: "1s" },
                  ],
                },
              },
            ],
          },
        },
      ],
    });
    expect(raw.text).toBe("hello world");
    expect(raw.language_code).toBe("en");
    // No duration in the payload — the seam adapter falls back to the
    // last word's end, so none is invented here.
    expect(raw.audio_duration_secs).toBeUndefined();
    expect(raw.words).toEqual([
      { text: "hello", start: 0, end: 0.4, type: "word" },
      { text: "world", start: 0.5, end: 1, type: "word" },
    ]);
  });

  it("joins multiple parts in order and concatenates their words", () => {
    const raw = parseGeminiTranscriptionResponse({
      candidates: [
        {
          content: {
            parts: [
              {
                audioTranscription: {
                  text: "first part",
                  languageCode: "en",
                  words: [{ word: "first", startOffset: "0s", endOffset: "0.300s" }],
                },
              },
              {
                audioTranscription: {
                  text: "second part",
                  words: [{ word: "second", startOffset: "0.400s", endOffset: "0.900s" }],
                },
              },
            ],
          },
        },
      ],
    });
    expect(raw.text).toBe("first part second part");
    expect(raw.words?.map((w) => w.text)).toEqual(["first", "second"]);
  });

  it("drops malformed words but keeps the usable ones", () => {
    const raw = parseGeminiTranscriptionResponse({
      candidates: [
        {
          content: {
            parts: [
              {
                audioTranscription: {
                  text: "ok fine",
                  words: [
                    { word: "ok", startOffset: "0s", endOffset: "0.300s" },
                    { word: "", startOffset: "0.400s", endOffset: "0.500s" },
                    { word: "no-times" },
                    { word: "bad", startOffset: "soon", endOffset: "1s" },
                    { word: "fine", startOffset: "0.600s", endOffset: "0.900s" },
                  ],
                },
              },
            ],
          },
        },
      ],
    });
    expect(raw.words?.map((w) => w.text)).toEqual(["ok", "fine"]);
  });

  it("throws when NO word carries usable timings — timings are never fabricated", () => {
    expect(() =>
      parseGeminiTranscriptionResponse({
        candidates: [
          {
            content: {
              parts: [
                { text: "plain text only", audioTranscription: { text: "plain text only", words: [] } },
              ],
            },
          },
        ],
      }),
    ).toThrow("no usable word timings");
    expect(() => parseGeminiTranscriptionResponse({ candidates: [] })).toThrow(
      "no usable word timings",
    );
    expect(() =>
      parseGeminiTranscriptionResponse({
        candidates: [{ content: { parts: [{ text: "just prose" }] } }],
      }),
    ).toThrow("no usable word timings");
  });
});

/* ── the cap store ─────────────────────────────────────────────────── */

describe("InMemoryGeminiTranscribeCapStore", () => {
  const t0 = Date.UTC(2026, 11, 14, 12, 0, 0);

  it("allows exactly the daily limit, then refuses", () => {
    const store = new InMemoryGeminiTranscribeCapStore();
    // Spread across hours so the minute window never binds.
    for (let i = 0; i < GEMINI_TRANSCRIBE_DAILY_REQUEST_LIMIT; i++) {
      expect(store.tryReserve(t0 + i * 60_000)).toBe(true);
    }
    expect(store.tryReserve(t0 + 301 * 60_000)).toBe(false);
  });

  it("allows exactly the per-minute limit inside one minute, then refuses", () => {
    const store = new InMemoryGeminiTranscribeCapStore();
    for (let i = 0; i < GEMINI_TRANSCRIBE_MINUTE_REQUEST_LIMIT; i++) {
      expect(store.tryReserve(t0 + i * 100)).toBe(true);
    }
    expect(store.tryReserve(t0 + 5_000)).toBe(false);
    // A minute later the window has room again.
    expect(store.tryReserve(t0 + 61_000)).toBe(true);
  });

  it("a refused reservation does not consume a slot", () => {
    const store = new InMemoryGeminiTranscribeCapStore();
    for (let i = 0; i < GEMINI_TRANSCRIBE_MINUTE_REQUEST_LIMIT; i++) {
      store.tryReserve(t0 + i * 100);
    }
    expect(store.tryReserve(t0 + 5_000)).toBe(false);
    expect(store.tryReserve(t0 + 61_000)).toBe(true);
  });

  it("the daily window rolls over at UTC midnight", () => {
    const store = new InMemoryGeminiTranscribeCapStore();
    for (let i = 0; i < GEMINI_TRANSCRIBE_DAILY_REQUEST_LIMIT; i++) {
      store.tryReserve(t0 + i * 60_000);
    }
    const nextDay = t0 + 24 * 60 * 60_000;
    expect(store.tryReserve(nextDay)).toBe(true);
  });
});

/* ── the client (fetch stubbed) ────────────────────────────────────── */

describe("transcribeAudioTimedViaGemini", () => {
  const realEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...realEnv, GEMINI_API_KEY: "test-gemini-key" };
  });

  afterEach(() => {
    process.env = realEnv;
    vi.unstubAllGlobals();
  });

  it("fails loudly when the Gemini key is not configured", async () => {
    delete process.env["GEMINI_API_KEY"];
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      transcribeAudioTimedViaGemini({
        buffer: Buffer.from("x"),
        filename: "a.mp3",
      }),
    ).rejects.toThrow("GEMINI_API_KEY is not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("inline path: one generateContent call with the key header and base64 audio", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        seenUrl = url;
        seenInit = init;
        return geminiOkResponse();
      }),
    );
    const raw = await transcribeAudioTimedViaGemini(
      { buffer: Buffer.from("audio-bytes"), filename: "clip.mp3", language: "en" },
      { capStore: new InMemoryGeminiTranscribeCapStore() },
    );
    expect(seenUrl).toBe(
      `https://${GEMINI_HOST}/v1beta/models/gemini-transcribe-1:generateContent`,
    );
    const headers = (seenInit?.headers ?? {}) as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("test-gemini-key");
    const body = JSON.parse(String(seenInit?.body)) as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
      generationConfig: {
        audioTranscriptionConfig?: {
          mode?: string;
          wordTimestamp?: boolean;
          languageCodes?: string[];
        };
      };
    };
    const parts = body.contents[0]!.parts;
    // Audio only — this model takes no transcript-shaping prompt.
    expect(parts).toHaveLength(1);
    expect(parts[0]).toEqual({
      inlineData: {
        mimeType: "audio/mpeg",
        data: Buffer.from("audio-bytes").toString("base64"),
      },
    });
    expect(body.generationConfig.audioTranscriptionConfig).toEqual({
      mode: "VERBATIM",
      wordTimestamp: true,
      languageCodes: ["en"],
    });
    expect(raw.text).toBe("hello world");
    expect(raw.words).toHaveLength(2);
  });

  it("throws GeminiTranscribeCapError before any network call when the cap is spent", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      transcribeAudioTimedViaGemini(
        { buffer: Buffer.from("x"), filename: "a.mp3" },
        { capStore: { tryReserve: () => false } },
      ),
    ).rejects.toBeInstanceOf(GeminiTranscribeCapError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws with the provider status on a non-OK response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        json: async () => ({}),
        text: async () => "quota exhausted",
      })),
    );
    await expect(
      transcribeAudioTimedViaGemini(
        { buffer: Buffer.from("x"), filename: "a.mp3" },
        { capStore: new InMemoryGeminiTranscribeCapStore() },
      ),
    ).rejects.toThrow("Gemini transcription failed (429): quota exhausted");
  });

  it("Files path: upload → poll ACTIVE → generateContent with fileData → delete", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        if (url.endsWith("/upload/v1beta/files")) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({
              "x-goog-upload-url": "https://upload.example/session-1",
            }),
            json: async () => ({}),
            text: async () => "",
          };
        }
        if (url === "https://upload.example/session-1") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              file: {
                name: "files/abc123",
                uri: "https://files.example/abc123",
                mimeType: "audio/mpeg",
                state: "PROCESSING",
              },
            }),
            text: async () => "",
          };
        }
        if (url.endsWith("/files/abc123") && (init?.method ?? "GET") === "GET") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              name: "files/abc123",
              uri: "https://files.example/abc123",
              mimeType: "audio/mpeg",
              state: "ACTIVE",
            }),
            text: async () => "",
          };
        }
        if (url.includes(":generateContent")) return geminiOkResponse();
        if ((init?.method ?? "") === "DELETE") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({}),
            text: async () => "",
          };
        }
        throw new Error(`unexpected fetch: ${init?.method ?? "GET"} ${url}`);
      }),
    );

    const raw = await transcribeAudioTimedViaGemini(
      { buffer: Buffer.from("big-audio"), filename: "long.mp3" },
      {
        capStore: new InMemoryGeminiTranscribeCapStore(),
        inlineMaxBytes: 4,
        sleep: async () => {},
      },
    );
    expect(raw.text).toBe("hello world");
    const generate = calls.find((c) => c.url.includes(":generateContent"));
    const body = JSON.parse(String(generate?.init?.body)) as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    expect(body.contents[0]!.parts[0]).toEqual({
      fileData: {
        mimeType: "audio/mpeg",
        fileUri: "https://files.example/abc123",
      },
    });
    // The uploaded working file is cleaned up afterwards.
    expect(
      calls.some(
        (c) => c.url.endsWith("/files/abc123") && c.init?.method === "DELETE",
      ),
    ).toBe(true);
  });
});

/* ── routing at the seam (the privacy gate, end to end) ────────────── */

describe("timed seam routing", () => {
  const realEnv = { ...process.env };
  let urls: string[] = [];
  let geminiShouldFail = false;

  beforeEach(() => {
    process.env = { ...realEnv };
    process.env["ELEVENLABS_API_KEY"] = "test-elevenlabs-key";
    process.env["GEMINI_API_KEY"] = "test-gemini-key";
    delete process.env["GEMINI_TRANSCRIBE_ENABLED"];
    delete process.env["GEMINI_TRANSCRIBE_MODEL"];
    setGeminiTranscribeCapStore(null);
    urls = [];
    geminiShouldFail = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.includes(GEMINI_HOST)) {
          if (geminiShouldFail) {
            return {
              ok: false,
              status: 500,
              json: async () => ({}),
              text: async () => "gemini exploded",
            };
          }
          return geminiOkResponse();
        }
        if (url === SCRIBE_URL) return scribeOkResponse();
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
  });

  afterEach(() => {
    process.env = realEnv;
    setGeminiTranscribeCapStore(null);
    vi.unstubAllGlobals();
  });

  const input = { buffer: Buffer.from("audio"), filename: "clip.mp3" };

  it("public-safe + flag on → Gemini serves it, Scribe is never called", async () => {
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "1";
    const out = await transcribeAudioTimed({ ...input, provenance: "public-safe" });
    expect(out.text).toBe("hello world");
    expect(out.words).toEqual([
      { word: "hello", start: 0, end: 0.4 },
      { word: "world", start: 0.5, end: 1 },
    ]);
    // Segments are derived by the same seam adapter as Scribe's.
    expect(out.segments).toHaveLength(1);
    expect(out.segments[0]?.text).toBe("hello world");
    expect(urls.some((u) => u.includes(GEMINI_HOST))).toBe(true);
    expect(urls).not.toContain(SCRIBE_URL);
  });

  it("customer audio NEVER reaches Gemini, even with the flag on", async () => {
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "1";
    const out = await transcribeAudioTimed({ ...input, provenance: "customer" });
    expect(out.text).toBe("scribe words");
    expect(urls).toEqual([SCRIBE_URL]);
  });

  it("unmarked audio NEVER reaches Gemini, even with the flag on", async () => {
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "1";
    const out = await transcribeAudioTimed({ ...input });
    expect(out.text).toBe("scribe words");
    expect(urls).toEqual([SCRIBE_URL]);
  });

  it("public-safe audio stays on Scribe while the flag is off (the default)", async () => {
    const out = await transcribeAudioTimed({ ...input, provenance: "public-safe" });
    expect(out.text).toBe("scribe words");
    expect(urls).toEqual([SCRIBE_URL]);
  });

  it("public-safe audio stays on Scribe when the Gemini key is missing", async () => {
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "1";
    delete process.env["GEMINI_API_KEY"];
    const out = await transcribeAudioTimed({ ...input, provenance: "public-safe" });
    expect(out.text).toBe("scribe words");
    expect(urls).toEqual([SCRIBE_URL]);
  });

  it("a Gemini failure falls back to Scribe — the transcription still lands", async () => {
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "1";
    geminiShouldFail = true;
    const out = await transcribeAudioTimed({ ...input, provenance: "public-safe" });
    expect(out.text).toBe("scribe words");
    expect(urls.some((u) => u.includes(GEMINI_HOST))).toBe(true);
    expect(urls).toContain(SCRIBE_URL);
  });

  it("a spent cap falls back to Scribe without calling Gemini", async () => {
    process.env["GEMINI_TRANSCRIBE_ENABLED"] = "1";
    setGeminiTranscribeCapStore({ tryReserve: () => false });
    const out = await transcribeAudioTimed({ ...input, provenance: "public-safe" });
    expect(out.text).toBe("scribe words");
    expect(urls).toEqual([SCRIBE_URL]);
  });
});
