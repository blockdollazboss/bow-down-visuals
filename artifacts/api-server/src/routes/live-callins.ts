/**
 * live-callins.ts — fan call-ins to live streams (Video Calls
 * Phase 2, Stack-20 item 6).
 *
 *   REST (mounted under /api):
 *     POST /live-streams/:id/call-ins                 (auth member, not the host)
 *                                                     ask to join by video
 *     GET  /live-streams/:id/call-ins                 (auth, host) the queue
 *     GET  /live-streams/:id/call-ins/mine            (auth member) my request(s)
 *     GET  /live-streams/:id/call-in-config           (auth member) ICE config
 *     POST /live-streams/:id/call-ins/:rid/accept     (auth, host)
 *     POST /live-streams/:id/call-ins/:rid/decline    (auth, host)
 *     POST /live-streams/:id/call-ins/:rid/mute       (auth, host)
 *     POST /live-streams/:id/call-ins/:rid/unmute     (auth, host)
 *     POST /live-streams/:id/call-ins/:rid/remove     (auth, host) ends it NOW
 *     POST /live-streams/:id/call-ins/:rid/cancel     (auth, the fan) withdraw
 *     POST /live-streams/:id/call-ins/:rid/leave      (auth, the fan) hang up
 *   WS:
 *     /api/live/:id/call-ins/ws?token=…               (session token; the
 *                                                     host, or a fan with an
 *                                                     active request here)
 *
 * WHAT ALREADY EXISTED vs WHAT THIS ADDS — see lib/live-callins.ts
 * header. In one line: Phase 1 gave 1:1 calls their ICE builder,
 * frame contract and socket hub; live-guests gave CREATOR-INVITED
 * anonymous guests a backstage. Neither let a signed-in FAN ask to
 * come on air. This route is that missing request-queue half, and
 * its media rides the Phase-1 rails (fan offers, host answers, over
 * the hub in lib/live-callin-signaling.ts, which is the Phase-1
 * VideoCallHub class — not a parallel system).
 *
 * The queue is in-memory with the live session (lib/live-callins.ts
 * store — the same pattern as Phase 1's ring timers and the
 * backstage rooms), so there is NO migration and nothing persists
 * past the stream. TURN env is unset in production today: the ICE
 * answer inherits Phase 1's honesty — STUN-only with
 * relayConfigured:false, never a fake "connected" state; when the
 * owner's relay env lands, call-ins pick it up through the same
 * buildVideoCallIceConfig with no code change.
 *
 * Abuse rails: members only (401 guests everywhere, 4401 on the
 * socket); the host can never queue on their own stream; one active
 * request per fan per stream; queue + on-air caps; waiting requests
 * expire; request creation is paced per fan on the house window
 * pattern (mirroring live-guests' pacing maps, with the same sweep
 * + hard-cap backstops); host controls are host-only on the server,
 * and a fan can NEVER accept any request — including their own.
 * Removal is instant: the store settles, both sides hear it on the
 * socket at once, and the signaling gate drops the removed fan's
 * very next frame. FREE: no credits code exists in this flow.
 */

import { Router, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import {
  db, liveStreamsTable, creatorProfilesTable, type LiveStream,
} from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { verifyAccessToken, type LiveWsGateway, type WsClientSocket } from "../lib/live-ws";
import { sweepTtlIfLarge, capMapSize } from "../lib/sweep-map";
import { effectiveStatus } from "./live-chat";
import { buildVideoCallIceConfig } from "../lib/video-calls";
import {
  callInStore, callInDto, canRequestCallIn, callInActorMayAct,
  CALLIN_ON_AIR_CAP,
  type CallInAction, type CallInEntry, type CallInServerEvent,
} from "../lib/live-callins";
import { callInHub, emitCallInEvent, relayCallInFrame } from "../lib/live-callin-signaling";

const router = Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ── Request pacing (in-memory, house window pattern) ────────────────
   A fan may open at most REQUEST_MAX requests per REQUEST_WINDOW
   across all streams — generous for honest use (a declined fan can
   ask again later), a hard wall for queue-spam. Mirrors the
   live-guests pacing maps including the sweep + cap backstops. */
const REQUEST_WINDOW_MS = 10 * 60 * 1000;
const REQUEST_MAX_PER_WINDOW = 6;
const PACING_SWEEP_THRESHOLD = 5000;
const PACING_MAX_ENTRIES = 10_000;
const requestAttempts = new Map<string, number[]>();

export function __resetCallInPacing(): void {
  requestAttempts.clear();
}
export const __callInPacingForTest = { requestAttempts };

function requestTooOften(userId: string, now: number): boolean {
  const key = `fan:${userId}`;
  const hits = (requestAttempts.get(key) ?? []).filter((t) => now - t < REQUEST_WINDOW_MS);
  if (hits.length >= REQUEST_MAX_PER_WINDOW) {
    requestAttempts.delete(key);
    requestAttempts.set(key, hits);
    sweepTtlIfLarge(requestAttempts, PACING_SWEEP_THRESHOLD, REQUEST_WINDOW_MS, (v) => v[v.length - 1] ?? 0, now);
    capMapSize(requestAttempts, PACING_MAX_ENTRIES);
    return true;
  }
  hits.push(now);
  requestAttempts.delete(key);
  requestAttempts.set(key, hits);
  sweepTtlIfLarge(requestAttempts, PACING_SWEEP_THRESHOLD, REQUEST_WINDOW_MS, (v) => v[v.length - 1] ?? 0, now);
  capMapSize(requestAttempts, PACING_MAX_ENTRIES);
  return false;
}

/* ── Helpers ───────────────────────────────────────────────────────── */

function param(req: Request, name: string): string {
  const v = req.params[name];
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

async function getStreamRow(id: string): Promise<LiveStream | null> {
  if (!UUID_RE.test(id)) return null;
  const rows = await db.select().from(liveStreamsTable).where(eq(liveStreamsTable.id, id)).limit(1);
  return rows[0] ?? null;
}

/** Display name for a member — their profile name when they have
 *  one, an honest generic when they don't (never invented). */
async function displayNameFor(userId: string): Promise<string> {
  try {
    const rows = await db.select({ displayName: creatorProfilesTable.displayName })
      .from(creatorProfilesTable).where(eq(creatorProfilesTable.userId, userId)).limit(1);
    return rows[0]?.displayName ?? "A member";
  } catch {
    return "A member";
  }
}

/** Sweep expired waiting entries for a stream and tell both sides.
 *  Runs on every queue touch, like Phase 1's stale-ring settle. */
function sweepAndNotify(streamId: string): void {
  for (const e of callInStore.sweepStream(streamId, Date.now())) {
    emitCallInEvent(callInHub, e, { type: "callin.expired", request: callInDto(e) });
  }
}

/** If the stream has ended, settle its whole queue honestly and
 *  tell everyone — nobody waits in a queue for a show that's over. */
function closeIfEnded(stream: LiveStream): boolean {
  if (effectiveStatus(stream) === "live") return false;
  for (const e of callInStore.closeStream(stream.id)) {
    emitCallInEvent(callInHub, e, {
      type: e.status === "expired" ? "callin.expired" : "callin.left",
      request: callInDto(e),
    } as CallInServerEvent);
  }
  return true;
}

async function streamOr404(req: Request, res: Response): Promise<LiveStream | null> {
  const stream = await getStreamRow(param(req, "id"));
  if (!stream) {
    res.status(404).json({ error: "That stream doesn't exist." });
    return null;
  }
  return stream;
}

/* ── Fan: request a call-in ────────────────────────────────────────── */

router.post("/live-streams/:id/call-ins", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  try {
    const me = req.userId!;
    const stream = await streamOr404(req, res);
    if (!stream) return;
    if (closeIfEnded(stream)) {
      res.status(410).json({ error: "That stream has ended — call-ins are closed.", code: "stream_not_live" });
      return;
    }
    sweepAndNotify(stream.id);
    const gate = canRequestCallIn({
      streamLive: effectiveStatus(stream) === "live",
      requesterUserId: me,
      hostUserId: stream.user_id,
      existingActive: callInStore.activeForFan(stream.id, me),
      waitingCount: callInStore.waitingCount(stream.id),
    });
    if (!gate.allowed) {
      const status = gate.code === "own_stream" ? 403 : gate.code === "stream_not_live" ? 410 : 409;
      res.status(status).json({ error: gate.message, code: gate.code });
      return;
    }
    if (requestTooOften(me, Date.now())) {
      res.status(429).json({
        error: "You've asked to join a lot of streams just now — give it a few minutes before asking again.",
        code: "rate_limited",
      });
      return;
    }
    const fanName = await displayNameFor(me);
    const entry = callInStore.create({
      streamId: stream.id, hostUserId: stream.user_id, fanUserId: me, fanName,
    });
    emitCallInEvent(callInHub, entry, { type: "callin.requested", request: callInDto(entry) }, "host");
    res.status(201).json({
      request: callInDto(entry),
      ice: buildVideoCallIceConfig(process.env, { userId: me }),
    });
  } catch (err) {
    logger.error({ err }, "[live-callins] request failed");
    res.status(500).json({ error: "That request couldn't be sent. Try again." });
  }
});

/* ── Host: the queue ───────────────────────────────────────────────── */

router.get("/live-streams/:id/call-ins", requireAuth, async (req: Request, res: Response) => {
  try {
    const me = req.userId!;
    const stream = await streamOr404(req, res);
    if (!stream) return;
    if (stream.user_id !== me) {
      res.status(403).json({ error: "Only the streamer can see the call-in queue — this is their stage." });
      return;
    }
    if (!closeIfEnded(stream)) sweepAndNotify(stream.id);
    const requests = callInStore.listForStream(stream.id).map(callInDto);
    res.json({
      requests,
      waiting: requests.filter((r) => r.status === "waiting"),
      on_air: requests.filter((r) => r.status === "accepted"),
    });
  } catch (err) {
    logger.error({ err }, "[live-callins] queue read failed");
    res.status(500).json({ error: "The call-in queue couldn't load. Try again." });
  }
});

/* ── Fan: my request(s) on this stream ─────────────────────────────── */

router.get("/live-streams/:id/call-ins/mine", requireAuth, async (req: Request, res: Response) => {
  try {
    const me = req.userId!;
    const stream = await streamOr404(req, res);
    if (!stream) return;
    if (!closeIfEnded(stream)) sweepAndNotify(stream.id);
    const mine = callInStore.listForFan(stream.id, me).map(callInDto);
    res.json({ requests: mine, active: mine.find((r) => r.status === "waiting" || r.status === "accepted") ?? null });
  } catch (err) {
    logger.error({ err }, "[live-callins] mine read failed");
    res.status(500).json({ error: "Your call-in status couldn't load. Try again." });
  }
});

/* ── ICE config (Phase-1 builder, Phase-1 honesty) ─────────────────── */

router.get("/live-streams/:id/call-in-config", requireAuth, async (req: Request, res: Response) => {
  try {
    const stream = await streamOr404(req, res);
    if (!stream) return;
    const ice = buildVideoCallIceConfig(process.env, { userId: req.userId! });
    res.json({ ice, relay_configured: ice.relayConfigured });
  } catch (err) {
    logger.error({ err }, "[live-callins] config failed");
    res.status(500).json({ error: "Call settings couldn't load. Try again." });
  }
});

/* ── Actions ───────────────────────────────────────────────────────── */

async function loadEntry(req: Request, res: Response): Promise<{ stream: LiveStream; entry: CallInEntry } | null> {
  const stream = await streamOr404(req, res);
  if (!stream) return null;
  const rid = param(req, "requestId");
  if (!UUID_RE.test(rid)) {
    res.status(404).json({ error: "That call-in request isn't here." });
    return null;
  }
  sweepAndNotify(stream.id);
  const entry = callInStore.get(stream.id, rid);
  if (!entry) {
    res.status(404).json({ error: "That call-in request isn't here." });
    return null;
  }
  return { stream, entry };
}

async function actOnCallIn(
  req: Request, res: Response,
  action: CallInAction | "mute" | "unmute",
): Promise<void> {
  try {
    const me = req.userId!;
    const found = await loadEntry(req, res);
    if (!found) return;
    const { stream, entry } = found;
    if (!callInActorMayAct({
      action, actorUserId: me, hostUserId: entry.hostUserId, fanUserId: entry.fanUserId,
    })) {
      /* One honest refusal for every wrong-actor case — including a
         fan trying to accept their own request. The queue is the
         host's hand, never the fan's. */
      res.status(403).json({
        error: action === "cancel" || action === "leave"
          ? "That's not your call-in to end."
          : "Only the streamer can do that — this is their stage.",
        code: "not_actor",
      });
      return;
    }
    if (action === "mute" || action === "unmute") {
      if (entry.status !== "accepted") {
        res.status(409).json({ error: "That fan isn't on air right now.", code: "invalid_transition", request: callInDto(entry) });
        return;
      }
      const updated = callInStore.setMuted(entry.id, action === "mute");
      if (!updated) {
        res.status(409).json({ error: "That fan isn't on air right now.", code: "invalid_transition" });
        return;
      }
      emitCallInEvent(callInHub, updated, {
        type: action === "mute" ? "callin.muted" : "callin.unmuted",
        request: callInDto(updated),
      });
      res.json({ request: callInDto(updated) });
      return;
    }
    if (action === "accept") {
      if (effectiveStatus(stream) !== "live") {
        res.status(410).json({ error: "That stream has ended — call-ins are closed.", code: "stream_not_live" });
        return;
      }
      if (entry.status === "waiting" && callInStore.onAirCount(stream.id) >= CALLIN_ON_AIR_CAP) {
        res.status(409).json({
          error: `The stage is full — ${CALLIN_ON_AIR_CAP} fans on air at once is the limit. Remove someone first.`,
          code: "stage_full",
        });
        return;
      }
    }
    const updated = callInStore.apply(entry.id, action);
    if (!updated) {
      res.status(409).json({ error: "That request can't do that anymore.", code: "invalid_transition", request: callInDto(entry) });
      return;
    }
    const eventType = {
      accept: "callin.accepted", decline: "callin.declined", remove: "callin.removed",
      cancel: "callin.cancelled", leave: "callin.left", expire: "callin.expired",
    }[action] as CallInServerEvent["type"];
    emitCallInEvent(callInHub, updated, { type: eventType, request: callInDto(updated) } as CallInServerEvent);
    res.json({
      request: callInDto(updated),
      ...(action === "accept" ? { ice: buildVideoCallIceConfig(process.env, { userId: me }) } : {}),
    });
  } catch (err) {
    logger.error({ err }, "[live-callins] action failed");
    res.status(500).json({ error: "That couldn't be done. Try again." });
  }
}

router.post("/live-streams/:id/call-ins/:requestId/accept", requireAuth, async (req, res) => { await actOnCallIn(req, res, "accept"); });
router.post("/live-streams/:id/call-ins/:requestId/decline", requireAuth, async (req, res) => { await actOnCallIn(req, res, "decline"); });
router.post("/live-streams/:id/call-ins/:requestId/mute", requireAuth, async (req, res) => { await actOnCallIn(req, res, "mute"); });
router.post("/live-streams/:id/call-ins/:requestId/unmute", requireAuth, async (req, res) => { await actOnCallIn(req, res, "unmute"); });
router.post("/live-streams/:id/call-ins/:requestId/remove", requireAuth, async (req, res) => { await actOnCallIn(req, res, "remove"); });
router.post("/live-streams/:id/call-ins/:requestId/cancel", requireAuth, async (req, res) => { await actOnCallIn(req, res, "cancel"); });
router.post("/live-streams/:id/call-ins/:requestId/leave", requireAuth, async (req, res) => { await actOnCallIn(req, res, "leave"); });

/* ── WebSocket signaling ───────────────────────────────────────────── */

/**
 * Register the call-in socket on the shared gateway. One door:
 * `?token=` — a session token (guests have none: 4401, exactly like
 * Phase 1). The member must be this stream's host or a fan with an
 * ACTIVE request on it — a random member cannot listen in on a
 * queue they never joined. Lifecycle events ride REST->hub pushes
 * too, so a fan who hasn't connected yet still learns their outcome
 * from /mine polling; the socket adds live events + media signaling.
 */
export function registerLiveCallInWs(
  gateway: LiveWsGateway,
  deps: { verifyToken?: typeof verifyAccessToken } = {},
): void {
  const verifyToken = deps.verifyToken ?? verifyAccessToken;
  gateway.register("/api/live/:id/call-ins/ws", async ({ socket, params, query }) => {
    const stream = await getStreamRow(params.id);
    if (!stream) {
      socket.close(4404, "That stream doesn't exist");
      return;
    }
    const token = query.get("token") ?? "";
    const auth = token ? await verifyToken(token).catch(() => null) : null;
    if (!auth) {
      socket.close(4401, "Sign in to use call-ins");
      return;
    }
    const userId = auth.userId;
    const isHost = userId === stream.user_id;
    if (!isHost && !callInStore.activeForFan(stream.id, userId)) {
      socket.close(4403, "Ask to join this stream first");
      return;
    }
    const client = socket as unknown as WsClientSocket;
    callInHub.attach(userId, client);
    socket.send(JSON.stringify({ type: "callin.hello", userId, streamId: stream.id } satisfies CallInServerEvent));
    if (isHost) {
      sweepAndNotify(stream.id);
      socket.send(JSON.stringify({
        type: "callin.queue", streamId: stream.id,
        requests: callInStore.listForStream(stream.id).map(callInDto),
      } satisfies CallInServerEvent));
    }
    socket.on("message", (data: unknown) => {
      try {
        relayCallInFrame(callInHub, userId, String(data), (rid) => callInStore.get(stream.id, rid));
      } catch (err) {
        logger.warn({ err }, "[live-callins] relay failed");
      }
    });
    socket.on("close", () => {
      callInHub.detach(client);
      /* A fan who vanishes while ON AIR (and holds no other socket)
         has left — the host's tile must not hang on a ghost. A fan
         still WAITING keeps their queue slot: closing a tab is not
         a withdrawal (their request expires on its own clock). */
      if (isHost || callInHub.isOnline(userId)) return;
      const active = callInStore.activeForFan(stream.id, userId);
      if (active && active.status === "accepted") {
        const updated = callInStore.apply(active.id, "leave");
        if (updated) emitCallInEvent(callInHub, updated, { type: "callin.left", request: callInDto(updated) }, "host");
      }
    });
    socket.on("error", () => callInHub.detach(client));
  });
}

export default router;
