/**
 * POST /api/watermark-removal — the route-level checkout (S1000-R4-E10).
 *
 * watermark-removal.test.ts drives runWatermarkJob directly (job
 * level) and carried the same fake-402 tautology as upscale —
 * `expect(balance < COST)` on local constants, no route drive
 * (removed with this lane). This file pins the ROUTE over HTTP
 * with the house money-test pattern: a fake credits ledger with
 * the real chargeCredits contract, the REAL CA-6 replay guard over
 * a fake stored-results rail, an in-memory seam for the durable
 * job store, stubbed storage, and the REAL ffmpeg/ffprobe delogo
 * path on a generated 1-second clip:
 *   - success charges 200 exactly once and the job lands done
 *     with the cleaned URL;
 *   - a duplicate upload is NOT charged twice (deterministic job
 *     replay answers first, free);
 *   - insufficient balance → 402 from the pre-check, no charge;
 *   - an unreadable upload fails the job and refunds 200 in full;
 *     the retry charges fresh.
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
  userId: "user-wm-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  uploads: 0,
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

import watermarkRemovalRouter, { __clearWatermarkJobs } from "../watermark-removal";
import { __resetCa6ReplayCache } from "../ca6-replay-guard";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "wm-fixture-"));
  const videoPath = join(fixtureDir, "clip.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "color=c=maroon:s=640x360:r=15:d=1",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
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
  app.use(watermarkRemovalRouter);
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
  __clearWatermarkJobs();
  __resetCa6ReplayCache();
  providerState.uploads = 0;
  testState.userId = "user-wm-ok";
});

async function postWatermark(bytes: Uint8Array): Promise<{ status: number; json: any }> {
  const fd = new FormData();
  fd.append("video", new Blob([bytes], { type: "video/mp4" }), "clip.mp4");
  fd.append("preset", "bottom-right");
  const res = await realFetch(`${baseUrl}/watermark-removal`, { method: "POST", body: fd });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function getJob(jobId: string): Promise<any> {
  const res = await realFetch(`${baseUrl}/watermark-removal/${jobId}`);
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

describe("POST /api/watermark-removal charges the displayed 200 VB", () => {
  it("charges 200 once, the job lands done, and a duplicate upload is free", async () => {
    const bytes = new Uint8Array(providerState.videoBytes!);
    const res = await postWatermark(bytes);
    expect(res.status).toBe(202);
    expect(res.json?.creditsCharged).toBe(200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-wm-ok",
      cost: 200,
      action: "Watermark Removal (bottom-right)",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^watermark-removal:user-wm-ok:/);
    expect(creditState.balance).toBe(100_000 - 200);

    const job = await waitForJob(res.json.jobId, "done");
    expect(typeof job.outputUrl).toBe("string");
    expect(providerState.uploads).toBe(1);

    const dup = await postWatermark(bytes);
    expect(dup.status).toBe(202);
    expect(dup.json?.replayed).toBe(true);
    expect(dup.json?.jobId).toBe(res.json.jobId);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
  }, 90_000);

  it("insufficient balance → 402 from the pre-check, no charge, no job", async () => {
    creditState.balance = 100;
    const res = await postWatermark(new Uint8Array(providerState.videoBytes!));
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.uploads).toBe(0);
  });

  it("an unreadable upload fails the job and refunds 200 in full; the retry charges fresh", async () => {
    const garbage = new Uint8Array([3, 1, 4, 1, 5, 9, 2, 6]);
    const res = await postWatermark(garbage);
    expect(res.status).toBe(202);
    expect(creditState.deductions).toHaveLength(1);

    await waitForJob(res.json.jobId, "failed");
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-wm-ok", amount: 200 });
    expect(creditState.balance).toBe(100_000);

    const retry = await postWatermark(new Uint8Array(providerState.videoBytes!));
    expect(retry.status).toBe(202);
    expect(retry.json?.replayed).toBeUndefined();
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.balance).toBe(100_000 - 200);
    await waitForJob(retry.json.jobId, "done");
  }, 90_000);
});
