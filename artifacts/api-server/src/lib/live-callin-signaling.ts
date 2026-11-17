/**
 * live-callin-signaling.ts — the transport half of fan call-in
 * signaling. This is NOT a parallel system: the socket registry is
 * the Phase-1 VideoCallHub class itself (lib/video-call-signaling.ts)
 * and frames parse through the Phase-1 contract
 * (parseCallClientFrame — same `call.signal` shape, same 32 KB cap;
 * here `callId` carries the call-in request id). The only new logic
 * is the relay RULE, which differs from a DM call's in exactly the
 * ways a call-in differs: the pair is (host, fan) instead of
 * (caller, callee), and signaling opens only while the request is
 * ACCEPTED — a waiting fan has no media channel, and a removed fan's
 * very next frame is dropped.
 */

import { VideoCallHub } from "./video-call-signaling";
import { parseCallClientFrame } from "./video-calls";
import {
  canSignalForCallIn, callInPeerOf,
  type CallInEntry, type CallInServerEvent,
} from "./live-callins";

/** The process-wide call-in hub (a Phase-1 VideoCallHub). Events the
 *  REST rail produces (requested/accepted/removed/…) and frames the
 *  WS rail relays all speak through this one instance. */
export const callInHub = new VideoCallHub();

/** Deliver a lifecycle event to the people it concerns: the fan
 *  always hears their own outcome; the host hears queue movement.
 *  Returns how many sockets took it. */
export function emitCallInEvent(
  hub: VideoCallHub,
  entry: CallInEntry,
  event: CallInServerEvent,
  audience: "fan" | "host" | "both" = "both",
): number {
  let delivered = 0;
  if (audience === "fan" || audience === "both") {
    delivered += hub.sendToUser(entry.fanUserId, event as never);
  }
  if (audience === "host" || audience === "both") {
    delivered += hub.sendToUser(entry.hostUserId, event as never);
  }
  return delivered;
}

/**
 * Relay one raw client frame for a call-in. The frame must parse
 * under the Phase-1 contract, the request must exist, the sender
 * must be one of its two participants, and the request must still
 * be accepted. Returns true when the frame reached the peer.
 * `getEntry` is injected (the store read) so this unit-tests
 * without a socket server.
 */
export function relayCallInFrame(
  hub: VideoCallHub,
  fromUserId: string,
  raw: string,
  getEntry: (requestId: string) => CallInEntry | null,
): boolean {
  const frame = parseCallClientFrame(raw);
  if (!frame) return false;
  if (frame.type === "call.ping") return true; // app-level keepalive, swallowed like Phase 1
  const entry = getEntry(frame.callId);
  if (!entry) return false;
  if (!canSignalForCallIn({
    status: entry.status,
    fromUserId,
    hostUserId: entry.hostUserId,
    fanUserId: entry.fanUserId,
  })) return false;
  const peer = callInPeerOf(entry, fromUserId);
  if (!peer) return false;
  const delivered = hub.sendToUser(peer, {
    type: "callin.signal", callId: entry.id, fromUserId, data: frame.data,
  } as never);
  return delivered > 0;
}
