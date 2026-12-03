/**
 * POST /api/thumbnail-test + POST /api/thumbnail-test/improve — the
 * checkouts (S1000-R4-E13 + S1000-R4-E14).
 *
 * Each rail spends 200 Visual Bucs, but the only prior tests asserted
 * the price constants and the prompt/parser helpers — neither
 * checkout was ever driven. Pinned here against the REAL router with
 * the house money-test pattern (video-titles-checkout.test.ts): a
 * fake credits ledger with the real chargeCredits contract
 * (idempotency-key dedupe, OutOfCreditsError), a fake stored-results
 * rail behind the REAL CA-6 replay guard, stubbed storage, and a
 * stubbed OpenAI client (vision + image generation; no network, no
 * provider spend). Multipart uploads ride real FormData through the
 * route's own multer:
 *   - analyze success charges 200 exactly once and returns the
 *     result + creditsRemaining;
 *   - an identical re-upload is NOT charged twice (replay, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a failed analysis refunds the charge in full (route answers 500);
 *   - improve success charges 200 exactly once and returns the
 *     rendered image URL + creditsRemaining;
 *   - improve replay is free; improve 402 charges nothing; a failed
 *     render refunds in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-tt-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  chatCalls: 0,
  imageCalls: 0,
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

const ANALYSIS_JSON = JSON.stringify({
  analyses: [
    {
      scores: { curiosityGap: 82, readability: 74, emotionalImpact: 90, colorContrast: 88, facePresence: 95, overall: 85 },
      strengths: ["Big expressive face"],
      weaknesses: ["Text slightly small"],
      tips: ["Make the text 30% larger"],
    },
    {
      scores: { curiosityGap: 60, readability: 55, emotionalImpact: 62, colorContrast: 58, facePresence: 40, overall: 57 },
      strengths: ["Clean layout"],
      weaknesses: ["No face"],
      tips: ["Add your face with a shocked expression"],
    },
  ],
  winnerIndex: 0,
  confidence: 78,
  reasoning: "Thumbnail 1 wins on face presence and emotional impact.",
});

/* 1x1 transparent PNG — enough for the improve rail's image stub. */
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.chatCalls++;
          if (providerState.fails) throw new Error("provider down");
          return { choices: [{ message: { content: ANALYSIS_JSON } }] };
        },
      },
    },
    images: {
      generate: async () => {
        providerState.imageCalls++;
        if (providerState.fails) throw new Error("provider down");
        return { data: [{ b64_json: TINY_PNG_B64 }] };
      },
    },
  }),
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `supabase://generated-clips/${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example.test/${ref.replace("supabase://", "")}`,
}));

import thumbnailTestRouter from "../thumbnail-test";
import { __resetCa6ReplayCache } from "../ca6-replay-guard";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(thumbnailTestRouter);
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
  __resetCa6ReplayCache();
  creditState.reset();
  storedState.reset();
  providerState.chatCalls = 0;
  providerState.imageCalls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

function pngBlob(bytes: number[]): Blob {
  return new Blob([Buffer.from(bytes)], { type: "image/png" });
}

async function postAnalyze(tag: string): Promise<{ status: number; json: any }> {
  const form = new FormData();
  form.append("thumbnails", pngBlob([0x89, 0x50, tag.length, 1]), "a.png");
  form.append("thumbnails", pngBlob([0x89, 0x50, tag.length, 2]), "b.png");
  form.append("title", "My Banger");
  form.append("niche", "hip-hop");
  const res = await fetch(`${baseUrl}/thumbnail-test`, { method: "POST", body: form });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function postImprove(): Promise<{ status: number; json: any }> {
  const form = new FormData();
  form.append("thumbnail", pngBlob([0x89, 0x50, 9, 9]), "one.png");
  form.append("tips", "Make the text 30% larger and add a red arrow.");
  const res = await fetch(`${baseUrl}/thumbnail-test/improve`, { method: "POST", body: form });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /thumbnail-test charges the displayed 200 VB (E13)", () => {
  it("charges 200 once and returns the analysis + creditsRemaining", async () => {
    testState.userId = "user-tt-ok";
    const res = await postAnalyze("ok");
    expect(res.status).toBe(200);
    expect(res.json?.result?.winnerIndex).toBe(0);
    expect(res.json?.result?.analyses).toHaveLength(2);
    expect(res.json?.creditsUsed).toBe(200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-tt-ok",
      cost: 200,
      action: "Thumbnail A/B Test",
    });
    expect(providerState.chatCalls).toBe(1);
  });

  it("an identical re-upload is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-tt-retry";
    const first = await postAnalyze("retry");
    const second = await postAnalyze("retry");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.chatCalls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-tt-broke";
    testState.userCredits = 100;
    const res = await postAnalyze("broke");
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.chatCalls).toBe(0);
  });

  it("a failed analysis refunds the charge in full (500)", async () => {
    testState.userId = "user-tt-fail";
    providerState.fails = true;
    const res = await postAnalyze("fail");
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("analysis_failed");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-tt-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });

  it("fewer than 2 thumbnails → 400 before any charge", async () => {
    testState.userId = "user-tt-few";
    const form = new FormData();
    form.append("thumbnails", pngBlob([1, 2, 3]), "only.png");
    const res = await fetch(`${baseUrl}/thumbnail-test`, { method: "POST", body: form });
    expect(res.status).toBe(400);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.chatCalls).toBe(0);
  });
});

describe("POST /thumbnail-test/improve charges the displayed 200 VB (E14)", () => {
  it("charges 200 once and returns the improved image URL + creditsRemaining", async () => {
    testState.userId = "user-ti-ok";
    const res = await postImprove();
    expect(res.status).toBe(200);
    expect(res.json?.imageUrl).toContain("https://cdn.example.test/");
    expect(res.json?.imageUrl).toContain("thumbnail-tests/");
    expect(res.json?.creditsUsed).toBe(200);
    expect(res.json?.creditsRemaining).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-ti-ok",
      cost: 200,
      action: "Thumbnail A/B Test — Apply Suggestions",
    });
    expect(providerState.imageCalls).toBe(1);
  });

  it("an identical improve re-ask is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-ti-retry";
    const first = await postImprove();
    const second = await postImprove();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.imageCalls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-ti-broke";
    testState.userCredits = 50;
    const res = await postImprove();
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.imageCalls).toBe(0);
  });

  it("a failed render refunds the charge in full (500 improve_failed)", async () => {
    testState.userId = "user-ti-fail";
    providerState.fails = true;
    const res = await postImprove();
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("improve_failed");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-ti-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });
});
