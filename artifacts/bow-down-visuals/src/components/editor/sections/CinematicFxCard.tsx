import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Clapperboard, Sparkles, Loader2, Share2, Link2, Check,
  ArrowRight, CalendarClock, Download, Film,
} from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useToast } from "@/hooks/use-toast";
import { EditorCard, Chip } from "@/components/editor/controls";
import { getCreditCost } from "@/lib/credit-costs";

/* ── True Cinematic FX (CapCut parity) ──────────────────────────────────────
 * Renders REAL burned-in effects server-side via POST /api/cinematic-fx
 * (pure ffmpeg — 150 Visual Bucs). The old Effects-tab chips for VHS /
 * Cinematic Bars / Camera Shake were CSS-preview approximations only; this
 * card burns the actual thing: crop-wobble shake, drawbox letterbox bars,
 * VHS (noise + scanlines + tracking-line wobble + chromatic aberration),
 * and animated film grain.
 * Lives INSIDE the Effects tab — no new sidebar item, no new page. */

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const CINEMATIC_FX_PRICE = getCreditCost("/api/cinematic-fx")?.cost ?? 150;

/* The `name` values are stored/API data (the burn payload sends them
   verbatim) and stay English forever; nameKey/descKey/noteKey are the
   display-only keys (C6-02 class). chipKey is the "True "-stripped
   display name the chips and notes render. */
const FX_OPTIONS: {
  name: string;
  nameKey: string;
  chipKey: string;
  descKey: string;
  noteKey: string;
  noteExact: boolean;
}[] = [
  {
    name: "True Camera Shake",
    nameKey: "cinematicFxCard.fxShakeName",
    chipKey: "cinematicFxCard.fxShakeChip",
    descKey: "cinematicFxCard.fxShakeDesc",
    noteKey: "cinematicFxCard.noteApprox",
    noteExact: false,
  },
  {
    name: "True Letterbox Cinematic Bars",
    nameKey: "cinematicFxCard.fxLetterboxName",
    chipKey: "cinematicFxCard.fxLetterboxChip",
    descKey: "cinematicFxCard.fxLetterboxDesc",
    noteKey: "cinematicFxCard.noteExactMatch",
    noteExact: true,
  },
  {
    name: "True VHS",
    nameKey: "cinematicFxCard.fxVhsName",
    chipKey: "cinematicFxCard.fxVhsChip",
    descKey: "cinematicFxCard.fxVhsDesc",
    noteKey: "cinematicFxCard.noteApprox",
    noteExact: false,
  },
  {
    name: "Film Grain",
    nameKey: "cinematicFxCard.fxGrainName",
    chipKey: "cinematicFxCard.fxGrainChip",
    descKey: "cinematicFxCard.fxGrainDesc",
    noteKey: "cinematicFxCard.noteClose",
    noteExact: true,
  },
];

const FX_NAME_KEYS: Record<string, string> = Object.fromEntries(FX_OPTIONS.map((o) => [o.name, o.nameKey]));

function toggleListItem(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

export function CinematicFxCard({
  scenes,
  onReplaceClipVideo,
  onGoToCaptions,
  onGoToExport,
}: {
  scenes: SceneData[];
  /** Replaces a scene's clip URL with the burned render. */
  onReplaceClipVideo?: (sceneId: string, url: string) => void;
  /** Handoff: jump to the Captions tab. */
  onGoToCaptions?: () => void;
  /** Handoff: jump to the Export tab (multi-ratio). */
  onGoToExport?: () => void;
}) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const isLight = useIsLightTheme();
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>(["True Letterbox Cinematic Bars"]);
  const [intensity, setIntensity] = useState(60);
  const [attribution, setAttribution] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [shared, setShared] = useState(false);

  const clips = useMemo(() => scenes.filter((s) => s.demoClipUrl), [scenes]);
  const activeScene = clips.find((s) => s.id === sceneId) ?? clips[0] ?? null;

  async function handleBurn() {
    if (!activeScene?.demoClipUrl) {
      toast({ title: t("cinematicFxCard.toastNoClipTitle"), description: t("cinematicFxCard.toastNoClipDesc"), variant: "destructive" });
      return;
    }
    if (selected.length === 0) {
      toast({ title: t("cinematicFxCard.toastPickTitle"), description: t("cinematicFxCard.toastPickDesc"), variant: "destructive" });
      return;
    }
    setBusy(true);
    setError(null);
    setResultUrl(null);
    try {
      const res = await confirmedFetch("/api/cinematic-fx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoUrl: activeScene.demoClipUrl,
          effects: selected,
          intensity,
          attribution,
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const body = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setError(t("cinematicFxCard.errOutOfBucs"));
        return;
      }
      if (!res.ok || !body.url) throw new Error(apiErrorMessage(body, t("cinematicFxCard.errRenderFailed")));
      setResultUrl(body.url as string);
      toast({
        title: t("cinematicFxCard.toastBurnedTitle"),
        description: t("cinematicFxCard.toastBurnedDesc", { list: selected.map((n) => t(FX_NAME_KEYS[n] ?? n)).join(" + ") }),
      });
    } catch (err) {
      setError(plainErrorText(err, t("cinematicFxCard.errRefunded")));
    } finally {
      setBusy(false);
    }
  }

  /* ── Virality: one-tap share of the burned clip ── */
  async function handleNativeShare() {
    if (!resultUrl) return;
    try {
      if (navigator.share) {
        await navigator.share({
          title: t("cinematicFxCard.shareTitle"),
          text: t("cinematicFxCard.shareText"),
          url: resultUrl,
        });
      } else {
        await navigator.clipboard.writeText(resultUrl);
        setShared(true);
        setTimeout(() => setShared(false), 2000);
      }
    } catch { /* user cancelled */ }
  }

  async function handleCopyLink() {
    if (!resultUrl) return;
    try {
      await navigator.clipboard.writeText(resultUrl);
      setShared(true);
      setTimeout(() => setShared(false), 2000);
    } catch { /* clipboard unavailable */ }
  }

  function socialShareHref(network: "x" | "facebook" | "whatsapp" | "telegram") {
    if (!resultUrl) return "#";
    const url = encodeURIComponent(resultUrl);
    const text = encodeURIComponent(t("cinematicFxCard.shareText"));
    switch (network) {
      case "x": return `https://twitter.com/intent/tweet?text=${text}&url=${url}`;
      case "facebook": return `https://www.facebook.com/sharer/sharer.php?u=${url}`;
      case "whatsapp": return `https://wa.me/?text=${text}%20${url}`;
      case "telegram": return `https://t.me/share/url?url=${url}&text=${text}`;
    }
  }

  if (clips.length === 0) return null;

  return (
    <EditorCard
      title={t("cinematicFxCard.cardTitle")}
      subtitle={t("cinematicFxCard.cardSubtitle")}
      icon={<Clapperboard className="h-4 w-4" />}
    >
      <p className="text-[11px] text-white/50 mb-3">
        {t("cinematicFxCard.introPre")}{" "}
        <span className="text-white/60 font-semibold">{t("cinematicFxCard.introMid1")}</span>{t("cinematicFxCard.introMid2")}{" "}
        <span className="text-[#C9A84C] font-semibold">{t("cinematicFxCard.introGold")}</span>{t("cinematicFxCard.introPost", { price: CINEMATIC_FX_PRICE })}
      </p>

      {/* Scene picker */}
      <div className="flex items-center gap-2 mb-3">
        <span className="text-[11px] font-semibold text-white/50 shrink-0">{t("cinematicFxCard.clipLabel")}</span>
        <select aria-label={t("cinematicFxCard.clipLabel")}
          value={activeScene?.id ?? ""}
          onChange={(e) => setSceneId(e.target.value)}
          data-testid="cinematic-fx-scene-picker"
          className="flex-1 min-w-0 bg-white/[0.04] border border-white/[0.1] rounded-lg px-3 py-2 text-sm text-white/80 focus:outline-none focus:border-primary/40 transition-colors"
          style={{ colorScheme: isLight ? "light" : "dark" }}
        >
          {clips.map((s, i) => (
            <option key={s.id} value={s.id}>
              {s.section ? t("cinematicFxCard.sceneOptionSection", { n: i + 1, section: s.section }) : t("cinematicFxCard.sceneOption", { n: i + 1 })}
            </option>
          ))}
        </select>
      </div>

      {/* Effect picker */}
      <div className="flex flex-wrap gap-1.5 mb-1.5">
        {FX_OPTIONS.map((fx) => (
          <Chip
            key={fx.name}
            active={selected.includes(fx.name)}
            onClick={() => setSelected(toggleListItem(selected, fx.name))}
          >
            {t(fx.chipKey)}
          </Chip>
        ))}
      </div>
      {/* Honest WYSIWYG notes */}
      <div className="space-y-1 mb-3">
        {selected.map((name) => {
          const fx = FX_OPTIONS.find((o) => o.name === name);
          if (!fx) return null;
          return (
            <p key={name} className="text-[10px] leading-snug text-white/50">
              <span className="font-bold text-white/55">{t(fx.chipKey)}:</span>{" "}
              {t(fx.descKey)}{" "}
              <span className={fx.noteExact ? "text-green-400/80 font-semibold" : "text-amber-400 font-semibold"}>
                {fx.noteExact ? "✓ " : "⚠ "}{t(fx.noteKey)}.
              </span>
            </p>
          );
        })}
        {selected.length === 0 && (
          <p className="text-[10px] text-white/50">{t("cinematicFxCard.pickAtLeast")}</p>
        )}
      </div>

      {/* Intensity */}
      <div className="flex items-center gap-2 mb-3">
        <span className="text-[11px] font-semibold text-white/60 w-24 shrink-0">{t("cinematicFxCard.intensity")}</span>
        <input aria-label={t("cinematicFxCard.intensity")}
          type="range" min={10} max={100} value={intensity}
          onChange={(e) => setIntensity(Number(e.target.value))}
          className="flex-1 h-1 min-w-0 cursor-pointer" style={{ accentColor: "#C9A84C" }}
          data-testid="cinematic-fx-intensity"
        />
        <span className="text-[10px] font-mono text-white/50 w-10 text-right shrink-0">{intensity}%</span>
      </div>

      {/* Attribution — free burned tag (virality) */}
      <button aria-pressed={attribution}
        type="button"
        onClick={() => setAttribution(!attribution)}
        data-testid="cinematic-fx-attribution"
        className={`w-full mb-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 transition-colors ${
          attribution
            ? "border-[#C9A84C]/40 bg-[#C9A84C]/[0.08]"
            : "border-white/[0.08] bg-white/[0.02] hover:border-white/15"
        }`}
      >
        <span className="text-left">
          <span className="block text-[11px] font-bold text-white/75">
            {t("cinematicFxCard.tagTitle")}
          </span>
          <span className="block text-[10px] text-white/50">
            {t("cinematicFxCard.tagDesc")}
          </span>
        </span>
        <span className={`shrink-0 px-2 py-0.5 rounded text-[9px] font-black uppercase ${
          attribution ? "bg-[#C9A84C]/25 text-[#C9A84C]" : "bg-white/5 text-white/50"
        }`}>
          {attribution ? t("common.on") : t("common.off")}
        </span>
      </button>

      {/* Burn button */}
      <button
        type="button" onClick={handleBurn} disabled={busy || selected.length === 0}
        data-testid="cinematic-fx-burn"
        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-black text-sm
          bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black
          hover:from-[#e0bc58] hover:to-[#a5853a] transition-all shadow-lg shadow-[#C9A84C]/20
          disabled:opacity-50 disabled:cursor-wait"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
        {busy ? t("cinematicFxCard.burningFx") : t("cinematicFxCard.burnBtn", { price: CINEMATIC_FX_PRICE })}
      </button>
      {error && (
        <p role="alert" className="text-[11px] text-red-400 mt-2" data-testid="cinematic-fx-error">{error}</p>
      )}

      {/* Result + handoff chain */}
      {resultUrl && (
        <div className="mt-3 rounded-xl border border-[#C9A84C]/30 bg-white/[0.02] p-2.5" data-testid="cinematic-fx-result">
          <video src={resultUrl} controls playsInline
            className="w-full max-h-44 object-contain rounded-lg bg-black" />
          <div className="flex flex-wrap gap-2 mt-2.5">
            {onReplaceClipVideo && activeScene && (
              <button
                type="button"
                onClick={() => {
                  onReplaceClipVideo(activeScene.id, resultUrl);
                  toast({ title: t("cinematicFxCard.toastAddedTitle"), description: t("cinematicFxCard.toastAddedDesc") });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-black
                  bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black hover:from-[#e0bc58] hover:to-[#a5853a]"
                data-testid="cinematic-fx-use-in-editor"
              >
                <Film className="h-3.5 w-3.5" /> {t("cinematicFxCard.useInEditor")}
              </button>
            )}
            <a
              href={resultUrl} download="cinematic-fx.mp4"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold
                border border-white/15 text-white/70 hover:text-white hover:border-white/30"
              data-testid="cinematic-fx-download"
            >
              <Download className="h-3.5 w-3.5" /> {t("common.download")}
            </a>
            <button
              type="button" onClick={handleNativeShare}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-black
                bg-[#E8C468] text-black hover:bg-[#f0d47e]"
              data-testid="cinematic-fx-share"
            >
              {shared ? <Check className="h-3.5 w-3.5" /> : <Share2 className="h-3.5 w-3.5" />}
              {shared ? t("common.copied") : t("common.share")}
            </button>
            <button
              type="button" onClick={handleCopyLink}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold
                border border-white/15 text-white/70 hover:text-white hover:border-white/30"
              data-testid="cinematic-fx-copy-link"
            >
              <Link2 className="h-3.5 w-3.5" /> {t("cinematicFxCard.copyLink")}
            </button>
          </div>
          {/* Social intents */}
          <div className="flex flex-wrap gap-1.5 mt-2">
            {(["x", "facebook", "whatsapp", "telegram"] as const).map((net) => (
              <a key={net} href={socialShareHref(net)} target="_blank" rel="noreferrer"
                className="px-2.5 py-1 rounded-md text-[10px] font-bold capitalize border border-white/[0.08]
                  text-white/50 hover:text-white/75 hover:border-white/20 transition-colors"
                data-testid={`cinematic-fx-share-${net}`}
              >
                {net === "x" ? "X" : net}
              </a>
            ))}
          </div>
          {/* Handoff chain: captions → multi-ratio export → scheduler */}
          <div className="flex flex-wrap items-center gap-1.5 mt-3 pt-2.5 border-t border-white/[0.06]">
            <span className="text-[10px] font-black uppercase tracking-wide text-white/50 mr-1">{t("cinematicFxCard.nextLabel")}</span>
            {onGoToCaptions && (
              <button
                type="button" onClick={onGoToCaptions}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold
                  border border-[#C9A84C]/30 text-[#C9A84C] hover:bg-[#C9A84C]/10 transition-colors"
                data-testid="cinematic-fx-goto-captions"
              >
                {t("cinematicFxCard.captionsBtn")} <ArrowRight className="h-3 w-3" />
              </button>
            )}
            {onGoToExport && (
              <button
                type="button" onClick={onGoToExport}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold
                  border border-[#C9A84C]/30 text-[#C9A84C] hover:bg-[#C9A84C]/10 transition-colors"
                data-testid="cinematic-fx-goto-export"
              >
                {t("cinematicFxCard.multiRatioExport")} <ArrowRight className="h-3 w-3" />
              </button>
            )}
            <a
              href="/scheduler"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold
                border border-[#C9A84C]/30 text-[#C9A84C] hover:bg-[#C9A84C]/10 transition-colors"
              data-testid="cinematic-fx-goto-scheduler"
            >
              <CalendarClock className="h-3 w-3" /> {t("cinematicFxCard.schedulerBtn")} <ArrowRight className="h-3 w-3" />
            </a>
          </div>
        </div>
      )}
    </EditorCard>
  );
}
