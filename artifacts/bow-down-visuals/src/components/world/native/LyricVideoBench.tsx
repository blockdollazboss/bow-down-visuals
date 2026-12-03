/**
 * LyricVideoBench — the Lyric Video maker's native bench at
 * the Song Desk (Stack-50 world-tools, census item 5),
 * stacked under the desk's CreateDeskPanel with the other
 * song benches.
 *
 * The /lyric-video page's own flow on its own rails
 * (lib/world/lyric-video-bench.ts over lib/lyric-video):
 * pick a song from your library or upload the audio, paste
 * the lyrics, and Align — confirmed through confirmedFetch
 * at the registry's 200 — syncs every line word-by-word.
 * The timing review is the page's own editor (nudge, start
 * and end times, the free .lrc export riding the same
 * modal), then a style and shape, and Render — confirmed at
 * the page's own 500 figure — builds the finished video on
 * the page's job rail; it plays and downloads here. The
 * core never leaves the room. A failed render refunds
 * server-side, in the page's own words.
 *
 * Copy rides the page's lyricVideo.* strings for every
 * shared step; the desk's own title lines live under
 * worldLyricVideoBench.*.
 */
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle, Check, Download, ListMusic, Loader2, Minus,
  MonitorPlay, Music4, Play, Plus, SlidersHorizontal, Smartphone,
  Sparkles, Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { AttributionToggle } from "@/components/AttributionToggle";
import { LrcExportModal } from "@/components/song/LrcExportModal";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import { fromAlignedLines } from "@/lib/lrc";
import {
  STYLE_META,
  countUnmatchedLines,
  formatLyricTime,
  nudgeLine,
  parseLyricTime,
  validateLineTiming,
  type LyricVideoAspect,
  type LyricVideoLine,
  type LyricVideoStyleKey,
} from "@/lib/lyric-video";
import {
  WORLD_LYRIC_ALIGN_COST,
  WORLD_LYRIC_ALIGN_PATH,
  WORLD_LYRIC_MAX_AUDIO_BYTES,
  WORLD_LYRIC_RENDER_COST,
  WORLD_LYRIC_RENDER_FEATURE,
  WORLD_LYRIC_RENDER_PATH,
  WORLD_LYRIC_RENDER_POLL_MS,
  WORLD_LYRIC_SONGS_PATH,
  buildLyricRenderBody,
  firstLyricTimingError,
  isLyricPaidFailure,
  parseLyricAlign,
  parseLyricRenderJob,
  parseLyricSongs,
  worldLyricRenderJobPath,
  type LyricAlignResult,
  type LyricRenderJob,
  type LyricSongEntry,
} from "@/lib/world/lyric-video-bench";
import { deskInputCls, useDeskAuthHeaders } from "./CreateDeskLeaf";

const ASPECTS: { key: LyricVideoAspect; label: string; icon: typeof MonitorPlay }[] = [
  { key: "16:9", label: "Widescreen 16:9", icon: MonitorPlay },
  { key: "9:16", label: "Vertical 9:16", icon: Smartphone },
];

export function LyricVideoBench({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const authHeaders = useDeskAuthHeaders();

  /* step 1: song */
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [songs, setSongs] = useState<LyricSongEntry[]>([]);
  const [songsLoading, setSongsLoading] = useState(false);
  const [songsError, setSongsError] = useState(false);
  const [selectedSongId, setSelectedSongId] = useState<string>("");

  /* step 2: lyrics + alignment */
  const [lyrics, setLyrics] = useState("");
  const [aligning, setAligning] = useState(false);
  const [alignment, setAlignment] = useState<LyricAlignResult | null>(null);
  const [lines, setLines] = useState<LyricVideoLine[]>([]);

  /* step 3/4: style + render */
  const [style, setStyle] = useState<LyricVideoStyleKey>("gold-luxury");
  const [aspect, setAspect] = useState<LyricVideoAspect>("16:9");
  const [attribution, setAttribution] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [job, setJob] = useState<LyricRenderJob | null>(null);
  const pollRef = useRef<number | null>(null);

  /* shared */
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [lrcOpen, setLrcOpen] = useState(false);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const labelCls = `text-[11px] font-bold uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`;
  const blockCls = `rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  useEffect(() => {
    if (user) void loadSongs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  async function loadSongs() {
    setSongsLoading(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(WORLD_LYRIC_SONGS_PATH, { headers });
      const data = (await res.json().catch(() => ({}))) as unknown;
      const parsed = res.ok ? parseLyricSongs(data) : null;
      /* A failed load is NOT an empty library — the error
         state keeps the "no songs" copy honest. */
      if (!parsed) throw new Error("songs load failed");
      setSongs(parsed);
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
    try {
      const form = new FormData();
      form.append("lyrics", lyrics);
      if (audioFile) form.append("audio", audioFile);
      else form.append("songId", selectedSongId);
      const res = await confirmedFetch(WORLD_LYRIC_ALIGN_PATH, {
        method: "POST",
        body: form,
      });
      if (!res) {
        /* Declined the confirmation — nothing sent. */
        setAligning(false);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string | null; message?: string };
      if (isLyricPaidFailure(res.status, data)) {
        setOutOfCredits(true);
        refreshProfile().catch(() => {});
        setAligning(false);
        return;
      }
      const parsed = parseLyricAlign(data);
      if (!res.ok || !parsed) {
        throw new Error(apiErrorMessage(data, t("lyricVideo.alignFailed")));
      }
      setAlignment(parsed);
      setLines(parsed.lines);
      refreshProfile().catch(() => {});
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

  async function pollJob(id: string) {
    try {
      const headers = await authHeaders();
      const res = await fetch(worldLyricRenderJobPath(id), { headers });
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as unknown;
      const parsed = parseLyricRenderJob(data);
      setJob(parsed);
      if (parsed.status === "done" || parsed.status === "failed") {
        if (pollRef.current) window.clearInterval(pollRef.current);
        pollRef.current = null;
        setRendering(false);
        refreshProfile().catch(() => {});
        if (parsed.status === "failed") {
          setError(apiErrorMessage(data, t("lyricVideo.renderFailedRefunded")));
        }
      }
    } catch {
      /* keep polling */
    }
  }

  async function renderVideo() {
    if (rendering || !user || !alignment?.audioRef) return;
    const bad = firstLyricTimingError(lines);
    if (bad) {
      setError(bad);
      return;
    }
    setRendering(true);
    setError(null);
    setOutOfCredits(false);
    setJob(null);
    try {
      const res = await confirmedFetch(WORLD_LYRIC_RENDER_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildLyricRenderBody({ audioRef: alignment.audioRef, lines, style, aspect, attribution }),
        ),
        overrideCost: WORLD_LYRIC_RENDER_COST,
        overrideFeature: WORLD_LYRIC_RENDER_FEATURE,
      });
      if (!res) {
        /* Declined the confirmation — nothing sent. */
        setRendering(false);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string | null; message?: string };
      if (isLyricPaidFailure(res.status, data)) {
        setOutOfCredits(true);
        refreshProfile().catch(() => {});
        setRendering(false);
        return;
      }
      const parsed = parseLyricRenderJob(data);
      if (!res.ok || !parsed.jobId) {
        throw new Error(apiErrorMessage(data, t("lyricVideo.renderStartFailed")));
      }
      setJob(parsed);
      refreshProfile().catch(() => {});
      pollRef.current = window.setInterval(() => void pollJob(parsed.jobId!), WORLD_LYRIC_RENDER_POLL_MS);
      void pollJob(parsed.jobId!);
    } catch (err) {
      setError(plainErrorText(err, t("lyricVideo.renderStartFailed")));
      setRendering(false);
    }
  }

  const unmatched = countUnmatchedLines(lines);
  const matchPct = alignment?.matchRate != null ? Math.round(alignment.matchRate * 100) : null;

  return (
    <section data-testid="world-lyric-video-bench" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Music4 className="h-4 w-4 text-[#d4af37]" />
        <h3 className={`text-sm font-black uppercase tracking-wider ${strong}`}>
          {t("worldLyricVideoBench.title")}
        </h3>
        <span className="ml-auto text-[10px] font-black uppercase tracking-widest text-[#d4af37]">
          {t("worldLyricVideoBench.costBadge", { align: WORLD_LYRIC_ALIGN_COST, render: WORLD_LYRIC_RENDER_COST })}
        </span>
      </div>
      <p className={`text-xs ${muted}`}>{t("worldLyricVideoBench.subtitle")}</p>

      {outOfCredits && <OutOfCredits />}
      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ── Step 1: song ── */}
      <div className={blockCls}>
        <p className={`mb-3 ${labelCls}`}>1 · {t("lyricVideo.step1Title")}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center transition ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/70 hover:border-[#C9A84C]/70" : "border-white/15 bg-black/40 hover:border-primary/50"}`}>
            <Upload className="h-6 w-6 text-primary" />
            <span className={`text-sm font-semibold ${strong}`}>
              {audioFile ? audioFile.name : t("lyricVideo.uploadAudio")}
            </span>
            <span className={`text-xs ${muted}`}>{t("lyricVideo.dragDropHint")}</span>
            <input
              type="file"
              accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                if (f && f.size > WORLD_LYRIC_MAX_AUDIO_BYTES) {
                  setError(t("worldLyricVideoBench.audioTooLarge"));
                  e.target.value = "";
                  return;
                }
                setAudioFile(f);
                setSelectedSongId("");
              }}
            />
          </label>
          <div className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
            <div className={`mb-2 flex items-center gap-2 text-sm font-semibold ${strong}`}>
              <ListMusic className="h-4 w-4 text-primary" /> {t("lyricVideo.fromLibrary")}
            </div>
            {songsLoading ? (
              <div className={`flex items-center gap-2 text-xs ${muted}`}>
                <Loader2 className="h-4 w-4 animate-spin" /> {t("lyricVideo.loadingSongs")}
              </div>
            ) : songsError ? (
              <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="world-lyric-songs-error">
                <span className={`flex-1 ${muted}`}>{t("lyricVideo.songsLoadError")}</span>
                <button
                  type="button"
                  onClick={() => void loadSongs()}
                  className="shrink-0 font-semibold text-primary hover:underline bdv-touch-target"
                  data-testid="world-lyric-retry-songs"
                >
                  {t("lyricVideo.retryLoad")}
                </button>
              </div>
            ) : songs.length === 0 ? (
              <p className={`text-xs ${muted}`}>{t("lyricVideo.noSongs")}</p>
            ) : (
              <select aria-label="Song"
                value={selectedSongId}
                onChange={(e) => {
                  setSelectedSongId(e.target.value);
                  setAudioFile(null);
                }}
                className={deskInputCls(isLight)}
              >
                <option value="">{t("lyricVideo.pickSong")}</option>
                {songs.map((s) => (
                  <option key={s.id} value={s.id}>{s.title}</option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>

      {/* ── Step 2: lyrics ── */}
      <div className={blockCls}>
        <p className={`mb-3 ${labelCls}`}>2 · {t("lyricVideo.step2Title")}</p>
        <textarea aria-label={t("lyricVideo.lyricsPlaceholder")}
          value={lyrics}
          onChange={(e) => setLyrics(e.target.value)}
          rows={8}
          placeholder={t("lyricVideo.lyricsPlaceholder")}
          className={`${deskInputCls(isLight)} resize-none font-mono leading-relaxed`}
        />
        <button
          type="button"
          onClick={() => void alignLyrics()}
          disabled={aligning || !user}
          className="mt-4 inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-5 py-2.5 text-sm font-black text-black transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-50 bdv-touch-target"
        >
          {aligning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {aligning ? t("lyricVideo.listening") : t("lyricVideo.alignLyrics", { credits: WORLD_LYRIC_ALIGN_COST })}
        </button>
        <p className={`mt-2 text-xs ${muted}`}>{t("lyricVideo.alignHint")}</p>
      </div>

      {/* ── Step 3: timing review (free) ── */}
      {lines.length > 0 && (
        <div className={blockCls} data-testid="world-lyric-timing">
          <p className={`mb-2 ${labelCls}`}>
            3 · {t("lyricVideo.step3Title")} <span className="font-normal normal-case tracking-normal">{t("lyricVideo.freeBadge")}</span>
          </p>
          {matchPct != null && (
            <p className={`mb-4 text-sm ${muted}`}>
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
                      <span className={`text-[11px] font-mono ${muted}`}>L{i + 1}</span>
                      {!line.matched && (
                        <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                          {t("lyricVideo.checkTiming")}
                        </span>
                      )}
                      {err && <span role="alert" className="text-[10px] text-red-300">{err}</span>}
                    </div>
                    <p className={`mt-0.5 truncate text-sm ${strong}`}>{line.text}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button type="button" aria-label={t("lyricVideo.shiftEarlier")}
                      onClick={() => nudge(i, -0.5)}
                      title={t("lyricVideo.shiftEarlier")}
                      className="rounded-lg border border-white/10 p-1.5 text-white/60 hover:border-primary/50 hover:text-primary bdv-touch-target"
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
                    <span className={muted}>→</span>
                    <input
                      value={formatLyricTime(line.endSec)}
                      onChange={(e) => {
                        const v = parseLyricTime(e.target.value);
                        if (v != null) updateLine(i, { endSec: Math.round(v * 100) / 100 });
                      }}
                      className="w-20 rounded-lg border border-white/10 bg-black/60 px-2 py-1.5 text-center font-mono text-xs text-white outline-none focus:border-primary/60"
                      aria-label={t("lyricVideo.lineEndTime", { n: i + 1 })}
                    />
                    <button type="button" aria-label={t("lyricVideo.shiftLater")}
                      onClick={() => nudge(i, 0.5)}
                      title={t("lyricVideo.shiftLater")}
                      className="rounded-lg border border-white/10 p-1.5 text-white/60 hover:border-primary/50 hover:text-primary bdv-touch-target"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setLrcOpen(true)}
            className="mt-4 inline-flex items-center gap-2 rounded-full border border-primary/40 bg-primary/[0.06] px-5 py-2.5 text-sm font-bold text-primary transition hover:bg-primary/10 bdv-touch-target"
          >
            <Download className="h-4 w-4" /> {t("lrcExport.downloadTimedLyrics")}
          </button>
        </div>
      )}

      {/* ── Step 4: style + render ── */}
      {lines.length > 0 && (
        <div className={blockCls}>
          <p className={`mb-3 ${labelCls}`}>4 · {t("lyricVideo.step4Title")}</p>

          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {(Object.keys(STYLE_META) as LyricVideoStyleKey[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setStyle(key)}
                className={`overflow-hidden rounded-xl border text-left transition bdv-touch-target ${
                  style === key ? "border-primary ring-1 ring-primary/50" : "border-white/10 hover:border-white/25"
                }`}
              >
                <div className="h-12" style={{ background: STYLE_META[key].swatch }} />
                <div className={`p-3 ${isLight ? "bg-[#F7ECD2]/80" : "bg-black/60"}`}>
                  <div className={`flex items-center gap-1.5 text-sm font-bold ${strong}`}>
                    {style === key && <Check className="h-3.5 w-3.5 text-primary" />}
                    {STYLE_META[key].label}
                  </div>
                  <div className={`mt-0.5 text-[11px] leading-snug ${muted}`}>{STYLE_META[key].blurb}</div>
                </div>
              </button>
            ))}
          </div>

          <div className="mb-5 flex gap-2">
            {ASPECTS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => setAspect(key)}
                className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition bdv-touch-target ${
                  aspect === key ? "border-primary bg-primary/10 text-primary" : isLight ? "border-[#C9A84C]/30 text-[#6B5B36] hover:border-[#C9A84C]/60" : "border-white/10 text-white/60 hover:border-white/25"
                }`}
              >
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>

          <div className="mb-4">
            <AttributionToggle checked={attribution} onChange={setAttribution} disabled={rendering} />
          </div>

          <button
            type="button"
            onClick={() => void renderVideo()}
            disabled={rendering || !user}
            className="inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-5 py-2.5 text-sm font-black text-black transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-50 bdv-touch-target"
          >
            {rendering ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {rendering ? t("lyricVideo.rendering") : t("lyricVideo.renderButton", { credits: WORLD_LYRIC_RENDER_COST })}
          </button>
          <p className={`mt-2 flex items-center gap-1.5 text-xs ${muted}`}>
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
                </div>
              ) : job.status === "failed" ? (
                <div className="flex items-center gap-2 text-sm text-red-300">
                  <AlertTriangle className="h-4 w-4" /> {job.error || t("lyricVideo.renderFailedRefunded")}
                </div>
              ) : (
                <div className={`flex items-center gap-3 text-sm ${muted}`}>
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  {job.status === "queued" ? t("lyricVideo.queued") : t("lyricVideo.renderingStatus")}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {!user && (
        <p className={`text-center text-sm ${muted}`}>{t("lyricVideo.signInPrompt")}</p>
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
    </section>
  );
}
