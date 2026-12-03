/**
 * POST /api/video-translator/translate — the route-level checkout
 * (S1000-R4-E11).
 *
 * The translator charges 500 Visual Bucs per minute per language,
 * but video-translator.test.ts only ever asserted pricing /
 * language / SRT helpers — the route was never driven. Pinned
 * here against the REAL router with the house money-test pattern:
 * a fake credits ledger with the real chargeCredits contract, the
 * REAL CA-6 replay guard over a fake stored-results rail, an
 * in-memory seam for the durable job store, stubbed transcription
 * + translation-model + TTS seams (the provider boundaries), and
 * the REAL ffmpeg extract/mux path on a generated 1-second clip.
 * A 30-second declared duration × 1 language bills exactly one
 * minute → 500 VB:
 *   - success charges 500 exactly once and the job lands done
 *     with the dubbed output;
 *   - a duplicate upload is NOT charged twice (deterministic job
 *     replay answers first, free);
 *   - insufficient balance → 402 with creditsRequired 500, no
 *     charge, no job;
 *   - a no-speech job fails and refunds 500 in full; the retry
 *     charges fresh.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const execFileAsync = promisify(execFile);

const testState = vi.hoisted(() => ({
  userId: "user-vt-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  transcribeCalls: 0,
  ttsCalls: 0,
  uploads: 0,
  noSpeech: false,
  videoBytes: null as Buffer | null,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
  },
}));

const storedState = vi.hoisted(() => ({
  results: new Map<string, Record<string, unknown>>(),
  reset() {
    this.results.clear();
  },
}));

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    req.userCredits = creditState.balance;
    next();
  },
}));

vi.mock("../../../lib/credits", () => {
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
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const s = typeof intent === "string" ? intent : (JSON.stringify(intent) ?? "");
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      return `${scope}:${userId}:h${h}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      const key = opts?.idempotencyKey ?? null;
      if (key && creditState.chargedKeys.has(key)) return creditState.balance;
      if (creditState.balance < cost) throw new OutOfCreditsError();
      creditState.balance -= cost;
      if (key) creditState.chargedKeys.add(key);
      creditState.deductions.push({ userId, cost, action: record.action, key });
      return creditState.balance;
    },
    refundCredits: async (userId: string, amount: number, record: { action: string }) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
    },
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
      if (opts?.idempotencyKey) creditState.chargedKeys.delete(opts.idempotencyKey);
      return true;
    },
    voidChargeIdempotencyKey: async (key?: string) => {
      if (key) creditState.chargedKeys.delete(key);
      return true;
    },
  };
});

vi.mock("../../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => {
    providerState.uploads++;
    return `storage://${objectName}`;
  },
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
}));

vi.mock("../../../lib/transcription", () => ({
  transcribeAudioTimed: async () => {
    providerState.transcribeCalls++;
    if (providerState.noSpeech) return { segments: [] };
    return { segments: [{ start: 0, end: 1, text: "hello world" }] };
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: "1. hola mundo" } }],
        }),
      },
    },
  }),
  getTextModel: () => "test-model",
}));

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../../lib/attribution", async () => {
  const { z } = await import("zod");
  return {
    attributionOptIn: () => z.boolean().optional(),
    resolveAttributionFont: async () => null,
    attributionDrawtext: () => "",
  };
});

vi.mock("../../../lib/durable-job-store", () => ({
  DurableJobStore: class {
    constructor(private map: Map<string, any>) {}
    async find(id: string) {
      return this.map.get(id);
    }
    async findByChargeKey() {
      return undefined;
    }
    async persist() {}
    async sync() {}
    async claimRefund(job: any) {
      if (job.creditsRefunded) return false;
      job.creditsRefunded = true;
      return true;
    }
  },
}));

vi.mock("../../../lib/job-map-sweeper", () => ({ attachJobMapTtl: (_m: unknown) => {} }));
vi.mock("../../../lib/logger", () => ({ logger: { info() {}, error() {}, warn() {} } }));
vi.mock("../../../lib/admin", () => ({ isAdminRequest: () => false }));

import videoTranslatorRouter, { __clearTranslateJobs } from "../video-translator";
import { __resetCa6ReplayCache } from "../ca6-replay-guard";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  process.env["ELEVENLABS_API_KEY"] = "test-key";
  fixtureDir = await mkdtemp(join(tmpdir(), "vt-fixture-"));
  const videoPath = join(fixtureDir, "clip.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "color=c=purple:s=320x180:r=15:d=1",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
    videoPath,
  ]);
  providerState.videoBytes = await readFile(videoPath);

  /* The route's dub TTS calls ElevenLabs through the global fetch —
     answer it with a real generated MP3 (the mux runs for real);
     the harness's own calls go to the real fetch. */
  const mp3Path = join(fixtureDir, "dub.mp3");
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "sine=frequency=330:duration=1",
    "-c:a", "libmp3lame", "-b:a", "128k",
    mp3Path,
  ]);
  const mp3Bytes = await readFile(mp3Path);
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (url.startsWith("https://api.elevenlabs.io/")) {
      providerState.ttsCalls++;
      return new Response(new Uint8Array(mp3Bytes), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      });
    }
    return realFetch(input as any, init as any);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(videoTranslatorRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  __clearTranslateJobs();
  __resetCa6ReplayCache();
  providerState.transcribeCalls = 0;
  providerState.ttsCalls = 0;
  providerState.uploads = 0;
  providerState.noSpeech = false;
  testState.userId = "user-vt-ok";
});

async function postTranslate(): Promise<{ status: number; json: any }> {
  const fd = new FormData();
  fd.append("video", new Blob([new Uint8Array(providerState.videoBytes!)], { type: "video/mp4" }), "clip.mp4");
  fd.append("languages", JSON.stringify(["es"]));
  fd.append("voiceId", "voice-1");
  fd.append("durationSec", "30");
  const res = await realFetch(`${baseUrl}/video-translator/translate`, { method: "POST", body: fd });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function getJob(jobId: string): Promise<any> {
  const res = await realFetch(`${baseUrl}/video-translator/jobs/${jobId}`);
  return res.json().catch(() => null);
}

async function waitForJob(jobId: string, status: string, timeoutMs = 60_000): Promise<any> {
  const start = Date.now();
  for (;;) {
    const job = await getJob(jobId);
    if (job?.status === status) return job;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for job ${status}; last=${JSON.stringify(job)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("POST /api/video-translator/translate charges the displayed 500 VB per minute per language", () => {
  it("charges 500 once for one minute × one language, and the job lands done with the dub", async () => {
    const res = await postTranslate();
    expect(res.status).toBe(202);
    expect(res.json?.creditsCharged).toBe(500);
    expect(res.json?.creditsRemaining).toBe(100_000 - 500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-vt-ok",
      cost: 500,
    });
    expect(creditState.deductions[0]!.action).toMatch(/^AI Video Translator/);
    expect(creditState.deductions[0]!.key).toMatch(/^video-translator:user-vt-ok:/);
    expect(creditState.balance).toBe(100_000 - 500);

    const job = await waitForJob(res.json.jobId, "done");
    expect(job.outputs).toHaveLength(1);
    expect(typeof job.outputs[0].videoUrl).toBe("string");
    expect(typeof job.outputs[0].srtUrl).toBe("string");
    expect(providerState.ttsCalls).toBe(1);

    const dup = await postTranslate();
    expect(dup.status).toBe(202);
    expect(dup.json?.replayed).toBe(true);
    expect(dup.json?.jobId).toBe(res.json.jobId);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 500);
  }, 90_000);

  it("insufficient balance → 402 with creditsRequired, no charge, no job", async () => {
    creditState.balance = 100;
    const res = await postTranslate();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.creditsRequired).toBe(500);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.transcribeCalls).toBe(0);
  });

  it("a no-speech job fails and refunds 500 in full; the retry charges fresh", async () => {
    providerState.noSpeech = true;
    const res = await postTranslate();
    expect(res.status).toBe(202);
    expect(creditState.deductions).toHaveLength(1);

    await waitForJob(res.json.jobId, "failed");
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-vt-ok", amount: 500 });
    expect(creditState.balance).toBe(100_000);

    providerState.noSpeech = false;
    const retry = await postTranslate();
    expect(retry.status).toBe(202);
    expect(retry.json?.replayed).toBeUndefined();
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.balance).toBe(100_000 - 500);
    await waitForJob(retry.json.jobId, "done");
  }, 90_000);
});
