import { apiErrorMessage, apiThrowMessage, plainErrorText } from "../lib/api-error";
import { useState, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Download, Film, Loader2, AlertTriangle, CheckCircle2, XCircle,
  Clapperboard, ExternalLink, Check, Minus, Volume2, VolumeX,
  Shield, RefreshCw, ChevronDown, ChevronUp, MessageCircle,
  SlidersHorizontal, Share2, CalendarClock, FileCode2,
} from "lucide-react";
import { InstagramIcon } from "@/components/ui/instagram-icon";
import { buildSchedulerHref } from "@/lib/scheduler-handoff";
import { notifyQualifyingMoment } from "@/lib/feedback-prompt";
import { FacebookIcon } from "@/components/ui/facebook-icon";
import { TikTokIcon } from "@/components/ui/tiktok-icon";
import { Button } from "@/components/ui/button";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useAuth } from "@/contexts/AuthContext";
import { useHubProject } from "@/lib/hub-project";
import { useToast } from "@/hooks/use-toast";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import ConfettiBurst from "@/components/artist/confetti-burst";
import { InstagramPostModal } from "@/components/InstagramPostModal";
import { FacebookPostModal } from "@/components/FacebookPostModal";
import { TikTokPostModal } from "@/components/TikTokPostModal";
import { XPostModal } from "@/components/XPostModal";
import { XIcon } from "@/components/ui/x-icon";
import { DiscordAnnounceModal } from "@/components/DiscordAnnounceModal";
import { PublishToShowcase } from "@/components/PublishToShowcase";
import ShareMenu from "@/components/ShareMenu";
import { useSocialAccounts } from "@/components/ConnectedAccounts";
import type { SceneData } from "@/lib/scene-parser";
import type { VideoAudioSource, VideoFormat, ExportResolution, CaptionSettings, BrandingSettings, CaptionExportMode, OverlayItem, ClipEdit, ProToolsSettings } from "@/lib/editor-settings";
import { proToolsActive } from "@/lib/editor-settings";
import { computeManualTimings, computeSceneTimings } from "@/lib/scene-timing";
import { buildFcpxml, fcpxmlFileName, type FcpxmlClipInput, type FcpxmlTimelineInput } from "@/lib/fcpxml-export";
import {
  pollExportJob,
  cancelExportJob,
  isExportCancelledError,
  EXPORT_POLL_LOST_CONTACT_CODE,
  EXPORT_POLL_TIMEOUT_CODE,
  EXPORT_POLL_UNKNOWN_STATUS_CODE,
} from "@/lib/export-job-poll";
import { exportPriceFor, type ExportChargeInfo } from "@/lib/export-pricing";

interface ExportRecord {
  final_video_url: string;
  export_status: "completed" | "failed" | string;
  export_created_at: string;
  clips_used: number;
  audio_used: boolean;
  audio_source?: string;
  aspect_ratio?: string;
  timeline_order?: string[];
}

interface ClipCheckRow {
  sceneNumber: number;
  sceneTitle: string;
  clipDbId: string | null;
  provider: string | null;
  approved: boolean;
  selected: boolean;
  sourceFieldName: string;
  originalUrl: string;
  resolvedUrl: string;
  sourceType: string;
  sourceUrlStartsWithHttp: boolean;
  sourceUrlDownloadable: boolean;
  localPath: string;
  fileWritten: boolean;
  fileExistsAfterWrite: boolean;
  fileSize: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  ffprobeValid: boolean;
  readyForFFmpeg: boolean;
  error: string | null;
  responseStatus: number;
  contentType: string;
}

interface AudioCheckRow {
  requested: boolean;
  sourceUrl: string;
  localPath: string;
  fileWritten: boolean;
  fileExistsAfterWrite: boolean;
  fileSize: number;
  duration: number;
  ffprobeValid: boolean;
  ready: boolean;
  error: string | null;
  responseStatus: number;
  contentType: string;
}

type TranslateFn = (key: string, opts?: Record<string, unknown>) => string;

/** Parse a fetch Response as JSON, surfacing the route when HTML is returned (PART 5) */
async function parseJsonResponse<T>(res: Response, route: string, t: TranslateFn): Promise<T> {
  const ct = res.headers.get("content-type") ?? "";
  const text = await res.text();
  if (!ct.toLowerCase().includes("application/json")) {
    const snippet = text.slice(0, 120).replace(/\s+/g, " ").trim();
    throw new Error(
      t("videoExport.errRouteNonJson", {
        route,
        contentType: ct || "non-JSON",
        status: res.status,
        snippet: snippet || "(empty)",
      }),
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(t("videoExport.errRouteMalformed", { route, status: res.status }));
  }
}

interface FinalVideoExportProps {
  scenes: SceneData[];
  projectId?: string | null;
  audioUrl?: string | null;
  /** The EXACT audio URL the master player is using — preferred source. */
  masterAudioUrl?: string | null;
  audioSource?: VideoAudioSource;
  audioSourceLabel?: string;
  fadeAudioInSec?: number;
  fadeAudioOutSec?: number;
  loopAudio?: boolean;
  /** Offset (seconds) into the audio where playback begins at video time 0. */
  audioStartSec?: number;
  /** Trim the audio to match the video length (studio "match length"). */
  matchVideoLength?: boolean;
  addWatermark?: boolean;
  customWatermarkUrl?: string | null;
  /** Legacy (non-branding) watermark placement/size/margin — mirrors settings.watermarkPosition
   *  / watermarkSize / watermarkMargin so the burned-in watermark matches the Master Player preview. */
  watermarkPosition?: string;
  watermarkSize?: string;
  watermarkMargin?: number;
  aspectRatio?: VideoFormat;
  resolution?: ExportResolution;
  existingExport?: ExportRecord | null;
  onExportComplete?: (record: ExportRecord) => void;
  captions?: CaptionSettings | null;
  captionExportMode?: CaptionExportMode;
  branding?: BrandingSettings | null;
  /** When set, export only this time slice (seconds). null = full video. */
  exportRangeStart?: number | null;
  exportRangeEnd?: number | null;
  /** Human-readable label like "00:00.000 → 00:10.000" for the UI. */
  exportRangeLabel?: string;
  /** True when the caller (Export Range UI) determined the selected custom range
   *  doesn't resolve to a usable range (e.g. start/end left at 00:00.000, or end
   *  before start). Blocks export instead of letting it reach the backend/FFmpeg. */
  rangeInvalid?: boolean;
  /** Human-readable reason shown to the user when rangeInvalid is true. */
  rangeInvalidReason?: string;
  /** Per-clip transition overrides: index matches clipUrls, null = Cut */
  clipTransitions?: ({ type: string; duration: number } | null)[];
  /** Per-clip Pro Tools settings (color/chroma/speed/reverse/rotate/flip/crop):
   *  index matches clipUrls (pre-manual-layout order), null = neutral. */
  clipProTools?: (ProToolsSettings | null)[];
  /** Structured overlay items to burn in */
  overlayItems?: OverlayItem[];
  /** Adjustment-lane clips (Stack 5 #6) — windowed grade over the cut. */
  adjustmentItems?: { startSec: number; endSec: number; colorCorrection: Record<string, number>; effects: string[] }[] | null;
  /** Music-lane ducking (Stack 5 #5) — applied inside the export render. */
  ducking?: { enabled: boolean; amount: number; sensitivity: number; voiceUrl: string | null } | null;
  /** "manual" enables freeform clip placement — clips are reordered by manualStartSec and
   *  gaps (including a leading gap before the first clip) are held as freeze-frame padding
   *  in the export, mirroring the editor preview. */
  timelineLayout?: "auto" | "manual";
  /** Per-scene edits keyed by scene id — only manualStartSec is read here. */
  clipEdits?: Record<string, ClipEdit | undefined>;
  /** Known audio duration (seconds), used to resolve manual layout timings. */
  audioDurationSec?: number | null;
  /** Song crop/trim window — export range is intersected with this when enabled. */
  songCrop?: { enabled: boolean; startSec: number; endSec: number } | null;
  /** Global Auto AI effects (settings.effects) — mirrors the master player's live
   *  CSS preview. Burned into the real export via the shared cssToFfmpegChain
   *  translation. */
  effects?: string[] | null;
  /** Active overlay effect names (settings.overlays) — Light Leaks, Animated Waveform,
   *  Logo / Watermark, etc. Burned into the export via FFmpeg filter injection. */
  overlays?: string[] | null;
  /** Per-overlay intensity (0–100) keyed by overlay name (settings.overlayIntensity). */
  overlayIntensity?: Record<string, number> | null;
  /** How source clips fill the target canvas: "fill" (crop), "fit" (letterbox), "blur" (blurred bg).
   *  Defaults to "fill" when omitted. Forwarded to the server for FFmpeg normalization. */
  fitMode?: string | null;
  /** True when the viewer is a monthly subscriber. Feeds only the
   *  pricing mirror's legacy default for flag-less requests — the
   *  Quality panel's watermark toggle itself is open to every plan
   *  (stack400 lane 3; clean = 400 VB, A-02). */
  isSubscriber?: boolean;
}

type ExportStatus = "idle" | "exporting" | "completed" | "failed";

function parseDuration(timestamp: string): number | null {
  const m = timestamp?.match(/(\d+):(\d+(?:\.\d+)?)\s*[-–]\s*(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const start = parseInt(m[1]!) * 60 + parseFloat(m[2]!);
  const end   = parseInt(m[3]!) * 60 + parseFloat(m[4]!);
  const dur   = end - start;
  return dur > 0 ? dur : null;
}

export function isSelected(s: SceneData): boolean {
  if (!s.demoClipUrl || !s.demoClipUrl.startsWith("http")) return false;
  const isRunway =
    s.provider === "Runway" ||
    s.demoClipUrl.includes("dnznrvs05pmza.cloudfront.net");
  const isComplete =
    s.generationStatus === "completed" ||
    s.approved === true ||
    (!s.generationStatus && !!s.demoClipUrl);
  return isRunway && isComplete;
}

function sceneLabel(s: SceneData, i: number, fallback: string): string {
  const parts = [s.section, s.lyricLine].filter(Boolean);
  return parts.length > 0 ? parts.join(" — ") : fallback;
}

function audioSourceSummary(source: VideoAudioSource | undefined, label: string | undefined, noAudioText: string): string {
  if (!source || source === "none") return noAudioText;
  return label ?? source;
}

export function FinalVideoExport({
  scenes,
  projectId,
  audioUrl,
  masterAudioUrl,
  audioSource = "uploaded",
  audioSourceLabel,
  fadeAudioInSec = 0,
  fadeAudioOutSec = 0,
  loopAudio = false,
  audioStartSec = 0,
  matchVideoLength = true,
  addWatermark = false,
  customWatermarkUrl,
  watermarkPosition = "bottom-right",
  watermarkSize = "medium",
  watermarkMargin = 16,
  aspectRatio = "9:16",
  resolution = "1080p",
  existingExport,
  onExportComplete,
  captions,
  captionExportMode = "burn",
  branding,
  exportRangeStart = null,
  exportRangeEnd = null,
  exportRangeLabel,
  rangeInvalid = false,
  rangeInvalidReason,
  clipTransitions,
  clipProTools,
  overlayItems,
  adjustmentItems,
  ducking,
  timelineLayout = "auto",
  clipEdits,
  audioDurationSec = null,
  songCrop,
  effects,
  overlays,
  overlayIntensity,
  fitMode,
  isSubscriber = false,
}: FinalVideoExportProps) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { addAsset, referralCode } = useHubProject();
  const { getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();

  const isManualLayout = timelineLayout === "manual";

  /* ── Freeform layout: reorder selected scenes/transitions into playback order
     and compute gap-after padding, mirroring the editor preview's behavior. ── */
  const baseSelectedScenes = scenes.filter(isSelected);
  const manualResult = isManualLayout
    ? computeManualTimings(scenes, audioDurationSec, clipEdits ?? {})
    : null;

  let selectedScenes = baseSelectedScenes;
  let orderedClipTransitions = clipTransitions;
  let orderedClipProTools = clipProTools;
  let manualGapsBeforeSec: number[] | null = null;

  if (isManualLayout && manualResult) {
    // Order = ALL scene array indices sorted by timeline startSec. Filter down to
    // just the indices that made it into baseSelectedScenes (have a usable clip).
    const selectedSceneIds = new Set(baseSelectedScenes.map((s) => s.id));
    const orderedIndices = manualResult.order.filter((idx) => selectedSceneIds.has(scenes[idx]!.id));
    selectedScenes = orderedIndices.map((idx) => scenes[idx]!);
    orderedClipTransitions = orderedIndices.map((idx) => {
      const scene = scenes[idx]!;
      const timing = manualResult.timings[idx]!;
      // Overlap with the previous clip in playback order becomes a crossfade;
      // otherwise fall back to whatever transition was explicitly configured.
      if (timing.overlapWithPrevSec > 0) {
        return { type: "Crossfade", duration: timing.overlapWithPrevSec };
      }
      const original = clipTransitions?.[baseSelectedScenes.findIndex((s) => s.id === scene.id)];
      return original ?? null;
    });
    // gapBeforeSec (index-aligned with the ordered/playback sequence) already
    // includes the leading gap before the very first clip — sent as-is, no
    // shifting. The server holds each gap as a freeze-frame pad immediately
    // before the corresponding clip (black lead-in for the first clip, the
    // previous clip's frozen last frame for any clip after it).
    manualGapsBeforeSec = orderedIndices.map((idx) => {
      const timing = manualResult.timings[idx]!;
      return Math.max(0, timing.gapBeforeSec ?? 0);
    });
    // Pro tools follow the same playback-order remap as transitions.
    orderedClipProTools = orderedIndices.map((idx) => {
      const scene = scenes[idx]!;
      return clipProTools?.[baseSelectedScenes.findIndex((s) => s.id === scene.id)] ?? null;
    });
  }

  const clipUrls = selectedScenes.map((s) => s.demoClipUrl!);
  /* Duplicate URLs block export only when they look accidental. Scenes
     assigned via "Use existing clip" carry clipReusedIntentionally — a URL
     group is explained when at most one of its scenes lacks the flag. */
  const urlGroups = new Map<string, boolean[]>();
  clipUrls.forEach((url, i) => {
    const g = urlGroups.get(url) ?? [];
    g.push(selectedScenes[i]?.clipReusedIntentionally === true);
    urlGroups.set(url, g);
  });
  const hasDuplicateUrls = [...urlGroups.values()].some(
    (g) => g.length > 1 && g.filter((flagged) => !flagged).length > 1,
  );
  const hasIntentionalReuse = [...urlGroups.values()].some(
    (g) => g.length > 1 && g.some((flagged) => flagged),
  );

  /* ── Song crop: intersect the requested export range with the crop window ── */
  const cropEnabled = !!songCrop?.enabled;
  const effectiveExportRangeStart = cropEnabled
    ? Math.max(typeof exportRangeStart === "number" ? exportRangeStart : 0, songCrop!.startSec)
    : exportRangeStart;
  const effectiveExportRangeEnd = cropEnabled
    ? Math.min(
        typeof exportRangeEnd === "number" ? exportRangeEnd : songCrop!.endSec,
        songCrop!.endSec > songCrop!.startSec ? songCrop!.endSec : (audioDurationSec ?? Infinity),
      )
    : exportRangeEnd;

  const [status, setStatus] = useState<ExportStatus>(
    existingExport?.export_status === "completed" ? "completed" : "idle",
  );
  const [exportUrl, setExportUrl] = useState<string | null>(
    existingExport?.final_video_url ?? null,
  );
  const [errorMsg, setErrorMsg]         = useState<string | null>(null);
  /* Failure-UX kind (orphan-wave export-poll-stop): "failed" = the job is
     over (server said so, or the export request itself failed) — the rail
     released any Visual Bucs hold, so the panel says exactly that.
     "unknown_outcome" = the poller lost contact / timed out / got an
     answer it cannot follow — the job may still finish server-side, so
     the panel must NOT promise "not charged" for those. */
  const [errorKind, setErrorKind]       = useState<"failed" | "unknown_outcome">("failed");
  const [errorStderr, setErrorStderr]   = useState<string[] | null>(null);
  const [errorExitCode, setErrorExitCode] = useState<number | null>(null);
  const [confirmed, setConfirmed]       = useState(false);
  /* ── Payfix lane 6 (rung 2): dialog gating + reserve visibility ──
     awaitingConfirm = the spend dialog is open; NOTHING has started,
     no job exists and nothing is charged in this state. exportCharge
     mirrors the server's charge/reserve info for the running job. */
  const [awaitingConfirm, setAwaitingConfirm] = useState(false);
  const [exportCharge, setExportCharge] = useState<ExportChargeInfo | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const activeJobIdRef = useRef<string | null>(null);
  const cancelControllerRef = useRef<AbortController | null>(null);
  const lastChargeKeyRef = useRef<string>("");
  /* AI disclosure in the exported file's metadata (lane F7) — on by default. */
  const [aiDisclosure, setAiDisclosure] = useState(true);
  const [progressStep, setProgressStep] = useState<string>("");
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [showPostModal, setShowPostModal] = useState(false);
  const [showFacebookPostModal, setShowFacebookPostModal] = useState(false);
  const [showXPostModal, setShowXPostModal] = useState(false);
  const [showTikTokModal, setShowTikTokModal] = useState(false);
  const [showDiscordModal, setShowDiscordModal] = useState(false);
  const { accounts: socialAccounts, reload: reloadSocialAccounts } = useSocialAccounts();

  const [prepareState, setPrepareState]         = useState<"idle" | "running" | "done" | "failed">("idle");
  const [prepareId, setPrepareId]               = useState<string | null>(null);
  const [prepareExpiresAt, setPrepareExpiresAt] = useState<number | null>(null);
  const [clipCheckResults, setClipCheckResults] = useState<ClipCheckRow[] | null>(null);
  const [audioCheckResult, setAudioCheckResult] = useState<AudioCheckRow | null>(null);
  const [prepareError, setPrepareError]         = useState<string | null>(null);
  const [prepareAllReady, setPrepareAllReady]   = useState(false);
  const [prepareReadyCount, setPrepareReadyCount] = useState(0);
  const [checkTableExpanded, setCheckTableExpanded] = useState(true);
  const [isAutoRecovering, setIsAutoRecovering] = useState(false);

  /* ── Quality controls (Feature Wave 6): docked in the Export tab.
     Simple mode keeps the one-click export above; opening this disclosure
     switches to POST /api/export-quality (400 Visual Bucs — the same
     clean-export price as the one-click export; branded output is free). ── */
  const [qualityOpen, setQualityOpen]               = useState(false);
  const [qResolution, setQResolution]               = useState<"720p" | "1080p" | "4k">("1080p");
  const [qSlider, setQSlider]                       = useState(80);
  const [qFps, setQFps]                             = useState<24 | 30 | 60>(30);
  const [qContainer, setQContainer]                 = useState<"mp4" | "mov">("mp4");
  const [qCodec, setQCodec]                         = useState<"h264" | "prores" | "dnxhr">("h264");
  const [qWatermark, setQWatermark]                 = useState(true); // default ON (free/bonus exports)
  const [estimate, setEstimate]                     = useState<{
    sizeLabel: string; renderLabel: string; capped: boolean;
    settings: { width: number; height: number; fps: number; crf: number; container: string; codec?: string };
  } | null>(null);
  const [estimateLoading, setEstimateLoading]       = useState(false);
  const [estimateError, setEstimateError]           = useState<string | null>(null);
  const [exportQualityMeta, setExportQualityMeta]   = useState<{
    resolution: string; width: number; height: number; fps: number; crf: number; container: string; codec?: string;
  } | null>(null);
  /* Item 191 (export honesty): the render result carries the final
     frame size for EVERY export (executeExport's quality block reports
     TARGET_W x TARGET_H even when quality mode is off), but the
     completion notice only showed it for quality-controlled exports —
     standard exports showed just the aspect ratio. Keep the actual
     final dimensions for the completion notice. */
  const [exportFinalDims, setExportFinalDims]       = useState<{ width: number; height: number } | null>(null);

  /* The live estimate effect lives below (after estimateDurationSec) — the
     deps array is evaluated during render, so it must come after every
     value it reads. */

  /* ── Live "expires in" ticker for the prepared session ── */
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!prepareExpiresAt) return;
    const interval = setInterval(() => setNowTick(Date.now()), 15_000);
    return () => clearInterval(interval);
  }, [prepareExpiresAt]);
  const msUntilExpiry = prepareExpiresAt ? prepareExpiresAt - nowTick : null;
  const isPrepareLikelyExpired = msUntilExpiry !== null && msUntilExpiry <= 0;

  /* ── Audio source: prefer the EXACT URL the master player uses ── */
  const effectiveAudioUrl = (masterAudioUrl?.trim() || audioUrl?.trim()) || null;

  const anyClip = scenes.some((s) => !!s.demoClipUrl);
  if (!anyClip) return null;

  async function handlePrepare(): Promise<{ ready: boolean; prepareId: string | null }> {
    if (!projectId || selectedScenes.length === 0) return { ready: false, prepareId: null };
    setPrepareState("running");
    setPrepareId(null);
    setPrepareExpiresAt(null);
    setClipCheckResults(null);
    setAudioCheckResult(null);
    setPrepareError(null);
    setPrepareAllReady(false);
    setPrepareReadyCount(0);
    setCheckTableExpanded(true);
    try {
      const token = await getAccessToken();
      const clips = selectedScenes.map((s) => {
        const sceneNum = scenes.indexOf(s) + 1;
        const sceneTitle = [s.section, s.lyricLine].filter(Boolean).join(" — ") || t("videoExport.sceneFallback", { index: sceneNum });
        return {
          sceneNumber: sceneNum,
          sceneTitle,
          clipId: s.clipId ?? null,
          provider: s.provider ?? null,
          approved: s.approved,
          selected: true,
          urlFields: {
            "scene.demoClipUrl": s.demoClipUrl ?? "",
          },
        };
      });
      const res = await fetch("/api/prepare-export-files", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({
          projectId,
          clips,
          // PART 2/3 — prepare the SAME audio the master player plays
          audioUrl: hasAudio ? effectiveAudioUrl : null,
        }),
        signal: AbortSignal.timeout(5 * 60 * 1000),
      });
      const data = await parseJsonResponse<{
        prepareId: string;
        allReady: boolean;
        totalClips: number;
        readyClips: number;
        clips: ClipCheckRow[];
        audio?: AudioCheckRow | null;
        expiresAt?: number;
        error?: string;
      }>(res, "/api/prepare-export-files", t);
      if (!res.ok) throw new Error(apiErrorMessage(data, t("videoExport.errPrepareHttp", { status: res.status })));
      setPrepareId(data.prepareId);
      setPrepareExpiresAt(data.expiresAt ?? null);
      setNowTick(Date.now());
      setClipCheckResults(data.clips);
      setAudioCheckResult(data.audio ?? null);
      setPrepareAllReady(data.allReady);
      setPrepareReadyCount(data.readyClips);
      setPrepareState(data.allReady ? "done" : "failed");
      return { ready: data.allReady, prepareId: data.prepareId };
    } catch (err) {
      setPrepareState("failed");
      setPrepareError(plainErrorText(err, t("videoExport.errPrepare")));
      return { ready: false, prepareId: null };
    }
  }

  /* Prepare sessions are SINGLE-USE server-side: executeExport's
     finally deletes the session after EVERY run, whatever the outcome.
     The dialog therefore drops its copy the moment a job reaches a
     terminal state — otherwise the next export posts a dead prepareId
     and dies (Pass 3(a): two branded attempts shared one spent session).
     The PREPARE_STALE auto-recovery in handleExport remains the second
     line of defence for a session that dies before any job runs
     (TTL expiry, server restart). */
  function invalidatePrepare() {
    setPrepareId(null);
    setPrepareAllReady(false);
    setPrepareExpiresAt(null);
    setPrepareReadyCount(0);
    setClipCheckResults(null);
    setAudioCheckResult(null);
    setPrepareState("idle");
  }

  const hasAudio = !!effectiveAudioUrl && audioSource !== "none";

  /* ── FCPXML timeline (Pro Finishing Door) ──────────────────────────────
   * The timeline handed to Final Cut Pro is built from the SAME model the
   * render consumes: selected scenes in playback order, the editor's own
   * scene timings (or manual placements), ClipEdit trims, and flat Pro
   * Tools speed. No media is embedded — assets reference the clip URLs,
   * the standard XML-only handoff (relink in Final Cut). Free: it is the
   * creator's own edit data, not a render. */
  function buildFcpxmlTimeline(): FcpxmlTimelineInput {
    const dimsByAspect: Record<string, [number, number]> = {
      "9:16": [1080, 1920],
      "16:9": [1920, 1080],
      "1:1": [1080, 1080],
      "4:5": [1080, 1350],
    };
    const [width, height] = dimsByAspect[aspectRatio] ?? [1080, 1920];
    const autoTimings = !isManualLayout
      ? computeSceneTimings(scenes, audioDurationSec ?? null)
      : null;

    let cursor = 0;
    const clips: FcpxmlClipInput[] = selectedScenes.map((scene, k) => {
      const sceneIdx = scenes.indexOf(scene);
      const edit = clipEdits?.[scene.id];
      const pt = orderedClipProTools?.[k] ?? null;
      const hasSpeedRamp = !!((pt?.speedSegments?.length ?? 0) > 0 || (pt?.speedCurve?.length ?? 0) > 0);
      const speed = !hasSpeedRamp && pt?.speed && pt.speed > 0 ? pt.speed : 1;
      const trimStart = Math.max(0, edit?.trimStart ?? 0);
      const trimEnd = Math.max(0, edit?.trimEnd ?? 0);

      let startSec: number;
      let durationSec: number;
      if (isManualLayout && manualResult && sceneIdx >= 0) {
        const timing = manualResult.timings[sceneIdx]!;
        startSec = timing.startSec;
        durationSec = timing.durationSec;
      } else {
        durationSec = (sceneIdx >= 0 ? autoTimings?.[sceneIdx]?.durationSec : undefined) ?? 5;
        startSec = cursor;
      }
      cursor = Math.max(cursor, startSec + durationSec);

      return {
        name: sceneLabel(scene, k, t("videoExport.sceneFallback", { index: k + 1 })),
        // The clip the preview/export actually plays for this scene.
        src: edit?.useLipSync && edit?.lipSyncUrl ? edit.lipSyncUrl : scene.demoClipUrl!,
        startSec,
        durationSec,
        sourceStartSec: trimStart,
        sourceDurationSec: durationSec + trimStart + trimEnd,
        speed,
        hasSpeedRamp,
      };
    });

    return {
      projectName: t("videoExport.timelineProjectName"),
      fps: 30,
      width,
      height,
      clips,
      audio: hasAudio && effectiveAudioUrl
        ? {
            name: audioSourceLabel ?? t("videoExport.audioFallbackName"),
            src: effectiveAudioUrl,
            durationSec: audioDurationSec ?? null,
          }
        : null,
    };
  }

  function handleDownloadFcpxml() {
    const xml = buildFcpxml(buildFcpxmlTimeline());
    const blob = new Blob([xml], { type: "application/xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fcpxmlFileName("bow-down-visuals-timeline");
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /** Master player has audio but export couldn't resolve any audio URL */
  const audioSourceMismatch = !!masterAudioUrl?.trim() && !effectiveAudioUrl;
  const aspectLabel = aspectRatio === "9:16" ? t("videoExport.aspectVertical")
    : aspectRatio === "16:9" ? t("videoExport.aspectWide")
    : t("videoExport.aspectSquare");

  const isRangeExport = typeof effectiveExportRangeStart === "number" && typeof effectiveExportRangeEnd === "number"
    && effectiveExportRangeEnd > effectiveExportRangeStart;

  /** Below this, a "range" export is effectively meaningless and FFmpeg can fail
   *  (near-zero-duration output). Matches the server-side guard in export-video.ts. */
  const MIN_RANGE_DURATION_SEC = 0.25;
  /** A range was requested (start/end resolved to numbers, e.g. via the song-crop
   *  intersection) but doesn't resolve to a usable, positive-length window — catches
   *  cases the caller's own validity flag wouldn't see (e.g. crop window collapse). */
  const derivedRangeInvalid =
    (typeof effectiveExportRangeStart === "number" || typeof effectiveExportRangeEnd === "number") &&
    !(isRangeExport && (effectiveExportRangeEnd! - effectiveExportRangeStart!) >= MIN_RANGE_DURATION_SEC);
  const exportRangeBlocked = rangeInvalid || derivedRangeInvalid;
  const exportRangeBlockedReason = rangeInvalid
    ? (rangeInvalidReason ?? t("videoExport.rangeInvalidDefault"))
    : t("videoExport.rangeTooShort");

  /** Approximate timeline length for the size/render estimate: sum of the
   *  selected scenes' timestamp durations (fall back to the audio length,
   *  then 30s). Range exports use the range window. */
  const estimateDurationSec = useMemo(() => {
    if (isRangeExport && typeof effectiveExportRangeStart === "number" && typeof effectiveExportRangeEnd === "number") {
      return Math.max(0.25, effectiveExportRangeEnd - effectiveExportRangeStart);
    }
    const clipSum = selectedScenes.reduce((acc, s) => acc + (parseDuration(s.timestamp ?? "") ?? 0), 0);
    if (clipSum > 0) return clipSum;
    if (audioDurationSec && audioDurationSec > 0) return audioDurationSec;
    return 30;
  }, [isRangeExport, effectiveExportRangeStart, effectiveExportRangeEnd, selectedScenes, audioDurationSec]);

  /* Live estimate whenever the Quality panel is open and settings change
     (debounced). Placed here — after every value it reads — because the
     deps array is evaluated during render. */
  useEffect(() => {
    if (!qualityOpen) return;
    setEstimateLoading(true);
    setEstimateError(null);
    const timer = setTimeout(async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/export-quality/estimate", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
          body: JSON.stringify({
            aspectRatio,
            durationSec: estimateDurationSec,
            hasAudio,
            quality: {
              enabled: true,
              resolution: qResolution,
              quality: qSlider,
              fps: qFps,
              container: qContainer,
              codec: qCodec,
            },
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(apiErrorMessage(data, t("videoExport.errEstimateHttp", { status: res.status })));
        setEstimate(data as typeof estimate);
      } catch (err) {
        setEstimate(null);
        setEstimateError(plainErrorText(err, t("videoExport.errEstimate")));
      } finally {
        setEstimateLoading(false);
      }
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qualityOpen, qResolution, qSlider, qFps, qContainer, qCodec, hasAudio, aspectRatio, estimateDurationSec]);

  /** Fires the export request against a specific prepareId. When qualityOpts is
   *  given, the request goes to POST /api/export-quality (400 Visual
   *  Bucs — the standard clean-export price) with the quality controls attached; otherwise the plain one-click
   *  /api/export-final-video. Throws on failure, with `.code` set to
   *  "PREPARE_STALE" when the failure is recoverable by re-preparing. */
  interface QualityExportOpts {
    resolution: "720p" | "1080p" | "4k";
    quality: number;
    fps: 24 | 30 | 60;
    container: "mp4" | "mov";
    codec: "h264" | "prores" | "dnxhr";
    watermark: boolean;
  }
  async function runExportRequest(
    prepareIdToUse: string | null,
    qualityOpts?: QualityExportOpts,
    onConfirmedStart?: () => void,
  ) {
    const token = await getAccessToken();
    const timelineOrder = scenes.map((s) => s.id);
    const endpoint = qualityOpts ? "/api/export-quality" : "/api/export-final-video";

    /* Price THIS request through the shared mirror (rung 1): branded
       (watermark on) = 0 VB, so the spend dialog can never price a
       branded export at the 400 VB clean price (Pass-3 defect a);
       clean = 400 VB (A-02). overrideCost makes the dialog quote the
       rail's actual price; a 0 price skips the dialog entirely. */
    const price = exportPriceFor({
      addWatermark: qualityOpts ? qualityOpts.watermark : addWatermark,
      branding: branding ?? null,
      isSubscriber,
      quality: !!qualityOpts,
    });

    const res = await confirmedFetch(endpoint, {
      overrideCost: price.cost,
      overrideFeature: price.feature,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token ?? ""}`,
      },
      body: JSON.stringify({
        projectId,
        clipUrls,
        audioUrl: hasAudio ? effectiveAudioUrl : null,
        timelineOrder,
        testMode: false,
        aspectRatio,
        fadeAudioInSec: hasAudio ? fadeAudioInSec : 0,
        fadeAudioOutSec: hasAudio ? fadeAudioOutSec : 0,
        loopAudio: hasAudio ? loopAudio : false,
        audioStartSec: hasAudio ? audioStartSec : 0,
        matchVideoLength: hasAudio ? matchVideoLength : false,
        addWatermark: qualityOpts ? qualityOpts.watermark : addWatermark,
        aiDisclosure,
        customWatermarkUrl: addWatermark ? (customWatermarkUrl ?? null) : null,
        watermarkTheme: isLight ? "light" : "dark",
        watermarkPosition,
        watermarkSize,
        watermarkMargin,
        audioSource,
        captions: captionExportMode === "burn" && captions && captions.mode !== "none" ? captions : null,
        captionExportMode,
        branding: branding ?? null,
        exportRangeStart: typeof effectiveExportRangeStart === "number" ? effectiveExportRangeStart : null,
        exportRangeEnd:   typeof effectiveExportRangeEnd   === "number" ? effectiveExportRangeEnd   : null,
        clipTransitions:  orderedClipTransitions ?? null,
        clipProTools:    orderedClipProTools?.some((p) => p && (proToolsActive(p) || ((p as { keyframes?: unknown[] }).keyframes?.length ?? 0) > 0)) ? orderedClipProTools : null,
        manualGapsBeforeSec: manualGapsBeforeSec ?? null,
        effects:               effects?.length ? effects : null,
        overlayItems:          overlayItems?.length ? overlayItems : null,
        adjustmentItems:       adjustmentItems?.length ? adjustmentItems : null,
        ducking:               ducking?.enabled ? ducking : null,
        overlayEffects:        overlays?.length ? overlays : null,
        overlayEffectIntensity: overlayIntensity ?? null,
        fitMode:               fitMode ?? "fill",
        prepareId:             prepareIdToUse ?? undefined,
        quality: qualityOpts ? {
          enabled: true,
          resolution: qualityOpts.resolution,
          quality: qualityOpts.quality,
          fps: qualityOpts.fps,
          container: qualityOpts.container,
          codec: qualityOpts.codec,
        } : undefined,
      }),
      signal: AbortSignal.timeout(60 * 1000),
    });
    if (!res) return null; // user cancelled the credit confirmation — no job, no charge
    /* The dialog truly gates (rung 2): only NOW — confirmation given —
       may the caller flip to the exporting/stitching UI. Before this
       point nothing has started and nothing may look started. */
    onConfirmedStart?.();

    if (!res.ok) {
      const body = await parseJsonResponse<{
        error?: string;
        code?: string;
        exportStatus?: Record<string, unknown>;
        ffmpegStderr?: string;
        stderrTail?: string[];
        ffmpegExitCode?: number;
      }>(res, `POST ${endpoint}`, t);
      const err = Object.assign(
        new Error(apiThrowMessage(body, t("videoExport.errExportHttp", { status: res.status }), res.status)),
        {
          code:           body.code,
          exportStatus:   body.exportStatus,
          ffmpegStderr:   body.ffmpegStderr,
          stderrTail:     body.stderrTail,
          ffmpegExitCode: body.ffmpegExitCode,
        },
      );
      throw err;
    }

    // The export runs as a background job: POST returns 202 { jobId } immediately
    // and the render continues server-side (the old synchronous design died with
    // a 502 on real exports). Poll the job until it finishes.
    interface ExportPayload {
      jobId?: string;
      charge?: ExportChargeInfo;
      url: string;
      clipCount: number;
      audioIncluded: boolean;
      audioSource?: string;
      duration?: number;
      testMode?: boolean;
      exportStatus?: Record<string, unknown>;
      quality?: {
        enabled: boolean; resolution: string; width: number; height: number;
        fps: number; crf: number; container: string; codec?: string;
      } | null;
      debug?: { identicalClipsDetected?: boolean };
    }
    const accepted = await parseJsonResponse<ExportPayload>(res, `POST ${endpoint}`, t);

    const finishExport = (data: ExportPayload) => {
      if (data.debug?.identicalClipsDetected && !hasIntentionalReuse) {
        throw new Error(t("videoExport.errIdenticalClips"));
      }
      if (data.quality?.enabled) {
        setExportQualityMeta({
          resolution: data.quality.resolution,
          width: data.quality.width,
          height: data.quality.height,
          fps: data.quality.fps,
          crf: data.quality.crf,
          container: data.quality.container,
          codec: data.quality.codec,
        });
      } else {
        setExportQualityMeta(null);
      }
      setExportFinalDims(
        data.quality && data.quality.width > 0 && data.quality.height > 0
          ? { width: data.quality.width, height: data.quality.height }
          : null,
      );
      return { data, timelineOrder };
    };

    if (accepted.url) {
      // Back-compat: very old servers responded synchronously.
      return finishExport(accepted);
    }
    if (!accepted.jobId) {
      throw new Error(t("videoExport.errNoJobId"));
    }
    /* Job accepted: the reserve lands at job start (A-07) — show the
       server's charge info and refresh the profile so the hold is
       visible in the balance, not just in this panel (defect c). */
    activeJobIdRef.current = accepted.jobId;
    if (accepted.charge) setExportCharge(accepted.charge);
    refreshProfile();
    setProgressStep(t("videoExport.progressQueued"));
    const data = await pollExportJob({
      jobId: accepted.jobId,
      getAccessToken,
      // The poll deadline scales with the timeline duration (Lane D A-10):
      // the server's per-step budget is 10x media duration, so a flat
      // 20-minute client cap timed out on legal long renders.
      durationSec: estimateDurationSec,
      signal: cancelControllerRef.current?.signal,
      onProgress: (stage, progress) => setProgressStep(`${stage} · ${progress}%`),
      onCharge: (charge) => {
        setExportCharge(charge);
        const key = `${charge.chargeState}:${charge.reservedAmount}:${charge.chargedAmount}`;
        if (key !== lastChargeKeyRef.current) {
          lastChargeKeyRef.current = key;
          refreshProfile();
        }
      },
    });
    return finishExport(data as unknown as ExportPayload);
  }

  async function handleExport(qualityOpts?: QualityExportOpts) {
    if (!projectId) {
      toast({ title: t("videoExport.toastSaveTitle"), description: t("videoExport.toastSaveDesc"), variant: "destructive" });
      return;
    }
    if (selectedScenes.length === 0) {
      toast({ title: t("videoExport.toastNoClipsTitle"), description: t("videoExport.toastNoClipsDesc"), variant: "destructive" });
      return;
    }
    if (hasDuplicateUrls) {
      toast({
        title: t("videoExport.dupTitle"),
        description: t("videoExport.toastDupDesc"),
        variant: "destructive",
      });
      return;
    }
    if (exportRangeBlocked) {
      toast({ title: t("videoExport.toastRangeTitle"), description: exportRangeBlockedReason, variant: "destructive" });
      return;
    }

    /* Dialog gating (rung 2, Pass-3 defect b): do NOT enter the
       exporting/stitching state yet. The spend confirmation inside
       runExportRequest → confirmedFetch comes first; only its
       onConfirmedStart callback may flip the UI to exporting. Until
       then the panel stays idle with an honest "waiting for
       confirmation" note — nothing has started, no job exists,
       nothing is charged. */
    setErrorMsg(null);
    setErrorKind("failed");
    setExportCharge(null);
    lastChargeKeyRef.current = "";
    setProgressStep("");
    setAwaitingConfirm(true);
    cancelControllerRef.current = new AbortController();

    const renderLabel = qualityOpts
      ? ` · ${qualityOpts.resolution} · ${qualityOpts.fps}fps · ${qualityOpts.container.toUpperCase()}`
      : ` · ${aspectRatio} · ${resolution}`;

    const startAfterConfirm = () => {
      setAwaitingConfirm(false);
      setStatus("exporting");
      setProgressStep(
        t(selectedScenes.length > 1 ? "videoExport.progressStitchingOther" : "videoExport.progressStitchingOne", { count: selectedScenes.length }) +
        renderLabel +
        (hasAudio ? t("videoExport.progressMixing") : t("videoExport.progressNoAudio")),
      );
    };

    try {
      let result;
      try {
        result = await runExportRequest(prepareId, qualityOpts, startAfterConfirm);
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code === "PREPARE_STALE") {
          // The prepared session vanished (server restart / TTL expiry / source
          // drift) between "Prepare Export Files Only" and this click. Silently
          // re-prepare once with the current clip/audio state and retry.
          setIsAutoRecovering(true);
          setProgressStep(t("videoExport.progressExpired"));
          const { ready, prepareId: freshPrepareId } = await handlePrepare();
          if (!ready || !freshPrepareId) {
            setIsAutoRecovering(false);
            throw new Error(t("videoExport.progressExpiredFailed"));
          }
          setProgressStep(
            t(selectedScenes.length > 1 ? "videoExport.progressRepreparedOther" : "videoExport.progressRepreparedOne", { count: selectedScenes.length }) +
            renderLabel +
            (hasAudio ? t("videoExport.progressMixing") : t("videoExport.progressNoAudio")),
          );
          result = await runExportRequest(freshPrepareId, qualityOpts, startAfterConfirm);
          setIsAutoRecovering(false);
        } else {
          throw err;
        }
      }
      if (!result) {
        /* Pre-confirm Cancel (rung 2): the dialog was dismissed before
           anything started. Reset fully to idle — the old code returned
           here with status stuck on "exporting/Stitching" forever.
           No job was created and nothing was charged. */
        setAwaitingConfirm(false);
        setStatus("idle");
        setProgressStep("");
        setConfirmed(false);
        activeJobIdRef.current = null;
        return;
      }

      const { data, timelineOrder } = result;

      activeJobIdRef.current = null;
      setExportUrl(data.url);
      setStatus("completed");
      /* Terminal (done): the job consumed the prepare session
         server-side — the next export must prepare fresh. */
      invalidatePrepare();
      /* Feedback Pop-Ups (UPGRADES 180): a finished export is a
         qualifying moment — the host decides (toggle, cap,
         suppression, roll) whether a prompt follows. */
      notifyQualifyingMoment("export_finished");
      setProgressStep("");

      const record: ExportRecord = {
        final_video_url: data.url,
        export_status: "completed",
        export_created_at: new Date().toISOString(),
        clips_used: clipUrls.length,
        audio_used: data.audioIncluded,
        audio_source: audioSource,
        aspect_ratio: aspectRatio,
        timeline_order: timelineOrder,
      };
      onExportComplete?.(record);
      addAsset({
        kind: "video",
        url: record.final_video_url,
        label: qualityOpts ? t("videoExport.assetQuality") : t("videoExport.assetFinal"),
        detail: `${t("videoExport.assetClips", { count: record.clips_used })} · ${qualityOpts ? `${qualityOpts.resolution} ${qualityOpts.fps}fps ${qualityOpts.container.toUpperCase()}` : (record.aspect_ratio ?? "")}${record.audio_used ? t("videoExport.withAudioSuffix") : ""}`,
      });
      toast({
        title: t("videoExport.toastCompleteTitle"),
        description: `${t(data.clipCount > 1 ? "videoExport.toastClipsOther" : "videoExport.toastClipsOne", { count: data.clipCount })}${qualityOpts ? ` · ${qualityOpts.resolution} · ${qualityOpts.fps}fps` : ` · ${aspectRatio}`}${data.audioIncluded ? t("videoExport.withAudioSuffix") : t("videoExport.videoOnlySuffix")}.`,
      });
    } catch (err: unknown) {
      setIsAutoRecovering(false);
      setAwaitingConfirm(false);
      /* Terminal (failed / cancelled / outcome unknown): if a job
         actually ran, it consumed the prepare session server-side —
         drop the dialog's copy so the next export prepares fresh.
         Errors thrown before any job existed (spend-dialog / POST
         failures) leave the session untouched. */
      if (activeJobIdRef.current !== null) invalidatePrepare();
      if (isExportCancelledError(err)) {
        /* Mid-job Cancel (rung 2): not a failure. The server releases
           the reservation exactly once and never settles a cancelled
           job; here we simply reset to idle and refresh the balance
           so the released hold is visible. */
        setStatus("idle");
        setProgressStep("");
        setIsCancelling(false);
        setConfirmed(false);
        activeJobIdRef.current = null;
        refreshProfile();
        toast({
          title: t("videoExport.cancelledTitle", { defaultValue: "Export cancelled" }),
          description: t("videoExport.cancelledDesc", { defaultValue: "Nothing was charged — any reserved Visual Bucs were released." }),
        });
        return;
      }
      const msg = plainErrorText(err, t("videoExport.exportFailedLower"));
      if (msg === "out_of_credits") {
        setStatus("idle");
        setProgressStep("");
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      setStatus("failed");
      const failureCode = (err as { code?: string }).code;
      setErrorKind(
        failureCode === EXPORT_POLL_LOST_CONTACT_CODE ||
          failureCode === EXPORT_POLL_TIMEOUT_CODE ||
          failureCode === EXPORT_POLL_UNKNOWN_STATUS_CODE ||
          (failureCode?.startsWith("http_") ?? false)
          ? "unknown_outcome"
          : "failed",
      );
      setErrorMsg(msg);
      setErrorStderr((err as { stderrTail?: string[] }).stderrTail ?? null);
      setErrorExitCode((err as { ffmpegExitCode?: number }).ffmpegExitCode ?? null);
      setProgressStep("");
      toast({ title: t("videoExport.exportFailedLower"), description: msg.slice(0, 120), variant: "destructive" });
    }
  }

  /** Mid-job Cancel (rung 2/3): tell the server to cancel, then abort
   *  the local poll — the poll's cancelled rejection resets the panel
   *  to idle in handleExport's catch. Server-side the worker releases
   *  any standing reservation exactly once and never settles. */
  async function handleCancelExport() {
    const jobId = activeJobIdRef.current;
    setIsCancelling(true);
    try {
      if (jobId) {
        const out = await cancelExportJob({ jobId, getAccessToken });
        if (out.charge) setExportCharge(out.charge);
      }
    } catch {
      /* The abort below still stops the local poll; the server-side
         job state is re-read on the next poll/visit. */
    } finally {
      cancelControllerRef.current?.abort();
    }
  }

  return (
    <div
      className={`rounded-2xl border overflow-hidden ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
      data-testid="final-video-export"
    >
      {/* ── Header ── */}
      <div className="flex items-center gap-3 px-5 py-4 border-b border-primary/10">
        <div className="h-8 w-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
          <Clapperboard className="h-4 w-4 text-primary" />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-black text-white uppercase tracking-wider">{t("videoExport.title")}</h3>
          <p className="text-xs text-white/50 mt-0.5">
            {t(scenes.length !== 1 ? "videoExport.headerClipsOther" : "videoExport.headerClipsOne", { selected: selectedScenes.length, total: scenes.length })}
            {" · "}{aspectLabel}
            {hasAudio ? ` · ${audioSourceSummary(audioSource, audioSourceLabel, t("videoExport.noAudio"))}` : ` · ${t("videoExport.noAudioLower")}`}
          </p>
        </div>
        <StatusBadge status={status} />
      </div>

      <div className="p-5 space-y-4">

        {/* ── Out of credits ── */}
        {outOfCredits && <OutOfCredits />}

        {/* ── Completed ── */}
        {!outOfCredits && status === "completed" && exportUrl && (
          <div className="space-y-3" data-testid="export-result">
            <ConfettiBurst />
            <div className="text-center space-y-1 pb-1">
              <p className="text-xl font-black text-white">
                {t("videoExport.completedTitle")}
              </p>
              <p className="text-sm text-white/50">
                {t("videoExport.completedSub")}
              </p>
            </div>
            <video
              src={exportUrl}
              controls
              playsInline
              className="w-full rounded-xl bg-black border border-white/10"
              style={{ maxHeight: 400 }}
              data-testid="export-video-player"
            />
            <a
              href={exportUrl}
              download={`music-video-export.${exportQualityMeta?.container ?? "mp4"}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Button className="gold-glow w-full gap-2" data-testid="btn-download-final-video">
                <Download className="h-4 w-4" />
                {t(selectedScenes.length !== 1 ? "videoExport.downloadBtnOther" : "videoExport.downloadBtnOne", { count: selectedScenes.length, audio: hasAudio ? t("videoExport.audioPlus") : "" })}
              </Button>
            </a>
            {/* ── Final dimensions (standard exports; item 191) ── */}
            {!exportQualityMeta && exportFinalDims && (
              <p className="text-[10px] text-white/50 font-mono text-center" data-testid="export-final-size">
                {t("videoExport.finalSize", {
                  defaultValue: "Final size: {{width}}×{{height}}",
                  width: exportFinalDims.width,
                  height: exportFinalDims.height,
                })}
              </p>
            )}

            {/* ── Quality summary (quality-controlled exports) ── */}
            {exportQualityMeta && (
              <p className="text-[10px] text-white/50 font-mono text-center" data-testid="export-quality-summary">
                {t("proFinishing.qualitySummary", {
                  width: exportQualityMeta.width,
                  height: exportQualityMeta.height,
                  codec: exportQualityMeta.codec === "prores" ? "ProRes 422 HQ" : exportQualityMeta.codec === "dnxhr" ? "DNxHR HQ" : `CRF ${exportQualityMeta.crf}`,
                  fps: exportQualityMeta.fps,
                  container: exportQualityMeta.container.toUpperCase(),
                })}
              </p>
            )}

            {/* ── Next steps: export handoff chains ── */}
            <div className="rounded-xl border border-primary/20 bg-primary/[0.04] p-3 space-y-2" data-testid="export-handoffs">
              <p className="text-xs font-bold text-white/70">{t("videoExport.handoffsTitle")}</p>
              <div className="flex flex-wrap gap-2">
                <a
                  href={buildSchedulerHref({ caption: t("videoExport.schedulerCaption"), media: exportUrl })}
                  className="flex-1 min-w-[120px] px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/[0.08] text-primary hover:bg-primary/[0.15] transition-colors text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  data-testid="btn-handoff-schedule"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  {t("videoExport.schedulePost")}
                </a>
                {/* Share-to-earn viral loop: tracked shares, ?ref= on links, quest credit. */}
                <div className="flex-1 min-w-[120px]" data-testid="btn-handoff-share">
                  <ShareMenu
                    getToken={getAccessToken}
                    shareUrl={exportUrl}
                    text={t("videoExport.shareText")}
                    contentType="video"
                    referralCode={referralCode ?? null}
                  />
                </div>
                <div className="flex-1 min-w-[120px] flex" data-testid="btn-handoff-showcase">
                  <PublishToShowcase
                    mediaType="video"
                    mediaUrl={exportUrl}
                    defaultTitle={scenes[0]?.lyricLine ? `${scenes[0].lyricLine.slice(0, 60)}` : t("videoExport.showcaseDefaultTitle")}
                  />
                </div>
              </div>
              <p className="text-[10px] text-white/50 leading-relaxed">
                {t("videoExport.handoffTipPre")}<span className="text-white/50 font-bold">{t("videoExport.handoffTipBold")}</span>{t("videoExport.handoffTipPost")}
              </p>
            </div>

            <button
              onClick={() => { setStatus("idle"); setExportUrl(null); setConfirmed(false); setExportQualityMeta(null); setExportFinalDims(null); }}
              className="w-full text-center text-[11px] text-white/50 hover:text-white/50 transition-colors"
              data-testid="btn-export-again"
            >
              {t("videoExport.exportAgain")}
            </button>

            {/* ── Share: turn creators into marketers ── */}
            <div className="rounded-xl border border-primary/20 bg-primary/[0.04] p-3 space-y-2">
              <p className="text-xs font-bold text-white/70">{t("videoExport.shareTitle")}</p>
              <p className="text-[11px] text-white/50 leading-relaxed">
                {t("videoExport.shareSubPre")}<span className="text-primary font-bold">@bowdownvisuals</span>{t("videoExport.shareSubPost")}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const fresh = await reloadSocialAccounts();
                    const ig = fresh.find((a) => a.platform === "instagram" && !a.expired);
                    if (!ig) {
                      toast({
                        title: t("videoExport.connectIgTitle"),
                        description: t("videoExport.connectPostDesc"),
                        variant: "destructive",
                      });
                      return;
                    }
                    setShowPostModal(true);
                  }}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/[0.08] text-primary hover:bg-primary/[0.15] transition-colors text-xs font-bold inline-flex items-center justify-center gap-1.5"
                >
                  <InstagramIcon className="h-3.5 w-3.5" />
                  {t("videoExport.postToInstagram")}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const fresh = await reloadSocialAccounts();
                    const tt = fresh.find((a) => a.platform === "tiktok" && !a.expired);
                    if (!tt) {
                      toast({
                        title: t("videoExport.connectTtTitle"),
                        description: t("videoExport.connectTtDesc"),
                        variant: "destructive",
                      });
                      return;
                    }
                    setShowTikTokModal(true);
                  }}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-primary/30 bg-primary/[0.08] text-primary hover:bg-primary/[0.15] transition-colors text-xs font-bold inline-flex items-center justify-center gap-1.5"
                >
                  <TikTokIcon className="h-3.5 w-3.5" />
                  {t("videoExport.postToTikTok")}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const fresh = await reloadSocialAccounts();
                    const fb = fresh.find((a) => a.platform === "facebook" && !a.expired);
                    if (!fb) {
                      toast({
                        title: t("videoExport.connectFbTitle"),
                        description: t("videoExport.connectPostDesc"),
                        variant: "destructive",
                      });
                      return;
                    }
                    setShowFacebookPostModal(true);
                  }}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-[#1877F2]/40 bg-[#1877F2]/[0.08] text-[#6ea8fe] hover:bg-[#1877F2]/[0.16] transition-colors text-xs font-bold inline-flex items-center justify-center gap-1.5"
                >
                  <FacebookIcon className="h-3.5 w-3.5" />
                  {t("videoExport.postToFacebook")}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const fresh = await reloadSocialAccounts();
                    const x = fresh.find((a) => a.platform === "x" && !a.expired);
                    if (!x) {
                      toast({
                        title: t("videoExport.connectXTitle"),
                        description: t("videoExport.connectPostDesc"),
                        variant: "destructive",
                      });
                      return;
                    }
                    setShowXPostModal(true);
                  }}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-white/25 bg-white/[0.06] text-white hover:bg-white/[0.12] transition-colors text-xs font-bold inline-flex items-center justify-center gap-1.5"
                >
                  <XIcon className="h-3.5 w-3.5" />
                  {t("videoExport.postToX")}
                </button>
                <button
                  type="button"
                  onClick={() => setShowDiscordModal(true)}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-[#5865F2]/40 bg-[#5865F2]/[0.08] text-[#8b9bff] hover:bg-[#5865F2]/[0.16] transition-colors text-xs font-bold inline-flex items-center justify-center gap-1.5"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  {t("videoExport.announceDiscord")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(t("videoExport.copyCaptionText"));
                    toast({ title: t("videoExport.captionCopiedTitle"), description: t("videoExport.captionCopiedDesc") });
                  }}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-white/10 bg-white/[0.04] text-white/60 hover:text-white hover:bg-white/[0.08] transition-colors text-xs font-bold"
                >
                  {t("videoExport.copyCaption")}
                </button>
              </div>
            </div>
          </div>
        )}

        {showPostModal && exportUrl && (
          <InstagramPostModal
            open={showPostModal}
            onClose={() => setShowPostModal(false)}
            videoUrl={exportUrl}
            accounts={socialAccounts}
          />
        )}

        {showTikTokModal && exportUrl && (
          <TikTokPostModal
            open={showTikTokModal}
            onClose={() => setShowTikTokModal(false)}
            videoUrl={exportUrl}
            accounts={socialAccounts}
          />
        )}

        {showFacebookPostModal && exportUrl && (
          <FacebookPostModal
            open={showFacebookPostModal}
            onClose={() => setShowFacebookPostModal(false)}
            videoUrl={exportUrl}
            accounts={socialAccounts.filter((a) => a.platform === "facebook")}
          />
        )}

        {showXPostModal && exportUrl && (
          <XPostModal
            open={showXPostModal}
            onClose={() => setShowXPostModal(false)}
            videoUrl={exportUrl}
            accounts={socialAccounts}
          />
        )}

        {showDiscordModal && exportUrl && (
          <DiscordAnnounceModal
            open={showDiscordModal}
            onClose={() => setShowDiscordModal(false)}
            videoUrl={exportUrl}
          />
        )}

        {/* ── Failed ── */}
        {status === "failed" && (
          <div className="flex items-start gap-3 p-3 rounded-lg bg-red-500/10 border border-red-500/20">
            <XCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <div className="min-w-0 w-full">
              <p className="text-sm font-semibold text-red-300">
                {t("videoExport.exportFailedTitle")}{errorExitCode !== null ? t("videoExport.failedExitSuffix", { code: errorExitCode }) : ""}
              </p>
              {errorMsg && (
                <p role="alert" className="text-xs text-red-400/80 mt-1 leading-relaxed break-words">{errorMsg}</p>
              )}
              {errorKind === "failed" ? (
                <>
                  <p className="text-xs text-red-300/90 mt-1.5 leading-relaxed" data-testid="export-failure-charge-note">
                    {t("videoExport.failedNotCharged")}
                  </p>
                  <p className="text-xs text-red-400/70 mt-1 leading-relaxed">
                    {t("videoExport.failedNextStep")}
                  </p>
                </>
              ) : (
                <p className="text-xs text-red-300/90 mt-1.5 leading-relaxed" data-testid="export-failure-charge-note">
                  {t("videoExport.failedUnknownOutcome")}
                </p>
              )}
              {errorStderr && errorStderr.length > 0 && (
                <details className="mt-2">
                  <summary className="text-[10px] text-red-400/60 cursor-pointer hover:text-red-400/80 select-none">
                    {t("videoExport.ffmpegDetails", { count: errorStderr.length })}
                  </summary>
                  <pre className="mt-1 text-[9px] text-red-300/70 bg-black/40 rounded p-2 overflow-x-auto overflow-y-auto max-h-40 whitespace-pre-wrap break-all leading-relaxed">
                    {errorStderr.join("\n")}
                  </pre>
                </details>
              )}
            </div>
          </div>
        )}

        {/* ── Exporting ── */}
        {status === "exporting" && (
          <div className="flex flex-col items-center gap-3 py-6 text-center" data-testid="export-status-exporting">
            <Loader2 className="h-8 w-8 text-primary animate-spin" />
            <div>
              <p className="text-sm font-bold text-white">{t("videoExport.exportingTitle")}</p>
              <p className="text-xs text-white/50 mt-1">{progressStep || t("videoExport.processing")}</p>
              <p className="text-[11px] text-white/50 mt-2">{t("videoExport.keepPageOpen")}</p>
            </div>
            {/* Reserve visibility (rung 2, defect c): the A-07 hold is
                shown while the render runs — branded exports state
                plainly that nothing is held or charged. */}
            {exportCharge && (
              <div className="w-full max-w-sm rounded-xl border border-primary/20 bg-primary/[0.04] px-3 py-2.5" data-testid="export-charge-panel">
                <p className="text-[11px] text-white/60 leading-relaxed">
                  {exportCharge.branded
                    ? t("videoExport.chargeBrandedFree", { defaultValue: "Branded export — free (0 Visual Bucs). Nothing is reserved or charged." })
                    : exportCharge.reservedAmount > 0
                      ? t("videoExport.chargeReserved", {
                          defaultValue: "{{amount}} Visual Bucs reserved while this renders — the hold becomes the charge only when the finished export is delivered clean.",
                          amount: exportCharge.reservedAmount,
                        })
                      : t("videoExport.chargeWillReserve", {
                          defaultValue: "{{amount}} Visual Bucs will be reserved when the render starts, and released in full if the export fails or is cancelled.",
                          amount: exportCharge.cost,
                        })}
                </p>
              </div>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={handleCancelExport}
              disabled={isCancelling}
              className="gap-2 border-red-500/30 bg-red-500/5 text-red-300 hover:bg-red-500/10 text-xs"
              data-testid="btn-cancel-export"
            >
              {isCancelling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
              {isCancelling
                ? t("videoExport.cancellingBtn", { defaultValue: "Cancelling…" })
                : t("videoExport.cancelBtn", { defaultValue: "Cancel export" })}
            </Button>
          </div>
        )}

        {/* ── Waiting for the spend confirmation (rung 2): the dialog
             gates the export — nothing has started yet. ── */}
        {awaitingConfirm && status !== "exporting" && (
          <div className="flex items-center gap-2.5 p-3 rounded-lg bg-white/[0.03] border border-white/[0.08]" data-testid="export-awaiting-confirm">
            <Loader2 className="h-4 w-4 text-primary animate-spin shrink-0" />
            <p className="text-xs text-white/50 leading-relaxed">
              {t("videoExport.awaitingConfirm", { defaultValue: "Waiting for your confirmation — the export has not started and nothing has been charged yet." })}
            </p>
          </div>
        )}

        {/* ── Idle / Ready ── */}
        {(status === "idle" || status === "failed") && (
          <div className="space-y-3">

            {/* Clips panel */}
            <ClipsPanel scenes={scenes} />

            {/* Audio summary */}
            <div className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border ${
              hasAudio ? "border-green-500/20 bg-green-500/[0.04]" : "border-white/[0.07] bg-white/[0.02]"
            }`}>
              {hasAudio
                ? <Volume2 className="h-3.5 w-3.5 text-green-400 shrink-0" />
                : <VolumeX className="h-3.5 w-3.5 text-white/50 shrink-0" />}
              <div className="flex-1 min-w-0">
                <p className={`text-xs font-semibold ${hasAudio ? "text-green-300" : "text-white/50"}`}>
                  {hasAudio ? t("videoExport.audioLine", { summary: audioSourceSummary(audioSource, audioSourceLabel, t("videoExport.noAudio")) }) : t("videoExport.noAudioSelected")}
                </p>
                {hasAudio && (
                  <p className="text-[10px] text-white/50 mt-0.5">
                    {[
                      fadeAudioInSec > 0 && t("videoExport.audioFxFadeIn"),
                      fadeAudioOutSec > 0 && t("videoExport.audioFxFadeOut"),
                      loopAudio && t("videoExport.audioFxLoop"),
                    ].filter(Boolean).join(" · ") || t("videoExport.audioFxNone")}
                  </p>
                )}
              </div>
            </div>

            {/* Caption export debug */}
            {(() => {
              const KNOWN_PRESETS = ["clean-white", "gold-hiphop", "karaoke", "boxed", "viral-shorts", "minimal",
                "drill", "luxury", "rnb", "kids", "neon-glow", "pill-pop", "brutalist", "karaoke-word"];
              const captionsFound = !!(captions && captions.lines && captions.lines.length > 0);
              const captionCount = captions?.lines?.length ?? 0;
              const styleFound = KNOWN_PRESETS.includes(captions?.stylePreset ?? "");
              const burnSelected = captionExportMode === "burn";
              const captionsSent = burnSelected && captionsFound && captions?.mode !== "none";
              const firstLine = captions?.lines?.[0];
              const lastLine = captions?.lines?.[captionCount - 1];
              const rows: [string, boolean | null, string][] = [
                [t("videoExport.capFound"), captionsFound, captionsFound ? t("videoExport.yes") : t("videoExport.no")],
                [t("videoExport.capCount"), null, String(captionCount)],
                [t("videoExport.capStyle"), styleFound, styleFound ? t("videoExport.yesWith", { value: captions?.stylePreset ?? "—" }) : t("videoExport.noWith", { value: captions?.stylePreset ?? "—" })],
                [t("videoExport.capBurn"), burnSelected, burnSelected ? t("videoExport.yes") : t("videoExport.no")],
                [t("videoExport.capSent"), captionsSent, captionsSent ? t("videoExport.yes") : t("videoExport.no")],
                [t("videoExport.capFirst"), null, firstLine ? `${firstLine.startSec.toFixed(2)}s – ${firstLine.endSec.toFixed(2)}s` : "—"],
                [t("videoExport.capLast"), null, lastLine ? `${lastLine.startSec.toFixed(2)}s – ${lastLine.endSec.toFixed(2)}s` : "—"],
              ];
              return (
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] overflow-hidden">
                  <div className="px-3 py-2 border-b border-white/[0.06] bg-white/[0.03]">
                    <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("videoExport.captionDebugTitle")}</p>
                  </div>
                  <div className="divide-y divide-white/[0.04]">
                    {rows.map(([label, ok, val]) => (
                      <div key={label} className="flex items-center justify-between px-3 py-1.5 gap-2">
                        <span className="text-[10px] text-white/50">{label}</span>
                        <span className={`text-[10px] font-mono font-bold ${
                          ok === true ? "text-green-400" : ok === false ? "text-red-400" : "text-white/50"
                        }`}>{val}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Warnings */}
            {selectedScenes.length === 1 && (
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20">
                <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                <p className="text-xs text-amber-200/80 leading-relaxed">
                  {t("videoExport.oneClipWarning")}
                </p>
              </div>
            )}

            {hasDuplicateUrls && (
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-red-500/10 border border-red-500/20">
                <XCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold text-red-300">{t("videoExport.dupTitle")}</p>
                  <p className="text-xs text-red-400/80 mt-0.5 leading-relaxed">
                    {t("videoExport.dupBody")}
                  </p>
                </div>
              </div>
            )}

            {!hasDuplicateUrls && hasIntentionalReuse && (
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-primary/10 border border-primary/20">
                <CheckCircle2 className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold text-primary">{t("videoExport.reuseTitle")}</p>
                  <p className="text-xs text-white/50 mt-0.5 leading-relaxed">
                    {t("videoExport.reuseBody")}
                  </p>
                </div>
              </div>
            )}

            {isRangeExport && (
              <div className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl border border-primary/20 bg-primary/5">
                <Minus className="h-3.5 w-3.5 text-primary shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-primary">{t("videoExport.rangeSelectedTitle")}</p>
                  <p className="text-[10px] text-white/50 mt-0.5">{exportRangeLabel ?? `${exportRangeStart?.toFixed(2)}s → ${exportRangeEnd?.toFixed(2)}s`}</p>
                </div>
              </div>
            )}

            {!confirmed && !hasDuplicateUrls && selectedScenes.length > 0 && (
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-white/[0.03] border border-white/[0.08]">
                <AlertTriangle className="h-4 w-4 text-white/50 shrink-0 mt-0.5" />
                <p className="text-xs text-white/50 leading-relaxed">
                  {t("videoExport.confirmMain", { aspect: aspectLabel })}
                  {hasAudio ? t("videoExport.confirmAudio") : t("videoExport.confirmNoAudio")}
                  {isRangeExport ? t("videoExport.confirmRange") : ""}
                  {t("videoExport.confirmEnd")}
                </p>
              </div>
            )}

            {/* ── Prepare Export Files ── */}
            {!hasDuplicateUrls && selectedScenes.length > 0 && (
              <div className="space-y-3">

                {/* Prepare status summary */}
                {prepareState !== "idle" && (
                  <div className={`flex flex-wrap gap-x-4 gap-y-1.5 px-3 py-2.5 rounded-xl border text-[10px] font-mono ${
                    prepareAllReady
                      ? "border-green-500/25 bg-green-500/[0.05]"
                      : prepareState === "failed"
                      ? "border-red-500/20 bg-red-500/[0.04]"
                      : "border-white/[0.07] bg-white/[0.02]"
                  }`}>
                    <span className="text-white/50">{t("videoExport.preparedLabel")}
                      <span className={`ml-1 font-bold ${prepareAllReady ? "text-green-400" : prepareState === "running" ? "text-white/50" : "text-red-400"}`}>
                        {prepareState === "running" ? "…" : prepareAllReady ? t("videoExport.yes") : t("videoExport.no")}
                      </span>
                    </span>
                    {prepareState !== "running" && clipCheckResults && (
                      <span className="text-white/50">{t("videoExport.clipsReadyLabel")}
                        <span className={`ml-1 font-bold ${prepareAllReady ? "text-green-400" : "text-amber-400"}`}>
                          {prepareReadyCount}/{clipCheckResults.length}
                        </span>
                      </span>
                    )}
                    {prepareState !== "running" && hasAudio && (
                      <span className="text-white/50">{t("videoExport.audioReadyLabel")}
                        <span className={`ml-1 font-bold ${audioCheckResult?.ready ? "text-green-400" : "text-red-400"}`}>
                          {audioCheckResult?.ready ? t("videoExport.yes") : t("videoExport.no")}
                        </span>
                      </span>
                    )}
                    {prepareState === "failed" && prepareError && (
                      <span className="w-full text-red-400/80 mt-0.5">{prepareError}</span>
                    )}
                  </div>
                )}

                {/* Two action buttons — neither runs FFmpeg */}
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    onClick={handlePrepare}
                    disabled={prepareState === "running"}
                    variant="outline"
                    className="gap-2 border-primary/30 bg-primary/5 text-primary hover:bg-primary/10 text-xs"
                    data-testid="btn-debug-export-sources"
                  >
                    {prepareState === "running" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    {prepareState === "running" ? t("videoExport.checking") : t("videoExport.debugSources")}
                  </Button>
                  <Button
                    onClick={handlePrepare}
                    disabled={prepareState === "running"}
                    variant="outline"
                    className={`gap-2 text-xs ${
                      prepareAllReady
                        ? "border-green-500/30 bg-green-500/5 text-green-400 hover:bg-green-500/10"
                        : "border-primary/30 bg-primary/5 text-primary hover:bg-primary/10"
                    }`}
                    data-testid="btn-prepare-export"
                  >
                    {prepareState === "running" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : prepareAllReady ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <Shield className="h-3.5 w-3.5" />
                    )}
                    {prepareAllReady
                      ? t("videoExport.reprepareBtn", { ready: prepareReadyCount, total: selectedScenes.length })
                      : t("videoExport.prepareBtn")}
                  </Button>
                </div>

                {/* Audio source mismatch warning (PART 2) */}
                {audioSourceMismatch && (
                  <div className="px-3 py-2 rounded-xl border border-red-500/25 bg-red-500/[0.05] text-[11px] text-red-400/90 leading-relaxed">
                    {t("videoExport.audioMismatch")}
                  </div>
                )}

                {/* Check table */}
                {clipCheckResults && clipCheckResults.length > 0 && (
                  <ExportFileCheckTable
                    rows={clipCheckResults}
                    expanded={checkTableExpanded}
                    onToggle={() => setCheckTableExpanded((x) => !x)}
                  />
                )}

                {/* Export Audio Source debug (PART 2) */}
                {prepareState !== "idle" && hasAudio && (
                  <ExportAudioDebug
                    audio={audioCheckResult}
                    masterAudioUrl={masterAudioUrl ?? null}
                    effectiveAudioUrl={effectiveAudioUrl}
                  />
                )}

                {/* Export Readiness summary (PART 6) */}
                {prepareState !== "idle" && prepareState !== "running" && clipCheckResults && (
                  <ExportReadinessPanel
                    clipSourcesFound={clipCheckResults.filter((r) => !!r.sourceFieldName).length}
                    clipsDownloaded={clipCheckResults.filter((r) => r.fileExistsAfterWrite).length}
                    clipsValid={clipCheckResults.filter((r) => r.ffprobeValid).length}
                    totalClips={clipCheckResults.length}
                    hasAudio={hasAudio}
                    audioSourceFound={hasAudio}
                    audioDownloaded={!!audioCheckResult?.fileExistsAfterWrite}
                    audioValid={!!audioCheckResult?.ffprobeValid}
                    readyForFFmpeg={prepareAllReady}
                  />
                )}

                {/* Prepared-session expiry indicator */}
                {prepareAllReady && msUntilExpiry !== null && (
                  <p className={`text-center text-[10px] leading-relaxed ${
                    isPrepareLikelyExpired ? "text-amber-400/80" : "text-white/50"
                  }`}>
                    {isPrepareLikelyExpired
                      ? t("videoExport.expiredNote")
                      : t("videoExport.expirySoon", { minutes: Math.max(1, Math.round(msUntilExpiry / 60_000)) })}
                  </p>
                )}

                {/* Invalid export range — block before the confirm/export buttons */}
                {exportRangeBlocked && (
                  <div className="space-y-2">
                    <Button disabled className="w-full gap-2 opacity-50 cursor-not-allowed" data-testid="btn-export-range-blocked">
                      <XCircle className="h-4 w-4" />
                      {t("videoExport.rangeBlockedBtn")}
                    </Button>
                    <p className="text-center text-[11px] text-red-400/80 leading-relaxed">{exportRangeBlockedReason}</p>
                  </div>
                )}

                {/* ── Quality controls (Feature Wave 6) — docked in the Export tab.
                     Simple mode keeps the one-click export buttons below; this
                     disclosure reveals resolution / quality / fps / container,
                     the size+render estimate, and the watermark toggle. ── */}
                {prepareAllReady && !exportRangeBlocked && (
                  <QualityPanel
                    open={qualityOpen}
                    onToggle={() => setQualityOpen((x) => !x)}
                    qResolution={qResolution}
                    setQResolution={setQResolution}
                    qSlider={qSlider}
                    setQSlider={setQSlider}
                    qFps={qFps}
                    setQFps={setQFps}
                    qContainer={qContainer}
                    setQContainer={setQContainer}
                    qCodec={qCodec}
                    setQCodec={setQCodec}
                    qWatermark={qWatermark}
                    setQWatermark={setQWatermark}
                    isSubscriber={isSubscriber}
                    estimate={estimate}
                    estimateLoading={estimateLoading}
                    estimateError={estimateError}
                    disabled={isAutoRecovering}
                    onExport={() => handleExport({
                      resolution: qResolution,
                      quality: qSlider,
                      fps: qFps,
                      container: qContainer,
                      codec: qCodec,
                      watermark: qWatermark,
                    })}
                  />
                )}

                {/* ── Pro Finishing Door: FCPXML timeline for Final Cut Pro.
                     Free — the creator's own edit data, not a render. ── */}
                {prepareAllReady && !exportRangeBlocked && (
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-white/75">{t("proFinishing.fcpxmlTitle")}</p>
                        <p className="text-[10px] text-white/50 mt-0.5 leading-relaxed">
                          {t("proFinishing.fcpxmlBody")}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleDownloadFcpxml}
                        className="shrink-0 gap-2 border-primary/30 bg-primary/5 text-primary hover:bg-primary/10"
                        data-testid="btn-download-fcpxml"
                      >
                        <FileCode2 className="h-4 w-4" />
                        FCPXML
                      </Button>
                    </div>
                  </div>
                )}

                {/* AI disclosure toggle (lane F7): the disclosure is stamped
                    into the exported file's metadata unless turned off. */}
                {prepareAllReady && !exportRangeBlocked && (
                  <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5">
                    <input
                      type="checkbox"
                      checked={aiDisclosure}
                      onChange={(e) => setAiDisclosure(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-primary"
                      data-testid="video-export-disclosure-toggle"
                    />
                    <span>
                      <span className="block text-[11px] font-bold text-white/75">
                        {t("videoExport.aiDisclosure", { defaultValue: "AI disclosure in file details" })}
                      </span>
                      <span className="mt-0.5 block text-[10px] leading-relaxed text-white/50">
                        {t("videoExport.aiDisclosureHint", { defaultValue: "Names this video as AI-created in its metadata — destinations increasingly require it." })}
                      </span>
                    </span>
                  </label>
                )}

                {/* Export buttons — only shown when all clips are ready and the range is valid */}
                {prepareAllReady && !exportRangeBlocked && (
                  <>
                    {!confirmed ? (
                      <Button
                        onClick={() => setConfirmed(true)}
                        variant="outline"
                        className="w-full border-primary/30 bg-primary/5 text-primary hover:bg-primary/10 gap-2"
                        data-testid="btn-confirm-export"
                      >
                        <Film className="h-4 w-4" />
                        {isRangeExport
                          ? t("videoExport.exportRangeBtn", { label: exportRangeLabel ?? t("videoExport.rangeCustomFallback") })
                          : t(selectedScenes.length !== 1 ? "videoExport.exportFullOther" : "videoExport.exportFullOne", { count: selectedScenes.length, audio: hasAudio ? t("videoExport.audioPlus") : t("videoExport.audioNoAudio"), aspect: aspectRatio })}
                      </Button>
                    ) : (
                      <Button
                        onClick={() => handleExport()}
                        disabled={isAutoRecovering}
                        className="gold-glow w-full gap-2"
                        data-testid="btn-start-export"
                      >
                        {isAutoRecovering ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Film className="h-4 w-4" />
                        )}
                        {isAutoRecovering ? t("proFinishing.repreparing") : t("videoExport.confirmStart")}
                      </Button>
                    )}
                  </>
                )}

                {/* Block message when prepare not done */}
                {prepareState === "idle" && (
                  <p className="text-center text-[11px] text-white/50 leading-relaxed">
                    {t("videoExport.idleNotePre")}<span className="text-white/50">{t("videoExport.debugSources")}</span>{t("videoExport.idleNoteMid")}<span className="text-white/50">{t("videoExport.prepareBtn")}</span>{t("videoExport.idleNotePost")}
                  </p>
                )}
                {prepareState === "failed" && !prepareAllReady && (
                  <p className="text-center text-[11px] text-red-400/60 leading-relaxed">
                    {t("videoExport.prepareFailedNote")}
                  </p>
                )}
              </div>
            )}

            {/* Blocked states */}
            {hasDuplicateUrls && (
              <Button disabled className="w-full gap-2 opacity-50 cursor-not-allowed">
                <XCircle className="h-4 w-4" />
                {t("videoExport.dupBlockedBtn")}
              </Button>
            )}
            {selectedScenes.length === 0 && (
              <Button disabled className="w-full gap-2 opacity-50 cursor-not-allowed">
                <Film className="h-4 w-4" />
                {t("videoExport.noClipsBtn")}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Quality controls panel (Feature Wave 6) ──────────────────────────
 * Docks inside the Export tab: resolution / quality slider / fps /
 * container, a live size+render estimate, and the "Made with Bow Down
 * Visuals" watermark toggle. The estimate comes from the server so it
 * always matches the renderer's real caps. */
function qualitySliderLabel(q: number): string {
  if (q <= 30) return "proFinishing.sliderDraft";
  if (q <= 60) return "proFinishing.sliderStandard";
  if (q <= 85) return "proFinishing.sliderHigh";
  return "proFinishing.sliderMax";
}

/** Mirrors the server's crfForQuality so the slider shows the real CRF. */
function crfForSlider(q: number): number {
  const clamped = Math.min(100, Math.max(0, q));
  return Math.min(26, Math.max(16, Math.round(26 - (clamped / 100) * 10)));
}

/** Display label for an export codec (Pro Finishing Door). */
function codecDisplayLabel(codec: string): string {
  if (codec === "prores") return "ProRes 422 HQ";
  if (codec === "dnxhr") return "DNxHR HQ";
  return "H.264";
}

function QualityPanel({
  open, onToggle,
  qResolution, setQResolution,
  qSlider, setQSlider,
  qFps, setQFps,
  qContainer, setQContainer,
  qCodec, setQCodec,
  qWatermark, setQWatermark,
  isSubscriber,
  estimate, estimateLoading, estimateError,
  disabled, onExport,
}: {
  open: boolean;
  onToggle: () => void;
  qResolution: "720p" | "1080p" | "4k";
  setQResolution: (v: "720p" | "1080p" | "4k") => void;
  qSlider: number;
  setQSlider: (v: number) => void;
  qFps: 24 | 30 | 60;
  setQFps: (v: 24 | 30 | 60) => void;
  qContainer: "mp4" | "mov";
  setQContainer: (v: "mp4" | "mov") => void;
  qCodec: "h264" | "prores" | "dnxhr";
  setQCodec: (v: "h264" | "prores" | "dnxhr") => void;
  qWatermark: boolean;
  setQWatermark: (v: boolean) => void;
  isSubscriber: boolean;
  estimate: { sizeLabel: string; renderLabel: string; capped: boolean;
    settings: { width: number; height: number; fps: number; crf: number; container: string; codec?: string } } | null;
  estimateLoading: boolean;
  estimateError: string | null;
  disabled: boolean;
  onExport: () => void;
}) {
  const { t } = useTranslation();
  const segBtn = (active: boolean) =>
    `px-2 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${
      active
        ? "bg-primary text-black shadow-[0_0_12px_rgba(232,200,106,0.35)]"
        : "bg-white/[0.04] text-white/50 hover:text-white hover:bg-white/[0.08] border border-white/10"
    }`;

  return (
    <div className="rounded-xl border border-primary/20 bg-primary/[0.03] overflow-hidden" data-testid="export-quality-panel">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between px-3 py-2.5 hover:bg-primary/[0.05] transition-colors"
        data-testid="btn-quality-toggle"
      >
        <div className="flex items-center gap-2 min-w-0">
          <SlidersHorizontal className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="text-[11px] font-black text-white/85 uppercase tracking-widest">{t("proFinishing.panelTitle")}</span>
          <span className="text-[10px] text-white/50 truncate hidden sm:inline">{t("proFinishing.panelMeta")}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10px] font-bold text-primary">{t("proFinishing.flatPrice")}</span>
          {open ? <ChevronUp className="h-3.5 w-3.5 text-white/50" /> : <ChevronDown className="h-3.5 w-3.5 text-white/50" />}
        </div>
      </button>

      {open && (
        <div className="px-3 pb-3 pt-1 space-y-3.5 border-t border-primary/10">
          {/* Resolution */}
          <div>
            <p className="text-[10px] font-black text-white/50 uppercase tracking-widest mb-1.5">{t("proFinishing.resolutionLabel")}</p>
            <div className="grid grid-cols-3 gap-1.5">
              {(["720p", "1080p", "4k"] as const).map((r) => (
                <button key={r} type="button" onClick={() => setQResolution(r)} className={segBtn(qResolution === r)} data-testid={`quality-res-${r}`}>
                  {r === "4k" ? "4K" : r}
                </button>
              ))}
            </div>
            {qResolution === "4k" && (
              <p className="text-[10px] text-amber-400/70 mt-1.5 leading-relaxed">
                {t("proFinishing.fourKNote")}
              </p>
            )}
          </div>

          {/* Codec — H.264 for the web, ProRes / DNxHR for finishing */}
          <div>
            <p className="text-[10px] font-black text-white/50 uppercase tracking-widest mb-1.5">{t("proFinishing.codecLabel")}</p>
            <div className="grid grid-cols-3 gap-1.5">
              {(["h264", "prores", "dnxhr"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setQCodec(c);
                    if (c !== "h264") setQContainer("mov");
                  }}
                  className={segBtn(qCodec === c)}
                  data-testid={`quality-codec-${c}`}
                >
                  {codecDisplayLabel(c)}
                </button>
              ))}
            </div>
            {qCodec !== "h264" && (
              <p className="text-[10px] text-amber-400/70 mt-1.5 leading-relaxed">
                {t("proFinishing.proCodecNote", { codec: codecDisplayLabel(qCodec) })}
              </p>
            )}
          </div>

          {/* Quality slider → CRF (H.264 only — pro codecs are fixed-rate) */}
          {qCodec === "h264" ? (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("proFinishing.panelTitle")}</p>
                <p className="text-[11px] font-bold text-white/70">
                  {t(qualitySliderLabel(qSlider))} <span className="text-white/50 font-mono">· CRF {crfForSlider(qSlider)}</span>
                </p>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={qSlider}
                onChange={(e) => setQSlider(Number(e.target.value))}
                className="w-full accent-[#e8c86a]"
                data-testid="quality-slider"
                aria-label={t("proFinishing.sliderAria")}
              />
              <div className="flex justify-between text-[9px] text-white/50 mt-0.5">
                <span>{t("proFinishing.sliderScaleMin")}</span>
                <span>{t("proFinishing.sliderScaleMax")}</span>
              </div>
            </div>
          ) : (
            <p className="text-[10px] text-white/50 leading-relaxed">
              {t("proFinishing.fixedRateNote", { codec: codecDisplayLabel(qCodec) })}
            </p>
          )}

          {/* Frame rate + container */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-[10px] font-black text-white/50 uppercase tracking-widest mb-1.5">{t("proFinishing.fpsLabel")}</p>
              <div className="grid grid-cols-3 gap-1.5">
                {([24, 30, 60] as const).map((f) => (
                  <button key={f} type="button" onClick={() => setQFps(f)} className={segBtn(qFps === f)} data-testid={`quality-fps-${f}`}>
                    {f}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="text-[10px] font-black text-white/50 uppercase tracking-widest mb-1.5">{t("proFinishing.containerLabel")}</p>
              <div className="grid grid-cols-2 gap-1.5">
                {(["mp4", "mov"] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    disabled={qCodec !== "h264" && c === "mp4"}
                    onClick={() => setQContainer(c)}
                    className={`${segBtn(qContainer === c)} ${qCodec !== "h264" && c === "mp4" ? "opacity-40 cursor-not-allowed" : ""}`}
                    data-testid={`quality-container-${c}`}
                  >
                    {c.toUpperCase()}
                  </button>
                ))}
              </div>
              {qCodec !== "h264" && (
                <p className="text-[10px] text-white/50 mt-1.5">{t("proFinishing.proCodecsMov")}</p>
              )}
            </div>
          </div>

          {/* Watermark toggle — the export-time decision on every plan
              (stack400 lane 3): ON = branded + free (A-01); OFF = clean
              at the ruled 400 VB, reserved at render start (A-02/A-07).
              It was locked to subscribers, which made the clean price
              unreachable from this panel too. */}
          <div className="rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-bold text-white/75">{t("proFinishing.watermarkTitle")}</p>
                <p className="text-[10px] text-white/50 mt-0.5 leading-relaxed">
                  {qWatermark
                    ? t("proFinishing.watermarkOnPrice", { defaultValue: "On: your video carries the Bow Down Visuals watermark — this export is free." })
                    : t("proFinishing.watermarkOffPrice", { defaultValue: "Off: clean export — 400 Visual Bucs, reserved when the render starts." })}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={qWatermark}
                aria-label={t("proFinishing.watermarkTitle")}
                onClick={() => setQWatermark(!qWatermark)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer bdv-touch-switch ${
                  qWatermark ? "bg-primary" : "bg-white/15"
                }`}
                data-testid="quality-watermark-toggle"
              >
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${qWatermark ? "left-[22px]" : "left-0.5"}`} />
              </button>
            </div>
          </div>

          {/* Estimate */}
          <div className="rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2.5 min-h-[44px] flex items-center justify-center">
            {estimateLoading ? (
              <span className="inline-flex items-center gap-2 text-[11px] text-white/50" data-testid="quality-estimate-loading">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("proFinishing.estimateLoading")}
              </span>
            ) : estimate ? (
              <div className="text-center" data-testid="quality-estimate">
                <p className="text-[13px] font-black text-primary">
                  {estimate.sizeLabel} <span className="text-white/50 font-normal">·</span> {estimate.renderLabel}
                </p>
                <p className="text-[10px] text-white/50 mt-0.5 font-mono">
                  {estimate.settings.width}×{estimate.settings.height} · {estimate.settings.codec && estimate.settings.codec !== "h264" ? codecDisplayLabel(estimate.settings.codec) : `CRF ${estimate.settings.crf}`} · {estimate.settings.fps}fps · {estimate.settings.container.toUpperCase()}
                  {estimate.capped ? t("proFinishing.cappedSuffix") : ""}
                </p>
              </div>
            ) : estimateError ? (
              <p className="text-[11px] text-red-400/70" data-testid="quality-estimate-error">
                {t("proFinishing.estimateFailed", { error: estimateError })}
              </p>
            ) : (
              <p className="text-[11px] text-white/50">{t("proFinishing.estimateEmpty")}</p>
            )}
          </div>

          {/* Export button */}
          <Button
            onClick={onExport}
            disabled={disabled}
            className="gold-glow w-full gap-2"
            data-testid="btn-start-quality-export"
          >
            {disabled ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <SlidersHorizontal className="h-4 w-4" />
            )}
            {disabled ? t("proFinishing.repreparing") : t("proFinishing.exportCta")}
          </Button>
          <p className="text-center text-[10px] text-white/50 -mt-2">
            {t("proFinishing.settingsSummary", {
              watermark: t(qWatermark ? "proFinishing.on" : "proFinishing.off"),
              resolution: qResolution === "4k" ? "4K" : qResolution,
              fps: qFps,
              codec: codecDisplayLabel(qCodec),
              container: qContainer.toUpperCase(),
            })}
          </p>
        </div>
      )}
    </div>
  );
}

/* ── Clips panel ─────────────────────────────────────── */
function ClipsPanel({ scenes }: { scenes: SceneData[] }) {
  const { t } = useTranslation();
  const selectedCount = scenes.filter(isSelected).length;
  const urls = scenes.filter(isSelected).map((s) => s.demoClipUrl!);
  const urlCounts = new Map<string, number>();
  for (const u of urls) urlCounts.set(u, (urlCounts.get(u) ?? 0) + 1);

  return (
    <div className="rounded-xl border border-white/10 overflow-hidden">
      <div className="px-3 py-2 bg-white/[0.04] border-b border-white/[0.06] flex items-center justify-between">
        <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">
          {t("videoExport.clipsTitle")}
        </p>
        <span className="text-[10px] font-bold text-white/50">
          {t("videoExport.selectedOfTotal", { selected: selectedCount, total: scenes.length })}
        </span>
      </div>

      <div className="grid grid-cols-[20px_1fr_60px_72px_44px_44px_40px] gap-x-2 px-3 py-1.5 bg-white/[0.02] border-b border-white/[0.04]">
        <span className="text-[9px] font-bold text-white/50 uppercase">{t("videoExport.colNum")}</span>
        <span className="text-[9px] font-bold text-white/50 uppercase">{t("videoExport.colDescription")}</span>
        <span className="text-[9px] font-bold text-white/50 uppercase">{t("videoExport.colProvider")}</span>
        <span className="text-[9px] font-bold text-white/50 uppercase">{t("videoExport.colStatus")}</span>
        <span className="text-[9px] font-bold text-white/50 uppercase">{t("videoExport.colUrl")}</span>
        <span className="text-[9px] font-bold text-white/50 uppercase">{t("videoExport.colSelected")}</span>
        <span className="text-[9px] font-bold text-white/50 uppercase text-right">{t("videoExport.colDuration")}</span>
      </div>

      <div className="divide-y divide-white/[0.04]">
        {scenes.map((scene, i) => {
          const selected  = isSelected(scene);
          const hasUrl    = !!scene.demoClipUrl && scene.demoClipUrl.startsWith("http");
          const isDupe    = hasUrl && (urlCounts.get(scene.demoClipUrl!) ?? 0) > 1;
          const dur       = parseDuration(scene.timestamp ?? "");

          let skipReason = "";
          if (!hasUrl) skipReason = t("videoExport.skipNoUrl");
          else if (!selected) {
            const isRunway =
              scene.provider === "Runway" ||
              scene.demoClipUrl!.includes("dnznrvs05pmza.cloudfront.net");
            skipReason = !isRunway ? t("videoExport.skipProvider") : t("videoExport.skipStatus");
          }

          return (
            <div
              key={scene.id}
              className={`grid grid-cols-[20px_1fr_60px_72px_44px_44px_40px] gap-x-2 items-start px-3 py-2.5 ${
                isDupe ? "bg-red-500/5" : selected ? "" : "opacity-50"
              }`}
            >
              <span className="text-[11px] font-black text-white/50 pt-0.5">{i + 1}</span>
              <div className="min-w-0">
                <p className="text-[11px] text-white/70 font-medium truncate leading-tight">
                  {sceneLabel(scene, i, t("videoExport.sceneFallback", { index: i + 1 }))}
                </p>
                {hasUrl && (
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className={`text-[9px] font-mono truncate ${isDupe ? "text-red-400/70" : "text-white/50"}`}>
                      {"…" + scene.demoClipUrl!.replace(/[?#].*$/, "").slice(-36)}
                    </span>
                    <a
                      href={scene.demoClipUrl!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 text-primary/40 hover:text-primary/80 transition-colors"
                      title={t("videoExport.openClipTitle")}
                    >
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  </div>
                )}
                {skipReason && <p className="text-[9px] text-red-400/60 mt-0.5">{skipReason}</p>}
                {isDupe && <p className="text-[9px] text-red-400 font-bold mt-0.5">{t("videoExport.dupeUrlNote")}</p>}
              </div>
              <span className="text-[10px] font-bold pt-0.5 text-white/50">
                {/* Provider names are internal data only — the displayed
                    label is the neutral scene-clip label for every
                    provider (no other company names on the site). */}
                {scene.provider ? t("videoExport.sceneClip") : "—"}
              </span>
              <span className={`text-[10px] font-bold pt-0.5 ${statusColor(scene)}`}>
                {statusLabel(scene, t)}
              </span>
              <span className="flex items-center pt-1">
                {hasUrl ? <Check className="h-3 w-3 text-green-400" /> : <Minus className="h-3 w-3 text-white/50" />}
              </span>
              <span className="flex items-center pt-1">
                {selected ? <Check className="h-3 w-3 text-green-400" /> : <Minus className="h-3 w-3 text-white/50" />}
              </span>
              <span className="text-[10px] text-white/50 text-right pt-0.5">
                {dur !== null ? `${dur}s` : "—"}
              </span>
            </div>
          );
        })}
      </div>

      <div className="px-3 py-2 bg-white/[0.02] border-t border-white/[0.06] flex items-center justify-between gap-2">
        <span className="text-[10px] text-white/50">
          {selectedCount === 0
            ? t("videoExport.footerNone")
            : selectedCount === scenes.length
            ? t("videoExport.footerAll")
            : t(scenes.length - selectedCount > 1 ? "videoExport.footerSkippedOther" : "videoExport.footerSkippedOne", { count: scenes.length - selectedCount })}
        </span>
        <span className="text-[10px] font-bold text-white/50 shrink-0">
          {t(selectedCount !== 1 ? "videoExport.footerCountOther" : "videoExport.footerCountOne", { count: selectedCount })}
        </span>
      </div>
    </div>
  );
}

/* ── Export File Check Table ─────────────────────────── */
function ExportFileCheckTable({
  rows, expanded, onToggle,
}: {
  rows: ClipCheckRow[];
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  function fmt(bytes: number): string {
    if (bytes === 0) return "—";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  function fmtDur(s: number): string {
    return s > 0 ? `${s.toFixed(1)}s` : "—";
  }
  function yn(v: boolean | null, forceShow = true): React.ReactElement {
    if (v === null || (!forceShow && v === false)) return <span className="text-white/50">—</span>;
    return v
      ? <span className="text-green-400 font-bold">{t("videoExport.yes")}</span>
      : <span className="text-red-400 font-bold">{t("videoExport.no")}</span>;
  }

  const allReady = rows.every((r) => r.readyForFFmpeg);

  return (
    <div className="rounded-xl border border-white/[0.08] overflow-hidden">
      {/* Header */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between px-3 py-2 bg-white/[0.03] border-b border-white/[0.06] hover:bg-white/[0.05] transition-colors"
      >
        <div className="flex items-center gap-2">
          <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("videoExport.debugSources")}</p>
          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${allReady ? "bg-green-500/15 text-green-400" : "bg-amber-500/15 text-amber-400"}`}>
            {t("videoExport.checkReadyBadge", { ready: rows.filter((r) => r.readyForFFmpeg).length, total: rows.length })}
          </span>
        </div>
        {expanded
          ? <ChevronUp className="h-3 w-3 text-white/50" />
          : <ChevronDown className="h-3 w-3 text-white/50" />}
      </button>

      {expanded && (
        <div className="space-y-0 divide-y divide-white/[0.04]">
          {rows.map((row) => {
            const ok = row.readyForFFmpeg;
            const httpOk = row.responseStatus >= 200 && row.responseStatus < 300;
            const ctShort = row.contentType ? row.contentType.split(";")[0]?.trim() ?? "" : "";
            const ctBad = ctShort.startsWith("text/") || ctShort.startsWith("application/json") || ctShort.startsWith("application/xml");
            const hasUrl = !!row.originalUrl;
            const sourceUrlValue = row.resolvedUrl || row.originalUrl || "";

            return (
              <div
                key={row.sceneNumber}
                className={`px-3 py-3 ${ok ? "" : "bg-red-500/[0.03]"}`}
              >
                {/* Card header */}
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-black text-white/60">{t("videoExport.sceneCard", { number: row.sceneNumber })}</span>
                    {row.sceneTitle && (
                      <span className="text-[10px] text-white/50 truncate max-w-[200px]">— {row.sceneTitle}</span>
                    )}
                  </div>
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${ok ? "bg-green-500/15 text-green-400" : "bg-red-500/15 text-red-400"}`}>
                    {ok ? t("videoExport.readyYes") : t("videoExport.readyNo")}
                  </span>
                </div>

                {/* Fields grid */}
                <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[9px]">
                  <Field label={t("videoExport.fSceneNumber")} value={String(row.sceneNumber)} />
                  <Field label={t("videoExport.fSceneTitle")} value={row.sceneTitle || "—"} />
                  <Field label={t("videoExport.fClipDbId")} value={row.clipDbId || "—"} mono />
                  <Field label={t("videoExport.colProvider")} value={row.provider ? t("videoExport.sceneClip") : "—"} />
                  <Field label={t("videoExport.fApproved")} node={yn(row.approved)} />
                  <Field label={t("videoExport.colSelected")} node={yn(row.selected)} />

                  {/* URL fields — full row */}
                  <div className="col-span-2 mt-1 mb-0.5 border-t border-white/[0.04] pt-1">
                    <div className="flex items-start gap-2">
                      <span className="text-white/50 shrink-0 w-[130px]">{t("videoExport.fSourceField")}</span>
                      <span className={`font-mono font-bold ${row.sourceFieldName ? "text-amber-300/80" : "text-red-400"}`}>
                        {row.sourceFieldName || t("videoExport.fNoneFound")}
                      </span>
                    </div>
                  </div>
                  <div className="col-span-2 mb-0.5">
                    <div className="flex items-start gap-2">
                      <span className="text-white/50 shrink-0 w-[130px]">{t("videoExport.fSourceValue")}</span>
                      {sourceUrlValue ? (
                        <div className="flex items-start gap-1 min-w-0">
                          <span className="font-mono text-white/50 break-all leading-tight">{sourceUrlValue}</span>
                          <a
                            href={sourceUrlValue}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 mt-0.5 text-primary/40 hover:text-primary/80 transition-colors"
                            title={t("videoExport.openUrlTitle")}
                          >
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        </div>
                      ) : (
                        <span className="text-red-400 font-bold">
                          {hasUrl ? t("videoExport.fUrlMissingHas") : t("videoExport.fUrlMissingNone")}
                        </span>
                      )}
                    </div>
                  </div>

                  <Field
                    label={t("videoExport.fStartsHttp")}
                    node={yn(row.sourceUrlStartsWithHttp)}
                  />
                  <Field
                    label={t("videoExport.fDownloadable")}
                    node={yn(row.sourceUrlDownloadable)}
                  />

                  <div className="col-span-2 mt-1 mb-0.5 border-t border-white/[0.04] pt-1">
                    <div className="flex items-start gap-2">
                      <span className="text-white/50 shrink-0 w-[130px]">{t("videoExport.fHttpStatus")}</span>
                      <span className={`font-mono font-bold ${row.responseStatus > 0 ? (httpOk ? "text-green-400" : "text-red-400") : "text-white/50"}`}>
                        {row.responseStatus > 0 ? String(row.responseStatus) : "—"}
                      </span>
                    </div>
                  </div>
                  <div className="col-span-2 mb-0.5">
                    <div className="flex items-start gap-2">
                      <span className="text-white/50 shrink-0 w-[130px]">{t("videoExport.fContentType")}</span>
                      <span className={`font-mono ${ctShort ? (ctBad ? "text-red-400 font-bold" : "text-white/50") : "text-white/50"}`}>
                        {ctShort || "—"}
                      </span>
                    </div>
                  </div>

                  <div className="col-span-2 mt-1 mb-0.5 border-t border-white/[0.04] pt-1">
                    <div className="flex items-start gap-2">
                      <span className="text-white/50 shrink-0 w-[130px]">{t("videoExport.fLocalPath")}</span>
                      <span className="font-mono text-white/50 break-all leading-tight">
                        {row.localPath || "—"}
                      </span>
                    </div>
                  </div>
                  <Field label={t("videoExport.fFileWritten")} node={yn(row.fileWritten)} />
                  <Field label={t("videoExport.fFileExists")} node={yn(row.fileExistsAfterWrite)} />
                  <Field label={t("videoExport.fFileSize")} value={row.fileSize > 0 ? t("videoExport.fileSizeValue", { bytes: row.fileSize.toLocaleString(), human: fmt(row.fileSize) }) : "0"} />
                  <Field label={t("videoExport.fFfprobeValid")} node={row.fileSize > 0 ? yn(row.ffprobeValid) : <span className="text-white/50">—</span>} />
                  <Field label={t("videoExport.fDuration")} value={fmtDur(row.duration)} />
                  <Field label={t("videoExport.fResolution")} value={row.width > 0 ? `${row.width}×${row.height}` : "—"} />
                  <Field label={t("videoExport.fCodec")} value={row.codec || "—"} mono />
                  <Field
                    label={t("videoExport.fReady")}
                    node={ok
                      ? <span className="text-green-400 font-bold">{t("videoExport.readyFieldYes")}</span>
                      : <span className="text-red-400 font-bold">{t("videoExport.readyFieldNo")}</span>}
                  />

                  {row.error && (
                    <div className="col-span-2 mt-1 pt-1 border-t border-red-500/20">
                      <div className="flex items-start gap-2">
                        <span className="text-white/50 shrink-0 w-[130px]">{t("videoExport.fError")}</span>
                        <span className="text-red-400/80 break-words leading-snug">{row.error}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Field({
  label, value, node, mono,
}: {
  label: string;
  value?: string;
  node?: React.ReactElement;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <span className="text-white/50 shrink-0 w-[130px]">{label}</span>
      {node ?? (
        <span className={`${mono ? "font-mono" : ""} text-white/50 break-all leading-tight`}>
          {value ?? "—"}
        </span>
      )}
    </div>
  );
}

/* ── Export Audio Source debug (PART 2) ───────────────── */
function ExportAudioDebug({
  audio, masterAudioUrl, effectiveAudioUrl,
}: {
  audio: AudioCheckRow | null;
  masterAudioUrl: string | null;
  effectiveAudioUrl: string | null;
}) {
  const { t } = useTranslation();
  function fmt(bytes: number): string {
    if (bytes === 0) return "—";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  const yn = (v: boolean) => v
    ? <span className="text-green-400 font-bold">{t("videoExport.yes")}</span>
    : <span className="text-red-400 font-bold">{t("videoExport.no")}</span>;

  return (
    <div className="rounded-xl border border-white/[0.08] overflow-hidden">
      <div className="px-3 py-2 bg-white/[0.03] border-b border-white/[0.06]">
        <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("videoExport.audioDebugTitle")}</p>
      </div>
      <div className="px-3 py-3 grid grid-cols-2 gap-x-4 gap-y-0.5 text-[9px]">
        <Field label={t("videoExport.aMasterFound")} node={yn(!!masterAudioUrl)} />
        <Field label={t("videoExport.aFinalUsed")} value={effectiveAudioUrl ? t("videoExport.valueSet") : t("videoExport.valueNone")} />
        <div className="col-span-2 mb-0.5">
          <div className="flex items-start gap-2">
            <span className="text-white/50 shrink-0 w-[150px]">{t("videoExport.aUrlValue")}</span>
            {effectiveAudioUrl ? (
              <div className="flex items-start gap-1 min-w-0">
                <span className="font-mono text-white/50 break-all leading-tight">{effectiveAudioUrl}</span>
                <a href={effectiveAudioUrl} target="_blank" rel="noopener noreferrer"
                  className="shrink-0 mt-0.5 text-primary/40 hover:text-primary/80" title={t("videoExport.openAudioUrlTitle")}>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </div>
            ) : <span className="text-red-400 font-bold">{t("videoExport.missingWord")}</span>}
          </div>
        </div>
        <Field label={t("videoExport.aDownloaded")} node={yn(!!audio?.fileWritten)} />
        <Field label={t("videoExport.aFileExists")} node={yn(!!audio?.fileExistsAfterWrite)} />
        <Field label={t("videoExport.aFileSize")} value={audio && audio.fileSize > 0 ? t("videoExport.fileSizeValue", { bytes: audio.fileSize.toLocaleString(), human: fmt(audio.fileSize) }) : "—"} />
        <Field label={t("videoExport.aHttpStatus")} value={audio && audio.responseStatus > 0 ? String(audio.responseStatus) : "—"} mono />
        <Field label={t("videoExport.aDuration")} value={audio && audio.duration > 0 ? `${audio.duration.toFixed(1)}s` : "—"} />
        <Field label={t("videoExport.aFfprobeValid")} node={yn(!!audio?.ffprobeValid)} />
        {audio?.error && (
          <div className="col-span-2 mt-1 pt-1 border-t border-red-500/20">
            <div className="flex items-start gap-2">
              <span className="text-white/50 shrink-0 w-[150px]">{t("videoExport.aError")}</span>
              <span className="text-red-400/80 break-words leading-snug">{audio.error}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Export Readiness summary (PART 6) ────────────────── */
function ExportReadinessPanel({
  clipSourcesFound, clipsDownloaded, clipsValid, totalClips,
  hasAudio, audioSourceFound, audioDownloaded, audioValid, readyForFFmpeg,
}: {
  clipSourcesFound: number;
  clipsDownloaded: number;
  clipsValid: number;
  totalClips: number;
  hasAudio: boolean;
  audioSourceFound: boolean;
  audioDownloaded: boolean;
  audioValid: boolean;
  readyForFFmpeg: boolean;
}) {
  const { t } = useTranslation();
  const rows: [string, string, boolean][] = [
    [t("videoExport.rSources"), `${clipSourcesFound}/${totalClips}`, clipSourcesFound === totalClips && totalClips > 0],
    [t("videoExport.rClipsDownloaded"), `${clipsDownloaded}/${totalClips}`, clipsDownloaded === totalClips && totalClips > 0],
    [t("videoExport.rClipsValid"), `${clipsValid}/${totalClips}`,      clipsValid === totalClips && totalClips > 0],
    [t("videoExport.rAudioSource"), hasAudio ? (audioSourceFound ? t("videoExport.yes") : t("videoExport.no")) : t("videoExport.valueNoAudio"), !hasAudio || audioSourceFound],
    [t("videoExport.rAudioDownloaded"), hasAudio ? (audioDownloaded ? t("videoExport.yes") : t("videoExport.no")) : "—",        !hasAudio || audioDownloaded],
    [t("videoExport.rAudioValid"), hasAudio ? (audioValid ? t("videoExport.yes") : t("videoExport.no")) : "—",             !hasAudio || audioValid],
    [t("videoExport.rReady"), readyForFFmpeg ? t("videoExport.yes") : t("videoExport.no"),                            readyForFFmpeg],
  ];
  return (
    <div className={`rounded-xl border overflow-hidden ${readyForFFmpeg ? "border-green-500/25 bg-green-500/[0.04]" : "border-amber-500/25 bg-amber-500/[0.03]"}`}>
      <div className="px-3 py-2 border-b border-white/[0.06]">
        <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("videoExport.readinessTitle")}</p>
      </div>
      <div className="px-3 py-2.5 space-y-1">
        {rows.map(([label, value, ok]) => (
          <div key={label} className="flex items-center justify-between gap-2 text-[10px] font-mono">
            <span className="text-white/50">{label}:</span>
            <span className={`font-bold ${ok ? "text-green-400" : "text-red-400"}`}>{value}{ok && value !== "—" && value !== t("videoExport.valueNoAudio") ? " ✓" : ""}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function statusLabel(s: SceneData, t: TranslateFn): string {
  if (s.approved && s.generationStatus === "completed") return t("videoExport.statusApproved");
  if (s.generationStatus === "completed") return t("videoExport.statusCompleted");
  if (s.generationStatus === "failed")    return t("videoExport.statusFailed");
  if (s.generationStatus === "pending")   return t("videoExport.statusPending");
  if (s.demoClipUrl)                      return t("videoExport.statusReady");
  return "—";
}

function statusColor(s: SceneData): string {
  if (s.approved && s.generationStatus === "completed") return "text-primary";
  if (s.generationStatus === "completed") return "text-green-400";
  if (s.generationStatus === "failed")    return "text-red-400";
  if (s.generationStatus === "pending")   return "text-amber-400";
  if (s.demoClipUrl)                      return "text-green-400";
  return "text-white/50";
}

function StatusBadge({ status }: { status: ExportStatus }) {
  const { t } = useTranslation();
  if (status === "idle") {
    return (
      <span className="text-[10px] font-bold text-white/50 uppercase tracking-widest border border-white/10 rounded-full px-2 py-0.5">
        {t("videoExport.badgeReadyToExport")}
      </span>
    );
  }
  if (status === "exporting") {
    return (
      <span className="text-[10px] font-bold text-amber-400 uppercase tracking-widest border border-amber-400/30 bg-amber-400/10 rounded-full px-2 py-0.5 flex items-center gap-1">
        <Loader2 className="h-2.5 w-2.5 animate-spin" /> {t("videoExport.exportingTitle")}
      </span>
    );
  }
  if (status === "completed") {
    return (
      <span className="text-[10px] font-bold text-green-400 uppercase tracking-widest border border-green-400/30 bg-green-400/10 rounded-full px-2 py-0.5 flex items-center gap-1">
        <CheckCircle2 className="h-2.5 w-2.5" /> {t("videoExport.badgeExportComplete")}
      </span>
    );
  }
  return (
    <span className="text-[10px] font-bold text-red-400 uppercase tracking-widest border border-red-400/30 bg-red-400/10 rounded-full px-2 py-0.5 flex items-center gap-1">
      <XCircle className="h-2.5 w-2.5" /> {t("videoExport.badgeExportFailed")}
    </span>
  );
}
