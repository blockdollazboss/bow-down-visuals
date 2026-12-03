/**
 * TranslatorBench — the Video Translator's native bench at
 * the Video Desk (Stack-50 world-tools, census item 3),
 * stacked under the desk's CreateDeskPanel with the other
 * video benches.
 *
 * The /translate page's own flow on its own rails (lib/world/
 * translator-bench.ts over lib/video-translator): upload a
 * video, pick up to six target languages, pick the dubbing
 * voice (your own cloned voice first, the page's rule), and
 * the page's own estimate — billable minutes × languages ×
 * 500 — is confirmed through confirmedFetch with the
 * registry's own feature words before anything is sent,
 * exactly as the page confirms it. The job polls on the
 * page's rail; finished dubs play here, download here, carry
 * their free subtitle files here, and flow into the hub
 * project here — the core never leaves the room. Failed
 * languages refund server-side and say so in the page's own
 * words. (The page's Global Drop deep-link preload is a 2D
 * door's intake, not part of the tool; the bench is the
 * plain translator.)
 *
 * Copy rides the page's translate.* strings for every shared
 * step; the desk's own title lines live under
 * worldTranslatorBench.*.
 */
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle, Check, Download, FileText, Globe, Languages,
  Loader2, Mic2, Play, RefreshCw, Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useHubProject } from "@/lib/hub-project";
import { OutOfCredits } from "@/components/OutOfCredits";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import {
  HONESTY_NOTE,
  JOB_POLL_MS,
  TARGET_LANGUAGES,
  TRANSLATOR_MAX_BYTES,
  TRANSLATOR_MAX_LANGUAGES,
  formatDuration,
  pickDefaultVoiceId,
  type TranslateJobState,
} from "@/lib/video-translator";
import {
  WORLD_TRANSLATOR_FEATURE,
  WORLD_TRANSLATOR_PATH,
  WORLD_TRANSLATOR_REGISTRY_COST,
  WORLD_TRANSLATOR_VOICES_PATH,
  parseTranslatorJob,
  parseTranslatorVoices,
  partitionTranslatorOutputs,
  toggleTranslatorLanguage,
  translatorQuote,
  worldTranslatorJobPath,
  type TranslatorVoice,
} from "@/lib/world/translator-bench";
import { useDeskAuthHeaders } from "./CreateDeskLeaf";

export function TranslatorBench({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user, refreshProfile } = useAuth();
  const { activeArtist } = useActiveArtist();
  const { confirmedFetch } = useConfirmedApi();
  const { addAsset } = useHubProject();
  const authHeaders = useDeskAuthHeaders();

  /* step 1: video */
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState<number | null>(null);

  /* step 2: languages + voice */
  const [selectedLangs, setSelectedLangs] = useState<string[]>(["es"]);
  const [voices, setVoices] = useState<TranslatorVoice[]>([]);
  const [voicesLoading, setVoicesLoading] = useState(true);
  const [voicesFailed, setVoicesFailed] = useState(false);
  const [voicesNonce, setVoicesNonce] = useState(0);
  const [voiceId, setVoiceId] = useState("");
  const [previewing, setPreviewing] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  /* job */
  const [job, setJob] = useState<TranslateJobState | null>(null);
  const [translating, setTranslating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const pollRef = useRef<number | null>(null);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const labelCls = `text-[11px] font-bold uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`;
  const blockCls = `rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;

  const estimate = translatorQuote(durationSec, selectedLangs.length);
  const parts = partitionTranslatorOutputs(job);

  /* load voices — the page's honest states: a failed load is
     NOT "no voices", and the retry is right there. */
  useEffect(() => {
    let cancelled = false;
    async function loadVoices() {
      setVoicesLoading(true);
      try {
        const headers = await authHeaders();
        const res = await fetch(WORLD_TRANSLATOR_VOICES_PATH, { headers });
        if (!res.ok) throw new Error("voices load failed");
        const data = (await res.json().catch(() => ({}))) as unknown;
        if (cancelled) return;
        const list = parseTranslatorVoices(data);
        setVoices(list);
        setVoicesFailed(false);
        /* Open on the creator's own cloned vault voice when
           they have one — the page's rule, via its helper. */
        setVoiceId((current) => current || pickDefaultVoiceId(list, activeArtist?.voice_id));
      } catch {
        if (!cancelled) setVoicesFailed(true);
      } finally {
        if (!cancelled) setVoicesLoading(false);
      }
    }
    if (user) void loadVoices();
    else setVoicesLoading(false);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, voicesNonce]);

  /* read video duration from metadata — the page's way */
  useEffect(() => {
    if (!videoFile) {
      setVideoPreviewUrl(null);
      setDurationSec(null);
      return;
    }
    const url = URL.createObjectURL(videoFile);
    setVideoPreviewUrl(url);
    const el = document.createElement("video");
    el.preload = "metadata";
    el.src = url;
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setDurationSec(el.duration);
    };
    return () => URL.revokeObjectURL(url);
  }, [videoFile]);

  /* stop polling + preview audio on unmount */
  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
      audioRef.current?.pause();
    };
  }, []);

  function stopPolling() {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }

  function toggleVoicePreview(v: TranslatorVoice) {
    if (!v.preview_url) return;
    if (!audioRef.current) audioRef.current = new Audio();
    const audio = audioRef.current;
    if (previewing === v.voice_id) {
      audio.pause();
      setPreviewing(null);
      return;
    }
    audio.src = v.preview_url;
    audio.play().catch(() => {});
    setPreviewing(v.voice_id);
    audio.onended = () => setPreviewing(null);
  }

  async function pollJob(jobId: string) {
    try {
      const headers = await authHeaders();
      const res = await fetch(worldTranslatorJobPath(jobId), { headers });
      const data = (await res.json().catch(() => ({}))) as Partial<TranslateJobState> & { error?: string };
      if (!res.ok) {
        setError(apiErrorMessage(data, t("translate.statusCheckFailed")));
        stopPolling();
        setTranslating(false);
        return;
      }
      const parsed = parseTranslatorJob(data);
      if (!parsed) return;
      setJob(parsed);
      if (parsed.status === "done" || parsed.status === "failed") {
        stopPolling();
        setTranslating(false);
        refreshProfile().catch(() => {});
        if (parsed.status === "done") {
          /* Translated videos flow into the hub project — the
             page's own next step, kept in-World. */
          for (const o of parsed.outputs ?? []) {
            if (o.videoUrl) {
              try { addAsset({ kind: "video", url: o.videoUrl, label: `Translated video (${o.label || o.language})`, detail: "Video translator" }); } catch { /* non-fatal */ }
            }
          }
        }
      }
    } catch {
      /* transient — keep polling */
    }
  }

  async function startTranslation() {
    if (translating || !user) return;
    if (!videoFile) { setError(t("translate.videoRequired")); return; }
    if (selectedLangs.length === 0) { setError(t("translate.languageRequired")); return; }
    if (!voiceId) { setError(t("translate.voiceRequired")); return; }
    setTranslating(true);
    setError(null);
    setOutOfCredits(false);
    setJob(null);

    try {
      const form = new FormData();
      form.append("video", videoFile);
      form.append("languages", JSON.stringify(selectedLangs));
      form.append("voiceId", voiceId);
      if (durationSec) form.append("durationSec", String(Math.round(durationSec)));

      const res = await confirmedFetch(WORLD_TRANSLATOR_PATH, {
        method: "POST",
        body: form,
        overrideCost: estimate.credits,
        overrideFeature: WORLD_TRANSLATOR_FEATURE,
      });
      if (!res) {
        /* The member declined the confirmation — nothing was
           sent, nothing was charged. */
        setTranslating(false);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        jobId?: string; error?: string; message?: string; creditsRequired?: number;
      };
      if (res.status === 402) {
        setOutOfCredits(true);
        setError(apiErrorMessage(data, t("translate.outOfCreditsMessage")));
        setTranslating(false);
        return;
      }
      if (!res.ok || !data.jobId) {
        setError(apiErrorMessage(data, t("translate.startFailed")));
        setTranslating(false);
        return;
      }
      refreshProfile().catch(() => {});
      pollRef.current = window.setInterval(() => void pollJob(data.jobId!), JOB_POLL_MS);
      void pollJob(data.jobId!);
    } catch (e) {
      setError(plainErrorText(e, t("translate.startFailed")));
      setTranslating(false);
    }
  }

  function reset() {
    stopPolling();
    setJob(null);
    setError(null);
    setOutOfCredits(false);
    setVideoFile(null);
  }

  return (
    <section data-testid="world-translator-bench" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Languages className="h-4 w-4 text-[#d4af37]" />
        <h3 className={`text-sm font-black uppercase tracking-wider ${strong}`}>
          {t("worldTranslatorBench.title")}
        </h3>
        <span className="ml-auto text-[10px] font-black uppercase tracking-widest text-[#d4af37]">
          {t("worldTranslatorBench.costBadge", { cost: WORLD_TRANSLATOR_REGISTRY_COST })}
        </span>
      </div>
      <p className={`text-xs ${muted}`}>{t("worldTranslatorBench.subtitle")}</p>
      <p className={`flex items-center gap-1.5 text-xs ${isLight ? "text-[#7A5A12]" : "text-amber-300/80"}`}>
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {HONESTY_NOTE}
      </p>

      {!user ? (
        <div className={`${blockCls} p-6 text-center text-sm ${muted}`}>{t("translate.signInPrompt")}</div>
      ) : (
        <>
          {/* ── Step 1: upload ── */}
          <div className={blockCls}>
            <p className={`mb-3 ${labelCls}`}>{t("translate.step1")}</p>
            <label className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 transition ${isLight ? "border-[#C9A84C]/40 hover:border-[#C9A84C]/70" : "border-white/15 bg-black/40 hover:border-amber-400/40"}`}>
              <Upload className="mb-2 h-8 w-8 text-amber-300/70" />
              <span className={`text-sm ${strong}`}>
                {videoFile ? videoFile.name : t("translate.dropHint")}
              </span>
              <span className={`mt-1 text-xs ${muted}`}>{t("translate.fileLimits")}</span>
              <input
                type="file"
                accept="video/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    if (f.size > TRANSLATOR_MAX_BYTES) {
                      setError(t("translate.fileTooLarge"));
                      return;
                    }
                    setError(null);
                    setVideoFile(f);
                  }
                }}
              />
            </label>
            {videoPreviewUrl && (
              <div className="mt-4 flex items-center gap-4">
                <video src={videoPreviewUrl} preload="none" className="h-24 rounded-lg border border-white/10" controls={false} />
                <div className={`text-sm ${muted}`}>
                  {t("translate.durationLabel")} <span className={`font-semibold ${strong}`}>{formatDuration(durationSec)}</span>
                </div>
              </div>
            )}
          </div>

          {/* ── Step 2: languages ── */}
          <div className={blockCls}>
            <p className={`mb-3 ${labelCls}`}>
              {t("translate.step2")}
              <span className={`ml-2 text-[10px] font-normal normal-case tracking-normal ${muted}`}>
                ({selectedLangs.length}/{TRANSLATOR_MAX_LANGUAGES})
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {TARGET_LANGUAGES.map((lang) => {
                const active = selectedLangs.includes(lang.code);
                return (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() => setSelectedLangs((prev) => toggleTranslatorLanguage(prev, lang.code))}
                    className={`flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium transition bdv-touch-target ${
                      active
                        ? "border-amber-400/60 bg-amber-400/15 text-amber-200"
                        : isLight
                          ? "border-[#C9A84C]/40 bg-white/60 text-[#6B5B36] hover:border-[#C9A84C]/70"
                          : "border-white/10 bg-black/40 text-white/55 hover:border-white/25 hover:text-white"
                    }`}
                  >
                    {active && <Check className="h-3.5 w-3.5" />}
                    {lang.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ── Step 3: voice ── */}
          <div className={blockCls}>
            <p className={`mb-3 flex items-center gap-2 ${labelCls}`}>
              <Mic2 className="h-4 w-4" />{t("translate.step3")}
            </p>
            {voicesLoading ? (
              <div className={`flex items-center gap-2 text-sm ${muted}`}>
                <Loader2 className="h-4 w-4 animate-spin" />{t("translate.loadingVoices")}
              </div>
            ) : voicesFailed && voices.length === 0 ? (
              <div data-testid="world-translator-voices-error">
                <p className="text-sm text-red-300">{t("translate.voicesLoadError")}</p>
                <button type="button" onClick={() => setVoicesNonce((n) => n + 1)}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3.5 py-1.5 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10 bdv-touch-target">
                  {t("translate.voicesRetry")}
                </button>
              </div>
            ) : voices.length === 0 ? (
              <p className={`text-sm ${muted}`}>{t("translate.noVoices")}</p>
            ) : (
              <>
                {voicesFailed && (
                  <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-red-300" data-testid="world-translator-voices-reload-error">
                    {t("translate.voicesLoadError")}
                    <button type="button" onClick={() => setVoicesNonce((n) => n + 1)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3 py-1 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10 bdv-touch-target">
                      {t("translate.voicesRetry")}
                    </button>
                  </p>
                )}
                <div className="grid gap-2 sm:grid-cols-2">
                  {voices.slice(0, 8).map((v) => (
                    <button
                      key={v.voice_id}
                      type="button"
                      onClick={() => setVoiceId(v.voice_id)}
                      className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-left text-sm transition bdv-touch-target ${
                        voiceId === v.voice_id
                          ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                          : isLight ? "border-[#C9A84C]/30 bg-white/60 text-[#6B5B36] hover:border-[#C9A84C]/60" : "border-white/10 bg-black/40 text-white/65 hover:border-white/25"
                      }`}
                    >
                      <span className="font-medium">{v.name ?? v.voice_id}</span>
                      {v.preview_url && (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => { e.stopPropagation(); toggleVoicePreview(v); }}
                          onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); toggleVoicePreview(v); } }}
                          className="rounded-full p-1.5 text-white/50 hover:bg-white/10 hover:text-white"
                          aria-label={t("translate.previewVoiceAria", { name: v.name ?? t("translate.voiceFallback") })}
                        >
                          {previewing === v.voice_id ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Play className="h-4 w-4" />
                          )}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}
            <p className={`mt-3 text-xs ${muted}`}>{t("translate.voiceNote")}</p>
          </div>

          {/* ── Cost + CTA ── */}
          <div className={blockCls}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className={`text-sm ${muted}`}>
                <div>
                  <span className={`font-semibold ${strong}`}>{t("translate.billableMinutes", { n: estimate.billableMinutes })}</span>
                  {" × "}
                  <span className={`font-semibold ${strong}`}>{t("translate.languageCount", { n: selectedLangs.length })}</span>
                  {t("translate.perMinuteCost")}
                </div>
                <div className="mt-1 text-xs">{t("translate.srtFree")}</div>
              </div>
              <div className="text-right">
                <div className="text-3xl font-black text-amber-300">{estimate.credits}</div>
                <div className={`text-xs uppercase tracking-widest ${muted}`}>{t("translate.creditsLabel")}</div>
              </div>
            </div>
            <button type="button" onClick={() => void startTranslation()} disabled={translating || !videoFile}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#d4af37] px-5 py-2.5 text-sm font-black text-black transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-50 bdv-touch-target">
              {translating ? (
                <><Loader2 className="h-4 w-4 animate-spin" />{t("translate.translating")}</>
              ) : (
                <><Languages className="h-4 w-4" /> {t("translate.translateButton", { credits: estimate.credits })}</>
              )}
            </button>
            {error && (
              <p className="mt-3 flex items-center gap-2 text-sm text-red-300">
                <AlertTriangle className="h-4 w-4 shrink-0" /> {error}
              </p>
            )}
            {outOfCredits && <div className="mt-3"><OutOfCredits /></div>}
          </div>

          {/* ── Job progress ── */}
          {(translating || job) && job && (
            <div className={blockCls}>
              <p className={`mb-4 flex items-center gap-2 text-sm font-black uppercase tracking-wider ${strong}`}>
                {job.status === "processing" || job.status === "queued" ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : job.status === "done" ? (
                  <Check className="h-5 w-5 text-green-400" />
                ) : (
                  <AlertTriangle className="h-5 w-5 text-red-400" />
                )}
                {job.status === "done"
                  ? t("translate.jobDone")
                  : job.status === "failed"
                    ? t("translate.jobFailed")
                    : t("translate.jobWorking")}
              </p>
              {job.error && <p className="mb-4 text-sm text-red-300">{job.error}</p>}

              <div className="grid gap-4 md:grid-cols-2">
                {job.outputs.map((out) => (
                  <div key={out.language} className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-white/60" : "border-white/10 bg-black/40"}`}>
                    <div className="mb-2 flex items-center justify-between">
                      <span className={`font-bold ${strong}`}>{out.label}</span>
                      {out.videoUrl ? (
                        <span className="flex items-center gap-1 text-xs text-green-400">
                          <Check className="h-3.5 w-3.5" />{t("translate.outputDone")}</span>
                      ) : out.error ? (
                        <span className="text-xs text-red-300">{t("translate.outputFailed")}</span>
                      ) : (
                        <span className="flex items-center gap-1 text-xs text-amber-300">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />{t("translate.outputWorking")}</span>
                      )}
                    </div>
                    {out.videoUrl && (
                      <video src={out.videoUrl} controls className="mb-3 w-full rounded-lg border border-white/10" />
                    )}
                    {out.error && !out.videoUrl && (
                      <p className="mb-3 text-xs text-red-300/80">{out.error}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {out.videoUrl && (
                        <a
                          href={out.videoUrl}
                          download={`dubbed-${out.language}.mp4`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-400/20"
                        >
                          <Download className="h-3.5 w-3.5" />{t("translate.videoDownload")}</a>
                      )}
                      {out.srtUrl && (
                        <a
                          href={out.srtUrl}
                          download={`subtitles-${out.language}.srt`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white/70 transition hover:bg-white/10 hover:text-white"
                        >
                          <FileText className="h-3.5 w-3.5" />{t("translate.srtDownload")}</a>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {parts.failed.length > 0 && parts.done.length > 0 && (
                <p className={`mt-4 text-xs ${muted}`}>
                  {t("translate.partialFail", { count: parts.failed.length })}
                </p>
              )}
              <p className={`mt-2 flex items-center gap-1.5 text-xs ${muted}`}>
                <Globe className="h-3.5 w-3.5" />{t("worldTranslatorBench.addedToProject")}
              </p>

              {(job.status === "done" || job.status === "failed") && (
                <button
                  type="button"
                  onClick={reset}
                  className={`mt-6 inline-flex items-center gap-2 rounded-full border px-5 py-2.5 text-sm font-semibold transition bdv-touch-target ${isLight ? "border-[#C9A84C]/50 text-[#7A5A12] hover:border-[#C9A84C]" : "border-white/15 text-white/70 hover:border-white/30 hover:text-white"}`}
                >
                  <RefreshCw className="h-4 w-4" />{t("translate.translateAnother")}</button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
