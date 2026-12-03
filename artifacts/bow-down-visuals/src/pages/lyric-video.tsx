import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useRef, useState } from "react";
import {
  Music4, Loader2, Sparkles, Upload, ListMusic, Type, SlidersHorizontal,
  Play, Download, AlertTriangle, Check, Minus, Plus, MonitorPlay, Smartphone,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import ShareMenu from "@/components/ShareMenu";
import { PublishToShowcase } from "@/components/PublishToShowcase";
import { useTranslation } from "react-i18next";
import {
  formatLyricTime,
  parseLyricTime,
  validateLineTiming,
  nudgeLine,
  countUnmatchedLines,
  STYLE_META,
  ALIGN_CREDITS,
  RENDER_CREDITS,
  type LyricVideoLine,
  type LyricVideoStyleKey,
  type LyricVideoAspect,
} from "@/lib/lyric-video";
import { LrcExportModal } from "@/components/song/LrcExportModal";
import { fromAlignedLines } from "@/lib/lrc";
import { AttributionToggle } from "@/components/AttributionToggle";

/* ─── Thy Cheat Code's AI Lyric Video Maker ───────────────────────────────
   Upload a song (or pick from your library) → paste lyrics → AI aligns
   every line to the audio with word-level karaoke timing → pick a style →
   server renders an animated lyric video (16:9 or 9:16).
   200 Visual Bucs to align, 500 Visual Bucs to render. Timing review is free. */

interface SongEntry {
  id: string;
  title: string;
  audio_url?: string;
}

interface AlignResponse {
  audioRef?: string;
  lines?: LyricVideoLine[];
  matchRate?: number;
  durationSec?: number | null;
  creditsRemaining?: number;
  error?: string;
  message?: string;
}

interface RenderJobResponse {
  jobId?: string;
  status?: "queued" | "processing" | "done" | "failed";
  outputUrl?: string | null;
  error?: string | null;
  message?: string;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

const ASPECTS: { key: LyricVideoAspect; label: string; icon: typeof MonitorPlay }[] = [
  { key: "16:9", label: "Widescreen 16:9", icon: MonitorPlay },
  { key: "9:16", label: "Vertical 9:16", icon: Smartphone },
];

export default function LyricVideo({ embedded }: { embedded?: boolean } = {}) {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  /* step 1: song */
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [songs, setSongs] = useState<SongEntry[]>([]);
  const [songsLoading, setSongsLoading] = useState(false);
  const [songsError, setSongsError] = useState(false);
  const [selectedSongId, setSelectedSongId] = useState<string>("");

  /* step 2: lyrics + alignment */
  const [lyrics, setLyrics] = useState("");
  const [aligning, setAligning] = useState(false);
  const [alignment, setAlignment] = useState<AlignResponse | null>(null);
  const [lines, setLines] = useState<LyricVideoLine[]>([]);

  /* step 3: style + render */
  const [style, setStyle] = useState<LyricVideoStyleKey>("gold-luxury");
  const [aspect, setAspect] = useState<LyricVideoAspect>("16:9");
  /* Virality: opt-in "Made with Bow Down Visuals" tag (paid export → opt-in). */
  const [attribution, setAttribution] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<RenderJobResponse | null>(null);
  const pollRef = useRef<number | null>(null);

  /* shared */
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  /* synced-lyrics export — reuses the aligned lines (no new charge) */
  const [lrcOpen, setLrcOpen] = useState(false);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  useEffect(() => {
    if (user) void loadSongs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  /* Authenticated fetch that routes SPENDING calls through the credit
     confirmation popup (Stack-50 Wave 3, A-18: align 200 and render
     500 are both in the credit-costs registry now). Free reads and the
     render-job poll must pass skipConfirm: true — the poll URL shares
     the render endpoint's prefix, so without it every poll would pop
     a confirmation. A cancelled confirmation resolves null. */
  async function authedFetch(
    url: string,
    init: RequestInit & { skipConfirm?: boolean },
  ): Promise<Response | null> {
    const token = await getAccessToken();
    return confirmedFetch(url, {
      ...init,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  function handlePaidFailure(res: Response, data: { error?: string | null }): boolean {
    if (res.status === 402 || data.error === "out_of_credits") {
      setOutOfCredits(true);
      refreshProfile();
      return true;
    }
    return false;
  }

  async function loadSongs() {
    setSongsLoading(true);
    try {
      const res = await authedFetch("/api/songs", { method: "GET", skipConfirm: true });
      if (!res) throw new Error(); // unreachable with skipConfirm, keeps TS happy
      const data = (await res.json().catch(() => ({}))) as { songs?: SongEntry[] };
      if (!res.ok || !Array.isArray(data.songs)) throw new Error();
      /* A failed load is NOT an empty library — the error state below
         keeps the "no songs" copy honest. Upload still works either way. */
      setSongs(data.songs);
      setSongsError(false);
    } catch {
      setSongsError(true);
    } finally {
      setSongsLoading(false);
    }
  }

  async function alignLyrics() {
    if (aligning || !user) return;
    if (!lyrics.trim()) {
      setError(t("lyricVideo.pasteLyricsFirst"));
      return;
    }
    if (!audioFile && !selectedSongId) {
      setError(t("lyricVideo.needAudioFirst"));
      return;
    }
    setAligning(true);
    setError(null);
    setOutOfCredits(false);
    setAlignment(null);
    setLines([]);
    setJob(null);
    setJobId(null);
    try {
      const form = new FormData();
      form.append("lyrics", lyrics);
      if (audioFile) form.append("audio", audioFile);
      else form.append("songId", selectedSongId);
      const res = await authedFetch("/api/lyric-video/align", {
        method: "POST",
        body: form,
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      const data = (await res.json().catch(() => ({}))) as AlignResponse;
      if (handlePaidFailure(res, data)) return;
      if (!res.ok || !Array.isArray(data.lines) || !data.audioRef) {
        throw new Error(apiErrorMessage(data, t("lyricVideo.alignFailed")));
      }
      setAlignment(data);
      setLines(data.lines);
      refreshProfile();
      setTimeout(() => {
        document.getElementById("lyric-timing")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 100);
    } catch (err) {
      setError(plainErrorText(err, t("lyricVideo.alignFailed")));
    } finally {
      setAligning(false);
    }
  }

  function updateLine(index: number, patch: Partial<LyricVideoLine>) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  function nudge(index: number, delta: number) {
    setLines((prev) => prev.map((l, i) => (i === index ? nudgeLine(l, delta) : l)));
  }

  async function renderVideo() {
    if (rendering || !user || !alignment?.audioRef) return;
    const bad = lines.map(validateLineTiming).find(Boolean);
    if (bad) {
      setError(bad);
      return;
    }
    setRendering(true);
    setError(null);
    setOutOfCredits(false);
    setJob(null);
    try {
      const res = await authedFetch("/api/lyric-video/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioRef: alignment.audioRef,
          lines,
          style,
          aspect,
          attribution,
        }),
      });
      if (!res) { setRendering(false); return; } // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as RenderJobResponse;
      if (handlePaidFailure(res, data)) return;
      if (!res.ok || !data.jobId) {
        throw new Error(apiErrorMessage(data, t("lyricVideo.renderStartFailed")));
      }
      setJobId(data.jobId);
      refreshProfile();
      pollRef.current = window.setInterval(() => void pollJob(data.jobId!), 4000);
      void pollJob(data.jobId!);
    } catch (err) {
      setError(plainErrorText(err, t("lyricVideo.renderStartFailed")));
      setRendering(false);
    }
  }

  async function pollJob(id: string) {
    try {
      const res = await authedFetch(`/api/lyric-video/render/${id}`, { method: "GET", skipConfirm: true });
      if (!res) return; // unreachable with skipConfirm, keeps TS happy
      const data = (await res.json().catch(() => ({}))) as RenderJobResponse;
      if (!res.ok) return;
      setJob(data);
      if (data.status === "done" || data.status === "failed") {
        if (pollRef.current) window.clearInterval(pollRef.current);
        pollRef.current = null;
        setRendering(false);
        refreshProfile();
        if (data.status === "failed") {
          setError(apiErrorMessage(data, t("lyricVideo.renderFailedRefunded")));
        }
      }
    } catch {
      /* keep polling */
    }
  }

  const unmatched = countUnmatchedLines(lines);
  const matchPct = alignment?.matchRate != null ? Math.round(alignment.matchRate * 100) : null;

  return (
    <div className={embedded ? "text-white" : "min-h-screen bg-black text-white"}>
      <main className={embedded ? "" : "mx-auto max-w-5xl px-4 pb-24 pt-10"}>
        {/* Hero (standalone page only; the shell provides it when embedded) */}
        {!embedded && (
        <div className="mb-8 text-center">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-widest text-primary">
            <Music4 className="h-3.5 w-3.5" /> {t("lyricVideo.badge")}
          </div>
          <h1 className="text-3xl font-black tracking-tight sm:text-4xl">
            {t("lyricVideo.titlePrefix")}<span className="text-primary">{t("lyricVideo.titleHighlight")}</span>
          </h1>
          <p className="mx-auto mt-3 max-w-2xl text-sm text-white/55">
            {t("lyricVideo.subtitle", { alignCredits: ALIGN_CREDITS, renderCredits: RENDER_CREDITS })}
          </p>
        </div>
        )}

        {outOfCredits && (
          <div className="mb-6"><OutOfCredits /></div>
        )}
        {error && (
          <div className="mb-6 flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* ── Step 1: song ── */}
        <section className={`mb-6 rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <h2 className="mb-4 flex items-center gap-2 text-lg font-bold">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/20 text-xs font-black text-primary">1</span>
            {t("lyricVideo.step1Title")}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center transition ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/70 hover:border-[#C9A84C]/70" : "border-white/15 bg-black/40 hover:border-primary/50"}`}>
              <Upload className="h-6 w-6 text-primary" />
              <span className="text-sm font-semibold">
                {audioFile ? audioFile.name : t("lyricVideo.uploadAudio")}
              </span>
              <span className="text-xs text-white/50">{t("lyricVideo.dragDropHint")}</span>
              <input
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  if (f && f.size > 25 * 1024 * 1024) {
                    setError(t("lyricVideo.errorAudioTooLarge", { defaultValue: "That audio file is over 25 MB — pick a smaller one." }));
                    e.target.value = "";
                    return;
                  }
                  setAudioFile(f);
                  setSelectedSongId("");
                }}
              />
            </label>
            <div className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <ListMusic className="h-4 w-4 text-primary" /> {t("lyricVideo.fromLibrary")}
              </div>
              {songsLoading ? (
                <div className="flex items-center gap-2 text-xs text-white/50">
                  <Loader2 className="h-4 w-4 animate-spin" /> {t("lyricVideo.loadingSongs")}
                </div>
              ) : songsError ? (
                <div className={`rounded-2xl border p-4 text-sm flex flex-wrap items-center gap-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
                  <span className="flex-1">{t("lyricVideo.songsLoadError", { defaultValue: "We couldn't load your song library — your songs are safe, this just couldn't reach them." })}</span>
                  <button
                    type="button"
                    onClick={() => void loadSongs()}
                    className="font-semibold text-primary hover:underline shrink-0"
                    data-testid="btn-retry-songs"
                  >
                    {t("lyricVideo.retryLoad", { defaultValue: "Try again" })}
                  </button>
                </div>
              ) : songs.length === 0 ? (
                <p className="text-xs text-white/50">{t("lyricVideo.noSongs")}</p>
              ) : (
                <select aria-label="Song"
                  value={selectedSongId}
                  onChange={(e) => {
                    setSelectedSongId(e.target.value);
                    setAudioFile(null);
                  }}
                  className={inputClass}
                >
                  <option value="">{t("lyricVideo.pickSong")}</option>
                  {songs.map((s) => (
                    <option key={s.id} value={s.id}>{s.title}</option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </section>

        {/* ── Step 2: lyrics ── */}
        <section className={`mb-6 rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <h2 className="mb-4 flex items-center gap-2 text-lg font-bold">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/20 text-xs font-black text-primary">2</span>
            {t("lyricVideo.step2Title")}
          </h2>
          <textarea aria-label={t("lyricVideo.lyricsPlaceholder")}
            value={lyrics}
            onChange={(e) => setLyrics(e.target.value)}
            rows={8}
            placeholder={t("lyricVideo.lyricsPlaceholder")}
            className={`${inputClass} font-mono leading-relaxed`}
          />
          <button
            onClick={alignLyrics}
            disabled={aligning || !user}
            className={`mt-4 inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold transition disabled:cursor-not-allowed ${!user && !aligning ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-primary text-black hover:brightness-110"}`}
          >
            {aligning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {aligning ? t("lyricVideo.listening") : t("lyricVideo.alignLyrics", { credits: ALIGN_CREDITS })}
          </button>
          <p className="mt-2 text-xs text-white/50">
            {t("lyricVideo.alignHint")}
          </p>
        </section>

        {/* ── Step 3: timing review ── */}
        {lines.length > 0 && (
          <section id="lyric-timing" data-min-stars="3" className={`mb-6 rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h2 className="mb-2 flex items-center gap-2 text-lg font-bold">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/20 text-xs font-black text-primary">3</span>
              {t("lyricVideo.step3Title")} <span className="text-xs font-normal text-white/50">{t("lyricVideo.freeBadge")}</span>
            </h2>
            {matchPct != null && (
              <p className="mb-4 text-sm text-white/55">
                {t("lyricVideo.matchedPrefix")}<span className="font-bold text-primary">{matchPct}%</span>{t("lyricVideo.matchedSuffix")}
                {unmatched > 0 && (
                  <span className="text-amber-300"> {t("lyricVideo.unmatchedLines", { count: unmatched })}</span>
                )}
              </p>
            )}
            <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
              {lines.map((line, i) => {
                const err = validateLineTiming(line);
                return (
                  <div
                    key={i}
                    className={`flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:items-center ${
                      line.matched ? (isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40") : "border-amber-400/40 bg-amber-400/5"
                    }`}
                  >
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono text-white/50">L{i + 1}</span>
                        {!line.matched && (
                          <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                            {t("lyricVideo.checkTiming")}
                          </span>
                        )}
                        {err && <span role="alert" className="text-[10px] text-red-300">{err}</span>}
                      </div>
                      <p className="mt-0.5 truncate text-sm">{line.text}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button aria-label={t("lyricVideo.shiftEarlier")}
                        onClick={() => nudge(i, -0.5)}
                        title={t("lyricVideo.shiftEarlier")}
                        className="rounded-lg border border-white/10 p-1.5 text-white/60 hover:border-primary/50 hover:text-primary"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <input
                        value={formatLyricTime(line.startSec)}
                        onChange={(e) => {
                          const v = parseLyricTime(e.target.value);
                          if (v != null) {
                            const delta = v - line.startSec;
                            updateLine(i, nudgeLine(line, delta));
                          }
                        }}
                        className="w-20 rounded-lg border border-white/10 bg-black/60 px-2 py-1.5 text-center font-mono text-xs text-white outline-none focus:border-primary/60"
                        aria-label={t("lyricVideo.lineStartTime", { n: i + 1 })}
                      />
                      <span className="text-white/50">→</span>
                      <input
                        value={formatLyricTime(line.endSec)}
                        onChange={(e) => {
                          const v = parseLyricTime(e.target.value);
                          if (v != null) updateLine(i, { endSec: Math.round(v * 100) / 100 });
                        }}
                        className="w-20 rounded-lg border border-white/10 bg-black/60 px-2 py-1.5 text-center font-mono text-xs text-white outline-none focus:border-primary/60"
                        aria-label={t("lyricVideo.lineEndTime", { n: i + 1 })}
                      />
                      <button aria-label={t("lyricVideo.shiftLater")}
                        onClick={() => nudge(i, 0.5)}
                        title={t("lyricVideo.shiftLater")}
                        className="rounded-lg border border-white/10 p-1.5 text-white/60 hover:border-primary/50 hover:text-primary"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <button
              onClick={() => setLrcOpen(true)}
              className="mt-4 inline-flex items-center gap-2 rounded-xl border border-primary/40 bg-primary/[0.06] px-5 py-2.5 text-sm font-bold text-primary transition hover:bg-primary/10"
            >
              <Download className="h-4 w-4" /> {t("lrcExport.downloadTimedLyrics")}
            </button>
          </section>
        )}

        {/* ── Step 4: style + render ── */}
        {lines.length > 0 && (
          <section className={`mb-6 rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <h2 className="mb-4 flex items-center gap-2 text-lg font-bold">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/20 text-xs font-black text-primary">4</span>
              {t("lyricVideo.step4Title")}
            </h2>

            <div data-min-stars="2" className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(Object.keys(STYLE_META) as LyricVideoStyleKey[]).map((key) => (
                <button
                  key={key}
                  onClick={() => setStyle(key)}
                  className={`overflow-hidden rounded-xl border text-left transition ${
                    style === key ? "border-primary ring-1 ring-primary/50" : "border-white/10 hover:border-white/25"
                  }`}
                >
                  <div className="h-16" style={{ background: STYLE_META[key].swatch }} />
                  <div className={`p-3 ${isLight ? "bg-[#F7ECD2]/80" : "bg-black/60"}`}>
                    <div className="flex items-center gap-1.5 text-sm font-bold">
                      {style === key && <Check className="h-3.5 w-3.5 text-primary" />}
                      {STYLE_META[key].label}
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-white/50">{STYLE_META[key].blurb}</div>
                  </div>
                </button>
              ))}
            </div>

            <div data-min-stars="2" className="mb-5 flex gap-2">
              {ASPECTS.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  onClick={() => setAspect(key)}
                  className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
                    aspect === key ? "border-primary bg-primary/10 text-primary" : "border-white/10 text-white/60 hover:border-white/25"
                  }`}
                >
                  <Icon className="h-4 w-4" /> {label}
                </button>
              ))}
            </div>

            {/* Attribution — the virality playbook, opt-in for paid exports */}
            <div className="mb-4">
              <AttributionToggle checked={attribution} onChange={setAttribution} disabled={rendering} />
            </div>

            <button
              onClick={renderVideo}
              disabled={rendering || !user}
              className={`inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold transition disabled:cursor-not-allowed ${!user && !rendering ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-primary text-black hover:brightness-110"}`}
            >
              {rendering ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              {rendering ? t("lyricVideo.rendering") : t("lyricVideo.renderButton", { credits: RENDER_CREDITS })}
            </button>
            <p className="mt-2 flex items-center gap-1.5 text-xs text-white/50">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {t("lyricVideo.renderHint")}
            </p>

            {job && (
              <div className={`mt-5 rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                {job.status === "done" && job.outputUrl ? (
                  <div>
                    <div className="mb-3 flex items-center gap-2 text-sm font-bold text-emerald-300">
                      <Check className="h-4 w-4" /> {t("lyricVideo.videoReady")}
                    </div>
                    <video src={job.outputUrl} controls className="w-full rounded-xl border border-white/10" />
                    <a
                      href={job.outputUrl}
                      download
                      className="mt-3 inline-flex items-center gap-2 rounded-xl border border-primary/40 px-4 py-2 text-sm font-semibold text-primary transition hover:bg-primary/10"
                    >
                      <Download className="h-4 w-4" /> {t("lyricVideo.downloadMp4")}
                    </a>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <div className="flex-1 min-w-[140px]" data-testid="btn-lyric-share">
                        <ShareMenu
                          getToken={getAccessToken}
                          shareUrl={job.outputUrl}
                          text="My new lyric video — made with Bow Down Visuals"
                          contentType="video"
                        />
                      </div>
                      <div className="flex-1 min-w-[140px] flex" data-testid="btn-lyric-showcase">
                        <PublishToShowcase
                          mediaType="video"
                          mediaUrl={job.outputUrl}
                          defaultTitle="My lyric video"
                        />
                      </div>
                    </div>
                  </div>
                ) : job.status === "failed" ? (
                  <div className="flex items-center gap-2 text-sm text-red-300">
                    <AlertTriangle className="h-4 w-4" /> {job.error || t("lyricVideo.renderFailedRefunded")}
                  </div>
                ) : (
                  <div className="flex items-center gap-3 text-sm text-white/60">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    {job.status === "queued" ? t("lyricVideo.queued") : t("lyricVideo.renderingStatus")}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {!user && (
          <p className="text-center text-sm text-white/50">
            <Type className="mr-1 inline h-4 w-4" /> {t("lyricVideo.signInPrompt")}
          </p>
        )}

        <LrcExportModal
          open={lrcOpen}
          onClose={() => setLrcOpen(false)}
          source={
            alignment?.audioRef
              ? {
                  audioUrl: alignment.audioRef,
                  title: songs.find((s) => s.id === selectedSongId)?.title ?? "Untitled Song",
                  lyrics,
                  timedLines: fromAlignedLines(lines),
                }
              : null
          }
        />
      </main>

    </div>
  );
}
