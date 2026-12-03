/**
 * R5-E05 — /api/transcribe + /api/transcribe-url: a charge's
 * idempotency key must not survive its own failure refund.
 *
 * The defect (Stack 1000 Round 5 census, Family E): both rails charge
 * through the shared helper chargeForTranscription under a stable
 * (user, endpoint, intent) key; the shared refund helper
 * refundTranscription refunded with plain refundCredits and never
 * voided the key, so a retry of the same transcription re-entered
 * the charge, was suppressed as a replay, and the paid provider ran
 * for net 0 VB. One fix site (the shared helper) covers both rails.
 *
 * The fix follows the in-tree void pattern (avatar-presenter /
 * mastering / theme-packs): once the failure refund lands,
 * refundTranscription calls voidChargeIdempotencyKey on the charge
 * key the charge helper now hands back. Pinned here over real HTTP
 * against the real router, credits faked at the module seam (the
 * fake models the real contract: a second charge under a landed key
 * is suppressed; voiding frees the key), provider seams stubbed:
 *   1. /transcribe: charge → provider failure → refund → retry
 *      CHARGES AGAIN and delivers;
 *   2. /transcribe-url: same leg through the timed seam;
 *   3. replay-safe: a successful transcription retried with no
 *      intervening failure charges ONCE;
 *   4. insufficient-funds retry after a refunded failure answers a
 *      clean 402 — no provider call, no partial charge.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "crypto";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "user-transcribe-retry-charge";

const h = vi.hoisted(() => ({
  balance: 0,
  userCredits: 0,
  deductions: [] as Array<{ userId: string; cost: number; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number }>,
  voided: [] as string[],
  chargedKeys: new Set<string>(),
  plainCalls: 0,
  plainFails: false,
  timedCalls: 0,
  timedFails: false,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = h.userCredits;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  freeAiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/credits", () => {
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
  class CreditsDisabledError extends Error {
    readonly status = 403;
    constructor() {
      super("credits_disabled");
      this.name = "CreditsDisabledError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    CreditsDisabledError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const hash = createHash("sha256")
        .update(typeof intent === "string" ? intent : (JSON.stringify(intent) ?? ""))
        .digest("hex")
        .slice(0, 32);
      return `${scope}:${userId}:${hash}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      _record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      const key = opts?.idempotencyKey ?? null;
      if (key && h.chargedKeys.has(key)) return h.balance; // suppressed replay
      if (h.balance < cost) throw new OutOfCreditsError();
      h.balance -= cost;
      if (key) h.chargedKeys.add(key);
      h.deductions.push({ userId, cost, key });
      return h.balance;
    },
    refundCredits: async (userId: string, amount: number) => {
      h.balance += amount;
      h.refunds.push({ userId, amount });
    },
    voidChargeIdempotencyKey: async (key: string) => {
      h.voided.push(key);
      return h.chargedKeys.delete(key);
    },
  };
});

/* Provider seams: the chunked runners are the paid calls on both
   rails (plain for /transcribe, timed for /transcribe-url). */
vi.mock("../../lib/transcription-chunking", () => ({
  splitAudioIntoChunks: async () => {
    throw new Error("split must not run — the chunked runners are stubbed");
  },
  transcribeAudioPlainChunked: async () => {
    h.plainCalls++;
    if (h.plainFails) throw new Error("plain provider boom");
    return "hello transcript";
  },
  transcribeAudioTimedChunked: async () => {
    h.timedCalls++;
    if (h.timedFails) throw new Error("timed provider boom");
    return { text: "timed hello", segments: [], words: [], duration: 3, language: "en" };
  },
}));

/* Server-side duration probe: a 60 s song prices at the 100 VB base. */
vi.mock("../../lib/transcription-pricing", () => ({
  probeAudioDurationSeconds: async () => 60,
  transcribeCreditCost: (durationSeconds: number | null) => {
    if (durationSeconds === null || durationSeconds <= 300) return 100;
    return 100 + 20 * Math.ceil((durationSeconds - 300) / 60);
  },
}));

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    audio: { transcriptions: { create: async () => ({ text: "unused" }) } },
  }),
  getPlainTranscribeModel: () => "gpt-transcribe",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

/* Storage fetch for /transcribe-url: HEAD + GET serve a tiny song. */
vi.mock("../../lib/safe-fetch", () => ({
  fetchPublicUrl: async (_url: string, init?: { method?: string }) => {
    const headers = {
      get: (name: string) =>
        name.toLowerCase() === "content-length"
          ? "8"
          : name.toLowerCase() === "content-type"
            ? "audio/mpeg"
            : null,
    };
    if ((init?.method ?? "GET").toUpperCase() === "HEAD") {
      return { ok: true, status: 200, headers };
    }
    return {
      ok: true,
      status: 200,
      headers,
      arrayBuffer: async () => new ArrayBuffer(8),
    };
  },
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

import transcribeRouter from "../transcribe";

let server: ReturnType<typeof express.application.listen>;
let base = "";

const AUDIO_URL = "https://storage.example.test/audio/song.mp3";

async function postUpload(): Promise<{ status: number; json: any }> {
  const form = new FormData();
  form.append("audio", new Blob([Buffer.from("fake-audio-bytes")], { type: "audio/mpeg" }), "song.mp3");
  const res = await fetch(`${base}/transcribe`, { method: "POST", body: form });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function postUrl(): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}/transcribe-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audioUrl: AUDIO_URL }),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  process.env["SUPABASE_URL"] = "https://storage.example.test";
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(transcribeRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.balance = 1_000;
  h.userCredits = 100_000;
  h.deductions = [];
  h.refunds = [];
  h.voided = [];
  h.chargedKeys = new Set();
  h.plainCalls = 0;
  h.plainFails = false;
  h.timedCalls = 0;
  h.timedFails = false;
});

describe("R5-E05 — transcribe retry after a refunded failure", () => {
  it("/transcribe: charge → failure → refund → retry CHARGES AGAIN and delivers", async () => {
    h.plainFails = true;
    const first = await postUpload();
    expect(first.status).toBe(500);
    expect(h.deductions).toHaveLength(1);
    expect(h.refunds).toEqual([{ userId: USER, amount: 100 }]);
    expect(h.balance).toBe(1_000);
    expect(h.voided).toEqual([h.deductions[0]!.key]);
    expect(h.chargedKeys.has(h.deductions[0]!.key!)).toBe(false);

    h.plainFails = false;
    const retry = await postUpload();
    expect(retry.status).toBe(200);
    expect(retry.json?.transcript).toBe("hello transcript");
    expect(h.deductions).toHaveLength(2);
    expect(h.deductions[1]!.key).toBe(h.deductions[0]!.key);
    expect(h.balance).toBe(900);
    expect(h.plainCalls).toBe(2);
  });

  it("/transcribe-url: charge → failure → refund → retry CHARGES AGAIN and delivers", async () => {
    h.timedFails = true;
    const first = await postUrl();
    expect(first.status).toBe(500);
    expect(h.deductions).toHaveLength(1);
    expect(h.deductions[0]!.key).toMatch(/^transcribe-url:/);
    expect(h.refunds).toEqual([{ userId: USER, amount: 100 }]);
    expect(h.balance).toBe(1_000);
    expect(h.voided).toEqual([h.deductions[0]!.key]);

    h.timedFails = false;
    const retry = await postUrl();
    expect(retry.status).toBe(200);
    expect(retry.json?.transcript).toBe("timed hello");
    expect(h.deductions).toHaveLength(2);
    expect(h.balance).toBe(900);
    expect(h.timedCalls).toBe(2);
  });

  it("replay-safe: a successful transcription retried with no failure charges once", async () => {
    const first = await postUpload();
    const second = await postUpload();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(h.deductions).toHaveLength(1);
    expect(h.refunds).toHaveLength(0);
    expect(h.voided).toHaveLength(0);
    expect(h.balance).toBe(900);
  });

  it("insufficient-funds retry after a refunded failure answers a clean 402", async () => {
    h.plainFails = true;
    const first = await postUpload();
    expect(first.status).toBe(500);
    expect(h.balance).toBe(1_000);

    h.balance = 50;
    h.userCredits = 50;
    h.plainFails = false;
    const retry = await postUpload();
    expect(retry.status).toBe(402);
    expect(retry.json?.error).toBe("out_of_credits");
    expect(retry.json?.required).toBe(100);
    expect(h.deductions).toHaveLength(1);
    expect(h.plainCalls).toBe(1); // no provider call on the 402
    expect(h.balance).toBe(50);
  });
});
