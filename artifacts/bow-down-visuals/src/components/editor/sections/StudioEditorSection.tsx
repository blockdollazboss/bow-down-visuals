import { plainErrorText } from "../../../lib/api-error";
/**
 * StudioEditorSection — Bow Down Studio Editor
 *
 * CapCut-style music video timeline editor.
 * Audio clock drives everything — the same audio element from
 * TimelinePreviewPlayer is the source of truth; this section
 * reads currentTime/isPlaying from the parent and calls
 * onSeek / onTogglePlay / onRestart for transport control.
 *
 * Features:
 *   • Time ruler + fake waveform (visual, click-to-seek)
 *   • Clip blocks positioned by scene timestamps
 *   • Drag trim handles on selected clip (updates settings.clips)
 *   • Per-clip validation with detailed error display
 *   • Lock Timeline → async validation → JSON snapshot + a REAL lock
 *     (settings.timelineLocked) that blocks clip move/trim/split/delete/edit
 *     across the whole editor until unlocked — see lib/timeline-lock.ts
 *   • Clip URL Repair panel for scenes missing demoClipUrl
 *   • Master Player Stable / Readiness status panel
 *   • Debug panel with all readiness signals
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Lock, LockOpen, Download,
  ChevronDown, ChevronUp, Copy, Check,
  AlertCircle, AlertTriangle, RefreshCw,
  Wrench, Sparkles, ImageOff,
} from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import { computeSceneTimings } from "@/lib/scene-timing";
import type { EditorSettings } from "@/lib/editor-settings";
import { defaultClipEdit } from "@/lib/editor-settings";
import { isTimelineLocked, TIMELINE_LOCKED_MESSAGE } from "@/lib/timeline-lock";
import { MovieStageTruthCard } from "@/components/editor/MovieStageTruthCard";
import { Button } from "@/components/ui/button";

/* ─── Types ────────────────────────────────────────────────────────── */

type LockedTimelineClip = {
  sceneIdx: number;
  sceneId: string;
  title: string;
  url: string | null;
  startSec: number;
  endSec: number;
  dur: number;
  trimStart: number;
  trimEnd: number;
  lipSyncOffsetSec: number;
};

export type LockedTimeline = {
  id: string;
  version: 1;
  createdAt: string;
  audioDuration: number | null;
  clipCount: number;
  audioStartsAt: 0;
  clips: LockedTimelineClip[];
};

type ClipValidation = {
  clipNum: number;
  sceneId: string;
  section: string;
  urlExists: boolean;
  urlValid: boolean;
  url: string | null;
  timelineStart: number;
  timelineEnd: number;
  timelineDur: number;
  trimStart: number;
  trimEnd: number;
  sourceDur: number;
  exportDur: number;
  ready: boolean;
  errors: string[];
};

type RepairResult = {
  foundExisting: boolean;
  attachedUrl: boolean;
  placeholderCreated: boolean;
  regenerateStarted: boolean;
  savedToProject: boolean;
  allClipsNowValid: boolean;
  attachedUrlValue: string | null;
  lastError: string | null;
};

/* ─── Helpers ───────────────────────────────────────────────────────── */

function fmt(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function genId(): string {
  return `tl_${Math.random().toString(36).slice(2, 8)}`;
}

function isValidUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try { new URL(url); return url.startsWith("http"); } catch { return false; }
}

const CLIP_COLORS = [
  "#7c3aed", "#2563eb", "#059669", "#d97706", "#dc2626",
  "#0891b2", "#7e22ce", "#1d4ed8", "#047857", "#b45309",
  "#b91c1c", "#0e7490",
];


/* ─── Per-Clip Validation Row ────────────────────────────────────────── */

function ClipValidRow({ v }: { v: ClipValidation }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(!v.ready);
  return (
    <div className={`rounded-lg border mb-1 overflow-hidden ${v.ready ? "border-green-500/15 bg-green-500/[0.03]" : "border-amber-500/30 bg-amber-500/[0.04]"}`}>
      <button aria-expanded={open} type="button" onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left">
        <span className={`text-[10px] w-4 text-center shrink-0 ${v.ready ? "text-green-400" : "text-amber-400"}`}>
          {v.ready ? "✓" : "⚠"}
        </span>
        <span className="flex-1 flex gap-2 items-center min-w-0">
          <span className="text-[9px] font-bold text-white shrink-0">#{v.clipNum}</span>
          <span className="text-[9px] text-white/60 truncate">{v.section}</span>
        </span>
        <span className="text-[8px] font-mono text-white/30 shrink-0">{fmt(v.timelineStart)}–{fmt(v.timelineEnd)}</span>
        <span className={`text-[8px] px-1.5 py-0.5 rounded-full font-bold shrink-0 ${v.ready ? "bg-green-500/15 text-green-400" : "bg-amber-500/15 text-amber-400"}`}>
          {v.ready ? t("studioEditorSection.readyBadge") : t("studioEditorSection.notReadyBadge")}
        </span>
        <span className="text-[8px] text-white/25 shrink-0">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="px-3 pb-2 grid grid-cols-2 gap-x-4 gap-y-1">
          {([
            ["studioEditorSection.detailUrlExists",     v.urlExists ? t("studioEditorSection.valYes") : t("studioEditorSection.valNoUrl"),        v.urlExists],
            ["studioEditorSection.detailUrlValid",      v.urlValid  ? t("studioEditorSection.valYes") : t("studioEditorSection.valInvalid"),   v.urlValid],
            ["studioEditorSection.detailTimelineStart", fmt(v.timelineStart),                  true],
            ["studioEditorSection.detailTimelineEnd",   fmt(v.timelineEnd),                    true],
            ["studioEditorSection.detailTimelineDur",   t("studioEditorSection.seconds", { s: v.timelineDur }),                   true],
            ["studioEditorSection.detailTrimStart",     t("studioEditorSection.seconds", { s: v.trimStart.toFixed(1) }),          true],
            ["studioEditorSection.detailTrimEnd",       t("studioEditorSection.seconds", { s: v.trimEnd.toFixed(1) }),            true],
            ["studioEditorSection.detailSourceDur",     t("studioEditorSection.seconds", { s: v.sourceDur.toFixed(1) }),          true],
            ["studioEditorSection.detailExportDur",     t("studioEditorSection.seconds", { s: v.exportDur.toFixed(1) }),          v.exportDur > 0],
          ] as [string, string, boolean][]).map(([k, val, ok]) => (
            <div key={k} className="flex gap-2 text-[8px] font-mono items-baseline">
              <span className="text-white/25 shrink-0 min-w-[80px]">{t(k)}</span>
              <span className={ok ? "text-white/60" : "text-amber-400 font-bold"}>{val}</span>
            </div>
          ))}
          {v.errors.length > 0 && (
            <div className="col-span-2 mt-1 space-y-0.5">
              {v.errors.map((e, i) => (
                <div key={i} className="text-[8px] text-red-400 font-mono flex gap-1.5">
                  <span>✕</span><span>{e}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── Clip URL Repair Panel ──────────────────────────────────────────── */

function ClipRepairPanel({
  sceneIdx, scene, clipNum, scenes, setScenes, timelineLocked = false,
}: {
  sceneIdx: number;
  scene: SceneData;
  clipNum: number;
  scenes: SceneData[];
  setScenes?: (s: SceneData[]) => void;
  /** While the timeline is locked, attaching a URL is an edit — refused. */
  timelineLocked?: boolean;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<"repair" | "placeholder" | "regenerate" | null>(null);
  const [result, setResult] = useState<RepairResult | null>(null);
  const [regenJobId, setRegenJobId] = useState<string | null>(null);

  const currentUrl = scene.demoClipUrl ?? null;

  // Search all possible URL fields on the scene object
  const searchSceneForUrl = (): string | null => {
    const s = scene as unknown as Record<string, unknown>;
    const candidates = [
      s["videoUrl"], s["url"], s["outputUrl"], s["resultUrl"],
      s["generatedVideoUrl"], s["clipUrl"], s["assetUrl"], s["mediaUrl"],
    ];
    for (const c of candidates) {
      if (typeof c === "string" && isValidUrl(c)) return c;
    }
    return null;
  };

  const applyUrl = (url: string) => {
    if (timelineLocked || !setScenes) return;
    const updated = scenes.map((sc, i) =>
      i === sceneIdx ? { ...sc, demoClipUrl: url } : sc
    );
    setScenes(updated);
  };

  const runAction = async (action: "repair" | "placeholder" | "regenerate") => {
    if (timelineLocked) return;
    setBusy(action);
    setResult(null);
    await new Promise(r => setTimeout(r, 700));

    const res: RepairResult = {
      foundExisting: false, attachedUrl: false, placeholderCreated: false,
      regenerateStarted: false, savedToProject: false, allClipsNowValid: false,
      attachedUrlValue: null, lastError: null,
    };

    try {
      if (action === "repair") {
        const found = searchSceneForUrl();
        if (found) {
          res.foundExisting = true;
          res.attachedUrl = true;
          res.savedToProject = !!setScenes;
          res.attachedUrlValue = found;
          res.allClipsNowValid = true;
          applyUrl(found);
        } else {
          res.lastError = t("studioEditorSection.errNoUrlFound");
        }
      } else if (action === "placeholder") {
        // Stack-100 #3 Lane D (N-01, P0): this branch used to FABRICATE a
        // placeholder video URL on the storage domain and attach it as
        // the scene's real demoClipUrl while reporting
        // "all clips now valid" — no such file is ever created, so preview
        // and export chased a nonexistent video. Placeholder generation
        // does not exist; say so and attach nothing.
        res.lastError = t("studioEditorSection.errPlaceholder");
      } else {
        // Stack-100 #3 Lane D (N-02, P1): this branch used to invent a job
        // id (gen_<random>) and report "regenerate started" without calling
        // any API — nothing was ever generated or attached. Regeneration
        // lives in the Clips tab; this panel must not fake a job.
        res.regenerateStarted = false;
        res.attachedUrlValue = null;
        res.allClipsNowValid = false;
        setRegenJobId(null);
        res.lastError = t("studioEditorSection.errRegenUnavailable");
      }
    } catch (e) {
      res.lastError = plainErrorText(e, t("studioEditorSection.errUnknown"));
    }

    setResult(res);
    setBusy(null);
  };

  const debugRows: [string, string, boolean][] = result ? [
    ["studioEditorSection.rowFoundExisting",   result.foundExisting     ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"), result.foundExisting],
    ["studioEditorSection.rowAttachedUrl",         result.attachedUrl       ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"), result.attachedUrl],
    ["studioEditorSection.rowPlaceholderCreated",  result.placeholderCreated ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"), result.placeholderCreated],
    ["studioEditorSection.rowRegenerateStarted",   result.regenerateStarted ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"), result.regenerateStarted],
    ["studioEditorSection.rowSavedToProject",     result.savedToProject    ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"), result.savedToProject],
    ["studioEditorSection.rowAllClipsNowValid",  result.allClipsNowValid  ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"), result.allClipsNowValid],
    ["studioEditorSection.rowLastError",           result.lastError ?? t("studioEditorSection.valNone"),              !result.lastError],
  ] : [];

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.04] p-3 space-y-3">
      {/* Header */}
      <div className="flex items-center gap-2">
        <Wrench className="h-3.5 w-3.5 text-amber-400 shrink-0" />
        <p className="text-xs font-black text-white">{t("studioEditorSection.repairTitle")}</p>
        <span className="text-[9px] px-1.5 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/15 text-amber-300">
          {t("studioEditorSection.clipBadge", { n: clipNum, section: scene.section || t("studioEditorSection.sceneFallback", { n: clipNum }) })}
        </span>
      </div>
      <p className="text-[9px] text-white/35">
        {t("studioEditorSection.repairIntro")}
      </p>
      {timelineLocked && (
        <p className="text-[9px] text-amber-300/80">{TIMELINE_LOCKED_MESSAGE}</p>
      )}

      {/* Info grid */}
      <div className="grid grid-cols-2 gap-1.5">
        {([
          ["studioEditorSection.currentUrlLabel",    currentUrl ?? t("studioEditorSection.currentUrlNotSet")],
          ["studioEditorSection.sectionLabel",        scene.section ?? "—"],
          ["studioEditorSection.timestampLabel",      scene.timestamp ?? "—"],
          ["studioEditorSection.sceneIdLabel",       scene.id.slice(0, 16) + "…"],
        ] as [string, string][]).map(([k, v]) => (
          <div key={k} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
            <p className="text-[7px] text-white/30 uppercase tracking-wider mb-1">{t(k)}</p>
            <p className={`text-[8px] font-mono break-all leading-tight ${v.startsWith("⚠") ? "text-red-400" : "text-white/55"}`}>{v}</p>
          </div>
        ))}
      </div>

      {/* Action buttons */}
      <div className="space-y-1.5">
        <button type="button" onClick={() => runAction("repair")}
          disabled={timelineLocked || !!busy || !!currentUrl}
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg border border-blue-500/35 bg-blue-500/[0.07] text-blue-400 text-left disabled:opacity-40 disabled:cursor-not-allowed hover:bg-blue-500/[0.12] transition-colors">
          {busy === "repair"
            ? <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
            : <Wrench className="h-3.5 w-3.5 shrink-0" />}
          <div>
            <p className="text-[11px] font-bold">{t("studioEditorSection.repairBtnTitle", { n: clipNum })}</p>
            <p className="text-[8px] text-white/35">{t("studioEditorSection.repairBtnSub")}</p>
          </div>
        </button>

        <button type="button"
          disabled
          title={t("studioEditorSection.placeholderBtnTooltip")}
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] text-amber-400 text-left disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
          <ImageOff className="h-3.5 w-3.5 shrink-0" />
          <div>
            <p className="text-[11px] font-bold">{t("studioEditorSection.placeholderBtnTitle", { n: clipNum })}</p>
            <p className="text-[8px] text-white/35">
              {t("studioEditorSection.placeholderBtnSub")}
            </p>
          </div>
        </button>

        <button type="button"
          disabled
          title={t("studioEditorSection.regenBtnTooltip")}
          className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg border border-violet-500/30 bg-violet-500/[0.06] text-violet-400 text-left disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />
          <div>
            <p className="text-[11px] font-bold">{t("studioEditorSection.regenBtnTitle", { n: clipNum, section: scene.section ?? "Scene" })}</p>
            <p className="text-[8px] text-white/35">
              {t("studioEditorSection.regenBtnSub")}
            </p>
          </div>
        </button>
      </div>

      {/* Result */}
      {result && (
        <div className={`rounded-lg border px-3 py-2.5 space-y-2 ${
          result.allClipsNowValid ? "border-green-500/25 bg-green-500/[0.05]"
          : result.regenerateStarted ? "border-blue-500/25 bg-blue-500/[0.05]"
          : "border-red-500/25 bg-red-500/[0.05]"
        }`}>
          <p className={`text-[9px] font-bold ${result.allClipsNowValid ? "text-green-400" : result.regenerateStarted ? "text-blue-400" : "text-red-400"}`}>
            {result.allClipsNowValid ? t("studioEditorSection.resultOk")
              : result.regenerateStarted ? t("studioEditorSection.resultQueued", { job: regenJobId })
              : t("studioEditorSection.resultFailed")}
          </p>
          {result.attachedUrlValue && (
            <p className="text-[7px] font-mono text-white/35 break-all">{result.attachedUrlValue}</p>
          )}
          <p className="text-[8px] font-bold text-white/30 uppercase tracking-wider">
            {t("studioEditorSection.resultHeading", { n: clipNum })}
          </p>
          <div className="space-y-0.5">
            {debugRows.map(([k, v, ok]) => (
              <div key={k} className="flex gap-2 text-[8px] font-mono">
                <span className={ok ? "text-green-400/60" : "text-white/25"}>{ok ? "✓" : "○"}</span>
                <span className="text-white/30 shrink-0 min-w-[140px]">{t(k)}</span>
                <span className={ok ? "text-white/55" : "text-amber-400 break-all"}>{v}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Props ─────────────────────────────────────────────────────────── */

interface StudioEditorSectionProps {
  scenes: SceneData[];
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  setScenes?: (s: SceneData[]) => void;
  currentTime: number;
  audioDuration: number | null;
  isPlaying: boolean;
  onSeek: (sec: number) => void;
  onTogglePlay: () => void;
  onRestart: () => void;
  onGoToExport: () => void;
  onGoToMusic: () => void;
  /** Resolved audio URL (from previewAudioUrl in parent) — drives waveform visibility */
  audioUrl?: string | null;
  /** Selected clip index — lifted to the parent so the persistent TimelineDock and this
   *  section's inspector panel stay in sync. */
  selectedIdx: number | null;
  setSelectedIdx: (i: number | null) => void;
}

/* ─── Component ─────────────────────────────────────────────────────── */

export function StudioEditorSection({
  scenes,
  settings,
  setSettings,
  setScenes,
  currentTime,
  audioDuration,
  isPlaying,
  onSeek,
  onTogglePlay,
  onRestart,
  onGoToExport,
  onGoToMusic,
  audioUrl = null,
  selectedIdx,
  setSelectedIdx,
}: StudioEditorSectionProps) {
  const [lockedTimeline, setLockedTimeline] = useState<LockedTimeline | null>(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationResults, setValidationResults] = useState<ClipValidation[] | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const { t } = useTranslation();
  const [debugOpen, setDebugOpen] = useState(false);

  /* ── Compute clip positions from timestamps ──
     Uses the SHARED computeSceneTimings (also used by the master player and
     Lip Sync) so this editor's scene positions always match what actually
     plays in the main timeline. */
  const sceneTimings = computeSceneTimings(scenes, audioDuration);
  const durs = sceneTimings.map(t => t.durationSec);
  const offsets = sceneTimings.map(t => t.startSec);

  const totalDur = audioDuration ?? durs.reduce((a, b) => a + b, 0);

  const clipEdits = settings.clips ?? {};

  /* ── Derived readiness ── */
  const clipsWithUrl = scenes.filter(s => {
    const ce = clipEdits[s.id];
    const useLipSync = !!(ce?.useLipSync && ce.lipSyncStatus === "done" && ce.lipSyncUrl);
    return useLipSync ? true : !!s.demoClipUrl;
  }).length;
  const allClipsHaveUrls = clipsWithUrl === scenes.length && scenes.length > 0;
  const missingClips = scenes
    .map((s, i) => {
      const ce = clipEdits[s.id];
      const useLipSync = !!(ce?.useLipSync && ce.lipSyncStatus === "done" && ce.lipSyncUrl);
      return useLipSync || s.demoClipUrl ? null : `#${i + 1} ${s.section || t("studioEditorSection.sceneFallback", { n: i + 1 })}`;
    })
    .filter(Boolean) as string[];

  /* ── Unlock Timeline — clears the real lock (and the local snapshot) ── */
  function unlockTimeline() {
    setSettings({ ...settings, timelineLocked: false });
    setLockedTimeline(null);
    setJsonOpen(false);
  }

  /* ── Lock Timeline — async with per-clip validation ── */
  async function validateAndLock() {
    setValidating(true);
    setValidationError(null);
    setValidationResults(null);
    setLockedTimeline(null);
    setShowValidation(true);

    await new Promise(r => setTimeout(r, 400));

    const results: ClipValidation[] = scenes.map((scene, i) => {
      const ce = clipEdits[scene.id];
      const trimStart = ce?.trimStart ?? 0;
      const trimEnd = ce?.trimEnd ?? 0;
      const useLipSync = !!(ce?.useLipSync && ce.lipSyncStatus === "done" && ce.lipSyncUrl);
      const url = useLipSync ? (ce!.lipSyncUrl ?? null) : (scene.demoClipUrl ?? null);
      const urlExists = !!url;
      const urlValid = isValidUrl(url);
      const clipDur = durs[i] ?? 5;
      const exportDur = Math.max(0, clipDur - trimStart - trimEnd);
      const clipNum = i + 1;
      const label = scene.section || t("studioEditorSection.sceneFallback", { n: clipNum });
      const errors: string[] = [];
      if (!urlExists) errors.push(t("studioEditorSection.errMissingUrl", { n: clipNum, label }));
      else if (!urlValid) errors.push(t("studioEditorSection.errInvalidUrl", { n: clipNum, label }));
      if (exportDur <= 0) errors.push(t("studioEditorSection.errTrimRemoves", { n: clipNum, label }));
      return {
        clipNum, sceneId: scene.id, section: label, urlExists, urlValid, url,
        timelineStart: offsets[i] ?? 0,
        timelineEnd: (offsets[i] ?? 0) + clipDur,
        timelineDur: clipDur, trimStart, trimEnd,
        sourceDur: clipDur, exportDur,
        ready: urlExists && urlValid && exportDur > 0, errors,
      };
    });

    setValidationResults(results);

    const failed = results.filter(r => !r.ready);
    if (failed.length > 0) {
      setValidationError(failed.flatMap(r => r.errors).join(" | "));
      setValidating(false);
      return;
    }

    // All valid — build locked timeline
    const clips: LockedTimelineClip[] = scenes.map((s, i) => {
      const ce = clipEdits[s.id];
      const trimStart = ce?.trimStart ?? 0;
      const trimEnd = ce?.trimEnd ?? 0;
      const useLipSync = !!(ce?.useLipSync && ce.lipSyncStatus === "done" && ce.lipSyncUrl);
      const url = useLipSync ? (ce!.lipSyncUrl ?? null) : (s.demoClipUrl ?? null);
      const clipDur = durs[i] ?? 5;
      return {
        sceneIdx: i, sceneId: s.id,
        title: s.section || t("studioEditorSection.sceneFallback", { n: i + 1 }),
        url, startSec: offsets[i] ?? 0,
        endSec: (offsets[i] ?? 0) + clipDur,
        dur: clipDur, trimStart, trimEnd,
        lipSyncOffsetSec: useLipSync ? (ce?.lipSyncOffsetSeconds ?? 0) : 0,
      };
    });
    setLockedTimeline({
      id: genId(), version: 1, createdAt: new Date().toISOString(),
      audioDuration: audioDuration ?? null,
      clipCount: clips.length, audioStartsAt: 0, clips,
    });
    /* Engage the REAL lock: from here the whole editor refuses clip edits
       (page setter wrappers + TimelineDock gates) until Unlock is clicked. */
    setSettings({ ...settings, timelineLocked: true });
    setValidating(false);
    setJsonOpen(true);
  }

  /* ── Copy JSON ── */
  function copyJson() {
    if (!lockedTimeline) return;
    void navigator.clipboard.writeText(JSON.stringify(lockedTimeline, null, 2)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    });
  }

  /* ── Stable status ── */
  /* The lock state is the settings flag — the local snapshot only carries
     the export-blueprint JSON for display. A project saved while locked
     reopens locked (with no local snapshot panel). */
  const isLocked = isTimelineLocked(settings);
  const stableChecks = [
    { label: t("studioEditorSection.checkAudioLabel"), ok: !!audioUrl,        detail: audioUrl ? t("studioEditorSection.checkAudioOk") : t("studioEditorSection.checkAudioNo") },
    { label: t("studioEditorSection.checkClipsLabel"),   ok: allClipsHaveUrls,  detail: allClipsHaveUrls ? t("studioEditorSection.checkClipsOk", { a: scenes.length, b: scenes.length }) : t("studioEditorSection.checkClipsMissing", { a: clipsWithUrl, b: scenes.length, list: missingClips.join(", ") }) },
    { label: t("studioEditorSection.checkLockedLabel"),       ok: isLocked,          detail: isLocked ? (lockedTimeline ? t("studioEditorSection.checkLockedId", { id: lockedTimeline.id }) : t("studioEditorSection.checkLockedNoSnapshot")) : t("studioEditorSection.checkLockedPrompt") },
  ];
  const isStable = stableChecks.every(c => c.ok);
  const exportReady = isStable && isLocked;

  /* ── Selected clip ── */
  const selScene = selectedIdx !== null ? scenes[selectedIdx] : null;
  const selCe = selScene ? clipEdits[selScene.id] : null;
  const selClipMissingUrl = selScene
    ? !((selCe?.useLipSync && selCe.lipSyncStatus === "done" && selCe.lipSyncUrl) || selScene.demoClipUrl)
    : false;

  /* ── Render ── */
  return (
    <div className="space-y-4">

      {/* ── Header ── */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
            <span className="text-primary text-base">✦</span>
            {t("studioEditorSection.headerTitle")}
          </h2>
          <p className="text-[10px] text-white/30 mt-0.5">
            {t("studioEditorSection.headerMeta", { count: scenes.length, total: audioDuration ? fmt(audioDuration) : "--:--" })}
            {isLocked && <span className="ml-2 text-primary/60">{lockedTimeline ? t("studioEditorSection.lockedSuffixId", { id: lockedTimeline.id }) : t("studioEditorSection.lockedSuffix")}</span>}
          </p>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <Button variant="outline" size="sm"
            onClick={() => { if (isLocked) unlockTimeline(); else void validateAndLock(); }}
            aria-pressed={isLocked}
            disabled={validating || (!isLocked && scenes.length === 0)}
            title={isLocked ? t("studioEditorSection.unlockTitle") : t("studioEditorSection.lockTitle")}
            className={`gap-1.5 text-xs h-7 ${isLocked ? "border-green-500/30 text-green-400 hover:bg-green-500/[0.08]" : "border-primary/30 text-primary hover:bg-primary/10"}`}>
            {validating
              ? <><RefreshCw className="h-3 w-3 animate-spin" /> {t("studioEditorSection.validating")}</>
              : isLocked
                ? <><LockOpen className="h-3 w-3" /> {t("studioEditorSection.unlockTimeline")}</>
                : <><Lock className="h-3 w-3" /> {t("studioEditorSection.lockTimeline")}</>}
          </Button>
          <Button variant="outline" size="sm"
            onClick={onGoToExport}
            disabled={!exportReady}
            className="gap-1.5 border-green-500/30 text-green-400 hover:bg-green-500/[0.08] text-xs h-7 disabled:opacity-40"
            title={!exportReady ? t("studioEditorSection.exportBtnTitleLocked") : t("studioEditorSection.exportBtnTitleGo")}>
            <Download className="h-3 w-3" /> {t("studioEditorSection.exportBtn")}
          </Button>
        </div>
      </div>

      {/* ── Movie stages: each stage's real state, derived from the
          project's own scenes + saved settings (audit §3.7) ── */}
      <MovieStageTruthCard scenes={scenes} settings={settings} audioDuration={audioDuration} />

      {/* ── Validation error banner ── */}
      {validationError && (
        <div className="flex items-start gap-2 rounded-xl border border-red-500/25 bg-red-500/[0.05] px-3 py-2.5">
          <AlertTriangle className="h-3.5 w-3.5 text-red-400 shrink-0 mt-0.5" />
          <p className="text-[9px] text-red-400 font-mono leading-relaxed">{validationError}</p>
        </div>
      )}

      {/* ── No-audio notice ── */}
      {!audioUrl && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.05] px-3 py-2.5">
          <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-[10px] font-bold text-amber-300">{t("studioEditorSection.noAudioTitle")}</p>
            <p className="text-[9px] text-white/40 mt-0.5">
              {t("studioEditorSection.noAudioBodyStart")}{" "}
              <button type="button" onClick={onGoToMusic} className="text-amber-300 underline hover:text-amber-200">
                {t("studioEditorSection.musicStudioLink")}
              </button>{" "}
              {t("studioEditorSection.noAudioBodyEnd")}
            </p>
          </div>
        </div>
      )}

      <p className="text-[9px] text-white/25 -mt-1">
        {t("studioEditorSection.dockNote")}
      </p>

      {/* ── Selected clip: repair panel or inspector ── */}
      {selectedIdx !== null && selScene && (
        selClipMissingUrl ? (
          <ClipRepairPanel
            sceneIdx={selectedIdx}
            scene={selScene}
            clipNum={selectedIdx + 1}
            scenes={scenes}
            setScenes={setScenes}
            timelineLocked={isLocked}
          />
        ) : (() => {
          const ce = selCe;
          const trimStart = ce?.trimStart ?? 0;
          const trimEnd = ce?.trimEnd ?? 0;
          const clipDur = durs[selectedIdx] ?? 5;
          const clipStart = offsets[selectedIdx] ?? 0;
          const color = CLIP_COLORS[selectedIdx % CLIP_COLORS.length]!;
          const useLipSync = !!(ce?.useLipSync && ce.lipSyncStatus === "done");
          const effectiveDur = Math.max(0, clipDur - trimStart - trimEnd);
          function updateTrim(key: "trimStart" | "trimEnd", val: number) {
            if (isLocked) return;
            setSettings({ ...settings, clips: { ...clipEdits, [selScene!.id]: { ...(ce ?? defaultClipEdit()), [key]: val } } });
          }
          return (
            <div className="rounded-xl border px-3 py-3 space-y-3"
              style={{ borderColor: `${color}44`, background: `${color}08` }}>
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs font-bold text-white">{selScene.section || t("studioEditorSection.sceneFallback", { n: selectedIdx + 1 })}</p>
                  <p className="text-[9px] text-white/40 font-mono mt-0.5">
                    {t("studioEditorSection.clipMeta", { start: fmt(clipStart), end: fmt(clipStart + clipDur), n: selectedIdx + 1, total: scenes.length })}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {useLipSync && <span className="text-[8px] px-1.5 py-0.5 rounded-full border border-violet-500/30 bg-violet-500/10 text-violet-300">{t("studioEditorSection.lipSyncBadge")}</span>}
                  {!selScene.demoClipUrl && <span className="text-[8px] px-1.5 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-300">{t("studioEditorSection.noClipBadge")}</span>}
                  <button type="button" aria-label={t("studioEditorSection.clearSelectionAria")} onClick={() => setSelectedIdx(null)} className="text-[9px] text-white/25 hover:text-white/60 ml-1">✕</button>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center text-[9px]">
                {([[ "studioEditorSection.statSource", `${clipDur.toFixed(1)}s`, false], ["studioEditorSection.statTrimmed", `${effectiveDur.toFixed(1)}s`, true], ["studioEditorSection.statInTimeline", fmt(clipStart), false]] as [string, string, boolean][]).map(([k, v, accent]) => (
                  <div key={k} className="rounded-lg border border-white/[0.06] bg-white/[0.02] py-1.5">
                    <p className="text-white/30">{t(k as string)}</p>
                    <p className={`font-mono font-bold mt-0.5 ${accent ? "text-primary" : "text-white/60"}`}>{v}</p>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {(["trimStart", "trimEnd"] as const).map((key) => {
                  const val = key === "trimStart" ? trimStart : trimEnd;
                  const label = key === "trimStart" ? t("studioEditorSection.trimStartLabel") : t("studioEditorSection.trimEndLabel");
                  const hint = key === "trimStart" ? t("studioEditorSection.trimSkipFirst", { s: val.toFixed(1) }) : t("studioEditorSection.trimSkipLast", { s: val.toFixed(1) });
                  return (
                    <div key={key}>
                      <label className="text-[9px] text-white/40 uppercase tracking-wider font-bold block mb-1">
                        {t("studioEditorSection.trimLabelLine", { label, val: val.toFixed(1) })}
                      </label>
                      <input aria-label={label} type="range" min={0} max={clipDur * 0.45} step={0.1} value={val}
                        disabled={isLocked}
                        onChange={(e) => updateTrim(key, Number(e.target.value))}
                        className="w-full accent-primary disabled:opacity-40" />
                      <p className="text-[8px] text-white/20 mt-0.5">{hint}</p>
                    </div>
                  );
                })}
              </div>
              {useLipSync && ce && (
                <p className="text-[9px] text-violet-300/60">{t("studioEditorSection.lipSyncOffset", { s: (ce.lipSyncOffsetSeconds ?? 0).toFixed(2) })}</p>
              )}
              <button type="button" onClick={() => onSeek(clipStart)}
                className="text-[9px] text-primary/60 hover:text-primary/90 underline underline-offset-2 transition-colors">
                {t("studioEditorSection.jumpTo", { time: fmt(clipStart) })}
              </button>
            </div>
          );
        })()
      )}

      {/* ── Readiness status ── */}
      <div className={`rounded-xl border px-3 py-2.5 ${isStable ? "border-green-500/20 bg-green-500/[0.03]" : "border-white/[0.06] bg-white/[0.02]"}`}>
        <div className="flex items-center justify-between mb-2">
          <p className="text-[9px] font-black text-white/35 uppercase tracking-widest">{t("studioEditorSection.stableTitle")}</p>
          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border ${isStable ? "bg-green-500/15 text-green-400 border-green-500/20" : "bg-amber-500/15 text-amber-400 border-amber-500/20"}`}>
            {isStable ? t("studioEditorSection.stableBadgeOk") : t("studioEditorSection.stableBadgeNo")}
          </span>
        </div>
        <div className="space-y-1.5">
          {stableChecks.map((c) => (
            <div key={c.label} className="flex items-start gap-2 text-[9px]">
              <span className={`shrink-0 mt-0.5 ${c.ok ? "text-green-400" : "text-white/25"}`}>{c.ok ? "✓" : "○"}</span>
              <span className={`flex-1 ${c.ok ? "text-white/50" : "text-white/30"}`}>{c.label}</span>
              <span className={`font-mono text-right max-w-[200px] ${c.ok ? "text-white/20" : "text-amber-400"}`}>{c.detail}</span>
            </div>
          ))}
        </div>
        {isStable && !isLocked && (
          <p className="text-[9px] text-primary/50 mt-2">
            {t("studioEditorSection.stableReadyStart")} <strong className="text-primary/70">{t("studioEditorSection.lockTimeline")}</strong> {t("studioEditorSection.stableReadyEnd")}
          </p>
        )}
      </div>

      {/* ── Per-clip validation results (after Lock attempt) ── */}
      {showValidation && validationResults && (
        <div className={`rounded-xl border overflow-hidden ${validationError ? "border-red-500/25 bg-red-500/[0.03]" : "border-green-500/20 bg-green-500/[0.02]"}`}>
          <button aria-expanded={showValidation} type="button" onClick={() => setShowValidation(o => !o)}
            className={`w-full flex items-center justify-between px-3 py-2.5 text-[10px] font-black uppercase tracking-widest ${validationError ? "text-red-400" : "text-green-400"}`}>
            <span className="flex items-center gap-1.5">
              {validationError ? <AlertTriangle className="h-3 w-3" /> : <Check className="h-3 w-3" />}
              {t("studioEditorSection.validationHeading", { ready: validationResults.filter(r => r.ready).length, total: validationResults.length })}
              {validationError && <span className="text-red-400">{t("studioEditorSection.validationFailed", { n: validationResults.filter(r => !r.ready).length })}</span>}
            </span>
            <ChevronDown className="h-3 w-3" />
          </button>
          <div className={`border-t px-3 pb-3 pt-2 ${validationError ? "border-red-500/10" : "border-green-500/10"}`}>
            {validationResults.map(v => <ClipValidRow key={v.sceneId} v={v} />)}
          </div>
        </div>
      )}

      {/* ── Locked Timeline JSON ── */}
      {lockedTimeline && (
        <div className="rounded-xl border border-primary/20 bg-primary/[0.03] overflow-hidden">
          <button aria-expanded={jsonOpen} type="button" onClick={() => setJsonOpen(o => !o)}
            className="w-full flex items-center justify-between px-3 py-2.5 text-[10px] font-black text-primary/70 uppercase tracking-widest hover:text-primary/90 transition-colors">
            <span className="flex items-center gap-1.5">
              <Lock className="h-3 w-3" />
              {t("studioEditorSection.lockedJsonHeading", { id: lockedTimeline.id, count: lockedTimeline.clipCount, dur: audioDuration ? fmt(audioDuration) : "--:--" })}
            </span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={(e) => { e.stopPropagation(); copyJson(); }}
                className="flex items-center gap-1 text-[9px] text-white/35 hover:text-white/70 border border-white/[0.08] rounded px-1.5 py-0.5 font-normal normal-case tracking-normal">
                {copied ? <><Check className="h-2.5 w-2.5 text-green-400" /> {t("common.copied")}</> : <><Copy className="h-2.5 w-2.5" /> {t("studioEditorSection.copyJsonBtn")}</>}
              </button>
              <button type="button" onClick={(e) => { e.stopPropagation(); onGoToExport(); }}
                className="flex items-center gap-1 text-[9px] text-green-400/70 hover:text-green-400 border border-green-500/20 rounded px-1.5 py-0.5 font-normal normal-case tracking-normal">
                <Download className="h-2.5 w-2.5" /> {t("studioEditorSection.exportBtn")}
              </button>
              {jsonOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </div>
          </button>
          {jsonOpen && (
            <div className="border-t border-primary/10 px-3 pb-3">
              <div className="grid grid-cols-3 gap-2 py-2 mb-2">
                {[
                  ["studioEditorSection.versionLabel", "1"],
                  ["studioEditorSection.audioStartLabel", t("studioEditorSection.audioStartValue")],
                  ["studioEditorSection.totalDurationLabel", audioDuration ? t("studioEditorSection.totalDurationValue", { fmt: fmt(audioDuration), s: audioDuration.toFixed(1) }) : t("studioEditorSection.unknownLabel")],
                  ["studioEditorSection.clipCountLabel", String(lockedTimeline.clipCount)],
                  ["studioEditorSection.lockedAtLabel", new Date(lockedTimeline.createdAt).toLocaleTimeString()],
                  ["studioEditorSection.exportReadyLabel", isStable ? t("studioEditorSection.exportReadyYes") : t("studioEditorSection.exportReadyNo")],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-lg border border-white/[0.05] bg-white/[0.02] px-2 py-1.5">
                    <p className="text-[8px] text-white/25 uppercase tracking-wider">{t(k)}</p>
                    <p className="text-[9px] font-mono text-white/60 mt-0.5">{v}</p>
                  </div>
                ))}
              </div>
              <div className="space-y-0.5 mb-2 max-h-40 overflow-y-auto">
                <p className="text-[8px] text-white/25 uppercase tracking-wider mb-1">{t("studioEditorSection.clipListLabel")}</p>
                {lockedTimeline.clips.map((c) => (
                  <div key={c.sceneIdx}
                    className="grid grid-cols-[1.5rem_1fr_4rem_4rem_4rem] gap-1 px-1.5 py-1 rounded text-[8px] font-mono border border-white/5 bg-white/[0.02]">
                    <span className="text-white/25">{c.sceneIdx + 1}</span>
                    <span className="text-white/50 truncate">{c.title}</span>
                    <span className="text-white/35 text-right">{fmt(c.startSec)}</span>
                    <span className="text-white/35 text-right">{c.dur.toFixed(1)}s</span>
                    <span className="text-right">
                      {c.url ? <span className="text-green-400/60">{t("studioEditorSection.urlYes")}</span> : <span className="text-amber-400">{t("studioEditorSection.urlNo")}</span>}
                    </span>
                  </div>
                ))}
              </div>
              <details>
                <summary className="text-[8px] text-white/25 cursor-pointer hover:text-white/50 py-1">{t("studioEditorSection.showRawJson")}</summary>
                <pre className="text-[7px] text-white/30 font-mono overflow-x-auto max-h-40 mt-1 leading-relaxed bg-black/30 rounded p-2">
                  {JSON.stringify(lockedTimeline, null, 2)}
                </pre>
              </details>
            </div>
          )}
        </div>
      )}

      {/* ── Debug panel ── */}
      <div className="rounded-xl border border-white/[0.05] bg-white/[0.02] overflow-hidden">
        <button aria-expanded={debugOpen} type="button" onClick={() => setDebugOpen(o => !o)}
          className="w-full flex items-center justify-between px-3 py-2 text-[8px] font-black text-white/25 uppercase tracking-widest hover:text-white/40 transition-colors">
          <span>{t("studioEditorSection.debugTitle")}</span>
          {debugOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        {debugOpen && (
          <div className="border-t border-white/5 px-3 py-2.5 grid grid-cols-2 gap-x-6 gap-y-1">
            {([
              ["studioEditorSection.dbgAudioLoaded",         !!audioUrl ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"),                      !!audioUrl],
              ["studioEditorSection.dbgClipCount",           String(scenes.length),                           true],
              ["studioEditorSection.dbgValidUrls",      t("studioEditorSection.validUrlsValue", { a: clipsWithUrl, b: scenes.length }),            allClipsHaveUrls],
              ["studioEditorSection.dbgMissingUrls",    missingClips.length > 0 ? missingClips.join(", ") : t("studioEditorSection.valNone"), missingClips.length === 0],
              ["studioEditorSection.dbgTimelineLocked",      isLocked ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"),                         isLocked],
              ["studioEditorSection.dbgLockedId",   lockedTimeline ? lockedTimeline.id : "—",        isLocked],
              ["studioEditorSection.dbgExportReady",         exportReady ? t("studioEditorSection.valYes") : t("studioEditorSection.valNo"),                      exportReady],
              ["studioEditorSection.dbgLastError",           validationError ?? t("studioEditorSection.valNone"),                        !validationError],
            ] as [string, string, boolean][]).map(([k, v, ok]) => (
              <div key={k} className="flex gap-2 text-[8px] font-mono">
                <span className={ok ? "text-green-400/60" : "text-amber-400"}>{ok ? "✓" : "○"}</span>
                <span className="text-white/25 shrink-0 min-w-[130px]">{t(k)}</span>
                <span className={`${ok ? "text-white/50" : "text-amber-400"} break-all`}>{v}</span>
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  );
}
