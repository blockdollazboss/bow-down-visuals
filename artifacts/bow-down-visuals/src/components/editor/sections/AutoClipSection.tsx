import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useRef, useState } from "react";
import { EditorSettings, getClipEdit } from "@/lib/editor-settings";
import {
  pollExportJob,
  EXPORT_POLL_LOST_CONTACT_CODE,
  EXPORT_POLL_TIMEOUT_CODE,
  EXPORT_POLL_UNKNOWN_STATUS_CODE,
} from "@/lib/export-job-poll";

import { useConfirmedApi, type FetchImpl } from "@/hooks/use-confirmed-api";
import { useCreditConfirm } from "@/contexts/CreditConfirmContext";
import { useHubProject } from "@/lib/hub-project";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Scissors, Loader2, Download, RotateCcw, X } from "lucide-react";

/* True when a clip's export outcome is UNKNOWN (the poller lost contact,
   timed out, or got an answer it cannot follow) — the render may still
   finish server-side, so these must never get a "not charged" promise. */
function isUnknownOutcomeCode(code?: string): boolean {
  return (
    code === EXPORT_POLL_LOST_CONTACT_CODE ||
    code === EXPORT_POLL_TIMEOUT_CODE ||
    code === EXPORT_POLL_UNKNOWN_STATUS_CODE ||
    (code?.startsWith("http_") ?? false)
  );
}

/* ── AutoClipSection ───────────────────────────────────────────────
   The content creator's cheat code for distribution: turn a finished
   music video into N vertical promo clips in one tap.

   How it works: picks N ranges spread across the timeline (snapped to
   scene boundaries), then renders each through the SAME export pipeline
   as a full export — captions, transitions, overlays, effects, branding,
   and audio settings all carry over. Only the aspect ratio is forced to
   9:16 vertical for TikTok / Reels / Shorts.

   Range picking is simple timeline math, not content analysis: it does
   not detect speech, hooks, faces, or "viral moments". ── */

interface SceneData {
  id: string;
  demoClipUrl?: string | null;
  startSec?: number;
  endSec?: number;
}

interface AutoClipSectionProps {
  scenes: SceneData[];
  settings: EditorSettings;
  projectId: string;
  projectDurationSec: number;
  audioUrl: string | null;
  getAccessToken: () => Promise<string | null>;
}

interface ClipJob {
  id: number;
  startSec: number;
  endSec: number;
  label: string;
  status: "pending" | "rendering" | "done" | "error";
  url?: string;
  error?: string;
  errorCode?: string;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/* Spread N ranges across the timeline, snapping each start to the nearest
   scene boundary (within 5s) so clips cut cleanly instead of mid-shot. */
function pickClipRanges(
  scenes: SceneData[],
  durationSec: number,
  count: number,
  clipLenSec: number
): { startSec: number; endSec: number }[] {
  const boundaries: number[] = [0];
  for (const s of scenes) {
    if (typeof s.startSec === "number" && s.startSec > 0) boundaries.push(s.startSec);
    if (typeof s.endSec === "number" && s.endSec < durationSec) boundaries.push(s.endSec);
  }
  boundaries.sort((a, b) => a - b);

  const ranges: { startSec: number; endSec: number }[] = [];
  for (let i = 0; i < count; i++) {
    const windowStart = (durationSec * (i + 0.5)) / count - clipLenSec / 2;
    const clamped = Math.max(0, Math.min(durationSec - clipLenSec, windowStart));
    let best = clamped;
    let bestDist = 5;
    for (const b of boundaries) {
      const d = Math.abs(b - clamped);
      if (d < bestDist && b + clipLenSec <= durationSec) {
        best = b;
        bestDist = d;
      }
    }
    ranges.push({
      startSec: Math.round(best * 10) / 10,
      endSec: Math.round((best + clipLenSec) * 10) / 10,
    });
  }
  return ranges;
}

export function AutoClipSection({
  scenes,
  settings,
  projectId,
  projectDurationSec,
  audioUrl,
  getAccessToken,
}: AutoClipSectionProps) {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const { confirmSpend } = useCreditConfirm();
  const { addAsset } = useHubProject();
  const [clipCount, setClipCount] = useState(3);
  const [clipLen, setClipLen] = useState(15);
  const [jobs, setJobs] = useState<ClipJob[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const cancelRef = useRef(false);

  const readyScenes = scenes.filter((s) => s.demoClipUrl);
  const hasContent = readyScenes.length > 0 && projectDurationSec > 0;
  // Don't offer clip lengths longer than the video itself
  const effectiveClipLen = Math.min(clipLen, Math.floor(projectDurationSec));

  const captions = settings.captions;
  const captionExportMode = (settings.export.captionExportMode as string) ?? "burn";

  async function renderOne(job: ClipJob, fetchImpl: FetchImpl = fetch): Promise<string> {
    const token = await getAccessToken();
    const clipUrls = readyScenes.map((s) => s.demoClipUrl!);
    const timelineOrder = readyScenes.map((s) => s.id);
    const hasAudio = !!audioUrl;
    const va = settings.musicStudio.videoAudio;

    const res = await fetchImpl("/api/export-final-video", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        projectId,
        clipUrls,
        audioUrl: hasAudio ? audioUrl : null,
        timelineOrder,
        testMode: false,
        aspectRatio: "9:16", // vertical for TikTok/Reels/Shorts
        fadeAudioInSec: hasAudio ? va.fadeIn ?? 0 : 0,
        fadeAudioOutSec: hasAudio ? va.fadeOut ?? 0 : 0,
        loopAudio: hasAudio ? va.loopAudio ?? false : false,
        audioStartSec: hasAudio ? va.startSec ?? 0 : 0,
        matchVideoLength: false,
        addWatermark: settings.watermarkIncludeInExport,
        customWatermarkUrl: settings.watermarkIncludeInExport ? settings.export.customWatermarkUrl ?? null : null,
        watermarkPosition: settings.watermarkPosition ?? "bottom-right",
        watermarkSize: settings.watermarkSize ?? "medium",
        watermarkMargin: settings.watermarkMargin ?? 16,
        captions: captionExportMode === "burn" && captions && captions.mode !== "none" ? captions : null,
        captionExportMode,
        branding: settings.branding ?? null,
        exportRangeStart: job.startSec,
        exportRangeEnd: job.endSec,
        clipTransitions: readyScenes.map((s) => {
          const clip = getClipEdit(settings, s.id);
          if (!clip.transition || clip.transition === "Cut") return null;
          return { type: clip.transition, duration: clip.transitionDuration ?? 1.0 };
        }),
        effects: settings.effects?.length ? settings.effects : null,
        overlayItems: settings.overlayItems?.length ? settings.overlayItems : null,
        overlayEffects: settings.overlays?.length ? settings.overlays : null,
        overlayEffectIntensity: settings.overlayIntensity ?? null,
        fitMode: settings.export.fitMode ?? "fill",
      }),
      signal: AbortSignal.timeout(60 * 1000),
    });
    if (!res) throw new Error(t("autoClipSection.errExportCancelled")); // user cancelled the credit confirmation
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(apiErrorMessage(body, t("autoClipSection.errExportFailed")));
    }
    // Exports render as background jobs (202 { jobId }); poll until done.
    const accepted = (await res.json()) as { jobId?: string; url?: string };
    if (!accepted.url && !accepted.jobId) throw new Error(t("autoClipSection.errNoJobId"));
    const data = accepted.url ? accepted : await pollExportJob({ jobId: accepted.jobId!, getAccessToken });
    if (!data.url) throw new Error(t("autoClipSection.errNoUrl"));
    return data.url as string;
  }

  async function runAutoClip() {
    if (!hasContent || isRunning) return;
    const ranges = pickClipRanges(readyScenes, projectDurationSec, clipCount, effectiveClipLen);
    if (ranges.length === 0) return;
    // One confirmation for the whole batch (400 Visual Bucs per clip export)
    const okToSpend = await confirmSpend({
      cost: ranges.length * 400,
      feature: t(ranges.length === 1 ? "autoClipSection.confirmFeatureOne" : "autoClipSection.confirmFeatureOther", { count: ranges.length }),
      details: t("autoClipSection.confirmDetails"),
    });
    if (!okToSpend) return;
    const skipConfirmFetch: FetchImpl = (url, init) =>
      confirmedFetch(url, { ...init, skipConfirm: true });
    cancelRef.current = false;
    const initial: ClipJob[] = ranges.map((r, i) => ({
      id: i,
      startSec: r.startSec,
      endSec: r.endSec,
      label: t("autoClipSection.clipLabel", { n: i + 1, start: formatTime(r.startSec), end: formatTime(r.endSec) }),
      status: "pending" as const,
    }));
    setJobs(initial);
    setIsRunning(true);

    // Render sequentially to avoid hammering the backend
    for (let i = 0; i < initial.length; i++) {
      if (cancelRef.current) break;
      setJobs((prev) => prev.map((j) => (j.id === i ? { ...j, status: "rendering" } : j)));
      try {
        const url = await renderOne(initial[i]!, skipConfirmFetch);
        setJobs((prev) => prev.map((j) => (j.id === i ? { ...j, status: "done", url } : j)));
        addAsset({
          kind: "clip",
          url,
          label: initial[i]!.label,
          detail: t("autoClipSection.assetDetail"),
        });
      } catch (e) {
        setJobs((prev) =>
          prev.map((j) =>
            j.id === i
              ? {
                  ...j,
                  status: "error",
                  error: plainErrorText(e, t("autoClipSection.failed")),
                  errorCode: (e as { code?: string }).code,
                }
              : j
          )
        );
      }
    }
    setIsRunning(false);
  }

  async function retryJob(id: number) {
    const job = jobs.find((j) => j.id === id);
    if (!job || isRunning) return;
    setJobs((prev) =>
      prev.map((j) => (j.id === id ? { ...j, status: "rendering", error: undefined, errorCode: undefined } : j))
    );
    try {
      const url = await renderOne(job);
      setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, status: "done", url } : j)));
    } catch (e) {
      setJobs((prev) =>
        prev.map((j) =>
          j.id === id
            ? {
                ...j,
                status: "error",
                error: plainErrorText(e, t("autoClipSection.failed")),
                errorCode: (e as { code?: string }).code,
              }
            : j
        )
      );
    }
  }

  function cancelAll() {
    cancelRef.current = true;
    setIsRunning(false);
    setJobs((prev) => prev.map((j) => (j.status === "pending" ? { ...j, status: "error", error: "Cancelled" } : j)));
  }

  const doneCount = jobs.filter((j) => j.status === "done").length;
  /* Failure-UX (orphan-wave export-poll-stop): a failed clip gets the same
     honest split as the main export panel — terminal failures were not
     charged (the rail releases the hold in full); unknown outcomes get no
     such promise, just the wait-before-retry warning. */
  const anyFailedClip = jobs.some(
    (j) => j.status === "error" && j.error !== "Cancelled" && !isUnknownOutcomeCode(j.errorCode)
  );
  const anyUnknownClip = jobs.some(
    (j) => j.status === "error" && j.error !== "Cancelled" && isUnknownOutcomeCode(j.errorCode)
  );

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4">
      <div className="flex items-center gap-2 mb-1">
        <Scissors className="w-4 h-4 text-[#C9A84C]" />
        <h3 className="text-white font-bold text-sm">{t("autoClipSection.title")}</h3>
        <span className="text-[9px] font-black uppercase tracking-widest text-[#C9A84C] bg-[#C9A84C]/15 rounded px-1.5 py-0.5">
          {t("autoClipSection.badge")}
        </span>
      </div>
      <p className="text-white/45 text-xs mb-3">
        {t("autoClipSection.intro")}
      </p>

      {!hasContent ? (
        <p className="text-white/40 text-xs">{t("autoClipSection.emptyNote")}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-3 mb-3">
            <div>
              <span className="text-[11px] text-white/45 font-medium block mb-1.5">{t("autoClipSection.countLabel")}</span>
              <div className="flex gap-1.5">
                {[3, 5, 10].map((n) => (
                  <button aria-pressed={clipCount === n}
                    key={n}
                    onClick={() => setClipCount(n)}
                    disabled={isRunning}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      clipCount === n
                        ? "bg-[#C9A84C]/20 text-[#C9A84C] border border-[#C9A84C]/40"
                        : "bg-white/[0.04] text-white/50 border border-white/[0.08] hover:text-white/75"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="text-[11px] text-white/45 font-medium block mb-1.5">{t("autoClipSection.lengthLabel")}</span>
              <div className="flex gap-1.5">
                {[15, 30, 60].map((n) => (
                  <button aria-pressed={clipLen === n}
                    key={n}
                    onClick={() => setClipLen(n)}
                    disabled={isRunning || n > projectDurationSec}
                    title={n > projectDurationSec ? t("autoClipSection.longerThanVideo") : undefined}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors disabled:opacity-30 ${
                      clipLen === n
                        ? "bg-[#C9A84C]/20 text-[#C9A84C] border border-[#C9A84C]/40"
                        : "bg-white/[0.04] text-white/50 border border-white/[0.08] hover:text-white/75"
                    }`}
                  >
                    {n}s
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex gap-2">
            <Button
              onClick={runAutoClip}
              disabled={isRunning}
              className="flex-1 bg-[#C9A84C] hover:bg-[#b8963f] text-black font-bold text-xs"
            >
              {isRunning ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  {t("autoClipSection.cuttingProgress", { done: doneCount, total: jobs.length || clipCount })}
                </>
              ) : (
                <>
                  <Scissors className="w-3.5 h-3.5 mr-1.5" />
                  {t("autoClipSection.generateBtn", { count: clipCount })}
                </>
              )}
            </Button>
            {isRunning && (
              <Button onClick={cancelAll} variant="outline" size="sm" className="border-white/15 text-white/60 text-xs">
                <X className="w-3.5 h-3.5 mr-1" /> {t("common.cancel")}
              </Button>
            )}
          </div>

          {jobs.length > 0 && (
            <div className="mt-3 space-y-1.5">
              {jobs.map((j) => (
                <div
                  key={j.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.08]"
                >
                  <span className="text-white/70 text-xs">{j.label}</span>
                  {j.status === "pending" && <span className="text-white/40 text-[11px]">{t("autoClipSection.queued")}</span>}
                  {j.status === "rendering" && (
                    <span className="text-[#C9A84C] text-[11px] flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" /> {t("autoClipSection.cutting")}
                    </span>
                  )}
                  {j.status === "done" && j.url && (
                    <a
                      href={j.url}
                      download
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-bold text-black bg-[#C9A84C] hover:bg-[#b8963f] rounded-lg px-2.5 py-1 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" /> {t("common.download")}
                    </a>
                  )}
                  {j.status === "error" && (
                    <span className="flex items-center gap-1.5">
                      <span className="text-red-300/80 text-[11px]" title={j.error}>{t("autoClipSection.failed")}</span>
                      {j.error !== "Cancelled" && (
                        <button
                          onClick={() => retryJob(j.id)}
                          className="text-[11px] text-white/50 hover:text-white/80 flex items-center gap-1"
                          title={t("autoClipSection.retryTitle")}
                        >
                          <RotateCcw className="w-3 h-3" /> {t("autoClipSection.retry")}
                        </button>
                      )}
                    </span>
                  )}
                </div>
              ))}
              {anyFailedClip && (
                <p className="text-red-300/80 text-[11px] leading-relaxed px-1" data-testid="autoclip-failure-charge-note">
                  {t("autoClipSection.failureChargeNote")}
                </p>
              )}
              {anyUnknownClip && (
                <p className="text-red-300/80 text-[11px] leading-relaxed px-1" data-testid="autoclip-failure-unknown-note">
                  {t("autoClipSection.failureUnknownNote")}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
