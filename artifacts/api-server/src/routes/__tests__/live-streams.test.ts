/**
 * Route tests for Go Live broadcasts (routes/live-streams):
 *   POST /api/live-streams            (auth) create — WHIP session
 *   POST /api/live-streams/:id/end    (auth, owner) end (idempotent)
 *   POST /api/live-streams/:id/vod    (auth, owner) register the VOD
 *   GET  /api/live-streams/status     (auth) configured? + my live stream
 *   GET  /api/live-streams/live       (public) the Live-now list
 *   GET  /api/live-streams/:id        (public) watch DTO
 *   GET  /api/live-streams/profile/:slug (public) profile LIVE lookup
 *   POST /api/live-streams/:id/heartbeat (public) viewer presence
 *
 * Style mirrors creator-follow-unfollow.test.ts: the real router mounted
 * over a fake db (real table objects via importOriginal; WHERE params read
 * back through PgDialect rendering) whose lookups answer exactly the way
 * Postgres would for the condition shapes this router issues. The
 * Cloudflare client is module-mocked — no real provider calls — and its
 * configured flag is test-controlled, which is what lets the
 * STREAM_NOT_CONFIGURED path (the state the site ships in until the owner
 * sets the env vars) be driven the way the real studio drives it.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";

const AUTH_USER = "00000000-0000-4000-8000-0000000000aa";
const OTHER_USER = "00000000-0000-4000-8000-0000000000bb";
const PROFILE_ID = "11111111-1111-4111-8111-111111111111";
const PROFILE_SLUG = "live-creator";
const WHIP = "https://customer-f33z.cloudflarestream.com/cf-input-1/webRTC/publish";
const WHEP = "https://customer-f33z.cloudflarestream.com/cf-input-1/webRTC/play";
const HLS = "https://customer-f33z.cloudflarestream.com/cf-input-1/manifest/video.m3u8";

/* This suite's subject is the Cloudflare transport. The server default
   is now the own-server transport (LIVE_TRANSPORT unset = "own"), so pin
   the selection here, before the router module reads it per-request. */
vi.hoisted(() => {
  process.env.LIVE_TRANSPORT = "cloudflare";
});

const h = vi.hoisted(() => ({
  state: {
    configured: true,
    profiles: [] as Array<Record<string, unknown>>,
    streams: new Map<string, Record<string, unknown>>(),
    shopStreams: [] as Array<Record<string, unknown>>,
    shopProducts: [] as Array<Record<string, unknown>>,
    clips: [] as Array<Record<string, unknown>>,
    deletedInputs: [] as string[],
    createdInputs: [] as string[],
    seq: 0,
  },
}));

const dialect = new PgDialect();
function render(cond: unknown): { sql: string; params: unknown[] } {
  const q = dialect.sqlToQuery(cond as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

/** Column → param pairs in the order the conditions were built. */
function eqPairs(sql: string, params: unknown[]): Array<[string, unknown]> {
  const found: Array<{ col: string; idx: number }> = [];
  for (const col of ["user_id", "profile_id", "status", "slug", "id"]) {
    let from = 0;
    for (;;) {
      const idx = sql.indexOf(`"${col}"`, from);
      if (idx === -1) break;
      found.push({ col, idx });
      from = idx + 1;
    }
  }
  found.sort((a, b) => a.idx - b.idx);
  // inArray renders one column with N params — handled by callers via sql.
  return found.map((f, i) => [f.col, params[i]] as [string, unknown]);
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = AUTH_USER;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/cloudflare-stream", () => {
  class StreamNotConfiguredError extends Error {
    code = "STREAM_NOT_CONFIGURED";
  }
  class StreamProviderError extends Error {
    status = 502;
  }
  return {
    StreamNotConfiguredError,
    StreamProviderError,
    isStreamConfigured: () => h.state.configured,
    createLiveInput: async (name: string) => {
      h.state.createdInputs.push(name);
      return {
        providerInputId: "cf-input-1",
        playbackId: "cf-input-1",
        whipUrl: WHIP,
        whepUrl: WHEP,
      };
    },
    deleteLiveInput: async (id: string) => {
      h.state.deletedInputs.push(id);
    },
    playbackUrlsFromWhip: (whipUrl: string | null | undefined) => {
      if (!whipUrl || !/\/webRTC\/publish\/?$/.test(whipUrl)) return { whep_url: null, hls_url: null };
      const base = whipUrl.replace(/\/webRTC\/publish\/?$/, "");
      return { whep_url: `${base}/webRTC/play`, hls_url: `${base}/manifest/video.m3u8` };
    },
  };
});

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const state = h.state;
  const { liveStreamsTable, creatorProfilesTable, generatedClipsTable, liveShopStreamsTable, liveShopProductsTable } =
    actual;

  function matchStream(cond: unknown): Array<Record<string, unknown>> {
    const { sql, params } = render(cond);
    let rows = [...state.streams.values()];
    if (sql.includes(" in (")) {
      const ids = params.map(String);
      return rows.filter((r) => ids.includes(String(r["id"])));
    }
    for (const [col, val] of eqPairs(sql, params)) {
      rows = rows.filter((r) => String(r[col] ?? "") === String(val ?? ""));
    }
    return rows;
  }

  function rowsFor(table: unknown, cond: unknown): Array<Record<string, unknown>> {
    const { sql, params } = render(cond);
    if (table === creatorProfilesTable) {
      if (sql.includes(" in (")) {
        const ids = params.map(String);
        return state.profiles.filter((p) => ids.includes(String(p["id"])));
      }
      const pairs = eqPairs(sql, params);
      let rows = [...state.profiles];
      for (const [col, val] of pairs) {
        const key = col === "user_id" ? "userId" : col;
        rows = rows.filter((p) => String(p[key] ?? "") === String(val ?? ""));
      }
      return rows;
    }
    if (table === liveStreamsTable) return matchStream(cond);
    if (table === liveShopStreamsTable || table === liveShopProductsTable) {
      /* Shop rows carry DB column names, like the stream rows. */
      const pairs = eqPairs(sql, params);
      let rows = [...(table === liveShopStreamsTable ? state.shopStreams : state.shopProducts)];
      for (const [col, val] of pairs) {
        rows = rows.filter((r) => String(r[col] ?? "") === String(val ?? ""));
      }
      return rows;
    }
    return [];
  }

  function chain(table: unknown, cond: unknown): any {
    const self: any = {
      limit: (_n: number) => self,
      offset: (_n: number) => self,
      orderBy: (..._args: unknown[]) => self,
      then: (res: any, rej: any) => Promise.resolve(rowsFor(table, cond)).then(res, rej),
    };
    return self;
  }

  function applyUpdate(table: unknown, patch: Record<string, unknown>, cond: unknown) {
    if (table === liveShopStreamsTable) {
      /* The shop-session reconcile writes by id. */
      const { sql, params } = render(cond);
      const pairs = eqPairs(sql, params);
      const targets = state.shopStreams.filter((r) =>
        pairs.every(([col, val]) => String(r[col] ?? "") === String(val ?? "")),
      );
      for (const row of targets) Object.assign(row, patch);
      return targets;
    }
    if (table !== liveStreamsTable) return [];
    const { sql, params } = render(cond);
    let targets: Array<Record<string, unknown>>;
    if (sql.includes('"started_at"') && sql.includes("<")) {
      // The stale sweep: status = 'live' AND started_at < cutoff.
      // (PgDialect serializes the timestamp param to an ISO string.)
      const cutoff = new Date(String(params[params.length - 1]));
      targets = [...state.streams.values()].filter(
        (r) => r["status"] === "live" && new Date(String(r["started_at"])) < cutoff,
      );
    } else {
      targets = matchStream(cond);
    }
    for (const row of targets) Object.assign(row, patch);
    return targets;
  }

  function updateChain(table: unknown, patch: Record<string, unknown>): any {
    return {
      where: (cond: unknown) => {
        const self: any = {
          returning: async () => applyUpdate(table, patch, cond),
          then: (res: any, rej: any) => {
            applyUpdate(table, patch, cond);
            return Promise.resolve([]).then(res, rej);
          },
        };
        return self;
      },
    };
  }

  const fakeDb: any = {
    select: (_fields?: unknown) => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => chain(table, cond),
      }),
    }),
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => ({
        returning: async () => {
          state.seq += 1;
          if (table === liveStreamsTable) {
            const row: Record<string, unknown> = {
              /* Real rows carry uuid ids (the column is a Postgres
                 uuid) — the fake mints the same shape so the
                 router's id-shape guard sees what production sees. */
              id: randomUUID(),
              viewer_count: 0,
              peak_viewers: 0,
              vod_url: null,
              vod_clip_id: null,
              ended_at: null,
              started_at: new Date(),
              created_at: new Date(),
              updated_at: new Date(),
              ...v,
            };
            state.streams.set(String(row["id"]), row);
            return [row];
          }
          if (table === generatedClipsTable) {
            const row: Record<string, unknown> = { id: `clip-${state.seq}`, created_at: new Date(), ...v };
            state.clips.push(row);
            return [row];
          }
          return [{ ...v }];
        },
      }),
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => updateChain(table, patch),
    }),
    execute: async () => [],
  };

  return { ...actual, db: fakeDb };
});

import router, { __resetViewerTracker, touchViewer, countViewers, toStreamDto } from "../live-streams";

const realFetch = globalThis.fetch;
let server: any;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.on("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  const s = h.state;
  s.configured = true;
  s.profiles = [
    {
      id: PROFILE_ID,
      userId: AUTH_USER,
      slug: PROFILE_SLUG,
      displayName: "Live Creator",
      avatarUrl: "https://example.com/avatar.png",
      isPublic: true,
    },
  ];
  s.streams = new Map();
  s.shopStreams = [];
  s.shopProducts = [];
  s.clips = [];
  s.deletedInputs = [];
  s.createdInputs = [];
  __resetViewerTracker();
});

async function call(method: string, path: string, body?: unknown) {
  const r = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json: json as any };
}

async function goLive(title = "Friday Night Live") {
  return call("POST", "/live-streams", { title });
}

describe("POST /api/live-streams (create)", () => {
  it("answers an honest 503 STREAM_NOT_CONFIGURED before the provider is enabled", async () => {
    h.state.configured = false;
    const { status, json } = await goLive();
    expect(status).toBe(503);
    expect(json.code).toBe("STREAM_NOT_CONFIGURED");
    expect(h.state.createdInputs).toHaveLength(0);
    expect(h.state.streams.size).toBe(0);
  });

  it("requires a creator profile (the stream lives on it)", async () => {
    h.state.profiles = [];
    const { status, json } = await goLive();
    expect(status).toBe(400);
    expect(json.code).toBe("NO_PROFILE");
    expect(h.state.createdInputs).toHaveLength(0);
  });

  it("rejects an empty title", async () => {
    const { status } = await call("POST", "/live-streams", { title: "   " });
    expect(status).toBe(400);
  });

  it("creates the provider input + session and returns the owner DTO with the WHIP url", async () => {
    const { status, json } = await goLive();
    expect(status).toBe(201);
    expect(h.state.createdInputs).toEqual(["Friday Night Live"]);
    const dto = json.stream;
    expect(dto.status).toBe("live");
    expect(dto.title).toBe("Friday Night Live");
    expect(dto.whip_url).toBe(WHIP);
    expect(dto.playback).toEqual({ whep_url: WHEP, hls_url: HLS });
    expect(dto.creator).toEqual({
      id: PROFILE_ID,
      slug: PROFILE_SLUG,
      display_name: "Live Creator",
      avatar_url: "https://example.com/avatar.png",
    });
    const row = [...h.state.streams.values()][0]!;
    expect(row["provider_input_id"]).toBe("cf-input-1");
    expect(row["profile_id"]).toBe(PROFILE_ID);
    expect(row["user_id"]).toBe(AUTH_USER);
  });

  it("stores the site destination by default (multistream model — v1 is site only)", async () => {
    const { status, json } = await goLive();
    expect(status).toBe(201);
    const siteOnly = [
      {
        platform: "site",
        label: "Your profile",
        status: "active",
        save_recording: true,
        vod_url: null,
        vod_state: null,
      },
    ];
    expect(json.stream.destinations).toEqual(siteOnly);
    const row = [...h.state.streams.values()][0]!;
    expect(row["destinations"]).toEqual(siteOnly);
  });

  it("normalizes requested destinations: site first + active, others pending — never faked live", async () => {
    const { status, json } = await call("POST", "/live-streams", {
      title: "Multi",
      destinations: [
        { platform: "youtube", label: "YouTube", status: "active" },
        { platform: "twitch", label: "Twitch" },
        { platform: "site", label: "Your profile", status: "active" },
        { platform: "youtube", label: "Duplicate entry" },
        { platform: "tiktok", label: "TikTok", status: "off" },
        { platform: "facebook", label: "Facebook", save_recording: false },
      ],
    });
    expect(status).toBe(201);
    const base = { save_recording: true, vod_url: null, vod_state: null };
    expect(json.stream.destinations).toEqual([
      { platform: "site", label: "Your profile", status: "active", ...base },
      { platform: "youtube", label: "YouTube", status: "pending", ...base },
      { platform: "twitch", label: "Twitch", status: "pending", ...base },
      { platform: "tiktok", label: "TikTok", status: "off", ...base },
      { platform: "facebook", label: "Facebook", status: "pending", ...base, save_recording: false },
    ]);
  });

  it("409s with the existing stream when the creator is already live", async () => {
    const first = await goLive();
    expect(first.status).toBe(201);
    const { status, json } = await goLive("Second Stream");
    expect(status).toBe(409);
    expect(json.code).toBe("ALREADY_LIVE");
    expect(json.stream.id).toBe(first.json.stream.id);
    // No second provider input was created for the rejected attempt.
    expect(h.state.createdInputs).toEqual(["Friday Night Live"]);
  });
});

describe("POST /api/live-streams/:id/end", () => {
  it("ends the stream, deletes the provider input, and is idempotent", async () => {
    const { json: created } = await goLive();
    const id = created.stream.id;
    const first = await call("POST", `/live-streams/${id}/end`);
    expect(first.status).toBe(200);
    expect(first.json.stream.status).toBe("ended");
    expect(first.json.stream.ended_at).toBeTruthy();
    expect(first.json.stream.playback).toBeNull();
    expect(h.state.deletedInputs).toEqual(["cf-input-1"]);

    const second = await call("POST", `/live-streams/${id}/end`);
    expect(second.status).toBe(200);
    expect(second.json.stream.status).toBe("ended");
    // No second provider delete for an already-ended stream.
    expect(h.state.deletedInputs).toEqual(["cf-input-1"]);
  });

  it("404s an unknown stream and 403s someone else's", async () => {
    const missing = await call("POST", "/live-streams/nope/end");
    expect(missing.status).toBe(404);

    const { json: created } = await goLive();
    const row = h.state.streams.get(created.stream.id)!;
    row["user_id"] = OTHER_USER;
    const forbidden = await call("POST", `/live-streams/${created.stream.id}/end`);
    expect(forbidden.status).toBe(403);
    expect(h.state.streams.get(created.stream.id)!["status"]).toBe("live");
  });
});

describe("public watch reads", () => {
  it("GET /live lists live streams with creator + playback and NEVER the whip url", async () => {
    await goLive();
    const { status, json } = await call("GET", "/live-streams/live");
    expect(status).toBe(200);
    expect(json.streams).toHaveLength(1);
    const dto = json.streams[0];
    expect(dto.title).toBe("Friday Night Live");
    expect(dto.creator.slug).toBe(PROFILE_SLUG);
    expect(dto.playback).toEqual({ whep_url: WHEP, hls_url: HLS });
    expect("whip_url" in dto).toBe(false);
  });

  it("GET /:id serves the watch DTO without the whip url; unknown ids 404", async () => {
    const { json: created } = await goLive();
    const { status, json } = await call("GET", `/live-streams/${created.stream.id}`);
    expect(status).toBe(200);
    expect(json.stream.status).toBe("live");
    expect("whip_url" in json.stream).toBe(false);

    const missing = await call("GET", "/live-streams/does-not-exist");
    expect(missing.status).toBe(404);
  });

  it("GET /profile/:slug reports the live stream, then null after it ends", async () => {
    const before = await call("GET", `/live-streams/profile/${PROFILE_SLUG}`);
    expect(before.json.stream).toBeNull();

    const { json: created } = await goLive();
    const during = await call("GET", `/live-streams/profile/${PROFILE_SLUG}`);
    expect(during.json.stream?.id).toBe(created.stream.id);

    await call("POST", `/live-streams/${created.stream.id}/end`);
    const after = await call("GET", `/live-streams/profile/${PROFILE_SLUG}`);
    expect(after.json.stream).toBeNull();

    const unknown = await call("GET", "/live-streams/profile/no-such-creator");
    expect(unknown.json.stream).toBeNull();
  });

  it("the stale sweep ends zombie streams (started > 12h ago) in the live list", async () => {
    const { json: created } = await goLive();
    const row = h.state.streams.get(created.stream.id)!;
    row["started_at"] = new Date(Date.now() - 13 * 60 * 60 * 1000);
    const { json } = await call("GET", "/live-streams/live");
    expect(json.streams).toHaveLength(0);
    expect(h.state.streams.get(created.stream.id)!["status"]).toBe("ended");
  });
});

describe("watch addressing — honest not-found for a bad id", () => {
  /* The production mechanism this pins: live_streams.id is a uuid
     column, so binding a slug made Postgres throw 22P02 and the
     handlers' catch answered 500 "Could not load that stream." —
     the watch page showed its "on our end" error for an address
     that simply doesn't exist. getStreamById now checks the id
     shape before querying, so a bad id takes the same 404 branch
     as a well-formed-but-absent one on every endpoint that shares
     it. (This fake never emulated the uuid throw; the pins are on
     the wire contract the fix guarantees.) */
  it("a title slug 404s with the honest message on the watch, shop, and heartbeat endpoints", async () => {
    const watch = await call("GET", "/live-streams/q150-retest-stream-2");
    expect(watch.status).toBe(404);
    expect(watch.json.error).toBe("That stream doesn't exist.");

    const shop = await call("GET", "/live-streams/q150-retest-stream-2/shop");
    expect(shop.status).toBe(404);
    expect(shop.json.error).toBe("That stream doesn't exist.");

    const beat = await call("POST", "/live-streams/q150-retest-stream-2/heartbeat", {
      session_id: "viewer-session-1",
    });
    expect(beat.status).toBe(404);
    expect(beat.json.error).toBe("That stream doesn't exist.");
  });

  it("a garbage id 404s, and a well-formed but absent uuid 404s the same way", async () => {
    const garbage = await call("GET", "/live-streams/bogus-id-123");
    expect(garbage.status).toBe(404);
    expect(garbage.json.error).toBe("That stream doesn't exist.");

    const absent = await call("GET", `/live-streams/${randomUUID()}`);
    expect(absent.status).toBe(404);
    expect(absent.json.error).toBe("That stream doesn't exist.");

    const absentBeat = await call("POST", `/live-streams/${randomUUID()}/heartbeat`, {
      session_id: "viewer-session-1",
    });
    expect(absentBeat.status).toBe(404);
  });

  it("a real id still loads exactly as before", async () => {
    const { json: created } = await goLive();
    const watch = await call("GET", `/live-streams/${created.stream.id}`);
    expect(watch.status).toBe(200);
    expect(watch.json.stream.status).toBe("live");
  });
});

describe("viewer shop read — stale shop sessions reconcile", () => {
  function seedShopSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const row: Record<string, unknown> = {
      id: randomUUID(),
      user_id: AUTH_USER,
      title: "Merch session",
      status: "live",
      pinned_product_id: null,
      started_at: new Date(),
      ended_at: null,
      created_at: new Date(),
      updated_at: new Date(),
      ...overrides,
    };
    h.state.shopStreams.push(row);
    return row;
  }

  it("a fresh live session is presented as live and left untouched", async () => {
    const { json: created } = await goLive();
    const session = seedShopSession();
    const { status, json } = await call("GET", `/live-streams/${created.stream.id}/shop`);
    expect(status).toBe(200);
    expect(json.shop.session.id).toBe(session["id"]);
    expect(json.shop.session.status).toBe("live");
    expect(h.state.shopStreams[0]!["status"]).toBe("live");
    expect(h.state.shopStreams[0]!["ended_at"]).toBeNull();
  });

  it("a session past the 12h cap is ended by the read — and the end is persisted", async () => {
    const { json: created } = await goLive();
    seedShopSession({ started_at: new Date(Date.now() - 13 * 60 * 60 * 1000) });
    const { status, json } = await call("GET", `/live-streams/${created.stream.id}/shop`);
    expect(status).toBe(200);
    expect(json.shop.session.status).toBe("ended");
    expect(h.state.shopStreams[0]!["status"]).toBe("ended");
    expect(h.state.shopStreams[0]!["ended_at"]).toBeInstanceOf(Date);
  });
});

describe("viewer heartbeats", () => {
  it("counts distinct sessions, merges into reads, and 410s after the end", async () => {
    const { json: created } = await goLive();
    const id = created.stream.id;

    const one = await call("POST", `/live-streams/${id}/heartbeat`, { session_id: "viewer-session-1" });
    expect(one.json.viewer_count).toBe(1);
    const two = await call("POST", `/live-streams/${id}/heartbeat`, { session_id: "viewer-session-2" });
    expect(two.json.viewer_count).toBe(2);
    // Same session re-heartbeating doesn't double-count.
    const again = await call("POST", `/live-streams/${id}/heartbeat`, { session_id: "viewer-session-1" });
    expect(again.json.viewer_count).toBe(2);
    // The peak persisted onto the row.
    expect(h.state.streams.get(id)!["peak_viewers"]).toBe(2);

    const watch = await call("GET", `/live-streams/${id}`);
    expect(watch.json.stream.viewer_count).toBe(2);

    await call("POST", `/live-streams/${id}/end`);
    const late = await call("POST", `/live-streams/${id}/heartbeat`, { session_id: "viewer-session-3" });
    expect(late.status).toBe(410);
    expect(late.json.code).toBe("STREAM_ENDED");
  });

  it("rejects a malformed session id and unknown streams", async () => {
    const { json: created } = await goLive();
    const bad = await call("POST", `/live-streams/${created.stream.id}/heartbeat`, { session_id: "x" });
    expect(bad.status).toBe(400);
    const missing = await call("POST", "/live-streams/nope/heartbeat", { session_id: "viewer-session-1" });
    expect(missing.status).toBe(404);
  });

  /* W4: every heartbeat in this harness arrives from one address —
     minting session ids from it must hit the per-IP counted cap,
     and the persisted peak must stop there too (before the fix the
     peak absorbed every minted id). */
  it("one address cannot mint the count — or the persisted peak — past the cap", async () => {
    const { json: created } = await goLive();
    const id = created.stream.id;
    let last = 0;
    for (let i = 0; i < 12; i++) {
      const beat = await call("POST", `/live-streams/${id}/heartbeat`, { session_id: `minted-session-${i}` });
      expect(beat.status).toBe(200);
      last = beat.json.viewer_count;
    }
    expect(last).toBe(8);
    expect(h.state.streams.get(id)!["peak_viewers"]).toBe(8);
  });
});

describe("viewer tracker (unit)", () => {
  it("expires sessions past the TTL instead of counting ghosts", () => {
    const t0 = 1_000_000;
    touchViewer("s1", "a", t0);
    touchViewer("s1", "b", t0 + 10_000);
    expect(countViewers("s1", t0 + 20_000)).toBe(2);
    // 46s after "a" last beat (TTL 45s) but only 36s after "b".
    expect(countViewers("s1", t0 + 46_000)).toBe(1);
    expect(countViewers("never-seen", t0)).toBe(0);
  });

  /* W4: session ids are client-chosen and the heartbeat is public —
     one address minting ids must not mint "viewers" (the figure
     persists as the stream's peak). Per-IP counted sessions cap at
     MAX_COUNTED_SESSIONS_PER_IP; distinct addresses and ip-less
     internal touches are unaffected. */
  it("caps how many sessions one IP can mint into the count", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < 12; i++) touchViewer("cap1", `minted-${i}`, t0, "203.0.113.9");
    expect(countViewers("cap1", t0)).toBe(8);
    // A second address gets its own allowance.
    for (let i = 0; i < 3; i++) touchViewer("cap1", `other-${i}`, t0, "198.51.100.2");
    expect(countViewers("cap1", t0)).toBe(11);
    // Ip-less touches (internal callers) always count.
    touchViewer("cap1", "internal-1", t0);
    expect(countViewers("cap1", t0)).toBe(12);
    // The cap is per stream, not global.
    for (let i = 0; i < 12; i++) touchViewer("cap2", `minted-${i}`, t0, "203.0.113.9");
    expect(countViewers("cap2", t0)).toBe(8);
    // Expired minted sessions free their slots for real viewers.
    const t1 = t0 + 46_000;
    touchViewer("cap1", "fresh-real", t1, "203.0.113.9");
    expect(countViewers("cap1", t1)).toBe(1);
  });
});

describe("POST /api/live-streams/:id/vod", () => {
  it("registers the recording: a generated_clips row + vod fields on the stream", async () => {
    const { json: created } = await goLive();
    const id = created.stream.id;
    await call("POST", `/live-streams/${id}/end`);
    const vodUrl = `https://pub.example.com/${AUTH_USER}/live/${id}.webm`;
    const { status, json } = await call("POST", `/live-streams/${id}/vod`, { vod_url: vodUrl });
    expect(status).toBe(200);
    expect(json.stream.vod_url).toBe(vodUrl);
    expect(json.clip_id).toBeTruthy();
    // The site destination records the outcome: saved, at this URL.
    const site = (json.stream.destinations as Array<Record<string, unknown>>).find((d) => d["platform"] === "site");
    expect(site).toMatchObject({ vod_url: vodUrl, vod_state: "saved", save_recording: true });
    expect(h.state.clips).toHaveLength(1);
    expect(h.state.clips[0]).toMatchObject({
      user_id: AUTH_USER,
      title: "Friday Night Live",
      video_url: vodUrl,
      status: "completed",
    });
    const row = h.state.streams.get(id)!;
    expect(row["vod_url"]).toBe(vodUrl);
    expect(row["vod_clip_id"]).toBe(json.clip_id);

    // Re-registering is a no-op (no duplicate clip).
    const again = await call("POST", `/live-streams/${id}/vod`, { vod_url: vodUrl });
    expect(again.status).toBe(200);
    expect(h.state.clips).toHaveLength(1);
  });

  it("refuses a recording url outside the owner's own upload prefix", async () => {
    const { json: created } = await goLive();
    const foreign = `https://pub.example.com/${OTHER_USER}/live/x.webm`;
    const { status } = await call("POST", `/live-streams/${created.stream.id}/vod`, { vod_url: foreign });
    expect(status).toBe(400);
    expect(h.state.clips).toHaveLength(0);
  });

  it("403s a non-owner and 404s an unknown stream", async () => {
    const { json: created } = await goLive();
    const row = h.state.streams.get(created.stream.id)!;
    row["user_id"] = OTHER_USER;
    const vodUrl = `https://pub.example.com/${AUTH_USER}/live/x.webm`;
    const forbidden = await call("POST", `/live-streams/${created.stream.id}/vod`, { vod_url: vodUrl });
    expect(forbidden.status).toBe(403);
    const missing = await call("POST", "/live-streams/nope/vod", { vod_url: vodUrl });
    expect(missing.status).toBe(404);
  });
});

describe("GET /api/live-streams/status", () => {
  it("reports the configured flag and the caller's live stream (owner DTO)", async () => {
    const idle = await call("GET", "/live-streams/status");
    expect(idle.json).toEqual({ configured: true, transport: "cloudflare", live_stream: null });

    const { json: created } = await goLive();
    const live = await call("GET", "/live-streams/status");
    expect(live.json.live_stream.id).toBe(created.stream.id);
    expect(live.json.live_stream.whip_url).toBe(WHIP);

    h.state.configured = false;
    const off = await call("GET", "/live-streams/status");
    expect(off.json.configured).toBe(false);
  });
});

describe("toStreamDto (unit)", () => {
  it("never carries the whip url and drops playback once ended", () => {
    const row: any = {
      id: "s1",
      title: "T",
      status: "ended",
      started_at: new Date(),
      ended_at: new Date(),
      viewer_count: 0,
      peak_viewers: 9,
      vod_url: "https://pub.example.com/v.webm",
      whip_url: WHIP,
    };
    const dto = toStreamDto(row, null);
    expect("whip_url" in dto).toBe(false);
    expect(dto.playback).toBeNull();
    expect(dto.peak_viewers).toBe(9);
    expect(dto.vod_url).toBe("https://pub.example.com/v.webm");
  });
});
