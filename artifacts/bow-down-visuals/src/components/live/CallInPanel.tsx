import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Loader2, Mic, MicOff, PhoneCall, Video, VideoOff, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { loginPathWithNext } from "@/lib/auth-next";
import {
  fanCallInView, parseCallInServerEvent, buildCallInWsUrl,
  type CallInEntry, type FanCallInView,
} from "@/lib/live-callin";
import {
  requestCallIn, myCallIns, cancelCallIn, leaveCallIn, callInConfig,
  CallInApiError,
} from "@/lib/go-live/callin-api";
import { VideoCallPeer, buildSignalFrame, type IceConfig } from "@/lib/video-call";
import { plainErrorText } from "@/lib/api-error";

/* ─── Fan call-ins (Video Calls Phase 2) — docked on the live watch
   surface. A signed-in fan asks to join the stream by video; the
   creator's queue decides. Every state shown here is the server's
   word (waiting / accepted / declined / removed / expired), never
   a local guess: the panel polls /mine and listens on the call-in
   socket, and "on air" renders only when the host accepted AND a
   real remote stream arrives over the Phase-1 WebRTC peer. Guests
   see the members-only note — the server refuses them regardless.
   Free: no credits anywhere in this flow. */

export default function CallInPanel({ streamId, isLive }: { streamId: string; isLive: boolean }) {
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const [requests, setRequests] = useState<CallInEntry[]>([]);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [ownStream, setOwnStream] = useState(false);
  const [hostMuted, setHostMuted] = useState(false);
  const [selfMuted, setSelfMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [mediaDenied, setMediaDenied] = useState(false);
  const [relayConfigured, setRelayConfigured] = useState<boolean | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const peerRef = useRef<VideoCallPeer | null>(null);
  const peerForRef = useRef<string | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  const active = requests.find((r) => r.status === "waiting" || r.status === "accepted") ?? null;
  const latest = requests[0] ?? null;
  const isHost = ownStream || (!!user && !!latest && latest.hostUserId === user.id);
  const view: FanCallInView = fanCallInView({
    isLive, isHost, signedIn: !!user, sending, failed, active, latest,
  });

  const token = useCallback(async () => (await getAccessToken()) ?? "", [getAccessToken]);

  const refresh = useCallback(async () => {
    if (!user) return;
    try {
      const tk = await token();
      if (!tk) return;
      const data = await myCallIns(streamId, tk);
      setRequests(data.requests);
      if (data.requests[0] && user && data.requests[0].hostUserId === user.id) setOwnStream(true);
    } catch {
      /* polling is best-effort; the socket carries live truth */
    }
  }, [streamId, token, user]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!isLive || !user) return;
    const id = setInterval(() => { void refresh(); }, 5_000);
    return () => clearInterval(id);
  }, [isLive, user, refresh]);

  const closePeer = useCallback(() => {
    peerRef.current?.close();
    peerRef.current = null;
    peerForRef.current = null;
    setRemoteStream(null);
    setLocalStream(null);
  }, []);

  /* Start the Phase-1 peer as the CALLER once the host accepts.
     The offer rides the call-in socket; the host answers there. */
  const startPeer = useCallback(async (entry: CallInEntry, ice: IceConfig) => {
    if (peerForRef.current === entry.id) return;
    closePeer();
    peerForRef.current = entry.id;
    const ws = wsRef.current;
    const peer = new VideoCallPeer({
      createPeerConnection: (cfg) => new RTCPeerConnection(cfg) as never,
      getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c as never) as never,
      sendSignal: (data) => {
        try { ws?.send(buildSignalFrame(entry.id, data)); } catch { /* socket gone */ }
      },
      onRemoteStream: (s) => setRemoteStream(s as MediaStream | null),
      onLocalStream: (s) => setLocalStream(s as MediaStream | null),
    });
    peerRef.current = peer;
    try {
      await peer.startOutgoing(ice);
      peer.setMuted(hostMuted || selfMuted);
      peer.setCameraOff(cameraOff);
    } catch (err) {
      peerForRef.current = null;
      if (err instanceof Error && (err.name === "NotAllowedError" || err.name === "NotFoundError")) {
        setMediaDenied(true);
      } else {
        setFailed(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closePeer]);

  /* The call-in socket: live outcomes + signaling, while the fan
     holds an active request. Reconnects when the active request
     changes; lifecycle events also land via /mine polling. */
  useEffect(() => {
    if (!user || !active) return;
    let cancelled = false;
    let ws: WebSocket | null = null;
    (async () => {
      const tk = await token();
      if (!tk || cancelled) return;
      ws = new WebSocket(buildCallInWsUrl(window.location, streamId, tk));
      wsRef.current = ws;
      ws.onmessage = (ev) => {
        const event = parseCallInServerEvent(String(ev.data));
        if (!event) return;
        if (event.type === "callin.signal") {
          void peerRef.current?.handleSignal(event.data).catch(() => {});
          return;
        }
        if (event.type === "callin.queue" || event.type === "callin.hello") return;
        const entry = event.request;
        setRequests((prev) => [entry, ...prev.filter((r) => r.id !== entry.id)]);
        if (event.type === "callin.muted") { setHostMuted(true); peerRef.current?.setMuted(true); }
        if (event.type === "callin.unmuted") { setHostMuted(false); peerRef.current?.setMuted(selfMuted); }
        if (event.type === "callin.accepted") {
          void (async () => {
            try {
              const tk2 = await token();
              const cfg = await callInConfig(streamId, tk2);
              setRelayConfigured(cfg.ice.relayConfigured);
              await startPeer(entry, cfg.ice);
            } catch { setFailed(true); }
          })();
        }
        if (event.type === "callin.removed" || event.type === "callin.declined" || event.type === "callin.expired" || event.type === "callin.left") {
          closePeer();
        }
      };
    })();
    return () => {
      cancelled = true;
      try { ws?.close(); } catch { /* gone */ }
      if (wsRef.current === ws) wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, active?.id, streamId]);

  /* Accepted via a poll (socket wasn't up yet): start the peer. */
  useEffect(() => {
    if (active?.status !== "accepted" || peerForRef.current === active.id) return;
    void (async () => {
      try {
        const tk = await token();
        const cfg = await callInConfig(streamId, tk);
        setRelayConfigured(cfg.ice.relayConfigured);
        await startPeer(active, cfg.ice);
      } catch { setFailed(true); }
    })();
  }, [active, streamId, token, startPeer]);

  useEffect(() => {
    if (localVideoRef.current && localStream) localVideoRef.current.srcObject = localStream;
  }, [localStream, view]);
  useEffect(() => {
    if (remoteVideoRef.current && remoteStream) remoteVideoRef.current.srcObject = remoteStream;
  }, [remoteStream, view]);

  useEffect(() => () => { closePeer(); try { wsRef.current?.close(); } catch { /* gone */ } }, [closePeer]);

  if (view === "hidden") return null;

  async function onRequest() {
    setSending(true);
    setFailed(false);
    setErrorText(null);
    setMediaDenied(false);
    try {
      const tk = await token();
      const { request, ice } = await requestCallIn(streamId, tk);
      setRelayConfigured(ice.relayConfigured);
      setRequests((prev) => [request, ...prev.filter((r) => r.id !== request.id)]);
    } catch (err) {
      if (err instanceof CallInApiError && err.code === "own_stream") { setOwnStream(true); return; }
      setErrorText(plainErrorText(err, t("liveCallIns.errorBody")));
      setFailed(true);
    } finally {
      setSending(false);
    }
  }

  async function onCancel() {
    if (!active) return;
    try {
      const tk = await token();
      const { request } = await cancelCallIn(streamId, active.id, tk);
      setRequests((prev) => [request, ...prev.filter((r) => r.id !== request.id)]);
    } catch { setFailed(true); }
  }

  async function onLeave() {
    if (!active) return;
    closePeer();
    try {
      const tk = await token();
      const { request } = await leaveCallIn(streamId, active.id, tk);
      setRequests((prev) => [request, ...prev.filter((r) => r.id !== request.id)]);
    } catch { setFailed(true); }
    try { wsRef.current?.close(); } catch { /* gone */ }
  }

  function toggleSelfMute() {
    if (hostMuted) return; // the host's mute wins — only they unmute
    const next = !selfMuted;
    setSelfMuted(next);
    peerRef.current?.setMuted(next);
  }
  function toggleCamera() {
    const next = !cameraOff;
    setCameraOff(next);
    peerRef.current?.setCameraOff(next);
  }

  const panelCls = "mt-5 rounded-2xl border border-white/10 bg-white/[0.03] p-5";
  const primaryBtn = "inline-flex items-center gap-2 rounded-full bg-amber-400 px-5 py-2.5 text-sm font-bold text-black transition hover:scale-105 disabled:cursor-not-allowed disabled:opacity-50";
  const ghostBtn = "inline-flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-xs font-bold text-white/80 transition hover:bg-white/10 disabled:opacity-50";

  return (
    <div className={panelCls} data-testid="call-in-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-base font-black">
          <PhoneCall className="h-5 w-5 text-amber-400" /> {t("liveCallIns.title")}
        </h2>
        <span className="rounded-full border border-emerald-400/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-300">
          {t("liveCallIns.freeBadge")}
        </span>
      </div>

      {view === "sign-in" && (
        <div className="mt-3">
          <p className="text-sm text-white/55">{t("liveCallIns.signIn")}</p>
          <Link href={loginPathWithNext(`/live/${streamId}`)} className={`${primaryBtn} mt-3`}>
            {t("liveCallIns.requestButton")}
          </Link>
        </div>
      )}

      {(view === "idle" || view === "sending") && (
        <div className="mt-3">
          <p className="text-sm text-white/55">{t("liveCallIns.intro")}</p>
          <button type="button" onClick={() => void onRequest()} disabled={sending} className={`${primaryBtn} mt-3`} data-testid="btn-callin-request">
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <PhoneCall className="h-4 w-4" />}
            {sending ? t("liveCallIns.sending") : t("liveCallIns.requestButton")}
          </button>
        </div>
      )}

      {view === "waiting" && (
        <div className="mt-3" data-testid="callin-waiting">
          <p className="inline-flex items-center gap-2 text-sm font-bold text-amber-300">
            <Loader2 className="h-4 w-4 animate-spin" /> {t("liveCallIns.waitingTitle")}
          </p>
          <p className="mt-1 text-sm text-white/55">{t("liveCallIns.waitingBody")}</p>
          <button type="button" onClick={() => void onCancel()} className={`${ghostBtn} mt-3`}>
            <X className="h-3.5 w-3.5" /> {t("liveCallIns.cancelButton")}
          </button>
        </div>
      )}

      {view === "on-air" && (
        <div className="mt-3" data-testid="callin-on-air">
          <p className="text-sm font-bold text-red-300">{t("liveCallIns.onAirTitle")}</p>
          <p className="mt-1 text-sm text-white/55">{t("liveCallIns.onAirBody")}</p>
          {mediaDenied ? (
            <p className="mt-2 text-sm font-semibold text-amber-300" role="alert">{t("liveCallIns.mediaDenied")}</p>
          ) : (
            <>
              <div className="relative mt-3 aspect-video w-full overflow-hidden rounded-xl bg-black">
                {remoteStream ? (
                  <video ref={remoteVideoRef} autoPlay playsInline className="h-full w-full object-contain" data-testid="callin-remote-video" />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white/50">
                    <Loader2 className="h-5 w-5 animate-spin text-amber-400" /> {t("liveCallIns.connecting")}
                  </div>
                )}
                {localStream && (
                  <video ref={localVideoRef} autoPlay playsInline muted className="absolute bottom-2 right-2 w-28 rounded-lg border border-white/20 object-cover" data-testid="callin-local-video" />
                )}
              </div>
              {relayConfigured === false && (
                <p className="mt-2 text-xs text-white/50">{t("liveCallIns.strictNetworkNote")}</p>
              )}
              {hostMuted && (
                <p className="mt-2 text-xs font-bold text-amber-300">{t("liveCallIns.hostMutedNote")}</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={toggleSelfMute} disabled={hostMuted} className={ghostBtn}>
                  {selfMuted || hostMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                  {selfMuted || hostMuted ? t("liveCallIns.unmuteSelf") : t("liveCallIns.muteSelf")}
                </button>
                <button type="button" onClick={toggleCamera} className={ghostBtn}>
                  {cameraOff ? <VideoOff className="h-3.5 w-3.5" /> : <Video className="h-3.5 w-3.5" />}
                  {cameraOff ? t("liveCallIns.cameraOn") : t("liveCallIns.cameraOff")}
                </button>
                <button type="button" onClick={() => void onLeave()} className="inline-flex items-center gap-2 rounded-full bg-red-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-red-500">
                  <X className="h-3.5 w-3.5" /> {t("liveCallIns.leaveButton")}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {(view === "declined" || view === "removed" || view === "expired" || view === "cancelled" || view === "left" || view === "error") && (
        <div className="mt-3" data-testid={`callin-${view}`}>
          <p className="text-sm font-bold text-white/85">
            {view === "declined" ? t("liveCallIns.declinedTitle")
              : view === "removed" ? t("liveCallIns.removedTitle")
              : view === "expired" ? t("liveCallIns.expiredTitle") : ""}
          </p>
          <p className="mt-1 text-sm text-white/55">
            {view === "declined" ? t("liveCallIns.declinedBody")
              : view === "removed" ? t("liveCallIns.removedBody")
              : view === "expired" ? t("liveCallIns.expiredBody")
              : view === "cancelled" ? t("liveCallIns.cancelledBody")
              : view === "left" ? t("liveCallIns.leftBody")
              : errorText ?? t("liveCallIns.errorBody")}
          </p>
          {(
            <button
              type="button"
              onClick={() => { setFailed(false); setErrorText(null); setRequests((prev) => prev.filter((r) => r.status === "waiting" || r.status === "accepted")); void onRequest(); }}
              className={`${primaryBtn} mt-3`}
            >
              {t("liveCallIns.askAgainButton")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
