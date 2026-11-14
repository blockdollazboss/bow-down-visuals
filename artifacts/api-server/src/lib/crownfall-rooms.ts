/**
 * crownfall-rooms.ts — Crownfall Run ONLINE (owner directive, Nov 10
 * 2026: "Crownfall Run should be multiplayer online 30 rooms max"):
 * co-op party rooms riding the shared live gateway, built directly on
 * the Party Games pattern (lib/party-rooms.ts).
 *
 * Rooms are EPHEMERAL socket state (like Party rooms and the World's
 * presence): a room exists in this process exactly as long as it is
 * being played in. No room rows, no migration — the only durable
 * output of a run is the score each player submits afterwards through
 * the existing arcade score route, which validates against a
 * short-lived in-memory RECEIPT this manager issues at run end (see
 * getReceipt). A server restart ends live rooms; receipts live 15
 * minutes, which is all the score route needs.
 *
 * SYNC MODEL — "soft sync" + server referee. The Crownfall floor
 * generator is deterministic (mulberry32(runSeed + depth * 7919)), so
 * every client builds the IDENTICAL floor from the shared seed: foe
 * identity party-wide is (depth, foe index), placed-coin identity is
 * (depth, pickup index). Each client simulates foes locally and
 * streams its King state (~15 Hz); the server relays it stamped with
 * the sender's peerId. The server referees everything that becomes
 * score:
 *   - `foe.roster` — the first client into a floor registers the foe
 *     list (type/elite/maxHp per index), sanity-capped against the
 *     game's own construction maxima (see crownfallMaxFoeHp).
 *   - `foe.hit` — damage accumulates server-side; the hit that crosses
 *     maxHp is credited the kill (`foe.down`). Per-hit damage is
 *     clamped to [1, 200]; down players cannot deal damage.
 *   - Coin drops are rolled HERE (the single-player table: boss/elite
 *     drop exactly 2, a regular foe drops 1 at 30%; a hurt killer may
 *     also earn a personal heart at 12%) and broadcast as `coin.spawn`.
 *     The first `coin.take` claim wins; the winner's PER-PLAYER purse
 *     is credited and `coin.taken` is broadcast.
 *   - The door opens PER PLAYER when their floor's roster is down
 *     (`floor.cleared` for that floor). Progression is independent
 *     (owner directive, Nov 14 2026: "They should be able to move
 *     forward without me and I should be able to catch up"): a
 *     player sends `door.enter` and descends ALONE (`floor.begin` is
 *     unicast, carrying the new floor's snapshot when a teammate has
 *     already been there). Floors are state per depth, shared by
 *     whoever is on them — a room a teammate cleared stays cleared,
 *     so the player behind walks straight through. Dead players
 *     spectate their floor out and are carried to the next floor —
 *     revived at 50% max HP (client-applied; the fraction is
 *     CROWNFALL_REVIVE_HP_FRACTION, mirrored by the client) — the
 *     moment their floor clears.
 *   - Pause is per player (same directive: "Should be able to pause,
 *     exit"): `pause` freezes that player's King — the referee
 *     accepts no hits, door entries or falls from a paused seat and
 *     the roster shows the pause — while the run goes on for the
 *     others. `leave` ends a player's run on the spot: their receipt
 *     is issued, their King is removed from the floor at once, and
 *     the run continues for the rest; when the last player leaves,
 *     the run ends. A disconnect mid-run removes the King the same
 *     way — the seat is kept as a SPECTATOR (purse, kills and depth
 *     survive), and a reconnect rejoins as a spectator until their
 *     next floor begins, per the fall rule.
 *   - A party wipe (every connected player down) ends the run:
 *     `run.ended` carries the final tallies and receipts are issued.
 *
 * Score honesty: per-player tallies (kills / purse / depth) are
 * counted HERE from refereed events, never read from client totals,
 * and the multiplayer caps in lib/arcade-rules only widen the solo
 * pacing bound for runs a receipt vouches for.
 *
 * MONEY BOUNDARY: this engine knows nothing about Visual Bucs. No
 * entry fee, no wager, no prize. The coins here are in-game Crownfall
 * coins (score + the in-game upgrade economy), per player.
 *
 * Protocol (JSON frames; hub room name `crownfall:<CODE>`):
 *   client → server
 *     { type: "start" }                                host, lobby only
 *     { type: "state", x, y, faceX, faceY, hp, maxhp, firing, down, away, paused }
 *     { type: "foe.roster", depth, foes: [{ id, type, elite, maxHp }], placed }
 *     { type: "foe.hit", foeId, dmg, x, y }
 *     { type: "coin.take", coinId }
 *     { type: "door.enter" }
 *     { type: "player.down" }
 *     { type: "pause", paused }                        freeze/unfreeze my King
 *     { type: "leave" }                                end my run now
 *   server → client
 *     { type: "welcome", code, you, room, run }        snapshot on join
 *     { type: "players", players }                     roster/tallies
 *     { type: "host.changed", peerId }
 *     { type: "run.started", seed, depth, players }
 *     { type: "state", peerId, ... }                   relayed King state
 *     { type: "foe.hp", foeId, hp }                    throttled
 *     { type: "foe.down", foeId, byPeerId, x, y }
 *     { type: "coin.spawn", coinId, x, y, kind, onlyPeerId }
 *     { type: "coin.taken", coinId, byPeerId, purse }
 *     { type: "floor.cleared", depth }
 *     { type: "floor.begin", depth, seed }
 *     { type: "player.down", peerId }
 *     { type: "run.ended", reason, players }
 *     { type: "error", code, message } / { type: "room_full", cap } + close
 *
 * QUICK MATCH (owner directive, Nov 14 2026: "it should be an automatic
 * online connect with whoever's online like matchmaking — also with
 * private invites like this"): a socket that arrives with the code
 * CROWNFALL_QUICK_MATCH_CODE (or no code) names no room — the referee
 * places the player instead (see quickMatch). Private invites — room
 * codes and the lobby list — are untouched: quick match is a second
 * door into the same lobbies, never a replacement for them.
 */
import { RoomHub, WS_OPEN, type WsClientSocket } from "./live-ws";
import { sweepTtlEntries, capMapSize } from "./sweep-map";

/** Owner's cap: at most 30 Crownfall rooms live at once, site-wide. */
export const CROWNFALL_MAX_ROOMS = 30;
export const CROWNFALL_MAX_PLAYERS = 4;
/** The handshake "code" that asks for matchmaking instead of naming a
 *  room: 5 letters, never a real room code (codes are 6 chars and I is
 *  outside their alphabet), so it can never collide with an invite. */
export const CROWNFALL_QUICK_MATCH_CODE = "QUICK";
/** A dead player revives at the next floor start with this fraction
 *  of their max HP (the brief's pick: 50%). Applied by the client;
 *  stated here so the protocol has one home. */
export const CROWNFALL_REVIVE_HP_FRACTION = 0.5;

const MAX_FRAME_CHARS = 8192;
const EMPTY_ROOM_MS = 2 * 60_000;
const IDLE_ROOM_MS = 10 * 60_000;
const RECEIPT_TTL_MS = 15 * 60_000;
const RECEIPT_MAX_ENTRIES = 5000;
/* Single-player construction bounds (client genFloor / arcade-rules,
 * v2 construction): at most 24 foes a floor (AMBUSH rooms included),
 * at most 14 placed crowns a floor (JACKPOT VAULT). The referee
 * mirrors the client that actually ships — a roster inside these
 * bounds is honest, beyond them forged. */
const MAX_FOES_PER_FLOOR = 24;
const MAX_PLACED_COINS = 14;
/* A single bolt hit can never honestly exceed this: base damage 10,
 * the Turbo Damage upgrade multiplies 1.3× per pick with no cap on
 * picks, so the clamp is generous — it exists to stop a forged frame
 * one-shotting a boss, not to price real builds. */
const MAX_HIT_DMG = 200;
/* Foe HP sync: at most one `foe.hp` broadcast per foe per window, so
 * boss bars stay honest without flooding the room. */
const FOE_HP_BROADCAST_MS = 150;
/* Drop table — the single-player killEnemy rates, rolled server-side. */
const DROP_COIN_CHANCE = 0.3;
const DROP_HEART_CHANCE = 0.12;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;
const FOE_TYPES = ["chaser", "shooter", "dasher", "charger", "spambot", "boss"] as const;

export type CrownfallFoeType = (typeof FOE_TYPES)[number];
export type CrownfallPhase = "lobby" | "playing" | "cleared" | "ended";

export interface CrownfallIdentity {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  profileSlug: string | null;
}

export interface CrownfallKingState {
  x: number;
  y: number;
  faceX: number;
  faceY: number;
  hp: number;
  maxhp: number;
  firing: boolean;
  down: boolean;
  away: boolean;
  paused: boolean;
}

interface CrownfallPlayerDto {
  peerId: string;
  displayName: string;
  avatarUrl: string | null;
  profileSlug: string | null;
  isHost: boolean;
  connected: boolean;
  alive: boolean;
  down: boolean;
  /** The floor this player is on — progression is per player. */
  depth: number;
  /** Frozen by their own pause: their King can't act or be hurt. */
  paused: boolean;
  /** Off the floor: left mid-run (seat kept) or rejoined and waiting
   *  for their next floor. Their King is NOT in the room. */
  spectating: boolean;
  purse: number;
  kills: number;
}

export interface CrownfallRoomDto {
  code: string;
  name: string;
  phase: CrownfallPhase;
  hostPeerId: string;
  players: CrownfallPlayerDto[];
  /** Current floor (1 while the room is still a lobby). */
  depth: number;
  maxPlayers: number;
  createdAt: number;
}

/** What a rejoining client needs to rebuild the live floor: which
 *  foes are already down / hurt, which coins are gone, and the drop
 *  coins still lying on the floor. */
export interface CrownfallFloorSnapshot {
  depth: number;
  foes: { id: number; hp: number; maxHp: number; down: boolean }[];
  coinsTaken: string[];
  coinsLive: { coinId: string; x: number; y: number; kind: "crown" | "heart"; onlyPeerId: string | null }[];
}

export interface CrownfallRunSnapshot {
  seed: number;
  /** The reconnecting player's OWN floor (progression is per player). */
  depth: number;
  phase: CrownfallPhase;
  floor: CrownfallFloorSnapshot | null;
  /** True when the seat rejoins as a spectator: their King watches
   *  this floor and rises at the next one (the fall rule). */
  spectating: boolean;
}

/** The server's own record of a finished run, kept briefly so the
 *  arcade score route can validate a multiplayer submission against
 *  facts (party size, server elapsed time) instead of client claims. */
export interface CrownfallRunReceipt {
  userId: string;
  code: string;
  playerCount: number;
  startedAt: number;
  endedAt: number;
  elapsedMs: number;
  depth: number;
  kills: number;
  coins: number;
}

/** Thrown by createRoom when the site-wide room cap is reached; the
 *  route layer turns it into an honest 429. */
export class CrownfallRoomCapError extends Error {
  constructor() {
    super("All Crownfall rooms are busy right now.");
    this.name = "CrownfallRoomCapError";
  }
}

interface CrownfallRoomsDeps {
  now?: () => number;
  rng?: () => number;
}

interface Player extends CrownfallIdentity {
  peerId: string;
  socket: WsClientSocket | null;
  connected: boolean;
  joinedSeq: number;
  alive: boolean;
  down: boolean;
  /** Their own current floor — players progress independently. */
  depth: number;
  paused: boolean;
  spectating: boolean;
  purse: number;
  kills: number;
  receiptIssued: boolean;
  lastState: CrownfallKingState | null;
}

interface FoeState {
  id: number;
  type: CrownfallFoeType;
  elite: boolean;
  maxHp: number;
  hp: number;
  down: boolean;
  lastHpSentAt: number;
}

interface CoinState {
  coinId: string;
  kind: "crown" | "heart";
  x: number;
  y: number;
  /** Hearts are personal: only this peer may see/claim the coin. */
  onlyPeerId: string | null;
  takenBy: string | null;
  placed: boolean;
}

interface FloorState {
  depth: number;
  rosterBy: string | null;
  foes: Map<number, FoeState>;
  coins: Map<string, CoinState>;
  coinSeq: number;
  /** The whole roster is down: the door is open on this floor and
   *  stays open — a player behind walks straight through. */
  cleared: boolean;
}

interface Room {
  code: string;
  name: string;
  phase: CrownfallPhase;
  hostUserId: string;
  createdAt: number;
  players: Player[];
  seq: number;
  seed: number;
  /** Live floor state per depth — several floors of one run can be
   *  occupied at once now that players progress independently. */
  floors: Map<number, FloorState>;
  runStartedAt: number;
  /** The run's party size as it stood when the run began — receipts
   *  vouch for THIS, even for a player who leaves mid-run (they
   *  played in the full party, however the room later thins). */
  runPlayerCount: number;
  emptySince: number | null;
  lastActivityAt: number;
}

/** The most HP a foe of this kind can honestly have on this floor —
 *  the client's own construction (genFloor): regular foes scale
 *  1 + (d−1)·0.22 off their base (chaser 26, charger 30, dasher and
 *  spambot 22, shooter 20), elites multiply ×1.9, the boss is
 *  330 × (1 + (⌊d/5⌋−1)·0.6). A roster claiming more is forged.
 *  15% + a small flat slack absorbs float rounding. */
export function crownfallMaxFoeHp(depth: number, type: CrownfallFoeType, elite: boolean): number {
  const d = Math.max(1, Math.floor(depth) || 1);
  const hpScale = 1 + (d - 1) * 0.22;
  let base: number;
  if (type === "boss") base = 330 * (1 + (Math.floor(d / 5) - 1) * 0.6);
  else if (type === "chaser") base = 26 * hpScale;
  else if (type === "charger") base = 30 * hpScale;
  else if (type === "dasher" || type === "spambot") base = 22 * hpScale;
  else base = 20 * hpScale;
  if (elite && type !== "boss") base *= 1.9;
  return Math.ceil(base * 1.15) + 2;
}

function freshFloor(depth: number): FloorState {
  return { depth, rosterBy: null, foes: new Map(), coins: new Map(), coinSeq: 0, cleared: false };
}

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export class CrownfallRooms {
  private rooms = new Map<string, Room>();
  private socketRoom = new Map<WsClientSocket, Room>();
  private receipts = new Map<string, CrownfallRunReceipt>();
  private peerCounter = 0;
  private readonly now: () => number;
  private readonly rng: () => number;

  constructor(
    private hub: RoomHub,
    deps: CrownfallRoomsDeps = {},
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.rng = deps.rng ?? (() => Math.random());
  }

  /* ── Room creation / discovery (HTTP layer calls these) ──────────── */

  createRoom(host: CrownfallIdentity, opts: { name?: string | null } = {}): CrownfallRoomDto {
    if (this.rooms.size >= CROWNFALL_MAX_ROOMS) throw new CrownfallRoomCapError();
    let code = this.newCode();
    while (this.rooms.has(code)) code = this.newCode();
    const fallback = `${host.displayName}'s Run`;
    const name = sanitizeRoomName(opts.name) ?? fallback;
    const room: Room = {
      code,
      name,
      phase: "lobby",
      hostUserId: host.userId,
      createdAt: this.now(),
      players: [],
      seq: 0,
      seed: 0,
      floors: new Map(),
      runStartedAt: 0,
      runPlayerCount: 0,
      emptySince: null,
      lastActivityAt: this.now(),
    };
    this.rooms.set(code, room);
    return this.dto(room);
  }

  getRoom(code: string): CrownfallRoomDto | null {
    const room = this.rooms.get(normalizeCode(code));
    return room ? this.dto(room) : null;
  }

  /** Open lobbies for the Arcade lobby list, newest first. Rooms
   *  already running are not listed — you join a run from the lobby,
   *  never mid-descent (a seated player's reconnect is the only way
   *  back into a live run). */
  listOpenRooms(limit = 30): CrownfallRoomDto[] {
    return [...this.rooms.values()]
      .filter((r) => r.phase === "lobby")
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((r) => this.dto(r));
  }

  roomCount(): number {
    return this.rooms.size;
  }

  /** The receipt for one player's finished run, if this server
   *  refereed it and it is still fresh. The score route trusts ONLY
   *  this — never a client-sent party size. */
  getReceipt(userId: string, code: string, now = this.now()): CrownfallRunReceipt | null {
    const receipt = this.receipts.get(receiptKey(userId, code));
    if (!receipt) return null;
    if (now - receipt.endedAt > RECEIPT_TTL_MS) return null;
    return receipt;
  }

  /* ── Socket lifecycle ──────────────────────────────────────────────── */

  /** Admit a socket into a room by code. A seated player reconnecting
   *  mid-run reattaches to their seat (purse, kills and down-state
   *  survive a dropped connection) and gets a floor snapshot. A NEW
   *  player is seated from the lobby only. Returns false after an
   *  honest refusal frame. */
  attach(socket: WsClientSocket, code: string, identity: CrownfallIdentity): boolean {
    const room = this.rooms.get(normalizeCode(code));
    if (!room || room.phase === "ended") {
      this.refuse(socket, { type: "error", code: "no_room", message: "That room isn't open. Check the code and try again." }, 4404);
      return false;
    }

    let player = room.players.find((p) => p.userId === identity.userId);
    if (!player) {
      if (room.players.length >= CROWNFALL_MAX_PLAYERS) {
        this.refuse(socket, { type: "room_full", cap: CROWNFALL_MAX_PLAYERS }, 4429);
        return false;
      }
      if (room.phase !== "lobby") {
        this.refuse(socket, { type: "error", code: "already_started", message: "That run already started — rooms seat players from the lobby." }, 4409);
        return false;
      }
      this.peerCounter++;
      player = {
        ...identity,
        peerId: `p${this.peerCounter.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
        socket: null,
        connected: false,
        joinedSeq: room.seq++,
        alive: false,
        down: false,
        depth: 1,
        paused: false,
        spectating: false,
        purse: 0,
        kills: 0,
        receiptIssued: false,
        lastState: null,
      };
      room.players.push(player);
    }

    // A second live socket for the same seat replaces the first.
    if (player.socket && player.socket !== socket) {
      try {
        player.socket.close(4409, "seat taken over");
      } catch {
        /* already gone */
      }
      this.socketRoom.delete(player.socket);
      this.hub.leave(roomName(room), player.socket);
    }
    player.socket = socket;
    player.connected = true;
    player.displayName = identity.displayName;
    player.avatarUrl = identity.avatarUrl;
    room.emptySince = null;
    room.lastActivityAt = this.now();
    this.socketRoom.set(socket, room);
    this.hub.join(roomName(room), socket);

    if (room.phase === "playing") {
      /* A (re)connect is never paused. A seat that left mid-run
         rejoins as a SPECTATOR (its King was removed from the floor
         when it left) — unless its floor was cleared while it was
         gone: then its next floor has already begun, the spectate is
         over, and it rejoins as a fighter there. The settle is
         silent — the welcome below carries the truth, so no
         floor.begin precedes it. */
      player.paused = false;
      if (player.spectating && this.floorOf(room, player.depth).cleared) {
        this.advancePlayer(room, player, false);
      }
    }

    this.send(player, {
      type: "welcome",
      code: room.code,
      you: this.playerDto(room, player),
      room: this.dto(room),
      run: room.phase === "playing" ? this.runSnapshot(room, player) : null,
    });
    this.broadcastPlayers(room);
    return true;
  }

  /** Quick match: seat a socket that named no room. Placement is ONE
   *  synchronous act — pick the room and take the seat in the same
   *  turn of the event loop — so two players matching at the same
   *  moment can never be handed the same last chair: the second pick
   *  already sees the first player's seat in the roster.
   *
   *  The pick, in order:
   *    1. An open LOBBY with Kings already seated and a chair free —
   *       the fullest such room first (parties consolidate instead of
   *       scattering one-per-room), oldest first on a tie. Runs in
   *       progress are never entered, and neither are lobbies nobody
   *       has connected to yet (an HTTP-created room whose host is
   *       still on their way in — its chairs belong to that host's
   *       own party until they arrive).
   *    2. No open chair anywhere: a fresh room with the caller as
   *       host, waiting in its lobby for the next match.
   *    3. No open chair AND the site-wide room cap is reached: an
   *       honest refusal — no fake queue, no silent failure. */
  quickMatch(socket: WsClientSocket, identity: CrownfallIdentity): boolean {
    const candidate = [...this.rooms.values()]
      .filter(
        (r) => r.phase === "lobby" && r.players.length >= 1 && r.players.length < CROWNFALL_MAX_PLAYERS,
      )
      .sort((a, b) => b.players.length - a.players.length || a.createdAt - b.createdAt)[0];
    if (candidate) return this.attach(socket, candidate.code, identity);
    if (this.rooms.size < CROWNFALL_MAX_ROOMS) {
      const dto = this.createRoom(identity);
      return this.attach(socket, dto.code, identity);
    }
    this.refuse(
      socket,
      {
        type: "error",
        code: "rooms_full",
        message: "Every room is full right now — try again in a bit or start a private room.",
      },
      4429,
    );
    return false;
  }

  detach(socket: WsClientSocket): void {
    const room = this.socketRoom.get(socket);
    if (!room) return;
    this.socketRoom.delete(socket);
    this.hub.leave(roomName(room), socket);
    const player = room.players.find((p) => p.socket === socket);
    if (player) {
      player.socket = null;
      player.connected = false;
      if (room.phase === "lobby") {
        /* Lobby seats carry no run state worth keeping — a closed tab
           frees its chair at once instead of squatting one of four
           slots until the sweep. (Mid-run seats ARE kept: purse,
           kills and the run itself ride on them.) */
        room.players = room.players.filter((p) => p !== player);
        if (room.hostUserId === player.userId) this.migrateHost(room);
      } else {
        /* Gone mid-run: their King leaves the floor RIGHT AWAY — no
           idle King left standing in the room being beaten. The seat
           itself is kept as a spectator (purse, kills, depth), and
           the roster broadcast below is what lifts the King off
           every other screen at once. A reconnect rejoins as a
           spectator until their next floor begins. */
        player.spectating = true;
        player.paused = false;
        if (room.hostUserId === player.userId) this.migrateHost(room);
        this.maybeWipe(room);
      }
      this.broadcastPlayers(room);
    }
    if (!room.players.some((p) => p.connected)) {
      room.emptySince = this.now();
    }
  }

  /** Drop rooms nobody is connected to anymore. Called by a slow
   *  interval in production; directly in tests. */
  sweep(now = this.now()): void {
    for (const room of [...this.rooms.values()]) {
      if (room.players.some((p) => p.connected)) continue;
      const emptyFor = room.emptySince ? now - room.emptySince : now - room.lastActivityAt;
      const limit = room.phase === "lobby" ? EMPTY_ROOM_MS : IDLE_ROOM_MS;
      if (emptyFor >= limit) this.destroyRoom(room);
    }
    sweepTtlEntries(this.receipts, RECEIPT_TTL_MS, (r) => r.endedAt, now);
    capMapSize(this.receipts, RECEIPT_MAX_ENTRIES, (r) => r.endedAt);
  }

  /* ── Frames ────────────────────────────────────────────────────────── */

  handleFrame(socket: WsClientSocket, raw: string, now = this.now()): void {
    const room = this.socketRoom.get(socket);
    if (!room || raw.length > MAX_FRAME_CHARS) return;
    const player = room.players.find((p) => p.socket === socket);
    if (!player) return;
    let frame: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      frame = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    room.lastActivityAt = now;

    switch (frame["type"]) {
      case "start": {
        if (!this.requireHost(room, player)) return;
        if (room.phase !== "lobby") return;
        if (room.players.length < 1) return;
        this.startRun(room, now);
        return;
      }
      case "state": {
        if (room.phase !== "playing") return;
        if (player.spectating) return; // a spectator has no King on the floor to stream
        const state = readKingState(frame);
        if (!state) return;
        player.lastState = state;
        // A paused King is frozen where it stands: it cannot fall.
        if (state.down && !player.down && !player.paused) this.markDown(room, player);
        // Relay to the players on the SAME floor (its spectators
        // included — watching is their whole job), stamped with the
        // SENDER's seat — a peerId inside the frame is never trusted.
        for (const other of room.players) {
          if (other === player || other.depth !== player.depth) continue;
          this.send(other, { type: "state", peerId: player.peerId, ...state });
        }
        return;
      }
      case "foe.roster": {
        if (room.phase !== "playing") return;
        if (player.down || player.spectating) return; // fighters register their own floor
        if (frame["depth"] !== player.depth) return;
        if (this.floorOf(room, player.depth).rosterBy) return;
        this.registerRoster(room, player, frame);
        return;
      }
      case "foe.hit": {
        if (room.phase !== "playing") return;
        if (player.down || !player.alive || player.spectating || player.paused) return; // only a live, present, unpaused King deals damage
        const foeId = frame["foeId"];
        const dmgRaw = frame["dmg"];
        if (!Number.isInteger(foeId) || !finite(dmgRaw)) return;
        const foe = this.floorOf(room, player.depth).foes.get(foeId as number);
        if (!foe || foe.down) return;
        const dmg = clamp(Math.round(dmgRaw), 1, MAX_HIT_DMG);
        foe.hp -= dmg;
        const x = finite(frame["x"]) ? clamp(frame["x"] as number, 0, 1080) : 0;
        const y = finite(frame["y"]) ? clamp(frame["y"] as number, 0, 1080) : 0;
        if (foe.hp <= 0) {
          foe.hp = 0;
          foe.down = true;
          player.kills++;
          this.sendToDepth(room, player.depth, { type: "foe.down", foeId: foe.id, byPeerId: player.peerId, x, y });
          this.rollDrops(room, player, foe, x, y);
          this.broadcastPlayers(room);
          this.maybeClearFloor(room, player.depth);
        } else if (now - foe.lastHpSentAt >= FOE_HP_BROADCAST_MS) {
          foe.lastHpSentAt = now;
          this.sendToDepth(room, player.depth, { type: "foe.hp", foeId: foe.id, hp: foe.hp });
        }
        return;
      }
      case "coin.take": {
        if (room.phase !== "playing") return;
        if (player.down || !player.alive || player.spectating || player.paused) return;
        const coinId = frame["coinId"];
        if (typeof coinId !== "string") return;
        const coin = this.floorOf(room, player.depth).coins.get(coinId);
        if (!coin || coin.takenBy) return; // first claim wins; later claims are silent no-ops
        if (coin.onlyPeerId && coin.onlyPeerId !== player.peerId) return;
        coin.takenBy = player.peerId;
        if (coin.kind === "crown") player.purse++;
        this.sendToDepth(room, player.depth, { type: "coin.taken", coinId, byPeerId: player.peerId, purse: player.purse });
        this.broadcastPlayers(room);
        return;
      }
      case "door.enter": {
        if (room.phase !== "playing") return;
        if (player.down || !player.alive || player.spectating || player.paused) return; // the fallen are carried by the revive, not the door
        /* Independent progression: the door on a cleared floor is
           THIS player's alone — they descend now, nobody waits and
           nobody is dragged. */
        if (!this.floorOf(room, player.depth).cleared) return;
        this.advancePlayer(room, player, true);
        return;
      }
      case "player.down": {
        if (room.phase !== "playing") return;
        if (player.down || player.spectating || player.paused) return; // a paused King cannot fall
        this.markDown(room, player);
        return;
      }
      case "pause": {
        if (room.phase !== "playing") return;
        if (player.spectating) return; // spectators have no King to freeze
        const paused = frame["paused"] === true;
        if (player.paused === paused) return;
        player.paused = paused;
        this.broadcastPlayers(room);
        return;
      }
      case "leave": {
        this.leaveRun(socket);
        return;
      }
      default:
        return;
    }
  }

  /* ── Run flow ──────────────────────────────────────────────────────── */

  private startRun(room: Room, now: number): void {
    room.seed = 1 + Math.floor(this.rng() * 999_999_999);
    room.floors.clear();
    room.runStartedAt = now;
    room.runPlayerCount = room.players.length;
    room.phase = "playing";
    for (const p of room.players) {
      p.alive = true;
      p.down = false;
      p.depth = 1;
      p.paused = false;
      p.spectating = false;
      p.purse = 0;
      p.kills = 0;
      p.receiptIssued = false;
      p.lastState = null;
    }
    this.broadcast(room, {
      type: "run.started",
      seed: room.seed,
      depth: 1,
      players: room.players.map((p) => this.playerDto(room, p)),
    });
  }

  private registerRoster(room: Room, player: Player, frame: Record<string, unknown>): void {
    const floor = this.floorOf(room, player.depth);
    const foesRaw = frame["foes"];
    if (!Array.isArray(foesRaw) || foesRaw.length < 1 || foesRaw.length > MAX_FOES_PER_FLOOR) return;
    const foes = new Map<number, FoeState>();
    for (const raw of foesRaw) {
      if (!raw || typeof raw !== "object") return;
      const f = raw as Record<string, unknown>;
      const id = f["id"];
      const type = f["type"];
      const elite = f["elite"] === true;
      const maxHp = f["maxHp"];
      if (!Number.isInteger(id) || (id as number) < 0 || foes.has(id as number)) return;
      if (typeof type !== "string" || !(FOE_TYPES as readonly string[]).includes(type)) return;
      if (!finite(maxHp) || maxHp <= 0 || maxHp > crownfallMaxFoeHp(player.depth, type as CrownfallFoeType, elite)) return;
      foes.set(id as number, {
        id: id as number,
        type: type as CrownfallFoeType,
        elite,
        maxHp,
        hp: maxHp,
        down: false,
        lastHpSentAt: 0,
      });
    }
    const placedRaw = frame["placed"];
    const placed = Number.isInteger(placedRaw) ? clamp(placedRaw as number, 0, MAX_PLACED_COINS) : 0;
    floor.foes = foes;
    floor.rosterBy = player.peerId;
    for (let i = 0; i < placed; i++) {
      const coinId = `f${player.depth}:p${i}`;
      floor.coins.set(coinId, { coinId, kind: "crown", x: 0, y: 0, onlyPeerId: null, takenBy: null, placed: true });
    }
  }

  /** The single-player drop table, rolled once, server-side, at the
   *  moment of the kill: boss/elite → exactly 2 coins; a regular foe →
   *  1 coin at 30%. A hurt killer also earns a personal heart at 12%
   *  (hurt = their last state frame says hp < maxhp, as in SP). */
  private rollDrops(room: Room, killer: Player, foe: FoeState, x: number, y: number): void {
    const floor = this.floorOf(room, killer.depth);
    const spawn = (kind: "crown" | "heart", cx: number, cy: number, onlyPeerId: string | null) => {
      const coinId = `f${killer.depth}:d${floor.coinSeq++}`;
      floor.coins.set(coinId, { coinId, kind, x: cx, y: cy, onlyPeerId, takenBy: null, placed: false });
      const payload = { type: "coin.spawn", coinId, x: cx, y: cy, kind, onlyPeerId };
      if (onlyPeerId) {
        const owner = room.players.find((p) => p.peerId === onlyPeerId);
        if (owner) this.send(owner, payload);
      } else {
        this.sendToDepth(room, killer.depth, payload);
      }
    };
    if (foe.type === "boss" || foe.elite) {
      spawn("crown", x, y, null);
      spawn("crown", x + 18, y + 8, null);
    } else if (this.rng() < DROP_COIN_CHANCE) {
      spawn("crown", x, y, null);
    }
    const hurt = killer.lastState ? killer.lastState.hp < killer.lastState.maxhp : false;
    if (hurt && this.rng() < DROP_HEART_CHANCE) {
      spawn("heart", x + 14, y - 10, killer.peerId);
    }
  }

  /** A floor is cleared when its whole roster is down. The door
   *  opens on THAT floor and stays open: its fighters walk through
   *  whenever they choose (door.enter), and its fallen/spectating
   *  players are carried to the next floor right away — that is the
   *  moment they were spectating for. */
  private maybeClearFloor(room: Room, depth: number): void {
    const floor = this.floorOf(room, depth);
    if (floor.cleared || floor.foes.size === 0) return;
    for (const foe of floor.foes.values()) if (!foe.down) return;
    floor.cleared = true;
    this.sendToDepth(room, depth, { type: "floor.cleared", depth });
    for (const p of [...room.players]) {
      if (p.depth === depth && (p.down || p.spectating)) this.advancePlayer(room, p, true);
    }
  }

  /** Move ONE player to the next floor — through their own door, or
   *  carried there when their floor cleared under them. The new
   *  floor's snapshot rides along when a teammate has already been
   *  there (its foes may be hurt, down, or gone; its coins taken), so
   *  the arriving King sees the floor as it truly is. Revive HP (50%
   *  for the carried) is applied client-side. */
  private advancePlayer(room: Room, player: Player, announce: boolean): void {
    player.depth++;
    player.down = false;
    player.spectating = false;
    player.alive = true;
    player.paused = false;
    if (announce) {
      this.send(player, {
        type: "floor.begin",
        depth: player.depth,
        seed: room.seed,
        floor: this.floorSnapshot(room, player.depth),
      });
    }
    this.broadcastPlayers(room);
  }

  private markDown(room: Room, player: Player): void {
    player.down = true;
    player.alive = false;
    this.sendToDepth(room, player.depth, { type: "player.down", peerId: player.peerId });
    this.broadcastPlayers(room);
    this.maybeWipe(room);
  }

  /** The run ends when nobody connected can still fight: every
   *  connected player is down or spectating. A PAUSED player still
   *  counts as a fighter — they can resume at any moment. (A room
   *  where EVERYONE disconnected is left for the sweep — a network
   *  blip shouldn't end a run nobody is watching end; their seats
   *  spectate until they return or the room is swept.) */
  private maybeWipe(room: Room): void {
    if (room.phase !== "playing") return;
    const connected = room.players.filter((p) => p.connected);
    if (connected.length === 0) return;
    if (connected.some((p) => p.alive && !p.down && !p.spectating)) return;
    this.endRun(room, "wipe");
  }

  private endRun(room: Room, reason: string): void {
    this.issueReceipts(room);
    this.broadcast(room, {
      type: "run.ended",
      reason,
      players: room.players.map((p) => this.playerDto(room, p)),
    });
    // The table stays open: the room returns to a lobby for the next
    // run, tallies reset at the next start.
    room.phase = "lobby";
    room.floors.clear();
    for (const p of room.players) {
      p.alive = false;
      p.down = false;
      p.depth = 1;
      p.paused = false;
      p.spectating = false;
    }
    this.broadcastPlayers(room);
  }

  /** End ONE player's run on the spot (their `leave` frame): their
   *  receipt is issued with the party as it stands, they hear the
   *  run is over (reason "left"), and their seat is removed — their
   *  King leaves the floor immediately and the run goes on for the
   *  rest. When the last player leaves, the run ends with them. In
   *  the lobby, leaving simply frees the chair (detach semantics,
   *  but the socket is still open, so it is done by hand). */
  leaveRun(socket: WsClientSocket): void {
    const room = this.socketRoom.get(socket);
    if (!room) return;
    const player = room.players.find((p) => p.socket === socket);
    if (!player) return;
    const wasHost = room.hostUserId === player.userId;
    if (room.phase === "playing") {
      this.issueReceipt(room, player);
      this.send(player, {
        type: "run.ended",
        reason: "left",
        players: room.players.map((p) => this.playerDto(room, p)),
      });
    }
    this.socketRoom.delete(socket);
    this.hub.leave(roomName(room), socket);
    player.socket = null;
    player.connected = false;
    room.players = room.players.filter((p) => p !== player);
    if (wasHost) this.migrateHost(room);
    if (room.phase === "playing" && room.players.length === 0) {
      // Nobody remains in the run: the run ends.
      room.phase = "lobby";
      room.floors.clear();
    }
    if (!room.players.some((p) => p.connected)) room.emptySince = this.now();
    this.broadcastPlayers(room);
  }

  private issueReceipts(room: Room): void {
    for (const p of room.players) this.issueReceipt(room, p);
  }

  private issueReceipt(room: Room, p: Player): void {
    if (p.receiptIssued || room.runStartedAt === 0) return;
    p.receiptIssued = true;
    const endedAt = this.now();
    this.receipts.set(receiptKey(p.userId, room.code), {
      userId: p.userId,
      code: room.code,
      playerCount: room.runPlayerCount || room.players.length,
      startedAt: room.runStartedAt,
      endedAt,
      elapsedMs: Math.max(0, endedAt - room.runStartedAt),
      depth: p.depth,
      kills: p.kills,
      coins: p.purse,
    });
  }

  /* ── Helpers (Party-pattern) ───────────────────────────────────────── */

  private migrateHost(room: Room): void {
    const next = room.players
      .filter((p) => p.connected)
      .sort((a, b) => a.joinedSeq - b.joinedSeq)[0];
    if (next) {
      room.hostUserId = next.userId;
      this.broadcast(room, { type: "host.changed", peerId: next.peerId });
    }
  }

  private requireHost(room: Room, player: Player): boolean {
    if (room.hostUserId === player.userId) return true;
    this.send(player, { type: "error", code: "not_host", message: "Only the host runs this room." });
    return false;
  }

  private destroyRoom(room: Room): void {
    // A run abandoned mid-descent still earns its receipts — the
    // players did the work; only the room is gone.
    if (room.phase === "playing") this.issueReceipts(room);
    for (const p of room.players) {
      if (p.socket) {
        this.socketRoom.delete(p.socket);
        this.hub.leave(roomName(room), p.socket);
      }
    }
    this.rooms.delete(room.code);
  }

  private newCode(): string {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[Math.floor(this.rng() * CODE_ALPHABET.length)];
    }
    return code;
  }

  /** The live state of one depth's floor, created on first touch —
   *  floors exist per depth because players progress independently. */
  private floorOf(room: Room, depth: number): FloorState {
    let floor = room.floors.get(depth);
    if (!floor) {
      floor = freshFloor(depth);
      room.floors.set(depth, floor);
    }
    return floor;
  }

  private floorSnapshot(room: Room, depth: number): CrownfallFloorSnapshot | null {
    const floor = room.floors.get(depth);
    if (!floor || !floor.rosterBy) return null;
    return {
      depth: floor.depth,
      foes: [...floor.foes.values()].map((f) => ({ id: f.id, hp: f.hp, maxHp: f.maxHp, down: f.down })),
      coinsTaken: [...floor.coins.values()].filter((c) => c.takenBy).map((c) => c.coinId),
      coinsLive: [...floor.coins.values()]
        .filter((c) => !c.takenBy && !c.placed)
        .map((c) => ({ coinId: c.coinId, x: c.x, y: c.y, kind: c.kind, onlyPeerId: c.onlyPeerId })),
    };
  }

  /** What a rejoining seat needs: the run as it stands on THEIR
   *  floor — its foes, its coins, and whether they watch or fight. */
  private runSnapshot(room: Room, player: Player): CrownfallRunSnapshot {
    return {
      seed: room.seed,
      depth: player.depth,
      phase: room.phase,
      floor: this.floorSnapshot(room, player.depth),
      spectating: player.spectating,
    };
  }

  private playerDto(room: Room, p: Player): CrownfallPlayerDto {
    return {
      peerId: p.peerId,
      displayName: p.displayName,
      avatarUrl: p.avatarUrl,
      profileSlug: p.profileSlug,
      isHost: room.hostUserId === p.userId,
      connected: p.connected,
      alive: p.alive,
      down: p.down,
      depth: p.depth,
      paused: p.paused,
      spectating: p.spectating,
      purse: p.purse,
      kills: p.kills,
    };
  }

  private dto(room: Room): CrownfallRoomDto {
    return {
      code: room.code,
      name: room.name,
      phase: room.phase,
      hostPeerId: room.players.find((p) => p.userId === room.hostUserId)?.peerId ?? "",
      players: room.players.map((p) => this.playerDto(room, p)),
      /* The run's deepest floor (1 in a lobby, where everyone sits
         on floor 1 by definition). */
      depth: room.players.length ? Math.max(1, ...room.players.map((p) => p.depth)) : 1,
      maxPlayers: CROWNFALL_MAX_PLAYERS,
      createdAt: room.createdAt,
    };
  }

  /** A floor-scoped event goes to the players ON that floor —
   *  fighters and its spectators alike — never room-wide: with
   *  independent progression, another floor's fight is not yours. */
  private sendToDepth(room: Room, depth: number, payload: unknown): void {
    for (const p of room.players) {
      if (p.depth === depth) this.send(p, payload);
    }
  }

  private broadcastPlayers(room: Room): void {
    this.broadcast(room, { type: "players", players: room.players.map((p) => this.playerDto(room, p)) });
  }

  private broadcast(room: Room, payload: unknown): void {
    this.hub.broadcast(roomName(room), payload);
  }

  private send(player: Player, payload: unknown): void {
    if (!player.socket || player.socket.readyState !== WS_OPEN) return;
    try {
      player.socket.send(JSON.stringify(payload));
    } catch {
      /* reaped on close */
    }
  }

  private refuse(socket: WsClientSocket, payload: unknown, closeCode: number): void {
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      /* closing anyway */
    }
    try {
      socket.close(closeCode, typeof payload === "object" && payload && "code" in payload ? String((payload as { code: unknown }).code) : "refused");
    } catch {
      /* already gone */
    }
  }
}

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Room names are player-facing copy: trim, collapse whitespace, cap
 *  the length, and fall back to the default when nothing usable is
 *  left. */
export function sanitizeRoomName(name: string | null | undefined): string | null {
  if (typeof name !== "string") return null;
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 40);
  return clean.length > 0 ? clean : null;
}

function receiptKey(userId: string, code: string): string {
  return `${userId}:${normalizeCode(code)}`;
}

function readKingState(frame: Record<string, unknown>): CrownfallKingState | null {
  const { x, y, faceX, faceY, hp, maxhp } = frame;
  if (!finite(x) || !finite(y) || !finite(faceX) || !finite(faceY) || !finite(hp) || !finite(maxhp)) return null;
  return {
    x: clamp(x, -100, 820),
    y: clamp(y, -100, 820),
    faceX: clamp(faceX, -1, 1),
    faceY: clamp(faceY, -1, 1),
    hp: clamp(hp, 0, 100_000),
    maxhp: clamp(maxhp, 1, 100_000),
    firing: frame["firing"] === true,
    down: frame["down"] === true,
    away: frame["away"] === true,
    paused: frame["paused"] === true,
  };
}

function roomName(room: Room): string {
  return `crownfall:${room.code}`;
}
