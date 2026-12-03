/**
 * POST /api/generate-artist-image — the checkout (S1000-R4-E12).
 *
 * The artist-image rail charges 200 Visual Bucs for the default
 * Gen4 Image plan, but the only test that touched it was a
 * source-shape house-copy suite — the route was never driven.
 * Pinned here against the REAL router: the reserve-at-submit money
 * path runs through a faithful in-memory seam of
 * lib/generation-charge-intents backed by the fake credits ledger
 * (the seam the R3 intent-rail lanes used), and the Runway SDK is
 * stubbed at its module boundary:
 *   - success reserves (charges) 200 exactly once at submit and
 *     returns the provider task id;
 *   - insufficient balance → 402 from the pre-check, no reserve, no
 *     provider call;
 *   - a reserve the ledger refuses mid-flight → 402, no provider
 *     call;
 *   - a provider submission failure refunds the reserve in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-img-ok" as string | null,
}));

const providerState = vi.hoisted(() => ({
  createCalls: 0,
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
  class CreditsDisabledError extends Error {
    readonly status = 403;
    constructor() {
      super("credits_disabled");
      this.name = "CreditsDisabledError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    CreditsDisabledError,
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

/* Faithful in-memory seam of the reserve-at-submit intent service,
   backed by the fake ledger above: a reserve IS a chargeCredits
   call under the gen-charge key; a submission-failure refund IS a
   refundCredits call of the same amount. */
vi.mock("../../../lib/generation-charge-intents", async () => {
  const credits = await import("../../../lib/credits");
  const intents = new Map<string, Record<string, unknown>>();
  const chargeGenerationReserve = async (input: {
    userId: string;
    credits: number;
    action: string;
    chargeKey: string;
  }) => {
    try {
      const balance = await (credits as any).chargeCredits(
        input.userId,
        input.credits,
        { action: input.action },
        { idempotencyKey: input.chargeKey, rollbackOnLedgerFailure: true },
      );
      return { ok: true as const, balance };
    } catch (err: any) {
      if (err?.name === "OutOfCreditsError") return { ok: false as const, reason: "insufficient" as const, err };
      if (err?.name === "CreditsDisabledError") return { ok: false as const, reason: "disabled" as const, err };
      if (err?.name === "LedgerWriteError") return { ok: false as const, reason: "ledger" as const, err };
      return { ok: false as const, reason: "error" as const, err };
    }
  };
  return {
    generationChargeKey: (id: string) => `gen-charge:${id}`,
    chargeGenerationReserve,
    recordGenerationReserve: async (_store: unknown, input: { taskId: string }) => {
      intents.set(input.taskId, { ...input, status: "reserved" });
    },
    generationChargeIntentStore: {
      getIntent: async (taskId: string) => intents.get(taskId) ?? null,
    },
    resolvePendingCharge: async (_store: unknown, _taskId: string, mem: unknown) => mem,
    settleGenerationCharge: async () => "charged",
    confirmGenerationReserve: async () => "confirmed",
    refundGenerationReserve: async () => "refunded",
    markGenerationIntentDelivered: async () => {},
    markGenerationIntentFailed: async () => {},
    refundOrFailGenerationIntent: async (
      _store: unknown,
      _taskId: string,
      resolved: { userId: string; credits: number; action: string },
    ) => {
      await (credits as any).refundCredits(resolved.userId, resolved.credits, {
        action: `${resolved.action} — Refund`,
      });
      return "refunded";
    },
    __intents: intents,
  };
});

vi.mock("@runwayml/sdk", () => ({
  default: class FakeRunwayML {
    textToImage = {
      create: async () => {
        providerState.createCalls++;
        if (providerState.fails) throw new Error("runway submission failed");
        return { id: "runway-task-1" };
      },
    };
    tasks = {
      retrieve: async () => ({ status: "RUNNING" }),
    };
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getOpenAI: () => {
    throw new Error("openai unused in artist-image checkout tests");
  },
}));

vi.mock("../../../lib/save-generation", () => ({
  saveGeneration: () => {},
  asVaultId: (v: unknown) => (typeof v === "string" ? v : null),
}));

vi.mock("../../../lib/r2-client", () => ({
  r2Upload: async (path: string) => `https://r2.test/${path}`,
  r2PublicUrl: (key: string) => `https://r2.test/${key}`,
  r2Download: async () => Buffer.from([1]),
}));

vi.mock("../../../lib/safe-fetch", () => ({
  fetchPublicUrl: async () => {
    throw new Error("safe-fetch unused in artist-image checkout tests");
  },
}));

vi.mock("../../../lib/rate-limit", () => ({
  generationLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../../lib/job-map-sweeper", () => ({
  attachJobMapTtl: (m: Map<unknown, unknown>) => m,
}));

import artistImageRouter from "../artist-image";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  process.env["RUNWAYML_API_SECRET"] = "test-key";
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(artistImageRouter);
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
  providerState.createCalls = 0;
  providerState.fails = false;
  testState.userId = "user-img-ok";
});

const IMG_BODY = { promptText: "a shark wearing a gold crown, studio portrait" };

async function postImage(body: unknown): Promise<{ status: number; json: any }> {
  const res = await realFetch(`${baseUrl}/generate-artist-image`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /api/generate-artist-image charges the displayed 200 VB", () => {
  it("reserves 200 once at submit and returns the provider task", async () => {
    const res = await postImage(IMG_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.taskId).toBe("runway-task-1");
    expect(res.json?.creditCost).toBe(200);
    expect(res.json?.model).toBe("gen4_image");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-img-ok",
      cost: 200,
      action: "Artist Image",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^gen-charge:job-/);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.createCalls).toBe(1);
  });

  it("insufficient balance → 402 from the pre-check, no reserve, no provider call", async () => {
    creditState.balance = 100;
    const res = await postImage(IMG_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.createCalls).toBe(0);
  });

  it("a reserve the ledger refuses mid-flight → 402, no provider call", async () => {
    creditState.failMode = "out_of_credits";
    const res = await postImage(IMG_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.createCalls).toBe(0);
  });

  it("a provider submission failure refunds the reserve in full", async () => {
    providerState.fails = true;
    const res = await postImage(IMG_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-img-ok", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });
});
