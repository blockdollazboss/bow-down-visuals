/**
 * song-harmony-failure-refund.test.ts — Stack 50 Wave 3, A-24:
 * the FIRST API test file for the Song Harmony charge path.
 *
 * Until now the only harmony tests were a frontend modal test and a
 * source-shape provider-free pin — nothing exercised the route's
 * money path. This suite runs the REAL router over HTTP through its
 * Pattern-D shape (all the paid work — download, ffmpeg normalize /
 * pitch-shift / mix / encode, storage upload, history write — happens
 * BEFORE the charge; the library insert is the one step after it):
 *
 *  - library-save failure after the 300 VB classic charge → 500,
 *    a refund of the EXACT 300 VB exactly once, and the charge's
 *    idempotency key voided exactly once;
 *  - success control: the same run with a working library insert
 *    charges 300 once and refunds NOTHING (the refund above is the
 *    failure path, not a charge-path side effect).
 *
 * ffmpeg/ffprobe are stubbed to succeed and materialize their output
 * files (the route reads the encoded mp3s back); the source download
 * is a stubbed fetch. No paid provider is touched: the request pins
 * mode "classic" (300 VB), never the ElevenLabs AI path.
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
  insertMode: "fail" as "fail" | "ok",
}));

const storedRows = new Map<string, any>();

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    req.userCredits = 100_000;
    req.userSupabase = {};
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

vi.mock("../../lib/payment-record", () => ({
  recordGenerationHistory: vi.fn(async () => "hist-1"),
  markGenerationHistoryCharged: vi.fn(async () => {}),
}));

vi.mock("../../lib/objectStorage", () => ({
  parseSupabaseStorageRefBucketed: vi.fn(() => null),
  downloadStorageObjectBuffer: vi.fn(async () => null),
}));

vi.mock("../../lib/r2-client", () => ({
  r2Upload: vi.fn(async () => {}),
  r2PublicUrl: vi.fn((key: string) => `https://r2.example/${key}`),
  r2Download: vi.fn(async () => {
    throw new Error("r2 miss (mocked)");
  }),
}));

/* The library insert is the one post-charge step: it throws in the
   failure case and returns a row in the success control. */
vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [], orderBy: async () => [] }) }),
    }),
    insert: () => ({
      values: () => ({
        returning: async () => {
          if (h.insertMode === "fail") throw new Error("library insert failed (mocked)");
          return [
            {
              id: "song-h1",
              title: "Untitled song (Harmony Mix)",
              audio_url: "https://r2.example/audio-stems/user-1/harmony/x/harmony-mix.mp3",
              source: "harmony-mix",
              parent_song_id: null,
              created_at: new Date(0).toISOString(),
            },
          ];
        },
      }),
    }),
  },
  songsTable: {
    id: "id",
    user_id: "user_id",
    parent_song_id: "parent_song_id",
    source: "source",
    created_at: "created_at",
  },
}));

/* ffmpeg succeeds and materializes its output file (last argument);
   ffprobe answers a 10-second duration. The mock carries a real
   promisify.custom — the route promisifies execFile, and the generic
   promisify wrapper would resolve to the bare stdout string instead
   of the { stdout, stderr } object the route destructures. */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const execFileMock: any = (file: string, args: string[], options: unknown, callback?: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: Error | null,
      stdout: string,
      stderr: string,
    ) => void;
    if (file === "ffprobe") {
      cb(null, "10\n", "");
      return;
    }
    const outPath = args[args.length - 1]!;
    try {
      writeFileSync(outPath, Buffer.from("fake-audio-bytes"));
    } catch {
      /* the route's readFile will fail loudly if this ever misses */
    }
    cb(null, "", "");
  };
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
import songHarmonyRouter from "../generate/song-harmony";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

function providerFetch(url: unknown): Promise<Response> {
  const u = String(url);
  if (u.startsWith(baseUrl)) return realFetch(url as any);
  return Promise.resolve(new Response(Buffer.from("fake-audio-bytes"), { status: 200 }));
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(songHarmonyRouter);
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
  h.insertMode = "fail";
  storedRows.clear();
  vi.stubGlobal("fetch", providerFetch);
});

async function postHarmony(): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/generate-harmony`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      audioUrl: "https://media.example/song.mp3",
      mode: "classic",
      style: "thirds",
      mixLevel: 35,
    }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

describe("A-24 song-harmony — failure refund (300 VB classic)", () => {
  it("library-save failure after the charge refunds the exact 300 VB exactly once and voids the charge key", async () => {
    const { status, json } = await postHarmony();
    expect(status).toBe(500);
    expect(json.error).toBe(
      "Could not save the harmony mix to your library. Your Visual Bucs were refunded.",
    );
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(300);
    expect(h.charges[0]!.action).toBe("Harmony Generator");
    expect(h.charges[0]!.key).toBeTruthy();
    expect(h.refunds).toEqual([{ amount: 300, action: "Harmony Generator — Refund" }]);
    expect(h.voids).toEqual([h.charges[0]!.key]);
  });

  it("success control: a working library save charges 300 once and refunds nothing", async () => {
    h.insertMode = "ok";
    const { status, json } = await postHarmony();
    expect(status).toBe(200);
    expect(json.song?.id).toBe("song-h1");
    expect(json.harmonyMode).toBe("classic");
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(300);
    expect(h.refunds).toEqual([]);
    expect(h.voids).toEqual([]);
  });
});
