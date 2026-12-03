/**
 * POST /api/vocal-removal — the route-level checkout (S1000-R4-E06).
 *
 * vocal-removal.test.ts drives runVocalRemovalJob directly (job
 * level) plus a constant pin, but the ROUTE's 402/debit behaviour
 * was never driven over HTTP. Pinned here against the REAL router
 * with the house money-test pattern: a fake credits ledger with
 * the real chargeCredits contract, the REAL CA-6 replay guard over
 * a fake stored-results rail, an in-memory seam for the durable
 * job store, a stubbed Demucs seam (the R3 seam for this
 * binary-bound rail — success returns real WAV stems so the
 * worker's REAL ffmpeg transcode + upload path runs), and stubbed
 * storage:
 *   - success charges 300 exactly once and the job lands done
 *     with both stem URLs;
 *   - a duplicate upload is NOT charged twice (deterministic job
 *     replay answers first, free);
 *   - insufficient balance → 402 from the pre-check, no charge, no
 *     job, no separation call;
 *   - a separation failure fails the job and refunds 300 in full;
 *     the retry charges fresh.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const execFileAsync = promisify(execFile);

const testState = vi.hoisted(() => ({
  userId: "user-vr-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  separateCalls: 0,
  uploads: 0,
  fails: false,
  vocalsPath: "",
  instrumentalPath: "",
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

vi.mock("../../../lib/stem-separation", () => ({
  separateVocalStems: async () => {
    providerState.separateCalls++;
    if (providerState.fails) throw new Error("demucs unavailable in test");
    return {
      vocalsPath: providerState.vocalsPath,
      instrumentalPath: providerState.instrumentalPath,
      workdir: "/tmp/vr-stub-workdir",
    };
  },
  cleanupWorkdir: async () => {},
}));

vi.mock("../../../lib/transcription", () => ({
  transcribeAudioTimed: async () => ({ segments: [] }),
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

import vocalRemovalRouter, { __clearVocalRemovalJobs } from "../vocal-removal";
import { __resetCa6ReplayCache } from "../ca6-replay-guard";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";
const realFetch = globalThis.fetch;

async function makeWav(path: string, freq: number): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=1`,
    "-c:a", "pcm_s16le",
    path,
  ]);
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "vr-fixture-"));
  providerState.vocalsPath = join(fixtureDir, "vocals.wav");
  providerState.instrumentalPath = join(fixtureDir, "instrumental.wav");
  await makeWav(providerState.vocalsPath, 440);
  await makeWav(providerState.instrumentalPath, 220);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(vocalRemovalRouter);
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
  __clearVocalRemovalJobs();
  __resetCa6ReplayCache();
  providerState.separateCalls = 0;
  providerState.uploads = 0;
  providerState.fails = false;
  testState.userId = "user-vr-ok";
});

const AUDIO_BYTES = new Uint8Array([7, 7, 7, 7, 7, 7]);

async function postVocalRemoval(): Promise<{ status: number; json: any }> {
  const fd = new FormData();
  fd.append("audio", new Blob([AUDIO_BYTES], { type: "audio/mpeg" }), "song.mp3");
  const res = await realFetch(`${baseUrl}/vocal-removal`, { method: "POST", body: fd });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function getJob(jobId: string): Promise<any> {
  const res = await realFetch(`${baseUrl}/vocal-removal/${jobId}`);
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

describe("POST /api/vocal-removal charges the displayed 300 VB", () => {
  it("charges 300 once, the job lands done with both stems, and a duplicate upload is free", async () => {
    const res = await postVocalRemoval();
    expect(res.status).toBe(202);
    expect(res.json?.creditsCharged).toBe(300);
    expect(res.json?.creditsRemaining).toBe(100_000 - 300);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-vr-ok",
      cost: 300,
      action: "Vocal Removal",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^vocal-removal:user-vr-ok:/);
    expect(creditState.balance).toBe(100_000 - 300);

    const job = await waitForJob(res.json.jobId, "done");
    expect(typeof job.instrumentalUrl).toBe("string");
    expect(typeof job.acapellaUrl).toBe("string");
    expect(providerState.separateCalls).toBe(1);

    const dup = await postVocalRemoval();
    expect(dup.status).toBe(202);
    expect(dup.json?.replayed).toBe(true);
    expect(dup.json?.jobId).toBe(res.json.jobId);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.separateCalls).toBe(1);
  }, 90_000);

  it("insufficient balance → 402 from the pre-check, no charge, no job, no separation", async () => {
    creditState.balance = 100;
    const res = await postVocalRemoval();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.separateCalls).toBe(0);
  });

  it("a separation failure fails the job and refunds 300 in full; the retry charges fresh", async () => {
    providerState.fails = true;
    const res = await postVocalRemoval();
    expect(res.status).toBe(202);
    expect(creditState.deductions).toHaveLength(1);

    await waitForJob(res.json.jobId, "failed");
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-vr-ok", amount: 300 });
    expect(creditState.balance).toBe(100_000);

    providerState.fails = false;
    const retry = await postVocalRemoval();
    expect(retry.status).toBe(202);
    expect(retry.json?.replayed).toBeUndefined();
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.balance).toBe(100_000 - 300);
    await waitForJob(retry.json.jobId, "done");
  }, 90_000);
});
