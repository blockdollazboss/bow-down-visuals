import { Sparkles, SlidersHorizontal, Mic2, BookOpen, CheckCircle2, Circle, ChevronDown, ChevronUp, Play, Pause, Music2, Upload, Plus, Clock3, Disc3, ListMusic, Lock } from "lucide-react";
import { useEffect, useState, useMemo } from "react";
import type { EditorSettings, MusicStudioSettings, AudioStem } from "@/lib/editor-settings";
import { defaultStemEffects } from "@/lib/editor-settings";
import { effectiveMusicMode, musicModeLocked } from "@/lib/editor-mode-gate";
import type { ArtistVault } from "@/components/ArtistVaultSelector";
import { AiAutoMix } from "@/components/editor/music/AiAutoMix";
import { ManualDAW } from "@/components/editor/music/ManualDAW";
import { SongWorkflow } from "@/components/editor/music/SongWorkflow";
import { LipSyncStudio } from "@/components/editor/music/LipSyncStudio";
import { GenerateAudio } from "@/components/editor/music/GenerateAudio";
import { AdLibGenerator } from "@/components/wave8/AdLibGenerator";
import { SongStructureBuilder } from "@/components/editor/music/SongStructureBuilder";
import { LyricsToTimeline } from "@/components/editor/music/LyricsToTimeline";
import { useMixPreview } from "@/components/editor/music/useMixPreview";
import { selectHeaderTransport } from "@/lib/playback-arbiter";
import type { SharedPreviewState } from "@/components/TimelinePreviewPlayer";
import type { AudioExportType, DirectAudioExportStatus } from "@/lib/audio-export";
import i18n from "../../../lib/i18n";
import { useTranslation } from "react-i18next";

interface MusicStudioProps {
  settings: EditorSettings;
  onChange: (next: EditorSettings) => void;
  artistName?: string;
  songTitle?: string;
  /** Uploaded song URL from project.input_data */
  audioUrl?: string | null;
  /** Master (timeline) player mirror from the editor page: the shared
   *  engine state broadcast by TimelinePreviewPlayer plus a toggle that
   *  drives its TimelinePlayerHandle. When present (and no stem is
   *  solo'd), the Now Playing header transports the MASTER player and
   *  reads the shared clock — one clock for the project song. Null when
   *  the timeline has no audio to play. */
  masterPlayer?: {
    state: SharedPreviewState | null;
    onTogglePlay: () => void;
  } | null;
  /** Project ID — used when saving transcript */
  projectId?: string | null;
  /** Auth token getter for API calls */
  getAccessToken?: () => Promise<string | null>;
  /** Called when Whisper returns a transcript */
  onTranscriptReady?: (text: string) => void;
  /** Already-saved transcript text (from output_data) */
  transcriptText?: string | null;
  /** Active artist profile for lip sync */
  activeArtist?: ArtistVault | null;
  /** Navigate user to the Captions tab */
  onGoToCaptions?: () => void;
  /** Simple mode: Manual DAW / Lip Sync render locked in the mode switcher; AI Auto Mix is the effective mode (stored mode preserved). */
  isSimple?: boolean;
  /** Edge-triggered request from the video-audio fallback warning. */
  requestedExport?: AudioExportType | null;
  onExportRequestHandled?: () => void;
  onDirectExportStatusChange?: (status: DirectAudioExportStatus) => void;
}

const MODES: {
  id: MusicStudioSettings["mode"];
  label: string;
  note: string;
  icon: typeof Sparkles;
}[] = [
  { id: "auto",    label: i18n.t("musicStudio.create"),   note: i18n.t("musicStudio.generateAIMix"),                  icon: Sparkles },
  { id: "manual",  label: i18n.t("musicStudio.library"),  note: i18n.t("musicStudio.stemsMixExport"),               icon: SlidersHorizontal },
  { id: "lipsync", label: i18n.t("musicStudio.lipSync"), note: i18n.t("musicStudio.animateArtistMouthToSong"),      icon: Mic2 },
];

function formatTime(sec: number | null | undefined): string {
  if (sec == null || !isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function MusicStudio({
  settings,
  onChange,
  artistName,
  songTitle,
  audioUrl,
  masterPlayer,
  projectId,
  getAccessToken,
  onTranscriptReady,
  transcriptText,
  activeArtist,
  onGoToCaptions,
  isSimple = false,
  requestedExport = null,
  onExportRequestHandled,
  onDirectExportStatusChange,
}: MusicStudioProps) {
  const { t } = useTranslation();
  const ms = settings.musicStudio;
  const preview = useMixPreview(ms.stems, ms.master);
  const [guideOpen, setGuideOpen] = useState(false);
  const [studioTab, setStudioTab] = useState<"create" | "library">("create");

  // Simple (Turbo) mode is AI-Auto-Mix only — Manual DAW / Lip Sync are
  // Advanced-mode surfaces (stem mixing, EQ, sync tools). The gate is
  // PRESENTATION ONLY: the effective mode is "auto" while Simple, but the
  // stored mode is never rewritten, so switching back to Advanced
  // restores exactly the mode (and music) the user left. The switcher
  // below stays visible in Simple with the gated modes locked and
  // labelled — a gate the user can see, not a vanished feature.
  const effectiveMode: MusicStudioSettings["mode"] = effectiveMusicMode(isSimple, ms.mode);

  /* Wave 9A Remix Chain handoff: a song version sent from the Remix Chain
     arrives here as a stem so it can be mixed into the video's audio.
     One-shot: key removed on pickup. */
  useEffect(() => {
    try {
      const raw = localStorage.getItem("wave9a_version_handoff");
      if (!raw) return;
      localStorage.removeItem("wave9a_version_handoff");
      const h = JSON.parse(raw) as {
        versionId?: string;
        label?: string;
        notes?: string;
        audioUrl?: string;
        songId?: string;
        songTitle?: string;
      };
      if (!h.audioUrl) return;
      /* Guard against double-apply (e.g. StrictMode remount). */
      if (ms.stems.some((s) => s.url === h.audioUrl)) return;
      const stem: AudioStem = {
        id: `version-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: h.label ? `${h.songTitle?.trim() || t("musicStudio.song")} — ${h.label}` : (h.songTitle?.trim() || t("musicStudio.remixVersion")),
        type: "Full Song Mix",
        url: h.audioUrl,
        storagePath: "",
        fileType: "audio/mpeg",
        fileSize: 0,
        uploadedAt: new Date().toISOString(),
        muted: false,
        solo: false,
        locked: false,
        volume: 100,
        pan: 0,
        trimStart: 0,
        trimEnd: 0,
        startTime: 0,
        effects: defaultStemEffects(),
        fxChain: [],
      };
      onChange({ ...settings, musicStudio: { ...ms, stems: [stem, ...ms.stems] } });
    } catch {
      /* malformed handoff — ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* A direct fallback render should use the mature Manual DAW export path,
     even if the user currently has AI Auto Mix selected. */
  useEffect(() => {
    if (requestedExport && !isSimple && ms.mode !== "manual") {
      onChange({ ...settings, musicStudio: { ...ms, mode: "manual" } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedExport, isSimple, ms.mode]);

  /*
   * Use the project-level audioUrl if available; otherwise fall back to the
   * first uploaded stem's URL so "Get Lyrics From Song" appears even when
   * the user uploaded their song via the Manual DAW → Stems tab.
   */
  const effectiveAudioUrl: string | null =
    audioUrl ?? ms.stems[0]?.url ?? null;

  function setMode(mode: MusicStudioSettings["mode"]) {
    onChange({ ...settings, musicStudio: { ...ms, mode } });
  }

  const songWorkflow =
    effectiveAudioUrl && getAccessToken && onTranscriptReady ? (
      <SongWorkflow
        audioUrl={effectiveAudioUrl}
        getAccessToken={getAccessToken}
        transcriptText={transcriptText ?? null}
        onTranscriptReady={onTranscriptReady}
        onGoToCaptions={onGoToCaptions ?? (() => undefined)}
        settings={settings}
        onSettingsChange={onChange}
      />
    ) : null;

  /* ── Status hints derived from current settings ── */
  const songUploaded    = !!effectiveAudioUrl;
  const songSetAsVideo  = ms.videoAudio.source !== "none";
  const lyricsFound     = !!transcriptText && transcriptText.trim().length > 10;
  const captionsCreated = settings.captions.lines.length > 0;

  const STEPS = [
    { label: t("musicStudio.uploadYourSong"),                        done: songUploaded },
    { label: t("musicStudio.clickUseSongInFinal"),       done: songSetAsVideo },
    { label: t("musicStudio.clickGetLyricsFromSong"),          done: lyricsFound },
    { label: t("musicStudio.clickUseLyricsForCaptions"),       done: captionsCreated },
    { label: t("musicStudio.goToCaptionsTabAuto"),          done: captionsCreated },
    { label: t("musicStudio.pressPlayOnTopMaster"),     done: false },
  ] as const;

  /* ── Suno-style player header data ── */
  const displayTitle = songTitle?.trim() || ms.stems[0]?.name || "Untitled Track";
  const displayArtist = artistName?.trim() || activeArtist?.artist_name || "Unknown Artist";
  const durationSec =
    ms.videoAudio.duration ?? (preview.duration > 0 ? preview.duration : (ms.stems[0]?.durationSec ?? null));

  /* ── One playback truth for the header ────────────────────────────────
   * When the master (timeline) player is available and no stem is solo'd,
   * this header IS the project song's transport: the button toggles the
   * master player through its handle and the waveform/clock read the
   * shared master state — the song gets exactly one clock on screen.
   * With a stem solo'd, the header stays on the mix engine instead: that
   * is a stem audition, and the editor playback arbiter still guarantees
   * the two engines never sound at once. */
  const anySolo = ms.stems.some((s) => s.solo);
  const header = selectHeaderTransport({
    master: masterPlayer
      ? {
          isPlaying: masterPlayer.state?.isPlaying ?? false,
          currentTime: masterPlayer.state?.currentTime ?? 0,
          audioDuration: masterPlayer.state?.audioDuration ?? null,
        }
      : null,
    anySolo,
    mixPlaying: preview.playState === "playing",
    mixPosition: preview.position,
    mixDuration: preview.duration,
  });
  const mirrorMaster = header.source === "master";
  const isPlaying = header.isPlaying;
  const headerPosition = header.position;
  const headerDuration = header.duration;

  /* Deterministic waveform bars (Suno-style) */
  const bars = useMemo(() => {
    const arr: number[] = [];
    let seed = 7;
    for (let i = 0; i < 48; i++) {
      seed = (seed * 16807) % 2147483647;
      const v = (seed % 100) / 100;
      arr.push(0.25 + v * 0.75);
    }
    return arr;
  }, []);

  const progress = headerDuration > 0 ? Math.min(1, headerPosition / headerDuration) : 0;

  /* Vocal-producer input for the Wave 8 Ad-Lib Generator: artist voice
     description composed from the active vault profile. */
  const vaultVoiceDesc = activeArtist
    ? [activeArtist.genre, activeArtist.voice_style, activeArtist.personality]
        .filter((s): s is string => !!s && s.trim().length > 0)
        .map((s) => s.trim())
        .join(" · ")
    : null;

  return (
    <div className="space-y-4">
      {/* ── Beat maker cross-link: producers start here ── */}
      <a
        href="/audio-studio?tab=aiaudio&sub=beats"
        className="flex items-center gap-3 rounded-2xl border border-[#C9A84C]/40 bg-gradient-to-r from-[#C9A84C]/15 via-[#C9A84C]/[0.06] to-transparent px-4 py-3 transition-colors hover:border-[#C9A84C]/70 hover:from-[#C9A84C]/20"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#C9A84C]/20 border border-[#C9A84C]/40">
          <Disc3 className="h-5 w-5 text-[#C9A84C]" />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-black text-[#E8C96A]">{t("musicStudio.makeBeat")}</span>
          <span className="block text-xs text-white/50 truncate">{t("musicStudio.stepSequencer808BassMixer")}</span>
        </span>
        <span className="text-[#C9A84C] text-lg leading-none">→</span>
      </a>
      {/* ── Suno-style Now Playing / Song workspace header ── */}
      <div className="rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden">
        <div className="p-4 flex items-center gap-4">
          {/* Cover art */}
          <div className="h-16 w-16 rounded-xl shrink-0 bg-gradient-to-br from-primary/40 via-[#1a1a1a] to-black border border-primary/25 flex items-center justify-center relative overflow-hidden">
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgba(234,179,8,0.25),transparent_60%)]" />
            <Music2 className="h-7 w-7 text-primary relative z-10" />
          </div>

          {/* Track info */}
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-black uppercase tracking-[0.2em] text-primary/70 mb-1">{t("musicStudio.nowPlaying")}</p>
            <h3 className="text-[15px] font-black text-white truncate leading-tight">{displayTitle}</h3>
            <p className="text-xs text-white/45 truncate mt-0.5">{displayArtist}</p>
            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/10 text-[10px] font-bold text-white/60">
                <Clock3 className="h-3 w-3" /> {formatTime(durationSec)}
              </span>
              {songUploaded && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[10px] font-bold text-emerald-300">{t("musicStudio.audioReady")}</span>
              )}
              {songSetAsVideo && (
                <span className="px-2 py-0.5 rounded-full bg-primary/10 border border-primary/25 text-[10px] font-bold text-primary">{t("musicStudio.inVideo")}</span>
              )}
              {!songUploaded && (
                <span className="px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/10 text-[10px] font-bold text-white/50">{t("musicStudio.noAudioYet")}</span>
              )}
            </div>
          </div>

          {/* Play button */}
          <button
            type="button"
            onClick={() => {
              if (mirrorMaster && masterPlayer) masterPlayer.onTogglePlay();
              else preview.toggle();
            }}
            disabled={!mirrorMaster && !preview.hasStems && !effectiveAudioUrl}
            data-testid="musicstudio-play"
            className="h-12 w-12 rounded-full bg-primary text-black flex items-center justify-center hover:bg-primary/90 transition-colors disabled:opacity-30 disabled:cursor-not-allowed shrink-0 shadow-[0_0_24px_rgba(234,179,8,0.25)]"
            aria-label={isPlaying ? t("musicStudio.pause") : t("musicStudio.play")}
          >
            {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current ml-0.5" />}
          </button>
        </div>

        {/* Waveform — Suno-style timeline */}
        <div className="px-4 pb-3">
          <div className="flex items-center gap-[3px] h-14" aria-hidden="true">
            {bars.map((h, i) => {
              const played = i / bars.length <= progress;
              return (
                <div
                  key={i}
                  className={`flex-1 rounded-full transition-colors ${played ? "bg-primary" : "bg-white/15"}`}
                  style={{ height: `${Math.round(h * 100)}%`, opacity: played ? 1 : 0.7 }}
                />
              );
            })}
          </div>
          <div className="flex items-center justify-between mt-1.5">
            <span className="text-[10px] font-mono text-white/50 tabular-nums">{formatTime(headerPosition)}</span>
            <span className="text-[10px] font-mono text-white/50 tabular-nums">{formatTime(headerDuration || durationSec)}</span>
          </div>
        </div>
      </div>

      {/* ── Create / Upload action hierarchy (Suno-style) ── */}
      <div className="grid grid-cols-2 gap-2">
        <button aria-pressed={studioTab === "create"}
          type="button"
          onClick={() => { setStudioTab("create"); if (!isSimple) setMode("auto"); }}
          className={`flex items-center justify-center gap-2 h-11 rounded-xl text-[13px] font-black transition-colors border ${
            studioTab === "create"
              ? "bg-primary text-black border-primary hover:bg-primary/90"
              : "bg-white/[0.03] text-white/70 border-white/10 hover:bg-white/[0.06]"
          }`}
          data-testid="musicstudio-tab-create"
        >
          <Plus className="h-4 w-4" /> {t("musicStudio.create")}</button>
        <button
          type="button"
          onClick={() => { if (isSimple) return; setStudioTab("library"); setMode("manual"); }}
          disabled={isSimple}
          aria-disabled={isSimple || undefined}
          title={isSimple ? t("musicStudio.uploadStemMixingLiveIn") : undefined}
          className={`flex items-center justify-center gap-2 h-11 rounded-xl text-[13px] font-black transition-colors border ${
            isSimple
              ? "bg-white/[0.03] text-white/50 border-white/10 cursor-not-allowed"
              : studioTab === "library"
                ? "bg-primary text-black border-primary hover:bg-primary/90"
                : "bg-white/[0.03] text-white/70 border-white/10 hover:bg-white/[0.06]"
          }`}
          data-testid="musicstudio-tab-library"
        >
          {isSimple ? <Lock className="h-4 w-4" /> : <Upload className="h-4 w-4" />} {t("musicStudio.upload")}</button>
      </div>

      {/* ── Track library strip (Suno-style rows) ── */}
      {ms.stems.length > 0 && (
        <div className="rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden">
          <div className="px-4 py-3 border-b border-white/[0.06] flex items-center gap-2">
            <ListMusic className="h-4 w-4 text-primary" />
            <p className="text-xs font-black uppercase tracking-widest text-white/70">{t("musicStudio.tracks")}</p>
            <span className="ml-auto text-[10px] font-bold text-white/50">{ms.stems.length} {t("musicStudio.track")}{ms.stems.length !== 1 ? "s" : ""}</span>
          </div>
          <div className="divide-y divide-white/[0.05] max-h-56 overflow-y-auto">
            {ms.stems.slice(0, 8).map((stem) => (
              <div key={stem.id} className="flex items-center gap-3 px-4 py-2.5 hover:bg-white/[0.02] transition-colors">
                <div className="h-9 w-9 rounded-lg bg-white/[0.05] border border-white/10 flex items-center justify-center shrink-0">
                  <Disc3 className="h-4 w-4 text-white/40" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-white truncate">{stem.name}</p>
                  <p className="text-[10px] text-white/50 truncate">{stem.type} · {formatTime(stem.durationSec)}</p>
                </div>
                {ms.videoAudio.source !== "none" && stem.id === ms.stems[0]?.id && (
                  <span className="text-[9px] font-black uppercase tracking-wider text-primary">{t("musicStudio.inVideo")}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Mode tabs — Suno-style segmented. Always rendered: in Simple
          (Turbo) mode the Manual / Lip Sync modes stay VISIBLE but locked
          with the reason, instead of the switcher vanishing and stranding
          the user's music workflow (Lane 6 mode-gating fix). ── */}
      <div>
        <div className="flex p-1 rounded-xl bg-black border border-white/10 gap-1">
          {MODES.map((m) => {
            const Icon = m.icon;
            const active = effectiveMode === m.id;
            const locked = musicModeLocked(isSimple, m.id);
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => { if (locked) return; setMode(m.id); setStudioTab(m.id === "manual" ? "library" : "create"); }}
                disabled={locked}
                aria-disabled={locked || undefined}
                data-testid={`music-mode-${m.id}`}
                data-mode-gate={locked ? "advanced" : undefined}
                className={`flex-1 flex items-center justify-center gap-1.5 h-9 rounded-lg text-[11px] font-black transition-colors ${
                  locked
                    ? "text-white/50 border border-transparent cursor-not-allowed"
                    : active ? "bg-primary/15 text-primary border border-primary/30" : "text-white/40 hover:text-white/70 border border-transparent"
                }`}
                title={locked ? t("musicStudio.labelIsAdvancedModeTool", { label: m.label }) : m.note}
              >
                {locked ? <Lock className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{m.label}</span>
                <span className="sm:hidden">{m.label.split(" ")[0]}</span>
              </button>
            );
          })}
        </div>
        {isSimple && (
          <p className="mt-1.5 text-[10px] leading-relaxed text-white/40" data-testid="music-mode-gate-note">
            <Lock className="inline h-3 w-3 -mt-0.5 mr-1" />{t("musicStudio.libraryManualDAWAndLip")}</p>
        )}
      </div>

      {/* ── Bow Down AI Guide — collapsible ── */}
      <div className="rounded-xl border border-white/10 bg-[#0c0c0c] overflow-hidden">
        <button aria-expanded={guideOpen}
          type="button"
          onClick={() => setGuideOpen(o => !o)}
          className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-white/[0.02] transition-colors"
        >
          <div className="h-7 w-7 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
            <BookOpen className="h-3.5 w-3.5 text-primary" />
          </div>
          <div className="flex-1 text-left">
            <p className="text-xs font-black text-white/80">{t("musicStudio.setupChecklist")}</p>
          </div>
          <span className="text-[10px] font-bold text-white/50">
            {STEPS.filter(s => s.done).length}/{STEPS.length} {t("musicStudio.done")}</span>
          {guideOpen
            ? <ChevronUp className="h-4 w-4 text-white/50 shrink-0" />
            : <ChevronDown className="h-4 w-4 text-white/50 shrink-0" />}
        </button>

        {guideOpen && (
          <div className="px-4 pb-3 space-y-3 border-t border-white/[0.06]">
            <div className="pt-2.5 space-y-1.5">
              {STEPS.map((step, i) => (
                <div key={i} className="flex items-start gap-2.5">
                  {step.done
                    ? <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                    : <Circle className="h-3.5 w-3.5 text-white/50 shrink-0 mt-0.5" />}
                  <span className={`text-[11px] leading-snug ${step.done ? "text-white/50 line-through decoration-primary/40" : "text-white/55"}`}>
                    <span className="font-bold text-white/50 mr-1">{i + 1}.</span>
                    {step.label}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-white/50 leading-relaxed">{t("musicStudio.yourSongAudioRunsThrough")}</p>
          </div>
        )}
      </div>

      {/* ── Generate — Suno-style create card ── */}
      {(studioTab === "create" || ms.stems.length === 0) && (
        <div className="rounded-2xl border border-white/10 bg-[#0a0a0a] p-1">
          <GenerateAudio settings={settings} onChange={onChange} artistName={artistName} songTitle={songTitle} artistVaultId={activeArtist?.id} onGoToCaptions={onGoToCaptions} projectId={projectId} />
        </div>
      )}

      {/* ── Song workflow: lyrics / transcript / video audio ── */}
      {songWorkflow}

      {/* ── Wave 8 — AI Ad-Lib Generator (vocal production, docked next to lyrics) ── */}
      <AdLibGenerator
        lyrics={transcriptText ?? null}
        songTitle={songTitle ?? null}
        artistName={artistName ?? null}
        vaultVoice={vaultVoiceDesc}
      />

      {/* ── Wave 9A — Song Structure Builder (arrangement planning, docked next to lyrics tools) ── */}
      <SongStructureBuilder
        lyrics={transcriptText ?? null}
        songTitle={songTitle ?? null}
      />

      {/* ── Wave 9A — Lyrics-to-Timeline (AI lyric timing estimate, hands off to video editor) ── */}
      <LyricsToTimeline
        lyrics={transcriptText ?? null}
        songTitle={songTitle ?? null}
        durationSec={durationSec}
      />

      {/* ── Mode content — driven by the EFFECTIVE mode: Simple shows the
          Auto Mix surface without touching the stored mode, so Advanced
          restores Manual / Lip Sync exactly as left. ── */}
      {effectiveMode === "auto" && (
        <AiAutoMix
          settings={settings}
          onChange={onChange}
          artistName={artistName}
          songTitle={songTitle}
        />
      )}

      {effectiveMode === "manual" && (
        <ManualDAW
          settings={settings}
          onChange={onChange}
          preview={preview}
          requestedExport={requestedExport}
          onExportRequestHandled={onExportRequestHandled}
          onDirectExportStatusChange={onDirectExportStatusChange}
        />
      )}

      {effectiveMode === "lipsync" && (
        <LipSyncStudio
          audioUrl={effectiveAudioUrl}
          transcriptText={transcriptText ?? null}
          activeArtist={activeArtist ?? null}
          projectId={projectId ?? null}
          getAccessToken={getAccessToken}
        />
      )}

      {/* ── Branding footer ── */}
      <p className="text-center text-[10px] text-white/50 pt-1">{t("musicStudio.bowDownVisualsMusicStudio")}</p>
    </div>
  );
}
