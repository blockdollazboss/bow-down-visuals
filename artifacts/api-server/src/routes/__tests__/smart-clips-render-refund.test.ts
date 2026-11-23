/**
 * smart-clips-render-refund.test.ts — Stack 50 Wave 3, A-24:
 * failure-refund proofs for the Smart Clips RENDER charge path
 * (POST /smart-clips, 200 VB per approved clip).
 *
 * The W2-30 sweep (generation-failure-refunds-sweep.test.ts) proved
 * the single-clip case: ffmpeg fails on the only clip → exact 200
 * refund. This suite proves what the sweep does not:
 *  - the per-clip multiplication: TWO approved clips charge exactly
 *    400 VB and a render failure refunds exactly 400, once;
 *  - the all-or-nothing rule: when the FIRST clip renders and
 *    uploads fine but the SECOND clip's render fails, the whole
 *    400 VB is still refunded exactly once (no partial keep);
 *  - a post-render storage failure (upload throws after a clean
 *    encode) also refunds the full charge exactly once.
 * Every case pins the charge key voided exactly once.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  charges: [] as Array<{ amount: number; action?: string; key?: string | null }>,
  refunds: [] as Array<{ amount: number; action?: string }>,
  voids: [] as string[],
  ffmpegCalls: 0,
  ffmpegMode: "all-fail" as "all-fail" | "fail-second" | "all-ok",
  uploadMode: "ok" as "ok" | "fail",
}));

const storedRows = new Map<string, any>();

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
    /* Mirror of the real guaranteed helper: one refund lands, then
       the handed key (if any) voids. This rail calls it WITHOUT a
       key and voids manually on true — both shapes land in `voids`. */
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

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: vi.fn(async () => {
    if (h.uploadMode === "fail") throw new Error("storage down (mocked upload failure)");
    return "storage-ref";
  }),
  refreshSupabaseStorageUrl: vi.fn(async (ref: string) => `https://cdn.example/${ref}`),
}));

vi.mock("../../lib/transcription", () => ({
  transcribeAudioTimed: vi.fn(async () => {
    throw new Error("transcription provider down");
  }),
}));

/* ffprobe always answers a 60s duration (so both approved windows
   validate); ffmpeg behavior is per-case: all fail, only the second
   render fails, or all succeed (writing the output file the route
   then reads back for upload). */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const execFileMock: any = (file: string, args: string[], options: unknown, callback?: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: Error | null,
      stdout: string,
      stderr: string,
    ) => void;
    if (file === "ffprobe") {
      cb(null, "60\n", "");
      return;
    }
    h.ffmpegCalls += 1;
    const shouldFail =
      h.ffmpegMode === "all-fail" ||
      (h.ffmpegMode === "fail-second" && h.ffmpegCalls === 2);
    if (shouldFail) {
      cb(new Error("ffmpeg failed (mocked tool failure)"), "", "");
      return;
    }
    const outPath = args[args.length - 1]!;
    try {
      writeFileSync(outPath, Buffer.from("fake-clip-bytes"));
    } catch {
      /* the route's readFile will fail loudly if this ever misses */
    }
    cb(null, "", "");
  };
  /* The route promisifies execFile — carry a real promisify.custom so
     it resolves to { stdout, stderr }, not the bare stdout string. */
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
import videoToShortsRouter from "../generate/video-to-shorts";
import { __resetCa6ReplayCache } from "../generate/ca6-replay-guard";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

function providerFetch(url: unknown): Promise<Response> {
  const u = String(url);
  if (u.startsWith(baseUrl)) return realFetch(url as any);
  return Promise.resolve(new Response(Buffer.from("fake-media-bytes"), { status: 200 }));
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(videoToShortsRouter);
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
  h.ffmpegCalls = 0;
  h.ffmpegMode = "all-fail";
  h.uploadMode = "ok";
  storedRows.clear();
  __resetCa6ReplayCache();
  vi.stubGlobal("fetch", providerFetch);
});

async function postTwoClips(): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/smart-clips`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      videoUrl: "https://media.example/input.mp4",
      clips: [
        { startTime: 0, endTime: 10 },
        { startTime: 20, endTime: 30 },
      ],
    }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

function expectFullRefund() {
  expect(h.charges).toHaveLength(1);
  expect(h.charges[0]!.amount).toBe(400); // 200/clip × 2 approved clips
  expect(h.charges[0]!.action).toBe("Smart Clips (2)");
  expect(h.charges[0]!.key).toBeTruthy();
  expect(h.refunds).toEqual([{ amount: 400, action: "Smart Clips — Refund" }]);
  expect(h.voids).toEqual([h.charges[0]!.key]);
}

describe("A-24 smart-clips render — failure refunds (200 VB/clip)", () => {
  it("two approved clips charge 400 VB and a render failure refunds the exact 400 exactly once, key voided", async () => {
    const { status } = await postTwoClips();
    expect(status).toBe(500);
    expectFullRefund();
  });

  it("partial failure (first clip renders, second fails) still refunds the full 400 exactly once — no partial keep", async () => {
    h.ffmpegMode = "fail-second";
    const { status } = await postTwoClips();
    expect(status).toBe(500);
    expect(h.ffmpegCalls).toBe(2); // clip 1 rendered, clip 2 failed
    expectFullRefund();
  });

  it("storage failure after a clean encode refunds the full 400 exactly once, key voided", async () => {
    h.ffmpegMode = "all-ok";
    h.uploadMode = "fail";
    const { status } = await postTwoClips();
    expect(status).toBe(500);
    expectFullRefund();
  });
});
