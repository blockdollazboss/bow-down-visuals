/**
 * Route tests for the moderation POSTING GATE (Nov 14, 2026) — the
 * member-facing half of the ladder (moderation-enforcement 4/4):
 * lib/moderation-enforcement.ts `postingGate`, mounted by part 2/4
 * on every posting seam the report rail covers.
 *
 * THE CONTRACT PINNED HERE:
 * - A member under a standing pause is refused 403 at the gate,
 *   code "posting_paused", with the member-facing refusal copy: it
 *   names the pause, its end date in long form, and that the pause
 *   is on posting only. The downstream handler never runs — the
 *   refusal IS the member's answer at every seam.
 * - A closed account is refused 403, code "account_closed", with
 *   the published appeal path in the copy.
 * - Expiry is the timestamp, not a sweeper: a pause whose end has
 *   passed no longer binds. A lifted pause no longer binds. A
 *   warning alone never refuses. A member with no record at all
 *   posts freely — the gate refuses only a recorded rung.
 * - An admin is exempt even with a pause row on their record
 *   (ADMIN_EMAILS doctrine: admins carry no customer policy
 *   restrictions; the bench also refuses to record actions against
 *   admins, so this is belt-and-braces, pinned anyway).
 * - SEAM PIN (source shape, the challenges-single-mount pattern):
 *   each of the eight covered posting routes mounts postingGate
 *   directly after requireAuth. If a seam loses the gate, the pin
 *   fails by name — the behavior tests above pin what the gate
 *   does, this pins that every seam still wears it.
 *
 * The gate is mounted here exactly as the seams mount it —
 * requireAuth, then postingGate, then the handler — behind the
 * house mocked requireAuth, with the shared _reach-fake-db as the
 * durable record.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";

const ADMIN_ID = "00000000-0000-4000-8000-0000000000a1";
const MEMBER_ID = "00000000-0000-4000-8000-0000000000a2";
const ADMIN_EMAIL = "king@example.test";
const MEMBER_EMAIL = "member@example.test";

const h = vi.hoisted(() => ({
  fake: null as any,
  handlerHits: 0,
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
  getSupabaseAdmin: () => null,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { createFakeDb } = await import("./_reach-fake-db");
  const fake = createFakeDb({
    moderationActions: actual.moderationActionsTable,
  });
  h.fake = fake;
  return { ...actual, db: fake.db };
});

import { postingGate } from "../../lib/moderation-enforcement";
import { requireAuth } from "../../middlewares/require-auth";

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    next();
  });
  /* A stand-in posting seam, wired exactly as the real seams are:
     requireAuth → postingGate → the write handler. */
  app.post("/api/post", requireAuth, postingGate, (_req, res) => {
    h.handlerHits += 1;
    res.status(201).json({ posted: true });
  });
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});

async function post(who: { id: string; email: string }) {
  const r = await fetch(`${base}/api/post`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-test-user": who.id,
      "x-test-email": who.email,
    },
    body: JSON.stringify({ body: "hello" }),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json: json as any };
}

const DAY = 24 * 60 * 60 * 1000;
let rowSeq = 0;
function seedAction(over: Record<string, unknown>) {
  rowSeq += 1;
  h.fake.seed("moderationActions", [
    {
      id: `99999999-9999-4999-8999-${String(rowSeq).padStart(12, "0")}`,
      subjectUserId: MEMBER_ID,
      reportId: null,
      note: null,
      adminEmail: ADMIN_EMAIL,
      adminUserId: ADMIN_ID,
      pauseEndsAt: null,
      createdAt: new Date(),
      ...over,
    },
  ]);
}

const longDate = (d: Date) =>
  d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

beforeEach(() => {
  h.fake.clear();
  h.handlerHits = 0;
  process.env["ADMIN_EMAILS"] = ADMIN_EMAIL;
});

describe("the gate refuses a paused member with the member-facing copy", () => {
  it("pause_7d standing: 403 posting_paused, the copy names the end date and posting-only — the write never runs", async () => {
    const ends = new Date(Date.now() + 7 * DAY);
    seedAction({ action: "pause_7d", pauseEndsAt: ends });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("posting_paused");
    expect(r.json.error).toContain(`paused from posting until ${longDate(ends)}`);
    expect(r.json.error).toContain("the pause is on posting only");
    expect(r.json.error).toContain("You can still browse, buy");
    expect(h.handlerHits).toBe(0);
  });

  it("pause_30d standing: the same refusal, dated ~30 days out", async () => {
    const ends = new Date(Date.now() + 30 * DAY);
    seedAction({ action: "pause_30d", pauseEndsAt: ends });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("posting_paused");
    expect(r.json.error).toContain(`until ${longDate(ends)}`);
    expect(h.handlerHits).toBe(0);
  });

  it("a warning before the pause does not change the refusal — the pause is what binds", async () => {
    const ends = new Date(Date.now() + 7 * DAY);
    seedAction({ action: "warn", createdAt: new Date(Date.now() - 2 * DAY) });
    seedAction({ action: "pause_7d", pauseEndsAt: ends, createdAt: new Date(Date.now() - DAY) });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("posting_paused");
    expect(h.handlerHits).toBe(0);
  });

  it("closed: 403 account_closed with the published appeal path — the write never runs", async () => {
    seedAction({ action: "close_account" });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("account_closed");
    expect(r.json.error).toContain("closed under the Moderation and Takedown Rules");
    expect(r.json.error).toContain("appeals@bowdownvisuals.com");
    expect(h.handlerHits).toBe(0);
  });
});

describe("the gate lets everyone else post", () => {
  it("an expired pause posts freely — expiry is the timestamp, not a sweeper", async () => {
    seedAction({
      action: "pause_7d",
      pauseEndsAt: new Date(Date.now() - DAY),
      createdAt: new Date(Date.now() - 8 * DAY),
    });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(201);
    expect(r.json).toEqual({ posted: true });
    expect(h.handlerHits).toBe(1);
  });

  it("a lifted pause posts freely", async () => {
    seedAction({
      action: "pause_30d",
      pauseEndsAt: new Date(Date.now() + 30 * DAY),
      createdAt: new Date(Date.now() - 2 * DAY),
    });
    seedAction({ action: "lift_pause", createdAt: new Date(Date.now() - DAY) });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(201);
    expect(h.handlerHits).toBe(1);
  });

  it("a reopened account posts freely", async () => {
    seedAction({ action: "close_account", createdAt: new Date(Date.now() - 2 * DAY) });
    seedAction({ action: "reopen_account", createdAt: new Date(Date.now() - DAY) });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(201);
    expect(h.handlerHits).toBe(1);
  });

  it("a warning alone never refuses", async () => {
    seedAction({ action: "warn" });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(201);
    expect(h.handlerHits).toBe(1);
  });

  it("a member with no record at all is never refused", async () => {
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(201);
    expect(h.handlerHits).toBe(1);
  });

  it("another member's pause does not refuse this member", async () => {
    seedAction({
      subjectUserId: "00000000-0000-4000-8000-0000000000ff",
      action: "pause_7d",
      pauseEndsAt: new Date(Date.now() + 7 * DAY),
    });
    const r = await post({ id: MEMBER_ID, email: MEMBER_EMAIL });
    expect(r.status).toBe(201);
    expect(h.handlerHits).toBe(1);
  });

  it("an admin is exempt even with a pause row on their record", async () => {
    seedAction({
      subjectUserId: ADMIN_ID,
      action: "pause_7d",
      pauseEndsAt: new Date(Date.now() + 7 * DAY),
    });
    const r = await post({ id: ADMIN_ID, email: ADMIN_EMAIL });
    expect(r.status).toBe(201);
    expect(h.handlerHits).toBe(1);
  });
});

describe("seam pin — every covered posting route mounts the gate after requireAuth", () => {
  const seams: Array<{ file: string; route: RegExp }> = [
    { file: "../social.ts", route: /router\.post\("\/posts", requireAuth, postingGate/ },
    { file: "../social.ts", route: /router\.post\("\/posts\/:id\/reply", requireAuth, postingGate/ },
    { file: "../creator-platform.ts", route: /router\.post\("\/creator-profiles\/:id\/comments", requireAuth, postingGate/ },
    { file: "../creator-platform.ts", route: /router\.post\("\/media\/:kind\/:id\/comments", requireAuth, postingGate/ },
    { file: "../shorts.ts", route: /router\.post\("\/shorts", requireAuth, postingGate/ },
    { file: "../community.ts", route: /router\.post\("\/groups\/:slug\/posts", requireAuth, postingGate/ },
    { file: "../community.ts", route: /router\.post\("\/groups\/:slug\/forum\/channels\/:channelId\/threads", requireAuth, postingGate/ },
    { file: "../community.ts", route: /router\.post\("\/groups\/:slug\/forum\/threads\/:threadId\/replies", requireAuth, postingGate/ },
  ];
  const sources = new Map<string, string>();
  const src = (file: string) => {
    if (!sources.has(file)) sources.set(file, readFileSync(new URL(file, import.meta.url), "utf8"));
    return sources.get(file)!;
  };
  for (const seam of seams) {
    it(`${seam.file} — ${seam.route.source.replace(/\\/g, "")}`, () => {
      expect(src(seam.file)).toMatch(seam.route);
    });
  }
});
