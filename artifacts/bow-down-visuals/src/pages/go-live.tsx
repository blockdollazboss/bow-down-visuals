import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { CreationFinale } from "@/components/player/CreationFinale";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  Radio, Square, Loader2, CheckCircle2, AlertTriangle, CalendarPlus,
  Trash2, ArrowLeft, Bell, BellOff, Clock, Gamepad2, Crown,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { usePageTitle } from "@/hooks/use-page-title";
import { StageRooms } from "@/components/trust/StageRooms";
import { SectionBoundary } from "@/components/SectionBoundary";

/* ─── Go Live — Discord stream dashboard ──────────────────────────────────
   The user's community hub is their Discord server (they stream via Go Live).
   This page is mission control:
   - Stream title + game/content input
   - "Announce to Discord" (posts a rich gold LIVE NOW embed via webhook)
   - "End Stream" (posts a stream-ended embed, optional VOD link)
   - Schedule upcoming streams + see recent history
   Posting is pure integration (one outbound HTTP call, no AI compute) so it
   is FREE under the pricing rule. The site never touches Discord voice/video
   — the user still hits Go Live in Discord itself; this handles the hype. */

interface DiscordStatus {
  configured: boolean;
  channel_name: string | null;
  mention_everyone: boolean;
  crypto_ready: boolean;
}

interface Stream {
  id: string;
  title: string;
  game: string | null;
  status: "scheduled" | "live" | "ended";
  scheduled_for: string | null;
  started_at: string | null;
  ended_at: string | null;
  vod_url: string | null;
}

/* The four off-console tab roots ride lazy doors (site-perf,
   stack1300): /go-live renders one tab at a time and the
   default is the broadcast console, whose panel stack renders
   together and stays static. The shows finder, Discord bot
   setup, gamers hub (three sibling pages) and the stream
   copilot section fetch on first tab selection and are cached
   for later switches. The in-file GoLiveMain tab stays in the
   page chunk. */
const ShowFinder = lazy(() => import("@/components/go-live/ShowFinder"));
const DiscordBotSetup = lazy(() => import("@/pages/discord-bot"));
const GamersHub = lazy(() => import("@/pages/gamers"));
const StreamCopilotSection = lazy(() => import("@/components/go-live/StreamCopilotSection"));

/* The tab stage's loading frame: gold spinner — a tab switch
   reads as "opening", never a blank hole. */
function LiveTabFallback() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-[240px] items-center justify-center gap-3 text-white/50" role="status">
      <Loader2 className="h-5 w-5 animate-spin text-[#d4a017]" />
      <span className="text-sm">{t("common.loading")}</span>
    </div>
  );
}
import BroadcastStudio from "@/components/go-live/BroadcastStudio";
import BroadcastChannelsPanel from "@/components/go-live/BroadcastChannelsPanel";
import { SongRequestDesk } from "@/components/live/SongRequests";
import GuestPanel from "@/components/go-live/GuestPanel";
import CallInQueuePanel from "@/components/go-live/CallInQueuePanel";
import LiveBattlesPanel from "@/components/live/LiveBattlesPanel";
import DestinationKeysPanel from "@/components/reach/DestinationKeysPanel";
import IngestKeyPanel from "@/components/reach/IngestKeyPanel";
import LoyaltySettingsPanel from "@/components/reach/LoyaltySettingsPanel";

type LiveTab = "broadcast" | "golive" | "shows" | "discord" | "gamers" | "copilot";

function GoLiveMain() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  usePageTitle(t("goLive.pageTitle"), t("goLive.pageDescription"));
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const [status, setStatus] = useState<DiscordStatus | null>(null);
  const [streams, setStreams] = useState<Stream[]>([]);
  /* Streams load state (mirrors broadcast.tsx's channelsState): the
     schedule used to have NO loading/error state at all — the "No
     streams scheduled yet" panel rendered during load AND on failure,
     so a creator with scheduled streams could double-schedule. */
  const [streamsState, setStreamsState] = useState<"loading" | "ready" | "error">("loading");
  const [title, setTitle] = useState("");
  const [game, setGame] = useState("");
  const [vodUrl, setVodUrl] = useState("");
  const [mentionEveryone, setMentionEveryone] = useState(false);
  const [announcing, setAnnouncing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [schedTitle, setSchedTitle] = useState("");
  const [schedGame, setSchedGame] = useState("");
  const [schedWhen, setSchedWhen] = useState("");
  const [scheduling, setScheduling] = useState(false);

  const authed = useCallback(async (): Promise<Record<string, string>> => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [getAccessToken]);

  const load = useCallback(async () => {
    /* Per-source settle (S27-44): Discord status and the stream list
       are independent — a rejected fetch for one must not discard the
       other (the old Promise.all had no rejection handling at all, so
       one network failure killed both). */
    let headers: Record<string, string>;
    try {
      headers = await authed();
    } catch {
      return;
    }
    const loadStatus = async () => {
      const sRes = await fetch("/api/discord/status", { headers });
      if (sRes.ok) {
        const s: DiscordStatus = await sRes.json();
        setStatus(s);
        setMentionEveryone(s.mention_everyone);
      }
    };
    const loadStreams = async () => {
      try {
        const stRes = await fetch("/api/discord/streams", { headers });
        if (!stRes.ok) throw new Error("streams load failed");
        const d = await stRes.json();
        setStreams(d.streams ?? []);
        setStreamsState("ready");
      } catch {
        /* Empty-lie fix: a failed load is NOT "no streams scheduled" —
           keep whatever is on screen and raise the honest error state. */
        setStreamsState("error");
      }
    };
    await Promise.allSettled([loadStatus(), loadStreams()]);
  }, [authed]);

  useEffect(() => { load(); }, [load]);

  const liveStream = streams.find((s) => s.status === "live") ?? null;
  const upcoming = streams.filter((s) => s.status === "scheduled");
  const recent = streams.filter((s) => s.status === "ended").slice(0, 5);

  async function announce(kind: "live" | "ended" | "video", extra: Record<string, string> = {}) {
    const headers = await authed();
    const res = await fetch("/api/discord/announce", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        kind,
        title: extra.title || title || t("goLive.untitledStream"),
        game: game || undefined,
        mention_everyone: mentionEveryone,
        ...extra,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(apiErrorMessage(data, t("goLive.failedToPostDiscord")));
    return data;
  }

  async function handleGoLive() {
    if (!title.trim()) {
      toast({ title: t("goLive.titleRequiredTitle"), description: t("goLive.titleRequiredDesc"), variant: "destructive" });
      return;
    }
    setAnnouncing(true);
    try {
      await announce("live");
      toast({ title: t("goLive.liveToastTitle"), description: t("goLive.liveToastDesc") });
      setTitle("");
      setGame("");
      await load();
    } catch (e) {
      toast({ title: t("goLive.couldntAnnounceTitle"), description: plainErrorText(e, t("goLive.tryAgain")), variant: "destructive" });
    } finally {
      setAnnouncing(false);
    }
  }

  async function handleEndStream() {
    setEnding(true);
    try {
      await announce("ended", {
        title: liveStream?.title || title || t("goLive.streamFallback"),
        ...(vodUrl.trim() ? { vod_url: vodUrl.trim() } : {}),
      });
      toast({ title: t("goLive.streamWrappedTitle"), description: t("goLive.streamWrappedDesc") });
      setVodUrl("");
      await load();
    } catch (e) {
      toast({ title: t("goLive.couldntSignoffTitle"), description: plainErrorText(e, t("goLive.tryAgain")), variant: "destructive" });
    } finally {
      setEnding(false);
    }
  }

  async function handleSchedule() {
    if (!schedTitle.trim()) {
      toast({ title: t("goLive.nameStreamTitle"), description: t("goLive.nameStreamDesc"), variant: "destructive" });
      return;
    }
    setScheduling(true);
    try {
      const headers = await authed();
      const res = await fetch("/api/discord/streams", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          title: schedTitle.trim(),
          game: schedGame.trim() || undefined,
          scheduled_for: schedWhen ? new Date(schedWhen).toISOString() : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, t("goLive.couldntScheduleError")));
      toast({ title: t("goLive.scheduledTitle"), description: t("goLive.scheduledDesc") });
      setSchedTitle(""); setSchedGame(""); setSchedWhen("");
      await load();
    } catch (e) {
      toast({ title: t("goLive.couldntScheduleTitle"), description: plainErrorText(e, t("goLive.tryAgain")), variant: "destructive" });
    } finally {
      setScheduling(false);
    }
  }

  async function handleDeleteStream(id: string) {
    const headers = await authed();
    await fetch(`/api/discord/streams/${id}`, { method: "DELETE", headers });
    await load();
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="relative max-w-4xl mx-auto px-5 md:px-8 py-10 space-y-8">
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center" aria-hidden="true">
          <div className="h-[240px] w-[520px] rounded-full bg-yellow-600/10 blur-[110px]" />
        </div>
        <Link href="/dashboard" className="relative inline-flex items-center gap-1.5 text-white/50 hover:text-white text-sm transition-colors">
          <ArrowLeft className="h-4 w-4" /> {t("goLive.backToDashboard")}
        </Link>

        <div className="relative">
          <p className={`mb-3 inline-flex items-center gap-1.5 rounded-full border border-[#d4a017]/40 bg-[#d4a017]/10 px-3 py-1 text-[11px] font-black uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#fbbf24]"}`}>
            <Radio className="h-3 w-3" aria-hidden="true" /> {t("goLive.kicker", { defaultValue: "Stream mission control" })}
          </p>
          <h1 className="font-display text-3xl md:text-4xl font-black tracking-tight">
            {isLight ? (
              <span className="text-[#7A5A12]">{t("goLive.pageTitle")}</span>
            ) : (
              <span className="bg-gradient-to-r from-amber-200 via-yellow-400 to-amber-200 bg-clip-text text-transparent">{t("goLive.pageTitle")}</span>
            )}
          </h1>
          <p className="text-white/50 text-sm mt-2 max-w-xl">
            {t("goLive.hypeBefore")}<span className="text-amber-300 font-semibold">{t("goLive.hypeFree")}</span>{t("goLive.hypeAfter")}
          </p>
        </div>

        {status && !status.configured && (
          <SectionBoundary name="go-live-setup-warning">
            <div className="relative rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-4 flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-300 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-bold text-amber-200">{t("goLive.noWebhookTitle")}</p>
                <p className="text-white/50 mt-1">
                  {t("goLive.webhookHelpBefore")}<Link href="/settings" className="text-amber-300 underline underline-offset-2">{t("goLive.webhookHelpLink")}</Link>{t("goLive.webhookHelpAfter")}
                </p>
              </div>
            </div>
          </SectionBoundary>
        )}

        {/* ── Announce panel ── */}
        <SectionBoundary name="go-live-announce">
        <section className="relative rounded-2xl border border-white/10 bg-[#0a0a0a] p-5 md:p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className={`flex items-center gap-1.5 text-xs font-black uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#fbbf24]"}`}>
                <Radio className="h-3.5 w-3.5" />
                {t("goLive.streamAnnouncement")}
              </p>
              <h2 className="text-lg font-black mt-1">{t("goLive.streamAnnouncementTitle", { defaultValue: "Announce your stream" })}</h2>
            </div>
            {liveStream && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-red-400 bg-red-500/10 border border-red-500/30 rounded-full px-3 py-1">
                <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" /> {t("goLive.liveBadge", { title: liveStream.title })}
              </span>
            )}
          </div>

          <div className="grid md:grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-bold text-white/60 uppercase tracking-wider">{t("goLive.streamTitleLabel")}</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("goLive.streamTitlePlaceholder")} aria-label={t("goLive.streamTitlePlaceholder")}
                className="mt-1.5 w-full rounded-xl bg-black/60 border border-white/10 px-4 py-2.5 text-sm placeholder:text-white/50 focus:outline-none focus:border-amber-400/60 focus-visible:ring-2 focus-visible:ring-amber-400/60"
                data-testid="input-stream-title"
              />
            </label>
            <label className="block">
              <span className="text-xs font-bold text-white/60 uppercase tracking-wider">{t("goLive.gameLabel")}</span>
              <div className="relative mt-1.5">
                <Gamepad2 className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-white/50" />
                <input
                  value={game}
                  onChange={(e) => setGame(e.target.value)}
                  placeholder={t("goLive.gamePlaceholder")} aria-label={t("goLive.gamePlaceholder")}
                  className="w-full rounded-xl bg-black/60 border border-white/10 pl-10 pr-4 py-2.5 text-sm placeholder:text-white/50 focus:outline-none focus:border-amber-400/60 focus-visible:ring-2 focus-visible:ring-amber-400/60"
                  data-testid="input-stream-game"
                />
              </div>
            </label>
          </div>

          {/* Not a <label>: the switch is a <button>, and nesting it in a
              label made label-text clicks double-fire the toggle. */}
          <div className="flex items-center gap-2.5 text-sm text-white/70 select-none">
            <button
              type="button"
              role="switch"
              aria-checked={mentionEveryone}
              aria-label={t("goLive.pingEveryoneAria", { defaultValue: "Ping @everyone" })}
              onClick={() => setMentionEveryone((v) => !v)}
              className={`w-10 h-6 rounded-full transition-colors relative bdv-touch-switch ${mentionEveryone ? "bg-amber-400" : "bg-white/10"}`}
              data-testid="toggle-mention-everyone"
            >
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-black transition-all ${mentionEveryone ? "left-[18px]" : "left-0.5"}`} />
            </button>
            {mentionEveryone ? <Bell className="h-4 w-4 text-amber-300" /> : <BellOff className="h-4 w-4 text-white/50" />}
            {t("goLive.pingBefore")}<span className="font-mono font-bold text-amber-200">@everyone</span>{t("goLive.pingAfter")}
          </div>

          <div className="flex flex-wrap gap-3">
            <Button
              onClick={handleGoLive}
              disabled={announcing || !status?.configured}
              className="gold-glow gap-2 bg-gradient-to-r from-[#fbbf24] to-[#d4a017] text-black font-bold hover:brightness-110"
              data-testid="btn-announce-live"
            >
              {announcing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radio className="h-4 w-4" />}
              {t("goLive.announceButton")}
            </Button>
            <div className="flex gap-2 flex-1 min-w-[240px]">
              <input
                value={vodUrl}
                onChange={(e) => setVodUrl(e.target.value)}
                placeholder={t("goLive.vodPlaceholder")}
                className="flex-1 rounded-xl bg-black/60 border border-white/10 px-4 py-2 text-sm placeholder:text-white/50 focus:outline-none focus:border-amber-400/60 focus-visible:ring-2 focus-visible:ring-amber-400/60"
                aria-label={t("goLive.vodPlaceholder")}
                data-testid="input-vod-url"
              />
              <Button
                onClick={handleEndStream}
                disabled={ending || !status?.configured}
                variant="outline"
                className="gap-2 border-white/15"
                data-testid="btn-end-stream"
              >
                {ending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />}
                {t("goLive.endStreamButton")}
              </Button>
            </div>
          </div>
          <p className="text-[11px] text-white/50">
            {t("goLive.announceNote")}
          </p>
        </section>
        </SectionBoundary>

        {/* ── Schedule ── */}
        <SectionBoundary name="go-live-schedule">
        <section className="relative rounded-2xl border border-white/10 bg-[#0a0a0a] p-5 md:p-6 space-y-4">
          <div>
            <p className={`flex items-center gap-1.5 text-xs font-black uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#fbbf24]"}`}>
              <CalendarPlus className="h-3.5 w-3.5" />
              {t("goLive.scheduleStreamKicker", { defaultValue: "Plan ahead" })}
            </p>
            <h2 className="text-lg font-black mt-1">{t("goLive.scheduleStreamTitle")}</h2>
          </div>
          <div className="grid md:grid-cols-3 gap-3">
            <input
              value={schedTitle}
              onChange={(e) => setSchedTitle(e.target.value)}
              placeholder={t("goLive.schedTitlePlaceholder")}
              aria-label={t("goLive.schedTitlePlaceholder")}
              className="rounded-xl bg-black/60 border border-white/10 px-4 py-2.5 text-sm placeholder:text-white/50 focus:outline-none focus:border-amber-400/60 focus-visible:ring-2 focus-visible:ring-amber-400/60"
              data-testid="input-sched-title"
            />
            <input
              value={schedGame}
              onChange={(e) => setSchedGame(e.target.value)}
              placeholder={t("goLive.schedGamePlaceholder")}
              aria-label={t("goLive.schedGamePlaceholder")}
              className="rounded-xl bg-black/60 border border-white/10 px-4 py-2.5 text-sm placeholder:text-white/50 focus:outline-none focus:border-amber-400/60 focus-visible:ring-2 focus-visible:ring-amber-400/60"
              data-testid="input-sched-game"
            />
            <input
              type="datetime-local"
              value={schedWhen}
              onChange={(e) => setSchedWhen(e.target.value)}
              className="rounded-xl bg-black/60 border border-white/10 px-4 py-2.5 text-sm text-white/70 focus:outline-none focus:border-amber-400/60 focus-visible:ring-2 focus-visible:ring-amber-400/60 [color-scheme:dark]"
              aria-label={t("goLive.schedWhenLabel", { defaultValue: "Stream date and time" })}
              data-testid="input-sched-when"
            />
          </div>
          <Button onClick={handleSchedule} disabled={scheduling} variant="outline" className="gap-2 border-amber-400/30 text-amber-200" data-testid="btn-schedule">
            {scheduling ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarPlus className="h-4 w-4" />}
            {t("goLive.scheduleButton")}
          </Button>

          {streamsState === "loading" ? (
            <div className="flex items-center gap-2 pt-2 text-sm text-white/50" data-testid="go-live-streams-loading">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("goLive.streamsLoading")}
            </div>
          ) : streamsState === "error" && upcoming.length === 0 ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/[0.04] px-4 py-6 text-center" data-testid="go-live-streams-load-error">
              <p className="text-sm text-red-300">{t("goLive.streamsLoadError")}</p>
              <button type="button" onClick={() => void load()}
                className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3.5 py-1.5 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10">
                {t("goLive.streamsRetry")}
              </button>
            </div>
          ) : upcoming.length > 0 ? (
            <div className="space-y-2 pt-2">
              <p className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("goLive.upcoming")}</p>
              {streamsState === "error" && (
                <p className="flex flex-wrap items-center gap-2 text-sm text-red-300" data-testid="go-live-streams-reload-error">
                  {t("goLive.streamsLoadError")}
                  <button type="button" onClick={() => void load()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3 py-1 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10">
                    {t("goLive.streamsRetry")}
                  </button>
                </p>
              )}
              {upcoming.map((s) => (
                <SectionBoundary key={s.id} name="go-live-upcoming-stream" variant="compact">
                <div className="flex items-center justify-between rounded-xl border border-amber-400/20 bg-amber-400/[0.04] px-4 py-3 transition hover:border-amber-400/40">
                  <div className="min-w-0">
                    <p className="font-bold text-sm truncate">{s.title}</p>
                    <p className="text-xs text-white/50 flex items-center gap-1.5 mt-0.5">
                      <Clock className="h-3 w-3" />
                      {s.scheduled_for ? new Date(s.scheduled_for).toLocaleString() : t("goLive.noDateSet")}
                      {s.game && <span className="text-white/50">· {s.game}</span>}
                    </p>
                  </div>
                  <button
                    onClick={() => handleDeleteStream(s.id)}
                    className="text-white/50 hover:text-red-400 transition-colors p-1.5"
                    aria-label={t("goLive.cancelStreamAria", { title: s.title })}
                    data-testid={`btn-cancel-stream-${s.id}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                </SectionBoundary>
              ))}
            </div>
          ) : (
            <div className={`rounded-xl border border-dashed px-4 py-8 text-center ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/70" : "border-white/15 bg-black/40"}`}>
              <CalendarPlus className="h-8 w-8 text-[#fbbf24]/50 mx-auto mb-2" />
              <p className="text-sm font-bold text-white/70">{t("goLive.noUpcomingTitle", { defaultValue: "No streams scheduled yet" })}</p>
              <p className="text-xs text-white/50 mt-1 max-w-xs mx-auto">{t("goLive.noUpcomingDesc", { defaultValue: "Set a date above and your next stream will show up here." })}</p>
            </div>
          )}
        </section>
        </SectionBoundary>

        {/* ── Recent ── */}
        {recent.length > 0 && (
          <SectionBoundary name="go-live-recent">
          <section className="relative rounded-2xl border border-white/10 bg-[#0a0a0a] p-5 md:p-6 space-y-3">
            <div>
              <p className={`flex items-center gap-1.5 text-xs font-black uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#fbbf24]"}`}>
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t("goLive.recentStreamsKicker", { defaultValue: "History" })}
              </p>
              <h2 className="text-lg font-black mt-1">{t("goLive.recentStreams")}</h2>
            </div>
            {recent.map((s) => (
              <SectionBoundary key={s.id} name="go-live-recent-stream" variant="compact">
              <div className={`flex items-center justify-between rounded-xl border px-4 py-3 transition ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 hover:border-[#C9A84C]/50" : "border-white/5 bg-black/40 hover:border-white/15"}`}>
                <div className="min-w-0">
                  <p className="font-bold text-sm truncate">{s.title}</p>
                  <p className="text-xs text-white/50 mt-0.5">
                    {s.ended_at ? new Date(s.ended_at).toLocaleDateString() : ""}
                    {s.game && <span className="text-white/50"> · {s.game}</span>}
                  </p>
                </div>
                {s.vod_url && (
                  <a href={s.vod_url} target="_blank" rel="noopener noreferrer" className="text-xs text-amber-300 underline underline-offset-2 shrink-0 ml-3 hover:text-amber-200">
                    {t("goLive.watchVod")}
                  </a>
                )}
              </div>
              </SectionBoundary>
            ))}
          </section>
          </SectionBoundary>
        )}
      </div>
    </div>
  );
}

/* ─── Tabbed wrapper ─── */
export default function GoLive() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const [, setLocation] = useLocation();
  /* Phase 2 bookmark shim: Live Shopping is a real route now —
     old /go-live?tab=shopping bookmarks land there. */
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("tab") === "shopping") {
        params.delete("tab");
        const qs = params.toString();
        setLocation(qs ? `/live-shopping?${qs}` : "/live-shopping", { replace: true });
      }
    } catch { /* non-browser — ignore */ }
  }, [setLocation]);
  const [tab, setTab] = useState<LiveTab>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("tab");
      if (q === "golive" || q === "shows" || q === "discord" || q === "gamers" || q === "copilot") return q;
    } catch { /* non-browser — ignore */ }
    return "broadcast";
  });

  const TABS: Array<{ key: LiveTab; label: string }> = [
    { key: "broadcast", label: t("goLive.tabBroadcast", { defaultValue: "Broadcast" }) },
    { key: "golive", label: t("goLive.tabGoLive", { defaultValue: "Go Live" }) },
    { key: "shows", label: t("goLive.tabShows", { defaultValue: "Shows" }) },
    { key: "discord", label: t("goLive.tabDiscord", { defaultValue: "Discord" }) },
    { key: "gamers", label: t("goLive.tabGamers", { defaultValue: "Gamers" }) },
    { key: "copilot", label: t("goLive.tabCopilot", { defaultValue: "Stream Copilot" }) },
  ];

  /* Tab-pattern keyboard support: roving tabindex + Arrow/Home/End
     with automatic activation, matching the Create hub's tablist. */
  const tabRefs = useRef<Partial<Record<LiveTab, HTMLButtonElement | null>>>({});
  function onTablistKeyDown(e: React.KeyboardEvent) {
    const idx = TABS.findIndex((tb) => tb.key === tab);
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") nextIdx = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const next = TABS[nextIdx]!;
    setTab(next.key);
    tabRefs.current[next.key]?.focus();
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-5xl px-4 pt-8">
        <div className="flex flex-wrap justify-center gap-2 border-b border-white/[0.08] pb-4" role="tablist" aria-label={t("goLive.pageTitle")} onKeyDown={onTablistKeyDown}>
          {TABS.map(({ key, label }) => (
            <button
              key={key}
              ref={(el) => { tabRefs.current[key] = el; }}
              id={`golive-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={tab === key}
              aria-controls="golive-panel"
              tabIndex={tab === key ? 0 : -1}
              onClick={() => setTab(key)}
              className={`rounded-xl px-5 py-2.5 text-sm font-bold transition ${
                tab === key
                  ? "bg-gradient-to-br from-[#f7dd7f] to-[#C9A84C] text-black"
                  : "text-white/50 hover:text-white/80 border border-white/10"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {/* ── The World — the King's Plaza lives here in the Go Live hub:
          one open world where everybody gathers on the plaza and in
          the palace together (and a live stream takes the big screen
          while it's on). ── */}
      <div className="mx-auto max-w-5xl px-4 pt-4">
        <SectionBoundary name="go-live-world-entry">
        <Link
          href="/world"
          className={`group flex flex-wrap items-center gap-3 rounded-2xl border px-5 py-4 transition hover:border-[#d4af37]/70 ${
            isLight
              ? "border-[#C9A84C]/40 bg-gradient-to-r from-[#FCF7EA] to-[#F4E7C3]"
              : "border-[#d4af37]/40 bg-gradient-to-r from-[#d4af37]/[0.13] via-[#0a0908] to-[#0a0908]"
          }`}
          data-testid="world-entry"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full border border-[#d4af37]/50 bg-[#d4af37]/10">
            <Crown className="h-5 w-5 text-[#d4af37]" />
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block text-base font-black tracking-wide ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
              The World — step into the King's Plaza
            </span>
            <span className={`block text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              An open world, everybody in it together: arrive on the King's Plaza, walk the palace and its districts, watch the big screen, talk by proximity. Works on this screen — and in a VR headset if you've got one.
            </span>
          </span>
          <span className="rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition group-hover:scale-105">
            Enter the World
          </span>
        </Link>
        </SectionBoundary>
      </div>
      <div id="golive-panel" role="tabpanel" aria-labelledby={`golive-tab-${tab}`} tabIndex={0}>
        <Suspense fallback={<LiveTabFallback />}>
          <SectionBoundary key={tab} name={`go-live-tab-${tab}`}>
          {tab === "broadcast" ? <><SectionBoundary name="go-live-broadcast-studio"><BroadcastStudio /></SectionBoundary><SectionBoundary name="go-live-broadcast-channels"><BroadcastChannelsPanel /></SectionBoundary><SectionBoundary name="go-live-song-requests"><SongRequestDesk /></SectionBoundary><SectionBoundary name="go-live-guest-panel"><GuestPanel /></SectionBoundary><SectionBoundary name="go-live-callin-queue"><CallInQueuePanel /></SectionBoundary><SectionBoundary name="go-live-battles"><LiveBattlesPanel showMine /></SectionBoundary><SectionBoundary name="go-live-ingest-keys"><IngestKeyPanel /></SectionBoundary><SectionBoundary name="go-live-destination-keys"><DestinationKeysPanel /></SectionBoundary><SectionBoundary name="go-live-loyalty-settings"><LoyaltySettingsPanel /></SectionBoundary></> : tab === "golive" ? <GoLiveMain /> : tab === "shows" ? <ShowFinder /> : tab === "discord" ? <DiscordBotSetup /> : tab === "gamers" ? <GamersHub /> : <StreamCopilotSection />}
          </SectionBoundary>
        </Suspense>
      </div>
      <div className="mt-6">
        <SectionBoundary name="go-live-stage-rooms">
          <StageRooms />
        </SectionBoundary>
      </div>

      {/* Rank 6a: every creation ends in the Get Paid finale. */}
      <SectionBoundary name="go-live-finale">
        <CreationFinale surfaceId="go-live" />
      </SectionBoundary>
    </div>
  );
}
