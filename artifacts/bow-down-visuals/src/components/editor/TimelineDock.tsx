import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { uploadClipDirect } from "../../lib/clip-upload";
/**
 * TimelineDock — persistent full-width bottom timeline for the Studio editor.
 *
 * Always mounted (visible across every editor tab, not just "Studio"), and
 * spans the entire bottom of the viewport left-to-right. Wraps the master
 * player's audio clock (currentTime/isPlaying/onSeek/onTogglePlay/onRestart)
 * and provides:
 *   - Beat-grid detection + snapping for trims, split, and export range.
 *   - Drag-to-reorder clips (dnd-kit, flex-basis layout keeps them
 *     back-to-back — no gaps or overlaps are structurally possible).
 *   - Split tool at the playhead.
 *   - Right-click context menus for the clips AND the audio (song) lane
 *     (song split / volume / mute / fades / crop / sync mode / loop).
 *   - Drag-to-fade audio handles (replaces the old boolean fade toggle).
 *   - Drag-select export range, synced with ExportSection's exportRange.
 *   - Zoom.
 */
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  Play, Pause, SkipBack, ZoomIn, ZoomOut, Scissors, Film, Music2,
  AlertTriangle, RotateCcw, PlusSquare, RefreshCw, Repeat, LayoutList, Waves, ChevronDown, ChevronUp,
  Snowflake, Loader2, X, Share2, Download, Copy, ClipboardPaste, Trash2, Gauge,
  Rewind, Sparkles, Palette, ArrowLeftRight, Volume2, VolumeX, Pencil, Upload,
} from "lucide-react";
import { ClipContextMenu, type ContextMenuItem } from "./ClipContextMenu";
import { supabase } from "@/lib/supabase";
import { useToast } from "@/hooks/use-toast";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useShareClip } from "@/hooks/use-share-clip";
import { useIsAdmin, uploadLimitBytes, uploadLimitLabel } from "@/lib/use-is-admin";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";
import {
  DndContext, PointerSensor, useSensor, useSensors, closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext, horizontalListSortingStrategy, useSortable, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { SceneData } from "@/lib/scene-parser";
import { computeSceneTimings, computeManualTimings } from "@/lib/scene-timing";
import type { EditorSettings, ExportRangeMode, AudioVideoSyncMode, ClipEdit, ProToolsSettings, VideoAudioSync } from "@/lib/editor-settings";
import {
  defaultClipEdit, defaultColorCorrection, TRANSITIONS, EFFECTS, COLOR_GRADES, GRADE_PRESET_CORRECTIONS,
  TRANSITION_LABEL_KEYS, EFFECT_LABEL_KEYS, COLOR_GRADE_LABEL_KEYS,
  TIMELINE_DOCK_DEFAULT_HEIGHT, TIMELINE_DOCK_MIN_HEIGHT, TIMELINE_DOCK_MAX_HEIGHT,
} from "@/lib/editor-settings";
import { detectBeatGrid, snapToBeat, type BeatGrid } from "@/lib/beat-grid";
import { cropDragNext, dockHeightNext, fadeDragValue, loopDragNext, rangeDragNext, trimDragValue } from "@/lib/dock-drag";
import { isTimelineLocked, timelineLockedMessage } from "@/lib/timeline-lock";
import { batchIndices, clickSelection, deleteBatch, duplicateBatch } from "@/lib/timeline-batch";
import { buildSongAudioContextItems } from "@/lib/audio-context-menu";
import { getAudioPeaks, type AudioPeaks } from "@/lib/audio-peaks";
import { Shuffle, ListOrdered } from "lucide-react";

/** Audio/video sync mode options — migrated from the removed VideoTimeline component. */
const SYNC_MODES: {
  id: AudioVideoSyncMode;
  labelKey: string;
  shortKey: string;
  icon: React.ReactNode;
  descKey: string;
}[] = [
  { id: "keep-as-is",   labelKey: "timelineDock.syncKeepLabel",    shortKey: "timelineDock.syncKeepShort",    icon: <RotateCcw className="h-3 w-3" />,   descKey: "timelineDock.syncKeepDesc" },
  { id: "trim-audio",   labelKey: "timelineDock.syncTrimLabel",    shortKey: "timelineDock.syncTrimShort",    icon: <Scissors className="h-3 w-3" />,    descKey: "timelineDock.syncTrimDesc" },
  { id: "extend-video", labelKey: "timelineDock.syncExtendLabel",  shortKey: "timelineDock.syncExtendShort",  icon: <PlusSquare className="h-3 w-3" />,  descKey: "timelineDock.syncExtendDesc" },
  { id: "loop-clips",   labelKey: "timelineDock.syncLoopLabel",    shortKey: "timelineDock.syncLoopShort",    icon: <RefreshCw className="h-3 w-3" />,   descKey: "timelineDock.syncLoopDesc" },
  { id: "auto-fit",     labelKey: "timelineDock.syncAutoFitLabel", shortKey: "timelineDock.syncAutoFitShort", icon: <LayoutList className="h-3 w-3" />,  descKey: "timelineDock.syncAutoFitDesc" },
  { id: "fade-audio",   labelKey: "timelineDock.syncFadeLabel",    shortKey: "timelineDock.syncFadeShort",    icon: <Waves className="h-3 w-3" />,       descKey: "timelineDock.syncFadeDesc" },
];

const CLIP_COLORS = [
  "#7c3aed", "#2563eb", "#059669", "#d97706", "#dc2626",
  "#0891b2", "#7e22ce", "#1d4ed8", "#047857", "#b45309",
  "#b91c1c", "#0e7490",
];

function fmt(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function genId(): string {
  return `sc_${Math.random().toString(36).slice(2, 10)}`;
}

function tsRange(startSec: number, endSec: number): string {
  const f = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return `${f(startSec)}-${f(endSec)}`;
}

interface TimelineDockProps {
  scenes: SceneData[];
  setScenes?: (s: SceneData[]) => void;
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  currentTime: number;
  audioDuration: number | null;
  isPlaying: boolean;
  audioUrl: string | null;
  onSeek: (sec: number) => void;
  onTogglePlay: () => void;
  onRestart: () => void;
  selectedIdx: number | null;
  setSelectedIdx: (i: number | null) => void;
  /** Reports the dock's current rendered height (px) so other floating UI can avoid overlapping it. */
  onHeightChange?: (height: number) => void;
  /** Replaces a scene's clip URL (e.g. with a freeze-frame render). */
  onReplaceClipVideo?: (sceneId: string, url: string) => void;
  /** Compact audio-fallback warning pill rendered in the transport row (right side). */
  audioWarningPill?: React.ReactNode;
}

export function TimelineDock({
  scenes, setScenes, settings, setSettings,
  currentTime, audioDuration, isPlaying, audioUrl,
  onSeek, onTogglePlay, onRestart,
  selectedIdx, setSelectedIdx,
  onHeightChange,
  onReplaceClipVideo,
  audioWarningPill,
}: TimelineDockProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const { shareClip } = useShareClip();
  /* The clip pre-check mirrors the /api/upload-clip rail: members
     80 MB; the owner's account rides the server's 1 GB admin ceiling. */
  const isAdmin = useIsAdmin();
  const [zoom, setZoom] = useState(1);
  const [beatGrid, setBeatGrid] = useState<BeatGrid | null>(null);
  const [beatLoading, setBeatLoading] = useState(false);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [showSync, setShowSync] = useState(false);

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const dockRootRef = useRef<HTMLDivElement | null>(null);
  const trimDragRef = useRef<{
    side: "start" | "end"; sceneId: string; startX: number; startVal: number; clipDur: number; clipStart: number;
  } | null>(null);
  const fadeDragRef = useRef<{ side: "in" | "out"; startX: number; startVal: number } | null>(null);
  const rangeDragRef = useRef<{ side: "start" | "end" } | null>(null);
  const rangeCreateRef = useRef<{ startX: number; startTime: number; moved: boolean } | null>(null);
  const loopCreateRef = useRef<{ startX: number; startTime: number; moved: boolean } | null>(null);
  const loopDragRef = useRef<{ side: "start" | "end" } | null>(null);
  const cropDragRef = useRef<{ side: "start" | "end" } | null>(null);
  const moveDragRef = useRef<{ sceneId: string; startX: number; startVal: number } | null>(null);
  const resizeDragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  /* ── Beat grid detection ── */
  useEffect(() => {
    if (!audioUrl) { setBeatGrid(null); return; }
    let cancelled = false;
    setBeatLoading(true);
    detectBeatGrid(audioUrl, audioDuration).then((grid) => {
      if (!cancelled) { setBeatGrid(grid); setBeatLoading(false); }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioUrl]);

  const clipEdits = settings.clips ?? {};
  /* Timeline lock (Studio Editor → Lock Timeline): while locked, no clip in
     this dock can be moved, trimmed, split, deleted, or otherwise edited.
     Playback, selection, zoom, and export stay live. The page's wrapped
     setters refuse the same writes as a backstop (lib/timeline-lock.ts). */
  const timelineLocked = isTimelineLocked(settings);
  const isManual = settings.timelineLayout === "manual";
  const manualCalc = isManual ? computeManualTimings(scenes, audioDuration, clipEdits) : null;
  const sceneTimings = isManual ? manualCalc!.timings : computeSceneTimings(scenes, audioDuration);
  const durs = sceneTimings.map((t) => t.durationSec);
  const offsets = sceneTimings.map((t) => t.startSec);
  const clipsEnd = sceneTimings.reduce((m, t) => Math.max(m, t.endSec), 0);
  const totalDur = Math.max(audioDuration ?? 0, clipsEnd) || durs.reduce((a, b) => a + b, 0);

  const va = settings.musicStudio.videoAudio;
  const exportRange = settings.export.exportRange ?? { mode: "full" as ExportRangeMode, customStartSec: 0, customEndSec: 30 };
  const songCrop = settings.musicStudio.songCrop ?? { enabled: false, startSec: 0, endSec: 0 };
  const cropEndResolved = songCrop.endSec > songCrop.startSec ? songCrop.endSec : (audioDuration ?? totalDur);
  /* ── Loop-playback region (Shift+drag on waveform; toggle in transport) ── */
  const loop = settings.timelineLoop ?? { enabled: false, startSec: 0, endSec: 0 };
  const loopValid = loop.endSec > loop.startSec + 0.2 && loop.startSec >= 0;

  /* ── Loop playback: when the playhead reaches the loop end, wrap to the loop start ── */
  useEffect(() => {
    if (!isPlaying || !loop.enabled || !loopValid) return;
    if (currentTime >= loop.endSec) {
      onSeek(Math.max(0, loop.startSec));
    }
  }, [currentTime, isPlaying, loop.enabled, loopValid, loop.startSec, loop.endSec, onSeek]);

  /* ── Audio/video sync status — migrated from the removed VideoTimeline component ── */
  const syncMode = va.syncMode ?? "keep-as-is";
  const selectedSyncMode = SYNC_MODES.find((m) => m.id === syncMode) ?? SYNC_MODES[0]!;
  const syncAudioTotal = audioDuration ?? 0;
  const syncClipsTotal = clipsEnd;
  const syncDiffSec = Math.abs(syncAudioTotal - syncClipsTotal);
  const syncMismatch = syncAudioTotal > 0 && syncClipsTotal > 0 && syncDiffSec > 1.5;

  function setSyncMode(mode: AudioVideoSyncMode) {
    setSettings({
      ...settings,
      musicStudio: { ...settings.musicStudio, videoAudio: { ...va, syncMode: mode } },
    });
  }

  function snap(t: number): number {
    return snapEnabled ? snapToBeat(t, beatGrid?.beats, 0.12) : t;
  }

  /* ── Click-to-seek (suppressed if the click was actually the end of a range-create drag) ── */
  const handleTimelineClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) { suppressNextClickRef.current = false; return; }
    const el = timelineRef.current;
    if (!el || totalDur <= 0) return;
    const rect = el.getBoundingClientRect();
    const t = ((e.clientX - rect.left) / rect.width) * totalDur;
    onSeek(Math.max(0, Math.min(totalDur, snap(t))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalDur, onSeek, snapEnabled, beatGrid]);

  /* ── Keyboard seeking (S1000-A15): arrows move the playhead 1s (Shift: 10s),
        Home/End jump to the ends — the same onSeek path as click-to-seek. */
  const handleSeekKeys = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (totalDur <= 0) return;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") { e.preventDefault(); onSeek(Math.min(totalDur, currentTime + step)); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") { e.preventDefault(); onSeek(Math.max(0, currentTime - step)); }
    else if (e.key === "Home") { e.preventDefault(); onSeek(0); }
    else if (e.key === "End") { e.preventDefault(); onSeek(totalDur); }
  }, [totalDur, currentTime, onSeek]);

  /* ── Trim drag ── */
  /* ── Keyboard editing for the drag handles (stack1000 M5) ──────────────
   * Every handle is a slider: arrows move it, Shift moves ×10, Home/End
   * jump to the ends. The key handlers feed the SAME lib/dock-drag math
   * the pointer move handler above uses — ArrowRight always increases the
   * handle's own value, converted here into the pointer delta / absolute
   * time that family expects, so a keyboard step lands exactly where the
   * matching drag lands (same clamps, same beat snapping, same rounding). */
  function handleEdgeKey(
    e: React.KeyboardEvent,
    cur: number,
    apply: (t: number) => void,
  ) {
    const step = e.shiftKey ? 1 : 0.1;
    let t: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") t = cur + step;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") t = cur - step;
    else if (e.key === "Home") t = 0;
    else if (e.key === "End") t = totalDur;
    if (t === null) return;
    e.preventDefault();
    e.stopPropagation();
    apply(snap(Math.max(0, Math.min(totalDur, t))));
  }

  function handleTrimKey(e: React.KeyboardEvent, side: "start" | "end", sceneId: string, clipDur: number, clipStart: number) {
    if (timelineLocked) return;
    const ce = clipEdits[sceneId] ?? defaultClipEdit();
    const cur = side === "start" ? (ce.trimStart ?? 0) : (ce.trimEnd ?? 0);
    const span = clipDur * 0.45 + 1; // beyond maxTrim — Home/End ride the same clamps as an extreme drag
    const step = e.shiftKey ? 1 : 0.1;
    let delta: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") delta = side === "start" ? step : -step;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") delta = side === "start" ? -step : step;
    else if (e.key === "Home") delta = side === "start" ? -span : span;
    else if (e.key === "End") delta = side === "start" ? span : -span;
    if (delta === null) return;
    e.preventDefault();
    e.stopPropagation();
    const newVal = trimDragValue(side, cur, delta, clipDur, clipStart, snap);
    setSettings({ ...settings, clips: { ...clipEdits, [sceneId]: { ...ce, [side === "start" ? "trimStart" : "trimEnd"]: newVal } } });
  }

  function handleFadeKey(e: React.KeyboardEvent, side: "in" | "out") {
    const cur = side === "in" ? va.fadeIn : va.fadeOut;
    const span = Math.min(15, totalDur / 2) + 1;
    const step = e.shiftKey ? 1 : 0.1;
    let delta: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") delta = side === "in" ? step : -step;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") delta = side === "in" ? -step : step;
    else if (e.key === "Home") delta = side === "in" ? -span : span;
    else if (e.key === "End") delta = side === "in" ? span : -span;
    if (delta === null) return;
    e.preventDefault();
    e.stopPropagation();
    const newVal = fadeDragValue(side, cur, delta, totalDur, snap);
    setSettings({
      ...settings,
      musicStudio: { ...settings.musicStudio, videoAudio: { ...va, [side === "in" ? "fadeIn" : "fadeOut"]: newVal } },
    });
  }

  function handleCropKey(e: React.KeyboardEvent, side: "start" | "end") {
    const cur = side === "start" ? songCrop.startSec : cropEndResolved;
    handleEdgeKey(e, cur, (t) => {
      const base = songCrop.enabled ? songCrop : { enabled: true, startSec: 0, endSec: audioDuration ?? totalDur };
      setSettings({ ...settings, musicStudio: { ...settings.musicStudio, songCrop: cropDragNext(base, side, t) } });
    });
  }

  function handleRangeKey(e: React.KeyboardEvent, side: "start" | "end") {
    const curRange = settings.export.exportRange;
    if (!curRange) return;
    const cur = side === "start" ? curRange.customStartSec : curRange.customEndSec;
    handleEdgeKey(e, cur, (t) => {
      const base = settings.export.exportRange ?? { mode: "custom" as ExportRangeMode, customStartSec: 0, customEndSec: totalDur };
      setSettings({ ...settings, export: { ...settings.export, exportRange: rangeDragNext(base, side, t) } });
    });
  }

  function handleLoopKey(e: React.KeyboardEvent, side: "start" | "end") {
    const cur = side === "start" ? loop.startSec : loop.endSec;
    handleEdgeKey(e, cur, (t) => {
      setSettings({ ...settings, timelineLoop: { ...loop, ...loopDragNext(loop, side, t) } });
    });
  }

  /* ── Dock-height handle keys (stack1100 residuals round-up — the one
   * handle family M5 left pointer-only). Same rule as the timeline
   * handles: arrows move the handle's own value, Shift moves ×10,
   * Home/End jump to the ends — here the value is the dock's pixel
   * height (4px steps, 40 with Shift, over the 100–400 range), and
   * the step lands through dockHeightNext, the same clamp+round the
   * pointer resize branch uses, into the same settings field. Up
   * grows the dock, matching the drag (drag up = taller). */
  function handleResizeKey(e: React.KeyboardEvent) {
    const cur = settings.timelineDockHeight ?? TIMELINE_DOCK_DEFAULT_HEIGHT;
    const step = e.shiftKey ? 40 : 4;
    let next: number | null = null;
    if (e.key === "ArrowUp" || e.key === "ArrowRight") next = dockHeightNext(cur, step, TIMELINE_DOCK_MIN_HEIGHT, TIMELINE_DOCK_MAX_HEIGHT);
    else if (e.key === "ArrowDown" || e.key === "ArrowLeft") next = dockHeightNext(cur, -step, TIMELINE_DOCK_MIN_HEIGHT, TIMELINE_DOCK_MAX_HEIGHT);
    else if (e.key === "Home") next = TIMELINE_DOCK_MIN_HEIGHT;
    else if (e.key === "End") next = TIMELINE_DOCK_MAX_HEIGHT;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    setSettings({ ...settings, timelineDockHeight: next });
  }

  const startTrimDrag = useCallback((e: React.PointerEvent, side: "start" | "end", sceneId: string, clipDur: number, clipStart: number) => {
    if (timelineLocked) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const ce = clipEdits[sceneId];
    trimDragRef.current = { side, sceneId, startX: e.clientX, startVal: side === "start" ? (ce?.trimStart ?? 0) : (ce?.trimEnd ?? 0), clipDur, clipStart };
  }, [clipEdits, timelineLocked]);

  /* ── Fade handle drag ── */
  const startFadeDrag = useCallback((e: React.PointerEvent, side: "in" | "out") => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    fadeDragRef.current = { side, startX: e.clientX, startVal: side === "in" ? va.fadeIn : va.fadeOut };
  }, [va.fadeIn, va.fadeOut]);

  /* ── Export-range handle drag ── */
  const startRangeDrag = useCallback((e: React.PointerEvent, side: "start" | "end") => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    rangeDragRef.current = { side };
  }, []);

  /* ── Song crop handle drag ── */
  const startCropDrag = useCallback((e: React.PointerEvent, side: "start" | "end") => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    cropDragRef.current = { side };
  }, []);

  /* ── Freeform clip move drag (manual layout only) ── */
  const startMoveDrag = useCallback((e: React.PointerEvent, sceneId: string, curStart: number) => {
    if (timelineLocked || !isManual) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    moveDragRef.current = { sceneId, startX: e.clientX, startVal: curStart };
  }, [isManual, timelineLocked]);

  /* ── Dock resize drag (top-edge handle) — vertical, independent of totalDur/audio state ── */
  const startResizeDrag = useCallback((e: React.PointerEvent) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeDragRef.current = { startY: e.clientY, startHeight: settings.timelineDockHeight ?? TIMELINE_DOCK_DEFAULT_HEIGHT };
  }, [settings.timelineDockHeight]);

  /* ── Double-click the resize handle to snap the dock back to its default height ── */
  const resetDockHeight = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    resizeDragRef.current = null;
    setSettings({ ...settings, timelineDockHeight: TIMELINE_DOCK_DEFAULT_HEIGHT });
  }, [settings, setSettings]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (resizeDragRef.current) {
      const drag = resizeDragRef.current;
      // Dragging the handle up (smaller clientY) grows the dock; dragging down shrinks it.
      const deltaY = drag.startY - e.clientY;
      const newHeight = dockHeightNext(drag.startHeight, deltaY, TIMELINE_DOCK_MIN_HEIGHT, TIMELINE_DOCK_MAX_HEIGHT);
      setSettings({ ...settings, timelineDockHeight: newHeight });
      return;
    }
    const el = timelineRef.current;
    if (!el || totalDur <= 0) return;
    const rectWidth = el.getBoundingClientRect().width;
    const pxPerSec = (rectWidth * zoom) / totalDur;

    if (trimDragRef.current) {
      const drag = trimDragRef.current;
      const deltaTime = (e.clientX - drag.startX) / pxPerSec;
      const newVal = trimDragValue(drag.side, drag.startVal, deltaTime, drag.clipDur, drag.clipStart, snap);
      const ce = clipEdits[drag.sceneId] ?? defaultClipEdit();
      setSettings({ ...settings, clips: { ...clipEdits, [drag.sceneId]: { ...ce, [drag.side === "start" ? "trimStart" : "trimEnd"]: newVal } } });
      return;
    }
    if (fadeDragRef.current) {
      const drag = fadeDragRef.current;
      const deltaTime = (e.clientX - drag.startX) / pxPerSec;
      const newVal = fadeDragValue(drag.side, drag.startVal, deltaTime, totalDur, snap);
      setSettings({
        ...settings,
        musicStudio: { ...settings.musicStudio, videoAudio: { ...va, [drag.side === "in" ? "fadeIn" : "fadeOut"]: newVal } },
      });
      return;
    }
    if (rangeDragRef.current) {
      const rect = el.getBoundingClientRect();
      const t = snap(Math.max(0, Math.min(totalDur, ((e.clientX - rect.left) / rect.width) * totalDur)));
      const cur = settings.export.exportRange ?? { mode: "custom" as ExportRangeMode, customStartSec: 0, customEndSec: totalDur };
      const next = rangeDragNext(cur, rangeDragRef.current.side, t);
      setSettings({ ...settings, export: { ...settings.export, exportRange: next } });
      return;
    }
    /* ── Loop region edge-handle drag ── */
    if (loopDragRef.current) {
      const rect = el.getBoundingClientRect();
      const t = snap(Math.max(0, Math.min(totalDur, ((e.clientX - rect.left) / rect.width) * totalDur)));
      const next = { ...loop, ...loopDragNext(loop, loopDragRef.current.side, t) };
      setSettings({ ...settings, timelineLoop: next });
      return;
    }
    /* ── Loop region drag-create (Shift+drag) ── */
    if (loopCreateRef.current) {
      const rect = el.getBoundingClientRect();
      const create = loopCreateRef.current;
      if (!create.moved && Math.abs(e.clientX - create.startX) < 4) return;
      create.moved = true;
      const t = snap(Math.max(0, Math.min(totalDur, ((e.clientX - rect.left) / rect.width) * totalDur)));
      const lo = Math.min(create.startTime, t);
      const hi = Math.max(create.startTime, t);
      setSettings({
        ...settings,
        timelineLoop: { enabled: true, startSec: lo, endSec: Math.max(hi, lo + 0.3) },
      });
      return;
    }
    if (rangeCreateRef.current) {
      const rect = el.getBoundingClientRect();
      const create = rangeCreateRef.current;
      if (!create.moved && Math.abs(e.clientX - create.startX) < 4) return;
      create.moved = true;
      const t = snap(Math.max(0, Math.min(totalDur, ((e.clientX - rect.left) / rect.width) * totalDur)));
      const lo = Math.min(create.startTime, t);
      const hi = Math.max(create.startTime, t);
      setSettings({
        ...settings,
        export: {
          ...settings.export,
          exportRange: { mode: "custom" as ExportRangeMode, customStartSec: lo, customEndSec: Math.max(hi, lo + 0.3) },
        },
      });
      return;
    }
    if (cropDragRef.current) {
      const rect = el.getBoundingClientRect();
      const t = snap(Math.max(0, Math.min(totalDur, ((e.clientX - rect.left) / rect.width) * totalDur)));
      const cur = songCrop.enabled ? songCrop : { enabled: true, startSec: 0, endSec: audioDuration ?? totalDur };
      const next = cropDragNext(cur, cropDragRef.current.side, t);
      setSettings({ ...settings, musicStudio: { ...settings.musicStudio, songCrop: next } });
      return;
    }
    if (moveDragRef.current) {
      const drag = moveDragRef.current;
      const deltaTime = (e.clientX - drag.startX) / pxPerSec;
      const rawVal = Math.max(0, drag.startVal + deltaTime);
      const snappedVal = Math.round(snap(rawVal) * 100) / 100;
      const ce = clipEdits[drag.sceneId] ?? defaultClipEdit();
      setSettings({ ...settings, clips: { ...clipEdits, [drag.sceneId]: { ...ce, manualStartSec: snappedVal } } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipEdits, settings, setSettings, totalDur, zoom, va, snapEnabled, beatGrid, songCrop, audioDuration]);

  const onPointerUp = useCallback(() => {
    if (rangeCreateRef.current?.moved) suppressNextClickRef.current = true;
    if (loopCreateRef.current?.moved) suppressNextClickRef.current = true;
    if (moveDragRef.current && isManual && !timelineLocked) {
      const sceneId = moveDragRef.current.sceneId;
      const result = computeManualTimings(scenes, audioDuration, clipEdits);
      const idx = scenes.findIndex((s) => s.id === sceneId);
      const t = idx >= 0 ? result.timings[idx] : null;
      if (t && t.overlapWithPrevSec > 0.05) {
        const ce = clipEdits[sceneId] ?? defaultClipEdit();
        const dur = Math.round(Math.max(0.2, Math.min(3, t.overlapWithPrevSec)) * 10) / 10;
        setSettings({
          ...settings,
          clips: {
            ...clipEdits,
            [sceneId]: {
              ...ce,
              transition: ce.transition && ce.transition !== "Cut" ? ce.transition : i18n.t("timelineDock.crossfade"),
              transitionDuration: dur,
            },
          },
        });
      }
    }
    trimDragRef.current = null;
    fadeDragRef.current = null;
    rangeDragRef.current = null;
    rangeCreateRef.current = null;
    loopDragRef.current = null;
    loopCreateRef.current = null;
    cropDragRef.current = null;
    moveDragRef.current = null;
    resizeDragRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isManual, scenes, audioDuration, clipEdits, settings, setSettings]);

  /* ── Drag-select export range directly on the waveform (works from "full" mode too).
        Shift+drag instead creates the loop-playback region. ── */
  const startRangeCreate = useCallback((e: React.PointerEvent) => {
    const el = timelineRef.current;
    if (!el || totalDur <= 0) return;
    const rect = el.getBoundingClientRect();
    const t = snap(Math.max(0, Math.min(totalDur, ((e.clientX - rect.left) / rect.width) * totalDur)));
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (e.shiftKey) {
      loopCreateRef.current = { startX: e.clientX, startTime: t, moved: false };
      return;
    }
    rangeCreateRef.current = { startX: e.clientX, startTime: t, moved: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalDur, snapEnabled, beatGrid]);

  /* ── Loop region edge-handle drag starter ── */
  const startLoopDrag = useCallback((e: React.PointerEvent, side: "start" | "end") => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    loopDragRef.current = { side };
  }, []);

  /* ── Loop toggle: enabling with no region defaults to the full timeline ── */
  const toggleLoop = useCallback(() => {
    if (!loop.enabled) {
      const valid = loop.endSec > loop.startSec + 0.2;
      setSettings({
        ...settings,
        timelineLoop: {
          enabled: true,
          startSec: valid ? loop.startSec : 0,
          endSec: valid ? loop.endSec : totalDur,
        },
      });
    } else {
      setSettings({ ...settings, timelineLoop: { ...loop, enabled: false } });
    }
  }, [loop, totalDur, settings, setSettings]);

  /* ── Clear the loop region entirely ── */
  const clearLoopRegion = useCallback(() => {
    setSettings({ ...settings, timelineLoop: { enabled: false, startSec: 0, endSec: 0 } });
  }, [settings, setSettings]);

  /* ── Crop-song toggle — the transport button's handler, shared with the
        audio lane's right-click menu so both call the same code. ── */
  const toggleCropSong = useCallback(() => {
    setSettings({ ...settings, musicStudio: { ...settings.musicStudio, songCrop: { ...songCrop, enabled: !songCrop.enabled, endSec: songCrop.endSec > songCrop.startSec ? songCrop.endSec : (audioDuration ?? 0) } } });
  }, [settings, setSettings, songCrop, audioDuration]);

  /* ── Drag-to-reorder (back-to-back only — flex layout structurally enforces no gaps) ── */
  function onDragEnd(event: DragEndEvent) {
    if (timelineLocked) return;
    const { active, over } = event;
    if (!over || active.id === over.id || !setScenes) return;
    const oldIdx = scenes.findIndex((s) => s.id === active.id);
    const newIdx = scenes.findIndex((s) => s.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    setScenes(arrayMove(scenes, oldIdx, newIdx));
  }

  /* ── Split tool — always targets the clip currently under the playhead, independent of selection ── */
  const playheadIdx = useMemo(() => {
    for (let i = 0; i < scenes.length; i++) {
      const start = offsets[i] ?? 0;
      const dur = durs[i] ?? 0;
      if (currentTime >= start && currentTime < start + dur) return i;
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenes, offsets, durs, currentTime]);
  const splitScene = playheadIdx !== null ? scenes[playheadIdx] : null;
  const splitStart = playheadIdx !== null ? (offsets[playheadIdx] ?? 0) : 0;
  const splitDur = playheadIdx !== null ? (durs[playheadIdx] ?? 0) : 0;
  const canSplit = !timelineLocked && !!splitScene && currentTime > splitStart + 0.3 && currentTime < splitStart + splitDur - 0.3;

  /* ── Freeze frame — one click at the playhead (CapCut-style).
     Holds the frame for 2s and returns a floating result card with
     Use in editor / Share / Download. ── */
  const [freezeBusy, setFreezeBusy] = useState(false);
  const [freezeResult, setFreezeResult] = useState<string | null>(null);
  const freezeSceneIdRef = useRef<string | null>(null);

  const canFreeze =
    !timelineLocked && !!splitScene?.demoClipUrl && !freezeBusy &&
    currentTime > splitStart + 0.2 && currentTime < splitStart + splitDur - 0.2;

  async function pollFreezeJob(jobId: string): Promise<void> {
    for (let i = 0; i < 150; i++) {
      // up to ~5 minutes of server-side rendering
      await new Promise((r) => setTimeout(r, 2000));
      const res = await confirmedFetch(`/api/freeze-mask/job/${jobId}`, { skipConfirm: true });
      if (!res) throw new Error(t("videoEditor.freezePollCancelled"));
      const body = await res.json().catch(() => ({}));
      if (body.status === "done" && body.url) {
        setFreezeResult(body.url as string);
        return;
      }
      if (body.status === "failed") throw new Error(apiErrorMessage(body, t("videoEditor.freezeRenderFailed")));
    }
    throw new Error(t("videoEditor.freezeTimedOut"));
  }

  /* ── Freeze a clip at an index at the current playhead (generic — used by the
     Freeze tool and the right-click menu). Renders a 2s hold of the current
     frame server-side; the floating result card offers "Use in editor". ── */
  const freezeClipAt = useCallback(async (idx: number) => {
    if (timelineLocked) {
      toast({ title: t("timelineDock.timelineLockedTitle"), description: timelineLockedMessage(), variant: "destructive" });
      return;
    }
    const scene = scenes[idx];
    const start = offsets[idx] ?? 0;
    const dur = durs[idx] ?? 0;
    const ok =
      !!scene?.demoClipUrl && !freezeBusy &&
      currentTime > start + 0.2 && currentTime < start + dur - 0.2;
    if (!ok || !scene?.demoClipUrl) {
      toast({
        title: t("timelineDock.cantFreezeTitle"),
        description: t("timelineDock.cantFreezeDesc"),
        variant: "destructive",
      });
      return;
    }
    setFreezeBusy(true);
    setFreezeResult(null);
    freezeSceneIdRef.current = scene.id;
    // Media-file timestamp = clip trim offset + playhead position inside the clip.
    const trimStart = clipEdits[scene.id]?.trimStart ?? 0;
    try {
      const res = await confirmedFetch("/api/freeze-frame", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoUrl: scene.demoClipUrl,
          timestamp: Math.max(0, trimStart + (currentTime - start)),
          holdDuration: 2,
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const body = await res.json().catch(() => ({}));
      if (res.status === 402) {
        toast({
          title: t("videoEditor.outOfBucsTitle"),
          description: t("videoEditor.freezeOutOfBucs"),
          variant: "destructive",
        });
        return;
      }
      if (res.status !== 202 || !body.jobId) throw new Error(apiErrorMessage(body, t("videoEditor.freezeStartFailed")));
      await pollFreezeJob(body.jobId as string);
      toast({ title: t("videoEditor.freezeReadyTitle"), description: t("videoEditor.freezeReadyDesc") });
    } catch (err) {
      toast({
        title: t("videoEditor.freezeFailedTitle"),
        description: plainErrorText(err, t("videoEditor.tryAgain")),
        variant: "destructive",
      });
    } finally {
      setFreezeBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenes, offsets, durs, currentTime, freezeBusy, clipEdits, confirmedFetch, toast, t, timelineLocked]);

  async function doFreeze() {
    if (playheadIdx === null) return;
    await freezeClipAt(playheadIdx);
  }



  const doSplit = useCallback(() => {
    if (!splitScene || !canSplit || !setScenes || playheadIdx === null) return;
    const splitAt = snap(currentTime) - splitStart;
    const ce = clipEdits[splitScene.id] ?? defaultClipEdit();
    const origTrimStart = ce.trimStart ?? 0;
    const origTrimEnd = ce.trimEnd ?? 0;

    const firstId = splitScene.id;
    const secondId = genId();
    const secondScene: SceneData = {
      ...splitScene,
      id: secondId,
      sceneNumber: splitScene.sceneNumber + 0.5,
      timestamp: tsRange(splitStart + splitAt, splitStart + splitDur),
    };
    const firstScene: SceneData = {
      ...splitScene,
      timestamp: tsRange(splitStart, splitStart + splitAt),
    };

    const nextScenes = [...scenes];
    nextScenes[playheadIdx] = firstScene;
    nextScenes.splice(playheadIdx + 1, 0, secondScene);
    setScenes(nextScenes);

    setSettings({
      ...settings,
      clips: {
        ...clipEdits,
        [firstId]: { ...ce, trimEnd: origTrimEnd + (splitDur - splitAt) },
        [secondId]: { ...ce, trimStart: origTrimStart + splitAt, useLipSync: false, lipSyncUrl: null, lipSyncStatus: null },
      },
    });
    setSelectedIdx(playheadIdx + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitScene, canSplit, setScenes, playheadIdx, currentTime, splitStart, splitDur, clipEdits, settings, setSettings, snapEnabled, beatGrid]);

  /* ── Generic split of the clip at `idx` at the current playhead — the
     right-click menu's "Split at playhead" targets the right-clicked clip,
     not necessarily the one under the playhead. Same scene/clipEdit math as
     doSplit above. ── */
  const splitClipAt = useCallback((idx: number) => {
    if (timelineLocked) return;
    if (!setScenes || idx < 0 || idx >= scenes.length) return;
    const scene = scenes[idx]!;
    const start = offsets[idx] ?? 0;
    const dur = durs[idx] ?? 0;
    if (!(currentTime > start + 0.3 && currentTime < start + dur - 0.3)) return;
    const splitAt = snap(currentTime) - start;
    const ce = clipEdits[scene.id] ?? defaultClipEdit();
    const origTrimStart = ce.trimStart ?? 0;
    const origTrimEnd = ce.trimEnd ?? 0;

    const firstId = scene.id;
    const secondId = genId();
    const secondScene: SceneData = {
      ...scene,
      id: secondId,
      sceneNumber: scene.sceneNumber + 0.5,
      timestamp: tsRange(start + splitAt, start + dur),
    };
    const firstScene: SceneData = {
      ...scene,
      timestamp: tsRange(start, start + splitAt),
    };

    const nextScenes = [...scenes];
    nextScenes[idx] = firstScene;
    nextScenes.splice(idx + 1, 0, secondScene);
    setScenes(nextScenes);

    setSettings({
      ...settings,
      clips: {
        ...clipEdits,
        [firstId]: { ...ce, trimEnd: origTrimEnd + (dur - splitAt) },
        [secondId]: { ...ce, trimStart: origTrimStart + splitAt, useLipSync: false, lipSyncUrl: null, lipSyncStatus: null },
      },
    });
    setSelectedIdx(idx + 1);
    toast({ title: t("timelineDock.clipSplitTitle"), description: t("timelineDock.splitAtDesc", { time: fmt(snap(currentTime)) }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setScenes, scenes, offsets, durs, currentTime, clipEdits, settings, setSettings, setSelectedIdx, toast, snapEnabled, beatGrid, timelineLocked]);

  /* ── Keyboard shortcut: "S" splits the clip under the playhead (ignored while typing) ── */
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "s" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (!canSplit) return;
      e.preventDefault();
      doSplit();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canSplit, doSplit]);

  const isSelected = (i: number) => selectedIdx === i;

  /* ── Clip multi-select (stack1100 X2, hand-ported from the stash WIP):
        shift+click adds clips to a batch for batch delete/duplicate. The
        batch stores scene ids (lib/timeline-batch), so splits, reorders,
        and single-clip ops can never retarget it at the wrong clip. ── */
  const [multiSelected, setMultiSelected] = useState<ReadonlySet<string>>(new Set());

  const handleClipClick = useCallback((e: React.MouseEvent, i: number) => {
    e.stopPropagation();
    const scene = scenes[i];
    if (!scene) return;
    const next = clickSelection({ anchorIdx: selectedIdx, multiIds: multiSelected }, i, scene.id, e.shiftKey);
    setSelectedIdx(next.anchorIdx);
    setMultiSelected(next.multiIds);
  }, [scenes, selectedIdx, multiSelected, setSelectedIdx]);

  /* ── Keyboard clip selection (S1000-A15): Enter/Space on a focused clip
        runs the same clickSelection math as a mouse click (no Shift batch). */
  const selectClipKeyboard = useCallback((i: number) => {
    const scene = scenes[i];
    if (!scene) return;
    const next = clickSelection({ anchorIdx: selectedIdx, multiIds: multiSelected }, i, scene.id, false);
    setSelectedIdx(next.anchorIdx);
    setMultiSelected(next.multiIds);
  }, [scenes, selectedIdx, multiSelected, setSelectedIdx]);

  /* ── Right-click context menu for timeline clips ── */
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; sceneIdx: number } | null>(null);
  const [sceneClipboard, setSceneClipboard] = useState<{ scene: SceneData; edit: ClipEdit } | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);

  const openClipCtxMenu = useCallback((e: React.MouseEvent, i: number) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedIdx(i);
    /* A right-click starts a fresh single selection — a stale batch must
       not ride along into the next batch op. */
    setMultiSelected(new Set());
    setCtxMenu({ x: e.clientX, y: e.clientY, sceneIdx: i });
  }, [setSelectedIdx]);

  /** Patch a clip's ClipEdit (same merge pattern as EffectsSection.patchClip). */
  const patchClipEdit = useCallback((sceneId: string, patch: Partial<ClipEdit>) => {
    if (timelineLocked) return;
    const current = { ...defaultClipEdit(), ...(clipEdits[sceneId] ?? {}) };
    setSettings({ ...settings, clips: { ...clipEdits, [sceneId]: { ...current, ...patch } } });
  }, [clipEdits, settings, setSettings, timelineLocked]);

  /* ── Right-click context menu for the audio (song) lane — parity with
        the clip menu above. Items are built by the pure builder in
        lib/audio-context-menu.ts over the dock's existing setters. ── */
  const [audioCtxMenu, setAudioCtxMenu] = useState<{ x: number; y: number } | null>(null);

  const openAudioCtxMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setAudioCtxMenu({ x: e.clientX, y: e.clientY });
  }, []);

  /** Patch the song track's VideoAudioSync (same merge pattern as setSyncMode). */
  const patchVideoAudio = useCallback((patch: Partial<VideoAudioSync>) => {
    if (timelineLocked) return;
    setSettings({
      ...settings,
      musicStudio: { ...settings.musicStudio, videoAudio: { ...va, ...patch } },
    });
  }, [settings, setSettings, va, timelineLocked]);

  /** Patch a clip's Pro Tools settings (speed / reverse / color grade). */
  const patchProTools = useCallback((sceneId: string, patch: Partial<ProToolsSettings>) => {
    const current = { ...defaultClipEdit(), ...(clipEdits[sceneId] ?? {}) };
    patchClipEdit(sceneId, { proTools: { ...current.proTools, ...patch } });
  }, [clipEdits, patchClipEdit]);

  const duplicateClip = useCallback((idx: number) => {
    if (timelineLocked) return;
    if (!setScenes || idx < 0 || idx >= scenes.length) return;
    const scene = scenes[idx]!;
    const newId = genId();
    const copy: SceneData = { ...scene, id: newId, sceneNumber: scene.sceneNumber + 0.5 };
    const next = [...scenes];
    next.splice(idx + 1, 0, copy);
    setScenes(next);
    const ce = clipEdits[scene.id];
    if (ce) {
      setSettings({ ...settings, clips: { ...clipEdits, [newId]: { ...ce } } });
    }
    setSelectedIdx(idx + 1);
    toast({ title: t("timelineDock.clipDuplicatedTitle"), description: t("timelineDock.duplicatedDesc", { label: scene.section || t("timelineDock.sceneFallback", { n: idx + 1 }) }) });
  }, [setScenes, scenes, clipEdits, settings, setSettings, setSelectedIdx, toast, timelineLocked]);

  const deleteClip = useCallback((idx: number) => {
    if (timelineLocked) return;
    if (!setScenes || idx < 0 || idx >= scenes.length) return;
    const scene = scenes[idx]!;
    setScenes(scenes.filter((_, i) => i !== idx));
    if (clipEdits[scene.id]) {
      const rest = { ...clipEdits };
      delete rest[scene.id];
      setSettings({ ...settings, clips: rest });
    }
    if (selectedIdx === idx) setSelectedIdx(null);
    else if (selectedIdx !== null && selectedIdx > idx) setSelectedIdx(selectedIdx - 1);
    toast({ title: t("timelineDock.clipDeletedTitle"), description: scene.section || t("timelineDock.sceneFallback", { n: idx + 1 }) });
  }, [setScenes, scenes, clipEdits, settings, setSettings, selectedIdx, setSelectedIdx, toast, timelineLocked]);

  /* ── Batch delete / duplicate (stack1100 X2): the toolbar buttons and
        the Delete / Ctrl+D keys act on the whole selection — the anchor
        plus the shift-clicked batch — through the lib/timeline-batch
        seam. With no batch they reduce to the single-clip ops above. ── */
  const batchIdxs = batchIndices(scenes, { anchorIdx: selectedIdx, multiIds: multiSelected });

  const doDeleteBatch = useCallback(() => {
    if (timelineLocked || !setScenes) return;
    const idxs = batchIndices(scenes, { anchorIdx: selectedIdx, multiIds: multiSelected });
    if (idxs.length === 0) return;
    const out = deleteBatch(scenes, clipEdits, idxs);
    setScenes(out.scenes);
    setSettings({ ...settings, clips: out.clips });
    setSelectedIdx(null);
    setMultiSelected(new Set());
    toast({ title: t(idxs.length > 1 ? "timelineDock.deletedBatchOther" : "timelineDock.deletedBatchOne", { count: idxs.length }) });
  }, [timelineLocked, setScenes, scenes, clipEdits, settings, setSettings, selectedIdx, multiSelected, setSelectedIdx, toast]);

  const doDuplicateBatch = useCallback(() => {
    if (timelineLocked || !setScenes) return;
    const idxs = batchIndices(scenes, { anchorIdx: selectedIdx, multiIds: multiSelected });
    if (idxs.length === 0) return;
    const out = duplicateBatch(scenes, clipEdits, idxs, genId);
    setScenes(out.scenes);
    setSettings({ ...settings, clips: out.clips });
    setSelectedIdx(out.firstCopyIdx);
    setMultiSelected(new Set());
    toast({ title: t(idxs.length > 1 ? "timelineDock.duplicatedBatchOther" : "timelineDock.duplicatedBatchOne", { count: idxs.length }) });
  }, [timelineLocked, setScenes, scenes, clipEdits, settings, setSettings, selectedIdx, multiSelected, setSelectedIdx, toast]);

  /* ── Keyboard: Delete/Backspace deletes the selection, Ctrl/Cmd+D
        duplicates it (ignored while typing — same guard as "S"). ── */
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === "d") {
        if (selectedIdx == null) return;
        e.preventDefault();
        doDuplicateBatch();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedIdx == null) return;
        e.preventDefault();
        doDeleteBatch();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [doDeleteBatch, doDuplicateBatch, selectedIdx]);

  const copyClip = useCallback((idx: number) => {
    const scene = scenes[idx];
    if (!scene) return;
    const edit = { ...defaultClipEdit(), ...(clipEdits[scene.id] ?? {}) };
    setSceneClipboard({ scene: JSON.parse(JSON.stringify(scene)) as SceneData, edit });
    toast({ title: t("timelineDock.clipCopiedTitle"), description: scene.section || t("timelineDock.sceneFallback", { n: idx + 1 }) });
  }, [scenes, clipEdits, toast]);

  const pasteClip = useCallback((afterIdx: number) => {
    if (timelineLocked) return;
    if (!sceneClipboard || !setScenes) return;
    const newId = genId();
    const copy: SceneData = {
      ...sceneClipboard.scene,
      id: newId,
      sceneNumber: (scenes[afterIdx]?.sceneNumber ?? afterIdx) + 0.5,
    };
    const next = [...scenes];
    next.splice(afterIdx + 1, 0, copy);
    setScenes(next);
    setSettings({ ...settings, clips: { ...clipEdits, [newId]: { ...sceneClipboard.edit } } });
    setSelectedIdx(afterIdx + 1);
    toast({ title: t("timelineDock.clipPastedTitle"), description: sceneClipboard.scene.section || t("timelineDock.pastedFallbackLabel") });
  }, [sceneClipboard, setScenes, scenes, clipEdits, settings, setSettings, setSelectedIdx, toast, timelineLocked]);

  const renameClip = useCallback((idx: number) => {
    if (timelineLocked) return;
    const scene = scenes[idx];
    if (!scene || !setScenes) return;
    const next = window.prompt(t("timelineDock.renamePrompt"), scene.section || t("timelineDock.sceneFallback", { n: idx + 1 }));
    if (next === null) return;
    const label = next.trim();
    if (!label) return;
    setScenes(scenes.map((s, i) => (i === idx ? { ...s, section: label } : s)));
    toast({ title: t("timelineDock.clipRenamedTitle"), description: label });
  }, [scenes, setScenes, toast, timelineLocked]);

  /** Replace-clip file picker flow — uploads via the direct storage door (lib/clip-upload), then swaps the clip URL. */
  const handleReplaceFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const sceneId = replaceTargetId;
    setReplaceTargetId(null);
    if (timelineLocked) return;
    if (!file || !sceneId || !onReplaceClipVideo) return;
    if (file.size > uploadLimitBytes(isAdmin, 80 * 1024 * 1024)) {
      toast({ title: t("timelineDock.clipTooBigTitle", { limit: uploadLimitLabel(isAdmin, 80 * 1024 * 1024) }), variant: "destructive" });
      return;
    }
    try {
      toast({ title: t("timelineDock.uploadingReplacementTitle") });
      let token: string | null = null;
      try {
        token = (await supabase?.auth.getSession())?.data?.session?.access_token ?? null;
      } catch { token = null; }
      if (!token) throw new Error(t("timelineDock.notSignedInError"));
      const data = await uploadClipDirect(file, token);
      onReplaceClipVideo(sceneId, data.url);
      toast({ title: t("timelineDock.clipReplacedTitle"), description: file.name });
    } catch (err) {
      toast({
        title: t("timelineDock.replaceFailedTitle"),
        description: plainErrorText(err, t("videoEditor.tryAgain")),
        variant: "destructive",
      });
    }
  }, [replaceTargetId, onReplaceClipVideo, toast, timelineLocked, isAdmin]);

  /* ── Build the right-click menu items for the audio (song) lane. Every
     item performs a real action — nothing here is a dead button. ── */
  function buildAudioCtxItems(): ContextMenuItem[] {
    return buildSongAudioContextItems(
      {
        locked: timelineLocked,
        canSplit,
        volume: va.volume,
        muted: va.muted,
        fadeIn: va.fadeIn,
        fadeOut: va.fadeOut,
        cropEnabled: songCrop.enabled,
        syncMode,
        loopEnabled: loop.enabled,
        loopHasRegion: loopValid,
      },
      SYNC_MODES.map((m) => ({ id: m.id, label: t(m.labelKey) })),
      {
        splitAtPlayhead: doSplit,
        setVolume: (volume) => patchVideoAudio({ volume }),
        setMuted: (muted) => patchVideoAudio({ muted }),
        setFadeIn: (fadeIn) => patchVideoAudio({ fadeIn }),
        setFadeOut: (fadeOut) => patchVideoAudio({ fadeOut }),
        toggleCropSong,
        setSyncMode,
        toggleLoop,
        clearLoopRegion,
      },
    );
  }

  /* ── Build the right-click menu items for the clip at index `idx`. Every
     item performs a real action — nothing here is a dead button. ── */
  function buildClipCtxItems(idx: number): ContextMenuItem[] {
  const { t } = useTranslation();
    const scene = scenes[idx];
    if (!scene) return [];
    const start = offsets[idx] ?? 0;
    const dur = durs[idx] ?? 0;
    const idxCanSplit = currentTime > start + 0.3 && currentTime < start + dur - 0.3;
    const idxCanFreeze =
      !!scene.demoClipUrl && !freezeBusy &&
      currentTime > start + 0.2 && currentTime < start + dur - 0.2;
    const ce = { ...defaultClipEdit(), ...(clipEdits[scene.id] ?? {}) };
    const pt = ce.proTools;
    const label = scene.section || t("timelineDock.sceneFallback", { n: idx + 1 });
    const pasteAfter = selectedIdx ?? idx;
    /* Timeline lock: every mutating item is disabled with the reason shown;
       a disabled parent also never opens its submenu. Copy stays live (it
       doesn't change the timeline). The handlers are gated too, as backstop. */
    const lockOff = timelineLocked
      ? { disabled: true, disabledTitle: timelineLockedMessage() }
      : {};

    return [
      {
        key: "split", label: <span>{t("timelineDock.splitAtPlayheadLabel")} <span className="ml-1 text-[10px] text-white/50 font-mono">S</span></span>,
        icon: <Scissors className="h-3.5 w-3.5" />,
        disabled: timelineLocked || !idxCanSplit,
        disabledTitle: timelineLocked ? timelineLockedMessage() : idxCanSplit ? undefined : t("timelineDock.splitDisabledTitle"),
        onClick: () => splitClipAt(idx),
      },
      {
        key: "duplicate", label: t("timelineDock.duplicateClipLabel"), ...lockOff,
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => duplicateClip(idx),
      },
      {
        key: "delete", label: t("timelineDock.deleteClipLabel"), danger: true, ...lockOff,
        icon: <Trash2 className="h-3.5 w-3.5" />,
        onClick: () => deleteClip(idx),
      },
      { key: "div-1", divider: true, label: "" },
      {
        key: "copy", label: t("timelineDock.copyClipLabel"),
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => copyClip(idx),
      },
      {
        key: "paste", label: t("timelineDock.pasteClipLabel"),
        icon: <ClipboardPaste className="h-3.5 w-3.5" />,
        disabled: timelineLocked || !sceneClipboard,
        disabledTitle: timelineLocked ? timelineLockedMessage() : !sceneClipboard ? t("timelineDock.copyFirstTitle") : undefined,
        onClick: () => pasteClip(pasteAfter),
      },
      { key: "div-2", divider: true, label: "" },
      {
        key: "speed", label: t("timelineDock.speedLabel"), icon: <Gauge className="h-3.5 w-3.5" />, ...lockOff,
        children: [0.25, 0.5, 1, 1.5, 2, 4].map((v) => ({
          key: `speed-${v}`, label: `${v}×`,
          checked: pt.speed === v && !pt.speedCurve,
          onClick: () => {
            patchProTools(scene.id, { speed: v, speedCurve: null });
            toast({ title: t("timelineDock.clipSpeedTitle"), description: t("timelineDock.labelValueDesc", { label, value: `${v}×` }) });
          },
        })),
      },
      {
        key: "reverse", label: t("timelineDock.reverseClipLabel"), icon: <Rewind className="h-3.5 w-3.5" />, ...lockOff,
        checked: pt.reverse,
        onClick: () => {
          patchProTools(scene.id, { reverse: !pt.reverse });
          toast({ title: pt.reverse ? t("timelineDock.reverseOffTitle") : t("timelineDock.reverseOnTitle"), description: pt.reverse ? t("timelineDock.reverseOffDesc", { label }) : t("timelineDock.reverseOnDesc", { label }) });
        },
      },
      {
        key: "freeze", label: t("timelineDock.freezeFrameLabel"),
        icon: <Snowflake className="h-3.5 w-3.5" />,
        disabled: timelineLocked || !idxCanFreeze,
        disabledTitle: timelineLocked ? timelineLockedMessage() : !idxCanFreeze ? t("timelineDock.freezeDisabledTitle") : undefined,
        onClick: () => { void freezeClipAt(idx); },
      },
      { key: "div-3", divider: true, label: "" },
      {
        key: "transition", label: t("timelineDock.transitionIntoLabel"), icon: <ArrowLeftRight className="h-3.5 w-3.5" />, ...lockOff,
        children: (idx === 0 ? [t("timelineDock.cut")] : [...TRANSITIONS]).map((tr) => ({
          key: `transition-${tr}`, label: TRANSITION_LABEL_KEYS[tr] ? t(TRANSITION_LABEL_KEYS[tr]) : tr,
          checked: ce.transition === tr,
          onClick: () => {
            patchClipEdit(scene.id, { transition: tr });
            toast({ title: t("timelineDock.transitionTitle"), description: t("timelineDock.labelValueDesc", { label, value: TRANSITION_LABEL_KEYS[tr] ? t(TRANSITION_LABEL_KEYS[tr]) : tr }) });
          },
        })),
      },
      {
        key: "effect", label: t("timelineDock.addEffectLabel"), icon: <Sparkles className="h-3.5 w-3.5" />, ...lockOff,
        children: [t("timelineDock.none"), ...EFFECTS].map((fx) => ({
          key: `effect-${fx}`, label: fx === "None" ? t("captionsSection.none") : EFFECT_LABEL_KEYS[fx] ? t(EFFECT_LABEL_KEYS[fx]) : fx,
          checked: ce.effect === fx,
          onClick: () => {
            patchClipEdit(scene.id, { effect: fx });
            toast({ title: t("timelineDock.clipEffectTitle"), description: t("timelineDock.labelValueDesc", { label, value: EFFECT_LABEL_KEYS[fx] ? t(EFFECT_LABEL_KEYS[fx]) : fx }) });
          },
        })),
      },
      {
        key: "grade", label: t("timelineDock.adjustColorLabel"), icon: <Palette className="h-3.5 w-3.5" />, ...lockOff,
        children: [
          ...[...COLOR_GRADES].map((g) => ({
            key: `grade-${g}`, label: COLOR_GRADE_LABEL_KEYS[g] ? t(COLOR_GRADE_LABEL_KEYS[g]) : g,
            checked: pt.colorGradePreset === g,
            onClick: () => {
              const preset = GRADE_PRESET_CORRECTIONS[g];
              patchProTools(scene.id, {
                colorGradePreset: g,
                ...(preset ? { colorCorrection: { ...preset } } : {}),
              });
              toast({ title: t("timelineDock.colorGradeTitle"), description: t("timelineDock.labelValueDesc", { label, value: COLOR_GRADE_LABEL_KEYS[g] ? t(COLOR_GRADE_LABEL_KEYS[g]) : g }) });
            },
          })),
          { key: "grade-clear", divider: true, label: "" },
          {
            key: "grade-none", label: t("timelineDock.clearGradeLabel"),
            onClick: () => {
              patchProTools(scene.id, { colorGradePreset: null, colorCorrection: defaultColorCorrection() });
              toast({ title: t("timelineDock.colorGradeClearedTitle"), description: label });
            },
          },
        ],
      },
      {
        key: "volume", label: "",
        custom: (
          <div onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-black uppercase tracking-widest text-[#C9A84C]/80">{t("timelineDock.volumeLabel")}</span>
              <span className="text-[11px] font-mono text-white/60">{ce.volume}%</span>
            </div>
            <input
              type="range" min={0} max={100} step={1} value={ce.volume}
              disabled={timelineLocked}
              onChange={(e) => patchClipEdit(scene.id, { volume: Number(e.target.value) })}
              onPointerDown={(e) => e.stopPropagation()}
              className="w-full accent-[#C9A84C] cursor-pointer"
              aria-label={t("timelineDock.clipVolumeAria")}
            />
          </div>
        ),
        keepOpen: true,
      },
      {
        key: "mute", label: ce.muted ? t("timelineDock.unmuteClipLabel") : t("timelineDock.muteClipLabel"), ...lockOff,
        icon: ce.muted ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />,
        checked: ce.muted,
        onClick: () => {
          patchClipEdit(scene.id, { muted: !ce.muted });
          toast({ title: ce.muted ? t("timelineDock.clipUnmutedTitle") : t("timelineDock.clipMutedTitle"), description: label });
        },
      },
      { key: "div-4", divider: true, label: "" },
      {
        key: "replace", label: t("timelineDock.replaceClipLabel"),
        icon: <Upload className="h-3.5 w-3.5" />,
        disabled: timelineLocked || !onReplaceClipVideo,
        disabledTitle: timelineLocked ? timelineLockedMessage() : !onReplaceClipVideo ? t("timelineDock.notAvailableTitle") : undefined,
        onClick: () => {
          setReplaceTargetId(scene.id);
          // Defer so the menu unmounts before the file dialog opens.
          setTimeout(() => replaceInputRef.current?.click(), 50);
        },
      },
      {
        key: "rename", label: t("timelineDock.renameClipLabel"), ...lockOff,
        icon: <Pencil className="h-3.5 w-3.5" />,
        onClick: () => renameClip(idx),
      },
    ];
  }

  const dockHidden = !!settings.timelineDockHidden;

  /* ── Report the dock's rendered height so floating UI (e.g. the master player) can avoid overlapping it ── */
  useEffect(() => {
    const el = dockRootRef.current;
    if (!el || !onHeightChange) return;
    const report = () => onHeightChange(el.getBoundingClientRect().height);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange, dockHidden, showSync]);

  if (dockHidden) {
    return (
      <div ref={dockRootRef} className="fixed bottom-0 left-0 right-0 z-40 flex justify-center pointer-events-none">
        <button
          type="button"
          onClick={() => setSettings({ ...settings, timelineDockHidden: false })}
          data-testid="timeline-dock-show"
          title={t("timelineDock.showTimelineDockTitle")}
          className="pointer-events-auto flex items-center gap-1.5 px-3 py-1 rounded-t-lg text-[10px] font-bold text-white/50 bg-black border border-b-0 border-white/10 hover:text-white hover:bg-white/5 transition-colors shadow-[0_-4px_12px_rgba(0,0,0,0.35)]"
        >
          <ChevronUp className="h-3 w-3" /> {t("timelineDock.showTimelineLabel")}
        </button>
      </div>
    );
  }

  return (
    <div
      ref={dockRootRef}
      className="fixed bottom-0 left-0 right-0 z-40 bg-black border-t border-white/10 shadow-[0_-8px_24px_rgba(0,0,0,0.5)]"
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      data-testid="timeline-dock"
    >
      {/* ── Drag handle — resizes the dock's body height; sits on the dock's top edge ──
          The tappable area extends well above the dock's visible edge (rather than deep
          into the transport row below) so it stays a large, easy-to-grab finger target on
          mobile without covering the transport row's buttons. */}
      <div
        onPointerDown={startResizeDrag}
        onPointerCancel={onPointerUp}
        onDoubleClick={resetDockHeight}
        onKeyDown={handleResizeKey}
        tabIndex={0}
        data-testid="timeline-dock-resize-handle"
        title={t("timelineDock.resizeTitle")}
        aria-label={t("timelineDock.resizeAria")}
        role="slider"
        aria-orientation="vertical"
        aria-valuemin={TIMELINE_DOCK_MIN_HEIGHT}
        aria-valuemax={TIMELINE_DOCK_MAX_HEIGHT}
        aria-valuenow={settings.timelineDockHeight ?? TIMELINE_DOCK_DEFAULT_HEIGHT}
        aria-valuetext={t("timelineDock.timelineDOCKDEFAULTHEIGHTPixels", { TIMELINE_DOCK_DEFAULT_HEIGHT: settings.timelineDockHeight ?? TIMELINE_DOCK_DEFAULT_HEIGHT })}
        className="absolute -top-8 left-1/2 -translate-x-1/2 z-50 flex items-center justify-center h-10 w-32 cursor-ns-resize touch-none select-none group"
      >
        <div className="h-1.5 w-12 rounded-full bg-border group-hover:bg-primary/60 group-active:bg-primary transition-colors" />
      </div>

      {/* ── Freeze-frame result card — floats above the dock ── */}
      {freezeResult && (
        <div
          className="absolute bottom-full right-3 md:right-6 mb-3 z-50 w-56 sm:w-64 rounded-2xl border border-[#C9A84C]/40 bg-[#0a0a0a]/95 backdrop-blur p-3 shadow-2xl shadow-black/60"
          data-testid="timeline-dock-freeze-result"
        >
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-black text-[#C9A84C]">{t("videoEditor.freezeReadyTitle")}</p>
            <button
              type="button"
              onClick={() => setFreezeResult(null)}
              className="p-1 rounded-lg text-white/40 hover:text-white hover:bg-white/10 transition-colors"
              aria-label={t("videoEditor.dismiss")}
              data-testid="timeline-dock-freeze-dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <video src={freezeResult} controls playsInline className="w-full max-h-36 object-contain rounded-lg bg-black" />
          <div className="flex gap-1.5 mt-2">
            <button
              type="button"
              onClick={() => {
                const sid = freezeSceneIdRef.current;
                if (sid && onReplaceClipVideo) {
                  onReplaceClipVideo(sid, freezeResult);
                  toast({ title: t("videoEditor.freezeAppliedTitle"), description: t("videoEditor.freezeAppliedDesc") });
                  setFreezeResult(null);
                }
              }}
              className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-black
                bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black hover:from-[#e0bc58] hover:to-[#a5853a] transition-all"
              data-testid="timeline-dock-freeze-use-in-editor"
            >
              {t("videoEditor.useInEditor")}
            </button>
            <button
              type="button"
              onClick={() => shareClip(freezeResult, t("videoEditor.freezeShareTitle"))}
              title={t("videoEditor.shareTitle")}
              className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold
                border border-white/15 text-white/70 hover:text-white hover:border-white/30 transition-colors"
              data-testid="timeline-dock-freeze-share"
            >
              <Share2 className="h-3 w-3" /> {t("videoEditor.share")}
            </button>
            <a
              href={freezeResult}
              download="freeze-frame.mp4"
              title={t("videoEditor.downloadTitle")}
              className="inline-flex items-center justify-center px-2 py-1.5 rounded-lg text-[11px] font-bold
                border border-white/15 text-white/70 hover:text-white hover:border-white/30 transition-colors"
              data-testid="timeline-dock-freeze-download"
            >
              <Download className="h-3 w-3" />
            </a>
          </div>
        </div>
      )}

      {/* ── Transport row ── */}
      <div className="flex items-center gap-2 px-3 md:px-6 py-1.5 border-b border-white/10 bg-black">
        <button type="button" onClick={onRestart}
          className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-foreground/5 transition-colors"
          aria-label={t("timelineDock.restartLabel")}
          title={t("timelineDock.restartLabel")}>
          <SkipBack className="h-3.5 w-3.5" />
        </button>
        <button type="button" onClick={onTogglePlay} data-testid="timeline-dock-play"
          aria-label={isPlaying ? t("timelineDock.pauseLabel") : t("timelineDock.playLabel")}
          title={isPlaying ? t("timelineDock.pauseLabel") : t("timelineDock.playLabel")}
          className="flex items-center justify-center h-8 w-8 rounded-full bg-primary/20 border border-primary/40 text-primary hover:bg-primary/30 transition-colors">
          {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
        </button>
        <span className="font-mono text-xs text-muted-foreground shrink-0">
          {fmt(currentTime)} / {audioDuration ? fmt(audioDuration) : "--:--"}
        </span>

        <button type="button" onClick={doSplit} disabled={!canSplit}
          data-testid="timeline-dock-split" title={timelineLocked ? timelineLockedMessage() : t("timelineDock.splitBtnTitle")}
          className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold text-muted-foreground border border-border hover:text-foreground hover:bg-foreground/5 disabled:opacity-25 disabled:pointer-events-none transition-colors ml-1">
          <Scissors className="h-3 w-3" /> {t("timelineDock.splitBtnLabel")}
        </button>

        <button type="button" onClick={doDuplicateBatch} disabled={batchIdxs.length === 0 || !setScenes || timelineLocked}
          data-testid="timeline-dock-duplicate" title={timelineLocked ? timelineLockedMessage() : t("timelineDock.duplicateBtnTitle")}
          className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold text-muted-foreground border border-border hover:text-foreground hover:bg-foreground/5 disabled:opacity-25 disabled:pointer-events-none transition-colors">
          <Copy className="h-3 w-3" /> {t("timelineDock.duplicateBtnLabel")}{batchIdxs.length > 1 ? t("timelineDock.countSuffix", { count: batchIdxs.length }) : ""}
        </button>

        <button type="button" onClick={doDeleteBatch} disabled={batchIdxs.length === 0 || !setScenes || timelineLocked}
          data-testid="timeline-dock-delete" title={timelineLocked ? timelineLockedMessage() : t("timelineDock.deleteBtnTitle")}
          className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors disabled:opacity-25 disabled:pointer-events-none
            text-red-400/90 border-red-500/30 bg-red-500/10 hover:bg-red-500/20 hover:text-red-300">
          <Trash2 className="h-3 w-3" /> {t("timelineDock.deleteBtnLabel")}{batchIdxs.length > 1 ? t("timelineDock.countSuffix", { count: batchIdxs.length }) : ""}
        </button>

        <button type="button" onClick={doFreeze} disabled={!canFreeze}
          data-testid="timeline-dock-freeze" title={t("videoEditor.freezeTitle")}
          className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors disabled:opacity-25 disabled:pointer-events-none
            text-[#C9A84C] border-[#C9A84C]/40 bg-[#C9A84C]/10 hover:bg-[#C9A84C]/20">
          {freezeBusy
            ? <Loader2 className="h-3 w-3 animate-spin" />
            : <Snowflake className="h-3 w-3" />}
          {freezeBusy ? t("videoEditor.freezing") : t("videoEditor.freeze")}
        </button>

        <button aria-pressed={snapEnabled} type="button" onClick={() => setSnapEnabled((s) => !s)}
          className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
            snapEnabled ? "text-primary border-primary/30 bg-primary/10" : "text-muted-foreground/70 border-border"
          }`}
          title={beatGrid ? t("timelineDock.bpmDetectedTitle", { bpm: beatGrid.bpm.toFixed(0) }) : beatLoading ? t("timelineDock.detectingBeatLabel") : t("timelineDock.noBeatGridTitle")}>
          {beatLoading ? t("timelineDock.beatLoadingLabel") : beatGrid ? t("timelineDock.bpmLabel", { bpm: beatGrid.bpm.toFixed(0) }) : t("timelineDock.beatSnapLabel")}
        </button>

        <button type="button" onClick={toggleLoop}
          data-testid="timeline-dock-loop-toggle"
          title={loop.enabled
            ? t("timelineDock.loopOnTitle", { start: fmt(loop.startSec), end: fmt(loop.endSec) })
            : t("timelineDock.loopOffTitle")}
          className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
            loop.enabled ? "text-violet-300 border-violet-400/40 bg-violet-400/15" : "text-muted-foreground/70 border-border hover:text-foreground"
          }`}>
          <Repeat className="h-3 w-3" />
          {t("timelineDock.loopBtnLabel")}{loop.enabled && loopValid ? t("timelineDock.loopRangeSuffix", { start: fmt(loop.startSec), end: fmt(loop.endSec) }) : ""}
        </button>

        <button type="button"
          onClick={() => setSettings({ ...settings, timelineLayout: isManual ? "auto" : "manual" })}
          data-testid="timeline-dock-layout-toggle"
          title={isManual ? t("timelineDock.freeformTitle") : t("timelineDock.autoTitle")}
          className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
            isManual ? "text-violet-300 border-violet-400/30 bg-violet-400/10" : "text-muted-foreground/70 border-border"
          }`}>
          {isManual ? <Shuffle className="h-3 w-3" /> : <ListOrdered className="h-3 w-3" />}
          {isManual ? t("timelineDock.freeformLabel") : t("timelineDock.autoLayoutLabel")}
        </button>

        <button type="button"
          onClick={toggleCropSong}
          disabled={!audioUrl}
          data-testid="timeline-dock-crop-toggle"
          title={t("timelineDock.cropSongTitle")}
          className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors disabled:opacity-25 disabled:pointer-events-none ${
            songCrop.enabled ? "text-cyan-300 border-cyan-400/30 bg-cyan-400/10" : "text-muted-foreground/70 border-border"
          }`}>
          {t("timelineDock.cropSongLabel")}
        </button>

        <button aria-pressed={showSync} type="button" onClick={() => setShowSync((s) => !s)}
          data-testid="timeline-dock-sync-toggle"
          title={t("timelineDock.syncBtnTitle")}
          className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
            showSync ? "text-primary border-primary/30 bg-primary/10" : "text-muted-foreground/70 border-border"
          }`}>
          {syncMismatch && <AlertTriangle className="h-3 w-3 text-amber-400" />}
          {t("timelineDock.syncBtnLabel")}
        </button>

        <div className="flex-1" />

        {audioWarningPill}

        <span className="text-[9px] text-muted-foreground/60 hidden md:inline">
          {timelineLocked
            ? t("timelineDock.lockedHint")
            : <>{isManual ? t("timelineDock.manualHintPrefix") : t("timelineDock.autoHintPrefix")}
              {t("timelineDock.hintsSuffix")}</>}
        </span>

        <div className="flex items-center gap-1">
          <button type="button" aria-label={t("timelineDock.zoomOutAria")} onClick={() => setZoom((z) => Math.max(1, z - 0.5))} disabled={zoom <= 1}
            className="p-1 rounded text-muted-foreground/70 hover:text-foreground hover:bg-foreground/5 disabled:opacity-20 transition-colors">
            <ZoomOut className="h-3 w-3" />
          </button>
          <span className="text-[9px] font-mono text-muted-foreground w-7 text-center">{zoom}×</span>
          <button type="button" aria-label={t("timelineDock.zoomInAria")} onClick={() => setZoom((z) => Math.min(8, z + 0.5))} disabled={zoom >= 8}
            className="p-1 rounded text-muted-foreground/70 hover:text-foreground hover:bg-foreground/5 disabled:opacity-20 transition-colors">
            <ZoomIn className="h-3 w-3" />
          </button>
        </div>

        <button type="button" onClick={() => setSettings({ ...settings, timelineDockHidden: true })}
          data-testid="timeline-dock-hide"
          aria-label={t("timelineDock.hideDockLabel")}
          title={t("timelineDock.hideDockLabel")}
          className="flex items-center gap-1 p-1.5 rounded-lg text-muted-foreground/70 hover:text-foreground hover:bg-foreground/5 transition-colors">
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* ── Sync status panel — migrated from the removed VideoTimeline component ── */}
      {showSync && (
        <div className="border-b border-white/10 bg-black px-3 md:px-6 py-2 space-y-2">
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-1.5 text-[9px] font-mono">
              <Music2 className="h-3 w-3 text-primary/60 shrink-0" />
              <span className="text-muted-foreground">{t("timelineDock.syncAudioLabel")}</span>
              <span className="text-primary font-bold">{syncAudioTotal > 0 ? fmt(syncAudioTotal) : "—"}</span>
            </div>
            <div className="flex items-center gap-1.5 text-[9px] font-mono">
              <Film className="h-3 w-3 text-muted-foreground/60 shrink-0" />
              <span className="text-muted-foreground">{t("timelineDock.syncVideoLabel")}</span>
              <span className="text-foreground/80 font-bold">{syncClipsTotal > 0 ? fmt(syncClipsTotal) : "—"}</span>
            </div>
            {syncMismatch ? (
              <div className="flex items-center gap-1 text-[9px] font-mono">
                <AlertTriangle className="h-2.5 w-2.5 text-amber-400 shrink-0" />
                <span className="text-amber-400 font-bold">
                  {t("timelineDock.diffLabel", { sign: syncAudioTotal > syncClipsTotal ? "+" : "-", time: fmt(syncDiffSec) })}
                </span>
              </div>
            ) : syncAudioTotal > 0 && (
              <span className="text-[9px] font-mono text-green-400/80">{t("timelineDock.lengthsMatchLabel")}</span>
            )}
            <span className="ml-auto text-[8px] font-black text-muted-foreground/60 uppercase tracking-widest">{t("timelineDock.syncModeHeading")}</span>
          </div>

          <div className="grid grid-cols-3 md:grid-cols-6 gap-1">
            {SYNC_MODES.map((mode) => {
              const isSelectedMode = syncMode === mode.id;
              return (
                <button aria-pressed={isSelectedMode}
                  key={mode.id}
                  type="button"
                  onClick={() => setSyncMode(mode.id)}
                  data-testid={`timeline-dock-sync-mode-${mode.id}`}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-left transition-all ${
                    isSelectedMode
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border bg-transparent text-muted-foreground/70 hover:border-border/80 hover:text-foreground hover:bg-foreground/5"
                  }`}
                  title={t(mode.descKey)}
                >
                  <span className={`shrink-0 ${isSelectedMode ? "text-primary" : "text-muted-foreground/50"}`}>
                    {mode.icon}
                  </span>
                  <span className="text-[9px] font-bold leading-tight truncate">{t(mode.shortKey)}</span>
                </button>
              );
            })}
          </div>

          <p className="text-[9px] text-muted-foreground/70 leading-relaxed">
            <span className="text-primary/70 font-bold">{t(selectedSyncMode.labelKey)}:</span>{" "}
            {t(selectedSyncMode.descKey)}
          </p>
        </div>
      )}

      {/* ── Timeline body — height is user-resizable via the drag handle on the dock's top edge ── */}
      <div
        className="overflow-x-auto overflow-y-hidden scrollbar-none px-3 md:px-6 py-2"
        style={{ height: settings.timelineDockHeight ?? TIMELINE_DOCK_DEFAULT_HEIGHT }}
      >
        <div className="flex flex-col h-full" style={{ width: `${zoom * 100}%`, minWidth: "100%" }}>
          {/* Ruler + beat ticks */}
          <div className="relative h-4 select-none shrink-0">
            {beatGrid && totalDur > 0 && beatGrid.beats.map((b, i) => (
              <div key={i} className="absolute top-0 bottom-0 w-px bg-border" style={{ left: `${(b / totalDur) * 100}%` }} />
            ))}
            {totalDur > 0 && Array.from({ length: Math.ceil(totalDur / 5) + 1 }).map((_, i) => {
              const t = i * 5;
              if (t > totalDur) return null;
              return (
                <span key={i} className="absolute text-[9px] text-muted-foreground font-mono -translate-x-1/2" style={{ left: `${(t / totalDur) * 100}%` }}>
                  {fmt(t)}
                </span>
              );
            })}
          </div>

          {/* Waveform + fade handles + export range overlay — grows/shrinks with the dock height */}
          <div ref={timelineRef} className="relative cursor-crosshair rounded bg-black overflow-hidden border border-white/5"
            style={{ flexGrow: 36, flexShrink: 1, flexBasis: 0, minHeight: 24 }}
            role="slider"
            tabIndex={0}
            aria-label={t("timelineDock.timelineSeekTitle")}
            aria-valuemin={0}
            aria-valuemax={Math.round(totalDur)}
            aria-valuenow={Math.round(currentTime)}
            onKeyDown={handleSeekKeys}
            onClick={handleTimelineClick} onPointerDown={startRangeCreate} onContextMenu={openAudioCtxMenu} title={t("timelineDock.timelineSeekTitle")}>
            {audioUrl ? (
              <RealWaveform audioUrl={audioUrl} progress={totalDur > 0 ? currentTime / totalDur : 0} />
            ) : (
              <div className="w-full h-full flex items-center justify-center gap-2">
                <Music2 className="h-3 w-3 text-amber-400" />
                <span className="text-[10px] text-amber-400">{t("timelineDock.waveformEmptyLabel")}</span>
              </div>
            )}

            {/* Export range shading */}
            {totalDur > 0 && (() => {
              const startPct = (exportRange.mode === "full" ? 0 : exportRange.customStartSec / totalDur) * 100;
              const endPct = (exportRange.mode === "full" ? totalDur : exportRange.customEndSec) / totalDur * 100;
              if (exportRange.mode !== "custom") return null;
              return (
                <>
                  <div className="absolute inset-y-0 bg-primary/10 pointer-events-none" style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }} />
                  <div onPointerDown={(e) => startRangeDrag(e, "start")}
                    role="slider" tabIndex={0} aria-label={t("timelineDock.exportRangeStartLabel")}
                    aria-valuemin={0} aria-valuemax={Math.round(totalDur * 10) / 10}
                    aria-valuenow={Math.round(exportRange.customStartSec * 10) / 10} aria-valuetext={fmt(exportRange.customStartSec)}
                    onKeyDown={(e) => handleRangeKey(e, "start")} data-testid="dock-range-start"
                    className="absolute top-0 bottom-0 w-1.5 -translate-x-1/2 bg-green-400/70 cursor-ew-resize z-20 hover:bg-green-300"
                    style={{ left: `${startPct}%` }} title={t("timelineDock.exportRangeStartLabel")} />
                  <div onPointerDown={(e) => startRangeDrag(e, "end")}
                    role="slider" tabIndex={0} aria-label={t("timelineDock.exportRangeEndLabel")}
                    aria-valuemin={0} aria-valuemax={Math.round(totalDur * 10) / 10}
                    aria-valuenow={Math.round(exportRange.customEndSec * 10) / 10} aria-valuetext={fmt(exportRange.customEndSec)}
                    onKeyDown={(e) => handleRangeKey(e, "end")} data-testid="dock-range-end"
                    className="absolute top-0 bottom-0 w-1.5 -translate-x-1/2 bg-red-400/70 cursor-ew-resize z-20 hover:bg-red-300"
                    style={{ left: `${endPct}%` }} title={t("timelineDock.exportRangeEndLabel")} />
                </>
              );
            })()}

            {/* Loop region — violet band with draggable edge handles; double-click clears */}
            {totalDur > 0 && loopValid && (() => {
              const startPct = (loop.startSec / totalDur) * 100;
              const endPct = (loop.endSec / totalDur) * 100;
              return (
                <>
                  <div className="absolute inset-y-0 bg-violet-500/15 border-x border-violet-400/40 pointer-events-none z-10"
                    style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }} />
                  <div onPointerDown={(e) => startLoopDrag(e, "start")}
                    onDoubleClick={(e) => { e.stopPropagation(); clearLoopRegion(); }}
                    role="slider" tabIndex={0} aria-label={t("timelineDock.loopStartLabel")}
                    aria-valuemin={0} aria-valuemax={Math.round(totalDur * 10) / 10}
                    aria-valuenow={Math.round(loop.startSec * 10) / 10} aria-valuetext={fmt(loop.startSec)}
                    onKeyDown={(e) => handleLoopKey(e, "start")} data-testid="dock-loop-start"
                    className="absolute top-0 bottom-0 w-2 -translate-x-1/2 cursor-ew-resize z-20 flex items-center justify-center group"
                    style={{ left: `${startPct}%` }} title={t("timelineDock.loopStartTitle", { time: fmt(loop.startSec) })}>
                    <div className="w-1 h-full bg-violet-400/80 group-hover:bg-violet-300 rounded-full" />
                  </div>
                  <div onPointerDown={(e) => startLoopDrag(e, "end")}
                    onDoubleClick={(e) => { e.stopPropagation(); clearLoopRegion(); }}
                    role="slider" tabIndex={0} aria-label={t("timelineDock.loopEndLabel")}
                    aria-valuemin={0} aria-valuemax={Math.round(totalDur * 10) / 10}
                    aria-valuenow={Math.round(loop.endSec * 10) / 10} aria-valuetext={fmt(loop.endSec)}
                    onKeyDown={(e) => handleLoopKey(e, "end")} data-testid="dock-loop-end"
                    className="absolute top-0 bottom-0 w-2 -translate-x-1/2 cursor-ew-resize z-20 flex items-center justify-center group"
                    style={{ left: `${endPct}%` }} title={t("timelineDock.loopEndTitle", { time: fmt(loop.endSec) })}>
                    <div className="w-1 h-full bg-violet-400/80 group-hover:bg-violet-300 rounded-full" />
                  </div>
                </>
              );
            })()}

            {/* Fade-in handle */}
            {totalDur > 0 && va.fadeIn > 0 && (
              <div className="absolute inset-y-0 bg-gradient-to-r from-black/70 to-transparent pointer-events-none" style={{ left: 0, width: `${(va.fadeIn / totalDur) * 100}%` }} />
            )}
            {totalDur > 0 && (
              <div onPointerDown={(e) => startFadeDrag(e, "in")}
                role="slider" tabIndex={0} aria-label={t("timelineDock.fadeInLabel")}
                aria-valuemin={0} aria-valuemax={Math.round(Math.min(15, totalDur / 2) * 10) / 10}
                aria-valuenow={va.fadeIn} aria-valuetext={`${va.fadeIn.toFixed(1)} seconds`}
                onKeyDown={(e) => handleFadeKey(e, "in")} data-testid="dock-fade-in"
                className="absolute top-0 bottom-0 w-2 -translate-x-1/2 cursor-ew-resize z-20 flex items-center justify-center group"
                style={{ left: `${(va.fadeIn / totalDur) * 100}%` }} title={t("timelineDock.fadeInTitle", { sec: va.fadeIn.toFixed(1) })}>
                <div className="w-0.5 h-full bg-amber-400/70 group-hover:bg-amber-300" />
              </div>
            )}

            {/* Fade-out handle */}
            {totalDur > 0 && va.fadeOut > 0 && (
              <div className="absolute inset-y-0 bg-gradient-to-l from-black/70 to-transparent pointer-events-none" style={{ right: 0, width: `${(va.fadeOut / totalDur) * 100}%` }} />
            )}
            {totalDur > 0 && (
              <div onPointerDown={(e) => startFadeDrag(e, "out")}
                role="slider" tabIndex={0} aria-label={t("timelineDock.fadeOutLabel")}
                aria-valuemin={0} aria-valuemax={Math.round(Math.min(15, totalDur / 2) * 10) / 10}
                aria-valuenow={va.fadeOut} aria-valuetext={`${va.fadeOut.toFixed(1)} seconds`}
                onKeyDown={(e) => handleFadeKey(e, "out")} data-testid="dock-fade-out"
                className="absolute top-0 bottom-0 w-2 -translate-x-1/2 cursor-ew-resize z-20 flex items-center justify-center group"
                style={{ left: `${((totalDur - va.fadeOut) / totalDur) * 100}%` }} title={t("timelineDock.fadeOutTitle", { sec: va.fadeOut.toFixed(1) })}>
                <div className="w-0.5 h-full bg-amber-400/70 group-hover:bg-amber-300" />
              </div>
            )}

            {/* Song crop overlay — dims/excludes the discarded head + tail of the song */}
            {totalDur > 0 && songCrop.enabled && (() => {
              const startPct = (songCrop.startSec / totalDur) * 100;
              const endPct = (cropEndResolved / totalDur) * 100;
              return (
                <>
                  {startPct > 0 && <div className="absolute inset-y-0 left-0 bg-black/80 pointer-events-none z-10" style={{ width: `${startPct}%` }} />}
                  {endPct < 100 && <div className="absolute inset-y-0 right-0 bg-black/80 pointer-events-none z-10" style={{ width: `${100 - endPct}%` }} />}
                  <div onPointerDown={(e) => startCropDrag(e, "start")}
                    role="slider" tabIndex={0} aria-label={t("timelineDock.cropStartAria")}
                    aria-valuemin={0} aria-valuemax={Math.round(totalDur * 10) / 10}
                    aria-valuenow={Math.round(songCrop.startSec * 10) / 10} aria-valuetext={fmt(songCrop.startSec)}
                    onKeyDown={(e) => handleCropKey(e, "start")} data-testid="dock-crop-start"
                    className="absolute top-0 bottom-0 w-1.5 -translate-x-1/2 bg-cyan-400/80 cursor-ew-resize z-20 hover:bg-cyan-300"
                    style={{ left: `${startPct}%` }} title={t("timelineDock.cropStartTitle", { time: fmt(songCrop.startSec) })} />
                  <div onPointerDown={(e) => startCropDrag(e, "end")}
                    role="slider" tabIndex={0} aria-label={t("timelineDock.cropEndAria")}
                    aria-valuemin={0} aria-valuemax={Math.round(totalDur * 10) / 10}
                    aria-valuenow={Math.round(cropEndResolved * 10) / 10} aria-valuetext={fmt(cropEndResolved)}
                    onKeyDown={(e) => handleCropKey(e, "end")} data-testid="dock-crop-end"
                    className="absolute top-0 bottom-0 w-1.5 -translate-x-1/2 bg-cyan-400/80 cursor-ew-resize z-20 hover:bg-cyan-300"
                    style={{ left: `${endPct}%` }} title={t("timelineDock.cropEndTitle", { time: fmt(cropEndResolved) })} />
                </>
              );
            })()}

            {totalDur > 0 && (
              <div className="absolute top-0 bottom-0 w-0.5 bg-primary pointer-events-none z-30 shadow-[0_0_8px_rgba(234,179,8,0.8)]" style={{ left: `${(currentTime / totalDur) * 100}%` }}>
                <div className="absolute -top-0 -translate-x-1/2 w-2 h-2 bg-primary rounded-full" />
              </div>
            )}
          </div>

          {/* Clip track — flex layout keeps clips structurally back-to-back; grows/shrinks with the dock height */}
          <div className="relative bg-black cursor-crosshair rounded mt-1 border border-white/5"
            role="slider"
            tabIndex={0}
            aria-label={t("timelineDock.timelineSeekTitle")}
            aria-valuemin={0}
            aria-valuemax={Math.round(totalDur)}
            aria-valuenow={Math.round(currentTime)}
            onKeyDown={handleSeekKeys}
            style={{ flexGrow: 56, flexShrink: 1, flexBasis: 0, minHeight: 40 }} onClick={handleTimelineClick}>
            {scenes.length === 0 ? (
              <div className="absolute inset-0 flex items-center justify-center gap-2 text-muted-foreground/40">
                <Film className="h-4 w-4" />
                <span className="text-[10px]">{t("timelineDock.generateClipsToSeeThem")}</span>
              </div>
            ) : isManual ? (
              <div className="relative h-full w-full">
                {scenes.map((scene, i) => {
                  const ce = clipEdits[scene.id];
                  const trimStart = ce?.trimStart ?? 0;
                  const trimEnd = ce?.trimEnd ?? 0;
                  const clipDur = durs[i] ?? 5;
                  const clipStart = offsets[i] ?? 0;
                  const timing = manualCalc!.timings[i]!;
                  const leftPct = totalDur > 0 ? (clipStart / totalDur) * 100 : 0;
                  const widthPct = totalDur > 0 ? (clipDur / totalDur) * 100 : 100 / scenes.length;
                  const color = CLIP_COLORS[i % CLIP_COLORS.length]!;
                  const selected = isSelected(i);
                  const inBatch = selected || multiSelected.has(scene.id);
                  const active = currentTime >= clipStart && currentTime < clipStart + clipDur;
                  const useLipSync = !!(ce?.useLipSync && ce.lipSyncStatus === "done" && ce.lipSyncUrl);
                  const hasClip = useLipSync || !!scene.demoClipUrl;
                  const hasOverlap = timing.overlapWithPrevSec > 0.05;
                  const hasGap = timing.gapBeforeSec > 0.3;
                  return (
                    <div key={scene.id}
                      className="absolute top-0 bottom-0"
                      style={{ left: `${leftPct}%`, width: `${widthPct}%`, zIndex: selected ? 15 : hasOverlap ? 10 : 5 }}
                    >
                      {hasGap && (
                        <div className="absolute -left-2 top-0 bottom-0 flex items-center pointer-events-none" title={t("timelineDock.gapTitle", { sec: timing.gapBeforeSec.toFixed(1) })}>
                          <span className="text-[9px] text-white/70 font-mono -translate-x-full whitespace-nowrap bg-black/70 rounded px-1">{timing.gapBeforeSec.toFixed(1)}{t("timelineDock.sGap")}</span>
                        </div>
                      )}
                      <div
                        onPointerDown={(e) => startMoveDrag(e, scene.id, clipStart)}
                        className="relative h-full rounded flex items-center overflow-hidden select-none mx-px"
                        style={{
                          background: !hasClip ? "rgba(251,191,36,0.30)" : inBatch ? `${color}bb` : active ? `${color}99` : `${color}66`,
                          border: `1px solid ${hasOverlap ? "#f472b6" : !hasClip ? "rgba(251,191,36,0.75)" : inBatch ? color : active ? color : `${color}66`}`,
                          boxShadow: inBatch ? `0 0 0 1px ${color}55, 0 0 12px ${color}33` : hasOverlap ? "0 0 0 1px #f472b655" : undefined,
                          cursor: "grab",
                        }}
                        onClick={(e) => handleClipClick(e, i)}
                        role="button"
                        tabIndex={0}
                        aria-label={t("timelineDock.clipLabel", { n: i + 1, section: scene.section || `Scene ${i + 1}` })}
                        aria-pressed={inBatch}
                        onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectClipKeyboard(i); } }}
                        onContextMenu={(e) => openClipCtxMenu(e, i)}
                        data-testid={`timeline-dock-clip-${i}`}
                      >
                        {trimStart > 0 && clipDur > 0 && (
                          <div className="absolute left-0 top-0 bottom-0 pointer-events-none"
                            style={{ width: `${Math.min(48, (trimStart / clipDur) * 100)}%`, background: "rgba(0,0,0,0.6)", borderRight: "1px dashed rgba(255,255,255,0.25)" }} />
                        )}
                        {trimEnd > 0 && clipDur > 0 && (
                          <div className="absolute right-0 top-0 bottom-0 pointer-events-none"
                            style={{ width: `${Math.min(48, (trimEnd / clipDur) * 100)}%`, background: "rgba(0,0,0,0.6)", borderLeft: "1px dashed rgba(255,255,255,0.25)" }} />
                        )}
                        <div className="px-1.5 z-10 min-w-0 flex-1 overflow-hidden pointer-events-none">
                          <p className="text-[10px] font-bold text-white truncate leading-tight">{i + 1}. {scene.section || `Scene ${i + 1}`}</p>
                          <p className="text-[9px] text-white/60 font-mono">{fmt(clipStart)}–{fmt(clipStart + clipDur)}</p>
                        </div>
                        {!hasClip && <span className="text-[9px] text-amber-400 mr-1 shrink-0 pointer-events-none">⚠</span>}
                        {useLipSync && <span className="text-[8px] text-violet-300 mr-1 shrink-0 font-bold pointer-events-none">{t("timelineDock.ls")}</span>}
                        {hasOverlap && <span className="text-[8px] text-pink-300 mr-1 shrink-0 font-bold pointer-events-none" title={t("timelineDock.overlapTitle", { sec: timing.overlapWithPrevSec.toFixed(1) })}>⇄{timing.overlapWithPrevSec.toFixed(1)}{t("timelineDock.s2")}</span>}
                        {selected && !timelineLocked && (
                          <>
                            <div className="absolute left-0 top-0 bottom-0 w-3 cursor-ew-resize z-20 flex items-center justify-center hover:bg-white/10 rounded-l transition-colors"
                              title={t("timelineDock.trimStartTitle")}
                              role="slider" tabIndex={0} aria-label={t("timelineDock.trimStartAria", { n: i + 1 })}
                              aria-valuemin={0} aria-valuemax={Math.round(clipDur * 0.45 * 10) / 10}
                              aria-valuenow={clipEdits[scene.id]?.trimStart ?? 0} aria-valuetext={t("timelineDock.tofixedSecondsTrimmedFromStart", { toFixed: (clipEdits[scene.id]?.trimStart ?? 0).toFixed(1) })}
                              onKeyDown={(e) => handleTrimKey(e, "start", scene.id, clipDur, clipStart)}
                              onPointerDown={(e) => startTrimDrag(e, "start", scene.id, clipDur, clipStart)}
                              onClick={(e) => e.stopPropagation()}>
                              <div className="w-1 h-3/4 bg-white/80 rounded-full" />
                            </div>
                            <div className="absolute right-0 top-0 bottom-0 w-3 cursor-ew-resize z-20 flex items-center justify-center hover:bg-white/10 rounded-r transition-colors"
                              title={t("timelineDock.trimEndTitle")}
                              role="slider" tabIndex={0} aria-label={t("timelineDock.trimEndAria", { n: i + 1 })}
                              aria-valuemin={0} aria-valuemax={Math.round(clipDur * 0.45 * 10) / 10}
                              aria-valuenow={clipEdits[scene.id]?.trimEnd ?? 0} aria-valuetext={t("timelineDock.tofixedSecondsTrimmedFromEnd", { toFixed: (clipEdits[scene.id]?.trimEnd ?? 0).toFixed(1) })}
                              onKeyDown={(e) => handleTrimKey(e, "end", scene.id, clipDur, clipStart)}
                              onPointerDown={(e) => startTrimDrag(e, "end", scene.id, clipDur, clipStart)}
                              onClick={(e) => e.stopPropagation()}>
                              <div className="w-1 h-3/4 bg-white/80 rounded-full" />
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                <SortableContext items={scenes.map((s) => s.id)} strategy={horizontalListSortingStrategy}>
                  <div className="flex h-full w-full">
                    {scenes.map((scene, i) => {
                      const ce = clipEdits[scene.id];
                      const trimStart = ce?.trimStart ?? 0;
                      const trimEnd = ce?.trimEnd ?? 0;
                      const clipDur = durs[i] ?? 5;
                      const clipStart = offsets[i] ?? 0;
                      const widthPct = totalDur > 0 ? (clipDur / totalDur) * 100 : 100 / scenes.length;
                      const color = CLIP_COLORS[i % CLIP_COLORS.length]!;
                      const selected = isSelected(i);
                      const inBatch = selected || multiSelected.has(scene.id);
                      const active = currentTime >= clipStart && currentTime < clipStart + clipDur;
                      const useLipSync = !!(ce?.useLipSync && ce.lipSyncStatus === "done" && ce.lipSyncUrl);
                      const hasClip = useLipSync || !!scene.demoClipUrl;
                      return (
                        <SortableClip key={scene.id} id={scene.id} widthPct={widthPct} disabled={timelineLocked}>
                          {(dragHandleProps, isDragging) => (
                            <div
                              {...dragHandleProps}
                              className="relative h-full rounded flex items-center overflow-hidden select-none mx-px"
                              style={{
                                background: !hasClip ? "rgba(251,191,36,0.30)" : inBatch ? `${color}bb` : active ? `${color}99` : `${color}66`,
                                border: `1px solid ${!hasClip ? "rgba(251,191,36,0.75)" : inBatch ? color : active ? color : `${color}66`}`,
                                boxShadow: inBatch ? `0 0 0 1px ${color}55, 0 0 12px ${color}33` : undefined,
                                opacity: isDragging ? 0.6 : 1,
                                cursor: "grab",
                              }}
                              onClick={(e) => handleClipClick(e, i)}
                              role="button"
                              tabIndex={0}
                              aria-label={t("timelineDock.clipLabel", { n: i + 1, section: scene.section || `Scene ${i + 1}` })}
                              aria-pressed={inBatch}
                              onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectClipKeyboard(i); } }}
                              onContextMenu={(e) => openClipCtxMenu(e, i)}
                              data-testid={`timeline-dock-clip-${i}`}
                            >
                              {/* Actual video frame — first frame of the attached clip, dimmed behind the label */}
                              {hasClip && (useLipSync ? ce?.lipSyncUrl : scene.demoClipUrl) && (
                                <video
                                  src={(useLipSync ? ce?.lipSyncUrl : scene.demoClipUrl) ?? undefined}
                                  muted
                                  playsInline
                                  preload="metadata"
                                  disablePictureInPicture
                                  className="absolute inset-0 h-full w-full object-cover opacity-40 pointer-events-none"
                                />
                              )}
                              {trimStart > 0 && clipDur > 0 && (
                                <div className="absolute left-0 top-0 bottom-0 pointer-events-none"
                                  style={{ width: `${Math.min(48, (trimStart / clipDur) * 100)}%`, background: "rgba(0,0,0,0.6)", borderRight: "1px dashed rgba(255,255,255,0.25)" }} />
                              )}
                              {trimEnd > 0 && clipDur > 0 && (
                                <div className="absolute right-0 top-0 bottom-0 pointer-events-none"
                                  style={{ width: `${Math.min(48, (trimEnd / clipDur) * 100)}%`, background: "rgba(0,0,0,0.6)", borderLeft: "1px dashed rgba(255,255,255,0.25)" }} />
                              )}
                              <div className="px-1.5 z-10 min-w-0 flex-1 overflow-hidden">
                                <p className="text-[10px] font-bold text-white truncate leading-tight">{i + 1}. {scene.section || `Scene ${i + 1}`}</p>
                                <p className="text-[9px] text-white/60 font-mono">{fmt(clipStart)}–{fmt(clipStart + clipDur)}</p>
                              </div>
                              {!hasClip && <span className="text-[9px] text-amber-400 mr-1 shrink-0">⚠</span>}
                              {useLipSync && <span className="text-[8px] text-violet-300 mr-1 shrink-0 font-bold">{t("timelineDock.ls")}</span>}
                              {selected && !timelineLocked && (
                                <>
                                  <div className="absolute left-0 top-0 bottom-0 w-3 cursor-ew-resize z-20 flex items-center justify-center hover:bg-white/10 rounded-l transition-colors"
                                    title={t("timelineDock.trimStartTitle")}
                                    role="slider" tabIndex={0} aria-label={t("timelineDock.trimStartAria", { n: i + 1 })}
                                    aria-valuemin={0} aria-valuemax={Math.round(clipDur * 0.45 * 10) / 10}
                                    aria-valuenow={clipEdits[scene.id]?.trimStart ?? 0} aria-valuetext={t("timelineDock.tofixedSecondsTrimmedFromStart", { toFixed: (clipEdits[scene.id]?.trimStart ?? 0).toFixed(1) })}
                                    onKeyDown={(e) => handleTrimKey(e, "start", scene.id, clipDur, clipStart)}
                                    onPointerDown={(e) => startTrimDrag(e, "start", scene.id, clipDur, clipStart)}
                                    onClick={(e) => e.stopPropagation()}>
                                    <div className="w-1 h-3/4 bg-white/80 rounded-full" />
                                  </div>
                                  <div className="absolute right-0 top-0 bottom-0 w-3 cursor-ew-resize z-20 flex items-center justify-center hover:bg-white/10 rounded-r transition-colors"
                                    title={t("timelineDock.trimEndTitle")}
                                    role="slider" tabIndex={0} aria-label={t("timelineDock.trimEndAria", { n: i + 1 })}
                                    aria-valuemin={0} aria-valuemax={Math.round(clipDur * 0.45 * 10) / 10}
                                    aria-valuenow={clipEdits[scene.id]?.trimEnd ?? 0} aria-valuetext={t("timelineDock.tofixedSecondsTrimmedFromEnd", { toFixed: (clipEdits[scene.id]?.trimEnd ?? 0).toFixed(1) })}
                                    onKeyDown={(e) => handleTrimKey(e, "end", scene.id, clipDur, clipStart)}
                                    onPointerDown={(e) => startTrimDrag(e, "end", scene.id, clipDur, clipStart)}
                                    onClick={(e) => e.stopPropagation()}>
                                    <div className="w-1 h-3/4 bg-white/80 rounded-full" />
                                  </div>
                                </>
                              )}
                            </div>
                          )}
                        </SortableClip>
                      );
                    })}
                  </div>
                </SortableContext>
              </DndContext>
            )}
            {totalDur > 0 && (
              <div className="absolute top-0 bottom-0 w-0.5 bg-primary pointer-events-none z-30 shadow-[0_0_8px_rgba(234,179,8,0.8)]" style={{ left: `${(currentTime / totalDur) * 100}%` }} />
            )}
          </div>
        </div>
      </div>

      {/* ── Hidden file input for the "Replace clip…" menu action ── */}
      <input
        ref={replaceInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={handleReplaceFile}
        aria-hidden
      />

      {/* ── Right-click context menu for timeline clips ── */}
      {ctxMenu && scenes[ctxMenu.sceneIdx] && (
        <ClipContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildClipCtxItems(ctxMenu.sceneIdx)}
          onClose={() => setCtxMenu(null)}
          testId="timeline-clip-context-menu"
          tone="dark"
        />
      )}

      {/* ── Right-click context menu for the audio (song) lane ── */}
      {audioCtxMenu && (
        <ClipContextMenu
          x={audioCtxMenu.x}
          y={audioCtxMenu.y}
          items={buildAudioCtxItems()}
          onClose={() => setAudioCtxMenu(null)}
          testId="timeline-audio-context-menu"
          tone="dark"
        />
      )}
    </div>
  );
}

/* ── Sortable clip wrapper — flexBasis keeps clips back-to-back, no gaps/overlap ── */
function SortableClip({
  id, widthPct, disabled = false, children,
}: {
  id: string;
  widthPct: number;
  /** Timeline lock: dnd-kit drag is fully disabled so clips cannot be reordered. */
  disabled?: boolean;
  children: (dragHandleProps: React.HTMLAttributes<HTMLElement>, isDragging: boolean) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  return (
    <div
      ref={setNodeRef}
      style={{
        flex: `0 0 ${widthPct}%`,
        transform: CSS.Transform.toString(transform ? { ...transform, y: 0 } : transform),
        transition,
        zIndex: isDragging ? 50 : undefined,
        height: "100%",
      }}
    >
      {children({ ...attributes, ...listeners }, isDragging)}
    </div>
  );
}

/* ── Real waveform — decoded peak data from the actual song audio.
 *    Falls back to a decorative shimmer only while decoding or if the
 *    audio can't be fetched/decoded (CORS, bad file). ── */
function RealWaveform({ audioUrl, progress = 0 }: { audioUrl: string; progress?: number }) {
  const [peaks, setPeaks] = useState<AudioPeaks | null>(null);
  useEffect(() => {
    let cancelled = false;
    setPeaks(null);
    getAudioPeaks(audioUrl, 240).then((p) => { if (!cancelled) setPeaks(p); });
    return () => { cancelled = true; };
  }, [audioUrl]);

  // Decorative fallback bars while the real peaks load (or if decode fails).
  const fallback = useMemo(() => Array.from({ length: 240 }, (_, i) => {
    const t = i / 240;
    const h =
      0.25 * Math.abs(Math.sin(t * 13.1 + 0.4)) +
      0.35 * Math.abs(Math.sin(t * 27.8 + 2.1)) +
      0.25 * Math.abs(Math.sin(t * 53.2 + 5.7)) +
      0.15 * Math.abs(Math.sin(t * 91.0 + 8.3));
    return Math.max(0.08, Math.min(1, h));
  }), []);

  const bars = peaks ?? fallback;
  const segments = bars.length;
  return (
    <div className="absolute inset-0 flex items-center gap-px px-0.5">
      {bars.map((h, i) => {
        const played = i / segments < progress;
        return (
          <div key={i} className="flex-1 rounded-full" style={{ height: `${h * 100}%`, background: played ? "rgba(234,179,8,0.85)" : "rgba(255,255,255,0.28)" }} />
        );
      })}
    </div>
  );
}
