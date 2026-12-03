/**
 * MediaImportBench — the Media Importer's native bench at
 * the My Studio board (Stack-50 world-tools, census item 6),
 * stacked right after the Auto-Clipper desk: the clipper
 * pulls a link in to clip it; this bench pulls a link in to
 * KEEP it — the library door the census found missing.
 *
 * The /import page's own flow on its own rails (lib/world/
 * media-import-bench.ts): the rights framing up front, a
 * link, a format, the per-import rights confirmation, and
 * the import itself — confirmed through confirmedFetch at
 * the page's own 200 figure before anything is sent. The
 * server-owned job polls here; the finished file plays
 * here, downloads here, and flows into the library and the
 * hub project here — the core never leaves the room. A
 * failed import refunds server-side, in the page's own
 * words. (The page's 2D next-step links are website doors;
 * in-World the asset's next steps are the palace's own
 * desks, which read the same library and project.)
 *
 * Copy rides the page's importPage.* strings throughout;
 * the desk's own title lines live under
 * worldMediaImportBench.*.
 */
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle, CheckCircle2, Clapperboard, Download, Import,
  Link2, Loader2, Music, RefreshCw, ShieldCheck,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { apiErrorMessage } from "@/lib/api-error";
import { useHubProject } from "@/lib/hub-project";
import {
  WORLD_IMPORT_COST,
  WORLD_IMPORT_FEATURE,
  WORLD_IMPORT_PATH,
  WORLD_IMPORT_PLATFORMS,
  WORLD_IMPORT_POLL_MS,
  buildImportBody,
  formatImportBytes,
  importUrlLooksValid,
  isImportBusy,
  parseImportJob,
  worldImportJobPath,
  type WorldImportFormat,
  type WorldImportStatus,
} from "@/lib/world/media-import-bench";
import { deskInputCls } from "./CreateDeskLeaf";

const FORMATS: Array<{ key: WorldImportFormat; labelKey: string; blurbKey: string; icon: typeof Clapperboard }> = [
  { key: "video", labelKey: "importPage.formatVideo", blurbKey: "importPage.formatVideoBlurb", icon: Clapperboard },
  { key: "audio", labelKey: "importPage.formatAudio", blurbKey: "importPage.formatAudioBlurb", icon: Music },
];

export function MediaImportBench({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { addAsset } = useHubProject();

  const [url, setUrl] = useState("");
  const [format, setFormat] = useState<WorldImportFormat>("video");
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [status, setStatus] = useState<WorldImportStatus>("idle");
  const [title, setTitle] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<"video" | "audio" | null>(null);
  const [outputUrl, setOutputUrl] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creditsRemaining, setCreditsRemaining] = useState<number | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const pollRef = useRef<number | null>(null);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const labelCls = `text-[11px] font-bold uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`;
  const blockCls = `rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;

  /* Poll the server-owned job until it completes — the
     page's own read at the page's own cadence. The job
     lives on the server, so closing this panel loses
     nothing. */
  useEffect(() => {
    if (!jobId || (status !== "queued" && status !== "processing")) return;
    pollRef.current = window.setInterval(async () => {
      try {
        const res = await fetch(worldImportJobPath(jobId));
        const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        if (!res.ok) {
          setStatus("failed");
          setError(apiErrorMessage(data, t("importPage.jobNotFound")));
          return;
        }
        const job = parseImportJob(data);
        if (job.status === "done") {
          setStatus("done");
          setTitle(job.title);
          setMediaType(job.mediaType);
          setOutputUrl(job.outputUrl);
          setFileSize(job.fileSize);
          /* Imported media flows into the hub project — the
             page's own next step, kept in-World. */
          if (job.outputUrl) {
            try {
              addAsset({
                kind: job.mediaType === "audio" ? "song" : "video",
                url: job.outputUrl,
                label: job.title || "Imported media",
                detail: "Media importer",
              });
            } catch { /* hub unavailable — non-fatal */ }
          }
        } else if (job.status === "failed") {
          setStatus("failed");
          setError(apiErrorMessage(data, t("importPage.importFailedRefunded", { cost: WORLD_IMPORT_COST })));
        } else if (job.status === "queued" || job.status === "processing") {
          setStatus(job.status);
          if (job.title) setTitle(job.title);
        }
      } catch {
        /* keep polling on transient network errors */
      }
    }, WORLD_IMPORT_POLL_MS);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [jobId, status, t]);

  const urlValid = importUrlLooksValid(url);
  const busy = isImportBusy(status);

  async function startImport() {
    if (!urlValid || !rightsConfirmed || !user) return;
    setStatus("starting");
    setError(null);
    setOutOfCredits(false);
    try {
      const res = await confirmedFetch(WORLD_IMPORT_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildImportBody({ url, format, rightsConfirmed })),
        overrideCost: WORLD_IMPORT_COST,
        overrideFeature: WORLD_IMPORT_FEATURE,
      });
      if (!res) {
        /* Declined the confirmation — nothing sent. */
        setStatus("idle");
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      const job = parseImportJob(data);
      if (res.status === 402) {
        setOutOfCredits(true);
        setStatus("idle");
        return;
      }
      if (!res.ok || !job.jobId) {
        setStatus("failed");
        setError(apiErrorMessage(data, t("importPage.startFailed")));
        return;
      }
      setJobId(job.jobId);
      setStatus("queued");
      if (job.creditsRemaining != null) setCreditsRemaining(job.creditsRemaining);
    } catch {
      setStatus("failed");
      setError(t("importPage.networkError"));
    }
  }

  function reset() {
    setUrl("");
    setJobId(null);
    setStatus("idle");
    setTitle(null);
    setMediaType(null);
    setOutputUrl(null);
    setFileSize(null);
    setError(null);
    setOutOfCredits(false);
    setRightsConfirmed(false);
  }

  return (
    <section data-testid="world-media-import-bench" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Import className="h-4 w-4 text-[#d4af37]" />
        <h3 className={`text-sm font-black uppercase tracking-wider ${strong}`}>
          {t("worldMediaImportBench.deskTitle")}
        </h3>
        <span className="ml-auto text-[10px] font-black uppercase tracking-widest text-[#d4af37]">
          {t("worldMediaImportBench.costBadge", { cost: WORLD_IMPORT_COST })}
        </span>
      </div>
      <p className={`text-xs ${muted}`}>{t("worldMediaImportBench.subtitle")}</p>

      {/* Rights framing — stated up front, confirmed per import */}
      <div className="flex items-start gap-2.5 rounded-xl border border-primary/25 bg-primary/[0.05] px-4 py-3">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <p className={`text-xs leading-relaxed ${muted}`}>
          <span className={`font-semibold ${strong}`}>{t("importPage.rightsTitle")}</span> — {t("importPage.rightsBody")}
        </p>
      </div>

      {outOfCredits && <OutOfCredits />}

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <p role="alert" className="text-sm text-red-200/80">{error}</p>
        </div>
      )}

      {/* Import form */}
      {(status === "idle" || status === "failed") && (
        <div className={`${blockCls} flex flex-col gap-5`}>
          <div>
            <label className={`mb-2 block ${labelCls}`}>
              {t("importPage.pasteLink")}
            </label>
            <div className="relative">
              <Link2 className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/50" />
              <input aria-label={t("importPage.pasteLink")}
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t("importPage.urlPlaceholder")}
                className={`${deskInputCls(isLight)} py-3.5 pl-11 pr-4`}
              />
            </div>
            <p className={`mt-2 text-xs ${muted}`}>
              {t("importPage.worksWith", { platforms: WORLD_IMPORT_PLATFORMS.join(" · ") })}
            </p>
          </div>

          <div>
            <p className={`mb-2 ${labelCls}`}>{t("importPage.format")}</p>
            <div className="grid grid-cols-2 gap-3">
              {FORMATS.map((f) => {
                const Icon = f.icon;
                return (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setFormat(f.key)}
                    className={`rounded-xl border px-4 py-3.5 text-left transition bdv-touch-target ${
                      format === f.key
                        ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                        : isLight ? "border-[#C9A84C]/30 bg-white/60 hover:border-[#C9A84C]/60" : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-primary" />
                      <span className={`text-sm font-bold ${strong}`}>{t(f.labelKey)}</span>
                    </span>
                    <span className={`mt-1 block text-xs ${muted}`}>{t(f.blurbKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <label className={`flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3.5 ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/60" : "border-primary/25 bg-primary/[0.04]"}`}>
            <input
              type="checkbox"
              checked={rightsConfirmed}
              onChange={(e) => setRightsConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-yellow-500"
            />
            <span className={`text-xs leading-relaxed ${muted}`}>
              {t("importPage.confirmPrefix")} <span className={`font-semibold ${strong}`}>{t("importPage.confirmEmphasis")}</span> {t("importPage.confirmSuffix")}
            </span>
          </label>

          <button
            type="button"
            onClick={() => void startImport()}
            disabled={!urlValid || !rightsConfirmed || !user}
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#d4af37] px-6 py-3 text-sm font-black text-black transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-40 bdv-touch-target"
          >
            {t("importPage.importButton", { cost: WORLD_IMPORT_COST })}
          </button>
          {creditsRemaining != null && (
            <p className={`text-center text-xs ${muted}`}>{t("importPage.creditsRemaining", { count: creditsRemaining })}</p>
          )}
        </div>
      )}

      {/* Progress */}
      {busy && (
        <div className={`${blockCls} px-6 py-10 text-center`}>
          <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin text-primary" />
          <p className={`font-bold ${strong}`}>
            {status === "starting" ? t("importPage.starting") : status === "queued" ? t("importPage.queued") : t("importPage.downloading")}
          </p>
          <p className={`mt-1 text-sm ${muted}`}>
            {t("importPage.progressNote")}
          </p>
        </div>
      )}

      {/* Result */}
      {status === "done" && outputUrl && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-2.5 rounded-xl border border-green-500/25 bg-green-500/5 px-4 py-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-green-400" />
            <div>
              <p className={`text-sm font-semibold ${strong}`}>{title ? t("importPage.importedWithTitle", { title }) : t("importPage.imported")}</p>
              {fileSize != null && (
                <p className={`text-xs ${muted}`}>{t("importPage.savedToLibrary", { size: formatImportBytes(fileSize, t), lib: t(mediaType === "audio" ? "importPage.song" : "importPage.video") })}</p>
              )}
            </div>
          </div>
          {mediaType === "video" ? (
            <video src={outputUrl} controls className="w-full rounded-2xl border border-white/[0.08] bg-black" />
          ) : (
            <audio src={outputUrl} controls className="w-full" />
          )}
          <p className={`text-xs ${muted}`}>{t("worldMediaImportBench.inLibraryNote")}</p>
          <div className="flex gap-3">
            <a
              href={outputUrl}
              download={mediaType === "audio" ? "import.mp3" : "import.mp4"}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[#d4af37] px-6 py-3 text-sm font-black text-black transition hover:scale-[1.01]"
            >
              <Download className="h-4 w-4" /> {t("importPage.download")}
            </a>
            <button
              type="button"
              onClick={reset}
              className={`inline-flex items-center gap-2 rounded-full border px-6 py-3 text-sm font-semibold transition bdv-touch-target ${isLight ? "border-[#C9A84C]/50 text-[#7A5A12] hover:border-[#C9A84C]" : "border-white/[0.12] text-white/70 hover:border-white/25"}`}
            >
              <RefreshCw className="h-4 w-4" /> {t("importPage.newImport")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
