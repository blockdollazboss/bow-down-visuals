/**
 * POST /api/collabs/match — the checkout (S1000-R4-E23).
 *
 * An AI collab match report spends 100 Visual Bucs, but the only
 * prior test asserted the price constant plus prompt/parser helpers
 * — the checkout itself was never driven. Pinned here against the
 * REAL router with the house money-test pattern: a fake credits
 * ledger with the real chargeCredits contract (idempotency-key
 * dedupe, OutOfCreditsError), a fake stored-results rail, a stubbed
 * OpenAI client, and a fake DB in the shoutouts-checkout.test.ts
 * style (real @workspace/db schema, PgDialect-rendered WHERE
 * matching) holding both creators' collab profiles:
 *   - success charges 100 exactly once and returns the report +
 *     creditsRemaining;
 *   - a retry of the same match is NOT charged twice (stored report
 *     answers first, free);
 *   - insufficient balance → 402, no charge, no provider call;
 *   - a failed match refunds the charge in full (route answers 502);
 *   - no own profile → the charge is taken, then refunded in full
 *     with a 400 (the route charges before it looks the profiles up).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { PgDialect } from "drizzle-orm/pg-core";

const ME_ID = "user-collab-me";
const TARGET_ID = "22222222-2222-4222-8222-222222222222";

const testState = vi.hoisted(() => ({
  userId: "user-collab-me" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
}));

const dbState = vi.hoisted(() => ({
  profiles: [] as Array<Record<string, any>>,
  reset() {
    this.profiles = [
      {
        id: "prof-me",
        user_id: "user-collab-me",
        display_name: "Maya Rue",
        niche: "music",
        platforms: [{ platform: "youtube", followers: 84000 }],
        collab_interests: "Studio build swaps and hook trades",
        bio: "Alt-R&B singer building studios on camera.",
        is_public: true,
        updated_at: new Date("2026-01-01T00:00:00Z"),
      },
      {
        id: "prof-target",
        user_id: "22222222-2222-4222-8222-222222222222",
        display_name: "BeatSmith",
        niche: "music",
        platforms: [{ platform: "tiktok", followers: 61000 }],
        collab_interests: "Beat battles and sample flips",
        bio: "Producer flipping samples live.",
        is_public: true,
        updated_at: new Date("2026-01-01T00:00:00Z"),
      },
    ];
  },
}));

const creditState = vi.hoisted(() => ({
  balance: 100_000,
  deductions: [] as Array<{ userId: string; cost: number; action: string; key: string | null }>,
  refunds: [] as Array<{ userId: string; amount: number; action: string }>,
  chargedKeys: new Set<string>(),
  failMode: null as null | "out_of_credits",
  reset() {
    this.balance = 100_000;
    this.deductions = [];
    this.refunds = [];
    this.chargedKeys = new Set<string>();
    this.failMode = null;
  },
}));

const storedState = vi.hoisted(() => ({
  results: new Map<string, Record<string, unknown>>(),
  reset() {
    this.results.clear();
  },
}));

const dialect = new PgDialect();
function eqParams(cond: unknown): Map<string, unknown> {
  const { sql, params } = dialect.sqlToQuery(cond as never);
  const map = new Map<string, unknown>();
  const re = /"(\w+)"\s*=\s*\$(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    map.set(m[1]!, params[Number(m[2]) - 1]);
  }
  return map;
}

vi.mock("../../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!testState.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = testState.userId;
    req.userCredits = testState.userCredits;
    next();
  },
}));

vi.mock("../../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { collabProfilesTable } = actual;

  const fakeDb: any = {
    select: () => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => {
          const rows = () => {
            if (table !== collabProfilesTable) return [];
            const eq = eqParams(cond);
            return dbState.profiles.filter(
              (p) => eq.get("user_id") === undefined || p.user_id === eq.get("user_id"),
            );
          };
          const chain: any = {
            limit: async () => rows(),
            orderBy: () => ({ limit: async () => rows() }),
            then: (res: any, rej: any) => Promise.resolve(rows()).then(res, rej),
          };
          return chain;
        },
      }),
    }),
  };
  return { ...actual, db: fakeDb };
});

vi.mock("../../../lib/credits", () => {
  class OutOfCreditsError extends Error {
    readonly status = 402;
    constructor() {
      super("out_of_credits");
      this.name = "OutOfCreditsError";
    }
  }
  class LedgerWriteError extends Error {
    readonly status = 500;
    constructor() {
      super("ledger_write_failed");
      this.name = "LedgerWriteError";
    }
  }
  return {
    OutOfCreditsError,
    LedgerWriteError,
    buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
      if (typeof clientKey === "string" && clientKey.trim().length >= 8) {
        return `${scope}:${userId}:client:${clientKey.trim()}`;
      }
      const s = typeof intent === "string" ? intent : (JSON.stringify(intent) ?? "");
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      return `${scope}:${userId}:h${h}`;
    },
    chargeCredits: async (
      userId: string,
      cost: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      if (creditState.failMode === "out_of_credits") throw new OutOfCreditsError();
      const key = opts?.idempotencyKey ?? null;
      if (key && creditState.chargedKeys.has(key)) return creditState.balance;
      if (creditState.balance < cost) throw new OutOfCreditsError();
      creditState.balance -= cost;
      if (key) creditState.chargedKeys.add(key);
      creditState.deductions.push({ userId, cost, action: record.action, key });
      return creditState.balance;
    },
    refundCredits: async (userId: string, amount: number, record: { action: string }) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
    },
    refundCreditsGuaranteed: async (
      userId: string,
      amount: number,
      record: { action: string },
      opts?: { idempotencyKey?: string | null },
    ) => {
      creditState.balance += amount;
      creditState.refunds.push({ userId, amount, action: record.action });
      if (opts?.idempotencyKey) creditState.chargedKeys.delete(opts.idempotencyKey);
      return true;
    },
    voidChargeIdempotencyKey: async (key?: string) => {
      if (key) creditState.chargedKeys.delete(key);
      return true;
    },
  };
});

vi.mock("../../../lib/generation-stored-results", () => ({
  findStoredGenerationResult: async (_scope: string, key: string, _userId: string) =>
    storedState.results.get(key) ?? null,
  storeGenerationResult: async (_scope: string, key: string, _userId: string, body: Record<string, unknown>) => {
    storedState.results.set(key, body);
  },
}));

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.calls++;
          if (providerState.fails) throw new Error("provider down");
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    score: 87,
                    verdict: "Great fit — same world, complementary crafts.",
                    strengths: ["Both music-first with overlapping audiences", "Similar size, true peer pairing"],
                    risks: ["Posting cadences differ"],
                    ideas: ["Sample-flip challenge with a hook trade", "Studio build swap episode"],
                  }),
                },
              },
            ],
          };
        },
      },
    },
  }),
}));

import collabsRouter from "../collabs";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(collabsRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  creditState.reset();
  storedState.reset();
  dbState.reset();
  providerState.calls = 0;
  providerState.fails = false;
  testState.userId = ME_ID;
  testState.userCredits = 100_000;
});

async function postMatch(body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/collabs/match`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /collabs/match charges the displayed 100 VB", () => {
  it("charges 100 once and returns the report + creditsRemaining", async () => {
    const res = await postMatch({ targetUserId: TARGET_ID });
    expect(res.status).toBe(200);
    expect(res.json?.report?.score).toBe(87);
    expect(res.json?.report?.targetDisplayName).toBe("BeatSmith");
    expect(res.json?.creditsUsed).toBe(100);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: ME_ID,
      cost: 100,
      action: "Collab Finder match report",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^collabs-match:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same match is NOT charged twice (stored report, free)", async () => {
    const first = await postMatch({ targetUserId: TARGET_ID });
    const second = await postMatch({ targetUserId: TARGET_ID });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call", async () => {
    testState.userCredits = 50;
    const res = await postMatch({ targetUserId: TARGET_ID });
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });

  it("a failed match refunds the charge in full (502)", async () => {
    providerState.fails = true;
    const res = await postMatch({ targetUserId: TARGET_ID });
    expect(res.status).toBe(502);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: ME_ID, amount: 100 });
    expect(creditState.balance).toBe(100_000);
  });

  it("no own profile → 400 with the charge refunded in full", async () => {
    dbState.profiles = dbState.profiles.filter((p) => p.user_id !== ME_ID);
    const res = await postMatch({ targetUserId: TARGET_ID });
    expect(res.status).toBe(400);
    expect(res.json?.error).toContain("Set up your collab profile first");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: ME_ID, amount: 100 });
    expect(creditState.balance).toBe(100_000);
    expect(providerState.calls).toBe(0);
  });
});
