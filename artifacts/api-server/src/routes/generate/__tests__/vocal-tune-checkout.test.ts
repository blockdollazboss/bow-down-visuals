/**
 * POST /api/vocal-tune — the checkout (S1000-R3-E36).
 *
 * Vocal tuning spends 200 Visual Bucs, but no test ever called this
 * checkout — only house-copy / SSRF source-text tests mentioned the
 * file. This is a Pattern B job rail: the POST charges 200 and
 * answers 202 with a deterministic job id; a server-owned runner
 * does the ffmpeg work and refunds in full when the job fails.
 * Pinned here against the REAL router with the house money-test
 * pattern: a fake credits ledger with the real chargeCredits
 * contract, a fake durable job store over the route's own job Map
 * (the real store is fail-open over the DB; this fake keeps the same
 * find/persist/sync/claimRefund shape in memory), stubbed
 * download/ffmpeg/storage seams and stubbed vocal-polish DSP helpers:
 *   - create charges 200 exactly once and the job completes;
 *   - a retry of the same create is NOT charged twice (the
 *     deterministic job is served back as a replay);
 *   - insufficient balance → 402, no charge, no job;
 *   - a charge that refuses mid-flight → 402, no charge, no job;
 *   - a failed job refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

process.env.OPENAI_API_KEY = "test-key";

const testState = vi.hoisted(() => ({
  userId: "user-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
  failsFetch: false,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  failMode: null as null | "out_of_credits",
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
    this.failMode = null;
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
    req.userCredits = testState.userCredits;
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
      if (creditState.failMode === "out_of_credits") throw new OutOfCreditsError();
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

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    providerState.calls++;
    if (providerState.failsFetch) throw new Error("download boom");
    return {
      ok: true,
      status: 200,
      headers: { get: (_k: string) => null },
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
    };
  },
}));

/* ffmpeg/ffprobe (promisified execFile — the mock has no custom
   promisify, so the generic promisify resolves with the callback's
   first success value: pass it the { stdout, stderr } object the real
   promisified execFile resolves with). */
vi.mock("child_process", () => ({
  execFile: (
    file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    providerState.calls++;
    if (providerState.fails) {
      cb(new Error("ffmpeg boom"));
      return;
    }
    writeFileSync(args[args.length - 1]!, Buffer.from("fake-render"));
    cb(null, { stdout: "", stderr: "" });
  },
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (name: string) => name,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example.test/${ref}`,
}));

vi.mock("../../../lib/durable-job-store", () => ({
  DurableJobStore: class {
    jobs: Map<string, any>;
    constructor(jobs: Map<string, any>, _hooks: unknown) {
      this.jobs = jobs;
    }
    async find(id: string) {
      return this.jobs.get(id) ?? null;
    }
    async persist(_job: unknown) {}
    async sync(_job: unknown) {}
    async claimRefund(job: any) {
      if (job.creditsRefunded) return false;
      job.creditsRefunded = true;
      return true;
    }
  },
}));

vi.mock("../../../lib/job-map-sweeper", () => ({
  attachJobMapTtl: (_jobs: Map<string, unknown>) => {},
}));

vi.mock("../../../lib/logger", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}));

vi.mock("../../../lib/job-error", () => ({
  memberJobError: (_err: unknown, fallback: string) => fallback,
}));

vi.mock("../vocal-polish", () => ({
  analyzeTuning: async () => ({ confident: false, medianCentsOffset: null }),
  computeTotalPitchShift: (_keyShift: number, _offset: unknown, _strength: number) => ({ total: 0, appliedCents: 0 }),
  buildRubberbandFilter: () => "anull",
  buildFallbackFilter: () => "anull",
  hasRubberbandFilter: async () => false,
  semitonesToRatio: (st: number) => Math.pow(2, st / 12),
}));

import vocalTuneRouter from "../vocal-tune";
import { __resetCa6ReplayCache } from "../ca6-replay-guard";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(vocalTuneRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  __resetCa6ReplayCache();
  creditState.reset();
  storedState.reset();
  providerState.calls = 0;
  providerState.fails = false;
  providerState.failsFetch = false;
  testState.userCredits = 100_000;
});

const BODY = { audioUrl: "https://example.test/vocal.mp3", style: "transparent" };

async function postTune(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/vocal-tune`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function waitForJob(jobId: string): Promise<any> {
  for (let i = 0; i < 50; i++) {
    const res = await fetch(`${baseUrl}/vocal-tune/${jobId}`);
    const json = await res.json().catch(() => null);
    if (json && (json.status === "done" || json.status === "failed")) return json;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("job did not settle in time");
}

describe("POST /vocal-tune charges the displayed 200 VB", () => {
  it("charges 200 once, answers 202, and the job completes", async () => {
    testState.userId = "user-tune-ok";
    const res = await postTune(BODY);
    expect(res.status).toBe(202);
    expect(res.json?.creditsCharged).toBe(200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({ userId: "user-tune-ok", cost: 200 });
    expect(creditState.deductions[0]!.action).toContain("Vocal Tuning");
    expect(creditState.deductions[0]!.key).toMatch(/^vocal-tune:user-tune-ok:/);
    const job = await waitForJob(res.json.jobId);
    expect(job.status).toBe("done");
    expect(job.outputUrl).toContain("https://cdn.example.test/vocal-tune/");
    expect(creditState.refunds).toHaveLength(0);
    expect(creditState.balance).toBe(100_000 - 200);
  });

  it("a retry of the same create is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-tune-retry";
    const first = await postTune(BODY);
    expect(first.status).toBe(202);
    await waitForJob(first.json.jobId);
    const second = await postTune(BODY);
    expect(second.status).toBe(202);
    expect(second.json?.replayed).toBe(true);
    expect(second.json?.jobId).toBe(first.json.jobId);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
  });

  it("insufficient balance → 402, no charge, no job", async () => {
    testState.userId = "user-tune-broke";
    testState.userCredits = 50;
    const res = await postTune(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no job", async () => {
    testState.userId = "user-tune-refused";
    creditState.failMode = "out_of_credits";
    const res = await postTune(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
  });

  it("a failed job refunds the charge in full", async () => {
    testState.userId = "user-tune-fail";
    providerState.fails = true;
    const res = await postTune(BODY);
    expect(res.status).toBe(202);
    expect(creditState.deductions).toHaveLength(1);
    const job = await waitForJob(res.json.jobId);
    expect(job.status).toBe("failed");
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-tune-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });
});
