/**
 * payments-config.test.ts — W2-34: GET /api/payments/config.
 *
 * The public server-config channel (the push/config pattern) that the
 * FE's test-mode copy now rides on. It must report the server's
 * EFFECTIVE Stripe mode (lib/stripe-client getStripeMode, W2-33 gate
 * applied):
 *   test key                       → { mode: "test", testMode: true }
 *   live key + STRIPE_LIVE_ENABLED=1 → { mode: "live", testMode: false }
 *   live key, flag off             → { mode: "unconfigured", … } —
 *     the gate refuses that key, so the server is NOT in live mode
 *     and must never report test mode either;
 *   no key / garbage key           → { mode: "unconfigured", … }.
 * It is public (the pricing page is public) and leaks no key material.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock("../../lib/credits", () => ({
  canBuyCreditPack: async () => true,
  CREDIT_PACK_SALES_PAUSED_MESSAGE: "Credit pack sales are paused right now.",
}));

vi.mock("../../lib/payment-record", () => ({
  countCompletedCreditPurchases: async () => 0,
  fulfillCreditPurchase: async () => ({ outcome: "completed", newCredits: 1000 }),
  getStripePaymentStatus: async () => null,
  getPaymentHistory: async () => [],
}));

import stripePaymentsRouter from "../stripe-payments";

/* Assembled fixtures — no literal secret-shaped strings in source. */
const LIVE_KEY_FIXTURE = "sk_" + "live_" + "0".repeat(24);
const TEST_KEY_FIXTURE = "sk_" + "test_" + "0".repeat(24);

const realFetch = globalThis.fetch;
let server: ReturnType<typeof express.application.listen>;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", stripePaymentsRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.on("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const ENV_KEYS = ["STRIPE_SECRET_KEY", "STRIPE_LIVE_ENABLED"] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

async function getConfig() {
  const r = await realFetch(`${baseUrl}/payments/config`);
  return { status: r.status, text: await r.text() };
}

describe("GET /api/payments/config (W2-34)", () => {
  it("is public and reports test mode for a test key", async () => {
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    const { status, text } = await getConfig();
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ mode: "test", testMode: true });
  });

  it("reports live only for a live key WITH STRIPE_LIVE_ENABLED=1", async () => {
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    process.env["STRIPE_LIVE_ENABLED"] = "1";
    const { status, text } = await getConfig();
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ mode: "live", testMode: false });
  });

  it("a live key without the flag is unconfigured — never test, never live", async () => {
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    const { text } = await getConfig();
    expect(JSON.parse(text)).toEqual({ mode: "unconfigured", testMode: false });
  });

  it("no key or an unrecognized key is unconfigured", async () => {
    const noKey = await getConfig();
    expect(JSON.parse(noKey.text)).toEqual({ mode: "unconfigured", testMode: false });
    process.env["STRIPE_SECRET_KEY"] = "not-a-stripe-key";
    const garbage = await getConfig();
    expect(JSON.parse(garbage.text)).toEqual({ mode: "unconfigured", testMode: false });
  });

  it("never leaks key material", async () => {
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    const { text } = await getConfig();
    expect(text).not.toContain("sk_");
    expect(text).not.toContain(TEST_KEY_FIXTURE);
  });
});
