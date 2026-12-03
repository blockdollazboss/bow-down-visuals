import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
/* ── Podcast transcript editor (Stack 6 #5) ──────────────────────────────
 * Edit a recorded or imported episode by editing its words. The episode
 * is transcribed once with word-level timings (the same analysis the
 * Filler-Word Remover runs — 200 Visual Bucs, confirmed before it
 * charges; silence spans come from the same detection). Clicking a word
 * marks it for deletion; silence chips toggle the pauses. Rendering
 * reassembles the audio with exactly those cuts — no extra charge, and
 * the cuts you see are the cuts that render (same padding/merge rules on
 * both sides, see lib/transcript-edit.ts — shared with the video editor's
 * transcript word editor). */

import { useEffect, useRef, useState } from "react";
import { Download, Loader2, Scissors, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { uploadStemFile } from "@/lib/audio-stems";
import { useTranslation } from "react-i18next";
import {
  buildTranscriptFlow,
  buildTranscriptRenderCuts,
  editedTimeSaved,
  fillerWordIndices,
  type TranscriptCut,
  type TranscriptWord,
} from "@/lib/transcript-edit";

/** Same default filler set as the video editor's Filler-Word Remover. */
const DEFAULT_FILLER_WORDS = [
  "um", "uh", "uhm", "uhh", "umm", "erm", "hmm",
  "you know", "i mean", "sort of", "kind of",
];

interface AnalyzeResult {
  cuts: TranscriptCut[];
  words: TranscriptWord[];
  durationSec: number | null;
}

type Phase = "idle" | "analyzing" | "review" | "rendering" | "done";

export function PodcastTranscriptEditor() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const { user } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const [mediaUrl, setMediaUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [stage, setStage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [analyzeJobId, setAnalyzeJobId] = useState<string | null>(null);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [deleted, setDeleted] = useState<ReadonlySet<number>>(new Set());
  const [silencesOn, setSilencesOn] = useState<ReadonlySet<string>>(new Set());
  const [renderJobId, setRenderJobId] = useState<string | null>(null);
  const [outputUrl, setOutputUrl] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const silenceCuts = (result?.cuts ?? []).filter((c) => c.kind === "silence");
  const fillerIdx = result ? fillerWordIndices(result.words, result.cuts) : new Set<number>();
  const renderCuts = result
    ? buildTranscriptRenderCuts(result.words, deleted, silenceCuts, silencesOn)
    : [];
  const timeSaved = result?.durationSec ? editedTimeSaved(renderCuts, result.durationSec) : 0;
  const flow = result ? buildTranscriptFlow(result.words, silenceCuts) : [];

  async function handleUpload(file: File) {
    if (!user) {
      toast({ title: t("wave9.podcastTranscriptEditor.signInRequired"), description: t("wave9.podcastTranscriptEditor.signInToImport"), variant: "destructive" });
      return;
    }
    setUploading(true);
    try {
      const up = await uploadStemFile(user.id, file);
      setMediaUrl(up.url);
      toast({ title: t("wave9.podcastTranscriptEditor.episodeImported"), description: t("wave9.podcastTranscriptEditor.readyToTranscribe") });
    } catch (err) {
      toast({ title: t("wave9.podcastTranscriptEditor.uploadFailed"), description: plainErrorText(err, t("wave9.podcastTranscriptEditor.uploadFailedDesc")), variant: "destructive" });
    } finally {
      setUploading(false);
    }
  }

  async function startAnalyze() {
    if (!mediaUrl.trim() || phase === "analyzing") return;
    setError(null);
    setResult(null);
    setOutputUrl(null);
    setDeleted(new Set());
    setSilencesOn(new Set());
    lastAnalyzeJobId.current = null;
    try {
      const res = await confirmedFetch("/api/remove-fillers/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mediaUrl: mediaUrl.trim(),
          fillerWords: DEFAULT_FILLER_WORDS,
          removeSilences: true,
        }),
      });
      if (!res) return; /* credit confirmation cancelled */
      const data = (await res.json().catch(() => null)) as { jobId?: string; error?: string } | null;
      if (!res.ok || !data?.jobId) throw new Error(apiErrorMessage(data, t("wave9.podcastTranscriptEditor.analyzeStartFailed")));
      setAnalyzeJobId(data.jobId);
      setPhase("analyzing");
      setStage("queued");
    } catch (err) {
      setError(plainErrorText(err, t("wave9.podcastTranscriptEditor.analyzeFailed")));
    }
  }

  /* Poll the analyze job. */
  useEffect(() => {
    if (!analyzeJobId || phase !== "analyzing") return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/remove-fillers/analyze/${analyzeJobId}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          status: string; stage?: string; error?: string | null;
          cuts?: TranscriptCut[]; words?: TranscriptWord[]; durationSec?: number | null;
        };
        if (cancelled) return;
        setStage(data.status);
        if (data.status === "done") {
          const words = data.words ?? [];
          const cuts = data.cuts ?? [];
          lastAnalyzeJobId.current = analyzeJobId;
          setResult({ cuts, words, durationSec: data.durationSec ?? null });
          /* Start from the detector's own suggestions — the user edits from there. */
          setDeleted(fillerWordIndices(words, cuts));
          setSilencesOn(new Set(cuts.filter((c) => c.kind === "silence").map((c) => c.id)));
          setPhase("review");
          setAnalyzeJobId(null);
        } else if (data.status === "failed") {
          setError(apiErrorMessage(data, t("wave9.podcastTranscriptEditor.analyzeFailedRefund")));
          setPhase("idle");
          setAnalyzeJobId(null);
        }
      } catch {
        /* transient — keep polling */
      }
    };
    void tick();
    pollRef.current = setInterval(() => void tick(), 2500);
    return () => {
      cancelled = true;
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [analyzeJobId, phase]);

  async function startRender() {
    if (phase !== "review" && phase !== "done") return;
    if (renderCuts.length === 0) {
      setError(t("wave9.podcastTranscriptEditor.nothingMarked"));
      return;
    }
    setError(null);
    try {
      /* The render endpoint keys off the completed analyze job. */
      const jobId = lastAnalyzeJobId.current;
      if (!jobId) {
        setError(t("wave9.podcastTranscriptEditor.sessionExpired"));
        return;
      }
      const res = await confirmedFetch("/api/remove-fillers/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analyzeJobId: jobId, cuts: renderCuts }),
      });
      if (!res) return;
      const data = (await res.json().catch(() => null)) as { jobId?: string; error?: string } | null;
      if (!res.ok || !data?.jobId) throw new Error(apiErrorMessage(data, t("wave9.podcastTranscriptEditor.renderStartFailed")));
      setRenderJobId(data.jobId);
      setPhase("rendering");
    } catch (err) {
      setError(plainErrorText(err, t("wave9.podcastTranscriptEditor.renderFailed")));
    }
  }

  const lastAnalyzeJobId = useRef<string | null>(null);

  /* Poll the render job. */
  useEffect(() => {
    if (!renderJobId || phase !== "rendering") return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/remove-fillers/render/${renderJobId}`);
        if (!res.ok) return;
        const data = (await res.json()) as { status: string; outputUrl?: string | null; error?: string | null };
        if (cancelled) return;
        if (data.status === "done") {
          setOutputUrl(data.outputUrl ?? null);
          setPhase("done");
          setRenderJobId(null);
        } else if (data.status === "failed") {
          setError(apiErrorMessage(data, t("wave9.podcastTranscriptEditor.renderFailed2")));
          setPhase("review");
          setRenderJobId(null);
        }
      } catch {
        /* transient */
      }
    };
    void tick();
    const iv = setInterval(() => void tick(), 2500);
    return () => { cancelled = true; clearInterval(iv); };
  }, [renderJobId, phase]);

  function toggleWord(index: number) {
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

  return (
    <div className="space-y-4" data-testid="podcast-transcript-editor">
      <div>
        <h3 className="text-base font-black text-white">{t("wave9.podcastTranscriptEditor.title")}</h3>
        <p className="text-xs text-white/50 leading-relaxed mt-1">
          {t("wave9.podcastTranscriptEditor.blurb")}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <input aria-label={t("wave9.podcastTranscriptEditor.mediaUrlLabel")}
          value={mediaUrl}
          onChange={(e) => setMediaUrl(e.target.value)}
          placeholder={t("wave9.podcastTranscriptEditor.mediaUrlLabel")}
          className="h-10 flex-1 min-w-[220px] rounded-lg bg-white/[0.03] border border-white/10 px-3 text-sm text-white/85"
          data-testid="podcast-media-url"
        />
        <Button type="button" variant="outline" disabled={uploading} onClick={() => fileRef.current?.click()} className="h-10 text-sm font-bold border-white/12 bg-white/[0.03] text-white/80" data-testid="btn-podcast-upload">
          {uploading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />} {t("wave9.podcastTranscriptEditor.importFile")}
        </Button>
        <input ref={fileRef} type="file" accept=".wav,.mp3,.m4a,.flac,audio/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUpload(f); e.target.value = ""; }} />
        <Button type="button" onClick={() => void startAnalyze()} disabled={!mediaUrl.trim() || phase === "analyzing"} className="h-10 text-sm font-black bg-primary text-black hover:bg-primary/90" data-testid="btn-podcast-analyze">
          {phase === "analyzing" ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {t("wave9.podcastTranscriptEditor.transcribing", { stage })}</> : <><Scissors className="h-4 w-4 mr-2" /> {t("wave9.podcastTranscriptEditor.transcribeEpisode")}</>}
        </Button>
      </div>

      {error && <p role="alert" className="text-[11px] text-red-300/90 leading-relaxed" data-testid="podcast-error">{error}</p>}

      {phase !== "idle" && result && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold text-white/55">
              {t("wave9.podcastTranscriptEditor.statsLine", { words: deleted.size, wordForm: deleted.size === 1 ? t("wave9.podcastTranscriptEditor.wordSingular") : t("wave9.podcastTranscriptEditor.wordPlural"), pauses: silencesOn.size, pauseForm: silencesOn.size === 1 ? t("wave9.podcastTranscriptEditor.pauseSingular") : t("wave9.podcastTranscriptEditor.pausePlural"), saved: timeSaved.toFixed(1) })}
            </span>
            <div className="ml-auto flex gap-2">
              <button type="button" onClick={() => setDeleted(new Set(fillerIdx))} className="text-[11px] font-bold text-amber-300/90 hover:text-amber-200">{t("wave9.podcastTranscriptEditor.cutAllFillers")}</button>
              <button type="button" onClick={() => setSilencesOn(new Set(silenceCuts.map((c) => c.id)))} className="text-[11px] font-bold text-amber-300/90 hover:text-amber-200">{t("wave9.podcastTranscriptEditor.cutAllPauses")}</button>
              <button type="button" onClick={() => { setDeleted(new Set()); setSilencesOn(new Set()); }} className="text-[11px] font-bold text-white/50 hover:text-white/75">{t("wave9.podcastTranscriptEditor.reset")}</button>
            </div>
          </div>
          <div className="rounded-xl border border-white/[0.08] bg-black/25 p-4 leading-[2.1] text-[15px]" data-testid="transcript-flow">
            {flow.map((item, i) => {
              if (item.type === "silence") {
                const on = silencesOn.has(item.cut.id);
                return (
                  <button
                    key={`s-${item.cut.id}-${i}`}
                    type="button"
                    onClick={() => toggleSilence(item.cut.id)}
                    className={`mx-1 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold align-middle transition-colors ${on ? "bg-red-500/25 text-red-200 line-through" : "bg-white/[0.06] text-white/50 hover:text-white/75"}`}
                    title={on ? t("wave9.podcastTranscriptEditor.silenceCutTitle") : t("wave9.podcastTranscriptEditor.silenceKeepTitle")}
                    data-testid={`silence-chip-${item.cut.id}`}
                  >
                    {t("wave9.podcastTranscriptEditor.silenceChip", { sec: Math.max(0.1, item.cut.end - item.cut.start).toFixed(1) })}
                  </button>
                );
              }
              const isDel = deleted.has(item.index);
              const isFiller = fillerIdx.has(item.index);
              return (
                <button
                  key={`w-${item.index}`}
                  type="button"
                  onClick={() => toggleWord(item.index)}
                  className={`rounded px-0.5 transition-colors ${isDel ? "text-red-300 line-through decoration-red-400/70" : isFiller ? "text-amber-200/90 hover:bg-white/[0.06]" : "text-white/85 hover:bg-white/[0.06]"}`}
                  title={isDel ? t("wave9.podcastTranscriptEditor.wordCutTitle") : t("wave9.podcastTranscriptEditor.wordKeepTitle")}
                  data-testid={`word-${item.index}`}
                >
                  {item.word.word}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => void startRender()} disabled={phase === "rendering" || renderCuts.length === 0} className="h-10 text-sm font-black bg-primary text-black hover:bg-primary/90" data-testid="btn-podcast-render">
              {phase === "rendering" ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {t("wave9.podcastTranscriptEditor.cutting")}</> : <><Scissors className="h-4 w-4 mr-2" /> {t("wave9.podcastTranscriptEditor.renderCleaned")}</>}
            </Button>
            {phase === "done" && outputUrl && (
              <div className="flex-1 min-w-[240px] space-y-2" data-testid="podcast-render-done">
                <audio controls src={outputUrl} className="w-full" />
                <a href={outputUrl} download target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-300 hover:text-amber-200">
                  <Download className="h-3.5 w-3.5" /> {t("wave9.podcastTranscriptEditor.downloadCleaned")}
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
