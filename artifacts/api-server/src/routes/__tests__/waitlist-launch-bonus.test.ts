/**
 * Waitlist launch bonus (Stack 1000 Round 3, R3-D03) — PRODUCT-VISIBLE.
 *
 * The beta-access page publicly promises "100 bonus Visual Bucs on launch
 * day" for joining, but a plain fresh signup used to record
 * launch_bonus_bucs: 0; only the invite milestones (1,500 at 10 invites,
 * 5,000 at 25) ever set a bonus. Now the promise is honored:
 *  - a plain signup records 100 (the fresh-signup insert carries it);
 *  - the inviter recompute ladder agrees: <10 invites holds 100,
 *    >=10 holds 1,500, >=25 holds 5,000 — milestones unchanged.
 *
 * End-to-end over a real express app with the Supabase admin client and
 * the boot-time DDL faked in memory; the ladder is also unit-pinned.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";

const h = vi.hoisted(() => ({
  waitlist: [] as Record<string, unknown>[],
  invites: [] as Record<string, unknown>[],
}));

vi.mock("@workspace/db", () => ({
  db: { execute: async () => [] },
}));

/* Minimal chainable fake of the Supabase admin surface waitlist.ts uses:
   select().eq()/.lt() awaited for counts, .maybeSingle() for lookups,
   insert().select().single(), update().eq() awaited, invites upsert. */
function makeQuery(table: string, op: string, payload?: Record<string, unknown>) {
  const filters: Array<["eq" | "lt", string, unknown]> = [];
  let applied = false;
  const matched = () =>
    (table === "waitlist" ? h.waitlist : h.invites).filter((r) =>
      filters.every(([o, c, v]) => (o === "eq" ? r[c] === v : String(r[c]) < String(v))),
    );
  const settle = () => {
    if (op === "update") {
      if (!applied) {
        applied = true;
        for (const row of matched()) Object.assign(row, payload);
      }
      return { data: null, error: null };
    }
    if (op === "upsert") {
      if (!applied) {
        applied = true;
        if (!h.invites.some((r) => r["invitee_email"] === payload?.["invitee_email"])) {
          h.invites.push({ ...payload });
        }
      }
      return { data: null, error: null };
    }
    return { count: matched().length, data: null, error: null };
  };
  const q: Record<string, unknown> = {
    eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), q),
    lt: (c: string, v: unknown) => (filters.push(["lt", c, v]), q),
    select: () => q,
    maybeSingle: async () => ({ data: matched()[0] ?? null, error: null }),
    single: async () => {
      if (op !== "insert") throw new Error("single() only faked for insert");
      const row: Record<string, unknown> = {
        invites_count: 0,
        jump_spots: 0,
        early_access_unlocked: false,
        ...payload,
        created_at: new Date(Date.now() + h.waitlist.length).toISOString(),
      };
      h.waitlist.push(row);
      return { data: row, error: null };
    },
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(settle()).then(res, rej),
  };
  return q;
}

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => ({
      select: () => makeQuery(table, "select"),
      insert: (payload: Record<string, unknown>) => makeQuery(table, "insert", payload),
      update: (payload: Record<string, unknown>) => makeQuery(table, "update", payload),
      upsert: (payload: Record<string, unknown>) => makeQuery(table, "upsert", payload),
    }),
  }),
}));

import waitlistRouter, { BASE_LAUNCH_BONUS_BUCS, launchBonusBucsForInvites } from "../waitlist";

let server: ReturnType<typeof express.application.listen>;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", waitlistRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      resolve();
    });
  });
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  h.waitlist.length = 0;
  h.invites.length = 0;
});

async function join(email: string, inviteCode?: string) {
  const res = await fetch(`${base}/api/waitlist`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Test User", email, ...(inviteCode ? { inviteCode } : {}) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
async function status(email: string) {
  const res = await fetch(`${base}/api/waitlist/status?email=${encodeURIComponent(email)}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("the bonus ladder (unit)", () => {
  it("a plain signup's tier is the promised 100; milestones unchanged above it", () => {
    expect(BASE_LAUNCH_BONUS_BUCS).toBe(100);
    expect(launchBonusBucsForInvites(0)).toBe(100);
    expect(launchBonusBucsForInvites(9)).toBe(100);
    expect(launchBonusBucsForInvites(10)).toBe(1500);
    expect(launchBonusBucsForInvites(24)).toBe(1500);
    expect(launchBonusBucsForInvites(25)).toBe(5000);
  });
});

describe("POST /api/waitlist (e2e over the faked store)", () => {
  it("a plain fresh signup records launch_bonus_bucs: 100, not 0", async () => {
    const joined = await join("plain@example.com");
    expect(joined.status).toBe(200);
    expect(joined.body["success"]).toBe(true);
    const stored = h.waitlist.find((r) => r["email"] === "plain@example.com");
    expect(stored?.["launch_bonus_bucs"]).toBe(100);
    const st = await status("plain@example.com");
    expect(st.status).toBe(200);
    expect(st.body["launchBonusBucs"]).toBe(100);
  });

  it("the recompute keeps an inviter under 10 invites at 100, then pays 1,500 at 10", async () => {
    const inviter = await join("inviter@example.com");
    const code = String(inviter.body["inviteCode"]);
    for (let i = 0; i < 9; i++) {
      const r = await join(`friend${i}@example.com`, code);
      expect(r.status).toBe(200);
      expect(r.body["inviterCredited"]).toBe(true);
    }
    let st = await status("inviter@example.com");
    expect(st.body["invitesCount"]).toBe(9);
    expect(st.body["launchBonusBucs"]).toBe(100);

    const tenth = await join("friend9@example.com", code);
    expect(tenth.status).toBe(200);
    st = await status("inviter@example.com");
    expect(st.body["invitesCount"]).toBe(10);
    expect(st.body["launchBonusBucs"]).toBe(1500);
  });
});
