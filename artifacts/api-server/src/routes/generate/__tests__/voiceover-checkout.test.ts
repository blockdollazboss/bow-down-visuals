/**
 * POST /api/voiceover/generate — the checkout (S1000-R4-E03).
 *
 * The voiceover rail charges 200 Visual Bucs per billable minute,
 * but voiceover.test.ts only ever asserted the per-minute constant
 * and prompt helpers — the route itself was never driven. Pinned
 * here against the REAL router with the house money-test pattern:
 * a fake credits ledger with the real chargeCredits contract, the
 * REAL CA-6 replay guard over a fake stored-results rail, and a
 * stubbed ElevenLabs TTS call (global fetch):
 *   - a one-minute script charges 200 exactly once;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free, no second TTS call);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a provider failure refunds the charge in full (guaranteed
 *     refund, key voided) and the retry charges fresh.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-vo-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  ttsCalls: 0,
  uploads: 0,
  fails: false,
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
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
    req.userCredits = creditState.balance;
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

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => {
    providerState.uploads++;
    return `storage://${objectName}`;
  },
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
}));

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

import voiceoverRouter from "../voiceover";
import { __resetCa6ReplayCache } from "../ca6-replay-guard";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  process.env["ELEVENLABS_API_KEY"] = "test-key";
  /* The route calls the ElevenLabs TTS API through the global
     fetch — answer it here; the harness's own calls go to the
     real fetch. */
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (url.startsWith("https://api.elevenlabs.io/")) {
      providerState.ttsCalls++;
      if (providerState.fails) {
        return new Response("provider down", { status: 500 });
      }
      return new Response(new Uint8Array([5, 4, 3, 2, 1]), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      });
    }
    return realFetch(input as any, init as any);
  }) as typeof fetch;

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(voiceoverRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  __resetCa6ReplayCache();
  providerState.ttsCalls = 0;
  providerState.uploads = 0;
  providerState.fails = false;
  testState.userId = "user-vo-ok";
});

/* Ten words ≈ 4 seconds at 150 wpm → one billable minute → 200 VB. */
const VO_BODY = {
  script: "Welcome back to the channel, today we break it down.",
  voiceId: "voice-abc",
  emotion: "conversational",
  format: "mp3",
  speed: 1.0,
};

async function postVoiceover(body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/voiceover/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /api/voiceover/generate charges the displayed 200 VB per minute", () => {
  it("charges 200 once for a one-minute script and returns the audio", async () => {
    const res = await postVoiceover(VO_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.creditsUsed).toBe(200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(typeof res.json?.audioUrl).toBe("string");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-vo-ok",
      cost: 200,
      action: "AI Voiceover",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^voiceover:user-vo-ok:/);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.ttsCalls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    const first = await postVoiceover(VO_BODY);
    const second = await postVoiceover(VO_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.ttsCalls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    creditState.balance = 100;
    const res = await postVoiceover(VO_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.creditsRequired).toBe(200);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.ttsCalls).toBe(0);
  });

  it("a provider failure refunds the charge in full, and the retry charges fresh", async () => {
    providerState.fails = true;
    const res = await postVoiceover(VO_BODY);
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-vo-ok", amount: 200 });
    expect(creditState.balance).toBe(100_000);

    providerState.fails = false;
    const retry = await postVoiceover(VO_BODY);
    expect(retry.status).toBe(200);
    expect(retry.json?.replayed).toBeUndefined();
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.balance).toBe(100_000 - 200);
  });
});
