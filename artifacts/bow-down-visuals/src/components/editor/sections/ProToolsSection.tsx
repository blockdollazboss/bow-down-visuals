import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import {
  SlidersHorizontal, Sparkles, RotateCw, FlipHorizontal2, FlipVertical2,
  Gauge, Scissors, Droplets, Pipette, RefreshCw, Loader2, Wand2,
} from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import {
  getClipEdit,
  defaultColorCorrection,
  defaultProTools,
  proToolsActive,
  GRADE_PRESET_CORRECTIONS,
  COLOR_GRADE_LABEL_KEYS,
  SPEED_PRESETS,
  SPEED_CURVE_PRESETS,
  speedAt,
  CROP_ASPECTS,
  type ClipEdit,
  type EditorSettings,
  type ProToolsSettings,
  type ColorCorrectionSettings,
  type CropAspect,
} from "@/lib/editor-settings";
import {
  autoLevelsFromFrame,
  detectChromaColor,
  captureFrameDataUrl,
  samplePixelHex,
} from "@/lib/pro-tools-preview";
import { EditorCard, Collapsible, Chip } from "@/components/editor/controls";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { MotionTrackCard } from "./MotionTrackCard";
import { ColorCurvesPanel } from "./ColorCurvesPanel";
import { SpeedSegmentsPanel } from "./SpeedSegmentsPanel";
import { MaskCard } from "./MaskCard";
import { FillerRemoverCard } from "./FillerRemoverCard";
import { TranscriptCutCard } from "./TranscriptCutCard";
import { useToast } from "@/hooks/use-toast";

/* ── Pro Tools tab ───────────────────────────────────────────────────────
 * Per-clip professional tools: color correction, chroma key, speed, reverse,
 * rotate/flip, crop. Every card follows the standing directive: a prominent
 * ✨ AI/auto one-tap button as the DEFAULT surface, with manual controls
 * behind an "Advanced" toggle (Collapsible). Never manual-only.
 *
 * Every control writes into ClipEdit.proTools, which flows to the real
 * server-side FFmpeg export via FinalVideoExport → clipProTools →
 * buildProToolsFilterChain() (api-server: pro-tools-ffmpeg.ts).
 */

const SLIDERS: { key: keyof ColorCorrectionSettings; labelKey: string }[] = [
  { key: "brightness", labelKey: "proToolsSection.sliders.brightness" },
  { key: "contrast", labelKey: "proToolsSection.sliders.contrast" },
  { key: "saturation", labelKey: "proToolsSection.sliders.saturation" },
  { key: "temperature", labelKey: "proToolsSection.sliders.temperature" },
  { key: "tint", labelKey: "proToolsSection.sliders.tint" },
  { key: "highlights", labelKey: "proToolsSection.sliders.highlights" },
  { key: "shadows", labelKey: "proToolsSection.sliders.shadows" },
  { key: "vibrance", labelKey: "proToolsSection.sliders.vibrance" },
  { key: "exposure", labelKey: "proToolsSection.sliders.exposure" },
];

function SliderRow({
  label, value, onChange,
}: {
  label: string; value: number; onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-2 w-full min-w-0 py-0.5">
      <span className="text-[11px] font-semibold text-white/60 w-24 shrink-0 truncate">{label}</span>
      <input aria-label={label}
        type="range" min={-100} max={100} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="flex-1 h-1 min-w-0 cursor-pointer"
        style={{ accentColor: "#C9A84C" }}
        data-testid={`pro-slider-${label.toLowerCase().replace(/\s+/g, "-")}`}
      />
      <span className="text-[10px] font-mono text-white/40 w-10 text-right shrink-0">
        {value > 0 ? `+${value}` : value}
      </span>
    </div>
  );
}

function AiButton({
  onClick, loading, children, testId, title,
}: {
  onClick: () => void; loading?: boolean; children: React.ReactNode;
  testId: string; title?: string;
}) {
  return (
    <button
      type="button" onClick={onClick} disabled={loading} title={title}
      data-testid={testId}
      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-black text-sm
        bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black
        hover:from-[#e0bc58] hover:to-[#a5853a] transition-all shadow-lg shadow-[#C9A84C]/20
        disabled:opacity-50 disabled:cursor-wait"
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
      {children}
    </button>
  );
}

export function ProToolsSection({
  scenes,
  settings,
  setSettings,
  videoRef,
  onReplaceClipVideo,
}: {
  scenes: SceneData[];
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  /** Master player video element — used to capture the current frame for AI analysis. */
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Replaces a scene's clip URL (e.g. with an AI slow-mo render). */
  onReplaceClipVideo?: (sceneId: string, url: string) => void;
}) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const isLight = useIsLightTheme();
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [grading, setGrading] = useState(false);
  const [keying, setKeying] = useState(false);
  const [look, setLook] = useState("");
  const [eyedropperOn, setEyedropperOn] = useState(false);
  const [slowFactor, setSlowFactor] = useState<2 | 4 | 8>(4);
  const [slowBusy, setSlowBusy] = useState(false);
  const [slowResult, setSlowResult] = useState<string | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const clips = useMemo(() => scenes.filter((s) => s.demoClipUrl), [scenes]);
  const activeScene = clips.find((s) => s.id === sceneId) ?? clips[0] ?? null;
  const clip: ClipEdit | null = activeScene ? getClipEdit(settings, activeScene.id) : null;
  const pt: ProToolsSettings = clip?.proTools ?? defaultProTools();

  function patchProTools(patch: Partial<ProToolsSettings>) {
    if (!activeScene || !clip) return;
    setSettings({
      ...settings,
      clips: {
        ...settings.clips,
        [activeScene.id]: { ...clip, proTools: { ...pt, ...patch } },
      },
    });
  }

  function patchColor(patch: Partial<ColorCorrectionSettings>) {
    patchProTools({ colorCorrection: { ...pt.colorCorrection, ...patch } });
  }

  /* ── AI Auto-Grade (100 credits, backend vision) ── */
  async function handleAutoGrade() {
    const video = videoRef.current;
    const frame = video ? captureFrameDataUrl(video) : null;
    if (!frame && !look.trim()) {
      toast({
        title: t("proToolsSection.toastNoFrameTitle"),
        description: t("proToolsSection.toastNoFrameDesc"),
        variant: "destructive",
      });
      return;
    }
    setGrading(true);
    try {
      const res = await confirmedFetch("/api/pro-tools/auto-grade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ frameDataUrl: frame ?? "", look: look.trim() }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      const body = await res.json().catch(() => ({}));
      if (res.status === 402) {
        toast({ title: t("proToolsSection.toastOutOfBucsTitle"), description: t("proToolsSection.toastTopUpAutoGradeDesc"), variant: "destructive" });
        return;
      }
      if (!res.ok || !body.correction) throw new Error(apiErrorMessage(body, t("proToolsSection.errAutoGradeFailed")));
      patchColor(body.correction);
      toast({
        title: t("proToolsSection.toastAutoGradeAppliedTitle"),
        description: body.usedVision
          ? t("proToolsSection.toastAutoGradeVisionDesc")
          : t("proToolsSection.toastAutoGradeLookDesc"),
      });
    } catch (err) {
      toast({
        title: t("proToolsSection.errAutoGradeFailed"),
        description: plainErrorText(err, t("proToolsSection.toastTryAgain")),
        variant: "destructive",
      });
    } finally {
      setGrading(false);
    }
  }

  /* ── Free Auto-Levels (client-side histogram, no credits) ── */
  function handleAutoLevels() {
    const video = videoRef.current;
    if (!video) {
      toast({ title: t("proToolsSection.toastNoFrameShortTitle"), description: t("proToolsSection.toastPlayFirstDesc"), variant: "destructive" });
      return;
    }
    const levels = autoLevelsFromFrame(video);
    if (!levels) {
      toast({ title: t("proToolsSection.toastCouldntSampleTitle"), description: t("proToolsSection.toastCouldntSampleDesc"), variant: "destructive" });
      return;
    }
    patchColor(levels);
    toast({ title: t("proToolsSection.toastAutoLevelsTitle"), description: t("proToolsSection.toastAutoLevelsDesc") });
  }

  /* ── AI Auto-Key (client-side dominant-color detection, free) ── */
  function handleAutoKey() {
    const video = videoRef.current;
    if (!video) {
      toast({ title: t("proToolsSection.toastNoFrameShortTitle"), description: t("proToolsSection.toastPlayFirstDesc"), variant: "destructive" });
      return;
    }
    setKeying(true);
    try {
      const found = detectChromaColor(video);
      if (!found) {
        toast({
          title: t("proToolsSection.toastNoBackdropTitle"),
          description: t("proToolsSection.toastNoBackdropDesc"),
          variant: "destructive",
        });
        return;
      }
      patchProTools({
        chromaKey: { ...pt.chromaKey, enabled: true, color: found.color, similarity: found.similarity },
      });
      toast({ title: t("proToolsSection.toastAutoKeyTitle"), description: t("proToolsSection.toastAutoKeyDesc", { color: found.color }) });
    } finally {
      setKeying(false);
    }
  }

  function handleEyedropperPick(e: React.MouseEvent<HTMLVideoElement>) {
    const video = previewVideoRef.current;
    if (!video) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const hex = samplePixelHex(video, nx, ny);
    if (hex) {
      patchProTools({ chromaKey: { ...pt.chromaKey, enabled: true, color: hex } });
      toast({ title: t("proToolsSection.toastColorPickedTitle"), description: hex });
    }
    setEyedropperOn(false);
  }

  function resetAll() {
    if (!activeScene || !clip) return;
    setSettings({
      ...settings,
      clips: { ...settings.clips, [activeScene.id]: { ...clip, proTools: defaultProTools() } },
    });
    toast({ title: t("proToolsSection.toastResetTitle"), description: t("proToolsSection.toastResetDesc") });
  }

  /* ── AI Slow Motion (server-side optical-flow frame interpolation) ── */
  async function handleSlowMotion() {
    if (!activeScene?.demoClipUrl) {
      toast({ title: t("proToolsSection.toastNoClipTitle"), description: t("proToolsSection.toastNoClipDesc"), variant: "destructive" });
      return;
    }
    setSlowBusy(true);
    setSlowResult(null);
    try {
      const res = await confirmedFetch("/api/slow-motion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoUrl: activeScene.demoClipUrl, slowFactor }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      const body = await res.json().catch(() => ({}));
      if (res.status === 402) {
        toast({ title: t("proToolsSection.toastOutOfBucsTitle"), description: t("proToolsSection.toastSlowMoBucsDesc"), variant: "destructive" });
        return;
      }
      if (!res.ok || !body.url) throw new Error(apiErrorMessage(body, t("proToolsSection.errSlowMoFailed")));
      setSlowResult(body.url as string);
      toast({
        title: t("proToolsSection.toastSlowMoReadyTitle", { factor: slowFactor }),
        description: t("proToolsSection.toastSlowMoReadyDesc"),
      });
    } catch (err) {
      toast({
        title: t("proToolsSection.toastSlowMoFailedTitle"),
        description: plainErrorText(err, t("proToolsSection.toastTryAgain")),
        variant: "destructive",
      });
    } finally {
      setSlowBusy(false);
    }
  }

  if (!activeScene) {
    return (
      <EditorCard title={t("proToolsSection.cardProToolsTitle")} subtitle={t("proToolsSection.cardProToolsSubtitle")} icon={<SlidersHorizontal className="h-4 w-4" />}>
        <p className="text-white/40 text-sm">{t("proToolsSection.emptyText")}</p>
      </EditorCard>
    );
  }

  const ccActive = proToolsActive({ ...defaultProTools(), colorCorrection: pt.colorCorrection });

  return (
    <div className="space-y-4">
      {/* Scene picker */}
      <div className="flex items-center gap-3">
        <select aria-label={t("proToolsSection.sceneAria")}
          value={activeScene.id}
          onChange={(e) => setSceneId(e.target.value)}
          data-testid="pro-tools-scene-picker"
          className="bg-white/[0.04] border border-white/[0.1] rounded-lg px-3 py-2 text-sm text-white/80 focus:outline-none focus:border-primary/40 transition-colors"
          style={{ colorScheme: isLight ? "light" : "dark" }}
        >
          {clips.map((s, i) => (
            <option key={s.id} value={s.id}>{t("proToolsSection.sceneOption", { n: i + 1 })}</option>
          ))}
        </select>
        {proToolsActive(pt) && (
          <button
            type="button" onClick={resetAll}
            className="inline-flex items-center gap-1.5 text-[11px] font-bold text-white/40 hover:text-white/70 transition-colors"
            data-testid="pro-tools-reset"
          >
            <RefreshCw className="h-3.5 w-3.5" /> {t("proToolsSection.resetClip")}
          </button>
        )}
      </div>

      {/* ── 1. Color correction ── */}
      <EditorCard
        title={t("proToolsSection.colorTitle")}
        subtitle={t("proToolsSection.colorSubtitle")}
        icon={<Droplets className="h-4 w-4" />}
        data-testid="pro-card-color"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <AiButton onClick={handleAutoGrade} loading={grading} testId="pro-ai-auto-grade"
              title={t("proToolsSection.autoGradeTitle")}>
              {t("proToolsSection.autoGradeBtn")}
            </AiButton>
            <button
              type="button" onClick={handleAutoLevels}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-white/10 bg-white/[0.03] text-white/60 hover:text-white hover:border-white/25 transition-colors"
              data-testid="pro-auto-levels" title={t("proToolsSection.autoLevelsTitle")}
            >
              <Wand2 className="h-3.5 w-3.5" /> {t("proToolsSection.autoLevelsBtn")}
            </button>
          </div>
          <input aria-label={t("proToolsSection.lookAria")}
            type="text" value={look} onChange={(e) => setLook(e.target.value)}
            placeholder={t("proToolsSection.lookPlaceholder")}
            className="w-full px-3 py-2 rounded-xl bg-white/[0.03] border border-white/10 text-sm text-white placeholder:text-white/50 focus:outline-none focus:border-[#C9A84C]/50"
            data-testid="pro-look-input"
          />
          <div>
            <p className="text-[11px] font-black text-white/40 uppercase tracking-widest mb-2">{t("proToolsSection.gradePresetsLabel")}</p>
            <div className="flex flex-wrap gap-1.5">
              {Object.keys(GRADE_PRESET_CORRECTIONS).map((name) => (
                <Chip
                  key={name}
                  active={pt.colorGradePreset === name}
                  onClick={() => {
                    const preset = GRADE_PRESET_CORRECTIONS[name];
                    if (preset) patchProTools({ colorCorrection: { ...preset }, colorGradePreset: name });
                  }}
                >
                  {COLOR_GRADE_LABEL_KEYS[name] ? t(COLOR_GRADE_LABEL_KEYS[name]) : name}
                </Chip>
              ))}
              {pt.colorGradePreset && (
                <Chip active={false} onClick={() => patchProTools({ colorGradePreset: null })}>
                  {t("proToolsSection.clearPreset")}
                </Chip>
              )}
            </div>
          </div>
          <ColorCurvesPanel
            curves={pt.curves ?? null}
            onChange={(curves) => patchProTools({ curves })}
            videoRef={videoRef}
          />
          <Collapsible title={`${t("proToolsSection.advancedSliders")}${ccActive ? " ●" : ""}`}>
            <div className="space-y-1">
              {SLIDERS.map(({ key, labelKey }) => (
                <SliderRow key={key} label={t(labelKey)} value={pt.colorCorrection[key]}
                  onChange={(v) => patchColor({ [key]: v } as Partial<ColorCorrectionSettings>)} />
              ))}
              <button
                type="button"
                onClick={() => patchProTools({ colorCorrection: defaultColorCorrection(), colorGradePreset: null })}
                className="text-[11px] font-bold text-white/50 hover:text-white/60 transition-colors pt-1"
                data-testid="pro-color-reset"
              >
                {t("proToolsSection.resetSliders")}
              </button>
            </div>
          </Collapsible>
        </div>
      </EditorCard>

      {/* ── 2. Chroma key ── */}
      <EditorCard
        title={t("proToolsSection.chromaTitle")}
        subtitle={t("proToolsSection.chromaSubtitle")}
        icon={<Pipette className="h-4 w-4" />}
        data-testid="pro-card-chroma"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <AiButton onClick={handleAutoKey} loading={keying} testId="pro-ai-auto-key"
              title={t("proToolsSection.autoKeyTitle")}>
              {t("proToolsSection.autoKeyBtn")}
            </AiButton>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-white/60 cursor-pointer ml-1">
              <input
                type="checkbox" checked={pt.chromaKey.enabled}
                onChange={(e) => patchProTools({ chromaKey: { ...pt.chromaKey, enabled: e.target.checked } })}
                className="h-4 w-4" style={{ accentColor: "#C9A84C" }}
                data-testid="pro-chroma-enabled"
              />
              {t("proToolsSection.enabledLabel")}
            </label>
          </div>
          <Collapsible title={`${t("proToolsSection.advancedChroma")}${pt.chromaKey.enabled ? " ●" : ""}`}>
            <div className="space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <input aria-label={t("proToolsSection.chromaColorAria")}
                  type="color" value={pt.chromaKey.color}
                  onChange={(e) => patchProTools({ chromaKey: { ...pt.chromaKey, enabled: true, color: e.target.value } })}
                  className="h-9 w-12 rounded cursor-pointer bg-transparent"
                  data-testid="pro-chroma-color"
                />
                {["#00ff00", "#0000ff", "#00b140", "#0a84ff"].map((c) => (
                  <button
                    key={c} type="button" aria-label={c} title={c}
                    onClick={() => patchProTools({ chromaKey: { ...pt.chromaKey, enabled: true, color: c } })}
                    className="h-7 w-7 rounded-full border border-white/20"
                    style={{ backgroundColor: c }}
                    data-testid={`pro-chroma-swatch-${c.replace("#", "")}`}
                  />
                ))}
                <button aria-pressed={eyedropperOn}
                  type="button"
                  onClick={() => setEyedropperOn((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
                    eyedropperOn ? "border-[#C9A84C]/60 bg-[#C9A84C]/15 text-[#C9A84C]" : "border-white/10 text-white/50 hover:text-white/80"
                  }`}
                  data-testid="pro-chroma-eyedropper"
                >
                  <Pipette className="h-3.5 w-3.5" />
                  {eyedropperOn ? t("proToolsSection.eyedropperClick") : t("proToolsSection.eyedropper")}
                </button>
              </div>
              {eyedropperOn && activeScene.demoClipUrl && (
                <video
                  ref={previewVideoRef}
                  src={activeScene.demoClipUrl}
                  muted playsInline
                  onClick={handleEyedropperPick}
                  className="w-full max-h-44 object-contain rounded-xl border border-[#C9A84C]/40 cursor-crosshair"
                  data-testid="pro-chroma-eyedropper-video"
                />
              )}
              <SliderRow label={t("proToolsSection.toleranceLabel")} value={pt.chromaKey.similarity}
                onChange={(v) => patchProTools({ chromaKey: { ...pt.chromaKey, similarity: v } })} />
              <SliderRow label={t("proToolsSection.edgeBlendLabel")} value={pt.chromaKey.blend}
                onChange={(v) => patchProTools({ chromaKey: { ...pt.chromaKey, blend: v } })} />
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-white/60 w-24 shrink-0">{t("proToolsSection.backdropLabel")}</span>
                <input aria-label={t("proToolsSection.chromaBgAria")}
                  type="color" value={pt.chromaKey.bgColor}
                  onChange={(e) => patchProTools({ chromaKey: { ...pt.chromaKey, bgColor: e.target.value } })}
                  className="h-8 w-11 rounded cursor-pointer bg-transparent"
                  data-testid="pro-chroma-bg"
                />
                <span className="text-[11px] text-white/50">{t("proToolsSection.backdropHint")}</span>
              </div>
            </div>
          </Collapsible>
        </div>
      </EditorCard>

      {/* ── 3. Speed & reverse ── */}
      <EditorCard
        title={t("proToolsSection.speedTitle")}
        subtitle={t("proToolsSection.speedSubtitle")}
        icon={<Gauge className="h-4 w-4" />}
        data-testid="pro-card-speed"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {SPEED_PRESETS.map((p) => (
              <Chip key={p.value} active={pt.speed === p.value && !pt.speedCurve}
                onClick={() => patchProTools({ speed: p.value, speedCurve: null, speedSegments: null, customSpeedCurve: null })}>
                {t(p.labelKey)}
              </Chip>
            ))}
          </div>
          {/* Speed curves (CapCut-style variable speed) */}
          <div>
            <p className="text-[11px] font-bold text-white/60 mb-1.5">{t("proToolsSection.speedCurvesLabel")}</p>
            <div className="flex flex-wrap gap-1.5">
              {SPEED_CURVE_PRESETS.filter((c) => c.id !== "flat").map((c) => {
                const active = pt.speedCurve != null &&
                  JSON.stringify(pt.speedCurve) === JSON.stringify(c.points);
                return (
                  <Chip key={c.id} active={active}
                    onClick={() => patchProTools({
                      speedCurve: active ? null : [...c.points],
                      speed: 1,
                      speedSegments: null,
                      customSpeedCurve: null,
                    })}
                    title={t(c.blurbKey)}>
                    {t(c.labelKey)}
                  </Chip>
                );
              })}
            </div>
            {pt.speedCurve && (
              <p className="text-[11px] text-white/40 mt-1.5">
                {t("proToolsSection.curveActiveNote")}
              </p>
            )}
          </div>
          <SpeedSegmentsPanel pt={pt} patchProTools={patchProTools} />
          <Collapsible title={`${t("proToolsSection.advancedSpeed")}${pt.speed !== 1 || pt.reverse ? " ●" : ""}`}>
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-white/60 w-24 shrink-0">{t("proToolsSection.speedLabel")}</span>
                <input aria-label={t("proToolsSection.speedLabel")}
                  type="range" min={0.25} max={4} step={0.05} value={pt.speed}
                  onChange={(e) => patchProTools({ speed: Number(e.target.value) })}
                  className="flex-1 h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }}
                  data-testid="pro-speed-slider"
                />
                <span className="text-[10px] font-mono text-white/40 w-12 text-right">{pt.speed.toFixed(2)}×</span>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-bold text-white/60 cursor-pointer">
                <input
                  type="checkbox" checked={pt.reverse}
                  onChange={(e) => patchProTools({ reverse: e.target.checked })}
                  className="h-4 w-4" style={{ accentColor: "#C9A84C" }}
                  data-testid="pro-reverse-toggle"
                />
                {t("proToolsSection.reverseLabel")}
                <span className="font-normal text-white/50">{t("proToolsSection.reverseNote")}</span>
              </label>
            </div>
          </Collapsible>
          {/* Slow Mo — AI optical-flow frame interpolation (300 Visual Bucs) */}
          <div className="pt-3 border-t border-white/5" data-testid="pro-slow-mo">
            <p className="text-[11px] font-bold text-white/60 mb-1.5">
              {t("proToolsSection.slowMoHeading")}
              <span className="font-normal text-white/50">{t("proToolsSection.slowMoPrice")}</span>
            </p>
            <p className="text-[11px] text-white/40 mb-2">
              {t("proToolsSection.slowMoBody", { factor: slowFactor })}
            </p>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {([2, 4, 8] as const).map((f) => (
                <Chip key={f} active={slowFactor === f}
                  onClick={() => setSlowFactor(f)}
                  data-testid={`pro-slow-mo-factor-${f}`}>
                  {t("proToolsSection.slowFactorLabel", { f })}
                </Chip>
              ))}
            </div>
            <AiButton onClick={handleSlowMotion} loading={slowBusy} testId="pro-slow-mo-generate"
              title={t("proToolsSection.slowMoGenerateTitle")}>
              {t("proToolsSection.generateSlowMo", { factor: slowFactor })}
            </AiButton>
            {slowResult && (
              <div className="mt-3 rounded-xl border border-[#C9A84C]/30 bg-white/[0.02] p-2.5">
                <video src={slowResult} controls playsInline
                  className="w-full max-h-44 object-contain rounded-lg bg-black" />
                <div className="flex gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (activeScene && onReplaceClipVideo) {
                        onReplaceClipVideo(activeScene.id, slowResult);
                        toast({ title: t("proToolsSection.toastAddedToEditorTitle"), description: t("proToolsSection.toastAddedToEditorDesc") });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-black
                      bg-gradient-to-r from-[#C9A84C] to-[#8a6f2e] text-black hover:from-[#e0bc58] hover:to-[#a5853a]"
                    data-testid="pro-slow-mo-use-in-editor"
                  >
                    {t("proToolsSection.useInEditor")}
                  </button>
                  <a
                    href={slowResult} download={`slow-mo-${slowFactor}x.mp4`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold
                      border border-white/15 text-white/70 hover:text-white hover:border-white/30"
                    data-testid="pro-slow-mo-download"
                  >
                    {t("common.download")}
                  </a>
                </div>
              </div>
            )}
          </div>
        </div>
      </EditorCard>

      {/* ── 4. Rotate & flip ── */}
      <EditorCard
        title={t("proToolsSection.rotateTitle")}
        subtitle={t("proToolsSection.rotateSubtitle")}
        icon={<RotateCw className="h-4 w-4" />}
        data-testid="pro-card-rotate"
      >
        <div className="flex flex-wrap gap-1.5">
          {([90, 180, 270] as const).map((deg) => (
            <Chip key={deg} active={pt.rotation === deg}
              onClick={() => patchProTools({ rotation: pt.rotation === deg ? 0 : deg })}>
              <RotateCw className="h-3 w-3 inline mr-1" />{deg}°
            </Chip>
          ))}
          <Chip active={pt.flipH} onClick={() => patchProTools({ flipH: !pt.flipH })}>
            <FlipHorizontal2 className="h-3 w-3 inline mr-1" />{t("proToolsSection.flipH")}
          </Chip>
          <Chip active={pt.flipV} onClick={() => patchProTools({ flipV: !pt.flipV })}>
            <FlipVertical2 className="h-3 w-3 inline mr-1" />{t("proToolsSection.flipV")}
          </Chip>
          {(pt.rotation !== 0 || pt.flipH || pt.flipV) && (
            <Chip active={false} onClick={() => patchProTools({ rotation: 0, flipH: false, flipV: false })}>
              {t("proToolsSection.resetGeometry")}
            </Chip>
          )}
        </div>
      </EditorCard>

      {/* ── 5. Crop ── */}
      <EditorCard
        title={t("proToolsSection.cropTitle")}
        subtitle={t("proToolsSection.cropSubtitle")}
        icon={<Scissors className="h-4 w-4" />}
        data-testid="pro-card-crop"
      >
        <div className="space-y-4">
          <div>
            <p className="text-[11px] font-black text-white/40 uppercase tracking-widest mb-2">
              {t("proToolsSection.smartReframeLabel")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {CROP_ASPECTS.filter((a) => a.value !== "free").map((a) => (
                <Chip
                  key={a.value}
                  active={pt.crop.enabled && pt.crop.aspect === a.value}
                  onClick={() => patchProTools({
                    crop: { ...pt.crop, enabled: !(pt.crop.enabled && pt.crop.aspect === a.value), aspect: a.value },
                  })}
                >
                  {a.label}
                </Chip>
              ))}
              {pt.crop.enabled && (
                <Chip active={false} onClick={() => patchProTools({ crop: { ...pt.crop, enabled: false } })}>
                  {t("proToolsSection.noCrop")}
                </Chip>
              )}
            </div>
          </div>
          <Collapsible title={`${t("proToolsSection.advancedCrop")}${pt.crop.enabled && pt.crop.aspect === "free" ? " ●" : ""}`}>
            <div className="space-y-1">
              <div className="flex flex-wrap gap-1.5 pb-2">
                <Chip active={pt.crop.aspect === "free"}
                  onClick={() => patchProTools({ crop: { ...pt.crop, enabled: true, aspect: "free" } })}>
                  {t("proToolsSection.freeCrop")}
                </Chip>
              </div>
              {(["x", "y", "w", "h"] as const).map((k) => (
                <div key={k} className="flex items-center gap-2 py-0.5">
                  <span className="text-[11px] font-semibold text-white/60 w-24 shrink-0 capitalize">
                    {k === "x" ? t("proToolsSection.cropLeft") : k === "y" ? t("proToolsSection.cropTop") : k === "w" ? t("proToolsSection.cropWidth") : t("proToolsSection.cropHeight")}
                  </span>
                  <input aria-label={k === "x" ? t("proToolsSection.cropLeftAria") : k === "y" ? t("proToolsSection.cropTopAria") : k === "w" ? t("proToolsSection.cropWidthAria") : t("proToolsSection.cropHeightAria")}
                    type="range" min={0} max={100} value={Math.round(pt.crop[k] * 100)}
                    onChange={(e) => {
                      const v = Number(e.target.value) / 100;
                      const next = { ...pt.crop, [k]: v };
                      // Keep the rect inside the frame.
                      if (k === "x") next.w = Math.min(next.w, 1 - v);
                      if (k === "y") next.h = Math.min(next.h, 1 - v);
                      if (k === "w") next.w = Math.min(v, 1 - next.x);
                      if (k === "h") next.h = Math.min(v, 1 - next.y);
                      patchProTools({ crop: { ...next, enabled: true, aspect: "free" as CropAspect } });
                    }}
                    className="flex-1 h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }}
                    data-testid={`pro-crop-${k}`}
                  />
                  <span className="text-[10px] font-mono text-white/40 w-10 text-right">
                    {Math.round(pt.crop[k] * 100)}%
                  </span>
                </div>
              ))}
            </div>
          </Collapsible>
        </div>
      </EditorCard>

      {/* ── 6. Mask (shape / reveal effects, server-side ffmpeg) ── */}
      <MaskCard scene={activeScene} onReplaceClipVideo={onReplaceClipVideo} />

      {/* ── 7. Motion Track ── */}
      <MotionTrackCard scene={activeScene} onReplaceClipVideo={onReplaceClipVideo} />

      {/* ── 8. AI Filler-Word Remover (Descript-style: cut ums/ahs + dead air) ── */}
      <FillerRemoverCard scene={activeScene} onReplaceClipVideo={onReplaceClipVideo} />

      {/* ── 9. Transcript Word Editor (Wave 3 #17: cut any words/ranges by
             editing the transcript; AI suggestions never cut on their own) ── */}
      <TranscriptCutCard scene={activeScene} onReplaceClipVideo={onReplaceClipVideo} />
    </div>
  );
}
