/**
 * credits-atomic-races.test.ts — hole-hunt Dec 8, 2026 (Stack 1) proofs.
 *
 * A1: the personal-balance debit is now a compare-and-swap guarded
 *     update — two parallel debits can never both pass on one balance.
 * A2: split restores ride the same CAS, so two concurrent restores
 *     both land (no lost update); plain restores go through the
 *     atomic increment_credits RPC (addCreditsAtomic).
 * A3: a keyed refund restores exactly once — replays and concurrent
 *     twins are suppressed by the claim, never by caller discipline.
 *
 * The fake Supabase client below implements REAL CAS semantics: its
 * update builder records the guard values and applies the write only
 * when they still match the shared state at resolution time, and a
 * read barrier forces both racers to read before either writes — the
 * exact interleaving that used to double-spend.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  state: {
    credits: 0,
    bonus: 0,
    bonusExpiresAt: null as string | null,
    atomicCalls: [] as Array<{ userId: string; amount: number }>,
    refundRows: [] as Array<Record<string, unknown>>,
    ledgerKeys: new Set<string>(),
    claimReleased: false,
    readBarrier: null as null | { count: number; release: () => void; gate: Promise<void> },
  },
}));

function armReadBarrier() {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  h.state.readBarrier = { count: 0, release, gate };
}

function makeCasSupabase() {
  const s = h.state;
  const table: any = {
    select: () => table,
    eq: () => table,
    single: async () => {
      const snap = {
        credits: s.credits,
        bonus_credits: s.bonus,
        bonus_credits_expires_at: s.bonusExpiresAt,
      };
      const b = s.readBarrier;
      if (b) {
        b.count += 1;
        if (b.count >= 2) b.release();
        await b.gate;
      }
      return { data: snap, error: null };
    },
    update: (vals: { credits: number; bonus_credits: number; bonus_credits_expires_at: string | null }) => {
      const filters: Record<string, unknown> = {};
      const builder: any = {
        eq: (col: string, v: unknown) => {
          filters[col] = v;
          return builder;
        },
        is: (col: string, v: unknown) => {
          filters[col] = v;
          return builder;
        },
        select: async () => {
          const guardMatches =
            filters["credits"] === s.credits &&
            filters["bonus_credits"] === s.bonus &&
            (filters["bonus_credits_expires_at"] ?? null) === s.bonusExpiresAt;
          if (!guardMatches) return { data: [], error: null };
          s.credits = vals.credits;
          s.bonus = vals.bonus_credits;
          s.bonusExpiresAt = vals.bonus_credits_expires_at;
          return { data: [{ credits: vals.credits, bonus_credits: vals.bonus_credits }], error: null };
        },
      };
      return builder;
    },
  };
  return { from: (_t: string) => table };
}

vi.mock("../supabase-admin", () => ({
  getSupabaseAdmin: () => makeCasSupabase(),
  addCreditsAtomic: vi.fn(async (userId: string, amount: number) => {
    const oldCredits = h.state.credits;
    h.state.credits += amount;
    h.state.atomicCalls.push({ userId, amount });
    return { oldCredits, newCredits: h.state.credits, created: false };
  }),
  addCreditsToProfile: vi.fn(async () => {
    throw new Error("addCreditsToProfile must not be reached by the restore paths under test");
  }),
}));

vi.mock("../payment-record", () => ({
  recordCreditUsageStrict: vi.fn(async (rec: { idempotencyKey?: string | null }) => {
    const key = rec.idempotencyKey ?? null;
    if (key) {
      if (h.state.ledgerKeys.has(key)) return "already-recorded";
      h.state.ledgerKeys.add(key);
    }
    return "recorded";
  }),
}));

vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [] as unknown[] }),
      }),
    }),
    execute: async () => ({ rows: h.state.refundRows }),
    update: () => ({ set: () => ({ where: async () => [] as unknown[] }) }),
    delete: () => ({
      where: async () => {
        h.state.claimReleased = true;
        return [] as unknown[];
      },
    }),
  },
  creditUsageTable: { id: "id", teamId: "team_id", idempotencyKey: "idempotency_key", creditsUsed: "credits_used" },
  teamsTable: { id: "id", credits: "credits" },
}));

vi.mock("../teams", () => ({
  getUserActiveTeam: vi.fn(async () => null),
  deductTeamCredits: vi.fn(async () => {
    throw new Error("deductTeamCredits must not be called on the personal path");
  }),
}));

import {
  deductCreditsDetailed,
  restoreCreditsSplit,
  refundCredits,
  OutOfCreditsError,
} from "../credits";

const USER = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  h.state.credits = 0;
  h.state.bonus = 0;
  h.state.bonusExpiresAt = null;
  h.state.atomicCalls = [];
  h.state.refundRows = [];
  h.state.ledgerKeys = new Set();
  h.state.claimReleased = false;
  h.state.readBarrier = null;
});

describe("A1 — atomic personal debit (CAS)", () => {
  it("two parallel debits of the full balance: exactly one lands, the other is refused", async () => {
    h.state.credits = 100;
    armReadBarrier(); // both read 100 before either writes
    const results = await Promise.allSettled([
      deductCreditsDetailed(USER, 100),
      deductCreditsDetailed(USER, 100),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(OutOfCreditsError);
    expect(h.state.credits).toBe(0); // debited exactly once — never -100, never twice-spent
  });

  it("split debit under contention stays exact: bonus first, loser sees the true remainder", async () => {
    h.state.credits = 50;
    h.state.bonus = 50; // total 100, no expiry
    armReadBarrier();
    const results = await Promise.allSettled([
      deductCreditsDetailed(USER, 60),
      deductCreditsDetailed(USER, 60),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const winner = (ok[0] as PromiseFulfilledResult<{ split: { fromBonus: number; fromRegular: number } }>).value;
    expect(winner.split).toEqual({ fromBonus: 50, fromRegular: 10, bonusExpiresAt: null });
    expect(h.state.credits).toBe(40);
    expect(h.state.bonus).toBe(0);
  });
});

describe("A2 — atomic restores", () => {
  it("two concurrent split restores both land — no lost update", async () => {
    h.state.credits = 10;
    h.state.bonus = 5;
    armReadBarrier(); // both read the same starting pools
    await Promise.all([
      restoreCreditsSplit(USER, { fromBonus: 30, fromRegular: 20, bonusExpiresAt: null }),
      restoreCreditsSplit(USER, { fromBonus: 30, fromRegular: 20, bonusExpiresAt: null }),
    ]);
    expect(h.state.credits).toBe(50); // 10 + 20 + 20
    expect(h.state.bonus).toBe(65); // 5 + 30 + 30
  });
});

describe("A3 — keyed refund idempotency", () => {
  it("a replayed keyed refund restores exactly once", async () => {
    h.state.credits = 0;
    await refundCredits(USER, 100, { action: "Test Charge" }, { idempotencyKey: "refund:test-1" });
    expect(h.state.atomicCalls).toEqual([{ userId: USER, amount: 100 }]);
    // The landed claim now answers the lookup, as the real ledger would.
    h.state.refundRows = [{ credits_used: -100 }];
    await refundCredits(USER, 100, { action: "Test Charge" }, { idempotencyKey: "refund:test-1" });
    expect(h.state.atomicCalls).toHaveLength(1); // no second restore
    expect(h.state.credits).toBe(100);
  });

  it("a concurrent twin whose claim loses restores nothing", async () => {
    h.state.ledgerKeys.add("refund:test-2"); // the twin's claim already landed
    await refundCredits(USER, 100, { action: "Test Charge" }, { idempotencyKey: "refund:test-2" });
    expect(h.state.atomicCalls).toHaveLength(0);
    expect(h.state.credits).toBe(0);
  });

  it("passing a CHARGE key as a refund key throws instead of suppressing the refund", async () => {
    h.state.refundRows = [{ credits_used: 100 }]; // a charge row holds this key
    await expect(
      refundCredits(USER, 100, { action: "Test Charge" }, { idempotencyKey: "charge-key-9" }),
    ).rejects.toThrow(/names a non-refund ledger row/);
    expect(h.state.atomicCalls).toHaveLength(0);
  });
});
