import express, { Router, type Request, type Response } from "express";
import fs from "node:fs";
import { z } from "zod";
import { eq, and, desc, lt, inArray } from "drizzle-orm";
import {
  db,
  liveStreamsTable,
  liveViewerSamplesTable,
  creatorProfilesTable,
  generatedClipsTable,
  liveShopProductsTable,
  liveShopStreamsTable,
  LIVE_SHOPPING_FEE_BPS,
  type LiveStream,
  type CreatorProfile,
  type LiveIngestKey,
} from "@workspace/db";
import { serializeProduct, reconcileStaleShopSessions } from "./live-shopping";
import { isCheckoutTestMode } from "../lib/stripe-checkout";
import { requireAuth } from "../middlewares/require-auth";
import { verifyAccessToken } from "../lib/live-ws";
import {
  isTicketed,
  ticketDoorInfo,
  countActiveTickets,
  canEnterStream,
  mintPlaybackToken,
  verifyPlaybackToken,
  type TicketDoorInfo,
} from "../lib/live-tickets";
import { LIVE_TICKET_MIN_VB, LIVE_TICKET_MAX_VB, LIVE_TICKET_MAX_CAPACITY } from "../lib/live-config";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { isUniqueViolation } from "../lib/pg-errors";
import {
  createLiveInput,
  deleteLiveInput,
  playbackUrlsFromWhip,
  StreamNotConfiguredError,
  StreamProviderError,
} from "../lib/cloudflare-stream";
import { selectedLiveTransport, isLiveTransportReady } from "../lib/live-config";
import { closeBackstage } from "../lib/live-backstage";
import { expireQueuedRequests } from "../lib/song-requests";
import { clearNowPlaying } from "../lib/now-playing";
import {
  drizzleCreatorClassStore,
  getClassRoster,
  isClassStream,
  listClassReplayAsCourse,
} from "../lib/creator-classes";
import {
  drizzleAutoHighlightsStore,
  generateHighlightProposals,
} from "../lib/auto-highlights";
import { stopAllRelays } from "../lib/multistream";
import { stageManagerViewerFollowUp } from "./live-chat";
import { attemptFanOut } from "../lib/fanout";
import { fanOutGoLiveAlerts } from "../lib/live-alerts";
import {
  initRtmpIngest,
  getIngestKeyRow,
  getOrCreateIngestKey,
  regenerateIngestKey,
  revokeIngestKey,
  setIngestStreamTitle,
  dropIngestConnectionsForUser,
  ingestUrlFor,
  rtmpIngestConfig,
} from "../lib/rtmp-ingest";
import {
  initOwnServerLive,
  beginSession,
  hasSession,
  activeSessionCount,
  ownServerConfig,
  acceptChunk,
  endSession as endOwnServerSession,
  finalizeRecording,
  isLiveFileName,
  liveFilePath,
  liveFileContentType,
  LiveIngestError,
  type StallReason,
} from "../lib/own-server-live";

/* ── Go Live — native on-site broadcasts ───────────────────────────────────
   The stream studio (a tab in the /go-live hub) publishes the creator's
   processed camera feed straight from the browser; viewers watch on
   /live/:id. Sessions live in live_streams (migration 0129) — NOT
   discord_streams, whose rows are schedule/announce records for Discord
   webhook posts.

   The publish transport is selected by env (LIVE_TRANSPORT, see
   lib/live-config) and the studio learns the selection from /status:
   - "own" (default): the site's own service carries the stream — the
     browser POSTs short recording chunks to the ingest endpoint, the
     own-server-live engine remuxes them into a live HLS feed, and the
     same chunk stream becomes the replay. No external keys, no
     per-minute bill; ready unless LIVE_OWN_SERVER=off.
   - "cloudflare": WHIP/WebRTC via Cloudflare Stream (WHEP playback,
     HLS URL as fallback). Credentials (CLOUDFLARE_ACCOUNT_ID /
     CLOUDFLARE_STREAM_TOKEN) arrive via env; until they do, create
     answers an honest 503 STREAM_NOT_CONFIGURED — never a fake success.

   Endpoints:
   GET    /live-streams/status          (auth)  → { configured, transport, live_stream }
   POST   /live-streams                 (auth)  → create session → 201 { stream (owner DTO) }
   POST   /live-streams/:id/end         (auth, owner) → end session (idempotent)
   POST   /live-streams/:id/vod         (auth, owner) → register the browser-recorded VOD
   POST   /live-streams/:id/ingest/segment (auth, owner) → own-server media chunk in
   GET    /live-streams/ingest-key      (auth)  → RTMP ingest key status (never the key)
   POST   /live-streams/ingest-key/reveal (auth) → mints + shows the key ONCE (creates on first ask; an existing key is never re-shown)
   POST   /live-streams/ingest-key/regenerate (auth) → new key; the old one dies at once
   POST   /live-streams/ingest-key/revoke (auth) → key dies + live encoder dropped
   PATCH  /live-streams/ingest-key      (auth)  → standing title for encoder-started streams
   GET    /live-streams/:id/hls/:file   (public) → own-server live playlist/segments
   GET    /live-streams/live            (public) → the "Live now" rail list
   GET    /live-streams/profile/:slug   (public) → that creator's live stream, if any
   GET    /live-streams/:id             (public) → watch-page DTO
   POST   /live-streams/:id/heartbeat   (public) → viewer presence → { viewer_count }

   Going live is FREE at launch: no credit charge exists for
   broadcasting (any running cost is the site's; a streamer charge is an
   owner ruling for later, not something this code invents).

   Ticketed live (Wave 4 #31): create accepts ticket_price_vb +
   ticket_capacity — the creator sells entry to the show. The door is
   enforced HERE at the watch surfaces (the DTO withholds playback and
   the replay from non-entrants; the HLS plane requires the signed
   playback token the entitled DTO carries; the heartbeat counts only
   entitled presence) and at the room surfaces in live-chat/live-tips
   through the one predicate, lib/live-tickets canEnterStream. Buying
   lives in routes/live-tickets.ts. The public rail and profile
   surfaces show the door (price, seats) but never playback.

   No status webhook: the provider's live-input notifications are
   configured account-wide in its dashboard and carry no per-stream secret
   we can verify, so lifecycle is driven by our own create/end calls plus
   WHIP session state. A creator who closes the tab mid-stream reconciles
   two ways: the studio resumes/ends via /status, and reads lazily end any
   "live" row older than MAX_LIVE_MS (12h). */

const router = Router();

const MAX_LIVE_MS = 12 * 60 * 60 * 1000;
const VIEWER_TTL_MS = 45_000;

/* ── Viewer presence (in-memory; the API runs as a single instance) ──────
   The watch page heartbeats every ~15s with a random session id. Counts
   are real presence, pruned lazily on read; the peak is persisted to the
   row when it grows. Exported for tests.

   Count integrity (W4): a session id is client-chosen and the
   heartbeat is unauthenticated, so without a bound one script could
   mint "viewers" forever — and the inflated figure would persist as
   the stream's peak and feed its summary. Presence therefore counts
   at most MAX_COUNTED_SESSIONS_PER_IP distinct sessions per source
   IP per stream: far above any real household's tabs, far below a
   minting script's output. Sessions recorded without an IP (internal
   callers, tests) always count. */
export const MAX_COUNTED_SESSIONS_PER_IP = 8;

interface ViewerPresence {
  seenAt: number;
  ip: string | null;
}

const viewersByStream = new Map<string, Map<string, ViewerPresence>>();

/* Throttle for persisted viewer samples (summary averages). */
const VIEWER_SAMPLE_MS = 20_000;
const lastViewerSampleAt = new Map<string, number>();

export function touchViewer(
  streamId: string,
  sessionId: string,
  now: number = Date.now(),
  ip: string | null = null,
): number {
  let sessions = viewersByStream.get(streamId);
  if (!sessions) {
    sessions = new Map();
    viewersByStream.set(streamId, sessions);
  }
  sessions.set(sessionId, { seenAt: now, ip });
  return countViewers(streamId, now);
}

export function countViewers(streamId: string, now: number = Date.now()): number {
  const sessions = viewersByStream.get(streamId);
  if (!sessions) return 0;
  for (const [sessionId, presence] of sessions) {
    if (now - presence.seenAt > VIEWER_TTL_MS) sessions.delete(sessionId);
  }
  if (sessions.size === 0) {
    viewersByStream.delete(streamId);
    return 0;
  }
  const perIp = new Map<string, number>();
  let count = 0;
  for (const presence of sessions.values()) {
    if (!presence.ip) {
      count += 1;
      continue;
    }
    const n = (perIp.get(presence.ip) ?? 0) + 1;
    perIp.set(presence.ip, n);
    if (n <= MAX_COUNTED_SESSIONS_PER_IP) count += 1;
  }
  return count;
}

function clearViewers(streamId: string): void {
  viewersByStream.delete(streamId);
  /* The viewer-sample throttle entry dies with the stream (Flag S-4:
     lastViewerSampleAt otherwise only ever grew, one entry per stream
     ever run). */
  lastViewerSampleAt.delete(streamId);
}

export function __resetViewerTracker(): void {
  viewersByStream.clear();
}

/* ── DTOs (explicit, snake_case — the house API shape) ──────────────────── */

interface LiveCreatorDto {
  id: string;
  slug: string;
  display_name: string;
  avatar_url: string | null;
}

/* ── Multistream destinations ─────────────────────────────────────────────
   Every broadcast carries where it's headed: a list of { platform, label,
   status }. V1 implements exactly one destination — the site itself —
   and the normalizer enforces that honestly: whatever a client sends,
   the site entry comes first with status "active", and any other
   platform is stored "pending" (or "off" if it arrived off), never
   "active". When fan-out ships, the fan-out worker flips its entries
   live and the publisher (transport.ts) is where they plug in. */
type StreamDestinationStatus = "active" | "pending" | "off" | "live" | "error" | "ended";
interface StreamDestinationDto {
  platform: string;
  label: string;
  status: StreamDestinationStatus;
  /** Why a destination is in 'error' (or why fan-out can't run) — the
   *  honest reason the UI shows, written by the fan-out worker. */
  error_reason?: string | null;
  /** A stream key is saved for this destination (the key itself is
   *  NEVER in any DTO — this boolean is all a client ever learns). */
  has_key?: boolean;
  /** Save a recording of the stream on this destination (preference). */
  save_recording: boolean;
  /** Where this destination's recording lives after the stream (null until known). */
  vod_url: string | null;
  /**
   * The recording outcome once it's actually known: "saved" is written
   * by the flow that saved it (for the site, the /vod registration);
   * null means not known — never guessed at read time.
   */
  vod_state: "saved" | "not_saved" | null;
}

export const SITE_DESTINATION: StreamDestinationDto = {
  platform: "site",
  label: "Your profile",
  status: "active",
  save_recording: true,
  vod_url: null,
  vod_state: null,
};

type RawDestination = {
  platform?: unknown;
  label?: unknown;
  status?: unknown;
  save_recording?: unknown;
  vod_url?: unknown;
  vod_state?: unknown;
  error_reason?: unknown;
  has_key?: unknown;
};

const DESTINATION_STATUSES: StreamDestinationStatus[] = ["active", "pending", "off", "live", "error", "ended"];
function readStatus(v: unknown): StreamDestinationStatus {
  return typeof v === "string" && (DESTINATION_STATUSES as string[]).includes(v)
    ? (v as StreamDestinationStatus)
    : "pending";
}

function destinationOutcome(
  e: RawDestination,
): Pick<StreamDestinationDto, "save_recording" | "vod_url" | "vod_state"> &
  Partial<Pick<StreamDestinationDto, "error_reason" | "has_key">> {
  // error_reason / has_key keys are OMITTED entirely when there is
  // nothing to report — the destinations shape stays exactly the
  // pre-fan-out one for streams that never fanned out.
  const out: ReturnType<typeof destinationOutcome> = {
    save_recording: typeof e.save_recording === "boolean" ? e.save_recording : true,
    vod_url: typeof e.vod_url === "string" ? e.vod_url : null,
    vod_state: e.vod_state === "saved" || e.vod_state === "not_saved" ? e.vod_state : null,
  };
  if (typeof e.error_reason === "string" && e.error_reason) out.error_reason = e.error_reason;
  if (e.has_key === true) out.has_key = true;
  return out;
}

function normalizeDestinations(raw: unknown): StreamDestinationDto[] {
  const entries: RawDestination[] = Array.isArray(raw)
    ? raw.filter((e): e is RawDestination => !!e && typeof e === "object")
    : [];
  // The site entry leads, always active; a stored site entry contributes
  // its recording preference + outcome (label stays our canonical name).
  const rawSite = entries.find(
    (e) => typeof e.platform === "string" && e.platform.trim().toLowerCase() === "site",
  );
  const out: StreamDestinationDto[] = [
    { ...SITE_DESTINATION, ...(rawSite ? destinationOutcome(rawSite) : {}) },
  ];
  const seen = new Set<string>(["site"]);
  for (const e of entries) {
    if (typeof e.platform !== "string" || !e.platform.trim()) continue;
    const platform = e.platform.trim().toLowerCase();
    if (seen.has(platform)) continue;
    seen.add(platform);
    out.push({
      platform,
      label: typeof e.label === "string" && e.label.trim() ? e.label.trim() : platform,
      status: readStatus(e.status),
      ...destinationOutcome(e),
    });
  }
  return out;
}

/**
 * What a CLIENT may request at create time: the site entry plus
 * pending/off wishes. A client can never mint "live"/"error"/"ended"
 * — those are written only by the fan-out worker (setDestinationStatus).
 */
function sanitizeRequestedDestinations(raw: unknown): StreamDestinationDto[] {
  return normalizeDestinations(raw).map((d) =>
    d.platform === "site" ? d : { ...d, status: d.status === "off" ? ("off" as const) : ("pending" as const) },
  );
}

/** Server-side destination transition (fan-out worker, stream end). */

/** At stream end: relays stop and any 'live' destination honestly ends. */
export async function closeOutDestinations(streamId: string): Promise<void> {
  stopAllRelays(streamId);
  const rows = await db.select().from(liveStreamsTable).where(eq(liveStreamsTable.id, streamId)).limit(1);
  const row = rows[0];
  if (!row) return;
  const destinations = normalizeDestinations(row.destinations).map((d) =>
    d.status === "live" ? { ...d, status: "ended" as const, error_reason: null } : d,
  );
  await db
    .update(liveStreamsTable)
    .set({ destinations, updated_at: new Date() })
    .where(eq(liveStreamsTable.id, streamId));
}

export interface LiveStreamDto {
  id: string;
  title: string;
  status: string;
  /** Honest source label: 'camera' (browser studio) | 'rtmp'
   *  (external encoder). Everything else about the stream — chat,
   *  playback, fan-out — is identical either way. */
  source: string;
  /** Which stage carries the stream: 'own-server' | 'cloudflare-stream'.
   *  Public surfaces need it for honest replay copy — an own-server
   *  replay is saved by the server after the end, a provider replay
   *  arrives from the broadcaster's own recording (or doesn't). */
  provider: string;
  started_at: string | null;
  ended_at: string | null;
  viewer_count: number;
  peak_viewers: number;
  vod_url: string | null;
  destinations: StreamDestinationDto[];
  creator: LiveCreatorDto | null;
  playback: { whep_url: string | null; hls_url: string | null } | null;
  /** Ticketed live (Wave 4 #31): the public door facts (price, seats)
   *  when this stream sells entry; null for a free stream. Door facts
   *  are public — playback is what a ticket buys, and playback below
   *  is present only for viewers entitled to enter (see
   *  resolveStreamAccess). */
  ticket: TicketDoorInfo | null;
  /** Creator Classes (#153): this stream runs as a class (a ticket IS
   *  the enrollment), and — once the replay has registered and been
   *  listed — the course product it became. Null until then. */
  is_class: boolean;
  class_course_product_id: string | null;
  /** Whether the viewer this DTO was built for may enter (ticket
   *  holder, owner, or channel moderator; every viewer of a free
   *  stream). List surfaces build DTOs with no viewer — a ticketed
   *  stream reads false there even though its door facts show. */
  viewer_ticket: boolean;
  /** Signed own-server playback token, minted for an entitled viewer
   *  of a ticketed stream (the HLS plane requires it). Null for free
   *  streams and for viewers without entry. */
  playback_token: string | null;
}

export interface LiveStreamOwnerDto extends LiveStreamDto {
  whip_url: string | null;
}

function iso(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function toCreatorDto(profile: CreatorProfile | null | undefined): LiveCreatorDto | null {
  if (!profile) return null;
  return {
    id: profile.id,
    slug: profile.slug,
    display_name: profile.displayName,
    avatar_url: profile.avatarUrl ?? null,
  };
}

/** One viewer's entry standing for one stream (ticketed live, #31).
 *  Built by resolveStreamAccess; the DTO builder below is the single
 *  place door standing turns into what a response may carry: no
 *  entry, no playback URLs, no replay URL — on every surface that
 *  uses this builder, lists included. */
interface StreamAccess {
  door: TicketDoorInfo | null;
  entitled: boolean;
  playbackToken: string | null;
}

export function toStreamDto(
  row: LiveStream,
  profile: CreatorProfile | null | undefined,
  liveViewerCount?: number,
  access?: StreamAccess,
): LiveStreamDto {
  const isLive = row.status === "live";
  const ticketed = isTicketed(row);
  // No access context supplied (internal/test callers): a ticketed
  // stream is treated as seen by the public — door facts with a zero
  // count, no entry. Route handlers always resolve real access.
  const acc: StreamAccess = access ?? {
    door: ticketed ? ticketDoorInfo(row, 0) : null,
    entitled: !ticketed,
    playbackToken: null,
  };
  const urls = !isLive || (ticketed && !acc.entitled)
    ? { whep_url: null, hls_url: null }
    : row.provider === "own-server"
      ? {
          whep_url: null,
          hls_url: `/api/live-streams/${row.id}/hls/playlist.m3u8${ticketed && acc.playbackToken ? `?t=${acc.playbackToken}` : ""}`,
        }
      : playbackUrlsFromWhip(row.whip_url);
  /* The door covers EVERY copy of the replay URL: the site
     destination carries the same URL the stream row does (written
     by registerStreamVod), so a non-entitled DTO must scrub it
     there too — before W4 the destination copy leaked the paid
     replay to anyone who fetched the DTO. vod_state stays: that a
     replay EXISTS is a door fact, like the price. */
  const destinations = normalizeDestinations(row.destinations).map((d) =>
    ticketed && !acc.entitled ? { ...d, vod_url: null } : d,
  );
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    source: row.ingest_source ?? "camera",
    provider: row.provider,
    started_at: iso(row.started_at),
    ended_at: iso(row.ended_at),
    viewer_count: isLive ? Math.max(liveViewerCount ?? 0, 0) : 0,
    peak_viewers: row.peak_viewers ?? 0,
    // A ticket buys the show; the replay is the show. An ended
    // ticketed stream's recording stays behind the same door (the
    // Paid Series precedent: purchased content stays gated).
    vod_url: ticketed && !acc.entitled ? null : (row.vod_url ?? null),
    destinations,
    creator: toCreatorDto(profile),
    playback: isLive && (urls.whep_url || urls.hls_url) ? urls : null,
    ticket: acc.door,
    is_class: row.is_class === true,
    class_course_product_id: row.class_course_product_id ?? null,
    viewer_ticket: acc.entitled,
    playback_token: acc.playbackToken,
  };
}

function toOwnerDto(
  row: LiveStream,
  profile: CreatorProfile | null | undefined,
  liveViewerCount?: number,
  access?: StreamAccess,
): LiveStreamOwnerDto {
  return { ...toStreamDto(row, profile, liveViewerCount, access), whip_url: row.whip_url ?? null };
}

/** Resolve one viewer's door standing for a stream. Free streams
 *  short-circuit (no ticket queries, the pre-#31 behavior exactly). */
async function resolveStreamAccess(row: LiveStream, viewerId: string | null): Promise<StreamAccess> {
  if (!isTicketed(row)) return { door: null, entitled: true, playbackToken: null };
  const sold = await countActiveTickets(row.id);
  const entitled = await canEnterStream(row, viewerId);
  return {
    door: ticketDoorInfo(row, sold),
    entitled,
    playbackToken: entitled && viewerId ? mintPlaybackToken(row.id, viewerId) : null,
  };
}

/** The owner always holds entry to their own stream. */
async function resolveOwnerAccess(row: LiveStream): Promise<StreamAccess> {
  return resolveStreamAccess(row, row.user_id);
}

/** Optional viewer identity for the public watch surfaces: a Bearer
 *  token, when one arrives and verifies (the same verification the
 *  chat socket uses), names the viewer; anything else is a guest.
 *  Never rejects — a guest is a legitimate watch-page visitor; the
 *  door decides what a guest may see. */
export async function optionalViewerId(req: Request): Promise<string | null> {
  const header = req.headers["authorization"];
  if (!header?.startsWith("Bearer ")) return null;
  const verified = await verifyAccessToken(header.slice(7)).catch(() => null);
  return verified?.userId ?? null;
}

/* ── DB helpers ─────────────────────────────────────────────────────────── */

async function getProfileByUserId(userId: string): Promise<CreatorProfile | null> {
  const rows = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}

async function getProfileById(id: string): Promise<CreatorProfile | null> {
  const rows = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.id, id))
    .limit(1);
  return rows[0] ?? null;
}

async function getProfileBySlug(slug: string): Promise<CreatorProfile | null> {
  const rows = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.slug, slug))
    .limit(1);
  return rows[0] ?? null;
}

/* live_streams.id is a Postgres uuid column: binding a non-UUID string
   (a title slug, a truncated link) makes Postgres raise 22P02, which
   the handlers' generic catch dressed up as a 500 "on our end" error —
   for an address that simply doesn't exist. The id shape is checked
   before the query (same guard shape as lib/order-bumps), so every
   caller takes its honest not-found branch instead. */
const STREAM_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function getStreamById(id: string): Promise<LiveStream | null> {
  if (!STREAM_ID_SHAPE.test(id)) return null;
  const rows = await db
    .select()
    .from(liveStreamsTable)
    .where(eq(liveStreamsTable.id, id))
    .limit(1);
  return rows[0] ?? null;
}

async function getLiveStreamForUser(userId: string): Promise<LiveStream | null> {
  const rows = await db
    .select()
    .from(liveStreamsTable)
    .where(and(eq(liveStreamsTable.user_id, userId), eq(liveStreamsTable.status, "live")))
    .limit(1);
  return rows[0] ?? null;
}

async function getLiveStreamForProfile(profileId: string): Promise<LiveStream | null> {
  const rows = await db
    .select()
    .from(liveStreamsTable)
    .where(and(eq(liveStreamsTable.profile_id, profileId), eq(liveStreamsTable.status, "live")))
    .limit(1);
  return rows[0] ?? null;
}

async function endStreamRow(row: LiveStream, finalViewerCount: number): Promise<LiveStream> {
  /* Ending a stream closes its backstage too (guest invites +
     greenroom, 0202): sockets are told and dropped here; the guest
     sessions themselves stay on record but every guest call checks
     the stream's status, so the passes are dead from this moment. */
  closeBackstage(row.id, "The stream has ended.");
  /* Song Requests (N18): a stream ending closes its request queue —
     every still-queued request expires and its tip is refunded in
     full on the house rails (lib/song-requests). Best-effort: a queue
     failure (incl. the table not yet migrated) never blocks the end. */
  await expireQueuedRequests(row.id).catch((err) =>
    logger.warn({ err, streamId: row.id }, "live-streams end: song-request queue close-out failed (stream still ends)"),
  );
  /* Now Playing (stack900 D3): an ended stream has nothing playing —
     clear the overlay feed's row with the close-out. Best-effort,
     same as the queue: a feed failure never blocks the end. */
  await clearNowPlaying(row.id).catch((err) =>
    logger.warn({ err, streamId: row.id }, "live-streams end: now-playing clear failed (stream still ends)"),
  );
  const now = new Date();
  const updated = await db
    .update(liveStreamsTable)
    .set({
      status: "ended",
      ended_at: now,
      viewer_count: 0,
      peak_viewers: Math.max(row.peak_viewers ?? 0, finalViewerCount),
      updated_at: now,
    })
    .where(eq(liveStreamsTable.id, row.id))
    .returning();
  return updated[0] ?? { ...row, status: "ended", ended_at: now };
}

/* An own-server row whose engine session is GONE is just as dead as
   a 12h row: sessions live only in this process's memory, so a
   restart the boot pass hasn't run for yet, or a stall close-out
   whose row update failed, leaves the same corpse — publicly "live",
   ingest answering 409 forever. A real session begins synchronously
   inside create/publish, so absence past a short grace is never a
   mid-start state. */
const SESSION_ABSENT_GRACE_MS = 120_000;

function ownServerSessionGone(row: LiveStream, nowMs: number): boolean {
  if (row.provider !== "own-server") return false;
  if (hasSession(row.id)) return false;
  const started =
    row.started_at instanceof Date ? row.started_at.getTime() : Date.parse(String(row.started_at));
  return Number.isFinite(started) && nowMs - started > SESSION_ABSENT_GRACE_MS;
}

/** A "live" row older than MAX_LIVE_MS is a zombie (tab closed, WHIP long
 *  gone) — and so is an own-server row whose ingest session is gone.
 *  End either lazily wherever it's read so the rail never lies. */
async function reconcileStale(row: LiveStream): Promise<LiveStream> {
  if (row.status !== "live") return row;
  const started = row.started_at instanceof Date ? row.started_at.getTime() : Date.parse(String(row.started_at));
  const tooOld = Number.isFinite(started) && Date.now() - started > MAX_LIVE_MS;
  const sessionGone = ownServerSessionGone(row, Date.now());
  if (!tooOld && !sessionGone) return row;
  clearViewers(row.id);
  const ended = await endStreamRow(row, 0);
  /* Ending a stream ALWAYS closes out its destinations (stops the
     fan-out relays, marks them ended) — the stale paths used to skip
     this, leaving relays running against a dead stream (Flag S-3). */
  await closeOutDestinations(row.id).catch(() => undefined);
  /* A session-gone row can still hold media on disk (the stall
     handler ends the engine session even when its own row update
     failed): finalize it, so the partial show becomes the replay —
     or an honest not_saved — instead of silence. */
  if (sessionGone) void finalizeOwnServerStream(row);
  return ended;
}

async function sweepStaleLive(): Promise<void> {
  const cutoff = new Date(Date.now() - MAX_LIVE_MS);
  const stale = await db
    .select({ id: liveStreamsTable.id })
    .from(liveStreamsTable)
    .where(and(eq(liveStreamsTable.status, "live"), lt(liveStreamsTable.started_at, cutoff)));
  if (stale.length === 0) return;
  await db
    .update(liveStreamsTable)
    .set({ status: "ended", ended_at: new Date(), viewer_count: 0, updated_at: new Date() })
    .where(and(eq(liveStreamsTable.status, "live"), lt(liveStreamsTable.started_at, cutoff)));
  for (const s of stale) {
    clearViewers(s.id);
    await closeOutDestinations(s.id).catch(() => undefined);
    /* N18: the bulk stale-end bypasses endStreamRow, so close the
       request queue (and refund unplayed tips) here too. */
    await expireQueuedRequests(s.id).catch(() => undefined);
    /* D3: same bypass, same duty — clear the now-playing row. */
    await clearNowPlaying(s.id).catch(() => undefined);
  }
}

/* ── Boot recovery ────────────────────────────────────────────────────────
   Own-server ingest sessions live only in the process's memory, so
   EVERY own-server row still marked "live" when a fresh process
   boots is a stream the previous process left behind (deploy,
   watchdog restart, crash): publicly live, its ingest dead, its
   broadcaster blocked by ALREADY_LIVE, for up to the 12h lazy
   reconcile. End them all at boot with the full close-out — and run
   the finalize, so a master that reached the disk still becomes the
   replay (or an honest not_saved) instead of vanishing with the
   session directory. A second pass finishes the VOD outcome for
   rows that ended cleanly but whose finalize died with the process
   mid-upload: ended, no replay, no outcome recorded. Cloudflare
   rows are NOT touched — their sessions live at the provider and
   survive our restart. Wired in index.ts with the other recoveries. */
export async function recoverInterruptedLiveStreams(): Promise<void> {
  const liveRows = await db
    .select()
    .from(liveStreamsTable)
    .where(eq(liveStreamsTable.status, "live"))
    .limit(100);
  for (const row of liveRows) {
    if (row.provider !== "own-server" || hasSession(row.id)) continue;
    try {
      await endStreamRow(row, 0);
      clearViewers(row.id);
      await closeOutDestinations(row.id).catch(() => undefined);
      await finalizeOwnServerStream(row);
      logger.info(
        { streamId: row.id },
        "live-streams recovery: ended a live row orphaned by the previous process",
      );
    } catch (err) {
      logger.error({ err, streamId: row.id }, "live-streams recovery: orphan close-out failed");
    }
  }
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  const endedRows = await db
    .select()
    .from(liveStreamsTable)
    .where(eq(liveStreamsTable.status, "ended"))
    .orderBy(desc(liveStreamsTable.ended_at))
    .limit(200);
  for (const row of endedRows) {
    if (row.provider !== "own-server" || row.vod_url) continue;
    if (!row.ended_at || new Date(row.ended_at).getTime() < cutoffMs) continue;
    const site = normalizeDestinations(row.destinations).find((d) => d.platform === "site");
    if (!site || site.vod_state !== null) continue;
    await finalizeOwnServerStream(row).catch((err) =>
      logger.error({ err, streamId: row.id }, "live-streams recovery: orphaned VOD finalize failed"),
    );
  }
}

/* ── VOD registration (shared by the /vod endpoint + own-server finalize) ──
   Registering a recording means: a generated_clips row the creator owns,
   the stream row pointing at it, and the site destination's recording
   outcome recorded as the fact it now is ("saved", at this URL). */
async function registerStreamVod(
  row: LiveStream,
  vodUrl: string,
): Promise<{ row: LiveStream; clipId: string | null }> {
  const clip = await db
    .insert(generatedClipsTable)
    .values({
      user_id: row.user_id,
      title: row.title,
      video_url: vodUrl,
      status: "completed",
    })
    .returning();
  const clipId = clip[0]?.id ?? null;
  const now = new Date();
  const destinations = normalizeDestinations(row.destinations).map((d) =>
    d.platform === "site" ? { ...d, vod_url: vodUrl, vod_state: "saved" as const } : d,
  );
  const updated = await db
    .update(liveStreamsTable)
    .set({ vod_url: vodUrl, vod_clip_id: clipId, destinations, updated_at: now })
    .where(eq(liveStreamsTable.id, row.id))
    .returning();
  const finalRow = updated[0] ?? row;
  /* Post-registration hooks (fire-and-forget, each exactly-once by
     its own ledger): Creator Classes lists the replay as a course
     (#153); Auto-Highlights proposes its best-3 (#172, wired in
     lib/auto-highlights). A hook failure never fails the save — the
     recording IS registered; the hooks log loudly and can re-run. */
  void listClassReplayAsCourse(drizzleCreatorClassStore, finalRow).catch((err) => {
    logger.error({ err, streamId: finalRow.id }, "live-streams: class replay listing failed");
  });
  void generateHighlightProposals(drizzleAutoHighlightsStore, finalRow).catch((err) => {
    logger.error({ err, streamId: finalRow.id }, "live-streams: auto-highlights generation failed");
  });
  return { row: finalRow, clipId };
}

/** The flip side, recorded just as honestly: the recording did not save. */
async function markSiteVodNotSaved(row: LiveStream): Promise<void> {
  const destinations = normalizeDestinations(row.destinations).map((d) =>
    d.platform === "site" ? { ...d, vod_state: "not_saved" as const } : d,
  );
  await db
    .update(liveStreamsTable)
    .set({ destinations, updated_at: new Date() })
    .where(eq(liveStreamsTable.id, row.id));
}

/* ── Own-server finalize ──────────────────────────────────────────────────
   When an own-server stream ends (cleanly via /end, or via the engine's
   stall watchdog), the media engine finishes the remux and uploads the
   raw master; the recording then registers exactly like a
   browser-uploaded one. Runs fire-and-forget off the request path — a
   long upload never holds a streamer's End Stream click hostage — and
   every failure lands as a loud log + an honest "not_saved" outcome. */
async function finalizeOwnServerStream(row: LiveStream): Promise<void> {
  try {
    await endOwnServerSession(row.id);
    const rec = await finalizeRecording(row.id, row.user_id);
    const fresh = await getStreamById(row.id);
    if (!fresh || fresh.vod_url) return;
    if (rec) {
      await registerStreamVod(fresh, rec.vodUrl);
    } else {
      await markSiteVodNotSaved(fresh).catch(() => undefined);
    }
  } catch (err) {
    logger.error({ err, streamId: row.id }, "live-streams: own-server finalize failed");
    const fresh = await getStreamById(row.id).catch(() => null);
    if (fresh && !fresh.vod_url) {
      await markSiteVodNotSaved(fresh).catch(() => undefined);
    }
  }
}

/** The engine's publisher went quiet (or hit a cap): end the row the
 *  same way /end would, then finalize whatever media exists. */
async function handleOwnServerStall(streamId: string, _reason: StallReason): Promise<void> {
  const row = await getStreamById(streamId).catch(() => null);
  if (!row) {
    await endOwnServerSession(streamId).catch(() => undefined);
    return;
  }
  if (row.status === "live") {
    const finalCount = countViewers(row.id);
    await endStreamRow(row, finalCount).catch(() => undefined);
    clearViewers(row.id);
    /* A stalled stream's fan-out relays stop here too — before this,
       only the manual /end route closed destinations out, so a relay
       could outlive its stream until the session files aged out
       (Flag S-3). */
    await closeOutDestinations(row.id).catch(() => undefined);
  }
  if (row.provider === "own-server") {
    await finalizeOwnServerStream(row);
  }
}

initOwnServerLive({
  onStall: (streamId, reason) => {
    void handleOwnServerStall(streamId, reason);
  },
});

/* ── RTMP ingest host (lib/rtmp-ingest) ───────────────────────────────────
   An accepted encoder publish lands HERE, on the same lifecycle as a
   studio go-live: same row shape (provider 'own-server'), same engine
   slot + capacity honesty, same go-live alerts, same end + finalize.
   The only differences are the honest ones: ingest_source 'rtmp',
   and the title comes from the creator's standing ingest title (an
   encoder can't type one) or "<display name> live". */

async function startRtmpIngestStream(input: {
  userId: string;
  profileId: string;
  title: string | null;
}): Promise<{ ok: true; streamId: string } | { ok: false; message: string }> {
  const transport = selectedLiveTransport();
  if (transport !== "own" || !isLiveTransportReady(transport)) {
    return { ok: false, message: "This stage isn't accepting program feeds right now." };
  }
  const profile = await getProfileById(input.profileId);
  if (!profile || profile.userId !== input.userId) {
    return { ok: false, message: "That stream key isn't tied to a creator profile." };
  }
  const existing = await getLiveStreamForUser(input.userId);
  if (existing) {
    const reconciled = await reconcileStale(existing);
    if (reconciled.status === "live") {
      return {
        ok: false,
        message: "You're already live. End that stream before your program can take the stage.",
      };
    }
  }
  if (activeSessionCount() >= ownServerConfig().maxConcurrent) {
    return {
      ok: false,
      message: "The live stage is full right now — a few creators are already on. Try again in a little while.",
    };
  }
  const title = (input.title?.trim() || `${profile.displayName} live`).slice(0, 200);
  try {
    const inserted = await db
      .insert(liveStreamsTable)
      .values({
        user_id: input.userId,
        profile_id: profile.id,
        title,
        status: "live",
        provider: "own-server",
        ingest_source: "rtmp",
        started_at: new Date(),
        provider_input_id: null,
        playback_id: null,
        whip_url: null,
        destinations: sanitizeRequestedDestinations(undefined),
      })
      .returning();
    const row = inserted[0]!;
    /* Same atomicity rule as the browser create: a begin that
       throws must not strand a live row with no session behind it. */
    let begun: ReturnType<typeof beginSession>;
    try {
      begun = beginSession(row.id);
    } catch (err) {
      await endStreamRow(row, 0).catch(() => undefined);
      logger.error(
        { err, streamId: row.id },
        "live-streams: RTMP engine session failed to start — stream ended before it began",
      );
      return { ok: false, message: "The stage couldn't start this stream." };
    }
    if (!begun.ok) {
      // Lost the capacity race between the check and the insert.
      await endStreamRow(row, 0).catch(() => undefined);
      return {
        ok: false,
        message: "The live stage is full right now — a few creators are already on. Try again in a little while.",
      };
    }
    void fanOutGoLiveAlerts(row, { displayName: profile.displayName, slug: profile.slug });
    return { ok: true, streamId: row.id };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return {
        ok: false,
        message: "You're already live. End that stream before your program can take the stage.",
      };
    }
    logger.error({ err }, "live-streams: RTMP ingest start failed");
    return { ok: false, message: "The stage couldn't start this stream." };
  }
}

/** An encoder disconnected (or was dropped): the /end lifecycle,
 *  minus the HTTP — end the row, close destinations out, finalize
 *  the recording through the same own-server path. */
async function endRtmpIngestStream(streamId: string): Promise<void> {
  const row = await getStreamById(streamId).catch(() => null);
  if (!row) {
    await endOwnServerSession(streamId).catch(() => undefined);
    return;
  }
  if (row.status === "live") {
    const finalCount = countViewers(row.id);
    await endStreamRow(row, finalCount).catch(() => undefined);
    clearViewers(row.id);
    await closeOutDestinations(row.id).catch(() => undefined);
  }
  if (row.provider === "own-server") {
    await finalizeOwnServerStream(row);
  }
}

initRtmpIngest({
  startStream: startRtmpIngestStream,
  firstMedia: (streamId) => {
    // Same trigger as the first browser chunk: fan-out starts when
    // real media does, never on a bare connect.
    void attemptFanOut(streamId);
  },
  endStream: endRtmpIngestStream,
});

/* ── Schemas ────────────────────────────────────────────────────────────── */

const createSchema = z.object({
  title: z.string().trim().min(1, "Give your stream a title").max(200),
  /* Ticketed live (Wave 4 #31): the pay-per-view door, set here at
     Go Live setup. ticket_price_vb absent/0 = a free stream; a real
     price runs LIVE_TICKET_MIN_VB..LIVE_TICKET_MAX_VB (validated in
     the handler, where the honest error copy lives). Capacity only
     means anything on a ticketed stream. */
  ticket_price_vb: z.number().int().min(0).max(LIVE_TICKET_MAX_VB).optional(),
  ticket_capacity: z.number().int().min(1).max(LIVE_TICKET_MAX_CAPACITY).nullable().optional(),
  /* Creator Classes (#153): run this ticketed stream as a class —
     enrollment rides the ticket rail; refused without a price. */
  is_class: z.boolean().optional(),
  /* Optional multistream destinations — stored normalized (site always
     first + active in v1; everything else pending/off, never faked live). */
  destinations: z
    .array(
      z.object({
        platform: z.string().trim().min(1).max(40),
        label: z.string().trim().min(1).max(80),
        status: z.enum(["active", "pending", "off"]).optional(),
        save_recording: z.boolean().optional(),
      }),
    )
    .max(8)
    .optional(),
});

const vodSchema = z.object({
  vod_url: z.string().url().max(2048),
});

const heartbeatSchema = z.object({
  session_id: z.string().min(8).max(64),
  /* Ticketed streams: the playback token from the watch DTO proves
     this presence belongs to an entitled viewer (see the heartbeat
     handler). Ignored for free streams. */
  access_token: z.string().max(512).optional(),
});

/* ── Broadcaster endpoints ──────────────────────────────────────────────── */

router.get("/live-streams/status", requireAuth, async (req: Request, res: Response) => {
  try {
    const profile = await getProfileByUserId(req.userId!);
    let live: LiveStream | null = await getLiveStreamForUser(req.userId!);
    if (live) live = await reconcileStale(live);
    const transport = selectedLiveTransport();
    res.json({
      configured: isLiveTransportReady(transport),
      transport,
      live_stream:
        live && live.status === "live"
          ? toOwnerDto(live, profile, countViewers(live.id), await resolveOwnerAccess(live))
          : null,
    });
  } catch (err) {
    logger.error({ err }, "live-streams/status failed");
    res.status(500).json({ error: "Could not check live streaming status." });
  }
});

/* The creator's own recent streams — the Live Stage desk's picker
   (#153/#166/#172 read models all key off one of the caller's
   streams). Slim rows only; registered before /live-streams/:id so
   "mine" is never captured as a stream id. */
router.get("/live-streams/mine", requireAuth, async (req: Request, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(liveStreamsTable)
      .where(eq(liveStreamsTable.user_id, req.userId!))
      .orderBy(desc(liveStreamsTable.created_at))
      .limit(20);
    res.json({
      streams: rows.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        is_class: s.is_class,
        ticket_price_vb: s.ticket_price_vb ?? null,
        class_course_product_id: s.class_course_product_id ?? null,
        has_vod: typeof s.vod_url === "string" && s.vod_url.length > 0,
        started_at: s.started_at ? new Date(s.started_at).toISOString() : null,
        ended_at: s.ended_at ? new Date(s.ended_at).toISOString() : null,
        created_at: new Date(s.created_at).toISOString(),
      })),
    });
  } catch (err) {
    logger.error({ err }, "live-streams/mine failed");
    res.status(500).json({ error: "Your streams couldn't load." });
  }
});

router.post("/live-streams", requireAuth, async (req: Request, res: Response) => {
  try {
    const transport = selectedLiveTransport();
    if (!isLiveTransportReady(transport)) {
      res.status(503).json({
        error: "Live streaming isn't switched on yet. It turns on here the moment the site owner enables it — your camera kit below still works for checking your setup.",
        code: "STREAM_NOT_CONFIGURED",
      });
      return;
    }
    const parsed = createSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Give your stream a title." });
      return;
    }
    /* The ticket door, normalized once for both transports: no price
       (or 0) = free stream, door columns stay NULL; a real price must
       clear the ticket floor, and a seat cap needs a price to cap. */
    const ticketPriceVb =
      typeof parsed.data.ticket_price_vb === "number" && parsed.data.ticket_price_vb > 0
        ? parsed.data.ticket_price_vb
        : null;
    if (ticketPriceVb !== null && ticketPriceVb < LIVE_TICKET_MIN_VB) {
      res.status(400).json({
        error: `Tickets start at ${LIVE_TICKET_MIN_VB} Visual Bucs — below that, the door costs more to run than it takes in.`,
        code: "TICKET_TOO_CHEAP",
      });
      return;
    }
    if (ticketPriceVb === null && parsed.data.ticket_capacity != null) {
      res.status(400).json({
        error: "A seat limit needs a ticket price — set the price and the limit together.",
        code: "CAPACITY_NEEDS_PRICE",
      });
      return;
    }
    /* A class IS a ticketed stream (the ticket is the enrollment) —
       a class with no price has no door and no roster. */
    const isClass = parsed.data.is_class === true;
    if (isClass && ticketPriceVb === null) {
      res.status(400).json({
        error: "A class sells seats — set a ticket price and the class runs on the same door.",
        code: "CLASS_NEEDS_TICKET",
      });
      return;
    }
    const ticketCapacity = ticketPriceVb !== null ? (parsed.data.ticket_capacity ?? null) : null;
    const profile = await getProfileByUserId(req.userId!);
    if (!profile) {
      res.status(400).json({
        error: "Create your creator profile first — your stream lives on it, and viewers follow you there.",
        code: "NO_PROFILE",
      });
      return;
    }
    const existing = await getLiveStreamForUser(req.userId!);
    if (existing) {
      const reconciled = await reconcileStale(existing);
      if (reconciled.status === "live") {
        res.status(409).json({
          error: "You're already live. End that stream before starting a new one.",
          code: "ALREADY_LIVE",
          stream: toOwnerDto(reconciled, profile, countViewers(reconciled.id), await resolveOwnerAccess(reconciled)),
        });
        return;
      }
    }

    if (transport === "own") {
      /* Own-server session: the row IS the session (no provider input to
         create) and the media engine holds a slot for it. Capacity is a
         real limit of the shared box — say so plainly when it's full. */
      if (activeSessionCount() >= ownServerConfig().maxConcurrent) {
        res.status(503).json({
          error: "The live stage is full right now — a few creators are already on. Try again in a little while.",
          code: "LIVE_CAPACITY",
        });
        return;
      }
      try {
        const inserted = await db
          .insert(liveStreamsTable)
          .values({
            user_id: req.userId!,
            profile_id: profile.id,
            title: parsed.data.title,
            status: "live",
            provider: "own-server",
            ingest_source: "camera",
            started_at: new Date(),
            provider_input_id: null,
            playback_id: null,
            whip_url: null,
            ticket_price_vb: ticketPriceVb,
            ticket_capacity: ticketCapacity,
            is_class: isClass,
            destinations: sanitizeRequestedDestinations(parsed.data.destinations),
          })
          .returning();
        const row = inserted[0]!;
        /* The row is live from this insert; the engine session is
           what makes it real. A begin that THROWS (e.g. the session
           directory can't be created) must not strand a live row
           with nothing behind it — end the row and answer honestly,
           exactly like the capacity race below. */
        let begun: ReturnType<typeof beginSession>;
        try {
          begun = beginSession(row.id);
        } catch (err) {
          await endStreamRow(row, 0).catch(() => undefined);
          logger.error(
            { err, streamId: row.id },
            "live-streams create: engine session failed to start — stream ended before it began",
          );
          res.status(503).json({
            error: "The stage couldn't start your stream — nothing went live. Give it a moment and try again.",
            code: "SESSION_START_FAILED",
          });
          return;
        }
        if (!begun.ok) {
          // Lost the capacity race between the check and the insert.
          await endStreamRow(row, 0).catch(() => undefined);
          res.status(503).json({
            error: "The live stage is full right now — a few creators are already on. Try again in a little while.",
            code: "LIVE_CAPACITY",
          });
          return;
        }
        // Go-live alerts fan out off the response path (dedupe-safe).
        void fanOutGoLiveAlerts(row, { displayName: profile.displayName, slug: profile.slug });
        res.status(201).json({ stream: toOwnerDto(row, profile, 0, await resolveOwnerAccess(row)) });
        return;
      } catch (err) {
        if (isUniqueViolation(err)) {
          const liveNow = await getLiveStreamForUser(req.userId!);
          res.status(409).json({
            error: "You're already live. End that stream before starting a new one.",
            code: "ALREADY_LIVE",
            stream: liveNow ? toOwnerDto(liveNow, profile, countViewers(liveNow.id), await resolveOwnerAccess(liveNow)) : null,
          });
          return;
        }
        throw err;
      }
    }

    let input;
    try {
      input = await createLiveInput(parsed.data.title);
    } catch (err) {
      if (err instanceof StreamNotConfiguredError) {
        res.status(503).json({ error: "Live streaming isn't switched on yet.", code: "STREAM_NOT_CONFIGURED" });
        return;
      }
      if (err instanceof StreamProviderError) {
        logger.error({ err }, "live-streams create: provider failed");
        res.status(502).json({
          error: "The streaming provider couldn't start your stream. Give it a moment and try again.",
          code: "PROVIDER_ERROR",
        });
        return;
      }
      throw err;
    }

    try {
      const inserted = await db
        .insert(liveStreamsTable)
        .values({
          user_id: req.userId!,
          profile_id: profile.id,
          title: parsed.data.title,
          status: "live",
          provider: "cloudflare-stream",
          started_at: new Date(),
          provider_input_id: input.providerInputId,
          playback_id: input.playbackId,
          whip_url: input.whipUrl,
          ticket_price_vb: ticketPriceVb,
          ticket_capacity: ticketCapacity,
          is_class: isClass,
          destinations: sanitizeRequestedDestinations(parsed.data.destinations),
        })
        .returning();
      const row = inserted[0]!;
      // Go-live alerts fan out off the response path (dedupe-safe).
      void fanOutGoLiveAlerts(row, { displayName: profile.displayName, slug: profile.slug });
      res.status(201).json({ stream: toOwnerDto(row, profile, 0, await resolveOwnerAccess(row)) });
    } catch (err) {
      // Lost a race against the one-live-per-user unique index: clean up
      // the provider input we just made and report the real live stream.
      if (isUniqueViolation(err)) {
        await deleteLiveInput(input.providerInputId).catch(() => undefined);
        const liveNow = await getLiveStreamForUser(req.userId!);
        res.status(409).json({
          error: "You're already live. End that stream before starting a new one.",
          code: "ALREADY_LIVE",
          stream: liveNow ? toOwnerDto(liveNow, profile, countViewers(liveNow.id), await resolveOwnerAccess(liveNow)) : null,
        });
        return;
      }
      // The row never landed — don't leak the provider input.
      await deleteLiveInput(input.providerInputId).catch(() => undefined);
      throw err;
    }
  } catch (err) {
    logger.error({ err }, "live-streams create failed");
    res.status(500).json({ error: "Could not start your stream." });
  }
});

router.post("/live-streams/:id/end", requireAuth, async (req: Request, res: Response) => {
  try {
    const row = await getStreamById(String(req.params.id));
    if (!row) {
      res.status(404).json({ error: "That stream doesn't exist." });
      return;
    }
    if (row.user_id !== req.userId) {
      res.status(403).json({ error: "That's not your stream." });
      return;
    }
    const profile = await getProfileById(row.profile_id);
    if (row.status === "ended") {
      res.json({ stream: toStreamDto(row, profile, undefined, await resolveOwnerAccess(row)) });
      return;
    }
    const finalCount = countViewers(row.id);
    const ended = await endStreamRow(row, finalCount);
    clearViewers(row.id);
    await closeOutDestinations(row.id).catch(() => undefined);
    if (row.provider === "own-server") {
      // The engine finishes the remux + uploads the recording in the
      // background; the replay registers on the row when it's ready.
      void finalizeOwnServerStream(row);
    } else if (row.provider_input_id) {
      await deleteLiveInput(row.provider_input_id).catch((err) => {
        logger.warn({ err }, "live-streams end: provider input delete failed (stream already ended locally)");
      });
    }
    res.json({ stream: toStreamDto(ended, profile, undefined, await resolveOwnerAccess(ended)) });
  } catch (err) {
    logger.error({ err }, "live-streams end failed");
    res.status(500).json({ error: "Could not end your stream." });
  }
});

router.post("/live-streams/:id/vod", requireAuth, async (req: Request, res: Response) => {
  try {
    const row = await getStreamById(String(req.params.id));
    if (!row) {
      res.status(404).json({ error: "That stream doesn't exist." });
      return;
    }
    if (row.user_id !== req.userId) {
      res.status(403).json({ error: "That's not your stream." });
      return;
    }
    const parsed = vodSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "A recording URL is required." });
      return;
    }
    const vodUrl = parsed.data.vod_url;
    /* The recording is uploaded by the broadcaster's browser through the
       site's own storage path under their user prefix — refuse anything
       that doesn't carry it, so a stream can only ever point at its
       owner's own upload. */
    if (!vodUrl.includes(`/${req.userId}/live/`)) {
      res.status(400).json({ error: "That recording doesn't belong to your uploads." });
      return;
    }
    const profile = await getProfileById(row.profile_id);
    if (row.vod_url && row.vod_clip_id) {
      res.json({ stream: toStreamDto(row, profile, undefined, await resolveOwnerAccess(row)), clip_id: row.vod_clip_id });
      return;
    }
    const { row: updated, clipId } = await registerStreamVod(row, vodUrl);
    res.json({ stream: toStreamDto(updated, profile, undefined, await resolveOwnerAccess(updated)), clip_id: clipId });
  } catch (err) {
    logger.error({ err }, "live-streams vod failed");
    res.status(500).json({ error: "Could not save your recording." });
  }
});

/* ── Creator Classes roster (#153) ────────────────────────────────────────
   The teacher's enrollment list for a class stream: the buyer list of
   the ticket rail, read by the owner only. A ticket IS the enrollment
   — there is no second list to keep in sync. */
router.get("/live-streams/:id/class-roster", requireAuth, async (req: Request, res: Response) => {
  try {
    const row = await getStreamById(String(req.params.id));
    if (!row) {
      res.status(404).json({ error: "That stream doesn't exist." });
      return;
    }
    if (row.user_id !== req.userId) {
      res.status(403).json({ error: "That's not your stream." });
      return;
    }
    if (!isClassStream(row)) {
      res.status(400).json({ error: "That stream isn't a class.", code: "NOT_A_CLASS" });
      return;
    }
    const roster = await getClassRoster(drizzleCreatorClassStore, row);
    res.json({
      roster,
      ticket: ticketDoorInfo(row, roster.enrolled),
      course_product_id: row.class_course_product_id ?? null,
    });
  } catch (err) {
    logger.error({ err }, "live-streams class-roster failed");
    res.status(500).json({ error: "Could not load the class roster." });
  }
});

/* ── RTMP ingest keys (owner-only) ────────────────────────────────────────
   The key itself is a secret the server stores only as a one-way
   hash. It leaves the server exactly once — in the create/regenerate
   response that mints it, behind the owner's session; an existing
   key is never re-shown (reveal on an existing key answers with the
   status and stream_key: null). Everything else — status, the
   public stream DTOs, the watch page — sees only that a key exists
   and its last-4 hint. Revoke/regenerate kill the old key in the
   table AND drop a live encoder connection using it, so a
   compromised key stops working the moment the owner acts.
   ─────────────────────────────────────────────────────────────────────
   THE HONESTY GATE: encoder ingest rides a raw-TCP port that the
   current hosting does not route publicly, so the feature is opt-in
   per deployment (LIVE_RTMP_INGEST=on) and SHUT by default. While
   shut: status reports enabled:false (the panel shows its plain
   not-open-yet state and offers no minting), and the two mint doors
   (reveal / regenerate) answer an honest 503 and create nothing.
   Revoke and the standing title keep working while shut — a key
   minted in an open window stays manageable and killable. */

export interface IngestKeyDto {
  enabled: boolean;
  ingest_url: string | null;
  has_key: boolean;
  key_hint: string | null;
  stream_title: string | null;
  revoked: boolean;
}

/* The one predicate behind the panel's `enabled` flag AND the mint
 *  doors: the deployment has opted in AND the own-server transport —
 *  the one encoder publishes land on — is the selected, ready one. */
function ingestOpen(): boolean {
  return (
    rtmpIngestConfig().enabled &&
    selectedLiveTransport() === "own" &&
    isLiveTransportReady("own")
  );
}

const INGEST_NOT_OPEN_ERROR =
  "Streaming from other software isn't open yet — it arrives with the launch setup. Your built-in studio works today.";

function toIngestKeyDto(row: LiveIngestKey | null): IngestKeyDto {
  const active = !!row && !row.revoked_at;
  return {
    enabled: ingestOpen(),
    ingest_url: ingestUrlFor(),
    has_key: active,
    key_hint: active ? row!.key_hint : null,
    stream_title: row?.stream_title ?? null,
    revoked: !!row?.revoked_at,
  };
}

router.get("/live-streams/ingest-key", requireAuth, async (req: Request, res: Response) => {
  try {
    const row = await getIngestKeyRow(req.userId!);
    res.json({ ingest: toIngestKeyDto(row) });
  } catch (err) {
    logger.error({ err }, "live-streams ingest-key status failed");
    res.status(500).json({ error: "Could not load your stream key status." });
  }
});

router.post("/live-streams/ingest-key/reveal", requireAuth, async (req: Request, res: Response) => {
  try {
    if (!ingestOpen()) {
      // The door isn't open on this deployment — refuse honestly and
      // mint NOTHING (a key handed out here would stream into the void).
      res.status(503).json({ error: INGEST_NOT_OPEN_ERROR, code: "INGEST_NOT_OPEN" });
      return;
    }
    const profile = await getProfileByUserId(req.userId!);
    if (!profile) {
      res.status(400).json({
        error: "Create your creator profile first — your stream key belongs to it.",
        code: "NO_PROFILE",
      });
      return;
    }
    const { row, plainKey } = await getOrCreateIngestKey(req.userId!, profile.id);
    res.setHeader("Cache-Control", "no-store");
    // plainKey is non-null ONLY when this call minted the key (first
    // ask, or first ask after a revoke). For an existing key the hash
    // can't be reversed — stream_key is null and the code tells the
    // panel to point the owner at regenerate instead.
    res.json({
      stream_key: plainKey,
      ...(plainKey ? {} : { code: "KEY_NOT_RESHOWN" }),
      ingest: toIngestKeyDto(row),
    });
  } catch (err) {
    logger.error({ err }, "live-streams ingest-key reveal failed");
    res.status(500).json({ error: "Could not load your stream key." });
  }
});

router.post("/live-streams/ingest-key/regenerate", requireAuth, async (req: Request, res: Response) => {
  try {
    if (!ingestOpen()) {
      // Same honesty gate as reveal: no new key while the door is
      // shut — and the existing key is left exactly as it was.
      res.status(503).json({ error: INGEST_NOT_OPEN_ERROR, code: "INGEST_NOT_OPEN" });
      return;
    }
    const profile = await getProfileByUserId(req.userId!);
    if (!profile) {
      res.status(400).json({
        error: "Create your creator profile first — your stream key belongs to it.",
        code: "NO_PROFILE",
      });
      return;
    }
    const { row, plainKey } = await regenerateIngestKey(req.userId!, profile.id);
    // The old key is dead in the table; an encoder still pushing with
    // it is dropped now, not at its next reconnect.
    dropIngestConnectionsForUser(req.userId!);
    res.setHeader("Cache-Control", "no-store");
    res.json({ stream_key: plainKey, ingest: toIngestKeyDto(row) });
  } catch (err) {
    logger.error({ err }, "live-streams ingest-key regenerate failed");
    res.status(500).json({ error: "Could not regenerate your stream key." });
  }
});

router.post("/live-streams/ingest-key/revoke", requireAuth, async (req: Request, res: Response) => {
  try {
    const row = await revokeIngestKey(req.userId!);
    dropIngestConnectionsForUser(req.userId!);
    res.json({ ingest: toIngestKeyDto(row) });
  } catch (err) {
    logger.error({ err }, "live-streams ingest-key revoke failed");
    res.status(500).json({ error: "Could not revoke your stream key." });
  }
});

const ingestTitleSchema = z.object({
  stream_title: z.string().trim().max(120).nullable().optional(),
});

router.patch("/live-streams/ingest-key", requireAuth, async (req: Request, res: Response) => {
  try {
    const parsed = ingestTitleSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "That title is too long — 120 characters max." });
      return;
    }
    const title = parsed.data.stream_title?.trim() ? parsed.data.stream_title.trim() : null;
    const row = await setIngestStreamTitle(req.userId!, title);
    if (!row) {
      res.status(404).json({
        error: "You don't have a stream key yet — reveal yours first, then set its title.",
        code: "NO_KEY",
      });
      return;
    }
    res.json({ ingest: toIngestKeyDto(row) });
  } catch (err) {
    logger.error({ err }, "live-streams ingest-key title failed");
    res.status(500).json({ error: "Could not save your stream title." });
  }
});

/* ── Own-server media plane ───────────────────────────────────────────────
   Ingest: the broadcaster's browser POSTs one MediaRecorder chunk every
   ~2s (raw body, x-segment-seq header). Only the stream's owner can
   publish to it, only while the row is live, only for own-server rows.
   Playback: the engine's live HLS files, served by name from a strict
   whitelist — the playlist is never cached, segments are immutable. */

const segmentBody = express.raw({ type: () => true, limit: "12mb" });

router.post(
  "/live-streams/:id/ingest/segment",
  (req: Request, res: Response, next: () => void) => {
    segmentBody(req, res, (err?: unknown) => {
      if (err) {
        res.status(413).json({ error: "That chunk was too large to carry." });
        return;
      }
      next();
    });
  },
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: "Send the recording chunk as the request body." });
        return;
      }
      const row = await getStreamById(String(req.params.id));
      if (!row) {
        res.status(404).json({ error: "That stream doesn't exist." });
        return;
      }
      if (row.user_id !== req.userId) {
        res.status(403).json({ error: "That's not your stream." });
        return;
      }
      if (row.provider !== "own-server") {
        res.status(400).json({
          error: "This stream doesn't publish through the site's own stage.",
          code: "WRONG_TRANSPORT",
        });
        return;
      }
      if (row.status !== "live") {
        res.status(410).json({ error: "That stream has ended.", code: "STREAM_ENDED" });
        return;
      }
      if (!hasSession(row.id)) {
        res.status(409).json({
          error: "This stream's stage session is gone — end it and go live again.",
          code: "NO_INGEST_SESSION",
        });
        return;
      }
      const seq = Number(req.header("x-segment-seq"));
      if (!Number.isInteger(seq) || seq < 0) {
        res.status(400).json({ error: "A segment sequence number is required." });
        return;
      }
      try {
        const out = await acceptChunk(row.id, seq, req.body, String(req.header("content-type") ?? ""));
        // Multistream fan-out (Stack 9 #1): the first real chunk is
        // when a relay can honestly start — fire-and-forget so a
        // destination problem never breaks the ingest itself.
        if (seq === 0 && !out.duplicate) void attemptFanOut(row.id);
        res.json({ ok: true, duplicate: out.duplicate, seq });
      } catch (err) {
        if (err instanceof LiveIngestError) {
          if (err.code === "SESSION_FULL") {
            // The cap ends the stream properly — row + replay finalize.
            void handleOwnServerStall(row.id, "full");
            res.status(413).json({ error: err.message, code: err.code });
            return;
          }
          res
            .status(err.code === "UNSUPPORTED_MIME" ? 415 : 409)
            .json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
    } catch (err) {
      logger.error({ err }, "live-streams ingest segment failed");
      res.status(500).json({ error: "That chunk didn't land. The next one may still carry the show." });
    }
  },
);

router.get("/live-streams/:id/hls/:file", publicApiLimiter, async (req: Request, res: Response) => {
  try {
    const name = String(req.params.file);
    const row = await getStreamById(String(req.params.id));
    if (!row || row.provider !== "own-server" || !isLiveFileName(name)) {
      res.status(404).json({ error: "Not found." });
      return;
    }
    /* Ticketed live (#31): the media plane is behind the door. Every
       file — playlist and segments alike — requires the signed
       playback token the watch DTO minted for an entitled viewer;
       the playlist is served with the token carried into its segment
       lines, so a token can't be peeled off the playlist and reused
       to walk the segments in anonymously. Free streams keep the
       exact pre-#31 behavior (no token, no rewrite). */
    let playbackToken: string | null = null;
    if (isTicketed(row)) {
      playbackToken = typeof req.query.t === "string" ? req.query.t : null;
      if (!verifyPlaybackToken(row.id, playbackToken)) {
        res.status(403).json({
          error: "This show is ticketed — your ticket opens the feed.",
          code: "TICKET_REQUIRED",
        });
        return;
      }
    }
    const filePath = liveFilePath(row.id, name);
    if (!filePath) {
      res.status(404).json({ error: "Not found." });
      return;
    }
    res.setHeader("Content-Type", liveFileContentType(name));
    res.setHeader("Cache-Control", name === "playlist.m3u8" ? "no-cache" : "public, max-age=30");
    if (playbackToken && name === "playlist.m3u8") {
      const raw = await fs.promises.readFile(filePath, "utf8");
      const rewritten = raw
        .split("\n")
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) return line;
          return `${trimmed}${trimmed.includes("?") ? "&" : "?"}t=${playbackToken}`;
        })
        .join("\n");
      res.send(rewritten);
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) res.status(404).json({ error: "Not found." });
      else res.destroy();
    });
    stream.pipe(res);
  } catch (err) {
    logger.error({ err }, "live-streams hls serve failed");
    res.status(500).json({ error: "Could not load the live feed." });
  }
});

/* ── Public watch endpoints ─────────────────────────────────────────────── */

router.get("/live-streams/live", async (_req: Request, res: Response) => {
  try {
    await sweepStaleLive();
    const rows = await db
      .select()
      .from(liveStreamsTable)
      .where(eq(liveStreamsTable.status, "live"))
      .orderBy(desc(liveStreamsTable.viewer_count), desc(liveStreamsTable.started_at))
      .limit(24);
    const profileIds = [...new Set(rows.map((r) => r.profile_id))];
    const profiles = profileIds.length
      ? await db.select().from(creatorProfilesTable).where(inArray(creatorProfilesTable.id, profileIds))
      : [];
    const byId = new Map(profiles.map((p) => [p.id, p]));
    // Public rail: door facts ride along, but a ticketed stream's
    // playback is never handed out here — entry is resolved per
    // viewer on the watch page's own GET.
    const streams = await Promise.all(
      rows.map(async (r) => toStreamDto(r, byId.get(r.profile_id), countViewers(r.id), await resolveStreamAccess(r, null))),
    );
    res.json({ streams });
  } catch (err) {
    logger.error({ err }, "live-streams/live failed");
    res.status(500).json({ error: "Could not load who's live." });
  }
});

router.get("/live-streams/profile/:slug", async (req: Request, res: Response) => {
  try {
    const profile = await getProfileBySlug(String(req.params.slug));
    if (!profile) {
      res.json({ stream: null });
      return;
    }
    let live = await getLiveStreamForProfile(profile.id);
    if (live) live = await reconcileStale(live);
    res.json({
      stream: live && live.status === "live" ? toStreamDto(live, profile, countViewers(live.id), await resolveStreamAccess(live, null)) : null,
    });
  } catch (err) {
    logger.error({ err }, "live-streams/profile failed");
    res.status(500).json({ error: "Could not check if this creator is live." });
  }
});

/* ── Live Shopping viewer read (join20) ───────────────────────────────
   The buyer-side read the live-shopping rail always lacked: every
   read on routes/live-shopping.ts is owner-scoped, so a viewer
   watching a broadcast could never see — let alone buy — the items
   pinned in it. This read walks the watch page's own chain: the
   broadcast stream → its creator profile → that creator's selling
   session (the live one when there is one, otherwise the most recent,
   so an ended show still names what was pinned) → the pinned product
   plus the seller's active catalog, serialized by the seller rail's
   own serializer so the prices are the server's, verbatim.
   Public-browse, like the stream read above it (shops are
   public-browse / member-act): the bearer, when present, only decides
   viewer_is_seller. Buying still rides POST /live-shopping/checkout,
   which re-validates everything server-side (seller match, live
   session, self-buy refusal, STREAM_NOT_LIVE) — this read changes no
   money behavior. */
router.get("/live-streams/:id/shop", publicApiLimiter, async (req: Request, res: Response) => {
  try {
    let row = await getStreamById(String(req.params.id));
    if (!row) {
      res.status(404).json({ error: "That stream doesn't exist." });
      return;
    }
    row = await reconcileStale(row);
    const profile = await getProfileById(row.profile_id);
    const sellerUserId = profile?.userId ?? null;
    if (!sellerUserId) {
      res.json({ shop: null });
      return;
    }
    /* Reconciled before the pick: a session past the shop cap reads
       as ended here too, so the panel never presents a zombie
       session as the live one. */
    const sessions = await reconcileStaleShopSessions(
      await db
        .select()
        .from(liveShopStreamsTable)
        .where(eq(liveShopStreamsTable.user_id, sellerUserId))
        .orderBy(desc(liveShopStreamsTable.created_at))
        .limit(10),
    );
    const session = sessions.find((s) => s.status === "live") ?? sessions[0] ?? null;
    if (!session) {
      res.json({ shop: null });
      return;
    }
    const productRows = await db
      .select()
      .from(liveShopProductsTable)
      .where(eq(liveShopProductsTable.user_id, sellerUserId))
      .orderBy(desc(liveShopProductsTable.created_at));
    const active = productRows.filter((p) => p.is_active);
    /* A pinned product that has since been deactivated is not
       buyable (checkout 404s it) — never offer it as the pin. */
    const pinnedRow = session.pinned_product_id
      ? active.find((p) => p.id === session.pinned_product_id) ?? null
      : null;
    const viewerId = await optionalViewerId(req);
    res.json({
      shop: {
        session: {
          id: session.id,
          title: session.title,
          status: session.status,
          pinned_product_id: session.pinned_product_id,
        },
        pinned_product: pinnedRow ? await serializeProduct(pinnedRow) : null,
        products: await Promise.all(active.map(serializeProduct)),
        seller: {
          profile_id: profile!.id,
          slug: profile!.slug,
          display_name: profile!.displayName,
        },
        viewer_is_seller: viewerId !== null && viewerId === sellerUserId,
        fee_bps: LIVE_SHOPPING_FEE_BPS,
        testMode: isCheckoutTestMode(),
      },
    });
  } catch (err) {
    logger.error({ err }, "live-streams shop read failed");
    res.status(500).json({ error: "Could not load this stream's shop." });
  }
});

router.get("/live-streams/:id", async (req: Request, res: Response) => {
  try {
    let row = await getStreamById(String(req.params.id));
    if (!row) {
      res.status(404).json({ error: "That stream doesn't exist." });
      return;
    }
    row = await reconcileStale(row);
    const profile = await getProfileById(row.profile_id);
    // The watch door: the viewer's own standing decides whether this
    // response carries playback (and, for an ended show, the replay).
    const viewerId = await optionalViewerId(req);
    const access = await resolveStreamAccess(row, viewerId);
    res.json({ stream: toStreamDto(row, profile, countViewers(row.id), access) });
  } catch (err) {
    logger.error({ err }, "live-streams get failed");
    res.status(500).json({ error: "Could not load that stream." });
  }
});

router.post("/live-streams/:id/heartbeat", publicApiLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = heartbeatSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "A viewer session id is required." });
      return;
    }
    const row = await getStreamById(String(req.params.id));
    if (!row) {
      res.status(404).json({ error: "That stream doesn't exist." });
      return;
    }
    if (row.status !== "live") {
      res.status(410).json({ error: "That stream has ended.", code: "STREAM_ENDED" });
      return;
    }
    /* Ticketed live (#31): presence is a room function — only an
       entitled viewer's heartbeat counts (or samples, or peaks).
       The playback token is the proof the watch page holds; an
       entitled session token is accepted too. */
    if (isTicketed(row)) {
      let entitled = !!verifyPlaybackToken(row.id, parsed.data.access_token ?? null);
      if (!entitled) {
        const viewerId = await optionalViewerId(req);
        entitled = viewerId ? await canEnterStream(row, viewerId) : false;
      }
      if (!entitled) {
        res.status(403).json({
          error: "This show is ticketed — your ticket opens the room.",
          code: "TICKET_REQUIRED",
        });
        return;
      }
    }
    /* The caller's IP rides along so the count can bound how many
       distinct sessions one address may mint (see the presence map);
       app.ts sets trust proxy, so req.ip is the real client. */
    const count = touchViewer(row.id, parsed.data.session_id, Date.now(), req.ip ?? null);
    /* Stage Manager (#166): viewer milestones sting off the fresh
       count — fire-and-forget, a heartbeat never waits on it. */
    stageManagerViewerFollowUp(row, count);
    // Viewer samples for the post-stream summary's average: one row
    // per stream per SAMPLE_MS window (not one per heartbeat), written
    // off the response path — a sample failure never fails a view.
    const lastSample = lastViewerSampleAt.get(row.id) ?? 0;
    if (Date.now() - lastSample >= VIEWER_SAMPLE_MS) {
      lastViewerSampleAt.set(row.id, Date.now());
      void (async () => {
        try {
          await db.insert(liveViewerSamplesTable).values({ stream_id: row.id, viewer_count: count });
        } catch (err) {
          logger.warn({ err }, "live-streams heartbeat: viewer sample write failed");
        }
      })();
    }
    if (count > (row.peak_viewers ?? 0)) {
      try {
        await db
          .update(liveStreamsTable)
          .set({ viewer_count: count, peak_viewers: count, updated_at: new Date() })
          .where(eq(liveStreamsTable.id, row.id));
      } catch (err) {
        logger.warn({ err }, "live-streams heartbeat: peak persist failed");
      }
    }
    res.json({ viewer_count: count });
  } catch (err) {
    logger.error({ err }, "live-streams heartbeat failed");
    res.status(500).json({ error: "Could not register your view." });
  }
});

export default router;
