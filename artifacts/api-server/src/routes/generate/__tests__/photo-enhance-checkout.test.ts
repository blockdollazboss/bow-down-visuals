/**
 * POST /photo-enhance — the checkout (S1000-R3-E13).
 *
 * Photo Enhance charges 100 Visual Bucs ON SUCCESS
 * (chargeCreditsAtomic after the enhanced image is generated), but
 * no test ever called this checkout — only source-text tests
 * mentioned the file. Pinned here against the REAL router with the
 * house money-test pattern (virality-check-checkout.test.ts): a fake
 * credits ledger with the real chargeCredits contract, a stubbed
 * source-photo download seam, a stubbed Gemini provider seam
 * (global fetch) and a fake R2 upload:
 *   - success charges 100 exactly once and returns the image URL;
 *   - insufficient balance → 402 from the route's pre-check, no
 *     charge, no provider call;
 *   - provider key missing → 503, no charge;
 *   - provider failure → 500 and NO charge at all (charge-on-success);
 *   - a charge that refuses after delivery does not fail the request
 *     (the route's real charge-on-success contract).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-enhance-ok" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
  downloads: 0,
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

vi.mock("../../../lib/r2-client", () => ({
  r2Upload: async (path: string) => `https://cdn.test/${path}`,
}));

vi.mock("../../../lib/save-generation", () => ({
  saveGeneration: () => {},
  asVaultId: (value: unknown) => (typeof value === "string" ? value : null),
}));

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    providerState.downloads++;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "image/jpeg" }),
      arrayBuffer: async () => new Uint8Array([255, 216, 255, 224]).buffer,
    };
  },
}));

import photoEnhanceRouter from "../photo-enhance";

const TINY_PNG_B64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64");
const realFetch = globalThis.fetch;

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  process.env["GEMINI_API_KEY"] = "test-gemini-key";
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.includes("generativelanguage.googleapis.com")) {
      providerState.calls++;
      if (providerState.fails) {
        return new Response("provider down", { status: 500 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ inlineData: { data: TINY_PNG_B64 } }] } },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return realFetch(input, init);
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(photoEnhanceRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  delete process.env["GEMINI_API_KEY"];
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  providerState.calls = 0;
  providerState.fails = false;
  providerState.downloads = 0;
  testState.userCredits = 100_000;
  process.env["GEMINI_API_KEY"] = "test-gemini-key";
});

const ENHANCE_BODY = {
  imageUrl: "https://example.test/source-photo.jpg",
  operations: ["upscale"],
};

async function postEnhance(body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/photo-enhance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /photo-enhance charges the displayed 100 VB on success", () => {
  it("charges 100 exactly once on success and returns the image", async () => {
    testState.userId = "user-enhance-ok";
    const res = await postEnhance(ENHANCE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.status).toBe("succeeded");
    expect(res.json?.creditCost).toBe(100);
    expect(typeof res.json?.url).toBe("string");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-enhance-ok",
      cost: 100,
      action: "Photo Enhance",
    });
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402 from the pre-check, no charge, no provider call", async () => {
    testState.userId = "user-enhance-broke";
    testState.userCredits = 50;
    const res = await postEnhance(ENHANCE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
    expect(providerState.downloads).toBe(0);
  });

  it("provider key missing → 503, no charge, no provider call", async () => {
    testState.userId = "user-enhance-nokey";
    delete process.env["GEMINI_API_KEY"];
    const res = await postEnhance(ENHANCE_BODY);
    expect(res.status).toBe(503);
    expect(res.json?.error).toBe("photo_enhance_not_connected");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("provider failure → 500 and NO charge at all (charge-on-success)", async () => {
    testState.userId = "user-enhance-fail";
    providerState.fails = true;
    const res = await postEnhance(ENHANCE_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(0);
    expect(creditState.refunds).toHaveLength(0);
    expect(creditState.balance).toBe(100_000);
    expect(providerState.calls).toBe(1);
  });

  it("a charge that refuses after delivery still returns the image, with no deduction standing", async () => {
    testState.userId = "user-enhance-refused";
    creditState.failMode = "out_of_credits";
    const res = await postEnhance(ENHANCE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.status).toBe("succeeded");
    expect(creditState.deductions).toHaveLength(0);
    expect(creditState.balance).toBe(100_000);
    expect(providerState.calls).toBe(1);
  });
});
