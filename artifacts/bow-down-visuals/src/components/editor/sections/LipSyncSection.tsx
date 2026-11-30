import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useState, useRef, useEffect, useCallback, type Dispatch, type SetStateAction } from "react";
import {
  Mic2, Play, Save, CheckCircle2, XCircle, Loader2, AlertTriangle,
  SkipForward, Info, Radio, User, Sliders, RefreshCw, X, Upload, Music,
  KeyRound, FlaskConical, ScanSearch, ShieldCheck, Copy,
  Sparkles,
} from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import { getSceneTiming, computeManualTimings, type SceneTiming } from "@/lib/scene-timing";
import {
  getClipEdit,
  sceneHasClip,
  type EditorSettings,
  type LipSyncStrength,
  type ClipEdit,
} from "@/lib/editor-settings";
import { requestAudioExport } from "@/lib/audio-export";
import {
  formatLipSyncResultMeta,
  lipSyncProviderLabel,
  resolveLipSyncProvenance,
  withLipSyncRefundNote,
  type LipSyncResultMeta,
} from "@/lib/lip-sync-result-meta";
import {
  LIP_SYNC_PRESETS,
  applyLipSyncPreset,
  lipSyncPresetSummary,
  lipSyncSettingsMatchPreset,
} from "@/lib/lip-sync-presets";
import i18n from "@/lib/i18n";
import { useTranslation } from "react-i18next";
import { PollFailureBudget, isTransientPollHttpStatus } from "@/lib/poll-tolerance";
import { EditorCard, Collapsible, Segmented } from "@/components/editor/controls";
import { EmptyScenes } from "@/components/editor/sections/shared";
import { useAuth } from "@/contexts/AuthContext";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import { useConfirmedApi, type FetchImpl } from "@/hooks/use-confirmed-api";
import { lipSyncCostForDurationSec } from "@/lib/credit-costs";
import { useCreditConfirm } from "@/contexts/CreditConfirmContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useModalA11y } from "@/hooks/use-modal-a11y";

/* ── Provider status (fetched from backend — no secrets in frontend) ── */
interface ProviderStatus {
  connected:          boolean;
  providerName:       string | null;
  serverKeyFound:     boolean;
  frontendKeyExposed: boolean;
  mode:               "real" | "mock";
  missingKeyMessage:  string | null;
}

/* ── Types ────────────────────────────────────────────────────────────────── */
interface LipSyncSectionProps {
  scenes:      SceneData[];
  settings:    EditorSettings;
  setSettings: Dispatch<SetStateAction<EditorSettings>>;
  /** Raw project audio URL (from project.input_data.audioUrl). */
  audioUrl?:       string | null;
  /** Effective master-player audio URL (stem-aware). */
  masterAudioUrl?: string | null;
  /** Master player's known song duration in seconds — REQUIRED to keep scene
   *  timing identical to the master timeline (even-distribution fallback). */
  audioDuration?:  number | null;
  /** Project ID — used by Doctor export-test buttons. */
  projectId?:      string | null;
}

interface ProcessState {
  running:    boolean;
  current:    number;
  total:      number;
  cancelled:  boolean;
  lastError:  string | null;
}

/* ── Input check types ── */
interface UrlCheckResult {
  found:       boolean;
  sourceType:  string;
  probe:       { status: number; contentType: string | null } | null;
  error:       string | null;
}

interface InputCheckResult {
  audio:          UrlCheckResult & { url: string | null };
  clip:           UrlCheckResult & { url: string | null };
  provider:       { connected: boolean; providerName: string | null };
  payload?:       {
    sanitizedKeys:  string[];
    removedFields:  string[];
    payloadValid:   boolean;
    sanitizedReady: boolean;
  };
  readyToSubmit:  boolean;
  checkedAt:      string;
}

/* ── Smart Lip Sync Doctor types ─────────────────────────────────────────── */

type DoctorIssue =
  | "perfect"
  | "mouth-too-early"
  | "mouth-too-late"
  | "audio-starts-too-early"
  | "audio-starts-too-late"
  | "offset-missing-in-export"
  | "offset-reversed-in-export"
  | "offset-double-applied"
  | "wrong-audio-section"
  | "wrong-video-source"
  | "export-mismatch"
  | "low-confidence"
  | "no-result";

interface DoctorResult {
  mode:                  "timing" | "export";
  issue:                 DoctorIssue;
  label:                 string;
  fix:                   string;
  confidence:            number;
  recommendedOffset:     number | null;
  previewOffset:         number;
  exportFineTune:        number;
  totalExportOffset:     number;
  offsetAppliedOnce:     boolean;
  offsetMissing:         boolean;
  offsetReversed:        boolean;
  offsetDoubleApplied:   boolean;
  exportMatchesPreview:  boolean;
  /** Correct: offset is applied to the lip sync video (delay/advance video). */
  offsetAppliedToVideo:  boolean;
  /** Should always be false — audio section must not be trimmed to shift sync. */
  offsetAppliedToAudio:  boolean;
  audioSectionUsed:      string;
  /** Audio extraction filter (scene timing unchanged). */
  audioFilter:           string;
  /** Video delay/advance filter (tpad for positive, trim for negative). */
  videoOffsetFilter:     string;
  videoSourceUsed:       string | null;
  lipSyncResultUrl:      string | null;
  analyzedAt:            string;
  lastError:             string | null;
}

/* ── Structured debug for non-JSON / network errors from the apply route ── */
interface LipSyncDebug {
  endpoint:    string;
  status:      string;
  contentType: string;
  isJson:      boolean;
  preview:     string;
  nextStep:    string;
}

class LipSyncNetworkError extends Error {
  debug: LipSyncDebug;
  constructor(message: string, debug: LipSyncDebug) {
    super(message);
    this.name = "LipSyncNetworkError";
    this.debug = debug;
  }
}

interface AccountCheckResult {
  keyPresent:                 boolean;
  activeKeyVar:               string | null;
  activeKeyLast4:             string | null;
  multipleKeysFound:          boolean;
  providerEndpointConfigured: boolean;
  accountStatusAvailable:     boolean;
  billingBlocked:             boolean | null;
  httpStatus:                 number | null;
  lastError:                  string | null;
  message:                    string;
  checkedAt:                  string;
}

/* ── Scene timing helpers ─────────────────────────────────────────────────── */

/** Lip-sync provider limit in seconds (kept in sync with backend PROVIDER_LIMIT_SEC) */
const PROVIDER_LIMIT_SEC = 20;

/** Preset offsets for the Auto AI Lip Sync Timing calibrator (seconds).
 *  Mouth Early → step toward +0.25  /  Mouth Late → step toward −0.25. */
const AUTO_FIX_OFFSETS: number[] =
  [-0.25, -0.20, -0.15, -0.10, -0.05, 0.00, 0.05, 0.10, 0.15, 0.20, 0.25];

/** Format seconds as "M:SS" */
function fmtSec(s: number): string {
  const m = Math.floor(s / 60);
  const ss = Math.round(s % 60);
  return `${m}:${String(ss).padStart(2, "0")}`;
}

/**
 * Scene timing — delegates to the SHARED `computeSceneTimings`/`computeManualTimings`
 * utils (also used by the master player's TimelinePreviewPlayer) so the audio
 * segment extracted for lip sync always matches the scene's actual position on
 * the master timeline. A scene's start is the cumulative offset of all prior
 * scenes' durations, NOT its own raw timestamp text — see scene-timing.ts
 * for why that distinction matters.
 *
 * When the timeline is in "manual" (Freeform) layout, scenes can be dragged to
 * arbitrary positions (gaps/overlaps allowed) via `ClipEdit.manualStartSec` —
 * the sequential `computeSceneTimings` result no longer reflects where a scene
 * actually sits, so we must mirror TimelinePreviewPlayer and use
 * `computeManualTimings` instead, or the extracted/previewed audio segment
 * silently drifts from what the timeline waveform shows.
 */
function parseSceneTiming(
  scene: SceneData,
  allScenes: SceneData[],
  audioDuration: number | null,
  timelineLayout: "auto" | "manual",
  clipEdits: Record<string, { manualStartSec: number | null } | undefined>,
): SceneTiming {
  if (timelineLayout === "manual") {
    const idx = allScenes.findIndex((s) => s.id === scene.id);
    const { timings } = computeManualTimings(allScenes, audioDuration, clipEdits);
    return timings[idx >= 0 ? idx : 0] ?? { startSec: 0, endSec: 5, durationSec: 5, hasExplicitEnd: false };
  }
  return getSceneTiming(scene, allScenes, audioDuration);
}

/* ── Helpers ──────────────────────────────────────────────────────────────── */
function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function Toggle({
  value, onChange, label, sub,
}: {
  value:    boolean;
  onChange: (v: boolean) => void;
  label:    string;
  sub?:     string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
      className="flex items-center justify-between gap-3 w-full py-1.5 group"
    >
      <div className="flex-1 min-w-0 text-left">
        <span className="text-xs font-semibold text-white/80">{label}</span>
        {sub && <p className="text-[10px] text-white/35 mt-0.5 leading-snug">{sub}</p>}
      </div>
      <div className={`relative shrink-0 h-5 w-9 rounded-full transition-colors duration-150 ${
        value ? "bg-primary" : "bg-white/10"
      }`}>
        <div className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform duration-150 ${
          value ? "translate-x-4" : "translate-x-0.5"
        }`} />
      </div>
    </button>
  );
}

function StatusRow({
  label, value, ok,
}: {
  label:  string;
  value:  string;
  ok?:    boolean | null;
}) {
  const color =
    ok === true  ? "text-green-400" :
    ok === false ? "text-red-400/80" :
    "text-white/35";
  return (
    <div className="flex items-center justify-between gap-2 text-[11px]">
      <span className="font-mono text-white/40">{label}</span>
      <span className={`font-bold ${color}`}>{value}</span>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════ */
export function LipSyncSection({
  scenes,
  settings,
  setSettings,
  audioUrl,
  masterAudioUrl,
  audioDuration = null,
  projectId,
}: LipSyncSectionProps) {

  const ls = settings.lipSync;
  const ms = settings.musicStudio;
  const { getAccessToken } = useAuth();
  const { t } = useTranslation();
  /* The character in front of the camera — lip-sync jobs record who
     they were made as (0142, G8). */
  const { activeArtist } = useActiveArtist();
  const { confirmedFetch } = useConfirmedApi();
  const { confirmSpend } = useCreditConfirm();
  const isLight = useIsLightTheme();

  /* ── Provider status (fetched from backend on mount) ── */
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [providerLoading, setProviderLoading] = useState(false);

  const fetchProviderStatus = useCallback(async () => {
    setProviderLoading(true);
    try {
      const res = await fetch("/api/lip-sync/status");
      if (res.ok) {
        const data = await res.json() as ProviderStatus;
        setProviderStatus(data);
      }
    } catch {
      /* network error — leave null */
    } finally {
      setProviderLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchProviderStatus();
  }, [fetchProviderStatus]);

  const providerConnected = providerStatus?.connected ?? false;
  const providerName      = providerStatus?.providerName ?? null;

  /* ── Process-all state ── */
  const [processState, setProcessState] = useState<ProcessState | null>(null);
  const cancelRef = useRef(false);

  /* ── Local apply state ── */
  const [applyError, setApplyError]     = useState<string | null>(null);
  const [applyDebug, setApplyDebug]     = useState<LipSyncDebug | null>(null);
  const [confirmOpen, setConfirmOpen]   = useState<"single" | "all" | null>(null);

  /* ── Vocal stem upload state ── */
  const [stemUploading, setStemUploading] = useState(false);
  const [stemUploadError, setStemUploadError] = useState<string | null>(null);
  const stemInputRef = useRef<HTMLInputElement>(null);

  /* ── Music Mixer acapella export state ── */
  const [acapellaExporting, setAcapellaExporting] = useState(false);
  const [acapellaError, setAcapellaError] = useState<string | null>(null);

  /* ── Setup / demo mode state ── */
  const [demoMode, setDemoMode]                   = useState(false);
  const [showKeyInstructions, setShowKeyInstructions] = useState(false);
  const [demoRunSet, setDemoRunSet]               = useState<Set<string>>(new Set());

  /* ── Input check state ── */
  const [inputCheck, setInputCheck]         = useState<InputCheckResult | null>(null);
  const [inputCheckLoading, setInputCheckLoading] = useState(false);

  /* ── Account check state ── */
  const [accountCheck, setAccountCheck]         = useState<AccountCheckResult | null>(null);
  const [accountCheckLoading, setAccountCheckLoading] = useState(false);

  /* ── Health check state ── */
  const [healthCheck, setHealthCheck]           = useState<{ reachable: boolean; status: number; contentType: string; isJson: boolean } | null>(null);
  const [healthLoading, setHealthLoading]       = useState(false);

  /* ── Check existing the provider job state ── */
  const [checkJobLoading, setCheckJobLoading]   = useState(false);
  const [checkJobResult, setCheckJobResult]     = useState<{
    jobId:         string;
    rawStatus:     string;
    outputUrl:     string | null;
    providerError: string | null;
    /** Route the check actually queried for this job (server-reported);
     *  null when the answer carried none — never guessed client-side. */
    provider:      string | null;
    checkedAt:     string;
  } | null>(null);

  /* ── Route test state ── */
  const [routeTest, setRouteTest] = useState<{
    reachable:                  boolean;
    returnsJson:                boolean;
    status:                     number;
    contentType:                string;
    providerKeyPresent:         boolean;
    providerEndpointConfigured: boolean;
    checkedAt:                  string;
  } | null>(null);
  const [routeTestLoading, setRouteTestLoading] = useState(false);

  /* ── Clip duration detection + audio-segment preview ── */
  const [clipVideoDuration, setClipVideoDuration] = useState<number | null>(null);
  const [clipDurationReloadKey, setClipDurationReloadKey] = useState(0);
  const [isPreviewingAudio, setIsPreviewingAudio] = useState(false);
  const [showTimingValidation, setShowTimingValidation] = useState(false);
  const [previewModalUrl, setPreviewModalUrl]   = useState<string | null>(null);
  /* The preview modal carries the house dialog contract (useModalA11y):
     focus moves in on open, Tab cycles inside, Escape closes, and focus
     returns to the control that opened it. */
  const previewDialogRef = useModalA11y<HTMLDivElement>(previewModalUrl !== null, () => setPreviewModalUrl(null));

  /* ── Smart Lip Sync Doctor state ── */
  const [doctorResult,    setDoctorResult]    = useState<DoctorResult | null>(null);
  const [doctorAnalyzing, setDoctorAnalyzing] = useState(false);
  const [autoFixApplied,  setAutoFixApplied]  = useState(false);

  /* ── Fully automated lip sync: auto-analyze + auto-fix after generation.
     The Doctor runs automatically when a job completes; high-confidence
     fixes are applied silently. Manual controls remain for fine-tuning. ── */
  const autoProcessedJobRef = useRef<string | null>(null);
  const [autoSyncStatus, setAutoSyncStatus] = useState<"idle" | "checking" | "synced" | "auto-fixed" | "needs-manual">("idle");

  /* ── Scene Only Test state ── */
  const [sceneTestRunning, setSceneTestRunning] = useState(false);
  const [sceneTestStep,    setSceneTestStep]    = useState<string | null>(null);
  const [sceneTestResult,  setSceneTestResult]  = useState<{
    resultUrl: string;
    fileSize:  number;
  } | null>(null);
  const [sceneTestError,   setSceneTestError]   = useState<string | null>(null);
  const [sceneTestDebug,   setSceneTestDebug]   = useState<{
    routeCalled:    boolean;
    ffmpegStarted:  boolean;
    ffmpegFinished: boolean;
    outputExists:   boolean;
    outputBytes:    number;
    resultUrl:      string | null;
    lastError:      string | null;
  } | null>(null);

  /* ── Auto AI Lip Sync workflow state ── */
  const [autoAiMessage, setAutoAiMessage] = useState<string | null>(null);
  const [autoAiOk,      setAutoAiOk]      = useState<boolean | null>(null);
  /* ── Auto AI Lip Sync Timing calibration ── */
  const [autoFixActive, setAutoFixActive] = useState(false);
  /** Index into AUTO_FIX_OFFSETS (used by "Auto Fix" guided mode). Default 5 = 0.00s. */
  const [autoFixIdx,    setAutoFixIdx]    = useState(5);
  const [timingLocked,  setTimingLocked]  = useState(false);
  /** Last button-click log shown in the debug status table. */
  const [fixLog, setFixLog] = useState<{
    label: string;
    prevOffset: number;
    newOffset: number;
    saved: boolean;
    masterUpdated: boolean;
  } | null>(null);
  const fineTuneRef = useRef<HTMLDivElement | null>(null);

  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ── Derived: audio source ── */
  const vocalExportUrl = ms.exports.find(r => r.kind === "acapella")?.url ?? null;
  const vocalStemUrl   =
    ls.uploadedVocalStemUrl ??
    vocalExportUrl ??
    ms.stems.find(s =>
      s.name?.toLowerCase().includes("vocal") ||
      s.name?.toLowerCase().includes("acapella") ||
      s.name?.toLowerCase().includes("voice")
    )?.url ?? null;
  const projectAudioFound = !!(audioUrl || masterAudioUrl);
  const vocalStemFound    = !!vocalStemUrl;
  const effectiveAudioUrl =
    ls.audioSource === "vocals" && vocalStemFound
      ? vocalStemUrl
      : (masterAudioUrl ?? audioUrl ?? null);
  const audioReady     = !!effectiveAudioUrl;
  const usingFullMix   = !vocalStemFound || ls.audioSource === "full";

  /* ── Derived: selected scene — deduplicated by scene ID ── */
  const clipsWithFaces = Array.from(
    new Map(
      scenes.filter(s => sceneHasClip(s)).map(s => [s.id, s] as const)
    ).values()
  );
  const selectedScene   = scenes.find(s => s.id === ls.selectedSceneId) ?? clipsWithFaces[0] ?? null;
  const selectedClipEdit: ClipEdit | null = selectedScene
    ? getClipEdit(settings, selectedScene.id)
    : null;
  const audioOffset    = selectedClipEdit?.lipSyncAudioOffset ?? 0;
  /* Global "timeline time 0 → track time" offset — mirrors TimelinePreviewPlayer's
     toTrackTime, which shifts every scene's position by the video's audio start
     offset before reading from the underlying track. Without this, the segment
     extracted here drifts from what actually plays during that scene on the
     master timeline whenever the user has set a nonzero audio start offset. */
  const globalAudioOffsetSec = ms.videoAudio?.startSec ?? 0;

  /* ── Song crop: clamp a "timeline time" into [cropStart, cropEnd], mirroring
     TimelinePreviewPlayer's clampToCrop. Crop bounds live in the same timeline-time
     coordinate space as scene timings (see FinalVideoExport's export-range
     intersection), so this must run BEFORE the audioOffset conversion below. */
  const cropEnabled = !!ms.songCrop?.enabled;
  const cropStart   = cropEnabled ? ms.songCrop!.startSec : 0;
  const cropEnd     = cropEnabled
    ? (ms.songCrop!.endSec > ms.songCrop!.startSec ? ms.songCrop!.endSec : (audioDuration ?? Infinity))
    : (audioDuration ?? Infinity);
  function clampToSongCrop(timelineSec: number): number {
    if (!cropEnabled) return Math.max(0, timelineSec);
    return Math.max(cropStart, Math.min(timelineSec, cropEnd));
  }

  const rawTiming      = selectedScene
    ? parseSceneTiming(selectedScene, scenes, audioDuration, settings.timelineLayout, settings.clips)
    : null;

  /* Target duration priority:
     1. Actual loaded video metadata duration (most accurate)
     2. Fallback: scene timestamp duration (last resort)                        */
  const targetDuration = clipVideoDuration ?? rawTiming?.durationSec ?? 0;
  const durationSource = clipVideoDuration != null ? "real video metadata" : "fallback (scene duration)";

  /* Offset shifts only the START of the extraction window.
     END = start + real clip duration (duration stays fixed regardless of offset).
     `globalAudioOffsetSec` converts the scene's timeline-relative start into the
     underlying track's absolute time, and `audioOffset` is the per-scene fine
     adjust on top of that. */
  const selectedTiming = rawTiming
    ? (() => {
        const clampedStart = clampToSongCrop(rawTiming.startSec);
        return {
          ...rawTiming,
          startSec:    clampedStart + globalAudioOffsetSec + audioOffset,
          endSec:      clampedStart + globalAudioOffsetSec + audioOffset + targetDuration,
          durationSec: targetDuration,
        };
      })()
    : null;

  /* Timing validation */
  const audioSegmentDuration = selectedTiming?.durationSec ?? 0;
  const timingDiff  = clipVideoDuration != null ? Math.abs(audioSegmentDuration - clipVideoDuration) : null;
  const timingOk    = timingDiff != null ? timingDiff < 0.25 : null;
  /** True only when we are NOT in demo mode and the timing mismatch is confirmed */
  const timingBlock = !demoMode && timingOk === false;
  const selectedSceneTitle = selectedScene
    ? (selectedScene.section || selectedScene.lyricLine || `Scene ${selectedScene.sceneNumber}`)
    : "—";

  /* ── Derived: whether the selected scene has a video clip attached ── */
  const clipAttached    = !!selectedScene?.demoClipUrl;
  /* Stack-100 #3 Lane D (N-04): there is NO face detection in this panel —
     the old code presented clip presence as "face found / confidence: high
     (mock)" and gated Apply behind it. The real requirement is simply that
     the scene has a video clip; the UI now says exactly that, and the face
     check row honestly reports itself unavailable. */
  const faceCheckNote  = t("lipSyncSection.not_available");
  const clipSourceReady = !!selectedScene?.demoClipUrl;

  /* ── Helpers ── */
  function updateLipSync(patch: Partial<typeof ls>) {
    setSettings((prev) => ({ ...prev, lipSync: { ...prev.lipSync, ...patch } }));
  }

  /**
   * Uses the functional setState form so concurrent/sequential calls made
   * from a single long-running async flow (e.g. lip-sync job submission +
   * polling) always merge onto the LATEST settings snapshot instead of a
   * stale one captured when the async function started. Reading from the
   * `settings` closure here previously caused later updates (e.g. attaching
   * lipSyncJobId once the provider accepted the job) to silently clobber earlier
   * ones (e.g. lipSyncStatus: "processing"), leaving jobs stuck showing
   * "Processing" forever with no job id ever recorded.
   */
  function updateClipEdit(sceneId: string, patch: Partial<ClipEdit>) {
    setSettings((prev) => {
      const existing = getClipEdit(prev, sceneId);
      return {
        ...prev,
        clips: {
          ...prev.clips,
          [sceneId]: { ...existing, ...patch },
        },
      };
    });
  }

  /* ── Detect clip video duration when selected clip changes or reload is forced ── */
  useEffect(() => {
    const url = selectedScene?.demoClipUrl;
    if (!url) { setClipVideoDuration(null); return; }
    const vid = document.createElement("video");
    vid.preload = "metadata";
    vid.crossOrigin = "anonymous";
    vid.addEventListener("loadedmetadata", () => {
      setClipVideoDuration(isFinite(vid.duration) ? vid.duration : null);
    });
    vid.addEventListener("error", () => setClipVideoDuration(null));
    vid.src = url;
    return () => { vid.src = ""; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedScene?.demoClipUrl, clipDurationReloadKey]);

  /* ── Preview the exact audio segment that will be sent to the provider ── */
  function previewAudioSegment() {
    if (!effectiveAudioUrl || !selectedTiming) return;
    if (isPreviewingAudio) {
      previewAudioRef.current?.pause();
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
      setIsPreviewingAudio(false);
      return;
    }
    const audio = new Audio(effectiveAudioUrl);
    audio.crossOrigin = "anonymous";
    audio.currentTime = Math.max(0, selectedTiming.startSec);
    previewAudioRef.current = audio;
    setIsPreviewingAudio(true);
    void audio.play().catch(() => setIsPreviewingAudio(false));
    const ms = Math.max(200, selectedTiming.durationSec * 1000);
    previewTimerRef.current = setTimeout(() => {
      audio.pause();
      setIsPreviewingAudio(false);
    }, ms);
    audio.addEventListener("ended", () => setIsPreviewingAudio(false));
  }

  /* ── Adjust audio offset for the selected scene ──
     The preview offset (lipSyncAudioOffset) is what the user dials in while
     watching the preview. The export offset (lipSyncOffsetSeconds) must match
     it, otherwise the export comes out wrong even though the preview looked
     right. Keep them in sync automatically. */
  function setAudioOffset(offset: number) {
    if (!selectedScene) return;
    const rounded = Math.round(offset * 10) / 10;
    updateClipEdit(selectedScene.id, {
      lipSyncAudioOffset: rounded,
      lipSyncOffsetSeconds: rounded,
    });
  }

  /* ── Force re-detect clip video duration (in case first load failed / stale) ── */
  function rebuildFromRealClipDuration() {
    setClipVideoDuration(null);
    setClipDurationReloadKey(k => k + 1);
  }

  /* ── Upload vocal stem ── */
  async function uploadVocalStem(file: File) {
    if (file.size > 100 * 1024 * 1024) {
      setStemUploadError(t("lipSyncSection.errStemTooBig"));
      return;
    }
    setStemUploading(true);
    setStemUploadError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/lip-sync/upload-vocal-stem", {
        method: "POST",
        headers: {
          "Content-Type": file.type || "audio/mpeg",
          Authorization: `Bearer ${token ?? ""}`,
        },
        body: file,
      });
      const data = await res.json() as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(apiErrorMessage(data, t("lipSyncSection.errUploadFailedPeriod")));
      }
      updateLipSync({ uploadedVocalStemUrl: data.url, audioSource: "vocals" });
    } catch (err) {
      setStemUploadError(plainErrorText(err, t("lipSyncSection.errUploadFailed")));
    } finally {
      setStemUploading(false);
    }
  }

  /* ── Export acapella from Music Mixer ── */
  async function exportAcapellaStem() {
    const acapellaStems = ms.stems.filter(s =>
      s.name?.toLowerCase().includes("vocal") ||
      s.name?.toLowerCase().includes("acapella") ||
      s.name?.toLowerCase().includes("voice") ||
      s.name?.toLowerCase().includes("lead") ||
      s.name?.toLowerCase().includes("ad-lib") ||
      s.name?.toLowerCase().includes("background")
    );
    if (acapellaStems.length === 0) {
      setAcapellaError(t("lipSyncSection.errNoVocalStems"));
      return;
    }
    setAcapellaExporting(true);
    setAcapellaError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("lipSyncSection.errSignInExport"));
      /* /api/music/export is async: it answers 202 { jobId, status: "queued" }
         and the file URL only exists in the polled job result, so the old
         direct read of data.url always failed. requestAudioExport owns that
         POST + poll contract; passing confirmedFetch keeps the credit-confirm
         gate in front of the spend, exactly like the other export consumers. */
      const resp = await requestAudioExport(token, {
        exportType: "acapella-mp3",
        masterVolume: 100,
        stems: ms.stems.map((s) => ({
          id: s.id,
          name: s.name,
          type: s.type,
          url: s.url,
          volume: s.volume,
          muted: s.muted,
          solo: s.solo,
          pan: s.pan,
          trimStart: s.trimStart,
          trimEnd: s.trimEnd,
          effects: s.effects,
          ...(s.fxChain.length > 0 ? { fxChain: s.fxChain } : {}),
          ...(s.durationSec != null ? { durationSec: s.durationSec } : {}),
        })),
      }, confirmedFetch);
      if (!resp) return; // user cancelled the credit confirmation
      updateLipSync({ uploadedVocalStemUrl: resp.url, audioSource: "vocals" });
    } catch (err) {
      setAcapellaError(plainErrorText(err, t("lipSyncSection.errExportFailed")));
    } finally {
      setAcapellaExporting(false);
    }
  }

  /* ── Check existing the provider job (no new submission) ── */
  async function checkExistingJob() {
    if (!selectedScene || !selectedClipEdit?.lipSyncJobId) return;
    const jobId = selectedClipEdit.lipSyncJobId;
    setCheckJobLoading(true);
    setApplyError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/lip-sync/check-provider-job/${jobId}`, {
        headers: { Authorization: `Bearer ${token ?? ""}` },
        signal:  AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        throw new Error(apiErrorMessage(body, t("lipSyncSection.errCheckJob")));
      }
      const data = await res.json() as { status: string; outputUrl?: string; error?: string; provider?: string | null };
      const normalStatus = data.status.toLowerCase();

      const result = {
        jobId,
        rawStatus:     data.status,
        outputUrl:     data.outputUrl ?? null,
        providerError: data.error ?? null,
        provider:      data.provider ?? null,
        checkedAt:     new Date().toISOString(),
      };
      setCheckJobResult(result);
      setApplyError(null); // clear any stale error — result panel is the authoritative signal

      if (normalStatus === "failed") {
        updateClipEdit(selectedScene.id, {
          lipSyncStatus: "failed",
          lipSyncError:  plainErrorText(data.error, t("lipSyncSection.errJobFailed")),
        });
        /* Do NOT setApplyError — shown in checkJobResult panel */
      }
      /* "completed": do NOT auto-save — user chooses via buttons in the panel.
         "processing" / "pending": leave status as-is, never mark failed. */
    } catch (err) {
      setApplyError(plainErrorText(err, t("lipSyncSection.errCheckJob")));
    } finally {
      setCheckJobLoading(false);
    }
  }

  /* ── Save completed result to scene metadata only ──
     Provenance: the route the job check reported (checkedProvider, when
     the caller has one) wins; otherwise the clip's previously recorded
     stamp is preserved; when neither knows, the stamp is null — this
     recovery path never fabricates a route name. */
  function saveResultToScene(jobId: string, outputUrl: string, checkedProvider?: string | null) {
    if (!selectedScene) return;
    updateClipEdit(selectedScene.id, {
      lipSyncUrl:       outputUrl,
      lipSyncStatus:    "done",
      lipSyncProvider:  resolveLipSyncProvenance(checkedProvider, selectedClipEdit?.lipSyncProvider),
      lipSyncJobId:     jobId,
      lipSyncCreatedAt: new Date().toISOString(),
      lipSyncError:     null,
      useLipSync:       true,
    });
    setApplyError(null);
  }

  /* ── Apply completed result to master player (save + activate useLipSync) ──
     Same provenance rule as saveResultToScene. */
  function useResultInPlayer(jobId: string, outputUrl: string, checkedProvider?: string | null) {
    if (!selectedScene) return;
    updateClipEdit(selectedScene.id, {
      lipSyncUrl:       outputUrl,
      lipSyncStatus:    "done",
      lipSyncProvider:  resolveLipSyncProvenance(checkedProvider, selectedClipEdit?.lipSyncProvider),
      lipSyncJobId:     jobId,
      lipSyncCreatedAt: new Date().toISOString(),
      lipSyncError:     null,
      replaceUrl:       outputUrl,
      useLipSync:       true,
    });
    setApplyError(null);
  }

  /* ── Attach already-stored lip sync result to master player ── */
  function attachStoredResult() {
    if (!selectedScene || !selectedClipEdit?.lipSyncUrl) return;
    updateClipEdit(selectedScene.id, {
      useLipSync:    true,
      lipSyncStatus: "done",
      lipSyncError:  null,
    });
    setApplyError(null);
  }

  /* ── Detach lip sync (keep stored, stop using in player) ── */
  function detachFromPlayer() {
    if (!selectedScene) return;
    updateClipEdit(selectedScene.id, { useLipSync: false });
  }

  /* ── Stop tracking job locally (no API call) ── */
  function stopTrackingJob(sceneId: string) {
    updateClipEdit(sceneId, {
      lipSyncJobId:       null,
      lipSyncSubmittedAt: null,
      lipSyncStatus:      null,
      lipSyncError:       null,
    });
    setApplyError(null);
  }

  /* ── Apply to selected ── */
  async function applyToSelected() {
    if (!selectedScene) return;
    if (!clipAttached)  { setApplyError(t("lipSyncSection.errNoClip")); return; }

    /* Guard: don't resubmit if a the provider job is already in flight */
    const existingJobId = getClipEdit(settings, selectedScene.id).lipSyncJobId;
    const existingStatus = getClipEdit(settings, selectedScene.id).lipSyncStatus;
    if (existingJobId && existingStatus === "processing") {
      setApplyError(t("lipSyncSection.errAlreadyProcessing"));
      return;
    }

    /* Demo mode — simulate processing, no real API call */
    if (demoMode) {
      setApplyError(null);
      setConfirmOpen(null);
      updateClipEdit(selectedScene.id, { lipSyncStatus: "processing", lipSyncError: null });
      await new Promise<void>(r => setTimeout(r, 1500));
      updateClipEdit(selectedScene.id, { lipSyncStatus: null, lipSyncError: null });
      setDemoRunSet(prev => new Set([...prev, selectedScene.id]));
      return;
    }

    if (!providerConnected) {
      setApplyError(t("lipSyncSection.errNotConnectedDemo"));
      return;
    }
    if (!audioReady) { setApplyError(t("lipSyncSection.errNoAudioSource")); return; }

    /* ── Pre-flight: check both URLs are reachable before burning credits ── */
    const check = await checkInputs(effectiveAudioUrl!, selectedScene.demoClipUrl!);
    if (check) {
      if (!check.audio.found) {
        setApplyError(t("lipSyncSection.errAudioUnreachable"));
        return;
      }
      if (!check.clip.found) {
        setApplyError(t("lipSyncSection.errClipUnreachable"));
        return;
      }
    }

    setApplyError(null);
    setApplyDebug(null);
    setConfirmOpen(null);
    const sceneId = selectedScene.id;
    /* Flag any existing result as timing-mismatch — kept until corrected job succeeds */
    if (getClipEdit(settings, sceneId).lipSyncUrl) {
      updateClipEdit(sceneId, { lipSyncTimingMismatch: true });
    }
    updateClipEdit(sceneId, {
      lipSyncStatus:      "processing",
      lipSyncError:       null,
      lipSyncSubmittedAt: new Date().toISOString(),
    });

    try {
      /* Use offset-adjusted, crop-clamped timing so the provider receives the correct audio window */
      const timing = selectedTiming ?? (() => {
        const raw = parseSceneTiming(selectedScene, scenes, audioDuration, settings.timelineLayout, settings.clips);
        const clampedStart = clampToSongCrop(raw.startSec);
        const dur = clipVideoDuration ?? raw.durationSec;
        return {
          ...raw,
          startSec: clampedStart + globalAudioOffsetSec + audioOffset,
          endSec:   clampedStart + globalAudioOffsetSec + audioOffset + dur,
        };
      })();
      const result = await callLipSyncBackend({
        clipUrl:            selectedScene.demoClipUrl!,
        audioUrl:           effectiveAudioUrl!,
        sceneStartSec:      timing.startSec,
        sceneEndSec:        timing.endSec,
        audioSourceType:    ls.audioSource === "vocals" ? "vocals_only" : "full_mix",
        strength:           ls.strength,
        preserveFaceIdentity: ls.preserveFaceIdentity,
        preserveArtistLook:   ls.preserveArtistLook,
        projectId:          projectId ?? null,
        sceneId,
        artistVaultId:      activeArtist?.id ?? null,
        getAccessToken,
        onProviderJobAccepted: (providerJobId, provider) => {
          /* Save provider job ID immediately — persists even if local polling times out.
             The stamp is the route recorded on the job itself (or null when
             unrecorded) — never a hardcoded route name. */
          updateClipEdit(sceneId, { lipSyncJobId: providerJobId, lipSyncProvider: provider });
        },
        fetchImpl: confirmedFetch,
      });
      if (!result) {
        // user cancelled the credit confirmation — reset the optimistic status
        updateClipEdit(sceneId, { lipSyncStatus: null, lipSyncError: null });
        return;
      }

      updateClipEdit(sceneId, {
        lipSyncUrl:             result.url,
        lipSyncStatus:          "done",
        lipSyncProvider:        result.provider,
        lipSyncResultMeta:      result.resultMeta ?? null,
        lipSyncCreatedAt:       new Date().toISOString(),
        lipSyncError:           null,
        lipSyncJobId:           null,
        replaceUrl:             result.url,
        useLipSync:             true,
        lipSyncTimingMismatch:  false,
      });
    } catch (err) {
      const msg = plainErrorText(err, t("lipSyncSection.errDidntLand"));
      if (err instanceof StillProcessingError) {
        /* Keep status as processing — the provider may still be running */
        updateClipEdit(sceneId, { lipSyncError: msg });
        setApplyError(msg);
      } else {
        updateClipEdit(sceneId, { lipSyncStatus: "failed", lipSyncError: msg });
        setApplyError(msg);
        setApplyDebug(err instanceof LipSyncNetworkError ? err.debug : null);
      }
    }
  }

  /* ── Apply to all ── */
  async function applyToAll() {
    const eligible = clipsWithFaces.filter(s => !!s.demoClipUrl);
    if (eligible.length === 0) { setApplyError(t("lipSyncSection.errNoClipsWithFaces")); return; }

    /* Demo mode — simulate each clip, no real API calls */
    if (demoMode) {
      setApplyError(null);
      setConfirmOpen(null);
      cancelRef.current = false;
      setProcessState({ running: true, current: 0, total: eligible.length, cancelled: false, lastError: null });

      for (let i = 0; i < eligible.length; i++) {
        if (cancelRef.current) {
          setProcessState(p => p ? { ...p, running: false, cancelled: true } : null);
          return;
        }
        const scene = eligible[i]!;
        setProcessState(p => p ? { ...p, current: i + 1 } : null);
        updateClipEdit(scene.id, { lipSyncStatus: "processing", lipSyncError: null });
        await new Promise<void>(r => setTimeout(r, 900));
        updateClipEdit(scene.id, { lipSyncStatus: null, lipSyncError: null });
        setDemoRunSet(prev => new Set([...prev, scene.id]));
      }

      setProcessState(p => p ? { ...p, running: false } : null);
      return;
    }

    if (!providerConnected) {
      setApplyError(t("lipSyncSection.errNotConnectedDemo"));
      return;
    }
    if (!audioReady) { setApplyError(t("lipSyncSection.errNoAudioSource")); return; }

    setApplyError(null);
    setApplyDebug(null);
    setConfirmOpen(null);
    // One confirmation for the whole batch, priced exactly as the
    // server will charge it: the duration tier per scene (stack1400 —
    // ≤50s → 300 VB, 50–60s → 600 VB) over each scene's real window,
    // computed with the same timing + crop clamp the submit loop uses.
    const batchCost = eligible.reduce((sum, scene) => {
      const raw = parseSceneTiming(scene, scenes, audioDuration, settings.timelineLayout, settings.clips);
      const dur = clampToSongCrop(raw.endSec) - clampToSongCrop(raw.startSec);
      return sum + lipSyncCostForDurationSec(dur);
    }, 0);
    const okToSpend = await confirmSpend({
      cost: batchCost,
      feature: `Lip Sync ${eligible.length} Clip${eligible.length !== 1 ? "s" : ""}`,
      details: t("lipSyncSection.submits_a_lip_sync_job_for_every_eligible"),
    });
    if (!okToSpend) return;
    const skipConfirmFetch: FetchImpl = (url, init) =>
      confirmedFetch(url, { ...init, skipConfirm: true });
    cancelRef.current = false;
    setProcessState({ running: true, current: 0, total: eligible.length, cancelled: false, lastError: null });

    for (let i = 0; i < eligible.length; i++) {
      if (cancelRef.current) {
        setProcessState(p => p ? { ...p, running: false, cancelled: true } : null);
        return;
      }
      const scene = eligible[i]!;
      setProcessState(p => p ? { ...p, current: i + 1 } : null);
      updateClipEdit(scene.id, {
        lipSyncStatus:      "processing",
        lipSyncError:       null,
        lipSyncSubmittedAt: new Date().toISOString(),
      });

      try {
        const sid = scene.id;
        const rawSceneTiming = parseSceneTiming(scene, scenes, audioDuration, settings.timelineLayout, settings.clips);
        const perSceneOffset = getClipEdit(settings, sid).lipSyncAudioOffset ?? 0;
        const clampedStart = clampToSongCrop(rawSceneTiming.startSec);
        const clampedEnd   = clampToSongCrop(rawSceneTiming.endSec);
        const sceneTiming = {
          ...rawSceneTiming,
          startSec: clampedStart + globalAudioOffsetSec + perSceneOffset,
          endSec:   clampedEnd   + globalAudioOffsetSec + perSceneOffset,
        };
        const result = await callLipSyncBackend({
          clipUrl:            scene.demoClipUrl!,
          audioUrl:           effectiveAudioUrl!,
          sceneStartSec:      sceneTiming.startSec,
          sceneEndSec:        sceneTiming.endSec,
          audioSourceType:    ls.audioSource === "vocals" ? "vocals_only" : "full_mix",
          strength:           ls.strength,
          preserveFaceIdentity: ls.preserveFaceIdentity,
          preserveArtistLook:   ls.preserveArtistLook,
          projectId:          projectId ?? null,
          sceneId:            sid,
          artistVaultId:      activeArtist?.id ?? null,
          getAccessToken,
          onProviderJobAccepted: (providerJobId, provider) => {
            /* Same truthful stamp as the single-clip path: the job's own
               recorded route, or null when unrecorded. */
            updateClipEdit(sid, { lipSyncJobId: providerJobId, lipSyncProvider: provider });
          },
          fetchImpl: skipConfirmFetch,
        });
        if (!result) { setApplyError(t("lipSyncSection.errCancelled")); return; } // cannot happen (pre-confirmed), defensive
        updateClipEdit(scene.id, {
          lipSyncUrl:         result.url,
          lipSyncStatus:      "done",
          lipSyncProvider:    result.provider,
          lipSyncResultMeta:  result.resultMeta ?? null,
          lipSyncCreatedAt:   new Date().toISOString(),
          lipSyncError:       null,
          lipSyncJobId:       null,
          replaceUrl:         result.url,
        });
      } catch (err) {
        const msg = plainErrorText(err, t("lipSyncSection.errDidntLand"));
        if (err instanceof StillProcessingError) {
          updateClipEdit(scene.id, { lipSyncError: msg });
          setProcessState(p => p ? { ...p, lastError: t("lipSyncSection.sceneStillProcessing", { number: scene.sceneNumber }) } : null);
        } else {
          updateClipEdit(scene.id, { lipSyncStatus: "failed", lipSyncError: msg });
          setProcessState(p => p ? { ...p, lastError: t("lipSyncSection.sceneErrorLine", { number: scene.sceneNumber, message: msg }) } : null);
          if (err instanceof LipSyncNetworkError) setApplyDebug(err.debug);
        }
      }
    }

    setProcessState(p => p ? { ...p, running: false } : null);
  }

  function cancelAll() { cancelRef.current = true; }

  /* ── Auto AI Lip Sync — orchestrates all steps automatically ── */
  function runAutoAi() {
    setAutoAiMessage(null);
    setAutoAiOk(null);

    if (!selectedScene) {
      setAutoAiMessage(t("lipSyncSection.msgNoScene"));
      setAutoAiOk(false);
      return;
    }

    const ce = getClipEdit(settings, selectedScene.id);

    /* Guard: completed result already exists — do not resubmit */
    if (ce.lipSyncStatus === "done" && ce.lipSyncUrl) {
      setAutoAiMessage(t("lipSyncSection.msgCompletedFound"));
      setAutoAiOk(true);
      return;
    }

    /* Guard: processing job exists — check instead of resubmit */
    if (ce.lipSyncJobId && ce.lipSyncStatus === "processing") {
      setAutoAiMessage(t("lipSyncSection.msgProcessingCheck"));
      setAutoAiOk(null);
      void checkExistingJob();
      return;
    }

    /* Check provider */
    if (!providerConnected) {
      setAutoAiMessage(t("lipSyncSection.msgNotConnected"));
      setAutoAiOk(false);
      return;
    }

    /* Check audio source */
    if (!audioReady) {
      setAutoAiMessage(t("lipSyncSection.msgNoAudio"));
      setAutoAiOk(false);
      return;
    }

    /* Check clip */
    if (!selectedScene.demoClipUrl) {
      setAutoAiMessage(t("lipSyncSection.msgNoClip"));
      setAutoAiOk(false);
      return;
    }

    /* Auto-fix timing if mismatch detected */
    if (timingBlock) {
      rebuildFromRealClipDuration();
      setAutoAiMessage(t("lipSyncSection.msgTimingRebuilt"));
      setAutoAiOk(false);
      return;
    }

    /* All checks passed — open the confirmation dialog */
    setAutoAiMessage(t("lipSyncSection.msgAllChecksPassed"));
    setAutoAiOk(true);
    setApplyError(null);
    setConfirmOpen("single");
  }

  /* ── Check lip sync inputs ── */
  async function checkInputs(overrideAudioUrl?: string, overrideClipUrl?: string): Promise<InputCheckResult | null> {
    const audioToCheck = overrideAudioUrl ?? effectiveAudioUrl;
    const clipToCheck  = overrideClipUrl  ?? selectedScene?.demoClipUrl;
    if (!audioToCheck && !clipToCheck) return null;
    setInputCheckLoading(true);
    try {
      const params = new URLSearchParams();
      if (audioToCheck) params.set("audioUrl", audioToCheck);
      if (clipToCheck)  params.set("clipUrl",  clipToCheck);
      const res = await fetch(`/api/lip-sync/check-inputs?${params.toString()}`);
      if (!res.ok) return null;
      const data = await res.json() as Omit<InputCheckResult, "checkedAt">;
      const result: InputCheckResult = { ...data, checkedAt: new Date().toLocaleTimeString() };
      setInputCheck(result);
      return result;
    } catch {
      return null;
    } finally {
      setInputCheckLoading(false);
    }
  }

  /* ── Lip Sync account check ── */
  async function fetchAccountCheck() {
    setAccountCheckLoading(true);
    try {
      const res = await fetch("/api/lip-sync/account-check");
      const ct  = res.headers.get("content-type") ?? "";
      if (!ct.includes("application/json")) {
        setAccountCheck({
          keyPresent: false, activeKeyVar: null, activeKeyLast4: null,
          multipleKeysFound: false, providerEndpointConfigured: false,
          accountStatusAvailable: false, billingBlocked: null,
          httpStatus: res.status, lastError: t("lipSyncSection.the_check_came_back_unreadable_try_again_in"),
          message: t("lipSyncSection.account_check_failed"), checkedAt: new Date().toLocaleTimeString(),
        });
        return;
      }
      const data = await res.json() as Omit<AccountCheckResult, "checkedAt">;
      setAccountCheck({ ...data, checkedAt: new Date().toLocaleTimeString() });
    } catch (err) {
      setAccountCheck({
        keyPresent: false, activeKeyVar: null, activeKeyLast4: null,
        multipleKeysFound: false, providerEndpointConfigured: false,
        accountStatusAvailable: false, billingBlocked: null,
        httpStatus: null,
        lastError: plainErrorText(err, t("qrLogin.network_error")),
        message: t("lipSyncSection.account_check_failed"), checkedAt: new Date().toLocaleTimeString(),
      });
    } finally {
      setAccountCheckLoading(false);
    }
  }

  /* ── Health check ── */
  async function fetchHealth() {
    setHealthLoading(true);
    try {
      const res = await fetch("/api/lip-sync/health", { signal: AbortSignal.timeout(10_000) });
      const contentType = res.headers.get("content-type") ?? "";
      setHealthCheck({
        reachable:   res.ok,
        status:      res.status,
        contentType: contentType || "(none)",
        isJson:      contentType.includes("application/json"),
      });
    } catch {
      setHealthCheck({ reachable: false, status: 0, contentType: "(none)", isJson: false });
    } finally {
      setHealthLoading(false);
    }
  }

  /* ── Test submit route ── */
  async function testSubmitRoute() {
    setRouteTestLoading(true);
    try {
      const res = await fetch("/api/lip-sync/status");
      const ct = res.headers.get("content-type") ?? "";
      const isJson = ct.includes("application/json");
      let providerKeyPresent = false;
      if (isJson) {
        const data = await res.json() as { serverKeyFound?: boolean; connected?: boolean };
        providerKeyPresent = !!(data.serverKeyFound ?? data.connected);
      }
      setRouteTest({
        reachable:                  true,
        returnsJson:                isJson,
        status:                     res.status,
        contentType:                ct || "(none)",
        providerKeyPresent,
        providerEndpointConfigured: true,
        checkedAt:                  new Date().toLocaleTimeString(),
      });
    } catch {
      setRouteTest({
        reachable:                  false,
        returnsJson:                false,
        status:                     0,
        contentType:                "(network error)",
        providerKeyPresent:         false,
        providerEndpointConfigured: false,
        checkedAt:                  new Date().toLocaleTimeString(),
      });
    } finally {
      setRouteTestLoading(false);
    }
  }

  /* ── Clear result ── */
  function clearLipSync(sceneId: string) {
    setSettings((prev) => {
      const existing = getClipEdit(prev, sceneId);
      return {
        ...prev,
        clips: {
          ...prev.clips,
          [sceneId]: {
            ...existing,
            lipSyncUrl:         null,
            lipSyncStatus:      null,
            lipSyncProvider:    null,
            lipSyncCreatedAt:   null,
            lipSyncError:       null,
            lipSyncJobId:       null,
            lipSyncSubmittedAt: null,
            replaceUrl: existing.replaceUrl === existing.lipSyncUrl ? null : existing.replaceUrl,
          },
        },
      };
    });
  }

  /* ── Smart Lip Sync Doctor ───────────────────────────────────────────────── */

  function runDoctorAnalysis(mode: "timing" | "export"): DoctorResult {
    const ce = selectedClipEdit;

    /* ── Blank result for no-scene case ── */
    const blank = (label: string, fix: string): DoctorResult => ({
      mode, issue: "no-result", label, fix, confidence: 100,
      recommendedOffset: null, previewOffset: 0, exportFineTune: 0,
      totalExportOffset: 0, offsetAppliedOnce: false, offsetMissing: false,
      offsetReversed: false, offsetDoubleApplied: false, exportMatchesPreview: true,
      offsetAppliedToVideo: false, offsetAppliedToAudio: false,
      audioSectionUsed: "—", audioFilter: "—", videoOffsetFilter: "—",
      videoSourceUsed: null, lipSyncResultUrl: null,
      analyzedAt: new Date().toLocaleTimeString(), lastError: null,
    });

    if (!selectedScene || !ce) return blank(t("lipSyncSection.docNoClipLabel"), t("lipSyncSection.docNoClipFix"));
    if (!ce.lipSyncUrl)        return blank(t("lipSyncSection.docNoResultLabel"), t("lipSyncSection.docNoResultFix"));

    /* ── Offsets ── */
    const previewOffset     = ce.lipSyncAudioOffset  ?? 0;   // shifts audio window sent to the engine
    const exportFineTune    = ce.lipSyncOffsetSeconds ?? 0;  // delays/advances lip sync VIDEO in export
    // totalExportOffset is the NET video delay that will be applied to the export.
    // It is simply exportFineTune — previewOffset is a separate preview-only control.
    const totalExportOffset = exportFineTune;
    const ABS               = 0.07; // "significant" threshold

    /* ── Export matches preview?
       "Matches" means: the export video offset aligns with what was dialled in preview.
       If previewOffset > 0, user delayed audio in preview → needs same delay on video in export.
       If previewOffset === 0, export should also be 0 (or explicitly set by user).           ── */
    const exportMatchesPreview = Math.abs(exportFineTune - previewOffset) < 0.06;

    /* ── Structural flags ── */
    const hasExportOffset      = Math.abs(totalExportOffset) > ABS;
    const hasMismatch          = !exportMatchesPreview && (hasExportOffset || Math.abs(previewOffset) > ABS);
    const offsetMissing        = Math.abs(previewOffset) > ABS && Math.abs(exportFineTune) < 0.03;
    const offsetReversed       = Math.abs(previewOffset) > ABS && Math.abs(exportFineTune + previewOffset) < 0.06;
    const offsetDoubleApplied  = Math.abs(previewOffset) > ABS && Math.abs(exportFineTune - 2 * previewOffset) < 0.06;
    const offsetAppliedOnce    = exportMatchesPreview && !offsetDoubleApplied && Math.abs(previewOffset) > ABS;

    /* ── Correct semantics: offset is applied to the VIDEO (mouth delay), never to audio ── */
    const offsetAppliedToVideo = hasExportOffset;          // video is delayed/advanced
    const offsetAppliedToAudio = false;                    // audio section never shifts for sync

    /* ── Human-readable helpers ── */
    const audioSectionUsed = selectedTiming
      ? `${fmtSec(selectedTiming.startSec)} → ${fmtSec(selectedTiming.endSec)} (${selectedTiming.durationSec.toFixed(2)}s)`
      : "—";

    /* Audio filter: always the scene's fixed timing window (unchanged by mouth offset) */
    const audioFilter = selectedTiming
      ? `atrim=start=${selectedTiming.startSec.toFixed(3)}:end=${selectedTiming.endSec.toFixed(3)},asetpts=PTS-STARTPTS`
      : "—";

    /* Video offset filter: delay video (tpad) or advance video (trim+setpts).
       Positive offset → mouth too early → add black padding at video start to delay mouth.
       Negative offset → mouth too late  → trim the video start to advance mouth.           */
    const videoOffsetFilter = !hasExportOffset
      ? "no video offset (offset=0)"
      : totalExportOffset > 0
        ? `tpad=start_duration=${totalExportOffset.toFixed(3)}:color=black,trim=duration=<scene_dur>`
        : `trim=start=${(-totalExportOffset).toFixed(3)},setpts=PTS-STARTPTS`;

    const fmtOff2 = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}s`;

    /* ── Diagnosis — highest-priority issue wins ─────────────────────────────
       IMPORTANT: "perfect" must NEVER fire when exportMatchesPreview = false.  ── */
    let issue: DoctorIssue = "perfect";
    let label  = t("lipSyncSection.docPerfectLabel");
    let fix    = t("lipSyncSection.docPerfectFix");
    let conf   = 95;
    let recOff: number | null = null;

    if (hasMismatch && mode === "export") {
      /* Export has an offset that doesn't align with what the preview confirmed */
      if (totalExportOffset > ABS) {
        issue = "export-mismatch";
        label = t("lipSyncSection.docExportMismatchLabel");
        fix   = t("lipSyncSection.docMismatchDelayFix", { export: fmtOff2(totalExportOffset), preview: fmtOff2(previewOffset) });
        conf  = 85;
      } else if (totalExportOffset < -ABS) {
        issue = "export-mismatch";
        label = t("lipSyncSection.docExportMismatchLabel");
        fix   = t("lipSyncSection.docMismatchAdvanceFix", { export: fmtOff2(totalExportOffset), preview: fmtOff2(previewOffset) });
        conf  = 85;
      } else {
        /* preview has offset but export is near zero */
        issue = "offset-missing-in-export";
        label = t("lipSyncSection.docOffsetMissingLabel");
        fix   = t("lipSyncSection.docMissingFix1", { preview: fmtOff2(previewOffset) });
        conf  = 88; recOff = previewOffset;
      }
    } else if (mode === "export" && offsetMissing) {
      issue = "offset-missing-in-export"; label = t("lipSyncSection.docOffsetMissingLabel");
      fix   = t("lipSyncSection.docMissingFix2", { preview: fmtOff2(previewOffset) }); conf = 88; recOff = previewOffset;
    } else if (mode === "export" && offsetReversed) {
      issue = "offset-reversed-in-export"; label = t("lipSyncSection.docReversedLabel");
      fix   = t("lipSyncSection.docReversedFix", { fineTune: fmtOff2(exportFineTune), preview: fmtOff2(previewOffset) }); conf = 85; recOff = previewOffset;
    } else if (mode === "export" && offsetDoubleApplied) {
      issue = "offset-double-applied"; label = t("lipSyncSection.docDoubleLabel");
      fix   = t("lipSyncSection.docDoubleFix", { preview: fmtOff2(previewOffset) }); conf = 80; recOff = previewOffset;
    } else if (previewOffset > ABS) {
      /* Mouth opened before audio in preview → delay the lip sync VIDEO */
      issue = "mouth-too-early"; label = t("lipSyncSection.docEarlyLabel");
      fix   = t("lipSyncSection.docEarlyFix", { preview: fmtOff2(previewOffset) }); conf = 82; recOff = previewOffset;
    } else if (previewOffset < -ABS) {
      /* Mouth opened after audio in preview → advance the lip sync VIDEO */
      issue = "mouth-too-late"; label = t("lipSyncSection.docLateLabel");
      fix   = t("lipSyncSection.docLateFix", { amount: fmtOff2(-previewOffset) }); conf = 82; recOff = previewOffset;
    } else if (timingDiff != null && timingDiff > 0.4) {
      issue = "audio-starts-too-early"; label = t("lipSyncSection.docAudioMismatchLabel");
      fix   = t("lipSyncSection.docAudioMismatchFix"); conf = 78;
    } else if (timingOk === false) {
      issue = "low-confidence"; label = t("lipSyncSection.docBorderlineLabel");
      fix   = t("lipSyncSection.docBorderlineFix"); conf = 65;
    } else if (!exportMatchesPreview) {
      /* Catch-all — should not reach here, but guarantee no false "perfect" */
      issue = "export-mismatch"; label = t("lipSyncSection.docExportMismatchLabel");
      fix   = t("lipSyncSection.docMismatchFixGeneric"); conf = 70;
    }

    return {
      mode, issue, label, fix, confidence: conf, recommendedOffset: recOff,
      previewOffset, exportFineTune, totalExportOffset,
      offsetAppliedOnce, offsetMissing, offsetReversed, offsetDoubleApplied, exportMatchesPreview,
      offsetAppliedToVideo, offsetAppliedToAudio,
      audioSectionUsed, audioFilter, videoOffsetFilter,
      videoSourceUsed: selectedScene.demoClipUrl ?? null,
      lipSyncResultUrl: ce.lipSyncUrl ?? null,
      analyzedAt: new Date().toLocaleTimeString(), lastError: null,
    };
  }

  function handleDoctorAnalyze(mode: "timing" | "export") {
    setDoctorAnalyzing(true);
    setAutoFixApplied(false);
    setTimeout(() => {
      setDoctorResult(runDoctorAnalysis(mode));
      setDoctorAnalyzing(false);
    }, 400); // brief delay so the spinner is visible
  }

  function handleDoctorAutoFix() {
    if (!doctorResult || !selectedScene) return;
    const rec = doctorResult.recommendedOffset;
    if (rec == null) return;
    updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: rec });
    setAutoFixApplied(true);
    setDoctorResult(prev => prev ? { ...prev, exportFineTune: rec, totalExportOffset: rec + prev.previewOffset } : prev);
  }

  /* ── Auto-run Doctor when a lip sync job completes.
     Fires once per job (tracked by job ID). Runs the export-mode analysis;
     high-confidence fixes (≥80) are applied automatically. ── */
  useEffect(() => {
    const ce = selectedClipEdit;
    const jobId = ce?.lipSyncJobId;
    if (!ce || ce.lipSyncStatus !== "done" || !ce.lipSyncUrl || !jobId) return;
    if (autoProcessedJobRef.current === jobId) return;
    autoProcessedJobRef.current = jobId;

    setAutoSyncStatus("checking");
    setAutoFixApplied(false);
    const timer = setTimeout(() => {
      const result = runDoctorAnalysis("export");
      setDoctorResult(result);
      const rec = result.recommendedOffset;
      if (rec != null && result.confidence >= 80 && selectedScene) {
        // High-confidence fix: apply silently (same as manual Auto Fix).
        updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: rec });
        setAutoFixApplied(true);
        setAutoSyncStatus("auto-fixed");
        setDoctorResult(prev => prev ? { ...prev, exportFineTune: rec, totalExportOffset: rec + prev.previewOffset } : prev);
      } else if (result.issue === "perfect") {
        setAutoSyncStatus("synced");
      } else {
        setAutoSyncStatus("needs-manual");
      }
    }, 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClipEdit?.lipSyncStatus, selectedClipEdit?.lipSyncJobId, selectedClipEdit?.lipSyncUrl]);

  async function handleSceneOnlyTest() {
    const ce    = selectedClipEdit;
    const scene = selectedScene;
    if (!ce || !scene) { setSceneTestError(t("lipSyncSection.errSceneTestNoScene")); return; }

    const clipUrl = ce.useLipSync && ce.lipSyncUrl ? ce.lipSyncUrl : (scene.demoClipUrl ?? null);
    if (!clipUrl) { setSceneTestError(t("lipSyncSection.errSceneTestNoUrl")); return; }
    if (!effectiveAudioUrl) { setSceneTestError(t("lipSyncSection.errSceneTestNoAudio")); return; }
    if (!selectedTiming) { setSceneTestError(t("lipSyncSection.errSceneTestNoTiming")); return; }

    /* Export fine-tune offset applied to video (positive = delay, negative = advance) */
    const videoOffsetSec = ce.lipSyncOffsetSeconds ?? 0;

    setSceneTestRunning(true);
    setSceneTestStep("preparing scene test…");
    setSceneTestResult(null);
    setSceneTestError(null);
    setSceneTestDebug(null);

    try {
      const token = await getAccessToken();

      /* ── 1. Enqueue the job ── */
      const startRes = await confirmedFetch("/api/lip-sync/scene-test", {
        method:  "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({
          clipUrl,
          audioUrl:      effectiveAudioUrl,
          sceneStartSec: selectedTiming.startSec,
          sceneEndSec:   selectedTiming.endSec,
          videoOffsetSec,
        }),
      });
      if (!startRes) { setSceneTestRunning(false); return; } // user cancelled the credit confirmation

      if (!startRes.ok) {
        const errBody = await startRes.json().catch(() => ({})) as { error?: string };
        throw new Error(apiErrorMessage(errBody, t("lipSyncSection.errSceneTestStart")));
      }

      const { jobId } = (await startRes.json()) as { jobId: string };

      /* ── 2. Poll until done or failed ── */
      const POLL_INTERVAL_MS = 2_000;
      const MAX_POLLS = 120; // 4 minutes max

      const STEP_LABELS: Record<string, string> = {
        preparing:                    t("lipSyncSection.preparing_scene_test"),
        "downloading lip sync video": t("lipSyncSection.downloading_lip_sync_video"),
        "downloading audio":          t("lipSyncSection.downloading_audio"),
        "rendering mp4":              t("lipSyncSection.rendering_mp4"),
        "uploading result":           t("lipSyncSection.uploading_result"),
        done:                         t("lipSyncSection.done"),
        failed:                       t("lipSyncSection.stateFailed"),
      };

      const pollBudget = new PollFailureBudget();

      for (let i = 0; i < MAX_POLLS; i++) {
        await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));

        /* Transient tolerance (Stack-200 item 187): the scene-test job is
           durable server-side, so one network blip / abort / 5xx while
           polling must not kill the run. Tolerate a bounded run of
           consecutive transient failures inside the same MAX_POLLS cap;
           a real 4xx answer still surfaces at once. */
        let job: {
          status:     string;
          step?:      string;
          resultUrl?: string;
          fileSize?:  number;
          error?:     string;
          debug:      {
            routeCalled:    boolean;
            ffmpegStarted:  boolean;
            ffmpegFinished: boolean;
            outputExists:   boolean;
            outputBytes:    number;
            resultUrl:      string | null;
            lastError:      string | null;
          };
        };
        try {
          const pollRes = await fetch(`/api/lip-sync/scene-test/${jobId}`, {
            headers: { Authorization: `Bearer ${token ?? ""}` },
          });
          if (!pollRes.ok) {
            if (isTransientPollHttpStatus(pollRes.status) && pollBudget.noteTransientFailure()) {
              continue;
            }
            throw new Error(t("lipSyncSection.errSceneTestPoll"));
          }
          job = (await pollRes.json()) as typeof job;
          pollBudget.noteSuccess();
        } catch (err) {
          if (err instanceof Error && err.message.startsWith(t("lipSyncSection.poll_failed"))) throw err;
          if (!pollBudget.noteTransientFailure()) {
            throw new Error(
              t("lipSyncSection.errSceneTestStatusFailed"),
            );
          }
          continue;
        }

        /* Update step label */
        const stepLabel = STEP_LABELS[job.step ?? ""] ?? job.step ?? t("lipSyncSection.stepRunningFallback");
        setSceneTestStep(stepLabel);
        if (job.debug) setSceneTestDebug(job.debug);

        if (job.status === "done" && job.resultUrl) {
          setSceneTestResult({ resultUrl: job.resultUrl, fileSize: job.fileSize ?? 0 });
          setSceneTestStep("done ✓");
          return;
        }
        if (job.status === "failed") {
          throw new Error(apiErrorMessage(job, t("lipSyncSection.errSceneTestRender")));
        }
      }
      throw new Error(t("lipSyncSection.errSceneTestTimeout"));
    } catch (err) {
      const msg = plainErrorText(err, t("lipSyncSection.errDidntLand"));
      setSceneTestError(msg);
    } finally {
      setSceneTestRunning(false);
    }
  }

  if (scenes.length === 0) return <EmptyScenes />;

  const allDoneCount       = scenes.filter(s => getClipEdit(settings, s.id).lipSyncStatus === "done").length;
  const allProcessingCount = scenes.filter(s => getClipEdit(settings, s.id).lipSyncStatus === "processing").length;

  return (
    <div className="space-y-4">

      {/* ── Enable Lip Sync ── */}
      <EditorCard
        title={t("lipSyncSection.cardTitle")}
        subtitle={t("lipSyncSection.cardSubtitle")}
        icon={<Mic2 className="h-4 w-4" />}
      >
        <Toggle
          value={ls.enabled}
          onChange={v => updateLipSync({ enabled: v })}
          label={t("lipSyncSection.enableLabel")}
          sub={t("lipSyncSection.enableSub")}
        />
      </EditorCard>

      {/* ── Starter presets — a prefill only: picking one sets the dials
          below (and turns Lip Sync on) via the pure applyLipSyncPreset
          helper. It never starts a job and never charges; generation
          keeps charging on its existing rail when a job is submitted. ── */}
      <EditorCard
        title={t("lipSyncSection.startersTitle")}
        subtitle={t("lipSyncSection.startersSubtitle")}
        icon={<Sparkles className="h-4 w-4" />}
      >
        <div className="space-y-3" data-testid="lipsync-starter-presets">
          <div className="grid grid-cols-1 gap-2">
            {LIP_SYNC_PRESETS.map((preset) => {
              const isActive = lipSyncSettingsMatchPreset(ls, preset);
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={isActive}
                  data-testid={`lipsync-starter-${preset.id}`}
                  onClick={() =>
                    setSettings((prev) => applyLipSyncPreset(prev, preset))
                  }
                  className={`px-3 py-2.5 rounded-xl border text-left transition-colors ${
                    isActive
                      ? "border-primary/50 bg-primary/[0.08] text-white"
                      : "border-white/10 bg-white/[0.02] text-white/60 hover:bg-white/[0.04]"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className="flex-1 min-w-0">
                      <span className="block text-[11px] font-bold truncate">
                        {preset.name}
                      </span>
                      <span className="block text-[10px] text-white/40 truncate">
                        {preset.tagline}
                      </span>
                    </span>
                    {isActive && (
                      <CheckCircle2 className="h-3.5 w-3.5 text-green-400 shrink-0" />
                    )}
                  </span>
                  <span className="block mt-1.5 text-[10px] leading-snug text-white/45">
                    {preset.description}
                  </span>
                  <span className="block mt-1 text-[10px] font-semibold text-white/55">
                    {lipSyncPresetSummary(preset)}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-white/35 leading-relaxed">
            {t("lipSyncSection.startersNote")}
          </p>
        </div>
      </EditorCard>

      {ls.enabled && (
        <>
          {/* ── Provider status ── */}
          <EditorCard title={t("videoExport.colProvider")} icon={<Radio className="h-4 w-4" />}>
            <div className="space-y-2">
              {/* Checking */}
              {providerLoading && (
                <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl border border-white/[0.08] bg-white/[0.02] text-white/40 text-[11px]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  {t("lipSyncSection.checking_provider")}
                </div>
              )}

              {/* Connected */}
              {!providerLoading && providerConnected && (
                <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl border border-green-500/30 bg-green-500/[0.06] text-green-400 text-[11px] font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  {t("lipSyncSection.connected")} {lipSyncProviderLabel(providerName)}
                </div>
              )}

              {/* Demo mode active */}
              {!providerLoading && !providerConnected && demoMode && (
                <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl border border-blue-500/30 bg-blue-500/[0.06] text-blue-400 text-[11px] font-semibold">
                  <FlaskConical className="h-3.5 w-3.5 shrink-0" />
                  {t("lipSyncSection.demoBanner")}
                  <button
                    type="button"
                    onClick={() => setDemoMode(false)}
                    className="ml-auto text-white/50 hover:text-white/60 transition-colors"
                    aria-label={t("lipSyncSection.exitDemo")}
                    title={t("lipSyncSection.exitDemo")}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              {/* Not connected — setup flow */}
              {!providerLoading && !providerConnected && !demoMode && (
                <div className="space-y-3">
                  <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] text-amber-400 text-[11px] font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>
                      {providerStatus?.missingKeyMessage ?? t("lipSyncSection.notConnectedFallback")}
                      <br />
                      <span className="font-normal text-amber-400">
                        {t("lipSyncSection.notConnectedNote")}
                      </span>
                    </span>
                  </div>

                  {!showKeyInstructions && (
                    <>
                      {/* Setup steps */}
                      <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-3 space-y-2">
                        <p className="text-[10px] font-bold text-white/40 uppercase tracking-widest mb-1">{t("lipSyncSection.setupHeading")}</p>
                        {[
                          t("lipSyncSection.setupStep1"),
                          t("lipSyncSection.setupStep2"),
                          t("lipSyncSection.setupStep3"),
                          t("lipSyncSection.setupStep4"),
                        ].map((step, i) => (
                          <div key={i} className="flex items-start gap-2">
                            <span className="shrink-0 inline-flex items-center justify-center h-4 w-4 rounded-full bg-white/10 text-[9px] font-black text-white/50 mt-0.5">{i + 1}</span>
                            <span className="text-[11px] text-white/60">{step}</span>
                          </div>
                        ))}
                      </div>
                      {/* Two action buttons */}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setShowKeyInstructions(true)}
                          className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-primary/40 bg-primary/[0.08] text-primary text-[11px] font-bold hover:bg-primary/[0.15] transition-colors"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          {t("lipSyncSection.whyOffBtn")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDemoMode(true)}
                          className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-white/10 bg-white/[0.03] text-white/60 text-[11px] font-bold hover:bg-white/5 transition-colors"
                        >
                          <FlaskConical className="h-3.5 w-3.5" />
                          {t("lipSyncSection.demoModeBtn")}
                        </button>
                      </div>
                    </>
                  )}

                  {/* "Why Is It Off?" instructions */}
                  {showKeyInstructions && (
                    <div className="rounded-xl border border-primary/20 bg-primary/[0.04] px-3 py-3 space-y-2.5">
                      <p className="text-[11px] font-bold text-primary">{t("lipSyncSection.whyOffHeading")}</p>
                      <div className="space-y-1.5">
                        {[
                          t("lipSyncSection.whyOffStep1"),
                          t("lipSyncSection.whyOffStep2"),
                          t("lipSyncSection.whyOffStep3"),
                        ].map((step, i) => (
                          <div key={i} className="flex items-start gap-2">
                            <span className="shrink-0 inline-flex items-center justify-center h-4 w-4 rounded-full bg-primary/20 text-[9px] font-black text-primary/70 mt-0.5">{i + 1}</span>
                            <span className="text-[10px] text-white/60">{step}</span>
                          </div>
                        ))}
                      </div>
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => { void fetchProviderStatus(); setShowKeyInstructions(false); }}
                          disabled={providerLoading}
                          className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-primary text-black text-[11px] font-bold hover:bg-primary/90 transition-colors disabled:opacity-50"
                        >
                          <RefreshCw className="h-3 w-3" /> {t("lipSyncSection.refreshBtn")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowKeyInstructions(false)}
                          className="px-3 py-2 rounded-xl border border-white/10 text-white/40 text-[11px] hover:bg-white/[0.04] transition-colors"
                        >
                          {t("lipSyncSection.backBtn")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Status rows */}
              <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                <StatusRow label="provider"            value={providerStatus?.providerName ? lipSyncProviderLabel(providerStatus.providerName) : "none"}              ok={providerConnected} />
                <StatusRow label="connected"           value={providerConnected ? "yes" : "no"}                    ok={providerConnected} />
                <StatusRow label="server key found"    value={providerStatus?.serverKeyFound ? "yes" : "no"}       ok={providerStatus?.serverKeyFound} />
                <StatusRow label="frontend key exposed" value="no"                                                  ok={true} />
                <StatusRow label="mode"                value={demoMode ? "demo" : (providerStatus?.mode ?? "—")}   ok={providerConnected || demoMode ? true : false} />
                <StatusRow label="clips lip synced"    value={`${allDoneCount} / ${scenes.length}`}                ok={allDoneCount > 0 ? true : null} />
                <StatusRow label="clips processing"    value={allProcessingCount > 0 ? `${allProcessingCount} running` : "none"} ok={allProcessingCount > 0 ? null : undefined} />
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void fetchProviderStatus()}
                  disabled={providerLoading}
                  className="flex items-center gap-1.5 text-[10px] text-white/50 hover:text-white/60 transition-colors disabled:opacity-40"
                >
                  <RefreshCw className="h-3 w-3" /> {t("worldCatalogLibrary.booksRefreshStatus")}
                </button>
                <button
                  type="button"
                  onClick={() => void testSubmitRoute()}
                  disabled={routeTestLoading}
                  className="flex items-center gap-1.5 text-[10px] text-white/50 hover:text-white/60 transition-colors disabled:opacity-40"
                >
                  {routeTestLoading
                    ? <><Loader2 className="h-3 w-3 animate-spin" /> Testing…</>
                    : <><ShieldCheck className="h-3 w-3" /> Test Submit Route</>}
                </button>
              </div>

              {/* Route test result */}
              {routeTest && !routeTestLoading && (
                <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                  <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest pb-0.5">
                    Submit Route Test · {routeTest.checkedAt}
                  </p>
                  <StatusRow label="internal route reachable"      value={routeTest.reachable ? "yes ✓" : "no ✗"}             ok={routeTest.reachable} />
                  <StatusRow label="route returns JSON"            value={routeTest.returnsJson ? "yes ✓" : "no ✗"}           ok={routeTest.returnsJson} />
                  <StatusRow label="provider key present"          value={routeTest.providerKeyPresent ? "yes ✓" : "no ✗"}    ok={routeTest.providerKeyPresent} />
                  <StatusRow label="provider endpoint configured"  value={routeTest.providerEndpointConfigured ? "yes" : "no"} ok={routeTest.providerEndpointConfigured} />
                  <StatusRow label="last response status"          value={routeTest.status ? String(routeTest.status) : "—"}  ok={routeTest.status === 200 ? true : null} />
                  <StatusRow label="last response content-type"    value={routeTest.contentType}                               ok={routeTest.returnsJson ? true : false} />
                </div>
              )}
            </div>
          </EditorCard>

          {/* ── Test Submit Route ── */}
          <EditorCard title="Test Lip Sync Submit Route" icon={<ShieldCheck className="h-4 w-4" />}>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => void testSubmitRoute()}
                disabled={routeTestLoading}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-primary/30 bg-primary/[0.06] text-primary text-[11px] font-bold hover:bg-primary/[0.12] transition-colors disabled:opacity-40"
              >
                {routeTestLoading
                  ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Testing route…</>
                  : <><ShieldCheck className="h-3.5 w-3.5" /> Test Lip Sync Submit Route</>}
              </button>

              {!routeTest && !routeTestLoading && (
                <p className="text-[10px] text-white/35 text-center">
                  Click to verify the submit route works before applying lip sync
                </p>
              )}

              {routeTest && !routeTestLoading && (
                <div className="space-y-1.5">
                  <StatusRow label="internal route reachable"     value={routeTest.reachable ? "yes ✓" : "no ✗"}             ok={routeTest.reachable} />
                  <StatusRow label="route returns JSON"           value={routeTest.returnsJson ? "yes ✓" : "no ✗"}           ok={routeTest.returnsJson} />
                  <StatusRow label="provider key present"         value={routeTest.providerKeyPresent ? "yes ✓" : "no ✗"}    ok={routeTest.providerKeyPresent} />
                  <StatusRow label="provider endpoint configured" value={routeTest.providerEndpointConfigured ? "yes" : "no"} ok={routeTest.providerEndpointConfigured} />
                  <StatusRow label="last response status"         value={routeTest.status ? String(routeTest.status) : "—"}  ok={routeTest.status === 200 ? true : null} />
                  <StatusRow label="last response content-type"   value={routeTest.contentType}                               ok={routeTest.returnsJson ? true : false} />

                  {routeTest.reachable && routeTest.returnsJson && routeTest.providerKeyPresent ? (
                    <div className="flex items-center gap-1.5 mt-1 px-3 py-2 rounded-lg border border-green-500/30 bg-green-500/[0.06] text-green-400 text-[10px] font-bold">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      {t("lipSyncSection.ready_now_click_apply_to_scene")}
                    </div>
                  ) : (
                    <div className="flex items-start gap-1.5 mt-1 px-3 py-2 rounded-lg border border-amber-500/20 bg-amber-500/[0.05] text-amber-400 text-[10px] font-semibold">
                      <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                      {!routeTest.reachable
                        ? "Route unreachable — check API server is running"
                        : !routeTest.returnsJson
                          ? "Route not returning JSON — check server logs"
                          : "Lip Sync service not connected on this site yet"}
                    </div>
                  )}
                </div>
              )}
            </div>
          </EditorCard>

          {/* ── Lip Sync Account Check ── */}
          <EditorCard title="Lip Sync Account Check" icon={<KeyRound className="h-4 w-4" />}>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => void fetchAccountCheck()}
                disabled={accountCheckLoading}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-white/10 bg-white/[0.03] text-white/70 text-[11px] font-bold hover:bg-white/10 transition-colors disabled:opacity-40"
              >
                {accountCheckLoading
                  ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking lip sync account…</>
                  : <><RefreshCw className="h-3.5 w-3.5" /> Refresh Lip Sync Account Status</>}
              </button>

              {!accountCheck && !accountCheckLoading && (
                <p className="text-[10px] text-white/35 text-center">
                  Click to verify which API key is active and check billing status
                </p>
              )}

              {accountCheck && !accountCheckLoading && (
                <div className="space-y-1.5">
                  {/* Key inventory */}
                  <StatusRow
                    label="Lip sync API key present"
                    value={accountCheck.keyPresent ? "yes ✓" : "no ✗"}
                    ok={accountCheck.keyPresent}
                  />
                  {accountCheck.keyPresent && (
                    <>
                      <StatusRow
                        label="API key source"
                        value={accountCheck.activeKeyVar ?? "—"}
                        ok={null}
                      />
                      <StatusRow
                        label="API key last 4 chars"
                        value={accountCheck.activeKeyLast4 ? `…${accountCheck.activeKeyLast4}` : "—"}
                        ok={null}
                      />
                    </>
                  )}
                  {accountCheck.multipleKeysFound && (
                    <div className="flex items-start gap-1.5 px-2 py-1.5 rounded-lg border border-amber-500/20 bg-amber-500/[0.05] text-amber-400 text-[10px] font-semibold">
                      <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                      {t("lipSyncSection.multiple_lip_sync_keys_found_using")} {accountCheck.activeKeyVar} ending in {accountCheck.activeKeyLast4}
                    </div>
                  )}
                  <StatusRow
                    label="provider endpoint configured"
                    value={accountCheck.providerEndpointConfigured ? "yes" : "no"}
                    ok={accountCheck.providerEndpointConfigured}
                  />
                  <StatusRow
                    label="account status checked"
                    value={accountCheck.accountStatusAvailable ? "yes" : "n/a"}
                    ok={accountCheck.accountStatusAvailable ? true : null}
                  />
                  <StatusRow
                    label="billing / free-tier blocked"
                    value={
                      accountCheck.billingBlocked === true  ? "yes ✗" :
                      accountCheck.billingBlocked === false ? "no ✓"  : "unknown"
                    }
                    ok={
                      accountCheck.billingBlocked === true  ? false :
                      accountCheck.billingBlocked === false ? true  : null
                    }
                  />
                  {accountCheck.httpStatus !== null && (
                    <StatusRow
                      label="last HTTP status"
                      value={String(accountCheck.httpStatus)}
                      ok={accountCheck.httpStatus === 200 ? true : accountCheck.httpStatus === 405 ? null : false}
                    />
                  )}

                  {/* Main verdict */}
                  {accountCheck.billingBlocked === true && (
                    <div className="flex items-start gap-1.5 mt-1 px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/[0.06] text-red-400 text-[10px] font-bold">
                      <XCircle className="h-3 w-3 shrink-0 mt-0.5" />
                      {t("lipSyncSection.this_api_key_is_tied_to_a_free_exhausted")}
                    </div>
                  )}
                  {accountCheck.billingBlocked === false && (
                    <div className="flex items-center gap-1.5 mt-1 px-3 py-2 rounded-lg border border-green-500/30 bg-green-500/[0.06] text-green-400 text-[10px] font-bold">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      {t("lipSyncSection.account_active_billing_looks_good")}
                    </div>
                  )}
                  {!accountCheck.keyPresent && (
                    <div className="flex items-start gap-1.5 mt-1 px-3 py-2 rounded-lg border border-amber-500/20 bg-amber-500/[0.05] text-amber-400 text-[10px] font-semibold">
                      <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                      {t("lipSyncSection.the_lip_sync_service_is_not_connected_on")}
                    </div>
                  )}

                  {/* Last error / info message */}
                  {accountCheck.lastError && (
                    <div className="flex items-start gap-1.5 px-2 py-1.5 rounded-lg border border-white/10 bg-white/[0.02] text-[9px] text-white/40 font-mono break-all">
                      {accountCheck.lastError}
                    </div>
                  )}

                  <p className="text-[9px] text-white/45 text-right pt-0.5">
                    checked {accountCheck.checkedAt}
                  </p>
                </div>
              )}

              {/* ── Route health check ── */}
              <div className="pt-1 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => void fetchHealth()}
                  disabled={healthLoading}
                  className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-white/60 text-[11px] font-semibold hover:bg-white/5 disabled:opacity-40 transition-colors"
                >
                  {healthLoading
                    ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking…</>
                    : <><ShieldCheck className="h-3.5 w-3.5" /> Test Lip Sync Health</>}
                </button>
                {healthCheck && (
                  <div className="mt-2 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                    <StatusRow label="health route reachable" value={healthCheck.reachable ? "yes ✓" : "no ✗"} ok={healthCheck.reachable} />
                    <StatusRow label="status"                 value={String(healthCheck.status)}             ok={healthCheck.reachable ? true : false} />
                    <StatusRow label="content-type"           value={healthCheck.contentType}                ok={null} />
                    <StatusRow label="returned JSON"          value={healthCheck.isJson ? "yes" : "no"}      ok={healthCheck.isJson} />
                  </div>
                )}
              </div>
            </div>
          </EditorCard>

          {/* ── Audio Source ── */}
          <EditorCard title={t("lipSyncSection.audioCardTitle")} icon={<Radio className="h-4 w-4" />}>
            <div className="space-y-3">
              <Segmented
                value={ls.audioSource}
                onChange={(v: "vocals" | "full") => updateLipSync({ audioSource: v })}
                options={[
                  { value: "vocals" as const, label: t("lipSyncSection.vocalsOnly") },
                  { value: "full"   as const, label: t("lipSyncSection.fullMix") },
                ]}
              />
              <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                <StatusRow label="project audio found"  value={projectAudioFound ? "yes" : "no"}                              ok={projectAudioFound} />
                <StatusRow label="vocal stem found"     value={vocalStemFound ? "yes" : "no"}                                 ok={vocalStemFound} />
                <StatusRow label="uploaded stem"        value={ls.uploadedVocalStemUrl ? "yes ✓" : "none"}                    ok={!!ls.uploadedVocalStemUrl} />
                <StatusRow label="using full mix"       value={usingFullMix ? "yes" : "no"}                                   ok={null} />
                <StatusRow label="audio ready"          value={audioReady ? "yes ✓" : "no"}                                   ok={audioReady} />
              </div>

              {/* ── Check Audio URL button ── */}
              <button
                type="button"
                disabled={!effectiveAudioUrl || inputCheckLoading}
                onClick={() => void checkInputs()}
                className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-white/50 text-[11px] font-semibold hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {inputCheckLoading
                  ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking…</>
                  : <><ScanSearch className="h-3.5 w-3.5" /> Check Lip Sync Audio URL</>}
              </button>

              {/* Check result inline */}
              {inputCheck && !inputCheckLoading && (
                <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                  <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest pb-0.5">
                    Last check · {inputCheck.checkedAt}
                  </p>
                  <StatusRow
                    label="audio source type"
                    value={inputCheck.audio.sourceType}
                    ok={null}
                  />
                  <StatusRow
                    label="audio reachable"
                    value={inputCheck.audio.found ? "yes ✓" : "no ✗"}
                    ok={inputCheck.audio.found}
                  />
                  {inputCheck.audio.error && (
                    <div className="flex items-start gap-1.5 text-[10px] text-red-400/80 font-semibold pt-0.5">
                      <XCircle className="h-3 w-3 shrink-0 mt-0.5" />
                      {inputCheck.audio.error}
                    </div>
                  )}
                </div>
              )}

              {/* Full mix fallback warning */}
              {ls.audioSource === "vocals" && !vocalStemFound && (
                <div className="flex items-start gap-2 px-3 py-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.05] text-amber-400 text-[10px]">
                  <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                  {t("lipSyncSection.fullMixWarning")}
                </div>
              )}

              {/* Upload vocal stem */}
              <div className="space-y-2">
                <p className="text-[10px] font-bold text-white/40 uppercase tracking-widest">{t("lipSyncSection.uploadStemHeading")}</p>
                <input aria-label={t("lipSyncSection.uploadStemAria")}
                  ref={stemInputRef}
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={e => {
                    const file = e.target.files?.[0];
                    if (file) void uploadVocalStem(file);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={stemUploading}
                  onClick={() => stemInputRef.current?.click()}
                  className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-white/60 text-[11px] font-semibold hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {stemUploading
                    ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.uploading")}</>
                    : <><Upload className="h-3.5 w-3.5" /> {t("lipSyncSection.uploadStemBtn")}</>}
                </button>
                {stemUploadError && (
                  <p className="text-[10px] text-red-400/80">{stemUploadError}</p>
                )}
                {ls.uploadedVocalStemUrl && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] text-green-400/80 flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3" /> {t("lipSyncSection.stemUploaded")}
                    </span>
                    <button
                      type="button"
                      onClick={() => updateLipSync({ uploadedVocalStemUrl: null })}
                      className="text-[10px] text-white/50 hover:text-red-400 transition-colors"
                    >
                      {t("lipSyncSection.removeBtn")}
                    </button>
                  </div>
                )}
              </div>

              {/* Export acapella from Music Mixer */}
              <div className="space-y-2">
                <p className="text-[10px] font-bold text-white/40 uppercase tracking-widest">{t("lipSyncSection.exportVocalsHeading")}</p>
                <button
                  type="button"
                  disabled={acapellaExporting || ms.stems.length === 0}
                  onClick={() => void exportAcapellaStem()}
                  className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-white/60 text-[11px] font-semibold hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  title={ms.stems.length === 0 ? t("lipSyncSection.addStemsTitle") : undefined}
                >
                  {acapellaExporting
                    ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.exporting")}</>
                    : <><Music className="h-3.5 w-3.5" /> {t("lipSyncSection.exportVocalsBtn")}</>}
                </button>
                {ms.stems.length === 0 && (
                  <p className="text-[10px] text-white/45">
                    {t("lipSyncSection.exportVocalsNote")}
                  </p>
                )}
                {acapellaError && (
                  <p className="text-[10px] text-red-400/80">{acapellaError}</p>
                )}
              </div>
            </div>
          </EditorCard>

          {/* ── Scene selector ── */}
          <EditorCard title={t("lipSyncSection.sceneCardTitle")} icon={<Sliders className="h-4 w-4" />}>
            <div className="space-y-3">
              {clipsWithFaces.length === 0 ? (
                <div className="text-[11px] text-white/40 text-center py-3">
                  {t("lipSyncSection.noClipsNote")}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-1 max-h-48 overflow-y-auto">
                  {clipsWithFaces.map((scene) => {
                    const ce    = getClipEdit(settings, scene.id);
                    const isSel = scene.id === (ls.selectedSceneId ?? clipsWithFaces[0]?.id);
                    const status = ce.lipSyncStatus;
                    return (
                      <button aria-pressed={isSel}
                        key={scene.id}
                        type="button"
                        onClick={() => updateLipSync({ selectedSceneId: scene.id })}
                        className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-left transition-colors text-[11px] ${
                          isSel
                            ? "border-primary/50 bg-primary/[0.08] text-white"
                            : "border-white/10 bg-white/[0.02] text-white/60 hover:bg-white/[0.04]"
                        }`}
                      >
                        <span className={`inline-flex items-center justify-center h-5 min-w-[20px] rounded px-1 text-[9px] font-black shrink-0 ${
                          isSel ? "bg-primary text-black" : "bg-white/10 text-white/60"
                        }`}>{scene.sceneNumber}</span>
                        <span className="flex-1 truncate">{scene.section || scene.lyricLine || `Scene ${scene.sceneNumber}`}</span>
                        {status === "done"       && <CheckCircle2 className="h-3 w-3 text-green-400 shrink-0" />}
                        {status === "processing" && <Loader2 className="h-3 w-3 text-primary animate-spin shrink-0" />}
                        {status === "failed"     && <XCircle className="h-3 w-3 text-red-400 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </EditorCard>

          {/* ── Clip Check (no face detection runs — see N-04 note above) ── */}
          {selectedScene && (
            <EditorCard title={t("lipSyncSection.clipCheckTitle")} icon={<User className="h-4 w-4" />}>
              <div className="space-y-2">
                <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                  <StatusRow label="scene selected"    value={`Scene ${selectedScene.sceneNumber}`} ok={null} />
                  <StatusRow label="video clip attached" value={clipAttached ? "yes" : "no"}        ok={clipAttached} />
                  <StatusRow label="face check"        value={faceCheckNote}                        ok={null} />
                  <StatusRow label="clip source ready" value={clipSourceReady ? "yes ✓" : "no"}     ok={clipSourceReady} />
                </div>
                {!clipAttached && (
                  <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] text-amber-400 text-[11px] font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {t("lipSyncSection.errNoClip")}
                  </div>
                )}
              </div>
            </EditorCard>
          )}

          {/* ── Settings ── */}
          <EditorCard title={t("lipSyncSection.settingsTitle")} icon={<Sliders className="h-4 w-4" />}>
            <div className="space-y-4">
              <div>
                <p className="text-[10px] font-bold text-white/40 uppercase tracking-widest mb-2">{t("lipSyncSection.strengthHeading")}</p>
                <Segmented
                  value={ls.strength}
                  onChange={(v: LipSyncStrength) => updateLipSync({ strength: v })}
                  options={[
                    { value: "low"    as const, label: t("lipSyncSection.strengthLow") },
                    { value: "medium" as const, label: t("lipSyncSection.strengthMedium") },
                    { value: "high"   as const, label: t("lipSyncSection.strengthHigh") },
                  ]}
                />
                <p className="mt-2 text-[10px] leading-relaxed text-white/35">
                  {t("lipSyncSection.strengthNote")}
                </p>
              </div>
              <div className="space-y-1 divide-y divide-white/5">
                <Toggle
                  value={ls.preserveFaceIdentity}
                  onChange={v => updateLipSync({ preserveFaceIdentity: v })}
                  label={t("lipSyncSection.preserveFaceLabel")}
                  sub={t("lipSyncSection.preserveFaceSub")}
                />
                <div className="pt-1">
                  <Toggle
                    value={ls.preserveArtistLook}
                    onChange={v => updateLipSync({ preserveArtistLook: v })}
                    label={t("lipSyncSection.preserveLookLabel")}
                    sub={t("lipSyncSection.preserveLookSub")}
                  />
                </div>
              </div>
            </div>
          </EditorCard>

          {/* ── Lip Sync Input Check panel ── */}
          {!demoMode && (
            <EditorCard title="Lip Sync Input Check" icon={<ShieldCheck className="h-4 w-4" />}>
              <div className="space-y-3">

                {/* URL + provider checks */}
                <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                  <p className="text-[10px] font-bold text-white/45 uppercase tracking-widest pb-0.5">URLs &amp; Provider</p>
                  <StatusRow
                    label="audio ready"
                    value={audioReady ? "yes ✓" : "no"}
                    ok={audioReady}
                  />
                  <StatusRow
                    label="audio URL ready"
                    value={
                      !inputCheck ? "—"
                      : inputCheck.audio.found ? "yes ✓"
                      : inputCheck.audio.error ? `no — ${inputCheck.audio.error.slice(0, 50)}`
                      : "no"
                    }
                    ok={!inputCheck ? null : inputCheck.audio.found}
                  />
                  <StatusRow
                    label="clip video ready"
                    value={clipSourceReady ? "yes ✓" : "no"}
                    ok={clipSourceReady}
                  />
                  <StatusRow
                    label="clip URL ready"
                    value={
                      !inputCheck ? "—"
                      : inputCheck.clip.found ? "yes ✓"
                      : inputCheck.clip.error ? `no — ${inputCheck.clip.error.slice(0, 50)}`
                      : "no"
                    }
                    ok={!inputCheck ? null : inputCheck.clip.found}
                  />
                  <StatusRow
                    label="provider key present"
                    value={providerConnected ? "yes ✓" : "no"}
                    ok={providerConnected}
                  />
                </div>

                {/* Payload validation */}
                <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                  <p className="text-[10px] font-bold text-white/45 uppercase tracking-widest pb-0.5">Lip Sync Payload</p>
                  <StatusRow
                    label="invalid fields in payload"
                    value={!inputCheck?.payload ? "—" : "none ✓"}
                    ok={!inputCheck?.payload ? null : true}
                  />
                  <StatusRow
                    label="removed from payload"
                    value={
                      !inputCheck?.payload ? "—"
                      : inputCheck.payload.removedFields.length > 0
                        ? inputCheck.payload.removedFields.join(", ")
                        : "none"
                    }
                    ok={null}
                  />
                  <StatusRow
                    label="payload validated"
                    value={
                      !inputCheck?.payload ? "—"
                      : inputCheck.payload.payloadValid ? "yes ✓"
                      : "no"
                    }
                    ok={!inputCheck?.payload ? null : inputCheck.payload.payloadValid}
                  />
                  <StatusRow
                    label="sanitized payload ready"
                    value={
                      !inputCheck?.payload ? "—"
                      : inputCheck.payload.sanitizedReady ? "yes ✓"
                      : "no"
                    }
                    ok={!inputCheck?.payload ? null : inputCheck.payload.sanitizedReady}
                  />
                  {inputCheck?.payload?.sanitizedKeys && (
                    <div className="flex items-center justify-between gap-2 text-[11px] pt-0.5">
                      <span className="font-mono text-white/50 text-[10px]">payload keys</span>
                      <span className="text-white/50 text-[10px] font-mono">{inputCheck.payload.sanitizedKeys.join(", ")}</span>
                    </div>
                  )}
                </div>

                {/* Overall ready */}
                <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5">
                  <StatusRow
                    label="ready to submit"
                    value={
                      !inputCheck ? "run check first"
                      : inputCheck.readyToSubmit ? "yes ✓"
                      : "no ✗"
                    }
                    ok={!inputCheck ? null : inputCheck.readyToSubmit}
                  />
                </div>

                {/* URL errors */}
                {inputCheck && (inputCheck.audio.error || inputCheck.clip.error) && (
                  <div className="space-y-1.5">
                    {inputCheck.audio.error && (
                      <div className="flex items-start gap-2 px-3 py-2 rounded-xl border border-red-500/25 bg-red-500/[0.05] text-red-400/90 text-[10px] font-semibold">
                        <XCircle className="h-3 w-3 shrink-0 mt-0.5" />
                        Audio: {inputCheck.audio.error}
                      </div>
                    )}
                    {inputCheck.clip.error && (
                      <div className="flex items-start gap-2 px-3 py-2 rounded-xl border border-red-500/25 bg-red-500/[0.05] text-red-400/90 text-[10px] font-semibold">
                        <XCircle className="h-3 w-3 shrink-0 mt-0.5" />
                        Clip: {inputCheck.clip.error}
                      </div>
                    )}
                  </div>
                )}

                {/* Ready banner */}
                {inputCheck?.readyToSubmit && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-green-500/25 bg-green-500/[0.05] text-green-400/90 text-[10px] font-semibold">
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    {t("lipSyncSection.all_checks_passed_safe_to_submit")}
                  </div>
                )}

                <button
                  type="button"
                  disabled={!effectiveAudioUrl || inputCheckLoading}
                  onClick={() => void checkInputs()}
                  className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-white/50 text-[11px] font-semibold hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {inputCheckLoading
                    ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Validating…</>
                    : <><ScanSearch className="h-3.5 w-3.5" /> Validate Lip Sync Payload</>}
                </button>
              </div>
            </EditorCard>
          )}

          {/* ── Auto AI Lip Sync ── */}
          <EditorCard title={t("lipSyncSection.autoCardTitle")} icon={<Radio className="h-4 w-4" />}>
            {(() => {
              const ce = selectedClipEdit;
              const hasCompletedResult = ce?.lipSyncStatus === "done" && !!ce.lipSyncUrl;
              const hasProcessingJob   = !!ce?.lipSyncJobId && ce?.lipSyncStatus === "processing";
              const isMasterActive     = !!ce?.useLipSync && ce?.lipSyncStatus === "done";
              const clipOffset         = ce?.lipSyncOffsetSeconds ?? 0;
              const providerStatusLabel =
                hasCompletedResult  ? "done ✓"
                : hasProcessingJob  ? "processing…"
                : ce?.lipSyncStatus === "failed" ? "failed"
                : "idle";

              return (
                <div className="space-y-3">

                  {/* Status table */}
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                    <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest pb-0.5">
                      Auto Lip Sync Status
                    </p>
                    <StatusRow label="selected scene"         value={selectedScene ? `Scene ${selectedScene.sceneNumber} — ${selectedSceneTitle}` : "none selected"}                                    ok={!!selectedScene} />
                    <StatusRow label="detected clip duration" value={clipVideoDuration != null ? `${clipVideoDuration.toFixed(2)}s ✓` : selectedScene?.demoClipUrl ? "loading…" : "—"}                  ok={clipVideoDuration != null ? true : null} />
                    <StatusRow label="detected audio segment" value={selectedTiming ? `${selectedTiming.durationSec.toFixed(2)}s  (${fmtSec(selectedTiming.startSec)} → ${fmtSec(selectedTiming.endSec)})` : "—"} ok={!!selectedTiming} />
                    <StatusRow label="timing safe"            value={timingOk === null ? "checking…" : timingOk ? "yes ✓ (< 0.25s diff)" : `no — diff ${timingDiff!.toFixed(2)}s`}                    ok={timingOk} />
                    <StatusRow label="provider"               value={providerConnected ? `${lipSyncProviderLabel(providerName)} ✓` : "not connected"}                                                           ok={providerConnected} />
                    <StatusRow label="audio source"           value={audioReady ? "ready ✓" : "none"}                                                                                                 ok={audioReady} />
                    <StatusRow label="paid job confirmation"  value={!demoMode ? "required before submit" : "skipped (demo mode)"}                                                                     ok={null} />
                    <StatusRow label="job submitted"          value={ce?.lipSyncSubmittedAt ? `yes — ${fmtDate(ce.lipSyncSubmittedAt)}` : "no"}                                                        ok={ce?.lipSyncSubmittedAt ? true : null} />
                    <StatusRow label="job ID saved"           value={ce?.lipSyncJobId ? `yes — ${ce.lipSyncJobId.slice(0, 14)}…` : "no"}                                                               ok={ce?.lipSyncJobId ? true : null} />
                    <StatusRow label="provider status"        value={providerStatusLabel}                                                                                                              ok={hasCompletedResult ? true : null} />
                    <StatusRow label="result saved to scene"  value={hasCompletedResult ? "yes ✓" : "no"}                                                                                             ok={hasCompletedResult ? true : null} />
                    <StatusRow label="master player using it" value={isMasterActive ? "yes ✓" : "no"}                                                                                                 ok={isMasterActive ? true : null} />
                    <StatusRow label="timeline badge visible" value={hasCompletedResult ? "yes ✓" : "no"}                                                                                             ok={hasCompletedResult ? true : null} />
                  </div>

                  {/* Feedback from last Auto AI click */}
                  {autoAiMessage && (
                    <div className={`flex items-start gap-2 px-3 py-2.5 rounded-xl border text-[11px] font-semibold ${
                      autoAiOk === true  ? "border-green-500/30 bg-green-500/[0.06] text-green-300"
                      : autoAiOk === false ? "border-red-500/30 bg-red-500/[0.06] text-red-400"
                      : "border-amber-500/30 bg-amber-500/[0.06] text-amber-400"
                    }`}>
                      {autoAiOk === true
                        ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        : autoAiOk === false
                          ? <XCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                          : <Loader2 className="h-3.5 w-3.5 shrink-0 mt-0.5 animate-spin" />}
                      <span>{autoAiMessage}</span>
                    </div>
                  )}

                  {/* Completed result exists — do not resubmit */}
                  {hasCompletedResult && (() => {
                    /* Derive button capabilities without requiring lipSyncJobId
                       (jobId is cleared to null when applyToSelected() completes) */
                    const resultUrl    = ce?.lipSyncUrl ?? null;
                    const canPreview   = !!resultUrl;
                    const canSave      = !!selectedScene && !!resultUrl;
                    const canUse       = !!selectedScene && !!resultUrl;
                    const disabledReason =
                      !selectedScene ? t("lipSyncSection.noSceneSelected")
                      : !resultUrl   ? t("lipSyncSection.resultUrlMissing")
                      : null;

                    /* Inline save — does not require a jobId */
                    function attachResult(withPlayer: boolean) {
                      if (!selectedScene || !resultUrl) return;
                      updateClipEdit(selectedScene.id, {
                        lipSyncUrl:            resultUrl,
                        lipSyncStatus:         "done",
                        /* Preserve the result's recorded provenance (canonicalized);
                           unrecorded stays null — never a fabricated route. */
                        lipSyncProvider:       resolveLipSyncProvenance(ce?.lipSyncProvider),
                        lipSyncCreatedAt:      ce?.lipSyncCreatedAt ?? new Date().toISOString(),
                        lipSyncError:          null,
                        lipSyncTimingMismatch: false,
                        useLipSync:            true,
                        ...(withPlayer ? { replaceUrl: resultUrl } : {}),
                      });
                      setApplyError(null);
                    }

                    return (
                      <div className="rounded-xl border border-green-500/30 bg-green-500/[0.05] px-3 py-3 space-y-2.5">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 text-green-400 shrink-0" />
                          <p className="text-[12px] font-bold text-green-300">{t("lipSyncSection.completedHeadline")}</p>
                        </div>
                        <p className="text-[10px] text-green-400/70 leading-snug">
                          {t("lipSyncSection.completedNote")}
                        </p>
                        {/* Item 191: the 0230 result_meta, stated plainly —
                            final dimensions + any resolution reduction. */}
                        {formatLipSyncResultMeta(ce?.lipSyncResultMeta) && (
                          <p className="text-[10px] text-green-300/90 leading-snug" data-testid="lipsync-result-meta">
                            {formatLipSyncResultMeta(ce?.lipSyncResultMeta)}
                          </p>
                        )}

                        {/* Action buttons */}
                        <div className="grid grid-cols-2 gap-2">
                          {/* Preview */}
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={!canPreview}
                              onClick={() => resultUrl && setPreviewModalUrl(resultUrl)}
                              className="flex items-center justify-center gap-1.5 py-2 rounded-lg border border-white/10 bg-white/[0.04] text-white/70 text-[11px] font-semibold hover:bg-white/10 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                            >
                              <Play className="h-3 w-3" /> {t("lipSyncSection.previewResultBtn")}
                            </button>
                            {!canPreview && <p className="text-[9px] text-red-400/70 text-center">{t("lipSyncSection.resultUrlMissing")}</p>}
                          </div>

                          {/* Use in Player */}
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={!canUse}
                              onClick={() => attachResult(true)}
                              className="flex items-center justify-center gap-1.5 py-2 rounded-lg border border-primary/30 bg-primary/[0.06] text-primary text-[11px] font-semibold hover:bg-primary/[0.12] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                            >
                              <CheckCircle2 className="h-3 w-3" /> {t("lipSyncSection.useInPlayerBtn")}
                            </button>
                            {!canUse && <p className="text-[9px] text-red-400/70 text-center">{disabledReason}</p>}
                          </div>

                          {/* Save to Scene */}
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={!canSave}
                              onClick={() => attachResult(false)}
                              className="flex items-center justify-center gap-1.5 py-2 rounded-lg border border-white/10 bg-white/[0.04] text-white/70 text-[11px] font-semibold hover:bg-white/10 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                            >
                              <Save className="h-3 w-3" /> {t("lipSyncSection.saveToSceneBtn")}
                            </button>
                            {!canSave && <p className="text-[9px] text-red-400/70 text-center">{disabledReason}</p>}
                          </div>

                          {/* Adjust Timing */}
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              onClick={() => fineTuneRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                              className="flex items-center justify-center gap-1.5 py-2 rounded-lg border border-white/10 bg-white/[0.04] text-white/60 text-[11px] font-semibold hover:bg-white/10 transition-colors"
                            >
                              <Sliders className="h-3 w-3" /> {t("lipSyncSection.adjustTimingBtn")}
                            </button>
                          </div>
                        </div>

                        {/* Force Attach */}
                        <button
                          type="button"
                          disabled={!canUse}
                          onClick={() => attachResult(true)}
                          className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-primary/50 bg-primary/[0.10] text-primary text-[11px] font-bold hover:bg-primary/[0.18] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t("lipSyncSection.forceAttachBtn")}
                        </button>
                        {!canUse && (
                          <p className="text-[9px] text-red-400/70 text-center -mt-1">{disabledReason}</p>
                        )}

                        {/* Debug panel */}
                        <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 space-y-1">
                          <p className="text-[9px] font-bold text-white/45 uppercase tracking-widest pb-0.5">
                            Completed Result Button Debug
                          </p>
                          <StatusRow label="selected scene"      value={selectedScene ? `yes — Scene ${selectedScene.sceneNumber}` : "no"} ok={!!selectedScene} />
                          <StatusRow label="result URL available" value={resultUrl ? "yes ✓" : "no — URL is null"} ok={!!resultUrl} />
                          <StatusRow label="job completed"        value={ce?.lipSyncStatus === "done" ? "yes ✓" : `no — status: ${ce?.lipSyncStatus ?? "none"}`} ok={ce?.lipSyncStatus === "done"} />
                          <StatusRow label="save button enabled"  value={canSave ? "yes" : `no — ${disabledReason}`} ok={canSave} />
                          <StatusRow label="use in player enabled" value={canUse ? "yes" : `no — ${disabledReason}`} ok={canUse} />
                          <StatusRow label="disabled reason"      value={disabledReason ?? "none — all enabled ✓"} ok={!disabledReason} />
                        </div>
                      </div>
                    );
                  })()}

                  {/* Processing job exists — check instead of resubmit */}
                  {!hasCompletedResult && hasProcessingJob && (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] px-3 py-3 space-y-2">
                      <div className="flex items-center gap-2">
                        <Loader2 className="h-4 w-4 text-amber-400 animate-spin shrink-0" />
                        <p className="text-[12px] font-bold text-amber-300">{t("lipSyncSection.processingHeadline")}</p>
                      </div>
                      <p className="text-[10px] text-amber-400 leading-snug">
                        {t("lipSyncSection.processingNote")}
                      </p>
                      <button
                        type="button"
                        onClick={() => void checkExistingJob()}
                        disabled={checkJobLoading}
                        className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.08] text-amber-400 text-[11px] font-semibold hover:bg-amber-500/[0.14] disabled:opacity-50 transition-colors"
                      >
                        {checkJobLoading
                          ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.checkingBtn")}</>
                          : <><RefreshCw className="h-3.5 w-3.5" /> {t("lipSyncSection.checkJobStatusBtn")}</>}
                      </button>
                    </div>
                  )}

                  {/* Main Auto AI button */}
                  {!hasCompletedResult && !hasProcessingJob && (
                    <button
                      type="button"
                      onClick={runAutoAi}
                      disabled={!selectedScene}
                      className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-primary text-black text-[12px] font-bold hover:opacity-90 active:opacity-80 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Radio className="h-4 w-4" />
                      {t("lipSyncSection.autoRunBtn")}
                    </button>
                  )}

                  {/* Auto Fine Tune — only when result exists */}
                  {hasCompletedResult && selectedScene && (
                    <div ref={fineTuneRef} className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5 space-y-2">
                      <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest">
                        {t("lipSyncSection.fineTuneHeading")}
                      </p>
                      <p className="text-[10px] text-white/40 leading-snug">
                        {t("lipSyncSection.fineTuneGuidePre")}<span className="text-white/60 font-semibold">{t("lipSyncSection.fineTuneLaterLabel")}</span>{t("lipSyncSection.fineTuneGuideMid")}<span className="text-white/60 font-semibold">{t("lipSyncSection.fineTuneEarlierLabel")}</span>{t("lipSyncSection.fineTuneGuidePost")}
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => selectedScene && updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: Math.max(-2, +(clipOffset - 0.05).toFixed(2)) })}
                          className="flex-1 py-2 rounded-lg border border-white/10 bg-white/[0.03] text-white/70 text-[11px] font-semibold hover:bg-white/5 transition-colors"
                        >
                          {t("lipSyncSection.fineTuneEarlierLabel")}
                        </button>
                        <button
                          type="button"
                          onClick={() => selectedScene && updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: Math.min(2, +(clipOffset + 0.05).toFixed(2)) })}
                          className="flex-1 py-2 rounded-lg border border-primary/30 bg-primary/[0.06] text-primary text-[11px] font-semibold hover:bg-primary/[0.12] transition-colors"
                        >
                          {t("lipSyncSection.fineTuneLaterLabel")}
                        </button>
                      </div>
                      {clipOffset !== 0 && (
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-white/40">
                            {t("lipSyncSection.currentOffsetLabel")}{" "}
                            <span className="text-primary font-semibold">
                              {clipOffset >= 0 ? "+" : ""}{clipOffset.toFixed(2)}s
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => selectedScene && updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: 0 })}
                            className="text-[10px] text-white/50 hover:text-white/60 transition-colors"
                          >
                            {t("lipSyncSection.resetZeroBtn")}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Apply to All Clips — wired to the same confirm flow
                      as the Apply card's Apply to All (Stack-200 item
                      188: this was a permanently-disabled duplicate of
                      that working control, with a stale rationale). */}
                  <button
                    type="button"
                    disabled={clipsWithFaces.length === 0 || (!demoMode && !audioReady)}
                    onClick={() => { setApplyError(null); setConfirmOpen("all"); }}
                    title={t("lipSyncSection.applyAllTitle")}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-white/10 bg-white/[0.03] text-white/60 text-[11px] font-bold hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    data-testid="btn-lip-sync-apply-all-auto"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    {t("lipSyncSection.applyAllClipsBtn")}
                  </button>

                </div>
              );
            })()}
          </EditorCard>

          {/* ── Apply / Preview / Save (manual controls) ── */}
          <EditorCard title={t("lipSyncSection.applyCardTitle")} icon={<Mic2 className="h-4 w-4" />}>
            <div className="space-y-3">

              {applyError && (
                <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-red-500/30 bg-red-500/[0.06] text-red-400 text-[11px] font-semibold">
                  <XCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{applyError}</span>
                </div>
              )}

              {/* Confirm dialog */}
              {confirmOpen && (() => {
                const timing = confirmOpen === "single" ? selectedTiming : null;
                const segmentDuration = timing?.durationSec ?? 0;
                const safeToSubmit    =
                  demoMode             ? true
                  : !providerConnected ? true
                  : !timing            ? true
                  : segmentDuration > PROVIDER_LIMIT_SEC ? false
                  : timingBlock        ? false
                  : true;

                return (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/[0.06] px-3 py-3 space-y-3">

                    {/* ── Warning header ── */}
                    {!demoMode && confirmOpen === "single" ? (
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                          <p className="text-[12px] font-bold text-amber-300">{t("lipSyncSection.paidConfirmTitle")}</p>
                        </div>
                        <p className="text-[11px] text-amber-400 leading-snug">
                          {t("lipSyncSection.paidConfirmSub")}
                        </p>
                      </div>
                    ) : (
                      <p className="text-[11px] text-white/70 font-semibold">
                        {demoMode
                          ? confirmOpen === "single"
                            ? t("lipSyncSection.demoSingleQuestion", { number: selectedScene?.sceneNumber ?? "—" })
                            : t("lipSyncSection.demoAllQuestion", { count: clipsWithFaces.length })
                          : t("lipSyncSection.applyAllQuestion", { count: clipsWithFaces.length })}
                      </p>
                    )}

                    {/* ── Job details — single scene only ── */}
                    {confirmOpen === "single" && selectedScene && !demoMode && (
                      <div className="rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                        <p className="text-[10px] font-bold text-white/35 uppercase tracking-widest pb-0.5">
                          {t("lipSyncSection.job_details")}
                        </p>
                        <StatusRow label="scene"               value={`Scene ${selectedScene.sceneNumber} — ${selectedSceneTitle}`} ok={null} />
                        <StatusRow label="audio start"         value={timing ? fmtSec(timing.startSec) : "—"} ok={null} />
                        <StatusRow label="audio end"           value={timing ? fmtSec(timing.endSec) : "—"} ok={null} />
                        <StatusRow label="audio offset"        value={audioOffset !== 0 ? `${audioOffset >= 0 ? "+" : ""}${audioOffset.toFixed(1)}s` : "none"} ok={null} />
                        <StatusRow label="audio segment"       value={timing ? `${timing.durationSec.toFixed(2)}s` : "—"} ok={timing ? (safeToSubmit ? true : false) : null} />
                        <StatusRow label="clip video duration" value={clipVideoDuration != null ? `${clipVideoDuration.toFixed(2)}s` : "—"} ok={null} />
                        <StatusRow label="timing match"        value={timingOk === null ? "checking…" : timingOk ? "yes ✓ (<0.25s diff)" : `no — diff ${timingDiff!.toFixed(2)}s`} ok={timingOk} />
                        <StatusRow label="audio source"        value={ls.audioSource === "vocals" ? "vocals only" : "full mix"} ok={null} />
                        <StatusRow label="engine"              value="Premium engine"                                   ok={null} />
                        <StatusRow label="provider limit"      value={`${PROVIDER_LIMIT_SEC}s`}                         ok={null} />
                        <div className="border-t border-white/10 my-1" />
                        <StatusRow label="existing saved job"  value={selectedClipEdit?.lipSyncJobId ? `yes — ${selectedClipEdit.lipSyncJobId.slice(0, 12)}…` : "none"} ok={selectedClipEdit?.lipSyncJobId ? false : null} />
                        <StatusRow label="last submitted"      value={fmtDate(selectedClipEdit?.lipSyncSubmittedAt ?? null)} ok={null} />
                      </div>
                    )}

                    {/* Over-limit warning */}
                    {!safeToSubmit && (
                      <div className="flex items-start gap-1.5 text-[10px] text-red-400/90 font-semibold">
                        <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                        {t("lipSyncSection.overLimitWarning", { seconds: segmentDuration.toFixed(1), limit: PROVIDER_LIMIT_SEC })}
                      </div>
                    )}

                    {demoMode ? (
                      <div className="flex items-center gap-1.5 text-[10px] text-blue-400/80">
                        <FlaskConical className="h-3 w-3 shrink-0" />
                        {t("lipSyncSection.demoNoChargeNote")}
                      </div>
                    ) : !providerConnected ? (
                      <p className="text-[10px] text-red-400/80 font-semibold">
                        {t("lipSyncSection.notConnectedWarning")}
                      </p>
                    ) : null}

                    {/* Corrected-job note when an existing result exists */}
                    {!demoMode && selectedClipEdit?.lipSyncUrl && confirmOpen === "single" && (
                      <div className="text-[10px] text-amber-400 font-semibold leading-snug">
                        {t("lipSyncSection.correctedJobNote")}
                      </div>
                    )}

                    {!demoMode && usingFullMix && ls.audioSource === "vocals" && (
                      <p className="text-[10px] text-amber-400">
                        {t("lipSyncSection.fullMixNote")}
                      </p>
                    )}

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmOpen(null)}
                        className="flex-1 py-2 rounded-lg border border-white/10 text-white/50 text-[11px] font-semibold hover:bg-white/[0.04] transition-colors"
                      >
                        {t("lipSyncSection.cancelBtn")}
                      </button>
                      <button
                        type="button"
                        disabled={!safeToSubmit || !providerConnected}
                        onClick={confirmOpen === "single" ? () => void applyToSelected() : () => void applyToAll()}
                        className="flex-1 py-2 rounded-lg bg-amber-500 text-black text-[11px] font-bold hover:bg-amber-400 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {demoMode ? t("lipSyncSection.runSimulationBtn") : t("lipSyncSection.submitPaidJobBtn")}
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* ── Job safety controls — always visible above Apply ── */}
              {!confirmOpen && selectedScene && (
                <div className="space-y-2 pt-1 border-t border-white/10">
                  {/* Banner */}
                  {selectedClipEdit?.lipSyncJobId ? (
                    <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] text-amber-400 text-[11px] font-semibold">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>{t("lipSyncSection.existingJobBanner")}</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-white/10 bg-white/[0.02] text-white/50 text-[10px] font-semibold">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      {t("lipSyncSection.noExistingJobBanner")}
                    </div>
                  )}

                  {/* ── Check job result detail panel ── */}
                  {(() => {
                    const cjr = checkJobResult;
                    if (!cjr || cjr.jobId !== selectedClipEdit?.lipSyncJobId) return null;
                    const submittedAt  = selectedClipEdit?.lipSyncSubmittedAt ?? null;
                    const submittedMs  = submittedAt ? new Date(submittedAt).getTime() : null;
                    const checkedMs    = new Date(cjr.checkedAt).getTime();
                    const elapsedMin   = submittedMs != null ? Math.round((checkedMs - submittedMs) / 60_000) : null;
                    const normalStatus = cjr.rawStatus.toLowerCase();
                    const isLongRun    = (elapsedMin ?? 0) > 10;
                    const isProcessing = normalStatus === "processing" || normalStatus === "pending";
                    const isCompleted  = normalStatus === "completed";
                    const isFailed     = normalStatus === "failed";
                    const isSaved      = !!cjr.outputUrl && selectedClipEdit?.lipSyncUrl === cjr.outputUrl;
                    const isInPlayer   = !!cjr.outputUrl && selectedClipEdit?.replaceUrl  === cjr.outputUrl;
                    return (
                      <div className={`rounded-xl border px-3 py-3 space-y-2.5 ${isCompleted ? "border-green-500/35 bg-green-500/[0.05]" : isFailed ? "border-red-500/30 bg-red-500/[0.04]" : "border-primary/20 bg-primary/[0.03]"}`}>

                        {/* ── Completed headline ── */}
                        {isCompleted && (
                          <div className="flex items-center gap-2">
                            <CheckCircle2 className="h-4 w-4 text-green-400 shrink-0" />
                            <p className="text-[12px] font-bold text-green-300">{t("lipSyncSection.lip_sync_result_ready")}</p>
                          </div>
                        )}

                        {!isCompleted && (
                          <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest">Last check result</p>
                        )}

                        {/* Status rows */}
                        <div className="space-y-1.5">
                          <StatusRow label="lip sync job ID"   value={cjr.jobId}                                                     ok={null} />
                          <StatusRow label="selected scene"    value={`Scene ${selectedScene.sceneNumber} — ${selectedSceneTitle}`}  ok={null} />
                          <StatusRow label="submitted"         value={fmtDate(submittedAt)}                                          ok={null} />
                          <StatusRow label="processing time"   value={elapsedMin != null ? `${elapsedMin} min` : "—"}                ok={isLongRun && isProcessing ? false : null} />
                          <StatusRow label="provider status"   value={cjr.rawStatus}                                                 ok={isCompleted ? true : isFailed ? false : null} />
                          <StatusRow label="checked at"        value={fmtDate(cjr.checkedAt)}                                        ok={null} />
                          {isCompleted && (
                            <>
                              <StatusRow label="result URL available" value="yes"                ok={true} />
                              <StatusRow label="saved to scene"       value={isSaved    ? "yes" : "no"} ok={isSaved    ? true : false} />
                              <StatusRow label="master player using"  value={isInPlayer ? "yes" : "no"} ok={isInPlayer ? true : false} />
                            </>
                          )}
                          {cjr.providerError && <StatusRow label="provider error" value={plainErrorText(cjr.providerError, "The lip sync service reported a failure.")} ok={false} />}
                        </div>

                        {/* ── Completed: not attached yet warning ── */}
                        {isCompleted && cjr.outputUrl && !isSaved && (
                          <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] text-amber-400 text-[10px] font-semibold leading-snug">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                            <span>{t("lipSyncSection.completed_result_found_but_not_attached_yet")}<br />
                              <span className="font-normal">{t("lipSyncSection.use_the_buttons_below_to_save_it_or")}</span>
                            </span>
                          </div>
                        )}

                        {/* ── Completed: 3 main action buttons ── */}
                        {isCompleted && cjr.outputUrl && (
                          <div className="space-y-2">
                            <button
                              type="button"
                              onClick={() => setPreviewModalUrl(cjr.outputUrl!)}
                              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-green-500/40 bg-green-500/[0.08] text-green-300 text-[11px] font-bold hover:bg-green-500/[0.15] transition-colors"
                            >
                              <Play className="h-3.5 w-3.5" /> {t("lipSyncSection.previewResultFullBtn")}
                            </button>
                            <button
                              type="button"
                              onClick={() => useResultInPlayer(cjr.jobId, cjr.outputUrl!, cjr.provider)}
                              disabled={isInPlayer}
                              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-primary/40 bg-primary/[0.08] text-primary text-[11px] font-bold hover:bg-primary/[0.15] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {isInPlayer ? t("lipSyncSection.masterUsingBtn") : t("lipSyncSection.useInMasterBtn")}
                            </button>
                            <button
                              type="button"
                              onClick={() => saveResultToScene(cjr.jobId, cjr.outputUrl!, cjr.provider)}
                              disabled={isSaved}
                              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-white/15 bg-white/[0.04] text-white/60 text-[11px] font-semibold hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              <Save className="h-3.5 w-3.5" />
                              {isSaved ? t("lipSyncSection.savedToSceneBtn") : t("lipSyncSection.saveToSceneFullBtn")}
                            </button>
                          </div>
                        )}

                        {/* Long-running warning */}
                        {isLongRun && isProcessing && (
                          <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] text-amber-400 text-[10px] font-semibold leading-snug">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                            <span>{t("lipSyncSection.this_lip_sync_job_is_taking_longer_than")}<br />
                              <span className="font-normal">{t("lipSyncSection.do_not_resubmit_yet_keep_checking_status")}</span>
                            </span>
                          </div>
                        )}

                        {/* Failure notice */}
                        {isFailed && (
                          <div className="flex items-start gap-2 px-2.5 py-2 rounded-lg border border-red-500/25 bg-red-500/[0.06] text-red-400 text-[10px] font-semibold leading-snug">
                            <XCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                            <span>{t("lipSyncSection.provider_returned_failure")}<br />
                              <span className="font-normal text-red-400/70">{t("lipSyncSection.do_not_retry_automatically_use_submit_new")}</span>
                            </span>
                          </div>
                        )}

                        {/* Utility buttons: always available */}
                        <div className="flex flex-wrap gap-2 pt-1 border-t border-white/[0.05]">
                          <button
                            type="button"
                            onClick={() => { void navigator.clipboard.writeText(cjr.jobId); }}
                            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] text-white/40 text-[10px] font-semibold hover:bg-white/5 transition-colors"
                          >
                            <Copy className="h-3 w-3" /> Copy Lip Sync Job ID
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {/* ── Lip Sync Audio Segment status ── */}
                  {selectedTiming && (
                    <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                      <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest pb-0.5">{t("lipSyncSection.lip_sync_audio_segment")}</p>
                      <StatusRow label="timeline scene start"   value={rawTiming ? fmtSec(rawTiming.startSec) : "—"} ok={null} />
                      <StatusRow label="target duration source" value={durationSource} ok={clipVideoDuration != null ? true : null} />
                      <StatusRow label="target lip sync dur."   value={`${targetDuration.toFixed(2)}s`} ok={clipVideoDuration != null ? true : null} />
                      <StatusRow label="audio segment duration" value={`${audioSegmentDuration.toFixed(2)}s`} ok={null} />
                      <StatusRow label="clip video duration"    value={clipVideoDuration != null ? `${clipVideoDuration.toFixed(2)}s` : "detecting…"} ok={clipVideoDuration != null ? true : null} />
                      <StatusRow label="durations match"        value={timingOk === null ? "checking…" : timingOk ? `yes ✓ (diff ${(timingDiff ?? 0).toFixed(2)}s)` : `no — diff ${(timingDiff ?? 0).toFixed(2)}s`} ok={timingOk} />
                      <StatusRow label="safe to submit"         value={timingOk === null ? "checking…" : timingOk ? "yes ✓" : "no — fix timing"} ok={timingOk} />
                    </div>
                  )}

                  {/* ── Audio segment offset controls ── */}
                  {selectedTiming && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-bold text-white/35 uppercase tracking-widest">{t("lipSyncSection.audioSegmentOffsetHeading")}</p>
                        <p className="text-[10px] font-bold text-white/50">{audioOffset >= 0 ? "+" : ""}{audioOffset.toFixed(1)}s</p>
                      </div>
                      <div className="flex gap-1">
                        {([-1.0, -0.5, 0, 0.5, 1.0] as const).map((v) => (
                          <button aria-pressed={audioOffset === v}
                            key={v}
                            type="button"
                            onClick={() => setAudioOffset(v)}
                            className={`flex-1 py-1.5 rounded-lg text-[10px] font-bold transition-colors ${
                              audioOffset === v
                                ? "bg-primary/20 border border-primary/50 text-primary"
                                : "border border-white/10 text-white/40 hover:bg-white/5"
                            }`}
                          >
                            {v > 0 ? `+${v}s` : `${v}s`}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setAudioOffset(audioOffset - 0.1)}
                          className="flex-1 py-1.5 rounded-lg border border-white/10 text-white/50 text-[10px] font-bold hover:bg-white/5 transition-colors"
                        >
                          −0.1s
                        </button>
                        <p className="flex-[2] text-center text-[10px] text-white/50 font-semibold">{t("lipSyncSection.fineAdjustLabel")}</p>
                        <button
                          type="button"
                          onClick={() => setAudioOffset(audioOffset + 0.1)}
                          className="flex-1 py-1.5 rounded-lg border border-white/10 text-white/50 text-[10px] font-bold hover:bg-white/5 transition-colors"
                        >
                          +0.1s
                        </button>
                      </div>
                    </div>
                  )}

                  {/* ── Preview Audio Segment + Validate Timing buttons ── */}
                  {selectedTiming && (
                    <div className="flex gap-2">
                      <button aria-pressed={isPreviewingAudio}
                        type="button"
                        onClick={previewAudioSegment}
                        disabled={!audioReady}
                        className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border text-[11px] font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                          isPreviewingAudio
                            ? "border-amber-500/40 bg-amber-500/[0.08] text-amber-300"
                            : "border-green-500/30 bg-green-500/[0.05] text-green-300 hover:bg-green-500/[0.10]"
                        }`}
                      >
                        {isPreviewingAudio
                          ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.stopPreviewBtn")}</>
                          : <><Play className="h-3.5 w-3.5" /> {t("lipSyncSection.previewAudioBtn")}</>}
                      </button>
                      <button aria-expanded={showTimingValidation}
                        type="button"
                        onClick={() => setShowTimingValidation(v => !v)}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-white/[0.02] text-white/50 text-[11px] font-semibold hover:bg-white/5 transition-colors"
                      >
                        <ScanSearch className="h-3.5 w-3.5" /> {t("lipSyncSection.validateTimingBtn")}
                      </button>
                    </div>
                  )}

                  {/* ── Timing validation panel ── */}
                  {showTimingValidation && selectedTiming && (
                    <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                      <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest pb-0.5">{t("lipSyncSection.timing_validation")}</p>
                      <StatusRow label="timeline scene start"  value={rawTiming ? fmtSec(rawTiming.startSec) : "—"} ok={null} />
                      <StatusRow label="audio offset"          value={audioOffset !== 0 ? `${audioOffset >= 0 ? "+" : ""}${audioOffset.toFixed(1)}s` : "none"} ok={null} />
                      <StatusRow label="audio starts at"       value={fmtSec(selectedTiming.startSec)} ok={null} />
                      <StatusRow label="audio ends at"         value={fmtSec(selectedTiming.endSec)} ok={null} />
                      <StatusRow label="clip video duration"   value={clipVideoDuration != null ? `${clipVideoDuration.toFixed(3)}s` : "detecting…"} ok={null} />
                      <StatusRow label="audio segment duration" value={`${audioSegmentDuration.toFixed(3)}s`} ok={null} />
                      <StatusRow label="difference"            value={timingDiff != null ? `${timingDiff.toFixed(3)}s` : "—"} ok={timingOk} />
                      <StatusRow label="safe to submit"        value={timingOk === null ? "checking…" : timingOk ? "yes ✓" : `no — diff ≥ 0.25s`} ok={timingOk} />
                    </div>
                  )}

                  {/* ── Rebuild from real clip duration ── */}
                  {selectedTiming && (
                    <button
                      type="button"
                      onClick={rebuildFromRealClipDuration}
                      className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-white/10 bg-white/[0.02] text-white/50 text-[11px] font-semibold hover:bg-white/5 transition-colors"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${clipVideoDuration === null && selectedScene?.demoClipUrl ? "animate-spin" : ""}`} />
                      {clipVideoDuration !== null
                        ? t("lipSyncSection.rebuildUsingBtn", { seconds: clipVideoDuration.toFixed(2) })
                        : t("lipSyncSection.rebuildBtn")}
                    </button>
                  )}

                  {/* ── Timing mismatch error — blocks submit ── */}
                  {timingBlock && (
                    <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-red-500/30 bg-red-500/[0.06] text-red-400 text-[11px] font-semibold">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>
                        {t("lipSyncSection.timingMismatchError", { segment: audioSegmentDuration.toFixed(2), clip: (clipVideoDuration ?? 0).toFixed(2) })}
                      </span>
                    </div>
                  )}

                  {/* ── Lip Sync Job Safety status ── */}
                  <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                    <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest pb-0.5">{t("lipSyncSection.lip_sync_job_safety")}</p>
                    <StatusRow label="selected scene"          value={`Scene ${selectedScene.sceneNumber} — ${selectedSceneTitle}`}                                               ok={null} />
                    <StatusRow label="clip duration"           value={selectedTiming ? `${selectedTiming.durationSec.toFixed(1)}s` : "—"}                                         ok={null} />
                    <StatusRow label="existing job id"         value={selectedClipEdit?.lipSyncJobId ? `yes — ${selectedClipEdit.lipSyncJobId.slice(0, 12)}…` : "none"}           ok={selectedClipEdit?.lipSyncJobId ? false : true} />
                    <StatusRow label="will submit new paid job" value={selectedClipEdit?.lipSyncStatus === "processing" ? "no — job already running" : "yes — uses Visual Bucs"}      ok={selectedClipEdit?.lipSyncStatus === "processing" ? true : null} />
                    <StatusRow label="job id saved after submit" value="yes — always saved immediately"                                                                            ok={true} />
                    <StatusRow label="timeout will not resubmit" value="yes — stays processing, not failed"                                                                       ok={true} />
                  </div>

                  {/* Check + Stop row */}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void checkExistingJob()}
                      disabled={!selectedClipEdit?.lipSyncJobId || checkJobLoading}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border border-primary/30 bg-primary/[0.06] text-primary text-[11px] font-semibold hover:bg-primary/[0.12] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                    >
                      {checkJobLoading
                        ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.checkingBtn")}</>
                        : <><RefreshCw className="h-3.5 w-3.5" /> {t("lipSyncSection.checkJobStatusBtn")}</>}
                    </button>
                    <button
                      type="button"
                      onClick={() => stopTrackingJob(selectedScene.id)}
                      disabled={!selectedClipEdit?.lipSyncJobId}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border border-red-500/20 bg-red-500/[0.04] text-red-400/70 text-[11px] font-semibold hover:bg-red-500/[0.08] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                    >
                      <X className="h-3.5 w-3.5" /> {t("lipSyncSection.stopTrackingBtn")}
                    </button>
                  </div>

                  {/* Submit new job */}
                  <button
                    type="button"
                    disabled={!clipAttached || (!demoMode && !audioReady) || selectedClipEdit?.lipSyncStatus === "processing" || timingBlock}
                    onClick={() => { setApplyError(null); setConfirmOpen("single"); }}
                    className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border text-[11px] font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                      demoMode
                        ? "border-blue-500/30 bg-blue-500/[0.06] text-blue-400 hover:bg-blue-500/[0.12]"
                        : "border-primary/40 bg-primary/[0.08] text-primary hover:bg-primary/[0.15]"
                    }`}
                    data-testid="btn-lip-sync-apply-selected"
                  >
                    {selectedClipEdit?.lipSyncStatus === "processing"
                      ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.processingSubmitBtn")}</>
                      : demoMode
                        ? <><FlaskConical className="h-3.5 w-3.5" /> {t("lipSyncSection.simulateSceneBtn", { number: selectedScene.sceneNumber })}</>
                        : <><Mic2 className="h-3.5 w-3.5" /> {t("lipSyncSection.submitNewJobBtn")}</>}
                  </button>
                </div>
              )}

              {/* Apply to all */}
              {!confirmOpen && !processState?.running && (
                <button
                  type="button"
                  disabled={clipsWithFaces.length === 0 || (!demoMode && !audioReady)}
                  onClick={() => { setApplyError(null); setConfirmOpen("all"); }}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-white/10 bg-white/[0.03] text-white/60 text-[11px] font-bold hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  data-testid="btn-lip-sync-apply-all"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  {demoMode ? t("lipSyncSection.simulateAllBtn", { count: clipsWithFaces.length }) : t("lipSyncSection.applyToAllBtn", { count: clipsWithFaces.length })}
                </button>
              )}

              {/* Progress bar */}
              {processState?.running && (
                <div className={`rounded-xl border px-3 py-3 space-y-2 ${
                  demoMode ? "border-blue-500/20 bg-blue-500/[0.04]" : "border-primary/20 bg-primary/[0.04]"
                }`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[11px] font-bold ${demoMode ? "text-blue-400" : "text-primary"}`}>
                      {demoMode ? t("lipSyncSection.progressSimulating", { current: processState.current, total: processState.total }) : t("lipSyncSection.progressRunning", { current: processState.current, total: processState.total })}
                    </span>
                    <button
                      type="button"
                      onClick={cancelAll}
                      className="flex items-center gap-1 text-[10px] text-white/40 hover:text-red-400 transition-colors"
                    >
                      <X className="h-3 w-3" /> {t("lipSyncSection.cancelBtn")}
                    </button>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-primary rounded-full transition-all duration-300"
                      style={{ width: `${(processState.current / processState.total) * 100}%` }}
                    />
                  </div>
                  {processState.lastError && (
                    <p className="text-[10px] text-red-400/80 truncate">{processState.lastError}</p>
                  )}
                </div>
              )}
              {processState && !processState.running && (
                <div className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-[11px] font-semibold ${
                  processState.cancelled
                    ? "border-amber-500/30 bg-amber-500/[0.06] text-amber-400"
                    : demoMode
                      ? "border-blue-500/30 bg-blue-500/[0.06] text-blue-400"
                      : "border-green-500/30 bg-green-500/[0.06] text-green-400"
                }`}>
                  {processState.cancelled
                    ? <><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {t("lipSyncSection.cancelledBanner", { current: processState.current, total: processState.total })}</>
                    : demoMode
                      ? <><FlaskConical className="h-3.5 w-3.5 shrink-0" /> {t("lipSyncSection.demoCompleteBanner", { total: processState.total })}</>
                      : <><CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> {t("lipSyncSection.doneBanner", { total: processState.total })}</>}
                  <button
                    type="button"
                    aria-label={t("lipSyncSection.dismissAria")}
                    onClick={() => setProcessState(null)}
                    className="ml-auto text-white/50 hover:text-white/60"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          </EditorCard>

          {/* ── Result for selected clip ── */}
          {selectedScene && selectedClipEdit && (
            <EditorCard title={t("lipSyncSection.resultCardTitle")} icon={<Save className="h-4 w-4" />}>
              <div className="space-y-3">

                {/* ── Lip Sync Save Status table ── */}
                <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                  <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest pb-0.5">{t("lipSyncSection.lip_sync_save_status")}</p>
                  <StatusRow label="selected scene"           value={`Scene ${selectedScene.sceneNumber} — ${selectedSceneTitle}`}          ok={null} />
                  <StatusRow label="completed result URL"     value={selectedClipEdit.lipSyncUrl ? "yes ✓" : "none"}                        ok={!!selectedClipEdit.lipSyncUrl} />
                  <StatusRow label="saved to clip"            value={selectedClipEdit.lipSyncStatus === "done" ? "yes ✓" : "no"}            ok={selectedClipEdit.lipSyncStatus === "done"} />
                  <StatusRow label="useLipSync"               value={selectedClipEdit.useLipSync ? "on" : "off"}                            ok={selectedClipEdit.useLipSync ? true : null} />
                  <StatusRow label="master player using"      value={selectedClipEdit.useLipSync && selectedClipEdit.lipSyncStatus === "done" ? "lip sync ✓" : "original clip"}  ok={selectedClipEdit.useLipSync && selectedClipEdit.lipSyncStatus === "done" ? true : null} />
                  <StatusRow label="timeline badge"           value={selectedClipEdit.lipSyncStatus === "done" ? "LS✓ visible" : "not shown"} ok={selectedClipEdit.lipSyncStatus === "done"} />
                  <StatusRow label="current offset"           value={`${(selectedClipEdit.lipSyncOffsetSeconds ?? 0) >= 0 ? "+" : ""}${(selectedClipEdit.lipSyncOffsetSeconds ?? 0).toFixed(2)}s`} ok={null} />
                  <StatusRow label="offset active"            value={selectedClipEdit.useLipSync && selectedClipEdit.lipSyncStatus === "done" && (selectedClipEdit.lipSyncOffsetSeconds ?? 0) !== 0 ? "yes ✓" : (selectedClipEdit.lipSyncOffsetSeconds ?? 0) !== 0 ? "saved, enable useLipSync" : "none (0.00s)"} ok={(selectedClipEdit.lipSyncOffsetSeconds ?? 0) !== 0 && selectedClipEdit.useLipSync ? true : null} />
                  <StatusRow label="persisted after refresh"  value="yes — stored in browser"                                               ok={true} />
                  {selectedClipEdit.lipSyncError && selectedClipEdit.lipSyncStatus !== "done" && (
                    <StatusRow label="last error" value={selectedClipEdit.lipSyncError} ok={false} />
                  )}
                </div>

                {/* ── Timing mismatch warning on stored result ── */}
                {selectedClipEdit.lipSyncTimingMismatch && selectedClipEdit.lipSyncUrl && (
                  <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] text-amber-400 text-[11px] font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>
                      {t("lipSyncSection.resultTimingMismatch")}
                    </span>
                  </div>
                )}

                {/* ── Use Lip Sync toggle ── */}
                {selectedClipEdit.lipSyncUrl && (
                  <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl border border-white/[0.07] bg-white/[0.02]">
                    <div className="space-y-0.5">
                      <p className="text-[11px] font-semibold text-white/70">{t("lipSyncSection.useResultLabel")}</p>
                      <p className="text-[10px] text-white/35">
                        {selectedClipEdit.useLipSync
                          ? t("lipSyncSection.useResultOnNote")
                          : t("lipSyncSection.useResultOffNote")}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selectedClipEdit.useLipSync}
                      aria-label={t("lipSyncSection.useResultLabel")}
                      onClick={() => selectedClipEdit.useLipSync ? detachFromPlayer() : attachStoredResult()}
                      className={`relative shrink-0 w-10 h-5 rounded-full transition-colors ${selectedClipEdit.useLipSync ? "bg-green-500" : "bg-white/10"}`}
                    >
                      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${selectedClipEdit.useLipSync ? "translate-x-5" : "translate-x-0.5"}`} />
                    </button>
                  </div>
                )}

                {/* ── Lip Sync Playback Offset ── */}
                {selectedClipEdit.lipSyncUrl && (
                  <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <p className="text-[11px] font-semibold text-white/70">{t("lipSyncSection.playbackOffsetTitle")}</p>
                        <p className="text-[10px] text-white/35">
                          {t("lipSyncSection.playbackOffsetSub")}
                        </p>
                      </div>
                      <span className={`text-[13px] font-black tabular-nums shrink-0 ${(selectedClipEdit.lipSyncOffsetSeconds ?? 0) !== 0 ? "text-primary" : "text-white/50"}`}>
                        {(selectedClipEdit.lipSyncOffsetSeconds ?? 0) >= 0 ? "+" : ""}
                        {(selectedClipEdit.lipSyncOffsetSeconds ?? 0).toFixed(2)}s
                      </span>
                    </div>
                    {/* Step buttons */}
                    <div className="grid grid-cols-2 gap-1.5">
                      {([
                        { labelKey: "lipSyncSection.stepEarlier010", delta: -0.10 },
                        { labelKey: "lipSyncSection.stepLater010",   delta: +0.10 },
                        { labelKey: "lipSyncSection.fineTuneEarlierLabel", delta: -0.05 },
                        { labelKey: "lipSyncSection.fineTuneLaterLabel",   delta: +0.05 },
                      ] as const).map(({ labelKey, delta }) => (
                        <button
                          key={labelKey}
                          type="button"
                          onClick={() => {
                            const cur = selectedClipEdit.lipSyncOffsetSeconds ?? 0;
                            const next = Math.round((cur + delta) * 100) / 100;
                            updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: next });
                          }}
                          className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-white/60 text-[10px] font-semibold hover:bg-white/10 hover:text-white/80 transition-colors"
                        >
                          {t(labelKey)}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: 0 })}
                      disabled={(selectedClipEdit.lipSyncOffsetSeconds ?? 0) === 0}
                      className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-xl border border-white/10 bg-white/[0.02] text-white/35 text-[10px] font-semibold hover:bg-white/5 hover:text-white/60 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                    >
                      {t("lipSyncSection.resetZeroBtn")}
                    </button>
                    <p className="text-[9px] text-white/45 leading-relaxed">
                      {t("lipSyncSection.playbackOffsetNote")}
                    </p>
                  </div>
                )}

                {/* ══════════════════════════════════════════════════════
                    AUTO AI LIP SYNC TIMING
                    Placed directly between the offset controls and the
                    preview button so it's immediately visible.
                ════════════════════════════════════════════════════════ */}
                {selectedClipEdit.lipSyncUrl && (() => {
                  const curOffset = selectedClipEdit.lipSyncOffsetSeconds ?? 0;
                  const fmtOff    = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}s`;
                  /* Buttons are enabled when there is a scene + a lip sync result URL */
                  const canAdjust = !!selectedScene && !!selectedClipEdit.lipSyncUrl;
                  const disabledReason = !selectedScene
                    ? t("lipSyncSection.noSceneSelected")
                    : !selectedClipEdit.lipSyncUrl
                    ? t("lipSyncSection.noResultUrlReason")
                    : null;

                  /** Apply a nudged offset: save to clip, update fixLog. */
                  const applyOffset = (label: string, next: number) => {
                    const rounded = Math.round(next * 100) / 100;
                    if (selectedScene) {
                      updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: rounded });
                    }
                    setFixLog({
                      label,
                      prevOffset: curOffset,
                      newOffset: rounded,
                      saved: !!selectedScene,
                      masterUpdated: !!selectedScene,
                    });
                  };

                  return (
                    <div className="rounded-xl border border-violet-500/30 bg-violet-500/[0.04] px-3 py-3 space-y-3">

                      {/* ── Header ── */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Sliders className="h-3.5 w-3.5 text-violet-400" />
                          <p className="text-[11px] font-black text-white/85 uppercase tracking-widest">
                            {t("lipSyncSection.autoTimingHeading")}
                          </p>
                        </div>
                        {timingLocked && (
                          <span className="text-[9px] font-bold text-green-400 bg-green-500/10 border border-green-500/20 px-2 py-0.5 rounded-full">
                            {t("lipSyncSection.lockedBadge")}
                          </span>
                        )}
                      </div>

                      {/* ── Safety note ── */}
                      <p className={`text-[9px] ${isLight ? "text-violet-800" : "text-violet-300/60"} leading-relaxed rounded-lg bg-violet-500/[0.06] px-2.5 py-1.5`}>
                        {t("lipSyncSection.autoTimingSafetyNote")}
                      </p>

                      {/* ── Click feedback message ── */}
                      {fixLog && (
                        <div className="rounded-lg bg-white/[0.04] border border-white/[0.08] px-3 py-2">
                          <p className="text-[10px] font-bold text-white/80">{fixLog.label}</p>
                          <p className="text-[9px] text-white/40 mt-0.5">
                            {fmtOff(fixLog.prevOffset)} → {fmtOff(fixLog.newOffset)}
                          </p>
                        </div>
                      )}

                      {/* ── Status / debug table ── */}
                      <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                        <p className="text-[9px] font-bold text-white/45 uppercase tracking-widest pb-0.5">
                          {t("lipSyncSection.autoTimingHeading")}
                        </p>
                        {([
                          ["selected scene",
                           selectedScene?.section ?? selectedScene?.clipId ?? "—", null],
                          ["button clicked",      fixLog?.label       ?? "—",      null],
                          ["previous offset",     fixLog ? fmtOff(fixLog.prevOffset) : "—", null],
                          ["new offset",          fixLog ? fmtOff(fixLog.newOffset)  : "—", null],
                          ["offset saved",        fixLog ? (fixLog.saved ? "yes ✓" : "no") : "—",
                           fixLog ? fixLog.saved : null],
                          ["master player updated", fixLog ? (fixLog.masterUpdated ? "yes ✓" : "no") : "—",
                           fixLog ? fixLog.masterUpdated : null],
                          ["no lip sync job submitted", "yes ✓", true],
                        ] as [string, string, boolean | null][]).map(([label, val, ok]) => (
                          <div key={label} className="flex items-center justify-between gap-2 text-[11px] font-mono">
                            <span className="text-white/40">{label}</span>
                            <span className={`font-bold text-right ${ok === null ? "text-white/60" : ok ? "text-green-400" : "text-red-400"}`}>{val}</span>
                          </div>
                        ))}
                      </div>

                      {/* ── Active guided-mode indicator (Auto Fix is running) ── */}
                      {autoFixActive && (
                        <div className="rounded-lg bg-violet-500/[0.10] border border-violet-500/25 px-3 py-2 text-center">
                          <p className={`text-[10px] font-bold ${isLight ? "text-violet-800" : "text-violet-300"}`}>
                            {t("lipSyncSection.autoFixActiveNote", { offset: fmtOff(curOffset) })}
                          </p>
                          <p className={`text-[9px] ${isLight ? "text-violet-800" : "text-violet-300/60"} mt-0.5`}>
                            {t("lipSyncSection.autoFixGuideNote")}
                          </p>
                        </div>
                      )}

                      {/* ── Button 1: Auto Fix Lip Sync Timing ── */}
                      <button
                        type="button"
                        onClick={() => {
                          /* Snap to the preset closest to the current offset, then enter guided mode */
                          const cur = selectedClipEdit.lipSyncOffsetSeconds ?? 0;
                          const closestIdx = AUTO_FIX_OFFSETS.reduce(
                            (best, v, i) =>
                              Math.abs(v - cur) < Math.abs((AUTO_FIX_OFFSETS[best] ?? 0) - cur)
                                ? i : best,
                            5,
                          );
                          setAutoFixIdx(closestIdx);
                          setAutoFixActive(true);
                          setTimingLocked(false);
                          setFixLog(null);
                        }}
                        className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-violet-500/40 bg-violet-500/[0.08] text-violet-300 text-[11px] font-bold hover:bg-violet-500/[0.16] transition-colors"
                      >
                        <Sliders className="h-3.5 w-3.5" />
                        {autoFixActive ? t("lipSyncSection.restartAutoFixBtn") : t("lipSyncSection.autoFixBtn")}
                      </button>

                      {/* ── Buttons 2-4: Mouth Early / Mouth Late / Looks Correct ── */}
                      <div className="grid grid-cols-3 gap-1.5">

                        {/* Mouth Early: mouth moves before audio → delay video by +0.05s */}
                        <button
                          type="button"
                          disabled={!canAdjust}
                          title={disabledReason ?? t("lipSyncSection.mouthEarlyTitle")}
                          onClick={() => applyOffset(
                            t("lipSyncSection.fixLogMouthEarly", { offset: fmtOff(Math.round((curOffset + 0.05) * 100) / 100) }),
                            curOffset + 0.05,
                          )}
                          className="flex items-center justify-center py-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.05] text-amber-400 text-[10px] font-semibold hover:bg-amber-500/[0.12] hover:text-amber-300 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                          {t("lipSyncSection.mouthEarlyBtn")}
                        </button>

                        {/* Mouth Late: mouth moves after audio → advance video by −0.05s */}
                        <button
                          type="button"
                          disabled={!canAdjust}
                          title={disabledReason ?? t("lipSyncSection.mouthLateTitle")}
                          onClick={() => applyOffset(
                            t("lipSyncSection.fixLogMouthLate", { offset: fmtOff(Math.round((curOffset - 0.05) * 100) / 100) }),
                            curOffset - 0.05,
                          )}
                          className="flex items-center justify-center py-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.05] text-amber-400 text-[10px] font-semibold hover:bg-amber-500/[0.12] hover:text-amber-300 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                          {t("lipSyncSection.mouthLateBtn")}
                        </button>

                        {/* Looks Correct: mark as reviewed, lock timing */}
                        <button
                          type="button"
                          disabled={!canAdjust}
                          title={disabledReason ?? t("lipSyncSection.looksCorrectTitle")}
                          onClick={() => {
                            setAutoFixActive(false);
                            setTimingLocked(true);
                            setFixLog((prev) => prev
                              ? { ...prev, label: t("lipSyncSection.fixLogLooksCorrect") }
                              : { label: t("lipSyncSection.fixLogLooksCorrect"), prevOffset: curOffset, newOffset: curOffset, saved: true, masterUpdated: true }
                            );
                          }}
                          className="flex items-center justify-center py-2 rounded-xl border border-green-500/30 bg-green-500/[0.05] text-green-400/80 text-[10px] font-semibold hover:bg-green-500/[0.12] hover:text-green-300 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                          {t("lipSyncSection.looksCorrectBtn")}
                        </button>
                      </div>

                      {/* Disabled reason hint */}
                      {disabledReason && (
                        <p className="text-[9px] text-red-400/70 text-center">
                          {t("lipSyncSection.buttonsDisabledPrefix", { reason: disabledReason })}
                        </p>
                      )}

                      {/* ── Buttons 5-6: Lock This Timing / Reset Timing Calibration ── */}
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={!canAdjust || timingLocked}
                          title={!canAdjust ? disabledReason ?? "" : timingLocked ? t("lipSyncSection.alreadyLockedTitle") : t("lipSyncSection.lockTimingTitle")}
                          onClick={() => {
                            if (!selectedScene) return;
                            /* Lock: save offset + activate useLipSync */
                            updateClipEdit(selectedScene.id, { useLipSync: true });
                            setAutoFixActive(false);
                            setTimingLocked(true);
                            setFixLog({ label: t("lipSyncSection.fixLogLocked"), prevOffset: curOffset, newOffset: curOffset, saved: true, masterUpdated: true });
                          }}
                          className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-green-500/35 bg-green-500/[0.06] text-green-400 text-[10px] font-bold hover:bg-green-500/[0.14] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <ShieldCheck className="h-3 w-3" /> {t("lipSyncSection.lockTimingBtn")}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAutoFixActive(false);
                            setTimingLocked(false);
                            setAutoFixIdx(5);
                            setFixLog(null);
                            if (selectedScene) {
                              updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: 0 });
                            }
                          }}
                          className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-white/[0.03] text-white/50 text-[10px] font-bold hover:bg-white/10 hover:text-white/70 transition-colors"
                        >
                          <RefreshCw className="h-3 w-3" /> {t("lipSyncSection.resetTimingBtn")}
                        </button>
                      </div>

                    </div>
                  );
                })()}

                {/* ── Preview + action buttons when result is available ── */}
                {selectedClipEdit.lipSyncUrl && (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setPreviewModalUrl(selectedClipEdit.lipSyncUrl!)}
                      className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-green-500/35 bg-green-500/[0.07] text-green-300 text-[11px] font-bold hover:bg-green-500/[0.14] transition-colors"
                    >
                      <Play className="h-3.5 w-3.5" /> {t("lipSyncSection.previewResultFullBtn")}
                    </button>
                    <button
                      type="button"
                      onClick={attachStoredResult}
                      disabled={selectedClipEdit.useLipSync}
                      className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-primary/40 bg-primary/[0.07] text-primary text-[11px] font-bold hover:bg-primary/[0.14] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {selectedClipEdit.useLipSync ? t("lipSyncSection.masterUsingBtn") : t("lipSyncSection.useInMasterBtn")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!selectedClipEdit.lipSyncStatus || selectedClipEdit.lipSyncStatus !== "done") {
                          /* not yet saved — save it first */
                          if (selectedClipEdit.lipSyncUrl && selectedClipEdit.lipSyncJobId) {
                            saveResultToScene(selectedClipEdit.lipSyncJobId, selectedClipEdit.lipSyncUrl);
                          }
                        }
                      }}
                      disabled={selectedClipEdit.lipSyncStatus === "done"}
                      className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-white/15 bg-white/[0.04] text-white/60 text-[11px] font-semibold hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {selectedClipEdit.lipSyncStatus === "done" ? t("lipSyncSection.savedToSceneBtn") : t("lipSyncSection.saveToSceneFullBtn")}
                    </button>
                    <button
                      type="button"
                      onClick={() => clearLipSync(selectedScene.id)}
                      className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl border border-red-500/20 bg-red-500/[0.04] text-red-400/70 text-[11px] font-semibold hover:bg-red-500/[0.08] transition-colors"
                    >
                      <RefreshCw className="h-3 w-3" /> {t("lipSyncSection.clearResultBtn")}
                    </button>
                  </div>
                )}

                {/* ── Processing: check/stop controls ── */}
                {selectedClipEdit.lipSyncStatus === "processing" && selectedClipEdit.lipSyncJobId && (
                  <div className="space-y-2">
                    <div className="flex items-start gap-1.5 px-3 py-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.04] text-amber-400 text-[10px] font-semibold">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin mt-0.5" />
                      <span>{t("lipSyncSection.jobProcessingNote")}</span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void checkExistingJob()}
                        disabled={checkJobLoading}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border border-primary/30 bg-primary/[0.06] text-primary text-[11px] font-semibold hover:bg-primary/[0.12] disabled:opacity-40 transition-colors"
                      >
                        {checkJobLoading
                          ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.checkingBtn")}</>
                          : <><RefreshCw className="h-3.5 w-3.5" /> {t("lipSyncSection.checkJobStatusBtn")}</>}
                      </button>
                      <button
                        type="button"
                        onClick={() => stopTrackingJob(selectedScene.id)}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border border-red-500/20 bg-red-500/[0.04] text-red-400/70 text-[11px] font-semibold hover:bg-red-500/[0.08] transition-colors"
                      >
                        <X className="h-3.5 w-3.5" /> {t("lipSyncSection.stopTrackingBtn")}
                      </button>
                    </div>
                  </div>
                )}

                {/* Demo run result */}
                {demoRunSet.has(selectedScene.id) && !selectedClipEdit.lipSyncUrl && (
                  <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-blue-500/30 bg-blue-500/[0.06] text-blue-400 text-[11px] font-semibold">
                    <FlaskConical className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{t("lipSyncSection.demoCompleteNote")}<br />
                      <span className="font-normal text-blue-400/70">{t("lipSyncSection.demoCompleteSub")}</span>
                    </span>
                  </div>
                )}
              </div>
            </EditorCard>
          )}

          {/* ── Smart Lip Sync Doctor ── */}
          <EditorCard title={t("lipSyncSection.doctorTitle")} icon={<Sliders className="h-4 w-4 text-primary" />}>
            {(() => {
              const ce         = selectedClipEdit;
              const hasResult  = !!ce?.lipSyncUrl;
              const prevOff    = ce?.lipSyncAudioOffset   ?? 0;
              const expOff     = ce?.lipSyncOffsetSeconds ?? 0;
              const totalOff   = prevOff + expOff;
              const fmtOff2    = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}s`;
              const canAdjust  = !!selectedScene && hasResult;

              /* colour pill based on issue */
              const issueColor = !doctorResult ? "text-white/40"
                : doctorResult.issue === "perfect"              ? "text-green-400"
                : doctorResult.issue === "no-result"            ? "text-white/40"
                : doctorResult.issue === "low-confidence"       ? "text-amber-400"
                : "text-red-400";

              const confBar = doctorResult
                ? Math.round(doctorResult.confidence)
                : 0;

              return (
                <div className="space-y-3">

                  {/* ── Automation status: export matches master player ── */}
                  {autoSyncStatus !== "idle" && (
                    <div className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-[11px] font-bold ${
                      autoSyncStatus === "checking" ? "border-white/10 bg-white/[0.03] text-white/50"
                      : autoSyncStatus === "synced" ? "border-green-500/25 bg-green-500/[0.06] text-green-400"
                      : autoSyncStatus === "auto-fixed" ? "border-green-500/25 bg-green-500/[0.06] text-green-400"
                      : "border-amber-500/25 bg-amber-500/[0.06] text-amber-400"
                    }`}>
                      {autoSyncStatus === "checking" && (
                        <><span className="h-3 w-3 rounded-full border-2 border-white/20 border-t-white/60 animate-spin shrink-0" /> {t("lipSyncSection.autoCheckingBanner")}</>
                      )}
                      {autoSyncStatus === "synced" && (
                        <><CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> {t("lipSyncSection.syncedBanner")}</>
                      )}
                      {autoSyncStatus === "auto-fixed" && (
                        <><CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> {t("lipSyncSection.autoFixedBanner")}</>
                      )}
                      {autoSyncStatus === "needs-manual" && (
                        <>{t("lipSyncSection.needsManualBanner")}</>
                      )}
                    </div>
                  )}

                  {/* Live offset summary */}
                  <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                    <p className="text-[10px] font-bold text-white/45 uppercase tracking-widest pb-0.5">{t("lipSyncSection.current_offset_snapshot")}</p>
                    <StatusRow label="preview audio offset"   value={prevOff  !== 0 ? fmtOff2(prevOff)  : "none"} ok={null} />
                    <StatusRow label="export fine-tune offset" value={expOff   !== 0 ? fmtOff2(expOff)   : "none"} ok={null} />
                    <StatusRow label="total export offset"    value={totalOff !== 0 ? fmtOff2(totalOff) : "none (0s)"} ok={null} />
                    <StatusRow label="lip sync result"        value={hasResult ? "present ✓" : "none"}     ok={hasResult ? true : null} />
                    <StatusRow label="master player using"    value={ce?.useLipSync ? "lip sync ✓" : "original clip"} ok={ce?.useLipSync ? true : null} />
                  </div>

                  {/* Analyze buttons */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={doctorAnalyzing || !hasResult}
                      onClick={() => handleDoctorAnalyze("timing")}
                      className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-primary/30 bg-primary/[0.06] text-primary text-[10px] font-bold hover:bg-primary/[0.14] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      {doctorAnalyzing && doctorResult?.mode === "timing"
                        ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.analyzingBtn")}</>
                        : <><ShieldCheck className="h-3.5 w-3.5" /> {t("lipSyncSection.analyzeTimingBtn")}</>}
                    </button>
                    <button
                      type="button"
                      disabled={doctorAnalyzing || !hasResult}
                      onClick={() => handleDoctorAnalyze("export")}
                      className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-primary/30 bg-primary/[0.06] text-primary text-[10px] font-bold hover:bg-primary/[0.14] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      {doctorAnalyzing && doctorResult?.mode === "export"
                        ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("lipSyncSection.analyzingBtn")}</>
                        : <><ScanSearch className="h-3.5 w-3.5" /> {t("lipSyncSection.analyzeExportBtn")}</>}
                    </button>
                  </div>
                  {!hasResult && (
                    <p className="text-[10px] text-white/50 text-center">{t("lipSyncSection.runAutoFirstNote")}</p>
                  )}

                  {/* Detection result */}
                  {doctorResult && (
                    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[10px] font-bold text-white/45 uppercase tracking-widest">
                          {doctorResult.mode === "timing" ? t("lipSyncSection.timingAnalysisLabel") : t("lipSyncSection.exportAnalysisLabel")}
                          {" · "}{doctorResult.analyzedAt}
                        </p>
                        {autoFixApplied && (
                          <span className="text-[9px] text-green-400 font-bold">{t("lipSyncSection.autoFixAppliedBadge")}</span>
                        )}
                      </div>

                      {/* Issue label + confidence */}
                      <div className="flex items-center gap-2">
                        <span className={`text-[11px] font-black ${issueColor}`}>{doctorResult.label}</span>
                        <span className="text-[9px] text-white/50 font-semibold ml-auto">{t("lipSyncSection.confidenceLabel", { pct: confBar })}</span>
                      </div>

                      {/* Confidence bar */}
                      <div className="w-full h-1 rounded-full bg-white/5 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            confBar >= 85 ? "bg-green-500" : confBar >= 70 ? "bg-amber-500" : "bg-red-500"
                          }`}
                          style={{ width: `${confBar}%` }}
                        />
                      </div>

                      {/* Fix recommendation */}
                      <div className="flex items-start gap-1.5 text-[10px] text-white/55 leading-relaxed">
                        <RefreshCw className="h-3 w-3 shrink-0 mt-0.5 text-primary/70" />
                        <span>{doctorResult.fix}</span>
                      </div>

                      {/* Detail rows */}
                      <div className="space-y-1 pt-1 border-t border-white/5">
                        <p className="text-[9px] font-bold text-white/20 uppercase tracking-widest pt-0.5">Offset streams</p>
                        <StatusRow label="offset applied to video"     value={doctorResult.offsetAppliedToVideo ? "yes ✓" : "no"} ok={doctorResult.offsetAppliedToVideo ? true : null} />
                        <StatusRow label="offset applied to audio"     value={doctorResult.offsetAppliedToAudio ? "yes ⚠" : "no — correct"} ok={doctorResult.offsetAppliedToAudio ? false : true} />
                        <p className="text-[9px] font-bold text-white/20 uppercase tracking-widest pt-1">Export vs preview</p>
                        <StatusRow label="export matches preview"      value={doctorResult.exportMatchesPreview ? "yes ✓" : "no ⚠"} ok={doctorResult.exportMatchesPreview} />
                        <StatusRow label="offset missing in export"    value={doctorResult.offsetMissing       ? "yes ⚠" : "no"}   ok={doctorResult.offsetMissing       ? false : true} />
                        <StatusRow label="offset reversed"             value={doctorResult.offsetReversed      ? "yes ⚠" : "no"}   ok={doctorResult.offsetReversed      ? false : true} />
                        <StatusRow label="offset double-applied"       value={doctorResult.offsetDoubleApplied ? "yes ⚠" : "no"}   ok={doctorResult.offsetDoubleApplied ? false : true} />
                        <p className="text-[9px] font-bold text-white/20 uppercase tracking-widest pt-1">FFmpeg filters</p>
                        <div className="space-y-0.5">
                          <div className="flex items-start justify-between gap-2 text-[10px]">
                            <span className="text-white/50 shrink-0">audio filter</span>
                            <span className="text-white/55 font-mono text-right break-all">{doctorResult.audioFilter}</span>
                          </div>
                          <div className="flex items-start justify-between gap-2 text-[10px]">
                            <span className="text-white/50 shrink-0">video offset</span>
                            <span className="text-white/55 font-mono text-right break-all">{doctorResult.videoOffsetFilter}</span>
                          </div>
                        </div>
                        <StatusRow label="audio section"               value={doctorResult.audioSectionUsed}                       ok={null} />
                        {doctorResult.recommendedOffset !== null && (
                          <StatusRow label="recommended export offset"  value={fmtOff2(doctorResult.recommendedOffset)}            ok={null} />
                        )}
                      </div>
                    </div>
                  )}

                  {/* Auto fix button */}
                  {doctorResult?.recommendedOffset != null && !autoFixApplied && (
                    <button
                      type="button"
                      disabled={!canAdjust}
                      onClick={handleDoctorAutoFix}
                      className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-primary/40 bg-primary/[0.09] text-primary text-[11px] font-bold hover:bg-primary/[0.18] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {t("lipSyncSection.autoFixExportBtn", { offset: fmtOff2(doctorResult.recommendedOffset) })}
                    </button>
                  )}
                  {autoFixApplied && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-green-500/25 bg-green-500/[0.05] text-green-400 text-[10px] font-bold">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      {t("lipSyncSection.offsetUpdatedNote")}
                    </div>
                  )}

                  {/* Manual controls */}
                  <div className="space-y-1.5">
                    <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest">{t("lipSyncSection.manualControlsHeading")}</p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={!canAdjust}
                        onClick={() => {
                          if (!selectedScene) return;
                          const next = Math.round(((ce?.lipSyncOffsetSeconds ?? 0) + 0.10) * 100) / 100;
                          updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: next });
                          setAutoFixApplied(false);
                        }}
                        className="flex items-center justify-center gap-1 py-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.04] text-amber-400 text-[10px] font-semibold hover:bg-amber-500/[0.10] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        title={t("lipSyncSection.mouthTooEarlyTitle")}
                      >
                        {t("lipSyncSection.mouthTooEarlyBtn")}
                      </button>
                      <button
                        type="button"
                        disabled={!canAdjust}
                        onClick={() => {
                          if (!selectedScene) return;
                          const next = Math.round(((ce?.lipSyncOffsetSeconds ?? 0) - 0.10) * 100) / 100;
                          updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: next });
                          setAutoFixApplied(false);
                        }}
                        className="flex items-center justify-center gap-1 py-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.04] text-amber-400 text-[10px] font-semibold hover:bg-amber-500/[0.10] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        title={t("lipSyncSection.mouthTooLateTitle")}
                      >
                        {t("lipSyncSection.mouthTooLateBtn")}
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        disabled={!canAdjust}
                        onClick={() => {
                          if (!selectedScene) return;
                          updateClipEdit(selectedScene.id, { lipSyncOffsetSeconds: 0 });
                          setAutoFixApplied(false);
                        }}
                        className="flex items-center justify-center gap-1 py-2 rounded-xl border border-white/10 bg-white/[0.02] text-white/50 text-[10px] font-semibold hover:bg-white/5 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                      >
                        <RefreshCw className="h-3 w-3" /> {t("lipSyncSection.resetBtn")}
                      </button>
                      <button
                        type="button"
                        disabled={!canAdjust}
                        onClick={() => {
                          if (selectedScene) updateClipEdit(selectedScene.id, {});
                          setDoctorResult(prev => prev ? runDoctorAnalysis(prev.mode) : prev);
                        }}
                        className="flex items-center justify-center gap-1 py-2 rounded-xl border border-white/10 bg-white/[0.02] text-white/50 text-[10px] font-semibold hover:bg-white/5 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                      >
                        {t("lipSyncSection.saveOffsetBtn")}
                      </button>
                      <button
                        type="button"
                        disabled={!canAdjust}
                        onClick={() => {
                          if (!selectedScene) return;
                          updateClipEdit(selectedScene.id, { useLipSync: true });
                          setDoctorResult(null);
                          setAutoFixApplied(false);
                        }}
                        className="flex items-center justify-center gap-1 py-2 rounded-xl border border-green-500/25 bg-green-500/[0.04] text-green-400/80 text-[10px] font-semibold hover:bg-green-500/[0.10] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                      >
                        <ShieldCheck className="h-3 w-3" /> {t("lipSyncSection.lockBtn")}
                      </button>
                    </div>
                  </div>

                  {/* ── Scene Only Test ── */}
                  <div className="space-y-2">
                    <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest">{t("lipSyncSection.sceneTestHeading")}</p>

                    {/* Launch button */}
                    <button
                      type="button"
                      disabled={!canAdjust || sceneTestRunning}
                      onClick={() => void handleSceneOnlyTest()}
                      className={`w-full flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 ${isLight ? "text-indigo-800" : "text-indigo-300"} text-[10px] font-bold hover:bg-indigo-500/20 disabled:opacity-30 disabled:cursor-not-allowed transition-colors`}
                    >
                      {sceneTestRunning
                        ? <><Loader2 className="h-3 w-3 animate-spin" />{sceneTestStep ?? "running…"}</>
                        : <><FlaskConical className="h-3 w-3" />{t("lipSyncSection.sceneTestHeading")}</>}
                    </button>

                    {/* Progress steps (while running) */}
                    {sceneTestRunning && sceneTestStep && (() => {
                      const STEPS = [
                        "preparing scene test…",
                        "downloading lip sync video…",
                        "downloading audio…",
                        "rendering mp4…",
                        "uploading result…",
                        "done ✓",
                      ];
                      const cur = STEPS.indexOf(sceneTestStep);
                      return (
                        <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2 space-y-1">
                          {STEPS.slice(0, -1).map((s, i) => (
                            <div key={s} className="flex items-center gap-1.5">
                              {i < cur
                                ? <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400 shrink-0" />
                                : i === cur
                                  ? <Loader2 className="h-2.5 w-2.5 text-indigo-400 animate-spin shrink-0" />
                                  : <div className="h-2.5 w-2.5 rounded-full border border-white/10 shrink-0" />}
                              <span className={`text-[9px] ${i <= cur ? "text-white/60" : "text-white/20"}`}>{s}</span>
                            </div>
                          ))}
                        </div>
                      );
                    })()}

                    {/* Result: Play + Download buttons */}
                    {sceneTestResult && (
                      <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] px-3 py-2.5 space-y-2">
                        <p className="text-[9px] font-bold text-emerald-400 uppercase tracking-widest">{t("lipSyncSection.sceneTestReady")}</p>
                        <div className="flex gap-1.5">
                          <a
                            href={sceneTestResult.resultUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-[9px] font-bold hover:bg-emerald-500/30 transition-colors"
                          >
                            <Play className="h-2.5 w-2.5" /> {t("lipSyncSection.playTestBtn")}
                          </a>
                          <a
                            href={sceneTestResult.resultUrl}
                            download="scene-test.mp4"
                            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-white/50 text-[9px] font-bold hover:bg-white/10 transition-colors"
                          >
                            {t("lipSyncSection.downloadBtn")}
                          </a>
                        </div>
                        <p className="text-[9px] text-white/50 font-mono break-all leading-relaxed">
                          {sceneTestResult.resultUrl.slice(0, 90)}…
                        </p>
                        {sceneTestResult.fileSize > 0 && (
                          <p className="text-[9px] text-white/45">{(sceneTestResult.fileSize / 1024 / 1024).toFixed(2)} MB</p>
                        )}
                      </div>
                    )}

                    {/* Error */}
                    {sceneTestError && (
                      <div className="rounded-xl border border-red-500/20 bg-red-500/[0.05] px-3 py-2 space-y-1">
                        <p className="text-[9px] font-bold text-red-400 uppercase tracking-widest">{t("lipSyncSection.sceneTestFailed")}</p>
                        <p className="text-[9px] text-red-300/80 font-mono break-all leading-relaxed">{sceneTestError}</p>
                      </div>
                    )}

                    {/* Debug panel */}
                    {(sceneTestDebug || sceneTestResult || sceneTestError) && (() => {
                      const d = sceneTestDebug;
                      const rows: [string, string, boolean | null][] = [
                        ["route called",     d?.routeCalled    ? "yes ✓" : "no ✗",       d?.routeCalled    ?? false],
                        ["ffmpeg started",   d?.ffmpegStarted  ? "yes ✓" : "no ✗",       d?.ffmpegStarted  ?? false],
                        ["ffmpeg finished",  d?.ffmpegFinished ? "yes ✓" : "no ✗",       d?.ffmpegFinished ?? false],
                        ["output exists",    d?.outputExists   ? "yes ✓" : "no ✗",       d?.outputExists   ?? false],
                        ["output size",      d?.outputBytes ? `${(d.outputBytes / 1024).toFixed(1)} KB` : "—", null],
                        ["result URL",       (d?.resultUrl ?? sceneTestResult?.resultUrl) ? "set ✓" : "—", !!(d?.resultUrl ?? sceneTestResult?.resultUrl)],
                        ["last error",       d?.lastError ?? sceneTestError ?? "none",    !(d?.lastError ?? sceneTestError)],
                      ];
                      return (
                        <Collapsible title="Scene Only Test Result" defaultOpen={!!sceneTestError}>
                          <div className="space-y-1 pt-1">
                            {rows.map(([lbl, val, ok]) => (
                              <StatusRow key={lbl} label={lbl} value={val} ok={ok} />
                            ))}
                          </div>
                        </Collapsible>
                      );
                    })()}
                  </div>

                </div>
              );
            })()}
          </EditorCard>

          {/* ── Apply debug card (shown only when non-JSON / network error occurred) ── */}
          {applyDebug && (
            <EditorCard title="Lip Sync Apply Debug" icon={<AlertTriangle className="h-4 w-4 text-amber-400" />}>
              <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 space-y-1.5">
                <StatusRow label="endpoint called" value={applyDebug.endpoint}    ok={null} />
                <StatusRow label="status"          value={applyDebug.status}      ok={false} />
                <StatusRow label="content-type"    value={applyDebug.contentType} ok={null} />
                <StatusRow label="returned JSON"   value={applyDebug.isJson ? "yes" : "no"} ok={applyDebug.isJson} />
                <StatusRow label="next step"       value={applyDebug.nextStep}    ok={null} />
              </div>
              {applyDebug.preview && (
                <div className="mt-2">
                  <p className="text-[10px] text-white/40 mb-1 px-1">response preview</p>
                  <pre className="text-[10px] text-red-400/80 whitespace-pre-wrap break-all font-mono leading-relaxed px-3 py-2 rounded-xl border border-red-500/20 bg-red-500/[0.04]">
                    {applyDebug.preview}
                  </pre>
                </div>
              )}
            </EditorCard>
          )}

          {/* ── All clips summary ── */}
          <Collapsible title={t("lipSyncSection.allClipsTitle")}>
            <div className="space-y-1">
              {scenes.map(scene => {
                const ce     = getClipEdit(settings, scene.id);
                const hasClip = sceneHasClip(scene);
                return (
                  <div key={scene.id} className="flex items-center justify-between gap-2 py-1 border-b border-white/5 last:border-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[9px] font-black text-white/50 shrink-0 w-5 text-right">{scene.sceneNumber}</span>
                      <span className="text-[10px] text-white/50 truncate">{scene.section || scene.lyricLine || `Scene ${scene.sceneNumber}`}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {!hasClip && <span className="text-[9px] text-white/20">{t("lipSyncSection.stateNoClip")}</span>}
                      {hasClip && (
                        <>
                          {ce.lipSyncStatus === "done"       && <><CheckCircle2 className="h-3 w-3 text-green-400" /><span className="text-[9px] text-green-400/80 font-bold">{t("lipSyncSection.stateDone")}</span></>}
                          {ce.lipSyncStatus === "processing" && <><Loader2 className="h-3 w-3 text-primary animate-spin" /><span className="text-[9px] text-primary/70 font-bold">{t("lipSyncSection.stateRunning")}</span></>}
                          {ce.lipSyncStatus === "failed"     && <><XCircle className="h-3 w-3 text-red-400" /><span className="text-[9px] text-red-400/80 font-bold">{t("lipSyncSection.stateFailed")}</span></>}
                          {!ce.lipSyncStatus                 && <span className="text-[9px] text-white/45">{t("lipSyncSection.stateIdle")}</span>}
                        </>
                      )}
                      {ce.lipSyncStatus === "done" && (
                        <button
                          type="button"
                          onClick={() => clearLipSync(scene.id)}
                          className="text-white/20 hover:text-red-400 transition-colors ml-1"
                          aria-label={t("lipSyncSection.clearLipSyncAria")}
                          title={t("lipSyncSection.clearLipSyncAria")}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </Collapsible>

        </>
      )}

      {/* ── Lip Sync Preview Modal ── */}
      {previewModalUrl && (
        <div
          ref={previewDialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={t("lipSyncSection.previewModalTitle")}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setPreviewModalUrl(null); }}
        >
          <div className="relative w-full max-w-2xl rounded-2xl border border-white/10 bg-[#0d0d0d] overflow-hidden shadow-2xl">
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.07]">
              <div className="flex items-center gap-2">
                <Play className="h-4 w-4 text-green-400" />
                <p className="text-sm font-black text-white">{t("lipSyncSection.previewModalTitle")}</p>
                {selectedScene && (
                  <span className="text-[10px] text-white/40 font-normal">{t("lipSyncSection.sceneFallback", { number: selectedScene.sceneNumber })}</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPreviewModalUrl(null)}
                className="text-white/40 hover:text-white/80 transition-colors"
                aria-label={t("lipSyncSection.closePreviewAria")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Video */}
            <video
              src={previewModalUrl}
              controls
              autoPlay
              className="w-full max-h-[55vh] bg-black"
            />

            {/* Action buttons */}
            <div className="p-4 space-y-2 border-t border-white/[0.07]">
              {selectedScene && selectedClipEdit && (() => {
                const url    = previewModalUrl;
                const jobId  = selectedClipEdit.lipSyncJobId ?? "";
                const isSaved    = selectedClipEdit.lipSyncStatus === "done" && selectedClipEdit.lipSyncUrl === url;
                const isInPlayer = selectedClipEdit.useLipSync && isSaved;
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => { useResultInPlayer(jobId, url); setPreviewModalUrl(null); }}
                      disabled={isInPlayer}
                      className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-primary/40 bg-primary/[0.08] text-primary text-[11px] font-bold hover:bg-primary/[0.15] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {isInPlayer ? t("lipSyncSection.masterUsingBtn") : t("lipSyncSection.useInMasterBtn")}
                    </button>
                    <button
                      type="button"
                      onClick={() => { saveResultToScene(jobId, url); }}
                      disabled={isSaved}
                      className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-white/15 bg-white/[0.04] text-white/60 text-[11px] font-semibold hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {isSaved ? t("lipSyncSection.savedToSceneBtn") : t("lipSyncSection.saveToSceneFullBtn")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewModalUrl(null)}
                      className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-white/10 bg-white/[0.02] text-white/40 text-[11px] font-semibold hover:bg-white/5 transition-colors"
                    >
                      <X className="h-3.5 w-3.5" /> {t("lipSyncSection.closePreviewBtn")}
                    </button>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   Backend lip sync call — all secrets stay server-side.
   The frontend never sees the provider API key.
══════════════════════════════════════════════════════════════════════════ */
interface LipSyncBackendRequest {
  clipUrl:              string;
  audioUrl:             string;
  sceneStartSec:        number;
  sceneEndSec:          number;
  audioSourceType:      "vocals_only" | "full_mix";
  strength:             LipSyncStrength;
  preserveFaceIdentity: boolean;
  preserveArtistLook:   boolean;
  /** Passed through so the server can record this clip in generation history. */
  projectId?:           string | null;
  sceneId?:             string | null;
  /** The character this lip-sync is made as (0142, G8). */
  artistVaultId?:       string | null;
  getAccessToken:       () => Promise<string | null>;
  /** Called the first time the backend records the provider job ID.
   *  The client should immediately persist this to the clip so it survives
   *  a local timeout or server restart. Also carries the job's recorded
   *  route (canonical provider id) from the same poll answer — null when
   *  the job carries no recorded route, never guessed. */
  onProviderJobAccepted?: (providerJobId: string, provider: string | null) => void;
  /** fetch implementation (for the universal credit confirmation). */
  fetchImpl?: FetchImpl;
}

/** Thrown when the backend poll exhausts but the the provider job is still running.
 *  Keeps the clip as "processing" instead of marking it "failed". */
class StillProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StillProcessingError";
  }
}

interface LipSyncResult {
  url:      string;
  /** The route the job actually ran on, as the server recorded it —
   *  null when the job carries no recorded route (never guessed). */
  provider: string | null;
  /** Migration-0230 result metadata from the job poll (may be absent). */
  resultMeta?: LipSyncResultMeta | null;
}

/** One read of the durable job record (GET /api/lip-sync/job/:id). */
interface LipSyncJobPoll {
  status:         string;
  url?:           string;
  provider?:      string;
  error?:         string;
  code?:          string;
  providerJobId?: string;
  resultMeta?:    LipSyncResultMeta | null;
  /* The failure-refund verdict off the job's own gate (0311): true
     only when the poller's refund of the up-front charge has fired;
     refundedCredits (the job's charge record) rides along only then. */
  chargeRefunded?:  boolean;
  refundedCredits?: number;
}

/** A single best-effort re-read of the job record — used once when a
 *  failed job's refund verdict isn't visible yet (see the failed
 *  branch of callLipSyncBackend). Null on any failure: the caller
 *  keeps the read it already has. */
async function refetchLipSyncJob(
  jobId: string,
  token: string | null,
): Promise<LipSyncJobPoll | null> {
  try {
    const res = await fetch(`/api/lip-sync/job/${jobId}`, {
      headers: { Authorization: `Bearer ${token ?? ""}` },
      signal:  AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as LipSyncJobPoll;
  } catch {
    return null;
  }
}

async function callLipSyncBackend(req: LipSyncBackendRequest): Promise<LipSyncResult | null> {
  const token = await req.getAccessToken();
  const doFetch: FetchImpl = req.fetchImpl ?? fetch;

  /* ── Step 1: POST to enqueue the job — returns in < 1 s ────────────────
     The server validates inputs, starts background processing, and returns
     a jobId immediately. This avoids the Replit proxy timeout (which was
     killing the old synchronous route after ~30–60 s).                     */
  /* The confirmation must quote the duration-tiered price the server
     will charge for THIS clip's real window (stack1400: ≤50s → 300 VB,
     50–60s → 600 VB) — overrideCost carries it past the registry's
     base-price fallback; a plain fetch ignores the extra fields. */
  const startInit: RequestInit & { overrideCost?: number; overrideFeature?: string } = {
    method: "POST",
    overrideCost: lipSyncCostForDurationSec(req.sceneEndSec - req.sceneStartSec),
    overrideFeature: i18n.t("lipSyncSection.cardTitle"),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token ?? ""}`,
    },
    body: JSON.stringify({
      clipUrl:              req.clipUrl,
      audioUrl:             req.audioUrl,
      sceneStartSec:        req.sceneStartSec,
      sceneEndSec:          req.sceneEndSec,
      audioSourceType:      req.audioSourceType,
      strength:             req.strength,
      preserveFaceIdentity: req.preserveFaceIdentity,
      preserveArtistLook:   req.preserveArtistLook,
      projectId:            req.projectId ?? undefined,
      sceneId:              req.sceneId ?? undefined,
      artistVaultId:        req.artistVaultId ?? undefined,
    }),
    signal: AbortSignal.timeout(30_000), // 30 s — only for validation + queuing
  };
  const startRes = await doFetch("/api/lip-sync/preview", startInit);
  if (!startRes) return null; // user cancelled the credit confirmation

  const startCt = startRes.headers.get("content-type") ?? "";
  if (!startCt.includes("application/json")) {
    const preview  = (await startRes.text()).slice(0, 200).replace(/\s+/g, " ").trim();
    const status   = `${startRes.status} ${startRes.statusText}`.trim();
    const nextStep =
      startRes.status === 401 || startRes.status === 403
        ? i18n.t("lipSyncSection.sign_in_again_or_refresh_the_page")
        : startRes.status === 402
          ? i18n.t("lipSyncSection.lip_sync_is_unavailable_right_now_please")
          : startRes.status === 503
            ? i18n.t("lipSyncSection.api_server_not_available_try_again_in_a")
            : startRes.status >= 500
              ? i18n.t("lipSyncSection.server_error_try_again_in_a_moment")
              : startCt.includes("text/html")
                ? i18n.t("lipSyncSection.server_returned_an_html_page_may_be")
                : i18n.t("lipSyncSection.retry_the_operation_if_the_problem_persists");
    throw new LipSyncNetworkError(
      `Lip sync returned non-JSON (HTTP ${startRes.status}) — see debug card below`,
      { endpoint: "POST /api/lip-sync/preview", status, contentType: startCt || "(none)", isJson: false, preview: preview || "(empty body)", nextStep },
    );
  }

  const startData = await startRes.json() as { jobId?: string; error?: string; code?: string };
  if (!startRes.ok || !startData.jobId) {
    throw new Error(apiErrorMessage(startData, i18n.t("lipSyncSection.errStartFailed")));
  }

  const { jobId } = startData;

  /* ── Step 2: Poll for job completion ────────────────────────────────────
     Check every 3 s. The engine processing + FFmpeg can take 2–8 minutes
     so we allow up to 8 minutes total before giving up.                    */
  const deadline = Date.now() + 480_000;
  let providerJobNotified = false;
  const pollBudget = new PollFailureBudget();

  while (Date.now() < deadline) {
    await new Promise<void>(r => setTimeout(r, 3_000));

    /* Transient tolerance (Stack-200 item 187): the lip-sync job is
       durable server-side, so one network blip / 15s poll abort / 5xx
       must not kill the client's view of a healthy job. Tolerate a
       bounded run of consecutive transient failures inside the same
       8-minute deadline; a real 4xx answer still surfaces at once. */
    let job: LipSyncJobPoll;
    try {
      const pollRes = await fetch(`/api/lip-sync/job/${jobId}`, {
        headers: { Authorization: `Bearer ${token ?? ""}` },
        signal:  AbortSignal.timeout(15_000),
      });

      if (!pollRes.ok) {
        if (isTransientPollHttpStatus(pollRes.status) && pollBudget.noteTransientFailure()) {
          continue;
        }
        const body = (await pollRes.json().catch(() => ({}))) as { error?: string; message?: string };
        throw new Error(i18n.t("lipSyncSection.errPollingFailed", { message: apiErrorMessage(body, i18n.t("lipSyncSection.errPleaseTryMoment")) }));
      }

      job = await pollRes.json() as typeof job;
      pollBudget.noteSuccess();
    } catch (err) {
      if (err instanceof Error && err.message.startsWith(i18n.t("lipSyncSection.job_polling_failed"))) throw err;
      if (!pollBudget.noteTransientFailure()) {
        throw new Error(
          i18n.t("lipSyncSection.errStatusChecksFailed"),
        );
      }
      continue;
    }

    /* Notify caller the moment the provider job ID becomes available —
       with the route recorded on that same job answer, so the clip's
       provenance stamp names the route that actually accepted the job. */
    if (job.providerJobId && !providerJobNotified) {
      req.onProviderJobAccepted?.(job.providerJobId, resolveLipSyncProvenance(job.provider));
      providerJobNotified = true;
    }

    if (job.status === "done") {
      if (!job.url) throw new Error(i18n.t("lipSyncSection.errCompletedNoUrl"));
      return { url: job.url, provider: job.provider ?? null, resultMeta: job.resultMeta ?? null };
    }
    if (job.status === "failed") {
      /* State the refund verdict with the failure: when the poller's
         failure refund fired for this job, the member is told the
         money came back (and how much — the job's own charge record),
         not left believing a failed job kept it. The poller flips the
         job to failed a breath before the refund lands (the refund
         claim requires the failed state), so a first read can miss
         the gate flip — one short re-read keeps this surface from
         racing the verdict. The bell/push notification is composed
         after the refund and always carries it. No refund fired → no
         refund claimed, exactly as before. */
      let verdictJob = job;
      if (job.chargeRefunded !== true) {
        await new Promise<void>(r => setTimeout(r, 1_500));
        verdictJob = (await refetchLipSyncJob(jobId, token)) ?? job;
      }
      throw new Error(
        withLipSyncRefundNote(
          apiErrorMessage(verdictJob, i18n.t("lipSyncSection.errJobFailed")),
          verdictJob,
          (credits) => i18n.t("lipSync.refundNote", { credits }),
        ),
      );
    }
    /* Backend polled the provider until its own limit — job may still be running */
    if (job.status === "processing" && job.code === "still_processing") {
      throw new StillProcessingError(
        job.error ?? i18n.t("lipSyncSection.errStillProcessing"),
      );
    }
    /* "queued" | "processing" — keep polling */
  }

  throw new StillProcessingError(
    i18n.t("lipSyncSection.errTakingLong"),
  );
}
