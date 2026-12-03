/**
 * R5-E08 (poller leg) — the lip-sync poller's terminal-failure refund
 * must void the preview charge's idempotency key.
 *
 * The defect (Stack 1000 Round 5 census, Family E): POST
 * /lip-sync/preview charges under a stable per-(user, scene-intent)
 * key (`lip-sync-preview` scope). When the job later failed
 * terminally, the poller refunded through refundFailedLipSyncCharge
 * with plain refundCredits and never voided the key — so a retry of
 * the same scene was suppressed as a replay, a fresh durable job was
 * enqueued, and the generation was delivered for net 0 VB.
 *
 * The fix: the preview handler stores its charge key on the job
 * (params.chargeIdempotencyKey — the avatar-presenter discipline of
 * carrying the charge key on the job), and the poller voids that key
 * once its failure refund lands. Run-all sub-jobs carry no key —
 * their charge keys embed the per-run runId, so a re-run charges
 * fresh by construction — and the poller leaves them exactly as
 * before (pinned below).
 *
 * Harness: REAL lip-sync job store + REAL poller refund sweep over
 * pg-mem (the lip-sync-refund-gate-harden shape), credits faked at
 * the module seam with the real contract (a second charge under a
 * landed key is suppressed and deducts nothing; voiding frees it).
 * The refund path is driven through __testHooks.retryFailedLipSyncRefunds,
 * the same claim gate every live failure path uses.
 *   1. preview job fails → sweep refunds AND voids the stored key →
 *      a retry charge under the same key DEDUCTS AGAIN;
 *   2. replay-safe: the same key charged twice with no intervening
 *      failure deducts once;
 *   3. a run-all-shaped job (no stored key) refunds through the same
 *      sweep with NO void — its key is left standing, untouched.
 */
import { randomUUID } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  balance: 0,
  deductions: [] as Array<{ userId: string; cost: number; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number }>,
  voided: [] as string[],
  chargedKeys: new Set<string>(),
}));

vi.mock("../logger", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}));

vi.mock("../credits", async (importOriginal) => {
  const actual = await importOriginal<any>();
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  return {
    ...actual,
    OutOfCreditsError,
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

import { chargeCredits } from "../credits";
import { __setLipSyncEventNotifier, __testHooks } from "../job-poller";
import {
  __setLipSyncJobsDb,
  claimQueuedJobs,
  createLipSyncJob,
  failLipSyncJob,
  getLipSyncJob,
} from "../lip-sync-jobs";
import { __setJobNotificationsDb } from "../job-notifications";
import { createTestDb } from "./test-db";

const COST = 300;
const PARAMS = {
  clipUrl: "https://x/clip.mp4",
  audioUrl: "https://x/audio.mp3",
  sceneStartSec: 0,
  sceneEndSec: 5,
  creditsCharged: COST,
};

beforeEach(() => {
  const built = createTestDb();
  __setLipSyncJobsDb(built.db);
  __setJobNotificationsDb(built.db);
  __setLipSyncEventNotifier(async () => {});
  h.balance = 1_000;
  h.deductions = [];
  h.refunds = [];
  h.voided = [];
  h.chargedKeys = new Set();
});

afterEach(() => {
  __setLipSyncJobsDb(null);
  __setJobNotificationsDb(null);
  __setLipSyncEventNotifier(null);
});

/** Charge exactly as POST /lip-sync/preview does, then queue the job
 *  carrying the charge key, exactly as the fixed handler writes it. */
async function chargedPreviewJob(userId: string, key: string) {
  await chargeCredits(userId, COST, { action: "Lip Sync" }, { idempotencyKey: key });
  await createLipSyncJob({
    userId,
    projectId: randomUUID(),
    sceneId: randomUUID(),
    params: { ...PARAMS, chargeIdempotencyKey: key },
  });
  const [job] = await claimQueuedJobs(1);
  return job!;
}

describe("R5-E08 (poller) — failure refund voids the preview charge key", () => {
  it("job failure → refund lands → key voided → retry charge DEDUCTS AGAIN", async () => {
    const userId = randomUUID();
    const key = `lip-sync-preview:${userId}:client:preview-key-0001`;
    const job = await chargedPreviewJob(userId, key);
    expect(h.balance).toBe(700);
    expect(h.deductions).toHaveLength(1);

    await failLipSyncJob(job.id, { message: "provider died", code: "provider_failed" });
    await __testHooks.retryFailedLipSyncRefunds();

    const after = (await getLipSyncJob(job.id))!;
    expect(after.chargeRefunded).toBe(true);
    expect(h.refunds).toEqual([{ userId, amount: COST }]);
    expect(h.balance).toBe(1_000); // refunded in full
    /* The refund voided the stored charge key. */
    expect(h.voided).toEqual([key]);
    expect(h.chargedKeys.has(key)).toBe(false);

    /* The retry of the same scene charges fresh — not suppressed,
       not free. */
    await chargeCredits(userId, COST, { action: "Lip Sync" }, { idempotencyKey: key });
    expect(h.deductions).toHaveLength(2);
    expect(h.balance).toBe(700);
  });

  it("replay-safe: the same key charged twice with no failure deducts once", async () => {
    const userId = randomUUID();
    const key = `lip-sync-preview:${userId}:client:preview-key-0002`;
    await chargeCredits(userId, COST, { action: "Lip Sync" }, { idempotencyKey: key });
    await chargeCredits(userId, COST, { action: "Lip Sync" }, { idempotencyKey: key });
    expect(h.deductions).toHaveLength(1);
    expect(h.balance).toBe(700);
    expect(h.voided).toHaveLength(0);
  });

  it("a run-all-shaped job (no stored key) refunds with NO void — poller leaves its key alone", async () => {
    const userId = randomUUID();
    const runKey = `lip-sync-run-all:${userId}:runhash`;
    await chargeCredits(userId, COST, { action: "Lip Sync — Run All" }, { idempotencyKey: runKey });
    await createLipSyncJob({ userId, params: { ...PARAMS } });
    const [job] = await claimQueuedJobs(1);
    await failLipSyncJob(job!.id, { message: "provider died", code: "provider_failed" });

    await __testHooks.retryFailedLipSyncRefunds();

    const after = (await getLipSyncJob(job!.id))!;
    expect(after.chargeRefunded).toBe(true);
    expect(h.refunds).toEqual([{ userId, amount: COST }]);
    expect(h.balance).toBe(1_000);
    /* No void: run-all keys embed the per-run runId, so a re-run
       charges fresh by construction — unchanged by this fix. */
    expect(h.voided).toEqual([]);
    expect(h.chargedKeys.has(runKey)).toBe(true);
  });
});
