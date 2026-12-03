/**
 * R5-E08 (handler leg) — POST /api/lip-sync/preview: a charge's
 * idempotency key must not survive its own failure refund.
 *
 * The defect (Stack 1000 Round 5 census, Family E): the preview
 * charge lands under a stable per-(user, scene-intent) key; the
 * enqueue-failure path refunded with plain refundCredits and never
 * voided the key, so a retry of the same scene re-entered the
 * charge, was suppressed as a replay, and a fresh job was enqueued
 * and delivered for net 0 VB.
 *
 * The fix follows the in-tree void pattern (avatar-presenter /
 * mastering / theme-packs): the enqueue-failure refund voids the
 * key once the refund lands, AND the handler stores the key on the
 * job (params.chargeIdempotencyKey) so the poller's terminal-
 * failure refund can void it too (pinned in
 * lib/__tests__/lip-sync-poller-void-key.test.ts). Pinned here over
 * real HTTP against the real router, credits + job store faked at
 * their module seams (the credits fake models the real contract: a
 * second charge under a landed key is suppressed; voiding frees
 * the key):
 *   1. charge → enqueue failure → refund → retry CHARGES AGAIN and
 *      enqueues (and the enqueued job carries the charge key);
 *   2. replay-safe: a successful preview retried with no intervening
 *      failure charges ONCE;
 *   3. insufficient balance answers a clean 402 before any charge.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-lip-sync-preview-retry";

const h = vi.hoisted(() => ({
  balance: 0,
  userCredits: 0,
  deductions: [] as Array<{ userId: string; cost: number; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number }>,
  voided: [] as string[],
  chargedKeys: new Set<string>(),
  enqueueFails: false,
  createdJobs: [] as Array<{ userId: string; params: Record<string, unknown> }>,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = h.userCredits;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  freeExpensiveAiLimiter: (_req: any, _res: any, next: any) => next(),
  freeAiLimiter: (_req: any, _res: any, next: any) => next(),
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
  return {
    OutOfCreditsError,
    LedgerWriteError,
    CreditsDisabledError: class CreditsDisabledError extends Error {},
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const hash = createHash("sha256")
        .update(typeof intent === "string" ? intent : (JSON.stringify(intent) ?? ""))
        .digest("hex")
        .slice(0, 32);
      return `${scope}:${userId}:${hash}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      _record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      const key = opts?.idempotencyKey ?? null;
      if (key && h.chargedKeys.has(key)) return h.balance; // suppressed replay
      if (h.balance < cost) throw new OutOfCreditsError();
      h.balance -= cost;
      if (key) h.chargedKeys.add(key);
      h.deductions.push({ userId, cost, key });
      return h.balance;
    },
    refundCredits: async (userId: string, amount: number) => {
      h.balance += amount;
      h.refunds.push({ userId, amount });
    },
    voidChargeIdempotencyKey: async (key: string) => {
      h.voided.push(key);
      return h.chargedKeys.delete(key);
    },
  };
});

vi.mock("../../lib/lip-sync-core", () => ({
  PROVIDER_LIMIT_SEC: 60,
  buildResolutionMeta: () => ({}),
  detectUrlType: () => "video",
  getLipSyncProviderName: () => "latentsync",
  isLipSyncProviderConfigured: () => true,
  normalizeLipSyncProvider: (v: unknown) => v,
  probeUrl: async () => ({ ok: true }),
  probeVideoDimensions: async () => null,
  uploadAudioToSupabase: async () => "https://x/audio.mp3",
}));

vi.mock("../../lib/wavespeed", () => ({
  getLatentSyncModel: () => "test-model",
  getWaveSpeedApiKey: () => "test-key",
  normalizeWaveSpeedStatus: (v: unknown) => v,
  waveSpeedStatus: async () => ({ status: "completed" }),
}));

vi.mock("../../lib/lip-sync-jobs", () => ({
  createLipSyncJob: async (input: { userId: string; params: Record<string, unknown> }) => {
    if (h.enqueueFails) throw new Error("job store unavailable (test)");
    h.createdJobs.push(input);
    return { id: `job-${h.createdJobs.length}`, ...input };
  },
  getLipSyncJob: async () => undefined,
  completeLipSyncJob: async () => undefined,
  /* The real tier: ≤50s → 300, 50–60s → 600, over → 300. */
  lipSyncChargeForDurationSec: (durationSec: unknown) => {
    const d = typeof durationSec === "number" ? durationSec : Number(durationSec);
    if (!Number.isFinite(d)) return 300;
    if (d <= 50) return 300;
    if (d <= 60) return 600;
    return 300;
  },
  lipSyncChargeForJob: (job: { params?: { creditsCharged?: number | null } }) =>
    typeof job.params?.creditsCharged === "number" && job.params.creditsCharged > 0
      ? job.params.creditsCharged
      : 300,
}));

vi.mock("../../lib/job-poller", () => ({
  requestPollerTick: () => {},
}));

vi.mock("../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrlsDeep: async (v: unknown) => v,
  uploadMediaToSupabaseStorage: async () => "https://x/up.mp4",
  refreshSupabaseStorageUrl: async (v: string) => v,
}));

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => ({
    from: () => {
      throw new Error("preview tests must not reach supabase");
    },
  }),
}));

vi.mock("../../lib/payment-record", () => ({
  recordLipSyncHistory: async () => {},
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async (v: string) => v,
}));

vi.mock("../../lib/export-jobs", () => ({
  createExportJob: async () => ({ id: "export-1" }),
  getExportJob: async () => undefined,
  enqueueExport: async () => {},
}));

vi.mock("../generate/export-video", () => ({
  runExportJobInBackground: async () => {},
  EXPORT_CREDIT_COST: 0,
  predictExportWatermarked: () => false,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    db: { execute: async () => ({ rows: [] }) },
  };
});

import lipSyncRouter from "../lip-sync";

let server: ReturnType<typeof express.application.listen>;
let base = "";

const BODY = {
  clipUrl: "https://cdn.example.test/clip.mp4",
  audioUrl: "https://cdn.example.test/audio.mp3",
  sceneStartSec: 0,
  sceneEndSec: 5,
  projectId: "proj-1",
  sceneId: "scene-1",
  idempotencyKey: "preview-key-0001",
};
const EXPECTED_KEY = `lip-sync-preview:${USER}:client:preview-key-0001`;

async function postPreview(): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}/lip-sync/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(BODY),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", lipSyncRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.balance = 2_000;
  h.userCredits = 100_000;
  h.deductions = [];
  h.refunds = [];
  h.voided = [];
  h.chargedKeys = new Set();
  h.enqueueFails = false;
  h.createdJobs = [];
});

describe("R5-E08 (handler) — lip-sync preview retry after a refunded failure", () => {
  it("charge → enqueue failure → refund → retry CHARGES AGAIN and enqueues", async () => {
    h.enqueueFails = true;
    const first = await postPreview();
    expect(first.status).toBe(502);
    expect(h.deductions).toEqual([{ userId: USER, cost: 300, key: EXPECTED_KEY }]);
    expect(h.refunds).toEqual([{ userId: USER, amount: 300 }]);
    expect(h.balance).toBe(2_000);
    expect(h.voided).toEqual([EXPECTED_KEY]);
    expect(h.chargedKeys.has(EXPECTED_KEY)).toBe(false);
    expect(h.createdJobs).toHaveLength(0);

    h.enqueueFails = false;
    const retry = await postPreview();
    expect(retry.status).toBe(200);
    expect(retry.json?.status).toBe("queued");
    /* The retry was NOT suppressed: a second, real deduction. */
    expect(h.deductions).toHaveLength(2);
    expect(h.deductions[1]!.key).toBe(EXPECTED_KEY);
    expect(h.balance).toBe(1_700);
    /* And the enqueued job carries the charge key, so the poller's
       terminal-failure refund can void it too. */
    expect(h.createdJobs).toHaveLength(1);
    expect(h.createdJobs[0]!.params["chargeIdempotencyKey"]).toBe(EXPECTED_KEY);
    expect(h.createdJobs[0]!.params["creditsCharged"]).toBe(300);
  });

  it("replay-safe: a successful preview retried with no failure charges once", async () => {
    const first = await postPreview();
    const second = await postPreview();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(h.deductions).toHaveLength(1);
    expect(h.refunds).toHaveLength(0);
    expect(h.voided).toHaveLength(0);
    expect(h.balance).toBe(1_700);
  });

  it("insufficient balance answers a clean 402 before any charge", async () => {
    h.balance = 100;
    h.userCredits = 100;
    const res = await postPreview();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(h.deductions).toHaveLength(0);
    expect(h.createdJobs).toHaveLength(0);
    expect(h.balance).toBe(100);
  });
});
