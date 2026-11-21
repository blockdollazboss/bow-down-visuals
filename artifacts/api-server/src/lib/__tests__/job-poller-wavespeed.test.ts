/**
 * $0 verification suite for the LatentSync (WaveSpeed) route through the
 * background poller — the default lip-sync route since the owner's
 * 2026-10-24 verdict.
 *
 * Pins:
 *  - a latentsync job submits through WaveSpeed exactly once and lands in
 *    polling with provider/model/input-dimension metadata recorded;
 *  - an out-of-funds provider fails the job CLOSED (provider_balance) —
 *    no deferral loop, no resubmit, exactly one notification;
 *  - a no-response submit fails as submit_outcome_unknown and is NEVER
 *    resubmitted (a blind retry could bill the generation twice);
 *  - an answered 429/5xx defers on the shared backoff, attempts intact;
 *  - completion records resolution metadata (probe-unknown stays null —
 *    stated, not hidden) and mirrors the output like every other route;
 *  - the tick claims a QUEUED job stored with the removed route and
 *    runs it on the live route (stack1400: it was never submitted to
 *    the closed account, so it is never stranded on a dead route).
 */
import { randomUUID } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __testHooks, runPollerTick } from "../job-poller";
import {
  __setLipSyncJobsDb,
  claimQueuedJobs,
  createLipSyncJob,
  deferSubmitJob,
  getLipSyncJob,
  markJobSubmitted,
  mergeLipSyncJobResultMeta,
  recordJobPoll,
  type LipSyncJob,
} from "../lip-sync-jobs";
import { __setJobNotificationsDb, listPendingNotifications } from "../job-notifications";
import { claimWhenDue, createTestDb } from "./test-db";

const { mockWsSubmit, mockWsStatus } = vi.hoisted(() => ({
  mockWsSubmit: vi.fn(),
  mockWsStatus: vi.fn(),
}));

vi.mock("../wavespeed", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../wavespeed")>();
  return {
    ...mod,
    waveSpeedSubmit: (...args: unknown[]) => mockWsSubmit(...args),
    waveSpeedStatus: (...args: unknown[]) => mockWsStatus(...args),
  };
});

vi.mock("../mirrorMedia", () => ({
  mirrorExternalMediaUrl: async () => "https://cdn.example/stored.mp4",
}));

// The real WaveSpeedError class, re-exported through the mocked module.
import { WaveSpeedError } from "../wavespeed";

const PARAMS = {
  clipUrl: "https://x/clip.mp4",
  audioUrl: "https://x/audio.mp3",
  sceneStartSec: 0,
  sceneEndSec: 5,
  provider: "latentsync",
};

const ENV_KEYS = ["WAVESPEED_API_KEY", "LIP_SYNC_PROVIDER"] as const;
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  const { db } = createTestDb();
  __setLipSyncJobsDb(db);
  __setJobNotificationsDb(db);
  mockWsSubmit.mockReset();
  mockWsStatus.mockReset();
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  __testHooks.__setPrepareSubmitMedia(async () => ({
    segmentUrl: "https://x/seg.mp3",
    providerClipUrl: "https://x/clip.mp4",
    durationSec: 5,
    inputWidth: 672,
    inputHeight: 1344,
  }));
});

afterEach(() => {
  __setLipSyncJobsDb(null);
  __setJobNotificationsDb(null);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

async function claimedJob(params: Record<string, unknown> = PARAMS): Promise<LipSyncJob> {
  await createLipSyncJob({ userId: randomUUID(), params: params as LipSyncJob["params"] });
  const [job] = await claimQueuedJobs(1);
  return job;
}

describe("runSubmitWorker — WaveSpeed route", () => {
  it("submits once and lands in polling with input metadata recorded", async () => {
    mockWsSubmit.mockResolvedValue("pred-123");
    const job = await claimedJob();

    await __testHooks.runSubmitWorker(job, "ws-key");

    const polling = (await getLipSyncJob(job.id))!;
    expect(polling.state).toBe("polling");
    expect(polling.providerJobId).toBe("pred-123");
    expect(mockWsSubmit).toHaveBeenCalledTimes(1);
    expect(mockWsSubmit).toHaveBeenCalledWith("https://x/clip.mp4", "https://x/seg.mp3", "ws-key");
    expect(polling.resultMeta).toMatchObject({
      provider: "latentsync",
      model: "bytedance/latentsync",
      inputWidth: 672,
      inputHeight: 1344,
    });
    expect(await listPendingNotifications()).toHaveLength(0);
  });

  it("balance failure fails closed: provider_balance, no deferral, one notification", async () => {
    mockWsSubmit.mockRejectedValue(
      new WaveSpeedError("WaveSpeed submit failed: HTTP 402 — Insufficient balance", 402),
    );
    const job = await claimedJob();

    await __testHooks.runSubmitWorker(job, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_balance");
    expect(failed.submitDeferrals).toBe(0);
    expect(mockWsSubmit).toHaveBeenCalledTimes(1);
    const pending = await listPendingNotifications();
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe("failed");
  });

  it("a no-response submit is NEVER resubmitted: submit_outcome_unknown, exactly one attempt", async () => {
    mockWsSubmit.mockRejectedValue(
      new WaveSpeedError("WaveSpeed submit outcome unknown (no response): fetch failed", null),
    );
    const job = await claimedJob();

    await __testHooks.runSubmitWorker(job, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("submit_outcome_unknown");
    expect(mockWsSubmit).toHaveBeenCalledTimes(1);
    expect(await listPendingNotifications()).toHaveLength(1);
  });

  it("an answered 503 defers with backoff: queued, no attempts burned, no failure ping", async () => {
    mockWsSubmit.mockRejectedValue(
      new WaveSpeedError("WaveSpeed submit failed: HTTP 503 — service unavailable", 503),
    );
    const job = await claimedJob();

    await __testHooks.runSubmitWorker(job, "ws-key");

    const parked = (await getLipSyncJob(job.id))!;
    expect(parked.state).toBe("queued");
    expect(parked.submitDeferrals).toBe(1);
    expect(parked.attempts).toBe(0);
    expect(parked.nextAttemptAt).not.toBeNull();
    expect(await listPendingNotifications()).toHaveLength(0);
  });

  it("a 422 fails fast as provider_rejected with one notification", async () => {
    mockWsSubmit.mockRejectedValue(
      new WaveSpeedError("WaveSpeed submit failed: HTTP 422 — invalid input", 422),
    );
    const job = await claimedJob();

    await __testHooks.runSubmitWorker(job, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_rejected");
    expect(mockWsSubmit).toHaveBeenCalledTimes(1);
    expect(await listPendingNotifications()).toHaveLength(1);
  });

  it("A5-05: a permanent submit rejection stores house copy only — the raw provider text never reaches the job record or the notification", async () => {
    mockWsSubmit.mockRejectedValue(
      new WaveSpeedError(
        "WaveSpeed submit failed: HTTP 422 — bytedance/latentsync rejected field 'video': RAW_PROVIDER_DETAIL",
        422,
      ),
    );
    const job = await claimedJob();

    await __testHooks.runSubmitWorker(job, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_rejected");
    expect(failed.error?.message).toBe(
      "The lip-sync provider rejected this job, so it was not submitted. Please check your clip and audio, then try again.",
    );
    expect(failed.error?.message).not.toContain("RAW_PROVIDER_DETAIL");
    expect(failed.error?.message).not.toContain("WaveSpeed");
    expect(failed.error?.message).not.toContain("422");
    const pending = await listPendingNotifications();
    expect(pending).toHaveLength(1);
    expect(pending[0].message).not.toContain("RAW_PROVIDER_DETAIL");
    expect(pending[0].message).not.toContain("WaveSpeed");
  });
});

describe("pollOneJob — WaveSpeed route", () => {
  async function pollingJob(): Promise<LipSyncJob> {
    const job = await claimedJob();
    await markJobSubmitted(job.id, "pred-9", 1000);
    await mergeLipSyncJobResultMeta(job.id, {
      provider: "latentsync",
      model: "bytedance/latentsync",
      inputWidth: 672,
      inputHeight: 1344,
    });
    return (await getLipSyncJob(job.id))!;
  }

  it("completion mirrors the output and records resolution metadata (unknown probe stays null)", async () => {
    // 127.0.0.1:9 refuses instantly, so the dimension probe answers
    // "unknown" fast instead of hanging the suite on a real network.
    mockWsStatus.mockResolvedValue({ status: "completed", outputUrl: "https://127.0.0.1:9/out.mp4" });
    const job = await pollingJob();

    await __testHooks.pollOneJob(job, "ws-key");

    const done = (await getLipSyncJob(job.id))!;
    expect(done.state).toBe("done");
    expect(done.resultUrl).toBe("https://cdn.example/stored.mp4");
    expect(done.resultMeta).toMatchObject({
      provider: "latentsync",
      inputWidth: 672,
      inputHeight: 1344,
      outputWidth: null,
      resolutionReduced: null, // unknown is recorded as unknown, never hidden
    });
    const pending = await listPendingNotifications();
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe("completed");
  });

  it("a provider-reported failure is terminal with the generic Lip Sync name on it (no provider brand in member copy)", async () => {
    mockWsStatus.mockResolvedValue({ status: "failed", error: "model exploded" });
    const job = await pollingJob();

    await __testHooks.pollOneJob(job, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_failed");
    expect(failed.error?.message).toContain("Lip Sync reported the generation failed");
    expect(mockWsStatus).toHaveBeenCalledTimes(1); // no silent re-polls of a terminal state
  });

  it("A5-05: a provider-reported failure stores house copy only — the raw provider error never reaches the job record or the notification", async () => {
    mockWsStatus.mockResolvedValue({ status: "failed", error: "RAW_PROVIDER_DETAIL: latentsync CUDA OOM" });
    const job = await pollingJob();

    await __testHooks.pollOneJob(job, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_failed");
    expect(failed.error?.message).toBe("Lip Sync reported the generation failed. Please try again.");
    expect(failed.error?.message).not.toContain("RAW_PROVIDER_DETAIL");
    expect(failed.error?.message).not.toContain("CUDA");
    const pending = await listPendingNotifications();
    expect(pending).toHaveLength(1);
    expect(pending[0].message).not.toContain("RAW_PROVIDER_DETAIL");
  });

  it("A5-05: poll transport exhaustion stores house copy only — no 'Last error' raw tail on the job record or the notification", async () => {
    const job = await pollingJob();
    // Burn 4 of the 5 allowed consecutive poll errors first.
    for (let i = 0; i < 4; i++) {
      await recordJobPoll(job.id, { ok: false, error: "earlier transport failure", nextPollInMs: 0 });
    }
    const current = (await getLipSyncJob(job.id))!;
    expect(current.consecutivePollErrors).toBe(4);
    mockWsStatus.mockRejectedValue(
      new WaveSpeedError("WaveSpeed status check failed (no response): RAW_PROVIDER_DETAIL socket hang up", null),
    );

    await __testHooks.pollOneJob(current, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_unreachable");
    expect(failed.error?.message).toBe(
      "The lip-sync provider could not be reached after 5 attempts. Please try again later.",
    );
    expect(failed.error?.message).not.toContain("RAW_PROVIDER_DETAIL");
    expect(failed.error?.message).not.toContain("Last error");
    const pending = await listPendingNotifications();
    expect(pending).toHaveLength(1);
    expect(pending[0].message).not.toContain("RAW_PROVIDER_DETAIL");
  });

  it("A5-05: an interim poll transport failure stores house copy on the still-polling job, not the raw error", async () => {
    mockWsStatus.mockRejectedValue(
      new WaveSpeedError("WaveSpeed status check failed (no response): RAW_PROVIDER_DETAIL socket hang up", null),
    );
    const job = await pollingJob();

    await __testHooks.pollOneJob(job, "ws-key");

    const still = (await getLipSyncJob(job.id))!;
    expect(still.state).toBe("polling");
    expect(still.consecutivePollErrors).toBe(1);
    expect(still.error?.code).toBe("provider_poll_error");
    expect(still.error?.message).toBe("The lip-sync provider could not be reached — checking again shortly.");
    expect(still.error?.message).not.toContain("RAW_PROVIDER_DETAIL");
  });

  it("a balance error while polling fails closed instead of burning the poll budget", async () => {
    mockWsStatus.mockRejectedValue(
      new WaveSpeedError("WaveSpeed status check failed: HTTP 402 — Insufficient balance", 402),
    );
    const job = await pollingJob();

    await __testHooks.pollOneJob(job, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_balance");
  });
});

describe("submit phase — claiming after the sync-3 strip", () => {
  it(
    "the tick submits the latentsync job, and a QUEUED job stored with the removed route runs on the live route too",
    async () => {
      process.env["WAVESPEED_API_KEY"] = "ws-key";
      mockWsSubmit.mockResolvedValue("pred-tick");
      const wsJob = await createLipSyncJob({ userId: randomUUID(), params: PARAMS as LipSyncJob["params"] });
      const legacyJob = await createLipSyncJob({
        userId: randomUUID(),
        params: { ...PARAMS, provider: "sync" } as LipSyncJob["params"],
      });

      await runPollerTick();

      const wsAfter = (await getLipSyncJob(wsJob.id))!;
      expect(wsAfter.state).toBe("polling");
      expect(wsAfter.providerJobId).toBe("pred-tick");
      // The legacy job was QUEUED — never submitted to the closed
      // account — so the live route picks it up instead of stranding it.
      const legacyAfter = (await getLipSyncJob(legacyJob.id))!;
      expect(legacyAfter.state).toBe("polling");
      expect(legacyAfter.providerJobId).toBe("pred-tick");
      expect(legacyAfter.resultMeta).toMatchObject({ provider: "latentsync" });
    },
    60_000,
  );

  it("deferring a transient submit past the cap fails the job with provider_busy_timeout and one ping", async () => {
    mockWsSubmit.mockRejectedValue(
      new WaveSpeedError("WaveSpeed submit failed: HTTP 429 — busy", 429),
    );
    const job = await claimedJob(); // submitting, deferrals = 0
    // Burn 35 deferrals first; the worker's defer is the 36th → terminal.
    for (let i = 0; i < 35; i++) {
      const r = await deferSubmitJob(job.id, 0, 36);
      expect(r!.failed).toBe(false);
      await claimWhenDue(() => claimQueuedJobs(1).then((rows) => rows[0]));
    }
    const current = (await getLipSyncJob(job.id))!;
    await __testHooks.runSubmitWorker(current, "ws-key");

    const failed = (await getLipSyncJob(job.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error?.code).toBe("provider_busy_timeout");
    expect(await listPendingNotifications()).toHaveLength(1);
  });
});
