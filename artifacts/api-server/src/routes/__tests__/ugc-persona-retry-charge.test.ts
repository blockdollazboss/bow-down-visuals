/**
 * R5-E06 — /api/ugc-ads/persona: a charge's idempotency key must not
 * survive its own failure refund.
 *
 * The defect (Stack 1000 Round 5 census, Family E): the persona
 * charge lands under a key derived from the creator description; a
 * generation failure refunded with plain refundCredits and never
 * voided the key, so a retry with the same description re-entered
 * the charge, was suppressed as a replay, and image generation ran
 * for net 0 VB. (The sibling ad-video handler is NOT in this class —
 * its key mixes a persisted attempt counter, so each retry keys
 * fresh; it is untouched.)
 *
 * The fix follows the in-tree void pattern (avatar-presenter /
 * mastering / theme-packs): the persona refund closure voids the
 * charge key once the refund lands. Pinned here over real HTTP
 * against the real router, credits faked at the module seam (the
 * fake models the real contract: a second charge under a landed key
 * is suppressed; voiding frees the key):
 *   1. charge → generation failure → refund → retry CHARGES AGAIN
 *      and delivers the persona;
 *   2. replay-safe: a successful persona retried with no intervening
 *      failure charges ONCE;
 *   3. insufficient-funds retry after a refunded failure answers a
 *      clean 402 — no provider call, no partial charge.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "00000000-0000-4000-8000-00000000e06a";

const h = vi.hoisted(() => ({
  balance: 0,
  userCredits: 0,
  deductions: [] as Array<{ userId: string; cost: number; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number }>,
  voided: [] as string[],
  chargedKeys: new Set<string>(),
  imageCalls: 0,
  imageFails: false,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = h.userCredits;
    req.log = { info: () => {}, error: () => {}, warn: () => {} };
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
  generationLimiter: (_req: any, _res: any, next: any) => next(),
  freeAiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError: class LedgerWriteError extends Error {},
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) =>
      typeof clientKey === "string" && clientKey.trim().length >= 8
        ? `${scope}:${userId}:client:${clientKey.trim()}`
        : `${scope}:${userId}:${typeof intent === "string" ? intent : JSON.stringify(intent)}`,
    chargeCredits: async (
      userId: string,
      cost: number,
      _record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      const key = opts?.idempotencyKey ?? null;
      if (key && h.chargedKeys.has(key)) return h.balance; // suppressed replay
      if (h.balance < cost) throw new OutOfCreditsError();
      h.balance -= cost;
      if (key) h.chargedKeys.add(key);
      h.deductions.push({ userId, cost, key });
      return h.balance;
    },
    refundCredits: async (userId: string, amount: number) => {
      h.balance += amount;
      h.refunds.push({ userId, amount });
    },
    voidChargeIdempotencyKey: async (key: string) => {
      h.voided.push(key);
      return h.chargedKeys.delete(key);
    },
  };
});

vi.mock("../../lib/ai-clients", () => ({
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => ({
          choices: [{ message: { content: JSON.stringify({ hook: "hi", lines: [], cta: "go" }) } }],
        }),
      },
    },
    images: {
      generate: async () => {
        h.imageCalls++;
        if (h.imageFails) throw new Error("image provider down");
        return { data: [{ b64_json: Buffer.from("fake-png-bytes").toString("base64") }] };
      },
    },
  }),
}));

vi.mock("../../lib/objectStorage", () => ({
  SUPABASE_CLIPS_BUCKET: "generated-clips",
  normalizeToStorageRef: (v: string | null | undefined) => v ?? null,
  refreshSupabaseStorageUrl: async (v: string) => v,
  refreshSupabaseStorageUrlsDeep: async (v: unknown) => v,
  uploadPublicMediaToR2: async (_bucket: string, path: string) => `https://r2.test/${path}`,
  uploadFileStreamToSupabaseStorage: async (_bucket: string, path: string) =>
    `supabase://generated-clips/${path}`,
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async (v: string) => v,
}));

vi.mock("../../lib/brand-record", () => ({
  readBrandKit: async () => null,
}));

vi.mock("@runwayml/sdk", () => {
  class FakeRunway {
    imageToVideo = { create: async () => ({ id: "task-img" }) };
    textToVideo = { create: async () => ({ id: "task-txt" }) };
    tasks = { retrieve: async () => ({ status: "SUCCEEDED", output: ["https://runway.test/out.mp4"] }) };
  }
  return { default: FakeRunway };
});

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    db: {
      select: () => {
        throw new Error("persona tests must not query the db");
      },
    },
  };
});

import ugcAdsRouter from "../ugc-ads";

let server: ReturnType<typeof express.application.listen>;
let base = "";

async function postPersona(): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}/ugc-ads/persona`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      description: "A 28-year-old sneaker reviewer from Atlanta, braids, gold hoops.",
    }),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", ugcAdsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.balance = 1_000;
  h.userCredits = 100_000;
  h.deductions = [];
  h.refunds = [];
  h.voided = [];
  h.chargedKeys = new Set();
  h.imageCalls = 0;
  h.imageFails = false;
});

describe("R5-E06 — ugc persona retry after a refunded failure", () => {
  it("charge → failure → refund → retry CHARGES AGAIN and delivers", async () => {
    h.imageFails = true;
    const first = await postPersona();
    expect(first.status).toBe(502);
    expect(h.deductions).toHaveLength(1);
    expect(h.deductions[0]!.key).toMatch(/^ugc-persona:/);
    expect(h.refunds).toEqual([{ userId: USER, amount: 100 }]);
    expect(h.balance).toBe(1_000);
    expect(h.voided).toEqual([h.deductions[0]!.key]);
    expect(h.chargedKeys.has(h.deductions[0]!.key!)).toBe(false);

    h.imageFails = false;
    const retry = await postPersona();
    expect(retry.status).toBe(200);
    expect(retry.json?.personaUrl).toContain("https://r2.test/ugc-personas/");
    expect(h.deductions).toHaveLength(2);
    expect(h.deductions[1]!.key).toBe(h.deductions[0]!.key);
    expect(h.balance).toBe(900);
    expect(h.imageCalls).toBe(2);
  });

  it("replay-safe: a successful persona retried with no failure charges once", async () => {
    const first = await postPersona();
    const second = await postPersona();
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(h.deductions).toHaveLength(1);
    expect(h.refunds).toHaveLength(0);
    expect(h.voided).toHaveLength(0);
    expect(h.balance).toBe(900);
  });

  it("insufficient-funds retry after a refunded failure answers a clean 402", async () => {
    h.imageFails = true;
    const first = await postPersona();
    expect(first.status).toBe(502);
    expect(h.balance).toBe(1_000);

    /* Drained below the price; the retry's charge refuses cleanly. */
    h.balance = 50;
    h.imageFails = false;
    const retry = await postPersona();
    expect(retry.status).toBe(402);
    expect(retry.json?.error).toBe("out_of_credits");
    expect(h.deductions).toHaveLength(1);
    expect(h.imageCalls).toBe(1); // no provider call on the 402
    expect(h.balance).toBe(50);
  });
});
