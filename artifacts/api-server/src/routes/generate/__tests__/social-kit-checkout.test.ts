/**
 * POST /api/social-kit — the checkout (S1000-R4-E16).
 *
 * Generating a full social media kit spends 400 Visual Bucs, but no
 * test ever drove this rail (only a helper import elsewhere). Pinned
 * here against the REAL router with the house money-test pattern
 * (press-release-checkout.test.ts): a fake credits ledger with the
 * real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, stubbed storage,
 * and a stubbed OpenAI image client returning a tiny real PNG — the
 * route's own ffmpeg fit-to-size step runs for real on it (no
 * network, no provider spend):
 *   - success charges 400 exactly once and returns the asset set +
 *     creditsRemaining;
 *   - a retry of the same request is NOT charged twice (durable
 *     replay answers first, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge, no provider call;
 *   - a failed generation refunds the charge in full (route answers 500).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-sk-ok" as string | null,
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

/* 1x1 transparent PNG — real bytes, so the route's ffmpeg
   scale/crop step can run on it for the non-square assets. */
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    images: {
      generate: async () => {
        providerState.calls++;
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

import socialKitRouter from "../social-kit";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(socialKitRouter);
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

const KIT_BODY = {
  brandName: "Maya Rue",
  tagline: "Late-night songs, honest rooms",
  style: "gold-luxury",
  highlightNames: ["About"],
};

async function postKit(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/social-kit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /social-kit charges the displayed 400 VB", () => {
  it("charges 400 once and returns the full asset set + creditsRemaining", async () => {
    testState.userId = "user-sk-ok";
    const res = await postKit(KIT_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.brandName).toBe("Maya Rue");
    /* profile + banner + header + 1 highlight cover */
    expect(res.json?.assets).toHaveLength(4);
    expect(res.json?.assets.map((a: any) => a.asset)).toEqual([
      "profile-picture",
      "youtube-banner",
      "twitter-header",
      "highlight-cover-1",
    ]);
    expect(res.json?.creditsRemaining).toBe(100_000 - 400);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: "user-sk-ok",
      cost: 400,
      action: "Social Media Kit",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^social-kit:user-sk-ok:/);
    expect(providerState.calls).toBe(4);
  });

  it("a retry of the same request is NOT charged twice (durable replay, free)", async () => {
    testState.userId = "user-sk-retry";
    const first = await postKit(KIT_BODY);
    const second = await postKit(KIT_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 400);
    expect(providerState.calls).toBe(4);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-sk-broke";
    testState.userCredits = 399;
    const res = await postKit(KIT_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-sk-refused";
    creditState.failMode = "out_of_credits";
    const res = await postKit(KIT_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed generation refunds the charge in full (500)", async () => {
    testState.userId = "user-sk-fail";
    providerState.fails = true;
    const res = await postKit(KIT_BODY);
    expect(res.status).toBe(500);
    expect(res.json?.error).toBe("Social kit generation failed.");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-sk-fail", amount: 400 });
    expect(creditState.balance).toBe(100_000);
  });
});
