/**
 * CrownfallLobby — Crownfall Run ONLINE (owner directive, Nov 10
 * 2026: "Crownfall Run should be multiplayer online 30 rooms max").
 *
 * The Arcade's co-op front door: the open-room list (name, Kings
 * seated, current floor), Create Room, Join Room (button or code),
 * the waiting room, and — once the host starts — the game itself,
 * played through the CrownfallClient bridge (lib/crownfall-net.ts)
 * into the SAME CrownfallRunGame the solo mode uses.
 *
 * Party rules, stated on the tin because they differ from solo:
 * the floor is shared and so is the fighting; coins land in your
 * OWN purse; progression is PER PLAYER (owner, Nov 14 2026) — the
 * golden door opens for you when YOUR room is clear, you descend
 * on your own, and a room a teammate cleared stays cleared so the
 * player behind catches up; a fallen King spectates and rises at
 * the next floor at half health; pausing freezes your own King
 * (unhittable) while the run plays on for the others, and Exit
 * ends your run on the spot. Quick Match (one tap) lets the
 * server seat you with whoever is online; private room codes and
 * the open-room list work exactly as they always have. Scores
 * submit through the existing arcade score route with the room
 * code attached — the server validates them against its own run
 * receipt, not against anything this page claims.
 *
 * Members only (multiplayer is members' play — the World access
 * law). No Visual Bucs anywhere: no entry fee, no wager, no prize.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Crown, LogOut, Play, Plus, RefreshCw, Swords, Users, Zap } from "lucide-react";
import CrownfallRunGame from "./CrownfallRunGame";
import {
  CrownfallClient,
  CROWNFALL_QUICK_MATCH_CODE,
  crownfallOverlay,
  defaultCrownfallSocketUrl,
  isCrownfallRoomCode,
  normalizeCrownfallCode,
  type CrownfallRoomSummary,
  type CrownfallSocketLike,
} from "@/lib/crownfall-net";
import { useAuth } from "@/contexts/AuthContext";
import type { ArcadeRunResult } from "@/lib/arcade-games";

const MAX_ROOMS = 30;

type RoomListItem = CrownfallRoomSummary & { hostName: string };

export default function CrownfallLobby({ light }: { light: boolean }) {
  const { user, getAccessToken } = useAuth();
  const [rooms, setRooms] = useState<RoomListItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [roomName, setRoomName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [client, setClient] = useState<CrownfallClient | null>(null);
  const [, setUiTick] = useState(0);
  const [inRun, setInRun] = useState(false);
  const [scoreLine, setScoreLine] = useState<string | null>(null);
  const clientRef = useRef<CrownfallClient | null>(null);

  const panel = light
    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]";
  const ink = light ? "text-[#2A1E07]" : "text-white";
  const muted = light ? "text-[#6B5B36]" : "text-white/55";
  const rowBg = light ? "bg-white/50" : "bg-white/5";
  const goldBtn =
    "inline-flex items-center gap-1.5 rounded-lg bg-[#C9A84C] px-3.5 py-2 text-sm font-black text-[#2A1E07] transition hover:bg-[#dcbc60] disabled:cursor-not-allowed disabled:opacity-50";
  const ghostBtn = `inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${
    light ? "border-[#C9A84C]/50 text-[#2A1E07] hover:bg-white/60" : "border-white/20 text-white hover:bg-white/10"
  }`;
  const inputCls = `w-full rounded-lg border px-3 py-2 text-sm font-semibold outline-none ${
    light
      ? "border-[#C9A84C]/40 bg-white/70 text-[#2A1E07] placeholder:text-[#6B5B36]/60"
      : "border-white/15 bg-black/40 text-white placeholder:text-white/35"
  }`;

  const authHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [getAccessToken]);

  const loadRooms = useCallback(async () => {
    /* Error truth (house rule): the member sees composed copy, never
       a raw server error body — failure and catch land on the same
       honest line. */
    const LOAD_FAILED = "Could not load the rooms — check your connection and try again.";
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/arcade/crownfall/rooms", { headers });
      const data = (await res.json().catch(() => ({}))) as {
        rooms?: CrownfallRoomSummary[];
      };
      if (!res.ok) {
        setRooms([]);
        setListError(LOAD_FAILED);
        return;
      }
      setRooms(
        (data.rooms ?? []).map((r) => ({
          ...r,
          hostName: r.players.find((p) => p.isHost)?.displayName ?? "A creator",
        })),
      );
      setListError(null);
    } catch {
      setRooms([]);
      setListError(LOAD_FAILED);
    }
  }, [authHeaders]);

  useEffect(() => {
    if (user && !client) void loadRooms();
  }, [user, client, loadRooms]);

  const enterRoom = useCallback(
    (code: string) => {
      const c = new CrownfallClient({
        getAccessToken,
        socketUrl: (token, roomCode) => defaultCrownfallSocketUrl(window.location, token, roomCode),
        openSocket: (url) => new WebSocket(url) as unknown as CrownfallSocketLike,
      });
      c.onUpdate = () => setUiTick((n) => n + 1);
      clientRef.current = c;
      setClient(c);
      setInRun(false);
      setScoreLine(null);
      setActionError(null);
      void c.connect(code);
    },
    [getAccessToken],
  );

  const leaveRoom = useCallback(() => {
    clientRef.current?.disconnect();
    clientRef.current = null;
    setClient(null);
    setInRun(false);
    setScoreLine(null);
  }, []);

  /* The host started (or a reconnect landed us in) a live run: mount
     the game. It stays mounted after the run ends so the death
     summary — and its score submission — complete on screen. */
  useEffect(() => {
    if (client && client.started) setInRun(true);
  }, [client, client?.started, client?.roomPhase]);

  /* Leaving the page leaves the room. */
  useEffect(() => {
    return () => {
      clientRef.current?.disconnect();
      clientRef.current = null;
    };
  }, []);

  const createRoom = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/arcade/crownfall/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ name: roomName.trim() || undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        room?: CrownfallRoomSummary;
      };
      if (!res.ok || !data.room) {
        /* The one refusal worth naming is the room cap (429) — its
           copy is composed HERE, not read off the response body. */
        setActionError(
          res.status === 429
            ? "All 30 Crownfall rooms are full right now — join one from the list, or try again in a bit."
            : "Could not open the room — try again.",
        );
        return;
      }
      setRoomName("");
      enterRoom(data.room.code);
    } catch {
      setActionError("Could not open the room — try again.");
    } finally {
      setBusy(false);
    }
  }, [authHeaders, roomName, enterRoom]);

  const submitMpScore = useCallback(
    async (result: ArcadeRunResult) => {
      const c = clientRef.current;
      if (!c) return;
      try {
        const headers = await authHeaders();
        const res = await fetch("/api/arcade/scores", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ ...result, roomId: c.code, partySize: c.players.length }),
        });
        if (!res.ok) {
          setScoreLine("That party score didn't save — the run still counted here.");
          return;
        }
        setScoreLine("Party score saved to the Crownfall board.");
      } catch {
        setScoreLine("That party score didn't save — the run still counted here.");
      }
    },
    [authHeaders],
  );

  /* ── guests: multiplayer is members' play ── */
  if (!user) {
    return (
      <section className={`mt-6 rounded-2xl border p-5 md:p-6 ${panel}`}>
        <h2 className={`inline-flex items-center gap-2 text-lg font-black ${ink}`}>
          <Swords className="h-5 w-5 text-[#C9A84C]" /> Crownfall Run — Online
        </h2>
        <p className={`mt-1 text-sm ${muted}`}>
          Play together: up to four Kings share the floor, fight the same invaders, and race
          for their own coin purses — everyone descends at their own pace. Multiplayer is for
          members — sign in to quick-match, open a room, or join one.
        </p>
      </section>
    );
  }

  const overlay = client ? crownfallOverlay(client.status) : null;

  return (
    <section className={`mt-6 rounded-2xl border p-5 md:p-6 ${panel}`}>
      <h2 className={`inline-flex items-center gap-2 text-lg font-black ${ink}`}>
        <Swords className="h-5 w-5 text-[#C9A84C]" /> Crownfall Run — Online
      </h2>
      <p className={`mb-4 mt-1 text-sm ${muted}`}>
        Up to four Kings share the floor and fight the same invaders — coins land in your own
        purse. The golden door is yours alone: when your room is clear you walk through on your
        own, and a room a teammate cleared stays cleared, so whoever is behind catches up. Fall
        or step away mid-run, and you spectate until the next floor, where you rise at half
        health. Pause freezes your King where it stands — nothing can hurt it — and Exit ends
        your run on the spot.
      </p>

      {!client && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <button type="button" className={goldBtn} onClick={() => enterRoom(CROWNFALL_QUICK_MATCH_CODE)}>
              <Zap className="h-4 w-4" /> Quick Match
            </button>
            <p className={`text-xs ${muted}`}>
              One tap — the game seats you with whoever's online, or opens a room for you to host.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-52 flex-1">
              <label htmlFor="crownfall-room-name" className={`mb-1 block text-xs font-bold ${muted}`}>Open a room</label>
              <input
                id="crownfall-room-name"
                className={inputCls}
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                placeholder="Room name (or leave it to your name)"
                maxLength={80}
              />
            </div>
            <button type="button" className={goldBtn} onClick={() => void createRoom()} disabled={busy}>
              <Plus className="h-4 w-4" /> Create Room
            </button>
            <div className="min-w-40">
              <label htmlFor="crownfall-join-code" className={`mb-1 block text-xs font-bold ${muted}`}>Join by code</label>
              <input
                id="crownfall-join-code"
                className={inputCls}
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="ABC234"
                maxLength={6}
              />
            </div>
            <button
              type="button"
              className={ghostBtn}
              disabled={!isCrownfallRoomCode(joinCode)}
              onClick={() => enterRoom(normalizeCrownfallCode(joinCode))}
            >
              Join Room
            </button>
            <button type="button" className={ghostBtn} onClick={() => void loadRooms()}>
              <RefreshCw className="h-4 w-4" /> Refresh
            </button>
          </div>

          {actionError && <p className="mt-3 text-sm font-bold text-[#e0654f]">{actionError}</p>}

          <div className="mt-4">
            {rooms === null ? (
              <p className={`text-sm ${muted}`}>Loading rooms…</p>
            ) : listError ? (
              <p className="text-sm font-bold text-[#e0654f]">{listError}</p>
            ) : rooms.length === 0 ? (
              <p className={`text-sm ${muted}`}>
                No open rooms right now — create the first one and share its code.
              </p>
            ) : (
              <ul className="space-y-2">
                {rooms.map((r) => (
                  <li
                    key={r.code}
                    className={`flex flex-wrap items-center gap-3 rounded-xl px-3.5 py-2.5 ${rowBg}`}
                  >
                    <div className="min-w-40 flex-1">
                      <p className={`text-sm font-black ${ink}`}>{r.name}</p>
                      <p className={`text-xs ${muted}`}>
                        Hosted by {r.hostName} · Floor {r.depth} · Code {r.code}
                      </p>
                    </div>
                    <span className={`inline-flex items-center gap-1 text-sm font-bold ${ink}`}>
                      <Users className="h-4 w-4 text-[#C9A84C]" /> {r.players.length}/{r.maxPlayers}
                    </span>
                    <button
                      type="button"
                      className={goldBtn}
                      disabled={r.players.length >= r.maxPlayers}
                      onClick={() => enterRoom(r.code)}
                    >
                      {r.players.length >= r.maxPlayers ? "Room Full" : "Join Room"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {rooms !== null && rooms.length >= MAX_ROOMS && (
              <p className={`mt-2 text-xs ${muted}`}>
                All {MAX_ROOMS} rooms are live right now — join one above, or try again in a bit.
              </p>
            )}
          </div>
        </>
      )}

      {client && (
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <p className={`text-base font-black ${ink}`}>{client.roomName || "Crownfall room"}</p>
            {client.code && client.code !== CROWNFALL_QUICK_MATCH_CODE && (
              <span className={`text-xs font-bold ${muted}`}>Code {client.code}</span>
            )}
            <span className={`text-xs font-bold ${muted}`}>{inRun ? "Run live" : "Lobby"}</span>
            <button type="button" className={`${ghostBtn} ml-auto`} onClick={leaveRoom}>
              <LogOut className="h-4 w-4" /> Leave room
            </button>
          </div>

          {overlay === "connecting" && (
            <p className={`mt-3 text-sm ${muted}`}>{client.quickMatch ? "Finding players…" : "Connecting to the room…"}</p>
          )}
          {overlay === "room-full" && (
            <p className="mt-3 text-sm font-bold text-[#e0654f]">
              That room is full — four Kings are already seated. <button type="button" className="underline" onClick={leaveRoom}>Back to the rooms</button>
            </p>
          )}
          {overlay === "rooms-full" && (
            <p className="mt-3 text-sm font-bold text-[#e0654f]">
              {client.lastError ?? "Every room is full right now — try again in a bit or start a private room."}{" "}
              <button type="button" className="underline" onClick={leaveRoom}>Back to the rooms</button>
            </p>
          )}
          {overlay === "no-room" && (
            <p className="mt-3 text-sm font-bold text-[#e0654f]">
              {client.lastError ?? "That room isn't open."}{" "}
              <button type="button" className="underline" onClick={leaveRoom}>Back to the rooms</button>
            </p>
          )}
          {overlay === "auth" && (
            <p className="mt-3 text-sm font-bold text-[#e0654f]">
              Your session couldn't be verified — sign in again to play online.
            </p>
          )}
          {(overlay === "error" || overlay === "closed") && !inRun && (
            <p className="mt-3 text-sm font-bold text-[#e0654f]">
              The connection dropped.{" "}
              <button type="button" className="underline" onClick={() => void client.connect(client.code)}>
                Reconnect
              </button>{" "}
              or{" "}
              <button type="button" className="underline" onClick={leaveRoom}>
                leave the room
              </button>
              .
            </p>
          )}
          {(overlay === "error" || overlay === "closed") && inRun && (
            <p className="mt-3 text-sm font-bold text-[#e0654f]">
              Connection lost mid-run — your seat and purse are kept for a bit.{" "}
              <button type="button" className="underline" onClick={() => void client.connect(client.code)}>
                Reconnect
              </button>
            </p>
          )}

          {!inRun && !overlay && (
            <>
              <ul className="mt-3 space-y-1.5">
                {client.players.map((p) => (
                  <li key={p.peerId} className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${rowBg}`}>
                    <span className={`h-2 w-2 rounded-full ${p.connected ? "bg-[#7bc47f]" : "bg-[#e0654f]"}`} />
                    <span className={`font-bold ${ink}`}>{p.displayName}</span>
                    {p.isHost && (
                      <span className="inline-flex items-center gap-1 text-xs font-black text-[#C9A84C]">
                        <Crown className="h-3.5 w-3.5" /> HOST
                      </span>
                    )}
                    {client.self?.peerId === p.peerId && <span className={`text-xs ${muted}`}>(you)</span>}
                  </li>
                ))}
              </ul>
              {client.isHost ? (
                <button type="button" className={`${goldBtn} mt-4`} onClick={() => client.start()}>
                  <Play className="h-4 w-4" /> Start the run
                </button>
              ) : (
                <p className={`mt-4 text-sm ${muted}`}>Waiting for the host to start the run…</p>
              )}
              {client.lastError && client.status === "inside" && (
                <p className="mt-2 text-sm font-bold text-[#e0654f]">{client.lastError}</p>
              )}
            </>
          )}

          {inRun && (
            <div className="mt-3">
              <CrownfallRunGame light={light} mp={client} onGameOver={(r) => void submitMpScore(r)} />
              {scoreLine && <p className={`mt-2 text-sm font-bold ${ink}`}>{scoreLine}</p>}
              {!client.started && client.status === "inside" && (
                <div className={`mt-3 flex flex-wrap items-center gap-2 rounded-xl px-3.5 py-2.5 ${rowBg}`}>
                  <p className={`text-sm font-bold ${ink}`}>The run is over.</p>
                  {client.isHost ? (
                    <button type="button" className={goldBtn} onClick={() => client.start()}>
                      <Play className="h-4 w-4" /> Start a new run
                    </button>
                  ) : (
                    <p className={`text-sm ${muted}`}>Waiting for the host to start the next run…</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
