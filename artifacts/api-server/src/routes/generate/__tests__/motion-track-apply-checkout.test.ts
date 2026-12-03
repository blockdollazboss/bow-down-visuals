/**
 * POST /api/motion-track/apply — the checkout (S1000-R4-E08).
 *
 * The apply rail charges 350 Visual Bucs for a manual-anchor
 * burn-in, but no test ever posted it — only its sibling
 * /motion-track/track (350) is covered by ca4-job-rails. Pinned
 * here against the REAL router with the house money-test pattern:
 * a fake credits ledger with the real chargeCredits contract, the
 * real stored-results replay rail over a fake store, a stubbed
 * source download, and the REAL ffmpeg/ffprobe burn-in path
 * (blur mode over a generated 1-second clip):
 *   - success charges 350 exactly once and returns the video URL;
 *   - a retry of the same request is NOT charged twice (stored
 *     replay answers first, free, no re-render);
 *   - insufficient balance → 402 from the pre-check, no charge, no
 *     download;
 *   - a failed burn-in refunds the charge in full (guaranteed
 *     refund) and the retry charges fresh.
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
  userId: "user-apply-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  downloads: 0,
  uploads: 0,
  fails: false,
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

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async (_url: string) => {
    providerState.downloads++;
    if (providerState.fails || !providerState.videoBytes) {
      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    const bytes = providerState.videoBytes;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "video/mp4" }),
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    };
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

import motionTrackRouter from "../motion-track";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "apply-fixture-"));
  const videoPath = join(fixtureDir, "clip.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "color=c=navy:s=640x360:r=15:d=1",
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
  app.use(motionTrackRouter);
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
  providerState.downloads = 0;
  providerState.uploads = 0;
  providerState.fails = false;
  testState.userId = "user-apply-ok";
});

const APPLY_BODY = {
  videoUrl: "https://example.test/clip.mp4",
  points: [
    { t: 0, x: 0.5, y: 0.5, w: 0.3, h: 0.3 },
    { t: 1, x: 0.6, y: 0.5, w: 0.3, h: 0.3 },
  ],
  mode: "blur",
  blurStrength: 2,
  attribution: false,
};

async function postApply(body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/motion-track/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /api/motion-track/apply charges the displayed 350 VB", () => {
  it("charges 350 once and returns the burned-in video", async () => {
    const res = await postApply(APPLY_BODY);
    expect(res.status).toBe(200);
    expect(typeof res.json?.url).toBe("string");
    expect(res.json?.creditsRemaining).toBe(100_000 - 350);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-apply-ok",
      cost: 350,
      action: "Motion Track Burn-in",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^motion-track-apply:user-apply-ok:/);
    expect(creditState.balance).toBe(100_000 - 350);
    expect(providerState.uploads).toBe(1);
  }, 30_000);

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    const first = await postApply(APPLY_BODY);
    const second = await postApply(APPLY_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 350);
    expect(providerState.uploads).toBe(1);
  }, 30_000);

  it("insufficient balance → 402 from the pre-check, no charge, no download", async () => {
    creditState.balance = 100;
    const res = await postApply(APPLY_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.downloads).toBe(0);
  });

  it("a failed burn-in refunds the charge in full, and the retry charges fresh", async () => {
    providerState.fails = true;
    const res = await postApply(APPLY_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-apply-ok", amount: 350 });
    expect(creditState.balance).toBe(100_000);

    providerState.fails = false;
    const retry = await postApply(APPLY_BODY);
    expect(retry.status).toBe(200);
    expect(retry.json?.replayed).toBeUndefined();
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.balance).toBe(100_000 - 350);
  }, 30_000);
});
