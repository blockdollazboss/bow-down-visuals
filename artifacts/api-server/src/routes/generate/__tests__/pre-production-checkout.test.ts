/**
 * POST /api/pre-production/{bible,storyboard,image} — the checkouts
 * (S1000-R4-E31, E32, E33).
 *
 * The production bible (100 VB), storyboard (100 VB) and image
 * (200 VB) rails were never driven by a checkout test — only a
 * source-shape charge-order reading in spend-pacing-charge-order
 * touched them. Pinned here against the REAL router with the house
 * money-test pattern (show-notes-checkout.test.ts): a fake credits
 * ledger with the real chargeCredits contract (idempotency-key
 * dedupe, OutOfCreditsError), the real replay guard over a fake
 * stored-results rail, and a stubbed OpenAI client (chat + images).
 * For EACH rail:
 *   - success charges the displayed price exactly once and returns
 *     the result + creditsAfter;
 *   - a retry of the same request is NOT charged twice (replay
 *     answers first, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a charge that refuses mid-flight → 402, no charge;
 *   - a failed generation refunds the charge in full.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-prepro-ok" as string | null,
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

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async (args: any) => {
          providerState.chatCalls++;
          if (providerState.fails) throw new Error("provider down");
          const prompt = String(args?.messages?.[0]?.content ?? "");
          const content = prompt.includes("STORYBOARD")
            ? JSON.stringify({
                shots: [
                  { shotNumber: 1, description: "The artist steps into a shaft of neon light.", cameraAngle: "low-angle dolly-in", durationSec: 4 },
                  { shotNumber: 2, description: "Crowd hands rise as the beat drops.", cameraAngle: "overhead drone", durationSec: 5 },
                ],
              })
            : JSON.stringify({
                concept: "A one-night odyssey through the city that raised him.",
                visualStyle: "gritty 35mm film, neon-noir",
                colorPalette: "gold #C9A84C, black, deep teal",
                locations: "Rooftop over downtown; subway platform; marble lobby",
                wardrobe: "Black tailored coat, gold chain",
                propsNeeded: "vintage microphone, chess set",
                cast: "The artist, two dancers",
                mood: "Dark, cinematic",
                doNotChange: "Tattoo placement and gold chain never change",
              });
          return { choices: [{ message: { content } }] };
        },
      },
    },
    images: {
      generate: async () => {
        providerState.imageCalls++;
        if (providerState.fails) throw new Error("provider down");
        return { data: [{ b64_json: Buffer.from("fake-png-bytes").toString("base64") }] };
      },
      edit: async () => {
        providerState.imageCalls++;
        if (providerState.fails) throw new Error("provider down");
        return { data: [{ b64_json: Buffer.from("fake-png-bytes").toString("base64") }] };
      },
    },
  }),
}));

vi.mock("../../../lib/co-stars", () => ({
  buildCoStarContext: async () => "",
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (objectName: string) => `supabase://generated/${objectName}`,
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.test/${ref}`,
  refreshSupabaseStorageUrlsDeep: async (v: unknown) => v,
}));

vi.mock("../../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async (url: string) => url,
}));

vi.mock("../../../lib/brand-record", () => ({
  readBrandKit: async () => null,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const emptyChain: any = {
    where: () => emptyChain,
    orderBy: () => emptyChain,
    limit: async () => [],
    then: (resolve: (v: unknown) => void) => resolve([]),
  };
  return {
    ...actual,
    db: {
      select: () => ({ from: () => emptyChain }),
      insert: () => ({ values: () => ({ returning: async () => [] }) }),
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
      delete: () => ({ where: async () => [] }),
    },
  };
});

import preProductionRouter from "../pre-production";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(preProductionRouter);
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
  providerState.chatCalls = 0;
  providerState.imageCalls = 0;
  providerState.fails = false;
  testState.userCredits = 100_000;
});

async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

const BIBLE_BODY = { songTitle: "Midnight Ledger", genre: "Hip-hop", mood: "Dark, cinematic", artistName: "Nova Rey" };
const STORYBOARD_BODY = { songTitle: "Midnight Ledger", shotCount: 4, bible: { concept: "A one-night odyssey." } };
const IMAGE_BODY = { kind: "asset", category: "Prop", prompt: "A vintage gold microphone on black marble" };

describe("POST /pre-production/bible charges the displayed 100 VB (E31)", () => {
  it("charges 100 once and returns the bible + creditsAfter", async () => {
    testState.userId = "user-bible-ok";
    const res = await post("/pre-production/bible", BIBLE_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.bible?.concept).toContain("one-night odyssey");
    expect(res.json?.creditsAfter).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({ userId: "user-bible-ok", cost: 100, action: "Production Bible" });
    expect(creditState.deductions[0]!.key).toMatch(/^pre-production-bible:/);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.chatCalls).toBe(1);
  });

  it("a retry is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-bible-retry";
    const first = await post("/pre-production/bible", BIBLE_BODY);
    const second = await post("/pre-production/bible", BIBLE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(providerState.chatCalls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-bible-broke";
    testState.userCredits = 50;
    const res = await post("/pre-production/bible", BIBLE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.chatCalls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-bible-refused";
    creditState.failMode = "out_of_credits";
    const res = await post("/pre-production/bible", BIBLE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.chatCalls).toBe(0);
  });

  it("a failed generation refunds the charge in full", async () => {
    testState.userId = "user-bible-fail";
    providerState.fails = true;
    const res = await post("/pre-production/bible", BIBLE_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-bible-fail", amount: 100 });
    expect(creditState.balance).toBe(100_000);
  });
});

describe("POST /pre-production/storyboard charges the displayed 100 VB (E32)", () => {
  it("charges 100 once and returns the shots + creditsAfter", async () => {
    testState.userId = "user-storyboard-ok";
    const res = await post("/pre-production/storyboard", STORYBOARD_BODY);
    expect(res.status).toBe(200);
    expect(res.json?.shots).toHaveLength(2);
    expect(res.json?.creditsAfter).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({ userId: "user-storyboard-ok", cost: 100, action: "Storyboard" });
    expect(creditState.deductions[0]!.key).toMatch(/^pre-production-storyboard:/);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.chatCalls).toBe(1);
  });

  it("a retry is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-storyboard-retry";
    const first = await post("/pre-production/storyboard", STORYBOARD_BODY);
    const second = await post("/pre-production/storyboard", STORYBOARD_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(providerState.chatCalls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-storyboard-broke";
    testState.userCredits = 50;
    const res = await post("/pre-production/storyboard", STORYBOARD_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.chatCalls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-storyboard-refused";
    creditState.failMode = "out_of_credits";
    const res = await post("/pre-production/storyboard", STORYBOARD_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.chatCalls).toBe(0);
  });

  it("a failed generation refunds the charge in full", async () => {
    testState.userId = "user-storyboard-fail";
    providerState.fails = true;
    const res = await post("/pre-production/storyboard", STORYBOARD_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-storyboard-fail", amount: 100 });
    expect(creditState.balance).toBe(100_000);
  });
});

describe("POST /pre-production/image charges the displayed 200 VB (E33)", () => {
  it("charges 200 once and returns the image URL + creditsAfter", async () => {
    testState.userId = "user-ppimage-ok";
    const res = await post("/pre-production/image", IMAGE_BODY);
    expect(res.status).toBe(200);
    expect(typeof res.json?.imageUrl).toBe("string");
    expect(res.json?.creditsAfter).toBe(100_000 - 200);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({ userId: "user-ppimage-ok", cost: 200, action: "Production Asset" });
    expect(creditState.deductions[0]!.key).toMatch(/^pre-production-image:/);
    expect(creditState.balance).toBe(100_000 - 200);
    expect(providerState.imageCalls).toBe(1);
  });

  it("a retry is NOT charged twice (replay, free)", async () => {
    testState.userId = "user-ppimage-retry";
    const first = await post("/pre-production/image", IMAGE_BODY);
    const second = await post("/pre-production/image", IMAGE_BODY);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(providerState.imageCalls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userId = "user-ppimage-broke";
    testState.userCredits = 100;
    const res = await post("/pre-production/image", IMAGE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(res.json?.required).toBe(200);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.imageCalls).toBe(0);
  });

  it("a charge that refuses mid-flight → 402, no charge, no provider call", async () => {
    testState.userId = "user-ppimage-refused";
    creditState.failMode = "out_of_credits";
    const res = await post("/pre-production/image", IMAGE_BODY);
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.imageCalls).toBe(0);
  });

  it("a failed generation refunds the charge in full", async () => {
    testState.userId = "user-ppimage-fail";
    providerState.fails = true;
    const res = await post("/pre-production/image", IMAGE_BODY);
    expect(res.status).toBe(500);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: "user-ppimage-fail", amount: 200 });
    expect(creditState.balance).toBe(100_000);
  });
});
