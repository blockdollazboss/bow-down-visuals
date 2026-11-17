/**
 * discord-roles.test.ts — Stack 20 item 2 route pins.
 *
 * The REAL discord-roles router over an ephemeral server against a
 * cond-aware fake db (house style), with the role bot swapped through
 * the __setDiscordRoleBot seam — no real Discord anywhere.
 *
 * Pins:
 *  - link start validates the snowflake, refuses a Discord account
 *    already linked elsewhere (409), and — with NO bot connected —
 *    answers 503 not_connected WITHOUT storing a pending link (a code
 *    that can never arrive is never issued);
 *  - with a bot, start stores only the code's hash and DMs the code;
 *    a refused DM still returns 200 with dm_sent:false (honest);
 *  - confirm rejects a wrong code, accepts the DM'd code, flips the
 *    link to 'linked', and enqueues a sync for the fan's creators;
 *  - unlink flips state to 'unlinked' and enqueues the revokes;
 *  - mappings: the creator reads tiers + current mapping, sets a
 *    role (validated snowflake + guild required), changes it, and
 *    clears it with null; another creator's tier is a 404; setting a
 *    mapping enqueues syncs for that tier's fans;
 *  - ZERO credits: no endpoint here touches the credits rail (the
 *    router imports no credits module — pinned by source check).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import express from "express";
import type { AddressInfo } from "node:net";
import { PgDialect } from "drizzle-orm/pg-core";

const CREATOR = "11111111-1111-4111-8111-111111111111";
const FAN = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const TIER_ID = "44444444-4444-4444-8444-444444444444";
const GUILD = "111111111111111111";
const ROLE = "222222222222222222";
const ROLE2 = "333333333333333333";
const DISCORD_USER = "444444444444444444";

const h = vi.hoisted(() => ({
  state: {
    links: [] as Array<Record<string, any>>,
    mappings: [] as Array<Record<string, any>>,
    queue: [] as Array<Record<string, any>>,
    syncState: [] as Array<Record<string, any>>,
    members: [] as Array<Record<string, any>>,
    tiers: [] as Array<Record<string, any>>,
    botConfig: [] as Array<Record<string, any>>,
    seq: 0,
  },
  dmCalls: [] as Array<{ user: string; content: string }>,
  dmFails: false,
  botPresent: true,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    req.userId = req.headers["x-user-id"] ?? FAN;
    req.userEmail = "fan@example.test";
    req.userCredits = 1000;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const state = h.state;
  const dialect = new PgDialect();
  const NAME_BY_EXPORT: Record<string, Array<Record<string, any>>> = {
    userDiscordLinksTable: state.links,
    discordTierRolesTable: state.mappings,
    discordRoleSyncQueueTable: state.queue,
    discordRoleSyncStateTable: state.syncState,
    fanMembersTable: state.members,
    fanTiersTable: state.tiers,
    discordBotConfigTable: state.botConfig,
  };
  const rowsOf = (table: any): Array<Record<string, any>> => {
    const name = Object.entries(actual).find(([, v]) => v === table)?.[0] ?? "";
    return NAME_BY_EXPORT[name] ?? [];
  };
  function rowsFor(table: any, cond: unknown): Array<Record<string, any>> {
    const rows = rowsOf(table);
    if (!cond) return [...rows];
    const q = dialect.sqlToQuery(cond as never);
    let out = [...rows];
    for (const m of q.sql.matchAll(/"(\w+)" = \$(\d+)/g)) {
      const val = (q.params as unknown[])[Number(m[2]) - 1];
      out = out.filter((r) => String(r[m[1]!]) === String(val));
    }
    for (const m of q.sql.matchAll(/"(\w+)" in \(([^)]+)\)/g)) {
      const idxs = [...m[2]!.matchAll(/\$(\d+)/g)].map((x) => (q.params as unknown[])[Number(x[1]) - 1]);
      out = out.filter((r) => idxs.some((v) => String(v) === String(r[m[1]!])));
    }
    return out;
  }
  function project(row: Record<string, any>, fields?: any): Record<string, any> {
    if (!fields || typeof fields !== "object") return row;
    const keys = Object.keys(fields);
    if (keys.length === 0 || keys.some((k) => typeof fields[k] !== "object" || fields[k] === null || !("name" in fields[k]))) return row;
    const out: Record<string, any> = {};
    for (const k of keys) out[k] = row[fields[k].name];
    return out;
  }
  function chain(table: any, fields?: any): any {
    let cond: unknown;
    const c: any = {
      where: (w: unknown) => { cond = w; return c; },
      orderBy: () => c,
      limit: async (n: number) => rowsFor(table, cond).slice(0, n).map((r) => project(r, fields)),
      then: (res: any, rej: any) => Promise.resolve(rowsFor(table, cond).map((r) => project(r, fields))).then(res, rej),
    };
    return c;
  }
  function thenable(extra: Record<string, unknown> = {}): any {
    return { ...extra, then: (res: any, rej: any) => Promise.resolve([]).then(res, rej) };
  }
  const fakeDb: any = {
    select: (fields?: any) => ({ from: (table: any) => chain(table, fields) }),
    insert: (table: any) => ({
      values: (v: Record<string, any>) => {
        const full = { id: `id-${++state.seq}`, created_at: new Date(), updated_at: new Date(), status: "pending", attempts: 0, ...v };
        rowsOf(table).push(full);
        return thenable({ returning: async () => [full] });
      },
    }),
    update: (table: any) => ({
      set: (patch: Record<string, any>) => ({
        where: (cond: unknown) => {
          const matched = rowsFor(table, cond);
          for (const row of matched) Object.assign(row, patch);
          return thenable({ returning: async () => matched });
        },
      }),
    }),
    delete: (table: any) => ({
      where: (cond: unknown) => {
        const rows = rowsOf(table);
        const matched = rowsFor(table, cond);
        const kept = rows.filter((r) => !matched.includes(r));
        rows.length = 0;
        rows.push(...kept);
        return thenable({ returning: async () => matched });
      },
    }),
  };
  return { ...actual, db: fakeDb };
});

import discordRolesRouter from "../discord-roles";
import { __setDiscordRoleBot, type DiscordRoleBot } from "../../lib/discord-role-bot";
import { hashLinkCode } from "../../lib/discord-role-sync";

function installBot() {
  if (!h.botPresent) {
    __setDiscordRoleBot(null);
    return;
  }
  const bot: DiscordRoleBot = {
    addRole: async () => {},
    removeRole: async () => {},
    sendDirectMessage: async (user, content) => {
      if (h.dmFails) throw new Error("403: Cannot send messages to this user");
      h.dmCalls.push({ user, content });
    },
    fetchGuildMember: async () => null,
  };
  __setDiscordRoleBot(bot);
}

let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", discordRolesRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  __setDiscordRoleBot(undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  for (const key of ["links", "mappings", "queue", "syncState", "members", "tiers", "botConfig"] as const) {
    h.state[key].length = 0;
  }
  h.dmCalls = [];
  h.dmFails = false;
  h.botPresent = true;
  installBot();
  h.state.tiers.push({
    id: TIER_ID, user_id: CREATOR, name: "Gold", price_cents: 500, description: "",
    perks: [], sort_order: 0, trial_enabled: false, pause_enabled: true,
    annual_discount_pct: 0, is_active: "true", created_at: new Date(), updated_at: new Date(),
  });
  h.state.botConfig.push({ id: "cfg-1", user_id: CREATOR, guild_id: GUILD });
});

async function call(method: string, path: string, user: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-user-id": user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

describe("link flow", () => {
  it("start rejects a non-snowflake Discord id", async () => {
    const r = await call("POST", "/discord-roles/link/start", FAN, { discord_user_id: "fan#1234" });
    expect(r.status).toBe(400);
    expect(h.state.links).toHaveLength(0);
  });

  it("start with NO bot connected → 503 not_connected and NO pending link is stored", async () => {
    h.botPresent = false;
    installBot();
    const r = await call("POST", "/discord-roles/link/start", FAN, { discord_user_id: DISCORD_USER });
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("not_connected");
    expect(h.state.links).toHaveLength(0);
    expect(h.dmCalls).toHaveLength(0);
  });

  it("start DMs a code and stores only its hash as pending", async () => {
    const r = await call("POST", "/discord-roles/link/start", FAN, { discord_user_id: DISCORD_USER });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: "pending", dm_sent: true });
    expect(h.dmCalls).toHaveLength(1);
    const code = h.dmCalls[0]!.content.match(/\*\*([A-Z2-9]{8})\*\*/)?.[1];
    expect(code).toBeTruthy();
    const link = h.state.links[0]!;
    expect(link.link_state).toBe("pending");
    expect(link.link_code_hash).toBe(hashLinkCode(code!));
    expect(JSON.stringify(link)).not.toContain(`**${code}**`);
  });

  it("a refused DM still answers honestly with dm_sent:false and keeps the pending link", async () => {
    h.dmFails = true;
    const r = await call("POST", "/discord-roles/link/start", FAN, { discord_user_id: DISCORD_USER });
    expect(r.status).toBe(200);
    expect(r.body.dm_sent).toBe(false);
    expect(h.state.links[0]?.link_state).toBe("pending");
  });

  it("start refuses a Discord account already linked to someone else", async () => {
    h.state.links.push({
      id: "l-x", user_id: OTHER, discord_user_id: DISCORD_USER, link_state: "linked",
      link_code_hash: null, link_code_expires_at: null, linked_at: new Date(),
    });
    const r = await call("POST", "/discord-roles/link/start", FAN, { discord_user_id: DISCORD_USER });
    expect(r.status).toBe(409);
  });

  it("confirm: wrong code 400, right code links and enqueues sync for the fan's creators", async () => {
    h.state.members.push({
      id: "m-1", user_id: CREATOR, tier_id: TIER_ID, fan_label: "fan", fan_user_id: FAN,
      status: "active", price_cents: 500, billing_period: "monthly",
      current_period_start: new Date(), current_period_end: new Date(Date.now() + 86400_000),
      trial_ends_at: null, paused_at: null, paused_until: null,
    });
    await call("POST", "/discord-roles/link/start", FAN, { discord_user_id: DISCORD_USER });
    const code = h.dmCalls[0]!.content.match(/\*\*([A-Z2-9]{8})\*\*/)?.[1]!;
    const wrong = await call("POST", "/discord-roles/link/confirm", FAN, { code: "ZZZZZZZZ" });
    expect(wrong.status).toBe(400);
    expect(h.state.links[0]?.link_state).toBe("pending");
    const ok = await call("POST", "/discord-roles/link/confirm", FAN, { code });
    expect(ok.status).toBe(200);
    expect(ok.body.link.state).toBe("linked");
    expect(h.state.links[0]).toMatchObject({ link_state: "linked", link_code_hash: null });
    expect(h.state.queue).toHaveLength(1);
    expect(h.state.queue[0]).toMatchObject({ fan_user_id: FAN, creator_user_id: CREATOR, reason: "discord_linked", status: "pending" });
  });

  it("unlink flips to unlinked and enqueues a revoke for creators with applied roles", async () => {
    h.state.links.push({
      id: "l-1", user_id: FAN, discord_user_id: DISCORD_USER, link_state: "linked",
      link_code_hash: null, link_code_expires_at: null, linked_at: new Date(),
    });
    h.state.syncState.push({ id: "s-1", fan_user_id: FAN, creator_user_id: CREATOR, guild_id: GUILD, applied_role_ids: [ROLE], last_status: "synced" });
    const r = await call("DELETE", "/discord-roles/link", FAN);
    expect(r.status).toBe(200);
    expect(h.state.links[0]?.link_state).toBe("unlinked");
    expect(h.state.queue.some((q) => q.reason === "discord_unlinked" && q.creator_user_id === CREATOR)).toBe(true);
  });

  it("GET link reports the honest none state before any link", async () => {
    const r = await call("GET", "/discord-roles/link", FAN);
    expect(r.status).toBe(200);
    expect(r.body.link).toMatchObject({ state: "none", bot_connected: true });
  });
});

describe("tier → role mappings", () => {
  it("GET lists the creator's tiers with null roles before any mapping", async () => {
    const r = await call("GET", "/discord-roles/mappings", CREATOR);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ guild_id: GUILD, bot_connected: true });
    expect(r.body.tiers).toEqual([{ tier_id: TIER_ID, tier_name: "Gold", discord_role_id: null, guild_id: null }]);
  });

  it("PUT sets, changes, and clears a mapping; setting enqueues the tier's fans", async () => {
    h.state.members.push({
      id: "m-1", user_id: CREATOR, tier_id: TIER_ID, fan_label: "fan", fan_user_id: FAN,
      status: "active", price_cents: 500, billing_period: "monthly",
      current_period_start: new Date(), current_period_end: new Date(Date.now() + 86400_000),
      trial_ends_at: null, paused_at: null, paused_until: null,
    });
    const set = await call("PUT", `/discord-roles/mappings/${TIER_ID}`, CREATOR, { discord_role_id: ROLE });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ discord_role_id: ROLE, guild_id: GUILD });
    expect(h.state.queue.some((q) => q.reason === "mapping_changed" && q.fan_user_id === FAN)).toBe(true);

    const change = await call("PUT", `/discord-roles/mappings/${TIER_ID}`, CREATOR, { discord_role_id: ROLE2 });
    expect(change.status).toBe(200);
    expect(h.state.mappings).toHaveLength(1);
    expect(h.state.mappings[0]).toMatchObject({ discord_role_id: ROLE2 });

    const clear = await call("PUT", `/discord-roles/mappings/${TIER_ID}`, CREATOR, { discord_role_id: null });
    expect(clear.status).toBe(200);
    expect(h.state.mappings).toHaveLength(0);
  });

  it("PUT rejects a bogus role id and another creator's tier", async () => {
    const bad = await call("PUT", `/discord-roles/mappings/${TIER_ID}`, CREATOR, { discord_role_id: "gold-role" });
    expect(bad.status).toBe(400);
    const notMine = await call("PUT", `/discord-roles/mappings/${TIER_ID}`, OTHER, { discord_role_id: ROLE });
    expect(notMine.status).toBe(404);
    expect(h.state.mappings).toHaveLength(0);
  });
});

describe("zero credits", () => {
  it("the router never imports the credits rail", () => {
    const src = readFileSync(new URL("../discord-roles.ts", import.meta.url), "utf8");
    expect(src).not.toContain("chargeCredits");
    expect(src).not.toContain("lib/credits");
    const syncSrc = readFileSync(new URL("../../lib/discord-role-sync.ts", import.meta.url), "utf8");
    expect(syncSrc).not.toContain("chargeCredits");
  });
});
