/**
 * Mix/Master — DURABLE job storage (migration 0335, durable-jobs
 * pattern generalizing the avatar-presenter 0334 pattern; sibling
 * rail mirrored: mastering, same audio-upload shape).
 *
 * The mix-master job records lived only in the rail's in-process
 * Map: a restart between POST and poll lost the job — and with it
 * the refund path for a charge that already landed (800 VB master /
 * 1,500 VB mix). This suite fakes @workspace/db with an in-memory
 * generation_jobs table and pins what 0335 buys:
 *
 *   - the job row persists at creation (rail "mix-master");
 *   - a worker failure refunds exactly once, and the persisted row
 *     carries the claim (creditsRefunded: true) + failed status;
 *   - RESTART (vi.resetModules — a fresh module instance with an
 *     empty Map over the same tables): a terminal job is answered
 *     from the table, refunds stay at one;
 *   - RESTART + IN-FLIGHT: a persisted processing job whose upload
 *     did not survive SETTLES on first poll — failed, refunded
 *     exactly once, charge key voided; a second poll refunds
 *     nothing more;
 *   - a persisted claim (creditsRefunded: true) blocks the settle
 *     refund entirely;
 *   - FAIL-OPEN: with storage throwing, the rail behaves exactly
 *     as it did pre-0335.
 *
 * The worker's ffmpeg work is faked at the child_process seam:
 * every ffmpeg call fails instantly, so a real master job in this
 * suite fails fast at the loudness-measure step, which is the
 * failure path under test.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-1";
const MASTER_COST = 800;

const state = vi.hoisted(() => ({
  balance: 100_000,
  charges: [] as { amount: number; key: string }[],
  refunds: [] as { amount: number; action: string }[],
  voids: [] as string[],
  chargedKeys: new Set<string>(),
  /* generation_jobs rows, keyed `${rail}␟${id}`. */
  jobRows: new Map<string, Record<string, unknown>>(),
  dbMode: "ok" as "ok" | "throw",
}));

function paramsFromCondition(cond: unknown): unknown[] {
  const out: unknown[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (node === null || typeof node !== "object" || depth > 8) return;
    if ((node as { constructor?: { name?: string } }).constructor?.name === "Param") {
      out.push((node as { value?: unknown }).value);
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth + 1);
      return;
    }
    const chunks = (node as { queryChunks?: unknown }).queryChunks;
    if (Array.isArray(chunks)) walk(chunks, depth + 1);
  };
  walk(cond, 0);
  return out;
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: { userId?: string; userCredits?: number }, _res: unknown, next: () => void) => {
    req.userId = USER;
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
      if (key && state.chargedKeys.has(key)) return state.balance;
      if (state.balance < cost) throw new OutOfCreditsError("out_of_credits");
      state.balance -= cost;
      if (key) state.chargedKeys.add(key);
      state.charges.push({ amount: cost, key });
      return state.balance;
    },
    refundCredits: async (_userId: string, amount: number, rec: { action: string }) => {
      state.balance += amount;
      state.refunds.push({ amount, action: rec.action });
      return state.balance;
    },
    voidChargeIdempotencyKey: async (key: string) => {
      state.voids.push(key);
      state.chargedKeys.delete(key);
      return true;
    },
  };
});

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `storage-ref:${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://signed.example/${ref}`,
}));

vi.mock("../../lib/library-song", () => ({
  librarySongTitle: (name: string, kind: string) => `${name} (${kind})`,
  recordLibrarySong: async () => "lib-song-1",
}));

vi.mock("../../lib/admin", () => ({ isAdminRequest: () => false }));
vi.mock("../../lib/logger", () => ({ logger: { info() {}, error() {}, warn() {} } }));
vi.mock("../../lib/job-map-sweeper", () => ({ attachJobMapTtl: (_m: unknown) => {} }));

/* Every ffmpeg invocation fails instantly — the measure pass then
   finds no loudnorm JSON and the worker takes its failure path. */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    execFile: (_cmd: string, _args: unknown, _opts: unknown, cb?: unknown) => {
      const callback = typeof _opts === "function" ? _opts : cb;
      const err = Object.assign(new Error("ffmpeg unavailable in test"), { code: 1, stderr: "" });
      setTimeout(() => (callback as any)(err, "", ""), 0);
      return { kill() {}, on() {}, stdout: null, stderr: null };
    },
  };
});

/* Table-aware fake: generation_jobs keyed (rail, id). */
vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const guard = () => {
    if (state.dbMode === "throw") throw new Error("storage is down");
  };
  const isJobs = (t: unknown) => t === actual.generationJobsTable;
  const fakeDb = {
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => ({
        onConflictDoNothing: async () => {
          guard();
          if (isJobs(table)) {
            const k = `${String(v["rail"])}␟${String(v["id"])}`;
            if (!state.jobRows.has(k)) state.jobRows.set(k, { ...v });
          }
          return [];
        },
        onConflictDoUpdate: async (cfg: { set: Record<string, unknown> }) => {
          guard();
          if (isJobs(table)) {
            const k = `${String(v["rail"])}␟${String(v["id"])}`;
            const prev = state.jobRows.get(k) ?? {};
            state.jobRows.set(k, { ...prev, ...v, ...cfg.set });
          }
          return [];
        },
      }),
    }),
    select: () => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => ({
          limit: async () => {
            guard();
            const params = paramsFromCondition(cond).filter(
              (p) => typeof p === "string",
            ) as string[];
            if (isJobs(table)) {
              for (const row of state.jobRows.values()) {
                const fields = [row["rail"], row["id"], row["chargeKey"]];
                if (params.every((p) => fields.includes(p))) return [row];
              }
            }
            return [];
          },
        }),
      }),
    }),
    delete: (table: unknown) => ({
      where: (cond: unknown) => ({
        returning: async () => {
          guard();
          if (!isJobs(table)) return [];
          const params = paramsFromCondition(cond);
          const rail = params.find((p) => typeof p === "string") as string | undefined;
          const cutoff = params.find((p) => p instanceof Date) as Date | undefined;
          const deleted: { id: string }[] = [];
          if (rail && cutoff) {
            for (const [k, row] of state.jobRows) {
              const created = row["createdAt"];
              if (
                row["rail"] === rail &&
                created instanceof Date &&
                created.getTime() < cutoff.getTime()
              ) {
                state.jobRows.delete(k);
                deleted.push({ id: String(row["id"]) });
              }
            }
          }
          return deleted;
        },
      }),
    }),
  };
  return { ...actual, db: fakeDb };
});

const realFetch = globalThis.fetch;

/* Static import for the first boots: the module transform cost
   lands in vitest's import phase, not on a test's clock (the
   ca4-job-rails pattern). Restart boots below re-import dynamically
   after vi.resetModules. */
import mixMasterRouter from "../generate/mix-master";

interface RunningApp {
  base: string;
  close: () => Promise<void>;
}

async function bootWith(router: unknown): Promise<RunningApp> {
  const app = express();
  app.use(express.json());
  app.use(router as express.Router);
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

function bootApp(): Promise<RunningApp> {
  return bootWith(mixMasterRouter);
}

/* Boot a FRESH instance of the route module (post-resetModules =
   a restarted server: empty in-memory Map, same durable tables). */
async function bootFreshApp(): Promise<RunningApp> {
  const mod = await import("../generate/mix-master");
  return bootWith(mod.default);
}

async function postMaster(app: RunningApp) {
  const fd = new FormData();
  fd.append("audio", new Blob([new Uint8Array([9, 8, 7, 6, 5])]), "song.wav");
  fd.append("genre", "trap");
  fd.append("intensity", "balanced");
  fd.append("loudness", "streaming");
  const res = await realFetch(`${app.base}/mix-master/master`, { method: "POST", body: fd });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function getJob(app: RunningApp, jobId: string) {
  const res = await realFetch(`${app.base}/mix-master/job/${jobId}`);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
}

async function waitFor(cond: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const apps: RunningApp[] = [];

beforeEach(() => {
  state.balance = 100_000;
  state.charges = [];
  state.refunds = [];
  state.voids = [];
  state.chargedKeys = new Set();
  state.jobRows = new Map();
  state.dbMode = "ok";
});

afterAll(async () => {
  await Promise.all(apps.map((a) => a.close()));
});

function seededPayload(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "seeded-job-1",
    userId: USER,
    kind: "master",
    status: "processing",
    genre: "trap",
    intensity: "balanced",
    loudness: "streaming",
    sourceName: "song.wav",
    stemNames: [],
    stemTypes: [],
    inputLufs: null,
    inputTruePeak: null,
    inputLra: null,
    targetLufs: -14,
    targetTruePeak: -1,
    referenceLufs: null,
    outputLufs: null,
    outputTruePeak: null,
    wavUrl: null,
    mp3Url: null,
    error: null,
    creditsCharged: MASTER_COST,
    createdAt: Date.now(),
    sourceSongId: null,
    librarySongId: null,
    chargeKey: "seeded-charge-key",
    creditsRefunded: false,
    workerInput: { kind: "master", inputPath: "/nonexistent/mixmaster-gone.wav", referencePath: null },
    ...overrides,
  };
}

function seedRow(payload: Record<string, unknown>): void {
  state.jobRows.set(`mix-master␟${String(payload["id"])}`, {
    rail: "mix-master",
    id: payload["id"],
    userId: USER,
    status: payload["status"],
    creditsCharged: MASTER_COST,
    chargeKey: payload["chargeKey"],
    creditsRefunded: payload["creditsRefunded"],
    payload,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

describe("mix-master durable jobs (0335)", () => {
  it("persists the job row at creation; worker failure refunds exactly once and the row carries the claim", async () => {
    const app = await bootApp();
    apps.push(app);
    const r = await postMaster(app);
    expect(r.status).toBe(202);
    const jobId = String(r.json?.["jobId"]);
    expect(state.charges).toHaveLength(1);
    expect(state.charges[0]?.amount).toBe(MASTER_COST);

    await flush();
    const rowKey = `mix-master␟${jobId}`;
    expect(state.jobRows.get(rowKey)).toBeDefined();

    /* ffmpeg is faked to fail → the worker fails → exactly one refund. */
    await waitFor(() => state.refunds.length === 1, "worker refund");
    expect(state.refunds[0]).toEqual({ amount: MASTER_COST, action: "AI Master — Refund (job failed)" });
    expect(state.voids).toHaveLength(1);
    await flush();
    const row = state.jobRows.get(rowKey);
    expect(row?.["status"]).toBe("failed");
    expect(row?.["creditsRefunded"]).toBe(true);

    const poll = await getJob(app, jobId);
    expect(poll.json?.["status"]).toBe("failed");
    expect(state.refunds).toHaveLength(1);
  });

  it("RESTART: a terminal job is answered from the table; the refund stays at one", async () => {
    const app1 = await bootApp();
    apps.push(app1);
    const r = await postMaster(app1);
    const jobId = String(r.json?.["jobId"]);
    await waitFor(() => state.refunds.length === 1, "worker refund");
    await waitFor(
      () => state.jobRows.get(`mix-master␟${jobId}`)?.["status"] === "failed",
      "durable row to settle",
    );

    /* Restart: fresh module, empty Map, same tables. */
    vi.resetModules();
    const app2 = await bootFreshApp();
    apps.push(app2);
    const poll = await getJob(app2, jobId);
    expect(poll.status).toBe(200);
    expect(poll.json?.["status"]).toBe("failed");
    expect(poll.json?.["creditsCharged"]).toBe(MASTER_COST);
    await flush();
    expect(state.refunds).toHaveLength(1);
    expect(state.charges).toHaveLength(1);
  });

  it("RESTART + IN-FLIGHT: a job created before the restart whose inputs are gone settles honestly — failed + refunded exactly once", async () => {
    /* Seed the row the way a pre-restart process left it: charged,
       processing, never claimed, upload path that did not survive. */
    seedRow(seededPayload({}));
    state.chargedKeys.add("seeded-charge-key");

    vi.resetModules();
    const app = await bootFreshApp();
    apps.push(app);
    const poll = await getJob(app, "seeded-job-1");
    expect(poll.status).toBe(200);
    await waitFor(() => state.refunds.length === 1, "settle refund");
    expect(state.refunds[0]).toEqual({ amount: MASTER_COST, action: "AI Master — Refund (job failed)" });
    expect(state.voids).toEqual(["seeded-charge-key"]);

    const poll2 = await getJob(app, "seeded-job-1");
    expect(poll2.json?.["status"]).toBe("failed");
    expect(typeof poll2.json?.["error"]).toBe("string");
    expect(String(poll2.json?.["error"])).toContain("server restart");
    await flush();
    expect(state.refunds).toHaveLength(1);
  });

  it("a persisted refund claim blocks the settle refund entirely", async () => {
    seedRow(seededPayload({ id: "seeded-job-2", chargeKey: "seeded-key-2", creditsRefunded: true }));

    vi.resetModules();
    const app = await bootFreshApp();
    apps.push(app);
    const poll = await getJob(app, "seeded-job-2");
    expect(poll.status).toBe(200);
    await flush();
    expect(state.refunds).toEqual([]);
    expect(state.voids).toEqual([]);
    const poll2 = await getJob(app, "seeded-job-2");
    expect(poll2.json?.["status"]).toBe("failed");
  });

  it("FAIL-OPEN: storage down — the rail behaves exactly as pre-0335", async () => {
    state.dbMode = "throw";
    const app = await bootFreshApp();
    apps.push(app);
    const r = await postMaster(app);
    expect(r.status).toBe(202);
    const jobId = String(r.json?.["jobId"]);
    await waitFor(() => state.refunds.length === 1, "in-memory worker refund");
    const poll = await getJob(app, jobId);
    expect(poll.json?.["status"]).toBe("failed");
    expect(state.jobRows.size).toBe(0);
  });
});
