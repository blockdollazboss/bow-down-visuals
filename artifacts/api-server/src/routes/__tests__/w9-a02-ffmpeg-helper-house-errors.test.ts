/**
 * w9-a02-ffmpeg-helper-house-errors.test.ts — Stack 50 Wave 9, W9-A02.
 *
 * The four ffmpeg-helper rails (intro-outro-ffmpeg, karaoke,
 * logo-animator, loop-maker) each returned raw `err.message` at 500 via
 * their `__status` bodies — the direct twin of W8-A04's upscale-image
 * site. Each fix answers its existing fallback sentence and keeps the
 * raw seam error (ffmpeg/ffprobe exec text, command line + /tmp paths,
 * fetch/storage prose) in the server log only. One pin per site: ffmpeg
 * is mocked to fail with raw command-line prose after the charge, and
 * the test asserts the 500 body carries the house sentence, the exact
 * charge, and exactly one refund — with no raw ffmpeg text anywhere in
 * the member response.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";

const RAW_FFMPEG =
  "Command failed: ffmpeg -y -f lavfi -i color=c=0x0a0a0a:s=1280x720:d=3:r=30 -vf drawtext=fontfile='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf':text='Acme' /tmp/loop-9f3c2a/input.mp4\n/tmp/loop-9f3c2a/input.mp4: Invalid data found when processing input";

const h = vi.hoisted(() => ({
  charges: [] as Array<{ amount: number; action?: string; key?: string | null }>,
  refunds: [] as Array<{ amount: number; action?: string }>,
  voids: [] as string[],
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
  uploadMediaToSupabaseStorage: vi.fn(async () => "storage-ref"),
  refreshSupabaseStorageUrl: vi.fn(async (ref: string) => `https://cdn.example/${ref}`),
}));

vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

/* ffprobe succeeds (a 12 s source) so each rail reaches its real ffmpeg
   render; ffmpeg fails with the raw command-line prose above. */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    execFile: (file: string, _args: string[], options: unknown, callback?: unknown) => {
      const cb = (typeof options === "function" ? options : callback) as (
        err: Error | null,
        stdout: string,
        stderr: string,
      ) => void;
      if (file === "ffprobe") {
        cb(null, "12\n", "");
        return;
      }
      cb(new Error(RAW_FFMPEG), "", "");
    },
  };
});

import introOutroRouter from "../generate/intro-outro-ffmpeg";
import karaokeRouter from "../generate/karaoke";
import logoAnimatorRouter from "../generate/logo-animator";
import loopMakerRouter from "../generate/loop-maker";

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
  app.use(introOutroRouter);
  app.use(karaokeRouter);
  app.use(logoAnimatorRouter);
  app.use(loopMakerRouter);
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
  storedRows.clear();
  vi.stubGlobal("fetch", providerFetch);
});

async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

interface RailCase {
  rail: string;
  cost: number;
  chargeAction: string;
  refundAction: string;
  houseError: string;
  run: () => Promise<{ status: number; json: any }>;
}

const RAILS: RailCase[] = [
  {
    rail: "intro-outro-ffmpeg — POST /intro-outro",
    cost: 350, // INTRO_OUTRO_COST + registry /api/intro-outro = 350 (W9-A04)
    chargeAction: "Branded Intro + Outro",
    refundAction: "Branded Intro + Outro — Refund",
    houseError: "Intro/outro generation failed.",
    run: () => post("/intro-outro", { brandName: "Acme", style: "gold", aspectRatio: "16:9" }),
  },
  {
    rail: "karaoke — POST /karaoke-video",
    cost: 300, // KARAOKE_COST + registry /api/karaoke-video = 300
    chargeAction: "Karaoke Video",
    refundAction: "Karaoke Video — Refund",
    houseError: "Karaoke video generation failed.",
    run: () =>
      post("/karaoke-video", {
        audioUrl: "https://media.example/song.mp3",
        lrc: "[00:01.00]hello world\n[00:05.00]second line",
      }),
  },
  {
    rail: "logo-animator — POST /animate-logo",
    cost: 200, // LOGO_ANIMATOR_COST + registry /api/animate-logo = 200
    chargeAction: "Logo Animator (fade-in)",
    refundAction: "Logo Animator — Refund",
    houseError: "Logo animation failed.",
    run: () => post("/animate-logo", { logoUrl: "https://media.example/logo.png", style: "fade-in" }),
  },
  {
    rail: "loop-maker — POST /loop-video",
    cost: 150, // LOOP_COST + registry /api/loop-video = 150
    chargeAction: "Seamless loop video",
    refundAction: "Seamless loop video — Refund",
    houseError: "Loop video failed.",
    run: () => post("/loop-video", { videoUrl: "https://media.example/clip.mp4", loops: 2 }),
  },
];

describe("W9-A02 — ffmpeg-helper rails answer house copy on render failure", () => {
  for (const rail of RAILS) {
    it(`${rail.rail}: ffmpeg failure answers "${rail.houseError}" at 500, charges ${rail.cost} then refunds it once`, async () => {
      const { status, json } = await rail.run();
      expect(status).toBe(500);
      expect(json.error).toBe(rail.houseError);
      expect(JSON.stringify(json)).not.toContain("ffmpeg");
      expect(JSON.stringify(json)).not.toContain("/tmp/");
      expect(JSON.stringify(json)).not.toContain("Command failed");
      expect(h.charges).toEqual([
        { amount: rail.cost, action: rail.chargeAction, key: expect.any(String) },
      ]);
      expect(h.refunds).toEqual([{ amount: rail.cost, action: rail.refundAction }]);
      expect(h.voids).toHaveLength(1);
    });
  }
});
