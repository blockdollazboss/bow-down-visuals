/**
 * POST /reaction-video — the checkout (S1000-R3-E15).
 *
 * Reaction videos charge 250 Visual Bucs per composite, but no test
 * ever called this checkout — only a static registry pin and an SSRF
 * source-text test touched the file. Pinned here against the REAL
 * router with the house money-test pattern
 * (virality-check-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract, the real CA replay guard over a fake
 * stored-results rail, stubbed download/upload seams, and the REAL
 * ffmpeg/ffprobe composite path:
 *   - success charges 250 exactly once and returns the video URL;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → 402 from the pre-check, no charge, no
 *     download, no composite;
 *   - a charge that refuses mid-flight → 402, no charge;
 *   - a failed composite refunds the charge in full (guaranteed refund).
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
  userId: "user-reaction-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  downloads: 0,
  uploads: 0,
  fails: false,
  mainBytes: null as Buffer | null,
  reactionBytes: null as Buffer | null,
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
  fetchPublicUrl: async (url: string) => {
    providerState.downloads++;
    const bytes = String(url).includes("reaction")
      ? providerState.reactionBytes
      : providerState.mainBytes;
    if (providerState.fails || !bytes) {
      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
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

import reactionVideoRouter from "../reaction-video";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
let fixtureDir = "";

async function makeVideo(path: string, color: string, freq: number): Promise<Buffer> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=15:d=1`,
    "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=1`,
    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
    path,
  ]);
  return readFile(path);
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "reaction-fixture-"));
  providerState.mainBytes = await makeVideo(join(fixtureDir, "main.mp4"), "navy", 440);
  providerState.reactionBytes = await makeVideo(join(fixtureDir, "reaction.mp4"), "maroon", 660);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(reactionVideoRouter);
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

const REACTION_BODY = {
  videoUrl: "https://example.test/main.mp4",
  reactionUrl: "https://example.test/reaction.mp4",
};

async function postReaction(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/reaction-video`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /reaction-video charges the displayed 250 VB", () => {
  it("charges 250 once and returns the composited video", async () => {
    testState.userId = "user-reaction-ok";
    const res = await postReaction(REACTION_BODY);
    expect(res.status).toBe(200);
    expect(typeof res.json?.url).toBe("string");
    expect(res.json?.creditsRemaining).toBe(100_000 - 250);
    expect(res.json?.mainDimensions).toMatchObject({ width: 640, height: 360 });
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-reaction-ok",
      cost: 250,
      action: "Reaction Video",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^reaction-video:user-reaction-ok:/);
    expect(creditState.balance).toBe(100_000 - 250);
    expect(providerState.uploads).toBe(1);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-reaction-retry";
    const first = await postReaction(REACTION_BODY);
    const second = await postReaction(REACTION_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 250);
    expect(providerState.uploads).toBe(1);
  });

  it("insufficient balance → 402 from the pre-check, no charge, no download", async () => {
    testState.userId = "user-reaction-broke";
    testState.userCredits = 100;
    const res = await postReaction(REACTION_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.downloads).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no download", async () => {
    testState.userId = "user-reaction-refused";
    creditState.failMode = "out_of_credits";
    const res = await postReaction(REACTION_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.downloads).toBe(0);
  });

  it("a failed composite refunds the charge in full", async () => {
    testState.userId = "user-reaction-fail";
    providerState.fails = true;
    const res = await postReaction(REACTION_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-reaction-fail", amount: 250 });
    expect(creditState.balance).toBe(100_000);
  });
});
