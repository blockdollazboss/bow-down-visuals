/**
 * W2-32 (Stack 50 Wave 2) — bg-music + podcast-intro must reach the
 * music rail IN-PROCESS, never over self-HTTP.
 *
 * Before this lane both rails fetched
 * `${API_BASE_URL || "http://localhost:3001"}/api/generate-music-audio`
 * — a fallback port this server never listens on (its default is
 * 8080), so with API_BASE_URL unset every call failed after charging
 * (the refund path fired, but the features were dead). The rails now
 * share lib/music-audio-self-call, which runs the same
 * runGenerateMusicAudio handler the operator path runs.
 *
 * Pins:
 *   1. bg-music success: charges its own 400 once, calls the
 *      in-process helper once (caller's prompt, instrumental, the
 *      requested duration), and NO fetch ever targets the old
 *      self-call URL — even with API_BASE_URL deliberately set to the
 *      old broken value.
 *   2. bg-music rail failure: throws into the existing refund path —
 *      exactly one guaranteed refund of 400, key voided.
 *   3. podcast-intro success: TTS + in-process bed + real ffmpeg mix,
 *      charges 300 once.
 *   4. podcast-intro bed failure: fail() refunds the 300 exactly once.
 *
 * The helper itself is unit-pinned in
 * lib/__tests__/music-audio-self-call.test.ts (rail result → URL /
 * railFailure throw, fresh-balance deps).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

const execFileAsync = promisify(execFile);
const USER = "user-1";

const h = vi.hoisted(() => ({
  balance: 100_000,
  charges: [] as Array<{ amount: number; key: string }>,
  refunds: [] as number[],
  voids: [] as string[],
  chargedKeys: new Set<string>(),
  helperMode: "ok" as "ok" | "throw",
  helperCalls: [] as Array<{ userId: string; input: any }>,
  fetchUrls: [] as string[],
  ttsCalls: 0,
}));

let TINY_MP3: Buffer;

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = h.balance;
    req.log = { info() {}, error() {}, warn() {}, debug() {} };
    next();
  },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error { readonly code = "OUT_OF_CREDITS"; }
  class LedgerWriteError extends Error { readonly code = "LEDGER_WRITE"; }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
      typeof clientKey === "string" && clientKey.trim().length >= 8
        ? `${scope}:${userId}:client:${clientKey.trim()}`
        : `${scope}:${userId}:${JSON.stringify(intent)}`,
    chargeCredits: async (_userId: string, amount: number, _meta: unknown, opts?: { idempotencyKey?: string | null }) => {
      const key = opts?.idempotencyKey ?? "";
      if (key && h.chargedKeys.has(key)) return h.balance;
      if (h.balance < amount) throw new OutOfCreditsError("out");
      h.balance -= amount;
      if (key) h.chargedKeys.add(key);
      h.charges.push({ amount, key });
      return h.balance;
    },
    refundCredits: async (_userId: string, amount: number) => {
      h.balance += amount;
      h.refunds.push(amount);
      return h.balance;
    },
    refundCreditsGuaranteed: async (_userId: string, amount: number, _rec?: unknown, opts?: { idempotencyKey?: string | null }) => {
      h.balance += amount;
      h.refunds.push(amount);
      const key = opts?.idempotencyKey;
      if (key) { h.voids.push(key); h.chargedKeys.delete(key); }
      return true;
    },
    voidChargeIdempotencyKey: async (key: string) => {
      h.voids.push(key);
      return h.chargedKeys.delete(key);
    },
    getCreditBalance: async () => h.balance,
  };
});

/* Stored-results layer is fail-open; an always-empty select keeps the
   rails on their fresh path (replay behavior is pinned by CA-1/CA-4). */
vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const chain: any = new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") return (res: any) => Promise.resolve([]).then(res);
      return () => chain;
    },
  });
  const dbStub = {
    select: () => chain,
    insert: () => ({ values: () => ({ onConflictDoNothing: async () => [], returning: async () => [] }) }),
    update: () => chain,
    delete: () => chain,
  };
  return { ...actual, db: dbStub };
});

vi.mock("../../lib/logger", () => ({ logger: { info() {}, error() {}, warn() {}, debug() {} } }));

vi.mock("../../lib/music-audio-self-call", () => ({
  generateMusicAudioInProcess: async (userId: string, input: any) => {
    h.helperCalls.push({ userId, input });
    if (h.helperMode === "throw") throw new Error("Music generation failed.");
    return { url: "https://cdn.example/bed.mp3" };
  },
}));

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `https://storage.example/${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://play.example/${ref}`,
}));

import bgMusicRouter from "../generate/bg-music";
import podcastIntroRouter from "../generate/podcast-intro";

let base = "";
let server: ReturnType<express.Express["listen"]>;
const realFetch = globalThis.fetch;

async function post(path: string, body?: unknown) {
  const res = await realFetch(`${base}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null };
}

beforeAll(async () => {
  process.env["ELEVENLABS_API_KEY"] = "test-key-not-real";
  /* The old broken value, set on purpose: the rails must ignore it. */
  process.env["API_BASE_URL"] = "http://localhost:3001";
  const dir = mkdtempSync(join(tmpdir(), "self-call-test-"));
  const mp3 = join(dir, "tiny.mp3");
  await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-codec:a", "libmp3lame", "-b:a", "32k", mp3]);
  TINY_MP3 = readFileSync(mp3);

  const app = express();
  app.use(express.json());
  app.use(bgMusicRouter);
  app.use(podcastIntroRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env["API_BASE_URL"];
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (url.startsWith(base)) return realFetch(input as any, init as any);
    h.fetchUrls.push(url);
    const audio = () => new Response(new Uint8Array(TINY_MP3), { status: 200, headers: { "Content-Type": "audio/mpeg" } });
    if (url.includes("api.elevenlabs.io/v1/text-to-speech")) { h.ttsCalls++; return audio(); }
    if (url === "https://cdn.example/bed.mp3") return audio();
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  h.balance = 100_000;
  h.charges = []; h.refunds = []; h.voids = [];
  h.chargedKeys = new Set();
  h.helperMode = "ok"; h.helperCalls = [];
  h.fetchUrls = []; h.ttsCalls = 0;
});

describe("W2-32 bg-music — in-process music rail", () => {
  it("success charges 400 once, calls the helper in-process, and never fetches the old self-call URL", async () => {
    const a = await post("/bg-music", { mood: "chill", genre: "lo-fi", durationSec: 30 });
    expect(a.status).toBe(200);
    expect(a.json?.["url"]).toBe("https://cdn.example/bed.mp3");
    expect(h.charges.map((c) => c.amount)).toEqual([400]);
    expect(h.helperCalls).toHaveLength(1);
    expect(h.helperCalls[0]!.userId).toBe(USER);
    expect(h.helperCalls[0]!.input.instrumental).toBe(true);
    expect(h.helperCalls[0]!.input.durationSec).toBe(30);
    expect(h.helperCalls[0]!.input.prompt).toContain("chill");
    expect(h.fetchUrls.some((u) => u.includes("generate-music-audio"))).toBe(false);
    expect(h.fetchUrls.some((u) => u.includes("localhost:3001"))).toBe(false);
  });

  it("rail failure refunds the 400 exactly once via the guaranteed path and voids the key", async () => {
    h.helperMode = "throw";
    const f = await post("/bg-music", { mood: "hype", durationSec: 30 });
    expect(f.status).toBe(500);
    expect(h.charges.map((c) => c.amount)).toEqual([400]);
    expect(h.refunds).toEqual([400]);
    expect(h.voids).toEqual([h.charges[0]!.key]);
    expect(h.balance).toBe(100_000);
  });
});

describe("W2-32 podcast-intro — in-process music bed", () => {
  const body = { podcastName: "Deep Dive", hostName: "Sam", tagline: "Stories weekly.", musicStyle: "chill" };

  it("success charges 300 once, beds via the helper, mixes and returns a playable URL", async () => {
    const a = await post("/podcast-intro", body);
    expect(a.status).toBe(200);
    expect(String(a.json?.["url"])).toContain("https://play.example/");
    expect(h.charges.map((c) => c.amount)).toEqual([300]);
    expect(h.ttsCalls).toBe(1);
    expect(h.helperCalls).toHaveLength(1);
    expect(h.helperCalls[0]!.input.durationSec).toBe(15);
    expect(h.helperCalls[0]!.input.instrumental).toBe(true);
    expect(h.fetchUrls.some((u) => u.includes("generate-music-audio"))).toBe(false);
    expect(h.fetchUrls.some((u) => u.includes("localhost:3001"))).toBe(false);
  });

  it("bed failure refunds the 300 exactly once", async () => {
    h.helperMode = "throw";
    const f = await post("/podcast-intro", { ...body, podcastName: "Other Show" });
    expect(f.status).toBe(500);
    expect(h.charges.map((c) => c.amount)).toEqual([300]);
    expect(h.refunds).toEqual([300]);
    expect(h.balance).toBe(100_000);
  });
});
