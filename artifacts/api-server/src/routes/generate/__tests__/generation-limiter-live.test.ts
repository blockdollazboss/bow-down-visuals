/**
 * generationLimiter, fired for real (S1000-E03).
 *
 * The speed limit on every paid generation endpoint (lib/rate-limit
 * generationLimiter, 20/min per user, wired at mirror-media.ts:48
 * and 13 other generation routes) was only ever switched off in
 * tests or checked by reading the code — no test ever fired it for
 * real to prove it stops the 21st call. Pinned here following the
 * proven free-ai-rate-limit.test.ts pattern (real router, real
 * limiter, mocked auth + provider seams, no network):
 *   - 20 calls pass, the 21st is a 429 with the limiter's message;
 *   - the budget is per-user: a second user is unaffected.
 *
 * NOTE on the number: the limiter is 20/min, so the 21st call is
 * refused — the task's "31st" is the free-AI limiter's number
 * (30/hr), not this limiter's.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const testState = vi.hoisted(() => ({
  userId: "user-gen-a" as string | null,
}));

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    next();
  },
}));

/* The mirror seams: a permanent ref short-circuits the route
 * (no download, no storage round-trip) — the limiter is the only
 * thing under test. The REAL generationLimiter is NOT mocked. */
vi.mock("../../../lib/mirrorMedia", () => ({
  isExternalHttpUrl: () => true,
  isPermanentMediaValue: () => true,
  mirrorExternalMediaUrl: async () => "supabase://mirrored/test.mp4",
}));

vi.mock("../../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrl: async (ref: string) => `https://cdn.example.test/${ref}`,
}));

import mirrorMediaRouter from "../../mirror-media";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(mirrorMediaRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function postMirror(): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/mirror-media`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "supabase://media/test.mp4", kind: "video" }),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("generationLimiter on POST /mirror-media — live", () => {
  it("lets the first 20 calls through (200)", async () => {
    testState.userId = "user-gen-a";
    for (let i = 0; i < 20; i++) {
      const res = await postMirror();
      expect(res.status).toBe(200);
      expect(res.json?.mirrored).toBe(false);
    }
  });

  it("429s the 21st call in the minute with the limiter's message", async () => {
    testState.userId = "user-gen-a"; // already at the cap from the test above
    const over = await postMirror();
    expect(over.status).toBe(429);
    expect(over.json?.error).toMatch(/Too many generations/i);
  });

  it("does not limit a different user (per-user isolation)", async () => {
    testState.userId = "user-gen-b";
    const res = await postMirror();
    expect(res.status).toBe(200);
  });
});
