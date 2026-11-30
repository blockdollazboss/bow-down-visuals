/**
 * Split-screen — DURABLE job storage (migration 0335 conversion,
 * auto-clipper step 7).
 *
 * Before this conversion the split-screen job Map was the only
 * record: a restart between the 202 and the render's settle lost
 * the job and orphaned its 200-Bucs charge (polls answered 404 for
 * a paid job). This suite fakes @workspace/db with an in-memory
 * generation_jobs table (plus the 0333 stored-results table) and
 * pins what the conversion buys, in the avatar-presenter-durable
 * shape:
 *
 *   - a job POSTed before a "restart" (the in-memory Map cleared;
 *     the table kept) still refunds exactly once when its render
 *     fails — the in-process path is unchanged;
 *   - RESTART + RESUME: a persisted non-terminal job rehydrates on
 *     the next poll and its render RESUMES from the persisted
 *     inputs; when the resumed render fails, the refund + void land
 *     exactly once;
 *   - RESTART + SETTLE: a persisted job whose inputs did not
 *     survive settles failed with the settle copy, refunded exactly
 *     once, charge key voided — and a later poll refunds nothing
 *     more (the claim itself is durable);
 *   - RESTART + TWIN: a twin POST after a restart collapses onto
 *     the persisted job (200 + replayed: true, same jobId, NO new
 *     charge) — the 0333 replay protection, now restart-proof;
 *   - TERMINAL jobs are answered from the table after a restart;
 *   - FAIL-OPEN: with storage throwing, the rail behaves exactly
 *     as it did pre-conversion.
 *
 * A "restart" in this file is __resetSplitScreenJobs() — the new
 * process's empty Map over the same table — exactly the boundary
 * the durable layer exists to cross. Jobs planted with
 * __putSplitScreenJob have NO live worker (their "previous
 * process" is gone), which is the only faithful way to simulate
 * that boundary for a queue-held worker.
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
  fetchMode: "fail" as "fail" | "ok",
}));

/* Recover EVERY bound value from a drizzle condition (Param nodes
   inside queryChunks) — the durable libs bind rail + id, rail +
   chargeKey, a created_at cutoff, or a stored-result key. Same
   walker as lib/__tests__/durable-job-store.test.ts. */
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
      if (key && state.chargedKeys.has(key)) return state.balance; // ledger replay suppression
      if (state.balance < cost) throw new OutOfCreditsError("out_of_credits");
      state.balance -= cost;
      if (key) state.chargedKeys.add(key);
      state.charges.push({ amount: cost, key });
      return state.balance;
    },
    refundCredits,
    voidChargeIdempotencyKey,
    /* Mirror of the real helper's contract against this fake:
       refund via refundCredits, void only on a landed refund,
       exactly one retry. */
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

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `media/${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example/${ref}`,
}));

/* W9 join interaction (cert): W9-D01 routed the clip download through
   fetchPublicUrl (SSRF guard — resolves DNS first). This suite's clip
   host is the fake `media.example`, which can never resolve, so the
   guard refuses before the stubbed global fetch is ever reached and
   the job fails with the guard's refusal copy instead of the stubbed
   404's "Could not download" the refund/void pins assert on. Route
   the guard's fetch through the global fetch this suite stubs,
   exactly as auto-reframe.test.ts does — the guard itself stays live
   in production. */
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

/* The durable seam: @workspace/db is replaced with a row-aware fake
   over state.jobRows / state.resultRows. The libs' chains are
   insert (persist — conflict-do-nothing; sync — conflict-do-update),
   select by (rail, id) / (rail, chargeKey) / stored-result key, and
   delete+returning (the TTL sweep). The table objects stay real. */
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

import splitScreenRouter, {
  __resetSplitScreenJobs,
  __putSplitScreenJob,
  type SplitScreenJob,
} from "../generate/split-screen";
import { buildChargeIdempotencyKey } from "../../lib/credits";

const realFetch = globalThis.fetch;
let base = "";
let server: ReturnType<express.Express["listen"]>;

beforeAll(async () => {
  /* Clip downloads are stubbed: "fail" answers 404 (the render's
     download step throws before any ffmpeg runs); the harness's own
     calls use the captured real fetch. */
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("media.example")) {
      if (state.fetchMode === "fail") return new Response("nope", { status: 404 });
      return new Response(Buffer.from("fake-mp4"), { status: 200 });
    }
    return realFetch(input as string, init);
  });

  const app = express();
  app.use(express.json());
  app.use(splitScreenRouter);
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
  state.fetchMode = "fail";
  __resetSplitScreenJobs();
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
  const res = await realFetch(`${base}/split-screen/job/${jobId}`);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function waitForTerminal(jobId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { json } = await getJob(jobId);
    if (json && (json["state"] === "done" || json["state"] === "failed")) return json;
    if (Date.now() > deadline) throw new Error(`job ${jobId} never reached a terminal state`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/* Let fire-and-forget durable writes (persists/syncs) land in the fake. */
async function flushDurable(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
}

const CLIPS = [{ url: "https://media.example/a.mp4" }, { url: "https://media.example/b.mp4" }];
const APPLY_BODY = { clips: CLIPS, layout: "side-by-side" };

/* The exact intent object the route derives for APPLY_BODY (zod
   defaults applied, ledger title excluded) — the planted jobs'
   charge keys are built from it so a twin POST computes the same
   key the route does. */
function applyKey(): string {
  return buildChargeIdempotencyKey("split-screen", USER, null, {
    clips: CLIPS,
    layout: "side-by-side",
    audioMix: "first",
    levels: [],
    gap: 8,
    border: 0,
    borderColor: "#C9A84C",
    backgroundColor: "#000000",
    pipCorner: "bottom-right",
    pipSize: 0.28,
    attribution: false,
  });
}

function plantedJob(over: Partial<SplitScreenJob> = {}): SplitScreenJob {
  const job: SplitScreenJob = {
    id: "planted-job",
    userId: USER,
    creditsCharged: 200,
    chargeKey: applyKey(),
    chargeBody: { jobId: "planted-job", state: "queued", price: 200, creditsRemaining: 4800 },
    creditsRefunded: false,
    workerInput: {
      clips: CLIPS,
      layout: "side-by-side",
      audioMix: "first",
      levels: [],
      gap: 8,
      border: 0,
      borderColor: "#C9A84C",
      backgroundColor: "#000000",
      pipCorner: "bottom-right",
      pipSize: 0.28,
      attribution: false,
    },
    state: "queued",
    stage: "queued",
    progress: 0,
    createdAt: Date.now(),
    ...over,
  };
  /* The creation body answers with the job's own id (as the POST
     handler built it) unless a case overrode the body itself. */
  if (!over.chargeBody) job.chargeBody = { ...job.chargeBody, jobId: job.id };
  return job;
}

/* A planted job's charge already landed in its "previous process":
   the key stands in the ledger and the balance already moved. */
function plantCharged(job: SplitScreenJob): void {
  __putSplitScreenJob(job);
  state.chargedKeys.add(job.chargeKey!);
  state.balance -= 200;
}

describe("split-screen durable jobs (0335)", () => {
  it("persists the job row at creation; a failed render refunds + voids exactly once", async () => {
    const r = await post("/split-screen/apply", APPLY_BODY);
    expect(r.status).toBe(202);
    const jobId = String(r.json?.["jobId"]);
    expect(state.charges).toEqual([{ amount: 200, key: applyKey() }]);
    await flushDurable();
    const row = state.jobRows.get(`split-screen␟${jobId}`);
    expect(row).toBeDefined();
    expect(row?.["creditsCharged"]).toBe(200);
    expect(row?.["chargeKey"]).toBe(applyKey());

    /* fetchMode "fail": the detached render dies on the download. */
    const job = await waitForTerminal(jobId);
    expect(job["state"]).toBe("failed");
    expect(String(job["error"])).toContain("Could not download");
    expect(state.refunds).toEqual([{ amount: 200, action: "Split-Screen Grid — Refund" }]);
    expect(state.voids).toEqual([applyKey()]);
    expect(state.balance).toBe(5000); // net zero
    await flushDurable();
    expect(state.jobRows.get(`split-screen␟${jobId}`)?.["status"]).toBe("failed");
    expect(state.jobRows.get(`split-screen␟${jobId}`)?.["creditsRefunded"]).toBe(true);
  });

  it("RESTART + RESUME: a persisted in-flight job resumes its render and refunds exactly once when it fails", async () => {
    const job = plantedJob({ id: "resume-job" });
    plantCharged(job);
    await flushDurable();
    expect(state.jobRows.get("split-screen␟resume-job")?.["status"]).toBe("queued");

    __resetSplitScreenJobs(); // RESTART — the worker is gone; only the row remains

    /* The next poll rehydrates the job and resumes the render from
       the persisted inputs; the download fails (fetchMode "fail"),
       so the resumed worker settles it — one refund, one void. */
    const settled = await waitForTerminal("resume-job");
    expect(settled["state"]).toBe("failed");
    expect(String(settled["error"])).toContain("Could not download");
    expect(state.refunds).toEqual([{ amount: 200, action: "Split-Screen Grid — Refund" }]);
    expect(state.voids).toEqual([applyKey()]);
    expect(state.balance).toBe(5000);
    await flushDurable();
    const row = state.jobRows.get("split-screen␟resume-job");
    expect(row?.["status"]).toBe("failed");
    expect(row?.["creditsRefunded"]).toBe(true);

    /* A later poll answers from the settled record — nothing moves again. */
    const again = await getJob("resume-job");
    expect(again.json?.["state"]).toBe("failed");
    expect(state.refunds).toHaveLength(1);
    expect(state.voids).toHaveLength(1);
  });

  it("RESTART + SETTLE: a job whose inputs did not survive settles failed, refunded exactly once", async () => {
    const job = plantedJob({ id: "settle-job", workerInput: undefined });
    plantCharged(job);
    await flushDurable();

    __resetSplitScreenJobs(); // RESTART

    const settled = await waitForTerminal("settle-job");
    expect(settled["state"]).toBe("failed");
    expect(settled["error"]).toBe(
      "Split-screen render was interrupted by a server restart — your Visual Bucs were refunded.",
    );
    expect(state.refunds).toEqual([{ amount: 200, action: "Split-Screen Grid — Refund" }]);
    expect(state.voids).toEqual([applyKey()]);
    expect(state.balance).toBe(5000);
    await flushDurable();
    const row = state.jobRows.get("split-screen␟settle-job");
    expect(row?.["status"]).toBe("failed");
    expect(row?.["creditsRefunded"]).toBe(true); // the claim itself is durable

    /* The persisted claim stops any later recovery from refunding again. */
    __resetSplitScreenJobs();
    const again = await getJob("settle-job");
    expect(again.json?.["state"]).toBe("failed");
    await flushDurable();
    expect(state.refunds).toHaveLength(1);
    expect(state.voids).toHaveLength(1);
  });

  it("RESTART + TWIN: the twin POST collapses onto the persisted job — same job, no new charge", async () => {
    const job = plantedJob({ id: "twin-job" });
    plantCharged(job);
    await flushDurable();

    __resetSplitScreenJobs(); // RESTART

    const twin = await post("/split-screen/apply", APPLY_BODY);
    expect(twin.status).toBe(200);
    expect(twin.json?.["replayed"]).toBe(true);
    expect(twin.json?.["jobId"]).toBe("twin-job");
    expect(state.charges).toEqual([]); // the twin never charged

    /* The rehydrated job's recovery resumed its render; it fails on
       the download stub and refunds the ORIGINAL charge once. */
    const settled = await waitForTerminal("twin-job");
    expect(settled["state"]).toBe("failed");
    expect(state.refunds).toEqual([{ amount: 200, action: "Split-Screen Grid — Refund" }]);
    expect(state.voids).toEqual([applyKey()]);
    expect(state.balance).toBe(5000); // original charge refunded — net zero
  });

  it("TERMINAL: a finished job is answered from the table after a restart", async () => {
    const job = plantedJob({
      id: "done-job",
      state: "done",
      stage: "done",
      progress: 100,
      result: {
        url: "https://cdn.example/media/split-screen/x.mp4",
        storageRef: "media/split-screen/x.mp4",
        durationSec: 12.5,
        layout: "side-by-side",
      },
    });
    plantCharged(job);
    await flushDurable();

    __resetSplitScreenJobs(); // RESTART

    const after = await getJob("done-job");
    expect(after.status).toBe(200);
    expect(after.json?.["state"]).toBe("done");
    expect((after.json?.["result"] as { url?: string })?.url).toBe(
      "https://cdn.example/media/split-screen/x.mp4",
    );
    /* A terminal job never resumes a worker and never refunds. */
    await flushDurable();
    expect(state.refunds).toEqual([]);
    expect(state.voids).toEqual([]);
  });

  it("FAIL-OPEN: storage fully down — the rail behaves exactly as it did pre-conversion", async () => {
    state.dbMode = "throw";
    const r = await post("/split-screen/apply", APPLY_BODY);
    expect(r.status).toBe(202);
    const jobId = String(r.json?.["jobId"]);
    expect(state.charges).toHaveLength(1);

    const job = await waitForTerminal(jobId);
    expect(job["state"]).toBe("failed");
    expect(state.refunds).toEqual([{ amount: 200, action: "Split-Screen Grid — Refund" }]);
    expect(state.voids).toEqual([applyKey()]);
    expect(state.balance).toBe(5000);
    expect(state.jobRows.size).toBe(0); // nothing persisted — and nothing broke
  });
});
