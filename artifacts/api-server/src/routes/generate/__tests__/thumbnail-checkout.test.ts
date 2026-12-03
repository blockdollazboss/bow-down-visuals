/**
 * POST /generate-thumbnail — the checkout (S1000-R3-E29). Thumbnail Maker reserves 300 Visual Bucs up front (CREDIT_COST = 100 text + 200 image), but no test ever called this checkout. Pinned against the REAL router with the house money-test pattern: fake credits ledger, the real CA-6 replay guard over a fake stored-results rail, stubbed OpenAI text+image clients: combined success charges 300 exactly once (creditsUsed 300); replay is free; both 402 paths charge nothing and call no provider; a failed generation refunds the full 300 reserve; and when the text lands but no image does, the 200 image part is refunded so the net charge is the 100 text part (pinned in the split-settlement block below).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-thumb-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
  imageFails: false,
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

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.calls++;
          if (providerState.fails) throw new Error("provider down");
          return {
            choices: [
              {
                message: {
                  content: [
                    "## THUMBNAIL CONCEPT",
                    "A crown-lit portrait that stops the scroll.",
                    "",
                    "## MAIN IMAGE PROMPT",
                    "Cinematic portrait of an artist in a gold crown, black and gold, studio light.",
                    "",
                    "## NEGATIVE PROMPT",
                    "blurry, watermark, extra fingers",
                  ].join("\n"),
                },
              },
            ],
          };
        },
      },
    },
    images: {
      generate: async () => {
        providerState.calls++;
        if (providerState.imageFails) return { data: [] };
        return { data: [{ b64_json: Buffer.from("fake-png").toString("base64") }] };
      },
      edit: async () => {
        providerState.calls++;
        return { data: [{ b64_json: Buffer.from("fake-png").toString("base64") }] };
      },
    },
  }),
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (name: string) => name,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example.test/${ref}`,
  normalizeToStorageRef: (url: string) => url,
}));

vi.mock("../../../lib/retention", () => ({ recordCreation: () => {} }));
vi.mock("../../../lib/co-stars", () => ({ buildCoStarContext: async () => "" }));
vi.mock("../../../lib/payment-record", () => ({ recordThumbnailHistory: () => {} }));
vi.mock("../../../lib/audioExport", () => ({ isAllowedStemUrl: () => false }));
vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => ({ ok: false, arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => null }, body: null }),
}));

import thumbnailRouter from "../thumbnail";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(thumbnailRouter);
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
  providerState.imageFails = false;
  testState.userCredits = 100_000;
});

const BODY = { artistName: "Nova Rae", songTitle: "Midnight Crown", platform: "YouTube" };

async function postRail(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/generate-thumbnail`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /generate-thumbnail charges the displayed 300 VB (100 text + 200 image)", () => {
  it("charges 300 once and returns the result + creditsRemaining", async () => {
    testState.userId = "user-thumb-ok";
    const res = await postRail(BODY);
    expect(res.status).toBe(200);
    expect(res.json?.thumbnailImageUrl).toContain("https://cdn.example.test/thumbnails/");
    expect(res.json?.creditsUsed).toBe(300);
    expect(res.json?.creditsRemaining).toBe(100_000 - 300);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-thumb-ok",
      cost: 300,
      action: "Thumbnail Maker",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^thumbnail:user-thumb-ok:/);
    expect(providerState.calls).toBeGreaterThan(0);
  });

  it("a retry of the same request is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-thumb-retry";
    const first = await postRail(BODY);
    const callsAfterFirst = providerState.calls;
    const second = await postRail(BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 300);
    expect(providerState.calls).toBe(callsAfterFirst);
  });

  it("insufficient balance → standard 402, no charge, no provider call", async () => {
    testState.userId = "user-thumb-broke";
    testState.userCredits = 300 - 1;
    const res = await postRail(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-thumb-refused";
    creditState.failMode = "out_of_credits";
    const res = await postRail(BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed render refunds the charge in full", async () => {
    testState.userId = "user-thumb-fail";
    providerState.fails = true;
    const res = await postRail(BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-thumb-fail", amount: 300 });
    expect(creditState.balance).toBe(100_000);
  });
});

describe("POST /generate-thumbnail split settlement (100 text + 200 image)", () => {
  it("when no image lands, the 200 image part is refunded — net charge is the 100 text part only", async () => {
    testState.userId = "user-thumb-noimage";
    providerState.imageFails = true;
    const res = await postRail(BODY);
    expect(res.status).toBe(200);
    expect(res.json?.thumbnailImageUrl).toBeNull();
    expect(res.json?.creditsUsed).toBe(100);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({ cost: 300 });
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-thumb-noimage", amount: 200 });
    expect(creditState.balance).toBe(100_000 - 100);
  });
});

