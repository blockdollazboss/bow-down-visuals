/**
 * discord-role-sync.test.ts — Stack 20 item 2.
 *
 * Pins, with a MOCKED bot everywhere (no real Discord anywhere):
 *  - desired roles follow fan-tier-gate semantics: active/trialing
 *    hold the mapped role; canceled/expired/paused/past_due and
 *    read-time expiries do not;
 *  - syncPairRoles grants/revokes exactly the diff, records only
 *    what Discord actually confirmed, and reports 'not_connected'
 *    (bot missing / no guild / not linked) or 'failed' (Discord
 *    refusal) instead of ever faking success — a partial failure
 *    keeps the subset that truly landed;
 *  - the REST bot builds the exact Discord calls and turns non-2xx
 *    into DiscordRoleBotError with the status attached;
 *  - the drain recomputes from live membership rows: a tier change
 *    grants, a lapse revokes;
 *  - the reconcile pass heals a MISSED event: a membership that
 *    expired with no enqueue at all still loses its role;
 *  - link codes are stored only as SHA-256 and snowflakes validate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  state: {
    links: [] as Array<Record<string, any>>,
    mappings: [] as Array<Record<string, any>>,
    queue: [] as Array<Record<string, any>>,
    syncState: [] as Array<Record<string, any>>,
    members: [] as Array<Record<string, any>>,
    seq: 0,
  },
  botCalls: [] as Array<{ op: string; guild: string; user: string; role: string }>,
  botFailRole: null as string | null,
  dmCalls: [] as Array<{ user: string; content: string }>,
}));

vi.mock("../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const state = h.state;
  const dialect = new PgDialect();
  const tables: Record<string, Array<Record<string, any>>> = {
    user_discord_links: state.links,
    discord_tier_roles: state.mappings,
    discord_role_sync_queue: state.queue,
    discord_role_sync_state: state.syncState,
    fan_members: state.members,
  };
  const tableName = (t: any): string =>
    Object.entries(actual).find(([, v]) => v === t)?.[0] ?? "";
  const NAME_BY_TABLE: Record<string, string> = {
    userDiscordLinksTable: "user_discord_links",
    discordTierRolesTable: "discord_tier_roles",
    discordRoleSyncQueueTable: "discord_role_sync_queue",
    discordRoleSyncStateTable: "discord_role_sync_state",
    fanMembersTable: "fan_members",
  };
  function rowsFor(table: any, cond: unknown): Array<Record<string, any>> {
    const rows = tables[NAME_BY_TABLE[tableName(table)] ?? ""] ?? [];
    if (!cond) return [...rows];
    const q = dialect.sqlToQuery(cond as never);
    const sql = q.sql;
    const params = q.params as unknown[];
    let out = [...rows];
    for (const m of sql.matchAll(/"(\w+)" = \$(\d+)/g)) {
      const col = m[1]!;
      const val = params[Number(m[2]) - 1];
      out = out.filter((r) => String(r[col]) === String(val));
    }
    for (const m of sql.matchAll(/"(\w+)" in \(([^)]+)\)/g)) {
      const col = m[1]!;
      const idxs = [...m[2]!.matchAll(/\$(\d+)/g)].map((x) => params[Number(x[1]) - 1]);
      out = out.filter((r) => idxs.some((v) => String(v) === String(r[col])));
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
        const rows = tables[NAME_BY_TABLE[tableName(table)] ?? ""];
        const full = {
          id: `id-${++state.seq}`,
          created_at: new Date(),
          updated_at: new Date(),
          applied_role_ids: [],
          attempts: 0,
          status: "pending",
          ...v,
        };
        rows?.push(full);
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
        const rows = tables[NAME_BY_TABLE[tableName(table)] ?? ""] ?? [];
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

import {
  generateLinkCode,
  hashLinkCode,
  isDiscordSnowflake,
  desiredRoleIdsFor,
  diffRoles,
  syncPairRoles,
  drainDiscordRoleSyncQueue,
  runDiscordRoleReconcile,
  __resetDiscordRoleReconcileClock,
  enqueueDiscordRoleSync,
} from "../discord-role-sync";
import {
  createDiscordRoleBot,
  DiscordRoleBotError,
  __setDiscordRoleBot,
  type DiscordRoleBot,
} from "../discord-role-bot";

const GUILD = "111111111111111111";
const ROLE_A = "222222222222222222";
const ROLE_B = "333333333333333333";
const DISCORD_USER = "444444444444444444";
const CREATOR = "creator-1";
const FAN = "fan-1";
const TIER_A = "tier-a";
const TIER_B = "tier-b";

function fakeBot(): DiscordRoleBot {
  return {
    addRole: async (guild, user, role) => {
      if (h.botFailRole === role) throw new DiscordRoleBotError(403, "Missing Permissions");
      h.botCalls.push({ op: "add", guild, user, role });
    },
    removeRole: async (guild, user, role) => {
      if (h.botFailRole === role) throw new DiscordRoleBotError(403, "Missing Permissions");
      h.botCalls.push({ op: "remove", guild, user, role });
    },
    sendDirectMessage: async (user, content) => { h.dmCalls.push({ user, content }); },
    fetchGuildMember: async () => ({ discordUserId: DISCORD_USER, username: "fan" }),
  };
}

function member(over: Record<string, any> = {}): any {
  return {
    tier_id: TIER_A,
    status: "active",
    fan_user_id: FAN,
    trial_ends_at: null,
    current_period_end: new Date(Date.now() + 30 * 86400_000),
    paused_at: null,
    paused_until: null,
    ...over,
  };
}

beforeEach(() => {
  /* In-place clears: the fake DB's table map holds references to
     these exact arrays, so reassigning them would orphan the fake. */
  h.state.links.length = 0;
  h.state.mappings.length = 0;
  h.state.queue.length = 0;
  h.state.syncState.length = 0;
  h.state.members.length = 0;
  h.botCalls = [];
  h.botFailRole = null;
  h.dmCalls = [];
  __setDiscordRoleBot(undefined as never);
  __resetDiscordRoleReconcileClock();
});

describe("link codes + snowflakes", () => {
  it("codes hash deterministically and never equal the plaintext", () => {
    const code = generateLinkCode();
    expect(code).toHaveLength(8);
    expect(hashLinkCode(code)).toBe(hashLinkCode(code.toLowerCase()));
    expect(hashLinkCode(code)).not.toContain(code);
  });
  it("snowflakes are 17–20 digits only", () => {
    expect(isDiscordSnowflake(DISCORD_USER)).toBe(true);
    expect(isDiscordSnowflake("123")).toBe(false);
    expect(isDiscordSnowflake("not-a-number-123456")).toBe(false);
  });
});

describe("desired roles (fan-tier-gate semantics)", () => {
  const mappings = [
    { tier_id: TIER_A, guild_id: GUILD, discord_role_id: ROLE_A },
    { tier_id: TIER_B, guild_id: GUILD, discord_role_id: ROLE_B },
  ];
  it("active and trialing members hold their tier roles", () => {
    expect(desiredRoleIdsFor([member()], mappings)).toEqual([ROLE_A]);
    expect(desiredRoleIdsFor([member({ status: "trialing", trial_ends_at: new Date(Date.now() + 86400_000) })], mappings)).toEqual([ROLE_A]);
    expect(desiredRoleIdsFor([member(), member({ tier_id: TIER_B })], mappings).sort()).toEqual([ROLE_A, ROLE_B].sort());
  });
  it("canceled, expired, paused, past_due and read-time-expired members hold nothing", () => {
    for (const status of ["canceled", "expired", "paused", "past_due", "refunded"]) {
      expect(desiredRoleIdsFor([member({ status })], mappings)).toEqual([]);
    }
    expect(desiredRoleIdsFor([member({ current_period_end: new Date(Date.now() - 1000) })], mappings)).toEqual([]);
    expect(desiredRoleIdsFor([member({ status: "trialing", trial_ends_at: new Date(Date.now() - 1000) })], mappings)).toEqual([]);
  });
  it("diff computes grant and revoke exactly", () => {
    expect(diffRoles([ROLE_A, ROLE_B], [ROLE_A])).toEqual({ grant: [ROLE_B], revoke: [] });
    expect(diffRoles([], [ROLE_A])).toEqual({ grant: [], revoke: [ROLE_A] });
    expect(diffRoles([ROLE_A], [ROLE_A])).toEqual({ grant: [], revoke: [] });
  });
});

describe("syncPairRoles honesty", () => {
  it("grants and revokes exactly the diff and reports synced", async () => {
    const res = await syncPairRoles({
      bot: fakeBot(), guildId: GUILD, discordUserId: DISCORD_USER,
      desiredRoleIds: [ROLE_B], appliedRoleIds: [ROLE_A],
    });
    expect(res.status).toBe("synced");
    expect(res.appliedRoleIds).toEqual([ROLE_B]);
    expect(h.botCalls).toEqual([
      { op: "remove", guild: GUILD, user: DISCORD_USER, role: ROLE_A },
      { op: "add", guild: GUILD, user: DISCORD_USER, role: ROLE_B },
    ]);
  });
  it("no bot → not_connected, nothing applied, no calls", async () => {
    const res = await syncPairRoles({
      bot: null, guildId: GUILD, discordUserId: DISCORD_USER,
      desiredRoleIds: [ROLE_A], appliedRoleIds: [],
    });
    expect(res.status).toBe("not_connected");
    expect(res.error).toBe("bot_not_connected");
    expect(res.appliedRoleIds).toEqual([]);
    expect(h.botCalls).toEqual([]);
  });
  it("a Discord 403 → failed, and the role is NOT recorded as applied", async () => {
    h.botFailRole = ROLE_A;
    const res = await syncPairRoles({
      bot: fakeBot(), guildId: GUILD, discordUserId: DISCORD_USER,
      desiredRoleIds: [ROLE_A], appliedRoleIds: [],
    });
    expect(res.status).toBe("failed");
    /* W7-D02: the stored/returned error is the house code — the raw
       Discord status/message stays in the logger only. */
    expect(res.error).toBe("discord_sync_failed");
    expect(res.appliedRoleIds).toEqual([]);
  });
  it("a partial failure keeps only the subset that actually landed", async () => {
    h.botFailRole = ROLE_B;
    const res = await syncPairRoles({
      bot: fakeBot(), guildId: GUILD, discordUserId: DISCORD_USER,
      desiredRoleIds: [ROLE_A, ROLE_B], appliedRoleIds: [],
    });
    expect(res.status).toBe("failed");
    expect(res.appliedRoleIds).toEqual([ROLE_A]);
    expect(res.granted).toEqual([ROLE_A]);
  });
  it("no diff needed → synced without touching Discord, even with no bot", async () => {
    const res = await syncPairRoles({
      bot: null, guildId: null, discordUserId: null,
      desiredRoleIds: [], appliedRoleIds: [],
    });
    expect(res.status).toBe("synced");
  });
});

describe("REST role bot", () => {
  function restBot(statusByPath: (path: string) => number) {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? "GET" });
      const status = statusByPath(String(url));
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => (status >= 300 ? "Missing Permissions" : ""),
        json: async () => ({ id: "dm-channel-1", user: { id: DISCORD_USER, username: "fan" } }),
      } as Response;
    }) as typeof fetch;
    return { bot: createDiscordRoleBot({ token: "test-token", fetchImpl }), calls };
  }
  it("addRole/removeRole hit the exact Discord role endpoints", async () => {
    const { bot, calls } = restBot(() => 204);
    await bot.addRole(GUILD, DISCORD_USER, ROLE_A);
    await bot.removeRole(GUILD, DISCORD_USER, ROLE_A);
    expect(calls[0]).toEqual({ url: `https://discord.com/api/v10/guilds/${GUILD}/members/${DISCORD_USER}/roles/${ROLE_A}`, method: "PUT" });
    expect(calls[1]!.method).toBe("DELETE");
  });
  it("a 403 surfaces as DiscordRoleBotError with the status — never swallowed", async () => {
    const { bot } = restBot(() => 403);
    await expect(bot.addRole(GUILD, DISCORD_USER, ROLE_A)).rejects.toMatchObject({ name: "DiscordRoleBotError", status: 403 });
  });
  it("fetchGuildMember maps 404 to null (member left the server)", async () => {
    const { bot } = restBot((url) => (url.includes("/members/") ? 404 : 200));
    await expect(bot.fetchGuildMember(GUILD, DISCORD_USER)).resolves.toBeNull();
  });
  it("sendDirectMessage opens a DM channel then posts", async () => {
    const { bot, calls } = restBot(() => 200);
    await bot.sendDirectMessage(DISCORD_USER, "code");
    expect(calls.map((c) => c.method)).toEqual(["POST", "POST"]);
    expect(calls[1]!.url).toContain("/channels/dm-channel-1/messages");
  });
});

describe("drain + reconcile over the fake DB", () => {
  function seedLinkedPair(status = "active") {
    h.state.links.push({
      id: "link-1", user_id: FAN, discord_user_id: DISCORD_USER, discord_username: "fan",
      link_state: "linked", link_code_hash: null, link_code_expires_at: null,
      linked_at: new Date(), last_sync_at: null, last_sync_status: null, last_sync_error: null,
    });
    h.state.mappings.push({ id: "map-1", creator_user_id: CREATOR, tier_id: TIER_A, guild_id: GUILD, discord_role_id: ROLE_A });
    h.state.members.push({ id: "m-1", user_id: CREATOR, ...member({ status }) });
  }

  it("a tier grant lands through the drain after an enqueue", async () => {
    seedLinkedPair("active");
    await enqueueDiscordRoleSync(FAN, CREATOR, "membership_activated");
    const counts = await drainDiscordRoleSyncQueue(fakeBot());
    expect(counts).toMatchObject({ processed: 1, synced: 1 });
    expect(h.botCalls).toEqual([{ op: "add", guild: GUILD, user: DISCORD_USER, role: ROLE_A }]);
    expect(h.state.syncState[0]).toMatchObject({ last_status: "synced", applied_role_ids: [ROLE_A] });
    expect(h.state.queue[0]).toMatchObject({ status: "done" });
    expect(h.state.links[0]).toMatchObject({ last_sync_status: "synced" });
  });

  it("a lapse revokes on the next drain", async () => {
    seedLinkedPair("active");
    await enqueueDiscordRoleSync(FAN, CREATOR, "membership_activated");
    await drainDiscordRoleSyncQueue(fakeBot());
    h.state.members[0]!.status = "canceled";
    h.botCalls = [];
    await enqueueDiscordRoleSync(FAN, CREATOR, "membership_canceled");
    await drainDiscordRoleSyncQueue(fakeBot());
    expect(h.botCalls).toEqual([{ op: "remove", guild: GUILD, user: DISCORD_USER, role: ROLE_A }]);
    expect(h.state.syncState[0]).toMatchObject({ applied_role_ids: [] });
  });

  it("bot down during the drain → queue marked failed, state says not_connected, nothing faked", async () => {
    seedLinkedPair("active");
    await enqueueDiscordRoleSync(FAN, CREATOR, "membership_activated");
    const counts = await drainDiscordRoleSyncQueue(null);
    expect(counts.notConnected).toBe(1);
    expect(h.state.syncState[0]).toMatchObject({ last_status: "not_connected", applied_role_ids: [] });
    expect(h.state.queue[0]).toMatchObject({ status: "failed", last_error: "bot_not_connected" });
  });

  it("reconcile heals a MISSED event: an expiry with no enqueue still revokes", async () => {
    seedLinkedPair("active");
    await enqueueDiscordRoleSync(FAN, CREATOR, "membership_activated");
    await drainDiscordRoleSyncQueue(fakeBot());
    expect(h.state.syncState[0]).toMatchObject({ applied_role_ids: [ROLE_A] });
    /* The membership silently expires (read-time expiry — no write,
       no enqueue). Reconcile must still converge Discord. */
    h.state.members[0]!.current_period_end = new Date(Date.now() - 60_000);
    h.botCalls = [];
    __setDiscordRoleBot(fakeBot());
    await runDiscordRoleReconcile(Date.now() + 901_000);
    expect(h.botCalls).toEqual([{ op: "remove", guild: GUILD, user: DISCORD_USER, role: ROLE_A }]);
    expect(h.state.syncState[0]).toMatchObject({ applied_role_ids: [], last_status: "synced" });
  });
});
