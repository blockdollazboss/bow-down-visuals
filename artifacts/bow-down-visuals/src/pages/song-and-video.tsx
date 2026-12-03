import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useState, useCallback, useEffect, useRef } from "react";
import { Link, useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Mic2, ArrowLeft, Loader2, ChevronRight, ChevronDown, ChevronUp,
  Music, Video, Film, Check, Copy, Save, FileText, FileDown, Download, RefreshCcw, X,
  Sparkles, BarChart2, Zap, BookOpen, Camera, ArrowRight, SlidersHorizontal,
} from "lucide-react";
import { MarketingBadge } from "@/components/MarketingBadge";
import { SectionBoundary } from "@/components/SectionBoundary";

import { callGenerateApi } from "@/lib/generate-api";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import ShareMenu from "@/components/ShareMenu";
import { PublishToShowcase } from "@/components/PublishToShowcase";
import { MusicVideoTimeline } from "@/components/MusicVideoTimeline";
import { ActiveArtistBanner } from "@/components/ActiveArtistBanner";
import { ArtistVaultSelector, type ArtistVault } from "@/components/ArtistVaultSelector";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import { AudioTranscribe } from "@/components/AudioTranscribe";
import type { SongStructure } from "@/lib/song-structure";
import { SongSectionAnalysis } from "@/components/SongSectionAnalysis";
import { parseScenes, extractBreakdownContent, type SceneData } from "@/lib/scene-parser";
import { downloadTxt, downloadPdf } from "@/lib/export-utils";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useToast } from "@/hooks/use-toast";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { probeMediaDurationSec, transcribeCostForDurationSec } from "@/lib/credit-costs";
import { vaultToPayload } from "@/lib/prompt-improve";
import { runAudioSceneFlow } from "@/lib/generate-scenes-from-audio-flow";
import { turboSongVideoInputData, withProjectAudio } from "@/lib/project-handoff";
import {
  defaultEditorSettings,
  defaultAiEditSettings,
  applyAiTransitionsToClips,
  AI_EDIT_STYLE_DEFS,
  type AiEditPlan,
} from "@/lib/editor-settings";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import { useHubProject } from "@/lib/hub-project";
import i18n from "@/lib/i18n";

/* ─────────────────────── CONSTANTS ─────────────────────── */

const GENRES: Array<{ value: string; labelKey: string }> = [
  { value: "Hip Hop", labelKey: "songAndVideo.genreHipHop" },
  { value: "Drill", labelKey: "songAndVideo.genreDrill" },
  { value: "Trap", labelKey: "songAndVideo.genreTrap" },
  { value: "R&B", labelKey: "songAndVideo.genreRB" },
  { value: "Pop", labelKey: "songAndVideo.genrePop" },
  { value: "Afrobeats", labelKey: "songAndVideo.genreAfrobeats" },
  { value: "Dancehall", labelKey: "songAndVideo.genreDancehall" },
  { value: "Gospel", labelKey: "songAndVideo.genreGospel" },
  { value: "Kids Music", labelKey: "songAndVideo.genreKidsMusic" },
  { value: "Rock", labelKey: "songAndVideo.genreRock" },
  { value: "Country", labelKey: "songAndVideo.genreCountry" },
  { value: "Other", labelKey: "songAndVideo.genreOther" },
];
const MOODS: Array<{ value: string; labelKey: string }> = [
  { value: "Luxury", labelKey: "songAndVideo.moodLuxury" },
  { value: "Dark", labelKey: "songAndVideo.moodDark" },
  { value: "Emotional", labelKey: "songAndVideo.moodEmotional" },
  { value: "Street", labelKey: "songAndVideo.moodStreet" },
  { value: "Romantic", labelKey: "songAndVideo.moodRomantic" },
  { value: "Energetic", labelKey: "songAndVideo.moodEnergetic" },
  { value: "Pain", labelKey: "songAndVideo.moodPain" },
  { value: "Victory", labelKey: "songAndVideo.moodVictory" },
  { value: "Party", labelKey: "songAndVideo.moodParty" },
  { value: "Inspirational", labelKey: "songAndVideo.moodInspirational" },
  { value: "Funny", labelKey: "songAndVideo.moodFunny" },
  { value: "Kid-Friendly", labelKey: "songAndVideo.moodKidFriendly" },
];
const VIDEO_STYLES: Array<{ value: string; labelKey: string }> = [
  { value: "Street Cinematic", labelKey: "songAndVideo.videoStyleStreetCinematic" },
  { value: "Luxury Rap Video", labelKey: "songAndVideo.videoStyleLuxuryRap" },
  { value: "Brooklyn Drill", labelKey: "songAndVideo.videoStyleBrooklynDrill" },
  { value: "Dark Emotional Story", labelKey: "songAndVideo.videoStyleDarkEmotional" },
  { value: "Performance Video", labelKey: "songAndVideo.videoStylePerformance" },
  { value: "Club Video", labelKey: "songAndVideo.videoStyleClub" },
  { value: "Cartoon Music Video", labelKey: "songAndVideo.videoStyleCartoon" },
  { value: "Anime Music Video", labelKey: "songAndVideo.videoStyleAnime" },
  { value: "Kids Nursery Rhyme", labelKey: "songAndVideo.videoStyleKids" },
  { value: "Romantic R&B Visual", labelKey: "songAndVideo.videoStyleRomanticRB" },
  { value: "Documentary Style", labelKey: "songAndVideo.videoStyleDocumentary" },
];
const PLATFORMS: Array<{ value: string; labelKey: string }> = [
  { value: "TikTok / Reels / Shorts - 9:16", labelKey: "songAndVideo.platformTiktokReels" },
  { value: "YouTube Music Video - 16:9", labelKey: "songAndVideo.platformYoutube" },
  { value: "Square Social Post - 1:1", labelKey: "songAndVideo.platformSquare" },
  { value: "All Formats", labelKey: "songAndVideo.platformAll" },
];

const SONG_SECTION_KEYS = [
  "song concept","best song title","alternate title","full lyrics","hook",
  "verse 1","verse 2","bridge","outro","ai music prompt","beat direction","vocal direction",
];

const STEPS = [
  { id: 1, labelKey: "songAndVideo.step1Label",      icon: Music },
  { id: 2, labelKey: "songAndVideo.step2Label",      icon: Mic2  },
  { id: 3, labelKey: "songAndVideo.step3Label",      icon: Camera },
  { id: 4, labelKey: "songAndVideo.step4Label",      icon: Sparkles },
  { id: 5, labelKey: "songAndVideo.step5Label",      icon: BookOpen },
];

/* ─────────────────────── TYPES ─────────────────────── */

interface FormValues {
  artistName: string;
  songTitle: string;
  genre: string;
  mood: string;
  songTopic: string;
  cleanOrExplicit: string;
  voiceStyle: string;
  beatStyle: string;
  songLength: string;
  existingLyrics: string;
  artistDescription: string;
  visualStyleRules: string;
  brandColors: string;
  doNotChangeRules: string;
  videoStyle: string;
  platform: string;
  videoLength: string;
  locationIdeas: string;
  specialInstructions: string;
}

interface ParsedSection {
  title: string;
  content: string;
  isSceneBreakdown: boolean;
}

/* ─────────────────────── HELPERS ─────────────────────── */

function parseSections(raw: string): ParsedSection[] {
  const lines = raw.split("\n");
  const sections: ParsedSection[] = [];
  let current: ParsedSection | null = null;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (current) sections.push(current);
      const title = line.replace(/^## /, "").trim();
      current = { title, content: "", isSceneBreakdown: /scene.by.scene|scene breakdown/i.test(title) };
    } else if (current) {
      current.content += line + "\n";
    }
  }
  if (current) sections.push(current);
  return sections.map((s) => ({ ...s, content: s.content.trim() })).filter((s) => s.content.length > 0);
}

function isSongSection(title: string) {
  const t = title.toLowerCase();
  return SONG_SECTION_KEYS.some((k) => t.includes(k));
}

/* ─────────────────────── SMALL COMPONENTS ─────────────────────── */

function FieldWrapper({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label className="text-sm font-semibold text-white/65 uppercase tracking-wider flex items-baseline gap-2">
        {label}
        {hint && <span className="text-[10px] normal-case tracking-normal font-normal text-white/50">{hint}</span>}
      </Label>
      {children}
    </div>
  );
}

const inputCls = "h-11 bg-white/[0.04] border-white/[0.08] text-white placeholder:text-white/50 focus:border-primary/50 focus:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-primary/25 focus-visible:ring-offset-0 transition-colors rounded-xl";
const textCls  = "bg-white/[0.04] border-white/[0.08] text-white placeholder:text-white/50 focus:border-primary/50 focus:bg-white/[0.06] transition-colors rounded-xl resize-none";
const selCls   = "h-11 w-full rounded-xl bg-white/[0.04] border border-white/[0.08] text-white px-3 text-sm focus:outline-none focus:border-primary/50 transition-colors appearance-none cursor-pointer";

function Sel({ name, placeholder, options, value, onChange }: {
  name: string; placeholder: string; options: Array<{ value: string; labelKey: string }>; value: string; onChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  /* Light theme: native dropdown chrome follows colorScheme; option rows
     need an explicit light background or they'd render dark-on-dark. */
  const isLight = useIsLightTheme();
  return (
    <div className="relative">
      <select aria-label={placeholder} name={name} value={value} onChange={(e) => onChange(e.target.value)}
        className={selCls} style={{ colorScheme: isLight ? "light" : "dark" }}>
        <option value="" disabled style={{ background: isLight ? "#FAF6ED" : "#111" }}>{placeholder}</option>
        {options.map((o) => <option key={o.value} value={o.value} style={{ background: isLight ? "#FAF6ED" : "#111" }}>{t(o.labelKey)}</option>)}
      </select>
      <ChevronRight className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-white/50 rotate-90 pointer-events-none" />
    </div>
  );
}

function CopyBtn({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button onClick={() => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
      className="flex items-center gap-1 text-xs text-white/50 hover:text-primary transition-colors px-2 py-1 rounded-md hover:bg-primary/10">
      {copied ? <><Check className="h-3 w-3 text-green-400" /> {t("songAndVideo.copiedLabel")}</> : <><Copy className="h-3 w-3" /> {t("songAndVideo.copyButton")}</>}
    </button>
  );
}

function ResultCard({ section, defaultOpen }: { section: ParsedSection; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const isLight = useIsLightTheme();
  return (
    <div className={`rounded-xl border overflow-hidden ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
      <div className={`flex items-center justify-between px-5 py-3 border-b ${isLight ? "border-[#C9A84C]/25 bg-[#C9A84C]/10" : "bg-white/[0.03] border-white/[0.05]"}`}>
        <button aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex items-center gap-3 flex-1 text-left min-w-0">
          {open ? <ChevronUp className="h-4 w-4 text-white/50 shrink-0" /> : <ChevronDown className="h-4 w-4 text-white/50 shrink-0" />}
          <h4 className="text-sm font-bold text-white uppercase tracking-wide truncate">{section.title}</h4>
        </button>
        <CopyBtn text={section.content} />
      </div>
      {open && (
        <div className="px-5 py-4">
          <pre className="whitespace-pre-wrap font-sans text-sm text-white/70 leading-relaxed">{section.content}</pre>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────── STEPPER ─────────────────────── */

function Stepper({ step }: { step: number }) {
  const { t } = useTranslation();
  return (
    <div className="mb-10">
      {/* Progress bar */}
      <div className="h-0.5 bg-white/[0.06] rounded-full mb-6 overflow-hidden">
        <div
          className="h-full bg-primary rounded-full transition-all duration-500"
          style={{ width: `${((step - 1) / (STEPS.length - 1)) * 100}%` }}
        />
      </div>
      {/* Steps */}
      <div className="flex items-start justify-between gap-1">
        {STEPS.map((s) => {
          const done = step > s.id;
          const active = step === s.id;
          const Icon = s.icon;
          return (
            <div key={s.id} className="flex flex-col items-center gap-1.5 flex-1 min-w-0">
              <div className={`h-8 w-8 rounded-full flex items-center justify-center border-2 transition-all shrink-0 ${
                done   ? "border-primary bg-primary text-white" :
                active ? "border-primary bg-primary/20 text-primary" :
                         "border-white/[0.10] bg-transparent text-white/50"
              }`}>
                {done ? <Check className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
              </div>
              <span className={`text-[10px] font-bold uppercase tracking-wide text-center leading-tight hidden sm:block transition-colors ${
                active ? "text-primary" : done ? "text-white/50" : "text-white/50"
              }`}>{t(s.labelKey)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ─────────────────────── STEP SHELL ─────────────────────── */

function StepShell({ title, subtitle, icon: Icon, children }: {
  title: string; subtitle: string; icon: React.ElementType; children: React.ReactNode;
}) {
  const isLight = useIsLightTheme();
  return (
    <div className={`rounded-2xl border overflow-hidden ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
      <div className={`flex items-center gap-3 px-6 py-4 border-b ${isLight ? "border-[#C9A84C]/25 bg-[#C9A84C]/10" : "border-white/[0.05] bg-white/[0.03]"}`}>
        <div className="h-8 w-8 rounded-lg bg-primary/20 flex items-center justify-center shrink-0">
          <Icon className="h-4 w-4 text-primary" />
        </div>
        <div>
          <p className="text-sm font-black text-white">{title}</p>
          <p className="text-xs text-white/50">{subtitle}</p>
        </div>
      </div>
      <div className="p-6 md:p-8 space-y-6">{children}</div>
    </div>
  );
}

/* ─────────────────────── NAV BUTTONS ─────────────────────── */

function NavRow({ onBack, onNext, nextLabel, nextIcon, loading = false, backHidden = false }: {
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  nextIcon?: React.ReactNode;
  loading?: boolean;
  backHidden?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={`flex items-center ${backHidden ? "justify-end" : "justify-between"} pt-2`}>
      {!backHidden && (
        <button type="button" onClick={onBack}
          className="flex items-center gap-2 text-sm text-white/50 hover:text-white transition-colors">
          <ArrowLeft className="h-4 w-4" /> {t("songAndVideo.backButton")}
        </button>
      )}
      <Button type="button" onClick={onNext} disabled={loading}
        className="gold-glow font-bold gap-2 px-8 rounded-xl"
        style={{ height: "44px" }}>
        {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("songAndVideo.generatingLabel")}</> :
          <>{nextIcon ?? <ArrowRight className="h-4 w-4" />} {nextLabel ?? t("songAndVideo.nextStepDefault")}</>}
      </Button>
    </div>
  );
}

/* ─── Simple-mode intake (merged from /create) ────────────────────────────
   One-field-one-button intake: one field (idea/lyrics), an optional audio
   upload, one button. AI fills in every other decision (genre, mood, video
   style, format, caption style, Auto AI Edit) using sensible defaults,
   generates scenes, and lands the user straight in the streamlined editor
   — the same /api/generate-song-video + AI-edit endpoints the Guided
   wizard uses. */

const SIMPLE_DEFAULTS = {
  genre: "Hip Hop",
  mood: "Energetic",
  videoStyle: "Street Cinematic",
  platform: "TikTok / Reels / Shorts - 9:16",
  cleanOrExplicit: i18n.t("songAndVideo.cleanOption"),
  voiceStyle: i18n.t("songAndVideo.confidentMelodic"),
  beatStyle: i18n.t("songAndVideo.modernTrapInfluenced"),
  songLength: i18n.t("songAndVideo.standard3Min"),
  aiEditStyle: "viral-tiktok" as const,
};

function SimpleModeIntake({ onSwitchGuided }: { onSwitchGuided: () => void }) {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { addAsset } = useHubProject();
  const [, setLocation] = useLocation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { activeArtist } = useActiveArtist();
  const { toast } = useToast();

  const [idea, setIdea] = useState("");
  /** Lyrics obtained from auto-transcribing the uploaded audio. */
  const [transcript, setTranscript] = useState("");
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);

  /* The single "song idea or lyrics" box does double duty: when audio
   * transcription fails (or never ran), whatever the user typed there can
   * also serve as the lyrics, so the manual-paste fallback promised by the
   * error copy actually unblocks submission. Prefer the real transcript
   * when we have one. */
  const effectiveLyrics = transcript.trim().length >= 10 ? transcript : idea;

  const hasEnough = idea.trim().length > 0 || transcript.trim().length > 0 || !!audioUrl;
  /* When audio is uploaded, the audio-driven scene flow is mandatory (per
   * spec — never silently fall back to text-driven generation), so submit
   * must wait until lyrics (from transcription or manual paste) are ready. */
  const audioNeedsTranscript = !!audioUrl && effectiveLyrics.trim().length < 10;
  const canSubmit = hasEnough && !transcribing && !audioNeedsTranscript;

  /** Auto-transcribe immediately on upload so audio-driven projects never
   *  require a manual "Transcribe" click before the primary action works. */
  async function handleAudioFile(file: File | null) {
    setAudioFile(file);
    setTranscribeError(null);
    if (!file) return;
    setTranscribing(true);
    try {
      const token = await getAccessToken();
      const fd = new FormData();
      fd.append("audio", file);
      /* Length-priced transcription: quote the tier for this file's
         real duration (probed from the bytes), matching the server. */
      const durationSec = await probeMediaDurationSec(file);
      const res = await confirmedFetch("/api/transcribe", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
        overrideCost: transcribeCostForDurationSec(durationSec),
        overrideFeature: i18n.t("songAndVideo.transcribeAudio"),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      if (!res.ok) throw new Error(i18n.t("songAndVideo.transcriptionFailed"));
      const data = (await res.json()) as { transcript: string };
      setTranscript(data.transcript);
    } catch {
      setTranscribeError(i18n.t("songAndVideo.weCouldnTAutoTranscribe"));
    } finally {
      setTranscribing(false);
    }
  }

  async function handleCreate() {
    if (!user) { toast({ title: t("create-simple.signInRequired"), variant: "destructive" }); return; }
    if (!hasEnough) { setError(t("create-simple.describe_your_song_idea_paste_ly")); return; }
    if (audioNeedsTranscript) { setError(t("create-simple.please_wait_for_transcription_to")); return; }
    setError(null);
    setOutOfCredits(false);
    setBusy(true);

    try {
      const token = await getAccessToken();
      let scenes: SceneData[] = [];
      let rawResult = "";
      let songStructure: unknown = null;
      let creditsUsed: string | number | null = null;
      let genHistoryId: string | null = null;

      const artistName = activeArtist?.artist_name ?? "";

      if (audioUrl) {
        /* Audio present — always derive scenes straight from the song via
         * the audio-driven flow, skipping the text-plan step entirely.
         * canSubmit already guarantees a transcript is ready by this point. */
        setStatusMsg(i18n.t("songAndVideo.analyzingYourSongAndBuilding"));
        const flow = await runAudioSceneFlow({
          lyrics: effectiveLyrics,
          audioUrl,
          audioFile,
          songStructure: null,
          getAccessToken,
          fetchImpl: confirmedFetch,
        });
        if (!flow) { setBusy(false); return; } // user cancelled the credit confirmation
        scenes = flow.scenes;
        songStructure = flow.songStructure;
        rawResult = effectiveLyrics;
      } else {
        /* No audio uploaded — use the full song+video text-driven
         * generation with AI-picked defaults for every field. */
        setStatusMsg(i18n.t("songAndVideo.writingYourSongAndVideo"));
        const combinedTopic = idea.trim() || i18n.t("songAndVideo.newSong");
        const genResult = await callGenerateApi(
          "/api/generate-song-video",
          {
            artistName,
            songTitle: "",
            genre: SIMPLE_DEFAULTS.genre,
            mood: SIMPLE_DEFAULTS.mood,
            explicit: SIMPLE_DEFAULTS.cleanOrExplicit,
            songTopic: combinedTopic,
            voiceStyle: SIMPLE_DEFAULTS.voiceStyle,
            beatStyle: SIMPLE_DEFAULTS.beatStyle,
            songLength: SIMPLE_DEFAULTS.songLength,
            videoStyle: SIMPLE_DEFAULTS.videoStyle,
            platform: SIMPLE_DEFAULTS.platform,
            artistDescription: "",
            existingLyrics: effectiveLyrics.trim() || undefined,
          },
          token,
          confirmedFetch,
        );
        if (!genResult) { setBusy(false); return; } // user cancelled the credit confirmation
        const { rawResult: res, creditsRemaining, genHistoryId: gid } = genResult;
        rawResult = res;
        genHistoryId = gid ?? null;
        scenes = parseScenes(extractBreakdownContent(res));
        if (creditsRemaining !== undefined) refreshProfile();
      }

      if (scenes.length === 0) {
        throw new Error(i18n.t("songAndVideo.couldNotGenerateScenesFrom"));
      }

      /* Auto-apply the Auto AI Edit plan so Simple mode lands the user on an
       * already-edited timeline, not a blank one. */
      setStatusMsg(i18n.t("songAndVideo.applyingAutomaticAIEdit"));
      let editorSettings: ReturnType<typeof defaultEditorSettings> = {
        ...defaultEditorSettings(),
        aiEdit: { ...defaultAiEditSettings(), enabled: true, style: SIMPLE_DEFAULTS.aiEditStyle, autoApplyTransitions: true },
      };
      try {
        const sceneDescriptions = scenes.map((s, i) =>
          [s.section, s.lyricLine, s.action, s.mood].filter(Boolean).join(" · ") || `Scene ${i + 1}`,
        );
        const planRes = await confirmedFetch("/api/generate/ai-edit-plan", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
          body: JSON.stringify({
            style: SIMPLE_DEFAULTS.aiEditStyle,
            styleName: AI_EDIT_STYLE_DEFS.find((d) => d.id === SIMPLE_DEFAULTS.aiEditStyle)?.name ?? SIMPLE_DEFAULTS.aiEditStyle,
            sceneCount: scenes.length,
            sceneDescriptions,
            audioFound: !!audioUrl,
            captionsFound: false,
            captionCount: 0,
            captionStyle: editorSettings.captions.stylePreset,
            currentEffects: editorSettings.effects,
            artistName,
            songTitle: "",
            lyricsText: effectiveLyrics || "",
          }),
          signal: AbortSignal.timeout(60_000),
        });
        if (planRes && planRes.ok) {
          const data = (await planRes.json()) as { plan: AiEditPlan };
          editorSettings = {
            ...editorSettings,
            aiEdit: { ...editorSettings.aiEdit, plan: data.plan, applied: false },
          };
          editorSettings = applyAiTransitionsToClips(editorSettings, scenes, data.plan);
        }
      } catch {
        /* Non-fatal — user still gets a working project, just without a
         * pre-applied transition plan; Auto AI Edit stays enabled so they
         * can generate/apply it manually in Guided mode. */
      }

      /* Save the project. */
      setStatusMsg(i18n.t("songAndVideo.savingYourProject"));
      const saveRes = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({
          projectType: i18n.t("songAndVideo.pageTitle"),
          title: [artistName, i18n.t("songAndVideo.turboModeVideo")].filter(Boolean).join(" — "),
          artistName: artistName || null,
          songTitle: null,
          genre: SIMPLE_DEFAULTS.genre,
          mood: SIMPLE_DEFAULTS.mood,
          inputData: turboSongVideoInputData({ idea, lyrics: effectiveLyrics, audioUrl }),
          outputData: {
            result: rawResult,
            ...(songStructure ? { songStructure } : {}),
            scenes,
            editorSettings,
          },
          creditsUsed: creditsUsed ?? 2,
          genHistoryId,
        }),
      });
      const saveBody = await saveRes.json() as { id?: string; error?: string; refunded?: boolean };
      if (!saveRes.ok) {
        if (saveBody.error === "out_of_credits") { setOutOfCredits(true); refreshProfile(); return; }
        throw new Error(apiErrorMessage(saveBody, i18n.t("songAndVideo.couldNotSaveYourProject")));
      }

      toast({ title: t("create-simple.videoReady"), description: t("create-simple.videoReadyDesc") });
      /* The song flows into the hub project — downstream tools pick it up. */
      if (audioUrl) {
        try {
          addAsset({ kind: "song", url: audioUrl, label: idea.trim().slice(0, 60) || i18n.t("songAndVideo.summarySong"), detail: i18n.t("songAndVideo.turboModeCreation") });
        } catch { /* hub unavailable — non-fatal */ }
      }
      setLocation(`/video-editor?project=${saveBody.id}`);
    } catch (err) {
      const msg = plainErrorText(err, i18n.t("songAndVideo.somethingWentWrongPleaseTry"));
      if (msg === "out_of_credits") { setOutOfCredits(true); refreshProfile(); }
      else setError(msg);
    } finally {
      setBusy(false);
      setStatusMsg(null);
    }
  }

  if (outOfCredits) {
    return (
      <div className="mx-auto max-w-xl">
        <OutOfCredits />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <span className="inline-flex items-center gap-1.5 bg-primary text-black text-[10px] font-black tracking-widest uppercase px-2.5 py-1 rounded-full mb-4">
        <Sparkles className="h-3 w-3" />{t("create-simple.simple_mode")}</span>
      <h2 className="text-2xl md:text-3xl font-black tracking-tight leading-tight mb-2">{t("create-simple.what_s_your_song_about")}</h2>
      <p className="text-white/50 text-sm mb-8">{t("create-simple.upload_a_song_paste_your_lyrics")}</p>

      <div className={`space-y-6 rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
        <div className="space-y-2">
          <label className="text-sm font-semibold text-white/65 uppercase tracking-wider">{t("create-simple.upload_your_song")}<span className="text-white/50 font-normal normal-case tracking-normal">{t("create-simple.optional")}</span>
          </label>
          <AudioTranscribe
            onTranscript={setTranscript}
            onFileUrl={setAudioUrl}
            onFile={handleAudioFile}
          />
          {transcribing && (
            <p className="flex items-center gap-1.5 text-xs text-white/50">
              <Loader2 className="h-3 w-3 animate-spin" />{t("create-simple.transcribing_your_lyrics_this_on")}</p>
          )}
          {transcribeError && (
            <p className="text-xs text-amber-400">{transcribeError}</p>
          )}
        </div>

        <div className="space-y-2">
          <label className="text-sm font-semibold text-white/65 uppercase tracking-wider">{t("create-simple.song_idea_or_lyrics")}</label>
          <Textarea aria-label={t("create-simple.song_idea_or_lyrics")}
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            placeholder={t("create-simple.e_g_a_song_about_grinding_for_ye")}
            rows={5}
            className="bg-white/[0.04] border-white/[0.08] text-white placeholder:text-white/50 focus:border-primary/50 rounded-xl resize-none"
          />
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-400 font-medium">{error}</p>
        )}

        <Button
          size="lg"
          className="w-full gold-glow font-black gap-2"
          disabled={busy || !canSubmit}
          onClick={handleCreate}
        >
          {busy ? (
            <><Loader2 className="h-4 w-4 animate-spin" /> {statusMsg ?? t("songAndVideo.creating")}</>
          ) : transcribing ? (
            <><Loader2 className="h-4 w-4 animate-spin" />{t("create-simple.waiting_for_transcription")}</>
          ) : (
            <><Music className="h-4 w-4" />{t("create-simple.create_my_video")}</>
          )}
        </Button>

        <button
          type="button"
          onClick={onSwitchGuided}
          className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-bold text-white/50 hover:text-white/65 transition-colors"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />{t("create-simple.prefer_full_manual_control_switc")}</button>
      </div>
    </div>
  );
}

/* ─────────────────────── PAGE ─────────────────────── */

export function SongAndVideoModule() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { getAccessToken, refreshProfile, user } = useAuth();
  const { activeArtist } = useActiveArtist();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const { addAsset } = useHubProject();
  /* Report the song into the hub project so downstream tools (video, distribute,
     stems) can pick it up instead of asking for the audio again. */
  const reportSongAsset = (url: string | null) => {
    setAudioUrl(url);
    if (url) {
      try {
        const title = watch("songTitle") || watch("existingLyrics")?.slice(0, 60) || i18n.t("songAndVideo.summarySong");
        addAsset({ kind: "song", url, label: String(title), detail: i18n.t("songAndVideo.songVideoStudio") });
      } catch { /* hub unavailable — non-fatal */ }
    }
  };
  const [, setLocation] = useLocation();

  const [step, setStep] = useState(1);
  /* Simple (default) vs Guided intake — the /create one-field intake lives
     here as the default tab so nothing dead-ends. */
  const [modeTab, setModeTab] = useState<"simple" | "guided">("simple");
  const [rawResult, setRawResult] = useState<string | null>(null);
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [loadedVault, setLoadedVault]   = useState<ArtistVault | null>(activeArtist);
  const [songStructure, setSongStructure] = useState<SongStructure | null>(null);
  const [analyzing, setAnalyzing]         = useState(false);
  const [analyzeError, setAnalyzeError]   = useState<string | null>(null);
  const [scenes, setScenes]       = useState<SceneData[]>([]);
  const [audioUrl, setAudioUrl]   = useState<string | null>(null);
  const [saving, setSaving]       = useState(false);
  const [saved, setSaved]         = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [genHistoryId, setGenHistoryId]     = useState<string | null>(null);
  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [creditRefunded, setCreditRefunded]  = useState(false);

  type DraftState = "idle" | "found" | "recovering" | "recovered" | "failed";
  const [draftState, setDraftState] = useState<DraftState>("idle");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftInfo, setDraftInfo] = useState<{ title?: string; updated?: string } | null>(null);
  const serverSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressDraftSaveUntil = useRef<number>(0);

  const { register, watch, setValue, formState: { errors }, trigger } = useForm<FormValues>({
    defaultValues: {
      artistName: "", songTitle: "", genre: "", mood: "",
      songTopic: "", cleanOrExplicit: "", voiceStyle: "", beatStyle: "",
      songLength: "", existingLyrics: "",
      artistDescription: "", visualStyleRules: "", brandColors: "", doNotChangeRules: "",
      videoStyle: "", platform: "", videoLength: "", locationIdeas: "", specialInstructions: "",
    },
  });

  const watched = watch();

  /* ── Vault load ── */
  function handleVaultLoad(vault: ArtistVault) {
    if (!watched.artistName) setValue("artistName", vault.artist_name);
    if (!watched.artistDescription && vault.personality) {
      const parts = [
        vault.personality,
        vault.hair ? `${t("songAndVideo.vaultHairLabel")}: ${vault.hair}` : null,
        vault.tattoos ? `${t("songAndVideo.vaultTattoosLabel")}: ${vault.tattoos}` : null,
        vault.jewelry ? `${t("songAndVideo.vaultJewelryLabel")}: ${vault.jewelry}` : null,
        vault.clothing_style ? `${t("songAndVideo.vaultClothingLabel")}: ${vault.clothing_style}` : null,
      ].filter(Boolean);
      setValue("artistDescription", parts.join(". "));
    }
    if (!watched.visualStyleRules && vault.visual_style) setValue("visualStyleRules", vault.visual_style);
    if (!watched.brandColors && vault.brand_colors)       setValue("brandColors", vault.brand_colors);
    if (!watched.doNotChangeRules && vault.do_not_change_rules) setValue("doNotChangeRules", vault.do_not_change_rules);
    if (!watched.videoStyle && vault.visual_style) setValue("videoStyle", "");
    setLoadedVault(vault);
  }

  /* ── Section analyze ── */
  async function handleAnalyze() {
    const lyrics = watched.existingLyrics;
    if (!lyrics || lyrics.length < 10) return;
    setAnalyzing(true); setAnalyzeError(null);
    try {
      const token = await getAccessToken();
      const res = await confirmedFetch("/api/analyze-sections", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({ lyrics }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      if (!res.ok) throw new Error();
      const data = (await res.json()) as SongStructure;
      setSongStructure(data);
    } catch {
      setAnalyzeError(t("songAndVideo.analyzeErrorText"));
    } finally {
      setAnalyzing(false);
    }
  }

  /* ── Continue with active artist (skip Artist/Brand form) ── */
  function handleContinueWithActiveArtist() {
    const vault = activeArtist ?? loadedVault;
    if (!vault) return;
    setValue("artistName", vault.artist_name);
    const desc = [
      vault.personality,
      vault.hair           ? `${t("songAndVideo.vaultHairLabel")}: ${vault.hair}`               : null,
      vault.tattoos        ? `${t("songAndVideo.vaultTattoosLabel")}: ${vault.tattoos}`         : null,
      vault.jewelry        ? `${t("songAndVideo.vaultJewelryLabel")}: ${vault.jewelry}`         : null,
      vault.clothing_style ? `${t("songAndVideo.vaultClothingLabel")}: ${vault.clothing_style}` : null,
    ].filter(Boolean).join(". ");
    setValue("artistDescription", desc || vault.artist_name);
    if (vault.brand_colors)        setValue("brandColors", vault.brand_colors);
    if (vault.visual_style)        setValue("visualStyleRules", vault.visual_style);
    if (vault.do_not_change_rules) setValue("doNotChangeRules", vault.do_not_change_rules);
    setLoadedVault(vault);
    setStep(3);
    setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 40);
  }

  /* ── Step advance with validation ── */
  async function goNext() {
    if (step === 1) {
      const ok = await trigger(["artistName", "songTopic"]);
      if (!ok) return;
    }
    if (step === 2 && !loadedVault) {
      const ok = await trigger(["artistDescription"]);
      if (!ok) return;
    }
    setStep((s) => s + 1);
  }

  /* ── Generate ── */
  async function handleGenerate() {
    setLoading(true); setRawResult(null); setError(null);
    setOutOfCredits(false); setSaved(false); setSavedProjectId(null);

    const combinedInstructions = [
      watched.locationIdeas       ? `Location Ideas: ${watched.locationIdeas}`       : null,
      watched.videoLength         ? `Video Length: ${watched.videoLength}`           : null,
      watched.specialInstructions || null,
    ].filter(Boolean).join("\n\n");

    const vaultForApi = {
      artistType:          loadedVault?.artist_type            ?? null,
      artistDescription:   watched.artistDescription           || loadedVault?.personality,
      visualStyle:         watched.visualStyleRules            || loadedVault?.visual_style,
      brandColors:         watched.brandColors                 || loadedVault?.brand_colors,
      doNotChangeRules:    watched.doNotChangeRules            || loadedVault?.do_not_change_rules,
      hair:                loadedVault?.hair                   ?? null,
      tattoos:             loadedVault?.tattoos                ?? null,
      jewelry:             loadedVault?.jewelry                ?? null,
      clothingStyle:       loadedVault?.clothing_style         ?? null,
      consistencyPrompt:   loadedVault?.consistency_prompt     ?? null,
      referenceImageUrl:   loadedVault?.reference_image_url    ?? null,
    };

    try {
      const token = await getAccessToken();
      const result = await callGenerateApi(
        "/api/generate-song-video",
        {
          artistName:        watched.artistName,
          songTitle:         watched.songTitle,
          genre:             watched.genre,
          mood:              watched.mood,
          explicit:          watched.cleanOrExplicit,
          songTopic:         watched.songTopic,
          voiceStyle:        watched.voiceStyle,
          beatStyle:         watched.beatStyle,
          songLength:        watched.songLength,
          videoStyle:        watched.videoStyle,
          platform:          watched.platform,
          artistDescription: watched.artistDescription,
          instructions:      combinedInstructions || undefined,
          existingLyrics:    watched.existingLyrics || undefined,
          artistVault:       (loadedVault || watched.artistDescription) ? vaultForApi : undefined,
          songStructure:     songStructure ?? undefined,
        },
        token,
        confirmedFetch,
      );
      if (!result) return; // user cancelled the credit confirmation
      const { rawResult: res, creditsRemaining, genHistoryId: gid } = result;
      setRawResult(res);
      const parsedScenes = parseScenes(extractBreakdownContent(res));
      setScenes(parsedScenes);
      setGenHistoryId(gid ?? null);
      if (creditsRemaining !== undefined) refreshProfile();
      void performSave({ result: res, sceneData: parsedScenes, ghid: gid ?? null });
      setStep(5);
      setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 100);
    } catch (err) {
      const msg = plainErrorText(err, t("songAndVideo.errorGenerationFailed"));
      if (msg === "out_of_credits") { setOutOfCredits(true); refreshProfile(); }
      else setError(msg);
    } finally {
      setLoading(false);
    }
  }

  /* ── Draft persistence ── */
  const DRAFT_KEY = "bdv_draft_songvideo";
  const WORKFLOW   = "song-and-video";

  /* Check for existing draft on mount */
  useEffect(() => {
    let cancelled = false;
    async function check() {
      // 1. localStorage (fast, same-browser)
      try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { timestamp?: number; formValues?: Record<string, string>; rawResult?: string };
          const age = Date.now() - (parsed.timestamp ?? 0);
          const hasContent = !!(parsed.rawResult || Object.values(parsed.formValues ?? {}).some(Boolean));
          if (age < 7 * 24 * 60 * 60 * 1000 && hasContent && !rawResult) {
            const fv = parsed.formValues ?? {};
            const titleParts = [fv["artistName"], fv["songTitle"]].filter(Boolean).join(" — ");
            if (!cancelled) {
              setDraftInfo({ title: titleParts || t("songAndVideo.draftTitleFallback"), updated: new Date(parsed.timestamp ?? 0).toLocaleString() });
              setDraftState("found");
            }
            return;
          }
        }
      } catch { /* ignore */ }

      // 2. Server (cross-session, cross-device)
      if (!user) return;
      try {
        const token = await getAccessToken();
        const res = await fetch(`/api/drafts?workflow=${WORKFLOW}`, {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (!res.ok || cancelled) return;
        const data = await res.json() as { drafts: Array<{ id: string; title: string | null; updated_at: string }> };
        if (data.drafts.length > 0 && !rawResult) {
          const d = data.drafts[0];
          if (!cancelled) {
            setDraftId(d.id);
            setDraftInfo({ title: d.title ?? t("songAndVideo.draftTitleFallback"), updated: new Date(d.updated_at).toLocaleString() });
            setDraftState("found");
          }
        }
      } catch { /* ignore */ }
    }
    check();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  /* Auto-save to localStorage (always, even before generation) */
  useEffect(() => {
    const hasContent = !!(watched.artistName || watched.songTopic || rawResult);
    if (!hasContent) return;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        rawResult, scenes, formValues: watched, audioUrl, step, timestamp: Date.now(),
      }));
    } catch { /* ignore */ }
  }, [rawResult, scenes, watched, audioUrl, step]);

  /* Auto-save to server (debounced 30 s) */
  useEffect(() => {
    const hasContent = !!(watched.artistName || watched.songTopic || rawResult);
    if (!hasContent || !user) return;
    if (serverSaveTimer.current) clearTimeout(serverSaveTimer.current);
    serverSaveTimer.current = setTimeout(async () => {
      // Suppress re-save after recovery to break the "found → recover → found" loop
      if (Date.now() < suppressDraftSaveUntil.current) return;
      try {
        const token = await getAccessToken();
        const title = [watched.artistName, watched.songTitle].filter(Boolean).join(" — ") || t("songAndVideo.draftAutoTitleFallback");
        await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
          body: JSON.stringify({ workflowType: WORKFLOW, title, draftData: { rawResult, scenes, formValues: watched, audioUrl, step, timestamp: Date.now() } }),
        });
      } catch { /* silent */ }
    }, 30_000);
    return () => { if (serverSaveTimer.current) clearTimeout(serverSaveTimer.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawResult, scenes, watched, audioUrl, step, user]);

  /* Warn before leaving with unsaved work */
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if ((rawResult || watched.artistName) && !saved) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [rawResult, watched.artistName, saved]);

  /* Download draft as JSON backup */
  function downloadDraftBackup() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      const payload = raw ? JSON.parse(raw) : { rawResult, scenes, formValues: watched, audioUrl, step, timestamp: Date.now() };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `bdv-draft-${Date.now()}.json`; a.click();
      URL.revokeObjectURL(url);
    } catch { /* ignore */ }
  }

  /* Recover draft — restore all fields */
  const handleRecover = useCallback(async () => {
    setDraftState("recovering");
    setDraftError(null);
    try {
      type DraftPayload = { rawResult?: string; scenes?: SceneData[]; formValues?: Partial<FormValues>; audioUrl?: string | null; step?: number };
      let payload: DraftPayload | null = null;

      // Try localStorage first
      try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (raw) payload = JSON.parse(raw) as DraftPayload;
      } catch { /* ignore */ }

      // Fall back to server
      if (!payload && draftId) {
        const token = await getAccessToken();
        const res = await fetch(`/api/drafts/${draftId}`, {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (res.ok) {
          const body = await res.json() as { draft: { draft_data: DraftPayload } };
          payload = body.draft.draft_data;
        }
      }
      if (!payload && !draftId) {
        const token = await getAccessToken();
        const res = await fetch(`/api/drafts?workflow=${WORKFLOW}`, {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (res.ok) {
          const body = await res.json() as { drafts: Array<{ id: string; draft_data: DraftPayload }> };
          if (body.drafts.length > 0) { payload = body.drafts[0].draft_data; setDraftId(body.drafts[0].id); }
        }
      }

      if (!payload) throw new Error(t("songAndVideo.errorDraftNotFound"));

      // Restore all fields
      if (payload.rawResult) setRawResult(payload.rawResult);
      if (payload.scenes?.length) setScenes(payload.scenes);
      if (payload.audioUrl) setAudioUrl(payload.audioUrl);
      if (payload.formValues) {
        const fv = payload.formValues;
        (Object.keys(fv) as Array<keyof FormValues>).forEach((k) => {
          const v = fv[k];
          if (typeof v === "string") setValue(k, v);
        });
      }
      // Restore the workflow step directly — bypass canReach guards since data is already loaded
      if (typeof payload.step === "number" && payload.step >= 1) {
        setStep(payload.step);
      } else if (payload.scenes?.length) {
        setStep(4); // had scenes → open at Scene Clips / Video step
      } else if (payload.rawResult) {
        setStep(3); // had plan → open at results
      }

      // Clear draft after successful recovery
      localStorage.removeItem(DRAFT_KEY);
      if (draftId) {
        getAccessToken().then((token) => fetch(`/api/drafts/${draftId}`, {
          method: "DELETE", headers: { Authorization: `Bearer ${token ?? ""}` },
        })).catch(() => { /* silent */ });
      }

      // Suppress auto-save for 10 minutes so recovered data doesn't re-create the draft
      suppressDraftSaveUntil.current = Date.now() + 10 * 60 * 1000;

      setDraftState("recovered");
      setTimeout(() => setDraftState("idle"), 2500);
    } catch (err) {
      const msg = plainErrorText(err, t("songAndVideo.errorDraftNotFoundBackup"));
      setDraftError(msg);
      setDraftState("failed");
    }
  }, [draftId, getAccessToken, setValue]);

  const handleDiscardDraft = useCallback(async () => {
    localStorage.removeItem(DRAFT_KEY);
    if (draftId) {
      try {
        const token = await getAccessToken();
        await fetch(`/api/drafts/${draftId}`, { method: "DELETE", headers: { Authorization: `Bearer ${token ?? ""}` } });
      } catch { /* silent */ }
    }
    setDraftState("idle");
    setDraftId(null);
    setDraftInfo(null);
  }, [draftId, getAccessToken]);

  /* Neutral dismiss for the draft prompt (QC-200 fix queue #1): closes
     the prompt WITHOUT touching the stored draft — no localStorage
     removal, no DELETE — so the draft stays saved for a later visit.
     Gated to the two decision states; the transient recovering /
     recovered states resolve on their own and ignore it. */
  const handleDismissDraftPrompt = useCallback(() => {
    setDraftState((s) => (s === "found" || s === "failed" ? "idle" : s));
  }, []);
  const draftRef = useModalA11y<HTMLDivElement>(draftState !== "idle", handleDismissDraftPrompt);

  useEffect(() => {
    if (draftState !== "found" && draftState !== "failed") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleDismissDraftPrompt();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [draftState, handleDismissDraftPrompt]);

  /* ── Save ── */
  async function performSave(opts?: { result?: string; sceneData?: SceneData[]; ghid?: string | null }) {
    if (!user) { toast({ title: t("songAndVideo.toastSignInRequired"), variant: "destructive" }); return; }
    const resultToSave = opts?.result    ?? rawResult ?? "";
    const scenesToSave = opts?.sceneData ?? scenes;
    const histId       = (opts !== undefined && "ghid" in opts) ? opts.ghid : genHistoryId;

    setSaving(true);
    setAutoSaveStatus("saving");
    setSaveError(null);
    setCreditRefunded(false);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({
          projectType:  i18n.t("songAndVideo.pageTitle"),
          title:        [watched.artistName, watched.songTitle].filter(Boolean).join(" — ") || t("songAndVideo.defaultProjectTitle"),
          artistName:   watched.artistName || null,
          songTitle:    watched.songTitle  || null,
          genre:        watched.genre      || null,
          mood:         watched.mood       || null,
          inputData:    withProjectAudio(watched as unknown as Record<string, unknown>, audioUrl),
          outputData: {
            result: resultToSave,
            ...(songStructure ? { songStructure } : {}),
            ...(scenesToSave.length > 0 ? { scenes: scenesToSave } : {}),
          },
          creditsUsed:  2,
          genHistoryId: histId ?? null,
        }),
      });
      const body = await res.json() as { id?: string; error?: string; refunded?: boolean };
      if (!res.ok) {
        if (body.refunded) {
          setCreditRefunded(true);
          refreshProfile();
          toast({ title: t("songAndVideo.toastRefundedTitle"), description: t("songAndVideo.toastRefundedDesc"), variant: "destructive" });
        } else {
          const msg = apiErrorMessage(body, t("songAndVideo.errorSaveFailed"));
          setSaveError(msg);
          toast({ title: t("songAndVideo.toastSaveFailedTitle"), description: msg, variant: "destructive" });
        }
        setAutoSaveStatus("failed");
        return;
      }
      setSaved(true);
      setSavedProjectId(body.id ?? null);
      setAutoSaveStatus("saved");
      localStorage.removeItem(DRAFT_KEY);
      if (draftId) {
        fetch(`/api/drafts/${draftId}`, { method: "DELETE", headers: { Authorization: `Bearer ${token ?? ""}` } }).catch(() => {});
        setDraftId(null);
      }
      toast({ title: t("songAndVideo.toastProjectSavedTitle"), description: t("songAndVideo.toastProjectSavedDesc") });
    } catch (err) {
      const msg = plainErrorText(err, t("songAndVideo.errorSaveFailed"));
      setSaveError(msg);
      setAutoSaveStatus("failed");
      toast({ title: t("songAndVideo.toastSaveFailedTitle"), description: msg, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() { await performSave(); }

  /* ── Downloads ── */
  const exportMeta = {
    projectType: t("songAndVideo.pageTitle"),
    artistName:  watched.artistName  || undefined,
    songTitle:   watched.songTitle   || undefined,
    genre:       watched.genre       || undefined,
    mood:        watched.mood        || undefined,
    result:      rawResult ?? "",
  };

  /* ── Reset ── */
  function handleReset() {
    setRawResult(null); setError(null); setOutOfCredits(false);
    setScenes([]); setSaved(false); setSavedProjectId(null);
    setStep(1); setSongStructure(null); setLoadedVault(null);
    window.scrollTo({ top: 0 });
  }

  /* ── Parsed sections ── */
  const sections = rawResult ? parseSections(rawResult) : [];
  const songSections  = sections.filter((s) => isSongSection(s.title));
  const videoSections = sections.filter((s) => !isSongSection(s.title));

  /* ─────────────── RENDER ─────────────── */
  return (
    <>
        {/* ── Draft Recovery Modal ── */}
        {draftState !== "idle" && (
          <div ref={draftRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={handleDismissDraftPrompt} />
            <div className="relative z-10 w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 shadow-2xl overflow-hidden">
              {draftState === "found" && (
                <div className="p-6 space-y-5">
                  <div>
                    <p className="text-[10px] font-bold text-[#c9a84c] uppercase tracking-widest mb-2">{t("songAndVideo.draftFoundTitle")}</p>
                    <p className="text-lg font-black text-white leading-tight">{draftInfo?.title ?? t("songAndVideo.draftPreviousSession")}</p>
                    {draftInfo?.updated && <p className="text-xs text-white/50 mt-1">{t("songAndVideo.draftLastSaved", { updated: draftInfo.updated })}</p>}
                  </div>
                  <p className="text-sm text-white/50">{t("songAndVideo.draftRecoverDesc")}</p>
                  <div className="space-y-2.5">
                    <Button onClick={() => { void handleRecover(); }} className="w-full gold-glow font-bold gap-2 h-11">
                      <RefreshCcw className="h-4 w-4" /> {t("songAndVideo.recoverDraftButton")}
                    </Button>
                    <button onClick={downloadDraftBackup}
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-white/10 bg-white/[0.03] text-sm text-white/50 hover:text-white/80 hover:bg-white/[0.06] transition-colors font-semibold">
                      <Download className="h-4 w-4" /> {t("songAndVideo.downloadBackupJson")}
                    </button>
                    <button onClick={() => { void handleDiscardDraft(); }}
                      className="w-full py-2 text-sm text-white/50 hover:text-white/50 transition-colors">
                      {t("songAndVideo.discardDraftButton")}
                    </button>
                    <button onClick={handleDismissDraftPrompt}
                      className="w-full py-2 text-sm font-semibold text-white/50 hover:text-white/80 transition-colors">
                      {t("songAndVideo.dismissButton")}
                    </button>
                  </div>
                </div>
              )}
              {draftState === "recovering" && (
                <div className="p-8 flex flex-col items-center gap-4">
                  <Loader2 className="h-10 w-10 text-primary animate-spin" />
                  <div className="text-center">
                    <p className="font-bold text-white">{t("songAndVideo.recoveringDraftTitle")}</p>
                    <p className="text-xs text-white/50 mt-1">{t("songAndVideo.recoveringDraftDesc")}</p>
                  </div>
                </div>
              )}
              {draftState === "recovered" && (
                <div className="p-8 flex flex-col items-center gap-4">
                  <div className="h-14 w-14 rounded-full bg-green-500/20 border border-green-500/30 flex items-center justify-center">
                    <Check className="h-7 w-7 text-green-400" />
                  </div>
                  <div className="text-center">
                    <p className="font-black text-white text-lg">{t("songAndVideo.draftRecoveredTitle")}</p>
                    <p className="text-xs text-white/50 mt-1">{t("songAndVideo.draftRecoveredDesc")}</p>
                  </div>
                </div>
              )}
              {draftState === "failed" && (
                <div className="p-6 space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="h-9 w-9 rounded-full bg-red-500/15 border border-red-500/20 flex items-center justify-center shrink-0">
                      <X className="h-4 w-4 text-red-400" />
                    </div>
                    <div>
                      <p className="font-bold text-white text-sm">{t("songAndVideo.recoveryFailedTitle")}</p>
                      <p className="text-xs text-red-300/80 mt-0.5 leading-relaxed">{draftError}</p>
                    </div>
                  </div>
                  <div className="space-y-2.5">
                    <button onClick={downloadDraftBackup}
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-primary/30 bg-primary/[0.07] text-sm text-primary hover:bg-primary/15 transition-colors font-semibold">
                      <Download className="h-4 w-4" /> {t("songAndVideo.downloadBackupJson")}
                    </button>
                    <button onClick={() => { void handleDiscardDraft(); }}
                      className="w-full py-2 text-sm text-white/50 hover:text-white/50 transition-colors">
                      {t("songAndVideo.discardDraftButton")}
                    </button>
                    <button onClick={handleDismissDraftPrompt}
                      className="w-full py-2 text-sm font-semibold text-white/50 hover:text-white/80 transition-colors">
                      {t("songAndVideo.dismissButton")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Simple / Guided tabs — the merged /create intake is the default tab */}
        <div className="flex gap-2 mb-8">
          {(
            [
              { id: "simple" as const, label: t("songAndVideo.simpleTabLabel", { defaultValue: "Turbo" }) },
              { id: "guided" as const, label: t("songAndVideo.guidedTabLabel", { defaultValue: "Guided" }) },
            ]
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => { setModeTab(m.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}
              className={`px-5 py-2.5 rounded-xl font-medium transition-all ${
                modeTab === m.id ? "bg-primary text-black" : "bg-white/5 text-white/60 hover:bg-white/10"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {modeTab === "simple" ? (
          <SectionBoundary name="song-and-video-simple-intake">
            <SimpleModeIntake onSwitchGuided={() => setModeTab("guided")} />
          </SectionBoundary>
        ) : (
          <>
        {/* Stepper */}
        <Stepper step={step} />

        {/* ──────────── STEP 1: SONG SETUP ──────────── */}
        {step === 1 && (
          <SectionBoundary name="song-and-video-step-song-setup">
          <div className="space-y-6">
            <StepShell icon={Music} title={t("songAndVideo.step1Title")} subtitle={t("songAndVideo.step1Subtitle")}>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <FieldWrapper label={t("songAndVideo.fieldArtistName")}>
                  <Input aria-label={t("songAndVideo.artistNamePlaceholder")} {...register("artistName", { required: true })}
                    placeholder={t("songAndVideo.artistNamePlaceholder")}
                    className={inputCls + (errors.artistName ? " border-red-500/50" : "")} />
                  {errors.artistName && <p className="text-red-400 text-xs mt-1">{t("songAndVideo.requiredLabel")}</p>}
                </FieldWrapper>
                <FieldWrapper label={t("songAndVideo.fieldSongTitle")} hint={t("songAndVideo.optionalHint")}>
                  <Input aria-label={t("songAndVideo.songTitlePlaceholder")} {...register("songTitle")} placeholder={t("songAndVideo.songTitlePlaceholder")} className={inputCls} />
                </FieldWrapper>
              </div>

              {/* Genre + Mood — style picks (2) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5" data-min-stars="2">
                <FieldWrapper label={t("songAndVideo.fieldGenre")}>
                  <Sel name="genre" placeholder={t("songAndVideo.selectGenrePlaceholder")} options={GENRES}
                    value={watched.genre} onChange={(v) => setValue("genre", v)} />
                </FieldWrapper>
                <FieldWrapper label={t("songAndVideo.fieldMood")}>
                  <Sel name="mood" placeholder={t("songAndVideo.selectMoodPlaceholder")} options={MOODS}
                    value={watched.mood} onChange={(v) => setValue("mood", v)} />
                </FieldWrapper>
              </div>

              <FieldWrapper label={t("songAndVideo.fieldSongTopic")}>
                <Textarea aria-label={t("songAndVideo.songTopicPlaceholder")} {...register("songTopic", { required: true })}
                  placeholder={t("songAndVideo.songTopicPlaceholder")}
                  className={textCls + (errors.songTopic ? " border-red-500/50" : "")}
                  style={{ minHeight: "110px" }} />
                {errors.songTopic && <p className="text-red-400 text-xs mt-1">{t("songAndVideo.requiredLabel")}</p>}
              </FieldWrapper>

              {/* Clean/Explicit + Voice Style + Song Length — tweak options (3) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-5" data-min-stars="3">
                <FieldWrapper label={t("songAndVideo.fieldCleanOrExplicit")}>
                  <Sel name="cleanOrExplicit" placeholder={t("songAndVideo.selectPlaceholder")} options={[{ value: t("songAndVideo.cleanOption"), labelKey: "songAndVideo.cleanOption" }, { value: t("songAndVideo.explicitOption"), labelKey: "songAndVideo.explicitOption" }]}
                    value={watched.cleanOrExplicit} onChange={(v) => setValue("cleanOrExplicit", v)} />
                </FieldWrapper>
                <FieldWrapper label={t("songAndVideo.fieldVoiceStyle")} hint={t("songAndVideo.optionalHint")}>
                  <Input aria-label={t("songAndVideo.voiceStylePlaceholder")} {...register("voiceStyle")} placeholder={t("songAndVideo.voiceStylePlaceholder")} className={inputCls} />
                </FieldWrapper>
                <FieldWrapper label={t("songAndVideo.fieldSongLength")} hint={t("songAndVideo.optionalHint")}>
                  <Input aria-label={t("songAndVideo.songLengthPlaceholder")} {...register("songLength")} placeholder={t("songAndVideo.songLengthPlaceholder")} className={inputCls} />
                </FieldWrapper>
              </div>

              {/* Beat Style — tweak option (3) */}
              <div data-min-stars="3">
                <FieldWrapper label={t("songAndVideo.fieldBeatStyle")} hint={t("songAndVideo.optionalHint")}>
                  <Input aria-label={t("songAndVideo.beatStylePlaceholder")} {...register("beatStyle")} placeholder={t("songAndVideo.beatStylePlaceholder")} className={inputCls} />
                </FieldWrapper>
              </div>

              {/* Existing Lyrics */}
              <div className="space-y-2 pt-1">
                <Label className="text-sm font-semibold text-white/65 uppercase tracking-wider flex items-baseline gap-2">
                  {t("songAndVideo.fieldExistingLyrics")}
                  <span className="text-[10px] normal-case tracking-normal font-normal text-white/50">{t("songAndVideo.existingLyricsNote")}</span>
                </Label>
                <AudioTranscribe
                  onTranscript={(text) => { setValue("existingLyrics", text); setSongStructure(null); }}
                  onFileUrl={reportSongAsset}
                />
                <Textarea aria-label={t("songAndVideo.existingLyricsPlaceholder")} {...register("existingLyrics")}
                  placeholder={t("songAndVideo.existingLyricsPlaceholder")}
                  className={textCls} style={{ minHeight: "120px" }} />
                {watched.existingLyrics.length > 10 && (
                  <div className="flex items-center gap-3 flex-wrap pt-1">
                    <button type="button" onClick={handleAnalyze} disabled={analyzing}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold border border-primary/25 bg-primary/10 text-primary hover:bg-primary/20 disabled:opacity-50 transition-colors">
                      {analyzing
                        ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("songAndVideo.analyzingLabel")}</>
                        : <><BarChart2 className="h-3.5 w-3.5" /> {t("songAndVideo.analyzeSectionsButton")}</>}
                    </button>
                    {songStructure && !analyzing && (
                      <span className="text-xs text-primary/60 flex items-center gap-1">
                        <Check className="h-3 w-3" /> {t("songAndVideo.analysisComplete")}
                      </span>
                    )}
                    {analyzeError && <p className="text-xs text-red-400/80">{analyzeError}</p>}
                  </div>
                )}
              </div>
              {songStructure && <SongSectionAnalysis analysis={songStructure} />}

            </StepShell>

            <NavRow backHidden onNext={goNext} nextLabel={t("songAndVideo.navArtistBrand")} nextIcon={<ArrowRight className="h-4 w-4" />} />
          </div>
          </SectionBoundary>
        )}

        {/* ──────────── STEP 2: ARTIST / BRAND ──────────── */}
        {step === 2 && (
          <SectionBoundary name="song-and-video-step-artist">
          <div className="space-y-6">
            <StepShell
              icon={Mic2}
              title={t("songAndVideo.step2Title")}
              subtitle={activeArtist ? t("songAndVideo.step2SubtitleActive") : t("songAndVideo.step2SubtitleDefault")}
            >
              {/* ── Active artist shortcut ── */}
              {activeArtist ? (
                <ActiveArtistBanner
                  artist={activeArtist}
                  onContinue={handleContinueWithActiveArtist}
                />
              ) : (
                <>
                  {/* Artist vault preset pick — gated at level 2 (key presets / style picks) */}
                  <div data-min-stars="2">
                    <ArtistVaultSelector onLoad={handleVaultLoad} loadedVaultId={loadedVault?.id} loadedVault={loadedVault} context="video" />
                  </div>

                  <FieldWrapper label={t("songAndVideo.fieldArtistDescription")}>
                    <Textarea aria-label={t("songAndVideo.artistDescriptionPlaceholder")} {...register("artistDescription", { required: !loadedVault })}
                      placeholder={t("songAndVideo.artistDescriptionPlaceholder")}
                      className={textCls + (errors.artistDescription ? " border-red-500/50" : "")}
                      style={{ minHeight: "120px" }} />
                    {errors.artistDescription && <p className="text-red-400 text-xs mt-1">{t("songAndVideo.requiredLabel")}</p>}
                  </FieldWrapper>

                  {/* Visual Style Rules — tweak options (3) */}
                  <div data-min-stars="3">
                    <FieldWrapper label={t("songAndVideo.fieldVisualStyleRules")} hint={t("songAndVideo.optionalHint")}>
                      <Textarea aria-label={t("songAndVideo.visualStyleRulesPlaceholder")} {...register("visualStyleRules")}
                        placeholder={t("songAndVideo.visualStyleRulesPlaceholder")}
                        className={textCls} style={{ minHeight: "90px" }} />
                    </FieldWrapper>
                  </div>

                  {/* Brand Colors — tweak option (3) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5" data-min-stars="3">
                    <FieldWrapper label={t("songAndVideo.fieldBrandColors")} hint={t("songAndVideo.optionalHint")}>
                      <Input aria-label={t("songAndVideo.brandColorsPlaceholder")} {...register("brandColors")} placeholder={t("songAndVideo.brandColorsPlaceholder")} className={inputCls} />
                    </FieldWrapper>
                    <div />
                  </div>

                  {/* Do Not Change Rules — manual overrides (4) */}
                  <div data-min-stars="4">
                    <FieldWrapper label={t("songAndVideo.fieldDoNotChangeRules")} hint={t("songAndVideo.optionalHint")}>
                      <Textarea aria-label={t("songAndVideo.doNotChangeRulesPlaceholder")} {...register("doNotChangeRules")}
                        placeholder={t("songAndVideo.doNotChangeRulesPlaceholder")}
                        className={textCls} style={{ minHeight: "80px" }} />
                    </FieldWrapper>
                  </div>
                </>
              )}
            </StepShell>

            {!activeArtist && (
              <NavRow onBack={() => setStep(1)} onNext={goNext} nextLabel={t("songAndVideo.navVideoDirection")} nextIcon={<ArrowRight className="h-4 w-4" />} />
            )}
            {activeArtist && (
              <NavRow onBack={() => setStep(1)} onNext={handleContinueWithActiveArtist} nextLabel={t("songAndVideo.navVideoDirection")} nextIcon={<ArrowRight className="h-4 w-4" />} />
            )}
          </div>
          </SectionBoundary>
        )}

        {/* ──────────── STEP 3: VIDEO DIRECTION ──────────── */}
        {step === 3 && (
          <SectionBoundary name="song-and-video-step-video">
          <div className="space-y-6">
            <StepShell icon={Video} title={t("songAndVideo.step3Title")} subtitle={t("songAndVideo.step3Subtitle")}>

              {/* Video Style + Platform — style picks (2) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5" data-min-stars="2">
                <FieldWrapper label={t("songAndVideo.fieldVideoStyle")}>
                  <Sel name="videoStyle" placeholder={t("songAndVideo.selectStylePlaceholder")} options={VIDEO_STYLES}
                    value={watched.videoStyle} onChange={(v) => setValue("videoStyle", v)} />
                </FieldWrapper>
                <FieldWrapper label={t("songAndVideo.fieldPlatform")}>
                  <Sel name="platform" placeholder={t("songAndVideo.selectPlatformPlaceholder")} options={PLATFORMS}
                    value={watched.platform} onChange={(v) => setValue("platform", v)} />
                </FieldWrapper>
              </div>

              {/* Video Length — tweak option (3) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5" data-min-stars="3">
                <FieldWrapper label={t("songAndVideo.fieldVideoLength")} hint={t("songAndVideo.optionalHint")}>
                  <Input aria-label={t("songAndVideo.videoLengthPlaceholder")} {...register("videoLength")} placeholder={t("songAndVideo.videoLengthPlaceholder")} className={inputCls} />
                </FieldWrapper>
                <div />
              </div>

              {/* Location Ideas — tweak options (3) */}
              <div data-min-stars="3">
                <FieldWrapper label={t("songAndVideo.fieldLocationIdeas")} hint={t("songAndVideo.optionalHint")}>
                  <Textarea aria-label={t("songAndVideo.locationIdeasPlaceholder")} {...register("locationIdeas")}
                    placeholder={t("songAndVideo.locationIdeasPlaceholder")}
                    className={textCls} style={{ minHeight: "90px" }} />
                </FieldWrapper>
              </div>

              {/* Special Visual Instructions — manual prompt editing (4) */}
              <div data-min-stars="4">
                <FieldWrapper label={t("songAndVideo.fieldSpecialInstructions")} hint={t("songAndVideo.optionalHint")}>
                  <Textarea aria-label={t("songAndVideo.specialInstructionsPlaceholder")} {...register("specialInstructions")}
                    placeholder={t("songAndVideo.specialInstructionsPlaceholder")}
                    className={textCls} style={{ minHeight: "90px" }} />
                </FieldWrapper>
              </div>

            </StepShell>

            <NavRow onBack={() => setStep(2)} onNext={() => setStep(4)} nextLabel={t("songAndVideo.navReviewGenerate")} nextIcon={<Sparkles className="h-4 w-4" />} />
          </div>
          </SectionBoundary>
        )}

        {/* ──────────── STEP 4: GENERATE ──────────── */}
        {step === 4 && (
          <SectionBoundary name="song-and-video-step-review">
          <div className="space-y-6">
            <StepShell icon={Sparkles} title={t("songAndVideo.step4Title")} subtitle={t("songAndVideo.step4Subtitle")}>

              {/* Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {[
                  { labelKey: "songAndVideo.summaryArtist", value: watched.artistName || "—" },
                  { labelKey: "songAndVideo.summarySong", value: watched.songTitle || t("songAndVideo.untitledFallback") },
                  { labelKey: "songAndVideo.summaryGenre", value: watched.genre || "—" },
                  { labelKey: "songAndVideo.summaryMood", value: watched.mood || "—" },
                  { labelKey: "songAndVideo.summaryVideo", value: watched.videoStyle || "—" },
                  { labelKey: "songAndVideo.summaryPlatform", value: watched.platform ? watched.platform.split(" -")[0] : "—" },
                ].map(({ labelKey, value }) => (
                  <div key={labelKey} className="px-4 py-3 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                    <p className="text-[10px] font-bold text-white/50 uppercase tracking-widest mb-1">{t(labelKey)}</p>
                    <p className="text-sm font-bold text-white truncate">{value}</p>
                  </div>
                ))}
              </div>

              {/* What you get */}
              <div className="rounded-xl border border-primary/20 bg-primary/[0.04] p-5">
                <p className="text-xs font-bold text-primary/70 uppercase tracking-widest mb-3">{t("songAndVideo.whatYouGetTitle")}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
                  {[
                    "songAndVideo.whatYouGetSongConcept","songAndVideo.whatYouGetFullLyrics","songAndVideo.whatYouGetMusicPrompt",
                    "songAndVideo.whatYouGetBeatDirection","songAndVideo.whatYouGetVocalDirection","songAndVideo.whatYouGetTreatment",
                    "songAndVideo.whatYouGetBreakdown","songAndVideo.whatYouGetVideoPrompts","songAndVideo.whatYouGetThumbnails",
                    "songAndVideo.whatYouGetPromoClips","songAndVideo.whatYouGetCaptions",
                  ].map((itemKey) => (
                    <div key={itemKey} className="flex items-center gap-2 text-sm text-white/60">
                      <Check className="h-3 w-3 text-primary shrink-0" /> {t(itemKey)}
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <p className="text-xs text-white/50 flex items-center gap-1.5">
                  <Zap className="h-3 w-3 text-primary" /> {t("songAndVideo.usesCreditsNote")}
                </p>
              </div>

            </StepShell>

            {outOfCredits && <OutOfCredits />}
            {error && (
              <div className="p-4 rounded-xl border border-red-500/20 bg-red-500/5">
                <p role="alert" className="text-red-400 text-sm font-medium">{error}</p>
              </div>
            )}

            <NavRow
              onBack={() => setStep(3)}
              onNext={handleGenerate}
              nextLabel={t("songAndVideo.navCreatePackage")}
              nextIcon={<Sparkles className="h-4 w-4" />}
              loading={loading}
            />
          </div>
          </SectionBoundary>
        )}

        {/* ──────────── STEP 5: RESULTS ──────────── */}
        {step === 5 && rawResult && (
          <SectionBoundary name="song-and-video-step-results">
          <div className="space-y-8">

            {/* Result header */}
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <div className="h-2 w-2 rounded-full bg-green-400 animate-pulse" />
                  <span className="text-xs font-bold tracking-widest text-green-400 uppercase">{t("songAndVideo.packageReadyBadge")}</span>
                </div>
                <h2 className="text-xl font-black text-white">
                  {[watched.artistName, watched.songTitle].filter(Boolean).join(" — ") || t("songAndVideo.fallbackPackageTitle")}
                </h2>
              </div>
            </div>

            {/* ── SONG PACKAGE ── */}
            {songSections.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="h-7 w-7 rounded-lg bg-primary flex items-center justify-center shrink-0">
                    <Music className="h-3.5 w-3.5 text-white" />
                  </div>
                  <h3 className="text-xs font-black text-primary uppercase tracking-widest">{t("songAndVideo.songPackageTitle")}</h3>
                  <div className="flex-1 h-px bg-primary/20" />
                </div>
                <div className="space-y-2">
                  {songSections.map((s, i) => (
                    <SectionBoundary key={s.title} name={`song-and-video-song-section-${i}`} variant="compact">
                      <ResultCard section={s} defaultOpen={i === 0} />
                    </SectionBoundary>
                  ))}
                </div>
              </div>
            )}

            {/* ── VIDEO PACKAGE ── */}
            {videoSections.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="h-7 w-7 rounded-lg bg-blue-600 flex items-center justify-center shrink-0">
                    <Video className="h-3.5 w-3.5 text-white" />
                  </div>
                  <h3 className="text-xs font-black text-blue-400 uppercase tracking-widest">{t("songAndVideo.videoPackageTitle")}</h3>
                  <div className="flex-1 h-px bg-blue-600/20" />
                </div>
                <div className="space-y-2">
                  {videoSections.map((s, i) => (
                    <SectionBoundary key={s.title} name={`song-and-video-video-section-${i}`} variant="compact">
                      <ResultCard section={s} defaultOpen={i === 0} />
                    </SectionBoundary>
                  ))}
                </div>
              </div>
            )}

            {/* ── TIMELINE ── */}
            <SectionBoundary name="song-and-video-results-timeline">
            <MusicVideoTimeline
              scenes={scenes}
              onScenesChange={setScenes}
              audioUrl={audioUrl}
              projectId={savedProjectId}
              artistVault={loadedVault ? vaultToPayload(loadedVault) : null}
              videoStyle={watched.videoStyle}
              platform={watched.platform}
            />
            </SectionBoundary>

            {/* ── NEXT ACTIONS ── */}
            <SectionBoundary name="song-and-video-results-actions">
            <div className={`rounded-2xl border p-6 space-y-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="flex items-center gap-3">
                <div className="h-7 w-7 rounded-lg bg-white/[0.06] flex items-center justify-center shrink-0">
                  <Sparkles className="h-3.5 w-3.5 text-white/50" />
                </div>
                <h3 className="text-xs font-black text-white/50 uppercase tracking-widest">{t("songAndVideo.downloadShareTitle")}</h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">

                {/* Save */}
                <div className="flex flex-col gap-1.5">
                  <button onClick={handleSave} disabled={saving || saved}
                    className={`flex items-center gap-3 px-4 py-3.5 rounded-xl border transition-all font-semibold text-sm ${
                      saved
                        ? "border-green-500/30 bg-green-500/10 text-green-400 cursor-default"
                        : "border-primary/30 bg-primary/[0.07] text-primary hover:bg-primary/15"
                    }`}>
                    {saving ? <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                      : saved ? <Check className="h-4 w-4 shrink-0" />
                      : <Save className="h-4 w-4 shrink-0" />}
                    {saved ? t("songAndVideo.projectSaved") : saving ? t("songAndVideo.savingLabel") : t("songAndVideo.saveProjectButton")}
                  </button>
                  {autoSaveStatus === "saving" && !saved && (
                    <p className="text-[11px] text-white/50 flex items-center gap-1.5">
                      <Loader2 className="h-3 w-3 animate-spin" /> {t("songAndVideo.savingGenerationNote")}
                    </p>
                  )}
                  {autoSaveStatus === "failed" && creditRefunded && (
                    <p className="text-[11px] text-amber-400">{t("songAndVideo.creditRefundedNote")} <strong>{t("songAndVideo.generationHistory")}</strong>.</p>
                  )}
                  {saveError && (
                    <p className="text-[11px] text-red-400">{t("songAndVideo.saveFailedWithError", { error: saveError })}</p>
                  )}
                </div>

                {/* Open Video Editor */}
                {savedProjectId ? (
                  <Link href={`/video-editor?project=${savedProjectId}`}>
                    <div className="flex items-center gap-3 px-4 py-3.5 rounded-xl border border-white/[0.08] bg-white/[0.03] text-white/60 hover:text-white hover:border-white/[0.15] hover:bg-white/[0.06] transition-all font-semibold text-sm cursor-pointer">
                      <Video className="h-4 w-4 shrink-0" /> {t("songAndVideo.openVideoEditor")}
                    </div>
                  </Link>
                ) : (
                  <button onClick={() => { toast({ title: t("songAndVideo.toastSaveFirstTitle"), description: t("songAndVideo.toastSaveFirstDesc") }); }}
                    className="flex items-center gap-3 px-4 py-3.5 rounded-xl border border-white/[0.08] bg-white/[0.03] text-white/50 font-semibold text-sm cursor-pointer hover:text-white/50 transition-colors">
                    <Video className="h-4 w-4 shrink-0" /> {t("songAndVideo.openVideoEditor")}
                  </button>
                )}

                {/* Generate Promo Clips — carries the song + artist so nothing is retyped */}
                <Link href={`/video-editor?tab=promo-clips&song=${encodeURIComponent(watch("songTitle") || "")}&artist=${encodeURIComponent(activeArtist?.artist_name || watch("artistName") || "")}`}>
                  <div className="flex items-center gap-3 px-4 py-3.5 rounded-xl border border-white/[0.08] bg-white/[0.03] text-white/60 hover:text-white hover:border-white/[0.15] hover:bg-white/[0.06] transition-all font-semibold text-sm cursor-pointer">
                    <Film className="h-4 w-4 shrink-0" /> {t("songAndVideo.generatePromoClips")}
                  </div>
                </Link>

                {/* Download TXT */}
                <button onClick={() => downloadTxt(exportMeta)}
                  className="flex items-center gap-3 px-4 py-3.5 rounded-xl border border-white/[0.08] bg-white/[0.03] text-white/60 hover:text-white hover:border-white/[0.15] hover:bg-white/[0.06] transition-all font-semibold text-sm">
                  <FileText className="h-4 w-4 shrink-0" /> {t("songAndVideo.downloadTxtButton")}
                </button>

                {/* Download PDF */}
                <button onClick={() => downloadPdf(exportMeta)}
                  className="flex items-center gap-3 px-4 py-3.5 rounded-xl border border-white/[0.08] bg-white/[0.03] text-white/60 hover:text-white hover:border-white/[0.15] hover:bg-white/[0.06] transition-all font-semibold text-sm">
                  <FileDown className="h-4 w-4 shrink-0" /> {t("songAndVideo.downloadPdfButton")}
                </button>

                {/* Share the song — the asset this blueprint is built around */}
                {audioUrl && (
                  <>
                    <div data-testid="btn-hub-song-share">
                      <ShareMenu
                        getToken={getAccessToken}
                        shareUrl={audioUrl}
                        text={watch("songTitle") || t("songAndVideo.mySong")}
                        contentType="song"
                      />
                    </div>
                    <div className="flex" data-testid="btn-hub-song-showcase">
                      <PublishToShowcase
                        mediaType="song"
                        mediaUrl={audioUrl}
                        defaultTitle={watch("songTitle") || t("songAndVideo.mySong")}
                      />
                    </div>
                  </>
                )}

              </div>

              {/* Start over */}
              <div className="pt-2 border-t border-white/[0.05]">
                <button onClick={handleReset}
                  className="text-xs text-white/50 hover:text-white/50 transition-colors">
                  {t("songAndVideo.startNewButton")}
                </button>
              </div>
            </div>
            </SectionBoundary>

          </div>
          </SectionBoundary>
        )}
          </>
        )}

      {/* ── Dev debug overlay ── */}
      {import.meta.env.DEV && (
        <div className="fixed bottom-4 left-4 z-40 text-[10px] font-mono text-white/50 bg-black/70 rounded-lg px-3 py-2 space-y-0.5 border border-white/5 pointer-events-none">
          <p>Step {step}: Song + Video</p>
          <p>Draft: {draftState}{draftId ? " (server)" : draftState !== "idle" ? " (local)" : ""}</p>
          <p>Content: {rawResult ? `${rawResult.length} chars` : "none"} · Scenes: {scenes.length}</p>
        </div>
      )}
    </>
  );
}

/* ─── Standalone page wrapper ─────────────────────────────────────────────
   Preserves the original /song-and-video page chrome for the default export.
   The unified /create page renders SongAndVideoModule directly (Simple tab is
   still the default — the old /create entry point is preserved). */
export default function SongAndVideo() {
  const { t } = useTranslation();
  usePageTitle(t("songAndVideo.pageTitle"), t("songAndVideo.pageDescription"));
  return (
    <div className="min-h-screen bg-black text-white">

      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[800px] h-[450px] bg-primary/7 rounded-full blur-[120px]" />
      </div>

      <div className="relative z-10 max-w-3xl mx-auto px-5 md:px-8 py-10 md:py-14">

        {/* Breadcrumb */}
        <Link href="/dashboard" className="inline-flex items-center gap-2 text-sm text-white/50 hover:text-white transition-colors mb-8 group">
          <ArrowLeft className="h-4 w-4 group-hover:-translate-x-0.5 transition-transform" /> {t("songAndVideo.backToDashboard")}
        </Link>

        {/* Page header */}
        <div className="mb-8">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="h-11 w-11 rounded-xl bg-primary/10 border border-primary/25 flex items-center justify-center shrink-0">
              <Mic2 className="h-5 w-5 text-primary" />
            </div>
            <MarketingBadge variant="muted">{t("songAndVideo.costBadge")}</MarketingBadge>
          </div>
          <h1 className="text-3xl md:text-4xl font-bold text-white tracking-tight mb-3">
            {t("songAndVideo.pageTitle")}
          </h1>
          <p className="text-white/50 text-base md:text-lg max-w-2xl">
            {t("songAndVideo.pageHeadingDesc")}
          </p>
        </div>

        <SongAndVideoModule />
      </div>
    </div>
  );
}
