import { plainErrorText } from "../../../lib/api-error";
import { apiErrorMessage } from "../../../lib/api-error";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Sparkles, Loader2, CheckCircle2, RotateCcw, Undo2, ChevronDown, ChevronUp,
  Film, Wand2, ArrowLeftRight, Type, Music2, AlignLeft, Zap, Play, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import type { SceneData } from "@/lib/scene-parser";
import {
  AI_EDIT_STYLE_DEFS,
  TRANSITIONS, TRANSITION_LABEL_KEYS,
  getClipEdit,
  applyAiTransitionsToClips,
  normalizeTransitionName,
  type EditorSettings,
  type AiEditStylePreset,
  type AiEditPlan,
} from "@/lib/editor-settings";

interface Props {
  scenes: SceneData[];
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  audioUrl?: string | null;
  onTestEffect?: () => void;
  /** Transition type currently rendering in the master player (live), or null. */
  activeTransitionType?: string | null;
  /** Jump the master player to ~1s before a scene's transition and play through it. */
  onPreviewTransition?: (sceneIndex: number) => void;
}

/* ── Status / debug row ─────────────────────────────── */
function DebugRow({ label, ok, value }: { label: string; ok?: boolean | null; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5">
      <span className="text-[10px] text-white/50">{label}</span>
      <span className={`text-[10px] font-mono font-bold ${
        ok === true ? "text-green-400" : ok === false ? "text-red-400" : "text-white/50"
      }`}>{value}</span>
    </div>
  );
}

/* ── Plan section card ──────────────────────────────── */
function PlanCard({
  icon, title, children,
}: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] overflow-hidden">
      <button aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-white/[0.03] transition-colors"
      >
        <span className="text-primary/70">{icon}</span>
        <span className="text-[11px] font-black text-white/60 uppercase tracking-wider flex-1">{title}</span>
        {open ? <ChevronUp className="h-3 w-3 text-white/50" /> : <ChevronDown className="h-3 w-3 text-white/50" />}
      </button>
      {open && <div className="px-3 pb-3 space-y-1 border-t border-white/[0.05]">{children}</div>}
    </div>
  );
}

export function AutoAiEditSection({ scenes, settings, setSettings, audioUrl, onTestEffect, activeTransitionType, onPreviewTransition }: Props) {
  const aiEdit = settings.aiEdit;
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const { t } = useTranslation();
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transitionError, setTransitionError] = useState<string | null>(null);

  const clipCount = scenes.filter((s) => !!s.demoClipUrl?.startsWith("http")).length;
  const captionsFound = settings.captions.lines.length > 0;
  const plan = aiEdit.plan as AiEditPlan | null;

  function patch(p: Partial<typeof aiEdit>) {
    setSettings({ ...settings, aiEdit: { ...aiEdit, ...p } });
  }

  async function generatePlan() {
    setGenerating(true);
    setError(null);
    try {
      const token = await getAccessToken();
      const sceneDescriptions = scenes.map((s, i) =>
        [s.section, s.lyricLine, s.action, s.mood].filter(Boolean).join(" · ") || `Scene ${i + 1}`,
      );
      const body = {
        style: aiEdit.style,
        styleName: AI_EDIT_STYLE_DEFS.find((d) => d.id === aiEdit.style)?.name ?? aiEdit.style,
        sceneCount: scenes.length,
        sceneDescriptions,
        audioFound: !!audioUrl,
        captionsFound,
        captionCount: settings.captions.lines.length,
        captionStyle: settings.captions.stylePreset,
        currentEffects: settings.effects,
        artistName: settings.branding.titleOverlay?.artistNameText ?? "",
        songTitle: settings.branding.titleOverlay?.songTitleText ?? "",
        lyricsText: settings.captions.lyricsText ?? "",
      };
      const res = await confirmedFetch("/api/generate/ai-edit-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      if (!res.ok) {
        const j = (await res.json()) as { error?: string };
        throw new Error(apiErrorMessage(j, t("autoAiEditSection.errEditFailed")));
      }
      const data = (await res.json()) as { plan: AiEditPlan; source: string };
      const autoApplied = aiEdit.autoApplyTransitions && (data.plan.transitionPlan?.length ?? 0) > 0;
      let next: EditorSettings = { ...settings, aiEdit: { ...aiEdit, plan: data.plan, applied: false } };
      if (autoApplied) next = applyAiTransitionsToClips(next, scenes, data.plan);
      setSettings(next);
      if (autoApplied) setTransitionError(null);
      toast({
        title: t("autoAiEditSection.toastPlanReadyTitle"),
        description: `${data.source === "ai" ? t("autoAiEditSection.planReadyDescAi") : t("autoAiEditSection.planReadyDescDefaults")}${autoApplied ? t("autoAiEditSection.planReadyAutoApplied") : t("autoAiEditSection.planReadyReview")}`,
      });
    } catch (e) {
      const msg = plainErrorText(e, t("autoAiEditSection.errEditFailed"));
      setError(msg);
      toast({ title: t("autoAiEditSection.toastEditFailedTitle"), description: msg, variant: "destructive" });
    } finally {
      setGenerating(false);
    }
  }

  function applyPlan() {
    if (!plan) return;
    const newEffects = [...new Set(
      [...plan.effectsPlan, plan.colorGrade].filter((x) => x && x !== "None"),
    )];
    setSettings({
      ...settings,
      effects: newEffects,
      captions: { ...settings.captions, stylePreset: plan.captionStylePreset },
      aiEdit: {
        ...aiEdit,
        applied: true,
        enabled: true,
        preApplyEffects: [...settings.effects],
        preApplyCaptionStylePreset: settings.captions.stylePreset,
      },
    });
    toast({ title: t("autoAiEditSection.toastAppliedTitle"), description: t("autoAiEditSection.toastAppliedDesc") });
  }

  function applyTransitions() {
    if (!plan || !(plan.transitionPlan?.length > 0)) {
      setTransitionError(t("autoAiEditSection.errNoTransitionPlan"));
      return;
    }
    const next = applyAiTransitionsToClips(settings, scenes, plan);
    setSettings(next);
    setTransitionError(null);
    const count = next.aiEdit.appliedTransitions.filter((t) => t.transitionType !== "Cut").length;
    toast({
      title: t("autoAiEditSection.toastTransitionsTitle"),
      description: count === 1 ? t("autoAiEditSection.toastTransitionsDescOne") : t("autoAiEditSection.toastTransitionsDescOther", { count }),
    });
  }

  /** Change one row's transition; re-sync clips if already applied. */
  function setRowTransition(sceneIndex: number, newTransition: string) {
    if (!plan) return;
    const newPlan: AiEditPlan = {
      ...plan,
      transitionPlan: plan.transitionPlan.map((t) =>
        t.sceneIndex === sceneIndex ? { ...t, transition: newTransition } : t,
      ),
    };
    let next: EditorSettings = { ...settings, aiEdit: { ...aiEdit, plan: newPlan } };
    if (aiEdit.transitionsApplied) next = applyAiTransitionsToClips(next, scenes, newPlan);
    setSettings(next);
  }

  /** Remove a row's transition (set it to a hard Cut). */
  function removeRowTransition(sceneIndex: number) {
    setRowTransition(sceneIndex, "Cut");
  }

  function undoPlan() {
    setSettings({
      ...settings,
      effects: aiEdit.preApplyEffects ?? [],
      captions: {
        ...settings.captions,
        stylePreset: aiEdit.preApplyCaptionStylePreset ?? "clean-white",
      },
      aiEdit: { ...aiEdit, applied: false },
    });
    toast({ title: t("autoAiEditSection.toastUndoneTitle"), description: t("autoAiEditSection.toastUndoneDesc") });
  }

  function resetEdit() {
    setSettings({
      ...settings,
      effects: [],
      captions: { ...settings.captions, stylePreset: "clean-white" },
      aiEdit: {
        enabled: false,
        style: aiEdit.style,
        plan: null,
        applied: false,
        preApplyEffects: null,
        preApplyCaptionStylePreset: null,
        autoApplyTransitions: aiEdit.autoApplyTransitions,
        transitionsApplied: false,
        appliedTransitions: [],
      },
    });
    setTransitionError(null);
    toast({ title: t("autoAiEditSection.toastResetTitle"), description: t("autoAiEditSection.toastResetDesc") });
  }

  /* ── Status / debug computed values ── */
  const exportReady = aiEdit.applied && !!plan;
  const statusRows: [string, boolean | null, string][] = [
    ["autoAiEditSection.rows.clipsFound",           clipCount > 0,      clipCount > 0 ? t("autoAiEditSection.valYesCount", { count: clipCount }) : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.audioFound",           !!audioUrl,         audioUrl ? t("autoAiEditSection.valYes") : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.captionsFound",        captionsFound,      captionsFound ? t("autoAiEditSection.valYesLines", { count: settings.captions.lines.length }) : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.transitionsSelected",  !!(plan?.transitionPlan?.length), plan?.transitionPlan?.length ? t("autoAiEditSection.valYes") : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.effectsSelected",      !!(plan?.effectsPlan?.length),    plan?.effectsPlan?.join(", ") || t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.colorGradeSelected",  !!(plan?.colorGrade && plan.colorGrade !== "None"), plan?.colorGrade || t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.captionStyleSelected", !!(plan?.captionStylePreset),    plan?.captionStylePreset || t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.savedToProject",      aiEdit.applied,     aiEdit.applied ? t("autoAiEditSection.valYes") : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.exportReady",          exportReady,        exportReady ? t("autoAiEditSection.valYes") : t("autoAiEditSection.valNo")],
  ];
  const debugRows: [string, string][] = [
    ["autoAiEditSection.rows.scenesEdited",           String(plan?.sceneEditNotes?.length ?? 0)],
    ["autoAiEditSection.rows.transitionsApplied",     String(plan?.transitionPlan?.length ?? 0)],
    ["autoAiEditSection.rows.effectsApplied",         plan?.effectsPlan?.join(", ") || t("autoAiEditSection.valNone")],
    ["autoAiEditSection.rows.colorGradeRow",             plan?.colorGrade || t("autoAiEditSection.valNone")],
    ["autoAiEditSection.rows.captionPresetRow",          plan?.captionStylePreset || t("autoAiEditSection.valNone")],
    ["autoAiEditSection.rows.exportSettingsConnected", aiEdit.applied ? t("autoAiEditSection.valYes") : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.lastError",              error ?? t("autoAiEditSection.valNone")],
  ];

  /* ── Transition render debug ── */
  const activeTransitionLive = !!activeTransitionType && activeTransitionType !== "Cut";
  const transitionDebugRows: [string, boolean | null, string][] = [
    ["autoAiEditSection.rows.transitionPlanFound",          !!(plan?.transitionPlan?.length), plan?.transitionPlan?.length ? t("autoAiEditSection.valYesCount", { count: plan.transitionPlan.length }) : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.structuredTransitionsCreated", aiEdit.appliedTransitions.length > 0, String(aiEdit.appliedTransitions.length)],
    ["autoAiEditSection.rows.transitionsSavedToTimeline",  aiEdit.transitionsApplied,           aiEdit.transitionsApplied ? t("autoAiEditSection.valYes") : t("autoAiEditSection.valNo")],
    ["autoAiEditSection.rows.activeTransitionNow",          activeTransitionLive ? true : null,  activeTransitionType && activeTransitionType !== "Cut" ? activeTransitionType : t("autoAiEditSection.valNone")],
    ["autoAiEditSection.rows.masterPlayerRendering",        activeTransitionLive ? true : null,  activeTransitionLive ? t("autoAiEditSection.valYes") : t("autoAiEditSection.valIdle")],
    // Stack-100 #3 Lane D (N-05): this row used to claim "no (preview
    // only)" — stale. Applied transitions are written into settings,
    // collected by FinalVideoExport as clipTransitions, and rendered by
    // the export rail (xfade); the panel's own export note says so.
    ["autoAiEditSection.rows.transitionExportConnected",    true,                                t("autoAiEditSection.valExportBurned")],
    ["autoAiEditSection.rows.lastTransitionError",          transitionError ? false : null,      transitionError ?? t("autoAiEditSection.valNone")],
  ];

  return (
    <div className="space-y-4">
      {/* ── Header card ── */}
      <div className="rounded-2xl border border-primary/20 bg-black/40 overflow-hidden">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-primary/10">
          <div className="h-8 w-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
            <Sparkles className="h-4 w-4 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-black text-white uppercase tracking-wider">{t("autoAiEditSection.title")}</h3>
            <p className="text-xs text-white/50 mt-0.5">
              {t("autoAiEditSection.subtitle")}
            </p>
          </div>
          {aiEdit.applied && (
            <span className="flex items-center gap-1 text-[10px] font-black text-green-400 border border-green-500/30 bg-green-500/10 px-2 py-1 rounded-full uppercase tracking-wider">
              <CheckCircle2 className="h-3 w-3" /> {t("autoAiEditSection.appliedBadge")}
            </span>
          )}
        </div>

        <div className="p-5 space-y-4">
          {/* ── Style preset grid ── */}
          <div>
            <p className="text-[10px] font-black text-white/50 uppercase tracking-widest mb-2">{t("autoAiEditSection.styleGridLabel")}</p>
            <div className="grid grid-cols-2 gap-2">
              {AI_EDIT_STYLE_DEFS.map((def) => (
                <button
                  key={def.id}
                  onClick={() => patch({ style: def.id as AiEditStylePreset })}
                  className={`relative text-left rounded-xl border p-3 transition-all ${
                    aiEdit.style === def.id
                      ? `bg-gradient-to-br ${def.accent} border-opacity-60`
                      : "border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04]"
                  }`}
                >
                  {aiEdit.style === def.id && (
                    <CheckCircle2 className="absolute top-2.5 right-2.5 h-3 w-3 text-primary" />
                  )}
                  <p className="text-[11px] font-black text-white pr-5 leading-tight">{t(def.labelKey)}</p>
                  <p className="text-[10px] text-white/50 mt-0.5 leading-tight">{t(def.descKey)}</p>
                </button>
              ))}
            </div>
          </div>

          {/* ── Generate button ── */}
          <Button
            onClick={generatePlan}
            disabled={generating}
            className="w-full gold-glow gap-2"
          >
            {generating
              ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("autoAiEditSection.generatingPlan")}</>
              : <><Sparkles className="h-4 w-4" /> {plan ? t("autoAiEditSection.regeneratePlan") : t("autoAiEditSection.generatePlan")}</>
            }
          </Button>

          {/* ── Credits note ── */}
          <p className="text-[10px] text-white/50 text-center">
            {t("autoAiEditSection.creditsNote")}
          </p>

          {/* ── Auto Apply AI Transitions toggle ── */}
          <button
            type="button"
            onClick={() => patch({ autoApplyTransitions: !aiEdit.autoApplyTransitions })}
            className="w-full flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04] transition-colors px-3 py-2.5 text-left"
            data-testid="toggle-auto-apply-transitions"
          >
            <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${aiEdit.autoApplyTransitions ? "bg-primary" : "bg-white/10"}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${aiEdit.autoApplyTransitions ? "left-[18px]" : "left-0.5"}`} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[11px] font-black text-white/70 uppercase tracking-wider">{t("autoAiEditSection.autoApplyLabel")}</span>
              <span className="block text-[10px] text-white/50 mt-0.5">{t("autoAiEditSection.autoApplyHint")}</span>
            </span>
          </button>

          {/* ── Test Master Player Effects Render ── */}
          {onTestEffect && (
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 space-y-2">
              <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("autoAiEditSection.testCardTitle")}</p>
              <p className="text-[10px] text-white/50 leading-relaxed">
                {t("autoAiEditSection.testCardBody")}
              </p>
              <button
                type="button"
                onClick={onTestEffect}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-red-500/40 bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors text-xs font-black uppercase tracking-wider"
              >
                <Zap className="h-3.5 w-3.5" /> {t("autoAiEditSection.testCardButton")}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── Edit Plan display ── */}
      {plan && (
        <div className="space-y-3">
          <p className="text-[10px] font-black text-white/50 uppercase tracking-widest px-1">{t("autoAiEditSection.planHeading")}</p>

          <PlanCard icon={<ArrowLeftRight className="h-3.5 w-3.5" />} title={t("autoAiEditSection.cardTransitions")}>
            {plan.transitionPlan?.length > 0 ? (
              <div className="space-y-2 pt-2">
                {plan.transitionPlan.map((tp) => {
                  const scene = scenes[tp.sceneIndex];
                  const normalized = tp.sceneIndex === 0 ? "Cut" : normalizeTransitionName(tp.transition);
                  const clipTransition = scene ? getClipEdit(settings, scene.id).transition : null;
                  const rowApplied = aiEdit.transitionsApplied && clipTransition === normalized;
                  return (
                    <div key={tp.sceneIndex} className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 text-[9px] font-black text-white/50 w-12">{t("autoAiEditSection.sceneLabel", { n: tp.sceneIndex + 1 })}</span>
                        <select aria-label={t("autoAiEditSection.transitionForSceneAria", { n: tp.sceneIndex + 1 })}
                          value={normalized}
                          onChange={(e) => setRowTransition(tp.sceneIndex, e.target.value)}
                          disabled={tp.sceneIndex === 0}
                          className="flex-1 min-w-0 bg-black/40 border border-white/10 rounded-md px-2 py-1 text-[10px] font-bold text-primary/90 focus:outline-none focus:border-primary/40 disabled:opacity-50"
                          data-testid={`ai-transition-select-${tp.sceneIndex}`}
                        >
                          {(tp.sceneIndex === 0 ? ["Cut"] : TRANSITIONS).map((opt) => (
                            <option key={opt} value={opt}>{TRANSITION_LABEL_KEYS[opt] ? t(TRANSITION_LABEL_KEYS[opt]) : opt}</option>
                          ))}
                        </select>
                        {rowApplied ? (
                          <span className="shrink-0 flex items-center gap-0.5 text-[9px] font-black text-green-400 border border-green-500/30 bg-green-500/10 px-1.5 py-0.5 rounded-full uppercase">
                            <CheckCircle2 className="h-2.5 w-2.5" /> {t("autoAiEditSection.appliedBadge")}
                          </span>
                        ) : (
                          <span className="shrink-0 text-[9px] font-black text-white/50 border border-white/10 px-1.5 py-0.5 rounded-full uppercase">{t("autoAiEditSection.pendingBadge")}</span>
                        )}
                      </div>
                      {tp.note && <p className="text-[10px] text-white/50 pl-12 leading-relaxed">{tp.note}</p>}
                      <div className="flex items-center gap-1.5 pl-12">
                        {onPreviewTransition && tp.sceneIndex > 0 && (
                          <button
                            type="button"
                            onClick={() => onPreviewTransition(tp.sceneIndex)}
                            className="flex items-center gap-1 text-[9px] font-bold text-white/55 hover:text-primary border border-white/10 hover:border-primary/30 bg-white/[0.03] px-2 py-1 rounded-md transition-colors"
                            data-testid={`ai-transition-preview-${tp.sceneIndex}`}
                          >
                            <Play className="h-2.5 w-2.5" /> {t("autoAiEditSection.previewBtn")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => removeRowTransition(tp.sceneIndex)}
                          disabled={tp.sceneIndex === 0 || normalized === "Cut"}
                          className="flex items-center gap-1 text-[9px] font-bold text-white/50 hover:text-red-400 border border-white/10 hover:border-red-500/30 bg-white/[0.03] px-2 py-1 rounded-md transition-colors disabled:opacity-50 disabled:hover:text-white/50"
                          data-testid={`ai-transition-remove-${tp.sceneIndex}`}
                        >
                          <X className="h-2.5 w-2.5" /> {t("autoAiEditSection.removeBtn")}
                        </button>
                      </div>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={applyTransitions}
                  className="w-full mt-1 flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 transition-colors text-[11px] font-black uppercase tracking-wider"
                  data-testid="btn-apply-ai-transitions"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" /> {t("autoAiEditSection.applyTransitionsBtn")}
                </button>
                <p className="text-[9px] text-white/50 leading-relaxed">
                  {t("autoAiEditSection.transitionsNote")}
                </p>
                {transitionError && <p className="text-[10px] text-red-400 leading-relaxed">{transitionError}</p>}
              </div>
            ) : <p className="text-[10px] text-white/50 pt-2">{t("autoAiEditSection.noTransitionPlan")}</p>}
          </PlanCard>

          <PlanCard icon={<Wand2 className="h-3.5 w-3.5" />} title={t("autoAiEditSection.cardEffects")}>
            <div className="pt-2 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {plan.effectsPlan?.map((fx) => (
                  <span key={fx} className="text-[10px] font-bold bg-primary/10 border border-primary/20 text-primary/70 px-2 py-0.5 rounded-full">{fx}</span>
                ))}
              </div>
              {plan.colorGrade && plan.colorGrade !== "None" && (
                <p className="text-[10px] text-white/50">{t("autoAiEditSection.colorGradeLabel")}<span className="text-amber-400 font-bold">{plan.colorGrade}</span></p>
              )}
            </div>
          </PlanCard>

          <PlanCard icon={<Type className="h-3.5 w-3.5" />} title={t("autoAiEditSection.cardCaptions")}>
            <div className="pt-2">
              <span className="text-[11px] font-bold text-primary/70">{plan.captionStylePreset}</span>
              <p className="text-[10px] text-white/50 mt-1">{t("autoAiEditSection.captionsNote")}</p>
            </div>
          </PlanCard>

          <PlanCard icon={<Music2 className="h-3.5 w-3.5" />} title={t("autoAiEditSection.cardBeat")}>
            <p className="text-[10px] text-white/50 pt-2 leading-relaxed">{plan.beatCutNotes}</p>
          </PlanCard>

          <PlanCard icon={<Film className="h-3.5 w-3.5" />} title={t("autoAiEditSection.cardIntroOutro")}>
            <div className="pt-2 space-y-1">
              <p className="text-[10px] text-white/50 leading-relaxed"><span className="font-bold text-white/60">{t("autoAiEditSection.introLabel")}</span> {plan.introPlan}</p>
              <p className="text-[10px] text-white/50 leading-relaxed"><span className="font-bold text-white/60">{t("autoAiEditSection.outroLabel")}</span> {plan.outroPlan}</p>
            </div>
          </PlanCard>

          {plan.sceneEditNotes?.length > 0 && (
            <PlanCard icon={<AlignLeft className="h-3.5 w-3.5" />} title={t("autoAiEditSection.cardSceneNotes", { count: plan.sceneEditNotes.length })}>
              <div className="pt-2 space-y-1.5 max-h-48 overflow-y-auto">
                {plan.sceneEditNotes.map((n) => (
                  <div key={n.sceneIndex} className="flex items-start gap-2">
                    <span className="shrink-0 text-[9px] font-black text-white/50 w-12">{t("autoAiEditSection.sceneLabel", { n: n.sceneIndex + 1 })}</span>
                    <span className="text-[10px] text-white/50 flex-1 leading-relaxed">{n.note}</span>
                  </div>
                ))}
              </div>
            </PlanCard>
          )}

          {/* ── Export note ── */}
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-3 py-2.5">
            <p className="text-[10px] text-amber-200/70 leading-relaxed">
              <span className="font-bold text-amber-300">{t("autoAiEditSection.exportNoteLabel")}</span> {t("autoAiEditSection.exportNoteBody")}
            </p>
          </div>

          {/* ── Apply / Undo / Reset controls ── */}
          <div className="flex gap-2">
            {!aiEdit.applied ? (
              <Button onClick={applyPlan} className="gold-glow flex-1 gap-2">
                <Zap className="h-4 w-4" /> {t("autoAiEditSection.applyEditBtn")}
              </Button>
            ) : (
              <Button onClick={undoPlan} variant="outline" className="flex-1 gap-2 border-white/20 bg-white/5 text-white hover:bg-white/10">
                <Undo2 className="h-4 w-4" /> {t("autoAiEditSection.undoEditBtn")}
              </Button>
            )}
            <Button onClick={resetEdit} variant="outline" className="gap-2 border-white/20 bg-white/5 text-white/60 hover:bg-white/10 hover:text-white">
              <RotateCcw className="h-3.5 w-3.5" /> {t("autoAiEditSection.resetBtn")}
            </Button>
          </div>
        </div>
      )}

      {/* ── AI Edit Status ── */}
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] overflow-hidden">
        <div className="px-3 py-2 border-b border-white/[0.06] bg-white/[0.03]">
          <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("autoAiEditSection.statusTitle")}</p>
        </div>
        <div className="divide-y divide-white/5">
          {statusRows.map(([label, ok, val]) => (
            <DebugRow key={label} label={t(label)} ok={ok} value={val} />
          ))}
        </div>
      </div>

      {/* ── AI Edit Debug ── */}
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] overflow-hidden">
        <div className="px-3 py-2 border-b border-white/[0.06] bg-white/[0.03]">
          <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("autoAiEditSection.debugTitle")}</p>
        </div>
        <div className="divide-y divide-white/5">
          {debugRows.map(([label, val]) => (
            <DebugRow key={label} label={t(label)} value={val} />
          ))}
        </div>
      </div>

      {/* ── Transition Render Debug ── */}
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] overflow-hidden">
        <div className="px-3 py-2 border-b border-white/[0.06] bg-white/[0.03]">
          <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">{t("autoAiEditSection.transitionDebugTitle")}</p>
        </div>
        <div className="divide-y divide-white/5">
          {transitionDebugRows.map(([label, ok, val]) => (
            <DebugRow key={label} label={t(label)} ok={ok} value={val} />
          ))}
        </div>
      </div>
    </div>
  );
}
