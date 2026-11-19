/**
 * D-06 (Stack 50 Wave 3) — Quote-finder charge idempotency.
 *
 * POST /find-quotes charged 150 VB with no idempotency key, no claim
 * and no stored-result replay — the outlier against the house CA-R
 * standard its sibling generate routes follow (comment-replies et
 * al.). A double-click or retried POST charged twice for the same
 * transcript. Pins for the fix, mirroring comment-replies:
 *  - every charge carries a buildChargeIdempotencyKey key;
 *  - a replay returns the STORED result — no second charge, no
 *    second provider call;
 *  - a distinct transcript charges again;
 *  - a provider failure refunds via refundCreditsGuaranteed WITH the
 *    key (which voids it), so the retry charges fresh, not free.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  charges: [] as Array<{ amount: number; idempotencyKey?: string }>,
  guaranteedRefunds: [] as Array<{ amount: number; idempotencyKey?: string | null }>,
  chargedKeys: new Set<string>(),
  stored: new Map<string, Record<string, unknown>>(),
  providerCalls: 0,
  providerThrows: false,
}));

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    req.userCredits = 1000;
    next();
  },
}));

vi.mock("../../../lib/credits", () => ({
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  buildChargeIdempotencyKey: (
    scope: string,
    userId: string,
    clientKey: string | null | undefined,
    intent: Record<string, unknown>,
  ) =>
    clientKey
      ? `${scope}:${userId}:client:${clientKey}`
      : `${scope}:${userId}:auto:${JSON.stringify(intent)}`,
  chargeCredits: vi.fn(async (_u: string, amount: number, _meta: any, opts: any) => {
    const key = opts?.idempotencyKey as string | undefined;
    if (key) {
      if (h.chargedKeys.has(key)) return 850; // replay — no second charge
      h.chargedKeys.add(key);
    }
    h.charges.push({ amount, idempotencyKey: key });
    return 850;
  }),
  refundCredits: vi.fn(async () => {}),
  /* The real guaranteed refund voids the charge key when the refund
     lands — the fake mirrors that so the retry-charge pin is real. */
  refundCreditsGuaranteed: vi.fn(async (_u: string, amount: number, _meta: any, opts: any) => {
    h.guaranteedRefunds.push({ amount, idempotencyKey: opts?.idempotencyKey ?? null });
    if (opts?.idempotencyKey) h.chargedKeys.delete(opts.idempotencyKey);
    return true;
  }),
}));

vi.mock("../../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_rail: string, key: string) =>
    h.stored.get(key) ?? null,
  storeGenerationResult: async (_rail: string, key: string, _u: string, body: Record<string, unknown>) => {
    if (!h.stored.has(key)) h.stored.set(key, body);
  },
}));

vi.mock("../../../lib/transcription", () => ({
  transcribeAudioTimed: vi.fn(async () => ({ segments: [] })),
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
  getOpenAI: () => ({
    chat: {
      completions: {
        create: vi.fn(async () => {
          h.providerCalls += 1;
          if (h.providerThrows) throw new Error("provider exploded");
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    moments: [
                      {
                        quote: "This is the moment everything changed for us.",
                        time: "0:12",
                        whyShareable: "A mic-drop turning point.",
                        captions: { tiktok: "wait for it", x: "this.", instagram: "the turn" },
                      },
                    ],
                  }),
                },
              },
            ],
          };
        }),
      },
    },
  }),
}));

import quoteFinderRouter from "../quote-finder";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

const TRANSCRIPT =
  "Welcome back to the show. This is the moment everything changed for us, honestly.";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(quoteFinderRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  h.charges = [];
  h.guaranteedRefunds = [];
  h.chargedKeys = new Set();
  h.stored = new Map();
  h.providerCalls = 0;
  h.providerThrows = false;
  vi.clearAllMocks();
});

async function postQuotes(body: unknown) {
  const r = await realFetch(`${baseUrl}/find-quotes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

describe("D-06 — quote-finder charge key + stored-result replay", () => {
  it("charges 150 VB once under a derived key and returns the moments", async () => {
    const r = await postQuotes({ transcript: TRANSCRIPT });
    expect(r.status).toBe(200);
    expect(r.json.count).toBe(1);
    expect(r.json.moments[0].quote).toContain("moment everything changed");
    expect(r.json.creditsRemaining).toBe(850);
    expect(h.charges).toHaveLength(1);
    expect(h.charges[0]!.amount).toBe(150);
    expect(h.charges[0]!.idempotencyKey).toMatch(/^quote-finder:user-1:auto:/);
    expect(h.providerCalls).toBe(1);
  });

  it("replay of the same transcript returns the stored result — no second charge, no second provider call", async () => {
    const first = await postQuotes({ transcript: TRANSCRIPT });
    const replay = await postQuotes({ transcript: TRANSCRIPT });
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
    expect(replay.json.moments).toEqual(first.json.moments);
    expect(replay.json.creditsRemaining).toBe(first.json.creditsRemaining);
    expect(h.charges).toHaveLength(1);
    expect(h.providerCalls).toBe(1);
  });

  it("a distinct transcript is a new purchase — charges again", async () => {
    await postQuotes({ transcript: TRANSCRIPT });
    const second = await postQuotes({
      transcript: "A completely different episode with entirely different quotable lines in it.",
    });
    expect(second.status).toBe(200);
    expect(second.json.replayed).toBeUndefined();
    expect(h.charges).toHaveLength(2);
    expect(h.charges[1]!.amount).toBe(150);
    expect(h.providerCalls).toBe(2);
  });

  it("a client attempt key scopes the charge and replays under it", async () => {
    const body = { transcript: TRANSCRIPT, idempotencyKey: "qf-attempt-1" };
    const first = await postQuotes(body);
    const replay = await postQuotes(body);
    expect(first.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
    expect(h.charges).toEqual([
      { amount: 150, idempotencyKey: "quote-finder:user-1:client:qf-attempt-1" },
    ]);
    expect(h.providerCalls).toBe(1);
  });

  it("provider failure refunds with the key attached (voiding it) — the retry charges fresh", async () => {
    h.providerThrows = true;
    const failed = await postQuotes({ transcript: TRANSCRIPT });
    expect(failed.status).toBe(500);
    expect(h.charges).toHaveLength(1);
    expect(h.guaranteedRefunds).toHaveLength(1);
    expect(h.guaranteedRefunds[0]!.amount).toBe(150);
    expect(h.guaranteedRefunds[0]!.idempotencyKey).toBe(h.charges[0]!.idempotencyKey);

    h.providerThrows = false;
    const retry = await postQuotes({ transcript: TRANSCRIPT });
    expect(retry.status).toBe(200);
    expect(retry.json.replayed).toBeUndefined();
    expect(h.charges).toHaveLength(2); // charged again — not a free replay
    expect(h.providerCalls).toBe(2);
  });
});
