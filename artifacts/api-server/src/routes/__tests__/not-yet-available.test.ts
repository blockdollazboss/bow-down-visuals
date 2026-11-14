/**
 * not-yet-available.test.ts — the two priced-but-engine-less
 * surfaces: POST /api/ai-upscale (1,500 VB) and POST
 * /api/singing-voice (800 VB).
 *
 * The defect (Nov 13 cost audit): both prices are ruled and sit in
 * the registry, but neither provider call is implemented
 * (submitGenerativeUpscale / submitSingingConversion throw
 * "not implemented"). The routes gated on key presence only — so
 * the day a provider key lands in the environment, the surface
 * would flip to charging members 1,500 / 800 VB for a job that can
 * only fail (refund-after-the-fact is not the same as never
 * charging). And with no key, the refusal message named server
 * plumbing (env var names) instead of speaking to the member.
 *
 * The fix (lib/generative-upscale-client.ts,
 * lib/singing-voice-client.ts): *Configured() now means "can
 * actually run end to end" — provider call implemented AND key
 * present — so both routes refuse BEFORE any charge in every
 * environment state, and the refusal message is plain member
 * language: not available yet, nothing charged, no plumbing.
 *
 * WHAT THIS FILE PINS, against the REAL routers and REAL client
 * modules (only auth + the credit ledger are doubled): for both
 * surfaces, with the provider key ABSENT and with it PRESENT —
 *   - POST answers 503 with the NOT_CONFIGURED code
 *   - the message says it isn't available yet and that nothing was
 *     charged, and names no env var / plumbing
 *   - chargeCredits and refundCredits are never called (no charge,
 *     so no refund either — the balance cannot move)
 *   - GET status reports configured: false
 * The ruled prices stay: status still quotes 1,500 for AI Upscale
 * (registry diff is zero — credit-costs.ts is untouched by the fix).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const h = vi.hoisted(() => ({
  charges: [] as number[],
  refunds: [] as number[],
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = "user-1";
    req.userCredits = 5000;
    next();
  },
}));

vi.mock("../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly code = "OUT_OF_CREDITS";
  }
  class LedgerWriteError extends Error {
    readonly code = "LEDGER_ERROR";
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string) => `${scope}:${userId}`,
    voidChargeIdempotencyKey: async () => true,
    chargeCredits: async (_userId: string, cost: number) => {
      h.charges.push(cost);
      return 5000 - cost;
    },
    refundCredits: async (_userId: string, amount: number) => {
      h.refunds.push(amount);
      return 5000;
    },
  };
});

vi.mock("../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async () => null,
  storeGenerationResult: async () => undefined,
}));

/* The REAL routers + REAL client modules — no client mock: the
   *Configured() semantics under test live in the clients. */
import singingVoiceRouter from "../generate/singing-voice";
import upscaleGenerativeRouter from "../generate/upscale-generative";

const ENV_KEYS = ["SINGING_VOICE_API_KEY", "GENERATIVE_UPSCALE_API_KEY"] as const;
const savedEnv: Record<string, string | undefined> = {};

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  const app = express();
  app.use(express.json());
  app.use(singingVoiceRouter);
  app.use(upscaleGenerativeRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.charges = [];
  h.refunds = [];
});

async function req(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json().catch(() => null)) as Record<string, unknown> | null,
  };
}

const SURFACES = [
  {
    name: "AI Upscale",
    postPath: "/ai-upscale",
    statusPath: "/ai-upscale/status",
    body: { sourceVideoUrl: "https://videos.example/source.mp4", target: "1080p" },
    code: "GENERATIVE_UPSCALE_NOT_CONFIGURED",
    envKey: "GENERATIVE_UPSCALE_API_KEY",
    ruledPrice: 1500,
  },
  {
    name: "Singing Voice",
    postPath: "/singing-voice",
    statusPath: "/singing-voice/status",
    body: { voiceId: "sing-soul", sourceAudioUrl: "https://audio.example/song.mp3" },
    code: "SINGING_VOICE_NOT_CONFIGURED",
    envKey: "SINGING_VOICE_API_KEY",
    ruledPrice: 800,
  },
] as const;

for (const surface of SURFACES) {
  describe(`${surface.name} — priced, engine not wired: refuse before any charge`, () => {
    for (const keyState of ["absent", "present"] as const) {
      it(`POST refuses with an honest message and zero ledger movement (provider key ${keyState})`, async () => {
        if (keyState === "absent") delete process.env[surface.envKey];
        else process.env[surface.envKey] = "test-key-present";

        const r = await req("POST", surface.postPath, { ...surface.body });
        expect(r.status).toBe(503);
        expect(r.json?.["error"]).toBe(surface.code);

        const message = String(r.json?.["message"] ?? "");
        expect(message).toContain("isn't available yet");
        expect(message).toContain("haven't been charged");
        // No plumbing leaks into member copy: no env var names.
        expect(message).not.toMatch(/API_KEY|_API_URL|server\.|configured on the server/);

        // The money pins: no charge was taken, so no refund either.
        expect(h.charges).toEqual([]);
        expect(h.refunds).toEqual([]);

        const status = await req("GET", surface.statusPath);
        expect(status.status).toBe(200);
        expect(status.json?.["configured"]).toBe(false);
        // The ruled price still stands — the price was never the problem.
        expect(status.json?.["creditCost"]).toBe(surface.ruledPrice);
      });
    }
  });
}
