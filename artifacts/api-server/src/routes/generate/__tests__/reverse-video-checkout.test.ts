/**
 * POST /reverse-video — the checkout (S1000-R3-E16).
 *
 * Video reverse/boomerang charges 150 Visual Bucs per render, but no
 * test ever called this checkout — only a static registry pin and an
 * SSRF source-text test touched the file. Pinned here against the
 * REAL router with the house money-test pattern
 * (virality-check-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract, the real CA replay guard over a fake
 * stored-results rail, stubbed download/upload seams, and the REAL
 * ffmpeg/ffprobe render path:
 *   - success charges 150 exactly once and returns the video URL;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → 402 from the pre-check, no charge, no
 *     download, no render;
 *   - a charge that refuses mid-flight → 402, no charge;
 *   - a failed render refunds the charge in full (guaranteed refund).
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
  userId: "user-reverse-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  downloads: 0,
  uploads: 0,
  fails: false,
  videoBytes: null as Buffer | null,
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
  fetchPublicUrl: async () => {
    providerState.downloads++;
    if (providerState.fails || !providerState.videoBytes) {
      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    const bytes = providerState.videoBytes;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "video/mp4" }),
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    };
  },
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => {
    providerState.uploads++;
    return `storage://${objectName}`;
  },
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
}));

import reverseVideoRouter from "../reverse-video";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "reverse-fixture-"));
  const videoPath = join(fixtureDir, "input.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=1",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    videoPath,
  ]);
  providerState.videoBytes = await readFile(videoPath);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(reverseVideoRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  providerState.downloads = 0;
  providerState.uploads = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

const REVERSE_BODY = { videoUrl: "https://example.test/clip.mp4", mode: "reverse" };

async function postReverse(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/reverse-video`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /reverse-video charges the displayed 150 VB", () => {
  it("charges 150 once and returns the reversed video", async () => {
    testState.userId = "user-reverse-ok";
    const res = await postReverse(REVERSE_BODY);
    expect(res.status).toBe(200);
    expect(typeof res.json?.url).toBe("string");
    expect(res.json?.mode).toBe("reverse");
    expect(res.json?.creditsRemaining).toBe(100_000 - 150);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-reverse-ok",
      cost: 150,
      action: "Video reverse",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^reverse-video:user-reverse-ok:/);
    expect(creditState.balance).toBe(100_000 - 150);
    expect(providerState.uploads).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-reverse-retry";
    const first = await postReverse(REVERSE_BODY);
    const second = await postReverse(REVERSE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 150);
    expect(providerState.uploads).toBe(1);
  });

  it("insufficient balance → 402 from the pre-check, no charge, no download", async () => {
    testState.userId = "user-reverse-broke";
    testState.userCredits = 100;
    const res = await postReverse(REVERSE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.downloads).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no download", async () => {
    testState.userId = "user-reverse-refused";
    creditState.failMode = "out_of_credits";
    const res = await postReverse(REVERSE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.downloads).toBe(0);
  });

  it("a failed render refunds the charge in full", async () => {
    testState.userId = "user-reverse-fail";
    providerState.fails = true;
    const res = await postReverse(REVERSE_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-reverse-fail", amount: 150 });
    expect(creditState.balance).toBe(100_000);
  });
});
