/**
 * crownfall.ts — Crownfall Run ONLINE (owner directive, Nov 10 2026:
 * "Crownfall Run should be multiplayer online 30 rooms max"): co-op
 * party rooms in the Arcade.
 *
 *   POST /api/arcade/crownfall/rooms        create a room (host = caller)
 *   GET  /api/arcade/crownfall/rooms        open lobbies (discovery)
 *   GET  /api/arcade/crownfall/rooms/:code  one room's public snapshot
 *   GET  /api/arcade/crownfall/meta         the caller's prestige meta
 *   PUT  /api/arcade/crownfall/meta         sync it (monotonic merge)
 *   WS   /api/arcade/crownfall/ws?token=<JWT>&code=…  join + play
 *        (engine: lib/crownfall-rooms.ts)
 *        code=CROWNFALL_QUICK_MATCH_CODE (or no code) asks for
 *        matchmaking instead: the referee seats the player in the
 *        fullest open lobby, or opens a fresh room for them — the
 *        welcome frame names the room they landed in. Private room
 *        codes work exactly as before.
 *
 * Rooms are ephemeral socket state — no room rows, no migration. The
 * durable output of a run is the score each player submits through
 * the existing POST /api/arcade/scores, which validates party runs
 * against the manager's in-memory run receipts (see
 * crownfallRooms.getReceipt). At most CROWNFALL_MAX_ROOMS (30) rooms
 * are live at once site-wide; the 31st create is refused with an
 * honest 429. Auth is required throughout: multiplayer is members'
 * play (guests can't play — the World access law), and a run's
 * receipt has to belong to somebody.
 *
 * MONEY BOUNDARY: no Visual Bucs stakes, entry fees, or payouts exist
 * here. Nothing in this file imports or calls a credits function.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, creatorProfilesTable, crownfallMetaTable } from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import {
  LiveWsGateway,
  RoomHub,
  verifyAccessToken,
  type AccessTokenVerifier,
  type WsClientSocket,
} from "../lib/live-ws";
import {
  CrownfallRooms,
  CrownfallRoomCapError,
  CROWNFALL_MAX_ROOMS,
  CROWNFALL_QUICK_MATCH_CODE,
  normalizeCode,
  type CrownfallIdentity,
} from "../lib/crownfall-rooms";
import {
  CROWNFALL_META_DEFAULTS,
  mergeCrownfallMeta,
  sanitizeCrownfallMeta,
  type CrownfallMeta,
} from "../lib/crownfall-meta";

const router = Router();

/* ── Shared room manager (one per process; tests build their own) ───── */

/** The process-wide manager: HTTP creation/discovery, the WS join,
 *  and the arcade score route's receipt lookups must all see the same
 *  rooms, so every layer shares this instance. */
export const crownfallRooms = new CrownfallRooms(new RoomHub());

/* Idle-room sweep on the gateway heartbeat's cadence class (30s):
 * rooms nobody is connected to anymore are dropped from memory. */
const sweepTimer = setInterval(() => crownfallRooms.sweep(), 30_000);
sweepTimer.unref?.();

/* ── Identity ───────────────────────────────────────────────────────── */

/** Member identity from their creator profile when they have one,
 *  else a plain name from their email. Mirrors the Party/World
 *  resolver: identity failure degrades to a generic member, never
 *  blocks play. */
async function defaultResolveIdentity(userId: string, email: string | null): Promise<CrownfallIdentity> {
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
    logger.warn({ err, userId }, "[crownfall] identity profile lookup failed — generic member identity");
  }
  const fromEmail = email?.split("@")[0]?.trim();
  return { userId, displayName: fromEmail || "Creator", avatarUrl: null, profileSlug: null };
}

/** Identity for HTTP-created rooms (the host's display name becomes
 *  the default room name: "<Name>'s Run"). */
async function identityForUser(userId: string): Promise<CrownfallIdentity> {
  return defaultResolveIdentity(userId, null);
}

/* ── HTTP: rooms ────────────────────────────────────────────────────── */

const createSchema = z.object({
  name: z.string().max(80).optional(),
});

router.post("/arcade/crownfall/rooms", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "That room name is too long — keep it under 80 characters." });
    return;
  }
  const userId = req.userId!;
  try {
    const host = await identityForUser(userId);
    const room = crownfallRooms.createRoom(host, { name: parsed.data.name ?? null });
    res.status(201).json({
      room,
      joinPath: `/arcade?room=${room.code}`,
      wsPath: "/api/arcade/crownfall/ws",
    });
  } catch (err) {
    if (err instanceof CrownfallRoomCapError) {
      res.status(429).json({
        error: `All ${CROWNFALL_MAX_ROOMS} Crownfall rooms are full right now — join one from the list, or try again in a bit.`,
        cap: CROWNFALL_MAX_ROOMS,
      });
      return;
    }
    logger.error({ err, userId }, "[crownfall] room creation failed");
    res.status(500).json({ error: "Could not open the room" });
  }
});

router.get("/arcade/crownfall/rooms", requireAuth, publicApiLimiter, async (_req: Request, res: Response) => {
  res.json({ rooms: crownfallRooms.listOpenRooms(), cap: CROWNFALL_MAX_ROOMS });
});

router.get("/arcade/crownfall/rooms/:code", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const room = crownfallRooms.getRoom(normalizeCode(String(req.params["code"] ?? "")));
  if (!room) {
    res.status(404).json({ error: "That room isn't open. Check the code and try again." });
    return;
  }
  res.json({ room });
});

/* ── HTTP: prestige meta (the adapter's server home, migration 0336) ── */

async function loadStoredMeta(userId: string): Promise<CrownfallMeta> {
  const [row] = await db
    .select({
      tier: crownfallMetaTable.tier,
      lifetimeKills: crownfallMetaTable.lifetimeKills,
      lifetimeBossKills: crownfallMetaTable.lifetimeBossKills,
      bestDepth: crownfallMetaTable.bestDepth,
      achievements: crownfallMetaTable.achievements,
      lastBountyDay: crownfallMetaTable.lastBountyDay,
    })
    .from(crownfallMetaTable)
    .where(eq(crownfallMetaTable.userId, userId))
    .limit(1);
  return row ? sanitizeCrownfallMeta(row) : { ...CROWNFALL_META_DEFAULTS };
}

router.get("/arcade/crownfall/meta", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const userId = req.userId!;
  try {
    res.json({ meta: await loadStoredMeta(userId) });
  } catch (err) {
    logger.error({ err, userId }, "[crownfall] prestige meta load failed");
    res.status(500).json({ error: "Could not load your Crownfall prestige" });
  }
});

router.put("/arcade/crownfall/meta", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const userId = req.userId!;
  try {
    /* The fold is monotonic: whatever the device sends, stored
       progress can only rise to meet it — a stale device can never
       roll a tier or a lifetime counter back. The response is the
       merged truth, which the client folds into its device copy. */
    const merged = mergeCrownfallMeta(
      await loadStoredMeta(userId),
      sanitizeCrownfallMeta(req.body ?? {}),
    );
    await db
      .insert(crownfallMetaTable)
      .values({ userId, ...merged, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: crownfallMetaTable.userId,
        set: { ...merged, updatedAt: new Date() },
      });
    res.json({ meta: merged });
  } catch (err) {
    logger.error({ err, userId }, "[crownfall] prestige meta save failed");
    res.status(500).json({ error: "Could not save your Crownfall prestige" });
  }
});

/* ── WebSocket: join + play ─────────────────────────────────────────── */

interface CrownfallWsDeps {
  verifyToken?: AccessTokenVerifier;
  resolveIdentity?: (userId: string, email: string | null) => Promise<CrownfallIdentity>;
  rooms?: CrownfallRooms;
}

export function registerCrownfallWs(gateway: LiveWsGateway, deps: CrownfallWsDeps = {}): CrownfallRooms {
  const verify = deps.verifyToken ?? verifyAccessToken;
  const rooms = deps.rooms ?? crownfallRooms;

  gateway.register("/api/arcade/crownfall/ws", async ({ socket, query }) => {
    const rawCode = query.get("code");
    const code = normalizeCode(rawCode ?? "");
    const token = query.get("token");
    const auth = token ? await verify(token).catch(() => null) : null;
    const client = socket as unknown as WsClientSocket;
    if (!auth) {
      // No guests in the Crownfall rooms: multiplayer is members'
      // play, and a run receipt has to belong to an account.
      try {
        client.send(JSON.stringify({ type: "error", code: "auth_required", message: "Sign in to play Crownfall Run online." }));
      } catch {
        /* closing anyway */
      }
      try {
        socket.close(4401, "auth_required");
      } catch {
        /* already gone */
      }
      return;
    }
    const identity = deps.resolveIdentity
      ? await deps.resolveIdentity(auth.userId, auth.email).catch(() => ({
          userId: auth.userId,
          displayName: "Creator",
          avatarUrl: null,
          profileSlug: null,
        }))
      : await defaultResolveIdentity(auth.userId, auth.email);

    /* Quick match names no room (the QUICK sentinel, or no code at
       * all): the referee places the player. Placement + seating are
       * one synchronous act inside quickMatch — no await sits between
       * the pick and the seat, so simultaneous matches can't collide.
       * Auth above already refused guests: matchmaking is members'
       * play exactly like a code join. */
    const placed =
      rawCode === null || code === "" || code === CROWNFALL_QUICK_MATCH_CODE
        ? rooms.quickMatch(client, identity)
        : rooms.attach(client, code, identity);
    if (!placed) return; // refusal already sent
    socket.on("message", (data) => {
      try {
        rooms.handleFrame(client, data.toString());
      } catch (err) {
        logger.warn({ err, code }, "[crownfall] frame handling failed");
      }
    });
    socket.on("close", () => rooms.detach(client));
    socket.on("error", () => rooms.detach(client));
  });

  return rooms;
}

export default router;
