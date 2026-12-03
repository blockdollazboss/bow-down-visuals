/**
 * POST /api/podcast/multiply — the checkout (S1000-R4-E30).
 *
 * The Podcast Multiplier spends 300 Visual Bucs, but no test ever
 * called this checkout — the podcast-intro / multiplier helper
 * tests never drive the route. Pinned here against the REAL router
 * with the house money-test pattern: a fake credits ledger with
 * the real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), the real replay guard over a fake
 * stored-results rail, stubbed download / upload / AI seams, the
 * REAL ffmpeg short-cut + audiogram render, and a stubbed
 * duration probe (10 s episode) so the kit build stays fast:
 *   - success charges 300 exactly once and returns the kit;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free — no second kit build);
 *   - insufficient balance → 402 from the pre-check, no charge,
 *     no download;
 *   - a charge that refuses mid-flight → 402, no charge, no kit;
 *   - a failed kit build refunds the charge in full (guaranteed).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const execFileAsync = promisify(execFile);

const testState = vi.hoisted(() => ({
  userId: "user-multiply-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  downloads: 0,
  uploads: 0,
  imageCalls: 0,
  fails: false,
  episodeBytes: null as Buffer | null,
  coverB64: "" as string,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  failMode: null as null | "out_of_credits",
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
    this.failMode = null;
  },
}));

const storedState = vi.hoisted(() => ({
  results: new Map<string, Record<string, unknown>>(),
  reset() {
    this.results.clear();
  },
}));

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    req.userCredits = testState.userCredits;
    next();
  },
}));

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
  generationLimiter: (_req: any, _res: any, next: any) => next(),
  freeAiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  class LedgerWriteError extends Error {
    readonly status = 500;
    constructor() {
      super("ledger_write_failed");
      this.name = "LedgerWriteError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const s = typeof intent === "string" ? intent : (JSON.stringify(intent) ?? "");
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      return `${scope}:${userId}:h${h}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      if (creditState.failMode === "out_of_credits") throw new OutOfCreditsError();
      const key = opts?.idempotencyKey ?? null;
      if (key && creditState.chargedKeys.has(key)) return creditState.balance;
      if (creditState.balance < cost) throw new OutOfCreditsError();
      creditState.balance -= cost;
      if (key) creditState.chargedKeys.add(key);
      creditState.deductions.push({ userId, cost, action: record.action, key });
      return creditState.balance;
    },
    refundCredits: async (userId: string, amount: number, record: { action: string }) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
    },
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
      if (opts?.idempotencyKey) creditState.chargedKeys.delete(opts.idempotencyKey);
      return true;
    },
    voidChargeIdempotencyKey: async (key?: string) => {
      if (key) creditState.chargedKeys.delete(key);
      return true;
    },
  };
});

vi.mock("../../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: "The host walks through the whole rollout, song by song." } }],
        }),
      },
    },
    images: {
      generate: async () => {
        providerState.imageCalls++;
        if (providerState.fails) throw new Error("provider down");
        return { data: [{ b64_json: providerState.coverB64 }] };
      },
    },
  }),
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => {
    providerState.uploads++;
    return `supabase://media/${objectName}`;
  },
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
}));

vi.mock("../../../lib/transcription", () => ({
  transcribeAudioTimed: async () => ({ segments: [], text: "", duration: 0 }),
}));

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    providerState.downloads++;
    const bytes = providerState.episodeBytes;
    if (!bytes) {
      return { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "audio/mpeg" }),
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    };
  },
}));

/* The probe is stubbed to a 12 s episode so the REAL ffmpeg kit
   build (short cut + audiogram) stays inside the test budget; the
   episode file itself is a real 15 s mp3 so every cut is genuine. */
vi.mock("../podcast", () => ({
  probeDurationSeconds: async () => 12,
  formatTimestamp: (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  },
}));

import podcastMultiplierRouter from "../podcast-multiplier";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "multiply-fixture-"));
  const episodePath = join(fixtureDir, "episode.mp3");
  await execFileAsync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=15",
    "-c:a", "libmp3lame", "-b:a", "128k", episodePath,
  ]);
  providerState.episodeBytes = await readFile(episodePath);
  const coverPath = join(fixtureDir, "cover.png");
  await execFileAsync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=0xC9A84C:s=256x256:d=0.1", "-frames:v", "1", coverPath,
  ]);
  providerState.coverB64 = (await readFile(coverPath)).toString("base64");

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(podcastMultiplierRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
}, 120_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.downloads = 0;
  providerState.uploads = 0;
  providerState.imageCalls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

const BODY = {
  episodeAudioUrl: "https://example.test/episode.mp3",
  title: "Rollout Diaries Ep. 1",
  description: "Breaking down the album rollout.",
  /* The long opening sentence starts at 0s and spans most of the
     12 s episode, so the moment picker finds one full-length
     window (windows under 10 s are rejected by the route). */
  transcript:
    "Welcome back to the show today we break down the entire album rollout step by step from the first teaser post to the sold out tour dates and everything that happened in between. " +
    "Then the single dropped early. " +
    "Finally we share what is next.",
};

async function postMultiply(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/podcast/multiply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /podcast/multiply charges the displayed 300 VB", () => {
  it("charges 300 once and returns the publish kit", async () => {
    testState.userId = "user-multiply-ok";
    const res = await postMultiply(BODY);
    expect(res.status).toBe(200);
    expect(typeof res.json?.kitId).toBe("string");
    expect(res.json?.shorts).toHaveLength(1);
    expect(typeof res.json?.shorts[0]?.audiogramUrl).toBe("string");
    expect(res.json?.creditsUsed).toBe(300);
    expect(res.json?.creditsRemaining).toBe(100_000 - 300);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-multiply-ok",
      cost: 300,
      action: "Podcast Multiplier",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^podcast-multiplier:/);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.uploads).toBe(3);
  }, 300_000);

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-multiply-retry";
    const first = await postMultiply(BODY);
    const second = await postMultiply(BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.imageCalls).toBe(1);
  }, 300_000);

  it("insufficient balance → 402 from the pre-check, no charge, no download", async () => {
    testState.userId = "user-multiply-broke";
    testState.userCredits = 100;
    const res = await postMultiply(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.downloads).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no kit build", async () => {
    testState.userId = "user-multiply-refused";
    creditState.failMode = "out_of_credits";
    const res = await postMultiply(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.imageCalls).toBe(0);
  });

  it("a failed kit build refunds the charge in full", async () => {
    testState.userId = "user-multiply-fail";
    providerState.fails = true;
    const res = await postMultiply(BODY);
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-multiply-fail", amount: 300 });
    expect(creditState.balance).toBe(100_000);
  });
});
