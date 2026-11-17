/**
 * world.ts — The World: the palace (the King's Hall + its rooms).
 *
 *   WS  /api/world/ws?token=<session?>   presence + voice signaling
 *   GET /api/world/screen                what the hall's big screen plays
 *   GET /api/world/directory             who's in which palace room
 *   GET /api/world/voice-config          voice ICE servers (members)
 *
 * Presence is socket state (lib/world-room.ts, one instance per
 * palace room, registered in lib/world-palace.ts) on the shared live
 * gateway — no DB rows, no migration: despawning is a socket close.
 * The token is OPTIONAL here, unlike chat: a valid session token makes
 * you a named member (voice + text); no token (or a stale one) makes
 * you a guest — present and visible, labeled a guest, look-only.
 *
 * The screen is honest programming: when a stream is actually live
 * site-wide, the screen carries that stream (its HLS, same playback
 * rules as the watch page); otherwise it plays the hall's featured
 * reel. Nothing is ever labeled "live" that isn't.
 */
import { Router } from "express";
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import {
  db,
  artistVaultsTable,
  creatorProfilesTable,
  liveStreamsTable,
  profileTracksTable,
  profileVideosTable,
  questProgressTable,
  dailyQuestProgressTable,
  royalCourtTable,
  shopsTable,
  shoutoutSettingsTable,
  worldEventsTable,
  worldRoomInvitesTable,
} from "@workspace/db";
import { QUEST_DEFS } from "../lib/retention";
import { dailyQuestDef } from "../lib/daily-quests";
import { getCreatorRank, starTitle, type RankResult } from "../lib/creator-rank";
import {
  decideRoomDressingWrite,
  resolveRoomDressing,
  ROOM_DRESSING_CONFIG_KEY,
  type WorldRoomDressingDto,
} from "../lib/world-room-dressing";
import { buildWorldVoiceConfig } from "../lib/world-voice-config";
import { publicApiLimiter } from "../lib/rate-limit";
import { matchesSearchText, searchTextCondition } from "../lib/search-match";
import { requireAuth } from "../middlewares/require-auth";
import { logger } from "../lib/logger";
import { playbackUrlsFromWhip } from "../lib/cloudflare-stream";
import { getUserActiveTeam } from "../lib/teams";
import { refreshSupabaseStorageUrlsDeep } from "../lib/objectStorage";
import {
  LiveWsGateway,
  RoomHub,
  verifyAccessToken,
  type AccessTokenVerifier,
  type WsClientSocket,
} from "../lib/live-ws";
import {
  type WorldCharacterRef,
  type WorldIdentity,
  type WorldJukeboxTrackRef,
  type WorldQuestClaimFact,
  type WorldScreenVideoRef,
  type WorldStageLiveRef,
} from "../lib/world-room";
import { WorldPalace, creatorRoomIdForSlug, creatorRoomName } from "../lib/world-palace";
import {
  decideRoomInviteCreate,
  decideRoomInviteRespond,
  notifyRoomInviteAccepted,
  notifyRoomInviteCreated,
  roomInviteDto,
  ROOM_INVITE_ACCEPTED,
  ROOM_INVITE_PENDING,
} from "../lib/world-room-invites";
import { WorldLockStore } from "../lib/world-locks";
import { sanitizeCharacterVoiceProfile } from "../lib/character-voice-profile";
import {
  WorldEventScheduler,
  WORLD_EVENT_TICK_MS,
  claimSpectacleDrop,
} from "../lib/world-events";
import {
  KingMomentScheduler,
  KING_MOMENT_TICK_MS,
  createKingMomentClaimer,
} from "../lib/world-king-moment";
import {
  CourtSeasonScheduler,
  COURT_SEASON_TICK_MS,
} from "../lib/world-court-season";
import {
  CrownsScheduler,
  CROWNS_TICK_MS,
} from "../lib/the-crowns";
import {
  CoverFridaysScheduler,
  COVER_FRIDAYS_TICK_MS,
} from "../lib/cover-fridays";
import { gateCourtSeasonHerald } from "../lib/operator-duties";
import { createStageTipper } from "../lib/world-stage-tips";
import { createStageShoutouter } from "../lib/world-stage-shoutouts";
import { isTicketed } from "../lib/live-tickets";
import { createTutorialActionNotifier } from "../lib/world-tutorial";

const router = Router();

/* ── The big screen ─────────────────────────────────────────────────────── */

interface WorldScreenDto {
  mode: "live" | "featured" | "video";
  title: string;
  creatorName: string | null;
  streamId: string | null;
  /** HLS playlist URL when live (same-origin proxy path or provider URL). */
  hlsUrl: string | null;
  /** Plain video file URL when featured or a watch-party file video. */
  videoUrl: string | null;
  /** Who holds the stage while a show is on (null = ambient screen). */
  stage: { name: string; slug: string | null } | null;
  /** Watch-party videos: the shared playback state, position stamped
   *  at response time — joiners start roughly where the room is. */
  playback: { playing: boolean; positionSec: number } | null;
  videoId: string | null;
}

/** The hall's featured reel when nothing is live: the King himself,
 *  looping — served from the site media bucket (the same public base
 *  as the frontend's MEDIA_CDN_URL in lib/media-cdn.ts; the bucket's
 *  CORS policy covers the site's origins, so the hall screen's
 *  crossOrigin="anonymous" video texture loads clean). */
export const WORLD_FEATURED_VIDEO_URL =
  "https://pub-424304b1e8d24fa28e3a072be022c74b.r2.dev/videos/shark-king-360-loop.mp4";

/** Pure pick: a live row only becomes "live" on the screen when it has
 *  a playable HLS URL; a live-but-unplayable row falls back to the
 *  featured reel rather than a black screen labeled live. */
export function pickScreenContent(
  live: { id: string; title: string; creatorName: string | null; hlsUrl: string | null } | null,
): WorldScreenDto {
  if (live && live.hlsUrl) {
    return {
      mode: "live",
      title: live.title,
      creatorName: live.creatorName,
      streamId: live.id,
      hlsUrl: live.hlsUrl,
      videoUrl: null,
      stage: null,
      playback: null,
      videoId: null,
    };
  }
  return {
    mode: "featured",
    title: "The King's Reel",
    creatorName: null,
    streamId: null,
    hlsUrl: null,
    videoUrl: WORLD_FEATURED_VIDEO_URL,
    stage: null,
    playback: null,
    videoId: null,
  };
}

/** A stage video (watch party) as the screen DTO: the URL rides the
 *  field matching its kind (file → videoUrl, HLS → hlsUrl), the
 *  playback stamp rides along so a joiner starts where the room is. */
function stageVideoScreen(
  video: WorldScreenVideoRef,
  playback: { playing: boolean; positionSec: number },
  holder: { name: string; slug: string | null },
): WorldScreenDto {
  return {
    mode: "video",
    title: video.title,
    creatorName: video.creatorName,
    streamId: null,
    hlsUrl: video.mediaKind === "hls" ? video.url : null,
    videoUrl: video.mediaKind === "file" ? video.url : null,
    stage: holder,
    playback,
    videoId: video.id,
  };
}

/** The live palace, once the WS endpoint is mounted — the HTTP
 *  endpoints read the same instances the sockets talk to, so HTTP
 *  and WS never disagree. */
let activePalace: WorldPalace | null = null;

/** The mounted palace (or null before the WS mount / in a process
 *  without one), for in-process read-only callers — the Cloud
 *  Operator's presence tool reads the same instance the sockets
 *  talk to, never a second copy. */
export function getActiveWorldPalace(): WorldPalace | null {
  return activePalace;
}

router.get("/world/screen", publicApiLimiter, async (_req, res) => {
  try {
    /* The stage outranks ambient programming: whoever holds it owns
     * the screen. A stage video needs no DB at all — the room
     * verified it at pick time and carries the playback stamp. */
    const stage = activePalace?.hallRoom.screenBroadcast() ?? null;
    if (stage?.holder) {
      if (stage.mode === "video" && stage.video && stage.playback) {
        res.json({
          screen: refreshSupabaseStorageUrlsDeep(
            stageVideoScreen(stage.video, stage.playback, stage.holder),
          ),
        });
        return;
      }
      if (stage.mode === "reel") {
        /* The holder parked the screen on the Reel on purpose. */
        res.json({ screen: { ...pickScreenContent(null), stage: stage.holder } });
        return;
      }
      if (stage.mode === "live" && stage.streamId) {
        const [stageRow] = await db
          .select()
          .from(liveStreamsTable)
          .where(and(eq(liveStreamsTable.id, stage.streamId), eq(liveStreamsTable.status, "live")))
          .limit(1);
        /* Ticketed live (#31): the hall screen is a PUBLIC surface —
           a door'd show never plays on it, whoever holds the stage.
           A ticketed stage pick falls through to the ambient screen
           exactly like an ended stream does. */
        if (stageRow && !isTicketed(stageRow)) {
          const hlsUrl =
            stageRow.provider === "own-server"
              ? `/api/live-streams/${stageRow.id}/hls/playlist.m3u8`
              : playbackUrlsFromWhip(stageRow.whip_url).hls_url;
          if (hlsUrl) {
            let creatorName: string | null = null;
            try {
              const [profile] = await db
                .select({ displayName: creatorProfilesTable.displayName })
                .from(creatorProfilesTable)
                .where(eq(creatorProfilesTable.id, stageRow.profile_id))
                .limit(1);
              creatorName = profile?.displayName ?? null;
            } catch {
              /* the stream title still titles the screen honestly */
            }
            res.json({
              screen: {
                ...pickScreenContent({ id: stageRow.id, title: stageRow.title, creatorName, hlsUrl }),
                stage: stage.holder,
              },
            });
            return;
          }
        }
        /* The stage stream ended at the source: fall through to the
         * ambient screen rather than pointing the hall at a corpse. */
      }
    }
    /* The ambient screen only ever carries FREE streams — a ticketed
       show is behind its door, never the hall's background programming
       (#31). Look past any ticketed rows at the top of the rail. */
    const recentLive = await db
      .select()
      .from(liveStreamsTable)
      .where(eq(liveStreamsTable.status, "live"))
      .orderBy(desc(liveStreamsTable.started_at))
      .limit(8);
    const row = recentLive.find((r) => !isTicketed(r));
    if (!row) {
      res.json({ screen: pickScreenContent(null) });
      return;
    }
    const hlsUrl =
      row.provider === "own-server"
        ? `/api/live-streams/${row.id}/hls/playlist.m3u8`
        : playbackUrlsFromWhip(row.whip_url).hls_url;
    let creatorName: string | null = null;
    try {
      const [profile] = await db
        .select({ displayName: creatorProfilesTable.displayName })
        .from(creatorProfilesTable)
        .where(eq(creatorProfilesTable.id, row.profile_id))
        .limit(1);
      creatorName = profile?.displayName ?? null;
    } catch {
      /* the stream title still titles the screen honestly */
    }
    res.json({ screen: pickScreenContent({ id: row.id, title: row.title, creatorName, hlsUrl }) });
  } catch (err) {
    logger.error({ err }, "[world] screen lookup failed");
    res.status(500).json({ error: "Couldn't load the hall's screen. Try again." });
  }
});

/* ── The screen catalog ───────────────────────────────────────────
 * What the stage remote can offer: the signed-in member's own
 * published videos + stream replays first, then the public catalog.
 * Ids only ever identify content — a pick is re-verified and its URL
 * re-derived server-side when it reaches the room (the same rule as
 * character picks: never trust a client-supplied URL). */
interface WorldScreenCatalogItem {
  id: string;
  title: string;
  creatorName: string | null;
  mediaKind: "file" | "hls";
  durationSec: number;
}

function mediaKindOf(url: string): "file" | "hls" {
  return /\.m3u8($|\?)/i.test(url) ? "hls" : "file";
}

function catalogVideoItem(
  row: typeof profileVideosTable.$inferSelect,
  creatorName: string | null,
): WorldScreenCatalogItem {
  return {
    id: `video:${row.id}`,
    title: row.title,
    creatorName,
    mediaKind: mediaKindOf(row.videoUrl),
    durationSec: row.durationSec,
  };
}

function catalogReplayItem(
  row: typeof liveStreamsTable.$inferSelect,
  creatorName: string | null,
): WorldScreenCatalogItem {
  return {
    id: `replay:${row.id}`,
    title: row.title,
    creatorName,
    mediaKind: mediaKindOf(row.vod_url ?? ""),
    durationSec: 0,
  };
}

/**
 * The palace directory over HTTP: every room, its headcount, who's
 * inside, and whether the hall's stage is live. Public like the
 * screen endpoint — the front-door signal ("your people are in the
 * Music Hall") for surfaces that haven't stepped in yet. Before the
 * WS mount (or in a process without one), every room reads empty —
 * honest zeros, never a stale crowd.
 */
router.get("/world/directory", publicApiLimiter, (_req, res) => {
  res.json({
    rooms: activePalace
      ? activePalace.directory()
      : [
          { id: "world:kings-hall", name: "The King's Hall", count: 0, members: [], live: false },
          { id: "world:music-hall", name: "Music Hall", count: 0, members: [], live: false },
          { id: "world:game-rooms", name: "Game Rooms", count: 0, members: [], live: false },
          { id: "world:create-wing", name: "Create Wing", count: 0, members: [], live: false },
          { id: "world:courtyard", name: "The King's Plaza", count: 0, members: [], live: false },
          { id: "world:treasury", name: "Treasury", count: 0, members: [], live: false },
          { id: "world:royal-court", name: "Royal Court Chamber", count: 0, members: [], live: false },
          { id: "world:branding-atelier", name: "Branding Atelier", count: 0, members: [], live: false },
        ],
  });
});

/* ── The World's locks over REST (items 92–93) ────────────────────
 * The admin lock VERBS as real client verbs. The store has existed
 * since Lane F (migration 0179) and the join path already enforces
 * it; until now only Thy Cheat Code's Tier-4 chat commands could
 * write it, so the in-world host panel could show a Locked pill
 * but never lock or unlock anything itself.
 *
 *   GET  /api/world/locks              the standing locks (admin)
 *   POST /api/world/locks/door/lock    { roomId }
 *   POST /api/world/locks/door/unlock  { roomId }
 *   POST /api/world/locks/person/lock  { roomId, userId? | peerId? |
 *                                        targetName?, displayName?,
 *                                        minutes? }
 *   POST /api/world/locks/person/unlock { roomId, userId? | targetName? }
 *
 * PEACE LAW (hard): every verb is gated fail-closed to ADMIN
 * accounts — the exact check the operator's Tier-4 commands stand
 * behind (isWorldAdminEmail: the ADMIN_EMAILS allowlist resolved
 * from the verified session's email; an unset allowlist refuses
 * everyone). requireAuth runs first, so a guest (no account, no
 * session) is refused 401 and a signed-in non-admin 403; the
 * server rejects non-admin calls regardless of what any client
 * shows. No automatic moderation lives here — a verb fires only
 * when an admin calls it.
 *
 * Targets are never guessed, mirroring the Tier-4 handlers: a
 * peerId or a name resolves against the palace's presence truth
 * (exactly one present person, in the named room when a name is
 * shared); an explicit userId + displayName may lock a member who
 * is not standing in the palace right now. A guest cannot be
 * person-locked (a lock binds an account) and an admin cannot
 * lock their own account. Locking a person who is standing in
 * the locked room removes them from it, like the Tier-4 verb. */

/** A person lock's default length, and its one-call ceiling —
 *  the same bounds the Tier-4 handlers apply (1 hour default,
 *  7 days max; a longer stay is an admin re-issuing it). */
export const WORLD_LOCK_DEFAULT_MINUTES = 60;
export const WORLD_LOCK_MAX_MINUTES = 7 * 24 * 60;

/** Pure (exported for route tests): a requested lock length in
 *  minutes — absent/invalid reads as the default, anything else
 *  is rounded and clamped to [1, WORLD_LOCK_MAX_MINUTES]. */
export function parseWorldLockMinutes(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return WORLD_LOCK_DEFAULT_MINUTES;
  }
  return Math.max(1, Math.min(Math.round(raw), WORLD_LOCK_MAX_MINUTES));
}

function requireWorldAdmin(req: { userEmail?: string }, res: { status: (n: number) => { json: (b: unknown) => void } }): boolean {
  if (isWorldAdminEmail(req.userEmail)) return true;
  res.status(403).json({
    error: "Admin only — the World's locks answer to admin accounts.",
    code: "ADMIN_REQUIRED",
  });
  return false;
}

/** The mounted palace + its lock store, or a 503 already sent. */
function worldLockSurface(res: { status: (n: number) => { json: (b: unknown) => void } }) {
  const palace = activePalace;
  const store = palace?.lockStore ?? null;
  if (!palace || !store) {
    res.status(503).json({
      error: "The World isn't running in this process right now — nothing was changed.",
      code: "WORLD_NOT_RUNNING",
    });
    return null;
  }
  return { palace, store };
}

function lockBodyRoomId(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const roomId = (body as Record<string, unknown>)["roomId"];
  return typeof roomId === "string" && roomId.trim().length > 0 ? roomId.trim() : null;
}

function lockBodyString(body: unknown, key: string): string | null {
  if (!body || typeof body !== "object") return null;
  const v = (body as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/* Voice ICE config (item 100): the ICE servers a member's voice
 * mesh should use — a TURN relay when the owner has stood one up
 * (WORLD_TURN_* env, lib/world-voice-config), an honest empty list
 * until then. Members only: voice is members-only, so the relay
 * coordinates never serve to guests or the public. */
router.get("/world/voice-config", requireAuth, (req, res) => {
  /* The member id rides the request so that, when WORLD_TURN_SECRET
   * is set, the rail signs the credential for THIS session
   * (Stack-100 #2 item 100); unset, the static pair is served as
   * before and the id is unused. */
  res.json(buildWorldVoiceConfig(process.env, { userId: req.userId }));
});

router.get("/world/locks", requireAuth, (req, res) => {
  if (!requireWorldAdmin(req, res)) return;
  const surface = worldLockSurface(res);
  if (!surface) return;
  try {
  res.json({
    doors: surface.store.listDoorLocks().map((d) => ({
      roomId: d.roomId,
      lockedByEmail: d.lockedByEmail,
      createdAt: new Date(d.createdAt).toISOString(),
    })),
    persons: surface.store.listPersonLocks().map((p) => ({
      roomId: p.roomId,
      userId: p.userId,
      displayName: p.displayName,
      lockedByEmail: p.lockedByEmail,
      createdAt: new Date(p.createdAt).toISOString(),
      expiresAt: new Date(p.expiresAt).toISOString(),
    })),
  });
  } catch (err) {
    logger.error({ err }, "[world] lock list failed");
    res.status(500).json({ error: "Couldn't read the standing locks. Try again." });
  }
});

router.post("/world/locks/door/lock", requireAuth, async (req, res) => {
  if (!requireWorldAdmin(req, res)) return;
  const surface = worldLockSurface(res);
  if (!surface) return;
  const roomId = lockBodyRoomId(req.body);
  const room = roomId ? surface.palace.room(roomId) : undefined;
  if (!roomId || !room) {
    res.status(404).json({ error: "Name one of the palace's rooms — that room doesn't exist here.", code: "UNKNOWN_ROOM" });
    return;
  }
  if (surface.store.isDoorLocked(room.roomId)) {
    res.status(409).json({ error: `${room.roomName}'s door is already locked — nothing to change.`, code: "ALREADY_LOCKED" });
    return;
  }
  try {
    const state = await surface.store.lockDoor({
      roomId: room.roomId,
      lockedByUserId: req.userId!,
      lockedByEmail: req.userEmail ?? null,
    });
    surface.palace.refreshDirectory();
    res.json({
      ok: true,
      door: { roomId: state.roomId, locked: true, createdAt: new Date(state.createdAt).toISOString() },
      rooms: surface.palace.directory(),
    });
  } catch (err) {
    logger.error({ err }, "[world] door lock failed");
    res.status(500).json({ error: "That lock didn't land — nothing was changed. Try again." });
  }
});

router.post("/world/locks/door/unlock", requireAuth, async (req, res) => {
  if (!requireWorldAdmin(req, res)) return;
  const surface = worldLockSurface(res);
  if (!surface) return;
  const roomId = lockBodyRoomId(req.body);
  const room = roomId ? surface.palace.room(roomId) : undefined;
  if (!roomId || !room) {
    res.status(404).json({ error: "Name one of the palace's rooms — that room doesn't exist here.", code: "UNKNOWN_ROOM" });
    return;
  }
  try {
    const standing = await surface.store.unlockDoor(room.roomId);
    if (!standing) {
      res.status(404).json({ error: `${room.roomName}'s door isn't locked — it's already open.`, code: "NOT_LOCKED" });
      return;
    }
    surface.palace.refreshDirectory();
    res.json({ ok: true, door: { roomId: room.roomId, locked: false }, rooms: surface.palace.directory() });
  } catch (err) {
    logger.error({ err }, "[world] door unlock failed");
    res.status(500).json({ error: "That unlock didn't land — nothing was changed. Try again." });
  }
});

router.post("/world/locks/person/lock", requireAuth, async (req, res) => {
  if (!requireWorldAdmin(req, res)) return;
  const surface = worldLockSurface(res);
  if (!surface) return;
  const roomId = lockBodyRoomId(req.body);
  const room = roomId ? surface.palace.room(roomId) : undefined;
  if (!roomId || !room) {
    res.status(404).json({ error: "Name one of the palace's rooms — that room doesn't exist here.", code: "UNKNOWN_ROOM" });
    return;
  }
  /* Resolve the target — never guessed. A peerId or a name binds
   * against presence in the named room; an explicit userId binds
   * the account directly (displayName from presence when the
   * person is standing there, else from the request). */
  const peerId = lockBodyString(req.body, "peerId");
  const targetName = lockBodyString(req.body, "targetName");
  const explicitUserId = lockBodyString(req.body, "userId");
  let targetUserId: string | null = explicitUserId;
  let displayName: string | null = lockBodyString(req.body, "displayName");
  let presentPeerId: string | null = null;
  if (peerId || targetName) {
    const members = room.presentMembers();
    const matches = peerId
      ? members.filter((m) => m.peerId === peerId)
      : members.filter((m) => m.displayName.trim().toLowerCase() === targetName!.toLowerCase());
    if (matches.length === 0) {
      res.status(404).json({ error: "That person isn't standing in this room right now — the lock reaches people who are here, or a member named by account id.", code: "TARGET_NOT_PRESENT" });
      return;
    }
    if (matches.length > 1) {
      res.status(409).json({ error: "More than one person here carries that name — name the exact peer instead. A lock is never guessed.", code: "TARGET_AMBIGUOUS" });
      return;
    }
    const member = matches[0]!;
    if (!member.userId) {
      res.status(400).json({ error: `${member.displayName} is a guest — a lock binds a member's account, and a guest has none to bind.`, code: "TARGET_IS_GUEST" });
      return;
    }
    targetUserId = member.userId;
    displayName = member.displayName;
    presentPeerId = member.peerId;
  } else if (targetUserId) {
    const standing = room.presentMembers().find((m) => m.userId === targetUserId);
    if (standing) {
      displayName = standing.displayName;
      presentPeerId = standing.peerId;
    }
  }
  if (!targetUserId) {
    res.status(400).json({ error: "Name the person to lock out — a lock binds a who (userId, peerId, or targetName).", code: "TARGET_REQUIRED" });
    return;
  }
  if (targetUserId === req.userId) {
    res.status(400).json({ error: "That's your own account — an admin can't lock themselves out of their own palace.", code: "TARGET_IS_SELF" });
    return;
  }
  if (!displayName) {
    res.status(400).json({ error: "A lock for a member who isn't standing here needs their display name too.", code: "DISPLAY_NAME_REQUIRED" });
    return;
  }
  const minutes = parseWorldLockMinutes((req.body as Record<string, unknown> | null)?.["minutes"]);
  try {
    const lock = await surface.store.lockPerson({
      roomId: room.roomId,
      userId: targetUserId,
      displayName,
      lockedByUserId: req.userId!,
      lockedByEmail: req.userEmail ?? null,
      minutes,
    });
    /* Standing in the locked room right now? The lock's first
     * moment is the removal — same as the Tier-4 verb. */
    const evicted = presentPeerId ? room.removePeer(presentPeerId, "locked") : false;
    res.json({
      ok: true,
      evicted,
      person: {
        roomId: lock.roomId,
        userId: lock.userId,
        displayName: lock.displayName,
        createdAt: new Date(lock.createdAt).toISOString(),
        expiresAt: new Date(lock.expiresAt).toISOString(),
      },
    });
  } catch (err) {
    logger.error({ err }, "[world] person lock failed");
    res.status(500).json({ error: "That lock didn't land — nothing was changed. Try again." });
  }
});

router.post("/world/locks/person/unlock", requireAuth, async (req, res) => {
  if (!requireWorldAdmin(req, res)) return;
  const surface = worldLockSurface(res);
  if (!surface) return;
  const roomId = lockBodyRoomId(req.body);
  const room = roomId ? surface.palace.room(roomId) : undefined;
  if (!roomId || !room) {
    res.status(404).json({ error: "Name one of the palace's rooms — that room doesn't exist here.", code: "UNKNOWN_ROOM" });
    return;
  }
  let targetUserId = lockBodyString(req.body, "userId");
  const targetName = lockBodyString(req.body, "targetName");
  if (!targetUserId && targetName) {
    /* The locked person is by definition NOT standing in the
     * room, so presence can't resolve them — the store can: it
     * carries the name the lock landed under (Tier-4's rule). */
    const locks = surface.store
      .personLocksByName(targetName)
      .filter((l) => l.roomId === room.roomId);
    if (locks.length === 0) {
      res.status(404).json({ error: `There's no standing lock on anyone named “${targetName}” in this room — nothing to lift.`, code: "NOT_LOCKED" });
      return;
    }
    if (locks.length > 1) {
      res.status(409).json({ error: "More than one lock carries that name in this room — lift one by account id instead.", code: "TARGET_AMBIGUOUS" });
      return;
    }
    targetUserId = locks[0]!.userId;
  }
  if (!targetUserId) {
    res.status(400).json({ error: "Name whose lock to lift (userId or targetName).", code: "TARGET_REQUIRED" });
    return;
  }
  try {
    const standing = await surface.store.unlockPerson(room.roomId, targetUserId);
    if (!standing) {
      res.status(404).json({ error: "There's no standing lock on that member in this room — nothing to lift.", code: "NOT_LOCKED" });
      return;
    }
    res.json({ ok: true, person: { roomId: room.roomId, userId: targetUserId, locked: false } });
  } catch (err) {
    logger.error({ err }, "[world] person unlock failed");
    res.status(500).json({ error: "That unlock didn't land — nothing was changed. Try again." });
  }
});

router.get("/world/screen-catalog", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const [myProfile] = await db
      .select()
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.userId, userId))
      .limit(1);

    const mine: WorldScreenCatalogItem[] = [];
    if (myProfile) {
      const myVideos = await db
        .select()
        .from(profileVideosTable)
        .where(and(eq(profileVideosTable.profileId, myProfile.id), eq(profileVideosTable.isPublished, true)))
        .orderBy(desc(profileVideosTable.createdAt))
        .limit(20);
      mine.push(...myVideos.filter((v) => v.videoUrl).map((v) => catalogVideoItem(v, myProfile.displayName)));
      const myReplays = await db
        .select()
        .from(liveStreamsTable)
        .where(and(eq(liveStreamsTable.user_id, userId), isNotNull(liveStreamsTable.vod_url)))
        .orderBy(desc(liveStreamsTable.created_at))
        .limit(10);
      mine.push(...myReplays.filter((r) => r.vod_url).map((r) => catalogReplayItem(r, myProfile.displayName)));
    }

    const publicVideos = await db
      .select({ video: profileVideosTable, creatorName: creatorProfilesTable.displayName })
      .from(profileVideosTable)
      .innerJoin(creatorProfilesTable, eq(profileVideosTable.profileId, creatorProfilesTable.id))
      .where(
        and(
          eq(profileVideosTable.isPublished, true),
          eq(creatorProfilesTable.isPublic, true),
          myProfile ? ne(profileVideosTable.profileId, myProfile.id) : undefined,
        ),
      )
      .orderBy(desc(profileVideosTable.createdAt))
      .limit(20);
    const publicReplays = await db
      .select({ stream: liveStreamsTable, creatorName: creatorProfilesTable.displayName })
      .from(liveStreamsTable)
      .innerJoin(creatorProfilesTable, eq(liveStreamsTable.profile_id, creatorProfilesTable.id))
      .where(
        and(
          isNotNull(liveStreamsTable.vod_url),
          eq(creatorProfilesTable.isPublic, true),
          ne(liveStreamsTable.user_id, userId),
        ),
      )
      .orderBy(desc(liveStreamsTable.created_at))
      .limit(10);

    const pub: WorldScreenCatalogItem[] = [
      ...publicVideos.filter((r) => r.video.videoUrl).map((r) => catalogVideoItem(r.video, r.creatorName)),
      ...publicReplays.filter((r) => r.stream.vod_url).map((r) => catalogReplayItem(r.stream, r.creatorName)),
    ];
    res.json(await refreshSupabaseStorageUrlsDeep({ catalog: { mine, public: pub } }));
  } catch (err) {
    logger.error({ err }, "[world] screen catalog lookup failed");
    res.status(500).json({ error: "Couldn't load the screen catalog. Try again." });
  }
});

/* ── The Music Hall jukebox catalog ─────────────────────────────────────
 * The songs the jukebox can be fed: published profile tracks — the
 * member's own and everyone's on a public profile. Ids are the
 * `track:<uuid>` form the jukebox resolver re-verifies at add time,
 * so a catalog row is a pick, never a playable URL. */
interface WorldJukeboxCatalogItem {
  id: string;
  title: string;
  creatorName: string | null;
  durationSec: number;
  artworkUrl: string | null;
}

router.get("/world/jukebox-catalog", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const [myProfile] = await db
      .select()
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.userId, userId))
      .limit(1);

    const mine: WorldJukeboxCatalogItem[] = [];
    if (myProfile) {
      const myTracks = await db
        .select()
        .from(profileTracksTable)
        .where(and(eq(profileTracksTable.profileId, myProfile.id), eq(profileTracksTable.isPublished, true)))
        .orderBy(desc(profileTracksTable.createdAt))
        .limit(30);
      mine.push(
        ...myTracks
          .filter((t) => t.audioUrl)
          .map((t) => ({
            id: `track:${t.id}`,
            title: t.title,
            creatorName: myProfile.displayName,
            durationSec: t.durationSec,
            artworkUrl: t.artworkUrl,
          })),
      );
    }

    const publicTracks = await db
      .select({ track: profileTracksTable, creatorName: creatorProfilesTable.displayName })
      .from(profileTracksTable)
      .innerJoin(creatorProfilesTable, eq(profileTracksTable.profileId, creatorProfilesTable.id))
      .where(
        and(
          eq(profileTracksTable.isPublished, true),
          eq(creatorProfilesTable.isPublic, true),
          myProfile ? ne(profileTracksTable.profileId, myProfile.id) : undefined,
        ),
      )
      .orderBy(desc(profileTracksTable.createdAt))
      .limit(30);
    const pub: WorldJukeboxCatalogItem[] = publicTracks
      .filter((r) => r.track.audioUrl)
      .map((r) => ({
        id: `track:${r.track.id}`,
        title: r.track.title,
        creatorName: r.creatorName,
        durationSec: r.track.durationSec,
        artworkUrl: r.track.artworkUrl,
      }));
    res.json(await refreshSupabaseStorageUrlsDeep({ catalog: { mine, public: pub } }));
  } catch (err) {
    logger.error({ err }, "[world] jukebox catalog lookup failed");
    res.status(500).json({ error: "Couldn't load the song catalog. Try again." });
  }
});

/* ── My music — owned playback, published or not (Ring 2, 2.14) ─────────
 * GET /api/world/my-music — the signed-in member's OWN profile tracks,
 * drafts and unpublished included, each with the streamable audio URL
 * the site itself streams from (the row's audio_url, storage-refreshed
 * at the boundary like every world payload). The public media detail
 * (GET /api/media/track/:id) 404s unpublished tracks by design, so an
 * owner could never hear their own unreleased songs in the palace;
 * this is the one world-shaped read that closes that gap, following
 * the screen-catalog precedent (requireAuth, caller's profile first).
 *
 * OWNERSHIP IS THE QUERY: rows are selected by the caller's own
 * profile id and nothing else — there is no id parameter, so there is
 * no way to ask for anyone else's music. The DTO is camelCase (the
 * world catalogs' house shape); the client normalizes at its boundary
 * in lib/world/shelf.ts (parseMyMusic). */
interface WorldMyMusicItem {
  id: string;
  title: string;
  artistName: string | null;
  artworkUrl: string | null;
  audioUrl: string;
  genre: string | null;
  durationSec: number;
  isPublished: boolean;
  likeCount: number;
  commentCount: number;
  playCount: number;
  createdAt: string;
}

type ProfileTrackRow = typeof profileTracksTable.$inferSelect;

/** Pure DTO mapper (exported for route tests): one own-track row →
 *  the world-shaped item. Dates ride as ISO strings, never Date
 *  objects, so the wire shape is the tested shape. */
function myMusicItemFromTrack(row: ProfileTrackRow, artistName: string | null): WorldMyMusicItem {
  return {
    id: row.id,
    title: row.title,
    artistName,
    artworkUrl: row.artworkUrl ?? null,
    audioUrl: row.audioUrl,
    genre: row.genre ?? null,
    durationSec: row.durationSec ?? 0,
    isPublished: row.isPublished === true,
    likeCount: row.likeCount ?? 0,
    commentCount: row.commentCount ?? 0,
    playCount: row.playCount ?? 0,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

router.get("/world/my-music", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const [myProfile] = await db
      .select()
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.userId, userId))
      .limit(1);
    if (!myProfile) {
      res.json({ tracks: [] });
      return;
    }
    const rows = await db
      .select()
      .from(profileTracksTable)
      .where(eq(profileTracksTable.profileId, myProfile.id))
      .orderBy(desc(profileTracksTable.createdAt))
      .limit(50);
    const tracks = rows
      .filter((t) => t.audioUrl)
      .map((t) => myMusicItemFromTrack(t, myProfile.displayName));
    /* Awaited on purpose: res.json() on the un-awaited promise would
       serialize to {} — the stored audio_url may be a storage ref
       that only the refresh turns into a playable URL. */
    res.json(await refreshSupabaseStorageUrlsDeep({ tracks }));
  } catch (err) {
    logger.error({ err }, "[world] my-music lookup failed");
    res.status(500).json({ error: "Couldn't load your songs. Try again." });
  }
});

/* ── Stage shoutout offer — the performer's price, by stage (Ring 3, 3.3) ──
 * GET /api/world/shoutout-offer/:slug — does the creator at this slug
 * take shoutouts, and at what price? The seat's shoutout control reads
 * it when a stage is held: the price shown is the price the purchase
 * charges (the performer's shoutout_settings on the site rail, charged
 * in Visual Bucs at that number — lib/world-stage-shoutouts owns the
 * purchase and re-reads the same settings at buy time). Members only:
 * stage money is members' business, and guests never see the control.
 * Unknown and private slugs are one answer, like the creator room's. */
export interface WorldShoutoutOffer {
  offered: boolean;
  /** The price in VB when offered (0 = free shoutouts); null when
   *  the creator isn't taking shoutouts — never an invented figure. */
  priceVb: number | null;
}

/** Pure mapper (exported for route tests): one shoutout_settings
 *  row → the world-shaped offer. */
export function shoutoutOfferFromSettings(
  row: { price_cents: number; accepting: string } | null,
): WorldShoutoutOffer {
  if (!row || row.accepting !== "true") return { offered: false, priceVb: null };
  return { offered: true, priceVb: row.price_cents };
}

router.get("/world/shoutout-offer/:slug", requireAuth, async (req, res) => {
  try {
    const slug = String(req.params["slug"] ?? "");
    const [profile] = await db
      .select({ userId: creatorProfilesTable.userId })
      .from(creatorProfilesTable)
      .where(and(eq(creatorProfilesTable.slug, slug), eq(creatorProfilesTable.isPublic, true)))
      .limit(1);
    if (!profile) {
      res.status(404).json({ error: "That creator isn't in the palace — their profile is private or doesn't exist." });
      return;
    }
    const [settings] = await db
      .select({
        price_cents: shoutoutSettingsTable.price_cents,
        accepting: shoutoutSettingsTable.accepting,
      })
      .from(shoutoutSettingsTable)
      .where(eq(shoutoutSettingsTable.user_id, profile.userId))
      .limit(1);
    res.json(shoutoutOfferFromSettings(settings ?? null));
  } catch (err) {
    logger.error({ err }, "[world] shoutout offer lookup failed");
    res.status(500).json({ error: "Couldn't load shoutouts for this stage. Try again." });
  }
});

/* ── Creator Rooms — the directory + the room's data (Ring 2, 3.5) ──────
 * GET /api/world/creator-rooms        every PUBLIC Grand Stage
 *                                     profile's room: slug, name,
 *                                     artwork, theme hues, whether
 *                                     they're "home" (has published
 *                                     work on the walls), and how
 *                                     many people are standing in
 *                                     their room right now.
 * GET /api/world/creator-rooms/:slug  one room's data: the featured
 *                                     video/track (the profile's
 *                                     spotlight pin first, else the
 *                                     newest published), the music
 *                                     rail (published tracks with
 *                                     playable URLs), the Front Row
 *                                     (the creator's court, public
 *                                     members only), and their
 *                                     storefront when they run a
 *                                     shop.
 *
 * Publicness is enforced from the profile record itself: a profile
 * that is missing OR not public is the same 404 — a private
 * creator's room does not exist, and the endpoint never confirms
 * which half of that sentence applies. Public like the directory
 * endpoint (guests may enter and look; member-gated stations pitch
 * as everywhere else). Reading a room's data also materializes its
 * palace instance (WorldPalace.noteCreatorRoom), so the doorway
 * transfer that follows always has somewhere to land. The DTOs are
 * camelCase, the world catalogs' house shape; the client parses at
 * its boundary in lib/world/creator-rooms.ts. */
interface WorldCreatorRoomTheme {
  primary: string;
  accent: string;
  background: string;
}

interface WorldCreatorRoomSummary {
  slug: string;
  displayName: string;
  roomName: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  theme: WorldCreatorRoomTheme;
  hasContent: boolean;
  occupantCount: number;
  /** Of occupantCount, how many are GUEST connections (B-25,
   *  owner ruling Nov 11, 2026): guest peers are per-tab
   *  connections, member peers are exact people. The client
   *  labels this part "connections," never people. A breakdown
   *  of the same presentPeers() read occupantCount takes —
   *  the counting itself is unchanged. */
  guestConnections: number;
  evolution: WorldCreatorRoomEvolution | null;
}

/** A Creator Room's evolution (Ring 3, Phase 5): the room levels
 *  with its owner's EARNED rank. Every field is read off
 *  lib/creator-rank's RankResult — the ladder's single source;
 *  the names are its STAR_TITLES. Null on the DTO when the rank
 *  read failed: an unmeasured room shows no tier at all, never a
 *  fabricated ★1. */
interface WorldCreatorRoomEvolution {
  stars: number;
  tierName: string;
  /** The next rung's name; null at the top of the ladder. */
  nextTierName: string | null;
  /** Rank points still needed for the next rung (points gates
   *  only — a gate may also stand in the way); null at the top. */
  pointsNeeded: number | null;
}

/** Pure: a RankResult → the room-evolution DTO. */
export function creatorRoomEvolutionFromRank(rank: RankResult): WorldCreatorRoomEvolution {
  return {
    stars: rank.stars,
    tierName: starTitle(rank.stars),
    nextTierName: rank.next ? starTitle(rank.next.stars) : null,
    pointsNeeded: rank.next ? rank.next.pointsNeeded : null,
  };
}

/** The guarded rank read behind the evolution DTO: a failed read
 *  degrades to null (no tier shown) rather than failing the room
 *  read or inventing a rank. */
async function resolveCreatorRoomEvolution(userId: string): Promise<WorldCreatorRoomEvolution | null> {
  try {
    return creatorRoomEvolutionFromRank(await getCreatorRank(userId));
  } catch (err) {
    logger.warn({ err, userId }, "[world] creator-room evolution read failed — room shows no tier");
    return null;
  }
}

interface WorldCreatorRoomTrack {
  id: string;
  title: string;
  audioUrl: string;
  artworkUrl: string | null;
  durationSec: number;
  playCount: number;
  likeCount: number;
  commentCount: number;
}

interface WorldCreatorRoomVideo {
  id: string;
  title: string;
  videoUrl: string;
  thumbnailUrl: string | null;
  durationSec: number;
  viewCount: number;
}

interface WorldCreatorRoomFrontRowMember {
  position: number;
  profileId: string;
  slug: string;
  displayName: string;
  avatarUrl: string | null;
}

/** A room's office hours (UPGRADE-PROGRAM 3.7): the current or next
 *  booked session in this room, off the palace calendar
 *  (world_events, kind "office_hours"). `state` is the SCHEDULED
 *  window's truth — "in-session" when now falls inside
 *  [startsAt, endsAt), else "upcoming". It names the booking, never
 *  the host's body: whether the host is actually standing in the
 *  room is the presence layer's read (occupantCount and the room's
 *  live roster), and nothing here claims it. */
interface WorldCreatorRoomOfficeHours {
  id: string;
  title: string;
  note: string | null;
  startsAt: string;
  endsAt: string;
  state: "in-session" | "upcoming";
}

interface WorldCreatorRoomDetail {
  roomId: string;
  slug: string;
  displayName: string;
  roomName: string;
  bio: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  theme: WorldCreatorRoomTheme;
  followerCount: number;
  occupantCount: number;
  /** Of occupantCount, how many are GUEST connections (B-25 —
   *  see WorldCreatorRoomSummary.guestConnections). */
  guestConnections: number;
  featuredVideo: WorldCreatorRoomVideo | null;
  featuredTrack: WorldCreatorRoomTrack | null;
  tracks: WorldCreatorRoomTrack[];
  frontRow: WorldCreatorRoomFrontRowMember[];
  storefront: { id: string; handle: string; name: string } | null;
  evolution: WorldCreatorRoomEvolution | null;
  /** The room's dressing (THE-GAME Ring 4): the owner's picked
   *  template variant within their tier, resolved server-side
   *  (lib/world-room-dressing) so every visitor sees the host's
   *  choice — the band default when nothing is picked, null when
   *  the room is unmeasured and nothing is stored. */
  dressing: WorldRoomDressingDto | null;
  officeHours: WorldCreatorRoomOfficeHours | null;
}

type CreatorProfileRow = typeof creatorProfilesTable.$inferSelect;

/** The house hues a room wears when the creator's theme_config
 *  carries nothing usable — the palace's own gold language. */
const CREATOR_ROOM_DEFAULT_THEME: WorldCreatorRoomTheme = {
  primary: "#d4af37",
  accent: "#f0d488",
  background: "#0d0a04",
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function hexOr(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX_COLOR.test(value) ? value : fallback;
}

/** Pure: a profile's theme_config → the room's hues. The config is
 *  free-form JSONB (the profile page merges preset defaults over
 *  it); the room reads only colors.primary/accent/background and
 *  validates each as a hex color — anything else wears the house
 *  gold rather than an unvalidated string. */
export function creatorRoomThemeFromConfig(
  themeConfig: Record<string, unknown> | null | undefined,
): WorldCreatorRoomTheme {
  const colors =
    themeConfig && typeof themeConfig === "object" && !Array.isArray(themeConfig)
      ? (themeConfig["colors"] as Record<string, unknown> | undefined)
      : undefined;
  return {
    primary: hexOr(colors?.["primary"], CREATOR_ROOM_DEFAULT_THEME.primary),
    accent: hexOr(colors?.["accent"], CREATOR_ROOM_DEFAULT_THEME.accent),
    background: hexOr(colors?.["background"], CREATOR_ROOM_DEFAULT_THEME.background),
  };
}

/** Pure DTO mapper (exported for route tests): one public profile
 *  row → its creator-room directory row. */
function creatorRoomSummaryFromProfile(
  profile: CreatorProfileRow,
  parts: {
    hasContent: boolean;
    occupantCount: number;
    guestConnections: number;
    evolution?: WorldCreatorRoomEvolution | null;
  },
): WorldCreatorRoomSummary {
  const name = profile.displayName;
  return {
    slug: profile.slug,
    displayName: name,
    roomName: `${name}'s Room`,
    avatarUrl: profile.avatarUrl ?? null,
    bannerUrl: profile.bannerUrl ?? null,
    theme: creatorRoomThemeFromConfig(profile.themeConfig),
    hasContent: parts.hasContent,
    occupantCount: parts.occupantCount,
    guestConnections: parts.guestConnections,
    evolution: parts.evolution ?? null,
  };
}

function creatorRoomTrackFromRow(row: ProfileTrackRow): WorldCreatorRoomTrack {
  return {
    id: row.id,
    title: row.title,
    audioUrl: row.audioUrl,
    artworkUrl: row.artworkUrl ?? null,
    durationSec: row.durationSec ?? 0,
    playCount: row.playCount ?? 0,
    likeCount: row.likeCount ?? 0,
    commentCount: row.commentCount ?? 0,
  };
}

type ProfileVideoRow = typeof profileVideosTable.$inferSelect;

function creatorRoomVideoFromRow(row: ProfileVideoRow): WorldCreatorRoomVideo {
  return {
    id: row.id,
    title: row.title,
    videoUrl: row.videoUrl,
    thumbnailUrl: row.thumbnailUrl ?? null,
    durationSec: row.durationSec ?? 0,
    viewCount: row.viewCount ?? 0,
  };
}

/** Pure (exported for route tests): the featured picks. The
 *  profile's spotlight pin wins when it names a PUBLISHED item of
 *  its kind; otherwise the newest published item of the kind
 *  (the rail lists arrive newest-first). A pin pointing at a
 *  draft falls back — a room never features work its owner hasn't
 *  published. */
export function pickFeaturedVideo(
  profile: Pick<CreatorProfileRow, "pinnedKind" | "pinnedItemId">,
  publishedNewestFirst: ProfileVideoRow[],
): WorldCreatorRoomVideo | null {
  if (profile.pinnedKind === "video" && profile.pinnedItemId) {
    const pinned = publishedNewestFirst.find((v) => v.id === profile.pinnedItemId);
    if (pinned) return creatorRoomVideoFromRow(pinned);
  }
  const first = publishedNewestFirst[0];
  return first ? creatorRoomVideoFromRow(first) : null;
}

export function pickFeaturedTrack(
  profile: Pick<CreatorProfileRow, "pinnedKind" | "pinnedItemId">,
  publishedNewestFirst: ProfileTrackRow[],
): WorldCreatorRoomTrack | null {
  if (profile.pinnedKind === "track" && profile.pinnedItemId) {
    const pinned = publishedNewestFirst.find((t) => t.id === profile.pinnedItemId);
    if (pinned) return creatorRoomTrackFromRow(pinned);
  }
  const first = publishedNewestFirst[0];
  return first ? creatorRoomTrackFromRow(first) : null;
}

const CREATOR_ROOM_LIST_LIMIT = 60;
const CREATOR_ROOM_TRACK_LIMIT = 12;

router.get("/world/creator-rooms", publicApiLimiter, async (_req, res) => {
  try {
    const profiles = await db
      .select()
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.isPublic, true))
      .orderBy(desc(creatorProfilesTable.followerCount))
      .limit(CREATOR_ROOM_LIST_LIMIT);
    /* "Home" = published work on the walls: any published track
     * or video. One pass per kind, keyed by profile id. */
    const withTracks = await db
      .select({ profileId: profileTracksTable.profileId })
      .from(profileTracksTable)
      .where(eq(profileTracksTable.isPublished, true));
    const withVideos = await db
      .select({ profileId: profileVideosTable.profileId })
      .from(profileVideosTable)
      .where(eq(profileVideosTable.isPublished, true));
    const home = new Set<string>([
      ...withTracks.map((r) => r.profileId),
      ...withVideos.map((r) => r.profileId),
    ]);
    /* Evolution rides the directory too (Ring 3, Phase 5): the
     * rank read is 60s-memoized per creator, so a warm directory
     * load costs no queries; a cold one pays one grouped count
     * per listed creator. A failed read shows no tier for that
     * room — never a fabricated one. */
    const evolutions = await Promise.all(
      profiles.map((p) => resolveCreatorRoomEvolution(p.userId)),
    );
    const rooms = profiles.map((p, i) =>
      creatorRoomSummaryFromProfile(p, {
        hasContent: home.has(p.id),
        occupantCount: activePalace?.creatorRoom(p.slug)?.presentPeers().length ?? 0,
        guestConnections: activePalace?.creatorRoom(p.slug)?.presentPeers().filter((p) => p.guest).length ?? 0,
        evolution: evolutions[i] ?? null,
      }),
    );
    res.json(await refreshSupabaseStorageUrlsDeep({ rooms }));
  } catch (err) {
    logger.error({ err }, "[world] creator-rooms directory failed");
    res.status(500).json({ error: "Couldn't load the Creator Rooms. Try again." });
  }
});

router.get("/world/creator-rooms/:slug", publicApiLimiter, async (req, res) => {
  try {
    const slug = String(req.params["slug"] ?? "");
    const [profile] = await db
      .select()
      .from(creatorProfilesTable)
      .where(and(eq(creatorProfilesTable.slug, slug), eq(creatorProfilesTable.isPublic, true)))
      .limit(1);
    if (!profile) {
      /* Unknown and private are one answer: the room isn't open. */
      res.status(404).json({ error: "That creator's room isn't open — their profile is private or doesn't exist." });
      return;
    }
    const [tracks, videos, courtEntries, shops] = await Promise.all([
      db
        .select()
        .from(profileTracksTable)
        .where(and(eq(profileTracksTable.profileId, profile.id), eq(profileTracksTable.isPublished, true)))
        .orderBy(desc(profileTracksTable.createdAt))
        .limit(CREATOR_ROOM_TRACK_LIMIT),
      db
        .select()
        .from(profileVideosTable)
        .where(and(eq(profileVideosTable.profileId, profile.id), eq(profileVideosTable.isPublished, true)))
        .orderBy(desc(profileVideosTable.createdAt))
        .limit(CREATOR_ROOM_TRACK_LIMIT),
      db
        .select()
        .from(royalCourtTable)
        .where(eq(royalCourtTable.ownerProfileId, profile.id))
        .orderBy(asc(royalCourtTable.position)),
      db
        .select()
        .from(shopsTable)
        .where(eq(shopsTable.user_id, profile.userId))
        .limit(1),
    ]);
    /* The Front Row: the creator's court, public members only —
     * the same read rule as GET /creator-profiles/:slug/court. */
    let frontRow: WorldCreatorRoomFrontRowMember[] = [];
    if (courtEntries.length > 0) {
      const memberProfiles = await db
        .select()
        .from(creatorProfilesTable)
        .where(inArray(creatorProfilesTable.id, courtEntries.map((e) => e.memberProfileId)));
      const byId = new Map(memberProfiles.map((p) => [p.id, p]));
      frontRow = courtEntries.flatMap((entry) => {
        const member = byId.get(entry.memberProfileId);
        if (!member || !member.isPublic) return [];
        return [
          {
            position: entry.position,
            profileId: member.id,
            slug: member.slug,
            displayName: member.displayName,
            avatarUrl: member.avatarUrl ?? null,
          },
        ];
      });
    }
    const shop = shops[0];
    /* The read materializes the room: the walker's doorway
     * transfer (which follows this fetch in every entry flow)
     * lands in a real instance. */
    const room = activePalace?.noteCreatorRoom(profile.slug, profile.displayName);
    /* The room's evolution (Ring 3, Phase 5): the owner's
     * earned rank off lib/creator-rank — the dressing and the
     * panels read it from here, nowhere else. Hoisted: the
     * dressing resolution below reads the same stars. */
    const evolution = await resolveCreatorRoomEvolution(profile.userId);
    /* Office hours (3.7): this room's current-or-next session off
     * the palace calendar. The state is computed from the booked
     * window itself, so the marker never waits on — or contradicts —
     * the scheduler tick's status flip. */
    const officeNow = new Date();
    const officeRows = await db
      .select()
      .from(worldEventsTable)
      .where(
        and(
          eq(worldEventsTable.roomId, creatorRoomIdForSlug(profile.slug)),
          eq(worldEventsTable.kind, "office_hours"),
          inArray(worldEventsTable.status, ["scheduled", "live"]),
        ),
      )
      .orderBy(asc(worldEventsTable.startsAt));
    const officeRow = officeRows.find(
      (r) => new Date(r.endsAt).getTime() > officeNow.getTime(),
    );
    const officeHours: WorldCreatorRoomOfficeHours | null = officeRow
      ? {
          id: officeRow.id,
          title: officeRow.title,
          note:
            typeof (officeRow.payload as Record<string, unknown> | null)?.["note"] === "string"
              ? ((officeRow.payload as Record<string, unknown>)["note"] as string)
              : null,
          startsAt: new Date(officeRow.startsAt).toISOString(),
          endsAt: new Date(officeRow.endsAt).toISOString(),
          state:
            new Date(officeRow.startsAt).getTime() <= officeNow.getTime()
              ? "in-session"
              : "upcoming",
        }
      : null;
    const detail: WorldCreatorRoomDetail = {
      roomId: creatorRoomIdForSlug(profile.slug),
      slug: profile.slug,
      displayName: profile.displayName,
      roomName: `${profile.displayName}'s Room`,
      bio: profile.bio ?? "",
      avatarUrl: profile.avatarUrl ?? null,
      bannerUrl: profile.bannerUrl ?? null,
      theme: creatorRoomThemeFromConfig(profile.themeConfig),
      followerCount: profile.followerCount ?? 0,
      occupantCount: room?.presentPeers().length ?? 0,
      guestConnections: room?.presentPeers().filter((p) => p.guest).length ?? 0,
      featuredVideo: pickFeaturedVideo(profile, videos.filter((v) => v.videoUrl)),
      featuredTrack: pickFeaturedTrack(profile, tracks.filter((t) => t.audioUrl)),
      tracks: tracks.filter((t) => t.audioUrl).map(creatorRoomTrackFromRow),
      frontRow,
      storefront: shop ? { id: shop.id, handle: shop.handle, name: shop.name } : null,
      evolution,
      /* The room's dressing (Ring 4): the owner's stored pick
       * from theme_config, else the default of their earned
       * band, else null for an unmeasured room. */
      dressing: resolveRoomDressing({
        themeConfig: profile.themeConfig,
        earnedStars: evolution?.stars ?? null,
      }),
      officeHours,
    };
    res.json(await refreshSupabaseStorageUrlsDeep({ room: detail }));
  } catch (err) {
    logger.error({ err }, "[world] creator-room detail failed");
    res.status(500).json({ error: "Couldn't load that creator's room. Try again." });
  }
});

/* ── Creator Room dressing — the owner's pick (THE-GAME Ring 4) ─────
 * PUT /api/world/creator-rooms/:slug/dressing { variantId, savedDial? }
 *
 * Changing a room's dressing is the OWNER's action only (the room
 * authority rule): the decider in lib/world-room-dressing rules the
 * closed door for anyone else — a profile that is missing OR not
 * the caller's is the same 404 the room reads give, so a stranger
 * learns nothing and changes nothing. The variant must be a real
 * catalog template and must stand at or below the owner's gate —
 * gate stars being the earned-rank build's own rule, max(earned,
 * saved dial): the dial is the client-held grandfather floor
 * (localStorage bdv_user_mode_*), asserted on the write exactly as
 * every exposure gate in the house trusts it; it gates a cosmetic
 * template choice and can never raise the displayed rank, which
 * stays earned-only on the room's rank plate.
 *
 * The pick persists in the profile's theme_config under the
 * dressing key — the room's existing state store, merged in place
 * so nothing else the config carries moves. The answer is the
 * freshly resolved dressing, the same DTO the room read carries,
 * so the owner's own walls re-dress from the server's word. */
router.put("/world/creator-rooms/:slug/dressing", requireAuth, async (req, res) => {
  try {
    const slug = String(req.params["slug"] ?? "");
    const callerUserId = req.userId!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const [profile] = await db
      .select()
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.slug, slug))
      .limit(1);
    /* The rank read runs only for the room's own host (the
     * decider rules on ownership before it ever looks at the
     * gate, so the placeholder below is never consulted for a
     * non-owner), and a failed read is an honest retry — never a
     * fabricated gate that waves a pick through or locks one
     * out sight unseen. */
    let earnedStars = 1;
    if (profile && profile.userId === callerUserId) {
      try {
        earnedStars = (await getCreatorRank(profile.userId)).stars;
      } catch (err) {
        logger.warn({ err, slug }, "[world] creator-room dressing rank read failed");
        res.status(503).json({
          error: "Couldn't check your rank just now — your dressing is unchanged. Try again.",
        });
        return;
      }
    }
    const decision = decideRoomDressingWrite({
      profile: profile ?? null,
      callerUserId,
      variantId: body["variantId"],
      earnedStars,
      savedDial: body["savedDial"],
    });
    if (!decision.ok) {
      res.status(decision.status).json({ error: decision.error });
      return;
    }
    /* decision.ok only ever rules for the caller's own profile. */
    const own = profile!;
    const nextConfig: Record<string, unknown> = {
      ...(own.themeConfig ?? {}),
      [ROOM_DRESSING_CONFIG_KEY]: decision.variant.id,
    };
    await db
      .update(creatorProfilesTable)
      .set({ themeConfig: nextConfig, updatedAt: new Date() })
      .where(eq(creatorProfilesTable.id, own.id));
    res.json({
      dressing: resolveRoomDressing({ themeConfig: nextConfig, earnedStars }),
    });
  } catch (err) {
    logger.error({ err }, "[world] creator-room dressing write failed");
    res.status(500).json({ error: "Couldn't save your room's dressing. Try again." });
  }
});

/* ── Creator Room invites (stack900 Lane B4) ───────────────────────
 * Real invites, ruled by the owner (Oct 29, 2026): pick a person,
 * they accept or decline. Until now a room spread only by an
 * anonymous copied link/code and no invitee was ever recorded;
 * these routes are the recorded thing (world_room_invites,
 * migration 0300; the decisions and announcements live in
 * lib/world-room-invites):
 *
 *   POST /api/world/creator-rooms/:slug/invites  { inviteeUserId }
 *     The room's host invites a member (a user id picked from the
 *     member list — never an email). The insert is the exactly-once
 *     gate for the invitee's bell: one pending row per (room,
 *     invitee) stands by the table's partial unique index, and the
 *     bell fires only behind a landed insert.
 *   GET  /api/world/room-invites/mine
 *     The caller's own standing invites: what's waiting on them
 *     (pending) and the rooms they're in (accepted).
 *   GET  /api/world/room-invites/candidates?q=
 *     The member list the picker chooses from: public creator
 *     profiles, never the caller themselves.
 *   POST /api/world/room-invites/:id/accept
 *     Records the yes. The member then walks in through the
 *     palace's EXISTING doorway (the room read + transfer this
 *     feature's answer hands back) — acceptance builds no second
 *     door, and the door's own locks keep ruling entry as before.
 *     The inviter's bell fires only behind the conditional update
 *     that flips a still-pending row, so a replay tells nothing.
 *   POST /api/world/room-invites/:id/decline
 *     Records the no — silently. No bell, no guilt mechanics.
 */

const ROOM_INVITE_LIST_LIMIT = 100;
const ROOM_INVITE_CANDIDATE_LIMIT = 20;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A Postgres unique violation (23505), however drizzle wrapped it. */
function isUniqueViolation(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    if ((cur as { code?: unknown }).code === "23505") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

router.post("/world/creator-rooms/:slug/invites", requireAuth, async (req, res) => {
  try {
    const slug = String(req.params["slug"] ?? "");
    const callerUserId = req.userId!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const inviteeRaw = body["inviteeUserId"];
    const inviteeUserId = typeof inviteeRaw === "string" ? inviteeRaw.trim() : "";
    const [roomProfile] = await db
      .select()
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.slug, slug))
      .limit(1);
    /* The decider (lib/world-room-invites) rules the refusals in
     * order; the reads here just gather its facts — and only behind
     * the room door: a room that isn't the caller's earns no
     * lookups at all, exactly like the dressing write. */
    let inviteeProfile: { userId: string; displayName: string } | null = null;
    let existingPending = false;
    let existingAccepted = false;
    if (
      roomProfile &&
      roomProfile.userId === callerUserId &&
      UUID_SHAPE.test(inviteeUserId) &&
      inviteeUserId !== callerUserId
    ) {
      const [member] = await db
        .select({
          userId: creatorProfilesTable.userId,
          displayName: creatorProfilesTable.displayName,
        })
        .from(creatorProfilesTable)
        .where(eq(creatorProfilesTable.userId, inviteeUserId))
        .limit(1);
      inviteeProfile = member ?? null;
      if (inviteeProfile) {
        const standing = await db
          .select({ status: worldRoomInvitesTable.status })
          .from(worldRoomInvitesTable)
          .where(
            and(
              eq(worldRoomInvitesTable.roomId, creatorRoomIdForSlug(roomProfile.slug)),
              eq(worldRoomInvitesTable.inviteeUserId, inviteeUserId),
              or(
                eq(worldRoomInvitesTable.status, ROOM_INVITE_PENDING),
                eq(worldRoomInvitesTable.status, ROOM_INVITE_ACCEPTED),
              ),
            ),
          );
        existingPending = standing.some((r) => r.status === ROOM_INVITE_PENDING);
        existingAccepted = standing.some((r) => r.status === ROOM_INVITE_ACCEPTED);
      }
    }
    const decision = decideRoomInviteCreate({
      roomProfile: roomProfile ?? null,
      callerUserId,
      inviteeUserId: inviteeRaw,
      inviteeProfile,
      existingPending,
      existingAccepted,
    });
    if (!decision.ok) {
      res.status(decision.status).json({ error: decision.error });
      return;
    }
    /* decision.ok only ever rules for the caller's own room and a
     * real member — both facts are in hand. */
    const host = roomProfile!;
    const member = inviteeProfile!;
    let row: typeof worldRoomInvitesTable.$inferSelect;
    try {
      const inserted = await db
        .insert(worldRoomInvitesTable)
        .values({
          roomId: creatorRoomIdForSlug(host.slug),
          roomSlug: host.slug,
          inviterUserId: callerUserId,
          inviteeUserId,
          status: ROOM_INVITE_PENDING,
        })
        .returning();
      row = inserted[0]!;
    } catch (err) {
      /* The one-pending index is the race-proof half of the
       * duplicate rule: a create that lost the race reads exactly
       * like the refusal the decider would have given. */
      if (isUniqueViolation(err)) {
        res.status(409).json({
          error: `Your invite to ${member.displayName} is already out — it's still waiting on them.`,
        });
        return;
      }
      throw err;
    }
    await notifyRoomInviteCreated({
      inviteeUserId,
      inviterName: host.displayName,
      roomName: creatorRoomName(host.displayName),
    });
    res.status(201).json(
      await refreshSupabaseStorageUrlsDeep({
        invite: roomInviteDto(row, {
          displayName: host.displayName,
          avatarUrl: host.avatarUrl ?? null,
        }),
      }),
    );
  } catch (err) {
    logger.error({ err }, "[world] room invite create failed");
    res.status(500).json({ error: "Couldn't send that invite. Try again." });
  }
});

router.get("/world/room-invites/mine", requireAuth, async (req, res) => {
  try {
    const callerUserId = req.userId!;
    const rows = await db
      .select()
      .from(worldRoomInvitesTable)
      .where(
        and(
          eq(worldRoomInvitesTable.inviteeUserId, callerUserId),
          or(
            eq(worldRoomInvitesTable.status, ROOM_INVITE_PENDING),
            eq(worldRoomInvitesTable.status, ROOM_INVITE_ACCEPTED),
          ),
        ),
      )
      .orderBy(desc(worldRoomInvitesTable.createdAt))
      .limit(ROOM_INVITE_LIST_LIMIT);
    /* The hosts' public facts, one read for every room named. */
    const slugs = [...new Set(rows.map((r) => r.roomSlug))];
    const hosts =
      slugs.length > 0
        ? await db
            .select({
              slug: creatorProfilesTable.slug,
              displayName: creatorProfilesTable.displayName,
              avatarUrl: creatorProfilesTable.avatarUrl,
            })
            .from(creatorProfilesTable)
            .where(inArray(creatorProfilesTable.slug, slugs))
        : [];
    const hostBySlug = new Map(hosts.map((hp) => [hp.slug, hp]));
    const dtos = rows.map((r) => {
      const host = hostBySlug.get(r.roomSlug);
      return roomInviteDto(
        r,
        host ? { displayName: host.displayName, avatarUrl: host.avatarUrl ?? null } : null,
      );
    });
    res.json(
      await refreshSupabaseStorageUrlsDeep({
        pending: dtos.filter((d) => d.status === ROOM_INVITE_PENDING),
        accepted: dtos.filter((d) => d.status === ROOM_INVITE_ACCEPTED),
      }),
    );
  } catch (err) {
    logger.error({ err }, "[world] room invites mine failed");
    res.status(500).json({ error: "Couldn't load your invites. Try again." });
  }
});

router.get("/world/room-invites/candidates", requireAuth, async (req, res) => {
  try {
    const callerUserId = req.userId!;
    const q = String(req.query["q"] ?? "").trim().slice(0, 80);
    const conds = [
      eq(creatorProfilesTable.isPublic, true),
      ne(creatorProfilesTable.userId, callerUserId),
    ];
    if (q) {
      /* Token-AND over name/slug (lib/search-match): the old needle
         matched the whole query as one phrase, so "king shark" only
         found a profile literally named that. Visibility (public,
         never the caller) already rides this same WHERE. */
      conds.push(
        searchTextCondition(
          [sql`${creatorProfilesTable.displayName}`, sql`${creatorProfilesTable.slug}`],
          q,
        )!,
      );
    }
    let rows = await db
      .select({
        userId: creatorProfilesTable.userId,
        slug: creatorProfilesTable.slug,
        displayName: creatorProfilesTable.displayName,
        avatarUrl: creatorProfilesTable.avatarUrl,
      })
      .from(creatorProfilesTable)
      .where(and(...conds))
      .orderBy(desc(creatorProfilesTable.followerCount))
      .limit(ROOM_INVITE_CANDIDATE_LIMIT);
    if (q) {
      /* The same shared rule re-applied in JS (the SQL predicate owns
         the window above) — the picker's contract holds under any
         read path. */
      rows = rows.filter((r) => matchesSearchText([r.displayName, r.slug].join("\n"), q));
    }
    res.json(
      await refreshSupabaseStorageUrlsDeep({
        members: rows.map((r) => ({
          userId: r.userId,
          slug: r.slug,
          displayName: r.displayName,
          avatarUrl: r.avatarUrl ?? null,
        })),
      }),
    );
  } catch (err) {
    logger.error({ err }, "[world] room invite candidates failed");
    res.status(500).json({ error: "Couldn't load the member list. Try again." });
  }
});

/** One answer to an invite (accept or decline): the guards are the
 *  decider's, the exactly-once is the conditional update's — only
 *  a row still pending flips, and only the flip's winner proceeds
 *  (to the accept bell; decline proceeds to silence). */
async function respondToRoomInvite(
  req: import("express").Request,
  res: import("express").Response,
  answer: typeof ROOM_INVITE_ACCEPTED | "declined",
): Promise<void> {
  const callerUserId = req.userId!;
  const id = String(req.params["id"] ?? "");
  const [invite] = UUID_SHAPE.test(id)
    ? await db
        .select()
        .from(worldRoomInvitesTable)
        .where(eq(worldRoomInvitesTable.id, id))
        .limit(1)
    : [];
  const decision = decideRoomInviteRespond({ invite: invite ?? null, callerUserId });
  if (!decision.ok) {
    res.status(decision.status).json({ error: decision.error });
    return;
  }
  const updated = await db
    .update(worldRoomInvitesTable)
    .set({ status: answer, respondedAt: new Date() })
    .where(
      and(
        eq(worldRoomInvitesTable.id, id),
        eq(worldRoomInvitesTable.status, ROOM_INVITE_PENDING),
      ),
    )
    .returning();
  if (updated.length === 0) {
    /* Lost the race to the same answer a moment ago — the words
     * are the decider's already-answered refusal. */
    res.status(409).json({ error: "You've already answered that invite — nothing left to decide." });
    return;
  }
  const row = updated[0]!;
  if (answer === "declined") {
    /* Silent by design: no bell for a no. */
    res.json({ ok: true });
    return;
  }
  const [hostProfile] = await db
    .select({
      displayName: creatorProfilesTable.displayName,
      avatarUrl: creatorProfilesTable.avatarUrl,
    })
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.slug, row.roomSlug))
    .limit(1);
  const [inviteeProfile] = await db
    .select({ displayName: creatorProfilesTable.displayName })
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, callerUserId))
    .limit(1);
  await notifyRoomInviteAccepted({
    inviterUserId: row.inviterUserId,
    inviteeName: inviteeProfile?.displayName ?? "A member",
    roomName: hostProfile ? creatorRoomName(hostProfile.displayName) : "your room",
  });
  res.json(
    await refreshSupabaseStorageUrlsDeep({
      invite: roomInviteDto(
        row,
        hostProfile
          ? { displayName: hostProfile.displayName, avatarUrl: hostProfile.avatarUrl ?? null }
          : null,
      ),
    }),
  );
}

router.post("/world/room-invites/:id/accept", requireAuth, async (req, res) => {
  try {
    await respondToRoomInvite(req, res, ROOM_INVITE_ACCEPTED);
  } catch (err) {
    logger.error({ err }, "[world] room invite accept failed");
    res.status(500).json({ error: "Couldn't answer that invite. Try again." });
  }
});

router.post("/world/room-invites/:id/decline", requireAuth, async (req, res) => {
  try {
    await respondToRoomInvite(req, res, "declined");
  } catch (err) {
    logger.error({ err }, "[world] room invite decline failed");
    res.status(500).json({ error: "Couldn't answer that invite. Try again." });
  }
});

/** The palace's creator-room resolver (registerWorldWs): a slug
 *  hosts a room exactly when a PUBLIC profile carries it — the
 *  same record the HTTP reads enforce. */
async function resolveCreatorRoom(slug: string): Promise<{ displayName: string } | null> {
  try {
    const [profile] = await db
      .select({ displayName: creatorProfilesTable.displayName })
      .from(creatorProfilesTable)
      .where(and(eq(creatorProfilesTable.slug, slug), eq(creatorProfilesTable.isPublic, true)))
      .limit(1);
    return profile ? { displayName: profile.displayName } : null;
  } catch (err) {
    logger.warn({ err, slug }, "[world] creator-room resolve failed — room stays closed");
    return null;
  }
}

/* ── Presence socket ────────────────────────────────────────────────────── */

interface WorldWsDeps {
  verifyToken?: AccessTokenVerifier;
  resolveIdentity?: (userId: string) => Promise<WorldIdentity>;
}

/** Default identity: the member's creator profile when they have one
 *  (their display name + avatar ride the avatar), else a plain member
 *  name from their email. Identity failure never blocks entry — it
 *  degrades to a generic member, because the room is the product. */
async function defaultResolveIdentity(userId: string, email: string | null): Promise<WorldIdentity> {
  try {
    const [profile] = await db
      .select({
        displayName: creatorProfilesTable.displayName,
        avatarUrl: creatorProfilesTable.avatarUrl,
        slug: creatorProfilesTable.slug,
      })
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.userId, userId))
      .limit(1);
    if (profile) {
      return {
        userId,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl ?? null,
        profileSlug: profile.slug,
      };
    }
  } catch (err) {
    logger.warn({ err, userId }, "[world] identity profile lookup failed — generic member identity");
  }
  const fromEmail = email?.split("@")[0]?.trim();
  return { userId, displayName: fromEmail || "Creator", avatarUrl: null, profileSlug: null };
}

/** "Walk in as" resolver: a Creative Vault pick becomes a presence
 *  character ONLY when the vault row belongs to the member (or their
 *  active team — the same visibility rule as GET /artist-vaults), is
 *  not soft-deleted, and carries something to stand in the hall
 *  with: a portrait (reference image), a living loop (reference
 *  video), a 3D body (model_url, 0352), or any mix. A video-only character resolves with its
 *  loopUrl and a null portrait — its living portrait stands in the
 *  hall instead of the pick being refused. Both URLs ride out
 *  through the standard storage-URL refresh so every screen in the
 *  hall gets fresh, working URLs. The loop is keyed by the row's
 *  identity end to end — never by the character's (user-editable)
 *  name. */
async function resolveVaultCharacter(userId: string, characterId: string): Promise<WorldCharacterRef | null> {
  try {
    const activeTeam = await getUserActiveTeam(userId);
    const [row] = await db
      .select({
        id: artistVaultsTable.id,
        name: artistVaultsTable.artist_name,
        portrait: artistVaultsTable.reference_image_url,
        loop: artistVaultsTable.reference_video_url,
        model: artistVaultsTable.model_url,
        voiceProfile: artistVaultsTable.voice_profile,
      })
      .from(artistVaultsTable)
      .where(
        and(
          eq(artistVaultsTable.id, characterId),
          isNull(artistVaultsTable.deleted_at),
          activeTeam
            ? or(
                eq(artistVaultsTable.user_id, userId),
                eq(artistVaultsTable.team_id, activeTeam.team.id),
              )
            : eq(artistVaultsTable.user_id, userId),
        ),
      )
      .limit(1);
    if (!row || (!row.portrait && !row.loop && !row.model)) return null;
    const portraitUrl = row.portrait ? await refreshSupabaseStorageUrlsDeep(row.portrait) : null;
    const loopUrl = row.loop ? await refreshSupabaseStorageUrlsDeep(row.loop) : null;
    const modelUrl = row.model ? await refreshSupabaseStorageUrlsDeep(row.model) : null;
    const portrait = typeof portraitUrl === "string" && portraitUrl ? portraitUrl.slice(0, 2048) : null;
    const loop = typeof loopUrl === "string" && loopUrl ? loopUrl.slice(0, 2048) : null;
    const model = typeof modelUrl === "string" && modelUrl ? modelUrl.slice(0, 2048) : null;
    if (!portrait && !loop && !model) return null;
    return {
      id: row.id,
      name: (row.name ?? "Character").slice(0, 80),
      portraitUrl: portrait,
      loopUrl: loop,
      /* The 3D body rides the ref (0352): the scene prefers it over
         the flat portrait and falls back to the portrait/loop when
         it cannot load. */
      modelUrl: model,
      /* G4: the character's set voice rides the ref (sanitized — raw
         JSONB is never trusted); unset stays null = neutral. */
      voiceProfile: sanitizeCharacterVoiceProfile(row.voiceProfile),
    };
  } catch (err) {
    logger.warn({ err, userId }, "[world] vault character lookup failed — pick refused");
    return null;
  }
}

/**
 * The member's Creator Level stars (THE-GAME §5(a)) — EARNED rank,
 * computed on the server from recorded work by lib/creator-rank.ts
 * (the single ladder). Until the earned-rank rewire this read the
 * highest level in level_celebrations, which the old self-picked dial
 * could write at will — a claim, not a record. Celebrations now only
 * witness crossings of this computation; they no longer define it.
 * A member with no recorded work stands at 1 star. Throws on DB
 * failure — the door degrades to a starless member identity (see
 * registerWorldWs); the moment verifier treats a failed read as "no
 * level on record" and witnesses nothing.
 */
export async function resolveCreatorStars(userId: string): Promise<number> {
  return (await getCreatorRank(userId)).stars;
}

/**
 * The witnessed-moment quest rail (THE-GAME §5(a)): the member's
 * most recent RECORDED quest claim at or after `sinceMs`, read from
 * quest_progress's claimed rows — the same rows the Treasury
 * history endpoint lists — and, since Ring 4, from
 * daily_quest_progress's claimed rows too: a Daily Quest Trio
 * claim is a win like any other, witnessed by the same rail. The
 * quest's name + reward come from the defs (server truth — the
 * daily row's own recorded reward wins, as it is what was paid);
 * a claim whose key has no def (a retired quest) is not
 * witnessable and reads as no claim. The most recent of the two
 * rails is the moment.
 */
export async function findRecentQuestClaim(
  userId: string,
  sinceMs: number,
): Promise<WorldQuestClaimFact | null> {
  try {
    const [row] = await db
      .select({ questKey: questProgressTable.questKey, claimedAt: questProgressTable.claimedAt })
      .from(questProgressTable)
      .where(
        and(
          eq(questProgressTable.userId, userId),
          isNotNull(questProgressTable.claimedAt),
          gte(questProgressTable.claimedAt, new Date(sinceMs)),
        ),
      )
      .orderBy(desc(questProgressTable.claimedAt))
      .limit(1);
    let weekly: WorldQuestClaimFact | null = null;
    if (row?.claimedAt) {
      const def = QUEST_DEFS.find((q) => q.key === row.questKey);
      if (def) {
        weekly = {
          questKey: def.key,
          questName: def.name,
          rewardVb: def.reward,
          claimedAtMs: new Date(row.claimedAt).getTime(),
        };
      }
    }
    const [dailyRow] = await db
      .select({
        questKey: dailyQuestProgressTable.questKey,
        claimedAt: dailyQuestProgressTable.claimedAt,
        rewardVb: dailyQuestProgressTable.rewardVb,
      })
      .from(dailyQuestProgressTable)
      .where(
        and(
          eq(dailyQuestProgressTable.userId, userId),
          isNotNull(dailyQuestProgressTable.claimedAt),
          gte(dailyQuestProgressTable.claimedAt, new Date(sinceMs)),
        ),
      )
      .orderBy(desc(dailyQuestProgressTable.claimedAt))
      .limit(1);
    let daily: WorldQuestClaimFact | null = null;
    if (dailyRow?.claimedAt) {
      const def = dailyQuestDef(dailyRow.questKey);
      if (def) {
        daily = {
          questKey: def.key,
          questName: def.name,
          rewardVb: dailyRow.rewardVb ?? def.rewardVb,
          claimedAtMs: new Date(dailyRow.claimedAt).getTime(),
        };
      }
    }
    if (!weekly) return daily;
    if (!daily) return weekly;
    return daily.claimedAtMs >= weekly.claimedAtMs ? daily : weekly;
  } catch (err) {
    logger.warn({ err, userId }, "[world] quest claim lookup failed — moment not witnessed");
    return null;
  }
}

/** The site's host identity, resolved exactly the way the /api/admin
 *  routes resolve it: the ADMIN_EMAILS list, case-insensitive. A
 *  world admin is never a client claim — it is this check, at the
 *  door, on the verified token's email. */
export function isWorldAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const list = (process.env["ADMIN_EMAILS"] ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.trim().toLowerCase());
}

/** Stage-claim resolver: the stream must be the member's OWN and
 *  truly live — anything else refuses the claim and the screen keeps
 *  whatever it had. */
async function resolveStageStream(userId: string, streamId: string): Promise<WorldStageLiveRef | null> {
  try {
    const [row] = await db
      .select()
      .from(liveStreamsTable)
      .where(
        and(
          eq(liveStreamsTable.id, streamId),
          eq(liveStreamsTable.user_id, userId),
          eq(liveStreamsTable.status, "live"),
        ),
      )
      .limit(1);
    if (!row) return null;
    /* Ticketed live (#31): a door'd show can't be claimed for the
       hall screen — the screen is public and the ticket is the door.
       The claim is refused here, at the same server verification
       every stage pick passes through. */
    if (isTicketed(row)) return null;
    let performerName = "Creator";
    let performerSlug: string | null = null;
    if (row.profile_id) {
      const [profile] = await db
        .select({ displayName: creatorProfilesTable.displayName, slug: creatorProfilesTable.slug })
        .from(creatorProfilesTable)
        .where(eq(creatorProfilesTable.id, row.profile_id))
        .limit(1);
      if (profile) {
        performerName = profile.displayName;
        performerSlug = profile.slug;
      }
    }
    return { streamId: row.id, title: row.title, performerName, performerSlug };
  } catch (err) {
    logger.warn({ err, userId }, "[world] stage stream lookup failed — claim refused");
    return null;
  }
}

/** Screen-video resolver: a catalog id (`video:<id>` for a published
 *  profile video, `replay:<id>` for a stream replay) becomes a
 *  playable ref only when the content is the member's own or sits on
 *  a public profile. The URL is derived here, from the row — the
 *  client never supplies one. */
async function resolveScreenVideo(userId: string, videoId: string): Promise<WorldScreenVideoRef | null> {
  try {
    const sep = videoId.indexOf(":");
    if (sep <= 0) return null;
    const kind = videoId.slice(0, sep);
    const id = videoId.slice(sep + 1);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    if (kind === "video") {
      const [row] = await db
        .select()
        .from(profileVideosTable)
        .where(and(eq(profileVideosTable.id, id), eq(profileVideosTable.isPublished, true)))
        .limit(1);
      if (!row?.videoUrl) return null;
      const [profile] = await db
        .select()
        .from(creatorProfilesTable)
        .where(eq(creatorProfilesTable.id, row.profileId))
        .limit(1);
      if (!profile || (profile.userId !== userId && !profile.isPublic)) return null;
      const url = await refreshSupabaseStorageUrlsDeep(row.videoUrl);
      if (typeof url !== "string" || !url) return null;
      return {
        id: videoId,
        title: row.title.slice(0, 120),
        url: url.slice(0, 2048),
        mediaKind: mediaKindOf(url),
        creatorName: profile.displayName,
      };
    }
    if (kind === "replay") {
      const [row] = await db
        .select()
        .from(liveStreamsTable)
        .where(and(eq(liveStreamsTable.id, id), isNotNull(liveStreamsTable.vod_url)))
        .limit(1);
      if (!row?.vod_url) return null;
      let creatorName: string | null = null;
      let own = row.user_id === userId;
      if (row.profile_id) {
        const [profile] = await db
          .select()
          .from(creatorProfilesTable)
          .where(eq(creatorProfilesTable.id, row.profile_id))
          .limit(1);
        if (profile) {
          creatorName = profile.displayName;
          own = own || profile.isPublic;
        }
      }
      if (!own) return null;
      const url = await refreshSupabaseStorageUrlsDeep(row.vod_url);
      if (typeof url !== "string" || !url) return null;
      return {
        id: videoId,
        title: row.title.slice(0, 120),
        url: url.slice(0, 2048),
        mediaKind: mediaKindOf(url),
        creatorName,
      };
    }
    return null;
  } catch (err) {
    logger.warn({ err, userId }, "[world] screen video lookup failed — pick refused");
    return null;
  }
}

/** Jukebox resolver: a catalog id (`track:<uuid>`) becomes a
 *  playable ref only when the track is truly published and sits on
 *  the member's own profile or a public one. The URL is derived
 *  here, from the row — the client never supplies one. Mirrors
 *  resolveScreenVideo deliberately: same id-only discipline. */
async function resolveJukeboxTrack(userId: string, trackId: string): Promise<WorldJukeboxTrackRef | null> {
  try {
    if (!trackId.startsWith("track:")) return null;
    const id = trackId.slice("track:".length);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [row] = await db
      .select()
      .from(profileTracksTable)
      .where(and(eq(profileTracksTable.id, id), eq(profileTracksTable.isPublished, true)))
      .limit(1);
    if (!row?.audioUrl) return null;
    const [profile] = await db
      .select()
      .from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.id, row.profileId))
      .limit(1);
    if (!profile || (profile.userId !== userId && !profile.isPublic)) return null;
    const url = await refreshSupabaseStorageUrlsDeep(row.audioUrl);
    if (typeof url !== "string" || !url) return null;
    return {
      id: trackId,
      title: row.title.slice(0, 120),
      url: url.slice(0, 2048),
      durationSec: row.durationSec,
      creatorName: profile.displayName,
      artworkUrl: row.artworkUrl,
    };
  } catch (err) {
    logger.warn({ err, userId }, "[world] jukebox track lookup failed — pick refused");
    return null;
  }
}

export function registerWorldWs(gateway: LiveWsGateway, deps: WorldWsDeps = {}): WorldPalace {
  const verify = deps.verifyToken ?? verifyAccessToken;
  const hub = new RoomHub();
  /* The World's locks (Lane F, migration 0179): one store per
   * palace, hydrated from the tables before the first door can
   * be knocked on. The hydrate is async and the mount is not, so
   * it runs fire-and-forget with a loud failure log — the window
   * is one indexed read at boot, and a failed read fails the
   * doors OPEN (no locks) rather than locking the palace shut. */
  const lockStore = new WorldLockStore();
  void lockStore.load().catch((err) => {
    logger.error({ err }, "[world] lock store failed to load — locks not enforced until a successful reload");
  });
  const palace = new WorldPalace(
    hub,
    {
      resolveCharacter: resolveVaultCharacter,
      resolveStageStream,
      resolveScreenVideo,
      resolveJukeboxTrack,
      /* Drop spectacles (3.4) pay through the existing drop rails —
       * the claimer owns the weekly budget check + grant + ledger. */
      claimWorldDrop: claimSpectacleDrop,
      /* The King's daily moment (Ring 3): the hall's gift claims
       * pay through the weekly quest pool — the claimer owns the
       * window check, the pool envelope, the once-a-day ledger and
       * the grant (lib/world-king-moment). Only the hall receives
       * the full deps object, so only the hall can hold court. */
      claimKingMoment: createKingMomentClaimer(),
      /* Stage tips from seats (Ring 3, item 3.3): the transfer
       * (debit → world_stage_tips ledger → performer credit,
       * refunds on failure) lives in lib/world-stage-tips; the
       * palace hands it to the two stage rooms (hall + Music
       * Hall). No fee — no house rule prices a cut of VB tips. */
      tipStagePerformer: createStageTipper(),
      /* Stage shoutouts from seats (Ring 3, item 3.3 remainder):
       * the purchase (price from the performer's shoutout rail
       * settings → debit → world_stage_shoutouts ledger →
       * performer credit of the net after the rail's flat 5%,
       * refunds on failure) lives in lib/world-stage-shoutouts;
       * the palace hands it to the same two stage rooms. */
      shoutOutStagePerformer: createStageShoutouter(),
      /* "Your First 10 Minutes" (Ring 3, Phase 6): the rooms note
       * the tutorial verbs (walk to the King, enter the Treasury,
       * applaud at a show); the rail in lib/world-tutorial owns
       * the progress. Palace-wide like the other witnessed rails. */
      noteTutorialAction: createTutorialActionNotifier(),
      /* Witnessed moments (THE-GAME §5(a)): the rooms verify quest +
       * levelup intents against these rails. A failed stars read is
       * "no level on record" — the moment is refused, never guessed. */
      resolveStars: async (userId) => {
        try {
          return await resolveCreatorStars(userId);
        } catch (err) {
          logger.warn({ err, userId }, "[world] stars lookup failed — moment not witnessed");
          return null;
        }
      },
      findRecentQuestClaim,
    },
    /* Creator Rooms (3.5): doorway transfers to a `creator:<slug>`
     * resolve the slug against the public profile record before
     * the room materializes. The lock store (Lane F) rides the
     * same deps: every room the palace builds consults it at its
     * door, and the operator's Tier-4 lock commands write it. */
    { resolveCreatorRoom, lockStore },
  );
  activePalace = palace;
  /* Presence truth: reap frame-silent peers on a tick — a dead
   * browser's close cannot be trusted to arrive through the
   * hosting router (see WORLD_PEER_STALE_MS in lib/world-room). */
  palace.startPresenceSweeper();

  gateway.register("/api/world/ws", async ({ socket, query }) => {
    const token = query.get("token");
    const auth = token ? await verify(token).catch(() => null) : null;
    /* A guest's per-tab session id: sanitized to a tame charset —
     * anything else is treated as no id (the guest still enters;
     * their rejoins just can't replace a ghost until it goes
     * stale). Members never use it; their account is the key. */
    const guestRaw = query.get("guest");
    const guestSessionId =
      guestRaw && /^[A-Za-z0-9_-]{8,64}$/.test(guestRaw) ? guestRaw : null;

    let identity: WorldIdentity;
    if (auth) {
      identity = deps.resolveIdentity
        ? await deps.resolveIdentity(auth.userId).catch(() => ({
            userId: auth.userId,
            displayName: "Creator",
            avatarUrl: null,
            profileSlug: null,
          }))
        : await defaultResolveIdentity(auth.userId, auth.email);
    } else {
      identity = {
        userId: null,
        displayName: "Guest",
        avatarUrl: null,
        profileSlug: null,
        guestSessionId,
      };
    }
    /* Host authority rides the verified token's email — resolved
     * here, server-side, the same way the admin routes resolve it. */
    identity = { ...identity, admin: auth ? isWorldAdminEmail(auth.email) : false };

    /* Creator Level stars ride the identity too — resolved here,
     * at the door, from the API's level rails (resolveCreatorStars),
     * never from anything the client sent. A failed read degrades
     * to a starless member: the room still opens, the nameplate
     * simply shows no stars yet. Guests never reach this line. */
    if (identity.userId) {
      try {
        identity = { ...identity, stars: await resolveCreatorStars(identity.userId) };
      } catch (err) {
        logger.warn({ err, userId: identity.userId }, "[world] stars lookup failed at the door — starless member");
      }
    }

    const client = socket as unknown as WsClientSocket;
    /* Everyone enters through the front door — the King's Plaza
     * (Open World Phase 1); doorways move them after. The
     * directory rides the attach's change broadcast — the joiner
     * is inside when it fires, so entry carries exactly one
     * palace.directory frame, right after the welcome. */
    if (!palace.enterPalace(client, identity)) return; // room_full already sent
    socket.on("message", (data) => {
      try {
        palace.handleFrame(client, data.toString());
      } catch (err) {
        logger.warn({ err }, "[world] frame handling failed");
      }
    });
    socket.on("close", () => palace.detach(client));
    socket.on("error", () => palace.detach(client));
  });

  return palace;
}

/**
 * Start the palace calendar's scheduler tick (World Events, lib/
 * world-events): every WORLD_EVENT_TICK_MS it starts due stage
 * shows / listening parties / drops in their rooms, ends what's
 * over, and refreshes the directory slate. Called once from
 * index.ts after the WS mount — tests drive the scheduler class
 * directly instead, so no interval ever runs under vitest. The
 * first tick runs immediately: a restart mid-show re-drives the
 * live events' room state instead of stranding them.
 */
export function startWorldEventScheduler(palace: WorldPalace): { stop: () => void } {
  const scheduler = new WorldEventScheduler({
    palace,
    resolveScreenVideo,
    resolveJukeboxTrack,
  });
  const run = () => {
    void scheduler.tick().catch((err) => {
      logger.warn({ err }, "[world-events] scheduler tick failed");
    });
  };
  run();
  const timer = setInterval(run, WORLD_EVENT_TICK_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

/**
 * Start the King's daily moment scheduler (Ring 3, lib/
 * world-king-moment): every KING_MOMENT_TICK_MS it fires the day's
 * moment if the palace hasn't held it yet (herald through the
 * announce channel + the hall's claim window opens) and keeps the
 * hall's standing window in step with the durable king_moments
 * row. Called once from index.ts after the WS mount — tests drive
 * the scheduler class directly, so no interval runs under vitest.
 * The first tick runs immediately: a restart mid-window repairs
 * the hall's claim state from the row.
 */
export function startKingMomentScheduler(palace: WorldPalace): { stop: () => void } {
  const scheduler = new KingMomentScheduler({ palace });
  const run = () => {
    void scheduler.tick().catch((err) => {
      logger.warn({ err }, "[king-moment] scheduler tick failed");
    });
  };
  run();
  const timer = setInterval(run, KING_MOMENT_TICK_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

/**
 * Start the court season scheduler (Ring 4, lib/world-court-season):
 * every COURT_SEASON_TICK_MS it settles the oldest ended season
 * that has no frozen settlement yet — the standings freeze into
 * court_season_settlements (migration 0153) and the court is
 * heralded through the announce channel, exactly once per season
 * (the settlement row's primary key is the idempotency). Called
 * once from index.ts after the WS mount — tests drive the
 * scheduler class directly, so no interval runs under vitest. The
 * first tick runs immediately: a restart after a season's turn
 * settles it on boot.
 */
export function startCourtSeasonScheduler(palace: WorldPalace): { stop: () => void } {
  const scheduler = new CourtSeasonScheduler({
    palace,
    /* Lane G: the settling herald is a winner-herald duty — the
       gate carries its switch, its dedupe and its audit row. The
       settlement itself is never gated. */
    heraldGate: ({ season, outcome }) =>
      gateCourtSeasonHerald({ season, outcome }),
  });
  const run = () => {
    void scheduler.tick().catch((err) => {
      logger.warn({ err }, "[court-season] scheduler tick failed");
    });
  };
  run();
  const timer = setInterval(run, COURT_SEASON_TICK_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

/**
 * Start The Crowns scheduler (N8, lib/the-crowns): every
 * CROWNS_TICK_MS it decides the oldest ended year that has no
 * frozen row yet — the year's published categories freeze into
 * house_crown_years (provisional migration 0283_the_crowns) and
 * the court is heralded through the announce channel, exactly
 * once per year (the year's primary key is the idempotency).
 * Called once from index.ts after the WS mount — tests drive the
 * scheduler class directly, so no interval runs under vitest.
 * The first tick runs immediately: a restart after a year's turn
 * decides it on boot.
 */
export function startCrownsScheduler(palace: WorldPalace): { stop: () => void } {
  const scheduler = new CrownsScheduler({ palace });
  const run = () => {
    void scheduler.tick().catch((err) => {
      logger.warn({ err }, "[crowns] scheduler tick failed");
    });
  };
  run();
  const timer = setInterval(run, CROWNS_TICK_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

/**
 * Start the Cover Fridays cadence (N19, lib/cover-fridays):
 * every COVER_FRIDAYS_TICK_MS it ensures the current week's
 * cover challenge exists (the house theme's contest, created
 * from the published rotation — never admin-launched) and
 * crowns the oldest past week whose Monday has arrived, the
 * King's pick claimed by the challenge's status flip so the
 * crowning and its herald fire exactly once. Called once from
 * index.ts after the WS mount (the herald rides the palace
 * announce channel); tests drive the scheduler class directly.
 */
export function startCoverFridaysScheduler(palace: WorldPalace): { stop: () => void } {
  const scheduler = new CoverFridaysScheduler({ palace });
  const run = () => {
    void scheduler.tick().catch((err) => {
      logger.warn({ err }, "[cover-fridays] scheduler tick failed");
    });
  };
  run();
  const timer = setInterval(run, COVER_FRIDAYS_TICK_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

export default router;
