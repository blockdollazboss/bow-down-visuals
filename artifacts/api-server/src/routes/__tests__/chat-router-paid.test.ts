/**
 * chat-router — /api/chat rides the AI router in PAID-ENTRY mode
 * (Stack 20 item 17, ai-router follow-on #2).
 *
 * Pins:
 * - an operator turn is answered by the paid tier ONLY (the mocked
 *   OpenAI text model — the tier this surface has always used) and
 *   is RECORDED by the router's ledger seam: exactly one entry,
 *   action "operator-chat", tier "gpt-6-sol", provider "openai",
 *   the per-request model, a token-estimated provider cost flagged
 *   as an estimate, and the VB this rail charged (0 in free mode);
 * - the provider call shape is the one this route has always made
 *   (centralized text model, CHAT_MAX_OUTPUT_TOKENS ceiling);
 * - a provider failure ledgers a tier-"none" entry and surfaces as
 *   the route's own 500 — never as a free-tier / FAQ / exhaustion
 *   reply served with a 200;
 * - free mode still touches no money modules (the charge/refund
 *   rail is unchanged; the paid-mode rail keeps its own suite in
 *   chat-key-paid.test.ts).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => {
  process.env.CHAT_CREDIT_COST = "0";
  return {
    providerCalls: 0,
    providerMode: "ok" as "ok" | "throw",
    lastArgs: null as any,
    chargeCalls: 0,
    refundCalls: 0,
  };
});

const MODEL_REPLY = "All good, fin-friend.";

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error { readonly code = "OUT_OF_CREDITS"; }
  class LedgerWriteError extends Error { readonly code = "LEDGER_WRITE"; }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    chargeCredits: async () => { h.chargeCalls++; return 0; },
    refundCredits: async () => { h.refundCalls++; return 0; },
    buildChargeIdempotencyKey: () => "unused-free-key",
    voidChargeIdempotencyKey: async () => true,
  };
});

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async () => null,
  storeGenerationResult: async () => {},
}));

vi.mock("../../lib/ai-clients", () => ({
  getTextModel: () => "test-model",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async (args: any) => {
          h.providerCalls++;
          h.lastArgs = args;
          if (h.providerMode === "throw") throw new Error("provider down");
          return {
            choices: [{ message: { content: MODEL_REPLY } }],
            usage: { prompt_tokens: 1000, completion_tokens: 500 },
          };
        },
      },
    },
  }),
}));

/* Guest resolution with no session — the free path's maybeAuth. */
vi.mock("../../lib/optional-auth", () => ({
  resolveOptionalSession: async () => {},
}));

/* The operator protocol has its own suites — here it sits in its
   no-pending-action / no-intent / no-marker state. */
vi.mock("../../lib/operator-chat", () => ({
  buildReplyDoors: () => [],
  processOperatorPreTurn: async () => null,
  processOperatorIntentTurn: async () => null,
  processOperatorReply: async () => null,
}));

vi.mock("../../lib/rate-limit", () => {
  const pass = (_req: any, _res: any, next: any) => next();
  return {
    publicApiLimiter: pass,
    generationLimiter: pass,
    freeAiLimiter: pass,
    chatVoiceTranscribeLimiter: pass,
    freeExpensiveAiLimiter: pass,
    reportWriteLimiter: pass,
    apiKeyLimiter: pass,
    apiKeyGenerationLimiter: pass,
    isWorldStaticAssetPath: () => false,
    skipWorldStaticAssets: () => false,
  };
});

vi.mock("../../lib/logger", () => ({
  logger: { info() {}, error() {}, warn() {}, debug() {} },
}));

import chatRouter from "../chat";
import {
  resetAiRouterForTests,
  setAiCostLedgerSink,
  type AiCostLedgerEntry,
} from "../../lib/ai-router";

const ledgerEntries: AiCostLedgerEntry[] = [];

let server: any;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", chatRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  resetAiRouterForTests();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  h.providerCalls = 0;
  h.providerMode = "ok";
  h.lastArgs = null;
  h.chargeCalls = 0;
  h.refundCalls = 0;
  ledgerEntries.length = 0;
  /* The router's ledger seam — the same set* seam a durable sink
     plugs into at boot. Capturing here proves operator traffic
     reaches the seam. */
  setAiCostLedgerSink({ record: (e) => void ledgerEntries.push(e) });
});

async function postChat(body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}

describe("POST /api/chat — routed through the AI router as a paid turn", () => {
  it("answers on the paid tier and records exactly one ledger entry via the router seam", async () => {
    const res = await postChat({ message: "How do I grow my channel?" });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ reply: MODEL_REPLY, model: "test-model", creditCost: 0 });
    expect(h.providerCalls).toBe(1);

    /* The call shape this route has always made, now via the tier. */
    expect(h.lastArgs.model).toBe("test-model");
    expect(h.lastArgs.max_completion_tokens).toBe(500);
    expect(h.lastArgs.messages.at(-1)).toEqual({ role: "user", content: "How do I grow my channel?" });

    expect(ledgerEntries).toHaveLength(1);
    expect(ledgerEntries[0]).toMatchObject({
      action: "operator-chat",
      tier: "gpt-6-sol",
      provider: "openai",
      model: "test-model",
      costIsEstimate: true,
      vbCharged: 0,
      userId: "anon",
    });
    /* 1,000 in @ $2/1M + 500 out @ $10/1M = $0.007 estimated. */
    expect(ledgerEntries[0].estimatedProviderCostUsd).toBeCloseTo(0.007);

    /* Free mode: the money rail is untouched, as before. */
    expect(h.chargeCalls).toBe(0);
    expect(h.refundCalls).toBe(0);
  });

  it("a provider failure ledgers tier none and returns the route's 500 — no free-tier answer", async () => {
    h.providerMode = "throw";
    const res = await postChat({ message: "How do I grow my channel?" });
    expect(res.status).toBe(500);
    expect(res.json.reply).toBeUndefined();
    expect(h.providerCalls).toBe(1);
    expect(ledgerEntries).toHaveLength(1);
    expect(ledgerEntries[0]).toMatchObject({
      action: "operator-chat",
      tier: "none",
      provider: "none",
      model: "",
      estimatedProviderCostUsd: 0,
      costIsEstimate: false,
    });
  });
});
