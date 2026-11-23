import type { SceneData } from "@/lib/scene-parser";
import type { FxStep } from "@/lib/arrangement";
import { normalizeStemFxChain } from "@/lib/stem-fx-chain";
import { sanitizeLanes, type TimelineLanes } from "@/lib/timeline-lanes";
import { defaultDuckingSettings, type DuckingSettings } from "@/lib/ducking";
export type { DuckingSettings } from "@/lib/ducking";
export type { TimelineLanes } from "@/lib/timeline-lanes";
import { DEFAULT_CAPTION_FONT_ID } from "@/lib/fonts";

/* ─────────────────────────────────────────────────────────────
   Video Editor settings model.

   All editor state is persisted nested inside a project's
   output_data.editorSettings (no DB migration). Per-clip edits are
   keyed by scene id so reordering/duplicating scenes never loses data.

   NOTE: transitions, effects, overlays, trims, captions and audio
   shaping are *edit-plan only* — they describe how the final render
   should look and are not burned into clips until final rendering is
   enabled. Scene reorder / duplicate / remove / approve are real and
   persist on the scenes array itself.
───────────────────────────────────────────────────────────── */

export type VideoFormat = "9:16" | "16:9" | "1:1" | "4:5";
export type FitMode    = "fill" | "fit" | "blur";
export type Intensity = "low" | "medium" | "high";
type ExportQuality = "draft" | "final";
export type ExportResolution = "720p" | "1080p" | "4k";

type AutoEditPresetId =
  | "drill"
  | "luxury"
  | "rnb"
  | "club"
  | "pain"
  | "kids";

interface AutoEditPreset {
  id: AutoEditPresetId;
  name: string;
  tagline: string;
  description: string;
  /** Default pacing this preset leans toward. */
  defaultBeatCut: Intensity;
  defaultTransition: Intensity;
  /** Accent gradient classes for the preset card. */
  accent: string;
}


/* Display-only keying (W7-C06): `label`/`note`/`name` stay the English
   data values; renders map through noteKey/nameKey under editorFormats.*,
   keyed by format id. Ratio labels ("9:16" etc.) and dims are notation
   data, never keyed. */
export const VIDEO_FORMATS: { id: VideoFormat; label: string; note: string; noteKey: string }[] = [
  { id: "9:16", label: "9:16",  note: "TikTok · Reels · Shorts", noteKey: "editorFormats.f916.note" },
  { id: "16:9", label: "16:9",  note: "YouTube · Landscape",     noteKey: "editorFormats.f169.note" },
  { id: "1:1",  label: "1:1",   note: "Square social post",      noteKey: "editorFormats.f11.note" },
  { id: "4:5",  label: "4:5",   note: "Instagram Portrait",      noteKey: "editorFormats.f45.note" },
];

export const FORMAT_PRESET_LABELS: Record<VideoFormat, { name: string; nameKey: string; dims: string }> = {
  "9:16": { name: "TikTok / Reels / Shorts",  nameKey: "editorFormats.f916.name", dims: "1080×1920" },
  "16:9": { name: "YouTube / Landscape",       nameKey: "editorFormats.f169.name", dims: "1920×1080" },
  "1:1":  { name: "Square",                    nameKey: "editorFormats.f11.name",  dims: "1080×1080" },
  "4:5":  { name: "Instagram Portrait",        nameKey: "editorFormats.f45.name", dims: "1080×1350" },
};

/** CSS aspect-ratio value for the player container. */
export function formatAspectCss(fmt: VideoFormat): string {
  const map: Record<VideoFormat, string> = { "9:16": "9/16", "16:9": "16/9", "1:1": "1/1", "4:5": "4/5" };
  return map[fmt] ?? "9/16";
}

/** Export pixel dimensions for a format. */
export function formatDimensions(fmt: VideoFormat): [number, number] {
  const map: Record<VideoFormat, [number, number]> = {
    "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080], "4:5": [1080, 1350],
  };
  return map[fmt] ?? [1080, 1920];
}

export const CAPTION_STYLES = [
  "None",
  "Karaoke Highlight",
  "Bold Center",
  "Lower Third",
  "Minimal Top",
  "TikTok Auto",
] as const;


export type CaptionMode = "auto" | "manual" | "hook" | "best-bar" | "none";
export type CaptionStylePreset =
  | "clean-white"
  | "gold-hiphop"
  | "karaoke"
  | "boxed"
  | "viral-shorts"
  | "minimal"
  /* Legacy presets (still produced by the export renderer — kept selectable
     so older projects keep rendering their saved style). */
  | "drill"
  | "luxury"
  | "rnb"
  | "kids"
  /* New generation. */
  | "neon-glow"
  | "pill-pop"
  | "brutalist"
  | "karaoke-word";

export type CaptionAnimation = "none" | "fade" | "pop" | "bounce" | "slide-up" | "typewriter" | "word-pop";

export const CAPTION_ANIMATIONS: { id: CaptionAnimation; label: string; labelKey: string }[] = [
  { id: "none",       label: "None",       labelKey: "captionsSection.none" },
  { id: "fade",       label: "Fade",       labelKey: "captionsSection.animations.fade.label" },
  { id: "pop",        label: "Pop",        labelKey: "captionsSection.animations.pop.label" },
  { id: "bounce",     label: "Bounce",     labelKey: "captionsSection.animations.bounce.label" },
  { id: "slide-up",   label: "Slide Up",   labelKey: "captionsSection.animations.slide-up.label" },
  { id: "typewriter", label: "Typewriter", labelKey: "captionsSection.animations.typewriter.label" },
  { id: "word-pop",   label: "Word Pop",   labelKey: "captionsSection.animations.word-pop.label" },
];

/** Word-level timing for karaoke-style captions. Optional per line. */
export interface CaptionWord {
  word: string;
  /** Seconds, relative to the start of the parent line. */
  start: number;
  /** Seconds, relative to the start of the parent line. */
  end: number;
}

/**
 * Returns the line's word timings when they still match the line text.
 * Editing the text invalidates the timings — in that case (or when the line
 * never had any) returns null so callers fall back to plain rendering.
 */
export function getValidCaptionWords(line: { text: string; words?: CaptionWord[] }): CaptionWord[] | null {
  const words = line.words;
  if (!words || words.length === 0) return null;
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  if (norm(words.map((w) => w.word).join(" ")) !== norm(line.text)) return null;
  if (words.some((w) => !(w.end > w.start))) return null;
  return words;
}

export type CaptionSplitStyle = "short" | "medium" | "long";

/** Stable id of the caption line the 3-Second Lab's apply writes. */
export const OPENING_HOOK_LINE_ID = "opening-hook";

/**
 * Apply a 3-Second Lab opening as the project's hook caption
 * (Stack-100 #3, Lane D): the lab's ranked hooks are text, and the
 * editor's timeline text track IS the captions — specifically the
 * "hook" caption mode (hookText + generated lines). Writes the source
 * fields the Captions tab itself edits (enabled, mode "hook", hookText)
 * and seeds the timed line at 0–3s — the window the Lab exists for — so
 * preview and export show it immediately. Re-applying replaces the
 * previous opening-hook line (stable id) instead of stacking; all other
 * caption lines and settings are preserved.
 */
export function withOpeningHook(
  settings: EditorSettings,
  hookText: string,
  lineId: string = OPENING_HOOK_LINE_ID,
): EditorSettings {
  const text = hookText.trim();
  if (!text) return settings;
  const rest = settings.captions.lines.filter((l) => l.id !== lineId);
  const lines: CaptionLine[] = [
    { id: lineId, startSec: 0, endSec: 3, text },
    ...rest,
  ].sort((a, b) => a.startSec - b.startSec);
  return {
    ...settings,
    captions: {
      ...settings.captions,
      enabled: true,
      mode: "hook",
      hookText: text,
      lines,
    },
  };
}

export interface CaptionLine {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  /** Set by AI Sync — confidence of the vocal match. */
  confidence?: "high" | "medium" | "low" | "needs-review";
  /** Word-level timings for karaoke styles. Dropped automatically when the
   *  line text is edited (timings no longer align). Times are relative to
   *  the start of this line. */
  words?: CaptionWord[];
}

export const CAPTION_MODE_DEFS: { id: CaptionMode; label: string; description: string; labelKey: string; descKey: string }[] = [
  { id: "auto",     label: "Auto from Lyrics", description: "Split pasted lyrics into timed caption lines", labelKey: "captionsSection.modes.auto.label",     descKey: "captionsSection.modes.auto.description" },
  { id: "manual",   label: "Manual Captions",  description: "Add rows with custom timing and text",          labelKey: "captionsSection.modes.manual.label",   descKey: "captionsSection.modes.manual.description" },
  { id: "hook",     label: "Hook Only",         description: "Show hook / chorus text as a caption",           labelKey: "captionsSection.modes.hook.label",     descKey: "captionsSection.modes.hook.description" },
  { id: "best-bar", label: "Best Bar",          description: "Burn one standout bar as a text overlay",        labelKey: "captionsSection.modes.best-bar.label", descKey: "captionsSection.modes.best-bar.description" },
  { id: "none",     label: "No Captions",       description: "Export without any text overlay",                labelKey: "captionsSection.modes.none.label",     descKey: "captionsSection.modes.none.description" },
];

export const CAPTION_STYLE_PRESET_DEFS: {
  id: CaptionStylePreset; name: string; description: string; accent: string; nameKey: string; descKey: string;
}[] = [
  { id: "clean-white",   name: "Clean White",    description: "Bold white · black outline · light shadow",          accent: "from-white/10 to-white/5 border-white/20", nameKey: "captionsSection.presets.clean-white.name", descKey: "captionsSection.presets.clean-white.description" },
  { id: "gold-hiphop",   name: "Gold Hip-Hop",   description: "Gold/yellow text · black outline · strong shadow",   accent: "from-yellow-500/20 to-amber-600/10 border-yellow-500/30", nameKey: "captionsSection.presets.gold-hiphop.name", descKey: "captionsSection.presets.gold-hiphop.description" },
  { id: "karaoke",       name: "Karaoke",        description: "White text · gold underline highlight",              accent: "from-yellow-400/10 to-white/5 border-yellow-400/20", nameKey: "captionsSection.presets.karaoke.name", descKey: "captionsSection.presets.karaoke.description" },
  { id: "boxed",         name: "Boxed",          description: "White text · semi-transparent black box",            accent: "from-white/10 to-black/20 border-white/15", nameKey: "captionsSection.presets.boxed.name", descKey: "captionsSection.presets.boxed.description" },
  { id: "viral-shorts",  name: "Viral Shorts",   description: "Large bold uppercase · thick outline · center-bottom", accent: "from-red-500/20 to-pink-500/10 border-red-500/30", nameKey: "captionsSection.presets.viral-shorts.name", descKey: "captionsSection.presets.viral-shorts.description" },
  { id: "minimal",       name: "Minimal",        description: "Small clean white · soft shadow · bottom",           accent: "from-white/5 to-white/0 border-white/10", nameKey: "captionsSection.presets.minimal.name", descKey: "captionsSection.presets.minimal.description" },
  /* Legacy presets — match the export renderer's built-in styles. */
  { id: "drill",         name: "Drill",          description: "White · red outline · hard edge · uppercase",        accent: "from-red-600/20 to-black/20 border-red-600/30", nameKey: "captionsSection.presets.drill.name", descKey: "captionsSection.presets.drill.description" },
  { id: "luxury",        name: "Luxury",         description: "Gold serif · soft shadow · refined",                 accent: "from-yellow-400/15 to-amber-600/5 border-yellow-400/25", nameKey: "captionsSection.presets.luxury.name", descKey: "captionsSection.presets.luxury.description" },
  { id: "rnb",           name: "R&B",            description: "Warm soft white · gentle glow",                      accent: "from-orange-200/10 to-white/5 border-orange-200/20", nameKey: "captionsSection.presets.rnb.name", descKey: "captionsSection.presets.rnb.description" },
  { id: "kids",          name: "Kids",           description: "Playful yellow · thick outline",                    accent: "from-yellow-300/15 to-orange-400/10 border-yellow-300/30", nameKey: "captionsSection.presets.kids.name", descKey: "captionsSection.presets.kids.description" },
  /* New generation. */
  { id: "neon-glow",     name: "Neon Glow",      description: "Cyan glow on dark · night-street energy",            accent: "from-cyan-400/20 to-fuchsia-500/10 border-cyan-400/30", nameKey: "captionsSection.presets.neon-glow.name", descKey: "captionsSection.presets.neon-glow.description" },
  { id: "pill-pop",      name: "Pill Pop",       description: "Bold text on a gold pill · max readability",        accent: "from-yellow-500/25 to-amber-600/10 border-yellow-500/40", nameKey: "captionsSection.presets.pill-pop.name", descKey: "captionsSection.presets.pill-pop.description" },
  { id: "brutalist",     name: "Brutalist",      description: "Black box · stark white · no blur",                 accent: "from-white/15 to-black/30 border-white/25", nameKey: "captionsSection.presets.brutalist.name", descKey: "captionsSection.presets.brutalist.description" },
  { id: "karaoke-word",  name: "Word Karaoke",   description: "Word-by-word highlight · TikTok viral style",        accent: "from-fuchsia-500/20 to-yellow-400/10 border-fuchsia-400/30", nameKey: "captionsSection.presets.karaoke-word.name", descKey: "captionsSection.presets.karaoke-word.description" },
];

/* ── AI Edit types ───────────────────────────────────── */

export type AiEditStylePreset =
  | "viral-tiktok"
  | "luxury-hiphop"
  | "dark-drill"
  | "clean-music-video"
  | "high-energy-promo"
  | "cinematic-story"
  | "street-performance"
  | "gold-luxury-brand";

/* `name` is the English API-payload string (ai-edit-plan styleName,
   read by AutoAiEditSection + world CreateDesks) — payload only,
   never rendered. Display goes through labelKey/descKey. */
export const AI_EDIT_STYLE_DEFS: {
  id: AiEditStylePreset; name: string; labelKey: string; descKey: string; accent: string;
}[] = [
  { id: "viral-tiktok", name: "Viral TikTok / Reels", labelKey: "autoAiEditSection.styles.viral-tiktok.name", descKey: "autoAiEditSection.styles.viral-tiktok.desc", accent: "from-red-500/20 to-pink-500/10 border-red-500/30" },
  { id: "luxury-hiphop", name: "Luxury Hip-Hop", labelKey: "autoAiEditSection.styles.luxury-hiphop.name", descKey: "autoAiEditSection.styles.luxury-hiphop.desc", accent: "from-yellow-500/20 to-amber-600/10 border-yellow-500/30" },
  { id: "dark-drill", name: "Dark Drill Video", labelKey: "autoAiEditSection.styles.dark-drill.name", descKey: "autoAiEditSection.styles.dark-drill.desc", accent: "from-slate-500/20 to-blue-900/20 border-slate-400/20" },
  { id: "clean-music-video", name: "Clean Music Video", labelKey: "autoAiEditSection.styles.clean-music-video.name", descKey: "autoAiEditSection.styles.clean-music-video.desc", accent: "from-white/10 to-white/5 border-white/20" },
  { id: "high-energy-promo", name: "High Energy Promo", labelKey: "autoAiEditSection.styles.high-energy-promo.name", descKey: "autoAiEditSection.styles.high-energy-promo.desc", accent: "from-fuchsia-500/20 to-red-500/10 border-fuchsia-500/30" },
  { id: "cinematic-story", name: "Cinematic Story", labelKey: "autoAiEditSection.styles.cinematic-story.name", descKey: "autoAiEditSection.styles.cinematic-story.desc", accent: "from-zinc-500/20 to-slate-700/10 border-zinc-400/20" },
  { id: "street-performance", name: "Street Performance", labelKey: "autoAiEditSection.styles.street-performance.name", descKey: "autoAiEditSection.styles.street-performance.desc", accent: "from-orange-500/20 to-amber-800/10 border-orange-500/20" },
  { id: "gold-luxury-brand", name: "Gold Luxury Brand", labelKey: "autoAiEditSection.styles.gold-luxury-brand.name", descKey: "autoAiEditSection.styles.gold-luxury-brand.desc", accent: "from-yellow-400/20 to-amber-500/10 border-yellow-400/30" },
];

interface AiSceneNote {
  sceneIndex: number;
  note: string;
  transition: string;
  effect: string;
}

export interface AiEditPlan {
  style: AiEditStylePreset;
  transitionPlan: Array<{ sceneIndex: number; transition: string; note: string }>;
  effectsPlan: string[];
  colorGrade: string;
  captionStylePreset: CaptionStylePreset;
  beatCutNotes: string;
  introPlan: string;
  outroPlan: string;
  sceneEditNotes: AiSceneNote[];
  exportSettings: {
    captionStylePreset: CaptionStylePreset;
    effects: string[];
    colorGrade: string;
  };
  generatedAt: string;
}

/** Structured transition created from the AI Transition Plan and applied to the timeline. */
export interface AppliedTransition {
  sceneId: string;
  sceneIndex: number;
  transitionType: string;
  startTime: number;
  duration: number;
  fromSceneId: string | null;
  toSceneId: string;
  direction: string;
  intensity: number;
  applied: boolean;
}

interface AiEditSettings {
  enabled: boolean;
  style: AiEditStylePreset;
  plan: AiEditPlan | null;
  applied: boolean;
  preApplyEffects: string[] | null;
  preApplyCaptionStylePreset: CaptionStylePreset | null;
  /** When true, AI transitions are applied to the timeline automatically after a plan is generated. */
  autoApplyTransitions: boolean;
  /** True once the AI transition plan has been written into per-clip transition data. */
  transitionsApplied: boolean;
  /** Structured transitions created the last time the plan was applied. */
  appliedTransitions: AppliedTransition[];
}

export function defaultAiEditSettings(): AiEditSettings {
  return {
    enabled: false,
    style: "luxury-hiphop",
    plan: null,
    applied: false,
    preApplyEffects: null,
    preApplyCaptionStylePreset: null,
    autoApplyTransitions: false,
    transitionsApplied: false,
    appliedTransitions: [],
  };
}

/* ── Branding types ──────────────────────────────────── */

export type IntroCardPreset =
  | "luxury-dark" | "drill-street" | "rnb-smooth"
  | "club-neon"   | "kids-bright"  | "clean-minimal";

type OutroCtaPreset =
  | "stream-now" | "follow-for-more" | "new-music-out-now"
  | "watch-full-video" | "created-with-bdv" | "custom";

export type WatermarkPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right";
type WatermarkOpacity  = "low" | "medium" | "high";
type WatermarkSize     = "small" | "medium" | "large";
type TitleStylePreset  = "clean-white" | "luxury-gold" | "minimal";
export type CardDuration      = 1 | 2 | 3 | 5;

export const INTRO_STYLE_DEFS: {
  id: IntroCardPreset; nameKey: string; descKey: string; accent: string;
}[] = [
  { id: "luxury-dark",   nameKey: "brandingSection.introStyles.luxury-dark.name",   descKey: "brandingSection.introStyles.luxury-dark.desc",   accent: "from-yellow-500/20 to-black/60 border-yellow-500/30" },
  { id: "drill-street",  nameKey: "brandingSection.introStyles.drill-street.name",  descKey: "brandingSection.introStyles.drill-street.desc",  accent: "from-red-500/20 to-black/60 border-red-500/30" },
  { id: "rnb-smooth",    nameKey: "brandingSection.introStyles.rnb-smooth.name",    descKey: "brandingSection.introStyles.rnb-smooth.desc",    accent: "from-pink-500/20 to-purple-900/30 border-pink-500/20" },
  { id: "club-neon",     nameKey: "brandingSection.introStyles.club-neon.name",     descKey: "brandingSection.introStyles.club-neon.desc",     accent: "from-cyan-400/20 to-fuchsia-500/10 border-cyan-400/30" },
  { id: "kids-bright",   nameKey: "brandingSection.introStyles.kids-bright.name",   descKey: "brandingSection.introStyles.kids-bright.desc",   accent: "from-yellow-400/20 to-sky-500/10 border-yellow-400/30" },
  { id: "clean-minimal", nameKey: "brandingSection.introStyles.clean-minimal.name", descKey: "brandingSection.introStyles.clean-minimal.desc", accent: "from-white/10 to-white/5 border-white/20" },
];

export const OUTRO_CTA_PRESETS: { id: OutroCtaPreset; labelKey: string }[] = [
  { id: "stream-now",        labelKey: "brandingSection.ctaPresets.stream-now.label" },
  { id: "follow-for-more",   labelKey: "brandingSection.ctaPresets.follow-for-more.label" },
  { id: "new-music-out-now", labelKey: "brandingSection.ctaPresets.new-music-out-now.label" },
  { id: "watch-full-video",  labelKey: "brandingSection.ctaPresets.watch-full-video.label" },
  { id: "created-with-bdv",  labelKey: "brandingSection.ctaPresets.created-with-bdv.label" },
  { id: "custom",            labelKey: "brandingSection.ctaPresets.custom.label" },
];

export interface IntroCardSettings {
  enabled: boolean;
  artistName: string;
  songTitle: string;
  tagline: string;
  duration: CardDuration;
  stylePreset: IntroCardPreset;
}

export interface OutroCardSettings {
  enabled: boolean;
  textLine1: string;
  textLine2: string;
  ctaPreset: OutroCtaPreset;
  customCtaText: string;
  duration: CardDuration;
  stylePreset: IntroCardPreset;
}

export interface BrandingWatermarkSettings {
  enabled: boolean;
  bdvWatermark: boolean;
  customLogoUrl: string | null;
  position: WatermarkPosition;
  opacity: WatermarkOpacity;
  size: WatermarkSize;
}

export interface TitleOverlaySettings {
  showArtistName: boolean;
  artistNameText: string;
  showSongTitle: boolean;
  songTitleText: string;
  showSectionLabels: boolean;
  stylePreset: TitleStylePreset;
}

export interface BrandingSettings {
  introCard: IntroCardSettings;
  outroCard: OutroCardSettings;
  watermark: BrandingWatermarkSettings;
  titleOverlay: TitleOverlaySettings;
}

export const TRANSITIONS = [
  "Cut",
  "Crossfade",
  "Flash",
  "Glitch",
  "Whip Pan",
  "Zoom",
  "Light Leak",
  "Fade to Black",
  "Slide",
  "Spin",
  "Blur Dissolve",
  "Zoom Blur",
  "Film Burn",
  "RGB Split",
  "Morph",
  "Page Peel",
  "Cube Rotate",
  "Ripple",
  "Shatter",
  "Iris In",
  "Iris Out",
  "Cross Zoom",
  "Slide Mosaic",
  "Chromatic Aberration",
  "Lens Distortion",
  "Water Drop",
  "Paint Splash",
  "Pixelize",
  "Circle Open",
  "Circle Close",
  "Radial Wipe",
] as const;

export const EFFECTS = [
  "Film Grain",
  "Glow",
  "Blur",
  "Sharpen",
  "Vignette",
  "Black & White",
  "Neon Glow",
  "VHS",
  "Cinematic Bars",
  "Camera Shake",
  "Slow Zoom",
  "Speed Ramp",
  "Duotone",
  "Sepia+",
  "Infrared-look",
  "Night Vision",
  "Comic / Halftone",
  "Emboss",
  "Edge Detect Glow",
  "Film Grain+",
  "Chromatic Aberration",
] as const;

/** Color-grade presets (a subset of the Effects catalog applied as a look). */
export const COLOR_GRADES = [
  "Warm Grade",
  "Cool Grade",
  "Teal & Orange",
  "Moody Desaturated",
  "Vibrant Pop",
  "Street Night",
  "Luxury Gold",
  "Dark Drill",
  "Cinematic Contrast",
] as const;

export const OVERLAYS = [
  "Smoke",
  "Rain",
  "Sparks",
  "Lens Flare",
  "Dust",
  "Light Leaks",
  "Animated Waveform",
  "Logo / Watermark",
  "Snow",
  "Confetti",
  "Fireworks",
  "God Rays",
  "Anamorphic Flares",
  "Bokeh",
  "Scan Lines",
  "Hologram",
  "Kaleidoscope",
  "Mirror",
  "Neon Frame",
  "VHS Tracking",
  "Datamosh-lite",
  "Tilt-Shift",
] as const;

export const CAPTION_FONT_SIZES = ["Small", "Medium", "Large", "XL"] as const;

/* Display-only label keys for the stored setting-value catalogs above
   (W7-C03): TRANSITIONS / EFFECTS / COLOR_GRADES / OVERLAYS values are
   stored in projects and payloads in English forever; renders map
   value -> key -> t() through these maps. COLOR_GRADE_LABEL_KEYS also
   serves GRADE_PRESET_CORRECTIONS, whose keys are the same 9 strings. */
export const TRANSITION_LABEL_KEYS: Record<string, string> = {
  "Cut": "editorDisplayValues.transitions.cut",
  "Crossfade": "editorDisplayValues.transitions.crossfade",
  "Flash": "editorDisplayValues.transitions.flash",
  "Glitch": "editorDisplayValues.transitions.glitch",
  "Whip Pan": "editorDisplayValues.transitions.whip-pan",
  "Zoom": "editorDisplayValues.transitions.zoom",
  "Light Leak": "editorDisplayValues.transitions.light-leak",
  "Fade to Black": "editorDisplayValues.transitions.fade-to-black",
  "Slide": "editorDisplayValues.transitions.slide",
  "Spin": "editorDisplayValues.transitions.spin",
  "Blur Dissolve": "editorDisplayValues.transitions.blur-dissolve",
  "Zoom Blur": "editorDisplayValues.transitions.zoom-blur",
  "Film Burn": "editorDisplayValues.transitions.film-burn",
  "RGB Split": "editorDisplayValues.transitions.rgb-split",
  "Morph": "editorDisplayValues.transitions.morph",
  "Page Peel": "editorDisplayValues.transitions.page-peel",
  "Cube Rotate": "editorDisplayValues.transitions.cube-rotate",
  "Ripple": "editorDisplayValues.transitions.ripple",
  "Shatter": "editorDisplayValues.transitions.shatter",
  "Iris In": "editorDisplayValues.transitions.iris-in",
  "Iris Out": "editorDisplayValues.transitions.iris-out",
  "Cross Zoom": "editorDisplayValues.transitions.cross-zoom",
  "Slide Mosaic": "editorDisplayValues.transitions.slide-mosaic",
  "Chromatic Aberration": "editorDisplayValues.transitions.chromatic-aberration",
  "Lens Distortion": "editorDisplayValues.transitions.lens-distortion",
  "Water Drop": "editorDisplayValues.transitions.water-drop",
  "Paint Splash": "editorDisplayValues.transitions.paint-splash",
  "Pixelize": "editorDisplayValues.transitions.pixelize",
  "Circle Open": "editorDisplayValues.transitions.circle-open",
  "Circle Close": "editorDisplayValues.transitions.circle-close",
  "Radial Wipe": "editorDisplayValues.transitions.radial-wipe",
};

export const EFFECT_LABEL_KEYS: Record<string, string> = {
  "Film Grain": "editorDisplayValues.effects.film-grain",
  "Glow": "editorDisplayValues.effects.glow",
  "Blur": "editorDisplayValues.effects.blur",
  "Sharpen": "editorDisplayValues.effects.sharpen",
  "Vignette": "editorDisplayValues.effects.vignette",
  "Black & White": "editorDisplayValues.effects.black-white",
  "Neon Glow": "editorDisplayValues.effects.neon-glow",
  "VHS": "editorDisplayValues.effects.vhs",
  "Cinematic Bars": "editorDisplayValues.effects.cinematic-bars",
  "Camera Shake": "editorDisplayValues.effects.camera-shake",
  "Slow Zoom": "editorDisplayValues.effects.slow-zoom",
  "Speed Ramp": "editorDisplayValues.effects.speed-ramp",
  "Duotone": "editorDisplayValues.effects.duotone",
  "Sepia+": "editorDisplayValues.effects.sepia-plus",
  "Infrared-look": "editorDisplayValues.effects.infrared-look",
  "Night Vision": "editorDisplayValues.effects.night-vision",
  "Comic / Halftone": "editorDisplayValues.effects.comic-halftone",
  "Emboss": "editorDisplayValues.effects.emboss",
  "Edge Detect Glow": "editorDisplayValues.effects.edge-detect-glow",
  "Film Grain+": "editorDisplayValues.effects.film-grain-plus",
  "Chromatic Aberration": "editorDisplayValues.effects.chromatic-aberration",
};

export const COLOR_GRADE_LABEL_KEYS: Record<string, string> = {
  "Warm Grade": "editorDisplayValues.colorGrades.warm-grade",
  "Cool Grade": "editorDisplayValues.colorGrades.cool-grade",
  "Teal & Orange": "editorDisplayValues.colorGrades.teal-orange",
  "Moody Desaturated": "editorDisplayValues.colorGrades.moody-desaturated",
  "Vibrant Pop": "editorDisplayValues.colorGrades.vibrant-pop",
  "Street Night": "editorDisplayValues.colorGrades.street-night",
  "Luxury Gold": "editorDisplayValues.colorGrades.luxury-gold",
  "Dark Drill": "editorDisplayValues.colorGrades.dark-drill",
  "Cinematic Contrast": "editorDisplayValues.colorGrades.cinematic-contrast",
};

export const OVERLAY_LABEL_KEYS: Record<string, string> = {
  "Smoke": "editorDisplayValues.overlays.smoke",
  "Rain": "editorDisplayValues.overlays.rain",
  "Sparks": "editorDisplayValues.overlays.sparks",
  "Lens Flare": "editorDisplayValues.overlays.lens-flare",
  "Dust": "editorDisplayValues.overlays.dust",
  "Light Leaks": "editorDisplayValues.overlays.light-leaks",
  "Animated Waveform": "editorDisplayValues.overlays.animated-waveform",
  "Logo / Watermark": "editorDisplayValues.overlays.logo-watermark",
  "Snow": "editorDisplayValues.overlays.snow",
  "Confetti": "editorDisplayValues.overlays.confetti",
  "Fireworks": "editorDisplayValues.overlays.fireworks",
  "God Rays": "editorDisplayValues.overlays.god-rays",
  "Anamorphic Flares": "editorDisplayValues.overlays.anamorphic-flares",
  "Bokeh": "editorDisplayValues.overlays.bokeh",
  "Scan Lines": "editorDisplayValues.overlays.scan-lines",
  "Hologram": "editorDisplayValues.overlays.hologram",
  "Kaleidoscope": "editorDisplayValues.overlays.kaleidoscope",
  "Mirror": "editorDisplayValues.overlays.mirror",
  "Neon Frame": "editorDisplayValues.overlays.neon-frame",
  "VHS Tracking": "editorDisplayValues.overlays.vhs-tracking",
  "Datamosh-lite": "editorDisplayValues.overlays.datamosh-lite",
  "Tilt-Shift": "editorDisplayValues.overlays.tilt-shift",
};

export const INTENSITIES: Intensity[] = ["low", "medium", "high"];

/* ─── Overlay + Transition structured types ──────────────────── */

export type OverlayType =
  | "text" | "image" | "color" | "vignette" | "film-grain"
  | "light-leak" | "lower-third" | "watermark" | "particles";

export type OverlayPosition =
  | "top-left" | "top-center" | "top-right"
  | "center-left" | "center" | "center-right"
  | "bottom-left" | "bottom-center" | "bottom-right";

type OverlayAnimation = "none" | "fade-in" | "fade-out" | "fade-in-out" | "slide-in" | "pulse";

export interface OverlayItem {
  id: string;
  /** null = not scene-specific (global timeline). */
  sceneId: string | null;
  /** Seconds from start of full video timeline. */
  startTime: number;
  endTime: number;
  type: OverlayType;
  /** Text content for "text" / "lower-third" overlays. */
  content: string;
  /** URL for "image" / "watermark" overlays. */
  source: string | null;
  position: OverlayPosition;
  /** 1–200, interpreted as % width for images, relative font size for text. */
  size: number;
  /** 0–100 */
  opacity: number;
  animation: OverlayAnimation;
  zIndex: number;
  /** CSS color string for "color" / "flash" type. */
  color: string;
  /** CSS color for text overlay text. */
  textColor: string;
  /** Optional CSS animation shorthand for motion graphics (e.g. "mg-kinetic-slam 1.2s cubic-bezier(.2,.9,.3,1.2) both").
   *  Keyframes live in index.css (mg-*). Applied by OverlayLayer. */
  motionCss?: string;
}

interface TransitionItem {
  fromSceneId: string;
  toSceneId: string;
  type: string;
  /** Duration in seconds. */
  duration: number;
  /** Absolute timeline position where this transition starts (seconds). */
  timelineStart: number;
  enabled: boolean;
}

/** Lip-sync processing strength. */
export type LipSyncStrength = "low" | "medium" | "high";

/** Per-clip lip-sync job status. */
type LipSyncStatus = "idle" | "processing" | "done" | "failed";

/** Per-clip edit data, keyed by scene id inside EditorSettings.clips. */
export interface ClipEdit {
  /** Seconds to trim from the start of the clip (edit-plan only). */
  trimStart: number;
  /** Seconds to trim from the end of the clip (edit-plan only). */
  trimEnd: number;
  muted: boolean;
  /** Clip audio volume 0–100 (edit-plan only). */
  volume: number;
  /** Transition INTO this clip. */
  transition: string;
  /** Duration of the transition in seconds. */
  transitionDuration: number;
  /**
   * Explicit absolute timeline position (seconds, relative to the cropped
   * song origin) when `EditorSettings.timelineLayout === "manual"`.
   * null = not manually placed yet — falls back to the auto cumulative
   * back-to-back position. Ignored entirely in "auto" layout mode.
   */
  manualStartSec: number | null;
  /** Visual effect applied to this clip. */
  effect: string;
  /** Optional replacement clip URL override (edit-plan only). */
  replaceUrl: string | null;
  /** Fade-in duration in seconds (edit-plan only). */
  fadeIn: number;
  /** Fade-out duration in seconds (edit-plan only). */
  fadeOut: number;
  /** Lip-sync result clip URL (replaces demoClipUrl in preview/export when set). */
  lipSyncUrl: string | null;
  /** Current lip-sync job status for this clip. */
  lipSyncStatus: LipSyncStatus | null;
  /** Provider that produced the lip-sync result. */
  lipSyncProvider: string | null;
  /** Provider result metadata (migration 0230 result_meta): input/output
   *  dimensions + whether the provider reduced the resolution. Surfaced
   *  plainly in the editor at completion (Stack-200 item 191). Optional —
   *  projects saved before it existed simply carry no record. */
  lipSyncResultMeta?: {
    inputWidth?: number | null;
    inputHeight?: number | null;
    outputWidth?: number | null;
    outputHeight?: number | null;
    resolutionReduced?: boolean | null;
  } | null;
  /** ISO timestamp when lip sync was created. */
  lipSyncCreatedAt: string | null;
  /** Error message if lip sync failed. */
  lipSyncError: string | null;
  /** Provider job ID — saved immediately after the job is accepted so status
   *  can be checked even after a local timeout or server restart. */
  lipSyncJobId: string | null;
  /** ISO timestamp when the job was submitted to the provider. */
  lipSyncSubmittedAt: string | null;
  /** When true, master player uses lipSyncUrl instead of scene.demoClipUrl. */
  useLipSync: boolean;
  /** Seconds to shift the audio extraction window forward (+) or backward (-).
   *  Adjusts sceneStartSec/sceneEndSec sent to the provider for fine alignment. */
  lipSyncAudioOffset: number;
  /** Marks a completed result as having been generated with incorrect audio timing.
   *  Cleared automatically when a corrected job succeeds. */
  lipSyncTimingMismatch: boolean;
  /** Seconds to delay (+) or advance (-) lip sync video playback relative to audio.
   *  Positive = video starts later (fix mouth moving too early).
   *  Negative = video starts earlier (fix mouth moving too late). */
  lipSyncOffsetSeconds: number;
  /** Keyframed animation (CapCut-style). Empty = no animation. */
  keyframes: Keyframe[];
  /** Pro video tools (color correction, chroma key, speed, reverse, rotate/flip,
   *  crop) — the "Pro Tools" tab. Every field maps to an FFmpeg filter for export
   *  via buildProToolsFilterChain() (server: pro-tools-ffmpeg.ts). */
  proTools: ProToolsSettings;
}

/* ── Keyframes (CapCut-style animation) ──────────────────────────────── */

/** A single keyframe: transform values at a specific time. */
export interface Keyframe {
  id: string;
  /** Seconds, relative to clip start. */
  time: number;
  /** X position 0-1 (0 = left, 1 = right). */
  x: number;
  /** Y position 0-1 (0 = top, 1 = bottom). */
  y: number;
  /** Scale 0.1-3 (1 = normal). */
  scale: number;
  /** Rotation in degrees (-180 to 180). */
  rotation: number;
  /** Opacity 0-1. */
  opacity: number;
  /** Bézier easing handles for the segment STARTING at this keyframe
   *  (Stack 5 #8): control points in unit space (x: time fraction,
   *  y: value fraction). Absent = the legacy smoothstep easing. */
  easeOutCp?: { x: number; y: number };
  easeInCp?: { x: number; y: number };
}

/** Interpolated transform values at a given time. */
export interface KeyframeTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

/** Get the interpolated transform at time t (seconds) from keyframes. */
export function keyframeAt(keyframes: Keyframe[], t: number): KeyframeTransform {
  const neutral: KeyframeTransform = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };
  if (keyframes.length === 0) return neutral;
  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  if (t <= sorted[0]!.time) {
    const k = sorted[0]!;
    return { x: k.x, y: k.y, scale: k.scale, rotation: k.rotation, opacity: k.opacity };
  }
  if (t >= sorted[sorted.length - 1]!.time) {
    const k = sorted[sorted.length - 1]!;
    return { x: k.x, y: k.y, scale: k.scale, rotation: k.rotation, opacity: k.opacity };
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!, b = sorted[i + 1]!;
    if (t >= a.time && t <= b.time) {
      const f = (t - a.time) / (b.time - a.time || 1);
      const e = easedKeyframeFraction(a, b, f);
      return {
        x: a.x + (b.x - a.x) * e,
        y: a.y + (b.y - a.y) * e,
        scale: a.scale + (b.scale - a.scale) * e,
        rotation: a.rotation + (b.rotation - a.rotation) * e,
        opacity: a.opacity + (b.opacity - a.opacity) * e,
      };
    }
  }
  return neutral;
}

/** Cubic bézier easing solve — mirror of lib/motion-pro.ts cubicBezierY and
 *  the server copy in pro-tools-ffmpeg.ts (all three must agree so preview
 *  and export show the same curve). */
function cubicBezierYEased(
  cp1: { x: number; y: number }, cp2: { x: number; y: number }, x: number,
): number {
  const cx = Math.min(1, Math.max(0, x));
  if (cx === 0 || cx === 1) return cx;
  const bx = (t: number) => 3 * (1 - t) ** 2 * t * cp1.x + 3 * (1 - t) * t ** 2 * cp2.x + t ** 3;
  const by = (t: number) => 3 * (1 - t) ** 2 * t * cp1.y + 3 * (1 - t) * t ** 2 * cp2.y + t ** 3;
  let t = cx;
  for (let i = 0; i < 8; i++) {
    const err = bx(t) - cx;
    if (Math.abs(err) < 1e-5) return by(t);
    const d = 3 * (1 - t) ** 2 * cp1.x + 6 * (1 - t) * t * (cp2.x - cp1.x) + 3 * t ** 2 * (1 - cp2.x);
    if (Math.abs(d) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - err / d));
  }
  let lo = 0, hi = 1;
  t = cx;
  for (let i = 0; i < 20; i++) {
    if (bx(t) < cx) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return by(t);
}

/** Segment easing: bézier handles when set, legacy smoothstep otherwise. */
function easedKeyframeFraction(a: Keyframe, b: Keyframe, f: number): number {
  if (!a.easeOutCp && !b.easeInCp) return f * f * (3 - 2 * f);
  return cubicBezierYEased(a.easeOutCp ?? { x: 0.33, y: 0 }, b.easeInCp ?? { x: 0.67, y: 1 }, Math.min(1, Math.max(0, f)));
}

/* ── Pro video tools ─────────────────────────────────────────────────── */

/** Manual color correction. All sliders are -100..100, 0 = neutral. */
export interface ColorCorrectionSettings {
  /** -100 (dark) .. 100 (bright) */
  brightness: number;
  /** -100 (flat) .. 100 (punchy) */
  contrast: number;
  /** -100 (B&W) .. 100 (vivid) */
  saturation: number;
  /** -100 (cool/blue) .. 100 (warm/orange) */
  temperature: number;
  /** -100 (green) .. 100 (magenta) */
  tint: number;
  /** -100 (crushed) .. 100 (lifted) highlight rolloff */
  highlights: number;
  /** -100 (crushed) .. 100 (lifted) shadow detail */
  shadows: number;
  /** -100..100 smart saturation (protects skin tones) */
  vibrance: number;
  /** -100 (dark) .. 100 (bright) exposure lift */
  exposure: number;
}

export interface ChromaKeySettings {
  enabled: boolean;
  /** Hex color string, e.g. "#00ff00" */
  color: string;
  /** 0..100 — how close a pixel must be to the key color to be removed */
  similarity: number;
  /** 0..100 — edge feathering/smoothing */
  blend: number;
  /** Hex background the keyed subject is composited over on export */
  bgColor: string;
}

export type CropAspect = "16:9" | "9:16" | "1:1" | "4:5" | "free";

interface CropSettings {
  enabled: boolean;
  aspect: CropAspect;
  /** Free-crop rect as fractions of the frame (0..1). Used when aspect === "free". */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One point on a colour curve: input level (x) → output level (y), 0..1. */
export interface CurvePoint { x: number; y: number; }

/** RGB + HSL colour curves (Stack 5 #2), per clip, beside the sliders.
 *  Export composition order (server pro-tools-ffmpeg.ts, documented there):
 *  sliders (eq/colorbalance/vibrance) FIRST, then RGB curves exactly via the
 *  ffmpeg curves filter, then the HSL approximation (L→master curve,
 *  S→saturation sampled at mid-tones, H→hue shift sampled at mid-tones). */
export interface ColorCurves {
  rgb: { all: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] };
  hsl: { h: CurvePoint[]; s: CurvePoint[]; l: CurvePoint[] };
}

export function defaultColorCurves(): ColorCurves {
  const id = (): CurvePoint[] => [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  return { rgb: { all: id(), r: id(), g: id(), b: id() }, hsl: { h: id(), s: id(), l: id() } };
}

export interface ProToolsSettings {
  colorCorrection: ColorCorrectionSettings;
  /** Colour curves (Stack 5 #2). null = identity (no curve pass). */
  curves: ColorCurves | null;
  /** Custom speed-ramp segments (Stack 5 #4). null = use speedCurve/speed. */
  speedSegments: SpeedSegment[] | null;
  /** Drawn custom speed curve (Wave 3 #18): the creator's own points,
   *  drawn on the graph in SpeedSegmentsPanel. null = no drawn curve.
   *  When set, speedSegments holds the segments the curve exports as
   *  (derived by segmentsFromCustomCurve in lib/motion-pro.ts); picking a
   *  preset/flat speed or hand-editing segments clears this to null. */
  customSpeedCurve: SpeedCurvePoint[] | null;
  /** Grade preset used as a starting point (null = manual only). */
  colorGradePreset: string | null;
  chromaKey: ChromaKeySettings;
  /** Playback speed 0.25..4 (1 = normal). */
  speed: number;
  /** Optional speed curve (CapCut-style variable speed). Null = flat speed. */
  speedCurve: SpeedCurvePoint[] | null;
  reverse: boolean;
  rotation: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  crop: CropSettings;
}

/** Speed presets shown as one-tap chips (the "auto" surface for speed). */
export const SPEED_PRESETS = [
  { label: "0.25× Dreamy", labelKey: "proToolsSection.speedPresets.v025", value: 0.25 },
  { label: "0.5× Cinematic", labelKey: "proToolsSection.speedPresets.v05", value: 0.5 },
  { label: "1× Normal", labelKey: "proToolsSection.speedPresets.v1", value: 1 },
  { label: "1.5× Punchy", labelKey: "proToolsSection.speedPresets.v15", value: 1.5 },
  { label: "2× Hyper", labelKey: "proToolsSection.speedPresets.v2", value: 2 },
  { label: "4× Timelapse", labelKey: "proToolsSection.speedPresets.v4", value: 4 },
] as const;

/** One custom speed-ramp segment (Stack 5 #4): a slice of the clip played
 *  at a constant speed. Segments tile the clip (see normalizeSpeedSegments
 *  in lib/motion-pro.ts); presets remain the starting points that fill them. */
export interface SpeedSegment {
  id: string;
  /** Normalized start 0..1 across the clip. */
  startT: number;
  /** Normalized end 0..1 across the clip (> startT). */
  endT: number;
  /** Playback speed for this segment, 0.25..4. */
  speed: number;
}

/** A point on a speed curve: time (0-1 normalized across the clip) → speed multiplier. */
export interface SpeedCurvePoint {
  /** Normalized time 0-1 across the clip duration. */
  t: number;
  /** Speed multiplier at this point (0.25-4). */
  speed: number;
}

/** Preset speed curves (CapCut-style). Points are normalized 0-1. */
export const SPEED_CURVE_PRESETS: { id: string; label: string; labelKey: string; blurb: string; blurbKey: string; points: SpeedCurvePoint[] }[] = [
  {
    id: "flat",
    label: "Constant",
    labelKey: "proToolsSection.speedCurves.flat.label",
    blurb: "Steady speed throughout",
    blurbKey: "proToolsSection.speedCurves.flat.blurb",
    points: [{ t: 0, speed: 1 }, { t: 1, speed: 1 }],
  },
  {
    id: "ramp-up",
    label: "Ramp Up",
    labelKey: "proToolsSection.speedCurves.ramp-up.label",
    blurb: "Slow start, explosive finish",
    blurbKey: "proToolsSection.speedCurves.ramp-up.blurb",
    points: [{ t: 0, speed: 0.5 }, { t: 0.5, speed: 1 }, { t: 1, speed: 2 }],
  },
  {
    id: "ramp-down",
    label: "Ramp Down",
    labelKey: "proToolsSection.speedCurves.ramp-down.label",
    blurb: "Fast start, dreamy landing",
    blurbKey: "proToolsSection.speedCurves.ramp-down.blurb",
    points: [{ t: 0, speed: 2 }, { t: 0.5, speed: 1 }, { t: 1, speed: 0.5 }],
  },
  {
    id: "punch",
    label: "Slow-mo Punch",
    labelKey: "proToolsSection.speedCurves.punch.label",
    blurb: "Normal, freeze moment, back to action",
    blurbKey: "proToolsSection.speedCurves.punch.blurb",
    points: [{ t: 0, speed: 1 }, { t: 0.35, speed: 1 }, { t: 0.5, speed: 0.25 }, { t: 0.65, speed: 1 }, { t: 1, speed: 1 }],
  },
  {
    id: "wave",
    label: "Wave",
    labelKey: "proToolsSection.speedCurves.wave.label",
    blurb: "Breathe in, breathe out",
    blurbKey: "proToolsSection.speedCurves.wave.blurb",
    points: [{ t: 0, speed: 1 }, { t: 0.25, speed: 1.5 }, { t: 0.5, speed: 0.75 }, { t: 0.75, speed: 1.5 }, { t: 1, speed: 1 }],
  },
  {
    id: "bullet-time",
    label: "Bullet Time",
    labelKey: "proToolsSection.speedCurves.bullet-time.label",
    blurb: "Matrix-style slow-mo dive",
    blurbKey: "proToolsSection.speedCurves.bullet-time.blurb",
    points: [{ t: 0, speed: 1 }, { t: 0.3, speed: 0.3 }, { t: 0.7, speed: 0.3 }, { t: 1, speed: 1.5 }],
  },
  {
    id: "hyper-lapse",
    label: "Hyper Lapse",
    labelKey: "proToolsSection.speedCurves.hyper-lapse.label",
    blurb: "Speed through the boring parts",
    blurbKey: "proToolsSection.speedCurves.hyper-lapse.blurb",
    points: [{ t: 0, speed: 1 }, { t: 0.2, speed: 3 }, { t: 0.8, speed: 3 }, { t: 1, speed: 1 }],
  },
  {
    id: "heartbeat",
    label: "Heartbeat",
    labelKey: "proToolsSection.speedCurves.heartbeat.label",
    blurb: "Pulsing rhythm — lub-dub",
    blurbKey: "proToolsSection.speedCurves.heartbeat.blurb",
    points: [{ t: 0, speed: 1 }, { t: 0.15, speed: 0.5 }, { t: 0.3, speed: 1 }, { t: 0.45, speed: 0.5 }, { t: 0.6, speed: 1 }, { t: 0.75, speed: 0.5 }, { t: 0.9, speed: 1 }, { t: 1, speed: 1 }],
  },
  {
    id: "crescendo",
    label: "Crescendo",
    labelKey: "proToolsSection.speedCurves.crescendo.label",
    blurb: "Building intensity to climax",
    blurbKey: "proToolsSection.speedCurves.crescendo.blurb",
    points: [{ t: 0, speed: 0.75 }, { t: 0.25, speed: 1 }, { t: 0.5, speed: 1.25 }, { t: 0.75, speed: 1.75 }, { t: 1, speed: 2.5 }],
  },
  {
    id: "flashback",
    label: "Flashback",
    labelKey: "proToolsSection.speedCurves.flashback.label",
    blurb: "Dreamy memory sequence",
    blurbKey: "proToolsSection.speedCurves.flashback.blurb",
    points: [{ t: 0, speed: 0.5 }, { t: 0.5, speed: 0.5 }, { t: 0.6, speed: 1.5 }, { t: 1, speed: 0.5 }],
  },
];

/** Interpolate speed at normalized time t (0-1) along a curve. */
export function speedAt(curve: SpeedCurvePoint[], t: number): number {
  if (curve.length === 0) return 1;
  const clamped = Math.min(1, Math.max(0, t));
  const sorted = [...curve].sort((a, b) => a.t - b.t);
  if (clamped <= sorted[0]!.t) return sorted[0]!.speed;
  if (clamped >= sorted[sorted.length - 1]!.t) return sorted[sorted.length - 1]!.speed;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!, b = sorted[i + 1]!;
    if (clamped >= a.t && clamped <= b.t) {
      const f = (clamped - a.t) / (b.t - a.t || 1);
      return a.speed + (b.speed - a.speed) * f;
    }
  }
  return 1;
}

/** Crop aspect presets for the Smart Reframe one-tap button. */
export const CROP_ASPECTS: { label: string; value: CropAspect; ratio: number | null }[] = [
  { label: "16:9", value: "16:9", ratio: 16 / 9 },
  { label: "9:16", value: "9:16", ratio: 9 / 16 },
  { label: "1:1", value: "1:1", ratio: 1 },
  { label: "4:5", value: "4:5", ratio: 4 / 5 },
  { label: "Free", value: "free", ratio: null },
];

export interface CaptionSettings {
  enabled: boolean;
  /** Caption workflow mode. */
  mode: CaptionMode;
  /** Visual style preset. */
  stylePreset: CaptionStylePreset;
  /** Caption entrance animation. */
  animation: CaptionAnimation;
  position: string;
  /** Font size preset, see CAPTION_FONT_SIZES. */
  fontSize: string;
  /** Caption font id, see CAPTION_FONTS in @/lib/fonts. Empty = legacy preset default. */
  fontFamily: string;
  /** Hex colour string, e.g. "#ffffff". */
  textColor: string;
  outline: boolean;
  background: boolean;
  showArtistName: boolean;
  showSongTitle: boolean;
  /** Artist name to burn when showArtistName is true. */
  artistNameText: string;
  /** Song title to burn when showSongTitle is true. */
  songTitleText: string;
  /** Raw pasted lyrics for auto-caption generation. */
  lyricsText: string;
  /** Single hook text for "hook" mode. */
  hookText: string;
  /** Single best-bar text for "best-bar" mode. */
  bestBarText: string;
  /** Timed caption lines (populated by generate / manual entry). */
  lines: CaptionLine[];
  /** How many words per caption line when auto-splitting lyrics. */
  captionSplitStyle: CaptionSplitStyle;
  /** Legacy fields kept for backward compat. */
  style: string;
  titleText: string;
  lyricText: string;
  timingOffset: number;
  /** Show dashed safe-area guide box in the master player. */
  showSafeArea: boolean;
  /** Max caption width as % of canvas width. */
  maxWidth: "60%" | "70%" | "80%" | "90%";
  /** Max visible lines before text is clipped. */
  maxLines: "2" | "3";
}

interface AudioSettings {
  /** Where the song starts, in seconds. */
  startSec: number;
  volume: number;
  fadeIn: boolean;
  fadeOut: boolean;
}

/** How captions appear in the final exported video file. */
export type CaptionExportMode = "off" | "overlay" | "burn";

export type ExportRangeMode = "full" | "first-10" | "first-15" | "first-30" | "custom";

interface ExportRangeSettings {
  mode: ExportRangeMode;
  customStartSec: number;
  customEndSec: number;
}

interface ExportSettings {
  format: VideoFormat;
  resolution: ExportResolution;
  quality: ExportQuality;
  watermark: boolean;
  customWatermarkUrl?: string | null;
  /** Controls how captions are included in the final exported video. */
  captionExportMode: CaptionExportMode;
  exportRange: ExportRangeSettings;
  /** How source clips fill the target canvas. fill=crop, fit=letterbox, blur=blurred bg */
  fitMode: FitMode;
}

/* ─────────────────────────────────────────────────────────────
   Music Studio (in-editor DAW) model.

   Lives nested inside EditorSettings.musicStudio and persists in the
   same project output_data.editorSettings blob (no DB migration).

   Two workflows:
   • AI Auto Mix & Master — pick a preset + a few sliders, generate a
     structured mix plan (rendering "coming soon").
   • Manual DAW — upload stems and shape mute/solo/volume/pan/trim per
     track plus a global master chain.

   Mixing/mastering shaping is *plan only* — it describes how the final
   render should sound and is not baked into audio until rendering is
   enabled. Stem uploads themselves are real and persist.
───────────────────────────────────────────────────────────── */

export type LoudnessTarget = "demo" | "streaming" | "loud";
export type ReverbAmount = "none" | "light" | "medium" | "heavy";
export type AutotuneStyle = "off" | "light" | "modern" | "heavy";
export type EqTone = "dark" | "balanced" | "bright";
type FxLevel = "off" | "low" | "medium" | "high";

export type MixPresetId = "radio" | "drill" | "rnb" | "club" | "pain" | "kids";

interface MixPreset {
  id: MixPresetId;
  name: string;
  tagline: string;
  description: string;
  accent: string;
}

export const MIX_PRESETS: MixPreset[] = [
  {
    id: "radio",
    name: "Radio Ready Hip-Hop",
    tagline: "Punchy, clean, balanced",
    description:
      "Loud clear vocals over a tight beat with controlled low end. The safe pro sound for most rap records.",
    accent: "from-yellow-500/20 to-amber-600/10",
  },
  {
    id: "drill",
    name: "Drill / Street",
    tagline: "Dark, gritty, hard",
    description:
      "Aggressive vocals, heavy sliding 808s and a cold, raw master. Built for drill and street records.",
    accent: "from-slate-500/20 to-blue-500/10",
  },
  {
    id: "rnb",
    name: "R&B Smooth",
    tagline: "Warm, lush, intimate",
    description:
      "Silky vocals with rich reverb, smooth compression and a gentle master. Lets the vocal breathe.",
    accent: "from-pink-500/20 to-purple-500/10",
  },
  {
    id: "club",
    name: "Club Loud",
    tagline: "Huge, hyped, maximum",
    description:
      "Maximum loudness, big bass and wide stereo for a system-shaking party master.",
    accent: "from-fuchsia-500/20 to-red-500/10",
  },
  {
    id: "pain",
    name: "Pain / Emotional",
    tagline: "Raw, open, honest",
    description:
      "Up-front emotional vocals, light beat and dynamic master so feeling sits forward in the mix.",
    accent: "from-zinc-500/20 to-slate-700/10",
  },
  {
    id: "kids",
    name: "Kids Clean",
    tagline: "Bright, friendly, safe",
    description:
      "Bright clear vocals, gentle loudness and a clean, family-friendly balance for kids music.",
    accent: "from-sky-400/20 to-emerald-400/10",
  },
];

export const STEM_TYPES = [
  "Lead Vocals",
  "Background Vocals",
  "Ad-libs",
  "Beat / Instrumental",
  "Drums",
  "808 / Bass",
  "Melody",
  "Piano / Keys",
  "Guitar",
  "FX / Risers",
  "Full Song Mix",
  "Other Stem",
] as const;

export const STEM_EQ_PRESETS = [
  "Off",
  "Warm",
  "Bright",
  "Radio",
  "Telephone",
  "Boomy Cut",
  "Air Boost",
] as const;

export const REVERB_AMOUNTS: ReverbAmount[] = ["none", "light", "medium", "heavy"];
export const AUTOTUNE_STYLES: AutotuneStyle[] = ["off", "light", "modern", "heavy"];
export const FX_LEVELS: FxLevel[] = ["off", "low", "medium", "high"];
export const EQ_TONES: EqTone[] = ["dark", "balanced", "bright"];

export const LOUDNESS_TARGETS: { id: LoudnessTarget; label: string; note: string }[] = [
  { id: "demo", label: "Demo", note: "Quiet, dynamic" },
  { id: "streaming", label: "Streaming", note: "Spotify / Apple level" },
  { id: "loud", label: "Loud", note: "Max club loudness" },
];

/** Accepted stem upload audio formats. */
export const STEM_ACCEPT = ".wav,.mp3,.m4a,.flac,audio/*";
export const STEM_MAX_MB = 50;

export const AUDIO_EXPORT_FORMATS = [
  "Full Mix WAV",
  "Full Mix MP3",
  "Instrumental",
  "Acapella",
  "Clean Version",
  "Performance Mix",
  "Music Video Audio Mix",
] as const;

export interface StemEffects {
  /** EQ tone preset, see STEM_EQ_PRESETS. */
  eq: string;
  autotune: AutotuneStyle;
  reverb: ReverbAmount;
  delay: ReverbAmount;
  compression: FxLevel;
  saturation: FxLevel;
  deEsser: boolean;
  noiseReduction: boolean;
}

export interface AudioStem {
  id: string;
  /** User-facing track name. */
  name: string;
  /** Stem category, see STEM_TYPES. */
  type: string;
  /** Public URL of the uploaded file. */
  url: string;
  /** Storage path within the bucket (used for deletion). */
  storagePath: string;
  fileType: string;
  fileSize: number;
  uploadedAt: string;
  /** Track length in seconds, captured at upload time when the browser can decode it. */
  durationSec?: number;
  /* mixer state */
  muted: boolean;
  solo: boolean;
  locked: boolean;
  /** 0–100. */
  volume: number;
  /** -100 (L) … 100 (R). */
  pan: number;
  /** Seconds trimmed off the start (plan only). */
  trimStart: number;
  /** Seconds trimmed off the end (plan only). */
  trimEnd: number;
  /** Alignment offset on the timeline, in seconds (plan only). */
  startTime: number;
  effects: StemEffects;
  /** Parametric FX chain (Wave 3 #16) — parametric EQ bands, compressor,
   *  saturation, reverb, delay in the user's order. When non-empty it
   *  REPLACES the preset `effects` above in both the preview engine and
   *  the server render; empty = presets apply, as before. */
  fxChain: FxStep[];
}

export interface AiMixOptions {
  preset: MixPresetId;
  vocalLoudness: Intensity;
  beatLoudness: Intensity;
  bassStrength: Intensity;
  vocalClarity: Intensity;
  reverbAmount: ReverbAmount;
  autotuneStyle: AutotuneStyle;
  masterLoudness: LoudnessTarget;
  /** Strip profanity / keep it family-safe in the plan. */
  cleanRadioMode: boolean;
}

export interface AiMixPlan {
  preset: string;
  summary: string;
  stemLevels: { name: string; level: string }[];
  vocalChain: string[];
  beatChain: string[];
  masterChain: string[];
  loudnessTarget: string;
  exportRecommendation: string;
  notes: string;
  /** True when generated by deterministic fallback rather than AI. */
  fallback?: boolean;
  generatedAt: string;
}

export interface MasterSettings {
  /** 0–100. */
  volume: number;
  limiter: boolean;
  /** Bus compression amount 0–100. */
  compression: number;
  eqTone: EqTone;
  /** 0–100 stereo width. */
  stereoWidth: number;
  /** 0–100 low-end boost. */
  bassBoost: number;
  loudnessTarget: LoudnessTarget;
  fadeIn: boolean;
  fadeOut: boolean;
}

export type VideoAudioSource = "uploaded" | "full-mix" | "instrumental" | "acapella" | "none";

/**
 * How the project audio and video clips are aligned when their durations differ.
 *
 * keep-as-is   — no stretching; each track uses its own real duration.
 * trim-audio   — audio is cut at the end of the video clips (+ optional fade).
 * extend-video — extra empty clip slots are added until video matches audio length.
 * loop-clips   — existing clips repeat until they cover the full audio duration.
 * auto-fit     — clips are evenly distributed across the entire audio duration.
 * fade-audio   — clips unchanged; audio fades out when the last clip ends.
 */
/** The master player is locked in — docked inline in the editor's center column, never a floating overlay. */
/** Bumped 2026-09-25: the player now fills wide workspace columns (up to
 *  1152px) instead of capping at 800px — the old cap left large empty gutters
 *  on desktop. The vertical-band clamp in the player still keeps it inside the
 *  toolbar↔timeline space, so portrait formats can't overflow the viewport. */
export const MASTER_PLAYER_MIN_WIDTH = 180;
export const MASTER_PLAYER_MAX_WIDTH = 1440;
/* Default = fill the available band (capped by MAX_WIDTH and the fit math).
   The fit function clamps to what actually fits, so a MAX default means
   "grow to fill" until the user drags to resize (their size is then saved). */
export const MASTER_PLAYER_DEFAULT_WIDTH = MASTER_PLAYER_MAX_WIDTH;
/** Minimum on-screen height (px) the floating player is allowed to render at, regardless of
 *  aspect ratio. Sizing the player purely off `masterPlayerSize` (a width) makes wide formats
 *  like 16:9 collapse into a thin, easy-to-miss strip at the default/min width — this floor
 *  grows the effective width for landscape-ish formats so the player stays visually noticeable. */
export const MASTER_PLAYER_MIN_HEIGHT = 220;

/** Default/min/max px height of the resizable TimelineDock body (ruler + waveform + clip track).
 *  DEFAULT matches the dock's original fixed content height so existing projects look unchanged. */
export const TIMELINE_DOCK_DEFAULT_HEIGHT = 128;
export const TIMELINE_DOCK_MIN_HEIGHT = 100;
export const TIMELINE_DOCK_MAX_HEIGHT = 400;

export type AudioVideoSyncMode =
  | "keep-as-is"
  | "trim-audio"
  | "extend-video"
  | "loop-clips"
  | "auto-fit"
  | "fade-audio";

export interface VideoAudioSync {
  /** Which audio plays under the video clips. */
  source: VideoAudioSource;
  startSec: number;
  /** Fade-in duration in seconds. 0 = no fade. Set by dragging the fade handle on the Studio timeline. */
  fadeIn: number;
  /** Fade-out duration in seconds. 0 = no fade. Set by dragging the fade handle on the Studio timeline. */
  fadeOut: number;
  /**
   * Song-track volume 0–100 (edit plan — the track-level counterpart of
   * ClipEdit.volume). Set from the timeline's audio right-click menu.
   * Default 100.
   */
  volume: number;
  /**
   * Song-track mute (edit plan — the track-level counterpart of
   * ClipEdit.muted). Set from the timeline's audio right-click menu.
   * Default false.
   */
  muted: boolean;
  /** Loop audio if it is shorter than the total video duration. */
  loopAudio: boolean;
  /** Trim/loop the audio to match the video length. */
  matchVideoLength: boolean;
  /**
   * Detected audio duration in seconds.
   * Saved automatically when the audio URL resolves — shared by
   * Timeline Preview, Auto Sync Captions, and export.
   */
  duration?: number;
  /**
   * How to handle an audio/video length mismatch.
   * Saved per-project.
   * Defaults to "keep-as-is" (no automatic stretching).
   */
  syncMode: AudioVideoSyncMode;
}

/** Trims the uploaded song to a sub-window; the timeline re-baselines to this window. */
interface SongCropSettings {
  enabled: boolean;
  startSec: number;
  /** 0 = uncropped end (resolved against the real audio duration at usage time). */
  endSec: number;
}

export type AudioExportKind = "full" | "instrumental" | "acapella";

export interface AudioExportRecord {
  id: string;
  /** Button label, e.g. "Export Full Mix MP3". */
  label: string;
  kind: AudioExportKind;
  /** Public URL of the rendered audio file. */
  url: string;
  format: "mp3" | "wav";
  /** Names of the stems included in this render. */
  stemsUsed: string[];
  /** Snapshot of the mix settings used for this export. */
  mixSettings: {
    masterVolume: number;
    stems: { name: string; volume: number; muted: boolean }[];
  };
  createdAt: string;
}

export interface MusicStudioSettings {
  mode: "auto" | "manual" | "lipsync";
  stems: AudioStem[];
  aiMix: AiMixOptions;
  aiMixPlan: AiMixPlan | null;
  master: MasterSettings;
  videoAudio: VideoAudioSync;
  /** Crop/trim window applied to the uploaded song before it hits the timeline. */
  songCrop: SongCropSettings;
  /** Chosen audio export deliverables, see AUDIO_EXPORT_FORMATS. */
  exportSelections: string[];
  /** Rendered audio exports (Audio Export Beta), newest first. */
  exports: AudioExportRecord[];
}

/** Per-effect intensity defaults — professional/subtle, not 100%. */
export const OVERLAY_DEFAULT_INTENSITY: Record<string, number> = {
  "Light Leaks":       35,
  "Lens Flare":        30,
  "Smoke":             28,
  "Rain":              35,
  "Sparks":            35,
  "Dust":              25,
  "Animated Waveform": 45,
  "Logo / Watermark":  65,
  "Snow":              30,
  "Confetti":          40,
  "Fireworks":         40,
  "God Rays":          30,
  "Anamorphic Flares": 30,
  "Bokeh":             30,
  "Scan Lines":        25,
  "Hologram":          35,
  "Kaleidoscope":      35,
  "Mirror":            30,
  "Neon Frame":        30,
  "VHS Tracking":      35,
  "Datamosh-lite":     35,
  "Tilt-Shift":        30,
};

/** A production bible: the locked creative source of truth for a music video / film project. */
export interface ProductionBible {
  concept: string;
  visualStyle: string;
  colorPalette: string;
  locations: string;
  wardrobe: string;
  propsNeeded: string;
  cast: string;
  mood: string;
  doNotChange: string;
  /** When true, all generation (storyboard, assets, clips) must honor this bible. */
  locked: boolean;
}

/** One storyboard shot with AI-generated start + end frames (bookends for video generation). */
export interface StoryboardShot {
  id: string;
  shotNumber: number;
  description: string;
  cameraAngle: string;
  durationSec: number;
  /** Opening frame of the shot — first image the video generates from. */
  startFrameUrl: string | null;
  startFrameStatus: "idle" | "generating" | "done" | "error";
  startFrameError?: string;
  /** Closing frame of the shot — last image, the video interpolates toward this. */
  endFrameUrl: string | null;
  endFrameStatus: "idle" | "generating" | "done" | "error";
  endFrameError?: string;
}

/** A generated production asset: prop, wardrobe piece, location plate, vehicle, set piece. */
export interface ProductionAsset {
  id: string;
  category: "Prop" | "Wardrobe" | "Location" | "Vehicle" | "Set Piece" | "Other";
  prompt: string;
  imageUrl: string | null;
  status: "idle" | "generating" | "done" | "error";
  error?: string;
  createdAt: string;
}

/** Pre-production state: bible + storyboard + asset library, persisted per project. */
export interface PreProductionState {
  bible: ProductionBible;
  storyboard: StoryboardShot[];
  assets: ProductionAsset[];
}

export function defaultProductionBible(): ProductionBible {
  return {
    concept: "",
    visualStyle: "",
    colorPalette: "",
    locations: "",
    wardrobe: "",
    propsNeeded: "",
    cast: "",
    mood: "",
    doNotChange: "",
    locked: false,
  };
}

function defaultPreProduction(): PreProductionState {
  return {
    bible: defaultProductionBible(),
    storyboard: [],
    assets: [],
  };
}

/** A single video chapter marker: title + time window in seconds. */
export interface VideoChapter {
  title: string;
  startSec: number;
  endSec: number;
}

/** Sanitize a stored chapter list: valid titles and finite, ascending times. */
export function sanitizeVideoChapters(value: unknown): VideoChapter[] {
  if (!Array.isArray(value)) return [];
  const cleaned: VideoChapter[] = [];
  for (const c of value) {
    if (!c || typeof c !== "object") continue;
    const title = typeof (c as VideoChapter).title === "string" ? (c as VideoChapter).title.trim().slice(0, 80) : "";
    const startSec = Number((c as VideoChapter).startSec);
    const endSec = Number((c as VideoChapter).endSec);
    if (!title || !Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || !(endSec > startSec)) continue;
    cleaned.push({ title, startSec: Math.round(startSec * 10) / 10, endSec: Math.round(endSec * 10) / 10 });
  }
  cleaned.sort((a, b) => a.startSec - b.startSec);
  return cleaned;
}

export interface EditorSettings {
  mode: "auto" | "manual";
  /**
   * Timeline placement mode: "auto" (default) keeps clips back-to-back in
   * scene order, cumulatively. "manual" lets each clip be freely dragged to
   * any point on the timeline via ClipEdit.manualStartSec.
   */
  timelineLayout: "auto" | "manual";
  /** Timeline loop-playback region: when enabled, playback wraps from endSec back to startSec.
   *  Set via Shift+drag on the waveform track; edge handles adjust, double-click clears. */
  timelineLoop: { enabled: boolean; startSec: number; endSec: number };
  /** Current width (px) of the floating master player; height is derived from the export aspect ratio. */
  masterPlayerSize: number;
  /** Whether the floating master player is collapsed to a small chip at its snap position. */
  masterPlayerMinimized: boolean;
  /** Whether the floating master player is moved fully off-screen (still mounted, playback continues). */
  masterPlayerHidden: boolean;
  /** Whether theater mode is on — dims the whole editor around the player with a spotlight effect. */
  masterPlayerTheater: boolean;
  /** Whether the bottom Timeline Dock is collapsed/hidden to reclaim screen space. */
  timelineDockHidden: boolean;
  /** Whether the timeline is locked via the Studio Editor's "Lock Timeline".
   *  While true, the timeline's clips cannot be moved, trimmed, split, deleted,
   *  or otherwise edited anywhere in the editor until unlocked (enforced by the
   *  page's setScenes/setSettings wrappers + per-surface gates — see
   *  lib/timeline-lock.ts). Playback, selection, zoom/scroll, and export stay
   *  available while locked. Persisted with the rest of the editor settings. */
  timelineLocked: boolean;
  /** User-resizable px height of the Timeline Dock's body (ruler + waveform + clip track), set by
   *  dragging the handle on the dock's top edge. Clamped to TIMELINE_DOCK_MIN/MAX_HEIGHT. */
  timelineDockHeight: number;
  /** Per-clip edits keyed by scene id. */
  clips: Record<string, ClipEdit>;
  captions: CaptionSettings;
  /** Video chapter markers (auto-generated or manual). Persist per project. */
  chapters: VideoChapter[];
  effects: string[];
  /** Legacy overlay type names (chips UI). */
  overlays: string[];
  /** Per-overlay intensity 0–100 (missing key = per-effect default, not 100). */
  overlayIntensity: Record<string, number>;
  /** Watermark text shown in the master player and burned into exports. */
  watermarkText: string;
  /** Waveform position: "bottom-safe" | "top" | "bottom" | "hidden" */
  waveformPosition: string;
  /** Overlay quality preset: "subtle" | "music-video" | "cinematic" | "heavy" */
  overlayQualityMode: string;
  /** Watermark type: "logo" | "text" | "none" */
  watermarkType: string;
  /** Watermark corner: "bottom-right" | "bottom-left" | "top-right" | "top-left" */
  watermarkPosition: string;
  /** Watermark size: "small" | "medium" | "large" */
  watermarkSize: string;
  /** Watermark edge margin in pixels */
  watermarkMargin: number;
  /** Show watermark in master player preview */
  watermarkShowOnPreview: boolean;
  /** Include watermark when burning to export */
  watermarkIncludeInExport: boolean;
  /** Protect caption safe area from overlays */
  overlayProtectCaptions: boolean;
  /** Protect center/face area from overlays */
  overlayProtectFace: boolean;
  /** When set, only this overlay is shown in the master player (solo preview mode). */
  soloPreviewOverlay: string | null;
  /** Structured timed overlay items rendered above the video. */
  overlayItems: OverlayItem[];
  /** True multi-track lanes (Stack 5 #1). null = not migrated yet — the
   *  editor derives lanes from overlayItems + captions.lines on first open
   *  (migrateLegacyToLanes) and from then on lanes are the source the
   *  export payload is projected from. */
  lanes: TimelineLanes | null;
  /** Audio ducking on the music lane (Stack 5 #5): song ducks under voice. */
  audioDucking: DuckingSettings;
  /** Structured transition data (fromSceneId → toSceneId). */
  transitions: TransitionItem[];
  audio: AudioSettings;
  export: ExportSettings;
  musicStudio: MusicStudioSettings;
  branding: BrandingSettings;
  aiEdit: AiEditSettings;
  lipSync: LipSyncSettings;
  /** Pre-production: bible, storyboard, asset library. Persists per project. */
  preProduction: PreProductionState;
  updatedAt: string;
}

/** Global lip-sync settings stored in EditorSettings. */
interface LipSyncSettings {
  enabled: boolean;
  /** Scene id of the currently selected clip for lip sync. */
  selectedSceneId: string | null;
  strength: LipSyncStrength;
  preserveFaceIdentity: boolean;
  preserveArtistLook: boolean;
  /** Whether to use isolated vocal stem (if available) or full mix. */
  audioSource: "vocals" | "full";
  /** URL of a manually-uploaded vocal stem (saved via /api/lip-sync/upload-vocal-stem). */
  uploadedVocalStemUrl: string | null;
}

export function defaultColorCorrection(): ColorCorrectionSettings {
  return {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    vibrance: 0,
    exposure: 0,
  };
}

function defaultChromaKey(): ChromaKeySettings {
  return { enabled: false, color: "#00ff00", similarity: 30, blend: 20, bgColor: "#000000" };
}

function defaultCrop(): CropSettings {
  return { enabled: false, aspect: "16:9", x: 0, y: 0, w: 1, h: 1 };
}

export function defaultProTools(): ProToolsSettings {
  return {
    colorCorrection: defaultColorCorrection(),
    curves: null,
    speedSegments: null,
    customSpeedCurve: null,
    colorGradePreset: null,
    chromaKey: defaultChromaKey(),
    speed: 1,
    speedCurve: null,
    reverse: false,
    rotation: 0,
    flipH: false,
    flipV: false,
    crop: defaultCrop(),
  };
}

/**
 * Grade presets as MANUAL color-correction starting points. Values were tuned
 * to approximate the matching COLOR_GRADES CSS look through the
 * buildProToolsFilterChain() FFmpeg mapping (eq + colorbalance + vibrance).
 * Selecting one fills the sliders — the user can then fine-tune.
 */
export const GRADE_PRESET_CORRECTIONS: Record<string, ColorCorrectionSettings> = {
  "Warm Grade":        { ...defaultColorCorrection(), temperature: 45, saturation: 25, brightness: 8 },
  "Cool Grade":        { ...defaultColorCorrection(), temperature: -50, saturation: 10, brightness: -6 },
  "Teal & Orange":     { ...defaultColorCorrection(), temperature: 30, tint: -15, saturation: 45, contrast: 12 },
  "Moody Desaturated": { ...defaultColorCorrection(), saturation: -55, contrast: 18, brightness: -10, shadows: -15 },
  "Vibrant Pop":       { ...defaultColorCorrection(), saturation: 55, vibrance: 40, brightness: 8, contrast: 8 },
  "Street Night":      { ...defaultColorCorrection(), temperature: -35, saturation: 30, brightness: -18, contrast: 22, shadows: -10 },
  "Luxury Gold":       { ...defaultColorCorrection(), temperature: 60, saturation: 40, brightness: 10, contrast: 10, highlights: 15 },
  "Dark Drill":        { ...defaultColorCorrection(), brightness: -25, contrast: 35, saturation: -40, shadows: -20 },
  "Cinematic Contrast":{ ...defaultColorCorrection(), contrast: 40, saturation: -10, brightness: -8, highlights: -10, shadows: -10 },
};

/** True when any curve point leaves the identity diagonal. */
export function colorCurvesActive(curves: ColorCurves | null | undefined): boolean {
  if (!curves) return false;
  const channels = [
    curves.rgb.all, curves.rgb.r, curves.rgb.g, curves.rgb.b,
    curves.hsl.h, curves.hsl.s, curves.hsl.l,
  ];
  return channels.some((pts) => Array.isArray(pts) && pts.some((p) => Math.abs(p.y - p.x) > 0.005));
}

/** True when any pro-tool differs from its neutral default (i.e. export must run the filter pass). */
export function proToolsActive(pt: ProToolsSettings | null | undefined): boolean {
  if (!pt) return false;
  const cc = pt.colorCorrection;
  const ccActive =
    cc.brightness !== 0 || cc.contrast !== 0 || cc.saturation !== 0 ||
    cc.temperature !== 0 || cc.tint !== 0 || cc.highlights !== 0 ||
    cc.shadows !== 0 || cc.vibrance !== 0 || cc.exposure !== 0;
  return (
    ccActive ||
    (pt.curves != null && colorCurvesActive(pt.curves)) ||
    (Array.isArray(pt.speedSegments) && pt.speedSegments.length > 0) ||
    pt.chromaKey.enabled ||
    pt.speed !== 1 ||
    pt.reverse ||
    pt.rotation !== 0 ||
    pt.flipH ||
    pt.flipV ||
    pt.crop.enabled
  );
}

export function defaultClipEdit(): ClipEdit {
  return {
    trimStart: 0,
    trimEnd: 0,
    muted: false,
    volume: 100,
    transition: "Cut",
    transitionDuration: 1.0,
    effect: "None",
    replaceUrl: null,
    fadeIn: 0,
    fadeOut: 0,
    lipSyncUrl: null,
    lipSyncStatus: null,
    lipSyncProvider: null,
    lipSyncCreatedAt: null,
    lipSyncError: null,
    lipSyncJobId: null,
    lipSyncSubmittedAt: null,
    useLipSync: false,
    lipSyncAudioOffset: 0,
    lipSyncTimingMismatch: false,
    lipSyncOffsetSeconds: 0,
    manualStartSec: null,
    keyframes: [],
    proTools: defaultProTools(),
  };
}

function defaultLipSyncSettings(): LipSyncSettings {
  return {
    enabled: false,
    selectedSceneId: null,
    strength: "medium",
    preserveFaceIdentity: true,
    preserveArtistLook: true,
    audioSource: "vocals",
    uploadedVocalStemUrl: null,
  };
}

export function defaultEditorSettings(): EditorSettings {
  return {
    mode: "auto",
    timelineLayout: "auto",
    timelineLoop: { enabled: false, startSec: 0, endSec: 0 },
    masterPlayerSize: MASTER_PLAYER_DEFAULT_WIDTH,
    masterPlayerMinimized: false,
    masterPlayerHidden: false,
    masterPlayerTheater: false,
    timelineDockHidden: false,
    timelineLocked: false,
    timelineDockHeight: TIMELINE_DOCK_DEFAULT_HEIGHT,
    clips: {},
    chapters: [],
    captions: {
      enabled: true,
      mode: "none",
      stylePreset: "clean-white",
      animation: "none",
      position: "Lower Third",
      fontSize: "Medium",
      fontFamily: DEFAULT_CAPTION_FONT_ID,
      textColor: "#ffffff",
      outline: true,
      background: false,
      showArtistName: false,
      showSongTitle: false,
      artistNameText: "",
      songTitleText: "",
      lyricsText: "",
      hookText: "",
      bestBarText: "",
      lines: [],
      captionSplitStyle: "short",
      style: "Karaoke Highlight",
      titleText: "",
      lyricText: "",
      timingOffset: 0,
      showSafeArea: false,
      maxWidth: "80%",
      maxLines: "2",
    },
    effects: [],
    overlays: [],
    overlayIntensity: {},
    watermarkText: "Bow Down Visuals",
    waveformPosition: "bottom-safe",
    overlayQualityMode: "music-video",
    watermarkType: "logo",
    watermarkPosition: "bottom-right",
    watermarkSize: "small",
    watermarkMargin: 16,
    watermarkShowOnPreview: true,
    watermarkIncludeInExport: true,
    overlayProtectCaptions: true,
    overlayProtectFace: true,
    soloPreviewOverlay: null,
    overlayItems: [],
    lanes: null,
    audioDucking: defaultDuckingSettings(),
    transitions: [],
    audio: { startSec: 0, volume: 100, fadeIn: true, fadeOut: true },
    export: { format: "9:16", resolution: "1080p", quality: "draft", watermark: true, customWatermarkUrl: null, captionExportMode: "burn" as CaptionExportMode, exportRange: { mode: "full" as ExportRangeMode, customStartSec: 0, customEndSec: 30 }, fitMode: "fill" as FitMode },
    musicStudio: defaultMusicStudioSettings(),
    aiEdit: defaultAiEditSettings(),
    branding: {
      introCard: {
        enabled: false,
        artistName: "",
        songTitle: "",
        tagline: "",
        duration: 3,
        stylePreset: "luxury-dark",
      },
      outroCard: {
        enabled: false,
        textLine1: "",
        textLine2: "",
        ctaPreset: "follow-for-more",
        customCtaText: "",
        duration: 3,
        stylePreset: "luxury-dark",
      },
      watermark: {
        enabled: true,
        bdvWatermark: true,
        customLogoUrl: null,
        position: "bottom-right",
        opacity: "medium",
        size: "medium",
      },
      titleOverlay: {
        showArtistName: false,
        artistNameText: "",
        showSongTitle: false,
        songTitleText: "",
        showSectionLabels: false,
        stylePreset: "clean-white",
      },
    },
    lipSync: defaultLipSyncSettings(),
    preProduction: defaultPreProduction(),
    updatedAt: new Date().toISOString(),
  };
}

export function defaultStemEffects(): StemEffects {
  return {
    eq: "Off",
    autotune: "off",
    reverb: "none",
    delay: "none",
    compression: "off",
    saturation: "off",
    deEsser: false,
    noiseReduction: false,
  };
}

export function defaultMusicStudioSettings(): MusicStudioSettings {
  return {
    mode: "auto",
    stems: [],
    aiMix: {
      preset: "radio",
      vocalLoudness: "medium",
      beatLoudness: "medium",
      bassStrength: "medium",
      vocalClarity: "medium",
      reverbAmount: "light",
      autotuneStyle: "light",
      masterLoudness: "streaming",
      cleanRadioMode: false,
    },
    aiMixPlan: null,
    master: {
      volume: 100,
      limiter: true,
      compression: 40,
      eqTone: "balanced",
      stereoWidth: 50,
      bassBoost: 30,
      loudnessTarget: "streaming",
      fadeIn: false,
      fadeOut: true,
    },
    videoAudio: {
      source: "uploaded",
      startSec: 0,
      fadeIn: 2,
      fadeOut: 2,
      volume: 100,
      muted: false,
      loopAudio: false,
      matchVideoLength: true,
      syncMode: "keep-as-is",
    },
    songCrop: { enabled: false, startSec: 0, endSec: 0 },
    exportSelections: [],
    exports: [],
  };
}

type StemRole = "lead" | "backing" | "adlib" | "beat" | "bass" | "drums" | "hats" | "melody" | "other";

function classifyStem(stem: AudioStem): StemRole {
  const t = `${stem.type} ${stem.name}`.toLowerCase();
  if (/ad[- ]?lib/.test(t)) return "adlib";
  if (/back|harmon|bgv/.test(t)) return "backing";
  if (/lead|vocal|vox|verse|hook|rap/.test(t)) return "lead";
  if (/808|bass|sub/.test(t)) return "bass";
  if (/hi[- ]?hat|hat/.test(t)) return "hats";
  if (/drum|perc|kick|snare/.test(t)) return "drums";
  if (/beat|instrument|full song/.test(t)) return "beat";
  if (/melod|synth|key|piano|guitar|string|pad/.test(t)) return "melody";
  return "other";
}

const INTENSITY_VOL: Record<Intensity, number> = { low: 72, medium: 86, high: 100 };

/**
 * Derive preview volume + pan per stem from the AI mix options. Deterministic
 * (no network) so "Apply AI Mix Settings" is instant and repeatable. These are
 * preview values only — not final rendered mastering.
 */
function suggestMixSettings(
  stems: AudioStem[],
  aiMix: AiMixOptions,
): Record<string, { volume: number; pan: number }> {
  const vocal = INTENSITY_VOL[aiMix.vocalLoudness];
  const beat = INTENSITY_VOL[aiMix.beatLoudness];
  const bass = INTENSITY_VOL[aiMix.bassStrength];
  const clampVol = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  const out: Record<string, { volume: number; pan: number }> = {};

  let adlibIdx = 0;
  let backIdx = 0;
  for (const stem of stems) {
    const role = classifyStem(stem);
    let volume = 86;
    let pan = 0;
    switch (role) {
      case "lead":
        volume = vocal;
        break;
      case "backing":
        volume = vocal - 16;
        pan = backIdx % 2 === 0 ? -28 : 28;
        backIdx += 1;
        break;
      case "adlib":
        volume = vocal - 22;
        pan = adlibIdx % 2 === 0 ? 35 : -35;
        adlibIdx += 1;
        break;
      case "beat":
        volume = beat;
        break;
      case "bass":
        volume = bass;
        break;
      case "drums":
        volume = beat - 6;
        break;
      case "hats":
        volume = beat - 10;
        pan = 12;
        break;
      case "melody":
        volume = beat - 8;
        pan = -15;
        break;
      default:
        volume = 86;
    }
    out[stem.id] = { volume: clampVol(volume), pan };
  }
  return out;
}

/** Apply AI-suggested preview volume/pan onto stems (locked stems untouched). */
export function applyAiMixToStems(stems: AudioStem[], aiMix: AiMixOptions): AudioStem[] {
  const suggestion = suggestMixSettings(stems, aiMix);
  return stems.map((s) => {
    const next = suggestion[s.id];
    if (!next || s.locked) return s;
    return { ...s, volume: next.volume, pan: next.pan };
  });
}

/** Normalize a stored stem onto fresh defaults (backward-compat). */
export function normalizeStem(s: Partial<AudioStem>): AudioStem {
  return {
    id: s.id ?? `stem-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    name: s.name ?? "Stem",
    type: s.type ?? "Other Stem",
    url: s.url ?? "",
    storagePath: s.storagePath ?? "",
    fileType: s.fileType ?? "",
    fileSize: s.fileSize ?? 0,
    uploadedAt: s.uploadedAt ?? new Date().toISOString(),
    ...(s.durationSec != null ? { durationSec: s.durationSec } : {}),
    muted: s.muted ?? false,
    solo: s.solo ?? false,
    locked: s.locked ?? false,
    volume: s.volume ?? 100,
    pan: s.pan ?? 0,
    trimStart: s.trimStart ?? 0,
    trimEnd: s.trimEnd ?? 0,
    startTime: s.startTime ?? 0,
    effects: { ...defaultStemEffects(), ...(s.effects ?? {}) },
    fxChain: normalizeStemFxChain(s.fxChain),
  };
}

function normalizeVideoAudioSource(raw: unknown): VideoAudioSource {
  if (raw === "finalMix") return "full-mix"; // backward-compat: old name
  if (raw === "uploaded" || raw === "full-mix" || raw === "instrumental" || raw === "acapella" || raw === "none") {
    return raw;
  }
  return "uploaded";
}

/** Backward-compat: legacy fadeIn/fadeOut were booleans (true = 2s default fade). */
function normalizeFadeDuration(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && isFinite(raw) && raw >= 0) return raw;
  if (raw === true) return 2;
  if (raw === false) return 0;
  return fallback;
}

/** Song-track volume: a finite number clamped to 0–100; anything else falls back. */
function normalizeTrackVolume(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && isFinite(raw)) return Math.min(100, Math.max(0, raw));
  return fallback;
}

function normalizeMusicMode(raw: unknown): MusicStudioSettings["mode"] {
  if (raw === "auto" || raw === "manual" || raw === "lipsync") return raw;
  return "auto";
}

export function normalizeMusicStudio(
  stored: Partial<MusicStudioSettings> | null | undefined,
): MusicStudioSettings {
  const base = defaultMusicStudioSettings();
  if (!stored) return base;
  const storedVideoAudio = stored.videoAudio ?? {};
  return {
    ...base,
    ...stored,
    mode: normalizeMusicMode(stored.mode),
    stems: Array.isArray(stored.stems) ? stored.stems.map(normalizeStem) : [],
    aiMix: { ...base.aiMix, ...(stored.aiMix ?? {}) },
    aiMixPlan: stored.aiMixPlan ?? null,
    master: { ...base.master, ...(stored.master ?? {}) },
    videoAudio: {
      ...base.videoAudio,
      ...storedVideoAudio,
      source: normalizeVideoAudioSource((storedVideoAudio as Partial<VideoAudioSync>).source),
      fadeIn: normalizeFadeDuration((storedVideoAudio as { fadeIn?: unknown }).fadeIn, base.videoAudio.fadeIn),
      fadeOut: normalizeFadeDuration((storedVideoAudio as { fadeOut?: unknown }).fadeOut, base.videoAudio.fadeOut),
      volume: normalizeTrackVolume((storedVideoAudio as { volume?: unknown }).volume, base.videoAudio.volume),
      muted: (storedVideoAudio as { muted?: unknown }).muted === true,
    },
    songCrop: {
      ...base.songCrop,
      ...(stored.songCrop ?? {}),
    },
    exportSelections: Array.isArray(stored.exportSelections) ? stored.exportSelections : [],
    exports: Array.isArray(stored.exports) ? stored.exports : [],
  };
}

/** Merge a stored (possibly partial / legacy) settings object onto fresh defaults. */
export function normalizeEditorSettings(
  stored: Partial<EditorSettings> | null | undefined,
): EditorSettings {
  const base = defaultEditorSettings();
  if (!stored) return base;
  return {
    ...base,
    ...stored,
    timelineLayout: stored.timelineLayout === "manual" ? "manual" : "auto",
    timelineLoop: (() => {
      const l = stored.timelineLoop as { enabled?: boolean; startSec?: number; endSec?: number } | undefined;
      if (!l || typeof l.startSec !== "number" || typeof l.endSec !== "number" || l.endSec <= l.startSec) {
        return { enabled: false, startSec: 0, endSec: 0 };
      }
      return { enabled: l.enabled === true, startSec: Math.max(0, l.startSec), endSec: Math.max(0, l.endSec) };
    })(),
    masterPlayerSize: typeof stored.masterPlayerSize === "number" && isFinite(stored.masterPlayerSize)
      ? Math.min(MASTER_PLAYER_MAX_WIDTH, Math.max(MASTER_PLAYER_MIN_WIDTH, stored.masterPlayerSize))
      : MASTER_PLAYER_DEFAULT_WIDTH,
    masterPlayerMinimized: typeof stored.masterPlayerMinimized === "boolean" ? stored.masterPlayerMinimized : false,
    masterPlayerHidden: typeof stored.masterPlayerHidden === "boolean" ? stored.masterPlayerHidden : false,
    masterPlayerTheater: typeof stored.masterPlayerTheater === "boolean" ? stored.masterPlayerTheater : false,
    timelineDockHidden: typeof stored.timelineDockHidden === "boolean" ? stored.timelineDockHidden : false,
    timelineLocked: typeof stored.timelineLocked === "boolean" ? stored.timelineLocked : false,
    timelineDockHeight: typeof stored.timelineDockHeight === "number" && isFinite(stored.timelineDockHeight)
      ? Math.min(TIMELINE_DOCK_MAX_HEIGHT, Math.max(TIMELINE_DOCK_MIN_HEIGHT, stored.timelineDockHeight))
      : TIMELINE_DOCK_DEFAULT_HEIGHT,
    clips: stored.clips ?? {},
    chapters: sanitizeVideoChapters(stored.chapters),
    captions: { ...base.captions, ...(stored.captions ?? {}) },
    effects: stored.effects ?? [],
    overlays: stored.overlays ?? [],
    overlayIntensity: (stored.overlayIntensity && typeof stored.overlayIntensity === "object" && !Array.isArray(stored.overlayIntensity)) ? stored.overlayIntensity as Record<string, number> : {},
    watermarkText: typeof stored.watermarkText === "string" ? stored.watermarkText : "Bow Down Visuals",
    waveformPosition: typeof stored.waveformPosition === "string" ? stored.waveformPosition : "bottom-safe",
    overlayQualityMode: (stored.overlayQualityMode && ["off", "subtle", "visible", "music-video", "heavy"].includes(stored.overlayQualityMode)) ? stored.overlayQualityMode : "music-video",
    watermarkType: (stored.watermarkType && ["logo", "text", "none"].includes(stored.watermarkType)) ? stored.watermarkType : "logo",
    watermarkPosition: (stored.watermarkPosition && ["bottom-right", "bottom-left", "top-right", "top-left"].includes(stored.watermarkPosition)) ? stored.watermarkPosition : "bottom-right",
    watermarkSize: (stored.watermarkSize && ["small", "medium", "large"].includes(stored.watermarkSize)) ? stored.watermarkSize : "small",
    watermarkMargin: typeof stored.watermarkMargin === "number" ? stored.watermarkMargin : 16,
    watermarkShowOnPreview: typeof stored.watermarkShowOnPreview === "boolean" ? stored.watermarkShowOnPreview : true,
    watermarkIncludeInExport: typeof stored.watermarkIncludeInExport === "boolean" ? stored.watermarkIncludeInExport : true,
    overlayProtectCaptions: typeof stored.overlayProtectCaptions === "boolean" ? stored.overlayProtectCaptions : true,
    overlayProtectFace: typeof stored.overlayProtectFace === "boolean" ? stored.overlayProtectFace : true,
    soloPreviewOverlay: typeof stored.soloPreviewOverlay === "string" ? stored.soloPreviewOverlay : null,
    overlayItems: Array.isArray(stored.overlayItems) ? stored.overlayItems : [],
    lanes: sanitizeLanes((stored as Partial<EditorSettings>).lanes),
    audioDucking: { ...defaultDuckingSettings(), ...((stored as Partial<EditorSettings>).audioDucking ?? {}) },
    transitions: Array.isArray(stored.transitions) ? stored.transitions : [],
    audio: { ...base.audio, ...(stored.audio ?? {}) },
    export: { ...base.export, ...(stored.export ?? {}) },
    musicStudio: normalizeMusicStudio(stored.musicStudio),
    aiEdit: stored.aiEdit
      ? { ...defaultAiEditSettings(), ...stored.aiEdit }
      : defaultAiEditSettings(),
    lipSync: stored.lipSync
      ? { ...defaultLipSyncSettings(), ...stored.lipSync }
      : defaultLipSyncSettings(),
    preProduction: stored.preProduction
      ? {
          bible: { ...defaultProductionBible(), ...(stored.preProduction.bible ?? {}) },
          storyboard: Array.isArray(stored.preProduction.storyboard) ? stored.preProduction.storyboard : [],
          assets: Array.isArray(stored.preProduction.assets) ? stored.preProduction.assets : [],
        }
      : defaultPreProduction(),
    branding: stored.branding
      ? {
          introCard:    { ...base.branding.introCard,    ...(stored.branding.introCard    ?? {}) },
          outroCard:    { ...base.branding.outroCard,    ...(stored.branding.outroCard    ?? {}) },
          watermark:    { ...base.branding.watermark,    ...(stored.branding.watermark    ?? {}) },
          titleOverlay: { ...base.branding.titleOverlay, ...(stored.branding.titleOverlay ?? {}) },
        }
      : base.branding,
  };
}

/** Read a clip's edit data, falling back to defaults. */
export function getClipEdit(settings: EditorSettings, sceneId: string): ClipEdit {
  return { ...defaultClipEdit(), ...(settings.clips[sceneId] ?? {}) };
}

/** A scene has a usable clip when it has an http(s) demo clip URL. */
export function sceneHasClip(scene: SceneData): boolean {
  return !!scene.demoClipUrl && scene.demoClipUrl.startsWith("http");
}

/* ─────────────────────────────────────────────────────────────
   AI Transition Plan → timeline transitions.

   The master player renders transitions from per-clip ClipEdit.transition
   (see handleSceneChange in video-editor.tsx → TransitionCompositor).
   These helpers translate the AI Transition Plan (free-text transition
   names) into that vocabulary and write them onto the per-clip data so
   they actually render and persist.
   ───────────────────────────────────────────────────────────── */

/** Parse a "0:00 - 0:05" style timestamp into its duration in seconds. */
function parseSceneDuration(ts: string | null | undefined): number {
  if (!ts) return 5;
  const m = ts.match(/(\d+):(\d{2}(?:\.\d+)?)\s*[-–]\s*(\d+):(\d{2}(?:\.\d+)?)/);
  if (m) {
    const s = +m[1] * 60 + +m[2];
    const e = +m[3] * 60 + +m[4];
    return e > s ? e - s : 5;
  }
  return 5;
}

/**
 * Normalize a free-text transition name (from the AI plan) into the exact
 * vocabulary the master player's TransitionCompositor understands. Unknown
 * names fall back to "Crossfade" so the transition is still visible.
 */
export function normalizeTransitionName(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return "Cut";
  if (s.includes("cut") && !s.includes("flash")) return "Cut";
  if (s.includes("flash")) return "Flash";
  if (s.includes("black") || (s.includes("fade") && s.includes("out"))) return "Fade to Black";
  if (s.includes("whip") || s.includes("swipe") || s.includes("pan")) return "Whip Pan";
  if (s.includes("zoom") || s.includes("punch")) return "Zoom";
  if (s.includes("glitch")) return "Glitch";
  if (s.includes("light") || s.includes("leak")) return "Light Leak";
  if (s.includes("spin") || s.includes("rotate")) return "Spin";
  if (s.includes("blur")) return "Blur Dissolve";
  if (s.includes("slide")) return "Slide";
  if (s.includes("cross") || s.includes("dissolve") || s.includes("fade")) return "Crossfade";
  return "Crossfade";
}

/** Cumulative start time (seconds) for each scene, from parsed timestamps. */
function sceneStartTimes(scenes: SceneData[]): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const s of scenes) { out.push(acc); acc += parseSceneDuration(s.timestamp); }
  return out;
}

/**
 * Build structured transitions from the AI plan, mapped onto real scenes.
 * Scene 0 is always a "Cut" (nothing transitions INTO the first scene).
 */
function buildAppliedTransitions(
  plan: AiEditPlan,
  scenes: SceneData[],
): AppliedTransition[] {
  const starts = sceneStartTimes(scenes);
  const out: AppliedTransition[] = [];
  for (const entry of plan.transitionPlan ?? []) {
    const idx = entry.sceneIndex;
    const scene = scenes[idx];
    if (!scene) continue;
    const type = idx === 0 ? "Cut" : normalizeTransitionName(entry.transition);
    out.push({
      sceneId: scene.id,
      sceneIndex: idx,
      transitionType: type,
      startTime: starts[idx] ?? idx * 5,
      duration: type === "Cut" ? 0 : 1.0,
      fromSceneId: idx > 0 ? (scenes[idx - 1]?.id ?? null) : null,
      toSceneId: scene.id,
      direction: type === "Whip Pan" || type === "Slide" ? "left" : "none",
      intensity: 100,
      applied: true,
    });
  }
  return out;
}

/**
 * Apply the AI Transition Plan to the timeline: writes each transition into
 * the per-clip ClipEdit data (which the master player renders) and records the
 * structured transitions + flags on aiEdit. Returns a new EditorSettings.
 */
export function applyAiTransitionsToClips(
  settings: EditorSettings,
  scenes: SceneData[],
  plan: AiEditPlan,
): EditorSettings {
  const applied = buildAppliedTransitions(plan, scenes);
  const clips: Record<string, ClipEdit> = { ...settings.clips };
  for (const t of applied) {
    const current = getClipEdit(settings, t.sceneId);
    clips[t.sceneId] = {
      ...current,
      transition: t.transitionType,
      transitionDuration: t.duration > 0 ? t.duration : current.transitionDuration,
    };
  }
  return {
    ...settings,
    clips,
    aiEdit: {
      ...settings.aiEdit,
      transitionsApplied: true,
      appliedTransitions: applied,
    },
  };
}
