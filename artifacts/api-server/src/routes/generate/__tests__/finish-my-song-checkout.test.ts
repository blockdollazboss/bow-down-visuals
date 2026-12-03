/**
 * POST /api/finish-my-song/complete — the checkout (S1000-R3-E07).
 *
 * Finishing a song spends 400 Visual Bucs, but no test ever called
 * this checkout — only a static registry pin and a provider-payload
 * source-text test touched the file. Pinned here against the REAL
 * router (real multer multipart upload) with the house money-test
 * pattern: a fake credits ledger with the real chargeCredits
 * contract (idempotency-key dedupe, OutOfCreditsError), the real
 * CA-6 replay guard over a fake stored-results rail, a stubbed
 * ffmpeg transcode, stubbed melody analysis, a stubbed OpenAI
 * songwriter and stubbed ElevenLabs compose seams (no network,
 * no provider spend):
 *   - success charges 400 exactly once and returns the song URL +
 *     creditsUsed/creditsRemaining;
 *   - a retry of the same upload is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → standard 402, no charge, no compose;
 *   - a charge that refuses mid-flight → 402, no charge, no compose;
 *   - a failed compose refunds the charge in full (plain
 *     refundCredits + key void, this rail's real refund path).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

const testState = vi.hoisted(() => ({
  userId: "user-finish-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  composeCalls: 0,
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

/* ffmpeg transcode (promisified execFile): writes a dummy MP3 to
   the output path (the last argv element) so the route's readFile
   lands. */
vi.mock("child_process", () => ({
  execFile: (
    _file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    writeFileSync(args[args.length - 1]!, Buffer.from("fake-demo-mp3"));
    cb(null, { stdout: "", stderr: "" });
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  lyrics: "[Verse 1]\nWe started in a garage light\n[Chorus]\nNow we finish what we started",
                  arrangement: "Drums in at the chorus; stacked harmonies on the hook.",
                }),
              },
            },
          ],
        }),
      },
    },
  }),
}));

vi.mock("../../../lib/melody-analysis", () => ({
  analyzeMelody: async () => ({
    tempoBpm: 120,
    keyEstimate: "C major",
    durationSec: 30,
    noteCount: 42,
    pitchConfidence: 0.9,
    confidence: "high",
  }),
}));

/* ElevenLabs compose seams (the route's own hum-to-song helpers):
   no conditioning support on this fake account, so the rail takes
   its honest text-reference path via composeTextPrompt. */
vi.mock("../hum-to-song", () => ({
  uploadHumForConditioning: async () => null,
  composeWithConditioning: async () => null,
  composeTextPrompt: async () => {
    providerState.composeCalls++;
    if (providerState.fails) throw new Error("elevenlabs down");
    return Buffer.from("fake-finished-song");
  },
}));

vi.mock("../../../lib/r2-client", () => ({
  r2Upload: async () => {},
  r2PublicUrl: (key: string) => `https://r2.example.test/${key}`,
}));

vi.mock("../../../lib/library-song", () => ({
  librarySongTitle: () => "Finished Song",
  recordLibrarySong: async () => "lib-song-1",
}));

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../../lib/logger", () => ({
  logger: { error: () => {}, info: () => {}, warn: () => {} },
}));

vi.mock("../../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => null,
}));

import finishMySongRouter from "../finish-my-song";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  process.env["ELEVENLABS_API_KEY"] = "test-key-not-real";
  const app = express();
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(finishMySongRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  delete process.env["ELEVENLABS_API_KEY"];
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.composeCalls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

async function postFinish(): Promise<{ status: number; json: any }> {
  const form = new FormData();
  form.append("demo", new Blob([Buffer.from("rough-demo-audio-bytes")], { type: "audio/mpeg" }), "demo.mp3");
  form.append("notes", "Needs a chorus and a bridge.");
  const res = await fetch(`${baseUrl}/finish-my-song/complete`, {
    method: "POST",
    body: form,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /finish-my-song/complete charges the displayed 400 VB", () => {
  it("charges 400 once and returns the finished song + creditsRemaining", async () => {
    testState.userId = "user-finish-ok";
    const res = await postFinish();
    expect(res.status).toBe(200);
    expect(res.json?.songUrl).toMatch(/^https:\/\/r2\.example\.test\/audio-stems\/user-finish-ok\/generated\//);
    expect(res.json?.creditsUsed).toBe(400);
    expect(res.json?.creditsRemaining).toBe(100_000 - 400);
    expect(res.json?.influence).toBe("text-reference");
    expect(res.json?.lyrics).toContain("[Chorus]");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-finish-ok",
      cost: 400,
      action: "Finish My Song",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^finish-my-song:user-finish-ok:/);
    expect(providerState.composeCalls).toBe(1);
  });

  it("a retry of the same upload is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-finish-retry";
    const first = await postFinish();
    const second = await postFinish();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 400);
    expect(providerState.composeCalls).toBe(1);
  });

  it("insufficient balance → standard 402, no charge, no compose", async () => {
    testState.userId = "user-finish-broke";
    testState.userCredits = 100;
    const res = await postFinish();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe("Not enough Visual Bucs — Finish My Song costs 400 Visual Bucs.");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.composeCalls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no compose", async () => {
    testState.userId = "user-finish-refused";
    creditState.failMode = "out_of_credits";
    const res = await postFinish();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.message).toBe("Not enough Visual Bucs — Finish My Song costs 400 Visual Bucs.");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.composeCalls).toBe(0);
  });

  it("a failed compose refunds the charge in full", async () => {
    testState.userId = "user-finish-fail";
    providerState.fails = true;
    const res = await postFinish();
    expect(res.status).toBe(502);
    expect(res.json?.refunded).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-finish-fail", amount: 400 });
    expect(creditState.balance).toBe(100_000);
  });
});
