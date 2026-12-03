/**
 * POST /api/mix-master/mix — the checkout (S1000-R4-E05).
 *
 * The mix rail is the priciest untested rail in the registry
 * (1,500 Visual Bucs): its sibling /mix-master/master (800) is
 * covered by ca4-job-rails, but no test ever posted /mix. Pinned
 * here against the REAL router with the ca4-job-rails harness
 * shape: a fake credits ledger with the real chargeCredits
 * contract, the REAL DurableJobStore over a fake DB, and every
 * ffmpeg call failing instantly (exactly the "job fails → refund +
 * void" leg):
 *   - a fresh POST → 202, exactly one 1,500 charge;
 *   - a duplicate POST → same derived jobId, replayed: true, no
 *     second charge;
 *   - insufficient balance → 402 from the pre-check, no charge;
 *   - when the job's work fails, the charge is refunded in full
 *     and its key voided; the retry charges fresh.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-mix-1";

const h = vi.hoisted(() => ({
  balance: 100_000,
  charges: [] as Array<{ amount: number; key: string; action: string }>,
  refunds: [] as number[],
  voids: [] as string[],
  chargedKeys: new Set<string>(),
  stored: new Map<string, { userId: string; rail: string; result: any }>(),
}));

function keyFromCondition(cond: unknown): string | null {
  const walk = (node: unknown, depth: number): string | null => {
    if (node === null || typeof node !== "object" || depth > 6) return null;
    if ((node as { constructor?: { name?: string } }).constructor?.name === "Param") {
      const v = (node as { value?: unknown }).value;
      return typeof v === "string" ? v : null;
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = walk(child, depth + 1);
        if (hit !== null) return hit;
      }
      return null;
    }
    const chunks = (node as { queryChunks?: unknown }).queryChunks;
    return Array.isArray(chunks) ? walk(chunks, depth + 1) : null;
  };
  return walk(cond, 0);
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = h.balance;
    req.log = { info() {}, error() {}, warn() {} };
    next();
  },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error { readonly code = "OUT_OF_CREDITS"; }
  class LedgerWriteError extends Error { readonly code = "LEDGER_WRITE"; }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
      typeof clientKey === "string" && clientKey.trim().length >= 8
        ? `${scope}:${userId}:client:${clientKey.trim()}`
        : `${scope}:${userId}:${JSON.stringify(intent)}`,
    chargeCredits: async (_userId: string, amount: number, meta: { action: string }, opts?: { idempotencyKey?: string | null }) => {
      const key = opts?.idempotencyKey ?? "";
      if (key && h.chargedKeys.has(key)) return h.balance;
      if (h.balance < amount) throw new OutOfCreditsError("out");
      h.balance -= amount;
      if (key) h.chargedKeys.add(key);
      h.charges.push({ amount, key, action: meta.action });
      return h.balance;
    },
    refundCredits: async (_userId: string, amount: number) => {
      h.balance += amount;
      h.refunds.push(amount);
      return h.balance;
    },
    refundCreditsGuaranteed: async (_userId: string, amount: number, _meta: unknown, opts?: { idempotencyKey?: string | null }) => {
      h.balance += amount;
      h.refunds.push(amount);
      if (opts?.idempotencyKey) {
        h.voids.push(opts.idempotencyKey);
        h.chargedKeys.delete(opts.idempotencyKey);
      }
      return true;
    },
    voidChargeIdempotencyKey: async (key: string) => {
      h.voids.push(key);
      return h.chargedKeys.delete(key);
    },
  };
});

/* Every ffmpeg/ffprobe invocation fails — but AFTER a 1000ms delay,
   on purpose (ca4-job-rails timing): the runner's first exec call is
   still in flight when the duplicate POST lands, so the duplicate
   must see the LIVE job and answer replayed: true. */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    execFile: (_cmd: string, _args: unknown, _opts: unknown, cb?: unknown) => {
      const callback = typeof _opts === "function" ? _opts : cb;
      const err = Object.assign(new Error("ffmpeg unavailable in test"), { code: 1 });
      setTimeout(() => (callback as any)(err, "", ""), 1000);
      return { kill() {}, on() {}, stdout: null, stderr: null };
    },
  };
});

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `storage-ref:${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://signed.example/${ref}`,
  normalizeToStorageRef: (u: string) => u,
}));

vi.mock("../../lib/job-map-sweeper", () => ({ attachJobMapTtl: (_m: unknown) => {} }));
vi.mock("../../lib/library-song", () => ({
  librarySongTitle: (name: string, kind: string) => `${name} (${kind})`,
  recordLibrarySong: async () => "lib-song-1",
}));
vi.mock("../../lib/admin", () => ({ isAdminRequest: () => false }));
vi.mock("../../lib/logger", () => ({ logger: { info() {}, error() {}, warn() {} } }));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const fakeDb = {
    select: () => ({
      from: () => ({
        where: (cond: unknown) => ({
          limit: async () => {
            const key = keyFromCondition(cond);
            const row = key !== null ? h.stored.get(key) : undefined;
            return row ? [row] : [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: (v: { idempotencyKey: string; userId: string; rail: string; result: any }) => ({
        onConflictDoNothing: async () => {
          if (!h.stored.has(v.idempotencyKey)) {
            h.stored.set(v.idempotencyKey, { userId: v.userId, rail: v.rail, result: v.result });
          }
          return [];
        },
      }),
    }),
    update: () => ({ set: () => ({ where: async () => [] }) }),
    delete: () => ({ where: async () => [] }),
  };
  return { ...actual, db: fakeDb };
});

import mixMasterRouter from "../generate/mix-master";

let base = "";
let server: ReturnType<express.Express["listen"]>;
const realFetch = globalThis.fetch;

async function postForm(path: string, build: (fd: FormData) => void) {
  const fd = new FormData();
  build(fd);
  const res = await realFetch(`${base}${path}`, { method: "POST", body: fd });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null };
}

async function getJson(path: string) {
  const res = await realFetch(`${base}${path}`);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null };
}

async function waitFor(cond: () => boolean | Promise<boolean>, label: string, timeoutMs = 12_000) {
  const start = Date.now();
  for (;;) {
    if (await cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(mixMasterRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  h.balance = 100_000;
  h.charges = []; h.refunds = []; h.voids = [];
  h.chargedKeys = new Set();
  h.stored = new Map();
});

describe("POST /api/mix-master/mix charges the displayed 1,500 VB", () => {
  const vocalBytes = new Uint8Array([1, 3, 5, 7, 9]);
  const drumBytes = new Uint8Array([2, 4, 6, 8, 10]);
  const postMix = () => postForm("/mix-master/mix", (fd) => {
    fd.append("stems", new Blob([vocalBytes]), "vocals.wav");
    fd.append("stems", new Blob([drumBytes]), "drums.wav");
    fd.append("genre", "trap");
    fd.append("intensity", "balanced");
    fd.append("loudness", "streaming");
  });

  it("duplicate POSTs share one derived job and one 1,500 charge; failure refunds+voids; retry charges fresh", async () => {
    const a = await postMix();
    expect(a.status).toBe(202);
    expect(a.json?.["replayed"]).toBeUndefined();
    expect(a.json?.["creditsCharged"]).toBe(1500);
    expect(a.json?.["creditsRemaining"]).toBe(100_000 - 1500);
    const jobId = a.json?.["jobId"] as string;
    expect(typeof jobId).toBe("string");
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(1500);
    expect(h.balance).toBe(100_000 - 1500);

    const b = await postMix();
    expect(b.status).toBe(202);
    expect(b.json?.["jobId"]).toBe(jobId);
    expect(b.json?.["replayed"]).toBe(true);
    expect(h.charges).toHaveLength(1);

    /* The runner's ffmpeg work fails → job failed, refund + void. */
    await waitFor(async () => {
      const s = await getJson(`/mix-master/job/${jobId}`);
      return s.json?.["status"] === "failed";
    }, "mix job to fail");
    expect(h.refunds).toEqual([1500]);
    expect(h.voids).toHaveLength(1);
    expect(h.balance).toBe(100_000);

    const d = await postMix();
    expect(d.status).toBe(202);
    expect(d.json?.["jobId"]).toBe(jobId);
    expect(d.json?.["replayed"]).toBeUndefined();
    expect(h.charges).toHaveLength(2);
    expect(h.charges[1]!.amount).toBe(1500);
    expect(h.balance).toBe(100_000 - 1500);

    /* Drain: the retry job also fails and refunds — wait for it so
       nothing bleeds into the next test. */
    await waitFor(async () => h.refunds.length >= 2, "retry job to fail and refund");
    expect(h.balance).toBe(100_000);
  }, 30_000);

  it("insufficient balance → 402 from the pre-check, no charge, no job", async () => {
    h.balance = 1_000;
    const res = await postMix();
    expect(res.status).toBe(402);
    expect(res.json?.["error"]).toBe("out_of_credits");
    expect(h.charges).toHaveLength(0);
    expect(h.balance).toBe(1_000);
  });
});
