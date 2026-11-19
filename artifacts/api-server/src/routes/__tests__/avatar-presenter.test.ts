/**
 * Avatar presenter — Hedra wiring, money-path pins.
 *
 * The price is PER-MINUTE, owner-ruled Nov 13 2026 (replacing the
 * Oct 24 2026 flat 1,200 VB): 1,500 VB per estimated minute of
 * output, rounded up, 5-minute max — the estimate comes from the
 * script (150 words/minute) before any charge, and a script
 * estimating over 5 minutes is refused pre-charge. RESERVE-AT-SUBMIT
 * (stack1400 ruling #43 Part B): the computed price is charged in
 * full at submit, before any provider call, exactly once; refunded
 * in full exactly once on any failure. Provider + credits + storage
 * are faked at their module seams; the router runs over real HTTP.
 *
 *  - status reports the real 1,500 per-minute rate, pricePlaceholder: false
 *  - no provider key → 503 AVATAR_PROVIDER_NOT_CONFIGURED, no charge
 *  - balance < the script's price → 402 and the provider is NEVER
 *    called, no charge
 *  - a ~1-minute script charges 1,500; a ~2.5-minute script charges
 *    4,500 (rounded up to 3 minutes); a >5-minute script is refused
 *    400 with NOTHING charged and the provider never called
 *  - charge precedes the provider call (event order)
 *  - success → exactly one charge of the computed price under
 *    `avatar-presenter:<jobId>`, no refund
 *  - a replayed completion cannot double-charge or double-refund
 *  - provider failure → job failed, one charge + one full refund, net 0
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const state = vi.hoisted(() => ({
  balance: 5000,
  charges: [] as { amount: number; key: string }[],
  refunds: [] as { amount: number; action: string }[],
  events: [] as string[],
  chargedKeys: new Set<string>(),
  configured: true,
  submitCalls: 0,
  submitImpl: null as null | (() => Promise<{ providerJobId: string; status: string }>),
  statusImpl: null as null | (() => Promise<{ providerJobId: string; status: string; videoUrl?: string; error?: string }>),
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: { userId?: string; userCredits?: number }, _res: unknown, next: () => void) => {
    req.userId = "user-1";
    req.userCredits = state.balance;
    next();
  },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly code = "OUT_OF_CREDITS";
  }
  class LedgerWriteError extends Error {}
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
      typeof clientKey === "string" && clientKey.trim().length >= 8
        ? `${scope}:${userId}:client:${clientKey.trim()}`
        : `${scope}:${userId}:${JSON.stringify(intent)}`,
    chargeCredits: async (
      _userId: string,
      cost: number,
      _rec: unknown,
      opts?: { idempotencyKey?: string },
    ) => {
      const key = opts?.idempotencyKey ?? "";
      if (key && state.chargedKeys.has(key)) return state.balance; // idempotent replay
      if (state.balance < cost) throw new OutOfCreditsError("out_of_credits");
      state.balance -= cost;
      if (key) state.chargedKeys.add(key);
      state.charges.push({ amount: cost, key });
      state.events.push("charge");
      return state.balance;
    },
    refundCredits: async (_userId: string, amount: number, rec: { action: string }) => {
      state.balance += amount;
      state.refunds.push({ amount, action: rec.action });
      state.events.push("refund");
    },
    voidChargeIdempotencyKey: async (key: string) => {
      state.chargedKeys.delete(key);
      return true;
    },
  };
});

vi.mock("../../lib/avatar-client", () => {
  class AvatarNotConfiguredError extends Error {
    readonly code = "AVATAR_PROVIDER_NOT_CONFIGURED";
    constructor() {
      super("not configured");
      this.name = "AvatarNotConfiguredError";
    }
  }
  return {
    AvatarNotConfiguredError,
    // A-16: mirrors the real module's house-copy boundary guard.
    AVATAR_JOB_FAILED_MESSAGE: "Avatar generation failed — your Visual Bucs were refunded.",
    toHouseAvatarError: (raw: unknown, fallback: string = "Avatar generation failed — your Visual Bucs were refunded.") => {
      const msg = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : "";
      if (!msg.trim() || /hedra|heygen|elevenlabs|nano banana|openai|ideogram|runway|provider|api[ _-]?key/i.test(msg)) return fallback;
      return msg;
    },
    avatarProviderConfigured: () => state.configured,
    avatarProviderName: () => (state.configured ? "hedra" : null),
    AVATAR_PLACEHOLDER_CATALOG: [
      { id: "avatar-host-male", name: "Host — Male", style: "Confident studio host", providerAvatarId: null, imageUrl: null },
    ],
    submitAvatarVideo: async () => {
      state.submitCalls += 1;
      state.events.push("provider-submit");
      if (state.submitImpl) return state.submitImpl();
      return { providerJobId: "hedra-job-1", status: "processing" };
    },
    getAvatarVideoStatus: async (providerJobId: string) => {
      if (state.statusImpl) return state.statusImpl();
      return { providerJobId, status: "processing" };
    },
  };
});

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `r2://generated-clips/${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example/play?ref=${encodeURIComponent(ref)}`,
}));

import avatarPresenterRouter, {
  AVATAR_PRESENTER_CREDITS_PER_MINUTE,
  estimateAvatarPresenterMinutes,
  avatarPresenterCreditCost,
  processAvatarJob,
  __putAvatarJob,
  __resetAvatarJobs,
  type AvatarJob,
} from "../generate/avatar-presenter";

const realFetch = globalThis.fetch;
let base = "";
let server: ReturnType<express.Express["listen"]>;

beforeAll(async () => {
  process.env["AVATAR_POLL_INTERVAL_MS"] = "1";
  // The finished-video download inside the route uses global fetch: serve
  // fake bytes for the provider URL, delegate everything else (our own
  // test HTTP calls) to the real fetch.
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://provider.example/finished.mp4") {
      return new Response(Buffer.from("fake-mp4-bytes"), { status: 200 });
    }
    return realFetch(input as string, init);
  });

  const app = express();
  app.use(express.json());
  app.use(avatarPresenterRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  delete process.env["AVATAR_POLL_INTERVAL_MS"];
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  state.balance = 5000;
  state.charges = [];
  state.refunds = [];
  state.events = [];
  state.chargedKeys = new Set();
  state.configured = true;
  state.submitCalls = 0;
  state.submitImpl = null;
  state.statusImpl = null;
  /* CA-KEY: job ids are now intent-derived (deterministic), so the job
     store must be reset per test exactly like the charge state —
     a prior test's retained job would otherwise answer as a replay. */
  __resetAvatarJobs();
});

async function post(path: string, body?: unknown) {
  const res = await realFetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function getJob(jobId: string) {
  const res = await realFetch(`${base}/avatar-presenter/${jobId}`);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function waitForTerminal(jobId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const { json } = await getJob(jobId);
    if (json && (json["status"] === "done" || json["status"] === "failed")) return json;
    if (Date.now() > deadline) throw new Error(`job ${jobId} never reached a terminal state`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const validBody = {
  avatarId: "avatar-host-male",
  script: "Welcome back.",
  imageUrl: "https://img.example/char.png",
  audioUrl: "https://audio.example/voice.mp3",
};

describe("GET /avatar-presenter/status", () => {
  it("reports the ruled 1,500 VB per-minute rate as final (not a placeholder)", async () => {
    const res = await realFetch(`${base}/avatar-presenter/status`);
    const json = (await res.json()) as {
      configured: boolean;
      provider: string;
      creditCost: number;
      creditsPerMinute: number;
      maxMinutes: number;
      pricePlaceholder: boolean;
    };
    expect(json.configured).toBe(true);
    expect(json.provider).toBe("hedra");
    expect(json.creditCost).toBe(1500);
    expect(json.creditCost).toBe(AVATAR_PRESENTER_CREDITS_PER_MINUTE);
    expect(json.creditsPerMinute).toBe(1500);
    expect(json.maxMinutes).toBe(5);
    expect(json.pricePlaceholder).toBe(false);
  });
});

describe("POST /avatar-presenter — gates", () => {
  it("no provider key → honest 503, no submit, no charge", async () => {
    state.configured = false;
    const r = await post("/avatar-presenter", validBody);
    expect(r.status).toBe(503);
    expect(r.json?.["error"]).toBe("AVATAR_PROVIDER_NOT_CONFIGURED");
    expect(state.submitCalls).toBe(0);
    expect(state.charges).toEqual([]);
  });

  it("balance below the script's 1,500 price → 402 BEFORE the provider is called", async () => {
    state.balance = 1499;
    const r = await post("/avatar-presenter", validBody);
    expect(r.status).toBe(402);
    expect(r.json?.["error"]).toBe("OUT_OF_CREDITS");
    expect(r.json?.["creditsNeeded"]).toBe(1500);
    expect(state.submitCalls).toBe(0);
    expect(state.charges).toEqual([]);
  });

  it("exact balance of 1,500 is allowed through the gate", async () => {
    state.balance = 1500;
    state.statusImpl = async () => ({ providerJobId: "hedra-job-1", status: "failed", error: "provider said no" });
    const r = await post("/avatar-presenter", validBody);
    expect(r.status).toBe(202);
    expect(r.json?.["creditsCharged"]).toBe(1500); // reserved at submit
    const job = await waitForTerminal(String(r.json?.["jobId"]));
    expect(job["status"]).toBe("failed");
    // Reserved at submit, then refunded in full on failure — net zero.
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toEqual([{ amount: 1500, action: "AI Avatar Presenter — Refund" }]);
    expect(state.balance).toBe(1500);
  });
});

describe("POST /avatar-presenter — CA-KEY intent keying", () => {
  it("twin POSTs of the same ask collapse to ONE job, ONE charge, ONE provider submit", async () => {
    state.statusImpl = async () => ({
      providerJobId: "hedra-job-1",
      status: "done",
      videoUrl: "https://provider.example/finished.mp4",
    });
    const first = await post("/avatar-presenter", validBody);
    expect(first.status).toBe(202);
    expect(first.json?.["replayed"]).toBeUndefined();
    const jobId = String(first.json?.["jobId"]);

    const twin = await post("/avatar-presenter", validBody);
    expect(twin.status).toBe(202);
    expect(String(twin.json?.["jobId"])).toBe(jobId); // same job, not a new one
    expect(twin.json?.["replayed"]).toBe(true);
    expect(String(twin.json?.["replayNote"])).toMatch(/already being made/);

    const job = await waitForTerminal(jobId);
    expect(job["status"]).toBe("done");
    expect(state.charges).toHaveLength(1);
    expect(state.submitCalls).toBe(1);
    expect(state.balance).toBe(3500);
  });

  it("a DIFFERENT script is a different intent — it charges and submits as its own job", async () => {
    state.statusImpl = async () => ({
      providerJobId: "hedra-job-1",
      status: "done",
      videoUrl: "https://provider.example/finished.mp4",
    });
    const a = await post("/avatar-presenter", validBody);
    const b = await post("/avatar-presenter", { ...validBody, script: "A completely different script." });
    expect(String(b.json?.["jobId"])).not.toBe(String(a.json?.["jobId"]));
    expect(b.json?.["replayed"]).toBeUndefined();
    expect(state.charges).toHaveLength(2);
    expect(state.submitCalls).toBe(2);
  });
});

describe("POST /avatar-presenter — money path", () => {
  it("success charges exactly the script's 1,500 VB price once and surfaces the stored video", async () => {
    let polls = 0;
    state.statusImpl = async () => {
      polls += 1;
      if (polls < 2) return { providerJobId: "hedra-job-1", status: "processing" };
      return { providerJobId: "hedra-job-1", status: "done", videoUrl: "https://provider.example/finished.mp4" };
    };
    const r = await post("/avatar-presenter", validBody);
    expect(r.status).toBe(202);
    const jobId = String(r.json?.["jobId"]);
    const job = await waitForTerminal(jobId);
    expect(job["status"]).toBe("done");
    expect(job["creditsCharged"]).toBe(1500);
    expect(String(job["outputUrl"])).toContain("cdn.example/play");
    expect(state.charges).toEqual([{ amount: 1500, key: `avatar-presenter:${jobId}` }]);
    expect(state.refunds).toEqual([]); // success keeps the reserve
    expect(state.balance).toBe(3500);
    // The charge landed BEFORE the provider was ever called.
    expect(state.events.indexOf("charge")).toBeGreaterThanOrEqual(0);
    expect(state.events.indexOf("charge")).toBeLessThan(state.events.indexOf("provider-submit"));
  });

  it("a replayed completion cannot double-charge (same idempotency key)", async () => {
    state.statusImpl = async () => ({
      providerJobId: "hedra-job-1",
      status: "done",
      videoUrl: "https://provider.example/finished.mp4",
    });
    const r = await post("/avatar-presenter", validBody);
    const jobId = String(r.json?.["jobId"]);
    await waitForTerminal(jobId);
    expect(state.charges).toHaveLength(1);

    // Drive the worker a second time for the same job id (crash/retry replay).
    const replay: AvatarJob = {
      id: jobId,
      userId: "user-1",
      status: "queued",
      avatarId: "avatar-host-male",
      script: "Welcome back.",
      outputUrl: null,
      error: null,
      creditsCharged: 0,
      providerJobId: null,
      createdAt: Date.now(),
    };
    __putAvatarJob(replay);
    await processAvatarJob(replay, { imageUrl: validBody.imageUrl, audioUrl: validBody.audioUrl });
    expect(replay.status).toBe("done");
    expect(state.charges).toHaveLength(1); // still exactly one charge
    expect(state.balance).toBe(3500);
  });

  it("provider failure → job failed with house copy (provider text never stored), reserve refunded exactly once", async () => {
    state.statusImpl = async () => ({
      providerJobId: "hedra-job-1",
      status: "failed",
      error: "Hedra generation failed: bad audio",
    });
    const r = await post("/avatar-presenter", validBody);
    const job = await waitForTerminal(String(r.json?.["jobId"]));
    expect(job["status"]).toBe("failed");
    expect(String(job["error"])).toBe("Avatar generation failed — your Visual Bucs were refunded.");
    expect(String(job["error"])).not.toContain("bad audio");
    expect(String(job["error"])).not.toContain("Hedra");
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toEqual([{ amount: 1500, action: "AI Avatar Presenter — Refund" }]);
    expect(state.balance).toBe(5000); // net zero
  });

  it("submit throwing (e.g. missing character image) → job failed, reserve refunded exactly once", async () => {
    state.submitImpl = async () => {
      const err = new Error("Hedra Character-3 animates a character image — supply one to generate.");
      err.name = "AvatarInputError";
      throw err;
    };
    const r = await post("/avatar-presenter", { avatarId: "avatar-host-male", script: "Hi." });
    expect(r.status).toBe(202);
    const job = await waitForTerminal(String(r.json?.["jobId"]));
    expect(job["status"]).toBe("failed");
    expect(String(job["error"])).toContain("character image");
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toHaveLength(1);
    expect(state.balance).toBe(5000);
  });

  it("a replayed failure cannot double-refund", async () => {
    state.statusImpl = async () => ({
      providerJobId: "hedra-job-1",
      status: "failed",
      error: "provider said no",
    });
    const r = await post("/avatar-presenter", validBody);
    const jobId = String(r.json?.["jobId"]);
    await waitForTerminal(jobId);
    expect(state.refunds).toHaveLength(1);

    // Drive the worker a second time for the same (already-refunded) job.
    const replay: AvatarJob = {
      id: jobId,
      userId: "user-1",
      status: "processing",
      avatarId: "avatar-host-male",
      script: "Welcome back.",
      outputUrl: null,
      error: null,
      creditsCharged: 1500,
      providerJobId: null,
      createdAt: Date.now(),
      chargeKey: `avatar-presenter:${jobId}`,
      creditsRefunded: true,
    };
    __putAvatarJob(replay);
    await processAvatarJob(replay, { imageUrl: validBody.imageUrl, audioUrl: validBody.audioUrl });
    expect(replay.status).toBe("failed");
    expect(state.refunds).toHaveLength(1); // still exactly one refund
    expect(state.balance).toBe(5000);
  });

  it("provider done with NO video (no-output) → job failed, reserve refunded", async () => {
    state.statusImpl = async () => ({ providerJobId: "hedra-job-1", status: "done" });
    const r = await post("/avatar-presenter", validBody);
    const job = await waitForTerminal(String(r.json?.["jobId"]));
    expect(job["status"]).toBe("failed");
    expect(String(job["error"])).toMatch(/refunded/);
    expect(state.charges).toHaveLength(1);
    expect(state.refunds).toHaveLength(1);
    expect(state.balance).toBe(5000);
  });
});

/* ── Per-minute pricing (owner ruling Nov 13 2026) ─────────────────
   1,500 VB × estimated minutes (150 words/min, rounded up), from
   the script BEFORE any charge; over the 5-minute max the rail
   refuses pre-charge and nothing moves. */
const wordsScript = (n: number) => Array.from({ length: n }, () => "word").join(" ");

describe("per-minute pricing — the estimator", () => {
  it("estimates minutes from the script at 150 words/min, rounded up", () => {
    expect(estimateAvatarPresenterMinutes("Welcome back.")).toBe(1); // 2 words
    expect(estimateAvatarPresenterMinutes(wordsScript(150))).toBe(1);
    expect(estimateAvatarPresenterMinutes(wordsScript(151))).toBe(2);
    expect(estimateAvatarPresenterMinutes(wordsScript(375))).toBe(3); // ~2.5 min rounds up
    expect(estimateAvatarPresenterMinutes(wordsScript(750))).toBe(5); // exactly at the max
    expect(estimateAvatarPresenterMinutes(wordsScript(751))).toBe(6); // over the max
  });

  it("prices minutes × 1,500 VB; an empty (audio-driven) script prices at the floor", () => {
    expect(avatarPresenterCreditCost("Welcome back.")).toBe(1500);
    expect(avatarPresenterCreditCost(wordsScript(375))).toBe(4500);
    expect(avatarPresenterCreditCost("")).toBe(1500);
  });
});

describe("per-minute pricing — the rail", () => {
  it("a ~2.5-minute script charges 4,500 VB once (rounded up to 3 minutes)", async () => {
    state.balance = 10000;
    state.statusImpl = async () => ({
      providerJobId: "hedra-job-1",
      status: "done",
      videoUrl: "https://provider.example/finished.mp4",
    });
    const r = await post("/avatar-presenter", { avatarId: "avatar-host-male", script: wordsScript(375) });
    expect(r.status).toBe(202);
    expect(r.json?.["creditsCharged"]).toBe(4500);
    const jobId = String(r.json?.["jobId"]);
    const job = await waitForTerminal(jobId);
    expect(job["status"]).toBe("done");
    expect(state.charges).toEqual([{ amount: 4500, key: `avatar-presenter:${jobId}` }]);
    expect(state.balance).toBe(5500);
  });

  it("a >5-minute script is refused BEFORE any charge — nothing charged, provider never called", async () => {
    const r = await post("/avatar-presenter", { avatarId: "avatar-host-male", script: wordsScript(800) });
    expect(r.status).toBe(400);
    expect(r.json?.["error"]).toBe("SCRIPT_TOO_LONG");
    expect(String(r.json?.["message"])).toMatch(/Nothing was charged/);
    expect(state.charges).toEqual([]);
    expect(state.submitCalls).toBe(0);
    expect(state.balance).toBe(5000);
  });

  it("a failed 4,500 VB job refunds the full 4,500 exactly once", async () => {
    state.balance = 10000;
    state.statusImpl = async () => ({
      providerJobId: "hedra-job-1",
      status: "failed",
      error: "provider said no",
    });
    const r = await post("/avatar-presenter", { avatarId: "avatar-host-male", script: wordsScript(375) });
    expect(r.status).toBe(202);
    const job = await waitForTerminal(String(r.json?.["jobId"]));
    expect(job["status"]).toBe("failed");
    expect(state.charges).toEqual([{ amount: 4500, key: `avatar-presenter:${String(r.json?.["jobId"])}` }]);
    expect(state.refunds).toEqual([{ amount: 4500, action: "AI Avatar Presenter — Refund" }]);
    expect(state.balance).toBe(10000); // net zero
  });
});
