/**
 * GET /api/game/my-pool — the member-session quest-pool rail
 * (Stack 50 wave 3, item B-01).
 *
 * Until this door, the shared weekly pool's remainder was readable
 * only through the install-token balance door (GET /api/game/balance),
 * so the World's Game Link desk could show the member's own credits
 * but never the pool remainder. Pinned here:
 * - the door is members-only (requireAuth): no session, no pool;
 * - the body is the ONE shared computation (lib/quest-pool
 *   getQuestPoolView over the injected store): cap 300,
 *   remaining = cap − spent, clamped at zero;
 * - the week is the server's New York week: at the boundary
 *   instant Sunday 23:30 EST (= Monday 04:30 UTC) the view still
 *   belongs to the week that is ending in New York, and it turns
 *   only at New York midnight — never at UTC midnight;
 * - the store is asked for exactly the week the response names.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll, afterEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const ME = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  userId: "" as string,
  sums: { quests: 0, king: 0, tutorial: 0, daily: 0, game: 0 },
  weekStartsAsked: [] as string[],
  failStore: false,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!h.userId) {
      res.status(401).json({ error: "Sign in required." });
      return;
    }
    req.userId = h.userId;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
  gameLinkCodeLimiter: (_req: any, _res: any, next: any) => next(),
  gameLinkPollLimiter: (_req: any, _res: any, next: any) => next(),
  gameTokenLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/* The real quest-pool module (real week anchor, real spend sum,
 * real getQuestPoolView) with only the DB store swapped for the
 * fake — the route's math is the production math. */
vi.mock("../../lib/quest-pool", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const fakeStore = {
    questClaimsVb: async (_userId: string, weekStart: string) => {
      h.weekStartsAsked.push(weekStart);
      if (h.failStore) throw new Error("store read failed");
      return h.sums.quests;
    },
    kingClaimsVb: async () => h.sums.king,
    tutorialClaimsVb: async () => h.sums.tutorial,
    dailyClaimsVb: async () => h.sums.daily,
    gameClaimsVb: async () => h.sums.game,
  };
  return { ...actual, dbQuestPoolStore: fakeStore };
});

import gameRouter from "../game";
import { getQuestPoolView, type QuestPoolStore } from "../../lib/quest-pool";

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", gameRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  h.userId = ME;
  h.sums = { quests: 0, king: 0, tutorial: 0, daily: 0, game: 0 };
  h.weekStartsAsked = [];
  h.failStore = false;
});
afterEach(() => {
  vi.useRealTimers();
});

async function getPool() {
  const res = await fetch(`${base}/api/game/my-pool`);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

describe("GET /api/game/my-pool — auth", () => {
  it("refuses a signed-out caller with 401 and never asks the store", async () => {
    h.userId = "";
    const { status, body } = await getPool();
    expect(status).toBe(401);
    expect(body.capVb).toBeUndefined();
    expect(h.weekStartsAsked).toEqual([]);
  });
});

describe("GET /api/game/my-pool — the shared computation", () => {
  it("returns cap / spent / remaining with remaining = cap − spent across all five sources", async () => {
    h.sums = { quests: 100, king: 25, tutorial: 10, daily: 15, game: 30 }; // 180 drawn
    const { status, body } = await getPool();
    expect(status).toBe(200);
    expect(body.capVb).toBe(300);
    expect(body.spentVb).toBe(180);
    expect(body.remainingVb).toBe(120);
    expect(body.remainingVb).toBe(body.capVb - body.spentVb);
    expect(typeof body.weekStart).toBe("string");
    /* The store was asked for exactly the week the body names. */
    expect(h.weekStartsAsked).toEqual([body.weekStart]);
  });

  it("an untouched week reads the full pool remaining", async () => {
    const { status, body } = await getPool();
    expect(status).toBe(200);
    expect(body).toMatchObject({ capVb: 300, spentVb: 0, remainingVb: 300 });
  });

  it("a store failure answers 500 with no invented pool numbers", async () => {
    h.failStore = true;
    const { status, body } = await getPool();
    expect(status).toBe(500);
    expect(body.remainingVb).toBeUndefined();
    expect(body.capVb).toBeUndefined();
  });
});

describe("GET /api/game/my-pool — the New York week at the boundary", () => {
  it("Sunday 23:30 EST (Monday 04:30 UTC) still belongs to the ending NY week", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T04:30:00.000Z"));
    const { status, body } = await getPool();
    expect(status).toBe(200);
    /* Monday Nov 9, 2026 — the Monday-UTC anchor the desk used
     * to mirror would already have turned to Nov 16 here. */
    expect(body.weekStart).toBe("2026-11-09");
    expect(h.weekStartsAsked).toEqual(["2026-11-09"]);
  });

  it("the week turns at New York midnight, not UTC midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T05:30:00.000Z")); // Monday 00:30 EST
    const { status, body } = await getPool();
    expect(status).toBe(200);
    expect(body.weekStart).toBe("2026-11-16");
    expect(h.weekStartsAsked).toEqual(["2026-11-16"]);
  });
});

describe("getQuestPoolView — the computation both doors ride", () => {
  const storeOf = (sums: typeof h.sums): QuestPoolStore => ({
    questClaimsVb: async () => sums.quests,
    kingClaimsVb: async () => sums.king,
    tutorialClaimsVb: async () => sums.tutorial,
    dailyClaimsVb: async () => sums.daily,
    gameClaimsVb: async () => sums.game,
  });

  it("remaining clamps at zero when the week's draw passes the cap", async () => {
    const view = await getQuestPoolView(
      storeOf({ quests: 265, king: 25, tutorial: 10, daily: 15, game: 30 }),
      ME,
      new Date("2026-11-18T17:00:00.000Z"),
    );
    expect(view).toEqual({ capVb: 300, spentVb: 345, remainingVb: 0, weekStart: "2026-11-16" });
  });

  it("names the New York week of the instant it is given", async () => {
    const view = await getQuestPoolView(
      storeOf({ quests: 0, king: 0, tutorial: 0, daily: 0, game: 0 }),
      ME,
      new Date("2026-11-16T04:30:00.000Z"), // Sunday 23:30 EST
    );
    expect(view.weekStart).toBe("2026-11-09");
  });
});
