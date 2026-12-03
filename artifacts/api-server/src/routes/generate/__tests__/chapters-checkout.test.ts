/**
 * POST /api/chapters — the checkout (S1000-R3-E01).
 *
 * Auto-chaptering a video spends 150 Visual Bucs, but no test ever
 * called this checkout — only an SSRF-wiring source-text test and
 * operator-knowledge mentions touched the file. Pinned here
 * against the REAL router with the house money-test pattern
 * (text-animator-checkout.test.ts): a fake credits ledger with
 * the real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), the real CA-6 replay guard over a fake
 * stored-results rail, a stubbed download, stubbed ffmpeg/ffprobe
 * (fixed duration, canned silence breaks, dummy audio extract),
 * a stubbed transcription rail and a stubbed OpenAI client
 * (no network, no provider spend):
 *   - success charges 150 exactly once and returns the chapters +
 *     creditsRemaining;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → standard 402, no charge, no ffmpeg run;
 *   - a charge that refuses mid-flight → 402, no charge, no ffmpeg run;
 *   - a failed run refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

const testState = vi.hoisted(() => ({
  userId: "user-chapters-ok" as string | null,
  userCredits: 100_000 as number,
}));

const ffmpegState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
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

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => ({
    ok: true,
    arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
  }),
}));

/* ffmpeg / ffprobe (promisified execFile): ffprobe reports a
   180 s video; the silencedetect pass answers on stderr with two
   canned silence breaks (chapters start at 44 s and 95 s); the
   audio-extract pass writes a dummy MP3 so transcription lands. */
vi.mock("child_process", () => ({
  execFile: (
    file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    ffmpegState.calls++;
    if (ffmpegState.fails) {
      cb(new Error("ffmpeg boom"));
      return;
    }
    if (file === "ffprobe") {
      cb(null, { stdout: "180\n", stderr: "" });
      return;
    }
    if (args.some((a) => a.includes("silencedetect"))) {
      cb(null, {
        stdout: "",
        stderr: [
          "[silencedetect] silence_start: 40.0",
          "[silencedetect] silence_end: 44.0 | silence_duration: 4.0",
          "[silencedetect] silence_start: 90.0",
          "[silencedetect] silence_end: 95.0 | silence_duration: 5.0",
        ].join("\n"),
      });
      return;
    }
    writeFileSync(args[args.length - 1]!, Buffer.from("fake-chapter-audio"));
    cb(null, { stdout: "", stderr: "" });
  },
}));

vi.mock("../../../lib/transcription", () => ({
  transcribeAudioTimed: async () => ({
    segments: [
      { start: 1, end: 5, text: "Welcome to the video." },
      { start: 45, end: 50, text: "Now the middle section." },
      { start: 96, end: 100, text: "The big finale." },
    ],
  }),
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  LOW_REASONING_PARAMS: {},
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.calls++;
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    titles: ["Intro", "Middle Section", "Finale"],
                  }),
                },
              },
            ],
          };
        },
      },
    },
  }),
}));

import chaptersRouter from "../chapters";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(chaptersRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  ffmpegState.calls = 0;
  ffmpegState.fails = false;
  providerState.calls = 0;
  testState.userCredits = 100_000;
});

const CHAPTERS_BODY = { videoUrl: "https://videos.example.test/long.mp4" };

async function postChapters(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/chapters`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /chapters charges the displayed 150 VB", () => {
  it("charges 150 once and returns the chapters + creditsRemaining", async () => {
    testState.userId = "user-chapters-ok";
    const res = await postChapters(CHAPTERS_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.chapters).toEqual([
      { startTime: 0, title: "Intro" },
      { startTime: 44, title: "Middle Section" },
      { startTime: 95, title: "Finale" },
    ]);
    expect(res.json?.creditsRemaining).toBe(100_000 - 150);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-chapters-ok",
      cost: 150,
      action: "Video Chapters",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^chapters:user-chapters-ok:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-chapters-retry";
    const first = await postChapters(CHAPTERS_BODY);
    const second = await postChapters(CHAPTERS_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 150);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no ffmpeg run", async () => {
    testState.userId = "user-chapters-broke";
    testState.userCredits = 50;
    const res = await postChapters(CHAPTERS_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe("Not enough Visual Bucs. Buy more Visual Bucs to keep creating.");
    expect(creditState.deductions).toHaveLength(0);
    expect(ffmpegState.calls).toBe(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no ffmpeg run", async () => {
    testState.userId = "user-chapters-refused";
    creditState.failMode = "out_of_credits";
    const res = await postChapters(CHAPTERS_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(ffmpegState.calls).toBe(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed run refunds the charge in full", async () => {
    testState.userId = "user-chapters-fail";
    ffmpegState.fails = true;
    const res = await postChapters(CHAPTERS_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("Chapter detection failed.");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-chapters-fail", amount: 150 });
    expect(creditState.balance).toBe(100_000);
  });
});
