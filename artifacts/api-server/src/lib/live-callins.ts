/**
 * live-callins.ts — the pure brain + in-memory queue for fan call-ins
 * to live streams (Video Calls Phase 2, Stack-20 item 6).
 *
 * WHAT ALREADY EXISTED (and what this file deliberately does NOT
 * rebuild):
 *   - Phase 1 (lib/video-calls.ts + lib/video-call-signaling.ts):
 *     1:1 DM calls — the ICE builder (STUN + the owner's coturn relay,
 *     all-or-nothing, honest STUN-only when TURN env is unset), the
 *     32 KB signaling frame contract, and the VideoCallHub socket
 *     transport. Call-ins ride ALL of it: same ICE builder, same
 *     frame parser, same hub class (lib/live-callin-signaling.ts).
 *   - Live guests (routes/live-guests.ts + lib/live-backstage.ts):
 *     the CREATOR invites an ANONYMOUS guest by shareable link; the
 *     guest (no account, guest:true) waits backstage and the host
 *     promotes them on stage. That rail has no member identity, no
 *     fan-initiated request, and no queue — a fan asking to come on
 *     air is exactly the missing half, and it is the half built here.
 *
 * THE SHAPE: while a stream is live, a SIGNED-IN fan requests a
 * call-in. The request waits in the creator's queue. The creator
 * accepts (the fan joins by video over the Phase-1 WebRTC rails —
 * fan offers, host answers, 1:1 like a Phase-1 call), declines,
 * mutes/unmutes an on-air fan, or removes them instantly. The fan
 * can cancel a waiting request or leave once on air. A removed or
 * declined fan hears it honestly and immediately.
 *
 * PERSISTENCE: none, on purpose. Phase 1's RING state is in-memory
 * (ring timers in routes/video-calls.ts), backstage presence is
 * in-memory (lib/live-backstage.ts rooms exist exactly while peers
 * are connected), and the house pacing maps are in-memory — a
 * call-in queue is the same kind of fact: it lives only while the
 * stream is live, in this process. No migration: when the stream
 * ends or the process restarts, waiting requests are simply gone,
 * which is the truth (nobody is on air anymore). Accepted/on-air
 * state is likewise session state, mirrored to both sides over the
 * socket the moment it changes.
 *
 * ABUSE RAILS: members only (guests have no token — REST 401, WS
 * 4401, exactly like Phase 1); the host can never be queued on their
 * own stream; one active request per fan per stream; caps on the
 * waiting queue and on simultaneous on-air call-ins; waiting
 * requests expire; the route paces requests per fan on the house
 * window-limiter pattern. FREE: no credits code exists anywhere in
 * this flow — requesting, accepting and joining cost nothing.
 */

import { randomUUID } from "node:crypto";

/* ── States ────────────────────────────────────────────────────────── */

export const CALLIN_STATUSES = [
  "waiting", "accepted", "declined", "removed", "cancelled", "left", "expired",
] as const;
export type CallInStatus = (typeof CALLIN_STATUSES)[number];

const TERMINAL_CALLIN_STATUSES: readonly CallInStatus[] = [
  "declined", "removed", "cancelled", "left", "expired",
];

export function isTerminalCallInStatus(status: CallInStatus): boolean {
  return TERMINAL_CALLIN_STATUSES.includes(status);
}

/** Active = the fan still occupies a queue slot or an on-air slot. */
export function isActiveCallInStatus(status: CallInStatus): boolean {
  return status === "waiting" || status === "accepted";
}

/** How long a request may sit unanswered before it expires honestly
 *  (the fan is told, the slot frees). Long enough for a host mid-show
 *  to glance at the queue; short enough that a stale request never
 *  ambushes a later segment. */
export const CALLIN_WAITING_TTL_MS = 180_000;

/** Fans waiting in one stream's queue at once. */
export const CALLIN_QUEUE_CAP = 20;
/** Fans on air with the host at once (the host's tile sanity bound —
 *  the same 5 the backstage stage cap uses). */
export const CALLIN_ON_AIR_CAP = 5;

/* ── The request gate ──────────────────────────────────────────────── */

export type CallInGateCode =
  | "own_stream" | "stream_not_live" | "already_active" | "queue_full" | "stage_full";

interface CallInGateResult {
  allowed: boolean;
  code: CallInGateCode | null;
  message: string | null;
}

/** May this member open a request on this stream right now? Pure:
 *  the route supplies the stream truth and the store's counts. */
export function canRequestCallIn(args: {
  streamLive: boolean;
  requesterUserId: string;
  hostUserId: string;
  existingActive: CallInEntry | null;
  waitingCount: number;
}): CallInGateResult {
  if (args.requesterUserId === args.hostUserId) {
    return { allowed: false, code: "own_stream", message: "This is your own stream — you're already on air." };
  }
  if (!args.streamLive) {
    return { allowed: false, code: "stream_not_live", message: "That stream isn't live right now, so call-ins are closed." };
  }
  if (args.existingActive) {
    return {
      allowed: false, code: "already_active",
      message: args.existingActive.status === "accepted"
        ? "You're already on air on this stream."
        : "You've already asked to join this stream — you're in the queue.",
    };
  }
  if (args.waitingCount >= CALLIN_QUEUE_CAP) {
    return { allowed: false, code: "queue_full", message: "The call-in queue is full right now — try again in a bit." };
  }
  return { allowed: true, code: null, message: null };
}

/* ── State machine ─────────────────────────────────────────────────── */

export type CallInAction =
  | "accept" | "decline" | "remove" | "cancel" | "leave" | "expire";

/**
 * The one place a request settles. Returns the next status or null
 * when the action is illegal from the current status (a settled
 * request never moves again).
 *
 *   waiting  + accept  -> accepted  (host brings the fan on air)
 *   waiting  + decline -> declined  (host said no)
 *   waiting  + remove  -> removed   (host clears the queue slot)
 *   waiting  + cancel  -> cancelled (fan withdrew)
 *   waiting  + leave   -> cancelled (same door, fan wording)
 *   waiting  + expire  -> expired   (nobody answered in time)
 *   accepted + remove  -> removed   (host ends the fan's spot NOW)
 *   accepted + leave   -> left      (fan hangs up)
 */
export function transitionCallIn(status: CallInStatus, action: CallInAction): CallInStatus | null {
  if (isTerminalCallInStatus(status)) return null;
  if (status === "waiting") {
    switch (action) {
      case "accept": return "accepted";
      case "decline": return "declined";
      case "remove": return "removed";
      case "cancel": return "cancelled";
      case "leave": return "cancelled";
      case "expire": return "expired";
      default: return null;
    }
  }
  if (status === "accepted") {
    switch (action) {
      case "remove": return "removed";
      case "leave": return "left";
      default: return null;
    }
  }
  return null;
}

/** Who may perform an action: accept/decline/remove/mute belong to
 *  the HOST alone — a fan can never accept themselves (or anyone
 *  else) onto someone's stage. Cancel/leave belong to the fan whose
 *  request it is. Expire is server-driven and not gated here. */
export function callInActorMayAct(args: {
  action: CallInAction | "mute" | "unmute";
  actorUserId: string;
  hostUserId: string;
  fanUserId: string;
}): boolean {
  const { action, actorUserId, hostUserId, fanUserId } = args;
  switch (action) {
    case "accept":
    case "decline":
    case "remove":
    case "mute":
    case "unmute":
      return actorUserId === hostUserId;
    case "cancel":
    case "leave":
      return actorUserId === fanUserId;
    default:
      return false;
  }
}

/** Signaling gate (relay time, re-checked per frame like Phase 1):
 *  only the two participants of an ACCEPTED call-in may exchange
 *  SDP/ICE for it, and only while it stays accepted — a removal
 *  stops the very next frame. Mute is a media-render fact, not a
 *  signaling gate: a muted fan's frames still flow (their mic track
 *  is what goes quiet — the fan's client disables it and the host's
 *  client renders it silent). */
export function canSignalForCallIn(args: {
  status: CallInStatus;
  fromUserId: string;
  hostUserId: string;
  fanUserId: string;
}): boolean {
  if (args.status !== "accepted") return false;
  return args.fromUserId === args.hostUserId || args.fromUserId === args.fanUserId;
}

/** The peer of `userId` on a call-in — null when they are not on it. */
export function callInPeerOf(
  entry: { hostUserId: string; fanUserId: string },
  userId: string,
): string | null {
  if (entry.hostUserId === userId) return entry.fanUserId;
  if (entry.fanUserId === userId) return entry.hostUserId;
  return null;
}

/* ── Entries + the in-memory store ─────────────────────────────────── */

export interface CallInEntry {
  id: string;
  streamId: string;
  hostUserId: string;
  fanUserId: string;
  /** The fan's display name at request time (profile name, or the
   *  route's honest generic — never invented). */
  fanName: string;
  status: CallInStatus;
  /** Host-held mute: true while the host has muted this fan. The
   *  fan's client disables their mic on this signal and the host's
   *  client renders the tile silent — both sides see the state. */
  muted: boolean;
  createdAt: string;
  decidedAt: string | null;
  endedAt: string | null;
}

export function callInDto(e: CallInEntry): CallInEntry {
  return { ...e };
}

/**
 * The queue store: streamId -> (requestId -> entry). Settled entries
 * are kept while the stream's map lives so a fan polling after a
 * decline/removal still reads their honest outcome; the whole map
 * for a stream is dropped by closeStream() when the host's console
 * or a read finds the stream ended, and waiting entries expire on
 * touch (sweepStream) exactly like Phase 1's stale rings settle on
 * read. Process-local by design (see the header).
 */
export class CallInStore {
  private byStream = new Map<string, Map<string, CallInEntry>>();

  private mapFor(streamId: string): Map<string, CallInEntry> {
    let m = this.byStream.get(streamId);
    if (!m) { m = new Map(); this.byStream.set(streamId, m); }
    return m;
  }

  /** Expire stale waiting entries for one stream. Returns the
   *  entries that just expired (the route fans the event out). */
  sweepStream(streamId: string, nowMs: number): CallInEntry[] {
    const m = this.byStream.get(streamId);
    if (!m) return [];
    const expired: CallInEntry[] = [];
    for (const e of m.values()) {
      if (e.status !== "waiting") continue;
      if (nowMs - new Date(e.createdAt).getTime() > CALLIN_WAITING_TTL_MS) {
        e.status = "expired";
        e.endedAt = new Date(nowMs).toISOString();
        expired.push(e);
      }
    }
    return expired;
  }

  create(args: {
    streamId: string; hostUserId: string; fanUserId: string; fanName: string; nowMs?: number;
  }): CallInEntry {
    const now = new Date(args.nowMs ?? Date.now());
    const entry: CallInEntry = {
      id: randomUUID(),
      streamId: args.streamId,
      hostUserId: args.hostUserId,
      fanUserId: args.fanUserId,
      fanName: args.fanName,
      status: "waiting",
      muted: false,
      createdAt: now.toISOString(),
      decidedAt: null,
      endedAt: null,
    };
    this.mapFor(args.streamId).set(entry.id, entry);
    return entry;
  }

  get(streamId: string, requestId: string): CallInEntry | null {
    return this.byStream.get(streamId)?.get(requestId) ?? null;
  }

  getById(requestId: string): CallInEntry | null {
    for (const m of this.byStream.values()) {
      const e = m.get(requestId);
      if (e) return e;
    }
    return null;
  }

  /** Every entry for a stream, oldest first (queue order). */
  listForStream(streamId: string): CallInEntry[] {
    const m = this.byStream.get(streamId);
    if (!m) return [];
    return [...m.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** The fan's own entries on a stream, newest first. */
  listForFan(streamId: string, fanUserId: string): CallInEntry[] {
    return this.listForStream(streamId)
      .filter((e) => e.fanUserId === fanUserId)
      .reverse();
  }

  activeForFan(streamId: string, fanUserId: string): CallInEntry | null {
    return this.listForStream(streamId)
      .find((e) => e.fanUserId === fanUserId && isActiveCallInStatus(e.status)) ?? null;
  }

  waitingCount(streamId: string): number {
    return this.listForStream(streamId).filter((e) => e.status === "waiting").length;
  }

  onAirCount(streamId: string): number {
    return this.listForStream(streamId).filter((e) => e.status === "accepted").length;
  }

  /** Apply a state-machine action; returns the updated entry or
   *  null when the transition is illegal / the entry is gone. */
  apply(requestId: string, action: CallInAction, nowMs?: number): CallInEntry | null {
    const entry = this.getById(requestId);
    if (!entry) return null;
    const next = transitionCallIn(entry.status, action);
    if (!next) return null;
    const now = new Date(nowMs ?? Date.now()).toISOString();
    entry.status = next;
    if (next === "accepted") entry.decidedAt = now;
    if (isTerminalCallInStatus(next)) entry.endedAt = now;
    if (next === "declined") entry.decidedAt = now;
    return entry;
  }

  setMuted(requestId: string, muted: boolean): CallInEntry | null {
    const entry = this.getById(requestId);
    if (!entry || entry.status !== "accepted") return null;
    entry.muted = muted;
    return entry;
  }

  /** The stream ended (or its map must go): settle everything still
   *  active as expired/left-truth — waiting reads expired, on-air
   *  reads left — and drop the map. Returns the settled entries. */
  closeStream(streamId: string, nowMs?: number): CallInEntry[] {
    const m = this.byStream.get(streamId);
    if (!m) return [];
    const settled: CallInEntry[] = [];
    for (const e of m.values()) {
      if (e.status === "waiting") { e.status = "expired"; e.endedAt = new Date(nowMs ?? Date.now()).toISOString(); settled.push(e); }
      else if (e.status === "accepted") { e.status = "left"; e.endedAt = new Date(nowMs ?? Date.now()).toISOString(); settled.push(e); }
    }
    this.byStream.delete(streamId);
    return settled;
  }

  streamIds(): string[] {
    return [...this.byStream.keys()];
  }
}

/** The process-wide store the routes share. */
export const callInStore = new CallInStore();

/* ── Server events (over the Phase-1 hub transport) ────────────────── */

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
  | { type: "callin.signal"; callId: string; fromUserId: string; data: { kind: "offer" | "answer" | "ice"; sdp?: string; candidate?: unknown } };
