/**
 * POST /api/producer-tag — the checkout (S1000-R4-E02).
 *
 * The producer-tag rail charges 100 Visual Bucs, but the only test
 * that touched the name drove the DIFFERENT /producer-tag/approve
 * lifecycle endpoint — POST /producer-tag itself was never driven.
 * Pinned here against the REAL router with the house money-test
 * pattern: a fake credits ledger with the real chargeCredits
 * contract, the real stored-results replay rail over a fake store,
 * a stubbed OpenAI TTS call (global fetch returning a real generated
 * MP3), and the REAL ffmpeg preset chain:
 *   - success charges 100 exactly once and returns the tag URL;
 *   - a retry of the same request is NOT charged twice (durable
 *     replay answers first, free, no second TTS call);
 *   - insufficient balance → 402 from the pre-check, no charge, no
 *     provider call;
 *   - a provider failure refunds the charge in full (guaranteed
 *     refund) and the retry charges fresh.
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
  userId: "user-tag-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  ttsCalls: 0,
  uploads: 0,
  fails: false,
  mp3Bytes: null as Buffer | null,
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

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const chain: any = {};
  chain.from = () => chain;
  chain.where = () => chain;
  chain.orderBy = () => chain;
  chain.limit = async () => [];
  const fakeDb = {
    select: () => chain,
    insert: () => ({ values: () => ({ returning: async () => [] }) }),
    update: () => ({ set: () => ({ where: async () => [] }) }),
    delete: () => ({ where: async () => [] }),
  };
  return { ...actual, db: fakeDb };
});

import producerTagRouter from "../producer-tag";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  process.env["OPENAI_API_KEY"] = "test-key";
  fixtureDir = await mkdtemp(join(tmpdir(), "tag-fixture-"));
  const mp3Path = join(fixtureDir, "voice.mp3");
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-c:a", "libmp3lame", "-b:a", "128k",
    mp3Path,
  ]);
  providerState.mp3Bytes = await readFile(mp3Path);

  /* The route calls the OpenAI TTS API through the global fetch —
     answer it here; the harness's own calls go to the real fetch. */
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (url.startsWith("https://api.openai.com/")) {
      providerState.ttsCalls++;
      if (providerState.fails) {
        return new Response("provider down", { status: 500 });
      }
      return new Response(new Uint8Array(providerState.mp3Bytes!), {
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
  app.use(producerTagRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.ttsCalls = 0;
  providerState.uploads = 0;
  providerState.fails = false;
  testState.userId = "user-tag-ok";
});

const TAG_BODY = { text: "Prod. by Cheat Code", voice: "onyx", preset: "dark", format: "mp3" };

async function postTag(body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/producer-tag`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /api/producer-tag charges the displayed 100 VB", () => {
  it("charges 100 once and returns the rendered tag", async () => {
    const res = await postTag(TAG_BODY);
    expect(res.status).toBe(200);
    expect(typeof res.json?.url).toBe("string");
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-tag-ok",
      cost: 100,
      action: "Producer Tag",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^producer-tag:user-tag-ok:/);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.ttsCalls).toBe(1);
    expect(providerState.uploads).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    const first = await postTag(TAG_BODY);
    const second = await postTag(TAG_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.ttsCalls).toBe(1);
  });

  it("insufficient balance → 402 from the pre-check, no charge, no provider call", async () => {
    creditState.balance = 50;
    const res = await postTag(TAG_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.ttsCalls).toBe(0);
  });

  it("a provider failure refunds the charge in full, and the retry charges fresh", async () => {
    providerState.fails = true;
    const res = await postTag(TAG_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-tag-ok", amount: 100 });
    expect(creditState.balance).toBe(100_000);

    providerState.fails = false;
    const retry = await postTag(TAG_BODY);
    expect(retry.status).toBe(200);
    expect(retry.json?.replayed).toBeUndefined();
    expect(creditState.deductions).toHaveLength(2);
    expect(creditState.balance).toBe(100_000 - 100);
  });
});
