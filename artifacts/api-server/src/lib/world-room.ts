/**
 * world-room.ts — The World: presence for ONE room of the palace.
 * Socket state only (no DB rows): peers live in this process for
 * exactly as long as their socket does, and despawn the moment it
 * closes. The palace registry (lib/world-palace.ts) runs one
 * WorldRoom per palace room — the King's Hall (this class's default
 * configuration: spawn, stage, screen) plus the Music Hall, the Game
 * Rooms, the Create Wing and the Courtyard — and moves peers between
 * them when they walk through a doorway (a `room.enter` frame, which
 * the REGISTRY intercepts; it never reaches a room). Presence, chat
 * and the voice mesh are all room-scoped: you see and hear the room
 * you are standing in, and proximity voice stops at doorways.
 *
 * Rides the shared live gateway (lib/live-ws.ts) in its own room,
 * separate from chat/control rooms. Protocol (JSON frames):
 *
 *   client → server
 *     { type: "move", x, y, z, rotY }        position sync (throttled)
 *                                            — x/z are the floor plane;
 *                                            y is the figure's HEIGHT
 *                                            above the room floor
 *                                            (Stack-100 #2 item 48).
 *                                            The y field is old: in
 *                                            the flat-plane era it
 *                                            travelled as a constant
 *                                            0 stub (the second floor
 *                                            axis wore the name in the
 *                                            top-down code before the
 *                                            palace went 3D and that
 *                                            axis became z). It is a
 *                                            real height now, and the
 *                                            room CLAMPS it against
 *                                            its grounds height table
 *                                            (item 49) — never trusts
 *                                            it, never rejects the
 *                                            move over it.
 *     { type: "action", action }             perform an avatar action
 *                                            (bow/wave/cheer/clap/spin
 *                                            once; dance/sit toggle —
 *                                            re-sending the toggle ends
 *                                            it; null stops now)
 *     { type: "say", body }                  room text (signed-in only)
 *     { type: "ping" }                       the client's session
 *                                            keepalive (see below)
 *     { type: "character", characterId }     walk in as a Creative Vault
 *                                            character (id only — the
 *                                            server resolves + verifies
 *                                            ownership; null clears)
 *     { type: "voice.join" } / { type: "voice.leave" }
 *     { type: "voice.off", off }             the member's proximity-
 *                                            voice switch: off means
 *                                            they neither send nor hear
 *                                            voice (and are out of the
 *                                            mesh); the room carries
 *                                            the flag so name plates
 *                                            can say "voice off"
 *     { type: "voice.deaf", deaf }           deafen (voice modes):
 *                                            the member STAYS in the
 *                                            mesh but hears nobody and
 *                                            mutes their own mic; the
 *                                            room carries the flag so
 *                                            name plates can say
 *                                            "deafened" — a different
 *                                            mark from voice-off
 *     { type: "voice.signal", to, data }     WebRTC offer/answer/ice
 *                                            relay (voice members only)
 *     { type: "stage.live", streamId }       take the stage with my
 *                                            live stream (verified
 *                                            mine + live server-side)
 *     { type: "stage.video", videoId }        take the stage with a
 *                                            catalog video (watch
 *                                            party; id only, resolved
 *                                            + verified server-side)
 *     { type: "screen.reel" }                 holder: screen back to
 *                                            the King's Reel (stage
 *                                            stays held)
 *     { type: "screen.playpause", playing, positionSec }
 *                                            holder: shared play/pause
 *                                            for a stage video
 *     { type: "stage.end" }                   holder: release the
 *                                            stage + screen to idle
 *     { type: "jukebox.add", trackId }        put a song on the
 *                                            palace jukebox (it stands
 *                                            in the Music Hall; adds
 *                                            sent from other rooms
 *                                            forward there — item 47)
 *                                            (members only; id only —
 *                                            verified published track)
 *     { type: "jukebox.playpause", playing }  the song adder (or the
 *                                            host): shared play/pause
 *     { type: "jukebox.skip" }                adder/host: next song
 *     { type: "jukebox.remove", entryId }     pull your queued song
 *     { type: "drop.claim" }                  claim the drop spectacle
 *                                            that landed in THIS room
 *                                            (members only, first-come;
 *                                            World Events, item 3.4)
 *     { type: "king.claim" }                  claim the King's daily
 *                                            audience gift while his
 *                                            moment stands in THIS
 *                                            room (the hall; members
 *                                            only, once per day, paid
 *                                            from the week's quest
 *                                            pool by the injected
 *                                            claimer — Ring 3)
 *     { type: "stage.tip", amountVb }        tip the member holding
 *                                            THIS room's stage, from
 *                                            your seat (members only,
 *                                            never your own stage;
 *                                            the house tip bounds —
 *                                            lib/live-config's
 *                                            100–1,000,000 VB; the
 *                                            transfer itself runs on
 *                                            the injected tipper —
 *                                            Ring 3, item 3.3)
 *     { type: "stage.shoutout", message }    buy a shoutout from the
 *                                            member holding THIS
 *                                            room's stage, from your
 *                                            seat: your message is
 *                                            called out on stage
 *                                            (members only, never
 *                                            your own stage; the
 *                                            price is the performer's
 *                                            own shoutout price from
 *                                            the site rail, charged
 *                                            in VB at that number,
 *                                            split at the rail's
 *                                            flat 5%; the purchase
 *                                            itself runs on the
 *                                            injected shoutouter —
 *                                            Ring 3, item 3.3)
 *     { type: "stage.shoutout", message }    buy a shoutout from the
 *                                            member holding THIS
 *                                            room's stage, from your
 *                                            seat: your message is
 *                                            called out on stage
 *                                            (members only, never
 *                                            your own stage; the
 *                                            price is the performer's
 *                                            own shoutout price from
 *                                            the site rail, charged
 *                                            in VB at that number,
 *                                            split at the rail's
 *                                            flat 5%; the purchase
 *                                            itself runs on the
 *                                            injected shoutouter —
 *                                            Ring 3, item 3.3)
 *     { type: "moment.celebrate", kind }      ask the room to witness
 *                                            a win: kind "quest" (a
 *                                            quest reward I just
 *                                            claimed) or "levelup"
 *                                            (my Creator Level just
 *                                            rose). The intent carries
 *                                            NO facts — the server
 *                                            verifies the win against
 *                                            its own records before
 *                                            anything is broadcast
 *                                            (see peer.moment below);
 *                                            an unverified intent is
 *                                            dropped silently, and
 *                                            guests' intents always
 *                                            are (guests witness,
 *                                            never star)
 *     { type: "admin.mute", peerId, muted }   host only: mute/unmute a
 *                                            member's voice server-side
 *     { type: "admin.remove", peerId }        host only: remove a
 *                                            person from the hall
 *     { type: "announce.herald", text }       host only: speak to the
 *                                            WHOLE palace at once.
 *                                            Intercepted by the palace
 *                                            registry (world-palace.ts)
 *                                            like room.enter — a room
 *                                            never sees it; the
 *                                            registry verifies the
 *                                            host flag and broadcasts
 *                                            a palace.announce
 *   server → client
 *     { type: "welcome", peerId, room, you, peers }   on join (full
 *                                            snapshot; `room` names
 *                                            the room you stand in —
 *                                            a doorway transfer sends
 *                                            a fresh welcome for the
 *                                            new room, same peerId)
 *     { type: "peer.join", peer } / { type: "peer.leave", peerId }
 *     { type: "peer.move", peerId, x, y, z, rotY }
 *     { type: "peer.action", peerId, action }   a peer started (or
 *                                            stopped) an avatar action
 *     { type: "peer.say", peerId, body }
 *     { type: "peer.character", peerId, character }   a peer's vault
 *                                            character (or null) changed
 *     { type: "voice.joined", peerId } / { type: "voice.left", peerId }
 *     { type: "peer.voiceoff", peerId, off }    a peer's voice switch
 *                                            flipped (name plates mark
 *                                            the voice-off)
 *     { type: "peer.voicedeaf", peerId, deaf }  a peer deafened (or
 *                                            lifted it) — name plates
 *                                            mark the deafened
 *     { type: "voice.state", voicePeerIds }     answer to voice.join
 *     { type: "voice.signal", from, data }      relayed signaling
 *     { type: "voice.full" } / { type: "voice.denied", reason }
 *     { type: "screen.state", screen }         the stage + screen now
 *                                            (also inside `welcome`):
 *                                            who holds the stage and
 *                                            what's playing, with the
 *                                            video's position stamped
 *     { type: "screen.denied", holderName }   someone else holds the
 *                                            stage — one hand only
 *     { type: "jukebox.state", jukebox }       the Music Hall jukebox
 *                                            now (also in `welcome`):
 *                                            current song + its
 *                                            anchor-stamped position,
 *                                            and the up-next queue
 *     { type: "jukebox.denied", reason }      a jukebox action was
 *                                            refused (guests /
 *                                            unplayable / queue-full /
 *                                            not-yours /
 *                                            listening-party)
 *     { type: "jukebox.nowplaying", moment }  a song just STARTED on
 *                                            the jukebox (THE-GAME
 *                                            §5(a)'s "first play"
 *                                            moment): the track's
 *                                            title + its creator, from
 *                                            server data — the room
 *                                            hears whose song this is
 *     { type: "drop.landed", drop }           a drop spectacle landed
 *                                            in this room (herald
 *                                            moment, room-scoped)
 *     { type: "drop.state", drop }            the room's drop now
 *                                            (also inside `welcome`);
 *                                            null = no drop stands
 *     { type: "drop.claimed", drop, claim }   a claim landed, witnessed
 *                                            by the room: claim.name
 *                                            + claim.amountVb are
 *                                            server truth
 *     { type: "drop.denied", reason }         a claim was refused
 *                                            (guests / no-drop /
 *                                            already-claimed /
 *                                            claimed-out / budget)
 *     { type: "king.state", kingMoment }      the King's moment in
 *                                            this room now (also
 *                                            inside `welcome`);
 *                                            null = no moment stands.
 *                                            `claimed` is per-peer:
 *                                            this copy answers for
 *                                            the peer it is sent to
 *     { type: "king.claimed", claim }         a gift was claimed,
 *                                            witnessed by the room:
 *                                            claim.name + claim.
 *                                            amountVb are server truth
 *     { type: "king.denied", reason }         a gift claim was refused
 *                                            (guests / no-moment /
 *                                            closed / already /
 *                                            pool / error)
 *     { type: "stage.tipped", tip }           a stage tip landed,
 *                                            witnessed by the room:
 *                                            tip.name (the tipper) +
 *                                            tip.performerName +
 *                                            tip.amountVb are server
 *                                            truth
 *     { type: "stage.tip.denied", reason }    a tip was refused
 *                                            (guests / no-stage /
 *                                            self / amount /
 *                                            too-fast / insufficient /
 *                                            disabled / error)
 *     { type: "stage.shouted", shout }        a stage shoutout
 *                                            landed, witnessed by
 *                                            the room: shout.name
 *                                            (the fan) + shout.
 *                                            performerName + shout.
 *                                            message + shout.
 *                                            amountVb (the gross the
 *                                            fan paid; 0 = the
 *                                            performer's free
 *                                            shoutout) are server
 *                                            truth
 *     { type: "stage.shoutout.denied", reason }    a shoutout was
 *                                            refused (guests /
 *                                            no-stage / self /
 *                                            message / too-fast /
 *                                            not-offered /
 *                                            insufficient / disabled /
 *                                            error)
 *     { type: "stage.shouted", shout }        a stage shoutout
 *                                            landed, witnessed by
 *                                            the room: shout.name
 *                                            (the fan) + shout.
 *                                            performerName + shout.
 *                                            message + shout.
 *                                            amountVb (the gross the
 *                                            fan paid; 0 = the
 *                                            performer's free
 *                                            shoutout) are server
 *                                            truth
 *     { type: "stage.shoutout.denied", reason }    a shoutout was
 *                                            refused (guests /
 *                                            no-stage / self /
 *                                            message / too-fast /
 *                                            not-offered /
 *                                            insufficient / disabled /
 *                                            error)
 *     { type: "peer.moment", moment }         a win, witnessed by the
 *                                            room (THE-GAME §5(a)):
 *                                            moment.kind "quest" →
 *                                            { peerId, name, questName,
 *                                            rewardVb } — the quest +
 *                                            reward read from the
 *                                            server's own claim
 *                                            record + QUEST_DEFS;
 *                                            moment.kind "levelup" →
 *                                            { peerId, name, stars } —
 *                                            the new Creator Level,
 *                                            read from the level
 *                                            rails and deduped per
 *                                            session. Wins are
 *                                            public; the moment
 *                                            carries NO balance and
 *                                            NO progress detail.
 *                                            SHAPE NOTE: `peer.moment`
 *                                            is deliberately
 *                                            announcement-shaped
 *                                            ({ kind, peerId, name,
 *                                            ... }) so the Ring 3
 *                                            palace-wide announce
 *                                            channel (THE-GAME §5(b))
 *                                            can adopt/extend this
 *                                            exact payload and carry
 *                                            it past the room's walls
 *                                            later — this lane does
 *                                            NOT build that channel;
 *                                            the moment speaks to
 *                                            this room only
 *     { type: "palace.announce", announce }  a palace-wide moment
 *                                            (Ring 3, THE-GAME §5(b)):
 *                                            the palace speaking past
 *                                            one room's walls — a drop
 *                                            landing, a show starting,
 *                                            a level rising, the King's
 *                                            daily moment, or the
 *                                            host's own herald text.
 *                                            Sent by the palace
 *                                            registry to every room;
 *                                            see PalaceAnnouncement
 *     { type: "announce.denied" }            a herald attempt by a
 *                                            non-host (or too fast) —
 *                                            the palace did not speak
 *     { type: "peer.hostmute", peerId, muted }  the host muted/unmuted
 *                                            a member's voice
 *     { type: "admin.denied" }                a host action attempted
 *                                            by a non-host
 *     { type: "removed", reason } then close 4413 — the host removed
 *                                            this peer from the hall
 *     { type: "replaced" } then close 4414 — this peer's own
 *                                            identity rejoined on a
 *                                            newer connection; this
 *                                            copy stepped aside
 *     { type: "room_full", cap } then close 4429 when at presence cap
 *     { type: "pong" }                       answer to the client's
 *                                            keepalive ping
 *
 * The keepalive is an APPLICATION frame on purpose. The gateway's
 * protocol-level ping (lib/live-ws.ts, every 30 s) never reaches the
 * browser: the hosting router terminates control frames on its own
 * leg (measured live, 2026-10-17 — six-minute guest sessions saw
 * zero protocol pings while data frames flowed normally), so a lone
 * guest standing still produces NO traffic on the browser's leg and
 * the router reaps the "idle" socket inside a couple of minutes.
 * The client's ping (every ~25 s while inside) and this pong are
 * data frames: they cross every leg, keep the path warm, and give
 * the client positive proof the path still carries frames — silence
 * past its liveness window means the path is dead, not quiet.
 *
 * The same router fact cuts the other way for PRESENCE: the router
 * answers the gateway's pings, so a dead or frozen browser's socket
 * can look alive to the server indefinitely — its close never
 * arrives and its peer would stand in the hall forever (measured
 * live, 2026-10-17: spawn-frozen guest ghosts an hour+ old; the
 * headcount lied). So frames are the only presence truth here
 * too: every inbound frame stamps the peer's lastSeenAt, the
 * palace sweeps peers silent past WORLD_PEER_STALE_MS, and a
 * rejoining identity (member account / guest tab session)
 * replaces its own ghost on the spot (see evictIdentity).
 *
 * House rules baked in: presence cap 30 with an honest full state,
 * voice mesh cap 12 (a mesh beyond that melts phones), guests are
 * look-only (present and visible, labeled guests — no voice, no say),
 * move sync throttled to ~10/s per peer server-side so a runaway
 * client can't flood the room.
 *
 * The stage + the big screen are one authority: whoever holds the
 * stage holds the screen — one hand, no fighting. A stage holder is
 * a member whose live stream or catalog video the room verified;
 * when they leave, the stage releases and the screen falls back to
 * the King's Reel. The host (an admin identity, resolved server-
 * side at the door — never a client claim) outranks the holder at
 * all times: instant takeover, screen override, ending a show,
 * muting a voice, removing a person.
 */
import { randomUUID } from "node:crypto";
import { RoomHub, WS_OPEN, type WsClientSocket } from "./live-ws";
import { LIVE_TIP_MINIMUM_VB, LIVE_TIP_MAXIMUM_VB } from "./live-config";

export const WORLD_ROOM_ID = "world:kings-hall";
export const WORLD_PRESENCE_CAP = 30;
export const WORLD_VOICE_CAP = 12;
const MOVE_MIN_INTERVAL_MS = 90;
const SAY_MAX_CHARS = 300;
const SAY_MIN_INTERVAL_MS = 800;
const MAX_FRAME_CHARS = 8192;

/* Hall bounds (metres) — the client builds the room to these; the
 * server clamps so a modified client can't park anyone in the walls. */
export const HALL_BOUNDS = { minX: -13.5, maxX: 13.5, minZ: -17, maxZ: 11.5 };

/** Avatar tints — gold-family and jewel tones that read on black marble.
 *  Derived from a stable key so every client paints a member the same. */
export const WORLD_TINTS = [
  "#d4af37", // house gold
  "#f0d98c", // pale gold
  "#b8860b", // dark gold
  "#7fd4c1", // jade
  "#8ab6ff", // sapphire mist
  "#e08aff", // amethyst
  "#ff9d7a", // coral
  "#a8e07a", // peridot
] as const;

export function tintForKey(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  return WORLD_TINTS[Math.abs(hash) % WORLD_TINTS.length]!;
}

export interface WorldIdentity {
  /** null = guest (look-only). */
  userId: string | null;
  displayName: string;
  avatarUrl: string | null;
  profileSlug: string | null;
  /** The member's Creator Level stars (1–6), resolved by the route
   *  layer at the door from the API's own level rails (the highest
   *  level recorded in level_celebrations — the same record the
   *  /api/retention/level-check endpoint reads — defaulting to 1,
   *  the product's new-creator level, when nothing is recorded).
   *  Never a client claim. Guests carry none. The stars live on the
   *  peer record and render on the NAMEPLATE only (owner default,
   *  THE-GAME §5 Q1) — never on the character art. */
  stars?: number;
  /** Host authority, resolved by the route layer from the site's
   *  admin identity (ADMIN_EMAILS) at the handshake — a client can
   *  never claim it, and a guest is never an admin. */
  admin?: boolean;
  /** A guest's per-tab session id (the `?guest=` handshake param,
   *  sanitized by the route layer). Members never need it — their
   *  userId is their presence key. It exists so a guest's rejoin
   *  (reload, reconnect) can REPLACE its own lingering ghost peer
   *  instead of stacking a second "Guest" next to it: one tab,
   *  one presence. Two tabs hold two ids and stay two guests. */
  guestSessionId?: string | null;
}

/** The presence key two connections with the same identity share:
 *  members by account, guests by their tab's session id, and null
 *  for a connection carrying neither (a raw probe — it can linger
 *  only until the staleness sweep, never evict anyone). */
export function worldIdentityKey(
  identity: Pick<WorldIdentity, "userId" | "guestSessionId">,
): string | null {
  if (identity.userId) return `u:${identity.userId}`;
  if (identity.guestSessionId) return `g:${identity.guestSessionId}`;
  return null;
}

/** A Creative Vault character a member walks in as. Resolved
 *  server-side from the vault row the member owns — the client only
 *  ever sends the character's id, never a name or image URL, so a
 *  modified client can't dress itself in someone else's character.
 *  A character stands on its portrait (reference image) or, when
 *  the row carries a living asset instead, on its loop
 *  (reference video) — at least one of the two is always present;
 *  both ride the payload when the row has both. */
export interface WorldCharacterRef {
  id: string;
  name: string;
  portraitUrl: string | null;
  loopUrl: string | null;
  /** The character's 3D body (artist_vaults.model_url, migration
   *  0352), or null when none is installed. When set, the scene
   *  prefers the GLB body over the flat portrait; the portrait/loop
   *  above remains the honest fallback when the body is unset or
   *  cannot load — never a broken figure. A model-only character
   *  (no portrait, no loop) still resolves: the body is what it
   *  stands on. */
  modelUrl?: string | null;
  /** The character's stored voice-shaping profile (0142, G4), sanitized
   *  server-side from artist_vaults.voice_profile. Null/absent = no set
   *  voice — the member speaks as themselves. Only the SELF presence's
   *  profile is ever applied (shaping is send-side, on the speaker's
   *  own client); it rides the ref so the hall's resolution and the
   *  voice resolution stay one and the same pick. */
  voiceProfile?: import("./character-voice-profile").CharacterVoiceProfileStored | null;
}

/** The house palace guards — the World's approved default
 *  characters (owner approval, 2026-10-16: a male and a female King
 *  Shark guard). A guard pick is house property, not a vault row:
 *  there is no ownership to verify, so the room resolves these two
 *  ids itself and broadcasts the ref. The portrait URL is the
 *  figure's public slot; the scene stands the full-body guard
 *  figure for these ids, never the easel. Keep the ids in sync
 *  with the mirrored constants in the web client's figure lib. */
export const HOUSE_GUARD_ID = "house:palace-guard";
export const HOUSE_GUARD_FEMALE_ID = "house:palace-guard-female";
const HOUSE_CHARACTER_REFS: Record<string, WorldCharacterRef> = {
  [HOUSE_GUARD_ID]: {
    id: HOUSE_GUARD_ID,
    name: "Palace Guard",
    portraitUrl: "/world/default-character.png",
    loopUrl: null,
  },
  [HOUSE_GUARD_FEMALE_ID]: {
    id: HOUSE_GUARD_FEMALE_ID,
    name: "Palace Guard — Female",
    portraitUrl: "/world/default-character-female.png",
    loopUrl: null,
  },
};

/** Injected by the route layer (which owns the DB): verify the
 *  character belongs to this user (or their active team) and carry
 *  a portrait or a living loop; return the ref to broadcast, or
 *  null to refuse the pick. */
type WorldCharacterResolver = (
  userId: string,
  characterId: string,
) => Promise<WorldCharacterRef | null>;

/** A member's own live stream, verified at stage-claim time: the row
 *  is theirs and truly live. Title/name/slug title the screen. */
export interface WorldStageLiveRef {
  streamId: string;
  title: string;
  performerName: string;
  performerSlug: string | null;
}

/** Injected by the route layer: verify a stage claim names the
 *  member's OWN live stream; return its ref, or null to refuse. */
type WorldStageStreamResolver = (
  userId: string,
  streamId: string,
) => Promise<WorldStageLiveRef | null>;

/** A catalog video the big screen can play: a platform video or a
 *  stream replay, resolved from an id the client picked from the
 *  catalog — never a URL the client supplied. */
export interface WorldScreenVideoRef {
  id: string;
  title: string;
  url: string;
  mediaKind: "file" | "hls";
  creatorName: string | null;
}

/** Injected by the route layer: verify a screen-video pick is a real
 *  playable platform video (the member's own, or public); return the
 *  ref to broadcast, or null to refuse. */
type WorldScreenVideoResolver = (
  userId: string,
  videoId: string,
) => Promise<WorldScreenVideoRef | null>;

/** What's on the big screen while a stage is held. ("reel" with a
 *  holder = the holder parked the screen on the King's Reel without
 *  giving the stage up.) */
type WorldScreenContent =
  | { kind: "reel" }
  | { kind: "live"; streamId: string; title: string }
  | {
      kind: "video";
      video: WorldScreenVideoRef;
      /** Server-stamped playback anchor: the position (seconds) at
       *  anchorAtMs; while playing, everyone derives the current
       *  position from the same stamp — approximate sync by design. */
      playback: { playing: boolean; anchorPosSec: number; anchorAtMs: number };
    };

/** The screen state every client renders from — sent in `welcome`
 *  and broadcast as `screen.state` on every change. */
interface WorldScreenBroadcast {
  mode: "reel" | "live" | "video";
  holder: { peerId: string; name: string; slug: string | null } | null;
  title: string | null;
  streamId: string | null;
  video: WorldScreenVideoRef | null;
  /** For video mode: playing + the position right now (computed
   *  from the anchor at broadcast time). */
  playback: { playing: boolean; positionSec: number } | null;
  /** A one-off honest note riding this one broadcast (a takeover,
   *  a show ending) — null on plain state syncs. */
  notice: string | null;
  /** The booked World Event on the screen right now, when a
   *  scheduled stage show (item 3.1) holds the stage — late joiners
   *  read "LIVE: <title> by <hostName>" from this + the holder.
   *  Present only while a scheduled show holds; absent otherwise,
   *  so the walk-in shape is byte-identical to before. */
  event?: { id: string; title: string; hostName: string } | null;
}

/** Where a stage video is right now, from its server anchor. */
function screenPositionAt(content: WorldScreenContent, nowMs: number): number {
  if (content.kind !== "video") return 0;
  const pb = content.playback;
  if (!pb.playing) return pb.anchorPosSec;
  return Math.max(0, pb.anchorPosSec + (nowMs - pb.anchorAtMs) / 1000);
}

/* ── The Music Hall jukebox ─────────────────────────────────────────
 * The Music Hall's room programming (plan Step 5): a shared queue
 * of real published songs, played for the whole room off ONE
 * server-stamped playback anchor — the same anchor math as the
 * stage's watch party, so every listener derives the same position
 * from the same stamp. Members add songs (id only; the injected
 * resolver re-verifies a real published track, exactly like
 * stage.video); guests listen. Transport (play/pause/skip) belongs
 * to whoever added the song that's playing — or the host. There is
 * no timer: the queue advances LAZILY, folded into every state read
 * and every jukebox frame, so a finished song hands over to the
 * next without a clock thread. Nothing is seeded: an untouched
 * jukebox is honestly idle. */

/** A published profile track the jukebox can play, resolved from an
 *  id the client picked from the catalog — never a URL it supplied. */
export interface WorldJukeboxTrackRef {
  id: string;
  title: string;
  url: string;
  /** Seconds; 0 = the row carries no duration (never auto-advances —
   *  it plays until someone skips it). */
  durationSec: number;
  creatorName: string | null;
  artworkUrl: string | null;
}

/** Injected by the route layer: verify a jukebox pick is a real,
 *  published, playable platform track (the member's own, or on a
 *  public profile); return the ref to broadcast, or null to refuse. */
type WorldJukeboxTrackResolver = (
  userId: string,
  trackId: string,
) => Promise<WorldJukeboxTrackRef | null>;

/** One queued song: the track + who put it on (transport authority
 *  and the queue's honesty both ride on the adder). */
export interface WorldJukeboxEntry {
  entryId: string;
  track: WorldJukeboxTrackRef;
  addedByPeerId: string;
  addedByName: string;
  /** The adder's account id, when the entry was placed by the room
   *  itself for a booked listening party (its host may not be
   *  standing in the room under the same peerId the entry carries).
   *  Transport authority checks it alongside addedByPeerId. Absent
   *  on ordinary in-room adds — their shape is unchanged. */
  addedByUserId?: string;
}

/** A jukebox add sent from somewhere else in the palace (stack-100
 *  item 47): the Song Desk stands in the Create Wing, but the
 *  palace's one jukebox stands in the Music Hall — an add fired from
 *  another room used to die silently on that room's closed door.
 *  The originating room packages everything the Music Hall's
 *  authority needs (the same facts its own peer would carry) plus
 *  the way back: `deny` answers the requester in the room they
 *  stand in, and `present` says whether they are still in the
 *  palace at all when the async track verification lands. The
 *  Music Hall runs the identical checks either way — forwarding
 *  moves the request, never the authority. */
interface ForwardedJukeboxAdd {
  userId: string | null;
  guest: boolean;
  admin: boolean;
  peerId: string;
  displayName: string;
  trackId: string;
  deny: (reason: string) => void;
  present: () => boolean;
}

/** The jukebox state every client in the Music Hall renders from —
 *  sent in `welcome` and broadcast as `jukebox.state` on change. */
interface WorldJukeboxBroadcast {
  /** The song on now, with its position computed from the anchor at
   *  broadcast time (null = the jukebox is idle). */
  current: {
    entry: WorldJukeboxEntry;
    playback: { playing: boolean; positionSec: number };
  } | null;
  /** Up next, in order. */
  queue: WorldJukeboxEntry[];
  /** The booked listening party (item 3.2) whose queue this is, while
   *  one runs — present only then, so the open-queueing shape is
   *  byte-identical to before. */
  party?: { eventId: string; title: string; hostName: string } | null;
}

/* ── Drop spectacles (World Events, item 3.4) ──────────────────────
 * A booked drop lands IN a room at its hour. The room-scoped herald
 * frame (`drop.landed`) is deliberately shaped like a palace
 * announcement — { kind, title, roomId, roomName } plus the drop —
 * so the Ring 3 palace-wide announce channel (§5(b) of THE-GAME)
 * can adopt the same payload and carry it past the room's walls;
 * until then the herald speaks to the room the drop fell in, and
 * only that room can claim it: you had to BE there. Claims ride the
 * existing drop rails via the injected claimer (route layer owns
 * the DB + the weekly drop budget); the room owns the spectacle:
 * who is standing here, who already claimed, how many claims stand. */

/** The room's standing drop, as every client in the room renders it. */
interface WorldDropBroadcast {
  eventId: string;
  title: string;
  roomId: string;
  roomName: string;
  amountVb: number;
  claimCap: number;
  claimsLeft: number;
}

/** Injected by the route layer: pay one claim through the existing
 *  drop rails (combined weekly drop budget + credit grant + drop
 *  ledger). The room calls it only for a member standing in the room
 *  who hasn't claimed and while claims stand. */
export type WorldDropClaimer = (
  userId: string,
  amountVb: number,
  eventId: string,
) => Promise<{ ok: true } | { ok: false; reason: "budget" | "error" }>;

/* ── The King's daily moment (Ring 3) ─────────────────────────────
 * Once a day the King holds court in the hall (the scheduler in
 * lib/world-king-moment owns the firing + the durable record; this
 * room owns the standing window and the claims of the members
 * physically present — you had to BE at court). The gift is paid
 * by the injected claimer through the week's quest pool: no new
 * issuance, enforced there. Claims are reserved synchronously
 * (claimedUserIds moves BEFORE the async payout), the drop
 * pattern, so two fast claims can't both take the gift; a failed
 * payout rolls its reservation back. */

/** The moment standing in this room, as a client renders it.
 *  `claimed` answers for the peer the copy is sent to. */
export interface WorldKingMomentBroadcast {
  /** The palace day (UTC, YYYY-MM-DD) this moment belongs to. */
  date: string;
  /** When the claim window closes (ms epoch, server clock). */
  claimDeadlineMs: number;
  claimed: boolean;
}

type WorldKingMomentClaimResult =
  | { ok: true; amountVb: number }
  | { ok: false; reason: "closed" | "pool" | "already" | "error" };

/** Injected by the route layer: pay one audience gift through the
 *  weekly quest pool (window + pool envelope + once-a-day ledger +
 *  atomic grant live in lib/world-king-moment). The room calls it
 *  only for a member standing in the hall, inside the window, who
 *  hasn't claimed. */
export type WorldKingMomentClaimer = (
  userId: string,
  date: string,
  nowMs: number,
) => Promise<WorldKingMomentClaimResult>;

/* ── Stage tips from seats (Ring 3, item 3.3) ─────────────────────
 * A member in the audience tips the member holding the stage, in
 * Visual Bucs, within the house tip bounds (lib/live-config). The
 * room owns the moment — members only, a stage actually held,
 * never your own stage, one tip per member per pace window — and
 * the injected tipper (lib/world-stage-tips) owns the transfer:
 * debit, ledger row, performer credit, with refunds on any
 * failure. A landed tip is WITNESSED: the room sees who tipped,
 * who holds the stage, and the amount. */

type WorldStageTipResult =
  | { ok: true }
  | { ok: false; reason: "insufficient" | "disabled" | "error" };

/** Injected by the route layer: move one stage tip. `attemptKey`
 *  is minted fresh by the room per attempt — the transfer's
 *  idempotency keys all derive from it. */
export type WorldStageTipper = (input: {
  fromUserId: string;
  toUserId: string;
  amountVb: number;
  roomId: string;
  attemptKey: string;
}) => Promise<WorldStageTipResult>;

/* ── Stage shoutouts from seats (Ring 3, item 3.3 remainder) ─────
 * The paid half of stage applause: a fan buys the performer's
 * shoutout and their message is called out on stage. The room
 * owns the moment (members only, a held stage, never your own,
 * the message within the room's say bound, one purchase per pace
 * window); the injected shoutouter (lib/world-stage-shoutouts)
 * owns the purchase: price from the performer's shoutout_settings
 * on the site rail, debit, ledger row, performer credit of the
 * net after the rail's flat 5% fee, refunds on any failure. A
 * landed shoutout is WITNESSED: the room sees who bought it, who
 * holds the stage, the message, and the amount paid. */

type WorldStageShoutoutResult =
  | { ok: true; amountVb: number }
  | { ok: false; reason: "not-offered" | "insufficient" | "disabled" | "error" };

/** Injected by the route layer: buy one stage shoutout.
 *  `attemptKey` is minted fresh by the room per attempt — the
 *  purchase's idempotency keys all derive from it. The result's
 *  amountVb is the charged gross (the performer's price, or 0
 *  for their free shoutout) — server truth for the witness. */
export type WorldStageShoutouter = (input: {
  fromUserId: string;
  toUserId: string;
  message: string;
  roomId: string;
  attemptKey: string;
}) => Promise<WorldStageShoutoutResult>;

/* ── Tutorial verbs (Ring 3, Phase 6) ─────────────────────────────
 * "Your First 10 Minutes" completes three of its steps from what
 * a member DOES in the palace: walking to the King, walking into
 * the Treasury (the quest board's room), applauding at a show.
 * The room reports the verb through this injected note; the
 * tutorial rail (lib/world-tutorial) decides whether the verb's
 * step is the member's current one — the room just witnesses.
 * Fire-and-forget: a tutorial note can never break a frame. */

type WorldTutorialVerb = "meet-king" | "quest-board" | "applaud";

/** Injected by the route layer: note one tutorial verb for a
 *  member. Called at most once per verb per session per room
 *  (the peer's latch) — the rail dedupes the rest. */
export type WorldTutorialNotifier = (userId: string, verb: WorldTutorialVerb) => void;

/** The pace between one member's stage tips in a room — tips are
 *  applause with weight, not a faucet to hold open. */
const STAGE_TIP_MIN_INTERVAL_MS = 2_000;

/** The pace between one member's stage shoutouts in a room —
 *  the same applause pace as tips, its own slot (a tip never
 *  blocks a shoutout, or the reverse). */
const STAGE_SHOUTOUT_MIN_INTERVAL_MS = 2_000;

/* ── Witnessed moments (THE-GAME §5(a)) ────────────────────────────
 * Wins are public, progress is private (owner default, §5 Q3): when
 * a member claims a quest reward or their Creator Level rises, the
 * ROOM witnesses it — but only ever from the server's own records.
 * The client's `moment.celebrate` intent is a bare ask carrying no
 * facts; the two injected rails below are the only sources the
 * broadcast is built from. */

/** A quest claim the server recorded, recent enough to witness:
 *  the quest's key, its display name and its VB reward (both from
 *  QUEST_DEFS, via the route layer), and when the claim landed. */
export interface WorldQuestClaimFact {
  questKey: string;
  questName: string;
  rewardVb: number;
  claimedAtMs: number;
}

/** Injected by the route layer: the member's most recent recorded
 *  quest claim at or after `sinceMs` (quest_progress claimed rows),
 *  or null when none stands. */
type WorldQuestClaimFinder = (
  userId: string,
  sinceMs: number,
) => Promise<WorldQuestClaimFact | null>;

/** Injected by the route layer: the member's CURRENT Creator Level
 *  stars from the level rails (the same read that resolves the
 *  identity's stars at the door), or null when no level is recorded
 *  (the levelup verification then refuses — nothing to witness). */
type WorldStarsResolver = (userId: string) => Promise<number | null>;

/* ── Palace announcements (Ring 3, THE-GAME §5(b)) ────────────────
 * The palace's public-address system: one announcement shape,
 * carried palace-wide by the registry (lib/world-palace) so a drop
 * landing two rooms over, a show starting in the hall, a level
 * rising and the King's daily moment are heard EVERYWHERE — the
 * spectacle items (3.4), the events backbone (3.1) and the level-up
 * ceremony all speak through this one channel. Rooms EMIT through
 * their onAnnounce hook (wired by the palace); the registry owns
 * delivery (every occupied room's channel) and the host's herald
 * intent. Every text is built server-side from server truth — the
 * one exception is `herald`, whose text is the host's own words
 * (host-verified at the registry, length-capped, rate-limited). */

export type PalaceAnnounceKind = "herald" | "drop" | "show" | "levelup" | "king";

export interface PalaceAnnouncement {
  kind: PalaceAnnounceKind;
  /** The headline, in plain words. */
  text: string;
  /** The room the moment belongs to, when it has one (a drop's
   *  room, the hall for a show) — clients use it to point feet. */
  roomId?: string;
  roomName?: string;
  /** The person the moment is about, when it has one. */
  name?: string;
  /** For kind "levelup": the new Creator Level stars. */
  stars?: number;
  /** For kind "drop": the per-claim amount — the scramble is the
   *  point, so the size of the prize is part of the herald. */
  amountVb?: number;
}

/** How fresh a quest claim must be for a celebrate intent to
 *  witness it. The claim flow fires the intent the moment the claim
 *  lands; two minutes leaves generous room for the round trip
 *  without letting a stale claim be re-announced all evening. */
export const MOMENT_QUEST_WINDOW_MS = 2 * 60_000;

/** At most one witnessed moment per peer per this interval — the
 *  room celebrates wins, it does not spam them. The slot is spent
 *  by the ATTEMPT, verified or not, so a runaway client can't turn
 *  the intent into a DB query pump either. */
export const MOMENT_MIN_INTERVAL_MS = 3_000;

/** The queue never grows past this — a runaway adder can't bury the
 *  room's evening under one person's catalog. */
export const JUKEBOX_QUEUE_CAP = 20;

/**
 * Avatar actions (owner order: "the avatar should be able to do
 * things"). One id set, mirrored by the client's lib/world/actions.ts.
 * "once" actions play through and settle; "toggle" actions (dance,
 * sit) hold until toggled off, replaced — or the wearer walks: a
 * move frame clears a held toggle server-side too, so a stale dance
 * can never outlive the walk that ended it.
 */
export const WORLD_ACTIONS = {
  bow: "once",
  wave: "once",
  cheer: "once",
  clap: "once",
  spin: "once",
  dance: "toggle",
  sit: "toggle",
  /* The social set (client lib/world/actions.ts carries the
   * poses; the design is .lane/ACTIONS-DESIGN §2.1 in the
   * world-actions lane): the relay treats them exactly like the
   * original seven — an id it knows, relayed; nothing new is
   * authorized by their presence here. */
  point: "once",
  beckon: "once",
  salute: "once",
  laugh: "once",
  shrug: "once",
  highfive: "once",
  kneel: "toggle",
} as const;
export type WorldActionId = keyof typeof WORLD_ACTIONS;

/** One action frame per peer per ~half second at most. */
const ACTION_MIN_INTERVAL_MS = 500;

/** How long a one-shot action rides the peer DTO (welcome/join
 *  snapshots). The client's longest one-shot is 1.7 s; past this
 *  window the action has plainly finished wherever it played, and
 *  the DTO stops reporting it — otherwise a late joiner would meet
 *  a room where someone bows on loop forever. Toggles never
 *  expire here: they end by frame, or by the walk that clears
 *  them. */
const ACTION_SNAPSHOT_MS = 2500;

/**
 * Per-instance room configuration. The King's Hall is the default
 * (bounds, spawn arc, stage); the palace registry (world-palace.ts)
 * constructs one WorldRoom per palace room with its own id, bounds
 * and spawn — and only the hall gets the stage/screen authority.
 */
/** One patch of raised ground inside a room: a rect of floor
 *  whose standing surface sits `height` metres above the room's
 *  base floor (Stack-100 #2 item 49). The palace registry authors
 *  these per room in world-palace.ts, mirroring the client floor
 *  plan's authored step zones (lib/world/palace-layout.ts
 *  PalaceStepZone — lawns at 0.05, hall steps to 0.36, terraces
 *  to 0.95, monument tiers to 0.70, the Boardwalk deck at 0.03);
 *  a parity test pins the two tables together. Ground outside
 *  every rect is height 0. Overlapping rects take the MAX height
 *  (the highest surface is the one a body stands on). */
interface WorldGroundRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
}

/** Height honesty (item 49): a walker's claimed y is believed
 *  only within a step of the ground under them — above
 *  ground + STEP_UP or below ground − STEP_DOWN the claim is
 *  clamped TO the honest ground height (never rejected: the move
 *  still lands, presence stays truthful, no rejection storms).
 *  The tolerances sit a slack step above the client's own step
 *  limits (palace-layout.ts STEP_UP_MAX / STEP_DOWN_MAX, both
 *  0.4) so an honestly easing client mid-climb is never snapped. */
const WORLD_STEP_UP_TOLERANCE_M = 0.65;
const WORLD_STEP_DOWN_TOLERANCE_M = 0.75;

/** Jump envelope (stack300): a claim ABOVE the step band is a
 *  jump, and a jump is a bounded arc, not a new floor. The
 *  client's stepper (bow-down-visuals movement.ts) flies gravity
 *  22 m/s², takeoff 7.5 m/s (apex ≈ 1.28 m) and a 6.9 m/s double
 *  impulse (double apex ≈ 2.36 m above the take-off ground,
 *  worst-case airtime ≈ 1.31 s). The envelope is those numbers
 *  with honest margin — and it is what keeps the tolerance from
 *  becoming a hover license: height above the band is believed
 *  only inside one episode's apex, airtime and vertical-speed
 *  limits, and an episode that breaks them snaps to the ground
 *  AND locks (no new episode until a claim lands on the ground),
 *  so a permanent hover dies instead of re-arming. */
const WORLD_JUMP_MAX_APEX_M = 2.5;
/** Longest believable airborne episode (frame-clock ms). */
const WORLD_JUMP_MAX_AIRTIME_MS = 1750;
/** Fastest believable climb (m/s): the 7.5 takeoff + slack for
 *  frame-cadence averaging. Descent is bounded separately, by
 *  the fall speed the episode's own peak can honestly produce. */
const WORLD_JUMP_MAX_RISE_MPS = 8.5;
/** A claim this close to the ground is a landing. */
const WORLD_JUMP_LAND_EPS_M = 0.08;

export interface WorldRoomOptions {
  roomId?: string;
  name?: string;
  bounds?: { minX: number; maxX: number; minZ: number; maxZ: number };
  spawn?: { x: number; z: number };
  /** Raised-ground patches for this room (item 49) — see
   *  WorldGroundRect. Absent = the room is flat at height 0. */
  grounds?: WorldGroundRect[];
  stageEnabled?: boolean;
  /** Runs a jukebox (the Music Hall's queue + shared playback).
   *  Every other room refuses the jukebox frames. */
  jukeboxEnabled?: boolean;
}

/**
 * What a doorway transfer carries across: the peer keeps ONE identity
 * palace-wide — same peerId, same character, same voice flags — while
 * presence (and its voice mesh) becomes the new room's.
 */
interface WorldTransferState {
  identity: WorldIdentity;
  peerId: string;
  character: WorldCharacterRef | null;
  voiceOff: boolean;
  voiceDeaf: boolean;
  /** The session's witnessed-moment dedupe high-water mark: the
   *  highest stars this peer's session has already announced. It
   *  crosses doorways with the peer (the identity's `stars` rides
   *  inside `identity` itself) so a transfer can never replay a
   *  level-up the palace already witnessed. */
  announcedStars: number;
}

interface WorldPeerDto {
  peerId: string;
  displayName: string;
  avatarUrl: string | null;
  profileSlug: string | null;
  tint: string;
  guest: boolean;
  voice: boolean;
  /** The member's proximity-voice switch is OFF: they can't hear
   *  voice and won't be heard — distinct from merely not having
   *  joined voice yet. Name plates mark it so nobody talks to
   *  someone who can't hear them. */
  voiceOff: boolean;
  /** Deafened (the voice modes' Deafen): still in the mesh, hearing
   *  nobody, own mic muted — distinct from voiceOff (fully out).
   *  Name plates mark it so silence isn't read as ignoring. */
  voiceDeaf: boolean;
  /** Host authority (resolved at the door; guests never). */
  admin: boolean;
  /** The member's Creator Level stars (1–6) — present on members
   *  only; guests carry no stars. Rendered on the nameplate beside
   *  the name, never on the character art (THE-GAME §5 Q1). */
  stars?: number;
  /** The host muted this member's voice server-side: out of the
   *  mesh, and voice.join is refused until the host unmutes. */
  hostMuted: boolean;
  character: WorldCharacterRef | null;
  /** The avatar action this presence is performing right now
   *  (toggles persist in the snapshot so a late joiner walks into
   *  the dance already in progress). */
  action: WorldActionId | null;
  x: number;
  /** Height above the room floor (item 48): the server's clamped
   *  truth, mirrored from the walker's moves against the room's
   *  grounds table — remote figures render at this y (item 54). */
  y: number;
  z: number;
  rotY: number;
}

/** One person standing in a room, as a plain record — the shape
 *  WorldRoom.presentMembers hands to name-resolving callers (the
 *  Cloud Operator's Tier-4 commands, Lane F). Carries the account
 *  id (null for a guest) because a lock binds an ACCOUNT, never a
 *  socket or a name. */
export interface WorldPresentMember {
  peerId: string;
  userId: string | null;
  displayName: string;
  profileSlug: string | null;
  guest: boolean;
  admin: boolean;
  hostMuted: boolean;
}

interface WorldPeer extends WorldIdentity {
  peerId: string;
  socket: WsClientSocket;
  tint: string;
  guest: boolean;
  voice: boolean;
  voiceOff: boolean;
  voiceDeaf: boolean;
  admin: boolean;
  hostMuted: boolean;
  character: WorldCharacterRef | null;
  /** Bumped on every character pick/clear so a slow resolution can't
   *  land after a newer pick and resurrect a stale character. */
  characterSeq: number;
  /** The action being performed + when it started (server clock) —
   *  the snapshot carries the id; clients replay the pose from
   *  their own receipt time, which is close enough for an emote. */
  action: { id: WorldActionId; at: number } | null;
  lastActionAt: number;
  /** Creator Level stars as the room currently states them (the
   *  door-resolved identity value; a witnessed level-up restars it
   *  in place so late joiners read the new rank). Undefined for
   *  guests. */
  stars: number | undefined;
  /** The highest stars this peer's session has already witnessed
   *  announced (levelup dedupe): seeded from the join stars, raised
   *  by every levelup broadcast, carried across doorways. */
  announcedStars: number;
  /** The last moment.celebrate attempt (rate gate — see
   *  MOMENT_MIN_INTERVAL_MS). */
  lastMomentAt: number;
  /** The last stage.tip attempt (pace gate — see
   *  STAGE_TIP_MIN_INTERVAL_MS). Set when the attempt is taken,
   *  before the async transfer runs. */
  lastTipAt: number;
  /** The last stage.shoutout attempt (pace gate — see
   *  STAGE_SHOUTOUT_MIN_INTERVAL_MS). Set when the attempt is
   *  taken, before the async purchase runs. */
  lastShoutoutAt: number;
  /** Tutorial verbs already noted for this peer this session
   *  (the room-side latch — the rail dedupes across sessions). */
  tutorialVerbsFired: Set<WorldTutorialVerb>;
  /** The last quest claim this session witnessed, keyed
   *  `<questKey>@<claimedAtMs>` — one claim, one moment, even if
   *  the intent is re-sent inside the freshness window. */
  lastQuestMomentKey: string | null;
  x: number;
  y: number;
  z: number;
  rotY: number;
  lastMoveAt: number;
  /** Jump envelope state (stack300 — see the WORLD_JUMP_*
   *  constants): the frame-clock start of the current airborne
   *  episode — 0 = grounded, −1 = locked after a violation until
   *  a claim lands on the ground. */
  airSince: number;
  /** The ground under the episode's first airborne frame (the
   *  apex is measured from the ground the jump LEFT, so drifting
   *  over lower ground mid-flight is not a false violation). */
  airGroundY: number;
  /** The highest validated claim of this episode (the honest
   *  fall-speed bound is derived from it). */
  airPeakY: number;
  /** The last accepted height claim + when (frame clock): the
   *  vertical-speed baseline, updated on every validated move. */
  prevClaimY: number;
  prevClaimAt: number;
  lastSayAt: number;
  /** The last time ANY frame arrived from this peer (attach counts
   *  as arrival). The staleness sweep reads it — see
   *  WORLD_PEER_STALE_MS for why frames, not socket state, are
   *  the presence truth. */
  lastSeenAt: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** Close code when the host removes a peer (private-use range, the
 *  same family as room_full's 4429): the client shows its honest
 *  "removed by the host" card for it. */
const WORLD_REMOVED_CLOSE_CODE = 4413;

/** Close code when a door refuses a member who is personally
 *  locked out of the room (Lane F, migration 0179): the client
 *  shows its honest "locked out until …" card for it. */
export const WORLD_LOCKED_OUT_CLOSE_CODE = 4415;

/** Close code when a room's locked door refuses a new entry
 *  (Lane F, migration 0179): the client shows its honest "this
 *  room's door is locked" card for it. */
export const WORLD_DOOR_LOCKED_CLOSE_CODE = 4416;

/** The lock state a room consults at its door, injected by the
 *  palace (the durable store is lib/world-locks.ts, backed by
 *  migration 0179; the room itself stays free of DB knowledge,
 *  like every other palace rail). Synchronous by design: attach
 *  is synchronous, so the answers come from the store's mirror. */
export interface WorldLockChecker {
  /** The moment (epoch ms) this member's personal lock on the
   *  room lifts, or null when they may enter. */
  personLockedUntil(roomId: string, userId: string, now: number): number | null;
  /** The room's door is locked: nobody new joins (admins bypass). */
  isDoorLocked(roomId: string): boolean;
}

/** Why a door refused an identity, when it did. `person` carries
 *  the moment the lock lifts; `door` is the room's locked door. */
type WorldAdmissionBlock =
  | { kind: "person"; until: number }
  | { kind: "door" };

/** Close code when a peer is REPLACED by its own identity rejoining
 *  (same account, or same guest tab session): the evicted client
 *  shows its honest "you're in the World in another tab" card and
 *  never auto-reconnects — otherwise two tabs of one person would
 *  evict each other forever. */
export const WORLD_REPLACED_CLOSE_CODE = 4414;

/** How long a peer may go without a single inbound frame before
 *  the palace declares it gone and reaps it. Presence truth lives
 *  or dies on this number, because the socket's own close event
 *  cannot be trusted to arrive: the hosting router answers the
 *  gateway's protocol pings on its own leg, so a browser that
 *  died, froze or was discarded can leave a server-side socket
 *  that looks alive forever while its peer stands in the hall
 *  (measured live 2026-10-17: five spawn-frozen guest ghosts
 *  outlived their sessions by an hour+ and a returning owner was
 *  told "12 people" were inside). The ONLY liveness signal that
 *  crosses the router is application data — the client's app
 *  keepalive pings every 25 s inside (and ~60 s from a throttled
 *  background tab), and any other frame counts too. 90 s is
 *  three missed foreground pings with margin over the background
 *  cadence; a client wrongly reaped anyway recovers through its
 *  quiet reconnect, while a corpse is gone from the count. */
export const WORLD_PEER_STALE_MS = 90_000;

interface StageHolder {
  peerId: string;
  userId: string;
  name: string;
  slug: string | null;
}

export class WorldRoom {
  /** This room's hub channel + public id (the palace directory keys
   *  rooms by it). The hall keeps the original channel id, so the
   *  palace arrived without changing the hall's wire identity. */
  readonly roomId: string;
  /** The name on the door — shown in the directory and the welcome. */
  readonly roomName: string;
  private readonly bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  private readonly spawnPoint: { x: number; z: number };
  /** This room's raised-ground patches (item 49) — the height
   *  table spawn placement and move clamping read. */
  private readonly grounds: WorldGroundRect[];
  /** Stage/screen authority lives in exactly one room: the hall.
   *  Other rooms refuse the stage frames (the screen is not theirs
   *  to hold) instead of growing a second authority. */
  readonly stageEnabled: boolean;
  /** The jukebox lives in exactly one room too: the Music Hall. */
  readonly jukeboxEnabled: boolean;
  /** Fired when anything the palace directory shows changes
   *  (membership, stage holder). The palace registry wires it to
   *  rebroadcast the directory; a standalone room leaves it unset. */
  onChange: (() => void) | null = null;
  /** Fired when the host of a SCHEDULED stage show ends it early
   *  through the existing stage controls (or walks out mid-live) —
   *  the events scheduler wires it to close the event row. Never
   *  fired for walk-in shows. */
  onScheduledShowEnded: ((eventId: string) => void) | null = null;
  /** Fired when this room has a moment the WHOLE palace should hear
   *  (a drop landing, a show starting, a level rising). The palace
   *  registry wires it to its palace-wide announce delivery; a
   *  standalone room leaves it unset and its moments stay its own —
   *  the room-scoped frames (drop.landed, peer.moment) always fire
   *  regardless. */
  onAnnounce: ((announce: PalaceAnnouncement) => void) | null = null;
  /** Fired when a peer in THIS room asks for the palace jukebox
   *  (item 47): only the Music Hall runs one, so a room without a
   *  jukebox hands the add to the palace through this hook (wired
   *  by WorldPalace to the Music Hall room's
   *  acceptForwardedJukeboxAdd) instead of dropping it. A
   *  standalone room leaves it unset and refuses the frame as
   *  before. */
  onJukeboxForward: ((add: ForwardedJukeboxAdd, now: number) => void) | null = null;
  private peers = new Map<WsClientSocket, WorldPeer>();
  private byPeerId = new Map<string, WorldPeer>();
  private counter = 0;
  /** The latest frame time this room has seen — the room's clock.
   *  DTO snapshot expiry (one-shot actions) reads it, so injected
   *  time in tests and gateway time in production stay one story. */
  private frameNow = 0;
  /** The stage: one holder, and the screen is theirs. Null = the
   *  stage is free and the screen runs its ambient programming. */
  private stageHolder: StageHolder | null = null;
  private screenContent: WorldScreenContent = { kind: "reel" };
  /** Bumped on every stage claim so a slow verification can't land
   *  after a newer claim (or a release) and resurrect a dead show. */
  private stageSeq = 0;
  /** The jukebox: the song on now (the queue's head, kept apart so
   *  the queue is strictly "up next"), its playback anchor, and the
   *  up-next list. An idle jukebox is current=null, queue empty. */
  private jukeboxCurrent: {
    entry: WorldJukeboxEntry;
    playback: { playing: boolean; anchorPosSec: number; anchorAtMs: number };
  } | null = null;
  private jukeboxQueue: WorldJukeboxEntry[] = [];
  private jukeboxEntryCounter = 0;
  /** The entry the room was last told is playing — the now-playing
   *  moment (§5(a)) fires exactly once per song start, when this
   *  changes to a new entry. */
  private lastNowPlayingEntryId: string | null = null;
  /** The booked stage show (World Events 3.1) currently holding the
   *  stage, when one is. The holder may be a pseudo-peer (the host
   *  isn't in the room — a booked video plays anyway); the host's
   *  account id is the authority key for their stage controls. */
  private scheduledShow: {
    eventId: string;
    hostUserId: string;
    title: string;
    hostName: string;
  } | null = null;
  /** The booked listening party (3.2) whose queue the jukebox is
   *  running, when one is. While it stands, the queue is the
   *  party's — open adds are refused (see jukebox.add). */
  private listeningParty: {
    eventId: string;
    hostUserId: string;
    title: string;
    hostName: string;
  } | null = null;
  /** The drop spectacle (3.4) standing in this room, when one has
   *  landed and not yet been swept. Claims are reserved
   *  synchronously (claimedUserIds + claimsLeft move BEFORE the
   *  async payout runs) so two fast claims can't both take the
   *  last spot; a failed payout rolls its reservation back. */
  private activeDrop: {
    eventId: string;
    title: string;
    amountVb: number;
    claimCap: number;
    claimsLeft: number;
    claimedUserIds: Set<string>;
  } | null = null;
  /** The King's daily moment standing in this room (the hall),
   *  when its claim window is open. Set by the scheduler through
   *  beginKingMoment; the durable truth (fired? paid?) lives in
   *  king_moments / king_moment_claims — this is only the room's
   *  standing copy, repaired by the scheduler after a restart. */
  private kingMoment: {
    date: string;
    claimDeadlineMs: number;
    claimedUserIds: Set<string>;
  } | null = null;

  constructor(
    private hub: RoomHub,
    private deps: {
      resolveCharacter?: WorldCharacterResolver;
      resolveStageStream?: WorldStageStreamResolver;
      resolveScreenVideo?: WorldScreenVideoResolver;
      resolveJukeboxTrack?: WorldJukeboxTrackResolver;
      claimWorldDrop?: WorldDropClaimer;
      claimKingMoment?: WorldKingMomentClaimer;
      tipStagePerformer?: WorldStageTipper;
      shoutOutStagePerformer?: WorldStageShoutouter;
      noteTutorialAction?: WorldTutorialNotifier;
      resolveStars?: WorldStarsResolver;
      findRecentQuestClaim?: WorldQuestClaimFinder;
      /** The World's locks (Lane F): consulted at this room's
       *  door on every attach. Absent = no locks exist here. */
      locks?: WorldLockChecker;
    } = {},
    opts: WorldRoomOptions = {},
  ) {
    this.roomId = opts.roomId ?? WORLD_ROOM_ID;
    this.roomName = opts.name ?? "The King's Hall";
    this.bounds = opts.bounds ?? HALL_BOUNDS;
    this.spawnPoint = opts.spawn ?? { x: 0, z: 9.5 };
    this.grounds = opts.grounds ?? [];
    this.stageEnabled = opts.stageEnabled ?? this.roomId === WORLD_ROOM_ID;
    this.jukeboxEnabled = opts.jukeboxEnabled ?? false;
  }

  size(): number {
    return this.peers.size;
  }

  /** Display names inside, for the palace directory ("your people
   *  are in the Music Hall" is the whole point of the board). */
  memberNames(): string[] {
    return [...this.peers.values()].map((p) => p.displayName);
  }

  /** The peers who are PRESENT right now, for read-only snapshots
   *  (WorldPalace.presenceSnapshot): exactly the peers the staleness
   *  sweep would NOT reap at `now` — a peer silent past
   *  WORLD_PEER_STALE_MS is a ghost the sweeper already owes a
   *  burial, and a truthful headcount never counts it. Projected to
   *  the identity facts a snapshot needs (the presence key, the
   *  name, guest-ness) — never the socket. */
  presentPeers(now = Date.now()): Array<{
    identityKey: string | null;
    displayName: string;
    guest: boolean;
  }> {
    return [...this.peers.values()]
      .filter((p) => now - p.lastSeenAt <= WORLD_PEER_STALE_MS)
      .map((p) => ({
        identityKey: worldIdentityKey(p),
        displayName: p.displayName,
        guest: p.guest,
      }));
  }

  /** A show is on the stage (the directory's LIVE flag). */
  stageHeld(): boolean {
    return this.stageHolder !== null;
  }

  /** Clamp a proposed position into this room's bounds — doorway
   *  transfers land where the walker actually crossed, clamped. */
  clampToBounds(x: number, z: number): { x: number; z: number } {
    return {
      x: clamp(x, this.bounds.minX, this.bounds.maxX),
      z: clamp(z, this.bounds.minZ, this.bounds.maxZ),
    };
  }

  /** The honest ground height under a point (item 49): the
   *  highest authored patch containing it, else the room's base
   *  floor, 0. Spawn, doorway landings and gate settles place the
   *  figure at exactly this (item 53) — nobody materializes sunk
   *  into a lawn or floating over the deck. */
  groundHeightAt(x: number, z: number): number {
    let h = 0;
    for (const g of this.grounds) {
      if (x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) {
        h = Math.max(h, g.height);
      }
    }
    return h;
  }

  /** Validate a walker's claimed height against the ground under
   *  them (item 49): within a step's tolerance of the ground the
   *  claim stands (an easing client mid-climb is believed);
   *  beyond it the height snaps TO the ground — the move is never
   *  rejected over height, so presence stays truthful without
   *  rejection storms.
   *
   *  Jump (stack300): a claim above the step band is no longer
   *  snapped on sight — it is validated as one airborne EPISODE
   *  against the envelope at the WORLD_JUMP_* constants (apex
   *  from the take-off ground, airtime, vertical speed). A real
   *  jump — the double included — passes through to the room;
   *  anything outside the arc (a teleported height, a climb
   *  faster than the takeoff, a hover that outlives the longest
   *  honest airtime) snaps to the ground and LOCKS the episode
   *  state, so the next above-band claim cannot re-arm until a
   *  claim has landed on the ground. */
  clampHeight(peer: WorldPeer, claimedY: number, now: number): number {
    const ground = this.groundHeightAt(peer.x, peer.z);
    const accepted = this.validateHeight(peer, ground, claimedY, now);
    peer.prevClaimY = accepted;
    peer.prevClaimAt = now;
    return accepted;
  }

  private validateHeight(peer: WorldPeer, ground: number, claimedY: number, now: number): number {
    const above = claimedY - ground;
    if (above <= WORLD_STEP_UP_TOLERANCE_M) {
      if (claimedY < ground - WORLD_STEP_DOWN_TOLERANCE_M) {
        /* Below the honest floor (item 49's original snap): a
         *  buried claim is no jump — the episode state clears. */
        peer.airSince = 0;
        return ground;
      }
      /* Inside the step band the claim stands as it always has.
       *  A claim basically ON the ground is a landing: any
       *  episode (or violation lock) ends here. */
      if (above <= WORLD_JUMP_LAND_EPS_M) peer.airSince = 0;
      return claimedY;
    }
    /* Above the band: an airborne claim. A locked peer earns no
     *  new episode until it has landed (handled above). */
    if (peer.airSince < 0) return ground;
    if (peer.airSince === 0) {
      peer.airSince = now;
      peer.airGroundY = ground;
      peer.airPeakY = claimedY;
    } else if (claimedY > peer.airPeakY) {
      peer.airPeakY = claimedY;
    }
    /* Vertical speed between accepted claims (the move throttle
     *  keeps samples ≥ MOVE_MIN_INTERVAL_MS apart; the floor
     *  keeps a same-tick pair from dividing by ~0). */
    const dt = Math.max(MOVE_MIN_INTERVAL_MS / 1000, (now - peer.prevClaimAt) / 1000);
    const vy = (claimedY - peer.prevClaimY) / dt;
    /* The fastest honest fall is the one the episode's own peak
     *  can produce under the client's gravity (22 m/s² — kept in
     *  step with movement.ts JUMP_GRAVITY), plus slack; floored
     *  so a short hop's quick descent is never a false snap. */
    const fallBound =
      Math.max(5, Math.sqrt(2 * 22 * Math.max(0, peer.airPeakY - ground)) + 2.5);
    const violates =
      claimedY - peer.airGroundY > WORLD_JUMP_MAX_APEX_M ||
      now - peer.airSince > WORLD_JUMP_MAX_AIRTIME_MS ||
      vy > WORLD_JUMP_MAX_RISE_MPS ||
      vy < -fallBound;
    if (violates) {
      peer.airSince = -1;
      return ground;
    }
    return claimedY;
  }

  voiceSize(): number {
    let n = 0;
    for (const p of this.peers.values()) if (p.voice) n++;
    return n;
  }

  peerFor(socket: WsClientSocket): WorldPeerDto | null {
    const peer = this.peers.get(socket);
    return peer ? this.dto(peer) : null;
  }

  private dto(peer: WorldPeer): WorldPeerDto {
    // One-shots expire out of the snapshot (see ACTION_SNAPSHOT_MS);
    // the stored record clears with them so every reader agrees.
    // Measured on the room's frame clock (handleFrame's `now`),
    // never the wall clock — the two must never disagree.
    if (
      peer.action &&
      WORLD_ACTIONS[peer.action.id] === "once" &&
      this.frameNow - peer.action.at > ACTION_SNAPSHOT_MS
    ) {
      peer.action = null;
    }
    return {
      peerId: peer.peerId,
      displayName: peer.displayName,
      avatarUrl: peer.avatarUrl,
      profileSlug: peer.profileSlug,
      tint: peer.tint,
      guest: peer.guest,
      voice: peer.voice,
      voiceOff: peer.voiceOff,
      voiceDeaf: peer.voiceDeaf,
      admin: peer.admin,
      hostMuted: peer.hostMuted,
      /* Stars ride members only — the field is absent (not null)
       * on guests, so an older client sees a byte-identical guest
       * record and a member record differs only by the addition. */
      ...(typeof peer.stars === "number" ? { stars: peer.stars } : {}),
      character: peer.character,
      action: peer.action?.id ?? null,
      x: peer.x,
      y: peer.y,
      z: peer.z,
      rotY: peer.rotY,
    };
  }

  private send(peer: WorldPeer, payload: unknown): void {
    if (peer.socket.readyState !== WS_OPEN) return;
    try {
      peer.socket.send(JSON.stringify(payload));
    } catch {
      /* the close handler reaps it */
    }
  }

  /** Why this room's door refuses an identity right now, or null
   *  when they may enter. A personal lock binds the named member
   *  whoever they are (it lifts at `until`, or when an admin lifts
   *  it early — there is no bypass, that is what a lock IS); a door
   *  lock binds everyone EXCEPT an admin account (standing World
   *  law: the admin holds ALL controls always, and a locked door
   *  that kept the King out of his own palace would be a coup,
   *  not a lock). Guests carry no account, so no personal lock can
   *  name them; the door lock still binds them. */
  admissionBlock(identity: WorldIdentity, now = Date.now()): WorldAdmissionBlock | null {
    const locks = this.deps.locks;
    if (!locks) return null;
    if (identity.userId) {
      const until = locks.personLockedUntil(this.roomId, identity.userId, now);
      if (until !== null) return { kind: "person", until };
    }
    const isAdmin = identity.userId !== null && identity.admin === true;
    if (!isAdmin && locks.isDoorLocked(this.roomId)) return { kind: "door" };
    return null;
  }

  /** The members standing in this room right now, as plain records
   *  — the presence truth the Cloud Operator resolves names against
   *  (Lane F). Frame-silent peers past the staleness window are NOT
   *  present (the same rule Lane B's presentPeers reads by, and the
   *  sweeper reaps by): a ghost cannot be kicked, muted, or locked,
   *  because there is nobody there to receive it. */
  presentMembers(now = Date.now()): WorldPresentMember[] {
    return [...this.peers.values()]
      .filter((p) => now - p.lastSeenAt <= WORLD_PEER_STALE_MS)
      .map((p) => ({
        peerId: p.peerId,
        userId: p.userId,
        displayName: p.displayName,
        profileSlug: p.profileSlug,
        guest: p.guest,
        admin: p.admin,
        hostMuted: p.hostMuted,
      }));
  }

  /** Admit a socket. Returns false (after an honest room_full frame +
   *  close) when the room is at its presence cap. A doorway transfer
   *  passes `carry`: the peer keeps its peerId, character and voice
   *  flags, and lands at the crossing point instead of the spawn. */
  attach(
    socket: WsClientSocket,
    identity: WorldIdentity,
    carry?: {
      peerId?: string;
      character?: WorldCharacterRef | null;
      voiceOff?: boolean;
      voiceDeaf?: boolean;
      /** The session's levelup-announce high-water mark, carried
       *  across a doorway (see WorldTransferState). */
      announcedStars?: number;
      at?: { x: number; z: number; rotY?: number };
    },
  ): boolean {
    /* The locks stand at the door before the cap does (Lane F): a
     * locked-out member's honest answer is "locked", never "full".
     * Doorway transfers pre-check through admissionBlock and never
     * reach this branch (the walker keeps their place); this gate
     * is the hall door's own enforcement, where a refusal closes
     * the socket with the lock's close code so the client shows
     * its honest locked card. */
    const block = this.admissionBlock(identity);
    if (block) {
      try {
        socket.send(
          JSON.stringify({
            type: "room.locked",
            kind: block.kind,
            roomId: this.roomId,
            name: this.roomName,
            ...(block.kind === "person"
              ? { until: new Date(block.until).toISOString() }
              : {}),
          }),
        );
      } catch {
        /* closing anyway */
      }
      try {
        socket.close(
          block.kind === "person" ? WORLD_LOCKED_OUT_CLOSE_CODE : WORLD_DOOR_LOCKED_CLOSE_CODE,
          block.kind === "person" ? "locked_out" : "door_locked",
        );
      } catch {
        /* already gone */
      }
      return false;
    }
    if (this.peers.size >= WORLD_PRESENCE_CAP) {
      try {
        socket.send(JSON.stringify({ type: "room_full", cap: WORLD_PRESENCE_CAP }));
      } catch {
        /* closing anyway */
      }
      try {
        socket.close(4429, "room_full");
      } catch {
        /* already gone */
      }
      return false;
    }

    this.counter++;
    const peerId = carry?.peerId ?? `w${this.counter.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    /* Stars: members only, and only a sane 1–6 the door resolved —
     * anything else (a guest, a malformed identity) carries none. */
    const stars =
      identity.userId !== null &&
      typeof identity.stars === "number" &&
      Number.isInteger(identity.stars) &&
      identity.stars >= 1 &&
      identity.stars <= 6
        ? identity.stars
        : undefined;
    /* Spawn in a loose arc at the room entrance so arrivals don't stack
     * inside each other. */
    const slot = this.counter % 10;
    const at = carry?.at ? this.clampToBounds(carry.at.x, carry.at.z) : null;
    /* Item 53: wherever the figure lands — the room's spawn arc
     *  or a doorway's clamped crossing point — it lands ON the
     *  ground there: the landing height is the destination's own
     *  ground height at the landing point, never a carried-over
     *  height from the room behind the door. */
    const startX = at ? at.x : this.spawnPoint.x + (slot - 4.5) * 1.1;
    const startZ = at ? at.z : this.spawnPoint.z;
    const peer: WorldPeer = {
      ...identity,
      peerId,
      socket,
      tint: tintForKey(identity.profileSlug ?? identity.userId ?? peerId),
      guest: identity.userId === null,
      voice: false,
      voiceOff: carry?.voiceOff === true,
      voiceDeaf: carry?.voiceDeaf === true,
      admin: identity.userId !== null && identity.admin === true,
      hostMuted: false,
      character: carry?.character ?? null,
      characterSeq: 0,
      action: null,
      lastActionAt: 0,
      stars,
      /* The dedupe seed: a doorway carry keeps the session's mark;
       * a fresh join seeds from the join stars themselves — the
       * level you walked in with is never "news" to announce. */
      announcedStars: carry?.announcedStars ?? stars ?? 0,
      lastMomentAt: 0,
      lastTipAt: 0,
      lastShoutoutAt: 0,
      tutorialVerbsFired: new Set(),
      lastQuestMomentKey: null,
      x: startX,
      y: this.groundHeightAt(startX, startZ),
      z: startZ,
      /* Heading convention (shared with the client): rotY 0 faces the
       * stage/screen at the front of the hall (-Z). */
      rotY: carry?.at?.rotY ?? 0,
      lastMoveAt: 0,
      /* Jump envelope: a (re)join starts grounded on its spawn
       * ground — doorway carries included, the arc never
       * survives a transfer. */
      airSince: 0,
      airGroundY: 0,
      airPeakY: 0,
      prevClaimY: this.groundHeightAt(startX, startZ),
      prevClaimAt: 0,
      lastSayAt: 0,
      lastSeenAt: Date.now(),
    };
    this.peers.set(socket, peer);
    this.byPeerId.set(peerId, peer);
    this.hub.join(this.roomId, socket);

    const snapshot = [...this.peers.values()]
      .filter((p) => p !== peer)
      .map((p) => this.dto(p));
    this.send(peer, {
      type: "welcome",
      peerId,
      room: { id: this.roomId, name: this.roomName },
      you: this.dto(peer),
      peers: snapshot,
      // Late joiners land on the right screen: the stage as it stands.
      // Only the stage room carries screen state; other rooms omit it
      // and the client keeps the hall's last known state.
      ...(this.stageEnabled ? { screen: this.screenBroadcast() } : {}),
      // Same rule for the jukebox: only the Music Hall carries it,
      // and a late joiner lands mid-song at the room's position.
      ...(this.jukeboxEnabled ? { jukebox: this.jukeboxBroadcast() } : {}),
      // A drop standing in the room greets a late joiner too — the
      // chest is part of the room's state, not a one-off frame.
      ...(this.activeDrop ? { drop: this.dropBroadcast() } : {}),
      // The King's moment, while its window stands in this room:
      // the joiner's copy answers `claimed` for THEM.
      ...(this.kingMoment
        ? { kingMoment: this.kingMomentBroadcast(identity.userId) }
        : {}),
    });
    // The joiner never hears its own join — `welcome` already told it
    // everything about itself; peer.join is strictly for the room.
    this.broadcastExcept(peer, { type: "peer.join", peer: this.dto(peer) });
    this.onChange?.();
    /* Tutorial (Phase 6): walking into the Treasury IS the quest
     * board step — the board stands in this room. Noted once per
     * session (the latch); the rail checks the step is current. */
    if (this.roomId === "world:treasury") this.noteTutorial(peer, "quest-board");
    return true;
  }

  /** The transferable state of the peer on this socket, or null when
   *  the socket isn't in this room. Read BEFORE detach; the palace
   *  registry hands it to the destination room's attach. */
  peekTransferState(socket: WsClientSocket): WorldTransferState | null {
    const peer = this.peers.get(socket);
    if (!peer) return null;
    return {
      identity: {
        userId: peer.userId,
        displayName: peer.displayName,
        avatarUrl: peer.avatarUrl,
        profileSlug: peer.profileSlug,
        admin: peer.admin,
        /* The CURRENT stars (a level-up may have restarred the
         * peer since the door) — the destination room's record
         * starts from the rank the palace last stated. */
        stars: peer.stars,
      },
      peerId: peer.peerId,
      character: peer.character,
      voiceOff: peer.voiceOff,
      voiceDeaf: peer.voiceDeaf,
      announcedStars: peer.announcedStars,
    };
  }

  /** Remove a socket's peer (disconnect / error / doorway transfer).
   *  Broadcasts the despawn; also a voice departure when they were in
   *  the mesh — walking through a doorway ends the voice session,
   *  because the mesh is this room's. */
  detach(socket: WsClientSocket): void {
    const peer = this.peers.get(socket);
    if (!peer) return;
    this.peers.delete(socket);
    this.byPeerId.delete(peer.peerId);
    this.hub.leave(this.roomId, socket);
    if (peer.voice) {
      this.hub.broadcast(this.roomId, { type: "voice.left", peerId: peer.peerId });
    }
    /* No orphaned stage: the holder leaving ends the show and the
     * screen falls back to the Reel for everyone still inside. */
    if (this.stageHolder?.peerId === peer.peerId) {
      this.stageHolder = null;
      this.screenContent = { kind: "reel" };
      this.stageSeq++;
      /* A scheduled host walking out mid-show ends the booked show
       * too (the scheduler closes the row). A booked VIDEO show
       * whose holder is the event pseudo-peer is untouched by the
       * host's comings and goings — the room keeps watching. */
      if (this.scheduledShow && this.scheduledShow.hostUserId === peer.userId) {
        const eventId = this.scheduledShow.eventId;
        this.scheduledShow = null;
        this.onScheduledShowEnded?.(eventId);
      }
      this.hub.broadcast(this.roomId, {
        type: "screen.state",
        screen: this.screenBroadcast(`${peer.displayName}'s show has ended.`),
      });
    }
    /* The jukebox is room programming: a song keeps playing for
     * whoever is still inside when its adder walks out (transport
     * falls to the host). But an EMPTY room resets it — nobody's
     * queue should drain into the void and greet the next visitor
     * half-finished. */
    if (this.jukeboxEnabled && this.peers.size === 0) {
      this.jukeboxCurrent = null;
      this.jukeboxQueue = [];
      /* A party whose room emptied is no longer running here — the
       * events scheduler sees the room not carrying it and re-drives
       * the start while its slot lasts. */
      this.listeningParty = null;
      this.lastNowPlayingEntryId = null;
    }
    this.hub.broadcast(this.roomId, { type: "peer.leave", peerId: peer.peerId });
    this.onChange?.();
  }

  /** Reap every peer that has gone frame-silent past
   *  WORLD_PEER_STALE_MS: its client is dead, frozen or discarded,
   *  whatever its socket still claims (see the constant for the
   *  router evidence). The detach is the truth-telling — the count
   *  and the directory drop the ghost the moment this runs — and
   *  the terminate buries the socket so its close handler meets
   *  an already-empty chair (detach is idempotent). Returns how
   *  many ghosts were reaped. */
  sweepStalePeers(now = Date.now()): number {
    const stale = [...this.peers.values()].filter((p) => now - p.lastSeenAt > WORLD_PEER_STALE_MS);
    for (const peer of stale) {
      this.detach(peer.socket);
      try {
        peer.socket.terminate();
      } catch {
        /* already gone — the detach was the point */
      }
    }
    return stale.length;
  }

  /** Evict this room's peer for an identity key when that identity
   *  is rejoining on a DIFFERENT socket: a rejoin replaces its own
   *  ghost instead of stacking beside it. The evicted peer gets
   *  the `replaced` frame and a WORLD_REPLACED close so a live
   *  client (the same person in a second tab) lands on its honest
   *  replaced card instead of reconnect-fighting its replacement;
   *  a corpse never reads the frame and is simply gone from the
   *  count. Returns how many peers were evicted. */
  evictIdentity(key: string, exceptSocket: WsClientSocket): number {
    const matches = [...this.peers.values()].filter(
      (p) => p.socket !== exceptSocket && worldIdentityKey(p) === key,
    );
    for (const peer of matches) {
      try {
        peer.socket.send(JSON.stringify({ type: "replaced" }));
      } catch {
        /* a corpse can't read — the detach below is the point */
      }
      this.detach(peer.socket);
      try {
        peer.socket.close(WORLD_REPLACED_CLOSE_CODE, "replaced");
      } catch {
        /* already gone */
      }
    }
    return matches.length;
  }

  /* ── The host rails, callable without a frame (Lane F) ──────────
   * The frame handlers above verify the caller's IN-ROOM admin
   * flag, then call these. The Cloud Operator's Tier-4 commands
   * call them directly: their authority is the executor's
   * fail-closed ADMIN_EMAILS gate on the admin's chat session
   * (design §3) — a different door, the same rails, so a mute or
   * a removal means exactly one thing wherever it came from. */

  /** Host-mute a peer's voice (or lift it). Server-side state: the
   *  member is out of the mesh now and voice.join refuses them
   *  until the mute lifts. Everyone is told (plates + their
   *  client). Returns false when the peer isn't here, or already
   *  stands in the requested state — nothing changed either way. */
  setPeerHostMuted(peerId: string, muted: boolean): boolean {
    const target = this.byPeerId.get(peerId);
    if (!target) return false;
    if (target.hostMuted === muted) return false;
    target.hostMuted = muted;
    if (muted && target.voice) {
      target.voice = false;
      this.hub.broadcast(this.roomId, { type: "voice.left", peerId: target.peerId });
    }
    this.hub.broadcast(this.roomId, { type: "peer.hostmute", peerId: target.peerId, muted });
    return true;
  }

  /** Remove a peer from the room: the honest card first
   *  (`removed`), then the despawn, then the close — the same
   *  pattern as room_full, with its own close code. `reason`
   *  rides the card: "host" for a removal, "locked" when a
   *  personal lock lands on someone standing inside (the lock
   *  itself is the store's row; this is just its first moment).
   *  Returns false when the peer isn't here. */
  removePeer(peerId: string, reason: "host" | "locked" = "host"): boolean {
    const target = this.byPeerId.get(peerId);
    if (!target) return false;
    this.send(target, { type: "removed", reason });
    const socket = target.socket;
    this.detach(socket);
    try {
      socket.close(WORLD_REMOVED_CLOSE_CODE, reason === "locked" ? "locked_out" : "removed_by_host");
    } catch {
      /* already gone */
    }
    return true;
  }

  /* ── The stage + screen ─────────────────────────────────────────── */

  /** The screen state as every client renders it, right now. */
  screenBroadcast(notice: string | null = null, now = Date.now()): WorldScreenBroadcast {
    const holder = this.stageHolder
      ? { peerId: this.stageHolder.peerId, name: this.stageHolder.name, slug: this.stageHolder.slug }
      : null;
    const content = this.screenContent;
    /* The booked event rides only while its show holds the stage. */
    const event = this.scheduledShow
      ? {
          id: this.scheduledShow.eventId,
          title: this.scheduledShow.title,
          hostName: this.scheduledShow.hostName,
        }
      : null;
    const withEvent = event ? { event } : {};
    if (!holder || content.kind === "reel") {
      return { mode: "reel", holder, title: null, streamId: null, video: null, playback: null, notice, ...withEvent };
    }
    if (content.kind === "live") {
      return {
        mode: "live",
        holder,
        title: content.title,
        streamId: content.streamId,
        video: null,
        playback: null,
        notice,
        ...withEvent,
      };
    }
    return {
      mode: "video",
      holder,
      title: content.video.title,
      streamId: null,
      video: content.video,
      playback: { playing: content.playback.playing, positionSec: screenPositionAt(content, now) },
      notice,
      ...withEvent,
    };
  }

  /** The stream the screen should prefer, when the stage is live. */
  stageStreamId(): string | null {
    return this.stageHolder && this.screenContent.kind === "live" ? this.screenContent.streamId : null;
  }

  /** The stage's video content, when a watch party is on the screen. */
  stageVideo(): { video: WorldScreenVideoRef; positionSec: number; playing: boolean } | null {
    if (!this.stageHolder || this.screenContent.kind !== "video") return null;
    return {
      video: this.screenContent.video,
      positionSec: screenPositionAt(this.screenContent, Date.now()),
      playing: this.screenContent.playback.playing,
    };
  }

  /* ── World Events drivers (the scheduler's hands) ─────────────────
   * The events scheduler (lib/world-events) drives booked moments
   * through these methods; the room stays the only authority over
   * its stage, jukebox and floor. Every method is idempotent from
   * the scheduler's side: starting what's already running is a
   * refusal, ending what isn't running is a no-op. */

  /** The peer standing in this room for an account, if any. */
  private peerForUserId(userId: string): WorldPeer | null {
    for (const p of this.peers.values()) if (p.userId === userId) return p;
    return null;
  }

  /** Is this peer the booked host of the scheduled show on stage? */
  private isScheduledHost(peer: WorldPeer): boolean {
    return this.scheduledShow !== null && peer.userId === this.scheduledShow.hostUserId;
  }

  /** The booked stage show currently holding the stage, if any. */
  scheduledShowEventId(): string | null {
    return this.scheduledShow?.eventId ?? null;
  }

  /**
   * Start a booked stage show (item 3.1): the screen takes the
   * booked content under the host's name. Refuses (false) when a
   * DIFFERENT show — walk-in or booked — holds the stage: a booking
   * never hijacks a live hand; the scheduler retries until the slot
   * ends. The holder is the host's own peer when they're standing
   * in the hall, else an event pseudo-peer the host's account still
   * controls (their stage controls match by account).
   */
  beginScheduledShow(input: {
    eventId: string;
    hostUserId: string;
    hostName: string;
    hostSlug: string | null;
    title: string;
    content: WorldScreenContent;
  }): boolean {
    if (!this.stageEnabled) return false;
    if (this.scheduledShow?.eventId === input.eventId) return true;
    if (this.stageHolder) return false;
    const hostPeer = this.peerForUserId(input.hostUserId);
    this.stageHolder = {
      peerId: hostPeer?.peerId ?? `event:${input.eventId}`,
      userId: input.hostUserId,
      name: input.hostName,
      slug: input.hostSlug,
    };
    this.scheduledShow = {
      eventId: input.eventId,
      hostUserId: input.hostUserId,
      title: input.title,
      hostName: input.hostName,
    };
    this.screenContent = input.content;
    this.stageSeq++;
    this.broadcastScreen(`LIVE: ${input.title} by ${input.hostName}`);
    /* A booked show starting is a palace appointment kept — the
     * whole palace hears it through the announce channel (3.8). */
    this.onAnnounce?.({
      kind: "show",
      text: `LIVE in ${this.roomName}: ${input.title} by ${input.hostName}`,
      roomId: this.roomId,
      roomName: this.roomName,
      name: input.hostName,
    });
    this.onChange?.();
    return true;
  }

  /** End a booked stage show (its slot ran out, or it was
   *  cancelled): the stage releases and the screen returns to the
   *  King's Reel — an overrun show ends here too, whoever is mid-
   *  performance. No-op when this event isn't the one on stage. */
  endScheduledShow(eventId: string, notice: string | null = null): boolean {
    if (!this.scheduledShow || this.scheduledShow.eventId !== eventId) return false;
    this.scheduledShow = null;
    this.stageHolder = null;
    this.screenContent = { kind: "reel" };
    this.stageSeq++;
    this.broadcastScreen(notice);
    this.onChange?.();
    return true;
  }

  /** The booked listening party the jukebox is running, if any. */
  listeningPartyEventId(): string | null {
    return this.listeningParty?.eventId ?? null;
  }

  /**
   * Start a booked listening party (item 3.2): the jukebox takes the
   * party's queue, in order, under the host's name — replacing
   * whatever open queueing had lined up (the party IS the room's
   * programming for its slot). The room hears it in sync off the
   * same anchor as any jukebox song.
   */
  beginListeningParty(input: {
    eventId: string;
    hostUserId: string;
    hostName: string;
    title: string;
    tracks: WorldJukeboxTrackRef[];
    now: number;
  }): boolean {
    if (!this.jukeboxEnabled) return false;
    if (this.listeningParty?.eventId === input.eventId) return true;
    if (input.tracks.length === 0) return false;
    const hostPeer = this.peerForUserId(input.hostUserId);
    const entries: WorldJukeboxEntry[] = input.tracks.map((track) => ({
      entryId: `j${++this.jukeboxEntryCounter}`,
      track,
      addedByPeerId: hostPeer?.peerId ?? `event:${input.eventId}`,
      addedByName: input.hostName,
      addedByUserId: input.hostUserId,
    }));
    this.listeningParty = {
      eventId: input.eventId,
      hostUserId: input.hostUserId,
      title: input.title,
      hostName: input.hostName,
    };
    const [first, ...rest] = entries;
    this.jukeboxCurrent = {
      entry: first!,
      playback: { playing: true, anchorPosSec: 0, anchorAtMs: input.now },
    };
    this.jukeboxQueue = rest;
    this.broadcastJukebox(input.now);
    return true;
  }

  /** End a booked listening party: the jukebox returns to open
   *  queueing — honestly idle until the room queues something. */
  endListeningParty(eventId: string): boolean {
    if (!this.listeningParty || this.listeningParty.eventId !== eventId) return false;
    this.listeningParty = null;
    this.jukeboxCurrent = null;
    this.jukeboxQueue = [];
    this.broadcastJukebox(Date.now());
    return true;
  }

  /** The drop spectacle standing in this room, if any. */
  activeDropEventId(): string | null {
    return this.activeDrop?.eventId ?? null;
  }

  /** The room's standing drop as clients render it. */
  dropBroadcast(): WorldDropBroadcast | null {
    if (!this.activeDrop) return null;
    return {
      eventId: this.activeDrop.eventId,
      title: this.activeDrop.title,
      roomId: this.roomId,
      roomName: this.roomName,
      amountVb: this.activeDrop.amountVb,
      claimCap: this.activeDrop.claimCap,
      claimsLeft: this.activeDrop.claimsLeft,
    };
  }

  /**
   * Land a booked drop in this room (item 3.4): the chest appears
   * and the room gets its herald moment. `drop.landed` is ROOM-
   * scoped on purpose — this lane builds no palace-wide announce
   * channel (that's Ring 3 §5(b)) — but its payload is announcement-
   * shaped ({kind, title, roomId, roomName, drop}) so that channel
   * can adopt it verbatim later.
   */
  landDrop(input: { eventId: string; title: string; amountVb: number; claimCap: number }): boolean {
    if (this.activeDrop?.eventId === input.eventId) return true;
    if (this.activeDrop) return false; // one chest at a time in a room
    this.activeDrop = {
      eventId: input.eventId,
      title: input.title,
      amountVb: input.amountVb,
      claimCap: input.claimCap,
      claimsLeft: input.claimCap,
      claimedUserIds: new Set(),
    };
    this.hub.broadcast(this.roomId, {
      type: "drop.landed",
      kind: "drop",
      title: input.title,
      roomId: this.roomId,
      roomName: this.roomName,
      drop: this.dropBroadcast(),
    });
    /* The herald leaves the room (Ring 3 §5(b)): a drop landing is
     * a palace-wide scramble, announced through the registry's
     * channel in the same announcement shape. The room's own
     * drop.landed above remains the claim surface — only the room
     * the chest fell in can claim it. */
    this.onAnnounce?.({
      kind: "drop",
      text: `${input.title} just landed in ${this.roomName} — ${input.amountVb} VB a claim, first come.`,
      roomId: this.roomId,
      roomName: this.roomName,
      amountVb: input.amountVb,
    });
    return true;
  }

  /** Sweep a landed drop (slot over or cancelled). Late claims after
   *  this find no chest — drop.denied "no-drop". */
  endDrop(eventId: string): boolean {
    if (!this.activeDrop || this.activeDrop.eventId !== eventId) return false;
    this.activeDrop = null;
    this.hub.broadcast(this.roomId, { type: "drop.state", drop: null });
    return true;
  }

  /* ── The King's daily moment (the scheduler's hands) ────────────
   * The King holds court in the HALL only: the moment is the
   * throne's, and beginKingMoment refuses on any other room rather
   * than letting a second court stand somewhere else. */

  /** The palace day whose moment stands in this room, if any. */
  activeKingMomentDate(): string | null {
    return this.kingMoment?.date ?? null;
  }

  /** The moment as one peer's client renders it (`claimed` answers
   *  for that peer — a guest's copy always reads unclaimed, since
   *  guests never claim). */
  kingMomentBroadcast(forUserId?: string | null): WorldKingMomentBroadcast | null {
    if (!this.kingMoment) return null;
    return {
      date: this.kingMoment.date,
      claimDeadlineMs: this.kingMoment.claimDeadlineMs,
      claimed: forUserId != null && this.kingMoment.claimedUserIds.has(forUserId),
    };
  }

  private broadcastKingState(): void {
    /* The broadcast copy is the anonymous shape (claimed:false) —
     * the per-peer flag rides welcomes and the claimer's own
     * answer; nobody else's claim state is the room's business
     * beyond the witnessed king.claimed line. */
    this.hub.broadcast(this.roomId, {
      type: "king.state",
      kingMoment: this.kingMomentBroadcast(null),
    });
  }

  /**
   * Open the King's moment in this room (the scheduler fired it —
   * or is repairing a window a restart lost). Idempotent for the
   * same day; a stale earlier day still standing is replaced (the
   * scheduler closes days in order, but a replaced copy can never
   * take a claim: claims re-verify the date's row in the claimer).
   */
  beginKingMoment(input: { date: string; claimDeadlineMs: number }): boolean {
    if (!this.stageEnabled) return false;
    if (this.kingMoment?.date === input.date) return true;
    this.kingMoment = {
      date: input.date,
      claimDeadlineMs: input.claimDeadlineMs,
      claimedUserIds: new Set(),
    };
    this.broadcastKingState();
    return true;
  }

  /** Close the moment (its window ran out). Late claims after this
   *  find no court — king.denied "no-moment". */
  endKingMoment(date: string): boolean {
    if (!this.kingMoment || this.kingMoment.date !== date) return false;
    this.kingMoment = null;
    this.broadcastKingState();
    return true;
  }

  /* ── Tutorial verbs (Phase 6): the room witnesses, the rail
   * decides. Latched per peer per session so a member standing in
   * the throne zone doesn't note the verb on every move frame. */
  private noteTutorial(peer: WorldPeer, verb: WorldTutorialVerb): void {
    const note = this.deps.noteTutorialAction;
    if (!note || !peer.userId || peer.guest) return;
    if (peer.tutorialVerbsFired.has(verb)) return;
    peer.tutorialVerbsFired.add(verb);
    try {
      note(peer.userId, verb);
    } catch {
      /* A tutorial note can never break the room. */
    }
  }

  /* ── The jukebox (Music Hall) ───────────────────────────────────── */

  /** A jukebox add forwarded from another room of the palace
   *  (item 47 — the Song Desk's chip in the Create Wing). Runs the
   *  exact authority a Music Hall peer's own add runs; the only
   *  difference is the entry carries the adder's account id, so
   *  their transport hand (play/pause, skip, remove) holds when
   *  they walk into the Music Hall — possibly under a fresh peerId
   *  after a reconnect — just as a listening-party host's does. */
  acceptForwardedJukeboxAdd(add: ForwardedJukeboxAdd, now: number): void {
    this.enqueueJukeboxAdd(add, now, true);
  }

  /** The one jukebox-add authority, wherever the ask was made:
   *  members only (guests listen), a booked listening party owns
   *  its queue, the injected resolver re-verifies a real published
   *  track before anything reaches the room's speakers, and the
   *  cap is judged at landing time. A refusal changes nothing and
   *  answers through the requester's own way back. */
  private enqueueJukeboxAdd(add: ForwardedJukeboxAdd, now: number, forwarded: boolean): void {
    if (!this.jukeboxEnabled) return;
    if (add.guest || !add.userId) {
      add.deny("guests");
      return;
    }
    /* A listening party owns the queue for its slot: open adds
     * wait for the party to end. The party's host (and the house
     * host) may still extend their own party's queue. */
    if (this.listeningParty && !add.admin && add.userId !== this.listeningParty.hostUserId) {
      add.deny("listening-party");
      return;
    }
    if (!add.trackId || add.trackId.length > 96) return;
    const resolveTrack = this.deps.resolveJukeboxTrack;
    if (!resolveTrack) return;
    const userId = add.userId;
    void resolveTrack(userId, add.trackId)
      .then((ref) => {
        if (!add.present()) return; // left the palace already
        if (!ref) {
          add.deny("unplayable");
          return;
        }
        /* Capacity is judged at landing time, not send time —
         * two adds in flight can't both slip past the cap. */
        this.advanceJukebox(now);
        const total = this.jukeboxQueue.length + (this.jukeboxCurrent ? 1 : 0);
        if (total >= JUKEBOX_QUEUE_CAP) {
          add.deny("queue-full");
          return;
        }
        const entry: WorldJukeboxEntry = {
          entryId: `j${++this.jukeboxEntryCounter}`,
          track: ref,
          addedByPeerId: add.peerId,
          addedByName: add.displayName,
          ...(forwarded ? { addedByUserId: userId } : {}),
        };
        if (!this.jukeboxCurrent) {
          /* An idle jukebox starts the song now — adding IS
           * asking to hear it. */
          this.jukeboxCurrent = {
            entry,
            playback: { playing: true, anchorPosSec: 0, anchorAtMs: now },
          };
        } else {
          this.jukeboxQueue.push(entry);
        }
        this.broadcastJukebox(now);
      })
      .catch(() => undefined);
  }


  /** Where the current song is right now, from its anchor. */
  private jukeboxPositionAt(now: number): number {
    const cur = this.jukeboxCurrent;
    if (!cur) return 0;
    if (!cur.playback.playing) return cur.playback.anchorPosSec;
    return Math.max(0, cur.playback.anchorPosSec + (now - cur.playback.anchorAtMs) / 1000);
  }

  /** The jukebox state as every client renders it, right now. A
   *  read folds in any lazy advance first, so the state is never
   *  stale by a finished song. */
  jukeboxBroadcast(now = Date.now()): WorldJukeboxBroadcast {
    this.advanceJukebox(now);
    const cur = this.jukeboxCurrent;
    return {
      current: cur
        ? {
            entry: cur.entry,
            playback: { playing: cur.playback.playing, positionSec: this.jukeboxPositionAt(now) },
          }
        : null,
      queue: [...this.jukeboxQueue],
      ...(this.listeningParty
        ? {
            party: {
              eventId: this.listeningParty.eventId,
              title: this.listeningParty.title,
              hostName: this.listeningParty.hostName,
            },
          }
        : {}),
    };
  }

  private broadcastJukebox(now: number): void {
    const jukebox = this.jukeboxBroadcast(now);
    this.hub.broadcast(this.roomId, { type: "jukebox.state", jukebox });
    /* §5(a) first-play moment: a NEW song just started — the room is
     * told whose it is (title + creator, both server-resolved when
     * the track was verified). Fires once per entry start: adds,
     * skips, lazy advances folded into a change broadcast, and party
     * starts all pass through here; plain state re-reads (welcome)
     * never re-announce a song already playing. */
    const currentEntryId = jukebox.current?.entry.entryId ?? null;
    if (currentEntryId !== this.lastNowPlayingEntryId) {
      this.lastNowPlayingEntryId = currentEntryId;
      if (jukebox.current) {
        const { entry } = jukebox.current;
        this.hub.broadcast(this.roomId, {
          type: "jukebox.nowplaying",
          moment: {
            entryId: entry.entryId,
            trackId: entry.track.id,
            title: entry.track.title,
            creatorName: entry.track.creatorName,
            addedByName: entry.addedByName,
          },
        });
      }
    }
  }

  /** Lazy advance — no timers. A PLAYING song whose position has run
   *  past its (known) duration hands over to the queue's head,
   *  carrying the overshoot into the next song's anchor so a chain
   *  of short songs stays in step. A paused song never advances;
   *  a song with no known duration never auto-advances. */
  private advanceJukebox(now: number): void {
    let guard = 0;
    while (this.jukeboxCurrent && guard++ < JUKEBOX_QUEUE_CAP + 2) {
      const cur = this.jukeboxCurrent;
      const dur = cur.entry.track.durationSec;
      if (!cur.playback.playing || !(dur > 0)) return;
      const pos = this.jukeboxPositionAt(now);
      if (pos < dur) return;
      const leftover = pos - dur;
      const next = this.jukeboxQueue.shift() ?? null;
      this.jukeboxCurrent = next
        ? {
            entry: next,
            playback: { playing: true, anchorPosSec: Math.min(leftover, Math.max(0, next.track.durationSec - 0.05)), anchorAtMs: now },
          }
        : null;
    }
  }

  /** Who may work the transport for the song on now: the member who
   *  added it — or the host, always. A listening-party entry's adder
   *  is its booked host, matched by account as well as by peer (the
   *  host may have walked in after the party started). */
  private canDriveJukebox(peer: WorldPeer): boolean {
    const cur = this.jukeboxCurrent;
    if (!cur) return peer.admin;
    return (
      peer.admin ||
      cur.entry.addedByPeerId === peer.peerId ||
      (cur.entry.addedByUserId != null && peer.userId === cur.entry.addedByUserId)
    );
  }

  /** Start the queue's head (or go idle when it's empty). The
   *  playing state carries across a skip: a paused jukebox stays
   *  paused on the new song, at zero. */
  private startNextJukebox(now: number, playing: boolean): void {
    const next = this.jukeboxQueue.shift() ?? null;
    this.jukeboxCurrent = next
      ? { entry: next, playback: { playing, anchorPosSec: 0, anchorAtMs: now } }
      : null;
  }

  private broadcastScreen(notice: string | null = null): void {
    this.hub.broadcast(this.roomId, { type: "screen.state", screen: this.screenBroadcast(notice) });
  }

  /** Who may drive the screen: its holder — or the host, always.
   *  A booked show's host drives it by ACCOUNT too: their holder
   *  record may be the event pseudo-peer (they booked it and the
   *  video started before they walked in). */
  private canControlScreen(peer: WorldPeer): boolean {
    return (
      peer.admin ||
      (this.stageHolder !== null && this.stageHolder.peerId === peer.peerId) ||
      this.isScheduledHost(peer)
    );
  }

  private denyScreen(peer: WorldPeer): void {
    this.send(peer, {
      type: "screen.denied",
      holderName: this.stageHolder?.name ?? null,
    });
  }

  handleFrame(socket: WsClientSocket, raw: string, now = Date.now()): void {
    const peer = this.peers.get(socket);
    if (!peer || raw.length > MAX_FRAME_CHARS) return;
    /* Any arrived frame — parsed or not, keepalive ping included —
     * is proof of life at the only layer that crosses the hosting
     * router. The staleness sweep reads this stamp. */
    peer.lastSeenAt = now;
    if (now > this.frameNow) this.frameNow = now;
    let frame: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      frame = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    switch (frame["type"]) {
      case "ping": {
        /* Session keepalive: answered to the sender only — no
         * state, no broadcast, no rate bookkeeping. See the
         * protocol note at the top of this file for why this is an
         * application frame and not the gateway's protocol ping. */
        this.send(peer, { type: "pong" });
        return;
      }
      case "move": {
        if (now - peer.lastMoveAt < MOVE_MIN_INTERVAL_MS) return;
        peer.lastMoveAt = now;
        const prevX = peer.x;
        const prevZ = peer.z;
        peer.x = clamp(finiteOr(frame["x"], peer.x), this.bounds.minX, this.bounds.maxX);
        peer.z = clamp(finiteOr(frame["z"], peer.z), this.bounds.minZ, this.bounds.maxZ);
        /* Height (items 48/49 + stack300 jump envelope): the
         *  claimed y is validated against the ground under the
         *  clamped point — believed within a step's tolerance,
         *  believed above it only inside a bounded jump
         *  episode, clamped to the honest ground beyond both. A
         *  frame with no usable y keeps the last truthful height
         *  (a legacy client walks flat at its spawn height, never
         *  snapped mid-room). */
        peer.y = this.clampHeight(peer, finiteOr(frame["y"], peer.y), now);
        const rot = finiteOr(frame["rotY"], peer.rotY);
        peer.rotY = Math.atan2(Math.sin(rot), Math.cos(rot));
        /* Walking ends a held toggle action (dance, sit) — the pose
         * layer reads movement the same way; the server mirrors it so
         * a fresh snapshot never shows a walker still dancing. */
        if (
          peer.action &&
          WORLD_ACTIONS[peer.action.id] === "toggle" &&
          Math.abs(peer.x - prevX) + Math.abs(peer.z - prevZ) > 0.05
        ) {
          peer.action = null;
          this.broadcastExcept(peer, { type: "peer.action", peerId: peer.peerId, action: null });
        }
        this.broadcastExcept(peer, {
          type: "peer.move",
          peerId: peer.peerId,
          x: peer.x,
          y: peer.y,
          z: peer.z,
          rotY: peer.rotY,
        });
        /* Tutorial (Phase 6): the throne zone — the front of the
         * hall, before the stage — is where a member meets the
         * King. The hall's stage end is its −Z end (bounds minZ
         * −17, the stage plate hangs at the top of the room). */
        if (
          this.roomId === WORLD_ROOM_ID &&
          Math.abs(peer.x) <= 6 &&
          peer.z <= -6
        ) {
          this.noteTutorial(peer, "meet-king");
        }
        return;
      }
      case "action": {
        /* Guests are look/listen-only: no voice, no text, and no
         * emotes/avatar actions either (stack1400 ruling #40).
         * Guests stay out of emotes entirely. The client doesn't
         * offer them an action bar; this is the server-side
         * backstop, mirroring case "say" below. */
        if (peer.guest) return;
        /* Perform an avatar action. The id must be one of the
         * shared WORLD_ACTIONS; anything else is ignored, so a
         * modified client can't invent poses the room renders.
         * The rate limit keeps it sane. */
        if (now - peer.lastActionAt < ACTION_MIN_INTERVAL_MS) return;
        const raw = frame["action"];
        if (raw === null) {
          peer.lastActionAt = now;
          if (peer.action) {
            peer.action = null;
            this.broadcastExcept(peer, { type: "peer.action", peerId: peer.peerId, action: null });
          }
          return;
        }
        if (typeof raw !== "string" || !(raw in WORLD_ACTIONS)) return;
        const id = raw as WorldActionId;
        peer.lastActionAt = now;
        /* Re-performing the toggle you're holding turns it off —
         * the same press that started the dance ends it. */
        if (WORLD_ACTIONS[id] === "toggle" && peer.action?.id === id) {
          peer.action = null;
          this.broadcastExcept(peer, { type: "peer.action", peerId: peer.peerId, action: null });
          return;
        }
        peer.action = { id, at: now };
        this.broadcastExcept(peer, { type: "peer.action", peerId: peer.peerId, action: id });
        /* Tutorial (Phase 6): applause is clapping or cheering
         * while a show holds THIS room's stage — applause in an
         * empty room is just exercise. */
        if ((id === "clap" || id === "cheer") && this.stageHolder) {
          this.noteTutorial(peer, "applaud");
        }
        return;
      }
      case "say": {
        /* Guests are look-only: no voice, no text. The client doesn't
         * offer them a composer; this is the server-side backstop. */
        if (peer.guest) return;
        if (now - peer.lastSayAt < SAY_MIN_INTERVAL_MS) return;
        const body = typeof frame["body"] === "string" ? frame["body"].trim().slice(0, SAY_MAX_CHARS) : "";
        if (!body) return;
        peer.lastSayAt = now;
        this.hub.broadcast(this.roomId, { type: "peer.say", peerId: peer.peerId, body });
        return;
      }
      case "character": {
        /* Walk in as a Creative Vault character. Members only (guests
         * have no vault). The client sends ONLY an id; the injected
         * resolver verifies ownership against the vault and returns
         * the name + portrait to broadcast — a refused pick (not
         * theirs, no portrait, vault row gone) changes nothing, so a
         * stale pick never strips a figure already standing. The two
         * house guard ids are the one exception: house property,
         * resolved by the room itself below. */
        if (peer.guest || !peer.userId) return;
        const raw = frame["characterId"];
        if (raw === null) {
          peer.characterSeq++;
          if (peer.character) {
            peer.character = null;
            this.hub.broadcast(this.roomId, {
              type: "peer.character",
              peerId: peer.peerId,
              character: null,
            });
          }
          return;
        }
        if (typeof raw !== "string" || !raw || raw.length > 64) return;
        if (peer.character?.id === raw) return;
        /* A house guard pick resolves right here — house property,
         * no vault, no resolver. It still rides the seq guard so a
         * slower vault resolution in flight can't land after it. */
        const houseRef = HOUSE_CHARACTER_REFS[raw];
        if (houseRef) {
          peer.characterSeq++;
          peer.character = houseRef;
          this.hub.broadcast(this.roomId, {
            type: "peer.character",
            peerId: peer.peerId,
            character: houseRef,
          });
          return;
        }
        const resolve = this.deps.resolveCharacter;
        if (!resolve) return;
        const seq = ++peer.characterSeq;
        void resolve(peer.userId, raw)
          .then((ref) => {
            if (!ref) return; // refused — keep whatever stands
            if (this.byPeerId.get(peer.peerId) !== peer) return; // left already
            if (peer.characterSeq !== seq) return; // a newer pick won
            peer.character = ref;
            this.hub.broadcast(this.roomId, {
              type: "peer.character",
              peerId: peer.peerId,
              character: ref,
            });
          })
          .catch(() => undefined);
        return;
      }
      case "voice.join": {
        if (peer.guest) {
          this.send(peer, { type: "voice.denied", reason: "guests" });
          return;
        }
        if (peer.hostMuted) {
          /* The host's mute is server-side: no client setting can
           * talk its way back into the mesh. */
          this.send(peer, { type: "voice.denied", reason: "host" });
          return;
        }
        if (peer.voice) {
          this.send(peer, { type: "voice.state", voicePeerIds: this.voicePeerIds(peer) });
          return;
        }
        if (this.voiceSize() >= WORLD_VOICE_CAP) {
          this.send(peer, { type: "voice.full", cap: WORLD_VOICE_CAP });
          return;
        }
        peer.voice = true;
        this.hub.broadcast(this.roomId, { type: "voice.joined", peerId: peer.peerId });
        this.send(peer, { type: "voice.state", voicePeerIds: this.voicePeerIds(peer) });
        return;
      }
      case "voice.leave": {
        if (!peer.voice) return;
        peer.voice = false;
        this.hub.broadcast(this.roomId, { type: "voice.left", peerId: peer.peerId });
        return;
      }
      case "voice.off": {
        /* The proximity-voice switch. Members only — guests have no
         * voice to switch. OFF is total: out of the mesh first (the
         * room hears voice.left), then the flag lands so every name
         * plate can mark them voice-off. ON just clears the flag —
         * joining voice stays the separate, explicit act it is today,
         * so flipping the switch never starts a mic by itself. */
        if (peer.guest) return;
        const off = frame["off"] === true;
        if (off === peer.voiceOff && !peer.voice) return;
        if (off && peer.voice) {
          peer.voice = false;
          this.hub.broadcast(this.roomId, { type: "voice.left", peerId: peer.peerId });
        }
        if (off && peer.voiceDeaf) {
          /* Voice-off outranks deafen: the deafened mark clears on
           * the way out, so the plate tells the one story that
           * matters — this peer is out of voice entirely. */
          peer.voiceDeaf = false;
          this.hub.broadcast(this.roomId, { type: "peer.voicedeaf", peerId: peer.peerId, deaf: false });
        }
        peer.voiceOff = off;
        this.hub.broadcast(this.roomId, { type: "peer.voiceoff", peerId: peer.peerId, off });
        return;
      }
      case "voice.deaf": {
        /* Deafen (the voice modes). Members only — guests have no
         * voice to deafen. Unlike the switch, deafen does NOT leave
         * the mesh: the peer stays in voice (their client zeroes its
         * receive gains and mutes its mic track); the server's whole
         * job is the flag, so every name plate can say "deafened".
         * No voice.left, no voice.state change — membership is
         * untouched, and lifting it is just the flag flipping back. */
        if (peer.guest) return;
        const deaf = frame["deaf"] === true;
        if (deaf === peer.voiceDeaf) return;
        peer.voiceDeaf = deaf;
        this.hub.broadcast(this.roomId, { type: "peer.voicedeaf", peerId: peer.peerId, deaf });
        return;
      }
      case "stage.live": {
        /* Take the stage with my live stream. The id is all the
         * client sends — the injected resolver verifies the stream
         * is mine and truly live before anything reaches a screen. */
        if (!this.stageEnabled) return;
        if (peer.guest || !peer.userId) return;
        const streamId = typeof frame["streamId"] === "string" ? frame["streamId"] : "";
        if (!streamId || streamId.length > 64) return;
        const resolveStream = this.deps.resolveStageStream;
        if (!resolveStream) return;
        const userId = peer.userId;
        this.claimStage(peer, () =>
          resolveStream(userId, streamId).then((ref) =>
            ref
              ? {
                  content: { kind: "live", streamId: ref.streamId, title: ref.title } as WorldScreenContent,
                  name: ref.performerName,
                  slug: ref.performerSlug,
                }
              : null,
          ),
        );
        return;
      }
      case "stage.video": {
        /* Take the stage with a catalog video — a watch party. Same
         * id-only rule: the resolver verifies the pick is a real,
         * playable platform video (mine, or public). */
        if (!this.stageEnabled) return;
        if (peer.guest || !peer.userId) return;
        const videoId = typeof frame["videoId"] === "string" ? frame["videoId"] : "";
        if (!videoId || videoId.length > 96) return;
        const resolveVideo = this.deps.resolveScreenVideo;
        if (!resolveVideo) return;
        const userId = peer.userId;
        this.claimStage(peer, () =>
          resolveVideo(userId, videoId).then((ref) =>
            ref
              ? {
                  content: {
                    kind: "video",
                    video: ref,
                    playback: { playing: true, anchorPosSec: 0, anchorAtMs: now },
                  } as WorldScreenContent,
                  name: peer.displayName,
                  slug: peer.profileSlug,
                }
              : null,
          ),
        );
        return;
      }
      case "jukebox.add": {
        /* Put a song on the palace jukebox. Members only — guests
         * listen. The id is all the client sends; the injected
         * resolver re-verifies a real published track before
         * anything reaches the room's speakers, exactly like a
         * stage.video pick. A refused pick changes nothing and says
         * so (jukebox.denied) instead of failing silently.
         *
         * The jukebox itself stands in the Music Hall; an add sent
         * from any other room (the Song Desk's chip in the Create
         * Wing, item 47) is FORWARDED there through the palace
         * hook — the Music Hall's authority runs it unchanged and
         * any denial travels back to the room the asker stands in.
         * A room with no palace hook keeps the old closed door. */
        const add: ForwardedJukeboxAdd = {
          userId: peer.userId,
          guest: peer.guest,
          admin: peer.admin,
          peerId: peer.peerId,
          displayName: peer.displayName,
          trackId: typeof frame["trackId"] === "string" ? frame["trackId"] : "",
          deny: (reason) => this.send(peer, { type: "jukebox.denied", reason }),
          present: () => peer.socket.readyState === WS_OPEN,
        };
        if (this.jukeboxEnabled) {
          this.enqueueJukeboxAdd(add, now, false);
        } else {
          this.onJukeboxForward?.(add, now);
        }
        return;
      }
      case "jukebox.playpause": {
        /* Shared play/pause, stamped by the server anchor: whoever
         * added the song on now (or the host) works the transport —
         * one hand on it, like the screen. */
        if (!this.jukeboxEnabled) return;
        this.advanceJukebox(now);
        const cur = this.jukeboxCurrent;
        if (!cur) return;
        if (!this.canDriveJukebox(peer)) {
          this.send(peer, { type: "jukebox.denied", reason: "not-yours" });
          return;
        }
        const playing = frame["playing"] === true;
        if (playing === cur.playback.playing) return;
        cur.playback = {
          playing,
          anchorPosSec: this.jukeboxPositionAt(now),
          anchorAtMs: now,
        };
        this.broadcastJukebox(now);
        return;
      }
      case "jukebox.skip": {
        /* End the song on now; the queue's head takes over in the
         * same playing state (a paused jukebox stays paused). */
        if (!this.jukeboxEnabled) return;
        this.advanceJukebox(now);
        if (!this.jukeboxCurrent) return;
        if (!this.canDriveJukebox(peer)) {
          this.send(peer, { type: "jukebox.denied", reason: "not-yours" });
          return;
        }
        this.startNextJukebox(now, this.jukeboxCurrent.playback.playing);
        this.broadcastJukebox(now);
        return;
      }
      case "jukebox.remove": {
        /* Pull one of YOUR queued songs back off (the host can pull
         * anyone's). The song on now is not removable here — skip
         * is the honest verb for that. */
        if (!this.jukeboxEnabled) return;
        const entryId = typeof frame["entryId"] === "string" ? frame["entryId"] : "";
        const idx = this.jukeboxQueue.findIndex((e) => e.entryId === entryId);
        if (idx < 0) return;
        const entry = this.jukeboxQueue[idx]!;
        if (
          !peer.admin &&
          entry.addedByPeerId !== peer.peerId &&
          !(entry.addedByUserId != null && peer.userId === entry.addedByUserId)
        ) {
          this.send(peer, { type: "jukebox.denied", reason: "not-yours" });
          return;
        }
        this.jukeboxQueue.splice(idx, 1);
        this.broadcastJukebox(now);
        return;
      }
      case "drop.claim": {
        /* Claim the drop that landed in THIS room. Members only —
         * guests watch spectacles, they don't hold a hand (the
         * access law + THE-GAME §5 Q5). First-come: the reservation
         * (claimsLeft + claimedUserIds) moves synchronously, before
         * the async payout, so two fast claims can't both take the
         * last spot; a failed payout rolls the reservation back and
         * the chest keeps its claim. A landed claim is WITNESSED:
         * the room sees who took it and how much — name + amount
         * from server truth, never a client claim. */
        if (peer.guest || !peer.userId) {
          this.send(peer, { type: "drop.denied", reason: "guests" });
          return;
        }
        const drop = this.activeDrop;
        if (!drop) {
          this.send(peer, { type: "drop.denied", reason: "no-drop" });
          return;
        }
        if (drop.claimedUserIds.has(peer.userId)) {
          this.send(peer, { type: "drop.denied", reason: "already-claimed" });
          return;
        }
        if (drop.claimsLeft <= 0) {
          this.send(peer, { type: "drop.denied", reason: "claimed-out" });
          return;
        }
        const claimer = this.deps.claimWorldDrop;
        if (!claimer) {
          this.send(peer, { type: "drop.denied", reason: "error" });
          return;
        }
        drop.claimedUserIds.add(peer.userId);
        drop.claimsLeft--;
        const userId = peer.userId;
        const claimName = peer.displayName;
        void claimer(userId, drop.amountVb, drop.eventId)
          .then((result) => {
            if (this.activeDrop !== drop) return; // swept mid-payout — the grant stands, the room has moved on
            if (!result.ok) {
              drop.claimedUserIds.delete(userId);
              drop.claimsLeft++;
              const claimant = this.peerForUserId(userId);
              if (claimant) {
                this.send(claimant, { type: "drop.denied", reason: result.reason });
              }
              return;
            }
            this.hub.broadcast(this.roomId, {
              type: "drop.claimed",
              drop: this.dropBroadcast(),
              claim: { name: claimName, amountVb: drop.amountVb },
            });
          })
          .catch(() => {
            if (this.activeDrop !== drop) return;
            drop.claimedUserIds.delete(userId);
            drop.claimsLeft++;
            const claimant = this.peerForUserId(userId);
            if (claimant) this.send(claimant, { type: "drop.denied", reason: "error" });
          });
        return;
      }
      case "king.claim": {
        /* Claim the King's daily audience gift. Members only, and
         * only the members STANDING IN THE HALL while the window
         * stands — you had to be at court (guests watch the moment;
         * they hold no hand, THE-GAME §5 Q5). First the room's own
         * truths (moment standing? window open? already claimed?),
         * then the injected claimer re-verifies all of it against
         * the durable rows and enforces the quest-pool envelope.
         * The reservation (claimedUserIds) moves synchronously,
         * before the async payout — the drop pattern — and a failed
         * payout rolls it back so the member may retry inside the
         * window. A landed claim is WITNESSED: the room sees who
         * stood at court and what the gift was. */
        if (peer.guest || !peer.userId) {
          this.send(peer, { type: "king.denied", reason: "guests" });
          return;
        }
        const moment = this.kingMoment;
        if (!moment) {
          this.send(peer, { type: "king.denied", reason: "no-moment" });
          return;
        }
        if (now > moment.claimDeadlineMs) {
          /* The window closed between ticks — sweep it now rather
           * than make the claim wait for the scheduler. */
          this.endKingMoment(moment.date);
          this.send(peer, { type: "king.denied", reason: "closed" });
          return;
        }
        if (moment.claimedUserIds.has(peer.userId)) {
          this.send(peer, { type: "king.denied", reason: "already" });
          return;
        }
        const claimer = this.deps.claimKingMoment;
        if (!claimer) {
          this.send(peer, { type: "king.denied", reason: "error" });
          return;
        }
        moment.claimedUserIds.add(peer.userId);
        const userId = peer.userId;
        const claimName = peer.displayName;
        void claimer(userId, moment.date, now)
          .then((result) => {
            if (this.kingMoment !== moment) return; // swept mid-payout — the grant stands, the court has moved on
            if (!result.ok) {
              moment.claimedUserIds.delete(userId);
              const claimant = this.peerForUserId(userId);
              if (claimant) {
                this.send(claimant, { type: "king.denied", reason: result.reason });
              }
              return;
            }
            this.hub.broadcast(this.roomId, {
              type: "king.claimed",
              claim: { name: claimName, amountVb: result.amountVb },
            });
            const claimant = this.peerForUserId(userId);
            if (claimant) {
              this.send(claimant, {
                type: "king.state",
                kingMoment: this.kingMomentBroadcast(userId),
              });
            }
          })
          .catch(() => {
            if (this.kingMoment !== moment) return;
            moment.claimedUserIds.delete(userId);
            const claimant = this.peerForUserId(userId);
            if (claimant) this.send(claimant, { type: "king.denied", reason: "error" });
          });
        return;
      }
      case "stage.tip": {
        /* Tip the stage from your seat (Ring 3, item 3.3). Members
         * only, a stage actually held in THIS room, never your own
         * stage, the house bounds (lib/live-config — the same
         * 100–1,000,000 VB the live-stream tips run), one tip per
         * pace window. The transfer itself (debit → ledger →
         * performer credit, refunds on failure) is the injected
         * tipper's; the room just witnesses the landing. The
         * performer is captured at send time: if they step down
         * mid-transfer, the tip still lands for the performance
         * it applauded. */
        const denyTip = (reason: string) =>
          this.send(peer, { type: "stage.tip.denied", reason });
        if (!this.stageEnabled) return denyTip("no-stage");
        if (peer.guest || !peer.userId) return denyTip("guests");
        const holder = this.stageHolder;
        if (!holder) return denyTip("no-stage");
        if (holder.userId === peer.userId) return denyTip("self");
        const amountVb = frame["amountVb"];
        if (
          typeof amountVb !== "number" ||
          !Number.isInteger(amountVb) ||
          amountVb < LIVE_TIP_MINIMUM_VB ||
          amountVb > LIVE_TIP_MAXIMUM_VB
        ) {
          return denyTip("amount");
        }
        if (now - peer.lastTipAt < STAGE_TIP_MIN_INTERVAL_MS) return denyTip("too-fast");
        const tipper = this.deps.tipStagePerformer;
        if (!tipper) return denyTip("error");
        peer.lastTipAt = now;
        const fromUserId = peer.userId;
        const fromName = peer.displayName;
        void tipper({
          fromUserId,
          toUserId: holder.userId,
          amountVb,
          roomId: this.roomId,
          attemptKey: randomUUID(),
        })
          .then((result) => {
            if (!result.ok) {
              const tipperPeer = this.peerForUserId(fromUserId);
              if (tipperPeer) {
                this.send(tipperPeer, { type: "stage.tip.denied", reason: result.reason });
              }
              return;
            }
            this.hub.broadcast(this.roomId, {
              type: "stage.tipped",
              tip: { name: fromName, performerName: holder.name, amountVb },
            });
            /* Tutorial (Phase 6): a landed stage tip is applause
             * with weight — it satisfies the applaud step for the
             * tipper just as a clap does (THE-GAME §4.6 step 6). */
            const tipperPeer = this.peerForUserId(fromUserId);
            if (tipperPeer) this.noteTutorial(tipperPeer, "applaud");
          })
          .catch(() => {
            const tipperPeer = this.peerForUserId(fromUserId);
            if (tipperPeer) this.send(tipperPeer, { type: "stage.tip.denied", reason: "error" });
          });
        return;
      }
      case "stage.shoutout": {
        /* Buy a shoutout from the stage, from your seat (Ring 3,
         * item 3.3 remainder). Members only, a stage actually held
         * in THIS room, never your own stage, the message within
         * the room's say bound (it is witnessed text), one purchase
         * per pace window. The purchase itself (price from the
         * performer's shoutout rail settings → debit → ledger →
         * performer credit of the net after the rail's flat 5%,
         * refunds on failure) is the injected shoutouter's; the
         * room just witnesses the landing. The performer is
         * captured at send time, like a tip: if they step down
         * mid-purchase, the shoutout still lands for the
         * performance it applauded. */
        const denyShoutout = (reason: string) =>
          this.send(peer, { type: "stage.shoutout.denied", reason });
        if (!this.stageEnabled) return denyShoutout("no-stage");
        if (peer.guest || !peer.userId) return denyShoutout("guests");
        const holder = this.stageHolder;
        if (!holder) return denyShoutout("no-stage");
        if (holder.userId === peer.userId) return denyShoutout("self");
        const rawMessage = frame["message"];
        const message =
          typeof rawMessage === "string" ? rawMessage.trim().slice(0, SAY_MAX_CHARS) : "";
        if (!message || (typeof rawMessage === "string" && rawMessage.trim().length > SAY_MAX_CHARS)) {
          return denyShoutout("message");
        }
        if (now - peer.lastShoutoutAt < STAGE_SHOUTOUT_MIN_INTERVAL_MS) return denyShoutout("too-fast");
        const shoutouter = this.deps.shoutOutStagePerformer;
        if (!shoutouter) return denyShoutout("error");
        peer.lastShoutoutAt = now;
        const fromUserId = peer.userId;
        const fromName = peer.displayName;
        void shoutouter({
          fromUserId,
          toUserId: holder.userId,
          message,
          roomId: this.roomId,
          attemptKey: randomUUID(),
        })
          .then((result) => {
            if (!result.ok) {
              const buyerPeer = this.peerForUserId(fromUserId);
              if (buyerPeer) {
                this.send(buyerPeer, { type: "stage.shoutout.denied", reason: result.reason });
              }
              return;
            }
            this.hub.broadcast(this.roomId, {
              type: "stage.shouted",
              shout: {
                name: fromName,
                performerName: holder.name,
                message,
                amountVb: result.amountVb,
              },
            });
            /* Tutorial (Phase 6): a landed shoutout is applause
             * with weight, like a landed tip — it satisfies the
             * applaud step for the buyer (THE-GAME §4.6 step 6). */
            const buyerPeer = this.peerForUserId(fromUserId);
            if (buyerPeer) this.noteTutorial(buyerPeer, "applaud");
          })
          .catch(() => {
            const buyerPeer = this.peerForUserId(fromUserId);
            if (buyerPeer) this.send(buyerPeer, { type: "stage.shoutout.denied", reason: "error" });
          });
        return;
      }
      case "moment.celebrate": {
        /* Witness a win (THE-GAME §5(a)): the room hears that a
         * quest was completed or a level rose — from the SERVER's
         * records, never the intent, which carries no facts at all
         * beyond the kind of win claimed. Guests witness, never
         * star: their intents are dropped here, silently, exactly
         * like their say frames. One moment per peer per
         * MOMENT_MIN_INTERVAL_MS; the attempt spends the slot. */
        if (peer.guest || !peer.userId) return;
        if (now - peer.lastMomentAt < MOMENT_MIN_INTERVAL_MS) return;
        peer.lastMomentAt = now;
        const kind = frame["kind"];
        if (kind === "quest") {
          const findClaim = this.deps.findRecentQuestClaim;
          if (!findClaim) return;
          const userId = peer.userId;
          void findClaim(userId, now - MOMENT_QUEST_WINDOW_MS)
            .then((claim) => {
              if (!claim) return; // no recorded claim — nothing to witness
              if (this.byPeerId.get(peer.peerId) !== peer) return; // left already
              /* The room re-checks the window on its own clock: a
               * finder that returns a stale claim anyway (a second
               * source, a clock skew) never gets witnessed. */
              if (claim.claimedAtMs < now - MOMENT_QUEST_WINDOW_MS) return;
              const claimKey = `${claim.questKey}@${claim.claimedAtMs}`;
              if (peer.lastQuestMomentKey === claimKey) return; // this claim already had its moment
              peer.lastQuestMomentKey = claimKey;
              this.hub.broadcast(this.roomId, {
                type: "peer.moment",
                moment: {
                  kind: "quest",
                  peerId: peer.peerId,
                  name: peer.displayName,
                  questName: claim.questName,
                  rewardVb: claim.rewardVb,
                },
              });
            })
            .catch(() => undefined);
          return;
        }
        if (kind === "levelup") {
          const resolveStars = this.deps.resolveStars;
          if (!resolveStars) return;
          const userId = peer.userId;
          void resolveStars(userId)
            .then((stars) => {
              if (typeof stars !== "number") return; // no level on record — nothing to witness
              if (this.byPeerId.get(peer.peerId) !== peer) return; // left already
              /* Session dedupe: only an INCREASE over the highest
               * stars this session has announced is news. A replay,
               * a rejoin at the same level, or a stale read changes
               * nothing and says nothing. */
              if (stars <= peer.announcedStars) return;
              peer.announcedStars = stars;
              /* The restar lands on the peer record itself, so the
               * room's snapshots (and a doorway transfer after it)
               * carry the new rank; clients apply it live off this
               * same broadcast. */
              peer.stars = stars;
              this.hub.broadcast(this.roomId, {
                type: "peer.moment",
                moment: {
                  kind: "levelup",
                  peerId: peer.peerId,
                  name: peer.displayName,
                  stars,
                },
              });
              /* The ceremony leaves the room (Ring 3 §5(b)): a
               * level rising is palace news — the announce channel
               * carries the same server-read stars past the walls.
               * The session dedupe above is what keeps this a
               * ceremony and not a loop: one rise, one herald. */
              this.onAnnounce?.({
                kind: "levelup",
                text: `${peer.displayName} just rose to ${stars} stars`,
                roomId: this.roomId,
                roomName: this.roomName,
                name: peer.displayName,
                stars,
              });
            })
            .catch(() => undefined);
          return;
        }
        return;
      }
      case "screen.reel": {
        /* The holder parks the screen on the King's Reel (the stage
         * itself stays held); the host can always do it too. */
        if (!this.stageEnabled) {
          this.denyScreen(peer);
          return;
        }
        if (!this.canControlScreen(peer)) {
          this.denyScreen(peer);
          return;
        }
        if (this.screenContent.kind !== "reel") {
          this.screenContent = { kind: "reel" };
          this.broadcastScreen();
        }
        return;
      }
      case "screen.playpause": {
        /* Shared play/pause for a stage video: the holder (or host)
         * re-anchors the server stamp and everyone re-derives their
         * position from it — approximate sync, honestly labeled. */
        if (!this.stageEnabled) {
          this.denyScreen(peer);
          return;
        }
        if (!this.canControlScreen(peer)) {
          this.denyScreen(peer);
          return;
        }
        if (this.screenContent.kind !== "video") return;
        const playing = frame["playing"] === true;
        const pos = finiteOr(frame["positionSec"], screenPositionAt(this.screenContent, now));
        this.screenContent = {
          ...this.screenContent,
          playback: {
            playing,
            anchorPosSec: clamp(pos, 0, 86400),
            anchorAtMs: now,
          },
        };
        this.broadcastScreen();
        return;
      }
      case "stage.end": {
        /* Release: the show is over, the screen falls back to the
         * Reel, the stage is free for the next creator. */
        if (!this.stageEnabled) return;
        if (!this.stageHolder) return;
        if (!this.canControlScreen(peer)) {
          this.denyScreen(peer);
          return;
        }
        const wasMine = this.stageHolder.peerId === peer.peerId;
        this.stageHolder = null;
        this.screenContent = { kind: "reel" };
        this.stageSeq++;
        /* Ending a BOOKED show early closes the event too — the
         * scheduler hears it and marks the row done, so the slot
         * doesn't resurrect on the next tick. */
        if (this.scheduledShow) {
          const eventId = this.scheduledShow.eventId;
          this.scheduledShow = null;
          this.onScheduledShowEnded?.(eventId);
        }
        this.broadcastScreen(wasMine ? null : "The host ended the show.");
        this.onChange?.();
        return;
      }
      case "admin.mute": {
        /* Host-only room mute, on the shared rail below: the frame
         * path verifies the caller's in-room admin flag here; the
         * Cloud Operator's Tier-4 path verifies the admin session
         * in the executor instead. Authority differs, rail is one. */
        if (!peer.admin) {
          this.send(peer, { type: "admin.denied" });
          return;
        }
        const target = this.byPeerId.get(typeof frame["peerId"] === "string" ? frame["peerId"] : "");
        if (!target || target === peer) return;
        this.setPeerHostMuted(target.peerId, frame["muted"] === true);
        return;
      }
      case "admin.remove": {
        /* Host-only removal, on the shared rail below (same split
         * as admin.mute: authority checked here, the rail shared
         * with the operator's Tier-4 kick). */
        if (!peer.admin) {
          this.send(peer, { type: "admin.denied" });
          return;
        }
        const target = this.byPeerId.get(typeof frame["peerId"] === "string" ? frame["peerId"] : "");
        if (!target || target === peer) return;
        this.removePeer(target.peerId, "host");
        return;
      }
      case "voice.signal": {
        /* WebRTC signaling relay: only between two voice members —
         * signaling is meaningless (and unaddressable) outside the mesh. */
        if (!peer.voice) return;
        const to = typeof frame["to"] === "string" ? frame["to"] : "";
        const target = this.byPeerId.get(to);
        if (!target || !target.voice || target === peer) return;
        const data = frame["data"];
        if (!data || typeof data !== "object") return;
        this.send(target, { type: "voice.signal", from: peer.peerId, data });
        return;
      }
      default:
        return;
    }
  }

  /** Verify-then-set for stage claims. Authority is checked before
   *  the async verification runs and again when it lands — the stage
   *  must still be free, the claimant's, or host-takeable at that
   *  moment, and the claimant must still be in the room. A refused
   *  verification changes nothing: whatever is playing keeps
   *  playing. */
  private claimStage(
    peer: WorldPeer,
    resolve: () => Promise<{ content: WorldScreenContent; name: string; slug: string | null } | null>,
  ): void {
    /* A booked show's host claims over their own event pseudo-peer
     *  holder — that's the "live" stage_show opening for its host:
     *  their stream takes the screen their booking opened. */
    const mineOrScheduled =
      this.stageHolder?.peerId === peer.peerId || this.isScheduledHost(peer);
    if (this.stageHolder && !mineOrScheduled && !peer.admin) {
      this.denyScreen(peer);
      return;
    }
    const seq = ++this.stageSeq;
    void resolve()
      .then((resolved) => {
        if (!resolved) return;
        if (this.byPeerId.get(peer.peerId) !== peer) return;
        if (this.stageSeq !== seq) return;
        if (
          this.stageHolder &&
          this.stageHolder.peerId !== peer.peerId &&
          !this.isScheduledHost(peer) &&
          !peer.admin
        )
          return;
        const takeover =
          this.stageHolder !== null && this.stageHolder.peerId !== peer.peerId;
        /* A fresh hand on the stage (nobody held it, or a new
         * holder displaced the old) is a show STARTING. A holder
         * swapping their own content mid-show is not — the palace
         * is heralded for starts, not for setlist changes. */
        const showStarting =
          this.stageHolder === null || this.stageHolder.peerId !== peer.peerId;
        /* A host takeover displaces a booked show (the stage is the
         * host's, always): the event closes rather than lingering
         * as a label over someone else's show. The scheduled host
         * claiming over their own pseudo-peer is NOT a displacement
         * — it's their show going live. */
        if (this.scheduledShow && this.scheduledShow.hostUserId !== peer.userId) {
          const eventId = this.scheduledShow.eventId;
          this.scheduledShow = null;
          this.onScheduledShowEnded?.(eventId);
        }
        this.stageHolder = {
          peerId: peer.peerId,
          userId: peer.userId!,
          name: resolved.name,
          slug: resolved.slug,
        };
        this.screenContent = resolved.content;
        this.broadcastScreen(takeover ? "The host took the stage." : null);
        /* The starting show is heralded palace-wide (3.8) — unless
         * a BOOKED show is standing for this claim: its start was
         * already heralded by beginScheduledShow, and the host
         * going live over their own event pseudo-peer must not
         * herald the same show twice. */
        if (showStarting && !this.scheduledShow) {
          const title =
            resolved.content.kind === "live"
              ? resolved.content.title
              : resolved.content.kind === "video"
                ? resolved.content.video.title
                : resolved.name;
          this.onAnnounce?.({
            kind: "show",
            text: `LIVE in ${this.roomName}: ${title} by ${resolved.name}`,
            roomId: this.roomId,
            roomName: this.roomName,
            name: resolved.name,
          });
        }
        this.onChange?.();
      })
      .catch(() => undefined);
  }

  private voicePeerIds(except?: WorldPeer): string[] {
    const out: string[] = [];
    for (const p of this.peers.values()) {
      if (p.voice && p !== except) out.push(p.peerId);
    }
    return out;
  }

  private broadcastExcept(except: WorldPeer, payload: unknown): void {
    const data = JSON.stringify(payload);
    for (const p of this.peers.values()) {
      if (p === except) continue;
      if (p.socket.readyState !== WS_OPEN) continue;
      try {
        p.socket.send(data);
      } catch {
        /* reaped on close */
      }
    }
  }
}
