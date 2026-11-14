/**
 * Repurpose — DURABLE job storage (migration 0335 conversion,
 * auto-clipper step 7).
 *
 * The analyze pack's two background jobs (clip cutting + thumbnail
 * generation) lived only in an in-memory Map: a restart between
 * analyze and completion lost them, and polls answered 404 for
 * jobs the member had already paid for inside the 500-Bucs pack.
 * This suite fakes @workspace/db with an in-memory generation_jobs
 * table and pins what the conversion buys, in the
 * avatar-presenter-durable shape:
 *
 *   - RESTART + RESUME (thumbnails): a persisted non-terminal job
 *     rehydrates on the next poll and its worker RESUMES from the
 *     persisted prompts — the job completes;
 *   - RESTART + RESUME (clips): a persisted clips job resumes from
 *     its persisted storage ref; when the resumed worker fails, the
 *     job settles failed — and NO refund moves: these jobs carry no
 *     charge of their own (the pack charge settled synchronously in
 *     analyze, before the jobs were minted);
 *   - RESTART + SETTLE: a clips job whose source ref did not
 *     survive settles failed with the settle copy, still no refund;
 *   - TERMINAL jobs are answered from the table after a restart;
 *   - FAIL-OPEN: with storage throwing, a live job still answers
 *     from the Map exactly as it did pre-conversion.
 *
 * A "restart" in this file is __resetRepurposeJobs() — the new
 * process's empty Map over the same table — exactly the boundary
 * the durable layer exists to cross. Jobs planted with
 * __putRepurposeJob have NO live worker (their "previous process"
 * is gone), which is the only faithful way to simulate that
 * boundary.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-1";

const state = vi.hoisted(() => ({
  balance: 5000,
  charges: [] as { amount: number; key: string }[],
  refunds: [] as { amount: number; action: string }[],
  voids: [] as string[],
  chargedKeys: new Set<string>(),
  /* The generation_jobs table, keyed by `${rail}␟${id}`. */
  jobRows: new Map<string, Record<string, unknown>>(),
  /* The generation_stored_results table, keyed by idempotency key. */
  resultRows: new Map<string, Record<string, unknown>>(),
  dbMode: "ok" as "ok" | "throw",
  imageCalls: 0,
}));

/* Recover EVERY bound value from a drizzle condition (Param nodes
   inside queryChunks). Same walker as
   lib/__tests__/durable-job-store.test.ts. */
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
  async function refundCredits(_userId: string, amount: number, rec: { action: string }) {
    state.balance += amount;
    state.refunds.push({ amount, action: rec.action });
    return state.balance;
  }
  async function voidChargeIdempotencyKey(key: string) {
    state.voids.push(key);
    state.chargedKeys.delete(key);
    return true;
  }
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
    refundCredits,
    voidChargeIdempotencyKey,
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      rec: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await refundCredits(userId, amount, rec);
          if (opts?.idempotencyKey) await voidChargeIdempotencyKey(opts.idempotencyKey);
          return true;
        } catch { /* the real helper retries exactly once */ }
      }
      return false;
    },
  };
});

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => ({ choices: [{ message: { content: "{}" } }] }),
      },
    },
    images: {
      generate: async () => {
        state.imageCalls += 1;
        return { data: [{ b64_json: Buffer.from("fake-png").toString("base64") }] };
      },
    },
  }),
  getTextModel: () => "gpt-test",
}));

vi.mock("../../lib/r2-client", () => ({
  r2Upload: async (key: string) => `https://r2.example/${key}`,
  r2PublicUrl: (key: string) => `https://r2.example/${key}`,
}));

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `media/${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example/${ref}`,
  uploadFileStreamToSupabaseStorage: async (_bucket: string, name: string) => `clips/${name}`,
  SUPABASE_CLIPS_BUCKET: "clips",
}));

/* The durable seam — same row-aware fake as the split-screen
   durable suite (generation_jobs keyed by rail␟id, stored results
   keyed by idempotency key; the table objects stay real). */
vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const guard = () => {
    if (state.dbMode === "throw") throw new Error("storage is down");
  };
  const jobKeyOf = (v: Record<string, unknown>) => `${String(v["rail"])}␟${String(v["id"])}`;
  const fakeDb = {
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => ({
        onConflictDoNothing: async () => {
          guard();
          if (table === actual.generationJobsTable) {
            const k = jobKeyOf(v);
            if (!state.jobRows.has(k)) state.jobRows.set(k, { ...v });
          } else {
            const k = String(v["idempotencyKey"]);
            if (!state.resultRows.has(k)) state.resultRows.set(k, { ...v });
          }
          return [];
        },
        onConflictDoUpdate: async (cfg: { set: Record<string, unknown> }) => {
          guard();
          if (table === actual.generationJobsTable) {
            const k = jobKeyOf(v);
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
            if (table === actual.generationJobsTable) {
              for (const row of state.jobRows.values()) {
                const fields = [row["rail"], row["id"], row["chargeKey"]];
                if (params.every((p) => fields.includes(p))) return [row];
              }
              return [];
            }
            for (const row of state.resultRows.values()) {
              if (params.every((p) => p === row["idempotencyKey"])) return [row];
            }
            return [];
          },
        }),
      }),
    }),
    delete: (table: unknown) => ({
      where: (cond: unknown) => {
        let deleted: { id: string }[] = [];
        let ran = false;
        const run = () => {
          if (ran) return;
          ran = true;
          guard();
          const params = paramsFromCondition(cond);
          if (table === actual.generationJobsTable) {
            const rail = params.find((p) => typeof p === "string") as string | undefined;
            const cutoff = params.find((p) => p instanceof Date) as Date | undefined;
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
          } else {
            const keys = params.filter((p) => typeof p === "string") as string[];
            for (const [k, row] of state.resultRows) {
              if (keys.includes(String(row["idempotencyKey"]))) state.resultRows.delete(k);
            }
          }
        };
        const promise = Promise.resolve().then(() => run());
        return {
          returning: async () => {
            run();
            return deleted;
          },
          then: promise.then.bind(promise),
          catch: promise.catch.bind(promise),
        };
      },
    }),
  };
  return { ...actual, db: fakeDb };
});

import repurposeRouter, {
  __resetRepurposeJobs,
  __putRepurposeJob,
  type RepurposeJob,
} from "../generate/repurpose";

const realFetch = globalThis.fetch;
let base = "";
let server: ReturnType<express.Express["listen"]>;

beforeAll(async () => {
  /* The clip worker downloads its source through the (mocked)
     signed URL — answer 404 so the resumed worker fails fast and
     deterministically, before any ffmpeg runs. The harness's own
     calls use the captured real fetch. */
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("cdn.example")) return new Response("nope", { status: 404 });
    return realFetch(input as string, init);
  });

  const app = express();
  app.use(express.json());
  app.use(repurposeRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  state.balance = 5000;
  state.charges = [];
  state.refunds = [];
  state.voids = [];
  state.chargedKeys = new Set();
  state.jobRows = new Map();
  state.resultRows = new Map();
  state.dbMode = "ok";
  state.imageCalls = 0;
  __resetRepurposeJobs();
});

async function getJob(jobId: string) {
  const res = await realFetch(`${base}/repurpose/jobs/${jobId}`);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function waitForTerminal(jobId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { json } = await getJob(jobId);
    if (json && (json["status"] === "done" || json["status"] === "failed")) return json;
    if (Date.now() > deadline) throw new Error(`job ${jobId} never reached a terminal state`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/* Let fire-and-forget durable writes (persists/syncs) land in the fake. */
async function flushDurable(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
}

function thumbJob(over: Partial<RepurposeJob> = {}): RepurposeJob {
  return {
    id: "thumb-job",
    userId: USER,
    kind: "thumbnails",
    status: "queued",
    clips: [],
    thumbnails: [{ prompt: "a bold thumbnail", imageUrl: null, imageRef: null }],
    error: null,
    createdAt: Date.now(),
    ...over,
  };
}

function clipJob(over: Partial<RepurposeJob> = {}): RepurposeJob {
  return {
    id: "clip-job",
    userId: USER,
    kind: "clips",
    status: "queued",
    clips: [{ title: "Hook", startSec: 0, endSec: 30, outputUrl: null, outputRef: null }],
    thumbnails: [],
    error: null,
    createdAt: Date.now(),
    workerInput: { videoRef: "media/repurpose/source.mp4" },
    ...over,
  };
}

describe("repurpose durable jobs (0335)", () => {
  it("RESTART + RESUME (thumbnails): a persisted job rehydrates and its worker completes it", async () => {
    __putRepurposeJob(thumbJob());
    await flushDurable();
    const row = state.jobRows.get("repurpose␟thumb-job");
    expect(row).toBeDefined();
    expect(row?.["status"]).toBe("queued");
    expect(row?.["creditsCharged"]).toBe(0); // no per-job charge — included in the pack

    __resetRepurposeJobs(); // RESTART — the worker is gone; only the row remains

    /* The next poll rehydrates the job and resumes the thumbnail
       worker from the persisted prompts; it completes. */
    const done = await waitForTerminal("thumb-job");
    expect(done["status"]).toBe("done");
    const thumbs = done["thumbnails"] as Array<{ imageUrl: string | null }>;
    expect(thumbs[0]?.imageUrl).toBe(`https://r2.example/${USER}/repurpose/thumb-job-thumb-0.png`);
    expect(state.imageCalls).toBe(1);
    /* No money moves on a job settle for this rail — ever. */
    expect(state.refunds).toEqual([]);
    expect(state.voids).toEqual([]);
    expect(state.charges).toEqual([]);
    await flushDurable();
    expect(state.jobRows.get("repurpose␟thumb-job")?.["status"]).toBe("done");
  });

  it("RESTART + RESUME (clips): a persisted job resumes from its storage ref and fails honestly — no refund", async () => {
    __putRepurposeJob(clipJob());
    await flushDurable();
    expect(state.jobRows.get("repurpose␟clip-job")?.["status"]).toBe("queued");

    __resetRepurposeJobs(); // RESTART

    /* The resumed worker re-downloads from the persisted ref; the
       download 404s, so the job fails with the worker's own error —
       NOT the settle copy (proof the resume actually ran). */
    const failed = await waitForTerminal("clip-job");
    expect(failed["status"]).toBe("failed");
    expect(String(failed["error"])).toContain("Could not download source video");
    expect(state.refunds).toEqual([]);
    expect(state.voids).toEqual([]);
    await flushDurable();
    expect(state.jobRows.get("repurpose␟clip-job")?.["status"]).toBe("failed");
  });

  it("RESTART + SETTLE: a clips job whose source ref did not survive settles failed — no refund", async () => {
    __putRepurposeJob(clipJob({ id: "orphan-job", workerInput: undefined }));
    await flushDurable();

    __resetRepurposeJobs(); // RESTART

    const settled = await waitForTerminal("orphan-job");
    expect(settled["status"]).toBe("failed");
    expect(settled["error"]).toBe(
      "This job was interrupted by a server restart and couldn't be finished.",
    );
    expect(state.refunds).toEqual([]);
    expect(state.voids).toEqual([]);
    await flushDurable();
    expect(state.jobRows.get("repurpose␟orphan-job")?.["status"]).toBe("failed");

    /* A later poll answers from the settled record — nothing re-runs. */
    const again = await getJob("orphan-job");
    expect(again.json?.["status"]).toBe("failed");
    expect(state.imageCalls).toBe(0);
  });

  it("TERMINAL: a finished job is answered from the table after a restart", async () => {
    __putRepurposeJob(
      clipJob({
        id: "done-job",
        status: "done",
        clips: [
          {
            title: "Hook",
            startSec: 0,
            endSec: 30,
            outputUrl: "https://cdn.example/media/repurpose/clip-0.mp4",
            outputRef: "media/repurpose/clip-0.mp4",
          },
        ],
      }),
    );
    await flushDurable();

    __resetRepurposeJobs(); // RESTART

    const after = await getJob("done-job");
    expect(after.status).toBe(200);
    expect(after.json?.["status"]).toBe("done");
    const clips = after.json?.["clips"] as Array<{ outputUrl: string | null }>;
    expect(clips[0]?.outputUrl).toBe("https://cdn.example/media/repurpose/clip-0.mp4");
    /* A terminal job never resumes a worker. */
    await flushDurable();
    expect(state.refunds).toEqual([]);
  });

  it("FAIL-OPEN: storage fully down — a live job still answers from the Map", async () => {
    state.dbMode = "throw";
    __putRepurposeJob(thumbJob({ id: "live-job" }));
    await flushDurable();
    expect(state.jobRows.size).toBe(0); // nothing persisted — and nothing broke

    const res = await getJob("live-job");
    expect(res.status).toBe(200);
    expect(res.json?.["status"]).toBe("queued");
    expect(res.json?.["kind"]).toBe("thumbnails");
  });
});
