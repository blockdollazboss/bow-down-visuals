/**
 * POST /api/slideshow — the checkout (S1000-R3-E21).
 *
 * The slideshow maker spends 250 Visual Bucs, but no test ever
 * called this checkout — only a static registry pin asserted the
 * price. Pinned here against the REAL router with the house
 * money-test pattern (virality-check-checkout.test.ts): a fake
 * credits ledger with the real chargeCredits contract, the real
 * replay guard over a fake stored-results rail, stubbed downloads
 * (safe-fetch) and a stubbed ffmpeg (writes every segment/join
 * output the route reads back):
 *   - success charges 250 exactly once and returns the video URL +
 *     creditsRemaining;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → standard 402, no charge, no ffmpeg run;
 *   - a charge that refuses mid-flight → 402, no charge, no ffmpeg run;
 *   - a failed render refunds the charge in full (500);
 *   - an image that cannot be downloaded refunds the charge in
 *     full too (400 — the route's client-error failure status).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";

const testState = vi.hoisted(() => ({
  userId: "user-slides-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
  fetchFails: false,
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

/* ffmpeg/ffprobe via promisified execFile: writes a dummy output file
   (last arg) so the route's read-back runs; ffprobe reports 30fps / 10s.
   providerState.fails makes every exec fail (render failure path). */
vi.mock("child_process", () => ({
  execFile: (
    file: string,
    args: string[],
    _opts: unknown,
    cb: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    providerState.calls++;
    if (providerState.fails) {
      cb(new Error("ffmpeg boom"));
      return;
    }
    if (file === "ffprobe") {
      cb(null, { stdout: "30/1\n10\n", stderr: "" });
      return;
    }
    const outPath = args[args.length - 1]!;
    try {
      writeFileSync(outPath, Buffer.from("fake-render-bytes"));
    } catch {
      /* output path may be a flag in exotic calls — ignore */
    }
    cb(null, { stdout: "", stderr: "" });
  },
}));

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    if (providerState.fetchFails) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
  },
  assertPublicHttpUrl: async (url: string) => new URL(url),
  isPublicIp: () => true,
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (name: string) => `ref:${name}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example/${ref}`,
  uploadPublicMediaToR2: async (_bucket: string, path: string) => `https://cdn.example/${path}`,
}));

import slideshowRouter from "../slideshow";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(slideshowRouter);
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
  providerState.fetchFails = false;

  testState.userCredits = 100_000;
});

const BODY = { images: ["https://media.example/a.jpg", "https://media.example/b.jpg"], transition: "fade", slideDuration: 3 };

async function postRail(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/slideshow`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /slideshow charges the displayed 250 VB", () => {
  it("charges 250 once and returns the result + creditsRemaining", async () => {
    testState.userId = "slideshow-ok";
    const res = await postRail(BODY);
    expect(res.status).toBe(200);
    expect(res.json?.url).toContain("https://cdn.example/");
    expect(res.json?.slides).toBe(2);
    expect(res.json?.creditsRemaining).toBe(100_000 - 250);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "slideshow-ok",
      cost: 250,
      action: "Slideshow video",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^slideshow:/);
    expect(providerState.calls).toBeGreaterThan(0);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "slideshow-retry";
    const first = await postRail(BODY);
    const second = await postRail(BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 250);
  });

  it("insufficient balance → standard 402, no charge, no provider/ffmpeg call", async () => {
    testState.userId = "slideshow-broke";
    testState.userCredits = 50;
    const res = await postRail(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider/ffmpeg call", async () => {
    testState.userId = "slideshow-refused";
    creditState.failMode = "out_of_credits";
    const res = await postRail(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed render refunds the charge in full", async () => {
    testState.userId = "slideshow-fail";
    providerState.fails = true;
    const res = await postRail(BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "slideshow-fail", amount: 250 });
    expect(creditState.balance).toBe(100_000);
  });

  it("an image that cannot be downloaded refunds the charge in full (400)", async () => {
    testState.userId = "slideshow-badurl";
    providerState.fetchFails = true;
    const res = await postRail(BODY);
    expect(res.status).toBe(400);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "slideshow-badurl", amount: 250 });
    expect(creditState.balance).toBe(100_000);
    expect(providerState.calls).toBe(0);
  });

});

