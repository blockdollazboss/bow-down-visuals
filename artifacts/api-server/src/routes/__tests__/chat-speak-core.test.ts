/**
 * chat-speak core (runChatSpeak) — the operator's door into the rail,
 * tested against the REAL handler body with the same fakes the route
 * suite uses (in-memory credits with real idempotency semantics,
 * storage faked, ElevenLabs faked through global fetch — no real
 * provider call ever leaves this file).
 *
 * Pins the rail discipline through the CORE transport:
 *  - happy path charges exactly CHAT_SPEAK_CREDITS once and returns
 *    the playable URL; synthesis receives the forSpeech respelling
 *  - the caller's idempotency key rides into the derived charge key:
 *    a replayed core call with the same key does not double-charge
 *  - voice_not_ready (voice env unset) → 503, ZERO charges, no
 *    provider call; missing provider key → 503, zero charges
 *  - provider failure → 502 with refund exactly once + key voided
 *    exactly once (net zero)
 *  - insufficient balance → 402, no charge, no provider call
 *  - empty text → 400 through the core's own validation, no charge
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

const state = vi.hoisted(() => ({
  balance: 1000,
  charges: [] as { amount: number; key: string }[],
  refunds: [] as number[],
  chargedKeys: new Set<string>(),
  voids: [] as string[],
  providerCalls: 0,
  providerFails: false,
  providerTexts: [] as string[],
  uploads: 0,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error { readonly code = "OUT_OF_CREDITS"; }
  class LedgerWriteError extends Error { readonly code = "LEDGER_WRITE"; }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (
      scope: string,
      userId: string,
      clientKey: unknown,
      intent: unknown,
    ) =>
      typeof clientKey === "string" && clientKey.trim().length >= 8
        ? `${scope}:${userId}:client:${clientKey.trim()}`
        : `${scope}:${userId}:${JSON.stringify(intent)}`,
    chargeCredits: async (
      _userId: string,
      cost: number,
      _rec: unknown,
      opts?: { idempotencyKey?: string },
    ) => {
      const key = opts?.idempotencyKey ?? "";
      if (key && state.chargedKeys.has(key)) return state.balance;
      if (state.balance < cost) throw new OutOfCreditsError("out");
      state.balance -= cost;
      if (key) state.chargedKeys.add(key);
      state.charges.push({ amount: cost, key });
      return state.balance;
    },
    refundCredits: async (_userId: string, amount: number) => {
      state.balance += amount;
      state.refunds.push(amount);
      return state.balance;
    },
    voidChargeIdempotencyKey: async (key: string) => {
      state.voids.push(key);
      return state.chargedKeys.delete(key);
    },
  };
});

vi.mock("../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: async (fileName: string) => {
    state.uploads += 1;
    return `https://storage.example/${fileName}`;
  },
  refreshSupabaseStorageUrl: async (url: string) => `${url}?signed=play`,
}));

import { runChatSpeak, CHAT_SPEAK_CREDITS } from "../chat-speak";

const realFetch = globalThis.fetch;
const log = { info: () => {}, warn: () => {}, error: () => {} };

function deps() {
  return { userId: "user-1", userCredits: state.balance, log };
}

function castTheVoice() {
  process.env["THY_CHEAT_CODE_VOICE_ID"] = "king-voice-id";
}

beforeEach(() => {
  state.balance = 1000;
  state.charges = [];
  state.refunds = [];
  state.chargedKeys = new Set();
  state.voids = [];
  state.providerCalls = 0;
  state.providerFails = false;
  state.providerTexts = [];
  state.uploads = 0;
  delete process.env["THY_CHEAT_CODE_VOICE_ID"];
  process.env["ELEVENLABS_API_KEY"] = "test-key-not-real";
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url = String(input);
    if (url.includes("api.elevenlabs.io")) {
      state.providerCalls += 1;
      try {
        const body = JSON.parse(
          (init as { body?: string } | undefined)?.body ?? "{}",
        ) as { text?: unknown };
        if (typeof body.text === "string") state.providerTexts.push(body.text);
      } catch { /* best-effort */ }
      if (state.providerFails) return new Response("provider exploded", { status: 500 });
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }
    return realFetch(input as never, init as never);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  delete process.env["THY_CHEAT_CODE_VOICE_ID"];
  delete process.env["ELEVENLABS_API_KEY"];
});

describe("runChatSpeak — happy path", () => {
  it("charges exactly 100 once and returns the playable URL; synthesis gets the respelling", async () => {
    castTheVoice();
    const result = await runChatSpeak(deps(), { text: "Welcome to Bow Down Visuals." });
    expect(result.status).toBe(200);
    expect(String(result.body.audioPlayUrl)).toContain("signed=play");
    expect(result.body.creditsUsed).toBe(CHAT_SPEAK_CREDITS);
    expect(result.body.creditsRemaining).toBe(900);
    expect(state.charges).toHaveLength(1);
    expect(state.charges[0]!.amount).toBe(100);
    expect(state.providerTexts).toEqual(["Welcome to Bough Down Visuals."]);
    expect(state.uploads).toBe(1);
  });

  it("a replay with the same caller key does not double-charge", async () => {
    castTheVoice();
    const first = await runChatSpeak(deps(), {
      text: "Same words, spoken twice by accident.",
      idempotencyKey: "operator:pending-0001",
    });
    const second = await runChatSpeak(deps(), {
      text: "Same words, spoken twice by accident.",
      idempotencyKey: "operator:pending-0001",
    });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(state.charges).toHaveLength(1);
    expect(state.charges[0]!.key).toContain("operator:pending-0001");
    expect(state.balance).toBe(900);
  });
});

describe("runChatSpeak — not-ready gate before any charge", () => {
  it("voice uncast → 503 voice_not_ready, zero charges, no provider call", async () => {
    const result = await runChatSpeak(deps(), { text: "Welcome to the palace." });
    expect(result.status).toBe(503);
    expect(result.body.error).toBe("voice_not_ready");
    expect(String(result.body.message)).toContain("still being cast");
    expect(state.charges).toHaveLength(0);
    expect(state.providerCalls).toBe(0);
    expect(state.balance).toBe(1000);
  });

  it("provider key missing → 503, zero charges, no provider call", async () => {
    castTheVoice();
    delete process.env["ELEVENLABS_API_KEY"];
    const result = await runChatSpeak(deps(), { text: "Welcome to the palace." });
    expect(result.status).toBe(503);
    expect(state.charges).toHaveLength(0);
    expect(state.providerCalls).toBe(0);
  });
});

describe("runChatSpeak — failure discipline", () => {
  it("provider failure → 502, refund exactly once, void exactly once, net zero", async () => {
    castTheVoice();
    state.providerFails = true;
    const result = await runChatSpeak(deps(), {
      text: "This one fails at the provider.",
      idempotencyKey: "operator:pending-flaky",
    });
    expect(result.status).toBe(502);
    expect(String(result.body.error)).toContain("refunded");
    expect(state.refunds).toEqual([100]);
    expect(state.voids).toHaveLength(1);
    expect(state.balance).toBe(1000);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    castTheVoice();
    state.balance = 50;
    const result = await runChatSpeak(deps(), { text: "Can't afford this one." });
    expect(result.status).toBe(402);
    expect(result.body.error).toBe("out_of_credits");
    expect(state.charges).toHaveLength(0);
    expect(state.providerCalls).toBe(0);
  });

  it("empty text → 400 through the core's validation, no charge", async () => {
    castTheVoice();
    const result = await runChatSpeak(deps(), { text: "" });
    expect(result.status).toBe(400);
    expect(state.charges).toHaveLength(0);
    expect(state.providerCalls).toBe(0);
  });
});
