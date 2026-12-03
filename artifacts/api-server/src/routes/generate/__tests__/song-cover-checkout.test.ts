/**
 * POST /api/song-cover — the checkout (S1000-R4-E01).
 *
 * The cover rail charges 400 Visual Bucs, but no test ever drove the
 * POST — only the GET covers list and source-shape tests existed.
 * Pinned here against the REAL router with the house money-test
 * pattern (reaction-video-checkout.test.ts): a fake credits ledger
 * with the real chargeCredits contract, the real stored-results
 * replay rail over a fake store, a stubbed source download, and a
 * stubbed ElevenLabs music call (global fetch):
 *   - success charges 400 exactly once and returns the cover;
 *   - a retry of the same request is NOT charged twice (durable
 *     replay answers first, free, no second provider call);
 *   - insufficient balance → 402 from the pre-check, no charge, no
 *     download, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge;
 *   - a provider failure refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-cover-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  downloads: 0,
  musicCalls: 0,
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
  fetchPublicUrl: async (_url: string) => {
    providerState.downloads++;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "audio/mpeg" }),
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer as ArrayBuffer,
    };
  },
}));

vi.mock("../../../lib/payment-record", () => ({
  recordGenerationHistory: async () => "hist-cover-1",
  markGenerationHistoryCharged: async () => {},
}));

vi.mock("../../../lib/objectStorage", () => ({
  parseSupabaseStorageRefBucketed: () => null,
  downloadStorageObjectBuffer: async () => null,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
}));

vi.mock("../../../lib/r2-client", () => ({
  r2Upload: async () => {},
  r2PublicUrl: (key: string) => `https://r2.test/${key}`,
  r2Download: async () => Buffer.from([1, 2, 3]),
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const fakeDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
          orderBy: async () => [],
        }),
      }),
    }),
    insert: () => ({
      values: (v: Record<string, unknown>) => ({
        returning: async () => [
          {
            id: "11111111-1111-4111-8111-111111111111",
            title: v["title"],
            audio_url: v["audio_url"],
            source: v["source"],
            parent_song_id: v["parent_song_id"] ?? null,
            created_at: new Date(),
          },
        ],
      }),
    }),
    update: () => ({ set: () => ({ where: async () => [] }) }),
    delete: () => ({ where: async () => [] }),
  };
  return { ...actual, db: fakeDb };
});

import songCoverRouter from "../song-cover";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  process.env["ELEVENLABS_API_KEY"] = "test-key";
  /* The route calls the ElevenLabs music API through the global
     fetch — answer it here; everything else (the harness's own
     calls to the test server) goes to the real fetch. */
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (url.startsWith("https://api.elevenlabs.io/")) {
      providerState.musicCalls++;
      if (providerState.fails) {
        return new Response("provider down", { status: 500 });
      }
      return new Response(new Uint8Array([9, 8, 7, 6]), {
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
  app.use(songCoverRouter);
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
  providerState.downloads = 0;
  providerState.musicCalls = 0;
  providerState.fails = false;
  testState.userId = "user-cover-ok";
});

afterEach(() => {
  testState.userId = "user-cover-ok";
});

const COVER_BODY = {
  audioUrl: "https://example.test/original.mp3",
  stylePreset: "rock-anthem",
  lyrics: "la la la",
};

async function postCover(body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/song-cover`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /api/song-cover charges the displayed 400 VB", () => {
  it("charges 400 once and returns the generated cover", async () => {
    const res = await postCover(COVER_BODY);
    expect(res.status).toBe(200);
    expect(typeof res.json?.audioUrl).toBe("string");
    expect(res.json?.creditsRemaining).toBe(100_000 - 400);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-cover-ok",
      cost: 400,
      action: "Song Cover",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^song-cover:user-cover-ok:/);
    expect(creditState.balance).toBe(100_000 - 400);
    expect(providerState.musicCalls).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    const first = await postCover(COVER_BODY);
    const second = await postCover(COVER_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 400);
    expect(providerState.musicCalls).toBe(1);
  });

  it("insufficient balance → 402 from the pre-check, no charge, no download, no provider call", async () => {
    creditState.balance = 100;
    const res = await postCover(COVER_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.downloads).toBe(0);
    expect(providerState.musicCalls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    creditState.failMode = "out_of_credits";
    const res = await postCover(COVER_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.musicCalls).toBe(0);
  });

  it("a provider failure refunds the charge in full", async () => {
    providerState.fails = true;
    const res = await postCover(COVER_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-cover-ok", amount: 400 });
    expect(creditState.balance).toBe(100_000);
  });
});
