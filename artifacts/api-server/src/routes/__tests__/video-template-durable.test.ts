/**
 * Video Template apply — DURABLE job storage (migration 0335,
 * durable-jobs pattern generalizing the avatar-presenter 0334
 * pattern to the remaining job-Map rails; sibling mirror:
 * freeze-mask-durable.test.ts).
 *
 * The template apply job records lived only in the rail's
 * in-process Map: a restart between POST and poll lost the job —
 * and with it the refund path for the 250 VB charge that already
 * landed (the CA-6 create body was replay-persisted, but the JOB
 * was not). This suite fakes @workspace/db with in-memory
 * generation_jobs + generation_stored_results tables and pins
 * what 0335 buys:
 *
 *   - the job row persists at creation (rail "video-template");
 *   - a completed job's row carries the done state, no refund;
 *   - RESTART (vi.resetModules — a fresh module instance with an
 *     empty Map over the same tables): a terminal job is answered
 *     from the table, refunds stay at zero;
 *   - RESTART + IN-FLIGHT + RESUMABLE: a persisted queued job
 *     whose workerInput (slot URLs) survived RESUMES its render
 *     through the serial queue and reaches done — no refund;
 *   - RESTART + IN-FLIGHT + UNRESUMABLE: a persisted queued job
 *     with no workerInput SETTLES on first poll — failed, refunded
 *     exactly once (250, "Video Template — Refund"), charge key
 *     voided; a second poll refunds nothing more;
 *   - a persisted claim (creditsRefunded: true) blocks the settle
 *     refund entirely;
 *   - FAIL-OPEN: with storage throwing, the rail behaves exactly
 *     as it did pre-0335.
 *
 * ffmpeg/ffprobe are faked at the child_process edge (the
 * video-template-apply.test.ts pattern); slot downloads go
 * through the global fetch, stubbed to serve bytes in-process.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

const USER = "user-1";
const TEMPLATE_COST = 250;

const state = vi.hoisted(() => ({
  balance: 5000,
  charges: [] as { amount: number; key: string }[],
  refunds: [] as { amount: number; action: string }[],
  voids: [] as string[],
  chargedKeys: new Set<string>(),
  /* generation_jobs rows, keyed `${rail}␟${id}`. */
  jobRows: new Map<string, Record<string, unknown>>(),
  /* generation_stored_results rows, keyed by idempotencyKey. */
  storedRows: new Map<string, Record<string, unknown>>(),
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
  const recordRefund = async (_userId: string, amount: number, rec: { action: string }) => {
    state.balance += amount;
    state.refunds.push({ amount, action: rec.action });
    return state.balance;
  };
  const recordVoid = async (key: string) => {
    state.voids.push(key);
    state.chargedKeys.delete(key);
    return true;
  };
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
    refundCredits: recordRefund,
    /* Charge-on-failure lane: the rail refunds worker failures
       through the guaranteed helper — mirror its contract against
       this fake (refund, void only on a landed refund, one retry). */
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      rec: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await recordRefund(userId, amount, rec);
          if (opts?.idempotencyKey) await recordVoid(opts.idempotencyKey);
          return true;
        } catch { /* the real helper retries exactly once */ }
      }
      return false;
    },
    voidChargeIdempotencyKey: recordVoid,
  };
});

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (name: string) => `supabase://generated-clips/${name}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example/${ref}`,
}));

vi.mock("../../lib/logger", () => ({
  logger: { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} },
}));

/* W9 join interaction (cert): W9-D01 routed the template media
   download through fetchPublicUrl (SSRF guard — resolves DNS first).
   This suite's slots live on the fake `media.example`, which can never
   resolve, so the guard throws before the stubbed global fetch is ever
   reached and the jobs fail instead of completing. Route the guard's
   fetch through the global fetch this suite stubs, exactly as
   auto-reframe.test.ts does — the guard itself stays live in
   production. */
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

vi.mock("child_process", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const run = (file: string, args: string[]): { stdout: string; stderr: string } => {
    if (file === "ffprobe") {
      return {
        stdout: JSON.stringify({
          format: { duration: "3.2" },
          streams: [{ codec_type: "video" }, { codec_type: "audio" }],
        }),
        stderr: "",
      };
    }
    if (file === "ffmpeg") {
      writeFileSync(args[args.length - 1]!, Buffer.from("fake-video"));
      return { stdout: "", stderr: "" };
    }
    throw new Error(`unexpected execFile: ${file}`);
  };
  const execFileMock = (file: string, args: string[], opts: unknown, cb?: unknown) => {
    const callback = (typeof opts === "function" ? opts : cb) as (
      err: Error | null,
      stdout: string,
      stderr: string,
    ) => void;
    try {
      const { stdout, stderr } = run(file, args);
      callback(null, stdout, stderr);
    } catch (err) {
      callback(err as Error, "", "");
    }
  };
  /* The route uses promisify(execFile): Node's execFile carries a
     custom promisify resolving { stdout, stderr } — the mock must
     carry the same symbol (video-template-apply.test.ts pattern). */
  (execFileMock as any)[Symbol.for("nodejs.util.promisify.custom")] = async (
    file: string,
    args: string[],
  ) => run(file, args);
  return { ...actual, execFile: execFileMock };
});

/* Table-aware fake: generation_jobs keyed (rail, id);
   generation_stored_results keyed by idempotencyKey. */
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
          } else {
            const k = String(v["idempotencyKey"]);
            if (!state.storedRows.has(k)) state.storedRows.set(k, { ...v });
          }
          return [];
        },
        onConflictDoUpdate: async (cfg: { set: Record<string, unknown> }) => {
          guard();
          if (isJobs(table)) {
            const k = `${String(v["rail"])}␟${String(v["id"])}`;
            const prev = state.jobRows.get(k) ?? {};
            state.jobRows.set(k, { ...prev, ...v, ...cfg.set });
          } else {
            const k = String(v["idempotencyKey"]);
            const prev = state.storedRows.get(k) ?? {};
            state.storedRows.set(k, { ...prev, ...v, ...cfg.set });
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
              return [];
            }
            for (const row of state.storedRows.values()) {
              if (params.every((p) => p === row["idempotencyKey"])) return [row];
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

interface RunningApp {
  base: string;
  close: () => Promise<void>;
}

/* Boot a FRESH instance of the route module (post-resetModules =
   a restarted server: empty in-memory Map, same durable tables). */
async function bootApp(): Promise<RunningApp> {
  const mod = await import("../generate/video-template");
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(mod.default);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

async function post(app: RunningApp, path: string, body: unknown) {
  const res = await realFetch(`${app.base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function getJob(app: RunningApp, jobId: string) {
  const res = await realFetch(`${app.base}/video-template/job/${jobId}`);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
}

async function waitFor(cond: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Poll until the job reaches a terminal state (the resumed /
    queued render settles asynchronously through the serial queue). */
async function settleJob(app: RunningApp, jobId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const { json } = await getJob(app, jobId);
    if (json && (json["state"] === "done" || json["state"] === "failed")) return json;
    if (Date.now() > deadline) throw new Error("template job did not settle in time");
    await new Promise((r) => setTimeout(r, 25));
  }
}

const apps: RunningApp[] = [];

beforeEach(() => {
  state.balance = 5000;
  state.charges = [];
  state.refunds = [];
  state.voids = [];
  state.chargedKeys = new Set();
  state.jobRows = new Map();
  state.storedRows = new Map();
  state.dbMode = "ok";
  /* Slot downloads succeed in-process; the suite's own HTTP calls
     (127.0.0.1) pass through to the real fetch. */
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1:")) return realFetch(input as string, init);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
    };
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await Promise.all(apps.map((a) => a.close()));
});

/* A distinct title per test = a distinct charge intent (CA-6 job
   ids are deterministic from the intent — identical bodies would
   correctly replay the earlier test's completed job). */
function applyBody(title: string) {
  return {
    template: "before-after-reveal",
    slots: [{ url: "https://media.example/before.mp4" }, { url: "https://media.example/after.mp4" }],
    overlays: ["BEFORE", "AFTER"],
    title,
  };
}

function seedRow(id: string, payload: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  state.jobRows.set(`video-template␟${id}`, {
    rail: "video-template",
    id,
    userId: USER,
    status: String(payload["state"] ?? "queued"),
    creditsCharged: TEMPLATE_COST,
    chargeKey: (payload["idempotencyKey"] as string | undefined) ?? null,
    creditsRefunded: Boolean(payload["creditsRefunded"]),
    payload,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  const key = payload["idempotencyKey"];
  if (typeof key === "string") state.chargedKeys.add(key);
}

/* Per-suite timeout above the 15s global: each RESTART test boots a
   fresh module instance (vi.resetModules), whose import cost on this
   box eats most of the default budget before the render even runs
   (the ca3-replay-jobs per-test-timeout precedent). */
describe("video-template durable jobs (0335)", { timeout: 90_000 }, () => {
  it("persists the job row at creation; completion mirrors done into the row, no refund", async () => {
    const app = await bootApp();
    apps.push(app);
    const r = await post(app, "/video-template/apply", applyBody("Durable create"));
    expect(r.status).toBe(202);
    const jobId = String(r.json?.["jobId"]);
    expect(state.charges).toHaveLength(1);
    expect(state.charges[0]?.amount).toBe(TEMPLATE_COST);

    const rowKey = `video-template␟${jobId}`;
    expect(state.jobRows.get(rowKey)).toBeDefined();
    expect(state.jobRows.get(rowKey)?.["creditsCharged"]).toBe(TEMPLATE_COST);

    const job = await settleJob(app, jobId);
    expect(job["state"]).toBe("done");
    expect((job["result"] as { url?: string } | null)?.url).toContain("https://cdn.example/");
    await flush();
    expect(state.jobRows.get(rowKey)?.["status"]).toBe("done");
    expect(state.jobRows.get(rowKey)?.["creditsRefunded"]).toBe(false);
    expect(state.refunds).toEqual([]);
  });

  it("RESTART: a terminal job is answered from the table; no charge or refund moves again", async () => {
    const app1 = await bootApp();
    apps.push(app1);
    const r = await post(app1, "/video-template/apply", applyBody("Durable restart terminal"));
    const jobId = String(r.json?.["jobId"]);
    const done = await settleJob(app1, jobId);
    expect(done["state"]).toBe("done");
    await flush();

    /* Restart: fresh module, empty Map, same tables. */
    vi.resetModules();
    const app2 = await bootApp();
    apps.push(app2);
    const poll = await getJob(app2, jobId);
    expect(poll.status).toBe(200);
    expect(poll.json?.["state"]).toBe("done");
    expect((poll.json?.["result"] as { url?: string } | null)?.url).toContain("https://cdn.example/");
    await flush();
    expect(state.refunds).toEqual([]);
    expect(state.charges).toHaveLength(1);
  });

  it("RESTART + IN-FLIGHT + RESUMABLE: a persisted queued job resumes its render and reaches done", async () => {
    /* Seed the row the way a pre-restart process left it: charged,
       queued, never claimed, workerInput (slot URLs) intact. */
    seedRow("seeded-resume-1", {
      id: "seeded-resume-1",
      userId: USER,
      state: "queued",
      stage: "queued",
      progress: 0,
      createdAt: Date.now(),
      idempotencyKey: "seeded-key-resume",
      creditsRemaining: 4750,
      creditsRefunded: false,
      workerInput: {
        input: {
          template: "before-after-reveal",
          slots: [{ url: "https://media.example/before.mp4" }, { url: "https://media.example/after.mp4" }],
          overlays: ["BEFORE", "AFTER"],
          endCard: false,
        },
      },
    });

    vi.resetModules();
    const app = await bootApp();
    apps.push(app);
    const job = await settleJob(app, "seeded-resume-1");
    expect(job["state"]).toBe("done");
    expect((job["result"] as { url?: string } | null)?.url).toContain("https://cdn.example/");
    await flush();
    expect(state.refunds).toEqual([]);
    expect(state.jobRows.get("video-template␟seeded-resume-1")?.["status"]).toBe("done");
  });

  it("RESTART + IN-FLIGHT + UNRESUMABLE: a persisted queued job with no input settles exactly once", async () => {
    /* Seed: charged, queued, never claimed, NO workerInput — the
       inputs did not survive, so the store must settle honestly. */
    seedRow("seeded-settle-1", {
      id: "seeded-settle-1",
      userId: USER,
      state: "queued",
      stage: "queued",
      progress: 0,
      createdAt: Date.now(),
      idempotencyKey: "seeded-key-settle",
      creditsRemaining: 4750,
      creditsRefunded: false,
    });

    vi.resetModules();
    const app = await bootApp();
    apps.push(app);
    const poll = await getJob(app, "seeded-settle-1");
    expect(poll.status).toBe(200);
    await waitFor(() => state.refunds.length === 1, "settle refund");
    expect(state.refunds[0]).toEqual({ amount: TEMPLATE_COST, action: "Video Template — Refund" });
    expect(state.voids).toEqual(["seeded-key-settle"]);

    const poll2 = await getJob(app, "seeded-settle-1");
    expect(poll2.json?.["state"]).toBe("failed");
    expect(String(poll2.json?.["error"])).toContain("server restart");
    await flush();
    expect(state.refunds).toHaveLength(1);
  });

  it("a persisted refund claim blocks the settle refund entirely", async () => {
    seedRow("seeded-claimed-1", {
      id: "seeded-claimed-1",
      userId: USER,
      state: "queued",
      stage: "queued",
      progress: 0,
      createdAt: Date.now(),
      idempotencyKey: "seeded-key-claimed",
      creditsRemaining: 4750,
      creditsRefunded: true, // the refund landed before the restart
    });

    vi.resetModules();
    const app = await bootApp();
    apps.push(app);
    const poll = await getJob(app, "seeded-claimed-1");
    expect(poll.status).toBe(200);
    await flush();
    expect(state.refunds).toEqual([]);
    expect(state.voids).toEqual([]);
    const poll2 = await getJob(app, "seeded-claimed-1");
    expect(poll2.json?.["state"]).toBe("failed");
  });

  it("FAIL-OPEN: storage down — the rail behaves exactly as pre-0335", async () => {
    state.dbMode = "throw";
    const app = await bootApp();
    apps.push(app);
    const r = await post(app, "/video-template/apply", applyBody("Durable fail-open"));
    expect(r.status).toBe(202);
    const jobId = String(r.json?.["jobId"]);
    const job = await settleJob(app, jobId);
    expect(job["state"]).toBe("done");
    expect(state.jobRows.size).toBe(0);
    expect(state.refunds).toEqual([]);
  });
});
