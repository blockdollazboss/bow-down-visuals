import { apiErrorMessage } from "../lib/api-error";
import { loginPathWithNext } from "@/lib/auth-next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRoute, Link } from "wouter";
import { Loader2, AlertTriangle, RotateCcw, Radio, Users, Volume2, VideoOff, Ticket } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePageTitle } from "@/hooks/use-page-title";
import { FollowButton, useFollowStates } from "@/components/discovery/FollowButton";
import LiveChatPanel from "@/components/live/LiveChatPanel";
import LiveBattlesPanel from "@/components/live/LiveBattlesPanel";
import LiveCaptionsBar from "@/components/live/LiveCaptionsBar";
import PushAlertsToggle from "@/components/live/PushAlertsToggle";
import StreamSummaryCard from "@/components/live/StreamSummaryCard";
import ReachWatchPanel from "@/components/reach/ReachWatchPanel";
import { WhepPlayer } from "@/lib/stream-kit/transport";
import { replayStateFor } from "@/lib/live-replay";
import PartyTableSection from "@/components/artist/PartyTableSection";
import { SongRequestPanel } from "@/components/live/SongRequests";
import LiveShopPanel from "@/components/live/LiveShopPanel";
import CallInPanel from "@/components/live/CallInPanel";
import { publicOnStageGuests } from "@/lib/go-live/guest-api";
import { SectionBoundary } from "@/components/SectionBoundary";
import { useTranslation } from "react-i18next";

/* ─── /live/:id — watch a native broadcast ────────────────────────────────
   Playback is WebRTC (WHEP) where the transport offers it; streams from
   the site's own stage arrive as HLS — played natively where the browser
   can (Safari), through hls.js (MSE, lazy-loaded) everywhere else.
   Anything else fails honestly with a retry — never a frozen fake
   player. While live, this page heartbeats so the viewer count the
   creator sees is real, and polls for the end of the stream; once
   ended, the recording (when one was saved) becomes the replay. */

interface LiveStreamDto {
  id: string;
  title: string;
  status: string;
  /** 'own-server' | 'cloudflare-stream' — drives the honest replay
   *  copy once the stream ends (see lib/live-replay). */
  provider: string;
  started_at: string | null;
  ended_at: string | null;
  viewer_count: number;
  peak_viewers: number;
  vod_url: string | null;
  destinations: Array<{ platform: string; vod_state: string | null }>;
  creator: { id: string; slug: string; display_name: string; avatar_url: string | null } | null;
  playback: { whep_url: string | null; hls_url: string | null } | null;
  /** Ticketed live (Wave 4 #31): the door facts (null on a free
   *  stream), whether THIS viewer may enter, and the signed playback
   *  token the entitled fetch carries for the heartbeat. Playback
   *  itself is only present when viewer_ticket is true. */
  ticket: { price_vb: number; capacity: number | null; sold: number; seats_left: number | null } | null;
  viewer_ticket: boolean;
  playback_token: string | null;
}

type LoadState = "loading" | "ready" | "error" | "notfound";
type PlayState = "idle" | "connecting" | "playing" | "failed";

/* Who's on stage with the host (guest invites, 0202). The public
   roster endpoint only ever names ON-STAGE guests — backstage stays
   invisible to the audience, here as everywhere. Labeled "Guest"
   because that's what they are. */
function OnStageGuests({ streamId }: { streamId: string }) {
  const { t } = useTranslation();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const data = await publicOnStageGuests(streamId);
        if (!cancelled) setNames(data.on_stage.map((g) => g.display_name));
      } catch {
        /* best-effort chips */
      }
    };
    void load();
    const id = setInterval(load, 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [streamId]);
  if (names.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="on-stage-guests">
      <span className="text-xs font-bold uppercase tracking-wider text-white/50">{t("liveWatch.onStage")}</span>
      {names.map((name) => (
        <span
          key={name}
          className="inline-flex items-center gap-1.5 rounded-full border border-red-400/40 bg-red-500/10 px-3 py-1 text-xs font-bold text-red-200"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-400" />
          {name} {t("liveWatch.guest")}</span>
      ))}
    </div>
  );
}

/* The ticket door (Wave 4 #31) — what a viewer without entry sees
   where the player would be. The public facts (price, seats) are the
   server's; the buy button is the VB rail on this very stream. An
   ended show's door is informational: tickets were sold while it was
   live, and the replay stays with the holders. */
function TicketDoor({
  priceVb,
  seatsLeft,
  ended,
  signedIn,
  signInHref,
  buying,
  error,
  onBuy,
}: {
  priceVb: number;
  seatsLeft: number | null;
  ended: boolean;
  signedIn: boolean;
  /** The sign-in door, carrying the way back to THIS show
   *  (loginPathWithNext — public-surface truth, stack1000 R1). */
  signInHref: string;
  buying: boolean;
  error: string | null;
  onBuy: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 p-6 text-center" data-testid="ticket-door">
      <Ticket className="h-9 w-9 text-amber-400" />
      <p className="text-base font-black text-white">{t("liveWatch.thisShowIsTicketed")}</p>
      <p className="max-w-sm text-sm text-white/55">
        {ended ? (
          t("liveWatch.replayIsForTicketHolders")
        ) : (
          <>{t("liveWatch.oneTicket")} <span className="font-bold text-white">{priceVb.toLocaleString("en-US")} {t("liveWatch.visualBucs")}</span> {t("liveWatch.opensLiveStreamChatAnd")}</>
        )}
      </p>
      {!ended && seatsLeft != null && (
        <p className="text-xs font-bold uppercase tracking-wider text-amber-300">
          {seatsLeft} {t("liveWatch.seat")}{seatsLeft === 1 ? "" : "s"} {t("liveWatch.left")}</p>
      )}
      {!ended &&
        (signedIn ? (
          <button
            type="button"
            onClick={onBuy}
            disabled={buying}
            className="inline-flex items-center gap-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="btn-buy-ticket"
          >
            {buying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ticket className="h-4 w-4" />}{t("liveWatch.buyTicket")} {priceVb.toLocaleString("en-US")} {t("liveWatch.vb")}</button>
        ) : (
          <Link
            href={signInHref}
            className="inline-flex items-center gap-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105"
            data-testid="btn-signin-for-ticket"
          >{t("liveWatch.signInToBuyTicket")}</Link>
        ))}
      {error && (
        <p className="max-w-sm text-xs font-semibold text-red-300" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default function LiveWatch() {
  const { t } = useTranslation();
  const [, params] = useRoute("/live/:id");
  const id = params?.id ?? "";
  const { user, getAccessToken } = useAuth();
  const tokenFnRef = useRef(getAccessToken);
  tokenFnRef.current = getAccessToken;
  const [buying, setBuying] = useState(false);
  const [buyError, setBuyError] = useState<string | null>(null);
  const buyKeyRef = useRef("");
  const [stream, setStream] = useState<LiveStreamDto | null>(null);
  const [load, setLoad] = useState<LoadState>("loading");
  const [retryNonce, setRetryNonce] = useState(0);
  const [play, setPlay] = useState<PlayState>("idle");
  const [muted, setMuted] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<WhepPlayer | null>(null);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const sessionRef = useRef<string>("");
  if (!sessionRef.current) {
    sessionRef.current =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `viewer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  usePageTitle(
    stream ? t("liveWatch.titleLive", { title: stream.title }) : t("liveWatch.watchLive"),
    stream?.creator ? t("liveWatch.displayNameIsLiveOn", { display_name: stream.creator.display_name }) : t("liveWatch.liveOnBowDownVisuals"),
  );

  const fetchStream = useCallback(async (): Promise<LiveStreamDto | null> => {
    /* The session token rides along when there is one: it's how the
       server knows this viewer holds a ticket (the door answers
       playback only to entitled viewers). Guests fetch bare. */
    const token = await tokenFnRef.current().catch(() => null);
    const res = await fetch(`/api/live-streams/${id}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 404) {
      setLoad("notfound");
      return null;
    }
    if (!res.ok) throw new Error("load failed");
    const d = (await res.json()) as { stream: LiveStreamDto };
    return d.stream;
  }, [id]);

  /* Initial load (and manual retries). */
  useEffect(() => {
    let cancelled = false;
    setLoad("loading");
    (async () => {
      try {
        const s = await fetchStream();
        if (cancelled) return;
        if (s) {
          setStream(s);
          setLoad("ready");
        }
      } catch {
        if (!cancelled) setLoad("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchStream, retryNonce]);

  const isLive = stream?.status === "live";
  /* The replay truth for an ended stream (W4): available / still
     saving on the server / may still arrive from the studio / known
     not saved. The player area renders from this — never a flat
     "no recording" the moment a stream ends. */
  const replay = stream && !isLive ? replayStateFor(stream) : null;
  /* The ticket door for THIS viewer (server-decided): a ticketed
     stream whose DTO carried no entry for us. */
  const door = stream?.ticket ?? null;
  const doorLocked = !!door && !stream?.viewer_ticket;
  const playbackTokenRef = useRef<string | null>(null);
  playbackTokenRef.current = stream?.playback_token ?? null;

  /* Buy the ticket on the VB rail, then re-read the stream — the
     entitled DTO that comes back carries the playback this page was
     missing, and the player effect re-runs on the retry nonce. One
     client idempotency key per purchase intent, so a double-tap or
     a retried tap is the same purchase (the server dedupes on its
     side too). */
  async function buyTicket() {
    if (!user || buying) return;
    setBuying(true);
    setBuyError(null);
    try {
      if (!buyKeyRef.current) {
        buyKeyRef.current =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `ticket-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      const token = await tokenFnRef.current().catch(() => null);
      const res = await fetch(`/api/live-streams/${id}/ticket`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ idempotencyKey: buyKeyRef.current }),
      });
      const d = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setBuyError(apiErrorMessage(d, t("liveWatch.thatPurchaseDidnTGo")));
        return;
      }
      buyKeyRef.current = "";
      const s = await fetchStream();
      if (s) setStream(s);
      setRetryNonce((n) => n + 1);
    } catch {
      setBuyError(t("liveWatch.thatPurchaseDidnTGo"));
    } finally {
      setBuying(false);
    }
  }

  /* Connect the WHEP player when the stream is live. */
  useEffect(() => {
    if (!isLive || !stream?.playback) return;
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    const whepUrl = stream.playback.whep_url;
    const hlsUrl = stream.playback.hls_url;
    setPlay("connecting");
    (async () => {
      if (whepUrl) {
        try {
          const player = new WhepPlayer();
          playerRef.current = player;
          await player.play(whepUrl, video);
          if (!cancelled) setPlay("playing");
          return;
        } catch {
          playerRef.current?.stop();
          playerRef.current = null;
          if (cancelled) return;
        }
      }
      // WebRTC didn't connect (or wasn't offered) — HLS next: natively
      // where the browser can (Safari), hls.js everywhere else.
      if (hlsUrl && video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = hlsUrl;
        await video.play().catch(() => undefined);
        if (!cancelled) setPlay("playing");
        return;
      }
      if (hlsUrl) {
        try {
          const { default: Hls } = await import("hls.js");
          if (cancelled) return;
          if (Hls.isSupported()) {
            const hls = new Hls({ liveSyncDurationCount: 3, maxLiveSyncPlaybackRate: 1.5 });
            hlsRef.current = hls;
            const ok = await new Promise<boolean>((resolve) => {
              hls.on(Hls.Events.MANIFEST_PARSED, () => resolve(true));
              hls.on(Hls.Events.ERROR, (_evt, data) => {
                if (data.fatal) resolve(false);
              });
              hls.loadSource(hlsUrl);
              hls.attachMedia(video);
            });
            if (cancelled) return;
            if (ok) {
              await video.play().catch(() => undefined);
              if (!cancelled) setPlay("playing");
              return;
            }
            hls.destroy();
            hlsRef.current = null;
          }
        } catch {
          /* hls.js unavailable — fall through to the honest failure */
        }
      }
      if (!cancelled) setPlay("failed");
    })();
    return () => {
      cancelled = true;
      playerRef.current?.stop();
      playerRef.current = null;
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive, stream?.id, retryNonce]);

  /* Presence heartbeat + status polling while live. */
  useEffect(() => {
    if (!isLive || !stream) return;
    const sid = stream.id;
    const beat = async () => {
      try {
        await fetch(`/api/live-streams/${sid}/heartbeat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: sessionRef.current,
            ...(playbackTokenRef.current ? { access_token: playbackTokenRef.current } : {}),
          }),
        });
      } catch {
        /* presence is best-effort */
      }
    };
    void beat();
    const beatTimer = setInterval(beat, 15_000);
    const pollTimer = setInterval(async () => {
      try {
        const s = await fetchStream();
        if (s) setStream(s);
      } catch {
        /* the next poll retries */
      }
    }, 15_000);
    return () => {
      clearInterval(beatTimer);
      clearInterval(pollTimer);
    };
  }, [isLive, stream?.id, fetchStream]); // eslint-disable-line react-hooks/exhaustive-deps

  /* While the replay outcome is still open, keep re-reading the
     stream so the replay appears on this page when it lands. The
     polling stops itself: once the state resolves (available or
     known not saved) this effect's guard no longer matches. */
  useEffect(() => {
    if (!stream || isLive) return;
    if (replay?.kind !== "saving" && replay?.kind !== "pending") return;
    const pollTimer = setInterval(async () => {
      try {
        const s = await fetchStream();
        if (s) setStream(s);
      } catch {
        /* the next poll retries */
      }
    }, 15_000);
    return () => clearInterval(pollTimer);
  }, [isLive, replay?.kind, stream?.id, fetchStream]); // eslint-disable-line react-hooks/exhaustive-deps

  const followStates = useFollowStates(stream?.creator ? [stream.creator.id] : []);

  if (load === "loading") {
    return (
      <div className="flex min-h-[70vh] items-center justify-center bg-black">
        <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
      </div>
    );
  }

  if (load === "error") {
    return (
      <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 bg-black px-4 text-center">
        <AlertTriangle className="h-10 w-10 text-amber-400" />
        <h2 className="text-xl font-bold text-white">{t("liveWatch.couldnTLoadThisStream")}</h2>
        <p className="max-w-sm text-sm text-white/50">{t("liveWatch.somethingWentWrongOnOur")}</p>
        <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="mt-2 inline-flex items-center gap-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105">
          <RotateCcw className="h-4 w-4" /> {t("liveWatch.tryAgain")}</button>
      </div>
    );
  }

  if (load === "notfound" || !stream) {
    return (
      <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 bg-black px-4 text-center">
        <VideoOff className="h-10 w-10 text-white/50" />
        <h2 className="text-xl font-bold text-white">{t("liveWatch.thatStreamDoesnTExist")}</h2>
        <p className="max-w-sm text-sm text-white/50">{t("liveWatch.linkMayBeOffOr")}</p>
        <Link href="/explore" className="mt-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105">{t("liveWatch.exploreLiveStreams")}</Link>
      </div>
    );
  }

  const creator = stream.creator;

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-7xl px-4 py-8 md:px-8">
        <div className="flex flex-col gap-5 lg:flex-row">
          <div className="min-w-0 flex-1">
        <SectionBoundary name="live-watch-player">
        <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-[#C9A84C]/25 bg-black">
          {isLive && doorLocked ? (
            <TicketDoor
              priceVb={door.price_vb}
              seatsLeft={door.seats_left}
              ended={false}
              signedIn={!!user}
              signInHref={loginPathWithNext(`/live/${id}`)}
              buying={buying}
              error={buyError}
              onBuy={() => void buyTicket()}
            />
          ) : isLive ? (
            <>
              <video ref={videoRef} autoPlay playsInline muted={muted} className="h-full w-full object-contain" data-testid="live-player" />
              {play === "connecting" && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                  <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
                </div>
              )}
              {play === "failed" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center">
                  <AlertTriangle className="h-8 w-8 text-amber-400" />
                  <p className="text-sm font-bold">{t("liveWatch.liveFeedCouldnTConnect")}</p>
                  <p className="max-w-sm text-xs text-white/50">{t("liveWatch.yourConnectionOrBrowserBlocked")}</p>
                  <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="inline-flex items-center gap-2 rounded-full bg-amber-400 px-5 py-2 text-sm font-bold text-black transition hover:scale-105">
                    <RotateCcw className="h-4 w-4" /> {t("liveWatch.reconnect")}</button>
                </div>
              )}
              <div className="absolute left-3 top-3 flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-3 py-1 text-xs font-black uppercase tracking-wider text-white">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-white" /> {t("liveWatch.live")}</span>
                <span className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-xs font-bold text-white">
                  <Users className="h-3.5 w-3.5" /> {stream.viewer_count} {t("liveWatch.watching")}</span>
              </div>
              {muted && play === "playing" && (
                <button
                  type="button"
                  onClick={() => {
                    setMuted(false);
                    if (videoRef.current) videoRef.current.muted = false;
                  }}
                  className="absolute bottom-14 right-3 inline-flex items-center gap-2 rounded-full bg-amber-400 px-4 py-2 text-xs font-black text-black transition hover:scale-105"
                  data-testid="btn-unmute"
                >
                  <Volume2 className="h-4 w-4" /> {t("liveWatch.tapForSound")}</button>
              )}
              {/* Live captions (#160): docked in the player — each
                  viewer turns them on and picks their own language. */}
              <LiveCaptionsBar streamId={stream.id} />
            </>
          ) : replay?.kind === "available" ? (
            <video src={replay.url} controls playsInline className="h-full w-full object-contain" data-testid="vod-player" />
          ) : doorLocked ? (
            <TicketDoor
              priceVb={door.price_vb}
              seatsLeft={door.seats_left}
              ended
              signedIn={!!user}
              signInHref={loginPathWithNext(`/live/${id}`)}
              buying={buying}
              error={buyError}
              onBuy={() => void buyTicket()}
            />
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center">
              <Radio className="h-8 w-8 text-[#C9A84C]/60" />
              <p className="text-sm font-bold text-white/80">{t("liveWatch.thisStreamHasEnded")}</p>
              {replay?.kind === "saving" ? (
                <p className="max-w-sm text-xs text-white/50" data-testid="replay-saving">{t("liveWatch.replayIsStillSavingIt")}</p>
              ) : replay?.kind === "pending" ? (
                <p className="max-w-sm text-xs text-white/50" data-testid="replay-pending">{t("liveWatch.noReplayYetIfCreator")}</p>
              ) : (
                <p className="max-w-sm text-xs text-white/50">{t("liveWatch.noRecordingWasSavedFor")}</p>
              )}
            </div>
          )}
        </div>
        </SectionBoundary>

        {!isLive && (
          <SectionBoundary name="live-watch-summary">
            <StreamSummaryCard streamId={stream.id} />
          </SectionBoundary>
        )}
        <SectionBoundary name="live-watch-reach">
          <ReachWatchPanel streamId={stream.id} profileId={stream.creator?.id ?? null} isLive={!!isLive} isOwner={false} />
        </SectionBoundary>

        <SectionBoundary name="live-watch-header">
        <div className="mt-5 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-black tracking-tight">{stream.title}</h1>
            <p className="mt-1 text-sm text-white/50">
              {isLive
                ? t("liveWatch.liveNowWatching", { watching: stream.peak_viewers > 0 ? t("liveWatch.peakPeakViewersWatching", { peak_viewers: stream.peak_viewers }) : "" })
                : `Streamed ${stream.ended_at ? new Date(stream.ended_at).toLocaleString() : ""}${stream.vod_url ? t("liveWatch.replay") : ""}`}
            </p>
          </div>
          {creator && (
            <div className="flex items-center gap-3">
              <Link href={`/artist/${creator.slug}`} className="flex items-center gap-3">
                {creator.avatar_url ? (
                  <img src={creator.avatar_url} alt="" className="h-11 w-11 rounded-full object-cover" />
                ) : (
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#e8c86a]/20 text-lg font-bold text-[#e8c86a]">
                    {creator.display_name[0] ?? "?"}
                  </span>
                )}
                <span className="text-left">
                  <span className="block font-bold hover:text-[#e8c86a]">{creator.display_name}</span>
                  <span className="block text-xs text-white/50">{t("liveWatch.viewProfile")}</span>
                </span>
              </Link>
              <FollowButton profileId={creator.id} initialFollowing={followStates[creator.id]} />
              <PushAlertsToggle />
            </div>
          )}
        </div>
        </SectionBoundary>
        {isLive && (
          <SectionBoundary name="live-watch-on-stage">
            <OnStageGuests streamId={stream.id} />
          </SectionBoundary>
        )}
        {/* A party table homed to THIS stream stands at the stream
            (program 2.25) — the host's table, opened from in-world
            through the same summons door as the profile and the
            Kingdom Board. Renders nothing when no table is homed
            here. */}
        {creator && (
          <SectionBoundary name="live-watch-party-table">
            <PartyTableSection slug={creator.slug} streamId={stream.id} className="mt-5" />
          </SectionBoundary>
        )}
        {/* Song Requests (N18) — docked into the watch surface: the
            creator's rules + the refund deal up front, the catalog,
            the tipped request form, and the live queue. */}
        <SectionBoundary name="live-watch-song-requests">
          <SongRequestPanel streamId={stream.id} isLive={!!isLive} />
        </SectionBoundary>
        {/* Live Battles (#154) docked on the watch surface: the battle
            riding THIS stream, its recorded-vote tally and the crown.
            Renders the crown strip alone when no battle rides here. */}
        <SectionBoundary name="live-watch-battles">
          <LiveBattlesPanel streamId={stream.id} />
        </SectionBoundary>
        {/* Live Shopping (join20) docked on the watch surface: the
            items pinned in THIS stream, at the server's prices,
            buyable on the live-shopping rail without leaving the
            watch page. Renders nothing when the creator runs no
            selling session. */}
        <SectionBoundary name="live-watch-shop">
          <LiveShopPanel streamId={stream.id} broadcastLive={!!isLive} />
        </SectionBoundary>
        {/* Fan call-ins (Video Calls Phase 2) docked on the watch
            surface: a signed-in fan asks to join by video, the
            creator's queue decides. Renders nothing unless the
            stream is live and the viewer isn't the host. */}
        <SectionBoundary name="live-watch-call-in">
          <CallInPanel streamId={stream.id} isLive={!!isLive} />
        </SectionBoundary>
          </div>
          <SectionBoundary name="live-watch-chat">
            <LiveChatPanel streamId={stream.id} className="h-[440px] shrink-0 lg:h-auto lg:w-[340px]" />
          </SectionBoundary>
        </div>
      </div>
    </div>
  );
}
