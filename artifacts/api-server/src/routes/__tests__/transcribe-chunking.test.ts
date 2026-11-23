/**
 * Route-level pins for large-song transcription auto-chunking
 * (census item 6, owner-approved final stack Nov 17, 2026).
 *
 * Before auto-chunking, a song over the 25 MB per-request provider
 * limit failed both transcription rails: /transcribe-url answered
 * 413 FILE_TOO_LARGE from its HEAD/size guards and /transcribe
 * rejected the upload at the multer cap — and the song workflow fell
 * back to "paste your lyrics" under a "coming soon" promise. These
 * tests serve a REAL oversize song (360 s of 48 kHz mono WAV ≈
 * 34.6 MB, generated with ffmpeg in beforeAll) through the REAL
 * router and the REAL chunking module (real ffmpeg splitter) with
 * only auth / credits / provider calls stubbed, and pin:
 *   - an oversize song now transcribes (200, transcript returned),
 *     on BOTH rails — no 413 for size,
 *   - the charge is the SAME single length-based price the song
 *     always carried (100 VB ≤5 min, +20 VB per additional minute
 *     rounded up; 360 s = 6 min = 120 VB) — chunking adds no charge,
 *   - a provider failure on an oversize song refunds that charge in
 *     full (charge-on-failure still refunds).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = promisify(execFile);

const state = vi.hoisted(() => ({
  userCredits: 100_000,
  timedShouldFail: false,
  charges: [] as number[],
  refunds: [] as number[],
  timedCalls: [] as Array<{ filename: string; size: number }>,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-transcribe-chunking-test";
    req.userCredits = state.userCredits;
    next();
  },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  class LedgerWriteError extends Error {
    readonly status = 500;
    constructor() {
      super("ledger_write_failed");
      this.name = "LedgerWriteError";
    }
  }
  class CreditsDisabledError extends Error {
    readonly status = 403;
    constructor() {
      super("credits_disabled");
      this.name = "CreditsDisabledError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    CreditsDisabledError,
    buildChargeIdempotencyKey: (scope: string, userId: string) => `${scope}:${userId}:test-key`,
    chargeCredits: async (_userId: string, amount: number) => {
      state.charges.push(amount);
      return 100_000 - amount;
    },
    refundCredits: async (_userId: string, amount: number) => {
      state.refunds.push(amount);
    },
  };
});

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    audio: {
      transcriptions: {
        create: async () => ({ text: "plain hello" }),
      },
    },
  }),
  getPlainTranscribeModel: () => "gpt-transcribe",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

/* Spread the REAL seam and stub only the provider call, so the real
   chunking runner stitches the stub's per-chunk results. */
vi.mock("../../lib/transcription", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/transcription")>();
  return {
    ...actual,
    transcribeAudioTimed: async (input: { buffer: Buffer; filename: string }) => {
      state.timedCalls.push({ filename: input.filename, size: input.buffer.length });
      if (state.timedShouldFail) throw new Error("timed provider boom");
      return {
        text: "timed hello",
        duration: 360,
        language: "en",
        words: [{ word: "timed", start: 0, end: 0.5 }],
        segments: [],
      };
    },
  };
});

/* W8-D01/D02/D03: routes under test now fetch caller/storage URLs
   through the house SSRF guard (lib/safe-fetch). Delegate the guarded
   fetch to the global fetch — this suite stubs that, so its routing
   and assertions are unchanged. */
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));
import transcribeRouter from "../transcribe";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let oversizeWav: Buffer;

beforeAll(async () => {
  /* 360 s of 48 kHz mono WAV ≈ 34.6 MB — over the 25 MB provider
     limit that used to 413 this song on both rails. */
  const dir = await mkdtemp(join(tmpdir(), "transcribe-chunking-route-"));
  try {
    const wavPath = join(dir, "song.wav");
    await run("ffmpeg", [
      "-v", "error",
      "-f", "lavfi",
      "-i", "sine=frequency=440:sample_rate=48000",
      "-t", "360",
      "-ac", "1",
      "-y", wavPath,
    ]);
    oversizeWav = await readFile(wavPath);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  expect(oversizeWav.length).toBeGreaterThan(25 * 1024 * 1024);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(transcribeRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

beforeEach(() => {
  state.userCredits = 100_000;
  state.timedShouldFail = false;
  state.charges = [];
  state.refunds = [];
  state.timedCalls = [];
});

const realFetch = globalThis.fetch;
const prevSupabaseUrl = process.env["SUPABASE_URL"];
function stubAudioFetch() {
  /* W8-D03: the route fails closed when SUPABASE_URL is unset —
     configure the storage host this suite's URL is built on. */
  process.env["SUPABASE_URL"] = "https://storage.example.test";
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.startsWith(baseUrl)) return realFetch(input, init);
    const headers = {
      get: (name: string) =>
        name.toLowerCase() === "content-length"
          ? String(oversizeWav.length)
          : name.toLowerCase() === "content-type"
            ? "audio/wav"
            : null,
    };
    if ((init?.method ?? "GET").toUpperCase() === "HEAD") {
      return { ok: true, status: 200, headers } as Response;
    }
    return {
      ok: true,
      status: 200,
      headers,
      arrayBuffer: async () =>
        oversizeWav.buffer.slice(
          oversizeWav.byteOffset,
          oversizeWav.byteOffset + oversizeWav.byteLength,
        ),
    } as unknown as Response;
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  if (prevSupabaseUrl === undefined) delete process.env["SUPABASE_URL"];
  else process.env["SUPABASE_URL"] = prevSupabaseUrl;
});

async function postTranscribeUrl(): Promise<{ status: number; json: any }> {
  stubAudioFetch();
  const res = await realFetch(`${baseUrl}/transcribe-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audioUrl: "https://storage.example.test/song.wav" }),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/* 360 s → ceil(360/60) = 6 minutes → 100 + (6 − 5) × 20 = 120 VB. */
const OVERSIZE_SONG_PRICE = 120;

describe("POST /transcribe-url — oversize song auto-chunks instead of 413", () => {
  it(
    "a 34.6 MB song transcribes: 200, ONE charge at the length price, no refund",
    async () => {
      const { status, json } = await postTranscribeUrl();
      expect(status).toBe(200);
      expect(json.transcript).toBe("timed hello");
      expect(state.charges).toEqual([OVERSIZE_SONG_PRICE]);
      expect(state.refunds).toEqual([]);
      expect(json.creditsRemaining).toBe(100_000 - OVERSIZE_SONG_PRICE);
      /* The seam was called on audio under the provider cap (the
         normalized chunk), never on the oversize original. */
      expect(state.timedCalls.length).toBeGreaterThanOrEqual(1);
      for (const call of state.timedCalls) {
        expect(call.size).toBeLessThanOrEqual(25 * 1024 * 1024);
      }
    },
    120_000,
  );

  it(
    "a provider failure on an oversize song refunds the length price in full",
    async () => {
      state.timedShouldFail = true;
      const { status } = await postTranscribeUrl();
      expect(status).toBe(500);
      expect(state.charges).toEqual([OVERSIZE_SONG_PRICE]);
      expect(state.refunds).toEqual([OVERSIZE_SONG_PRICE]);
    },
    120_000,
  );
});

describe("POST /transcribe — oversize upload auto-chunks instead of the multer 413", () => {
  it(
    "a 34.6 MB upload transcribes with ONE charge at the length price",
    async () => {
      const form = new FormData();
      form.append(
        "audio",
        new Blob([Uint8Array.from(oversizeWav)], { type: "audio/wav" }),
        "song.wav",
      );
      const res = await fetch(`${baseUrl}/transcribe`, { method: "POST", body: form });
      const json: any = await res.json().catch(() => null);
      expect(res.status).toBe(200);
      expect(json.transcript).toBe("plain hello");
      expect(state.charges).toEqual([OVERSIZE_SONG_PRICE]);
      expect(state.refunds).toEqual([]);
    },
    120_000,
  );
});
