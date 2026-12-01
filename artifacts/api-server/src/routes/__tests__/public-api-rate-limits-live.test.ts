/**
 * API-key rate limiters, fired for real (S1000-E05).
 *
 * The speed limits on the public API key doors (apiKeyLimiter
 * 120/min/key, apiKeyGenerationLimiter 10/min/key) were only ever
 * faked as "let everything through" in tests
 * (chat-key-free.test.ts:87-88) — no test proved a flooding API
 * key gets stopped. Pinned here: the REAL public-api router +
 * the REAL limiters (nothing mocked off) with only the key auth
 * and the data seams faked (a controllable key id, a canned
 * profile row, a stubbed bio generation):
 *   - the 121st read under one key in a minute is a 429;
 *   - the 11th bio generation under one key in a minute is a 429;
 *   - both budgets are per-key: a second key is unaffected.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const USER = "00000000-0000-4000-8000-00000000000a";

const h = vi.hoisted(() => ({
  keyId: "key-live-1" as string,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = USER;
    req.userCredits = 100_000;
    next();
  },
}));

/* The key door: a controllable key id (per-key isolation rides
 * on it), the key's owner, and a spendable balance. */
vi.mock("../../middlewares/require-api-key", () => ({
  requireApiKey: (_scope: string) => (req: any, _res: any, next: any) => {
    req.apiKeyId = h.keyId;
    req.userId = USER;
    req.userCredits = 100_000;
    next();
  },
}));

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: USER,
              email: "key-owner@example.test",
              display_name: "Key Owner",
              plan: "free",
              plan_tier: null,
              credits: 100_000,
            },
          }),
        }),
      }),
    }),
  }),
}));

vi.mock("../../lib/payment-record", () => ({
  getCreditUsage: async () => [],
  getGenerationHistory: async () => [],
}));

/* The bio rail's charging core is not under test here — the
 * generation just answers, so the limiter is the only wall. */
vi.mock("../generate/bio-generator", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    generateBiosForUser: async () => ({
      bios: [{ platform: "instagram", bio: "Bold fitness coach.", charCount: 19, limit: 150 }],
      creditsRemaining: 99_900,
    }),
  };
});

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/* NOTE: lib/rate-limit is deliberately NOT mocked here — the real
   limiters are the thing under test. */

import publicApiRouter from "../public-api";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} };
    next();
  });
  app.use("/api", publicApiRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function getMe(): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/api/v1/me`, {
    headers: { authorization: "Bearer bdv_test_key_1" },
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function postBio(): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/api/v1/generate/bio`, {
    method: "POST",
    headers: { "Content-Type": "application/json", authorization: "Bearer bdv_test_key_1" },
    body: JSON.stringify({ niche: "fitness coaching", personality: ["bold"] }),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("apiKeyLimiter on GET /v1/me — live", () => {
  it("lets 120 reads through, 429s the 121st in the minute", async () => {
    h.keyId = "key-live-1";
    for (let i = 0; i < 120; i++) {
      const res = await getMe();
      expect(res.status).toBe(200);
      expect(res.json?.id).toBe(USER);
    }
    const over = await getMe();
    expect(over.status).toBe(429);
    expect(over.json?.error).toBe("rate_limited");
  });

  it("does not limit a different key (per-key isolation)", async () => {
    h.keyId = "key-live-2";
    const res = await getMe();
    expect(res.status).toBe(200);
  });
});

describe("apiKeyGenerationLimiter on POST /v1/generate/bio — live", () => {
  it("lets 10 generations through, 429s the 11th in the minute", async () => {
    h.keyId = "key-live-1";
    for (let i = 0; i < 10; i++) {
      const res = await postBio();
      expect(res.status).toBe(200);
      expect(res.json?.costVb).toBeGreaterThan(0);
    }
    const over = await postBio();
    expect(over.status).toBe(429);
    expect(over.json?.error).toBe("rate_limited");
  });

  it("does not limit a different key (per-key isolation)", async () => {
    h.keyId = "key-live-3";
    const res = await postBio();
    expect(res.status).toBe(200);
  });
});
