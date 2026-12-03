import { plainErrorText } from "../../../lib/api-error";
import { apiErrorMessage } from "../../../lib/api-error";
import { uploadClipDirect } from "../../../lib/clip-upload";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Eye, EyeOff, CheckCircle2, Volume2, VolumeX, Video, ArrowUp, ArrowDown,
  Copy, Trash2, Link2, ShieldCheck, Film, Loader2, Sparkles, AlertCircle,
  GripVertical, ChevronsUp, ChevronsDown, Undo2, Plus, Scissors, Upload,
  ChevronDown, ChevronUp, Check, X, Clock, Zap,
} from "lucide-react";
import {
  DndContext, PointerSensor, useSensor, useSensors, closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext, rectSortingStrategy, useSortable, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { InlineRunwayGenerator } from "@/components/SceneStudio";
import { Collapsible, Field } from "@/components/editor/controls";
import { IconBtn } from "@/components/editor/sections/shared";
import type { SceneData } from "@/lib/scene-parser";
import { useIsAdmin, uploadLimitBytes, uploadLimitLabel } from "@/lib/use-is-admin";
import { getPreviousClipUrl } from "@/lib/scene-chaining";
import type { ArtistVault } from "@/components/ArtistVaultSelector";
import { sceneHasClip, getClipEdit, type EditorSettings } from "@/lib/editor-settings";
import { computeSceneTimings, withSceneDurationSet, formatClock, type SceneTiming } from "@/lib/scene-timing";
import { AutoDirectorPanel } from "@/components/editor/sections/AutoDirectorPanel";
import { useCreditConfirm } from "@/contexts/CreditConfirmContext";
import i18n from "@/lib/i18n";

const CONSISTENCY_MARKER = "[CHARACTER CONSISTENCY:";

const SECTION_COLORS: Record<string, string> = {
  intro:  "bg-white/[0.12] text-zinc-200 border-white/20",
  verse:  "bg-blue-500/20 text-blue-300 border-blue-500/30",
  hook:   "bg-primary/20 text-primary border-primary/30",
  chorus: "bg-primary/20 text-primary border-primary/30",
  bridge: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30",
  outro:  "bg-rose-500/20 text-rose-300 border-rose-500/30",
  pre:    "bg-orange-500/20 text-orange-300 border-orange-500/30",
  break:  "bg-green-500/20 text-green-300 border-green-500/30",
};
function sectionColor(section: string): string {
  const lower = section.toLowerCase();
  for (const key of Object.keys(SECTION_COLORS)) {
    if (lower.includes(key)) return SECTION_COLORS[key]!;
  }
  return "bg-white/10 text-white/60 border-white/20";
}

const ENHANCE_CAMERAS = [
  "tracking shot — camera follows artist from behind",
  "low angle close-up — camera looks up at artist",
  "wide establishing shot — camera shows full location",
  "handheld street shot — shaky kinetic energy",
  "slow push-in — camera drifts toward artist's face",
  "rooftop drone-style angle — sweeping overhead view",
  "side profile walking shot — artist moves through frame",
  "overhead top-down shot — camera looks straight down",
  "slow motion close-up — extreme detail, time slowed",
  "dutch angle — tilted frame, dramatic tension",
];

interface EnhanceStatus { type: "success" | "error" | "warning"; message: string }

type SaveState = "idle" | "saving" | "saved" | "error" | "unsaved";
type InsertMode = "end" | "before" | "after" | "playhead";
type UploadStatus = "idle" | "uploading" | "done" | "error";

const DEFAULT_NEGATIVE_PROMPT = "distorted face, deformed hands, extra fingers, extra limbs, blurry, low quality, watermark, text overlay, cartoon, anime, oversaturated, harsh shadows on face";

/* Quality defaults applied to every new scene for better AI output */
function makeBlankScene(sceneCount: number): SceneData {
  return {
    id: crypto.randomUUID(),
    sceneNumber: sceneCount + 1,
    timestamp: "",
    section: i18n.t("clipGeneratorSection.newClip"),
    lyricLine: "",
    location: "",
    action: "",
    cameraMovement: "",
    lighting: "",
    mood: "",
    aiVideoPrompt: i18n.t("clipGeneratorSection.newBlankClipEditPrompt"),
    negativePrompt: DEFAULT_NEGATIVE_PROMPT,
    approved: false,
    demoClipUrl: null,
    thumbnailUrl: null,
    clipId: null,
    runwayJobId: null,
    provider: null,
    generationStatus: null,
    promptUsed: null,
    generatedAt: null,
  };
}

interface ClipGeneratorSectionProps {
  scenes: SceneData[];
  setScenes: (s: SceneData[]) => void;
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  artistVault?: ArtistVault | null;
  projectId?: string | null;
  onPreview?: (sceneId: string) => void;
  previewSceneId?: string | null;
  getAccessToken?: () => Promise<string | null>;
  saveState?: SaveState;
  playheadTimeSec?: number;
  totalDurationSec?: number;
  artistName?: string;
  songTitle?: string;
}

export function ClipGeneratorSection({
  scenes,
  setScenes,
  settings,
  setSettings,
  artistVault,
  projectId,
  onPreview,
  previewSceneId,
  getAccessToken,
  saveState = "idle",
  playheadTimeSec = 0,
  totalDurationSec,
  artistName = "",
  songTitle = "",
}: ClipGeneratorSectionProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { confirmSpend } = useCreditConfirm();
  /* Clip uploads ride /api/upload-clip: members 80 MB, owner 1 GB. */
  const isAdmin = useIsAdmin();

  /* "Create All" runs scenes sequentially so each later scene can chain from
     the previous scene's freshly-generated last frame. `createAllQueue` holds
     the remaining scene ids to generate (queue[0] is the active one); an
     effect watches `scenes` for the active scene to finish (succeed or fail)
     and then advances to the next id. */
  const [createAllQueue, setCreateAllQueue] = useState<string[]>([]);
  const [createAllTotal, setCreateAllTotal] = useState(0);
  const [createAllTrigger, setCreateAllTrigger] = useState(0);
  const activeCreateAllId = createAllQueue[0] ?? null;
  const [enhancing, setEnhancing] = useState(false);
  const [enhanceProgress, setEnhanceProgress] = useState<{ done: number; total: number } | null>(null);
  const [enhancedIds, setEnhancedIds] = useState<Set<string>>(new Set());
  const [enhanceStatus, setEnhanceStatus] = useState<EnhanceStatus | null>(null);

  const [undoSnapshot, setUndoSnapshot] = useState<SceneData[] | null>(null);
  const [reorderStatus, setReorderStatus] = useState<"saved" | "failed" | null>(null);

  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [insertMode, setInsertMode] = useState<InsertMode>("end");
  const [showInsertMenu, setShowInsertMenu] = useState(false);
  const [showMoreClipControls, setShowMoreClipControls] = useState(false);

  const [uploadStatus, setUploadStatus] = useState<UploadStatus>("idle");
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [splitStatus, setSplitStatus] = useState<"idle" | "done" | "error">("idle");
  const [splitError, setSplitError] = useState<string | null>(null);

  const [timelineSaveMsg, setTimelineSaveMsg] = useState<string | null>(null);
  const [timelineSaveMsgType, setTimelineSaveMsgType] = useState<"saved" | "error">("saved");
  const mutatedRef = useRef(false);

  /* One-time backfill: a scene whose clip URL duplicates an earlier scene's
     URL could only have gotten it from "Use existing clip" (generation and
     upload always produce unique URLs), so mark it intentional for export. */
  const reuseBackfillRef = useRef<string | null>(null);
  useEffect(() => {
    if (reuseBackfillRef.current === projectId) return;
    if (scenes.length === 0) return;
    reuseBackfillRef.current = projectId ?? "none";
    const seen = new Set<string>();
    let changed = false;
    const next = scenes.map((s) => {
      const url = s.demoClipUrl;
      if (url && url.startsWith("http")) {
        if (seen.has(url) && !s.clipReusedIntentionally) {
          changed = true;
          return { ...s, clipReusedIntentionally: true };
        }
        seen.add(url);
      }
      return s;
    });
    if (changed) {
      setScenes(next);
      markMutated();
    }
  }, [scenes, projectId, setScenes]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  useEffect(() => {
    if (undoSnapshot === null) return;
    if (saveState === "saved") {
      setReorderStatus("saved");
      const timer = setTimeout(() => setReorderStatus(null), 3000);
      return () => clearTimeout(timer);
    }
    if (saveState === "error") setReorderStatus("failed");
    return;
  }, [saveState, undoSnapshot]);

  useEffect(() => {
    if (!mutatedRef.current) return;
    if (saveState === "saved") {
      setTimelineSaveMsg(t("clipGeneratorSection.timelineSaved"));
      setTimelineSaveMsgType("saved");
      mutatedRef.current = false;
      const timer = setTimeout(() => setTimelineSaveMsg(null), 4000);
      return () => clearTimeout(timer);
    }
    if (saveState === "error") {
      setTimelineSaveMsg(t("clipGeneratorSection.timelineSaveFailed"));
      setTimelineSaveMsgType("error");
    }
    return;
  }, [saveState]);

  useEffect(() => {
    if (splitStatus === "done") {
      const timer = setTimeout(() => setSplitStatus("idle"), 3000);
      return () => clearTimeout(timer);
    }
    return;
  }, [splitStatus]);

  useEffect(() => {
    if (uploadStatus === "done") {
      const timer = setTimeout(() => setUploadStatus("idle"), 3000);
      return () => clearTimeout(timer);
    }
    return;
  }, [uploadStatus]);

  /* Advance the "Create All" queue once the active scene finishes (success
     or failure) so the next scene starts and can chain from a real clip. */
  useEffect(() => {
    if (createAllQueue.length === 0) return;
    const activeId = createAllQueue[0]!;
    const activeScene = scenes.find((s) => s.id === activeId);
    const isDone = !activeScene || sceneHasClip(activeScene) || activeScene.generationStatus === "failed";
    if (!isDone) return;
    const rest = createAllQueue.slice(1);
    setCreateAllQueue(rest);
    if (rest.length > 0) setCreateAllTrigger((n) => n + 1);
    else setCreateAllTotal(0);
  }, [scenes, createAllQueue]);

  async function startCreateAll() {
    const ids = scenesWithoutClip.map((s) => s.id);
    if (ids.length === 0) return;
    // One confirmation for the whole batch (~5 credits per clip)
    const ok = await confirmSpend({
      cost: ids.length * 5,
      feature: t("clipGeneratorSection.createAllFeature", { count: ids.length }),
      details: t("clipGeneratorSection.createAllDetails"),
    });
    if (!ok) return;
    setCreateAllQueue(ids);
    setCreateAllTotal(ids.length);
    setCreateAllTrigger((n) => n + 1);
  }

  useEffect(() => {
    if (showInsertMenu) {
      const close = () => setShowInsertMenu(false);
      document.addEventListener("click", close, { once: true });
      return () => document.removeEventListener("click", close);
    }
    return;
  }, [showInsertMenu]);

  function markMutated() {
    mutatedRef.current = true;
    setTimelineSaveMsg(null);
  }

  function reorder(newOrder: SceneData[]) {
    setUndoSnapshot([...scenes]);
    setScenes(newOrder);
  }

  function undoReorder() {
    if (!undoSnapshot) return;
    setScenes(undoSnapshot);
    setUndoSnapshot(null);
    setReorderStatus(null);
  }

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = scenes.findIndex((s) => s.id === active.id);
    const newIdx = scenes.findIndex((s) => s.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    reorder(arrayMove(scenes, oldIdx, newIdx));
  }

  const addClipAt = useCallback((mode: InsertMode) => {
    const newScene = makeBlankScene(scenes.length);
    markMutated();
    if (mode === "end" || !selectedSceneId) {
      setScenes([...scenes, newScene]);
      setSelectedSceneId(newScene.id);
      return;
    }
    if (mode === "before") {
      const idx = scenes.findIndex((s) => s.id === selectedSceneId);
      const next = [...scenes];
      next.splice(idx < 0 ? scenes.length : idx, 0, newScene);
      setScenes(next);
      setSelectedSceneId(newScene.id);
      return;
    }
    if (mode === "after") {
      const idx = scenes.findIndex((s) => s.id === selectedSceneId);
      const next = [...scenes];
      next.splice(idx < 0 ? scenes.length : idx + 1, 0, newScene);
      setScenes(next);
      setSelectedSceneId(newScene.id);
      return;
    }
    if (mode === "playhead" && totalDurationSec && totalDurationSec > 0) {
      const sceneDuration = totalDurationSec / scenes.length;
      const activeIdx = Math.min(
        Math.floor(playheadTimeSec / sceneDuration),
        scenes.length - 1,
      );
      const next = [...scenes];
      next.splice(activeIdx + 1, 0, newScene);
      setScenes(next);
      setSelectedSceneId(newScene.id);
      return;
    }
    setScenes([...scenes, newScene]);
    setSelectedSceneId(newScene.id);
  }, [scenes, selectedSceneId, insertMode, playheadTimeSec, totalDurationSec, setScenes]);

  function splitAtPlayhead() {
    if (!totalDurationSec || totalDurationSec <= 0 || scenes.length === 0) {
      setSplitError(t("clipGeneratorSection.splitErrNoDuration"));
      setSplitStatus("error");
      return;
    }
    const sceneDuration = totalDurationSec / scenes.length;
    const activeIdx = Math.min(
      Math.floor(playheadTimeSec / sceneDuration),
      scenes.length - 1,
    );
    const scene = scenes[activeIdx];
    if (!scene) return;

    const sceneStart = activeIdx * sceneDuration;
    const splitWithin = Math.max(0.1, Math.min(playheadTimeSec - sceneStart, sceneDuration - 0.1));

    if (splitWithin <= 0 || splitWithin >= sceneDuration) {
      setSplitError(t("clipGeneratorSection.splitErrBoundary"));
      setSplitStatus("error");
      return;
    }

    const currentEdit = getClipEdit(settings, scene.id);
    const secondId = `${scene.id}-split-${Date.now()}`;
    const secondScene: SceneData = { ...scene, id: secondId, approved: false };

    const trimEndFirst = currentEdit.trimEnd + (sceneDuration - splitWithin);
    const trimStartSecond = currentEdit.trimStart + splitWithin;

    const next = [...scenes];
    next.splice(activeIdx + 1, 0, secondScene);
    setScenes(next);

    const newClips = { ...settings.clips };
    newClips[scene.id] = { ...currentEdit, trimEnd: Number(trimEndFirst.toFixed(2)) };
    newClips[secondId] = { ...currentEdit, trimStart: Number(trimStartSecond.toFixed(2)), trimEnd: 0 };
    setSettings({ ...settings, clips: newClips });

    markMutated();
    setSplitStatus("done");
    setSplitError(null);
  }

  async function handleUploadClip(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (file.size > uploadLimitBytes(isAdmin, 80 * 1024 * 1024)) {
      setUploadError(t("clipGeneratorSection.uploadErrTooBig", { limit: uploadLimitLabel(isAdmin, 80 * 1024 * 1024) }));
      setUploadStatus("error");
      return;
    }

    /* The clip attaches to the selected scene in place — it never creates a
       new scene, so timing, captions and effects are untouched. */
    const targetScene = scenes.find((s) => s.id === selectedSceneId);
    if (!targetScene) {
      setUploadError(t("clipGeneratorSection.uploadErrSelectScene"));
      setUploadStatus("error");
      return;
    }

    setUploadStatus("uploading");
    setUploadError(null);

    try {
      let token: string | null = null;
      try {
        token = (await getAccessToken?.()) ?? null;
      } catch {
        token = null;
      }
      if (!token) throw new Error(t("clipGeneratorSection.uploadErrNotSignedIn"));

      /* 1. Upload through the direct storage door (lib/clip-upload) —
         bytes go browser → storage, never through the site's server. */
      const upData = await uploadClipDirect(file, token);

      /* 2. Attach the clip to the existing scene (persists; the backend
         normalizes the URL to a stable storage ref). Free — no credits. */
      if (projectId) {
        const patchRes = await fetch(`/api/projects/${projectId}/scene-clip`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ clipUrl: upData.url, sceneId: targetScene.id }),
        });
        if (!patchRes.ok) {
          const pData = (await patchRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(apiErrorMessage(pData, t("clipGeneratorSection.errAttachClip", { status: patchRes.status })));
        }
      }

      /* 3. Update local state — same scene, same timing, now with the clip. */
      setScenes(
        scenes.map((s) =>
          s.id === targetScene.id
            ? { ...s, demoClipUrl: upData.url as string, generationStatus: "completed" as const }
            : s,
        ),
      );
      markMutated();
      setUploadStatus("done");
      setTimeout(() => setUploadStatus("idle"), 3000);
    } catch (err) {
      const msg = plainErrorText(err, t("clipGeneratorSection.errUploadFailed"));
      setUploadError(msg);
      setUploadStatus("error");
    }
  }

  function move(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= scenes.length) return;
    const next = [...scenes];
    [next[index], next[target]] = [next[target]!, next[index]!];
    reorder(next);
  }

  function moveToStart(index: number) {
    if (index === 0) return;
    const next = [...scenes];
    const [item] = next.splice(index, 1);
    next.unshift(item!);
    reorder(next);
  }

  function moveToEnd(index: number) {
    if (index === scenes.length - 1) return;
    const next = [...scenes];
    const [item] = next.splice(index, 1);
    next.push(item!);
    reorder(next);
  }

  function duplicate(index: number) {
    const orig = scenes[index]!;
    const copy: SceneData = { ...orig, id: `${orig.id}-copy-${Date.now()}`, approved: false };
    const next = [...scenes];
    next.splice(index + 1, 0, copy);
    setScenes(next);
    markMutated();
  }

  function remove(id: string) {
    setScenes(scenes.filter((s) => s.id !== id));
    if (selectedSceneId === id) setSelectedSceneId(null);
    markMutated();
  }

  function patchClip(sceneId: string, patch: Partial<ReturnType<typeof getClipEdit>>) {
    const current = getClipEdit(settings, sceneId);
    setSettings({ ...settings, clips: { ...settings.clips, [sceneId]: { ...current, ...patch } } });
    markMutated();
  }

  function updateScene(id: string, patch: Partial<SceneData>) {
    setScenes(scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    markMutated();
  }

  /* ── Precise scene timing: computed start/end for every scene (same math
   *  the master player + export use), and a duration setter that materializes
   *  current timings into explicit timestamps so nothing else shifts. ── */
  const sceneTimings = useMemo(
    () => computeSceneTimings(scenes, totalDurationSec ?? null),
    [scenes, totalDurationSec],
  );

  /* Clips available for free reuse on scenes that have none yet. */
  const clipOptions = useMemo(
    () =>
      scenes.flatMap((s, i) =>
        s.demoClipUrl && s.demoClipUrl.startsWith("http")
          ? [{
              id: s.id,
              label: `${t("clipGeneratorSection.sceneLabel", { n: i + 1 })}${s.section ? t("clipGeneratorSection.clipOptionSectionSuffix", { section: s.section.slice(0, 32) }) : ""}`,
              url: s.demoClipUrl,
            }]
          : [],
      ),
    [scenes],
  );

  function setSceneDuration(sceneId: string, durSec: number) {
    if (!isFinite(durSec) || durSec <= 0) return;
    setScenes(withSceneDurationSet(scenes, totalDurationSec ?? null, sceneId, durSec));
    markMutated();
  }

  async function handleEnhanceAll() {
    if (!getAccessToken || scenes.length === 0 || enhancing) return;
    setEnhancing(true);
    setEnhanceStatus(null);
    setEnhanceProgress({ done: 0, total: scenes.length });

    let token: string | null;
    try {
      token = await getAccessToken();
    } catch {
      setEnhanceStatus({ type: "error", message: t("clipGeneratorSection.enhanceAuthError") });
      setEnhancing(false);
      return;
    }
    if (!token) {
      setEnhanceStatus({ type: "error", message: t("clipGeneratorSection.enhanceNotSignedIn") });
      setEnhancing(false);
      return;
    }

    const updatedScenes = scenes.map((s) => ({ ...s }));
    const newEnhancedIds = new Set(enhancedIds);
    let failed = 0;

    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i]!;
      const cameraHint = ENHANCE_CAMERAS[i % ENHANCE_CAMERAS.length]!;
      try {
        const res = await fetch("/api/improve-prompt", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            prompt: scene.aiVideoPrompt || `${scene.action} at ${scene.location}`,
            sceneContext: {
              section: scene.section,
              lyricLine: scene.lyricLine,
              action: scene.action,
              location: scene.location,
              cameraMovement: cameraHint,
              lighting: scene.lighting,
              mood: scene.mood,
            },
            artistVault,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as { improvedPrompt: string };
          updatedScenes[i] = { ...updatedScenes[i]!, aiVideoPrompt: data.improvedPrompt };
          newEnhancedIds.add(scene.id);
          setScenes([...updatedScenes]);
        } else {
          failed++;
        }
      } catch {
        failed++;
      }
      setEnhanceProgress({ done: i + 1, total: scenes.length });
    }

    setEnhancedIds(new Set(newEnhancedIds));
    setEnhancing(false);
    setEnhanceProgress(null);

    if (failed === 0) {
      setEnhanceStatus({ type: "success", message: t("clipGeneratorSection.enhanceSuccessAll", { count: scenes.length }) });
    } else if (failed < scenes.length) {
      setEnhanceStatus({ type: "warning", message: failed === 1 ? t("clipGeneratorSection.enhanceWarningOne", { ok: scenes.length - failed, total: scenes.length }) : t("clipGeneratorSection.enhanceWarningOther", { ok: scenes.length - failed, total: scenes.length, failed }) });
    } else {
      setEnhanceStatus({ type: "error", message: t("clipGeneratorSection.enhanceFailedAll") });
    }
  }

  const INSERT_MODE_LABELS: Record<InsertMode, string> = {
    end: "clipGeneratorSection.insertModes.end",
    before: "clipGeneratorSection.insertModes.before",
    after: "clipGeneratorSection.insertModes.after",
    playhead: "clipGeneratorSection.insertModes.playhead",
  };

  const scenesWithoutClip = scenes.filter((s) => !sceneHasClip(s));
  const hasArtist = !!artistVault;

  const canSplit = totalDurationSec && totalDurationSec > 0 && scenes.length > 0;

  const activeSceneIdx = canSplit
    ? Math.min(Math.floor(playheadTimeSec / (totalDurationSec! / scenes.length)), scenes.length - 1)
    : -1;

  if (scenes.length === 0) {
    return (
      <div className="space-y-4">
        <div className="text-center py-8">
          <Film className="h-10 w-10 text-white/50 mx-auto mb-3" />
          <p className="text-sm font-bold text-white/50">{t("clipGeneratorSection.emptyTitle")}</p>
          <p className="text-[11px] text-white/50 mt-1">{t("clipGeneratorSection.emptyBody")}</p>
          <button
            type="button"
            onClick={() => { markMutated(); setScenes([makeBlankScene(0)]); }}
            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-primary/30 bg-primary/10 text-primary text-xs font-bold hover:bg-primary/20 transition-colors"
          >
            <Plus className="h-3.5 w-3.5" /> {t("clipGeneratorSection.addFirstClip")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">

      {/* ── Auto Director: song → shoot-ready video plan (auto or manual) ── */}
      <AutoDirectorPanel
        scenes={scenes}
        setScenes={setScenes}
        captions={settings.captions.lines}
        totalDurationSec={totalDurationSec ?? null}
        songTitle={songTitle}
        artistName={artistName}
        artistVault={artistVault}
        getAccessToken={getAccessToken}
        onMutated={markMutated}
      />

      {/* ── Global save / undo status bar ── */}
      {(timelineSaveMsg || reorderStatus || undoSnapshot) && (
        <div className={`flex items-center gap-3 px-4 py-2.5 rounded-xl border text-xs font-semibold ${
          timelineSaveMsgType === "error" || reorderStatus === "failed"
            ? "border-red-500/30 bg-red-500/[0.06] text-red-400"
            : timelineSaveMsg || reorderStatus === "saved"
            ? "border-green-500/30 bg-green-500/[0.06] text-green-400"
            : "border-white/[0.07] bg-white/[0.02] text-white/50"
        }`}>
          {timelineSaveMsg ? (
            <>
              {timelineSaveMsgType === "saved"
                ? <CheckCircle2 className="h-4 w-4 shrink-0" />
                : <AlertCircle className="h-4 w-4 shrink-0" />}
              {timelineSaveMsg}
            </>
          ) : reorderStatus === "saved" ? (
            <><CheckCircle2 className="h-4 w-4 shrink-0" /> {t("clipGeneratorSection.orderSaved")}</>
          ) : reorderStatus === "failed" ? (
            <><AlertCircle className="h-4 w-4 shrink-0" /> {t("clipGeneratorSection.orderSaveFailed")}</>
          ) : (
            <><span className="h-4 w-4 shrink-0 inline-flex items-center justify-center"><span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" /></span> {t("clipGeneratorSection.savingLabel")}</>
          )}
          {undoSnapshot && (
            <button type="button" onClick={undoReorder}
              className="ml-auto flex items-center gap-1.5 px-3 py-1 rounded-lg border border-white/10 bg-white/[0.04] text-white/60 hover:text-white hover:border-white/20 transition-colors text-xs font-bold">
              <Undo2 className="h-3.5 w-3.5" /> {t("clipGeneratorSection.undoReorder")}
            </button>
          )}
        </div>
      )}

      {/* ── Split status ── */}
      {splitStatus !== "idle" && (
        <div className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-semibold ${
          splitStatus === "done"
            ? "border-green-500/30 bg-green-500/[0.06] text-green-400"
            : "border-red-500/30 bg-red-500/[0.06] text-red-400"
        }`}>
          {splitStatus === "done"
            ? <><Check className="h-4 w-4 shrink-0" /> {t("clipGeneratorSection.splitDone")}</>
            : <><AlertCircle className="h-4 w-4 shrink-0" /> {splitError}</>}
        </div>
      )}

      {/* ── Upload status ── */}
      {uploadStatus !== "idle" && (
        <div className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-semibold ${
          uploadStatus === "done"
            ? "border-green-500/30 bg-green-500/[0.06] text-green-400"
            : uploadStatus === "error"
            ? "border-red-500/30 bg-red-500/[0.06] text-red-400"
            : "border-primary/25 bg-primary/[0.05] text-primary/70"
        }`}>
          {uploadStatus === "uploading" && <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}
          {uploadStatus === "done" && <CheckCircle2 className="h-4 w-4 shrink-0" />}
          {uploadStatus === "error" && <AlertCircle className="h-4 w-4 shrink-0" />}
          {uploadStatus === "uploading" && t("clipGeneratorSection.uploadingClip")}
          {uploadStatus === "done" && t("clipGeneratorSection.uploadDone")}
          {uploadStatus === "error" && (
            <span>{t("clipGeneratorSection.uploadFailedPrefix", { msg: uploadError ?? t("clipGeneratorSection.unknownError") })}</span>
          )}
        </div>
      )}

      {/* ── Enhance Scene Prompts ── */}
      <div className="rounded-xl border border-primary/20 bg-primary/[0.04] p-4 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="space-y-0.5">
            <p className="text-sm font-black text-white/80 flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-primary" />
              {t("clipGeneratorSection.enhanceTitle")}
            </p>
            <p className="text-[11px] text-white/50 leading-relaxed">
              {t("clipGeneratorSection.enhanceBodyStart")}
              <span className="ml-1 text-green-400 font-semibold">{t("clipGeneratorSection.enhanceFreeNote")}</span>
            </p>
          </div>
          <Button
            size="sm"
            onClick={handleEnhanceAll}
            disabled={enhancing || !getAccessToken || scenes.length === 0}
            className="gap-1.5 bg-primary/15 border border-primary/40 text-primary hover:bg-primary/25 font-bold shrink-0 h-8"
            variant="outline"
            data-testid="btn-enhance-all-prompts"
          >
            {enhancing ? (
              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {enhanceProgress ? t("clipGeneratorSection.enhancingProgress", { done: enhanceProgress.done, total: enhanceProgress.total }) : t("clipGeneratorSection.enhancingPlain")}</>
            ) : (
              <><Sparkles className="h-3.5 w-3.5" /> {t("clipGeneratorSection.enhanceTitle")}</>
            )}
          </Button>
        </div>
        {enhancing && enhanceProgress && (
          <div className="h-1 w-full rounded-full bg-white/5 overflow-hidden">
            <div className="h-full bg-primary/70 transition-all duration-300 rounded-full"
              style={{ width: `${(enhanceProgress.done / enhanceProgress.total) * 100}%` }} />
          </div>
        )}
        {enhanceStatus && (
          <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold ${
            enhanceStatus.type === "success" ? "border-green-500/25 bg-green-500/[0.07] text-green-400"
              : enhanceStatus.type === "warning" ? "border-yellow-500/25 bg-yellow-500/[0.07] text-yellow-400"
              : "border-red-500/25 bg-red-500/[0.07] text-red-400"
          }`}>
            {enhanceStatus.type === "success" ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
            {enhanceStatus.message}
          </div>
        )}
      </div>

      {/* ── Timeline editing toolbar ── */}
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("clipGeneratorSection.timelineControls")}</p>
          <button aria-expanded={showMoreClipControls}
            type="button"
            onClick={() => setShowMoreClipControls((v) => !v)}
            className="flex items-center gap-1 text-[10px] font-bold text-white/50 hover:text-white/60 transition-colors"
            data-testid="btn-more-clip-options"
          >
            {showMoreClipControls ? t("clipGeneratorSection.hideOptions") : t("clipGeneratorSection.moreOptions")}
            {showMoreClipControls ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        </div>

        {/* Add Clip row */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Add Clip dropdown */}
          <div className="relative">
            <div className="flex items-stretch rounded-lg border border-white/15 overflow-hidden">
              <button
                type="button"
                onClick={() => addClipAt(insertMode)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-white/[0.04] text-white/60 hover:text-white hover:bg-white/10 transition-colors text-xs font-bold"
                title={t(INSERT_MODE_LABELS[insertMode])}
              >
                <Plus className="h-3.5 w-3.5" />
                {t("clipGeneratorSection.addClip")}
              </button>
              <button aria-expanded={showInsertMenu}
                type="button"
                onClick={(e) => { e.stopPropagation(); setShowInsertMenu((v) => !v); }}
                className="flex items-center px-2 border-l border-white/10 bg-white/[0.04] text-white/50 hover:text-white hover:bg-white/10 transition-colors"
                aria-label={t("clipGeneratorSection.chooseInsertPosition")}
                title={t("clipGeneratorSection.chooseInsertPosition")}
              >
                <ChevronDown className="h-3 w-3" />
              </button>
            </div>
            {showInsertMenu && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-full mt-1 left-0 z-50 min-w-[200px] rounded-xl border border-white/10 bg-zinc-900 shadow-xl shadow-black/40 py-1 text-xs"
              >
                {(["end", "before", "after", "playhead"] as InsertMode[]).map((mode) => (
                  <button aria-pressed={insertMode === mode}
                    key={mode}
                    type="button"
                    onClick={() => {
                      setInsertMode(mode);
                      setShowInsertMenu(false);
                      addClipAt(mode);
                    }}
                    className={`w-full flex items-center gap-2 px-3 py-2 hover:bg-white/5 transition-colors text-left ${
                      insertMode === mode ? "text-primary" : "text-white/60"
                    }`}
                  >
                    {insertMode === mode && <Check className="h-3 w-3 shrink-0" />}
                    {insertMode !== mode && <span className="w-3" />}
                    {t(INSERT_MODE_LABELS[mode])}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Upload Clip — always visible (was buried under "More options") */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadStatus === "uploading"}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/[0.04] text-white/60 hover:text-white hover:bg-white/10 transition-colors text-xs font-bold disabled:opacity-50"
            title={t("clipGeneratorSection.uploadVideoTitle")}
          >
            {uploadStatus === "uploading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {t("clipGeneratorSection.uploadVideo")}
          </button>
          <input aria-label={t("clipGeneratorSection.uploadFileAria")}
            ref={fileInputRef}
            type="file"
            accept="video/*"
            className="hidden"
            onChange={handleUploadClip}
          />

          {/* Create All — runs sequentially so each scene can chain from the one before it */}
          {(scenesWithoutClip.length > 0 || createAllQueue.length > 0) && (
            <Button
              size="sm"
              onClick={startCreateAll}
              disabled={createAllQueue.length > 0}
              className="gap-2 bg-primary/15 border border-primary/40 text-primary hover:bg-primary/25 font-bold text-xs h-8 disabled:opacity-70"
              variant="outline"
              data-testid="btn-create-all-clips"
            >
              {createAllQueue.length > 0 ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span data-testid="text-create-all-progress">
                    {t("clipGeneratorSection.generatingProgress", { current: createAllTotal - createAllQueue.length + 1, total: createAllTotal })}
                  </span>
                </>
              ) : (
                <>
                  <Video className="h-3.5 w-3.5" />
                  {t("clipGeneratorSection.createAllBtn", { count: scenesWithoutClip.length })}
                </>
              )}
            </Button>
          )}
        </div>

        {showMoreClipControls && (
          <div className="space-y-3 pt-1 border-t border-white/10">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Upload Clip */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadStatus === "uploading"}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/[0.04] text-white/60 hover:text-white hover:bg-white/10 transition-colors text-xs font-bold disabled:opacity-50"
                title={t("clipGeneratorSection.uploadClipTitle")}
              >
                {uploadStatus === "uploading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                {t("clipGeneratorSection.uploadClip")}
              </button>

              {/* Split at playhead */}
              <button
                type="button"
                onClick={splitAtPlayhead}
                disabled={!canSplit}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/[0.04] text-white/60 hover:text-white hover:bg-white/10 transition-colors text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                title={canSplit ? t("clipGeneratorSection.splitTitleCan", { n: activeSceneIdx + 1, s: playheadTimeSec.toFixed(1) }) : t("clipGeneratorSection.splitTitleNoAudio")}
              >
                <Scissors className="h-3.5 w-3.5" />
                {t("clipGeneratorSection.splitLabel")}
              </button>
            </div>

            {/* Selected scene indicator */}
            {selectedSceneId && (() => {
              const selIdx = scenes.findIndex((s) => s.id === selectedSceneId);
              const selScene = scenes[selIdx];
              if (!selScene) return null;
              return (
                <div className="flex items-center gap-2 text-[10px] text-white/50">
                  <div className="h-1 w-1 rounded-full bg-primary/60" />
                  <span>
                    {t("clipGeneratorSection.selectedPrefix")} <span className="text-white/60 font-semibold">{t("clipGeneratorSection.selectedScene", { n: selIdx + 1, section: selScene.section || "New Clip" })}</span>
                    {" "}{t("clipGeneratorSection.selectedInserts")} <span className="text-primary/70 font-semibold">{t(INSERT_MODE_LABELS[insertMode])}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedSceneId(null)}
                    className="ml-auto text-white/50 hover:text-white/60 transition-colors"
                    aria-label={t("clipGeneratorSection.clearSelectionAria")}
                    title={t("clipGeneratorSection.clearSelectionAria")}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })()}

            {/* Playhead / split info */}
            {canSplit && (
              <div className="flex items-center gap-2 text-[10px] text-white/50">
                <Clock className="h-3 w-3 shrink-0" />
                <span>
                  {t("clipGeneratorSection.playheadLabel")} <span className="text-white/50">{playheadTimeSec.toFixed(2)}s</span>
                  {activeSceneIdx >= 0 && (
                    <> {t("clipGeneratorSection.activeSceneLabel")} <span className="text-white/50">{t("clipGeneratorSection.sceneLabel", { n: activeSceneIdx + 1 })}</span></>
                  )}
                </span>
              </div>
            )}

            {/* Debug status (collapsed) */}
            <details className="group">
              <summary className="text-[9px] font-bold text-white/50 uppercase tracking-widest cursor-pointer list-none hover:text-white/50 transition-colors">
                {t("clipGeneratorSection.debugSummary")}
              </summary>
              <div className="pt-1.5 flex flex-wrap gap-x-4 gap-y-0.5">
                {([
                  ["grid cols",    "1 / 2 / 3"],
                  ["clip count",   String(scenes.length)],
                  ["no clip",      String(scenes.filter((s) => !sceneHasClip(s)).length)],
                  ["selected",     selectedSceneId ? `Scene ${scenes.findIndex((s) => s.id === selectedSceneId) + 1}` : "none"],
                  ["drag reorder", "yes ✓"],
                ] as [string, string][]).map(([k, v]) => (
                  <span key={k} className="flex items-center gap-1">
                    <span className="text-[8px] font-mono text-white/50">{k}</span>
                    <span className={`text-[8px] font-bold ${v.includes("✓") ? "text-green-400/50" : v === "none" ? "text-white/50" : "text-[#C9A84C]/50"}`}>{v}</span>
                  </span>
                ))}
              </div>
            </details>
          </div>
        )}
      </div>

      {/* ── Scene count ── */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <p className="text-xs font-black text-white/60 uppercase tracking-widest">
          {scenes.length === 1 ? t("clipGeneratorSection.sceneCountOne") : t("clipGeneratorSection.sceneCountOther", { count: scenes.length })}
          {scenesWithoutClip.length > 0 && (
            <span className="ml-1.5 text-white/50 font-normal normal-case tracking-normal">
              {t("clipGeneratorSection.withoutClipSuffix", { count: scenesWithoutClip.length })}
            </span>
          )}
        </p>
        {selectedSceneId && (
          <p className="text-[10px] text-white/50">{t("clipGeneratorSection.clickToSelectHint")}</p>
        )}
      </div>

      {/* ── Scene cards grid ── */}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={scenes.map((s) => s.id)} strategy={rectSortingStrategy}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {scenes.map((scene, i) => (
              <SortableSceneCard key={scene.id} id={scene.id}>
                {(dragHandleProps, isDragging) => (
                  <SceneClipCard
                    scene={scene}
                    index={i}
                    totalScenes={scenes.length}
                    hasArtist={hasArtist}
                    artistVault={artistVault}
                    projectId={projectId}
                    settings={settings}
                    isSelected={selectedSceneId === scene.id}
                    onSelect={() => setSelectedSceneId((prev) => prev === scene.id ? null : scene.id)}
                    onUpdateScene={updateScene}
                    onPatchClip={patchClip}
                    timing={sceneTimings[i]}
                    onSetDuration={(d) => setSceneDuration(scene.id, d)}
                    onMove={move}
                    onMoveToStart={moveToStart}
                    onMoveToEnd={moveToEnd}
                    onDuplicate={duplicate}
                    onRemove={remove}
                    onPreview={onPreview}
                    previewSceneId={previewSceneId}
                    createAllTrigger={scene.id === activeCreateAllId ? createAllTrigger : 0}
                    isEnhanced={enhancedIds.has(scene.id)}
                    dragHandleProps={dragHandleProps}
                    isDragging={isDragging}
                    previousClipUrl={getPreviousClipUrl(scenes, i)}
                    siblingClips={clipOptions.filter((o) => o.id !== scene.id)}
                  />
                )}
              </SortableSceneCard>
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}

/* ── Precise duration input — keyboard accessible, commits on blur/Enter.
 *  Local text state while editing so typing never fights reformatting. ── */
function DurationInput({
  index,
  seconds,
  onCommit,
}: {
  index: number;
  seconds: number;
  onCommit: (durSec: number) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? String(Math.round(seconds * 10) / 10);

  function commit() {
    if (text === null) return;
    const v = parseFloat(text);
    if (isFinite(v) && v > 0) onCommit(v);
    setText(null);
  }

  return (
    <Input
      id={`scene-duration-${index}`}
      data-testid={`input-duration-${index}`}
      type="number"
      min={0.1}
      step={0.1}
      value={shown}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setText(null);
      }}
      className="h-8 text-xs font-mono bg-white/[0.04] border-white/[0.1] text-white/80 focus:border-primary/50"
      aria-label={t("clipGeneratorSection.durationAria", { n: index + 1 })}
    />
  );
}

/* ── Sortable wrapper ────────────────────────────────────────── */function SortableSceneCard({
  id,
  children,
}: {
  id: string;
  children: (dragHandleProps: React.HTMLAttributes<HTMLElement>, isDragging: boolean) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 50 : undefined, opacity: isDragging ? 0.85 : 1 }}
    >
      {children({ ...attributes, ...listeners }, isDragging)}
    </div>
  );
}

/* ── Individual scene clip card ─────────────────────────────── */
interface SceneClipCardProps {
  scene: SceneData;
  index: number;
  totalScenes: number;
  hasArtist: boolean;
  artistVault?: ArtistVault | null;
  projectId?: string | null;
  settings: EditorSettings;
  isSelected?: boolean;
  onSelect: () => void;
  onUpdateScene: (id: string, patch: Partial<SceneData>) => void;
  onPatchClip: (sceneId: string, patch: Partial<ReturnType<typeof getClipEdit>>) => void;
  /** Computed timeline placement (same math the master player + export use). */
  timing?: SceneTiming;
  /** Set this scene's duration in seconds (precise, 0.1s). Later scenes shift. */
  onSetDuration?: (durSec: number) => void;
  onMove: (index: number, dir: -1 | 1) => void;
  onMoveToStart: (index: number) => void;
  onMoveToEnd: (index: number) => void;
  onDuplicate: (index: number) => void;
  onRemove: (id: string) => void;
  onPreview?: (sceneId: string) => void;
  previewSceneId?: string | null;
  createAllTrigger: number;
  isEnhanced?: boolean;
  dragHandleProps?: React.HTMLAttributes<HTMLElement>;
  isDragging?: boolean;
  previousClipUrl?: string | null;
  /** Clips from other scenes, available for free reuse on this scene. */
  siblingClips: { id: string; label: string; url: string }[];
}

function SceneClipCard({
  scene,
  index,
  totalScenes,
  hasArtist,
  artistVault,
  projectId,
  settings,
  isSelected,
  onSelect,
  onUpdateScene,
  onPatchClip,
  onMove,
  onMoveToStart,
  onMoveToEnd,
  onDuplicate,
  onRemove,
  onPreview,
  previewSceneId,
  createAllTrigger,
  isEnhanced,
  dragHandleProps,
  isDragging,
  previousClipUrl,
  siblingClips,
  timing,
  onSetDuration,
}: SceneClipCardProps) {
  const { t } = useTranslation();
  const [detailOpen, setDetailOpen] = useState(false);
  const [clipUrlDraft, setClipUrlDraft] = useState("");
  const [reuseError, setReuseError] = useState<string | null>(null);

  function applyReusedClip() {
    const url = clipUrlDraft.trim();
    if (!/^https?:\/\//i.test(url)) {
      setReuseError(t("clipGeneratorSection.reuseErrInvalidUrl"));
      return;
    }
    setReuseError(null);
    onUpdateScene(scene.id, { demoClipUrl: url, generationStatus: "completed", clipReusedIntentionally: true });
    setClipUrlDraft("");
  }

  const hasClip        = sceneHasClip(scene);
  const edit           = getClipEdit(settings, scene.id);
  const isPreviewing   = previewSceneId === scene.id;
  const hasConsistency = (scene.aiVideoPrompt ?? "").startsWith(CONSISTENCY_MARKER);

  return (
    <div
      className={`rounded-xl border overflow-hidden flex flex-col transition-all ${
        isDragging
          ? "border-primary/60 bg-primary/[0.08] shadow-xl shadow-primary/20"
          : isSelected
          ? "border-primary/70 bg-primary/[0.06] shadow-[0_0_18px_rgba(234,179,8,0.1)] ring-1 ring-primary/30"
          : isPreviewing
          ? "border-primary/50 bg-primary/[0.04] shadow-[0_0_18px_rgba(234,179,8,0.07)]"
          : "border-white/[0.08] bg-white/[0.02]"
      }`}
      data-testid={`clip-gen-card-${index}`}
    >
      {/* ── Header — click to select (keyboard: Enter/Space, same toggle) ── */}
      <div
        className="flex items-center gap-2 px-3 py-2 border-b border-white/10 cursor-pointer hover:bg-white/[0.02] transition-colors"
        onClick={onSelect}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        aria-label={isSelected ? t("clipGeneratorSection.deselectAria", { n: index + 1 }) : t("clipGeneratorSection.selectAria", { n: index + 1 })}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        title={isSelected ? t("clipGeneratorSection.clickDeselectTitle") : t("clipGeneratorSection.clickSelectTitle")}
      >
        {dragHandleProps && (
          <div
            {...dragHandleProps}
            onClick={(e) => e.stopPropagation()}
            className="shrink-0 cursor-grab active:cursor-grabbing text-white/50 hover:text-white/50 transition-colors touch-none"
            title={t("clipGeneratorSection.dragTitle")}
          >
            <GripVertical className="h-3.5 w-3.5" />
          </div>
        )}
        <div className="h-6 w-6 rounded-md bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
          <span className="text-[10px] font-black text-primary">{index + 1}</span>
        </div>

        <div className="flex-1 min-w-0 flex items-center gap-1 flex-wrap">
          {scene.section && (
            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border truncate max-w-[90px] ${sectionColor(scene.section)}`}>
              {scene.section}
            </span>
          )}
          {isEnhanced && (
            <span className="flex items-center gap-0.5 px-1 py-0.5 rounded-full bg-primary/[0.15] border border-primary/30 text-[8px] font-bold text-primary shrink-0">
              <Sparkles className="h-2 w-2" /> {t("clipGeneratorSection.enhancedBadge")}
            </span>
          )}
          {hasConsistency && (
            <span className="flex items-center gap-0.5 px-1 py-0.5 rounded-full bg-green-500/[0.12] border border-green-500/25 text-[8px] font-bold text-green-400 shrink-0">
              <ShieldCheck className="h-2 w-2" /> {t("clipGeneratorSection.consistentBadge")}
            </span>
          )}
          {isSelected && (
            <span className="flex items-center gap-0.5 px-1 py-0.5 rounded-full bg-primary/20 border border-primary/40 text-[8px] font-black text-primary shrink-0">
              {t("clipGeneratorSection.selectedBadge")}
            </span>
          )}
        </div>

        {hasClip ? (
          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full border border-green-500/30 bg-green-500/10 text-green-400 shrink-0">{t("clipGeneratorSection.readyBadge")}</span>
        ) : (
          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full border border-white/10 text-white/50 shrink-0">{t("clipGeneratorSection.noClipBadge")}</span>
        )}
      </div>

      {/* ── Thumbnail ── */}
      <div className="relative h-[110px] bg-black shrink-0">
        {hasClip ? (
          <video src={scene.demoClipUrl ?? undefined} muted preload="metadata" playsInline className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2">
            <Film className="h-8 w-8 text-white/50" />
          </div>
        )}
        {hasClip && onPreview && (
          <button
            type="button"
            onClick={() => onPreview(scene.id)}
            data-testid={`btn-preview-clip-${index}`}
            className="absolute inset-0 flex items-center justify-center bg-transparent hover:bg-black/40 transition-colors group"
            aria-label={t("clipGeneratorSection.previewAria")}
          >
            {isPreviewing ? (
              <div className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-primary text-black text-[9px] font-black shadow-lg">
                <Eye className="h-2.5 w-2.5" /> {t("clipGeneratorSection.inMasterPlayer")}
              </div>
            ) : (
              <div className="h-10 w-10 rounded-full bg-black/60 border border-white/20 flex items-center justify-center backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity">
                <Eye className="h-4 w-4 text-white" />
              </div>
            )}
          </button>
        )}
        {!hasClip && (
          <button type="button" onClick={() => setDetailOpen(true)} className="absolute inset-0 flex items-center justify-center">
            <span className="text-[10px] text-white/50 hover:text-primary font-bold transition-colors">{t("clipGeneratorSection.generateClipCta")}</span>
          </button>
        )}
      </div>

      {/* ── Quick action row ── */}
      <div className="px-2 py-1.5 flex items-center gap-1 flex-wrap">
        {timing && (
          <span
            className="flex items-center gap-1 text-[9px] font-mono text-white/50 shrink-0 mr-1"
            title={t("clipGeneratorSection.timingTitle")}
            data-testid={`timing-readout-${index}`}
          >
            <Clock className="h-3 w-3 text-white/50" />
            {formatClock(timing.startSec)}–{formatClock(timing.endSec)}
          </span>
        )}
        {hasClip && (
          <button aria-pressed={scene.approved}
            type="button"
            onClick={() => onUpdateScene(scene.id, { approved: !scene.approved })}
            data-testid={`btn-approve-${index}`}
            className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors shrink-0 ${
              scene.approved
                ? "border-primary/50 bg-primary/15 text-primary"
                : "border-white/10 bg-white/[0.03] text-white/50 hover:text-primary hover:border-primary/30"
            }`}
          >
            <CheckCircle2 className="h-3 w-3" />
            {scene.approved ? t("clipGeneratorSection.approvedLabel") : t("clipGeneratorSection.approveLabel")}
          </button>
        )}

        <div className="flex items-center gap-0.5 ml-auto">
          <IconBtn title={t("clipGeneratorSection.moveToStart")} disabled={index === 0} onClick={() => onMoveToStart(index)} testId={`btn-start-${index}`}>
            <ChevronsUp className="h-3 w-3" />
          </IconBtn>
          <IconBtn title={t("clipGeneratorSection.moveUp")} disabled={index === 0} onClick={() => onMove(index, -1)} testId={`btn-up-${index}`}>
            <ArrowUp className="h-3 w-3" />
          </IconBtn>
          <IconBtn title={t("clipGeneratorSection.moveDown")} disabled={index === totalScenes - 1} onClick={() => onMove(index, 1)} testId={`btn-down-${index}`}>
            <ArrowDown className="h-3 w-3" />
          </IconBtn>
          <IconBtn title={t("clipGeneratorSection.moveToEnd")} disabled={index === totalScenes - 1} onClick={() => onMoveToEnd(index)} testId={`btn-end-${index}`}>
            <ChevronsDown className="h-3 w-3" />
          </IconBtn>
          <IconBtn title={t("clipGeneratorSection.duplicateClip")} onClick={() => onDuplicate(index)} testId={`btn-dup-${index}`}>
            <Copy className="h-3 w-3" />
          </IconBtn>
          <IconBtn title={t("clipGeneratorSection.rippleDelete")} danger onClick={() => onRemove(scene.id)} testId={`btn-rem-${index}`}>
            <Trash2 className="h-3 w-3" />
          </IconBtn>
          <button aria-expanded={detailOpen}
            type="button"
            onClick={() => setDetailOpen((o) => !o)}
            className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
              detailOpen
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-white/10 bg-white/[0.03] text-white/50 hover:text-white/70"
            }`}
          >
            {detailOpen ? t("clipGeneratorSection.detailsOpen") : t("clipGeneratorSection.detailsClosed")}
          </button>
        </div>
      </div>

      {/* ── Expandable detail / edit panel ── */}
      {detailOpen && (
        <div className="border-t border-white/10 px-3 py-3 space-y-3">
          {/* Lyric / action line */}
          {(scene.lyricLine || scene.action) && (
            <p className="text-[10px] text-white/50 italic leading-snug">
              "{scene.lyricLine || scene.action}"
            </p>
          )}

          {/* ── Timing — precise scene placement on the song timeline ── */}
          {timing && onSetDuration && (
            <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5">
              <p className="text-[10px] font-bold text-white/50 mb-2 flex items-center gap-1.5">
                <Clock className="h-3 w-3" /> {t("clipGeneratorSection.timingHeading")}
              </p>
              <div className="flex items-end gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-[9px] text-white/50 font-bold mb-1">{t("clipGeneratorSection.startsAt")}</p>
                  <p className="text-xs font-mono text-white/70 h-8 flex items-center" data-testid={`timing-start-${index}`}>
                    {formatClock(timing.startSec)}
                  </p>
                </div>
                <div className="flex-1 min-w-0">
                  <label htmlFor={`scene-duration-${index}`} className="text-[9px] text-white/50 font-bold mb-1 block">
                    {t("clipGeneratorSection.durationSecLabel")}
                  </label>
                  <DurationInput index={index} seconds={timing.durationSec} onCommit={onSetDuration} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[9px] text-white/50 font-bold mb-1">{t("clipGeneratorSection.endsAt")}</p>
                  <p className="text-xs font-mono text-white/70 h-8 flex items-center" data-testid={`timing-end-${index}`}>
                    {formatClock(timing.endSec)}
                  </p>
                </div>
              </div>
              <p className="text-[9px] text-white/50 mt-2 leading-snug">
                {t("clipGeneratorSection.timingNote")}
              </p>
            </div>
          )}

          {/* AI Prompt */}
          {scene.aiVideoPrompt && (
            <details className="group">
              <summary className="text-[10px] text-white/50 hover:text-white/60 cursor-pointer font-bold list-none flex items-center gap-1.5">
                <Eye className="h-3 w-3" /> {t("clipGeneratorSection.videoPromptSummary")}
              </summary>
              <pre className="mt-1.5 text-[10px] text-white/50 leading-relaxed whitespace-pre-wrap bg-white/[0.02] border border-white/10 rounded-lg px-3 py-2 font-mono max-h-28 overflow-y-auto">
                {scene.aiVideoPrompt}
              </pre>
            </details>
          )}

          {hasArtist && !hasConsistency && (
            <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-primary/[0.06] border border-primary/20">
              <ShieldCheck className="h-3 w-3 text-primary shrink-0" />
              <p className="text-[9px] text-primary/70 leading-snug">
                {t("clipGeneratorSection.consistencyNote", { name: artistVault!.artist_name })}
              </p>
            </div>
          )}

          {/* Generate / Regenerate */}
          <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5">
            <InlineRunwayGenerator
              scene={scene}
              onUpdate={(patch) => onUpdateScene(scene.id, patch)}
              artistVault={artistVault}
              projectId={projectId}
              createAllTrigger={createAllTrigger}
              previousClipUrl={previousClipUrl}
            />
          </div>

          {/* Reuse an existing clip — free, no regeneration, no re-upload */}
          {!hasClip && (
            <div className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5">
              <p className="text-[10px] font-bold text-white/50 mb-1.5 flex items-center gap-1.5">
                <Link2 className="h-3 w-3" /> {t("clipGeneratorSection.reuseHeading")}
              </p>
              <p className="text-[9px] text-white/50 mb-2 leading-snug">
                {t("clipGeneratorSection.reuseBody")}
              </p>
              {siblingClips.length > 0 && (
                <select
                  value=""
                  onChange={(e) => { if (e.target.value) setClipUrlDraft(e.target.value); }}
                  className="w-full h-8 text-xs bg-white/[0.04] border border-white/[0.1] rounded-md text-white/80 px-2 mb-2"
                  data-testid={`select-reuse-clip-${index}`}
                  aria-label={t("clipGeneratorSection.reuseSelectAria")}
                >
                  <option value="">{t("clipGeneratorSection.reuseSelectPlaceholder")}</option>
                  {siblingClips.map((c) => (
                    <option key={c.id} value={c.url}>{c.label}</option>
                  ))}
                </select>
              )}
              <div className="flex items-center gap-2">
                <Input
                  value={clipUrlDraft}
                  onChange={(e) => setClipUrlDraft(e.target.value)}
                  placeholder={t("clipGeneratorSection.reuseInputPlaceholder")}
                  className="h-8 text-xs bg-white/[0.04] border-white/[0.1] text-white/80"
                  data-testid={`input-reuse-clip-${index}`}
                  aria-label={t("clipGeneratorSection.reuseInputAria")}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={!clipUrlDraft.trim()}
                  onClick={applyReusedClip}
                  data-testid={`btn-reuse-clip-${index}`}
                >
                  <Check className="h-3 w-3 mr-1" /> {t("clipGeneratorSection.useClipBtn")}
                </Button>
              </div>
              {reuseError && (
                <p className="text-[9px] text-red-400 mt-1.5">{reuseError}</p>
              )}
            </div>
          )}

          {/* Clip editing controls */}
          {hasClip && (
            <div className="space-y-2.5">
              {/* Quick toggles */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onPatchClip(scene.id, { muted: !edit.muted })}
                  data-testid={`btn-mute-${index}`}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
                    edit.muted
                      ? "border-red-500/40 bg-red-500/10 text-red-300"
                      : "border-white/10 bg-white/[0.03] text-white/50 hover:text-white/70"
                  }`}
                >
                  {edit.muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                  {edit.muted ? t("clipGeneratorSection.mutedLabel") : t("clipGeneratorSection.muteClipLabel")}
                </button>
              </div>

              {/* Trim · Volume · Fade · Replace */}
              <Collapsible title={t("clipGeneratorSection.trimCollapsibleTitle")}>
                <div className="space-y-3">
                  <Field label={t("clipGeneratorSection.trimStartLabel")} hint={`${edit.trimStart.toFixed(1)}s`}>
                    <Slider value={[edit.trimStart]} min={0} max={15} step={0.5}
                      onValueChange={([v]) => onPatchClip(scene.id, { trimStart: v ?? 0 })} />
                  </Field>
                  <Field label={t("clipGeneratorSection.trimEndLabel")} hint={`${edit.trimEnd.toFixed(1)}s`}>
                    <Slider value={[edit.trimEnd]} min={0} max={15} step={0.5}
                      onValueChange={([v]) => onPatchClip(scene.id, { trimEnd: v ?? 0 })} />
                  </Field>
                  <Field label={t("clipGeneratorSection.clipVolumeLabel")} hint={`${edit.volume}%`}>
                    <Slider value={[edit.volume]} min={0} max={100} step={5}
                      onValueChange={([v]) => onPatchClip(scene.id, { volume: v ?? 100 })} />
                  </Field>
                  <Field label={t("clipGeneratorSection.fadeInLabel")} hint={`${edit.fadeIn.toFixed(1)}s`}>
                    <Slider value={[edit.fadeIn]} min={0} max={5} step={0.1}
                      onValueChange={([v]) => onPatchClip(scene.id, { fadeIn: v ?? 0 })} />
                  </Field>
                  <Field label={t("clipGeneratorSection.fadeOutLabel")} hint={`${edit.fadeOut.toFixed(1)}s`}>
                    <Slider value={[edit.fadeOut]} min={0} max={5} step={0.1}
                      onValueChange={([v]) => onPatchClip(scene.id, { fadeOut: v ?? 0 })} />
                  </Field>
                  <Field label={t("clipGeneratorSection.replaceUrlLabel")}>
                    <div className="flex items-center gap-2">
                      <Link2 className="h-4 w-4 text-white/50 shrink-0" />
                      <Input aria-label={t("clipGeneratorSection.replaceUrlLabel")}
                        value={edit.replaceUrl ?? ""}
                        onChange={(e) => onPatchClip(scene.id, { replaceUrl: e.target.value || null })}
                        placeholder="https://…"
                        className="h-8 text-xs bg-white/[0.04] border-white/[0.1] text-white/80"
                        data-testid={`input-replace-${index}`}
                      />
                    </div>
                  </Field>
                </div>
              </Collapsible>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
