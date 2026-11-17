import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Mic, MicOff, PhoneCall, UserCheck, UserX, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import {
  parseCallInServerEvent, buildCallInWsUrl, sortCallInQueue,
  type CallInEntry,
} from "@/lib/live-callin";
import { listCallInQueue, actOnCallIn, callInConfig } from "@/lib/go-live/callin-api";
import { VideoCallPeer, buildSignalFrame, type IceConfig } from "@/lib/video-call";

/* ─── Fan call-ins — the creator's queue (Go Live console) ───────────
   Docked in the broadcast tab beside Guests & backstage, which is a
   DIFFERENT rail (creator-invited anonymous guests by link). This
   queue is fan-initiated: signed-in fans watching live ask to join,
   and the host holds every control — accept (the fan's video joins
   over the Phase-1 WebRTC peer: fan offers, host answers), decline,
   mute/unmute, remove (instant, server-enforced). The queue reads
   from REST polling and the call-in socket; a fan's tile appears
   only when a real remote stream arrives — never a fake feed. */

interface LiveStreamLite { id: string; title: string }

export default function CallInQueuePanel() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const [stream, setStream] = useState<LiveStreamLite | null>(null);
  const [requests, setRequests] = useState<CallInEntry[]>([]);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream | null>>({});
  const streamIdRef = useRef<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const peersRef = useRef(new Map<string, VideoCallPeer>());
  const pendingIceRef = useRef(new Map<string, unknown[]>());
  const pendingOfferRef = useRef(new Map<string, string>());
  const iceRef = useRef<IceConfig | null>(null);
  const videoRefs = useRef(new Map<string, HTMLVideoElement | null>());

  const token = useCallback(async () => (await getAccessToken()) ?? "", [getAccessToken]);

  /* Which stream is live right now (same discovery as GuestPanel). */
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const tk = await token();
        const res = await fetch("/api/live-streams/status", {
          headers: tk ? { Authorization: `Bearer ${tk}` } : {},
        });
        if (!res.ok) return;
        const data = (await res.json()) as { live_stream: { id: string; title: string } | null };
        if (cancelled) return;
        const next = data.live_stream ? { id: data.live_stream.id, title: data.live_stream.title } : null;
        streamIdRef.current = next?.id ?? null;
        setStream(next);
      } catch { /* best-effort; next tick retries */ }
    };
    void check();
    const id = setInterval(check, 15_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [token]);

  const refresh = useCallback(async () => {
    const sid = streamIdRef.current;
    if (!sid) return;
    try {
      const tk = await token();
      const data = await listCallInQueue(sid, tk);
      setRequests(data.requests);
    } catch { /* best-effort polling */ }
  }, [token]);

  useEffect(() => {
    if (!stream) return;
    void refresh();
    const id = setInterval(() => { void refresh(); }, 5_000);
    return () => clearInterval(id);
  }, [stream, refresh]);

  const closePeer = useCallback((requestId: string) => {
    peersRef.current.get(requestId)?.close();
    peersRef.current.delete(requestId);
    pendingIceRef.current.delete(requestId);
    pendingOfferRef.current.delete(requestId);
    setRemoteStreams((prev) => ({ ...prev, [requestId]: null }));
  }, []);

  /* Answer a fan's offer with a Phase-1 peer (the host is the
     callee). ICE that beat the offer here flushes after it lands. */
  const answerOffer = useCallback(async (entry: CallInEntry, offerSdp: string) => {
    const sid = streamIdRef.current;
    if (!sid || peersRef.current.has(entry.id)) return;
    try {
      if (!iceRef.current) {
        const tk = await token();
        const cfg = await callInConfig(sid, tk);
        iceRef.current = cfg.ice;
      }
      const ws = wsRef.current;
      const peer = new VideoCallPeer({
        createPeerConnection: (cfg) => new RTCPeerConnection(cfg) as never,
        getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c as never) as never,
        sendSignal: (data) => { try { ws?.send(buildSignalFrame(entry.id, data)); } catch { /* gone */ } },
        onRemoteStream: (s) => setRemoteStreams((prev) => ({ ...prev, [entry.id]: s as MediaStream | null })),
        onLocalStream: () => {},
      });
      peersRef.current.set(entry.id, peer);
      await peer.acceptIncoming(iceRef.current, offerSdp);
      const queued = pendingIceRef.current.get(entry.id) ?? [];
      pendingIceRef.current.delete(entry.id);
      for (const candidate of queued) {
        await peer.handleSignal({ kind: "ice", candidate }).catch(() => {});
      }
    } catch {
      peersRef.current.delete(entry.id);
      /* media failure is honest: the fan stays "accepted" in the
         queue, their tile simply never appears, and the host can
         remove them — no fake feed is ever rendered. */
    }
  }, [token]);

  /* The call-in socket while a stream is live: queue events +
     signaling. The host door is owner-only on the server. */
  useEffect(() => {
    if (!stream) return;
    let cancelled = false;
    let ws: WebSocket | null = null;
    (async () => {
      const tk = await token();
      if (!tk || cancelled) return;
      ws = new WebSocket(buildCallInWsUrl(window.location, stream.id, tk));
      wsRef.current = ws;
      ws.onmessage = (ev) => {
        const event = parseCallInServerEvent(String(ev.data));
        if (!event) return;
        if (event.type === "callin.queue") { setRequests(event.requests); return; }
        if (event.type === "callin.hello") return;
        if (event.type === "callin.signal") {
          const entry = requests.find((r) => r.id === event.callId)
            ?? { id: event.callId } as CallInEntry;
          const peer = peersRef.current.get(event.callId);
          if (event.data.kind === "offer" && event.data.sdp) {
            if (peer) { /* renegotiation is not a Phase-2 shape — drop */ }
            else {
              const full = requests.find((r) => r.id === event.callId);
              if (full) void answerOffer(full, event.data.sdp);
              else pendingOfferRef.current.set(event.callId, event.data.sdp);
            }
            void entry;
          } else if (peer) {
            void peer.handleSignal(event.data).catch(() => {});
          } else if (event.data.kind === "ice") {
            const q = pendingIceRef.current.get(event.callId) ?? [];
            q.push(event.data.candidate);
            pendingIceRef.current.set(event.callId, q);
          }
          return;
        }
        const entry = event.request;
        setRequests((prev) => sortCallInQueue([entry, ...prev.filter((r) => r.id !== entry.id)]));
        /* Host mute is enforced on the fan's client (their mic
           disables on this event) and rendered here by muting the
           tile's element below — never by touching the host's own
           outgoing tracks. */
        if (event.type === "callin.removed" || event.type === "callin.left" || event.type === "callin.expired") {
          closePeer(entry.id);
        }
        /* An offer that arrived before the queue knew the entry:
           answer it now that the entry is in hand. */
        const pendingOffer = pendingOfferRef.current.get(entry.id);
        if (event.type === "callin.accepted" && pendingOffer) {
          pendingOfferRef.current.delete(entry.id);
          void answerOffer(entry, pendingOffer);
        }
      };
    })();
    return () => {
      cancelled = true;
      try { ws?.close(); } catch { /* gone */ }
      if (wsRef.current === ws) wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream?.id]);

  useEffect(() => () => {
    for (const id of [...peersRef.current.keys()]) closePeer(id);
    try { wsRef.current?.close(); } catch { /* gone */ }
  }, [closePeer]);

  /* Attach remote streams to their tiles as they land. */
  useEffect(() => {
    for (const [id, s] of Object.entries(remoteStreams)) {
      const el = videoRefs.current.get(id);
      if (el && s && el.srcObject !== s) el.srcObject = s;
    }
  }, [remoteStreams, requests]);

  async function act(entry: CallInEntry, action: "accept" | "decline" | "mute" | "unmute" | "remove") {
    const sid = streamIdRef.current;
    if (!sid) return;
    try {
      const tk = await token();
      const { request } = await actOnCallIn(sid, entry.id, action, tk);
      setRequests((prev) => sortCallInQueue([request, ...prev.filter((r) => r.id !== request.id)]));
      if (action === "remove") closePeer(entry.id);
    } catch {
      toast({ title: t("liveCallIns.actionFailed"), variant: "destructive" });
    }
  }

  const panel = isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/60" : "border-white/10 bg-[#0a0a0a]";
  const waiting = requests.filter((r) => r.status === "waiting");
  const onAir = requests.filter((r) => r.status === "accepted");
  const ghostBtn = "inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-xs font-bold transition hover:bg-white/10";
  const goldBtn = "inline-flex items-center gap-1.5 rounded-full bg-amber-400 px-3 py-1.5 text-xs font-bold text-black transition hover:scale-105";

  return (
    <section className={`rounded-3xl border p-5 ${panel}`} data-testid="callin-queue-panel">
      <h2 className="inline-flex items-center gap-2 text-lg font-black">
        <PhoneCall className="h-5 w-5 text-amber-400" /> {t("liveCallIns.queueTitle")}
      </h2>
      <p className="mt-1 text-sm opacity-60">{t("liveCallIns.queueIntro")}</p>
      <p className="mt-1 text-xs font-bold text-emerald-500">{t("liveCallIns.freeBadge")}</p>

      {!stream ? (
        <div className="mt-4 rounded-2xl border border-dashed border-white/15 p-4">
          <p className="text-sm font-bold">{t("liveCallIns.noStreamTitle")}</p>
          <p className="mt-1 text-sm opacity-60">{t("liveCallIns.noStreamBody")}</p>
        </div>
      ) : requests.filter((r) => r.status === "waiting" || r.status === "accepted").length === 0 ? (
        <p className="mt-4 text-sm opacity-60" data-testid="callin-queue-empty">{t("liveCallIns.queueEmpty")}</p>
      ) : (
        <div className="mt-4 space-y-5">
          {waiting.length > 0 && (
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider opacity-50">
                {t("liveCallIns.waitingHeading")} · {waiting.length}
              </h3>
              <ul className="mt-2 space-y-2">
                {waiting.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 p-3" data-testid="callin-queue-row">
                    <span className="text-sm font-bold">{r.fanName}</span>
                    <span className="flex gap-2">
                      <button type="button" onClick={() => void act(r, "accept")} className={goldBtn}>
                        <UserCheck className="h-3.5 w-3.5" /> {t("liveCallIns.acceptButton")}
                      </button>
                      <button type="button" onClick={() => void act(r, "decline")} className={ghostBtn}>
                        <UserX className="h-3.5 w-3.5" /> {t("liveCallIns.declineButton")}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {onAir.length > 0 && (
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider opacity-50">
                {t("liveCallIns.onAirHeading")} · {onAir.length}
              </h3>
              <ul className="mt-2 space-y-3">
                {onAir.map((r) => (
                  <li key={r.id} className="rounded-2xl border border-red-400/30 p-3" data-testid="callin-onair-row">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-sm font-bold">
                        {r.fanName}
                        {r.muted && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-400">
                            {t("liveCallIns.mutedBadge")}
                          </span>
                        )}
                      </span>
                      <span className="flex gap-2">
                        <button type="button" onClick={() => void act(r, r.muted ? "unmute" : "mute")} className={ghostBtn}>
                          {r.muted ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
                          {r.muted ? t("liveCallIns.unmuteSelf") : t("liveCallIns.muteSelf")}
                        </button>
                        <button type="button" onClick={() => void act(r, "remove")} className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-red-500">
                          <X className="h-3.5 w-3.5" /> {t("liveCallIns.removeButton")}
                        </button>
                      </span>
                    </div>
                    <div className="relative mt-2 aspect-video w-full overflow-hidden rounded-xl bg-black">
                      {remoteStreams[r.id] ? (
                        <video
                          ref={(el) => { videoRefs.current.set(r.id, el); }}
                          autoPlay playsInline muted={r.muted}
                          className="h-full w-full object-contain"
                          data-testid="callin-host-remote-video"
                        />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white/50">
                          <Loader2 className="h-5 w-5 animate-spin text-amber-400" /> {t("liveCallIns.hostConnecting")}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
