/**
 * Referral milestone bonuses — no silent loss.
 *
 * awardMilestoneBonuses used to wrap everything in a catch-all
 * `catch { return [] }` with no logging, and it inserted the milestone
 * claim row BEFORE crediting: a credit failure stranded the bonus
 * behind the UNIQUE(referrer_user_id, stars) record forever. These
 * tests pin the repaired claim discipline (mirroring
 * awardReferralPayout in the same file): conflicts skip, every other
 * failure logs, and a grant/ledger failure claws back, releases the
 * claim, and leaves the bonus retryable.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  state: {
    /* Referee user-ids on the referrer's referral rows, and the subset
       that hold a creator_profiles row (the QUALIFIED set — hole-hunt
       A4: milestones count qualified signups only). */
    referees: [] as string[],
    qualifiedReferees: new Set<string>(),
    countError: null as null | { code: string; message: string },
    milestones: [] as Array<Record<string, unknown>>,
    balances: new Map<string, number>(),
    payCalls: [] as Array<{ userId: string; amount: number }>,
    ledger: [] as Array<Record<string, unknown>>,
    ledgerFails: false,
  },
}));

function makeFakeSupabase() {
  const s = h.state;
  return {
    from: (table: string) => {
      if (table === "referrals") {
        const builder: any = {
          eq: () => builder,
          then: (res: any) =>
            Promise.resolve({
              data: s.referees.map((id) => ({ referee_user_id: id })),
              error: s.countError,
            }).then(res),
        };
        return { select: () => builder };
      }
      if (table === "creator_profiles") {
        const builder: any = {
          in: (_col: string, ids: string[]) => {
            builder._ids = ids;
            return builder;
          },
          then: (res: any) =>
            Promise.resolve({
              data: (builder._ids as string[])
                .filter((id) => s.qualifiedReferees.has(id))
                .map((id) => ({ user_id: id })),
              error: null,
            }).then(res),
        };
        return { select: () => builder };
      }
      if (table === "referral_milestones") {
        return {
          insert: (vals: Record<string, unknown>) => {
            const dupe = s.milestones.some(
              (r) => r["referrer_user_id"] === vals["referrer_user_id"] && r["stars"] === vals["stars"]
            );
            if (dupe) {
              return Promise.resolve({ error: { code: "23505", message: "duplicate key: milestones_unique" } });
            }
            s.milestones.push({ ...vals });
            return Promise.resolve({ error: null });
          },
          delete: () => {
            const filters: Array<[string, unknown]> = [];
            const builder: any = {
              eq: (col: string, v: unknown) => {
                filters.push([col, v]);
                return builder;
              },
              then: (res: any) => {
                const matched = s.milestones.filter((r) => filters.every(([k, v]) => r[k] === v));
                for (const r of matched) s.milestones.splice(s.milestones.indexOf(r), 1);
                return Promise.resolve({ data: matched, error: null }).then(res);
              },
            };
            return builder;
          },
        };
      }
      throw new Error(`fake supabase: unexpected table ${table}`);
    },
  };
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => makeFakeSupabase(),
  addCreditsToProfile: vi.fn(async (userId: string, amount: number) => {
    const oldCredits = h.state.balances.get(userId) ?? 0;
    const newCredits = oldCredits + amount;
    h.state.balances.set(userId, newCredits);
    h.state.payCalls.push({ userId, amount });
    return { oldCredits, newCredits, created: false };
  }),
}));

vi.mock("../../lib/payment-record", () => ({
  recordCreditUsageStrict: vi.fn(async (rec: Record<string, unknown>) => {
    if (h.state.ledgerFails) throw new Error("ledger down (test)");
    h.state.ledger.push({ ...rec });
    return "recorded";
  }),
}));

vi.mock("../../lib/referral-welcome", () => ({
  maybeGrantPendingReferralWelcome: vi.fn(async () => ({ granted: false, amount: 0 })),
}));

vi.mock("../../lib/push-events", () => ({
  notifyUserEvent: vi.fn(async () => undefined),
}));

import { awardMilestoneBonuses } from "../referrals";
import { logger } from "../../lib/logger";

const USER = "22222222-2222-4222-8222-222222222222";

/** Seed n referral rows; the first `qualified` of them hold creator profiles. */
function seedReferrals(n: number, qualified: number) {
  h.state.referees = Array.from({ length: n }, (_, i) => `referee-${i + 1}`);
  h.state.qualifiedReferees = new Set(h.state.referees.slice(0, qualified));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.referees = [];
  h.state.qualifiedReferees = new Set();
  h.state.countError = null;
  h.state.milestones = [];
  h.state.balances.clear();
  h.state.payCalls = [];
  h.state.ledger = [];
  h.state.ledgerFails = false;
});

describe("awardMilestoneBonuses", () => {
  it("awards the crossed tier once: claim row, credits, and a ledger row with a claim-scoped key", async () => {
    seedReferrals(3, 3); // 3 QUALIFIED referrals — tier 2 "Connector", bonus 1500
    const awarded = await awardMilestoneBonuses(USER);
    expect(awarded.map((t) => t.stars)).toEqual([2]);
    expect(h.state.balances.get(USER)).toBe(1500);
    expect(h.state.milestones).toHaveLength(1);
    expect(h.state.ledger).toEqual([
      expect.objectContaining({
        userId: USER,
        creditsUsed: -1500,
        idempotencyKey: `referral-milestone:${USER}:2`,
      }),
    ]);

    // Second pass: the claim conflict skips — never double-awards.
    const again = await awardMilestoneBonuses(USER);
    expect(again).toEqual([]);
    expect(h.state.balances.get(USER)).toBe(1500);
    expect(h.state.ledger).toHaveLength(1);
  });

  it("a ledger failure after the grant claws back, releases the claim, logs — and a retry pays", async () => {
    seedReferrals(3, 3);
    h.state.ledgerFails = true;
    const awarded = await awardMilestoneBonuses(USER);
    expect(awarded).toEqual([]);
    expect(h.state.balances.get(USER) ?? 0).toBe(0); // granted then clawed back
    expect(h.state.milestones).toHaveLength(0); // claim released, not stranded
    expect(vi.mocked(logger.error).mock.calls.length).toBeGreaterThan(0);

    h.state.ledgerFails = false;
    const retry = await awardMilestoneBonuses(USER);
    expect(retry.map((t) => t.stars)).toEqual([2]);
    expect(h.state.balances.get(USER)).toBe(1500);
    expect(h.state.milestones).toHaveLength(1);
  });

  it("a count failure logs at error level and awards nothing — never silently", async () => {
    h.state.countError = { code: "42P01", message: "relation \"referrals\" does not exist" };
    const awarded = await awardMilestoneBonuses(USER);
    expect(awarded).toEqual([]);
    expect(h.state.milestones).toHaveLength(0);
    expect(vi.mocked(logger.error).mock.calls.length).toBeGreaterThan(0);
  });

  it("hole-hunt A4: 50 UNQUALIFIED sockpuppet signups earn nothing at any tier", async () => {
    seedReferrals(50, 0); // 50 referral rows, zero creator profiles
    const awarded = await awardMilestoneBonuses(USER);
    expect(awarded).toEqual([]);
    expect(h.state.balances.get(USER) ?? 0).toBe(0);
    expect(h.state.milestones).toHaveLength(0);
    expect(h.state.ledger).toHaveLength(0);
  });

  it("hole-hunt A4: a mixed set counts only the qualified subset", async () => {
    seedReferrals(50, 3); // 50 rows, only 3 qualified → tier 2 only
    const awarded = await awardMilestoneBonuses(USER);
    expect(awarded.map((t) => t.stars)).toEqual([2]);
    expect(h.state.balances.get(USER)).toBe(1500);
  });
});
