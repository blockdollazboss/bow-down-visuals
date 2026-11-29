import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import {
  Clapperboard, Loader2, Download, AlertCircle, Share2, Check,
  FolderInput, Sparkles, BadgeCheck,
} from "lucide-react";
import { EditorCard } from "@/components/editor/controls";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { useHubProject } from "@/lib/hub-project";
import { getCreditCost } from "@/lib/credit-costs";
import i18n from "@/lib/i18n";

interface CanvasGeneratorSectionProps {
  audioUrl?: string | null;
  coverUrl?: string | null;
  songTitle?: string;
  artistName?: string;
}

interface CanvasStyle {
  key: string;
  label: string;
  blurb: string;
  /* Display-only keys for the local fallback defs (server styles carry
     their own label/blurb data and render raw). */
  labelKey?: string;
  blurbKey?: string;
}

const FALLBACK_STYLES: CanvasStyle[] = [
  { key: "zoom", label: i18n.t("canvasGeneratorSection.styleZoomLabel"), blurb: i18n.t("canvasGeneratorSection.styleZoomBlurb"), labelKey: "canvasGeneratorSection.styleZoomLabel", blurbKey: "canvasGeneratorSection.styleZoomBlurb" },
  { key: "pulse", label: i18n.t("canvasGeneratorSection.stylePulseLabel"), blurb: i18n.t("canvasGeneratorSection.stylePulseBlurb"), labelKey: "canvasGeneratorSection.stylePulseLabel", blurbKey: "canvasGeneratorSection.stylePulseBlurb" },
  { key: "particles", label: i18n.t("canvasGeneratorSection.styleParticlesLabel"), blurb: i18n.t("canvasGeneratorSection.styleParticlesBlurb"), labelKey: "canvasGeneratorSection.styleParticlesLabel", blurbKey: "canvasGeneratorSection.styleParticlesBlurb" },
  { key: "lyricFlicker", label: i18n.t("canvasGeneratorSection.styleLyricLabel"), blurb: i18n.t("canvasGeneratorSection.styleLyricBlurb"), labelKey: "canvasGeneratorSection.styleLyricLabel", blurbKey: "canvasGeneratorSection.styleLyricBlurb" },
];

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CANVAS_COST = getCreditCost("/api/canvas/generate")?.cost ?? 150;
const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/25 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

/* ─── Spotify Canvas Generator ────────────────────────────────────────────
   DistroKid Canvas parity, docked in the video editor's export/promo chain.
   Renders an 8-second seamless-looping vertical (720x1280, silent) MP4 from
   cover art + optional song audio via POST /api/canvas/generate (150 VB,
   402 pre-check, auto-refund on failure). Deep-link prefill:
   /video-editor?tab=export&canvas=1&canvasCover=<url>&canvasAudio=<url>…
   (used by "Make a Canvas" on song results and "Animate as Canvas" on the
   cover-art page). */
export function CanvasGeneratorSection({
  audioUrl: propAudioUrl,
  coverUrl: propCoverUrl,
  songTitle: propSongTitle,
  artistName: propArtistName,
}: CanvasGeneratorSectionProps) {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const { getAccessToken } = useAuth();
  const { addAsset } = useHubProject();

  const [coverUrl, setCoverUrl] = useState(propCoverUrl ?? "");
  const [audioUrl, setAudioUrl] = useState(propAudioUrl ?? "");
  const [songTitle, setSongTitle] = useState(propSongTitle ?? "");
  const [artistName, setArtistName] = useState(propArtistName ?? "");
  const [overlayText, setOverlayText] = useState("");
  const [style, setStyle] = useState("zoom");
  const [styles, setStyles] = useState<CanvasStyle[]>(FALLBACK_STYLES);
  const [attribution, setAttribution] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [addedToAssets, setAddedToAssets] = useState(false);
  const [shared, setShared] = useState(false);

  /* Deep-link prefill: ?canvasCover= ?canvasAudio= ?canvasTitle= ?canvasArtist= */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("canvas") !== "1") return;
    const cc = params.get("canvasCover");
    const ca = params.get("canvasAudio");
    const ct = params.get("canvasTitle");
    const car = params.get("canvasArtist");
    if (cc) setCoverUrl(cc);
    if (ca) setAudioUrl(ca);
    if (ct) setSongTitle(ct);
    if (car) setArtistName(car);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Load the style list from the server (drives the picker). */
  useEffect(() => {
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/canvas/styles", {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.styles) && data.styles.length > 0) {
          setStyles(data.styles);
        }
      } catch {
        /* offline fallback styles stay */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canGenerate = coverUrl.trim().length > 0 && !generating &&
    (style !== "lyricFlicker" || overlayText.trim().length > 0);

  async function handleGenerate() {
    if (!canGenerate) return;
    setGenerating(true);
    setError(null);
    setOutOfCredits(false);
    setResultUrl(null);
    setAddedToAssets(false);
    try {
      const res = await confirmedFetch("/api/canvas/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          coverUrl: coverUrl.trim(),
          audioUrl: audioUrl.trim() || undefined,
          style,
          overlayText: style === "lyricFlicker" ? overlayText.trim() : undefined,
          songTitle: songTitle.trim() || undefined,
          artistName: artistName.trim() || undefined,
          /* Virality: burn the gold "Made with Bow Down Visuals" tag (opt-in; paid export). */
          attribution,
        }),
      });
      if (!res) {
        /* User cancelled the credit confirmation. */
        setGenerating(false);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 402) {
          setOutOfCredits(true);
        } else {
          setError(apiErrorMessage(data, t("canvasGeneratorSection.errGenerateRefunded")));
        }
        return;
      }
      setResultUrl(data.url as string);
    } catch (err) {
      setError(plainErrorText(err, t("canvasGeneratorSection.errGenerate")));
    } finally {
      setGenerating(false);
    }
  }

  function handleAddToReleaseAssets() {
    if (!resultUrl) return;
    const label = [artistName.trim(), songTitle.trim()].filter(Boolean).join(" — ") || i18n.t("canvasGeneratorSection.spotifyCanvas");
    addAsset({
      kind: "video",
      url: resultUrl,
      label: `Spotify Canvas — ${label}`,
      detail: i18n.t("canvasGeneratorSection.n8sSeamless720x1280LoopStyle", { style: styles.find((s) => s.key === style)?.label ?? style }),
      meta: { canvas: "true", canvasStyle: style, attribution: attribution ? "true" : "false" },
    });
    setAddedToAssets(true);
  }

  async function handleShare() {
    if (!resultUrl) return;
    const caption = [artistName.trim(), songTitle.trim()].filter(Boolean).join(" — ");
    const text = `${t("canvasGeneratorSection.shareTextBase")}${caption ? t("canvasGeneratorSection.shareTextFor", { caption }) : ""}${t("canvasGeneratorSection.shareTextRest")}${attribution ? t("canvasGeneratorSection.shareAttribution") : ""}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: t("canvasGeneratorSection.shareTitle"), text, url: resultUrl });
      } else {
        await navigator.clipboard.writeText(`${text}\n${resultUrl}`);
      }
      setShared(true);
      setTimeout(() => setShared(false), 2000);
    } catch {
      /* user cancelled or clipboard unavailable */
    }
  }

  return (
    <EditorCard
      title={t("canvasGeneratorSection.cardTitle")}
      subtitle={t("canvasGeneratorSection.cardSubtitle")}
      icon={<Clapperboard className="h-4 w-4" />}
      right={
        <span className="rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-[11px] font-black text-primary">
          {t("canvasGeneratorSection.costBadge", { cost: CANVAS_COST })}
        </span>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-widest text-white/50">
              {t("canvasGeneratorSection.coverLabel")} <span className="text-primary">*</span>
            </label>
            <input aria-label={t("canvasGeneratorSection.coverLabel")}
              className={inputClass}
              value={coverUrl}
              onChange={(e) => setCoverUrl(e.target.value)}
              placeholder={t("canvasGeneratorSection.coverPlaceholder")}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-widest text-white/50">
              {t("canvasGeneratorSection.audioLabel")} <span className="font-normal normal-case text-white/30">{t("canvasGeneratorSection.audioLabelNote")}</span>
            </label>
            <input aria-label={t("canvasGeneratorSection.audioLabel")}
              className={inputClass}
              value={audioUrl}
              onChange={(e) => setAudioUrl(e.target.value)}
              placeholder={t("canvasGeneratorSection.audioPlaceholder")}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-widest text-white/50">{t("canvasGeneratorSection.songTitleLabel")}</label>
              <input aria-label={t("canvasGeneratorSection.songTitleLabel")} className={inputClass} value={songTitle} onChange={(e) => setSongTitle(e.target.value)} placeholder={t("canvasGeneratorSection.songTitlePlaceholder")} />
            </div>
            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-widest text-white/50">{t("canvasGeneratorSection.artistLabel")}</label>
              <input aria-label={t("canvasGeneratorSection.artistLabel")} className={inputClass} value={artistName} onChange={(e) => setArtistName(e.target.value)} placeholder={t("canvasGeneratorSection.artistPlaceholder")} />
            </div>
          </div>
          {style === "lyricFlicker" && (
            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-widest text-white/50">
                {t("canvasGeneratorSection.lyricLabel")} <span className="text-primary">*</span>
              </label>
              <input aria-label={t("canvasGeneratorSection.lyricPlaceholder")}
                className={inputClass}
                value={overlayText}
                maxLength={60}
                onChange={(e) => setOverlayText(e.target.value)}
                placeholder={t("canvasGeneratorSection.lyricPlaceholder")}
              />
            </div>
          )}
          <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
            <input
              type="checkbox"
              checked={attribution}
              onChange={(e) => setAttribution(e.target.checked)}
              className="h-4 w-4 accent-[#d4af37]"
            />
            <span className="text-sm text-white/70">
              <BadgeCheck className="mr-1.5 inline h-4 w-4 text-primary" />
              {t("canvasGeneratorSection.attributionLabel")}
            </span>
          </label>
          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {outOfCredits && <OutOfCredits onClose={() => setOutOfCredits(false)} />}
          <button
            type="button"
            onClick={handleGenerate}
            disabled={!canGenerate}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#d4af37] to-[#f5d76e] px-6 py-3 text-sm font-black uppercase tracking-wider text-black shadow-[0_0_24px_rgba(212,175,55,0.35)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
          >
            {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {generating ? t("canvasGeneratorSection.generatingBtn") : t("canvasGeneratorSection.generateBtn", { cost: CANVAS_COST })}
          </button>
          {generating && (
            <p className="text-xs text-white/40">
              {t("canvasGeneratorSection.generatingNote")}
            </p>
          )}
        </div>

        <div className="space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-widest text-white/50">{t("canvasGeneratorSection.loopStyleLabel")}</p>
          <div className="grid grid-cols-2 gap-2">
            {styles.map((s) => (
              <button aria-pressed={style === s.key}
                key={s.key}
                type="button"
                onClick={() => setStyle(s.key)}
                className={`rounded-xl border p-3 text-left transition ${
                  style === s.key
                    ? "border-primary/70 bg-primary/10 shadow-[0_0_16px_rgba(212,175,55,0.25)]"
                    : "border-white/10 bg-white/[0.02] hover:border-white/25"
                }`}
              >
                <p className={`text-xs font-black ${style === s.key ? "text-primary" : "text-white/80"}`}>{s.labelKey ? t(s.labelKey) : s.label}</p>
                <p className="mt-1 text-[11px] leading-snug text-white/40">{s.blurbKey ? t(s.blurbKey) : s.blurb}</p>
              </button>
            ))}
          </div>
          {resultUrl && (
            <div className="rounded-xl border border-primary/30 bg-primary/[0.06] p-3">
              <video
                src={resultUrl}
                className="mx-auto aspect-[9/16] w-full max-w-[180px] rounded-lg border border-white/10"
                autoPlay
                loop
                muted
                playsInline
              />
              <div className="mt-3 flex flex-col gap-2">
                <a
                  href={resultUrl}
                  download="spotify-canvas.mp4"
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-white/10 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-white transition hover:bg-white/20"
                >
                  <Download className="h-4 w-4" /> {t("canvasGeneratorSection.downloadMp4")}
                </a>
                <button
                  type="button"
                  onClick={handleAddToReleaseAssets}
                  disabled={addedToAssets}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-primary/50 bg-primary/10 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-primary transition hover:bg-primary/20 disabled:opacity-60"
                >
                  {addedToAssets ? <Check className="h-4 w-4" /> : <FolderInput className="h-4 w-4" />}
                  {addedToAssets ? t("canvasGeneratorSection.addedToAssets") : t("canvasGeneratorSection.addToAssets")}
                </button>
                {addedToAssets && (
                  <Link
                    href="/distribute"
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-white/70 transition hover:text-white"
                  >
                    {t("canvasGeneratorSection.continueDistribute")}
                  </Link>
                )}
                <button
                  type="button"
                  onClick={handleShare}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-white/70 transition hover:text-white"
                >
                  {shared ? <Check className="h-4 w-4 text-emerald-400" /> : <Share2 className="h-4 w-4" />}
                  {shared ? t("canvasGeneratorSection.sharedLabel") : t("canvasGeneratorSection.shareCanvas")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </EditorCard>
  );
}
