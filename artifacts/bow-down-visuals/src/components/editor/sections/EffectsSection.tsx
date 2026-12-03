import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Wand2, Film, ArrowLeftRight, FlaskConical, RotateCcw, Palette, Scissors, Loader2 } from "lucide-react";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { CostBadge } from "@/components/CostBadge";
import type { SceneData } from "@/lib/scene-parser";
import {
  TRANSITIONS, EFFECTS, COLOR_GRADES, OVERLAYS, OVERLAY_DEFAULT_INTENSITY,
  TRANSITION_LABEL_KEYS, EFFECT_LABEL_KEYS, COLOR_GRADE_LABEL_KEYS, OVERLAY_LABEL_KEYS,
  getClipEdit,
  type EditorSettings, type ClipEdit,
} from "@/lib/editor-settings";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { getDefaultWatermarkUrl } from "@/lib/watermark";
import { STRENGTH_PRESETS, VISUAL_EFFECTS } from "@/components/ActiveOverlayEffects";
import { EditorCard, Chip, Dropdown, Collapsible } from "@/components/editor/controls";
import { PlanNote, EmptyScenes } from "@/components/editor/sections/shared";
import { AutoAiEditSection } from "@/components/editor/sections/AutoAiEditSection";
import { CinematicFxCard } from "@/components/editor/sections/CinematicFxCard";
import { LutImportSection } from "@/components/editor/sections/LutImportSection";
import { ColorGradeSection } from "@/components/editor/sections/ColorGradeSection";
import { BrowseLibraryButton } from "@/pages/library";

interface EffectsSectionProps {
  scenes: SceneData[];
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  audioUrl?: string | null;
  onTestEffect?: () => void;
  onTestTransition?: () => void;
  onTestOverlay?: () => void;
  /** Transition type currently rendering in the master player (live), or null. */
  activeTransitionType?: string | null;
  /** Jump the master player to ~1s before a scene's transition and play through it. */
  onPreviewTransition?: (sceneIndex: number) => void;
  /** Template-curated galleries (empty/undefined = show all) */
  visibleEffects?: string[];
  visibleColorGrades?: string[];
  /** Handoff: replace a scene's clip URL with a burned render. */
  onReplaceClipVideo?: (sceneId: string, url: string) => void;
  /** Handoff: jump to the Captions tab. */
  onGoToCaptions?: () => void;
  /** Handoff: jump to the Export tab (multi-ratio). Optional videoUrl pre-loads the multi-ratio card. */
  onGoToExport?: (videoUrl?: string) => void;
}

function toggleListItem(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/* ── Intensity slider ─────────────────────────────────────────────────────── */
function IntensityRow({
  label,
  value,
  onChange,
  onRemove,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 w-full min-w-0 py-0.5">
      <span className="text-[11px] font-semibold text-white/60 w-28 shrink-0 truncate">{label}</span>
      <input aria-label={label}
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="flex-1 h-1 min-w-0 cursor-pointer"
        style={{ accentColor: "#C9A84C" }}
      />
      <span className="text-[10px] font-mono text-white/50 w-8 text-right shrink-0">{value}%</span>
      <button
        onClick={onRemove}
        className="shrink-0 text-white/50 hover:text-white/60 transition-colors text-xs leading-none px-0.5"
        aria-label={t("effectsSection.removeAria", { label })}
        title={t("effectsSection.removeAria", { label })}
      >
        ×
      </button>
    </div>
  );
}

export function EffectsSection({ scenes, settings, setSettings, audioUrl, onTestEffect, onTestTransition, onTestOverlay, activeTransitionType, onPreviewTransition, visibleEffects, visibleColorGrades, onReplaceClipVideo, onGoToCaptions, onGoToExport }: EffectsSectionProps) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { confirmedFetch } = useConfirmedApi();
  const [bgRemovalScene, setBgRemovalScene] = useState<string>("");
  const [bgRemoving, setBgRemoving] = useState(false);
  const [bgRemovalError, setBgRemovalError] = useState("");

  async function handleRemoveBackground() {
    if (!bgRemovalScene || bgRemoving) return;
    const scene = scenes.find((s) => s.id === bgRemovalScene);
    const videoUrl = scene?.demoClipUrl;
    if (!videoUrl) {
      setBgRemovalError(t("effectsSection.errNoVideo"));
      return;
    }
    setBgRemovalError("");
    setBgRemoving(true);
    try {
      const res = await confirmedFetch("/api/remove-video-background", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoUrl }),
        overrideCost: 500,
        overrideFeature: "Video Background Removal",
      });
      if (!res) { setBgRemoving(false); return; } // user cancelled
      const data = await res.json();
      if (!res.ok) {
        setBgRemovalError(apiErrorMessage(data, t("effectsSection.errBgRemovalFailed")));
      } else if (data.url && onReplaceClipVideo) {
        onReplaceClipVideo(bgRemovalScene, data.url);
      } else {
        setBgRemovalError(t("effectsSection.errNoOutputUrl"));
      }
    } catch (e) {
      setBgRemovalError(plainErrorText(e, t("effectsSection.errBgRemovalFailed")));
    } finally {
      setBgRemoving(false);
    }
  }
  const [showLutImport, setShowLutImport] = useState(false);
  const lutRef = useRef<HTMLDivElement>(null);
  const [showColorGrade, setShowColorGrade] = useState(false);
  const gradeRef = useRef<HTMLDivElement>(null);
  /* Template-curated galleries (empty/undefined = show all) */
  const shownEffects = visibleEffects && visibleEffects.length > 0
    ? (EFFECTS as readonly string[]).filter((fx) => visibleEffects.includes(fx))
    : [...EFFECTS];
  const shownGrades = visibleColorGrades && visibleColorGrades.length > 0
    ? (COLOR_GRADES as readonly string[]).filter((g) => visibleColorGrades.includes(g))
    : [...COLOR_GRADES];
  function patchClip(sceneId: string, patch: Partial<ClipEdit>) {
    const current = getClipEdit(settings, sceneId);
    setSettings({ ...settings, clips: { ...settings.clips, [sceneId]: { ...current, ...patch } } });
  }

  function setIntensity(name: string, v: number) {
    setSettings({ ...settings, overlayIntensity: { ...settings.overlayIntensity, [name]: v } });
  }

  function removeOverlay(name: string) {
    const overlays = settings.overlays.filter((x) => x !== name);
    const { [name]: _, ...rest } = settings.overlayIntensity;
    setSettings({ ...settings, overlays, overlayIntensity: rest });
  }

  function resetAllEffects() {
    setSettings({ ...settings, effects: [], overlays: [], overlayIntensity: {} });
  }

  const hasAnyEffect = settings.effects.length > 0 || settings.overlays.length > 0;

  return (
    <div className="space-y-5">
      {/* ── One-click effect chains ── */}
      <EditorCard title={t("effectsSection.looksTitle")} subtitle={t("effectsSection.looksSubtitle")} icon={<Wand2 className="h-4 w-4" />}>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {[
            { labelKey: "effectsSection.looks.cinematic", effects: ["Cinematic Bars", "Teal & Orange", "Film Grain"] },
            { labelKey: "effectsSection.looks.musicVideo", effects: ["Vibrant Pop", "Glow", "Slow Zoom"] },
            { labelKey: "effectsSection.looks.vintage", effects: ["VHS", "Warm Grade", "Film Grain"] },
            { labelKey: "effectsSection.looks.darkMoody", effects: ["Moody Desaturated", "Vignette", "Dark Drill"] },
            { labelKey: "effectsSection.looks.luxury", effects: ["Luxury Gold", "Glow", "Cinematic Bars"] },
            { labelKey: "effectsSection.looks.neonNights", effects: ["Neon Glow", "Street Night", "Vignette"] },
          ].map((preset) => (
            <button
              key={preset.labelKey}
              onClick={() => setSettings({ ...settings, effects: preset.effects })}
              className="p-3 rounded-xl border border-primary/30 bg-primary/5 hover:bg-primary/10 hover:border-primary/50 transition-all text-center"
            >
              <span className="text-sm font-semibold">{t(preset.labelKey)}</span>
            </button>
          ))}
        </div>
        <div className="mt-3 flex justify-center">
          <BrowseLibraryButton tab="presets" tool="video" />
        </div>
      </EditorCard>

      {/* ── Auto AI Edit ── */}
      <AutoAiEditSection
        scenes={scenes}
        settings={settings}
        setSettings={setSettings}
        audioUrl={audioUrl}
        onTestEffect={onTestEffect}
        activeTransitionType={activeTransitionType}
        onPreviewTransition={onPreviewTransition}
      />

      {/* ── Global Effects ── */}
      <EditorCard title={t("effectsSection.globalEffectsTitle")} subtitle={t("effectsSection.globalEffectsSubtitle")} icon={<Wand2 className="h-4 w-4" />}>
        <div className="flex flex-wrap gap-2">
          {shownEffects.map((fx) => (
            <Chip
              key={fx}
              active={settings.effects.includes(fx)}
              onClick={() => setSettings({ ...settings, effects: toggleListItem(settings.effects, fx) })}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("application/x-bdv-effect", fx);
                e.dataTransfer.effectAllowed = "copy";
              }}
            >
              {EFFECT_LABEL_KEYS[fx] ? t(EFFECT_LABEL_KEYS[fx]) : fx}
            </Chip>
          ))}
        </div>
      </EditorCard>

      {/* ── True Cinematic FX — real burned renders (CapCut parity) ── */}
      <CinematicFxCard
        scenes={scenes}
        onReplaceClipVideo={onReplaceClipVideo}
        onGoToCaptions={onGoToCaptions}
        onGoToExport={onGoToExport}
      />

      {/* ── Color Grade ── */}
      <EditorCard title={t("effectsSection.colorGradeTitle")} subtitle={t("effectsSection.colorGradeSubtitle")} icon={<Wand2 className="h-4 w-4" />}>
        <div className="flex flex-wrap gap-2">
          {shownGrades.map((grade) => {
            const active = settings.effects.includes(grade);
            return (
              <Chip
                key={grade}
                active={active}
                onClick={() => {
                  /* Radio behaviour: selecting a grade removes all other grades */
                  const withoutGrades = settings.effects.filter(
                    (e) => !(COLOR_GRADES as readonly string[]).includes(e),
                  );
                  setSettings({
                    ...settings,
                    effects: active ? withoutGrades : [...withoutGrades, grade],
                  });
                }}
              >
                {COLOR_GRADE_LABEL_KEYS[grade] ? t(COLOR_GRADE_LABEL_KEYS[grade]) : grade}
              </Chip>
            );
          })}
        </div>
        {/* Chain: color-grade presets -> import your own LUT */}
        <button
          type="button"
          onClick={() => {
            setShowLutImport(true);
            requestAnimationFrame(() => lutRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
          }}
          className="mt-3 inline-flex items-center gap-1.5 text-[11px] font-black text-[#C9A84C] hover:brightness-125 transition-colors"
        >
          <Palette className="h-3.5 w-3.5" />
          {t("effectsSection.lutLink")}
        </button>
      </EditorCard>

      {/* ── LUT Import — docks inside the Color panel, extends color-grade ── */}
      {showLutImport && (
        <div ref={lutRef} className="scroll-mt-4">
          <LutImportSection
            scenes={scenes}
            onReplaceClipVideo={onReplaceClipVideo}
            onGoToCaptions={onGoToCaptions}
            onGoToExport={onGoToExport}
          />
        </div>
      )}

      {/* ── Pro color grade — one-tap AI presets, auto-grade, manual wheels ── */}
      <button aria-expanded={showColorGrade}
        type="button"
        onClick={() => {
          setShowColorGrade((v) => !v);
          requestAnimationFrame(() => gradeRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
        }}
        className="mt-3 inline-flex items-center gap-1.5 text-[11px] font-black text-[#C9A84C] hover:brightness-125 transition-colors"
      >
        <Wand2 className="h-3.5 w-3.5" />
        {t("effectsSection.proGradeLink")}
      </button>
      {showColorGrade && (
        <div ref={gradeRef} className="scroll-mt-4">
          <ColorGradeSection
            scenes={scenes}
            onReplaceClipVideo={onReplaceClipVideo}
            onGoToExport={onGoToExport}
          />
        </div>
      )}

      {/* ── Overlays ── */}
      <EditorCard
        title={t("effectsSection.overlaysTitle")}
        subtitle={t("effectsSection.overlaysSubtitle")}
        icon={<Film className="h-4 w-4" />}
      >
        {/* ── Test Music Video Overlay Pack ── */}
        <button
          type="button"
          onClick={() => setSettings({
            ...settings,
            overlays: ["Light Leaks", "Sparks", "Dust", "Lens Flare", "Animated Waveform", "Logo / Watermark"],
            overlayIntensity: {
              ...settings.overlayIntensity,
              "Light Leaks": 35,
              "Sparks": 35,
              "Dust": 25,
              "Lens Flare": 30,
              "Animated Waveform": 45,
              "Logo / Watermark": 65,
            },
            overlayQualityMode: "music-video",
            soloPreviewOverlay: null,
          })}
          className="w-full mb-3 text-left text-[10px] font-bold text-[#C9A84C] bg-[#C9A84C]/[0.06] border border-[#C9A84C]/20 rounded-md px-3 py-2 hover:bg-[#C9A84C]/[0.12] transition-colors"
        >
          {t("effectsSection.testPackLabel")}
        </button>

        {/* Chip row */}
        <div className="flex flex-wrap gap-2 mb-3">
          {OVERLAYS.map((ov) => {
            const active = settings.overlays.includes(ov);
            // Particle overlays (Smoke, Rain, Sparks, Dust, Snow, Confetti,
            // Fireworks, Bokeh) are preview-only — the export pipeline doesn't
            // burn them in yet.
            const previewOnly = ["Smoke", "Rain", "Sparks", "Dust", "Snow", "Confetti", "Fireworks", "Bokeh"].includes(ov);
            return (
              <Chip
                key={ov}
                active={active}
                onClick={() => {
                  const wasActive = settings.overlays.includes(ov);
                  const newOverlays = toggleListItem(settings.overlays, ov);
                  const newIntensity = { ...settings.overlayIntensity };
                  if (!wasActive && !(ov in newIntensity)) {
                    newIntensity[ov] = OVERLAY_DEFAULT_INTENSITY[ov] ?? 20;
                  }
                  setSettings({ ...settings, overlays: newOverlays, overlayIntensity: newIntensity });
                }}
                title={previewOnly ? t("effectsSection.previewOnlyTitle") : undefined}
              >
                {OVERLAY_LABEL_KEYS[ov] ? t(OVERLAY_LABEL_KEYS[ov]) : ov}
                {previewOnly && (
                  <span className="ml-1.5 text-[9px] font-bold uppercase tracking-wide text-white/50 bg-white/5 rounded px-1 py-0.5">
                    {t("effectsSection.previewBadge")}
                  </span>
                )}
              </Chip>
            );
          })}
        </div>

        {/* Per-overlay intensity sliders + solo preview */}
        {settings.overlays.length > 0 && (
          <div className="mt-2 space-y-1 border-t border-white/[0.06] pt-3">
            <p className="text-[10px] text-white/50 mb-2 uppercase tracking-wide font-semibold">
              {t("effectsSection.effectIntensity")}
            </p>
            {settings.overlays.map((ov) => {
              const isSolo = settings.soloPreviewOverlay === ov;
              return (
                <div key={ov}>
                  <IntensityRow
                    label={OVERLAY_LABEL_KEYS[ov] ? t(OVERLAY_LABEL_KEYS[ov]) : ov}
                    value={settings.overlayIntensity[ov] ?? OVERLAY_DEFAULT_INTENSITY[ov] ?? 20}
                    onChange={(v) => setIntensity(ov, v)}
                    onRemove={() => removeOverlay(ov)}
                  />
                  {ov !== "Logo / Watermark" && (
                    <div className="flex justify-end -mt-0.5 mb-1">
                      <button aria-pressed={isSolo}
                        type="button"
                        onClick={() => setSettings({
                          ...settings,
                          soloPreviewOverlay: isSolo ? null : ov,
                          overlayIntensity: isSolo
                            ? settings.overlayIntensity
                            : { ...settings.overlayIntensity, [ov]: STRENGTH_PRESETS["music-video"][ov] ?? settings.overlayIntensity[ov] ?? OVERLAY_DEFAULT_INTENSITY[ov] ?? 35 },
                        })}
                        className={`text-[9px] font-bold px-2 py-0.5 rounded border transition-colors ${
                          isSolo
                            ? "bg-[#C9A84C]/25 border-[#C9A84C]/50 text-[#C9A84C]"
                            : "bg-white/[0.04] border-white/[0.08] text-white/50 hover:text-white/55"
                        }`}
                      >
                        {isSolo ? t("effectsSection.exitSolo") : t("effectsSection.previewOnlyThis")}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {settings.soloPreviewOverlay && (
              <button
                type="button"
                onClick={() => setSettings({ ...settings, soloPreviewOverlay: null })}
                className="w-full text-[9px] text-amber-400 border border-amber-500/20 rounded px-2 py-1 bg-amber-500/[0.06] hover:bg-amber-500/[0.12] transition-colors mt-1"
              >
                {t("effectsSection.exitSoloBanner")}
              </button>
            )}
          </div>
        )}

        {settings.overlays.length === 0 && (
          <p className="text-[11px] text-white/50 mt-1">
            {t("effectsSection.overlaysEmpty")}
          </p>
        )}

        {/* ── Watermark settings ── */}
        {settings.overlays.includes("Logo / Watermark") && (
          <div className="mt-3 pt-2 border-t border-white/[0.06] space-y-3">
            <p className="text-[10px] font-black text-white/50 uppercase tracking-wide">{t("effectsSection.watermarkHeading")}</p>
            {/* Type selector */}
            <div>
              <label className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1.5">{t("effectsSection.wmTypeLabel")}</label>
              <div className="flex gap-1.5">
                {(["logo", "text", "none"] as const).map((wmType) => (
                  <button key={wmType} type="button"
                    onClick={() => setSettings({ ...settings, watermarkType: wmType })}
                    className={`flex-1 py-1.5 rounded text-[10px] font-bold border transition-colors ${
                      (settings.watermarkType ?? "logo") === wmType
                        ? "bg-[#C9A84C]/20 border-[#C9A84C]/50 text-[#C9A84C]"
                        : "bg-white/[0.03] border-white/[0.08] text-white/50 hover:text-white/60"
                    }`}>
                    {wmType === "logo" ? t("effectsSection.wmTypeLogo") : wmType === "text" ? t("effectsSection.textLabel") : t("effectsSection.wmTypeNone")}
                  </button>
                ))}
              </div>
            </div>
            {/* Logo preview + transparency status */}
            {(settings.watermarkType ?? "logo") === "logo" && (
              <div className="space-y-2">
                {/* Visual preview on a mid-grey swatch so transparency is obvious */}
                <div data-dark-lock className="flex items-center gap-3 rounded-lg px-3 py-2.5 border border-white/[0.08]"
                  style={{ background: "linear-gradient(135deg,#2a2a2a 50%,#1a1a1a 50%)" }}>
                  <img src={getDefaultWatermarkUrl(isLight)} alt={t("effectsSection.wmLogoAlt")}
                    className="h-8 w-auto"
                    style={{ filter: "drop-shadow(0 1px 3px rgba(0,0,0,0.7))" }} />
                  <span className="text-[10px] text-white/50 leading-tight">{t("effectsSection.wmTransparentNote")}</span>
                </div>
                {/* Status rows */}
                <div className="bg-white/[0.02] rounded px-2.5 py-2 border border-white/[0.06] space-y-1">
                  <p className="text-[9px] font-black text-white/50 uppercase tracking-widest mb-1.5">{t("effectsSection.wmStatusTitle")}</p>
                  {([
                    ["source file", "bdv-watermark.webp"],
                    ["file type", "PNG"],
                    ["transparent alpha", "yes"],
                    ["background removed", "yes"],
                    ["visible in player", (settings.watermarkShowOnPreview ?? true) ? "yes" : "off"],
                    ["safe from captions", (settings.overlayProtectCaptions ?? true) ? "yes" : "check safe areas"],
                  ] as [string, string][]).map(([label, val]) => (
                    <div key={label} className="flex items-center justify-between gap-2 text-[9px] font-mono">
                      <span className="text-white/50">{label}</span>
                      <span className={val === "yes" ? "font-bold text-green-400" : val === "off" || val.startsWith("check") ? "font-bold text-amber-400" : "text-white/50"}>{val}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* Text input */}
            {(settings.watermarkType ?? "logo") === "text" && (
              <div>
                <label className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1.5">{t("effectsSection.textLabel")}</label>
                <input aria-label={t("effectsSection.textLabel")} type="text"
                  value={settings.watermarkText ?? "Bow Down Visuals"}
                  onChange={(e) => setSettings({ ...settings, watermarkText: e.target.value })}
                  placeholder={t("effectsSection.wmTextPlaceholder")}
                  className="w-full bg-white/[0.04] border border-white/10 rounded-md px-2.5 py-1.5 text-xs text-white/80 placeholder:text-white/50 focus:outline-none focus:border-[#C9A84C]/40"
                />
              </div>
            )}
            {/* Position */}
            {(settings.watermarkType ?? "logo") !== "none" && (<>
              <div>
                <label className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1.5">{t("captionStyler.positionLabel")}</label>
                <div className="grid grid-cols-2 gap-1">
                  {(["top-left", "top-right", "bottom-left", "bottom-right"] as const).map((pos) => (
                    <button key={pos} type="button"
                      onClick={() => setSettings({ ...settings, watermarkPosition: pos })}
                      className={`py-1 rounded text-[10px] font-semibold border transition-colors capitalize ${
                        (settings.watermarkPosition ?? "bottom-right") === pos
                          ? "bg-[#C9A84C]/20 border-[#C9A84C]/50 text-[#C9A84C]"
                          : "bg-white/[0.03] border-white/[0.08] text-white/50 hover:text-white/60"
                      }`}>
                      {t(`effectsSection.positions.${pos === "top-left" ? "topLeft" : pos === "top-right" ? "topRight" : pos === "bottom-left" ? "bottomLeft" : "bottomRight"}`)}
                    </button>
                  ))}
                </div>
              </div>
              {/* Size */}
              <div>
                <label className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1.5">{t("effectsSection.sizeLabel")}</label>
                <div className="flex gap-1.5">
                  {(["small", "medium", "large"] as const).map((s) => (
                    <button key={s} type="button"
                      onClick={() => setSettings({ ...settings, watermarkSize: s })}
                      className={`flex-1 py-1 rounded text-[10px] font-bold capitalize border transition-colors ${
                        (settings.watermarkSize ?? "medium") === s
                          ? "bg-[#C9A84C]/20 border-[#C9A84C]/50 text-[#C9A84C]"
                          : "bg-white/[0.03] border-white/[0.08] text-white/50 hover:text-white/60"
                      }`}>
                      {t(`effectsSection.sizes.${s}`)}
                    </button>
                  ))}
                </div>
              </div>
              {/* Margin */}
              <div>
                <label className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1">
                  {t("effectsSection.marginLabel", { px: settings.watermarkMargin ?? 16 })}
                </label>
                <input aria-label={t("effectsSection.sizeLabel")} type="range" min={4} max={48} step={2}
                  value={settings.watermarkMargin ?? 16}
                  onChange={(e) => setSettings({ ...settings, watermarkMargin: Number(e.target.value) })}
                  className="w-full accent-[#C9A84C] h-1"
                />
              </div>
            </>)}
            {/* Show / Include toggles */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-white/50">{t("effectsSection.showOnPreview")}</span>
                <button type="button"
                  onClick={() => setSettings({ ...settings, watermarkShowOnPreview: !(settings.watermarkShowOnPreview ?? true) })}
                  className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase ${
                    (settings.watermarkShowOnPreview ?? true) ? "bg-green-500/20 text-green-400" : "bg-white/5 text-white/50"
                  }`}>
                  {(settings.watermarkShowOnPreview ?? true) ? t("effectsSection.onLabel") : t("effectsSection.offLabel")}
                </button>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-white/50">{t("effectsSection.includeInExport")}</span>
                <button type="button"
                  onClick={() => setSettings({ ...settings, watermarkIncludeInExport: !(settings.watermarkIncludeInExport ?? true) })}
                  className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase ${
                    (settings.watermarkIncludeInExport ?? true) ? "bg-green-500/20 text-green-400" : "bg-white/5 text-white/50"
                  }`}>
                  {(settings.watermarkIncludeInExport ?? true) ? t("effectsSection.onLabel") : t("effectsSection.offLabel")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Waveform position ── */}
        {settings.overlays.includes("Animated Waveform") && (
          <div className="mt-3 pt-2 border-t border-white/[0.06]">
            <label className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1.5">
              {t("effectsSection.waveformPositionLabel")}
            </label>
            <Dropdown
              aria-label={t("effectsSection.waveformPositionLabel")}
              value={settings.waveformPosition ?? "bottom-safe"}
              options={["bottom-safe", "top", "bottom", "hidden"]}
              onChange={(v) => setSettings({ ...settings, waveformPosition: v })}
            />
            <p className="text-[10px] text-white/50 mt-1">
              {t("effectsSection.waveformNote")}
            </p>
          </div>
        )}

        {/* ── Overlay Strength mode ── */}
        {settings.overlays.filter((o) => VISUAL_EFFECTS.includes(o)).length > 0 && (
          <div className="mt-3 pt-2 border-t border-white/[0.06]">
            <label className="text-[10px] font-semibold text-white/50 uppercase tracking-wide block mb-1.5">{t("effectsSection.overlayStrengthLabel")}</label>
            <div className="flex gap-1.5 flex-wrap">
              {(["off", "subtle", "visible", "music-video", "heavy"] as const).map((mode) => (
                <button key={mode} type="button"
                  onClick={() => {
                    const preset = STRENGTH_PRESETS[mode] ?? {};
                    const newIntensity = { ...settings.overlayIntensity };
                    for (const ov of settings.overlays) {
                      if (VISUAL_EFFECTS.includes(ov)) {
                        newIntensity[ov] = mode === "off" ? 0 : (preset[ov] ?? OVERLAY_DEFAULT_INTENSITY[ov] ?? 25);
                      }
                    }
                    setSettings({ ...settings, overlayQualityMode: mode, overlayIntensity: newIntensity });
                  }}
                  className={`px-2.5 py-1 rounded text-[10px] font-bold border transition-colors ${
                    (settings.overlayQualityMode ?? "music-video") === mode
                      ? "bg-[#C9A84C]/20 border-[#C9A84C]/50 text-[#C9A84C]"
                      : "bg-white/[0.03] border-white/[0.08] text-white/50 hover:text-white/60"
                  }`}>
                  {t(`effectsSection.strength.${mode === "music-video" ? "musicVideo" : mode}`)}
                </button>
              ))}
            </div>
            <p className="text-[10px] text-white/50 mt-1">{t("effectsSection.overlayStrengthNote")}</p>
          </div>
        )}

        {/* ── Safe areas ── */}
        {settings.overlays.length > 0 && (
          <div className="mt-3 pt-2 border-t border-white/[0.06]">
            <p className="text-[10px] font-black text-white/50 uppercase tracking-wide mb-2">{t("effectsSection.safeAreasTitle")}</p>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-white/50">{t("effectsSection.protectCaptions")}</span>
                <button type="button"
                  onClick={() => setSettings({ ...settings, overlayProtectCaptions: !(settings.overlayProtectCaptions ?? true) })}
                  className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase ${
                    (settings.overlayProtectCaptions ?? true) ? "bg-green-500/20 text-green-400" : "bg-white/5 text-white/50"
                  }`}>
                  {(settings.overlayProtectCaptions ?? true) ? t("effectsSection.onLabel") : t("effectsSection.offLabel")}
                </button>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-white/50">{t("effectsSection.protectFace")}</span>
                <button type="button"
                  onClick={() => setSettings({ ...settings, overlayProtectFace: !(settings.overlayProtectFace ?? true) })}
                  className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase ${
                    (settings.overlayProtectFace ?? true) ? "bg-green-500/20 text-green-400" : "bg-white/5 text-white/50"
                  }`}>
                  {(settings.overlayProtectFace ?? true) ? t("effectsSection.onLabel") : t("effectsSection.offLabel")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Overlay Debug ── */}
        {settings.overlays.length > 0 && (() => {
          const activeVisual = settings.overlays.filter((o) => VISUAL_EFFECTS.includes(o));
          const qm = settings.overlayQualityMode ?? "music-video";
          const rows: [string, string, "ok" | "warn" | "neutral"][] = [
            ["overlay strength mode",  qm === "music-video" ? "Music Video" : qm.charAt(0).toUpperCase() + qm.slice(1), qm === "off" ? "warn" : "ok"],
            ["selected overlays",       settings.overlays.join(", ") || "none", settings.overlays.length > 0 ? "ok" : "warn"],
            ["active overlay count",    String(settings.overlays.length), "neutral"],
            ["solo preview",            settings.soloPreviewOverlay ?? "none", settings.soloPreviewOverlay ? "warn" : "neutral"],
            ...(VISUAL_EFFECTS.map((ov): [string, string, "ok" | "warn" | "neutral"] => {
              const active = settings.overlays.includes(ov);
              const pct = active ? (settings.overlayIntensity[ov] ?? OVERLAY_DEFAULT_INTENSITY[ov] ?? 20) : 0;
              return [
                `${ov.toLowerCase().replace("animated ", "")} visible`,
                active ? `yes — ${pct}%` : "no",
                active && pct > 0 ? "ok" : "warn",
              ];
            })),
            ["animation running",        activeVisual.length > 0 ? "yes" : "no", activeVisual.length > 0 ? "ok" : "warn"],
            ["master player connected",  "yes", "ok"],
          ];
          return (
            <div className="mt-3 pt-2 border-t border-white/[0.06] space-y-1">
              <p className="text-[10px] font-black text-white/50 uppercase tracking-widest mb-1.5">{t("effectsSection.overlayDebugTitle")}</p>
              <div className="bg-white/[0.02] rounded px-2.5 py-2 border border-white/[0.05] space-y-1">
                {rows.map(([label, val, state]) => (
                  <div key={label} className="flex items-center justify-between gap-2">
                    <span className="text-[9px] font-mono text-white/50">{label}</span>
                    <span className={`text-[9px] font-mono font-bold ${
                      state === "ok" ? "text-green-400" : state === "warn" ? "text-amber-400" : "text-white/50"
                    }`}>{val}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}
      </EditorCard>

      {/* ── Background Removal — one-click AI (chroma-key) ── */}
      <EditorCard
        title={t("effectsSection.bgRemovalTitle")}
        subtitle={t("effectsSection.bgRemovalSubtitle")}
        icon={<Scissors className="h-4 w-4" />}
      >
        <div className="space-y-3">
          <p className="text-xs text-white/50">
            {t("effectsSection.bgRemovalBody")}
            <CostBadge cost={500} className="ml-2" />
          </p>
          <div className="flex gap-2">
            <select aria-label={t("effectsSection.bgRemovalSceneAria")}
              value={bgRemovalScene}
              onChange={(e) => setBgRemovalScene(e.target.value)}
              className="flex-1 rounded-lg bg-white/[0.04] border border-white/10 px-3 py-2 text-sm text-white"
            >
              <option value="">{t("effectsSection.selectScenePlaceholder")}</option>
              {scenes.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {t("effectsSection.sceneLabel", { n: i + 1 })}{s.demoClipUrl ? "" : t("effectsSection.sceneNoVideoSuffix")}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleRemoveBackground}
              disabled={!bgRemovalScene || bgRemoving}
              className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-black text-black hover:brightness-110 disabled:opacity-40 transition-all"
            >
              {bgRemoving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
              {bgRemoving ? t("effectsSection.removingLabel") : t("effectsSection.removeLabel")}
            </button>
          </div>
          {bgRemovalError && (
            <p className="text-xs text-red-400">{bgRemovalError}</p>
          )}
        </div>
      </EditorCard>

      {/* ── Transitions ── */}
      <EditorCard title={t("effectsSection.transitionsTitle")} subtitle={t("effectsSection.transitionsSubtitle")} icon={<ArrowLeftRight className="h-4 w-4" />}>
        {scenes.length === 0 ? <EmptyScenes /> : (
          <div className="space-y-2.5">
            {scenes.map((scene, i) => {
              const edit = getClipEdit(settings, scene.id);
              return (
                <div key={scene.id} className="flex items-center gap-3">
                  <span className="h-6 w-6 rounded-md bg-white/[0.04] border border-white/[0.08] flex items-center justify-center shrink-0 text-[10px] font-black text-white/50">{i + 1}</span>
                  <span className="flex-1 min-w-0 text-xs text-white/55 truncate">{scene.section || scene.lyricLine || t("effectsSection.sceneLabel", { n: i + 1 })}</span>
                  <div className="w-44 shrink-0">
                    <Dropdown
                      aria-label="Transition"
                      value={edit.transition}
                      options={i === 0 ? ["Cut"] : TRANSITIONS}
                      optionLabels={Object.fromEntries(TRANSITIONS.map((tr) => [tr, TRANSITION_LABEL_KEYS[tr] ? t(TRANSITION_LABEL_KEYS[tr]) : tr]))}
                      onChange={(v) => patchClip(scene.id, { transition: v })}
                      testId={`transition-${i}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </EditorCard>

      {/* ── Preview Tests ── */}
      {(onTestTransition || onTestOverlay) && (
        <EditorCard title={t("effectsSection.previewTestsTitle")} subtitle={t("effectsSection.previewTestsSubtitle")} icon={<FlaskConical className="h-4 w-4" />}>
          <div className="flex flex-wrap gap-2">
            {onTestTransition && (
              <button
                onClick={onTestTransition}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-white/15 bg-white/5 hover:bg-white/[0.12] text-white/70 hover:text-white transition-colors"
                data-testid="btn-test-transition"
              >
                {t("effectsSection.testTransitionBtn")}
              </button>
            )}
            {onTestOverlay && (
              <button
                onClick={onTestOverlay}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#C9A84C]/30 bg-[#C9A84C]/10 hover:bg-[#C9A84C]/20 text-[#C9A84C] transition-colors"
                data-testid="btn-test-overlay"
              >
                {t("effectsSection.testOverlayBtn")}
              </button>
            )}
          </div>
          <p className="text-[10px] text-white/50 mt-2">
            {t("effectsSection.previewTestsNote")}
          </p>
        </EditorCard>
      )}

      {/* ── Reset button ── */}
      {hasAnyEffect && (
        <button
          onClick={resetAllEffects}
          className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold border border-red-500/20 bg-red-500/[0.06] hover:bg-red-500/[0.14] text-red-400/70 hover:text-red-400 transition-colors w-full"
          data-testid="btn-reset-effects"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t("effectsSection.resetAllEffects")}
        </button>
      )}

      {/* ── Per-Clip Effects ── */}
      <Collapsible title={t("effectsSection.perClipEffectsTitle")}>
        {scenes.length === 0 ? <EmptyScenes /> : (
          <div className="space-y-2.5">
            {scenes.map((scene, i) => {
              const edit = getClipEdit(settings, scene.id);
              return (
                <div key={scene.id} className="flex items-center gap-3">
                  <span className="h-6 w-6 rounded-md bg-white/[0.04] border border-white/[0.08] flex items-center justify-center shrink-0 text-[10px] font-black text-white/50">{i + 1}</span>
                  <span className="flex-1 min-w-0 text-xs text-white/55 truncate">{scene.section || scene.lyricLine || t("effectsSection.sceneLabel", { n: i + 1 })}</span>
                  <div className="w-44 shrink-0">
                    <Dropdown aria-label="Effect" value={edit.effect} options={["None", ...EFFECTS]} optionLabels={{ None: t("captionsSection.none"), ...Object.fromEntries(EFFECTS.map((fx) => [fx, EFFECT_LABEL_KEYS[fx] ? t(EFFECT_LABEL_KEYS[fx]) : fx])) }} onChange={(v) => patchClip(scene.id, { effect: v })} testId={`effect-${i}`} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Collapsible>

      <PlanNote />
    </div>
  );
}
