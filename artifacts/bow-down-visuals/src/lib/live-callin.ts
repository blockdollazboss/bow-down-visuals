/**
 * live-callin.ts — the client half of fan call-ins to live streams
 * (Video Calls Phase 2, Stack-20 item 6). Pure where it counts, so
 * the contract unit-tests without a camera or a socket:
 *
 *   - the request DTO + server-event parser (mirror of the server
 *     brain in artifacts/api-server/src/lib/live-callins.ts)
 *   - the fan's view-state derivation: every state the watch page
 *     can show, derived in ONE place so the panel never invents a
 *     state the server didn't send (waiting / accepted / declined /
 *     removed are the server's words, rendered honestly)
 *   - the signaling socket URL
 *
 * Media rides the Phase-1 peer (lib/video-call.ts VideoCallPeer) —
 * the fan is the caller (startOutgoing once accepted), the host is
 * the callee (acceptIncoming on the fan's offer). The server never
 * sees audio or video, and no state here ever claims "connected"
 * the server hasn't backed: on-air means the host accepted, and the
 * video tile appears only when a real remote stream arrives.
 */

import type { SignalData } from "./video-call";

export type CallInStatus =
  | "waiting" | "accepted" | "declined" | "removed"
  | "cancelled" | "left" | "expired";

export interface CallInEntry {
  id: string;
  streamId: string;
  hostUserId: string;
  fanUserId: string;
  fanName: string;
  status: CallInStatus;
  muted: boolean;
  createdAt: string;
  decidedAt: string | null;
  endedAt: string | null;
}

const CALLIN_STATUSES: readonly string[] = [
  "waiting", "accepted", "declined", "removed", "cancelled", "left", "expired",
];

export function isCallInEntry(v: unknown): v is CallInEntry {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o["id"] === "string"
    && typeof o["streamId"] === "string"
    && typeof o["hostUserId"] === "string"
    && typeof o["fanUserId"] === "string"
    && typeof o["fanName"] === "string"
    && typeof o["status"] === "string" && CALLIN_STATUSES.includes(o["status"])
    && typeof o["muted"] === "boolean"
    && typeof o["createdAt"] === "string";
}

/* ── Server events ─────────────────────────────────────────────────── */

export type CallInServerEvent =
  | { type: "callin.hello"; userId: string; streamId: string }
  | { type: "callin.queue"; streamId: string; requests: CallInEntry[] }
  | { type: "callin.requested"; request: CallInEntry }
  | { type: "callin.accepted"; request: CallInEntry }
  | { type: "callin.declined"; request: CallInEntry }
  | { type: "callin.removed"; request: CallInEntry }
  | { type: "callin.cancelled"; request: CallInEntry }
  | { type: "callin.left"; request: CallInEntry }
  | { type: "callin.expired"; request: CallInEntry }
  | { type: "callin.muted"; request: CallInEntry }
  | { type: "callin.unmuted"; request: CallInEntry }
  | { type: "callin.signal"; callId: string; fromUserId: string; data: SignalData };

const REQUEST_EVENT_TYPES: readonly string[] = [
  "callin.requested", "callin.accepted", "callin.declined", "callin.removed",
  "callin.cancelled", "callin.left", "callin.expired", "callin.muted", "callin.unmuted",
];

/** Parse one raw server frame. Malformed or off-contract frames
 *  return null — the panels drop them rather than crashing a show. */
export function parseCallInServerEvent(raw: string): CallInServerEvent | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  let obj: unknown;
  try { obj = JSON.parse(raw); } catch { return null; }
  if (!obj || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  const type = o["type"];
  if (type === "callin.hello") {
    return typeof o["userId"] === "string" && typeof o["streamId"] === "string"
      ? { type, userId: o["userId"], streamId: o["streamId"] }
      : null;
  }
  if (type === "callin.queue") {
    if (typeof o["streamId"] !== "string" || !Array.isArray(o["requests"])) return null;
    const requests = (o["requests"] as unknown[]).filter(isCallInEntry);
    return { type, streamId: o["streamId"], requests };
  }
  if (typeof type === "string" && REQUEST_EVENT_TYPES.includes(type)) {
    return isCallInEntry(o["request"])
      ? { type, request: o["request"] } as CallInServerEvent
      : null;
  }
  if (type === "callin.signal") {
    if (typeof o["callId"] !== "string" || typeof o["fromUserId"] !== "string") return null;
    const data = o["data"] as Record<string, unknown> | null;
    if (!data || typeof data !== "object") return null;
    const kind = data["kind"];
    if (kind !== "offer" && kind !== "answer" && kind !== "ice") return null;
    if ((kind === "offer" || kind === "answer") && typeof data["sdp"] !== "string") return null;
    return {
      type, callId: o["callId"], fromUserId: o["fromUserId"],
      data: {
        kind,
        ...(typeof data["sdp"] === "string" ? { sdp: data["sdp"] } : {}),
        ...(kind === "ice" ? { candidate: data["candidate"] } : {}),
      },
    };
  }
  return null;
}

/** Same-origin WS URL for the call-in signaling gateway. The token
 *  is the member's session token — guests have none and the server
 *  refuses the upgrade (4401), exactly like Phase 1. */
export function buildCallInWsUrl(
  locationLike: { protocol: string; host: string },
  streamId: string,
  token: string,
): string {
  const scheme = locationLike.protocol === "https:" ? "wss:" : "ws:";
  const q = new URLSearchParams({ token }).toString();
  return `${scheme}//${locationLike.host}/api/live/${streamId}/call-ins/ws?${q}`;
}

/* ── The fan's view state ──────────────────────────────────────────── */

export type FanCallInView =
  | "hidden"     // not live, or the viewer is the host — no door at all
  | "sign-in"    // live, but guests can't call in (members only)
  | "idle"       // the request door, untouched
  | "sending"    // request in flight
  | "waiting"    // in the creator's queue
  | "on-air"     // accepted — joining / joined by video
  | "declined"
  | "removed"
  | "cancelled"
  | "expired"
  | "left"
  | "error";

/** Derive the ONE view the fan panel shows from the server's facts.
 *  `latest` is the fan's newest request on this stream (from /mine
 *  or a socket event); `active` is its waiting/accepted entry when
 *  one exists. A settled latest (declined/removed/…) shows its
 *  honest outcome until the fan asks again. */
export function fanCallInView(args: {
  isLive: boolean;
  isHost: boolean;
  signedIn: boolean;
  sending: boolean;
  failed: boolean;
  active: CallInEntry | null;
  latest: CallInEntry | null;
}): FanCallInView {
  if (!args.isLive || args.isHost) return "hidden";
  if (!args.signedIn) return "sign-in";
  if (args.active) return args.active.status === "accepted" ? "on-air" : "waiting";
  if (args.sending) return "sending";
  if (args.failed) return "error";
  if (args.latest) {
    switch (args.latest.status) {
      case "declined": return "declined";
      case "removed": return "removed";
      case "cancelled": return "cancelled";
      case "expired": return "expired";
      case "left": return "left";
      default: break;
    }
  }
  return "idle";
}

/** Queue order for the host console: waiting first (oldest first —
 *  first asked, first answered), then on-air, then settled. */
export function sortCallInQueue(requests: readonly CallInEntry[]): CallInEntry[] {
  const rank = (s: CallInStatus): number => (s === "waiting" ? 0 : s === "accepted" ? 1 : 2);
  return [...requests].sort((a, b) =>
    (rank(a.status) - rank(b.status)) || a.createdAt.localeCompare(b.createdAt));
}
