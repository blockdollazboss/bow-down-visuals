/**
 * POST /api/streamer-clips/analyze — the checkout (S1000-R4-E07).
 *
 * The analyze rail charges 300 Visual Bucs, but
 * streamer-clips.test.ts only ever asserted helpers and the
 * pricing constant — the route was never driven. Pinned here
 * against the REAL router with the house money-test pattern: a
 * fake credits ledger with the real chargeCredits contract, the
 * real stored-results replay rail over a fake store, the REAL
 * ffmpeg audio-extraction inside transcribeVideoFile on a
 * generated 1-second clip, and stubbed transcription + highlight
 * model seams (the provider boundaries):
 *   - success charges 300 exactly once and returns highlights;
 *   - a retry of the same upload is NOT charged twice (stored
 *     replay answers first, free, no second model call);
 *   - insufficient balance → 402 from the pre-check, no charge,
 *     no transcription;
 *   - a no-highlights outcome refunds the charge in full and the
 *     retry charges fresh.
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
  userId: "user-clips-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  transcribeCalls: 0,
  modelCalls: 0,
  uploads: 0,
  noHighlights: false,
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
  uploadMediaToSupabaseStorage: async (objectName: string) => `storage://${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
  uploadFileStreamToSupabaseStorage: async (_bucket: string, objectName: string) => {
    providerState.uploads++;
    return `storage://${objectName}`;
  },
  SUPABASE_CLIPS_BUCKET: "clips",
}));

vi.mock("../../../lib/transcription", () => ({
  transcribeAudioTimed: async () => {
    providerState.transcribeCalls++;
    return {
      segments: [
        { start: 0, end: 1, text: "that clutch play was unreal" },
      ],
    };
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.modelCalls++;
          const highlights = providerState.noHighlights
            ? []
            : [{ startSec: 0, endSec: 30, title: "The clutch", reason: "big play", quote: "unreal" }];
          return {
            choices: [{ message: { content: JSON.stringify({ highlights }) } }],
          };
        },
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

vi.mock("../../../lib/source-credit", () => ({
  resolveScanSourceCredit: async () => null,
  sourceCreditMetadataArgs: () => [],
}));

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

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    throw new Error("safe-fetch unused in analyze checkout tests");
  },
}));

import streamerClipsRouter from "../streamer-clips";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "clips-fixture-"));
  const videoPath = join(fixtureDir, "vod.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "color=c=olive:s=320x180:r=15:d=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=10",
    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
    videoPath,
  ]);
  providerState.videoBytes = await readFile(videoPath);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(streamerClipsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.transcribeCalls = 0;
  providerState.modelCalls = 0;
  providerState.uploads = 0;
  providerState.noHighlights = false;
  testState.userId = "user-clips-ok";
});

async function postAnalyze(): Promise<{ status: number; json: any }> {
  const fd = new FormData();
  fd.append("video", new Blob([new Uint8Array(providerState.videoBytes!)], { type: "video/mp4" }), "vod.mp4");
  fd.append("clipLength", "30");
  fd.append("maxClips", "5");
  fd.append("vibe", "hype");
  const res = await realFetch(`${baseUrl}/streamer-clips/analyze`, { method: "POST", body: fd });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /api/streamer-clips/analyze charges the displayed 300 VB", () => {
  it("charges 300 once and returns the AI highlights", async () => {
    const res = await postAnalyze();
    expect(res.status).toBe(200);
    expect(Array.isArray(res.json?.highlights)).toBe(true);
    expect(res.json.highlights.length).toBeGreaterThanOrEqual(1);
    expect(res.json?.creditsUsed).toBe(300);
    expect(res.json?.creditsRemaining).toBe(100_000 - 300);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-clips-ok",
      cost: 300,
      action: "Streamer Clips — AI highlight analysis",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^streamer-clips-analyze:user-clips-ok:/);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.modelCalls).toBe(1);
  }, 60_000);

  it("a retry of the same upload is NOT charged twice (replay, free)", async () => {
    const first = await postAnalyze();
    const second = await postAnalyze();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.modelCalls).toBe(1);
  }, 60_000);

  it("insufficient balance → 402 from the pre-check, no charge, no transcription", async () => {
    creditState.balance = 100;
    const res = await postAnalyze();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.transcribeCalls).toBe(0);
    expect(providerState.modelCalls).toBe(0);
  });

  it("a no-highlights outcome refunds the charge in full, and the retry charges fresh", async () => {
    providerState.noHighlights = true;
    const res = await postAnalyze();
    expect(res.status).toBe(502);
    expect(res.json?.error).toBe("NO_HIGHLIGHTS");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-clips-ok", amount: 300 });
    expect(creditState.balance).toBe(100_000);

    providerState.noHighlights = false;
    const retry = await postAnalyze();
    expect(retry.status).toBe(200);
    expect(retry.json?.replayed).toBeUndefined();
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.balance).toBe(100_000 - 300);
  }, 60_000);
});
