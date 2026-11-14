/**
 * Route tests for moderation ladder enforcement (Nov 14, 2026):
 *   POST /api/admin/reports/:id/actions   one human ladder step
 *   GET  /api/admin/users/:id/moderation  a member's ladder record
 *   GET  /api/admin/reports               rows carry ladder state
 *
 * THE CONTRACT PINNED HERE:
 * - The bench keeps the DMCA gate exactly: guest 401, member 403,
 *   ADMIN_EMAILS unset = fail-closed 403 for everyone. Enforcement
 *   is a human admin's decision — nothing here fires on its own.
 * - Each rung records durably: subject, the prompting report, the
 *   acting admin's email, the pause's end when it is a pause. An
 *   upholding rung (warn / pause / close) moves its report to
 *   "actioned"; the restore rungs (lift / reopen) do not touch it.
 * - The ladder's transitions are honest: a second pause while one
 *   runs is a 409 naming the standing pause's end; pausing or
 *   warning a closed account is a 409; lifting a pause that is not
 *   running is a 409; closing twice / reopening an open account
 *   are 409s — never silent no-ops pretending a state changed.
 * - Closure rides the ban rail's mechanism (Supabase ban_duration
 *   ~100 years) and reopening lifts it (ban_duration "none") — and
 *   the record is only written once the ban call lands.
 * - An admin cannot act on their own account or another admin's
 *   (the ban rail's guard, in moderation terms); a subject with no
 *   auth record is a 404; a report whose target has no identified
 *   owner is a 400.
 * - The derived state is the ladder made visible: warnings and
 *   pauses counted, the active pause and its end, closed-or-not —
 *   on the member's record endpoint AND on each queue row.
 *
 * Fake db: the shared _reach-fake-db store. The Supabase fake is a
 * directory of auth users (the guard's getUserById) plus a ban-call
 * recorder (updateUserById), because closure IS the ban rail's call.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const ADMIN_ID = "00000000-0000-4000-8000-0000000000a1";
const ADMIN2_ID = "00000000-0000-4000-8000-0000000000a9";
const MEMBER_ID = "00000000-0000-4000-8000-0000000000a2";
const SUBJECT_ID = "00000000-0000-4000-8000-0000000000a3";
const GHOST_ID = "00000000-0000-4000-8000-0000000000a4";
const ADMIN_EMAIL = "king@example.test";
const ADMIN2_EMAIL = "second-admin@example.test";
const MEMBER_EMAIL = "member@example.test";
const SUBJECT_EMAIL = "subject@example.test";

const REPORT_ID = "11111111-1111-4111-8111-111111111111";
const REPORT_NO_OWNER_ID = "22222222-2222-4222-8222-222222222222";
const POST_ID = "33333333-3333-4333-8333-333333333333";

const h = vi.hoisted(() => ({
  fake: null as any,
  banCalls: [] as Array<{ id: string; attrs: Record<string, unknown> }>,
  directory: new Map<string, string>(),
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const user = req.headers["x-test-user"];
    if (!user) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    req.userId = String(user);
    req.userEmail = req.headers["x-test-email"] ? String(req.headers["x-test-email"]) : undefined;
    next();
  },
}));

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => ({
    auth: {
      admin: {
        getUserById: async (id: string) => {
          const email = h.directory.get(id);
          return email
            ? { data: { user: { id, email } }, error: null }
            : { data: { user: null }, error: { message: "User not found" } };
        },
        updateUserById: async (id: string, attrs: Record<string, unknown>) => {
          h.banCalls.push({ id, attrs });
          return { data: { user: { id } }, error: null };
        },
      },
    },
    from: () => {
      throw new Error("supabase .from is not used by the moderation enforcement routes");
    },
  }),
}));

vi.mock("../../lib/payment-record", () => ({
  recordCreditUsageStrict: async () => undefined,
}));

vi.mock("../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrlsDeep: async (v: unknown) => v,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { createFakeDb } = await import("./_reach-fake-db");
  const fake = createFakeDb({
    contentReports: actual.contentReportsTable,
    moderationActions: actual.moderationActionsTable,
    artistVaults: actual.artistVaultsTable,
    spotlightInquiries: actual.spotlightInquiriesTable,
    contactMessages: actual.contactMessagesTable,
    dmcaReports: actual.dmcaReportsTable,
  });
  h.fake = fake;
  return { ...actual, db: fake.db };
});

import adminRouter from "../admin";

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    next();
  });
  app.use("/api", adminRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});

type Who = { id: string; email: string } | null;
const ADMIN: Who = { id: ADMIN_ID, email: ADMIN_EMAIL };
const MEMBER: Who = { id: MEMBER_ID, email: MEMBER_EMAIL };

async function req(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (who) {
    headers["x-test-user"] = who.id;
    headers["x-test-email"] = who.email;
  }
  const r = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json: json as any };
}

const act = (who: Who, action: string, reportId = REPORT_ID, note?: string) =>
  req("POST", `/api/admin/reports/${reportId}/actions`, who, note ? { action, note } : { action });

function seedReport(over: Record<string, unknown> = {}) {
  h.fake.seed("contentReports", [
    {
      id: REPORT_ID,
      reporterUserId: MEMBER_ID,
      targetType: "post",
      targetId: POST_ID,
      targetOwnerUserId: SUBJECT_ID,
      targetSummary: "A very spammy post",
      reason: "spam",
      note: null,
      status: "new",
      createdAt: new Date("2026-11-14T09:00:00Z"),
      ...over,
    },
  ]);
}

function seedActionRow(over: Record<string, unknown>) {
  h.fake.seed("moderationActions", [
    {
      id: `99999999-9999-4999-8999-${Math.floor(Math.random() * 1e12).toString().padStart(12, "0")}`,
      subjectUserId: SUBJECT_ID,
      reportId: REPORT_ID,
      note: null,
      adminEmail: ADMIN_EMAIL,
      adminUserId: ADMIN_ID,
      pauseEndsAt: null,
      createdAt: new Date(),
      ...over,
    },
  ]);
}

beforeEach(() => {
  h.fake.clear();
  h.banCalls.length = 0;
  h.directory.clear();
  h.directory.set(ADMIN_ID, ADMIN_EMAIL);
  h.directory.set(ADMIN2_ID, ADMIN2_EMAIL);
  h.directory.set(MEMBER_ID, MEMBER_EMAIL);
  h.directory.set(SUBJECT_ID, SUBJECT_EMAIL);
  process.env["ADMIN_EMAILS"] = `${ADMIN_EMAIL},${ADMIN2_EMAIL}`;
});

describe("the gate: enforcement actions are admin-only", () => {
  it("401s a guest", async () => {
    seedReport();
    const res = await act(null, "warn");
    expect(res.status).toBe(401);
  });

  it("403s a member — and records nothing", async () => {
    seedReport();
    const res = await act(MEMBER, "warn");
    expect(res.status).toBe(403);
    const record = await req("GET", `/api/admin/users/${SUBJECT_ID}/moderation`, ADMIN);
    expect(record.json.actions).toHaveLength(0);
  });

  it("fails closed when ADMIN_EMAILS is unset", async () => {
    delete process.env["ADMIN_EMAILS"];
    seedReport();
    const res = await act(ADMIN, "warn");
    expect(res.status).toBe(403);
  });

  it("403s a member reading a ladder record", async () => {
    const res = await req("GET", `/api/admin/users/${SUBJECT_ID}/moderation`, MEMBER);
    expect(res.status).toBe(403);
  });
});

describe("POST /api/admin/reports/:id/actions — validation and targets", () => {
  it("400s an action outside the ladder vocabulary", async () => {
    seedReport();
    const res = await act(ADMIN, "shadowban");
    expect(res.status).toBe(400);
  });

  it("400s a malformed report id", async () => {
    const res = await req("POST", "/api/admin/reports/not-a-uuid/actions", ADMIN, { action: "warn" });
    expect(res.status).toBe(400);
  });

  it("404s a report that does not exist", async () => {
    const res = await act(ADMIN, "warn", "44444444-4444-4444-8444-444444444444");
    expect(res.status).toBe(404);
  });

  it("400s a report whose target has no identified owner", async () => {
    seedReport({ id: REPORT_NO_OWNER_ID, targetOwnerUserId: null });
    const res = await act(ADMIN, "warn", REPORT_NO_OWNER_ID);
    expect(res.status).toBe(400);
    expect(res.json.error).toMatch(/no identified account/i);
  });

  it("403s an admin acting on their own account", async () => {
    seedReport({ targetOwnerUserId: ADMIN_ID });
    const res = await act(ADMIN, "warn");
    expect(res.status).toBe(403);
    expect(res.json.error).toMatch(/your own account/i);
  });

  it("403s an action against another admin's account", async () => {
    seedReport({ targetOwnerUserId: ADMIN2_ID });
    const res = await act(ADMIN, "pause_7d");
    expect(res.status).toBe(403);
    expect(res.json.error).toMatch(/admin accounts/i);
  });

  it("404s a subject with no auth record", async () => {
    seedReport({ targetOwnerUserId: GHOST_ID });
    const res = await act(ADMIN, "warn");
    expect(res.status).toBe(404);
  });
});

describe("the ladder's rungs record durably", () => {
  it("warn: records who/when/which report, and moves the report to actioned", async () => {
    seedReport();
    const res = await act(ADMIN, "warn", REPORT_ID, "First strike — spam.");
    expect(res.status).toBe(201);
    expect(res.json.action).toMatchObject({
      subjectUserId: SUBJECT_ID,
      reportId: REPORT_ID,
      action: "warn",
      note: "First strike — spam.",
      adminEmail: ADMIN_EMAIL,
      pauseEndsAt: null,
    });
    expect(res.json.report.status).toBe("actioned");
    expect(res.json.moderation).toEqual({
      warnings: 1, pauses: 0, closed: false, activePauseEndsAt: null,
    });
    expect(h.banCalls).toHaveLength(0);
  });

  it("pause_7d: the pause carries an end ~7 days out and the state shows it", async () => {
    seedReport();
    const before = Date.now();
    const res = await act(ADMIN, "pause_7d");
    expect(res.status).toBe(201);
    const endsAt = new Date(res.json.action.pauseEndsAt).getTime();
    expect(endsAt).toBeGreaterThan(before + 6.9 * 24 * 3600 * 1000);
    expect(endsAt).toBeLessThan(Date.now() + 7.1 * 24 * 3600 * 1000);
    expect(res.json.moderation.pauses).toBe(1);
    expect(res.json.moderation.activePauseEndsAt).toBe(res.json.action.pauseEndsAt);
    expect(res.json.report.status).toBe("actioned");
  });

  it("pause_30d: the end is ~30 days out", async () => {
    seedReport();
    const res = await act(ADMIN, "pause_30d");
    expect(res.status).toBe(201);
    const endsAt = new Date(res.json.action.pauseEndsAt).getTime();
    expect(endsAt).toBeGreaterThan(Date.now() + 29.9 * 24 * 3600 * 1000);
    expect(endsAt).toBeLessThan(Date.now() + 30.1 * 24 * 3600 * 1000);
  });

  it("a second pause while one runs is a 409 naming the standing end — nothing stacks", async () => {
    seedReport();
    await act(ADMIN, "pause_7d");
    const res = await act(ADMIN, "pause_30d");
    expect(res.status).toBe(409);
    expect(res.json.error).toMatch(/already paused until/i);
    const record = await req("GET", `/api/admin/users/${SUBJECT_ID}/moderation`, ADMIN);
    expect(record.json.moderation.pauses).toBe(1);
  });

  it("lift_pause ends the running pause; lifting again is a 409", async () => {
    seedReport();
    await act(ADMIN, "pause_7d");
    const lifted = await act(ADMIN, "lift_pause");
    expect(lifted.status).toBe(201);
    expect(lifted.json.moderation.activePauseEndsAt).toBeNull();
    expect(lifted.json.moderation.pauses).toBe(1);
    /* The lift is a restore, not an upholding: the report's own
       workflow state is left where the pause put it. */
    expect(lifted.json.report.status).toBe("actioned");
    const again = await act(ADMIN, "lift_pause");
    expect(again.status).toBe(409);
  });

  it("close_account bans through the ban rail's mechanism, then records the closure", async () => {
    seedReport();
    const res = await act(ADMIN, "close_account");
    expect(res.status).toBe(201);
    expect(h.banCalls).toEqual([{ id: SUBJECT_ID, attrs: { ban_duration: "876000h" } }]);
    expect(res.json.moderation.closed).toBe(true);
    expect(res.json.report.status).toBe("actioned");
  });

  it("a closed account refuses further rungs until it is reopened", async () => {
    seedReport();
    await act(ADMIN, "close_account");
    expect((await act(ADMIN, "close_account")).status).toBe(409);
    expect((await act(ADMIN, "pause_7d")).status).toBe(409);
    expect((await act(ADMIN, "warn")).status).toBe(409);
  });

  it("reopen_account lifts the ban and reopens; reopening an open account is a 409", async () => {
    seedReport();
    expect((await act(ADMIN, "reopen_account")).status).toBe(409);
    await act(ADMIN, "close_account");
    const res = await act(ADMIN, "reopen_account");
    expect(res.status).toBe(201);
    expect(h.banCalls.at(-1)).toEqual({ id: SUBJECT_ID, attrs: { ban_duration: "none" } });
    expect(res.json.moderation.closed).toBe(false);
  });
});

describe("GET /api/admin/users/:id/moderation — the member's ladder record", () => {
  it("an untouched member reads as an empty ladder", async () => {
    const res = await req("GET", `/api/admin/users/${SUBJECT_ID}/moderation`, ADMIN);
    expect(res.status).toBe(200);
    expect(res.json.moderation).toEqual({ warnings: 0, pauses: 0, closed: false, activePauseEndsAt: null });
    expect(res.json.actions).toEqual([]);
  });

  it("history comes back newest first with the full ladder counted", async () => {
    seedActionRow({ action: "warn", createdAt: new Date("2026-11-01T00:00:00Z") });
    seedActionRow({
      action: "pause_7d",
      pauseEndsAt: new Date(Date.now() + 3 * 24 * 3600 * 1000),
      createdAt: new Date("2026-11-10T00:00:00Z"),
    });
    const res = await req("GET", `/api/admin/users/${SUBJECT_ID}/moderation`, ADMIN);
    expect(res.status).toBe(200);
    expect(res.json.actions.map((a: any) => a.action)).toEqual(["pause_7d", "warn"]);
    expect(res.json.moderation.warnings).toBe(1);
    expect(res.json.moderation.pauses).toBe(1);
    expect(res.json.moderation.activePauseEndsAt).not.toBeNull();
  });

  it("an expired pause no longer binds — expiry is the timestamp, not a sweeper", async () => {
    seedActionRow({
      action: "pause_7d",
      pauseEndsAt: new Date(Date.now() - 60 * 1000),
      createdAt: new Date(Date.now() - 8 * 24 * 3600 * 1000),
    });
    const res = await req("GET", `/api/admin/users/${SUBJECT_ID}/moderation`, ADMIN);
    expect(res.json.moderation.pauses).toBe(1);
    expect(res.json.moderation.activePauseEndsAt).toBeNull();
  });

  it("400s a malformed user id", async () => {
    const res = await req("GET", "/api/admin/users/nope/moderation", ADMIN);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/admin/reports — the queue shows the ladder", () => {
  it("each row carries its owner's ladder state; an ownerless report carries null", async () => {
    seedReport();
    seedReport({ id: REPORT_NO_OWNER_ID, targetOwnerUserId: null, targetSummary: "Ownerless" });
    seedActionRow({ action: "warn" });
    const res = await req("GET", "/api/admin/reports", ADMIN);
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.json.reports.map((r: any) => [r.id, r]));
    expect(byId[REPORT_ID].moderation).toEqual({
      warnings: 1, pauses: 0, closed: false, activePauseEndsAt: null,
    });
    expect(byId[REPORT_NO_OWNER_ID].moderation).toBeNull();
  });
});
