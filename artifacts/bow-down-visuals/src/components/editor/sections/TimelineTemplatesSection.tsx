import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Layers, Loader2, Scissors, Type, User, AlertTriangle, CheckCircle2, RotateCcw } from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import type { EditorSettings, VideoFormat } from "@/lib/editor-settings";
import { defaultClipEdit } from "@/lib/editor-settings";
import { EditorCard } from "@/components/editor/controls";
import { PlanNote } from "@/components/editor/sections/shared";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";
import { OutOfCredits } from "@/components/OutOfCredits";
import { getCreditCost } from "@/lib/credit-costs";

/* ── Timeline Edit Recipes ───────────────────────────────────────────────
 * One-tap edit recipes that return a PREVIEWABLE list of edit operations —
 * never applied blindly. Distinct from the project-level TemplatePicker
 * ("what are you making?" → tab order + caption presets) in
 * lib/video-templates.ts: these recipes DO things to the timeline model.
 *
 *   Jump-Cut Vlog  — cut dead-air pauses (real ffmpeg silencedetect on the
 *                     project audio), hard cuts everywhere, minimal captions.
 *   Lyric Video     — caption-forward layout (karaoke word-by-word, centered).
 *   Talking Head    — 9:16 vertical, centered framing via per-clip Pro Tools
 *                     crop, lower-third overlay, clean captions.
 *
 * DOCK: video-editor.tsx — "timeline" tab area, below BeatSyncSection.
 * BEAT HANDOFF: pass beatGrid (kept markers from BeatSyncSection) and the
 *   jump-cut recipe snaps cut boundaries to the nearest beat.
 *
 * Op execution maps to EditorSettings: clips[].transition, captions,
 * effects[], overlays[], export.format, clips[].proTools.crop. "cut" ops
 * and "setAudio" ops are stored in the localStorage cut plan (same key as
 * BeatSyncSection) — export wiring pending, never faked into the render.
 */

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CREDIT_COST = getCreditCost("/api/wave9b/templates/apply")?.cost ?? 100;
const BEATCUT_PLAN_KEY = (projectKey: string) => `wave9b-beatcuts-${projectKey}`;

type RecipeId = "jumpcut-vlog" | "lyric-video" | "talking-head";

interface EditOp {
  op: string;
  target?: string;
  params: Record<string, unknown>;
  label: string;
  reversible: boolean;
}

const RECIPES: Array<{
  id: RecipeId;
  nameKey: string;
  descKey: string;
  icon: React.ReactNode;
  needsAudio: boolean;
}> = [
  {
    id: "jumpcut-vlog",
    nameKey: "wave9.templates.jumpcutName",
    descKey: "wave9.templates.jumpcutDesc",
    icon: <Scissors className="h-4 w-4" />,
    needsAudio: true,
  },
  {
    id: "lyric-video",
    nameKey: "wave9.templates.lyricName",
    descKey: "wave9.templates.lyricDesc",
    icon: <Type className="h-4 w-4" />,
    needsAudio: false,
  },
  {
    id: "talking-head",
    nameKey: "wave9.templates.talkingHeadName",
    descKey: "wave9.templates.talkingHeadDesc",
    icon: <User className="h-4 w-4" />,
    needsAudio: false,
  },
];

function strParam(params: Record<string, unknown>, key: string): string | undefined {
  const v = params[key];
  return typeof v === "string" ? v : undefined;
}
function numParam(params: Record<string, unknown>, key: string): number | undefined {
  const v = params[key];
  return typeof v === "number" && isFinite(v) ? v : undefined;
}

interface TimelineTemplatesSectionProps {
  scenes: SceneData[];
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  audioUrl?: string | null;
  durationSec?: number | null;
  /** Kept beat-marker times from BeatSyncSection — jump-cuts snap to these. */
  beatGrid?: number[];
  projectKey?: string;
}

export function TimelineTemplatesSection({
  scenes,
  settings,
  setSettings,
  audioUrl = null,
  durationSec = null,
  beatGrid = [],
  projectKey = "default",
}: TimelineTemplatesSectionProps) {
  const { t } = useTranslation();
  const ns = "wave9.templates";
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();

  const [recipeId, setRecipeId] = useState<RecipeId | null>(null);
  const [ops, setOps] = useState<EditOp[]>([]);
  const [phase, setPhase] = useState<"idle" | "compiling" | "preview" | "applied">("idle");
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [appliedCount, setAppliedCount] = useState(0);

  async function compileRecipe(id: RecipeId) {
    if (phase === "compiling") return;
    setError(null);
    setOutOfCredits(false);
    const needsAudio = RECIPES.find((r) => r.id === id)?.needsAudio;
    if (needsAudio && !audioUrl) {
      setError(t(`${ns}.errorNoAudio`));
      return;
    }
    setPhase("compiling");
    try {
      const res = await confirmedFetch("/api/wave9b/templates/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipeId: id,
          mediaUrl: audioUrl ?? undefined,
          durationSec: durationSec ?? 0,
          beatGrid: id === "jumpcut-vlog" ? beatGrid.slice(0, 600) : [],
        }),
      });
      if (!res) {
        setPhase("idle"); // user cancelled the credit confirmation
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setOutOfCredits(true);
        setPhase("idle");
        return;
      }
      if (!res.ok || !Array.isArray(data.ops)) {
        throw new Error(apiErrorMessage(data, t(`${ns}.errorGeneric`)));
      }
      setRecipeId(id);
      setOps(data.ops as EditOp[]);
      setPhase("preview");
    } catch (err) {
      setPhase("idle");
      setError(plainErrorText(err, t(`${ns}.errorGeneric`)));
    }
  }

  /** Execute the previewed ops against the timeline model. Returns how many
   *  ops were actually applied (cut/audio ops go to the localStorage cut plan). */
  function executeOps(opsToRun: EditOp[]): { applied: number; cutTimes: number[] } {
    let next = { ...settings };
    let clips = { ...next.clips };
    let applied = 0;
    const cutTimes: number[] = [];

    for (const op of opsToRun) {
      switch (op.op) {
        case "setTransition": {
          const transition = strParam(op.params, "transition");
          if (!transition) break;
          for (const scene of scenes) {
            const existing = clips[scene.id] ?? defaultClipEdit();
            clips[scene.id] = { ...existing, transition };
          }
          applied++;
          break;
        }
        case "setCaptions": {
          const preset = strParam(op.params, "preset");
          const position = strParam(op.params, "position");
          next = {
            ...next,
            captions: {
              ...next.captions,
              ...(preset ? { stylePreset: preset as typeof next.captions.stylePreset, enabled: true } : {}),
              ...(position ? { position } : {}),
            },
          };
          applied++;
          break;
        }
        case "addEffect": {
          const effect = strParam(op.params, "effect");
          if (effect && !next.effects.includes(effect)) next = { ...next, effects: [...next.effects, effect] };
          applied++;
          break;
        }
        case "addOverlay": {
          const overlay = strParam(op.params, "overlay");
          if (overlay && !next.overlays.includes(overlay)) next = { ...next, overlays: [...next.overlays, overlay] };
          applied++;
          break;
        }
        case "setFormat": {
          const format = strParam(op.params, "format");
          if (format && ["9:16", "16:9", "1:1", "4:5"].includes(format)) {
            next = { ...next, export: { ...next.export, format: format as VideoFormat } };
          }
          applied++;
          break;
        }
        case "setFraming": {
          // Centered framing: enable per-clip Pro Tools crop. For a 9:16
          // target on 16:9 source this crops the horizontal center band.
          const value = strParam(op.params, "value");
          const format = next.export?.format ?? "9:16";
          if (value === "center") {
            const aspect = format;
            for (const scene of scenes) {
              const existing = clips[scene.id] ?? defaultClipEdit();
              clips[scene.id] = {
                ...existing,
                proTools: {
                  ...existing.proTools,
                  crop: {
                    enabled: true,
                    aspect,
                    x: 0,
                    y: 0,
                    w: 1,
                    h: 1,
                  },
                },
              };
            }
          }
          applied++;
          break;
        }
        case "cut": {
          // Cut ops need the export pipeline's split-point support — store
          // them in the cut plan, don't fake them into settings.
          // Stack-100 #3 Lane D (N-03): cut ops are NOT counted in
          // `applied` — they are planned, not applied. The toast already
          // discloses them separately via cutNoteSuffix ("saved to the cut
          // plan — sliced on export when split support ships"); counting
          // them as applied overstated what the recipe actually did.
          const start = numParam(op.params, "start");
          const end = numParam(op.params, "end");
          if (start != null && end != null && end > start) cutTimes.push(start, end);
          break;
        }
        case "setAudio":
        case "note":
          // Acknowledged but intentionally not applied: no audio-ducking
          // setting exists in the timeline model yet ("setAudio"), and
          // "note" ops are informational.
          break;
        default:
          break;
      }
    }

    next = { ...next, clips };
    setSettings(next);

    if (cutTimes.length > 0) {
      try {
        const key = BEATCUT_PLAN_KEY(projectKey);
        const existing = JSON.parse(localStorage.getItem(key) ?? "{}") as { cuts?: number[] };
        const merged = [...(existing.cuts ?? []), ...cutTimes].sort((a, b) => a - b);
        localStorage.setItem(key, JSON.stringify({ ...existing, cuts: merged, recipe: recipeId }));
      } catch {
        /* storage unavailable — settings changes still applied */
      }
    }
    return { applied, cutTimes };
  }

  function applyRecipe() {
    const { applied, cutTimes } = executeOps(ops);
    setAppliedCount(applied);
    setPhase("applied");
    toast({
      title: t(`${ns}.appliedToastTitle`),
      description: t(`${ns}.appliedToast`, {
        applied,
        total: ops.length,
        cutNote:
          cutTimes.length > 0
            ? t(`${ns}.cutNoteSuffix`, { n: cutTimes.length / 2 })
            : ".",
      }),
    });
  }

  const recipeNameKey = RECIPES.find((r) => r.id === recipeId)?.nameKey;
  const recipeName = recipeNameKey ? t(recipeNameKey) : "";

  return (
    <EditorCard
      title={t(`${ns}.title`)}
      subtitle={t(`${ns}.subtitle`, { cost: CREDIT_COST })}
      icon={<Layers className="h-4 w-4" />}
      data-testid="wave9b-templates"
    >
      <div className="space-y-4">
        {outOfCredits && <OutOfCredits />}

        {error && (
          <div className="flex items-start gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-sm text-red-200/80">{error}</p>
          </div>
        )}

        {/* ── Recipe cards — single-column rows (the rail is narrow; a 3-up grid
            cramps the text). ── */}
        <div className="grid gap-2.5 grid-cols-1">
          {RECIPES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => compileRecipe(r.id)}
              disabled={phase === "compiling" || (r.needsAudio && !audioUrl)}
              title={r.needsAudio && !audioUrl ? t(`${ns}.needsAudioTitle`) : t(r.descKey)}
              className="text-left rounded-xl border border-white/[0.08] bg-white/[0.02] hover:border-[#C9A84C]/40 hover:bg-[#C9A84C]/[0.04] transition-all px-4 py-3 disabled:opacity-40 disabled:cursor-not-allowed group"
              data-testid={`wave9b-recipe-${r.id}`}
            >
              <div className="flex items-start gap-3">
                <span className="text-[#C9A84C] group-hover:text-[#e8c96a] transition-colors shrink-0 mt-0.5">{r.icon}</span>
                <span className="min-w-0">
                  <span className="block text-sm font-black text-white">{t(r.nameKey)}</span>
                  <span className="block text-[11px] text-white/50 leading-relaxed mt-0.5">{t(r.descKey)}</span>
                  {r.id === "jumpcut-vlog" && beatGrid.length > 0 && (
                    <span className="block text-[10px] text-[#e8c96a]/70 mt-1 font-bold">
                      {t(`${ns}.beatSnapNote`, { n: beatGrid.length })}
                    </span>
                  )}
                </span>
              </div>
            </button>
          ))}
        </div>

        {phase === "compiling" && (
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] px-6 py-8 text-center">
            <Loader2 className="h-7 w-7 text-primary animate-spin mx-auto mb-3" />
            <p className="font-bold text-white">{t(`${ns}.compiling`)}</p>
          </div>
        )}

        {/* ── Preview (never apply blindly) ── */}
        {phase === "preview" && (
          <div className="space-y-3">
            <p className="text-sm font-bold text-white/80">
              {ops.length === 1
                ? t(`${ns}.previewHeadingOne`, { name: recipeName })
                : t(`${ns}.previewHeading`, { name: recipeName, n: ops.length })}
            </p>
            <div className="max-h-64 overflow-y-auto rounded-xl border border-white/[0.08] divide-y divide-white/5">
              {ops.map((op, i) => (
                <div key={i} className="flex items-start gap-3 px-3.5 py-2.5">
                  <span className="text-[10px] font-mono text-[#C9A84C]/70 w-6 shrink-0 pt-0.5">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-white/80">{op.label}</p>
                    <p className="text-[10px] font-mono text-white/50 mt-0.5">
                      {op.op}
                      {op.target && op.target !== "timeline" ? ` · ${op.target}` : ""}
                    </p>
                  </div>
                  {op.reversible && (
                    <span className="text-[10px] font-bold text-white/50 uppercase tracking-wider shrink-0 pt-1">
                      {t(`${ns}.undoable`)}
                    </span>
                  )}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={applyRecipe}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-black text-sm
                  bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black
                  hover:from-[#e0bc58] hover:to-[#a5853a] transition-all shadow-lg shadow-[#C9A84C]/20"
                data-testid="wave9b-recipe-apply"
              >
                <CheckCircle2 className="h-4 w-4" />
                {t(`${ns}.apply`, { n: ops.length })}
              </button>
              <button
                type="button"
                onClick={() => { setPhase("idle"); setOps([]); setRecipeId(null); }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold
                  border border-white/10 text-white/50 hover:text-white/80 transition-colors"
                data-testid="wave9b-recipe-cancel"
              >
                {t(`${ns}.cancel`)}
              </button>
            </div>
          </div>
        )}

        {phase === "applied" && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-xl border border-green-500/25 bg-green-500/5 px-4 py-3">
              <CheckCircle2 className="h-4 w-4 text-green-400 shrink-0 mt-0.5" />
              <p className="text-sm text-green-200/80">
                {t(`${ns}.appliedTitle`, { name: recipeName, applied: appliedCount, total: ops.length })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => { setPhase("idle"); setOps([]); setRecipeId(null); }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-white/10 bg-white/[0.03] text-white/60 hover:text-white hover:border-white/25 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t(`${ns}.runAnother`)}
            </button>
          </div>
        )}

        <PlanNote text={t(`${ns}.planNote`)} />
      </div>
    </EditorCard>
  );
}
