/**
 * credits-ledger.test.ts — P0 money-integrity regression tests.
 *
 * Guarantees: a balance deduction can never be left without a ledger trace.
 * chargeCredits() must either (a) deduct AND write the ledger, or
 * (b) roll the deduction back and throw LedgerWriteError loudly.
 * It must never silently swallow a ledger failure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../supabase-admin", () => ({
  getSupabaseAdmin: vi.fn(),
  addCreditsToProfile: vi.fn(),
  /* Stack 1 (hole-hunt A2): rollbacks and refunds now restore through
     the atomic increment_credits RPC — addCreditsAtomic is the call
     these suites pin (addCreditsToProfile remains only as the shared
     helper's historical name; credits.ts no longer calls it). */
  addCreditsAtomic: vi.fn(),
}));

vi.mock("../payment-record", () => ({
  recordCreditUsageStrict: vi.fn(),
}));

/* chargeCredits' idempotency pre-check (findExistingCharge) reads the
   credit_usage table through @workspace/db. The fake answers "no rows"
   (no landed charge — every scenario here starts uncharged) through a
   chainable select; nothing else on the personal path touches db. */
vi.mock("@workspace/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [] as unknown[] }),
      }),
    }),
    update: () => ({ set: () => ({ where: async () => [] as unknown[] }) }),
    execute: async () => ({ rows: [] as unknown[] }),
  },
  creditUsageTable: { id: "id", teamId: "team_id", idempotencyKey: "idempotency_key" },
  teamsTable: { id: "id", credits: "credits" },
}));

vi.mock("../teams", () => ({
  // chargeCredits() gained a team-pool lookup (getUserActiveTeam) after this
  // suite was written. Every scenario below exercises the PERSONAL-balance
  // path, so the faithful stub is "this user has no active team":
  // getUserActiveTeam resolves null, exactly as it does in production for a
  // teamless user, and charge falls through to deductCredits(). The real
  // implementation queries Render Postgres via Drizzle — unstubbed it throws
  // ECONNREFUSED before any ledger logic runs, which is what darkened this
  // suite. deductTeamCredits must never be reached on the personal path;
  // make it reject loudly if a future change routes these scenarios there.
  getUserActiveTeam: vi.fn(async () => null),
  deductTeamCredits: vi.fn(async () => {
    throw new Error("deductTeamCredits must not be called on the personal-balance path");
  }),
}));

import { getSupabaseAdmin, addCreditsToProfile, addCreditsAtomic } from "../supabase-admin";
import { recordCreditUsageStrict } from "../payment-record";
import {
  chargeCredits,
  refundCredits,
  OutOfCreditsError,
  LedgerWriteError,
} from "../credits";

/* ── Fake Supabase admin client with an in-memory profiles table ──
   Stack 1 (hole-hunt A1): the debit is a compare-and-swap — the fake's
   update builder records the guard values and applies the write at
   .select() ONLY when the guards still match the stored balance, so
   these suites exercise the real guard semantics, not a stub of them. */
function makeSupabase(initialCredits: number) {
  let credits = initialCredits;
  const calls: { op: string; credits?: number }[] = [];
  const table: any = {
    select: () => table,
    eq: () => table,
    single: async () => ({ data: { credits }, error: null }),
    update: (vals: { credits: number }) => {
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
          const guardOk =
            filters["credits"] === credits && (filters["bonus_credits"] ?? 0) === 0;
          if (!guardOk) return { data: [], error: null };
          calls.push({ op: "update", credits: vals.credits });
          credits = vals.credits;
          return { data: [{ credits: vals.credits }], error: null };
        },
      };
      return builder;
    },
  };
  return {
    client: { from: (_t: string) => table },
    getCredits: () => credits,
    setCredits: (n: number) => {
      credits = n;
    },
    calls,
  };
}

describe("chargeCredits — ledger atomicity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("deducts and writes the ledger on the happy path", async () => {
    const fake = makeSupabase(100);
    vi.mocked(getSupabaseAdmin).mockReturnValue(fake.client as any);
    vi.mocked(recordCreditUsageStrict).mockResolvedValue("recorded");

    const after = await chargeCredits("user-1", 5, { action: "Test Charge" });

    expect(after).toBe(95);
    expect(fake.getCredits()).toBe(95);
    expect(recordCreditUsageStrict).toHaveBeenCalledWith({
      userId: "user-1",
      action: "Test Charge",
      creditsUsed: 5,
      projectId: null,
      // The ledger record gained teamId + idempotencyKey when team-pool
      // charges and P0-23 idempotency landed; on the personal, no-key path
      // both are null. Exact-shape assertion kept at full strength.
      teamId: null,
      idempotencyKey: null,
    });
    expect(addCreditsAtomic).not.toHaveBeenCalled();
    expect(addCreditsToProfile).not.toHaveBeenCalled();
  });

  it("rolls back the deduction and throws LedgerWriteError when the ledger insert fails", async () => {
    const fake = makeSupabase(100);
    vi.mocked(getSupabaseAdmin).mockReturnValue(fake.client as any);
    vi.mocked(recordCreditUsageStrict).mockRejectedValue(new Error("db down"));
    vi.mocked(addCreditsToProfile).mockImplementation(async (_uid: string, amt: number) => {
      // simulate the rollback restoring the balance
      return { oldCredits: 95, newCredits: 95 + amt, created: false };
    });

    await expect(chargeCredits("user-1", 5, { action: "Test Charge" })).rejects.toBeInstanceOf(
      LedgerWriteError,
    );

    // The rollback must have been attempted with the full cost…
    expect(addCreditsAtomic).toHaveBeenCalledWith("user-1", 5);
    // …and the deduction itself did happen first (95), proving the rollback
    // path — not silent swallowing — is what restores the balance.
    expect(fake.getCredits()).toBe(95);
    expect(fake.calls.filter((c) => c.op === "update").length).toBe(1);
  });

  it("does NOT write a ledger entry when the deduction fails with OutOfCreditsError", async () => {
    const fake = makeSupabase(2); // insufficient for cost 5
    vi.mocked(getSupabaseAdmin).mockReturnValue(fake.client as any);

    await expect(chargeCredits("user-1", 5, { action: "Test Charge" })).rejects.toBeInstanceOf(
      OutOfCreditsError,
    );

    expect(recordCreditUsageStrict).not.toHaveBeenCalled();
    expect(addCreditsAtomic).not.toHaveBeenCalled();
    expect(addCreditsToProfile).not.toHaveBeenCalled();
    expect(fake.getCredits()).toBe(2); // untouched
  });

  it("throws LedgerWriteError (not a silent success) when both ledger and rollback fail", async () => {
    const fake = makeSupabase(100);
    vi.mocked(getSupabaseAdmin).mockReturnValue(fake.client as any);
    vi.mocked(recordCreditUsageStrict).mockRejectedValue(new Error("db down"));
    vi.mocked(addCreditsAtomic).mockRejectedValue(new Error("supabase down"));

    await expect(chargeCredits("user-1", 5, { action: "Test Charge" })).rejects.toBeInstanceOf(
      LedgerWriteError,
    );
    // Rollback was attempted even though it failed (critical log path).
    expect(addCreditsAtomic).toHaveBeenCalledWith("user-1", 5);
  });

  it("keeps the deduction and still throws loudly when rollback is disabled (background-job path)", async () => {
    const fake = makeSupabase(100);
    vi.mocked(getSupabaseAdmin).mockReturnValue(fake.client as any);
    vi.mocked(recordCreditUsageStrict).mockRejectedValue(new Error("db down"));

    await expect(
      chargeCredits("user-1", 5, { action: "Test Charge" }, { rollbackOnLedgerFailure: false }),
    ).rejects.toBeInstanceOf(LedgerWriteError);

    // No rollback — the deduction stands (value was delivered).
    expect(addCreditsAtomic).not.toHaveBeenCalled();
    expect(addCreditsToProfile).not.toHaveBeenCalled();
    expect(fake.getCredits()).toBe(95);
  });
});

describe("chargeCredits — concurrent replay (Stack400 C-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("a ledger write that reports already-recorded undoes the duplicate deduction and returns the replay balance — never a LedgerWriteError", async () => {
    const fake = makeSupabase(100);
    vi.mocked(getSupabaseAdmin).mockReturnValue(fake.client as any);
    /* The race outcome: a concurrent twin's row landed under this key
       first, so the strict write answers success-as-replay. */
    vi.mocked(recordCreditUsageStrict).mockResolvedValue("already-recorded");
    /* The undo restores through addCreditsAtomic (the increment_credits
       RPC) — route it back into the fake profiles table so balances
       stay observable. */
    vi.mocked(addCreditsAtomic).mockImplementation(async (_uid: string, amt: number) => {
      const before = fake.getCredits();
      fake.setCredits(before + amt);
      return { oldCredits: before, newCredits: before + amt, created: false };
    });

    const after = await chargeCredits(
      "user-1",
      5,
      { action: "Test Charge" },
      { idempotencyKey: "test:concurrent-key" },
    );

    /* The twin's charge is the one that stands: this call deducted
       (100 → 95) and then put its duplicate deduction back (→ 100),
       answering the current balance as an idempotent success. */
    expect(after).toBe(100);
    expect(fake.getCredits()).toBe(100);
    expect(recordCreditUsageStrict).toHaveBeenCalledTimes(1);
    expect(recordCreditUsageStrict).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "test:concurrent-key", creditsUsed: 5 }),
    );
    expect(addCreditsAtomic).toHaveBeenCalledTimes(1);
    expect(addCreditsAtomic).toHaveBeenCalledWith("user-1", 5);
  });
});

describe("refundCredits — refund ledger trace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("restores the balance and writes a negative ledger entry", async () => {
    vi.mocked(addCreditsAtomic).mockResolvedValue({ oldCredits: 95, newCredits: 100, created: false });
    vi.mocked(recordCreditUsageStrict).mockResolvedValue("recorded");

    await refundCredits("user-1", 5, { action: "Test — Refund" });

    expect(addCreditsAtomic).toHaveBeenCalledWith("user-1", 5);
    expect(recordCreditUsageStrict).toHaveBeenCalledWith({
      userId: "user-1",
      action: "Test — Refund",
      creditsUsed: -5,
      projectId: null,
    });
  });

  it("does not throw when the refund ledger write fails (money is already restored)", async () => {
    vi.mocked(addCreditsAtomic).mockResolvedValue({ oldCredits: 95, newCredits: 100, created: false });
    vi.mocked(recordCreditUsageStrict).mockRejectedValue(new Error("db down"));

    await expect(
      refundCredits("user-1", 5, { action: "Test — Refund" }),
    ).resolves.toBeUndefined();
    expect(addCreditsAtomic).toHaveBeenCalledWith("user-1", 5);
  });
});
