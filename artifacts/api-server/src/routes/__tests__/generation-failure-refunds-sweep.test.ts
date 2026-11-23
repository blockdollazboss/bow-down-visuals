/**
 * generation-failure-refunds-sweep.test.ts — W2-30 (Stack 50 Wave 2):
 * PER-RAIL failure-refund sweep for the ten generate rails the
 * two-rail generation-failure-refunds.test.ts suite does not mount:
 * video-dub, bg-music, podcast-intro, auto-captions, hook-analyzer,
 * ai-coach, aspect-convert, translate-captions, upscale-image and
 * video-to-shorts (smart-clips render).
 *
 * Same house pattern as generation-failure-refunds.test.ts /
 * refund-gaps-media.test.ts: the REAL routers run over HTTP, the
 * provider/tool layer is stubbed to fail AFTER the charge, and the
 * credit rail is captured. For every rail the sweep pins:
 *   (a) a refund of the EXACT charged amount — the rail's real ruled
 *       price (FE registry artifacts/bow-down-visuals/src/lib/
 *       credit-costs.ts where it carries the rail, otherwise the
 *       rail's own price constant, which the registry mirrors);
 *   (b) exactly ONE refund — no double-refund;
 *   (c) the charge's idempotency key voided exactly once, so a
 *       genuine retry re-charges instead of running free.
 *
 * The credits mock mirrors the real lib/credits contract faithfully:
 * refundCreditsGuaranteed records ONE refund and voids the key it
 * was handed (rails that call it without a key void manually when
 * it returns true — both shapes land in the same `voids` capture).
 *
 * Provider failure is driven per rail at its first post-charge
 * provider/tool call: direct fetch providers (OpenAI chat,
 * ElevenLabs TTS, the in-house music pipeline) answer HTTP 500,
 * the OpenAI client stub throws (ai-coach), and ffmpeg/ffprobe
 * (child_process execFile) fails for the media rails.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  charges: [] as Array<{ amount: number; action?: string; key?: string | null }>,
  refunds: [] as Array<{ amount: number; action?: string }>,
  voids: [] as string[],
  execCalls: 0,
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
    /* Faithful copy of the real key helper (same as the parent suite). */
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
    /* Mirror of the real guaranteed helper against this fake rail:
       one refund attempt lands, then the handed key (if any) voids. */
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

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          throw new Error("provider down");
        },
      },
    },
    images: {
      generate: async () => {
        throw new Error("provider down");
      },
    },
  }),
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: vi.fn(async () => "storage-ref"),
  refreshSupabaseStorageUrl: vi.fn(async (ref: string) => `https://cdn.example/${ref}`),
}));

vi.mock("../../lib/transcription", () => ({
  transcribeAudioTimed: vi.fn(async () => {
    throw new Error("transcription provider down");
  }),
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}));

/* ffmpeg / ffprobe fail for every media rail — the post-charge tool
   failure that drives aspect-convert, auto-captions, upscale-image,
   video-dub (probe) and smart-clips (render) into their refund exits. */
vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    execFile: (_file: string, _args: string[], options: unknown, callback?: unknown) => {
      const cb = (typeof options === "function" ? options : callback) as (
        err: Error | null,
        stdout: string,
        stderr: string,
      ) => void;
      h.execCalls += 1;
      cb(new Error("ffmpeg/ffprobe failed (mocked tool failure)"), "", "");
    },
  };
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
import videoDubRouter from "../generate/video-dub";
import bgMusicRouter from "../generate/bg-music";
import podcastIntroRouter from "../generate/podcast-intro";
import autoCaptionsRouter from "../generate/auto-captions";
import hookAnalyzerRouter from "../generate/hook-analyzer";
import aiCoachRouter from "../generate/ai-coach";
import aspectConvertRouter from "../generate/aspect-convert";
import translateCaptionsRouter from "../generate/translate-captions";
import upscaleImageRouter from "../generate/upscale-image";
import videoToShortsRouter from "../generate/video-to-shorts";
import { __resetCa6ReplayCache } from "../generate/ca6-replay-guard";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

/* Provider fetch stub: every provider endpoint fails with HTTP 500;
   source-media downloads succeed with a tiny fake body (the media
   rails then fail at ffmpeg/ffprobe, still after the charge). */
function providerFetch(url: unknown): Promise<Response> {
  const u = String(url);
  if (u.startsWith(baseUrl)) return realFetch(url as any);
  if (
    u.includes("api.openai.com") ||
    u.includes("api.elevenlabs.io") ||
    u.includes("generate-music-audio")
  ) {
    return Promise.resolve(new Response("provider down", { status: 500 }));
  }
  return Promise.resolve(new Response(Buffer.from("fake-media-bytes"), { status: 200 }));
}

beforeAll(async () => {
  process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || "test-key";
  process.env.ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || "test-key";
  const app = express();
  app.use(express.json());
  app.use(videoDubRouter);
  app.use(bgMusicRouter);
  app.use(podcastIntroRouter);
  app.use(autoCaptionsRouter);
  app.use(hookAnalyzerRouter);
  app.use(aiCoachRouter);
  app.use(aspectConvertRouter);
  app.use(translateCaptionsRouter);
  app.use(upscaleImageRouter);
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
  h.execCalls = 0;
  storedRows.clear();
  __resetCa6ReplayCache();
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

async function postUpscaleImage(): Promise<{ status: number; json: any }> {
  const form = new FormData();
  form.append("scale", "2x");
  form.append("image", new Blob([Buffer.from("fake-png-bytes")], { type: "image/png" }), "photo.png");
  const res = await realFetch(`${baseUrl}/upscale/image`, { method: "POST", body: form });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

interface RailCase {
  rail: string;
  cost: number;
  chargeAction: string;
  refundAction: string;
  expectedStatus: number;
  run: () => Promise<{ status: number; json: any }>;
}

const RAILS: RailCase[] = [
  {
    rail: "video-dub — POST /dub-video",
    cost: 500, // DUB_COST, routes/generate/video-dub.ts (500 VB)
    chargeAction: "Video Dubbing (Spanish)",
    refundAction: "Video Dubbing — Refund",
    expectedStatus: 500,
    run: () => post("/dub-video", { videoUrl: "https://media.example/input.mp4", targetLanguage: "es" }),
  },
  {
    rail: "bg-music — POST /bg-music",
    cost: 400, // BG_MUSIC_COST, routes/generate/bg-music.ts (400 VB)
    chargeAction: "Background Music",
    refundAction: "Background Music — Refund",
    expectedStatus: 500,
    run: () => post("/bg-music", { mood: "chill" }),
  },
  {
    rail: "podcast-intro — POST /podcast-intro",
    cost: 300, // PODCAST_INTRO_COST + registry /api/podcast-intro = 300
    chargeAction: "Podcast Intro",
    refundAction: "Podcast Intro — Refund",
    expectedStatus: 500,
    run: () =>
      post("/podcast-intro", { podcastName: "My Show", hostName: "Host", tagline: "A great show" }),
  },
  {
    rail: "auto-captions — POST /auto-captions",
    cost: 300, // AUTO_CAPTIONS_COST + registry /api/auto-captions = 300
    chargeAction: "AI Auto-Captions",
    refundAction: "AI Auto-Captions — Refund",
    expectedStatus: 500,
    run: () => post("/auto-captions", { videoUrl: "https://media.example/input.mp4" }),
  },
  {
    rail: "hook-analyzer — POST /analyze-hook",
    cost: 75, // HOOK_ANALYZE_COST + registry /api/analyze-hook = 75
    chargeAction: "Hook Analysis",
    refundAction: "Hook Analysis — Refund",
    expectedStatus: 500,
    run: () => post("/analyze-hook", { transcript: "this is a long enough transcript" }),
  },
  {
    rail: "ai-coach — POST /ai-coach",
    cost: 100, // AI_COACH_CREDITS + registry /api/ai-coach = 100
    chargeAction: "AI Performance Coach",
    refundAction: "AI Performance Coach — Refund (generation failed)",
    expectedStatus: 502,
    run: () => post("/ai-coach", { platform: "tiktok", posts: [{ title: "hello", views: 10 }] }),
  },
  {
    rail: "aspect-convert — POST /convert-aspect",
    cost: 150, // CONVERT_COST, routes/generate/aspect-convert.ts (150 VB)
    chargeAction: "Aspect Ratio Convert",
    refundAction: "Aspect Ratio Convert — Refund",
    expectedStatus: 500,
    run: () => post("/convert-aspect", { videoUrl: "https://media.example/input.mp4", ratio: "9:16" }),
  },
  {
    rail: "translate-captions — POST /translate-captions (2 languages)",
    cost: 100, // TRANSLATE_COST_PER_LANG 50 × 2 + registry /api/translate-captions = 50/lang
    chargeAction: "Caption Translation (2 langs)",
    refundAction: "Caption Translation — Refund",
    expectedStatus: 500,
    run: () =>
      post("/translate-captions", {
        captions: [{ start: 0, end: 1, text: "hello world" }],
        targetLanguages: ["es", "fr"],
      }),
  },
  {
    rail: "upscale-image — POST /upscale/image",
    cost: 300, // UPSCALE_IMAGE_CREDIT_COST + registry /api/upscale/image = 300
    chargeAction: "Image Upscale (2x)",
    refundAction: "Image Upscale — Refund (job failed)",
    expectedStatus: 500,
    run: () => postUpscaleImage(),
  },
  {
    rail: "video-to-shorts — POST /smart-clips (1 approved clip)",
    cost: 200, // SMART_CLIPS_PER_CLIP 200 × 1, routes/generate/video-to-shorts.ts
    chargeAction: "Smart Clips (1)",
    refundAction: "Smart Clips — Refund",
    expectedStatus: 500,
    run: () =>
      post("/smart-clips", {
        videoUrl: "https://media.example/input.mp4",
        clips: [{ startTime: 0, endTime: 10 }],
      }),
  },
];

describe("W2-30 — per-rail generation failure refunds (10-rail sweep)", () => {
  for (const rail of RAILS) {
    it(`${rail.rail}: provider failure refunds the exact ${rail.cost} VB exactly once and voids the charge key`, async () => {
      const { status } = await rail.run();
      expect(status).toBe(rail.expectedStatus);
      // (a) exactly one charge of the exact ruled price…
      expect(h.charges).toHaveLength(1);
      expect(h.charges[0]!.amount).toBe(rail.cost);
      expect(h.charges[0]!.action).toBe(rail.chargeAction);
      expect(h.charges[0]!.key).toBeTruthy();
      // (b) …and exactly one refund of that same amount (no double-refund).
      expect(h.refunds).toEqual([{ amount: rail.cost, action: rail.refundAction }]);
      // (c) the charge's idempotency key voided exactly once.
      expect(h.voids).toEqual([h.charges[0]!.key]);
    });
  }
});
