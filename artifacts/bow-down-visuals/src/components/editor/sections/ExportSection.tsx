import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { getDefaultWatermarkUrl } from "@/lib/watermark";
import { buildSchedulerHref } from "@/lib/scheduler-handoff";
import { Volume2, Download, Music2, AlertCircle, Radio, Mic2, Drum, VolumeX, Upload, X, Loader2, ImageIcon, Subtitles, Eye, Flame, Scissors, Crosshair, CalendarClock, Rocket, Lock } from "lucide-react";
import { PublishToProfileButton } from "@/components/publish/PublishToProfileButton";
import { CreationFinale } from "@/components/player/CreationFinale";
import { Link } from "wouter";
import ChallengeEnterStrip from "@/components/challenges/ChallengeEnterStrip";
import { FinalVideoExport, isSelected as isExportSelected } from "@/components/FinalVideoExport";
import { MultiRatioExportCard, ExtractAudioCard } from "@/components/editor/MultiRatioExport";
import { SubjectReframeCard } from "@/components/editor/SubjectReframeCard";
import { ProxyEditingCard } from "@/components/editor/sections/ProxyEditingCard";
import { AutoClipSection } from "@/components/editor/sections/AutoClipSection";
import type { SceneData } from "@/lib/scene-parser";
import {
  VIDEO_FORMATS,
  getClipEdit,
  proToolsActive,
  type EditorSettings,
  type VideoFormat,
  type ExportResolution,
  type VideoAudioSource,
  type AudioExportRecord,
  type CaptionExportMode,
  type ExportRangeMode,
  type AudioVideoSyncMode,
} from "@/lib/editor-settings";
import { resolveLanes, lanesToOverlayItems } from "@/lib/timeline-lanes";
import { buildExportDucking } from "@/lib/ducking";
import { EditorCard, Field, Chip, Segmented } from "@/components/editor/controls";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useAuth } from "@/contexts/AuthContext";
import {
  hasRenderedVideoAudioExport,
  resolveVideoAudio,
  VIDEO_AUDIO_SOURCE_LABEL_KEYS,
} from "@/lib/resolve-video-audio-url";
import type { DirectAudioExportStatus } from "@/lib/audio-export";

interface ExportSectionProps {
  scenes: SceneData[];
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  projectId: string;
  /** Effective audio URL (project input_data OR first stem fallback). */
  audioUrl: string | null;
  /** Raw project.input_data.audioUrl — for debug only. */
  rawProjectAudioUrl?: string | null;
  /** The exact URL currently playing in the master player. */
  masterAudioUrl?: string | null;
  onGoToMusicStudio?: () => void;
  /** Render the selected missing mix through Music Studio's existing export path. */
  onRenderMissingMix?: () => void;
  canRenderMissingMix?: boolean;
  directRenderStatus?: DirectAudioExportStatus;
  /** Jump to the Effects tab to open Auto AI Edit. */
  onGoToEffects?: () => void;
  /** Master player current playhead time, for "Set From Playhead". */
  masterCurrentTimeSec?: number;
  /** Total project duration in seconds (from audio). */
  projectDurationSec?: number;
  /** Simple mode: hide advanced export controls (range, watermark, debug, audio options). */
  isSimple?: boolean;
  /** Project/song title — prefills caption handoffs in the multi-ratio card. */
  topic?: string;
  /** Graded clip URL handed off from the LUT Import card — pre-loads the multi-ratio card. */
  handoffVideoUrl?: string | null;
  /** Replaces a scene's clip URL (subject-reframe "Use in timeline"). */
  onReplaceClipVideo?: (sceneId: string, url: string) => void;
}

/* ── Export range helpers ──────────────────────────────── */

function fmtTimecode(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const mm  = Math.floor(sec / 60);
  const ss  = Math.floor(sec % 60);
  const mmm = Math.round((sec % 1) * 1000);
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${String(mmm).padStart(3, "0")}`;
}

function parseSec(value: string): number {
  const trimmed = value.trim();
  // MM:SS.mmm or MM:SS or plain seconds
  const colonMatch = trimmed.match(/^(\d+):(\d+)(?:\.(\d+))?$/);
  if (colonMatch) {
    const m = parseInt(colonMatch[1]!);
    const s = parseInt(colonMatch[2]!);
    const ms = colonMatch[3] ? parseInt(colonMatch[3]!.slice(0, 3).padEnd(3, "0")) : 0;
    return m * 60 + s + ms / 1000;
  }
  const n = parseFloat(trimmed);
  return isFinite(n) ? n : 0;
}

function resolveRange(
  mode: ExportRangeMode,
  customStart: number,
  customEnd: number,
  projectDur: number,
): { startSec: number; endSec: number } {
  switch (mode) {
    case "full":     return { startSec: 0, endSec: projectDur };
    case "first-10": return { startSec: 0, endSec: Math.min(10, projectDur || 10) };
    case "first-15": return { startSec: 0, endSec: Math.min(15, projectDur || 15) };
    case "first-30": return { startSec: 0, endSec: Math.min(30, projectDur || 30) };
    case "custom":   return { startSec: customStart, endSec: customEnd };
  }
}

/* ── Two-thumb range slider ────────────────────────────── */
function RangeSlider({
  min, max, start, end, onStartChange, onEndChange,
}: {
  min: number; max: number; start: number; end: number;
  onStartChange: (v: number) => void; onEndChange: (v: number) => void;
}) {
  const trackRef  = useRef<HTMLDivElement>(null);
  const dragging  = useRef<"start" | "end" | null>(null);
  const range     = Math.max(max - min, 0.01);
  const startPct  = Math.max(0, Math.min(100, ((start - min) / range) * 100));
  const endPct    = Math.max(0, Math.min(100, ((end - min) / range) * 100));

  function valFromX(clientX: number): number {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return min;
    return min + Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * range;
  }

  function onPointerDown(e: React.PointerEvent) {
    const v  = valFromX(e.clientX);
    const dS = Math.abs(v - start);
    const dE = Math.abs(v - end);
    dragging.current = dS <= dE ? "start" : "end";
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!dragging.current) return;
    const v = valFromX(e.clientX);
    if (dragging.current === "start") onStartChange(Math.max(min, Math.min(v, end - 0.5)));
    else                              onEndChange(Math.max(start + 0.5, Math.min(v, max)));
  }
  function onPointerUp() { dragging.current = null; }

  return (
    <div
      ref={trackRef}
      role="presentation"
      className="relative h-7 flex items-center select-none touch-none cursor-pointer"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerUp}
    >
      <div className="absolute inset-x-2 h-1.5 rounded-full bg-white/10" />
      <div
        className="absolute h-1.5 rounded-full bg-primary/70"
        style={{ left: `calc(${startPct}% + 0.5rem / 2 * (1 - ${startPct}/50))`, width: `${endPct - startPct}%` }}
      />
      {/* start thumb */}
      <div
        className="absolute w-4 h-4 rounded-full bg-primary border-2 border-white/60 shadow-lg -translate-x-1/2 hover:scale-110 transition-transform"
        style={{ left: `${startPct}%` }}
      />
      {/* end thumb */}
      <div
        className="absolute w-4 h-4 rounded-full bg-primary border-2 border-white/60 shadow-lg -translate-x-1/2 hover:scale-110 transition-transform"
        style={{ left: `${endPct}%` }}
      />
    </div>
  );
}

/* ── Audio source option definitions ───────────────────── */
interface AudioSourceOption {
  value: VideoAudioSource;
  labelKey: string;
  descKey: string;
  icon: React.ReactNode;
}

const AUDIO_SOURCE_OPTIONS: AudioSourceOption[] = [
  {
    value: "uploaded",
    labelKey: "exportSection.audioUploadedLabel",
    descKey: "exportSection.audioUploadedDesc",
    icon: <Radio className="h-3.5 w-3.5" />,
  },
  {
    value: "full-mix",
    labelKey: "exportSection.audioFullMixLabel",
    descKey: "exportSection.audioFullMixDesc",
    icon: <Music2 className="h-3.5 w-3.5" />,
  },
  {
    value: "instrumental",
    labelKey: "exportSection.audioInstrumentalLabel",
    descKey: "exportSection.audioInstrumentalDesc",
    icon: <Drum className="h-3.5 w-3.5" />,
  },
  {
    value: "acapella",
    labelKey: "exportSection.audioAcapellaLabel",
    descKey: "exportSection.audioAcapellaDesc",
    icon: <Mic2 className="h-3.5 w-3.5" />,
  },
  {
    value: "none",
    labelKey: "exportSection.audioNoneLabel",
    descKey: "exportSection.audioNoneDesc",
    icon: <VolumeX className="h-3.5 w-3.5" />,
  },
];

const RESOLUTION_OPTIONS: { value: ExportResolution; labelKey: string }[] = [
  { value: "720p", labelKey: "exportSection.res720p" },
  { value: "1080p", labelKey: "exportSection.res1080p" },
  { value: "4k", labelKey: "exportSection.res4k" },
];
function isSourceAvailable(
  source: VideoAudioSource,
  uploadedUrl: string | null,
  exports: AudioExportRecord[],
): boolean {
  if (source === "uploaded") return !!uploadedUrl;
  return hasRenderedVideoAudioExport(exports, source);
}

/* ── Mode-gate placeholder (Stack-100 #3 Lane 6) ──────────────────
   The editor's one honest gate pattern: a feature gated by Advanced
   mode stays VISIBLE in Simple (Turbo) mode as a locked card naming
   the gate and the way through it, instead of silently vanishing
   while its settings still affect the export. */
function ModeGateCard({
  title,
  subtitle,
  icon,
  testId,
  children,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <EditorCard title={title} subtitle={subtitle} icon={icon}>
      <div data-testid={testId} data-mode-gate="advanced" className="flex items-start gap-2.5">
        <Lock className="h-4 w-4 text-primary shrink-0 mt-0.5" />
        <p className="text-[11px] text-white/50 leading-relaxed">{children}</p>
      </div>
    </EditorCard>
  );
}

/* ── Component ─────────────────────────────────────────── */
export function ExportSection({
  scenes, settings, setSettings, projectId, audioUrl, rawProjectAudioUrl, masterAudioUrl, onGoToMusicStudio, onGoToEffects,
  onRenderMissingMix, canRenderMissingMix = false, directRenderStatus, masterCurrentTimeSec = 0, projectDurationSec = 0, isSimple = false, topic,
  handoffVideoUrl = null, onReplaceClipVideo,
}: ExportSectionProps) {
  const ms = settings.musicStudio;
  const va = ms.videoAudio;
  const { getAccessToken, profile } = useAuth();
  const { t } = useTranslation();
  const isLight = useIsLightTheme();

  /* ── Watermark decision (stack400 lane 3): the toggle below is the
     ONE export-time decision, on every plan — ON = branded export,
     free (A-01); OFF = clean export, 400 Visual Bucs reserved when the
     render starts (A-02/A-07). The old plan gate forced the watermark
     on for free/trial users here, in the price mirror, and on the
     server, so a clean export could never be priced or produced.
     isSubscriber is still derived for the FinalVideoExport prop (the
     pricing mirror uses it only for requests that omit the flag). ── */
  const FREE_PLANS = ["", "free", "trial", "none", "null"];
  const planValue = (profile?.plan ?? "").toLowerCase().trim();
  const isSubscriber = !FREE_PLANS.includes(planValue);
  const effectiveWatermark = settings.export.watermark;

  const [wmUploading, setWmUploading] = useState(false);
  const [wmError, setWmError] = useState<string | null>(null);
  const wmInputRef = useRef<HTMLInputElement>(null);

  /* ── Finished export URL — captured from FinalVideoExport so the
     multi-ratio card can render straight from the finished video. ── */
  const [finalVideoUrl, setFinalVideoUrl] = useState<string | null>(null);

  /* ── Audio reachability probe ── */
  const [audioReachable,  setAudioReachable ] = useState<boolean | null>(null);
  const [audioReachError, setAudioReachError] = useState<string | null>(null);
  const [audioChecking,   setAudioChecking  ] = useState(false);

  function setVideoAudio(patch: Partial<typeof va>) {
    setSettings({ ...settings, musicStudio: { ...ms, videoAudio: { ...va, ...patch } } });
  }
  function setExport(patch: Partial<typeof settings.export>) {
    setSettings({ ...settings, export: { ...settings.export, ...patch } });
  }
  function setExportRange(patch: Partial<typeof settings.export.exportRange>) {
    setExport({ exportRange: { ...settings.export.exportRange, ...patch } });
  }

  async function handleWatermarkFile(file: File) {
    if (!file.type.startsWith("image/")) {
      setWmError(t("exportSection.wmTypeError"));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setWmError(t("exportSection.wmSizeError"));
      return;
    }
    setWmUploading(true);
    setWmError(null);
    try {
      const token = await getAccessToken();
      const buf = await file.arrayBuffer();
      const res = await fetch("/api/upload-watermark", {
        method: "POST",
        headers: {
          "Content-Type": file.type,
          Authorization: `Bearer ${token ?? ""}`,
        },
        body: buf,
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(apiErrorMessage(body, t("exportSection.uploadFailed")));
      }
      const { url } = (await res.json()) as { url: string };
      setExport({ customWatermarkUrl: url });
    } catch (err) {
      setWmError(plainErrorText(err, t("exportSection.uploadFailed")));
    } finally {
      setWmUploading(false);
    }
  }

  const audioResolution = useMemo(
    () => resolveVideoAudio(ms, audioUrl),
    [va.source, audioUrl, ms.exports],
  );
  const resolvedAudioUrl = audioResolution.url;

  /* Probe resolved URL whenever it changes */
  useEffect(() => {
    if (!resolvedAudioUrl) {
      setAudioReachable(false);
      setAudioReachError(audioUrl === null ? t("exportSection.probeNoProjectUrl") : t("exportSection.probeUnresolved"));
      return;
    }
    let cancelled = false;
    setAudioChecking(true);
    setAudioReachable(null);
    setAudioReachError(null);
    fetch(resolvedAudioUrl, { method: "HEAD" })
      .then((r) => {
        if (!cancelled) {
          setAudioReachable(r.ok);
          if (!r.ok) setAudioReachError(t("exportSection.probeUnreachable"));
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setAudioReachable(false);
          setAudioReachError(plainErrorText(e, t("exportSection.fetchFailed")));
        }
      })
      .finally(() => { if (!cancelled) setAudioChecking(false); });
    return () => { cancelled = true; };
  }, [resolvedAudioUrl, audioUrl]);

  const selectedOption = AUDIO_SOURCE_OPTIONS.find((o) => o.value === va.source)!;
  const isAvailable = isSourceAvailable(va.source, audioUrl, ms.exports);
  const selectedMixMissing = audioResolution.missingExport && va.source !== "uploaded" && va.source !== "none";

  const audioSourceLabel = selectedOption ? t(selectedOption.labelKey) : "";
  const aspectRatio = settings.export.format;

  /* ── Export range ── */
  const exportRange = settings.export.exportRange ?? { mode: "full" as ExportRangeMode, customStartSec: 0, customEndSec: 30 };
  const rangeMode = exportRange.mode;

  // Local input state for custom start/end (string so user can type freely)
  const [customStartInput, setCustomStartInput] = useState(() => fmtTimecode(exportRange.customStartSec));
  const [customEndInput,   setCustomEndInput  ] = useState(() => fmtTimecode(exportRange.customEndSec));

  // Local input state for the audio start offset (string so user can type freely)
  const [startSecInput, setStartSecInput] = useState(() => fmtTimecode(ms.videoAudio.startSec ?? 0));

  const projectDur = projectDurationSec > 0 ? projectDurationSec : 60;
  const resolved   = resolveRange(rangeMode, exportRange.customStartSec, exportRange.customEndSec, projectDur);

  // Validation
  const startValid = resolved.startSec >= 0;
  const endValid   = resolved.endSec > resolved.startSec && resolved.endSec <= projectDur + 0.5;
  const rangeValid = startValid && endValid;

  const exportDuration = Math.max(0, resolved.endSec - resolved.startSec);
  const isFullExport   = rangeMode === "full";

  const RANGE_MODE_OPTIONS: { value: ExportRangeMode; labelKey: string }[] = [
    { value: "full",     labelKey: "exportSection.rangeFull"    },
    { value: "first-10", labelKey: "exportSection.rangeFirst10" },
    { value: "first-15", labelKey: "exportSection.rangeFirst15" },
    { value: "first-30", labelKey: "exportSection.rangeFirst30" },
    { value: "custom",   labelKey: "exportSection.rangeCustom"  },
  ];

  return (
    <div className="space-y-5">

      {/* ── AI Edit shortcut ── */}
      {onGoToEffects && (
        <button
          onClick={onGoToEffects}
          className="w-full flex items-center gap-3 px-4 py-3 rounded-xl border border-primary/20 bg-primary/5 hover:bg-primary/10 transition-colors text-left group"
        >
          <span className="h-7 w-7 rounded-lg bg-primary/15 border border-primary/25 flex items-center justify-center shrink-0">
            <Download className="h-3.5 w-3.5 text-primary rotate-180" />
          </span>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-black text-white group-hover:text-primary transition-colors">
              {t("exportSection.aiEditTitle")} {settings.aiEdit?.applied ? t("exportSection.aiEditApplied") : t("exportSection.aiEditGo")}
            </p>
            <p className="text-[10px] text-white/50 mt-0.5">
              {settings.aiEdit?.applied
                ? t("exportSection.aiEditActive", { style: settings.aiEdit.style })
                : t("exportSection.aiEditHint")}
            </p>
          </div>
        </button>
      )}

      {/* ── Audio Source ── */}
      <EditorCard
        title={t("exportSection.audioSourceTitle")}
        subtitle={t("exportSection.audioSourceSubtitle")}
        icon={<Volume2 className="h-4 w-4" />}
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-2">
            {AUDIO_SOURCE_OPTIONS.map((opt) => {
              const avail = isSourceAvailable(opt.value, audioUrl, ms.exports);
              const active = va.source === opt.value;
              return (
                <button aria-pressed={active}
                  key={opt.value}
                  type="button"
                  onClick={() => setVideoAudio({ source: opt.value })}
                  data-testid={`audio-source-${opt.value}`}
                  className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-colors ${
                    active
                      ? "border-primary/50 bg-primary/10"
                      : avail
                      ? "border-white/10 bg-white/[0.03] hover:border-white/20"
                      : "border-white/10 bg-white/[0.02] opacity-60 hover:border-white/10"
                  }`}
                >
                  <span className={`shrink-0 ${active ? "text-primary" : avail ? "text-white/50" : "text-white/45"}`}>
                    {opt.icon}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className={`text-sm font-bold block ${active ? "text-primary" : "text-white/80"}`}>
                      {t(opt.labelKey)}
                    </span>
                    <span className="text-[11px] text-white/50 block">{t(opt.descKey)}</span>
                  </span>
                  {avail ? (
                    <span className="text-[10px] font-bold text-green-400/70 shrink-0">{t("exportSection.available")}</span>
                  ) : opt.value !== "none" ? (
                    <span className="text-[10px] font-bold text-white/45 shrink-0">{t("exportSection.notExported")}</span>
                  ) : null}
                  {active && (
                    <span className="ml-1 h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
                  )}
                </button>
              );
            })}
          </div>

           {/* Not available / fallback warning */}
           {(!isAvailable && va.source !== "none") && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-500/20 bg-amber-500/5">
              <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                 <p className="text-xs font-semibold text-amber-300">
                   {selectedMixMissing ? t("exportSection.mixMissingTitle") : t("exportSection.audioUnavailableTitle")}
                 </p>
                <p className="text-xs text-amber-200/60 mt-0.5 leading-relaxed">
                   {selectedMixMissing
                     ? t("exportSection.mixMissingBody", {
                         label: t(VIDEO_AUDIO_SOURCE_LABEL_KEYS[va.source]),
                         fallback:
                           audioResolution.fallbackSource === "project-audio"
                             ? t("exportSection.fallbackUploadedSong")
                             : audioResolution.fallbackSource === "first-stem"
                             ? t("exportSection.fallbackFirstStem")
                             : t("exportSection.fallbackNoAudio"),
                       })
                     : va.source === "uploaded" && !rawProjectAudioUrl && !audioUrl
                    ? t("exportSection.noAudioSavedBody")
                    : va.source === "uploaded"
                    ? t("exportSection.audioUnresolvedBody")
                    : t("exportSection.noExportFound", { source: (audioSourceLabel || "export").toLowerCase() })}
                    {selectedMixMissing && (onRenderMissingMix || onGoToMusicStudio) && (
                     <>
                       {" "}
                       <button
                         type="button"
                         onClick={canRenderMissingMix ? onRenderMissingMix : onGoToMusicStudio}
                         disabled={directRenderStatus?.status === "rendering"}
                         data-testid="btn-render-missing-mix"
                         className="inline-flex items-center gap-1 underline text-amber-300 hover:text-amber-200 transition-colors disabled:opacity-60"
                       >
                         {directRenderStatus?.status === "rendering" ? (
                           <><Loader2 className="h-3 w-3 animate-spin no-underline" /> {t("exportSection.rendering")}</>
                         ) : canRenderMissingMix ? (
                           t("exportSection.renderMixNow")
                         ) : (
                           t("exportSection.openMusicStudio")
                         )}
                       </button>
                     </>
                   )}
                   {!selectedMixMissing && va.source !== "uploaded" && onGoToMusicStudio && (
                    <>
                      {" "}
                      <button type="button" onClick={onGoToMusicStudio} className="underline text-amber-300 hover:text-amber-200 transition-colors">
                        {t("exportSection.openMusicStudio")}
                      </button>
                    </>
                  )}
                </p>
              </div>
            </div>
          )}
        </div>
      </EditorCard>

      {/* ── Audio Options — Advanced-mode gate shown honestly in Simple:
          the settings still apply to the export, so the card must not
          silently vanish. ── */}
      {isSimple && va.source !== "none" && (
        <ModeGateCard
          title={t("exportSection.audioOptionsTitle")}
          subtitle={t("exportSection.audioOptionsSubtitle")}
          icon={<Music2 className="h-4 w-4" />}
          testId="export-audio-options-gate"
        >
          {t("exportSection.audioOptionsGateBody")}
        </ModeGateCard>
      )}
      {!isSimple && va.source !== "none" && (
        <EditorCard
          title={t("exportSection.audioOptionsTitle")}
          subtitle={t("exportSection.audioOptionsSubtitle")}
          icon={<Music2 className="h-4 w-4" />}
        >
          <div className="flex flex-wrap gap-2">
            <Chip
              active={va.fadeIn > 0}
              onClick={() => setVideoAudio({ fadeIn: va.fadeIn > 0 ? 0 : 2 })}
            >
              {t("exportSection.fadeInChip")}{va.fadeIn > 0 ? t("exportSection.fadeSecondsSuffix", { sec: va.fadeIn.toFixed(1) }) : ""}
            </Chip>
            <Chip
              active={va.fadeOut > 0}
              onClick={() => setVideoAudio({ fadeOut: va.fadeOut > 0 ? 0 : 2 })}
            >
              {t("exportSection.fadeOutChip")}{va.fadeOut > 0 ? t("exportSection.fadeSecondsSuffix", { sec: va.fadeOut.toFixed(1) }) : ""}
            </Chip>
            <Chip
              active={va.loopAudio}
              onClick={() => setVideoAudio({ loopAudio: !va.loopAudio })}
            >
              {t("exportSection.loopChip")}
            </Chip>
          </div>
          <p className="text-[10px] text-white/45 mt-2">
            {t("exportSection.fadeHint")}
          </p>

          {/* Song start point — nudges where in the track playback begins */}
          <div className="mt-4 pt-3 border-t border-white/10 space-y-2">
            <label className="text-[11px] text-white/40 font-semibold uppercase tracking-widest">
              {t("exportSection.songStartLabel")}
            </label>
            <p className="text-[10px] text-white/45">
              {t("exportSection.songStartHint")}
            </p>
            <div className="flex gap-2 items-center">
              <input aria-label={t("exportSection.songStartLabel")}
                type="text"
                value={startSecInput}
                onChange={(e) => setStartSecInput(e.target.value)}
                onBlur={() => {
                  const v = Math.max(0, parseSec(startSecInput));
                  setVideoAudio({ startSec: v });
                  setStartSecInput(fmtTimecode(v));
                }}
                placeholder="00:00.000"
                className="flex-1 bg-white/[0.04] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-white/80 focus:outline-none focus:border-primary/40 focus:bg-white/5"
              />
              <button
                type="button"
                title={t("exportSection.setStartTitle")}
                onClick={() => {
                  const v = Math.max(0, masterCurrentTimeSec);
                  setVideoAudio({ startSec: v });
                  setStartSecInput(fmtTimecode(v));
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/5 hover:bg-primary/10 text-primary text-[10px] font-bold transition-colors shrink-0"
              >
                <Crosshair className="h-3 w-3" /> {t("exportSection.setFromPlayhead")}
              </button>
              {va.startSec > 0 && (
                <button
                  type="button"
                  title={t("exportSection.resetTitle")}
                  onClick={() => {
                    setVideoAudio({ startSec: 0 });
                    setStartSecInput(fmtTimecode(0));
                  }}
                  className="px-3 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/5 text-white/50 text-[10px] font-bold transition-colors shrink-0"
                >
                  {t("exportSection.reset")}
                </button>
              )}
            </div>
            {va.startSec > 0 && (
              <p className={`text-[11px] leading-relaxed ${isLight ? "text-cyan-800" : "text-cyan-300/80"}`}>
                {t("exportSection.playbackBeginNote", { time: fmtTimecode(va.startSec) })}
              </p>
            )}
          </div>

          {va.loopAudio && (
            <p className="text-[11px] text-white/50 mt-2 leading-relaxed">
              {t("exportSection.loopNote")}
            </p>
          )}
          {!va.loopAudio && (
            <p className="text-[11px] text-white/50 mt-2 leading-relaxed">
              {t("exportSection.noLoopNote")}
            </p>
          )}
        </EditorCard>
      )}

      {/* ── Export Format ── */}
      <EditorCard
        title={t("exportSection.formatTitle")}
        subtitle={t("exportSection.formatSubtitle")}
        icon={<Download className="h-4 w-4" />}
      >
        <div className="space-y-5">
          {/* Active format read-only status */}
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 flex items-center justify-between gap-2">
            <span className="text-[10px] text-white/40">{t("exportSection.canvasFormat")}</span>
            <span className="text-[10px] font-bold text-white/60 font-mono">
              {settings.export.format ?? "9:16"} · {(() => {
                const [w, h] = (settings.export.format ?? "9:16").split(":").map(Number);
                const dims: Record<string, string> = { "9:16": "1080×1920", "16:9": "1920×1080", "1:1": "1080×1080", "4:5": "1080×1350" };
                return dims[settings.export.format ?? "9:16"] ?? `${w}:${h}`;
              })()}
            </span>
          </div>
          {!isSimple && (
            <Field label={t("videoExport.fResolution")}>
              <Segmented
                value={settings.export.resolution}
                options={RESOLUTION_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
                onChange={(v) => setExport({ resolution: v })}
              />
            </Field>
          )}
          {isSimple && (
            <Field label={t("videoExport.fResolution")}>
              <div
                data-testid="export-resolution-gate"
                data-mode-gate="advanced"
                className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2"
                title={t("exportSection.resolutionGateTitle")}
              >
                <Lock className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="text-xs font-bold text-white/60 capitalize">{settings.export.resolution}</span>
                <span className="text-[10px] text-white/40">{t("exportSection.resolutionGateNote")}</span>
              </div>
            </Field>
          )}
          {/* ── Platform presets: one tap sets format + resolution ── */}
          <div>
            <p className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1.5">{t("exportSection.platformPresets")}</p>
            <div className="grid grid-cols-2 gap-1.5">
              {([
                { name: "YouTube", format: "16:9", resolution: "1080p", descKey: "exportSection.presetLandscape" },
                { name: "TikTok", format: "9:16", resolution: "1080p", descKey: "exportSection.presetVertical" },
                { nameKey: "exportSection.reelsShortsName", format: "9:16", resolution: "1080p", descKey: "exportSection.presetVertical" },
                { name: "Instagram", format: "4:5", resolution: "1080p", descKey: "exportSection.presetPortrait" },
              ] as { name?: string; nameKey?: string; format: string; resolution: string; descKey: string }[]).map((p) => {
                const active = (settings.export.format ?? "9:16") === p.format;
                return (
                  <button aria-pressed={active} key={p.name ?? p.nameKey} type="button"
                    onClick={() => setExport({ format: p.format as typeof settings.export.format, resolution: p.resolution as typeof settings.export.resolution })}
                    title={`${p.nameKey ? t(p.nameKey) : p.name}: ${t(p.descKey)}`}
                    className={`px-2 py-2 rounded-lg text-left border transition-colors ${
                      active
                        ? "border-[#C9A84C]/50 bg-[#C9A84C]/10"
                        : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                    }`}>
                    <span className={`block text-[11px] font-black ${active ? "text-[#C9A84C]" : "text-white/80"}`}>{p.nameKey ? t(p.nameKey) : p.name}</span>
                    <span className="block text-[9px] text-white/40 font-mono">{t(p.descKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </EditorCard>

      {/* ── Export Options: Watermark — always visible so anyone can find the toggle.
           Simple 123: no hunting through modes for a paid feature. ── */}
      <EditorCard
        title={t("exportSection.watermarkTitle")}
        subtitle={t("exportSection.watermarkSubtitle")}
        icon={<ImageIcon className="h-4 w-4" />}
      >
        <div className="space-y-4">
          {/* Toggle — the export-time watermark decision, every plan:
              ON = branded + free; OFF = clean at the ruled 400 VB. */}
          <Chip
            active={effectiveWatermark}
            onClick={() => setExport({ watermark: !settings.export.watermark })}
          >
            {t("exportSection.watermarkChip")}
          </Chip>
          <p className="text-[11px] text-white/40 leading-relaxed">
            {effectiveWatermark
              ? t("exportSection.wmBrandedNote")
              : t("exportSection.wmCleanNote")}
          </p>

          {settings.export.watermark && (
            <div className="space-y-3">
              {/* Custom watermark preview or BDV default */}
              {settings.export.customWatermarkUrl ? (
                <div className="flex items-center gap-3 p-3 rounded-xl border border-primary/20 bg-primary/5">
                  <img
                    src={settings.export.customWatermarkUrl}
                    alt={t("exportSection.customWmAlt")}
                    className="h-10 w-auto max-w-[120px] object-contain rounded"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-white/80">{t("exportSection.customWmTitle")}</p>
                    <p className="text-[11px] text-white/50 mt-0.5">{t("exportSection.customWmNote")}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setExport({ customWatermarkUrl: null });
                      if (wmInputRef.current) wmInputRef.current.value = "";
                    }}
                    className="shrink-0 p-1 rounded-lg hover:bg-white/10 text-white/40 hover:text-white/70 transition-colors"
                    aria-label={t("exportSection.removeWm")}
                    title={t("exportSection.removeWm")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-3 p-3 rounded-xl border border-white/10 bg-white/[0.03]">
                  <img
                    src={getDefaultWatermarkUrl(isLight)}
                    alt={t("exportSection.defaultWmAlt")}
                    className="h-10 w-auto max-w-[120px] object-contain"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-white/80">{t("exportSection.defaultWmTitle")}</p>
                    <p className="text-[11px] text-white/50 mt-0.5">{t("exportSection.defaultWmNote")}</p>
                  </div>
                </div>
              )}

              {/* Upload custom */}
              <div>
                <input aria-label={t("exportSection.uploadWmAria")}
                  ref={wmInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleWatermarkFile(file);
                  }}
                />
                <button
                  type="button"
                  onClick={() => wmInputRef.current?.click()}
                  disabled={wmUploading}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/5 text-xs text-white/50 hover:text-white/70 transition-colors disabled:opacity-50 disabled:cursor-not-allowed w-full"
                >
                  {wmUploading
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    : <Upload className="h-3.5 w-3.5 shrink-0" />}
                  <span>{wmUploading ? t("exportSection.uploading") : settings.export.customWatermarkUrl ? t("exportSection.replaceImage") : t("exportSection.uploadOwnLogo")}</span>
                  <span className="ml-auto text-[10px] text-white/45">{t("exportSection.wmFormatsNote")}</span>
                </button>
                {wmError && (
                  <p className="text-[11px] text-red-400 mt-1.5">{wmError}</p>
                )}
              </div>
            </div>
          )}
        </div>
      </EditorCard>

      {/* ── Caption Export — gated card in Simple: the mode still applies
          to the export, so it is named, not vanished. ── */}
      {isSimple && (
        <ModeGateCard
          title={t("exportSection.captionExportTitle")}
          subtitle={t("exportSection.captionGateSubtitle")}
          icon={<Subtitles className="h-4 w-4" />}
          testId="export-caption-export-gate"
        >
          {t("exportSection.captionGateBody", { mode: (settings.export.captionExportMode as CaptionExportMode) ?? "burn" })}
        </ModeGateCard>
      )}
      {!isSimple && (
      <CaptionExportCard
        mode={(settings.export.captionExportMode as CaptionExportMode) ?? "burn"}
        hasCaptions={settings.captions.enabled && settings.captions.lines.length > 0}
        onChange={(m) => setExport({ captionExportMode: m })}
      />
      )}

      {/* ── Export Audio Debug — pure diagnostic readout, no settings:
          designed-hidden in Simple (Lane 6 board G-10); the Export
          Doctor gate card below points Simple users to Advanced for
          export diagnostics. ── */}
      {!isSimple && (
      <EditorCard title={t("exportSection.debugTitle")} subtitle={t("exportSection.debugSubtitle")}>
        <div className="space-y-1">
          {([
            [t("exportSection.dbgProjectUrl"),      !!rawProjectAudioUrl,               rawProjectAudioUrl ? t("videoExport.readyFieldYes") : t("exportSection.dbgNoProjectUrl")],
            [t("exportSection.dbgMasterUrl"), !!masterAudioUrl,                  masterAudioUrl ? t("videoExport.readyFieldYes") : t("videoExport.no")],
            [t("exportSection.dbgExportUrl"),        !!resolvedAudioUrl,                resolvedAudioUrl ? t("videoExport.readyFieldYes") : t("videoExport.no")],
            [t("exportSection.dbgAudioSelected"),               !!resolvedAudioUrl && va.source !== "none", resolvedAudioUrl && va.source !== "none" ? t("videoExport.readyFieldYes") : t("videoExport.no")],
            [t("exportSection.dbgAudioSource"),                 true,                               va.source],
            [t("exportSection.dbgAudioName"),      true,                               rawProjectAudioUrl ? t("exportSection.uploadedSong") : ms.stems.length > 0 ? t("exportSection.stemsUsingFirst", { count: ms.stems.length }) : t("videoExport.valueNone")],
            [t("exportSection.dbgAudioDuration"),               true,                               "—"],
            [t("exportSection.dbgReachable"),         audioReachable === true,            audioChecking ? t("videoExport.checking") : audioReachable === true ? t("videoExport.readyFieldYes") : audioReachable === false ? t("videoExport.readyFieldNo") : "—"],
            [t("exportSection.dbgLastError"),             false,                              audioReachError ?? t("videoExport.valueNone")],
            [t("exportSection.dbgUsingMaster"),   !!resolvedAudioUrl,                 resolvedAudioUrl ? t("videoExport.readyFieldYes") : t("videoExport.no")],
          ] as [string, boolean, string][]).map(([label, ok, value]) => (
            <div key={label} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-white/50 font-mono">{label}:</span>
              <span className={`font-semibold font-mono ${ok ? "text-green-400/70" : value.startsWith("no") || value.endsWith("✗") ? "text-amber-400" : "text-white/45"}`}>
                {value}
              </span>
            </div>
          ))}
          {!resolvedAudioUrl && (
            <p className="text-[11px] text-amber-400 pt-1 border-t border-white/10 leading-relaxed">
              {!rawProjectAudioUrl && ms.stems.length === 0
                ? t("exportSection.dbgNoAudioSaved")
                : !rawProjectAudioUrl && ms.stems.length > 0
                ? t("exportSection.dbgStemsFound")
                : t("exportSection.dbgSourceUnresolved")}
            </p>
          )}
        </div>
      </EditorCard>
      )}

      {/* ── Export Range — gated card in Simple: a set range still bounds
          the export, so the effective range is named, not hidden. ── */}
      {isSimple && (
        <ModeGateCard
          title={t("exportSection.rangeTitle")}
          subtitle={t("exportSection.rangeSubtitle")}
          icon={<Scissors className="h-4 w-4" />}
          testId="export-range-gate"
        >
          {t("exportSection.rangeGateBody", { range: rangeMode === "full" ? t("exportSection.rangeFullVideo") : rangeMode })}
        </ModeGateCard>
      )}
      {!isSimple && (
      <EditorCard
        title={t("exportSection.rangeTitle")}
        subtitle={t("exportSection.rangeSubtitle")}
        icon={<Scissors className="h-4 w-4" />}
      >
        <div className="space-y-4">
          {/* Mode selector */}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {RANGE_MODE_OPTIONS.map((opt) => (
              <button aria-pressed={rangeMode === opt.value}
                key={opt.value}
                type="button"
                onClick={() => setExportRange({ mode: opt.value })}
                className={`px-3 py-2 rounded-lg border text-xs font-bold transition-colors ${
                  rangeMode === opt.value
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-white/10 bg-white/[0.03] text-white/50 hover:border-white/20"
                }`}
              >
                {t(opt.labelKey)}
              </button>
            ))}
          </div>

          {/* Custom start / end inputs */}
          {rangeMode === "custom" && (
            <div className="space-y-3">
              {/* Start time */}
              <div className="space-y-1">
                <label className="text-[11px] text-white/40 font-semibold uppercase tracking-widest">{t("exportSection.startTimeLabel")}</label>
                <div className="flex gap-2">
                  <input aria-label={t("exportSection.startTimeLabel")}
                    type="text"
                    value={customStartInput}
                    onChange={(e) => setCustomStartInput(e.target.value)}
                    onBlur={() => {
                      const v = Math.max(0, parseSec(customStartInput));
                      setExportRange({ customStartSec: v });
                      setCustomStartInput(fmtTimecode(v));
                    }}
                    placeholder="00:00.000"
                    className="flex-1 bg-white/[0.04] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-white/80 focus:outline-none focus:border-primary/40 focus:bg-white/5"
                  />
                  <button
                    type="button"
                    title={t("exportSection.setStartTitle")}
                    onClick={() => {
                      const v = Math.max(0, masterCurrentTimeSec);
                      setExportRange({ customStartSec: v });
                      setCustomStartInput(fmtTimecode(v));
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/5 hover:bg-primary/10 text-primary text-[10px] font-bold transition-colors shrink-0"
                  >
                    <Crosshair className="h-3 w-3" /> {t("exportSection.setFromPlayhead")}
                  </button>
                </div>
              </div>

              {/* End time */}
              <div className="space-y-1">
                <label className="text-[11px] text-white/40 font-semibold uppercase tracking-widest">{t("exportSection.endTimeLabel")}</label>
                <div className="flex gap-2">
                  <input aria-label={t("exportSection.endTimeLabel")}
                    type="text"
                    value={customEndInput}
                    onChange={(e) => setCustomEndInput(e.target.value)}
                    onBlur={() => {
                      const v = Math.max(0, parseSec(customEndInput));
                      setExportRange({ customEndSec: v });
                      setCustomEndInput(fmtTimecode(v));
                    }}
                    placeholder="00:10.000"
                    className="flex-1 bg-white/[0.04] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-white/80 focus:outline-none focus:border-primary/40 focus:bg-white/5"
                  />
                  <button
                    type="button"
                    title={t("exportSection.setEndTitle")}
                    onClick={() => {
                      const v = Math.max(0, masterCurrentTimeSec);
                      setExportRange({ customEndSec: v });
                      setCustomEndInput(fmtTimecode(v));
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/5 hover:bg-primary/10 text-primary text-[10px] font-bold transition-colors shrink-0"
                  >
                    <Crosshair className="h-3 w-3" /> {t("exportSection.setFromPlayhead")}
                  </button>
                </div>
              </div>

              {/* Validation errors */}
              {!startValid && (
                <p className="text-[11px] text-red-400">{t("exportSection.errStartBelowZero")}</p>
              )}
              {resolved.endSec <= resolved.startSec && startValid && (
                <p className="text-[11px] text-red-400">{t("exportSection.errEndAfterStart")}</p>
              )}
              {resolved.endSec > projectDur + 0.5 && (
                <p className="text-[11px] text-amber-400">{t("exportSection.errEndExceeds", { duration: fmtTimecode(projectDur) })}</p>
              )}
            </div>
          )}

          {/* Range slider (shows when not full) */}
          {rangeMode !== "full" && projectDur > 0 && (
            <div className="space-y-1">
              <div className="flex justify-between text-[10px] font-mono text-white/45">
                <span>{fmtTimecode(0)}</span>
                <span>{fmtTimecode(projectDur)}</span>
              </div>
              <RangeSlider
                min={0}
                max={projectDur}
                start={resolved.startSec}
                end={Math.min(resolved.endSec, projectDur)}
                onStartChange={(v) => {
                  setExportRange({ mode: "custom", customStartSec: Math.round(v * 1000) / 1000 });
                  setCustomStartInput(fmtTimecode(v));
                }}
                onEndChange={(v) => {
                  setExportRange({ mode: "custom", customEndSec: Math.round(v * 1000) / 1000 });
                  setCustomEndInput(fmtTimecode(v));
                }}
              />
            </div>
          )}

          {/* Time info */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            {[
              [t("exportSection.infoProjectDuration"), fmtTimecode(projectDur)],
              [t("exportSection.infoExportDuration"),  fmtTimecode(exportDuration)],
              [t("exportSection.infoSelectedStart"),   fmtTimecode(resolved.startSec)],
              [t("exportSection.infoSelectedEnd"),     fmtTimecode(Math.min(resolved.endSec, projectDur))],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2">
                <p className="text-[10px] text-white/50">{label}</p>
                <p className="text-xs font-mono font-bold text-white/70 mt-0.5">{value}</p>
              </div>
            ))}
          </div>

          {/* Range status debug */}
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] overflow-hidden">
            <div className="px-3 py-1.5 border-b border-white/10 bg-white/[0.03]">
              <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("exportSection.rangeStatusTitle")}</p>
            </div>
            <div className="divide-y divide-white/5">
              {([
                [t("exportSection.rsMode"),         null,          rangeMode],
                [t("exportSection.rsStart"),               startValid,     fmtTimecode(resolved.startSec)],
                [t("exportSection.rsEnd"),                 endValid,       fmtTimecode(resolved.endSec)],
                [t("exportSection.rsDuration"),         exportDuration > 0, `${exportDuration.toFixed(2)}s`],
                [t("exportSection.rsSent"),   !isFullExport && rangeValid, !isFullExport && rangeValid ? t("videoExport.readyFieldYes") : isFullExport ? t("exportSection.rsNaFull") : t("exportSection.rsNoInvalid")],
                [t("exportSection.rsUsed"), !isFullExport && rangeValid, !isFullExport && rangeValid ? t("videoExport.readyFieldYes") : isFullExport ? t("exportSection.rsNaFull") : t("exportSection.rsPending")],
                [t("exportSection.rsValidation"),               rangeValid,     rangeValid ? t("exportSection.rsPassed") : t("exportSection.rsFailed")],
              ] as [string, boolean | null, string][]).map(([label, ok, value]) => (
                <div key={label} className="flex items-center justify-between px-3 py-1.5 gap-2">
                  <span className="text-[10px] text-white/40">{label}</span>
                  <span className={`text-[10px] font-mono font-bold ${
                    ok === true ? "text-green-400" : ok === false ? "text-red-400" : "text-white/50"
                  }`}>{value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </EditorCard>
      )}

      {/* ── Final Video Export ── */}
      <FinalVideoExport
        scenes={scenes}
        projectId={projectId}
        audioUrl={resolvedAudioUrl}
        masterAudioUrl={masterAudioUrl ?? null}
        audioSource={va.source}
        audioSourceLabel={audioSourceLabel}
        fadeAudioInSec={va.fadeIn}
        fadeAudioOutSec={va.fadeOut}
        loopAudio={va.loopAudio}
        audioStartSec={va.startSec ?? 0}
        matchVideoLength={va.matchVideoLength}
        addWatermark={effectiveWatermark}
        customWatermarkUrl={settings.export.customWatermarkUrl}
        watermarkPosition={settings.watermarkPosition ?? "bottom-right"}
        watermarkSize={settings.watermarkSize ?? "medium"}
        watermarkMargin={settings.watermarkMargin ?? 16}
        aspectRatio={aspectRatio}
        resolution={settings.export.resolution}
        captions={settings.captions}
        captionExportMode={(settings.export.captionExportMode as CaptionExportMode) ?? "burn"}
        branding={settings.branding}
        exportRangeStart={isFullExport ? null : rangeValid ? resolved.startSec : null}
        exportRangeEnd={isFullExport ? null : rangeValid ? resolved.endSec : null}
        exportRangeLabel={isFullExport ? undefined : `${fmtTimecode(resolved.startSec)} → ${fmtTimecode(Math.min(resolved.endSec, projectDur))}`}
        rangeInvalid={!isFullExport && !rangeValid}
        rangeInvalidReason={
          !isFullExport && !rangeValid
            ? !startValid
              ? t("exportSection.rangeInvalidStart")
              : resolved.endSec <= resolved.startSec
              ? t("exportSection.rangeInvalidEnd")
              : t("exportSection.rangeInvalidExceeds")
            : undefined
        }
        clipTransitions={scenes.filter(isExportSelected).map((s) => {
          const clip = getClipEdit(settings, s.id);
          if (!clip.transition || clip.transition === "Cut") return null;
          return { type: clip.transition, duration: clip.transitionDuration ?? 1.0 };
        })}
        clipProTools={scenes.filter(isExportSelected).map((s) => {
          const clip = getClipEdit(settings, s.id);
          const pt = clip.proTools;
          // Keyframes ride inside the pro-tools payload (server reads
          // proTools.keyframes) — before Stack 5 they were never sent, so
          // keyframed clips silently exported without their animation.
          const withKeyframes = clip.keyframes?.length
            ? { ...pt, keyframes: clip.keyframes }
            : pt;
          return proToolsActive(pt) || clip.keyframes?.length ? withKeyframes : null;
        })}
        overlayItems={lanesToOverlayItems(resolveLanes({ lanes: settings.lanes, overlayItems: settings.overlayItems, captionLines: settings.captions.lines }))}
        adjustmentItems={resolveLanes({ lanes: settings.lanes, overlayItems: settings.overlayItems, captionLines: settings.captions.lines }).adjustmentLane.items.map((it) => ({ startSec: it.startSec, endSec: it.endSec, colorCorrection: it.colorCorrection, effects: it.effects }))}
        ducking={buildExportDucking(settings.audioDucking)}
        timelineLayout={settings.timelineLayout}
        clipEdits={settings.clips}
        audioDurationSec={settings.musicStudio.videoAudio.duration}
        songCrop={settings.musicStudio.songCrop}
        effects={settings.effects}
        overlays={settings.overlays}
        overlayIntensity={settings.overlayIntensity}
        fitMode={settings.export.fitMode ?? "fill"}
        isSubscriber={isSubscriber}
        onExportComplete={(record) => setFinalVideoUrl(record.final_video_url ?? null)}
      />

      {/* ── Proxy Editing (board 184): low-res proxies for smooth
          editing of heavy originals, docked here in the Export tab.
          Export always renders from the full-res originals. ── */}
      <ProxyEditingCard scenes={scenes} projectId={projectId} />

      {/* ── Export for all platforms: one-click multi-ratio export ── */}
      <MultiRatioExportCard videoUrl={finalVideoUrl ?? handoffVideoUrl} topic={topic} />

      {/* ── Smart Reframe — Subject Tracking: re-crop ONE clip to a new
          shape with the crop following the subject (POST /api/auto-reframe).
          Distinct from the Pro Tools centre-crop chip: this is a render,
          priced per clip, with an honestly-labeled centre-crop fallback. ── */}
      <SubjectReframeCard
        scenes={scenes}
        videoUrl={finalVideoUrl ?? handoffVideoUrl}
        onReplaceClipVideo={onReplaceClipVideo}
        onUseAsExport={(url) => setFinalVideoUrl(url)}
      />

      {/* ── Publish to my profile: finished export → /publish prefilled ── */}
      {finalVideoUrl && (
        <PublishToProfileButton
          type="video"
          category="video"
          videoUrl={finalVideoUrl}
          title={topic || "My video"}
          from="/video-editor"
          fromLabel="Visual Vibes"
        />
      )}

      {/* ── Enter a live challenge: export → publish → auto-entered ── */}
      {finalVideoUrl && (
        <ChallengeEnterStrip
          videoUrl={finalVideoUrl}
          title={topic || "My video"}
          from="/video-editor"
          fromLabel="Visual Vibes"
        />
      )}

      {/* ── Post-export handoffs: carry the project into Promote + Money ── */}
      {finalVideoUrl && (() => {
        // Scheduler deep-link protocol (lib/scheduler-handoff): opens the
        // composer prefilled with this video + caption.
        const schedulerHref = buildSchedulerHref({
          caption: topic || "My video",
          media: finalVideoUrl,
        });
        const coverUrl = scenes.find((s) => s.thumbnailUrl)?.thumbnailUrl ?? "";
        const distributeHref = `/distribute?title=${encodeURIComponent(topic || "My video")}${coverUrl ? `&cover=${encodeURIComponent(coverUrl)}` : ""}`;
        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <a
              href={schedulerHref}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-primary/40 bg-primary/[0.06] px-5 py-3.5 text-sm font-bold text-primary hover:bg-primary/10 transition-all"
            >
              <CalendarClock className="h-4 w-4" /> {t("exportSection.scheduleBtn")}
            </a>
            <a
              href={distributeHref}
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-primary/40 bg-primary/[0.06] px-5 py-3.5 text-sm font-bold text-primary hover:bg-primary/10 transition-all"
            >
              <Rocket className="h-4 w-4" /> {t("exportSection.distributeBtn")}
            </a>
          </div>
        );
      })()}

      {/* ── Extract audio from the finished video ── */}
      <ExtractAudioCard videoUrl={finalVideoUrl} />

      {/* ── Auto-Clip: vertical promo clips from the same timeline ── */}
      <AutoClipSection
        scenes={scenes}
        settings={settings}
        projectId={projectId}
        projectDurationSec={projectDur}
        audioUrl={resolvedAudioUrl}
        getAccessToken={getAccessToken}
      />

      {/* Rank 6a: the export is not the end — the Get Paid finale is.
          The publish door is pre-wired with the finished video when
          there is one, so the drop lands on the publish desk ready. */}
      <CreationFinale
        surface={{
          id: "video-editor",
          path: "/video-editor",
          label: "Video Editor",
          publishType: "video",
        }}
      />
      {finalVideoUrl && (
        <p className="text-xs text-white/45">
          {t("exportSection.finishedNote")}{" "}
          <Link
            href={`/publish?type=video&videoUrl=${encodeURIComponent(finalVideoUrl)}&from=${encodeURIComponent("/video-editor")}&fromLabel=${encodeURIComponent("Video Editor")}`}
            className="font-bold text-[#e8c86a] hover:underline"
          >
            {t("exportSection.publishExact")}
          </Link>
        </p>
      )}

    </div>
  );
}

/* ── Caption Export Card ─────────────────────────────────── */
interface CaptionExportCardProps {
  mode: CaptionExportMode;
  hasCaptions: boolean;
  onChange: (m: CaptionExportMode) => void;
}

const CAPTION_EXPORT_OPTIONS: {
  value: CaptionExportMode;
  labelKey: string;
  descKey: string;
  icon: React.ReactNode;
  comingSoon?: boolean;
}[] = [
  {
    value: "off",
    labelKey: "exportSection.capOffLabel",
    descKey: "exportSection.capOffDesc",
    icon: <VolumeX className="h-3.5 w-3.5" />,
  },
  {
    value: "overlay",
    labelKey: "exportSection.capOverlayLabel",
    descKey: "exportSection.capOverlayDesc",
    icon: <Eye className="h-3.5 w-3.5" />,
  },
  {
    value: "burn",
    labelKey: "exportSection.capBurnLabel",
    descKey: "exportSection.capBurnDesc",
    icon: <Flame className="h-3.5 w-3.5" />,
  },
];

function CaptionExportCard({ mode, hasCaptions, onChange }: CaptionExportCardProps) {
  const { t } = useTranslation();
  return (
    <EditorCard
      title={t("exportSection.captionExportTitle")}
      subtitle={t("exportSection.captionCardSubtitle")}
      icon={<Subtitles className="h-4 w-4" />}
    >
      <div className="space-y-3">
        {!hasCaptions && (
          <div className="flex items-start gap-2.5 p-3 rounded-xl border border-white/10 bg-white/[0.03] text-xs text-white/50">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-white/45" />
            {t("exportSection.noCaptionsNote")}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2">
          {CAPTION_EXPORT_OPTIONS.map((opt) => {
            const active = mode === opt.value;
            return (
              <button aria-pressed={active}
                key={opt.value}
                type="button"
                onClick={() => onChange(opt.value)}
                className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-colors ${
                  active
                    ? "border-primary/50 bg-primary/10"
                    : "border-white/10 bg-white/[0.03] hover:border-white/20"
                }`}
              >
                <span className={`shrink-0 ${active ? "text-primary" : "text-white/40"}`}>
                  {opt.icon}
                </span>
                <span className="flex-1 min-w-0">
                  <span className={`text-sm font-bold block ${active ? "text-primary" : "text-white/80"}`}>
                    {t(opt.labelKey)}
                    {opt.comingSoon && (
                      <span className="ml-2 text-[9px] font-black uppercase tracking-widest text-amber-400 border border-amber-400/30 px-1.5 py-0.5 rounded-full align-middle">
                        {t("exportSection.comingSoon")}
                      </span>
                    )}
                  </span>
                  <span className="text-[11px] text-white/50 block mt-0.5">{t(opt.descKey)}</span>
                </span>
                {active && (
                  <span className="ml-1 h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
                )}
              </button>
            );
          })}
        </div>

        {mode === "burn" && (
          <div className="flex items-start gap-2.5 p-3 rounded-xl border border-green-500/20 bg-green-500/5">
            <AlertCircle className="h-4 w-4 text-green-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-green-300">{t("exportSection.burnConnectedTitle")}</p>
              <p className="text-xs text-green-200/60 mt-0.5 leading-relaxed">
                {t("exportSection.burnConnectedBody")}
              </p>
            </div>
          </div>
        )}

        {mode === "overlay" && (
          <p className="text-[11px] text-white/50 leading-relaxed px-1">
            {t("exportSection.overlayNotePre")}<strong className="text-white/50">{t("exportSection.capBurnLabel")}</strong>{" "}
            {t("exportSection.overlayNotePost")}
          </p>
        )}

        <div className="flex items-start gap-2 px-3 py-2 rounded-lg border border-white/[0.07] bg-white/[0.02] text-[10px] text-white/50 leading-relaxed">
          <Eye className="h-3 w-3 shrink-0 mt-0.5 text-white/20" />
          <span>
            {t("exportSection.previewNotePre")}{" "}
            <strong className="text-white/45">{t("exportSection.previewBurnedStyleName")}</strong>{t("exportSection.previewNotePost")}
          </span>
        </div>
      </div>
    </EditorCard>
  );
}

/* ── Small aspect ratio preview icon ───────────────────── */
function AspectRatioIcon({ ratio, active }: { ratio: VideoFormat; active: boolean }) {
  const cls = `rounded border ${active ? "border-primary/60 bg-primary/20" : "border-white/25 bg-white/5"}`;
  if (ratio === "9:16") return <div className={`${cls} w-4 h-7`} />;
  if (ratio === "16:9") return <div className={`${cls} w-7 h-4`} />;
  return <div className={`${cls} w-5 h-5`} />;
}
