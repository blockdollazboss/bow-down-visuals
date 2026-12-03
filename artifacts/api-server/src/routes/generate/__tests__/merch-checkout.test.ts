/**
 * POST /merch/design — the checkout (S1000-R3-E12).
 *
 * A merch design batch charges Visual Bucs, but no test ever called
 * this checkout and no static pin existed either — the price comes
 * from the MERCH_DESIGN_CREDIT_COST env (falling back to the pricing
 * lib's 300). This test sets the env to a known 120 BEFORE the route
 * module loads and pins the route's REAL shape: ONE charge per batch
 * (not per design) funding MERCH_BATCH_SIZE (2) generated mockups.
 * Pinned against the REAL router with the house money-test pattern
 * (virality-check-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract, the real CA replay guard over a fake
 * stored-results rail, and a stubbed OpenAI image provider:
 *   - success charges the env-priced 120 exactly once for the batch
 *     and returns both mockups;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed generation refunds the batch charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

vi.hoisted(() => {
  process.env["MERCH_DESIGN_CREDIT_COST"] = "120";
});

const ENV_BATCH_COST = 120;
const BATCH_SIZE = 2; // MERCH_BATCH_SIZE in merch-pricing.ts

const testState = vi.hoisted(() => ({
  userId: "user-merch-ok" as string | null,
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
  getOpenAI: () => ({
    images: {
      generate: async () => {
        providerState.calls++;
        if (providerState.fails) throw new Error("provider down");
        return {
          data: [{ b64_json: Buffer.from([137, 80, 78, 71]).toString("base64") }],
        };
      },
    },
  }),
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadPublicMediaToR2: async (_bucket: string, path: string) => `https://cdn.test/${path}`,
  refreshSupabaseStorageUrl: async (ref: string) => ref,
  isStorageRef: (value: string) => typeof value === "string" && value.startsWith("storage://"),
}));

vi.mock("../../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async (url: string) => url,
}));

vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ orderBy: async () => [] }) }) }),
    insert: () => ({ values: () => ({ returning: async () => [{ id: "design-test" }] }) }),
    update: () => ({ set: () => ({ where: async () => [] }) }),
    delete: () => ({ where: () => ({ returning: async () => [] }) }),
  },
  merchDesignsTable: {
    id: "id",
    user_id: "user_id",
    created_at: "created_at",
    image_path: "image_path",
    image_url: "image_url",
  },
}));

import merchRouter from "../merch";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(merchRouter);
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
  testState.userCredits = 100_000;
});

const DESIGN_BODY = { product: "hoodie", style: "streetwear", description: "gold shark emblem", title: "Shark Hoodie" };

async function postDesign(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/merch/design`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /merch/design charges the env-priced batch cost once per batch", () => {
  it(`charges ${ENV_BATCH_COST} (env MERCH_DESIGN_CREDIT_COST) exactly once for a ${BATCH_SIZE}-mockup batch`, async () => {
    testState.userId = "user-merch-ok";
    const res = await postDesign(DESIGN_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.status).toBe("succeeded");
    expect(res.json?.creditCost).toBe(ENV_BATCH_COST);
    expect(res.json?.creditsRemaining).toBe(100_000 - ENV_BATCH_COST);
    expect(res.json?.mockups).toHaveLength(BATCH_SIZE);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-merch-ok",
      cost: ENV_BATCH_COST,
      action: "Merch Design Batch",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^merch:user-merch-ok:/);
    expect(creditState.balance).toBe(100_000 - ENV_BATCH_COST);
    expect(providerState.calls).toBe(BATCH_SIZE);
  });

  it("a retry of the same batch is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-merch-retry";
    const first = await postDesign(DESIGN_BODY);
    const second = await postDesign(DESIGN_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - ENV_BATCH_COST);
    expect(providerState.calls).toBe(BATCH_SIZE);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-merch-broke";
    creditState.balance = ENV_BATCH_COST - 1;
    const res = await postDesign(DESIGN_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-merch-refused";
    creditState.failMode = "out_of_credits";
    const res = await postDesign(DESIGN_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed generation refunds the batch charge in full", async () => {
    testState.userId = "user-merch-fail";
    providerState.fails = true;
    const res = await postDesign(DESIGN_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-merch-fail", amount: ENV_BATCH_COST });
    expect(creditState.balance).toBe(100_000);
  });
});
