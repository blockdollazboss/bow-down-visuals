/**
 * w9-a01-hum-to-song-analyze.test.ts — Stack 50 Wave 9, W9-A01.
 *
 * The analyze-only catch in routes/generate/hum-to-song.ts was the ONE
 * live `msg` forward in the estate: a transcode failure answered the raw
 * ffmpeg exec text (command line + /tmp paths) at 400. The fix answers
 * the house sentence "Could not analyze that audio." and keeps the raw
 * error in the server log only. This pin drives a transcode failure
 * (ffmpeg mocked to fail with raw command-line prose) and asserts the
 * member body carries the house sentence and none of the raw text.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";

/* Raw ffmpeg exec prose — exactly the shape transcodeToMp3's
   execFileAsync("ffmpeg", …) failure carries: command line + /tmp paths. */
const RAW_FFMPEG =
  "Command failed: ffmpeg -v error -i /tmp/9f3c2a1b-humin.bin -t 60 -ac 1 -ar 44100 -c:a libmp3lame -b:a 128k -f mp3 /tmp/9f3c2a1b-hum.mp3\n/tmp/9f3c2a1b-humin.bin: Invalid data found when processing input";

const h = vi.hoisted(() => ({
  logErrors: [] as Array<{ err: unknown }>,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    req.userCredits = 100_000;
    req.log = {
      error: (obj: any) => {
        h.logErrors.push(obj);
      },
      info: () => {},
      warn: () => {},
    };
    next();
  },
}));

vi.mock("../../lib/credits", () => ({
  buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
    `${scope}:${userId}:${createHash("sha256").update(JSON.stringify(intent ?? null)).digest("hex").slice(0, 32)}`,
  voidChargeIdempotencyKey: vi.fn(async () => true),
  chargeCredits: vi.fn(async () => 100_000),
  refundCredits: vi.fn(async () => 100_000),
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  LedgerWriteError: class LedgerWriteError extends Error {},
}));

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async () => null,
  storeGenerationResult: async () => {},
}));

vi.mock("../../lib/payment-record", () => ({
  recordGenerationHistory: async () => {},
  markGenerationHistoryCharged: async () => {},
}));

vi.mock("../../lib/r2-client", () => ({
  r2Upload: vi.fn(async () => "audio-stems/hum.mp3"),
  r2PublicUrl: (key: string) => `https://r2.example/${key}`,
  r2Download: vi.fn(async () => Buffer.from("fake-mp3")),
}));

vi.mock("../../lib/melody-analysis", () => ({
  analyzeMelody: vi.fn(async () => ({ tempo: 120, key: "C" })),
}));

vi.mock("../../lib/library-song", () => ({
  recordLibrarySong: vi.fn(async () => undefined),
}));

vi.mock("@workspace/db", () => ({
  db: { insert: () => ({ values: () => ({ returning: async () => [] }) }) },
  humRecordingsTable: {},
}));

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    execFile: (_file: string, _args: string[], options: unknown, callback?: unknown) => {
      const cb = (typeof options === "function" ? options : callback) as (
        err: Error | null,
        stdout: string,
        stderr: string,
      ) => void;
      cb(new Error(RAW_FFMPEG), "", "");
    },
  };
});

import humToSongRouter from "../generate/hum-to-song";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(humToSongRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.logErrors = [];
});

describe("W9-A01 — hum-to-song analyze-only answers house copy on transcode failure", () => {
  it("a corrupt upload that fails ffmpeg answers 'Could not analyze that audio.' at 400, with no raw ffmpeg text", async () => {
    const form = new FormData();
    form.append("analyzeOnly", "true");
    form.append("hum", new Blob([Buffer.from("not-audio-at-all")], { type: "audio/wav" }), "hum.wav");
    const res = await realFetch(`${baseUrl}/hum-to-song`, { method: "POST", body: form });
    expect(res.status).toBe(400);
    const json = (await res.json()) as any;
    expect(json.error).toBe("Could not analyze that audio.");
    expect(JSON.stringify(json)).not.toContain("ffmpeg");
    expect(JSON.stringify(json)).not.toContain("/tmp/");
    expect(JSON.stringify(json)).not.toContain("Command failed");
    // The raw error still reaches the server log.
    expect(h.logErrors.length).toBeGreaterThanOrEqual(1);
    expect(String((h.logErrors[0] as any)?.err?.message ?? h.logErrors[0])).toContain("ffmpeg");
  });
});
