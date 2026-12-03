/**
 * POST /api/press-kit/:id/regenerate-bio — the checkout (S1000-R4-E21).
 *
 * Refreshing a press-kit bio spends 100 Visual Bucs, but no test
 * ever drove this rail (zero hits; the sibling /press-kit/generate
 * rail is covered by ca-races). Pinned here against the REAL router
 * with the house money-test pattern: a fake credits ledger with the
 * real chargeCredits contract (idempotency-key dedupe,
 * OutOfCreditsError), a fake stored-results rail, a stubbed OpenAI
 * client, and a fake DB in the shoutouts-checkout.test.ts style
 * (real @workspace/db schema, PgDialect-rendered WHERE matching) so
 * the kit lookup + bio update run for real:
 *   - success charges 100 exactly once, writes the new bio to the
 *     kit row, and returns the kit + creditsRemaining;
 *   - a retry of the same refresh is NOT charged twice (durable
 *     replay answers first, free, no second provider call);
 *   - insufficient balance → 402, no charge, no provider call, kit untouched;
 *   - a failed generation refunds the charge in full (route answers 502);
 *   - an unknown kit → 404 before any charge.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { PgDialect } from "drizzle-orm/pg-core";

const KIT_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "user-pk-owner";

const testState = vi.hoisted(() => ({
  userId: "user-pk-owner" as string | null,
  userCredits: 100_000 as number,
}));

const providerState = vi.hoisted(() => ({
  calls: 0,
  fails: false,
}));

const dbState = vi.hoisted(() => ({
  kits: [] as Array<Record<string, any>>,
  reset() {
    this.kits = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        user_id: "user-pk-owner",
        handle: "maya-rue",
        artist_name: "Maya Rue",
        tagline: "Late-night songs, honest rooms",
        bio: "The old bio.",
        genre: "alt-R&B",
        location: "Atlanta, GA",
        booking_email: "bookings@example.test",
        website: "",
        instagram_url: "",
        tiktok_url: "",
        youtube_url: "",
        spotify_url: "",
        achievements: ["Sold out The Masquerade"],
        press_quotes: [],
        photo_urls: [],
        top_tracks: [],
        press_releases: [],
        layout: null,
        is_public: true,
        artist_vault_id: null,
        created_at: new Date("2026-01-01T00:00:00Z"),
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
/** Map "column" = $n pairs out of a rendered drizzle condition. */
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
  const { pressKitsTable, artistVaultsTable } = actual;

  const fakeDb: any = {
    select: () => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => {
          const rows = () => {
            const eq = eqParams(cond);
            if (table === pressKitsTable) {
              return dbState.kits.filter(
                (k) =>
                  (eq.get("id") === undefined || k.id === eq.get("id")) &&
                  (eq.get("user_id") === undefined || k.user_id === eq.get("user_id")) &&
                  (eq.get("handle") === undefined || k.handle === eq.get("handle")),
              );
            }
            if (table === artistVaultsTable) return [];
            return [];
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
    update: (table: unknown) => ({
      set: (patch: Record<string, any>) => ({
        where: (cond: unknown) => {
          const run = () => {
            if (table !== pressKitsTable) return [];
            const eq = eqParams(cond);
            const row = dbState.kits.find((k) => k.id === eq.get("id"));
            if (!row) return [];
            Object.assign(row, patch);
            return [row];
          };
          return {
            returning: async () => run(),
            then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
          };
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

const NEW_BIO =
  "Maya Rue writes late-night alt-R&B from Atlanta, turning small-room honesty into songs that linger long after the house lights come up. Her Masquerade sell-out marked the start of a run that shows no sign of slowing.";

vi.mock("../../../lib/ai-clients", () => ({
  getTextModel: () => "gpt-6.1-sol",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
  getOpenAI: () => ({
    chat: {
      completions: {
        create: async () => {
          providerState.calls++;
          if (providerState.fails) throw new Error("provider down");
          return { choices: [{ message: { content: NEW_BIO } }] };
        },
      },
    },
  }),
}));

vi.mock("../../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrl: async (v: string) => v,
}));

vi.mock("../../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async (v: string) => v,
}));

import pressKitRouter from "../press-kit";

let baseUrl = "";
let server: ReturnType<typeof express.application.listen>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use(pressKitRouter);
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
  testState.userId = OWNER_ID;
  testState.userCredits = 100_000;
});

async function postRefresh(id: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}/press-kit/${id}/regenerate-bio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("POST /press-kit/:id/regenerate-bio charges the displayed 100 VB", () => {
  it("charges 100 once, writes the new bio to the kit, returns creditsRemaining", async () => {
    const res = await postRefresh(KIT_ID, { tone: "professional" });
    expect(res.status).toBe(200);
    expect(res.json?.kit?.bio).toBe(NEW_BIO);
    expect(res.json?.kit?.id).toBe(KIT_ID);
    expect(res.json?.creditsUsed).toBe(100);
    expect(res.json?.creditsRemaining).toBe(100_000 - 100);
    expect(dbState.kits[0]?.bio).toBe(NEW_BIO);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.deductions[0]).toMatchObject({
      userId: OWNER_ID,
      cost: 100,
      action: "Press Kit Bio Refresh",
    });
    expect(creditState.deductions[0]!.key).toMatch(/^press-kit-bio-refresh:/);
    expect(providerState.calls).toBe(1);
  });

  it("a retry of the same refresh is NOT charged twice (durable replay, free)", async () => {
    const first = await postRefresh(KIT_ID, { tone: "professional" });
    const second = await postRefresh(KIT_ID, { tone: "professional" });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json?.replayed).toBe(true);
    expect(second.json?.kit?.bio).toBe(NEW_BIO);
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.balance).toBe(100_000 - 100);
    expect(providerState.calls).toBe(1);
  });

  it("insufficient balance → 402, no charge, no provider call, kit untouched", async () => {
    testState.userCredits = 99;
    const res = await postRefresh(KIT_ID, { tone: "professional" });
    expect(res.status).toBe(402);
    expect(res.json?.error).toBe("out_of_credits");
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
    expect(dbState.kits[0]?.bio).toBe("The old bio.");
  });

  it("a failed generation refunds the charge in full (502 generation_failed)", async () => {
    providerState.fails = true;
    const res = await postRefresh(KIT_ID, { tone: "professional" });
    expect(res.status).toBe(502);
    expect(res.json?.error).toBe("generation_failed");
    expect(creditState.deductions).toHaveLength(1);
    expect(creditState.refunds).toHaveLength(1);
    expect(creditState.refunds[0]).toMatchObject({ userId: OWNER_ID, amount: 100 });
    expect(creditState.balance).toBe(100_000);
    expect(dbState.kits[0]?.bio).toBe("The old bio.");
  });

  it("an unknown kit → 404 before any charge or provider call", async () => {
    const res = await postRefresh("99999999-9999-4999-8999-999999999999", { tone: "professional" });
    expect(res.status).toBe(404);
    expect(creditState.deductions).toHaveLength(0);
    expect(providerState.calls).toBe(0);
  });
});
