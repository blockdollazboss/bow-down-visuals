/**
 * Stack20 item 13 — resolvePlaylistItems' two non-row settles get the
 * s50-hardening treatment the creator-profile row reads already had.
 *
 * The sound map (soundMapFor) and the Paid Series entitlement set
 * (purchasedSeriesIds) used to settle through bare `.catch(() => …)`:
 * a real outage was indistinguishable from an empty result, and nothing
 * was logged. Now both go through safePlaylistSettle:
 *   - missing-schema error → warn log (held migration, expected), and
 *     the read still degrades to its empty default;
 *   - any other failure → ERROR log carrying the source name, and the
 *     read still degrades — entitlements fail CLOSED to locked, so a
 *     buyer whose entitlement read broke is locked out, never leaked in.
 *
 * Fake-db style mirrors paid-series-access.test.ts: rows matched off
 * the rendered WHERE params, with fail switches per source keyed off
 * the exact query shape (the sound lookup is the tracks-table read
 * whose params carry the sound track id; entitlements are the
 * digital_sales buyer read).
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { PgDialect } from "drizzle-orm/pg-core";

const OWNER_USER = "20000000-0000-4000-8000-000000000001";
const BUYER_USER = "20000000-0000-4000-8000-000000000002";
const OWNER_PROFILE = "11111111-1111-4111-8111-111111111111";
const BUYER_PROFILE = "12121212-1212-4121-8121-121212121212";
const V_PREVIEW = "21212121-2121-4121-8121-212121212121";
const V_SECOND = "22222222-2222-4222-8222-222222222222";
const T_THIRD = "23232323-2323-4232-8232-232323232323";
const SOUND_TRACK = "24242424-2424-4242-8242-242424242424";
const SERIES_ID = "31313131-3131-4131-8131-313131313131";

type FailMode = "generic" | "missing-schema";
const h = vi.hoisted(() => ({
  state: {
    fail: new Map<string, FailMode>(),
  },
  logs: {
    warn: [] as Array<{ obj: any; msg: string }>,
    error: [] as Array<{ obj: any; msg: string }>,
  },
}));

const dialect = new PgDialect();
function render(cond: unknown): { sql: string; params: unknown[] } {
  const q = dialect.sqlToQuery(cond as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

function failError(source: string, mode: FailMode): Error {
  if (mode === "missing-schema") {
    return Object.assign(new Error(`relation "${source}" does not exist`), { code: "42P01" });
  }
  return new Error(`${source} source down`);
}

vi.mock("../../lib/logger", () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: (obj: any, msg: string) => { h.logs.warn.push({ obj, msg }); },
    error: (obj: any, msg: string) => { h.logs.error.push({ obj, msg }); },
  },
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const user = req.headers["x-test-user"];
    if (typeof user !== "string" || !user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = user;
    next();
  },
}));

vi.mock("../../lib/optional-auth", () => ({
  resolveOptionalSession: async (req: any) => {
    const user = req.headers["x-test-user"];
    if (typeof user === "string" && user) req.userId = user;
  },
}));

vi.mock("../referrals", () => ({
  getRecruiterBadgeForUser: async () => null,
}));

vi.mock("../generate/milestones", () => ({
  computeAchievements: () => [],
}));

vi.mock("../generate/storefronts", () => ({
  STOREFRONT_PLATFORM_FEE_BPS: 500,
}));

vi.mock("../../lib/email", () => ({
  sendEmail: async () => undefined,
  emailShell: (x: string) => x,
  emailButton: (href: string, label: string) => `<a href="${href}">${label}</a>`,
  emailDetailBox: (html: string) => html,
  escapeHtml: (s: string) => s,
  isEmailConfigured: () => false,
  money: (cents: number) => `$${(cents / 100).toFixed(2)}`,
  baseUrlForEmail: () => "https://example.com",
}));

vi.mock("../../lib/mirrorMedia", () => ({
  mirrorExternalMediaUrl: async (v: unknown) => v,
  isExternalHttpUrl: (v: unknown) =>
    typeof v === "string" && /^https?:\/\//i.test(v),
  isPermanentMediaValue: (v: unknown) =>
    typeof v === "string" &&
    (v.startsWith("r2://") || v.startsWith("supabase://")),
}));

vi.mock("../../lib/job-notifications", () => ({
  createJobNotification: async () => undefined,
}));

vi.mock("../../lib/ai-clients", () => ({
  getOpenAI: () => ({
    chat: { completions: { create: async () => ({ choices: [{ message: { content: "{}" } }] }) } },
  }),
  getTextModel: () => "gpt-test",
  LOW_REASONING_PARAMS: { reasoning_effort: "low" },
}));

function profileRow(over: Record<string, any> = {}): Record<string, any> {
  return {
    id: OWNER_PROFILE, userId: OWNER_USER, slug: "queen-creator",
    displayName: "Queen Creator", avatarUrl: null, vertical: "film",
    isPublic: true, pinnedKind: null, pinnedItemId: null, followerCount: 10,
    ...over,
  };
}

const PROFILES = [
  profileRow(),
  profileRow({ id: BUYER_PROFILE, userId: BUYER_USER, slug: "fan-one", displayName: "Fan One", vertical: "music" }),
];

function videoRow(over: Record<string, any> = {}): Record<string, any> {
  return {
    id: V_PREVIEW, profileId: OWNER_PROFILE, title: "Ep 1 — Cold Open",
    videoUrl: "https://cdn.example.com/ep1.mp4",
    thumbnailUrl: "https://cdn.example.com/ep1.jpg",
    description: "The premiere.", genre: "drama", tags: [],
    durationSec: 600, downloadPriceCents: 0, viewCount: 5, likeCount: 1,
    repostCount: 0, commentCount: 0, isPublished: true, isShort: false,
    season: 1, episode: 1, soundTrackId: null,
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    ...over,
  };
}

const VIDEOS = [
  videoRow(),
  videoRow({
    id: V_SECOND, title: "Ep 2 — The Turn",
    videoUrl: "https://cdn.example.com/ep2.mp4",
    thumbnailUrl: "https://cdn.example.com/ep2.jpg",
    episode: 2, viewCount: 2, soundTrackId: SOUND_TRACK,
  }),
];

function trackRow(over: Record<string, any> = {}): Record<string, any> {
  return {
    id: T_THIRD, profileId: OWNER_PROFILE, title: "Ep 3 — Audio Confessional",
    audioUrl: "https://cdn.example.com/ep3.mp3",
    artworkUrl: "https://cdn.example.com/ep3.jpg",
    genre: "drama", tags: [], durationSec: 900, downloadPriceCents: 0,
    playCount: 1, likeCount: 0, repostCount: 0, commentCount: 0,
    isPublished: true, createdAt: new Date("2026-10-01T00:00:00.000Z"),
    ...over,
  };
}

const TRACKS = [
  trackRow(),
  trackRow({ id: SOUND_TRACK, title: "Theme Song", audioUrl: "https://cdn.example.com/theme.mp3" }),
];

const SERIES = {
  id: SERIES_ID, ownerProfileId: OWNER_PROFILE, title: "Crown City",
  description: "A season about power.", coverUrl: null, isPublic: true,
  kind: "series", priceCents: 1999,
  previewItem: { kind: "video", id: V_PREVIEW },
  items: [
    { kind: "video", id: V_PREVIEW },
    { kind: "video", id: V_SECOND },
    { kind: "track", id: T_THIRD },
  ],
  followerCount: 3,
  createdAt: new Date("2026-10-01T00:00:00.000Z"),
};

const SALES = [{
  id: "41414141-4141-4141-8141-414141414141",
  buyerUserId: BUYER_USER, profileId: OWNER_PROFILE, itemKind: "series",
  itemId: SERIES_ID, stripeSessionId: "cs_test_series_1",
  amountCents: 1999, platformFeeCents: 100, creatorAmountCents: 1899,
  status: "completed", refundedAt: null,
  createdAt: new Date("2026-10-19T00:00:00.000Z"),
}];

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const {
    creatorProfilesTable, playlistsTable, profileTracksTable,
    profileVideosTable, digitalSalesTable,
  } = actual;

  function rowsFor(table: unknown, cond: unknown): Array<Record<string, any>> {
    const { sql, params } = render(cond);
    const fail = h.state.fail;
    if (table === creatorProfilesTable) {
      if (sql.includes('"user_id"')) return PROFILES.filter((p) => params.includes(p.userId));
      return PROFILES.filter((p) => params.includes(p.id));
    }
    if (table === playlistsTable) {
      return [SERIES].filter((p) => p.id === params[0]);
    }
    if (table === profileTracksTable) {
      /* The sound lookup is the tracks read whose params carry ONLY the
         sound track id (the playlist's own track items ride a separate
         read keyed by the episode track id). */
      if (params.includes(SOUND_TRACK) && !params.includes(T_THIRD)) {
        const mode = fail.get("sounds");
        if (mode) throw failError("sounds", mode);
      }
      return TRACKS.filter((r) => params.includes(r.id));
    }
    if (table === profileVideosTable) {
      return VIDEOS.filter((r) => params.includes(r.id));
    }
    if (table === digitalSalesTable) {
      const mode = fail.get("entitlements");
      if (mode) throw failError("entitlements", mode);
      return SALES.filter((s) =>
        s.buyerUserId === params[0] && s.itemKind === "series"
        && s.status === "completed" && params.includes(s.itemId));
    }
    return [];
  }

  function chain(table: unknown, cond: unknown): any {
    const rows = () => rowsFor(table, cond);
    return {
      limit: async (_n: number) => rows(),
      orderBy: (..._args: unknown[]) => ({
        limit: async (_n: number) => rows(),
        then: (res: any, rej: any) => Promise.resolve().then(rows).then(res, rej),
      }),
      then: (res: any, rej: any) => Promise.resolve().then(rows).then(res, rej),
    };
  }

  const fakeDb: any = {
    select: (_fields?: unknown) => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => chain(table, cond),
      }),
    }),
    execute: async () => ({ rows: [] }),
  };

  return { ...actual, db: fakeDb };
});

import router from "../creator-platform";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { error: () => {}, info: () => {}, warn: () => {} };
    next();
  });
  app.use("/api", router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.on("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.state.fail = new Map();
  h.logs.warn = [];
  h.logs.error = [];
});

async function getSeries(user?: string) {
  const r = await realFetch(`${baseUrl}/playlists/${SERIES_ID}`, {
    headers: user ? { "x-test-user": user } : {},
  });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

function itemOf(playlist: any, id: string) {
  return (playlist.resolved_items ?? []).find((r: any) => r.item?.id === id);
}

function logFor(logs: Array<{ obj: any; msg: string }>, source: string) {
  return logs.find((l) => l.obj?.source === source);
}

describe("playlist settles — sounds (stack20 item 13)", () => {
  it("healthy: the linked sound resolves and nothing is logged", async () => {
    const { status, json } = await getSeries();
    expect(status).toBe(200);
    const second = itemOf(json.playlist, V_SECOND);
    expect(second.item.sound?.id).toBe(SOUND_TRACK);
    expect(second.item.sound?.audio_url).toBe("https://cdn.example.com/theme.mp3");
    expect(logFor(h.logs.error, "playlistItems:sounds")).toBeUndefined();
    expect(logFor(h.logs.warn, "playlistItems:sounds")).toBeUndefined();
  });

  it("generic failure: sound degrades to null, the shelf still renders, and an ERROR is logged with the source", async () => {
    h.state.fail.set("sounds", "generic");
    const { status, json } = await getSeries();
    expect(status).toBe(200);
    const second = itemOf(json.playlist, V_SECOND);
    expect(second.item.sound).toBeNull();
    expect(second.item.title).toBe("Ep 2 — The Turn");
    const entry = logFor(h.logs.error, "playlistItems:sounds");
    expect(entry).toBeDefined();
    expect(entry!.msg).toMatch(/playlist sub-read FAILED/);
    expect(logFor(h.logs.warn, "playlistItems:sounds")).toBeUndefined();
  });

  it("missing-schema failure: sound degrades to null with a WARN, not an error", async () => {
    h.state.fail.set("sounds", "missing-schema");
    const { status, json } = await getSeries();
    expect(status).toBe(200);
    expect(itemOf(json.playlist, V_SECOND).item.sound).toBeNull();
    const entry = logFor(h.logs.warn, "playlistItems:sounds");
    expect(entry).toBeDefined();
    expect(entry!.msg).toMatch(/schema not migrated yet/);
    expect(logFor(h.logs.error, "playlistItems:sounds")).toBeUndefined();
  });
});

describe("playlist settles — paid-series entitlements (stack20 item 13)", () => {
  it("healthy: a completed buyer is unlocked and nothing is logged", async () => {
    const { status, json } = await getSeries(BUYER_USER);
    expect(status).toBe(200);
    expect(json.playlist.series_access).toBe("purchased");
    expect(itemOf(json.playlist, V_SECOND).item.video_url).toBe("https://cdn.example.com/ep2.mp4");
    expect(logFor(h.logs.error, "playlistItems:entitlements")).toBeUndefined();
    expect(logFor(h.logs.warn, "playlistItems:entitlements")).toBeUndefined();
  });

  it("generic failure: entitlements fail CLOSED — the buyer reads locked, never leaked — with an ERROR log", async () => {
    h.state.fail.set("entitlements", "generic");
    const { status, json } = await getSeries(BUYER_USER);
    expect(status).toBe(200);
    expect(json.playlist.series_access).toBe("locked");
    expect(itemOf(json.playlist, V_SECOND).locked).toBe(true);
    expect(itemOf(json.playlist, V_SECOND).item.video_url).toBe("");
    expect(itemOf(json.playlist, T_THIRD).item.audio_url).toBe("");
    const entry = logFor(h.logs.error, "playlistItems:entitlements");
    expect(entry).toBeDefined();
    expect(entry!.msg).toMatch(/playlist sub-read FAILED/);
    expect(logFor(h.logs.warn, "playlistItems:entitlements")).toBeUndefined();
  });

  it("missing-schema failure: still locked, logged at WARN, not error", async () => {
    h.state.fail.set("entitlements", "missing-schema");
    const { status, json } = await getSeries(BUYER_USER);
    expect(status).toBe(200);
    expect(json.playlist.series_access).toBe("locked");
    expect(itemOf(json.playlist, V_SECOND).item.video_url).toBe("");
    const entry = logFor(h.logs.warn, "playlistItems:entitlements");
    expect(entry).toBeDefined();
    expect(entry!.msg).toMatch(/schema not migrated yet/);
    expect(logFor(h.logs.error, "playlistItems:entitlements")).toBeUndefined();
  });
});
