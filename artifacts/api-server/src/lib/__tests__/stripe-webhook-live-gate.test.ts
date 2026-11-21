/**
 * stripe-webhook-live-gate.test.ts — W2-33 composition pin.
 *
 * The webhook handler's fail-closed ack is CORRECT and unchanged: when
 * the guarded client refuses the configured key, the handler acks 200
 * and processes nothing (no 500 retry loop, no unverified processing).
 * What W2-33 changes is WHEN the guard refuses. This suite drives the
 * REAL stripeWebhookHandler with the REAL lib/stripe-client (unlike
 * qcproof-webhook-sweep, which mocks the client) and proves the two
 * compose:
 *   - live key + flag OFF  → client refused → 200 ack, warning is the
 *     house code (D5-06: the raw refusal text stays in the log only,
 *     never in the payload to this unauthenticated caller),
 *     signature verification never reached;
 *   - live key + flag ON   → client constructs → the handler proceeds
 *     to signature verification, which refuses the forged signature
 *     with the SDK's 400 — proof the gate let it through;
 *   - test key (any flag)  → same 400 path as today.
 *
 * Only the logger, the Supabase admin probe, and referral awards are
 * mocked — none of them is reached on these legs anyway.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../supabase-admin", () => ({
  getSupabaseAdmin: vi.fn(() => ({})),
}));

vi.mock("../../routes/referrals", () => ({
  awardReferralPayout: vi.fn(async () => 0),
}));

import { stripeWebhookHandler } from "../stripe-webhook";

/* Key fixtures are assembled so no literal secret-shaped string
   exists in source (same discipline as stripe-guards.test.ts). */
const LIVE_KEY_FIXTURE = "sk_" + "live_" + "0".repeat(24);
const TEST_KEY_FIXTURE = "sk_" + "test_" + "0".repeat(24);

const ENV_KEYS = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_LIVE_ENABLED"] as const;
const savedEnv: Record<string, string | undefined> = {};

function makeRes() {
  const res = {
    statusCode: 0,
    body: undefined as Record<string, unknown> | undefined,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: Record<string, unknown>) {
      res.body = body;
      return res;
    },
  };
  return res;
}

async function deliver() {
  const res = makeRes();
  await stripeWebhookHandler(
    {
      headers: { "stripe-signature": "t=1,v1=forged" },
      body: Buffer.from("{}"),
    } as never,
    res as never,
  );
  return res;
}

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_" + "0".repeat(12);
  delete process.env["STRIPE_LIVE_ENABLED"];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("webhook × STRIPE_LIVE_ENABLED gate (W2-33)", () => {
  it("live key without the flag: fail-closed 200 ack, nothing processed", async () => {
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    const res = await deliver();
    expect(res.statusCode).toBe(200);
    expect(res.body?.["received"]).toBe(true);
    /* D5-06: house warning code only — the raw guarded-client
       refusal ("test mode only" …) must NOT reach the payload. */
    expect(res.body?.["warning"]).toBe("stripe_client_refused");
    expect(String(res.body?.["warning"] ?? "")).not.toMatch(/test mode only/);
  });

  it("live key with STRIPE_LIVE_ENABLED=1: gate passes, forged signature is refused 400 by verification", async () => {
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    process.env["STRIPE_LIVE_ENABLED"] = "1";
    const res = await deliver();
    expect(res.statusCode).toBe(400);
    expect(String(res.body?.["error"] ?? "")).toMatch(/signature verification failed/i);
  });

  it("test key: proceeds to signature verification with or without the flag (400 on forged sig)", async () => {
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    const off = await deliver();
    expect(off.statusCode).toBe(400);
    process.env["STRIPE_LIVE_ENABLED"] = "1";
    const on = await deliver();
    expect(on.statusCode).toBe(400);
  });
});
