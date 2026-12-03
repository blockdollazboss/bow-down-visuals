import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FileText, Loader2, Sparkles, CheckCircle2, AlertTriangle,
  Download, Scissors, Clock3, Check, X,
} from "lucide-react";
import { getCreditCost } from "@/lib/credit-costs";
import type { SceneData } from "@/lib/scene-parser";
import { EditorCard } from "@/components/editor/controls";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useHubProject } from "@/lib/hub-project";
import { useToast } from "@/hooks/use-toast";
import { OutOfCredits } from "@/components/OutOfCredits";
import {
  acceptedSuggestionSets,
  buildCutSuggestions,
  buildTranscriptFlow,
  buildTranscriptRenderCuts,
  editedTimeSaved,
  rangeIndices,
  type CutSuggestion,
  type TranscriptCut,
  type TranscriptWord,
} from "@/lib/transcript-edit";

/* ── Transcript Word Editor (Wave 3 #17) ──────────────────────────────────
 * Descript-style word-level editing for the active scene's clip, docked
 * in the Pro Tools tab right under the Filler-Word Remover (whose one-tap
 * job stays the special case of this). Port of the proven podcast
 * transcript editor (Stack 6 #5) to video:
 *
 *   1. "Transcribe clip" → the shared analysis (Scribe word-level timings
 *      + ffmpeg silence detection) — 200 Visual Bucs, confirmed first.
 *   2. The transcript renders as clickable words with pause chips. Click
 *      a word to cut it, Shift-click to cut a range, click a pause chip
 *      to cut the pause. The AI pre-marks likely cuts — fillers, dead
 *      air, repeated takes — as SUGGESTIONS: they are outlined, never
 *      cut, until the creator accepts them (or ignores them).
 *   3. "Render cleaned video" → the shared render endpoint reassembles
 *      the video with exactly the marked spans removed (free — covered
 *      by the analysis charge), and the result can replace the scene
 *      clip, same as the Filler-Word Remover's output.
 *
 * If the analysis ever returns no word-level timings for a clip, the
 * pane says so and steps aside — no fake alignment, ever.
 */

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CREDIT_COST = getCreditCost("/api/remove-fillers/analyze")?.cost ?? 200;

/** Same default filler set as the podcast transcript editor / the
 *  Filler-Word Remover's default-on groups. */
const DEFAULT_FILLER_WORDS = [
  "um", "uh", "uhm", "uhh", "umm", "erm", "hmm",
  "you know", "i mean", "sort of", "kind of",
];

const ANALYZE_STAGE_LABELS: Record<string, string> = {
  queued: "transcriptCutCard.stageQueued",
  downloading: "transcriptCutCard.stageDownloading",
  "extracting-audio": "transcriptCutCard.stageExtractingAudio",
  transcribing: "transcriptCutCard.stageTranscribing",
  detecting: "transcriptCutCard.stageDetecting",
};

const RENDER_STAGE_LABELS: Record<string, string> = {
  queued: "transcriptCutCard.stageQueued",
  downloading: "transcriptCutCard.stageDownloading",
  cutting: "transcriptCutCard.stageCutting",
  uploading: "transcriptCutCard.stageUploading",
};

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
}

type Phase = "idle" | "analyzing" | "review" | "noWords" | "rendering" | "done";

export function TranscriptCutCard({
  scene,
  onReplaceClipVideo,
}: {
  scene: SceneData | null;
  onReplaceClipVideo?: (sceneId: string, url: string) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const { addAsset } = useHubProject();

  const [phase, setPhase] = useState<Phase>("idle");
  const [analyzeJobId, setAnalyzeJobId] = useState<string | null>(null);
  const [analyzeStage, setAnalyzeStage] = useState<string>("queued");
  const [words, setWords] = useState<TranscriptWord[]>([]);
  const [detCuts, setDetCuts] = useState<TranscriptCut[]>([]);
  const [durationSec, setDurationSec] = useState<number | null>(null);
  const [deleted, setDeleted] = useState<ReadonlySet<number>>(new Set());
  const [silencesOn, setSilencesOn] = useState<ReadonlySet<string>>(new Set());
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [renderJobId, setRenderJobId] = useState<string | null>(null);
  const [renderStage, setRenderStage] = useState<string>("queued");
  const [outputUrl, setOutputUrl] = useState<string | null>(null);
  const [renderedSaved, setRenderedSaved] = useState(0);
  const [renderedCuts, setRenderedCuts] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  const pollRef = useRef<number | null>(null);
  const anchorRef = useRef<number | null>(null);
  const activeSceneId = scene?.id ?? null;
  const mediaUrl = scene?.demoClipUrl ?? null;

  /* A different scene was picked mid-flow — reset to a clean slate. */
  useEffect(() => {
    setPhase("idle");
    setAnalyzeJobId(null);
    setRenderJobId(null);
    setWords([]);
    setDetCuts([]);
    setDeleted(new Set());
    setSilencesOn(new Set());
    setAccepted(new Set());
    setDismissed(new Set());
    setOutputUrl(null);
    setError(null);
    setOutOfCredits(false);
    anchorRef.current = null;
  }, [activeSceneId]);

  const silenceCuts = useMemo(() => detCuts.filter((c) => c.kind === "silence"), [detCuts]);
  const suggestions = useMemo(
    () => (words.length > 0 ? buildCutSuggestions(words, detCuts) : []),
    [words, detCuts],
  );
  const pendingSuggestions = useMemo(
    () => suggestions.filter((s) => !accepted.has(s.id) && !dismissed.has(s.id)),
    [suggestions, accepted, dismissed],
  );
  const suggestedWordIdx = useMemo(() => {
    const out = new Set<number>();
    for (const s of pendingSuggestions) for (const ix of s.wordIndices) out.add(ix);
    return out;
  }, [pendingSuggestions]);
  const suggestedSilenceIds = useMemo(() => {
    const out = new Set<string>();
    for (const s of pendingSuggestions) if (s.silenceId) out.add(s.silenceId);
    return out;
  }, [pendingSuggestions]);

  /* Suggestions contribute only once accepted — the render list is built
   * from (manual marks ∪ accepted suggestions), nothing else. */
  const acceptedSets = useMemo(
    () => acceptedSuggestionSets(suggestions, accepted),
    [suggestions, accepted],
  );
  const effectiveDeleted = useMemo(() => {
    const out = new Set(deleted);
    for (const ix of acceptedSets.wordIndices) out.add(ix);
    return out;
  }, [deleted, acceptedSets]);
  const effectiveSilences = useMemo(() => {
    const out = new Set(silencesOn);
    for (const id of acceptedSets.silenceIds) out.add(id);
    return out;
  }, [silencesOn, acceptedSets]);
  const renderCuts = useMemo(
    () =>
      words.length > 0
        ? buildTranscriptRenderCuts(words, effectiveDeleted, silenceCuts, effectiveSilences)
        : [],
    [words, effectiveDeleted, silenceCuts, effectiveSilences],
  );
  const timeSaved = durationSec ? editedTimeSaved(renderCuts, durationSec) : 0;
  const flow = useMemo(() => buildTranscriptFlow(words, silenceCuts), [words, silenceCuts]);

  async function startAnalyze() {
    if (!mediaUrl || phase === "analyzing") return;
    setError(null);
    setOutOfCredits(false);
    try {
      const res = await confirmedFetch("/api/remove-fillers/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mediaUrl,
          fillerWords: DEFAULT_FILLER_WORDS,
          removeSilences: true,
        }),
      });
      if (!res) return; /* credit confirmation cancelled */
      const data = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok || !data.jobId) {
        throw new Error(apiErrorMessage(data, t("transcriptCutCard.errStartTranscription")));
      }
      setAnalyzeJobId(data.jobId as string);
      setAnalyzeStage("queued");
      setPhase("analyzing");
    } catch (err) {
      setError(plainErrorText(err, t("transcriptCutCard.errStartTranscription")));
    }
  }

  /* Poll the analyze job. */
  useEffect(() => {
    if (!analyzeJobId || phase !== "analyzing") return;
    pollRef.current = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/remove-fillers/analyze/${analyzeJobId}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setPhase("idle");
          setError(apiErrorMessage(data, t("transcriptCutCard.errTranscriptionRefunded")));
          return;
        }
        setAnalyzeStage(typeof data.status === "string" ? data.status : "processing");
        if (data.status === "done") {
          const list: TranscriptWord[] = Array.isArray(data.words) ? data.words : [];
          setDetCuts(Array.isArray(data.cuts) ? data.cuts : []);
          setDurationSec(typeof data.durationSec === "number" ? data.durationSec : null);
          setDeleted(new Set());
          setSilencesOn(new Set());
          setAccepted(new Set());
          setDismissed(new Set());
          anchorRef.current = null;
          if (list.length === 0) {
            /* Honest dead end: without word timings there is nothing to
             * align text edits to — never invent an alignment. */
            setWords([]);
            setPhase("noWords");
          } else {
            setWords(list);
            setPhase("review");
          }
        } else if (data.status === "failed") {
          setPhase("idle");
          setError(apiErrorMessage(data, t("transcriptCutCard.errTranscriptionRefunded")));
        }
      } catch {
        /* keep polling on transient network errors */
      }
    }, 3000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [analyzeJobId, phase]);

  async function startRender() {
    if (!analyzeJobId || renderCuts.length === 0 || phase === "rendering") return;
    setError(null);
    try {
      /* Render is covered by the analysis charge — no second confirmation. */
      const res = await confirmedFetch("/api/remove-fillers/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analyzeJobId, cuts: renderCuts }),
        skipConfirm: true,
      });
      if (!res) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.jobId) {
        throw new Error(apiErrorMessage(data, t("transcriptCutCard.errStartRender")));
      }
      setRenderJobId(data.jobId as string);
      setRenderStage("queued");
      setPhase("rendering");
    } catch (err) {
      setError(plainErrorText(err, t("transcriptCutCard.errStartRender")));
    }
  }

  /* Poll the render job. */
  useEffect(() => {
    if (!renderJobId || phase !== "rendering") return;
    pollRef.current = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/remove-fillers/render/${renderJobId}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setPhase("review");
          setError(apiErrorMessage(data, t("transcriptCutCard.errRenderFailed")));
          return;
        }
        setRenderStage(typeof data.status === "string" ? data.status : "processing");
        if (data.status === "done" && data.outputUrl) {
          const url = data.outputUrl as string;
          setOutputUrl(url);
          setRenderedSaved(typeof data.timeSavedSec === "number" ? data.timeSavedSec : 0);
          setRenderedCuts(typeof data.cutsApplied === "number" ? data.cutsApplied : 0);
          setPhase("done");
          addAsset({
            kind: "video",
            url,
            label: "Transcript-edited video",
            detail: `${typeof data.cutsApplied === "number" ? data.cutsApplied : 0} cuts · saved ${fmtTime(typeof data.timeSavedSec === "number" ? data.timeSavedSec : 0)}`,
          });
          toast({
            title: t("transcriptCutCard.toastRenderedTitle"),
            description: t("transcriptCutCard.toastRenderedDesc"),
          });
        } else if (data.status === "failed") {
          setPhase("review");
          setError(apiErrorMessage(data, t("transcriptCutCard.errRenderFailed")));
        }
      } catch {
        /* keep polling on transient network errors */
      }
    }, 3000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [renderJobId, phase, addAsset, toast]);

  function onWordClick(index: number, shiftKey: boolean) {
    if (shiftKey && anchorRef.current !== null) {
      setDeleted((prev) => {
        const next = new Set(prev);
        for (const ix of rangeIndices(anchorRef.current!, index)) next.add(ix);
        return next;
      });
      return;
    }
    anchorRef.current = index;
    setDeleted((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  function toggleSilence(id: string) {
    setSilencesOn((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function acceptSuggestion(s: CutSuggestion) {
    setAccepted((prev) => new Set(prev).add(s.id));
  }
  function dismissSuggestion(s: CutSuggestion) {
    setDismissed((prev) => new Set(prev).add(s.id));
  }
  function acceptAllSuggestions() {
    setAccepted((prev) => {
      const next = new Set(prev);
      for (const s of pendingSuggestions) next.add(s.id);
      return next;
    });
  }

  function resetAll() {
    setPhase("idle");
    setAnalyzeJobId(null);
    setRenderJobId(null);
    setWords([]);
    setDetCuts([]);
    setDeleted(new Set());
    setSilencesOn(new Set());
    setAccepted(new Set());
    setDismissed(new Set());
    setOutputUrl(null);
    setError(null);
    setOutOfCredits(false);
    anchorRef.current = null;
  }

  if (!scene || !mediaUrl) {
    return (
      <EditorCard
        title={t("transcriptCutCard.cardTitle")}
        subtitle={t("transcriptCutCard.cardSubtitleIdle", { cost: CREDIT_COST })}
        icon={<FileText className="h-4 w-4" />}
        data-testid="pro-card-transcript"
      >
        <p className="text-white/50 text-sm">{t("transcriptCutCard.emptyText")}</p>
      </EditorCard>
    );
  }

  return (
    <EditorCard
      title={t("transcriptCutCard.cardTitle")}
      subtitle={t("transcriptCutCard.cardSubtitleActive", { cost: CREDIT_COST })}
      icon={<FileText className="h-4 w-4" />}
      data-testid="pro-card-transcript"
    >
      <div className="space-y-4">
        {outOfCredits && <OutOfCredits />}

        {error && (
          <div className="flex items-start gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-sm text-red-200/80">{error}</p>
          </div>
        )}

        {phase === "idle" && (
          <div className="space-y-3">
            <p className="text-sm text-white/55 leading-relaxed">
              {t("transcriptCutCard.idleIntro")}
            </p>
            <button
              type="button"
              onClick={startAnalyze}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-black text-sm
                bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black
                hover:from-[#e0bc58] hover:to-[#a5853a] transition-all shadow-lg shadow-[#C9A84C]/20"
              data-testid="transcript-analyze"
            >
              <Sparkles className="h-4 w-4" />
              {t("transcriptCutCard.transcribeBtn", { cost: CREDIT_COST })}
            </button>
          </div>
        )}

        {phase === "analyzing" && (
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] px-6 py-10 text-center">
            <Loader2 className="h-8 w-8 text-primary animate-spin mx-auto mb-4" />
            <p className="font-bold text-white">{t(ANALYZE_STAGE_LABELS[analyzeStage] ?? "transcriptCutCard.stageWorking")}</p>
            <p className="text-sm text-white/50 mt-1">{t("transcriptCutCard.serverNote")}</p>
          </div>
        )}

        {phase === "noWords" && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3">
              <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
              <p className="text-sm text-amber-100/80 leading-relaxed">
                {t("transcriptCutCard.noWordsText")}
              </p>
            </div>
            <button
              type="button"
              onClick={resetAll}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-white/10 bg-white/[0.03] text-white/60 hover:text-white hover:border-white/25 transition-colors"
              data-testid="transcript-nowords-reset"
            >
              {t("transcriptCutCard.startOver")}
            </button>
          </div>
        )}

        {(phase === "review" || phase === "done") && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold text-white/55">
                {t("transcriptCutCard.markedLine", { wordCount: effectiveDeleted.size, wordUnit: t(effectiveDeleted.size === 1 ? "transcriptCutCard.wordSingular" : "transcriptCutCard.wordPlural"), pauseCount: effectiveSilences.size, pauseUnit: t(effectiveSilences.size === 1 ? "transcriptCutCard.pauseSingular" : "transcriptCutCard.pausePlural"), time: fmtTime(timeSaved) })}
              </span>
              <div className="ml-auto flex gap-2">
                <button
                  type="button"
                  onClick={() => { setDeleted(new Set()); setSilencesOn(new Set()); setAccepted(new Set()); }}
                  className="text-[11px] font-bold text-white/50 hover:text-white/75"
                  data-testid="transcript-clear-marks"
                >
                  {t("transcriptCutCard.clearMarks")}
                </button>
                <button
                  type="button"
                  onClick={resetAll}
                  className="text-[11px] font-bold text-white/50 hover:text-white/75"
                  data-testid="transcript-start-over"
                >
                  {t("transcriptCutCard.startOver")}
                </button>
              </div>
            </div>

            {pendingSuggestions.length > 0 && (
              <div className="rounded-xl border border-[#C9A84C]/25 bg-[#C9A84C]/[0.04] px-3.5 py-3 space-y-2" data-testid="transcript-suggestions">
                <div className="flex items-center gap-2">
                  <p className="flex items-center gap-1.5 text-[11px] font-black text-[#e8c96a] uppercase tracking-wider">
                    <Sparkles className="h-3.5 w-3.5" /> {t("transcriptCutCard.suggestionsTitle")}
                  </p>
                  <button
                    type="button"
                    onClick={acceptAllSuggestions}
                    className="ml-auto text-[11px] font-bold text-[#e8c96a] hover:text-white transition-colors"
                    data-testid="sug-accept-all"
                  >
                    {t("transcriptCutCard.acceptAll")}
                  </button>
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                  {pendingSuggestions.map((s) => (
                    <div key={s.id} className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-1.5" data-testid={`suggestion-${s.id}`}>
                      <span
                        className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full shrink-0 ${
                          s.kind === "filler"
                            ? "bg-[#C9A84C]/15 text-[#e8c96a] border border-[#C9A84C]/30"
                            : s.kind === "silence"
                              ? "bg-sky-500/10 text-sky-300 border border-sky-500/25"
                              : "bg-violet-500/10 text-violet-300 border border-violet-500/25"
                        }`}
                      >
                        {t(s.kind === "filler" ? "transcriptCutCard.kindFiller" : s.kind === "silence" ? "transcriptCutCard.kindPause" : "transcriptCutCard.kindRetake")}
                      </span>
                      <span className="flex-1 min-w-0 truncate text-xs font-semibold text-white/80" title={s.label}>
                        “{s.label}”
                      </span>
                      <span className="hidden md:inline text-[10px] text-white/50 shrink-0">{s.reason}</span>
                      <button
                        type="button"
                        onClick={() => acceptSuggestion(s)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-black bg-[#C9A84C]/20 text-[#e8c96a] hover:bg-[#C9A84C]/35 transition-colors shrink-0"
                        data-testid={`sug-accept-${s.id}`}
                      >
                        <Check className="h-3 w-3" /> {t("transcriptCutCard.cutIt")}
                      </button>
                      <button
                        type="button"
                        onClick={() => dismissSuggestion(s)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border border-white/10 text-white/50 hover:text-white/80 transition-colors shrink-0"
                        data-testid={`sug-dismiss-${s.id}`}
                      >
                        <X className="h-3 w-3" /> {t("transcriptCutCard.keep")}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-white/[0.08] bg-black/25 p-4 leading-[2.1] text-[15px] max-h-80 overflow-y-auto" data-testid="transcript-flow">
              {flow.map((item, i) => {
                if (item.type === "silence") {
                  const on = effectiveSilences.has(item.cut.id);
                  const suggested = suggestedSilenceIds.has(item.cut.id);
                  return (
                    <button
                      key={`s-${item.cut.id}-${i}`}
                      type="button"
                      onClick={() => toggleSilence(item.cut.id)}
                      className={`mx-1 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold align-middle transition-colors ${
                        on
                          ? "bg-red-500/25 text-red-200 line-through"
                          : suggested
                            ? "bg-sky-500/10 text-sky-200 border border-dashed border-sky-400/50 hover:text-white"
                            : "bg-white/[0.06] text-white/50 hover:text-white/75"
                      }`}
                      title={on ? t("transcriptCutCard.pauseTitleCut") : suggested ? t("transcriptCutCard.pauseTitleSuggested") : t("transcriptCutCard.pauseTitleDefault")}
                      data-testid={`tsilence-${item.cut.id}`}
                    >
                      ⏸ {Math.max(0.1, item.cut.end - item.cut.start).toFixed(1)}s
                    </button>
                  );
                }
                const isCut = effectiveDeleted.has(item.index);
                const isSuggested = suggestedWordIdx.has(item.index);
                return (
                  <button
                    key={`w-${item.index}`}
                    type="button"
                    onClick={(e) => onWordClick(item.index, e.shiftKey)}
                    className={`rounded px-0.5 transition-colors ${
                      isCut
                        ? "text-red-300 line-through decoration-red-400/70"
                        : isSuggested
                          ? "text-amber-200/90 bg-[#C9A84C]/[0.07] underline decoration-dashed decoration-[#C9A84C]/60 underline-offset-4 hover:bg-white/[0.06]"
                          : "text-white/85 hover:bg-white/[0.06]"
                    }`}
                    title={isCut ? t("transcriptCutCard.wordTitleCut") : isSuggested ? t("transcriptCutCard.wordTitleSuggested") : t("transcriptCutCard.wordTitleDefault")}
                    data-testid={`tword-${item.index}`}
                  >
                    {item.word.word}
                  </button>
                );
              })}
            </div>
            <p className="text-[10px] text-white/50">
              {t("transcriptCutCard.flowHint")}
            </p>

            {phase === "review" && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={startRender}
                  disabled={renderCuts.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-black text-sm
                    bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black
                    hover:from-[#e0bc58] hover:to-[#a5853a] transition-all shadow-lg shadow-[#C9A84C]/20
                    disabled:opacity-40 disabled:cursor-not-allowed"
                  data-testid="transcript-render"
                >
                  <Scissors className="h-4 w-4" />
                  {t("transcriptCutCard.renderBtn", { count: renderCuts.length, cutUnit: t(renderCuts.length === 1 ? "transcriptCutCard.cutSingular" : "transcriptCutCard.cutPlural") })}
                </button>
                <span className="inline-flex items-center gap-1.5 text-xs text-white/50">
                  <Clock3 className="h-3.5 w-3.5 text-[#C9A84C]" /> {t("transcriptCutCard.savesOnly", { time: fmtTime(timeSaved) })}
                </span>
              </div>
            )}
          </div>
        )}

        {phase === "rendering" && (
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] px-6 py-10 text-center">
            <Loader2 className="h-8 w-8 text-primary animate-spin mx-auto mb-4" />
            <p className="font-bold text-white">{t(RENDER_STAGE_LABELS[renderStage] ?? "transcriptCutCard.stageWorking")}</p>
            <p className="text-sm text-white/50 mt-1">{t("transcriptCutCard.serverNote")}</p>
          </div>
        )}

        {phase === "done" && outputUrl && (
          <div className="space-y-4">
            <div className="flex items-center gap-2.5 rounded-xl border border-green-500/25 bg-green-500/5 px-4 py-3">
              <CheckCircle2 className="h-5 w-5 text-green-400 shrink-0" />
              <p className="text-sm font-semibold text-white/80">
                {t("transcriptCutCard.doneLine", { count: renderedCuts, cutUnit: t(renderedCuts === 1 ? "transcriptCutCard.cutSingular" : "transcriptCutCard.cutPlural"), time: fmtTime(renderedSaved) })}
              </p>
            </div>
            <video
              src={outputUrl}
              controls
              playsInline
              className="w-full max-h-64 object-contain rounded-xl bg-black border border-white/[0.08]"
              data-testid="transcript-result-video"
            />
            <div className="flex flex-wrap gap-2">
              {onReplaceClipVideo && scene && (
                <button
                  type="button"
                  onClick={() => {
                    onReplaceClipVideo(scene.id, outputUrl);
                    toast({
                      title: t("transcriptCutCard.toastReplacedTitle"),
                      description: t("transcriptCutCard.toastReplacedDesc"),
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl font-black text-sm
                    bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black
                    hover:from-[#e0bc58] hover:to-[#a5853a] transition-all"
                  data-testid="transcript-use-in-editor"
                >
                  <Sparkles className="h-4 w-4" /> {t("transcriptCutCard.useInEditor")}
                </button>
              )}
              <a
                href={outputUrl}
                download="cleaned-by-transcript.mp4"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold
                  border border-white/15 text-white/70 hover:text-white hover:border-white/30 transition-colors"
                data-testid="transcript-download"
              >
                <Download className="h-4 w-4" /> {t("common.download")}
              </a>
              <button
                type="button"
                onClick={resetAll}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold
                  border border-white/10 text-white/50 hover:text-white/80 transition-colors"
                data-testid="transcript-new"
              >
                {t("transcriptCutCard.newRun")}
              </button>
            </div>
          </div>
        )}
      </div>
    </EditorCard>
  );
}
