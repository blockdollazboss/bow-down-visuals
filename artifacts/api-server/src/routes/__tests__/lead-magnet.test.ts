/**
 * lead-magnet.test.ts — the public free lead-magnet checks
 * (Final Stack item 12; routes/lead-magnet.ts + lib/lead-magnet.ts).
 *
 * Mounts the REAL router on a bare express app (trust proxy on, like
 * src/app.ts) and drives it over HTTP with X-Forwarded-For visitor
 * IPs. The usage store is the in-memory default (tests never run the
 * boot entry, so the DB layer is out — its own pg-mem test lives in
 * lib/__tests__/lead-magnet-db.test.ts).
 *
 * Pins:
 *  - 3 free checks per visitor per day, then 429 free_cap_reached
 *    carrying the honest sign-up door (signupPath + loginPath);
 *  - ONE shared pool: hook checks and title checks draw from the
 *    same 3;
 *  - per-visitor isolation: a second IP keeps its own full pool;
 *  - daily reset: a count recorded under yesterday's day key does
 *    not touch today's pool;
 *  - invalid input is a 400 and spends NOTHING;
 *  - GET /free-tools/usage reports the state and spends nothing;
 *  - ZERO credits: the responses carry no credit fields, and the
 *    route/lib sources never import the credits lib or the member
 *    analyzers' charge path (the free tier cannot charge anyone);
 *  - member pricing untouched: /api/analyze-hook still sits behind
 *    requireAuth at 75 in credit-costs, title-studio still exports
 *    its 100-credit cost (source pins, the house pattern).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/* Member identity for the Stack 3 tests: one known-good token maps to
   one member; anything else is a guest (invalid token). */
vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: vi.fn(() => ({
    auth: {
      getUser: async (jwt: string) =>
        jwt === "member-token-1"
          ? { data: { user: { id: "member-user-1" } }, error: null }
          : { data: { user: null }, error: new Error("invalid token") },
    },
  })),
}));

import leadMagnetRouter from "../lead-magnet";
import {
  FREE_LEAD_MAGNET_DAILY_CAP,
  analyzeFreeHook,
  analyzeFreeTitle,
  getLeadMagnetUsageStore,
  leadMagnetDayKey,
  leadMagnetVisitorKey,
  resetLeadMagnetForTests,
} from "../../lib/lead-magnet";

let base = "";
let server: ReturnType<express.Express["listen"]>;

const HOOK_BODY = {
  transcript:
    "What if everything you know about posting videos is wrong? I stopped guessing for 30 days and the results shocked me.",
  platform: "tiktok",
};
const TITLE_BODY = { title: "I Posted Every Day for 30 Days — Here's What Happened", platform: "youtube" };

async function call(path: string, ip: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function callAsMember(
  path: string,
  ip: string,
  body?: unknown,
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip,
      authorization: "Bearer member-token-1",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use("/api", leadMagnetRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  resetLeadMagnetForTests();
});

describe("free hook check — the cap is the product", () => {
  it("serves exactly the daily cap of free checks, then the sign-up door", async () => {
    expect(FREE_LEAD_MAGNET_DAILY_CAP).toBe(3);
    for (let i = 1; i <= 3; i++) {
      const r = await call("/api/free-tools/hook-check", "203.0.113.10", HOOK_BODY);
      expect(r.status).toBe(200);
      expect(r.json.kind).toBe("hook");
      expect(r.json.analysis.overallScore).toBeGreaterThanOrEqual(1);
      expect(r.json.free).toEqual({ used: i, cap: 3, remaining: 3 - i });
    }
    const fourth = await call("/api/free-tools/hook-check", "203.0.113.10", HOOK_BODY);
    expect(fourth.status).toBe(429);
    expect(fourth.json.error).toBe("free_cap_reached");
    expect(fourth.json.free).toEqual({ used: 3, cap: 3, remaining: 0 });
    expect(fourth.json.signupPath).toBe("/signup?next=/analytics-hub");
    expect(fourth.json.loginPath).toBe("/login?next=/analytics-hub");
    expect(fourth.json.message).toContain("free account");
  });

  it("hook and title checks share ONE pool of 3", async () => {
    expect((await call("/api/free-tools/hook-check", "203.0.113.20", HOOK_BODY)).status).toBe(200);
    expect((await call("/api/free-tools/title-check", "203.0.113.20", TITLE_BODY)).status).toBe(200);
    const third = await call("/api/free-tools/hook-check", "203.0.113.20", HOOK_BODY);
    expect(third.status).toBe(200);
    expect(third.json.free.remaining).toBe(0);
    const fourth = await call("/api/free-tools/title-check", "203.0.113.20", TITLE_BODY);
    expect(fourth.status).toBe(429);
    expect(fourth.json.error).toBe("free_cap_reached");
  });

  it("a second visitor keeps a full pool of their own", async () => {
    for (let i = 0; i < 3; i++) {
      expect((await call("/api/free-tools/title-check", "203.0.113.30", TITLE_BODY)).status).toBe(200);
    }
    expect((await call("/api/free-tools/title-check", "203.0.113.30", TITLE_BODY)).status).toBe(429);
    const other = await call("/api/free-tools/title-check", "203.0.113.31", TITLE_BODY);
    expect(other.status).toBe(200);
    expect(other.json.free).toEqual({ used: 1, cap: 3, remaining: 2 });
  });

  it("daily reset: yesterday's count does not touch today's pool", async () => {
    const store = getLeadMagnetUsageStore();
    const visitorKey = leadMagnetVisitorKey("203.0.113.40");
    const yesterday = leadMagnetDayKey(new Date(Date.now() - 86_400_000));
    for (let i = 0; i < 3; i++) await store.increment(yesterday, visitorKey);
    expect(await store.getCount(yesterday, visitorKey)).toBe(3);
    const today = await call("/api/free-tools/hook-check", "203.0.113.40", HOOK_BODY);
    expect(today.status).toBe(200);
    expect(today.json.free).toEqual({ used: 1, cap: 3, remaining: 2 });
  });

  it("invalid input is a 400 and spends nothing", async () => {
    const bad = await call("/api/free-tools/hook-check", "203.0.113.50", { transcript: "short" });
    expect(bad.status).toBe(400);
    const usage = await call("/api/free-tools/usage", "203.0.113.50");
    expect(usage.status).toBe(200);
    expect(usage.json.free).toEqual({ used: 0, cap: 3, remaining: 3 });
  });

  it("usage endpoint reports state and spends nothing, even at the cap", async () => {
    for (let i = 0; i < 3; i++) {
      expect((await call("/api/free-tools/hook-check", "203.0.113.60", HOOK_BODY)).status).toBe(200);
    }
    const usage = await call("/api/free-tools/usage", "203.0.113.60");
    expect(usage.json.free).toEqual({ used: 3, cap: 3, remaining: 0 });
    const again = await call("/api/free-tools/usage", "203.0.113.60");
    expect(again.json.free.used).toBe(3);
  });
});

describe("zero credits, honest shape", () => {
  it("responses carry no credit fields and the sources never touch the credits lib", async () => {
    const r = await call("/api/free-tools/title-check", "203.0.113.70", TITLE_BODY);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.json)).not.toContain("credits");
    const routeSrc = readFileSync(new URL("../lead-magnet.ts", import.meta.url), "utf8");
    const libSrc = readFileSync(new URL("../../lib/lead-magnet.ts", import.meta.url), "utf8");
    for (const src of [routeSrc, libSrc]) {
      expect(src).not.toContain("chargeCredits");
      expect(src).not.toContain("lib/credits");
      expect(src).not.toContain("middlewares/require-auth");
    }
  });

  it("member analyzer pricing is untouched (75 hook / 100 title)", () => {
    const hookSrc = readFileSync(new URL("../generate/hook-analyzer.ts", import.meta.url), "utf8");
    expect(hookSrc).toContain("requireAuth");
    expect(hookSrc).toContain("HOOK_ANALYZER_CREDITS");
    const titleSrc = readFileSync(new URL("../generate/title-studio.ts", import.meta.url), "utf8");
    expect(titleSrc).toContain("TITLE_STUDIO_CREDITS");
    expect(titleSrc).toContain("|| 100");
  });
});

describe("the instant analyzers themselves", () => {
  it("score a strong hook above a filler opening on every axis pair", () => {
    const strong = analyzeFreeHook(HOOK_BODY.transcript, "tiktok");
    const weak = analyzeFreeHook(
      "Hey guys, welcome back to my channel, so today I wanted to talk about some stuff that I have been doing lately and things.",
      "tiktok",
    );
    expect(strong.overallScore).toBeGreaterThan(weak.overallScore);
    expect(strong.curiosityGap).toBeGreaterThan(weak.curiosityGap);
    expect(weak.weaknesses.join(" ")).toContain("filler");
    for (const a of [strong, weak]) {
      for (const v of [a.curiosityGap, a.patternInterrupt, a.clarity, a.overallScore]) {
        expect(v).toBeGreaterThanOrEqual(1);
        expect(v).toBeLessThanOrEqual(10);
      }
      expect(a.verdict.length).toBeGreaterThan(0);
      expect(a.tips.length).toBeGreaterThan(0);
    }
  });

  it("score a specific title above a vague one", () => {
    const strong = analyzeFreeTitle(TITLE_BODY.title, "youtube");
    const weak = analyzeFreeTitle("My Video", "youtube");
    expect(strong.overallScore).toBeGreaterThan(weak.overallScore);
    expect(strong.specificity).toBeGreaterThan(weak.specificity);
    expect(weak.weaknesses.join(" ")).toContain("number");
  });

  it("visitor keys are hashes — the raw IP never appears", () => {
    const key = leadMagnetVisitorKey("203.0.113.99");
    expect(key.startsWith("visitor:")).toBe(true);
    expect(key).not.toContain("203.0.113.99");
    expect(leadMagnetVisitorKey("203.0.113.99")).toBe(key);
    expect(leadMagnetVisitorKey("203.0.113.100")).not.toBe(key);
  });
});

describe("signed-in members are not capped guests (Stack 3, Dec 6 list item 2)", () => {
  beforeEach(() => {
    resetLeadMagnetForTests();
  });

  it("a member at the cap is routed to the member path — no sign-up door", async () => {
    const ip = "198.51.100.60";
    for (let i = 0; i < FREE_LEAD_MAGNET_DAILY_CAP; i++) {
      const ok = await callAsMember("/api/free-tools/hook-check", ip, HOOK_BODY);
      expect(ok.status).toBe(200);
    }
    const capped = await callAsMember("/api/free-tools/hook-check", ip, HOOK_BODY);
    expect(capped.status).toBe(429);
    expect(capped.json.error).toBe("free_cap_reached");
    expect(capped.json.member).toBe(true);
    expect(capped.json.memberPath).toBe("/analytics-hub");
    /* The guest doors must NOT be pitched to a signed-in member. */
    expect(capped.json.signupPath).toBeUndefined();
    expect(capped.json.loginPath).toBeUndefined();
  });

  it("member and guest pools are separate: a capped guest IP does not cap the member on it", async () => {
    const ip = "198.51.100.61";
    for (let i = 0; i < FREE_LEAD_MAGNET_DAILY_CAP; i++) {
      const ok = await call("/api/free-tools/title-check", ip, TITLE_BODY);
      expect(ok.status).toBe(200);
    }
    const guestCapped = await call("/api/free-tools/title-check", ip, TITLE_BODY);
    expect(guestCapped.status).toBe(429);
    expect(guestCapped.json.signupPath).toBeDefined();

    /* Same IP, signed in: the member still has their own full pool. */
    const member = await callAsMember("/api/free-tools/title-check", ip, TITLE_BODY);
    expect(member.status).toBe(200);
    expect(member.json.free.used).toBe(1);
  });

  it("usage reports the member routing for a signed-in caller", async () => {
    const usage = await callAsMember("/api/free-tools/usage", "198.51.100.62");
    expect(usage.status).toBe(200);
    expect(usage.json.member).toBe(true);
    expect(usage.json.memberPath).toBe("/analytics-hub");
    expect(usage.json.free.remaining).toBe(FREE_LEAD_MAGNET_DAILY_CAP);

    const guestUsage = await call("/api/free-tools/usage", "198.51.100.62");
    expect(guestUsage.json.member).toBeUndefined();
  });

  it("an invalid bearer token is simply a guest (no 401 on a public door)", async () => {
    const res = await fetch(`${base}/api/free-tools/hook-check`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.63",
        authorization: "Bearer not-a-real-token",
      },
      body: JSON.stringify(HOOK_BODY),
    });
    expect(res.status).toBe(200);
  });
});
