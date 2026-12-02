/**
 * POST /api/rate-my-mix/analyze — the checkout (S1000-R2-E04).
 *
 * Rating a mix spends 100 Visual Bucs, but no test ever called this
 * checkout — only static registry pins asserted the price. Pinned
 * here against the REAL router with the house money-test pattern
 * (subtitle-styler-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, a stubbed ffmpeg
 * (writes a real PCM file so the measurement math runs) and a stubbed
 * OpenAI coach (no network, no provider spend):
 *   - success charges 100 exactly once and returns measurements +
 *     notes + creditsRemaining;
 *   - a retry of the same bounce is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → standard 402, no charge, no ffmpeg run;
 *   - a charge that refuses mid-flight → 402, no charge, no ffmpeg run;
 *   - a failed measurement refunds the charge in full;
 *   - a failed coach call refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

const testState = vi.hoisted(() => ({
  userId: "user-mix-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
}));

const ffmpegState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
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

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.calls++;
          if (providerState.fails) throw new Error("provider down");
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    notes: [
                      "True peak -1.0 dBTP is fine, but integrated -14.0 LUFS is quiet for streaming — raise the body 2 dB before the limiter.",
                      "Sample peak -6.0 dBFS leaves headroom; no clipping found.",
                    ],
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

/* ffmpeg (promisified execFile — the mock has no custom promisify, so
   the generic promisify resolves with the callback's first success
   value: pass it the { stdout, stderr } object the real promisified
   execFile resolves with): every call reports a clean EBU R128
   summary; the PCM decode call also writes one second of stereo
   f32le samples to its output path so the route's sample-level math
   runs on real bytes. */
vi.mock("child_process", () => ({
  execFile: (
    _file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    ffmpegState.calls++;
    if (ffmpegState.fails) {
      cb(new Error("ffmpeg boom"));
      return;
    }
    if (args.includes("pcm_f32le")) {
      const pcmPath = args[args.length - 1]!;
      const frames = 44100;
      const buf = Buffer.alloc(frames * 8);
      for (let i = 0; i < frames; i++) {
        buf.writeFloatLE(0.5, i * 8);
        buf.writeFloatLE(-0.5, i * 8 + 4);
      }
      writeFileSync(pcmPath, buf);
    }
    cb(null, { stdout: "", stderr: "I: -14.0 LUFS\nPeak: -1.0 dBFS\n" });
  },
}));

import rateMyMixRouter from "../rate-my-mix";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(rateMyMixRouter);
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
  providerState.calls = 0;
  providerState.fails = false;
  ffmpegState.calls = 0;
  ffmpegState.fails = false;
  testState.userCredits = 100_000;
});

async function postMix(genre = "trap"): Promise<{ status: number; json: any }> {
  const form = new FormData();
  form.append("mix", new File([Buffer.from("fake-audio-bytes")], "mix.mp3", { type: "audio/mpeg" }));
  form.append("genre", genre);
  const res = await fetch(`${baseUrl}/rate-my-mix/analyze`, { method: "POST", body: form });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /rate-my-mix/analyze charges the displayed 100 VB", () => {
  it("charges 100 once and returns measurements + notes + creditsRemaining", async () => {
    testState.userId = "user-mix-ok";
    const res = await postMix();
    expect(res.status).toBe(200);
    expect(res.json?.measurements?.integratedLufs).toBe(-14);
    expect(res.json?.measurements?.truePeakDb).toBe(-1);
    expect(res.json?.notes).toHaveLength(2);
    expect(res.json?.creditsUsed).toBe(100);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-mix-ok",
      cost: 100,
      action: "Rate My Mix",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^rate-my-mix:user-mix-ok:/);
    expect(ffmpegState.calls).toBeGreaterThan(0);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same bounce is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-mix-retry";
    const first = await postMix();
    const second = await postMix();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no ffmpeg run", async () => {
    testState.userId = "user-mix-broke";
    testState.userCredits = 50;
    const res = await postMix();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(ffmpegState.calls).toBe(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no ffmpeg run", async () => {
    testState.userId = "user-mix-refused";
    creditState.failMode = "out_of_credits";
    const res = await postMix();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(ffmpegState.calls).toBe(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed measurement refunds the charge in full", async () => {
    testState.userId = "user-mix-measure-fail";
    ffmpegState.fails = true;
    const res = await postMix();
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-mix-measure-fail", amount: 100 });
    expect(creditState.balance).toBe(100_000);
  });

  it("a failed coach call refunds the charge in full", async () => {
    testState.userId = "user-mix-coach-fail";
    providerState.fails = true;
    const res = await postMix();
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-mix-coach-fail", amount: 100 });
    expect(creditState.balance).toBe(100_000);
  });
});
