/**
 * POST /api/sample-pack/generate — the checkout (S1000-R3-E17).
 *
 * Sample-pack generation charges per pack size via
 * chargeCreditsAtomic (10-pack 500 VB, 25-pack 1200 VB, 50-pack
 * 2000 VB — sample-pack-pricing.ts), but no test ever called this
 * checkout — the existing sample-pack.test.ts pins only the
 * pricing lib and is left untouched. Pinned here against the REAL
 * router with the house money-test pattern
 * (virality-check-checkout.test.ts), adapted to this rail's REAL
 * contract (read from the route, not assumed):
 *   - charge lands BEFORE generation, exactly once, at the
 *     pack-size amount (500 pinned for the 10-pack, 1200 for the
 *     25-pack); the request pins types to synthesized one-shots so
 *     a stubbed ffmpeg is the only generation seam (no ElevenLabs
 *     call, no provider spend);
 *   - insufficient balance → 402 out_of_credits BEFORE any charge
 *     or ffmpeg run (the route's own balance pre-check);
 *   - a charge that fails mid-flight → 500 charge_failed with NO
 *     deduction (this rail maps every charge error to 500, unlike
 *     the 402 rails — pinned as the real shape);
 *   - generation failure → 502 with the charge refunded in full
 *     (net charge: zero).
 * This rail has no stored-result replay: the route never imports
 * the stored-results rail and passes no idempotency key, so there
 * is no replay pin to make.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

const testState = vi.hoisted(() => ({
  userId: "user-pack-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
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

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }),
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadPublicMediaToR2: async (_bucket: string, path: string) => `https://cdn.example/${path}`,
}));

/* ffmpeg via promisified execFile: writes the WAV output (last arg)
   so the route's read-back returns real bytes. */
vi.mock("child_process", () => ({
  execFile: (
    _file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    providerState.calls++;
    if (providerState.fails) {
      cb(new Error("ffmpeg boom"));
      return;
    }
    const outPath = args[args.length - 1]!;
    try {
      writeFileSync(outPath, Buffer.from("fake-wav-bytes"));
    } catch {
      /* ignore */
    }
    cb(null, { stdout: "", stderr: "" });
  },
}));

import samplePackRouter from "../sample-pack";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(samplePackRouter);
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
  providerState.calls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

/* types pinned to "kick" — a synthesized one-shot — so generation
   runs purely through the stubbed ffmpeg (no ElevenLabs AI loops). */
const PACK_10 = { genre: "trap", bpm: 140, musicalKey: "C", packSize: 10, types: ["kick"] };
const PACK_25 = { genre: "trap", bpm: 140, musicalKey: "C", packSize: 25, types: ["kick"] };

async function postRail(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/sample-pack/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /sample-pack/generate charges the pack-size price", () => {
  it("10-pack: charges 500 exactly once and returns 10 samples + creditsRemaining", async () => {
    testState.userId = "user-pack-ok";
    const res = await postRail(PACK_10);
    expect(res.status).toBe(200);
    expect(res.json?.status).toBe("succeeded");
    expect(res.json?.creditCost).toBe(500);
    expect(res.json?.creditsRemaining).toBe(100_000 - 500);
    expect(res.json?.samples).toHaveLength(10);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-pack-ok",
      cost: 500,
      action: "Sample Pack (10)",
    });
    expect(creditState.refunds).toHaveLength(0);
    expect(providerState.calls).toBe(10);
  });

  it("25-pack: charges 1200 exactly once (per-pack-size pricing)", async () => {
    testState.userId = "user-pack-25";
    const res = await postRail(PACK_25);
    expect(res.status).toBe(200);
    expect(res.json?.creditCost).toBe(1200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 1200);
    expect(res.json?.samples).toHaveLength(25);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-pack-25",
      cost: 1200,
      action: "Sample Pack (25)",
    });
  });

  it("insufficient balance → 402 out_of_credits, no charge, no ffmpeg run", async () => {
    testState.userId = "user-pack-broke";
    testState.userCredits = 100;
    const res = await postRail(PACK_10);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.creditCost).toBe(500);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that fails mid-flight → 500 charge_failed, NO deduction", async () => {
    testState.userId = "user-pack-refused";
    creditState.failMode = "out_of_credits";
    const res = await postRail(PACK_10);
    expect(res.status).toBe(500);
    expect(res.json?.code).toBe("charge_failed");
    expect(creditState.deductions).toHaveLength(0);
    expect(creditState.balance).toBe(100_000);
    expect(providerState.calls).toBe(0);
  });

  it("generation failure → 502 and the charge is refunded in full (net charge zero)", async () => {
    testState.userId = "user-pack-fail";
    providerState.fails = true;
    const res = await postRail(PACK_10);
    expect(res.status).toBe(502);
    expect(res.json?.code).toBe("generation_failed");
    expect(res.json?.refunded).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-pack-fail", amount: 500 });
    expect(creditState.balance).toBe(100_000);
  });
});
