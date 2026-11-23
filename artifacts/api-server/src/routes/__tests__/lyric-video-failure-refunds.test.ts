/**
 * lyric-video-failure-refunds.test.ts — Stack 50 Wave 3, A-24:
 * REAL failure-refund proofs for the two Lyric Video charge paths.
 *
 * The pre-existing suite (routes/generate/__tests__/lyric-video.test.ts)
 * covers pricing constants and the pure alignment/subtitle functions,
 * with refundCredits present only as an unexercised mock. This suite
 * runs the REAL router over HTTP, charges through the captured credit
 * rail, fails the work AFTER the charge, and pins the house pattern
 * (W2-30 sweep): (a) a refund of the EXACT charged amount, (b) exactly
 * ONE refund, (c) the charge's idempotency key voided exactly once so
 * a genuine retry re-charges instead of running free.
 *
 * Paths proven:
 *  - POST /lyric-video/align (200 VB): the timed-transcription
 *    provider throws after the charge → 500 + exact 200 refund.
 *  - POST /lyric-video/align (200 VB): transcription hears no speech
 *    → 422 NO_SPEECH + exact 200 refund.
 *  - POST /lyric-video/render (500 VB): the staged audio is gone when
 *    the render creation fetches it (download 404 after the charge)
 *    → 400 AUDIO_REF_EXPIRED + exact 500 refund.
 *  - POST /lyric-video/render (500 VB): the background render job
 *    fails (ffprobe cannot read the audio) → the job settles failed
 *    and refunds the exact 500 exactly once (durable claim first).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  charges: [] as Array<{ amount: number; action?: string; key?: string | null }>,
  refunds: [] as Array<{ amount: number; action?: string }>,
  voids: [] as string[],
  transcribeMode: "fail" as "fail" | "no-speech",
  fetchMode: "ok" as "ok" | "missing",
}));

const storedRows = new Map<string, any>();
const jobRows = new Map<string, any>();

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    req.userCredits = 100_000;
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  },
}));

vi.mock("../../lib/credits", () => {
  const voidChargeIdempotencyKey = vi.fn(async (key: string) => {
    h.voids.push(key);
    return true;
  });
  const refundCredits = vi.fn(async (_u: string, amount: number, meta: any) => {
    h.refunds.push({ amount, action: meta?.action });
    return 100_000;
  });
  return {
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      return `${scope}:${userId}:${createHash("sha256").update(JSON.stringify(intent ?? null)).digest("hex").slice(0, 32)}`;
    },
    voidChargeIdempotencyKey,
    chargeCredits: vi.fn(async (_u: string, amount: number, meta: any, opts?: any) => {
      h.charges.push({ amount, action: meta?.action, key: opts?.idempotencyKey ?? null });
      return 100_000 - amount;
    }),
    refundCredits,
    refundCreditsGuaranteed: vi.fn(async (_u: string, amount: number, meta: any, opts?: any) => {
      h.refunds.push({ amount, action: meta?.action });
      if (opts?.idempotencyKey) h.voids.push(opts.idempotencyKey);
      return true;
    }),
    OutOfCreditsError: class OutOfCreditsError extends Error {},
    LedgerWriteError: class LedgerWriteError extends Error {},
  };
});

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (rail: string, key: string, userId: string) => {
    const row = storedRows.get(key);
    return row && row.rail === rail && row.userId === userId ? row.result : null;
  },
  storeGenerationResult: async (rail: string, key: string, userId: string, result: Record<string, unknown>) => {
    if (!storedRows.has(key)) storedRows.set(key, { rail, userId, result });
  },
}));

/* In-memory fake of the durable job rows, under the REAL
   DurableJobStore (the auto-clipper house pattern) — the store's
   synchronous exactly-once refund claim is the real code. */
vi.mock("../../lib/generation-jobs", () => {
  const clone = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
  return {
    syncGenerationJob: async (job: { rail: string; id: string }) => {
      jobRows.set(`${job.rail}:${job.id}`, clone(job));
    },
    loadGenerationJob: async (rail: string, id: string) => {
      const row = jobRows.get(`${rail}:${id}`);
      return row ? clone(row) : null;
    },
    loadGenerationJobByChargeKey: async (rail: string, chargeKey: string) => {
      for (const row of jobRows.values()) {
        if (row["rail"] === rail && row["chargeKey"] === chargeKey) return clone(row);
      }
      return null;
    },
    sweepExpiredGenerationJobs: async () => {},
  };
});

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: vi.fn(async () => "storage-ref"),
  refreshSupabaseStorageUrl: vi.fn(async (ref: string) => `https://cdn.example/${ref}`),
  parseSupabaseStorageRefBucketed: vi.fn(() => null),
  downloadStorageObjectBuffer: vi.fn(async () => null),
}));

/* The post-charge provider for the align path: timed transcription. */
vi.mock("../../lib/transcription", () => ({
  transcribeAudioTimed: vi.fn(async () => {
    if (h.transcribeMode === "fail") throw new Error("transcription provider down");
    return { words: [], duration: 10 };
  }),
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}));

vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    }),
  },
  songsTable: { id: "id", user_id: "user_id" },
}));

/* ffmpeg/ffprobe always fail — the render job cannot probe the audio
   duration, so it settles failed and refunds. */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const execFileMock: any = (_file: string, _args: string[], options: unknown, callback?: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: Error | null,
      stdout: string,
      stderr: string,
    ) => void;
    cb(new Error("ffmpeg/ffprobe failed (mocked tool failure)"), "", "");
  };
  /* The route promisifies execFile — carry a real promisify.custom so
     the failure rejects exactly like the real promisified call. */
  execFileMock[Symbol.for("nodejs.util.promisify.custom")] = (
    file: string,
    args: string[],
    options?: unknown,
  ) =>
    new Promise((resolve, reject) => {
      execFileMock(file, args, options ?? {}, (err: Error | null, stdout: string, stderr: string) =>
        err ? reject(err) : resolve({ stdout, stderr }),
      );
    });
  return { ...actual, execFile: execFileMock };
});

/* W8-D01/D02/D03: routes under test now fetch caller/storage URLs
   through the house SSRF guard (lib/safe-fetch). Delegate the guarded
   fetch to the global fetch — this suite stubs that, so its routing
   and assertions are unchanged. */
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

import lyricVideoRouter, {
  __resetLyricVideoReplayCache,
  __clearLyricRenderJobs,
} from "../generate/lyric-video";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

function mediaFetch(url: unknown): Promise<Response> {
  const u = String(url);
  if (u.startsWith(baseUrl)) return realFetch(url as any);
  if (h.fetchMode === "missing") {
    return Promise.resolve(new Response("gone", { status: 404 }));
  }
  return Promise.resolve(new Response(Buffer.from("fake-audio-bytes"), { status: 200 }));
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(lyricVideoRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.charges = [];
  h.refunds = [];
  h.voids = [];
  h.transcribeMode = "fail";
  h.fetchMode = "ok";
  storedRows.clear();
  jobRows.clear();
  __resetLyricVideoReplayCache();
  __clearLyricRenderJobs();
  vi.stubGlobal("fetch", mediaFetch);
});

async function postAlign(): Promise<{ status: number; json: any }> {
  const form = new FormData();
  form.append("lyrics", "hello world\nbow down");
  form.append("audioUrl", "https://media.example/song.mp3");
  const res = await realFetch(`${baseUrl}/lyric-video/align`, { method: "POST", body: form });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const RENDER_BODY = {
  audioRef: "https://media.example/staged.mp3",
  lines: [
    {
      text: "hello world",
      startSec: 0,
      endSec: 2,
      words: [
        { word: "hello", startSec: 0, endSec: 1 },
        { word: "world", startSec: 1, endSec: 2 },
      ],
    },
  ],
  style: "gold-luxury",
  aspect: "16:9",
};

async function postRender(): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/lyric-video/render`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(RENDER_BODY),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function waitForRefund(timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (h.refunds.length === 0 && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("A-24 lyric-video align — failure refunds (200 VB)", () => {
  it("transcription provider failure after the charge refunds the exact 200 VB exactly once and voids the charge key", async () => {
    const { status, json } = await postAlign();
    expect(status).toBe(500);
    expect(json.error).toBe("Transcription failed. Please try again.");
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(200);
    expect(h.charges[0]!.action).toBe("Lyric Video — Lyric Alignment");
    expect(h.charges[0]!.key).toBeTruthy();
    expect(h.refunds).toEqual([
      { amount: 200, action: "Lyric Video — Refund (transcription failed)" },
    ]);
    expect(h.voids).toEqual([h.charges[0]!.key]);
  });

  it("no speech detected after the charge refunds the exact 200 VB exactly once and voids the charge key", async () => {
    h.transcribeMode = "no-speech";
    const { status, json } = await postAlign();
    expect(status).toBe(422);
    expect(json.error).toBe("NO_SPEECH");
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(200);
    expect(h.refunds).toEqual([
      { amount: 200, action: "Lyric Video — Refund (no speech detected)" },
    ]);
    expect(h.voids).toEqual([h.charges[0]!.key]);
  });
});

describe("A-24 lyric-video render — failure refunds (500 VB)", () => {
  it("staged audio missing after the charge refunds the exact 500 VB exactly once and voids the charge key", async () => {
    h.fetchMode = "missing";
    const { status, json } = await postRender();
    expect(status).toBe(400);
    expect(json.error).toBe("AUDIO_REF_EXPIRED");
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(500);
    expect(h.charges[0]!.action).toBe("Lyric Video — Render (gold-luxury, 16:9)");
    expect(h.charges[0]!.key).toBeTruthy();
    expect(h.refunds).toEqual([
      { amount: 500, action: "Lyric Video — Refund (staged audio missing)" },
    ]);
    expect(h.voids).toEqual([h.charges[0]!.key]);
  });

  it("background render job failure refunds the exact 500 VB exactly once and voids the charge key", async () => {
    const { status, json } = await postRender();
    expect(status).toBe(202);
    expect(json.jobId).toBeTruthy();
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(500);
    expect(h.charges[0]!.key).toBeTruthy();

    await waitForRefund();
    expect(h.refunds).toEqual([
      { amount: 500, action: "Lyric Video — Refund (render failed)" },
    ]);
    expect(h.voids).toEqual([h.charges[0]!.key]);

    // The job itself reports failed to the poll endpoint…
    const poll = await realFetch(`${baseUrl}/lyric-video/render/${json.jobId}`);
    const pollJson: any = await poll.json();
    expect(pollJson.status).toBe("failed");

    // …and the refund stays exactly-once after the job has settled.
    await new Promise((r) => setTimeout(r, 150));
    expect(h.refunds).toHaveLength(1);
    expect(h.voids).toHaveLength(1);
  });
});
