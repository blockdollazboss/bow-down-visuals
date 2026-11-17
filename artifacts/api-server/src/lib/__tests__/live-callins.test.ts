/**
 * Pure-brain + store + signaling tests for fan call-ins (Video Calls
 * Phase 2, Stack-20 item 6). No DB, no socket server: the store is
 * in-memory by design and the hub relay drives fake sockets.
 *
 * Pins:
 *  - the request gate (own stream / not live / already active / full)
 *  - the state machine (every legal settle + illegal moves refused)
 *  - actor rules: host-only controls; a fan can NEVER self-accept
 *  - caps: queue cap via the gate, on-air count for the stage cap
 *  - waiting expiry on sweep; stream close settles honestly
 *  - signaling: only an ACCEPTED pair may signal; waiting/removed
 *    fans' frames drop; strangers drop; ping swallowed; Phase-1
 *    frame contract reused (oversized/malformed dropped)
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  CallInStore, canRequestCallIn, transitionCallIn, callInActorMayAct,
  canSignalForCallIn, callInPeerOf, isActiveCallInStatus,
  CALLIN_WAITING_TTL_MS, CALLIN_QUEUE_CAP,
  type CallInEntry,
} from "../live-callins";
import { VideoCallHub } from "../video-call-signaling";
import { relayCallInFrame, emitCallInEvent } from "../live-callin-signaling";
import { WS_OPEN, type WsClientSocket } from "../live-ws";

const HOST = "11111111-1111-4111-8111-111111111111";
const FAN = "22222222-2222-4222-8222-222222222222";
const FAN2 = "33333333-3333-4333-8333-333333333333";
const STREAM = "44444444-4444-4444-8444-444444444444";

function fakeSocket(): WsClientSocket & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    readyState: WS_OPEN,
    send: (d: string) => { sent.push(d); },
    close: () => {},
    on: () => {},
  } as unknown as WsClientSocket & { sent: string[] };
}

describe("canRequestCallIn — the gate", () => {
  const base = {
    streamLive: true, requesterUserId: FAN, hostUserId: HOST,
    existingActive: null, waitingCount: 0,
  };
  it("allows a member on someone else's live stream", () => {
    expect(canRequestCallIn(base).allowed).toBe(true);
  });
  it("refuses the host on their own stream", () => {
    const g = canRequestCallIn({ ...base, requesterUserId: HOST });
    expect(g.allowed).toBe(false);
    expect(g.code).toBe("own_stream");
  });
  it("refuses when the stream is not live", () => {
    const g = canRequestCallIn({ ...base, streamLive: false });
    expect(g.code).toBe("stream_not_live");
  });
  it("refuses a second active request from the same fan", () => {
    const existing = { status: "waiting" } as CallInEntry;
    const g = canRequestCallIn({ ...base, existingActive: existing });
    expect(g.code).toBe("already_active");
  });
  it("refuses when the queue is full", () => {
    const g = canRequestCallIn({ ...base, waitingCount: CALLIN_QUEUE_CAP });
    expect(g.code).toBe("queue_full");
  });
});

describe("transitionCallIn — the state machine", () => {
  it("waiting settles every way it should", () => {
    expect(transitionCallIn("waiting", "accept")).toBe("accepted");
    expect(transitionCallIn("waiting", "decline")).toBe("declined");
    expect(transitionCallIn("waiting", "remove")).toBe("removed");
    expect(transitionCallIn("waiting", "cancel")).toBe("cancelled");
    expect(transitionCallIn("waiting", "leave")).toBe("cancelled");
    expect(transitionCallIn("waiting", "expire")).toBe("expired");
  });
  it("accepted can only be removed or left", () => {
    expect(transitionCallIn("accepted", "remove")).toBe("removed");
    expect(transitionCallIn("accepted", "leave")).toBe("left");
    expect(transitionCallIn("accepted", "accept")).toBeNull();
    expect(transitionCallIn("accepted", "decline")).toBeNull();
    expect(transitionCallIn("accepted", "cancel")).toBeNull();
    expect(transitionCallIn("accepted", "expire")).toBeNull();
  });
  it("settled requests never move again", () => {
    for (const s of ["declined", "removed", "cancelled", "left", "expired"] as const) {
      expect(transitionCallIn(s, "accept")).toBeNull();
      expect(transitionCallIn(s, "remove")).toBeNull();
    }
  });
});

describe("callInActorMayAct — the host's hand only", () => {
  const ids = { hostUserId: HOST, fanUserId: FAN };
  it("host may accept/decline/remove/mute; fan may NOT — not even their own request", () => {
    for (const a of ["accept", "decline", "remove", "mute", "unmute"] as const) {
      expect(callInActorMayAct({ action: a, actorUserId: HOST, ...ids })).toBe(true);
      expect(callInActorMayAct({ action: a, actorUserId: FAN, ...ids })).toBe(false);
    }
  });
  it("fan may cancel/leave their own; host may not cancel for them; strangers nothing", () => {
    expect(callInActorMayAct({ action: "cancel", actorUserId: FAN, ...ids })).toBe(true);
    expect(callInActorMayAct({ action: "leave", actorUserId: FAN, ...ids })).toBe(true);
    expect(callInActorMayAct({ action: "cancel", actorUserId: HOST, ...ids })).toBe(false);
    expect(callInActorMayAct({ action: "accept", actorUserId: FAN2, ...ids })).toBe(false);
    expect(callInActorMayAct({ action: "leave", actorUserId: FAN2, ...ids })).toBe(false);
  });
});

describe("CallInStore — queue lifecycle", () => {
  let store: CallInStore;
  beforeEach(() => { store = new CallInStore(); });

  function request(fan = FAN, nowMs = 1_000_000): CallInEntry {
    return store.create({ streamId: STREAM, hostUserId: HOST, fanUserId: fan, fanName: "Fan", nowMs });
  }

  it("request → queue → accept joins: waiting then accepted, on-air count moves", () => {
    const e = request();
    expect(e.status).toBe("waiting");
    expect(store.waitingCount(STREAM)).toBe(1);
    expect(store.activeForFan(STREAM, FAN)?.id).toBe(e.id);
    const accepted = store.apply(e.id, "accept");
    expect(accepted?.status).toBe("accepted");
    expect(accepted?.decidedAt).toBeTruthy();
    expect(store.waitingCount(STREAM)).toBe(0);
    expect(store.onAirCount(STREAM)).toBe(1);
    expect(isActiveCallInStatus(accepted!.status)).toBe(true);
  });

  it("decline path settles declined and frees the fan to ask again", () => {
    const e = request();
    expect(store.apply(e.id, "decline")?.status).toBe("declined");
    expect(store.activeForFan(STREAM, FAN)).toBeNull();
    const again = request();
    expect(again.status).toBe("waiting");
    expect(again.id).not.toBe(e.id);
  });

  it("mute only lands while on air; remove ends an on-air fan instantly", () => {
    const e = request();
    expect(store.setMuted(e.id, true)).toBeNull(); // still waiting
    store.apply(e.id, "accept");
    expect(store.setMuted(e.id, true)?.muted).toBe(true);
    expect(store.setMuted(e.id, false)?.muted).toBe(false);
    expect(store.apply(e.id, "remove")?.status).toBe("removed");
    expect(store.onAirCount(STREAM)).toBe(0);
    expect(store.apply(e.id, "accept")).toBeNull(); // settled never moves
  });

  it("waiting requests expire on sweep after the TTL; accepted ones don't", () => {
    const t0 = 1_000_000;
    const stale = request(FAN, t0);
    const live = request(FAN2, t0);
    store.apply(live.id, "accept");
    const expired = store.sweepStream(STREAM, t0 + CALLIN_WAITING_TTL_MS + 1);
    expect(expired.map((e) => e.id)).toEqual([stale.id]);
    expect(store.get(STREAM, stale.id)?.status).toBe("expired");
    expect(store.get(STREAM, live.id)?.status).toBe("accepted");
    /* a fresh request is untouched by the same sweep time */
    const fresh = request(FAN, t0 + CALLIN_WAITING_TTL_MS + 1);
    expect(store.sweepStream(STREAM, t0 + CALLIN_WAITING_TTL_MS + 2)).toHaveLength(0);
    expect(store.get(STREAM, fresh.id)?.status).toBe("waiting");
  });

  it("queue order is request order; closeStream settles waiting→expired, on-air→left", () => {
    const a = request(FAN, 1_000_000);
    const b = request(FAN2, 1_000_500);
    store.apply(b.id, "accept");
    expect(store.listForStream(STREAM).map((e) => e.id)).toEqual([a.id, b.id]);
    const settled = store.closeStream(STREAM);
    expect(settled.find((e) => e.id === a.id)?.status).toBe("expired");
    expect(settled.find((e) => e.id === b.id)?.status).toBe("left");
    expect(store.listForStream(STREAM)).toHaveLength(0);
  });
});

describe("signaling relay — Phase-1 hub, call-in rule", () => {
  let store: CallInStore;
  let hub: VideoCallHub;
  let hostSock: ReturnType<typeof fakeSocket>;
  let fanSock: ReturnType<typeof fakeSocket>;
  beforeEach(() => {
    store = new CallInStore();
    hub = new VideoCallHub();
    hostSock = fakeSocket();
    fanSock = fakeSocket();
    hub.attach(HOST, hostSock);
    hub.attach(FAN, fanSock);
  });
  const get = (id: string) => store.getById(id);
  const offer = (id: string) => JSON.stringify({ type: "call.signal", callId: id, data: { kind: "offer", sdp: "v=0 fake" } });

  it("an accepted pair exchanges frames both ways", () => {
    const e = store.create({ streamId: STREAM, hostUserId: HOST, fanUserId: FAN, fanName: "Fan" });
    store.apply(e.id, "accept");
    expect(relayCallInFrame(hub, FAN, offer(e.id), get)).toBe(true);
    expect(hostSock.sent).toHaveLength(1);
    const frame = JSON.parse(hostSock.sent[0]!) as { type: string; fromUserId: string };
    expect(frame.type).toBe("callin.signal");
    expect(frame.fromUserId).toBe(FAN);
    const answer = JSON.stringify({ type: "call.signal", callId: e.id, data: { kind: "answer", sdp: "v=0 ans" } });
    expect(relayCallInFrame(hub, HOST, answer, get)).toBe(true);
    expect(fanSock.sent).toHaveLength(1);
  });

  it("a WAITING fan has no media channel — frames drop both ways", () => {
    const e = store.create({ streamId: STREAM, hostUserId: HOST, fanUserId: FAN, fanName: "Fan" });
    expect(relayCallInFrame(hub, FAN, offer(e.id), get)).toBe(false);
    expect(relayCallInFrame(hub, HOST, offer(e.id), get)).toBe(false);
    expect(hostSock.sent).toHaveLength(0);
    expect(fanSock.sent).toHaveLength(0);
  });

  it("removal stops the very next frame; strangers and junk drop; ping is swallowed", () => {
    const e = store.create({ streamId: STREAM, hostUserId: HOST, fanUserId: FAN, fanName: "Fan" });
    store.apply(e.id, "accept");
    store.apply(e.id, "remove");
    expect(relayCallInFrame(hub, FAN, offer(e.id), get)).toBe(false);
    expect(relayCallInFrame(hub, HOST, offer(e.id), get)).toBe(false);

    const e2 = store.create({ streamId: STREAM, hostUserId: HOST, fanUserId: FAN, fanName: "Fan" });
    store.apply(e2.id, "accept");
    expect(relayCallInFrame(hub, FAN2, offer(e2.id), get)).toBe(false);
    expect(relayCallInFrame(hub, FAN, "not json", get)).toBe(false);
    expect(relayCallInFrame(hub, FAN, JSON.stringify({ type: "call.signal", callId: e2.id, data: { kind: "offer" } }), get)).toBe(false);
    expect(relayCallInFrame(hub, FAN, JSON.stringify({ type: "call.ping" }), get)).toBe(true);
    expect(canSignalForCallIn({ status: "accepted", fromUserId: FAN2, hostUserId: HOST, fanUserId: FAN })).toBe(false);
    expect(callInPeerOf(e2, FAN)).toBe(HOST);
    expect(callInPeerOf(e2, FAN2)).toBeNull();
  });

  it("lifecycle events reach fan + host via emitCallInEvent", () => {
    const e = store.create({ streamId: STREAM, hostUserId: HOST, fanUserId: FAN, fanName: "Fan" });
    emitCallInEvent(hub as never, e, { type: "callin.requested", request: e }, "host");
    expect(hostSock.sent).toHaveLength(1);
    expect(fanSock.sent).toHaveLength(0);
    emitCallInEvent(hub as never, e, { type: "callin.accepted", request: e });
    expect(hostSock.sent).toHaveLength(2);
    expect(fanSock.sent).toHaveLength(1);
  });
});
