/**
 * Route + WS tests for fan call-ins (Video Calls Phase 2, Stack-20
 * item 6) — the REAL live-callins router over an ephemeral server
 * against a fake db (streams + profiles only; the queue itself is
 * in-memory by design), plus the real gateway for the WS door.
 *
 * Pins:
 *  - request → queue → accept joins → mute/unmute → remove, end to end
 *  - decline path; fan cancel; fan leave; honest /mine states
 *  - a guest (no token) gets 401 everywhere; the host cannot queue on
 *    their own stream; a fan can NEVER accept (not even themselves);
 *    a stranger cannot act or read the queue
 *  - duplicate active request 409; ended stream 410
 *  - the per-fan request rate limit (6 per 10 min → 429)
 *  - WS: tokenless 4401, non-participant member 4403, host gets the
 *    queue snapshot, signaling flows only after accept and stops
 *    after remove
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { PgDialect } from "drizzle-orm/pg-core";
import { LiveWsGateway } from "../../lib/live-ws";
import { callInStore } from "../../lib/live-callins";

const HOST = "11111111-1111-4111-8111-111111111111";
const FAN = "22222222-2222-4222-8222-222222222222";
const FAN2 = "33333333-3333-4333-8333-333333333333";
const STRANGER = "55555555-5555-4555-8555-555555555555";
const STREAM = "44444444-4444-4444-8444-444444444444";
const ENDED_STREAM = "66666666-6666-4666-8666-666666666666";

const h = vi.hoisted(() => ({
  state: {
    streams: [] as Array<Record<string, unknown>>,
    profiles: [] as Array<Record<string, unknown>>,
  },
}));

const dialect = new PgDialect();
function render(cond: unknown): { sql: string; params: unknown[] } {
  const q = dialect.sqlToQuery(cond as never);
  return { sql: q.sql, params: q.params as unknown[] };
}

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (req.headers["x-anon"]) { res.status(401).json({ error: "Unauthorized" }); return; }
    req.userId = req.headers["x-user-id"] ?? FAN;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const state = h.state;
  const { liveStreamsTable, creatorProfilesTable } = actual;
  function rowsFor(table: unknown, cond: unknown): Array<Record<string, unknown>> {
    const { params } = render(cond);
    const strs = params.map((x) => String(x));
    if (table === liveStreamsTable) return state.streams.filter((s) => strs.includes(String(s["id"])));
    if (table === creatorProfilesTable) return state.profiles.filter((p) => strs.includes(String(p["userId"])));
    return [];
  }
  function chain(table: unknown): any {
    let cond: unknown;
    const c: any = {
      where: (w: unknown) => { cond = w; return c; },
      limit: async (n: number) => rowsFor(table, cond).slice(0, n),
      then: (res: any, rej: any) => Promise.resolve(rowsFor(table, cond)).then(res, rej),
    };
    return c;
  }
  const fakeDb: any = {
    select: (_fields?: unknown) => ({ from: (table: unknown) => chain(table) }),
  };
  return { ...actual, db: fakeDb };
});

import liveCallInsRouter, { registerLiveCallInWs, __resetCallInPacing } from "../live-callins";

const realFetch = globalThis.fetch;
let server: Server;
let gateway: LiveWsGateway;
let baseUrl: string;
const clients: WebSocket[] = [];

const TOKENS: Record<string, string> = { hosttok: HOST, fantok: FAN, fantok2: FAN2, strangertok: STRANGER };
async function verifyToken(token: string): Promise<{ userId: string; email: string | null } | null> {
  const userId = TOKENS[token];
  return userId ? { userId, email: null } : null;
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", liveCallInsRouter);
  server = createServer(app);
  gateway = new LiveWsGateway();
  registerLiveCallInWs(gateway, { verifyToken });
  gateway.attach(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  for (const ws of clients) { try { ws.terminate(); } catch { /* gone */ } }
  gateway.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function streamRow(id: string, status: string): Record<string, unknown> {
  return {
    id, user_id: HOST, title: "Friday Night Live", status,
    started_at: new Date(), ended_at: status === "live" ? null : new Date(),
  };
}

beforeEach(() => {
  h.state.streams = [streamRow(STREAM, "live"), streamRow(ENDED_STREAM, "ended")];
  h.state.profiles = [
    { userId: HOST, displayName: "Host Creator" },
    { userId: FAN, displayName: "Fan One" },
    { userId: FAN2, displayName: "Fan Two" },
  ];
  callInStore.closeStream(STREAM);
  callInStore.closeStream(ENDED_STREAM);
  __resetCallInPacing();
});

async function req(method: string, path: string, opts: { userId?: string; anon?: boolean } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.anon) headers["x-anon"] = "1";
  else headers["x-user-id"] = opts.userId ?? FAN;
  const r = await realFetch(`${baseUrl}${path}`, { method, headers });
  return { status: r.status, json: (await r.json().catch(() => null)) as any };
}

async function fanRequest(userId = FAN): Promise<any> {
  const { status, json } = await req("POST", `/live-streams/${STREAM}/call-ins`, { userId });
  expect(status).toBe(201);
  return json.request;
}

describe("request → queue → accept → mute → remove", () => {
  it("runs the whole lifecycle with honest states on both sides", async () => {
    const request = await fanRequest();
    expect(request.status).toBe("waiting");
    expect(request.fanName).toBe("Fan One");
    expect(request.fanUserId).toBe(FAN);

    /* the host sees the queue; the fan does not */
    const queue = await req("GET", `/live-streams/${STREAM}/call-ins`, { userId: HOST });
    expect(queue.status).toBe(200);
    expect(queue.json.waiting.map((r: any) => r.id)).toEqual([request.id]);
    expect((await req("GET", `/live-streams/${STREAM}/call-ins`, { userId: FAN })).status).toBe(403);

    /* the fan reads their own state as waiting */
    const mine = await req("GET", `/live-streams/${STREAM}/call-ins/mine`, { userId: FAN });
    expect(mine.json.active.status).toBe("waiting");

    /* accept joins: accepted + ICE served to the host */
    const acc = await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/accept`, { userId: HOST });
    expect(acc.status).toBe(200);
    expect(acc.json.request.status).toBe("accepted");
    expect(Array.isArray(acc.json.ice.iceServers)).toBe(true);
    /* TURN env unset in tests: STUN-only honesty, never faked */
    expect(acc.json.ice.relayConfigured).toBe(false);

    const queue2 = await req("GET", `/live-streams/${STREAM}/call-ins`, { userId: HOST });
    expect(queue2.json.on_air.map((r: any) => r.id)).toEqual([request.id]);

    /* mute + unmute are the host's */
    const mute = await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/mute`, { userId: HOST });
    expect(mute.json.request.muted).toBe(true);
    const unmute = await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/unmute`, { userId: HOST });
    expect(unmute.json.request.muted).toBe(false);

    /* remove ends it instantly; the fan's own read says removed */
    const rem = await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/remove`, { userId: HOST });
    expect(rem.json.request.status).toBe("removed");
    const mine2 = await req("GET", `/live-streams/${STREAM}/call-ins/mine`, { userId: FAN });
    expect(mine2.json.active).toBeNull();
    expect(mine2.json.requests[0].status).toBe("removed");
    /* a settled request never moves again */
    expect((await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/accept`, { userId: HOST })).status).toBe(409);
  });

  it("decline path: the fan reads declined and may ask again", async () => {
    const request = await fanRequest();
    const dec = await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/decline`, { userId: HOST });
    expect(dec.json.request.status).toBe("declined");
    const mine = await req("GET", `/live-streams/${STREAM}/call-ins/mine`, { userId: FAN });
    expect(mine.json.requests[0].status).toBe("declined");
    const again = await fanRequest();
    expect(again.status).toBe("waiting");
  });

  it("fan cancel withdraws a waiting request; fan leave ends an on-air spot", async () => {
    const a = await fanRequest();
    const cancel = await req("POST", `/live-streams/${STREAM}/call-ins/${a.id}/cancel`, { userId: FAN });
    expect(cancel.json.request.status).toBe("cancelled");
    const b = await fanRequest(FAN2);
    await req("POST", `/live-streams/${STREAM}/call-ins/${b.id}/accept`, { userId: HOST });
    const leave = await req("POST", `/live-streams/${STREAM}/call-ins/${b.id}/leave`, { userId: FAN2 });
    expect(leave.json.request.status).toBe("left");
  });
});

describe("abuse rails", () => {
  it("guests get 401 everywhere; the host cannot queue on their own stream", async () => {
    expect((await req("POST", `/live-streams/${STREAM}/call-ins`, { anon: true })).status).toBe(401);
    expect((await req("GET", `/live-streams/${STREAM}/call-ins`, { anon: true })).status).toBe(401);
    expect((await req("GET", `/live-streams/${STREAM}/call-ins/mine`, { anon: true })).status).toBe(401);
    const own = await req("POST", `/live-streams/${STREAM}/call-ins`, { userId: HOST });
    expect(own.status).toBe(403);
    expect(own.json.code).toBe("own_stream");
  });

  it("a fan can NEVER accept — not their own request, not anyone's; strangers cannot act", async () => {
    const request = await fanRequest();
    expect((await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/accept`, { userId: FAN })).status).toBe(403);
    expect((await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/accept`, { userId: STRANGER })).status).toBe(403);
    expect((await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/remove`, { userId: FAN })).status).toBe(403);
    expect((await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/mute`, { userId: FAN })).status).toBe(403);
    expect((await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/cancel`, { userId: STRANGER })).status).toBe(403);
    /* still waiting — none of the above moved it */
    const mine = await req("GET", `/live-streams/${STREAM}/call-ins/mine`, { userId: FAN });
    expect(mine.json.active.status).toBe("waiting");
  });

  it("a duplicate active request is a 409; an ended stream is a 410; unknown stream 404", async () => {
    await fanRequest();
    const dup = await req("POST", `/live-streams/${STREAM}/call-ins`, { userId: FAN });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe("already_active");
    const ended = await req("POST", `/live-streams/${ENDED_STREAM}/call-ins`, { userId: FAN2 });
    expect(ended.status).toBe(410);
    expect(ended.json.code).toBe("stream_not_live");
    expect((await req("POST", `/live-streams/77777777-7777-4777-8777-777777777777/call-ins`, { userId: FAN2 })).status).toBe(404);
  });

  it("rate limit: the 7th request inside the window is a 429", async () => {
    for (let i = 0; i < 6; i++) {
      const request = await fanRequest();
      const cancel = await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/cancel`, { userId: FAN });
      expect(cancel.status).toBe(200);
    }
    const seventh = await req("POST", `/live-streams/${STREAM}/call-ins`, { userId: FAN });
    expect(seventh.status).toBe(429);
    expect(seventh.json.code).toBe("rate_limited");
    /* the limit is per fan — another fan is unaffected */
    const other = await req("POST", `/live-streams/${STREAM}/call-ins`, { userId: FAN2 });
    expect(other.status).toBe(201);
  });

  it("call-in-config serves the Phase-1 ICE shape to members only", async () => {
    const cfg = await req("GET", `/live-streams/${STREAM}/call-in-config`, { userId: FAN });
    expect(cfg.status).toBe(200);
    expect(cfg.json.relay_configured).toBe(false);
    expect(Array.isArray(cfg.json.ice.iceServers)).toBe(true);
    expect((await req("GET", `/live-streams/${STREAM}/call-in-config`, { anon: true })).status).toBe(401);
  });
});

/* ── WS door + signaling ───────────────────────────────────────────── */

interface TestClient {
  ws: WebSocket;
  messages: Array<Record<string, any>>;
  closed: Promise<number>;
}
function wsPath(tok?: string): string {
  const q = tok ? `?${new URLSearchParams({ token: tok }).toString()}` : "";
  return `/api/live/${STREAM}/call-ins/ws${q}`;
}
function connect(path: string): Promise<TestClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
  clients.push(ws);
  const messages: Array<Record<string, any>> = [];
  const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
  ws.on("message", (d) => { try { messages.push(JSON.parse(String(d))); } catch { /* ignore */ } });
  return new Promise((resolve) => {
    ws.on("open", () => resolve({ ws, messages, closed }));
    ws.on("close", () => resolve({ ws, messages, closed }));
  });
}
async function waitFor(fn: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("WS door + signaling over the Phase-1 hub", () => {
  it("refuses the tokenless (4401) and a member with no request (4403)", async () => {
    const anon = await connect(wsPath());
    expect(await anon.closed).toBe(4401);
    const stranger = await connect(wsPath("strangertok"));
    expect(await stranger.closed).toBe(4403);
  });

  it("host gets hello + queue snapshot; signals flow only after accept and stop after remove", async () => {
    const request = await fanRequest();
    const host = await connect(wsPath("hosttok"));
    await waitFor(() => host.messages.some((m) => m.type === "callin.queue"));
    const snap = host.messages.find((m) => m.type === "callin.queue");
    expect(snap.requests.map((r: any) => r.id)).toContain(request.id);

    const fan = await connect(wsPath("fantok"));
    await waitFor(() => fan.messages.some((m) => m.type === "callin.hello"));

    const offer = JSON.stringify({ type: "call.signal", callId: request.id, data: { kind: "offer", sdp: "v=0 fake" } });
    /* waiting: no media channel yet */
    fan.ws.send(offer);
    await new Promise((r) => setTimeout(r, 150));
    expect(host.messages.some((m) => m.type === "callin.signal")).toBe(false);

    /* accept over REST — both sides hear it on the socket */
    await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/accept`, { userId: HOST });
    await waitFor(() => fan.messages.some((m) => m.type === "callin.accepted"));

    fan.ws.send(offer);
    await waitFor(() => host.messages.some((m) => m.type === "callin.signal"));
    const sig = host.messages.find((m) => m.type === "callin.signal");
    expect(sig.fromUserId).toBe(FAN);
    expect(sig.data.kind).toBe("offer");

    /* remove over REST — the fan hears it, and the next frame drops */
    await req("POST", `/live-streams/${STREAM}/call-ins/${request.id}/remove`, { userId: HOST });
    await waitFor(() => fan.messages.some((m) => m.type === "callin.removed"));
    const before = host.messages.filter((m) => m.type === "callin.signal").length;
    fan.ws.send(offer);
    await new Promise((r) => setTimeout(r, 150));
    expect(host.messages.filter((m) => m.type === "callin.signal").length).toBe(before);

    host.ws.close();
    fan.ws.close();
  });
});
