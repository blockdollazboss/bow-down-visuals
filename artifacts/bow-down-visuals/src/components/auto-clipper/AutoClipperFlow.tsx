import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import {
  AlertCircle, CheckCircle2, Clapperboard, Download, Film, Loader2,
  Radio, Scissors, Search, Send, Sparkles, Trash2, Upload, X,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";
import { plainErrorText } from "@/lib/api-error";
import { getCreditCost, probeMediaDurationSec } from "@/lib/credit-costs";
import { CLIPPER_UPLOAD_MAX_BYTES, uploadClipperFile } from "@/lib/clipper-upload";
import { pollExportJob } from "@/lib/export-job-poll";
import {
  AUTO_CAPTIONS_COST_VB,
  AUTO_REFRAME_COST_VB,
  CLIPPER_SCAN_STAGES,
  STREAMER_CUT_COST_PER_CLIP_VB,
  attachClipToScene,
  autoClipperScanPriceVb,
  broadcastToSource,
  burnClipperCaptions,
  clampClipperTrim,
  clipCreditDisplay,
  clipperStageIndex,
  clipperVideoRef,
  findClipperMoments,
  finishedClipCreditFields,
  formatClipperDuration,
  formatClipperTimestamp,
  getClipperCutJob,
  getClipperScan,
  getMyProfileId,
  isCutJobSettled,
  isEnergyOnlyMoment,
  listClipperBroadcasts,
  listClipperProjects,
  listClipperScans,
  listLibraryClips,
  postClipToShorts,
  reframeClipperClip,
  resolveClipperSource,
  saveClipToLibrary,
  shortsCopyPrefill,
  startClipExport,
  startClipperCuts,
  submitClipperScan,
  type ClipperBroadcast,
  type ClipperFetch,
  type ClipperMoment,
  type ClipperProject,
  type ClipperScan,
  type ClipperSource,
  type ClipperSourceKind,
  type FinishedClip,
} from "@/lib/auto-clipper";

/* ─── Auto-Clipper flow — ONE implementation, two homes ───────────────
   The /auto-clipper page and the World's AutoClipperDesk render this
   same flow (the standing World-parity rule: same rails, same prices,
   same honest labels — never a second, drifting copy). Prices come
   from the FE registry (credit-costs.ts) wherever a registry row
   exists; paid rails ride useConfirmedApi so the spend confirmation
   names the registry's own cost + feature, exactly like the rails'
   other surfaces. Free rails (resolve, find, lists, polls) ride a
   plain authed fetch and never show a confirmation.

   Honesty rules carried from the scope (§3/§5/§7/§8):
   - nothing is charged before the found-source confirmation;
   - a moment shows its quote OR its signal label, its score only
     where the API returned one — nothing is invented here;
   - subject tracking is named "Subject tracking", and a centre-crop
     fallback is labeled a centre crop, the way the rail reports it;
   - reframe is its OWN step at its own price on a finished clip —
     the reframe rail takes a whole video, it does not compose
     inside the cut rail, and this page never pretends otherwise;
   - no dead-air trim control: no rail renders a dead-air-trimmed
     video today (the chapter rails only detect), so there is no
     button for it — a dead control would be the dishonest option;
   - clips render at 720×1280; 1080×1920 comes through the export
     rail. No resolution claim above those numbers anywhere. */

type SourceTab = ClipperSourceKind;

interface MomentUi {
  picked: boolean;
  discarded: boolean;
  startSec: number;
  endSec: number;
  fromFind: boolean;
}

export function AutoClipperFlow({ variant, isLight }: { variant: "page" | "desk"; isLight: boolean }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const errCls = isLight ? "text-[#8a2f1b]" : "text-red-300";
  const cardCls = isLight
    ? "rounded-2xl border border-[#C9A84C]/40 bg-white/50"
    : "rounded-2xl border border-white/10 bg-white/5";
  const chipCls = isLight
    ? "inline-flex items-center gap-1.5 rounded-full border border-[#7A5A12]/30 px-3 py-1.5 text-xs font-bold text-[#6B5B36] transition disabled:opacity-50"
    : "inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-xs font-bold text-white/75 transition disabled:opacity-50";
  const goldBtn =
    "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100";
  const inputCls = isLight
    ? "w-full rounded-xl border border-[#7A5A12]/30 bg-white/70 px-3 py-2 text-sm text-[#2a1e07]"
    : "w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-sm text-white";

  /* Fetchers: paid rails go through the spend confirmation; free
     rails go through a plain authed fetch that strips the confirm
     overrides the shared lib may attach. */
  const plainFetch: ClipperFetch = useCallback(
    async (input, init) => {
      const { overrideCost: _oc, overrideFeature: _of, ...rest } = init ?? {};
      const headers = new Headers(rest.headers);
      const token = await getAccessToken().catch(() => null);
      if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
      return fetch(input, { ...rest, headers });
    },
    [getAccessToken],
  );
  const paidFetch: ClipperFetch = useCallback(
    async (input, init) => confirmedFetch(input, init),
    [confirmedFetch],
  );

  /* ── Sources ── */
  const [tab, setTab] = useState<SourceTab>("twitch");
  const [query, setQuery] = useState("");
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [source, setSource] = useState<ClipperSource | null>(null);

  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [broadcasts, setBroadcasts] = useState<ClipperBroadcast[] | null>(null);
  const [broadcastsError, setBroadcastsError] = useState<string | null>(null);
  const [pickingBroadcastId, setPickingBroadcastId] = useState<string | null>(null);

  const loadBroadcasts = useCallback(async () => {
    setBroadcastsError(null);
    try {
      setBroadcasts(await listClipperBroadcasts(plainFetch));
    } catch (err) {
      setBroadcastsError(plainErrorText(err, t("autoClipper.broadcastsLoadFailed")));
    }
  }, [plainFetch, t]);

  useEffect(() => {
    if (tab === "bdv-live" && broadcasts === null && !broadcastsError) void loadBroadcasts();
  }, [tab, broadcasts, broadcastsError, loadBroadcasts]);

  async function handleResolve() {
    const q = query.trim();
    if (!q || (tab !== "twitch" && tab !== "youtube")) return;
    setResolving(true);
    setResolveError(null);
    try {
      setSource(await resolveClipperSource(plainFetch, tab, q));
    } catch (err) {
      setSource(null);
      setResolveError(plainErrorText(err, t("autoClipper.resolveFailed")));
    } finally {
      setResolving(false);
    }
  }

  async function handleFile(file: File) {
    setUploadError(null);
    if (file.size > CLIPPER_UPLOAD_MAX_BYTES) {
      setUploadError(t("autoClipper.uploadTooBig"));
      return;
    }
    const durationSec = await probeMediaDurationSec(file).catch(() => null);
    if (!durationSec) {
      setUploadError(t("autoClipper.uploadDurationUnknown"));
      return;
    }
    setUploadPct(0);
    try {
      const result = await uploadClipperFile(file, {
        onProgress: (fraction) => setUploadPct(Math.round(fraction * 100)),
      });
      setSource({
        kind: "upload",
        sourceUrl: null,
        title: file.name,
        creatorName: null,
        durationSec,
        thumbnailUrl: null,
        storageRef: result.storageRef,
      });
    } catch (err) {
      setUploadError(plainErrorText(err, t("autoClipper.uploadFailed")));
    } finally {
      setUploadPct(null);
    }
  }

  async function handlePickBroadcast(b: ClipperBroadcast) {
    setPickingBroadcastId(b.id);
    setResolveError(null);
    try {
      setSource(await broadcastToSource(plainFetch, b));
    } catch (err) {
      setResolveError(plainErrorText(err, t("autoClipper.broadcastLoadFailed")));
    } finally {
      setPickingBroadcastId(null);
    }
  }

  /* ── Scans ── */
  const [scans, setScans] = useState<ClipperScan[]>([]);
  const [scansError, setScansError] = useState<string | null>(null);
  const [activeScanId, setActiveScanId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const sourcesByScanRef = useRef(new Map<string, ClipperSource>());

  const loadScans = useCallback(async () => {
    try {
      const list = await listClipperScans(plainFetch);
      setScans(list);
      setScansError(null);
      setActiveScanId((prev) => prev ?? list[0]?.id ?? null);
    } catch (err) {
      setScansError(plainErrorText(err, t("autoClipper.scansLoadFailed")));
    }
  }, [plainFetch, t]);

  useEffect(() => {
    void loadScans();
  }, [loadScans]);

  const activeScan = useMemo(
    () => scans.find((s) => s.id === activeScanId) ?? null,
    [scans, activeScanId],
  );
  const anyRunning = scans.some((s) => s.status === "running");

  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => {
      void (async () => {
        for (const s of scans.filter((x) => x.status === "running")) {
          try {
            const fresh = await getClipperScan(plainFetch, s.id);
            if (fresh) setScans((prev) => prev.map((p) => (p.id === fresh.id ? fresh : p)));
          } catch {
            /* a missed poll is not a failed scan — the next tick retries */
          }
        }
      })();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [anyRunning, scans, plainFetch]);

  async function handleSubmitScan() {
    if (!source || !source.durationSec || source.durationSec <= 0) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await submitClipperScan(paidFetch, source);
      if (result === null) return; // confirmation declined — nothing charged
      sourcesByScanRef.current.set(result.scanId, source);
      setActiveScanId(result.scanId);
      await loadScans();
      setActiveScanId(result.scanId);
    } catch (err) {
      setSubmitError(plainErrorText(err, t("autoClipper.scanStartFailed")));
    } finally {
      setSubmitting(false);
    }
  }

  /* ── Moments ── */
  const [momentUi, setMomentUi] = useState<Record<string, MomentUi>>({});
  const [findText, setFindText] = useState("");
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [findNotFound, setFindNotFound] = useState(false);
  const [findMoments, setFindMoments] = useState<ClipperMoment[]>([]);

  useEffect(() => {
    setFindMoments([]);
    setFindNotFound(false);
    setFindError(null);
    setFindText("");
  }, [activeScanId]);

  const uiFor = useCallback(
    (m: ClipperMoment, fromFind: boolean): MomentUi => {
      const key = `${activeScanId ?? ""}:${m.id}:${fromFind ? "find" : "scan"}`;
      return (
        momentUi[key] ?? {
          picked: false,
          discarded: false,
          ...clampClipperTrim(m.startSec, m.endSec, activeScan?.source.durationSec ?? m.endSec),
          fromFind,
        }
      );
    },
    [momentUi, activeScanId, activeScan],
  );
  const setUiFor = useCallback(
    (m: ClipperMoment, fromFind: boolean, patch: Partial<MomentUi>) => {
      const key = `${activeScanId ?? ""}:${m.id}:${fromFind ? "find" : "scan"}`;
      setMomentUi((prev) => {
        const base =
          prev[key] ??
          ({
            picked: false,
            discarded: false,
            ...clampClipperTrim(m.startSec, m.endSec, activeScan?.source.durationSec ?? m.endSec),
            fromFind,
          } as MomentUi);
        return { ...prev, [key]: { ...base, ...patch } };
      });
    },
    [activeScanId, activeScan],
  );

  async function handleFind() {
    if (!activeScan || !findText.trim()) return;
    setFinding(true);
    setFindError(null);
    setFindNotFound(false);
    try {
      const result = await findClipperMoments(plainFetch, activeScan.id, findText.trim());
      if (result.notFound) {
        setFindNotFound(true);
      } else {
        setFindMoments((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...result.matches.filter((m) => !seen.has(m.id))];
        });
      }
    } catch (err) {
      /* A still-running scan answers 409 with its own copy — the
         server's words surface here verbatim. */
      setFindError(plainErrorText(err, t("autoClipper.findFailed")));
    } finally {
      setFinding(false);
    }
  }

  /* ── Cut + finish ── */
  const [cutting, setCutting] = useState(false);
  const [cutError, setCutError] = useState<string | null>(null);
  const [cutNote, setCutNote] = useState<string | null>(null);
  const [finished, setFinished] = useState<FinishedClip[]>([]);
  const [library, setLibrary] = useState<FinishedClip[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);

  const loadLibrary = useCallback(async () => {
    try {
      setLibrary(await listLibraryClips(plainFetch));
      setLibraryError(null);
    } catch (err) {
      setLibraryError(plainErrorText(err, t("autoClipper.libraryLoadFailed")));
    }
  }, [plainFetch, t]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const pickedMoments = useMemo(() => {
    if (!activeScan) return [];
    const all: Array<{ m: ClipperMoment; fromFind: boolean }> = [
      ...activeScan.moments.map((m) => ({ m, fromFind: false })),
      ...findMoments.map((m) => ({ m, fromFind: true })),
    ];
    return all
      .map(({ m, fromFind }) => ({ m, ui: uiFor(m, fromFind) }))
      .filter(({ ui }) => ui.picked && !ui.discarded)
      .map(({ m, ui }) => ({ ...m, startSec: ui.startSec, endSec: ui.endSec }));
  }, [activeScan, findMoments, uiFor]);

  async function pollCutJobs(jobIds: string[]) {
    const pending = new Set(jobIds);
    const deadline = Date.now() + 15 * 60_000;
    while (pending.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000));
      for (const jobId of [...pending]) {
        try {
          const job = await getClipperCutJob(plainFetch, jobId);
          if (!isCutJobSettled(job.status)) continue;
          pending.delete(jobId);
          if (job.status === "failed") {
            setCutError(plainErrorText(job.error, t("autoClipper.cutFailedRefunded")));
            continue;
          }
          /* Step 6: the finished clip's credit is the one the SERVER
             stamped on the cut job from the scan record — not this
             page's scan view. Unknown (external, uncaptured) rides
             as its own honest state. */
          const creditFields = finishedClipCreditFields(job.sourceCredit);
          for (const [i, c] of job.clips.entries()) {
            if (!c.outputUrl) continue;
            const clip: FinishedClip = {
              id: `${jobId}-${i}`,
              title: c.title || t("autoClipper.untitledClip"),
              videoUrl: c.outputUrl,
              videoRef: c.outputRef ?? c.outputUrl,
              thumbnailUrl: null,
              durationSec: Math.round(c.endSec - c.startSec),
              projectId: null,
              ...creditFields,
            };
            setFinished((prev) => (prev.some((p) => p.id === clip.id) ? prev : [...prev, clip]));
            /* Land it in the member's library (the my-clips data) —
               best-effort: the clip card above is real either way,
               and a failed save says so plainly. */
            void saveClipToLibrary(plainFetch, {
              title: clip.title,
              videoUrl: c.outputRef ?? c.outputUrl,
            })
              .then(() => void loadLibrary())
              .catch(() => setCutNote(t("autoClipper.librarySaveFailed")));
          }
        } catch {
          /* a missed poll is not a failed cut — keep polling */
        }
      }
    }
    if (pending.size > 0) setCutNote(t("autoClipper.cutStillRunning"));
  }

  async function handleCut() {
    if (!activeScan || pickedMoments.length === 0) return;
    const videoRef = clipperVideoRef(activeScan, sourcesByScanRef.current.get(activeScan.id) ?? null);
    if (!videoRef) {
      setCutError(t("autoClipper.cutNeedsSource"));
      return;
    }
    setCutting(true);
    setCutError(null);
    setCutNote(null);
    try {
      /* Step 6: the scan id rides the cut so the server stamps the
         job with the scan record's own credit. */
      const jobIds = await startClipperCuts(paidFetch, videoRef, pickedMoments, activeScan.id);
      if (jobIds === null) return; // declined — nothing charged
      setCutNote(t("autoClipper.cutStarted"));
      void pollCutJobs(jobIds);
    } catch (err) {
      setCutError(plainErrorText(err, t("autoClipper.cutStartFailed")));
    } finally {
      setCutting(false);
    }
  }

  const scanPrice = source?.durationSec ? autoClipperScanPriceVb(source.durationSec) : null;
  const scanRegistry = getCreditCost("/api/auto-clipper/scans");
  const cutRegistry = getCreditCost("/api/streamer-clips/cut");
  const reframeRegistry = getCreditCost("/api/auto-reframe");
  const captionsRegistry = getCreditCost("/api/auto-captions");

  const statusLabel = (status: ClipperScan["status"]): string => {
    switch (status) {
      case "running": return t("autoClipper.statusRunning");
      case "ready": return t("autoClipper.statusReady");
      case "empty": return t("autoClipper.statusEmpty");
      default: return t("autoClipper.statusFailed");
    }
  };

  const stageLabel = (key: string): string => {
    switch (key) {
      case "fetching-audio": return t("autoClipper.stageFetching");
      case "transcribing": return t("autoClipper.stageTranscribing");
      case "energy": return t("autoClipper.stageEnergy");
      case "scoring": return t("autoClipper.stageScoring");
      default: return t("autoClipper.stageReady");
    }
  };

  const tabs: Array<{ key: SourceTab; label: string; icon: typeof Radio }> = [
    { key: "twitch", label: t("autoClipper.sourceTwitch"), icon: Radio },
    { key: "youtube", label: t("autoClipper.sourceYoutube"), icon: Film },
    { key: "upload", label: t("autoClipper.sourceUpload"), icon: Upload },
    { key: "bdv-live", label: t("autoClipper.sourceBroadcasts"), icon: Clapperboard },
  ];

  return (
    <div className="space-y-5" data-testid={variant === "desk" ? "world-auto-clipper-desk" : "auto-clipper-page"}>
      {variant === "page" && (
        <div>
          <h1 className={`text-2xl font-black ${strong}`}>{t("autoClipper.pageTitle")}</h1>
          <p className={`mt-1 text-sm ${muted}`}>{t("autoClipper.pageDescription")}</p>
        </div>
      )}

      {/* ── 1. Give it a stream ── */}
      <section className={cardCls} aria-label={t("autoClipper.giveItStream")}>
        <div className="p-4 space-y-3">
          <h2 className={`text-sm font-black uppercase tracking-wide ${strong}`}>{t("autoClipper.giveItStream")}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="tablist">
            {tabs.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                data-testid={`auto-clipper-source-${key}`}
                onClick={() => { setTab(key); setSource(null); setResolveError(null); }}
                className={`${chipCls} justify-start ${tab === key ? "border-[#d4af37] text-[#d4af37]" : ""}`}
              >
                <Icon className="h-4 w-4 shrink-0" /> {label}
              </button>
            ))}
          </div>
          <p className={`text-xs ${muted}`}>{t("autoClipper.reusedContentLine")}</p>

          {(tab === "twitch" || tab === "youtube") && (
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                className={inputCls}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tab === "twitch" ? t("autoClipper.twitchPlaceholder") : t("autoClipper.youtubePlaceholder")}
                aria-label={tab === "twitch" ? t("autoClipper.sourceTwitch") : t("autoClipper.sourceYoutube")}
              />
              <button type="button" className={goldBtn} disabled={resolving || !query.trim()} onClick={() => void handleResolve()}>
                {resolving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                {t("autoClipper.findSource")}
              </button>
            </div>
          )}

          {tab === "upload" && (
            <div className="space-y-2">
              <p className={`text-xs ${muted}`}>{t("autoClipper.uploadCeiling")}</p>
              <input
                ref={fileRef}
                type="file"
                accept="video/*"
                className="hidden"
                aria-label={t("autoClipper.sourceUpload")}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                  e.target.value = "";
                }}
              />
              <button type="button" className={goldBtn} disabled={uploadPct !== null} onClick={() => fileRef.current?.click()}>
                {uploadPct !== null ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {uploadPct !== null ? t("autoClipper.uploading", { pct: uploadPct }) : t("autoClipper.pickVideoFile")}
              </button>
              {uploadPct !== null && (
                <div className="h-2 rounded-full bg-white/10 overflow-hidden" role="progressbar" aria-valuenow={uploadPct} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-full bg-[#d4af37]" style={{ width: `${uploadPct}%` }} />
                </div>
              )}
              {uploadError && <p className={`text-xs ${errCls}`}>{uploadError}</p>}
            </div>
          )}

          {tab === "bdv-live" && (
            <div className="space-y-2">
              {broadcasts === null && !broadcastsError && (
                <p className={`text-xs ${muted}`}><Loader2 className="inline h-3.5 w-3.5 animate-spin" /> {t("autoClipper.broadcastsLoading")}</p>
              )}
              {broadcastsError && (
                <div className="space-y-2">
                  <p className={`text-xs ${errCls}`}>{broadcastsError}</p>
                  <button type="button" className={chipCls} onClick={() => { setBroadcasts(null); void loadBroadcasts(); }}>
                    {t("autoClipper.tryAgain")}
                  </button>
                </div>
              )}
              {broadcasts !== null && broadcasts.length === 0 && (
                <p className={`text-xs ${muted}`}>{t("autoClipper.broadcastsEmpty")}</p>
              )}
              {(broadcasts ?? []).map((b) => (
                <div key={b.id} className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className={`truncate text-sm font-bold ${strong}`}>{b.title || t("autoClipper.untitledStream")}</p>
                    <p className={`text-xs ${muted}`}>
                      {b.hasVod
                        ? `${t("autoClipper.recordingSaved")}${b.durationSec ? ` · ${formatClipperDuration(b.durationSec)}` : ""}`
                        : t("autoClipper.recordingNotSaved")}
                    </p>
                  </div>
                  <button
                    type="button"
                    className={chipCls}
                    disabled={!b.hasVod || pickingBroadcastId === b.id}
                    onClick={() => void handlePickBroadcast(b)}
                  >
                    {pickingBroadcastId === b.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {t("autoClipper.useThisStream")}
                  </button>
                </div>
              ))}
            </div>
          )}
          {resolveError && <p className={`text-xs ${errCls}`}>{resolveError}</p>}
        </div>
      </section>

      {/* ── 2. Confirm the source ── */}
      {source && (
        <section className={cardCls} aria-label={t("autoClipper.confirmSource")}>
          <div className="p-4 space-y-3">
            <h2 className={`text-sm font-black uppercase tracking-wide ${strong}`}>{t("autoClipper.confirmSource")}</h2>
            <div className="flex gap-3">
              {source.thumbnailUrl && (
                <img src={source.thumbnailUrl} alt="" className="h-20 w-32 shrink-0 rounded-lg object-cover" />
              )}
              <div className="min-w-0 space-y-1">
                <p className={`text-sm font-bold ${strong}`}>{source.title}</p>
                <p className={`text-xs ${muted}`}>
                  {source.creatorName ?? t("autoClipper.sourceUnknown")}
                  {source.durationSec ? ` · ${formatClipperDuration(source.durationSec)}` : ""}
                </p>
                {source.durationSec ? (
                  <p className={`text-xs ${muted}`}>
                    {t("autoClipper.scanPriceLine", { price: scanPrice ?? "" })}
                    {scanRegistry ? ` — ${scanRegistry.feature}` : ""}
                  </p>
                ) : (
                  <p className={`text-xs ${errCls}`}>{t("autoClipper.durationUnknown")}</p>
                )}
              </div>
            </div>
            {submitError && <p className={`text-xs ${errCls}`}>{submitError}</p>}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={goldBtn}
                disabled={submitting || !source.durationSec}
                onClick={() => void handleSubmitScan()}
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {t("autoClipper.scanThisStream")}
                {scanPrice !== null ? ` — ${scanPrice} VB` : ""}
              </button>
              <button type="button" className={chipCls} onClick={() => setSource(null)}>
                <X className="h-3.5 w-3.5" /> {t("autoClipper.notThisOne")}
              </button>
            </div>
            <p className={`text-xs ${muted}`}>{t("autoClipper.nothingChargedYet")}</p>
          </div>
        </section>
      )}

      {/* ── 3. Your scans ── */}
      {(scans.length > 0 || scansError) && (
        <section className={cardCls} aria-label={t("autoClipper.yourScans")}>
          <div className="p-4 space-y-3">
            <h2 className={`text-sm font-black uppercase tracking-wide ${strong}`}>{t("autoClipper.yourScans")}</h2>
            {scansError && (
              <div className="space-y-2">
                <p className={`text-xs ${errCls}`}>{scansError}</p>
                <button type="button" className={chipCls} onClick={() => void loadScans()}>{t("autoClipper.tryAgain")}</button>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {scans.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`${chipCls} ${s.id === activeScanId ? "border-[#d4af37] text-[#d4af37]" : ""}`}
                  onClick={() => setActiveScanId(s.id)}
                >
                  {s.source.title || t("autoClipper.untitledStream")} · {statusLabel(s.status)}
                </button>
              ))}
            </div>

            {activeScan?.status === "running" && (
              <div className="space-y-2" data-testid="auto-clipper-scan-running">
                <ol className="space-y-1">
                  {CLIPPER_SCAN_STAGES.map((stage, i) => {
                    const current = clipperStageIndex(activeScan.stage);
                    return (
                      <li key={stage.key} className={`flex items-center gap-2 text-xs ${i < current ? muted : i === current ? strong : muted}`}>
                        {i < current ? <CheckCircle2 className="h-3.5 w-3.5 text-green-400" /> : i === current ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <span className="h-3.5 w-3.5" />}
                        {stageLabel(stage.key)}
                      </li>
                    );
                  })}
                </ol>
                <p className={`text-xs ${muted}`}>{t("autoClipper.leaveLine")}</p>
              </div>
            )}

            {activeScan?.status === "empty" && (
              <p className={`text-sm ${strong}`} data-testid="auto-clipper-scan-empty">{t("autoClipper.emptyResult")}</p>
            )}

            {activeScan?.status === "failed" && (
              <div className="space-y-1" data-testid="auto-clipper-scan-failed">
                <p className={`flex items-start gap-2 text-sm ${errCls}`}>
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  {activeScan.error ?? t("autoClipper.scanFailedPlain")}
                </p>
                <p className={`text-xs ${muted}`}>
                  {activeScan.creditsRefunded ? t("autoClipper.refundDone") : t("autoClipper.refundNotRecorded")}
                </p>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ── 4. Pick your moments + Quick Find ── */}
      {activeScan && (activeScan.status === "ready" || activeScan.status === "empty" || activeScan.status === "running") && (
        <section className={cardCls} aria-label={t("autoClipper.pickMoments")}>
          <div className="p-4 space-y-3">
            <h2 className={`text-sm font-black uppercase tracking-wide ${strong}`}>{t("autoClipper.pickMoments")}</h2>

            <div className="space-y-2">
              <label className={`text-xs font-bold ${muted}`} htmlFor={variant === "desk" ? "ac-find-desk" : "ac-find-page"}>
                {t("autoClipper.describeMoment")}
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id={variant === "desk" ? "ac-find-desk" : "ac-find-page"}
                  aria-label={t("autoClipper.describeMoment")}
                  className={inputCls}
                  value={findText}
                  onChange={(e) => setFindText(e.target.value)}
                  placeholder={t("autoClipper.describePlaceholder")}
                />
                <button type="button" className={chipCls} disabled={finding || !findText.trim()} onClick={() => void handleFind()}>
                  {finding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  {t("autoClipper.findButton")}
                </button>
              </div>
              <p className={`text-xs ${muted}`}>{t("autoClipper.findFree")}</p>
              {findError && <p className={`text-xs ${errCls}`}>{findError}</p>}
              {findNotFound && <p className={`text-xs ${strong}`} data-testid="auto-clipper-find-not-found">{t("autoClipper.findNotFound")}</p>}
            </div>

            {[...activeScan.moments.map((m) => ({ m, fromFind: false })), ...findMoments.map((m) => ({ m, fromFind: true }))].map(({ m, fromFind }) => {
              const ui = uiFor(m, fromFind);
              if (ui.discarded) return null;
              const energyOnly = isEnergyOnlyMoment(m);
              return (
                <article
                  key={`${fromFind ? "find" : "scan"}-${m.id}`}
                  className={`rounded-xl border p-3 space-y-2 ${fromFind ? "border-[#d4af37]/60" : isLight ? "border-[#7A5A12]/20" : "border-white/10"}`}
                  data-testid="auto-clipper-moment"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className={`text-sm font-bold ${strong}`}>{m.title}</p>
                    {fromFind && <span className="shrink-0 rounded-full bg-[#d4af37] px-2 py-0.5 text-[10px] font-black text-black">{t("autoClipper.findBadge")}</span>}
                  </div>
                  {m.reason && <p className={`text-xs ${muted}`}>{m.reason}</p>}
                  {energyOnly ? (
                    <p className="text-xs font-bold text-[#d4af37]">{t("autoClipper.loudPeak")}</p>
                  ) : m.quote ? (
                    <blockquote className={`text-xs italic ${strong}`}>“{m.quote}”</blockquote>
                  ) : null}
                  <p className={`text-xs ${muted}`}>
                    {formatClipperTimestamp(ui.startSec)} – {formatClipperTimestamp(ui.endSec)}
                    {m.score !== null ? ` · ${t("autoClipper.scoreLine", { score: m.score })}` : ""}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className={`text-xs ${muted}`}>
                      {t("autoClipper.trimStart")}
                      <input
                        type="number"
                        min={0}
                        max={activeScan.source.durationSec || undefined}
                        step={0.5}
                        value={ui.startSec}
                        aria-label={t("autoClipper.trimStart")}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) setUiFor(m, fromFind, clampClipperTrim(v, ui.endSec, activeScan.source.durationSec));
                        }}
                        className="ml-1 w-20 rounded-lg border border-white/15 bg-transparent px-2 py-1 text-xs"
                      />
                    </label>
                    <label className={`text-xs ${muted}`}>
                      {t("autoClipper.trimEnd")}
                      <input
                        type="number"
                        min={0}
                        max={activeScan.source.durationSec || undefined}
                        step={0.5}
                        value={ui.endSec}
                        aria-label={t("autoClipper.trimEnd")}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) setUiFor(m, fromFind, clampClipperTrim(ui.startSec, v, activeScan.source.durationSec));
                        }}
                        className="ml-1 w-20 rounded-lg border border-white/15 bg-transparent px-2 py-1 text-xs"
                      />
                    </label>
                    <button
                      type="button"
                      className={ui.picked ? goldBtn : chipCls}
                      aria-pressed={ui.picked}
                      onClick={() => setUiFor(m, fromFind, { picked: !ui.picked })}
                    >
                      <Scissors className="h-3.5 w-3.5" /> {ui.picked ? t("autoClipper.picked") : t("autoClipper.pick")}
                    </button>
                    <button type="button" className={chipCls} onClick={() => setUiFor(m, fromFind, { discarded: true, picked: false })}>
                      <Trash2 className="h-3.5 w-3.5" /> {t("autoClipper.discard")}
                    </button>
                  </div>
                </article>
              );
            })}

            {activeScan.status === "ready" && (
              <div className="space-y-2 pt-1">
                {cutError && <p className={`text-xs ${errCls}`}>{cutError}</p>}
                {cutNote && <p className={`text-xs ${muted}`}>{cutNote}</p>}
                <button type="button" className={goldBtn} disabled={cutting || pickedMoments.length === 0} onClick={() => void handleCut()}>
                  {cutting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
                  {t("autoClipper.cutPicked", { count: pickedMoments.length, price: pickedMoments.length * STREAMER_CUT_COST_PER_CLIP_VB })}
                </button>
                <p className={`text-xs ${muted}`}>
                  {cutRegistry ? `${cutRegistry.feature} — ${cutRegistry.cost} VB ${t("autoClipper.perClip")}` : ""}
                </p>
                <p className={`text-xs ${muted}`}>{t("autoClipper.specLine")}</p>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ── 5/6. Finished clips + library ── */}
      <section className={cardCls} aria-label={t("autoClipper.finishedClips")}>
        <div className="p-4 space-y-3">
          <h2 className={`text-sm font-black uppercase tracking-wide ${strong}`}>{t("autoClipper.finishedClips")}</h2>
          <p className={`text-xs ${muted}`}>{t("autoClipper.specLine")}</p>
          {finished.length === 0 && library.length === 0 && !libraryError && (
            <p className={`text-xs ${muted}`}>{t("autoClipper.noClipsYet")}</p>
          )}
          {finished.map((clip) => (
            <ClipDoors
              key={clip.id}
              clip={clip}
              isLight={isLight}
              plainFetch={plainFetch}
              paidFetch={paidFetch}
              getAccessToken={getAccessToken}
              reframeCost={reframeRegistry?.cost ?? AUTO_REFRAME_COST_VB}
              captionsCost={captionsRegistry?.cost ?? AUTO_CAPTIONS_COST_VB}
              onDerived={(derived) => setFinished((prev) => [...prev, derived])}
            />
          ))}
          {libraryError && (
            <div className="space-y-2">
              <p className={`text-xs ${errCls}`}>{libraryError}</p>
              <button type="button" className={chipCls} onClick={() => void loadLibrary()}>{t("autoClipper.tryAgain")}</button>
            </div>
          )}
          {library.length > 0 && (
            <>
              <h3 className={`text-xs font-black uppercase tracking-wide ${muted}`}>{t("autoClipper.yourLibrary")}</h3>
              {library.map((clip) => (
                <ClipDoors
                  key={`lib-${clip.id}`}
                  clip={clip}
                  isLight={isLight}
                  plainFetch={plainFetch}
                  paidFetch={paidFetch}
                  getAccessToken={getAccessToken}
                  reframeCost={reframeRegistry?.cost ?? AUTO_REFRAME_COST_VB}
                  captionsCost={captionsRegistry?.cost ?? AUTO_CAPTIONS_COST_VB}
                  onDerived={(derived) => setFinished((prev) => [...prev, derived])}
                />
              ))}
            </>
          )}
          <Link href="/my-projects?tab=myclips" className={chipCls}>{t("autoClipper.openMyClips")}</Link>
        </div>
      </section>
    </div>
  );
}

/* ─── One finished clip + its doors ────────────────────────────────────
   Download runs the export rail (clean 400 VB / branded free) — the
   rail renders from a project, so an unattached clip first attaches
   through the Visual Vibes door below; the panel says so plainly
   instead of faking a download. Post to Shorts rides the shorts
   create flow with the source credit pre-filled. Open in Visual
   Vibes is the my-clips attach flow (project → scene → PATCH
   scene-clip), then the editor link itself. */
function ClipDoors({
  clip,
  isLight,
  plainFetch,
  paidFetch,
  getAccessToken,
  reframeCost,
  captionsCost,
  onDerived,
}: {
  clip: FinishedClip;
  isLight: boolean;
  plainFetch: ClipperFetch;
  paidFetch: ClipperFetch;
  getAccessToken: () => Promise<string | null>;
  reframeCost: number;
  captionsCost: number;
  onDerived: (clip: FinishedClip) => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const errCls = isLight ? "text-[#8a2f1b]" : "text-red-300";
  const chipCls = isLight
    ? "inline-flex items-center gap-1.5 rounded-full border border-[#7A5A12]/30 px-3 py-1.5 text-xs font-bold text-[#6B5B36] transition disabled:opacity-50"
    : "inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-xs font-bold text-white/75 transition disabled:opacity-50";
  const goldBtn =
    "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100";

  const [panel, setPanel] = useState<"none" | "download" | "editor" | "shorts">("none");
  /* Step 6: the Shorts post copy — PRE-FILLED with the clip's credit
     line when the member opens the door, theirs to edit around
     before anything posts (pre-filled, never locked). */
  const [shortsCopy, setShortsCopy] = useState("");
  const [projects, setProjects] = useState<ClipperProject[] | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(clip.projectId);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachedProjectId, setAttachedProjectId] = useState<string | null>(clip.projectId);
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);
  const [doorError, setDoorError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportUrl, setExportUrl] = useState<string | null>(null);
  const [working, setWorking] = useState<"reframe" | "captions" | null>(null);
  const [finishNote, setFinishNote] = useState<string | null>(null);

  const creditDisplay = clipCreditDisplay(clip);
  const selectedProject = (projects ?? []).find((p) => p.id === projectId) ?? null;

  async function openPanel(next: "download" | "editor") {
    setPanel((prev) => (prev === next ? "none" : next));
    setDoorError(null);
    if (projects === null) {
      try {
        setProjects(await listClipperProjects(plainFetch));
        setProjectsError(null);
      } catch (err) {
        setProjectsError(plainErrorText(err, t("autoClipper.projectsLoadFailed")));
      }
    }
  }

  async function handleAttach() {
    const scene = selectedProject?.scenes.find((s) => s.id === sceneId);
    if (!selectedProject || !scene) return;
    setAttaching(true);
    setDoorError(null);
    try {
      await attachClipToScene(plainFetch, selectedProject.id, clip, scene);
      setAttachedProjectId(selectedProject.id);
      toast({ title: t("autoClipper.attachedToast") });
    } catch (err) {
      setDoorError(plainErrorText(err, t("autoClipper.attachFailed")));
    } finally {
      setAttaching(false);
    }
  }

  /* Opening the Shorts door pre-fills the copy field with the
     credit line (step 6, §5) — before the member edits anything.
     Posting sends the field's contents as edited. */
  function openShortsPanel() {
    setPanel((prev) => (prev === "shorts" ? "none" : "shorts"));
    setDoorError(null);
    setShortsCopy(shortsCopyPrefill(clip));
  }

  async function handlePostShorts() {
    setPosting(true);
    setDoorError(null);
    try {
      const profileId = await getMyProfileId(plainFetch);
      if (!profileId) {
        setDoorError(t("autoClipper.noProfileForShorts"));
        return;
      }
      await postClipToShorts(plainFetch, profileId, clip, shortsCopy);
      setPosted(true);
      toast({ title: t("autoClipper.postedToast") });
    } catch (err) {
      setDoorError(plainErrorText(err, t("autoClipper.postShortsFailed")));
    } finally {
      setPosting(false);
    }
  }

  async function handleExport(branded: boolean) {
    if (!attachedProjectId) return;
    setExporting(true);
    setDoorError(null);
    setExportUrl(null);
    try {
      const started = await startClipExport(paidFetch, attachedProjectId, clip, branded);
      if (started === null) return; // declined the clean-export confirm
      if (started.url) {
        setExportUrl(started.url);
        return;
      }
      if (!started.jobId) throw new Error(t("autoClipper.exportNoJob"));
      const done = await pollExportJob({ jobId: started.jobId, getAccessToken, durationSec: clip.durationSec ?? undefined });
      setExportUrl(done.url);
    } catch (err) {
      setDoorError(plainErrorText(err, t("autoClipper.exportFailed")));
    } finally {
      setExporting(false);
    }
  }

  async function handleReframe() {
    setWorking("reframe");
    setDoorError(null);
    try {
      const result = await reframeClipperClip(paidFetch, clip.videoUrl);
      if (result === null) return;
      setFinishNote(result.mode === "subject-tracked" ? t("autoClipper.reframeTracked") : t("autoClipper.reframeCentre"));
      onDerived({
        ...clip,
        id: `${clip.id}-reframed`,
        videoUrl: result.url,
        videoRef: result.storageRef ?? result.url,
        title: clip.title,
      });
    } catch (err) {
      setDoorError(plainErrorText(err, t("autoClipper.reframeFailed")));
    } finally {
      setWorking(null);
    }
  }

  async function handleCaptions() {
    setWorking("captions");
    setDoorError(null);
    try {
      const result = await burnClipperCaptions(paidFetch, clip.videoUrl);
      if (result === null) return;
      setFinishNote(t("autoClipper.captionsDone"));
      onDerived({
        ...clip,
        id: `${clip.id}-captioned`,
        videoUrl: result.url,
        videoRef: result.storageRef ?? result.url,
      });
    } catch (err) {
      setDoorError(plainErrorText(err, t("autoClipper.captionsFailed")));
    } finally {
      setWorking(null);
    }
  }

  return (
    <article className={`rounded-xl border p-3 space-y-2 ${isLight ? "border-[#7A5A12]/20" : "border-white/10"}`} data-testid="auto-clipper-finished-clip">
      <div className="flex items-start justify-between gap-2">
        <p className={`text-sm font-bold ${strong}`}>{clip.title || t("autoClipper.untitledClip")}</p>
        {clip.durationSec ? <span className={`text-xs ${muted}`}>{formatClipperDuration(clip.durationSec)}</span> : null}
      </div>
      {clip.videoUrl && (
        <video src={clip.videoUrl} controls preload="metadata" className="w-full max-w-[220px] rounded-lg" />
      )}
      {(creditDisplay.line || creditDisplay.unknown) && (
        <p className={`text-xs ${muted}`} data-testid="auto-clipper-clip-credit">
          {creditDisplay.unknown ? t("autoClipper.sourceUnknown") : creditDisplay.line}
          {creditDisplay.sourceUrl ? (
            <>
              {" · "}
              <a href={creditDisplay.sourceUrl} target="_blank" rel="noreferrer" className="underline">{t("autoClipper.sourceLink")}</a>
            </>
          ) : null}
        </p>
      )}
      {finishNote && <p className={`text-xs ${strong}`}>{finishNote}</p>}
      {doorError && <p className={`text-xs ${errCls}`}>{doorError}</p>}

      <div className="flex flex-wrap gap-2">
        <button type="button" className={chipCls} aria-expanded={panel === "download"} onClick={() => void openPanel("download")}>
          <Download className="h-3.5 w-3.5" /> {t("autoClipper.download")}
        </button>
        <button type="button" className={chipCls} disabled={posted} aria-expanded={panel === "shorts"} onClick={() => openShortsPanel()}>
          <Send className="h-3.5 w-3.5" />
          {posted ? t("autoClipper.postedToShorts") : t("autoClipper.postToShorts")}
        </button>
        <button type="button" className={chipCls} aria-expanded={panel === "editor"} onClick={() => void openPanel("editor")}>
          <Clapperboard className="h-3.5 w-3.5" /> {t("autoClipper.openInEditor")}
        </button>
        <button type="button" className={chipCls} disabled={working !== null} onClick={() => void handleReframe()}>
          {working === "reframe" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {t("autoClipper.subjectTracking", { price: reframeCost })}
        </button>
        <button type="button" className={chipCls} disabled={working !== null} onClick={() => void handleCaptions()}>
          {working === "captions" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Film className="h-3.5 w-3.5" />}
          {t("autoClipper.burnCaptions", { price: captionsCost })}
        </button>
      </div>

      {panel === "shorts" && (
        <div className="space-y-2 pt-1">
          <label className={`block text-xs font-bold ${strong}`} htmlFor={`shorts-copy-${clip.id}`}>
            {t("autoClipper.shortsCopyLabel")}
          </label>
          <textarea
            id={`shorts-copy-${clip.id}`}
            className={`w-full rounded-lg border p-2 text-xs ${isLight ? "border-[#7A5A12]/30 bg-white/60 text-[#2a1e07]" : "border-white/15 bg-black/30 text-white"}`}
            rows={3}
            value={shortsCopy}
            onChange={(e) => setShortsCopy(e.target.value)}
          />
          <p className={`text-xs ${muted}`}>{t("autoClipper.shortsCopyHint")}</p>
          <button type="button" className={goldBtn} disabled={posting || posted} onClick={() => void handlePostShorts()}>
            {posting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {t("autoClipper.postToShorts")}
          </button>
        </div>
      )}

      {panel === "download" && (
        <div className="space-y-2 pt-1">
          {!attachedProjectId ? (
            <p className={`text-xs ${muted}`}>{t("autoClipper.downloadNeedsProject")}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={chipCls} disabled={exporting} onClick={() => void handleExport(true)}>
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {t("autoClipper.downloadBranded")}
              </button>
              <button type="button" className={goldBtn} disabled={exporting} onClick={() => void handleExport(false)}>
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {t("autoClipper.downloadClean", { price: getCreditCost("/api/export-final-video")?.cost ?? 400 })}
              </button>
            </div>
          )}
          {exportUrl && (
            <a href={exportUrl} target="_blank" rel="noreferrer" className={goldBtn}>
              <Download className="h-3.5 w-3.5" /> {t("autoClipper.downloadReady")}
            </a>
          )}
        </div>
      )}

      {panel === "editor" && (
        <div className="space-y-2 pt-1">
          {projectsError && <p className={`text-xs ${errCls}`}>{projectsError}</p>}
          {projects === null && !projectsError && <p className={`text-xs ${muted}`}>{t("autoClipper.projectsLoading")}</p>}
          {projects !== null && projects.length === 0 && <p className={`text-xs ${muted}`}>{t("autoClipper.noProjects")}</p>}
          {(projects ?? []).map((p) => (
            <button
              key={p.id}
              type="button"
              className={`${chipCls} ${projectId === p.id ? "border-[#d4af37] text-[#d4af37]" : ""}`}
              aria-pressed={projectId === p.id}
              onClick={() => { setProjectId(p.id); setSceneId(null); }}
            >
              {p.title || t("autoClipper.untitledProject")}
            </button>
          ))}
          {selectedProject && (
            <div className="flex flex-wrap gap-2">
              {selectedProject.scenes.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`${chipCls} ${sceneId === s.id ? "border-[#d4af37] text-[#d4af37]" : ""}`}
                  aria-pressed={sceneId === s.id}
                  onClick={() => setSceneId(s.id)}
                >
                  {s.section ?? t("autoClipper.sceneNumber", { n: s.sceneNumber ?? "" })}
                </button>
              ))}
              {selectedProject.scenes.length === 0 && <p className={`text-xs ${muted}`}>{t("autoClipper.noScenes")}</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={goldBtn} disabled={attaching || !selectedProject || !sceneId} onClick={() => void handleAttach()}>
              {attaching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clapperboard className="h-3.5 w-3.5" />}
              {t("autoClipper.attachToScene")}
            </button>
            {attachedProjectId && (
              <Link href={`/video-editor?project=${attachedProjectId}`} className={chipCls}>
                {t("autoClipper.openInEditor")}
              </Link>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
