import { apiErrorMessage, apiThrowMessage, plainErrorText } from "../../../lib/api-error";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Sparkles, Loader2, Music, AlertCircle, CheckCircle2, Disc3, Scissors,
  Layers, FileText, ChevronsRight, ChevronDown, Check, Upload, Save,
  Trash2, Wand2, X, Mic, Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "react-i18next";
import { useToast } from "@/hooks/use-toast";
import { EditorCard, Field, Segmented, TextInput } from "@/components/editor/controls";
import { OutOfCredits } from "@/components/OutOfCredits";
import { generateMusicAudio } from "@/lib/generate-music-audio";
import { PublishToShowcase } from "@/components/PublishToShowcase";
import { CoverSongModal, type CoverRecord, type CoverSource } from "@/components/song/CoverSongModal";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { defaultStemEffects, type EditorSettings, type AudioStem } from "@/lib/editor-settings";
import { uploadStemFile, makeStem, readAudioDuration, removeStemFile } from "@/lib/audio-stems";
import {
  fetchLanePersonas, createLanePersona, deleteLanePersona, fetchLaneVoices,
  loadLocalLaneSession, saveLocalLaneSession, fetchServerLaneSession, saveServerLaneSession,
  type LanePersona, type LaneSession, type LaneVoice,
} from "@/lib/music-lane";
import i18n from "@/lib/i18n";

interface GenerateAudioProps {
  settings: EditorSettings;
  onChange: (next: EditorSettings) => void;
  artistName?: string;
  songTitle?: string;
  /** Active artist vault id — server swaps vocals to its locked voice if set. */
  artistVaultId?: string;
  /** Navigate user to the Captions tab (after lyrics land on the caption track). */
  onGoToCaptions?: () => void;
  /** Project id — scopes the persisted lane session to this project. */
  projectId?: string | null;
}

const LENGTH_OPTIONS = [
  { value: "30", label: "30s" },
  { value: "60", label: "60s" },
  { value: "120", label: i18n.t("generateAudio.n2min") },
  { value: "180", label: i18n.t("generateAudio.n3min") },
];

const VOCAL_OPTIONS = [
  { value: "auto", labelKey: "generateAudio.vocalAuto" },
  { value: "male", labelKey: "generateAudio.vocalMale" },
  { value: "female", labelKey: "generateAudio.vocalFemale" },
];

const VARIANT_OPTIONS = [
  { value: "1", labelKey: "generateAudio.variantOne" },
  { value: "2", labelKey: "generateAudio.variantTwo" },
];

/* One-tap style starters for the prompt box. */
const STYLE_PRESETS = [
  "Dark trap, 140 BPM, heavy 808s",
  i18n.t("generateAudio.loFiHipHopChill"),
  i18n.t("generateAudio.epicOrchestralCinematicBuild"),
  i18n.t("generateAudio.afrobeatsDanceableLogDrums"),
  i18n.t("generateAudio.popAnthemUpliftingBigChorus"),
  i18n.t("generateAudio.rBSlowJamSilky"),
];

const COMMON_SECTIONS = [i18n.t("generateAudio.intro"), i18n.t("generateAudio.verse1"), i18n.t("generateAudio.preChorus"), i18n.t("generateAudio.chorus"), i18n.t("generateAudio.verse2"), i18n.t("generateAudio.chorus"), i18n.t("generateAudio.bridge"), i18n.t("generateAudio.outro")];

/* Section tags the Custom-mode lyrics editor inserts at the cursor. */
const SECTION_TAGS = [i18n.t("generateAudio.verse"), i18n.t("generateAudio.chorus"), i18n.t("generateAudio.preChorus"), i18n.t("generateAudio.bridge"), i18n.t("generateAudio.hook"), i18n.t("generateAudio.intro"), i18n.t("generateAudio.outro"), i18n.t("generateAudio.fadeOut"), i18n.t("generateAudio.end")];

interface ParsedSection {
  name: string;
  lyrics: string;
}

/** Split tagged lyrics into ordered sections: [Verse 2] … up to the next tag. */
function parseSections(lyrics: string): ParsedSection[] {
  const tagRe = /^\s*\[([^\]\n]{1,40})\]\s*$/gm;
  const tags: Array<{ name: string; start: number; bodyStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(lyrics)) !== null) {
    tags.push({ name: m[1]!.trim(), start: m.index, bodyStart: m.index + m[0].length });
  }
  if (tags.length === 0) return [];
  return tags.map((t, i) => ({
    name: t.name,
    lyrics: lyrics.slice(t.bodyStart, i + 1 < tags.length ? tags[i + 1]!.start : undefined).trim().slice(0, 1500),
  }));
}

function sectionsFor(lyrics: string): ParsedSection[] {
  const parsed = lyrics.trim() ? parseSections(lyrics) : [];
  if (parsed.length > 0) return parsed;
  return COMMON_SECTIONS.map((name, i, arr) => ({
    name: arr.indexOf(name) === i ? name : `${name} ${arr.slice(0, i).filter((n) => n === name).length + 1}`,
    lyrics: "",
  }));
}

function formatTime(sec: number | null | undefined): string {
  if (sec == null || !isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/* Deterministic mini waveform for a version card (visual only — playback is
   the native audio element under it, same as the stem rows). */
function VersionWaveform({ seedKey, active }: { seedKey: string; active: boolean }) {
  let seed = seedKey.split("").reduce((a, c) => a + c.charCodeAt(0), 7);
  const bars: number[] = [];
  for (let i = 0; i < 36; i++) {
    seed = (seed * 16807) % 2147483647;
    bars.push(0.25 + ((seed % 100) / 100) * 0.75);
  }
  return (
    <div className="flex items-center gap-[2px] h-9" aria-hidden="true">
      {bars.map((h, i) => (
        <span
          key={i}
          className={`flex-1 rounded-full ${active ? "bg-primary/70" : "bg-white/20"}`}
          style={{ height: `${Math.round(h * 100)}%` }}
        />
      ))}
    </div>
  );
}

/* Extend-from start-point control (extend from a timestamp, not just the
   end). `value === null` means "the end" — the pre-existing append behavior,
   and the extend request then omits startSeconds entirely. Only rendered
   when the track's duration is known, so the slider spans the real track. */
function ExtendStartField({
  durationSec,
  value,
  onChange,
  testId,
}: {
  durationSec: number;
  value: number | null;
  onChange: (v: number | null) => void;
  testId: string;
}) {
  const { t } = useTranslation();
  const end = Math.max(6, Math.floor(durationSec));
  const current = value == null ? end : Math.min(value, end);
  const atEnd = current >= end;
  return (
    <Field
      label={t("generateAudio.extendFrom")}
      hint={
        atEnd
          ? t("generateAudio.extendFromEndHint")
          : t("generateAudio.extendFromAtHint", { time: formatTime(current) })
      }
    >
      <div className="flex items-center gap-3">
        <input aria-label={t("generateAudio.extendFrom")}
          type="range"
          min={5}
          max={end}
          step={1}
          value={current}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange(n >= end ? null : n);
          }}
          className="flex-1 accent-primary"
          data-testid={testId}
        />
        <span className="w-16 shrink-0 text-right text-xs font-bold tabular-nums text-white/70">
          {atEnd ? t("generateAudio.extendEndLabel", { time: formatTime(end) }) : formatTime(current)}
        </span>
      </div>
      {!atEnd && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="mt-1 text-[11px] font-bold text-primary hover:underline"
        >
          {t("generateAudio.resetToEnd")}
        </button>
      )}
    </Field>
  );
}

type StemsPhase = "idle" | "loading" | "splitting" | "done" | "failed";
type RemasterPhase = "idle" | "loading" | "mastering" | "done" | "failed";
type ActionPanel = "extend" | "replace" | null;

export function GenerateAudio({ settings, onChange, artistName, songTitle, artistVaultId, onGoToCaptions, projectId }: GenerateAudioProps) {
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const ms = settings.musicStudio;

  const [prompt, setPrompt] = useState("");
  const [lengthSeconds, setLengthSeconds] = useState("60");
  const [lyrics, setLyrics] = useState("");
  const [showLyrics, setShowLyrics] = useState(false);

  /* ── Phase B: Simple ⇄ Custom session shape ── */
  const [createMode, setCreateMode] = useState<"simple" | "custom">("simple");
  const [style, setStyle] = useState("");
  const [styleEnhancing, setStyleEnhancing] = useState(false);
  /* One-level undo for Style Enhance: the pre-enhance text plus the exact
     enhanced text it produced. The Undo chip shows only while the field
     still holds that enhanced text — any manual edit retires it. */
  const [enhanceUndo, setEnhanceUndo] = useState<{ prev: string; enhanced: string } | null>(null);
  const [laneTitle, setLaneTitle] = useState(songTitle ?? "");
  const lyricsRef = useRef<HTMLTextAreaElement | null>(null);

  /* ── Phase B: Personas ── */
  const [personas, setPersonas] = useState<LanePersona[]>([]);
  const [activePersonaId, setActivePersonaId] = useState<string | null>(null);
  const [showPersonaSave, setShowPersonaSave] = useState(false);
  const [personaName, setPersonaName] = useState("");
  const [savingPersona, setSavingPersona] = useState(false);

  /* ── Singing voices: the account's voice library (GET /api/voices) and
     the voice the next generation should sing in. A persona can carry a
     voice binding; the picker below can also set one on its own. ── */
  const [laneVoices, setLaneVoices] = useState<LaneVoice[]>([]);
  const [voiceId, setVoiceId] = useState<string | null>(null);
  const [voiceName, setVoiceName] = useState<string | null>(null);

  /* ── Clone a new voice (POST /api/clone-voice): name + a 10s+ sample the
     user uploads through the same R2 path as their tracks. The route
     charges 500 Visual Bucs server-side (registry-confirmed up front). ── */
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneName, setCloneName] = useState("");
  const [cloneFile, setCloneFile] = useState<File | null>(null);
  const [cloneConsent, setCloneConsent] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const cloneInputRef = useRef<HTMLInputElement | null>(null);

  /* ── Phase B: upload-your-audio ── */
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTrack, setUploadTrack] = useState<{ stem: AudioStem; file: File } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [finishNotes, setFinishNotes] = useState("");
  const [finishing, setFinishing] = useState(false);
  const [uploadExtendOpen, setUploadExtendOpen] = useState(false);
  const [uploadExtendPrompt, setUploadExtendPrompt] = useState("");
  const [uploadExtendSeconds, setUploadExtendSeconds] = useState("30");
  const [uploadExtendStart, setUploadExtendStart] = useState<number | null>(null);
  const [uploadExtending, setUploadExtending] = useState(false);

  /* Cover modal target — working song or uploaded track. */
  const [coverSource, setCoverSource] = useState<CoverSource | null>(null);
  const [instrumental, setInstrumental] = useState(false);
  const [vocalGender, setVocalGender] = useState("auto");
  const [variantCount, setVariantCount] = useState("2");
  const [generating, setGenerating] = useState(false);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastGenerated, setLastGenerated] = useState<AudioStem | null>(null);
  const [lastVariants, setLastVariants] = useState<Array<{ url: string; storagePath: string; label: string }>>([]);
  const [pickedLabel, setPickedLabel] = useState(t("generateAudio.text"));

  /* Working-song action row state */
  const [openPanel, setOpenPanel] = useState<ActionPanel>(null);
  const [extendPrompt, setExtendPrompt] = useState("");
  const [extendSeconds, setExtendSeconds] = useState("30");
  /* Extend-from point in seconds; null = the end (append, the original
     behavior). Reset whenever the working song changes. */
  const [extendStart, setExtendStart] = useState<number | null>(null);
  const [extending, setExtending] = useState(false);
  const [sectionIdx, setSectionIdx] = useState(0);
  const [replaceDirection, setReplaceDirection] = useState("");
  const [showTiming, setShowTiming] = useState(false);
  const [startSec, setStartSec] = useState("");
  const [endSec, setEndSec] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [stemsPhase, setStemsPhase] = useState<StemsPhase>("idle");
  const [stemsNote, setStemsNote] = useState<string | null>(null);
  /** Pro Stems tier: the split returns 6 tracks (adds Guitar + Piano)
   * via `stems=pro` on the same /api/stems POST — same 400 VB charge. */
  const [stemsPro, setStemsPro] = useState(false);
  const [remasterPhase, setRemasterPhase] = useState<RemasterPhase>("idle");
  const [remasterNote, setRemasterNote] = useState<string | null>(null);
  const remasterCancelRef = useRef(false);
  const [captionsBusy, setCaptionsBusy] = useState(false);
  const [captionsDone, setCaptionsDone] = useState(false);
  const stemsCancelRef = useRef(false);

  /* ── Phase B form derivations ──
     Custom mode drives generation from the style field; Simple mode from
     the prompt box. The lane title overrides the project song title. */
  const effectiveTitle = laneTitle.trim() || songTitle;
  const formPrompt = createMode === "custom" ? style.trim() : prompt.trim();
  const formLyrics =
    (createMode === "custom" || showLyrics) && lyrics.trim() ? lyrics.trim() : undefined;

  /* Estimated section ranges for Replace Section — derived from the tagged
     lyrics by line count across the working song's duration (the same
     proportional method the scene generator uses when no AI timestamps
     exist). Estimates only; the user can fine-tune the numbers. */
  const sectionRanges = useMemo(() => {
    const parsed = parseSections(lyrics);
    const dur = lastGenerated?.durationSec;
    if (parsed.length === 0 || !dur || !isFinite(dur) || dur <= 0) return null;
    const weights = parsed.map((s) =>
      Math.max(1, s.lyrics.split("\n").filter((l) => l.trim()).length),
    );
    const total = weights.reduce((a, b) => a + b, 0);
    let acc = 0;
    return parsed.map((s, i) => {
      const start = acc;
      acc += (weights[i]! / total) * dur;
      return { name: s.name, start, end: acc };
    });
  }, [lyrics, lastGenerated?.durationSec]);

  /* ── Phase B: session persistence (mirrors the song-and-video draft
     pattern: localStorage fast restore + /api/drafts server draft,
     debounced, scoped to this project) ── */
  const restoredRef = useRef(false);
  const suppressSaveUntilRef = useRef(0);
  const serverSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function applySession(s: LaneSession) {
    setCreateMode(s.createMode === "custom" ? "custom" : "simple");
    setPrompt(s.prompt ?? "");
    setStyle(s.style ?? "");
    setLaneTitle(s.title ?? "");
    setLyrics(s.lyrics ?? "");
    setShowLyrics(!!s.showLyrics);
    setInstrumental(!!s.instrumental);
    setVocalGender(s.vocalGender || "auto");
    setLengthSeconds(s.lengthSeconds || "60");
    setVariantCount(s.variantCount || "2");
    setActivePersonaId(s.personaId ?? null);
    setVoiceId(s.voiceId ?? null);
    setVoiceName(s.voiceName ?? null);
    setLastVariants(Array.isArray(s.variants) ? s.variants : []);
    setPickedLabel(s.pickedLabel || i18n.t("generateAudio.text"));
    if (s.pickedVersion) {
      const existing = ms.stems.find((st) => st.url === s.pickedVersion!.url);
      if (existing) {
        setLastGenerated(existing);
      } else {
        const stem = buildStem(
          s.pickedVersion.url,
          s.pickedVersion.storagePath,
          s.pickedVersion.name,
          s.pickedVersion.durationSec,
        );
        onChange({ ...settings, musicStudio: { ...ms, stems: [stem, ...ms.stems] } });
        setLastGenerated(stem);
      }
    }
  }

  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    let cancelled = false;
    (async () => {
      let session = loadLocalLaneSession(projectId ?? null);
      if (!session) {
        try {
          const token = await getAccessToken();
          session = await fetchServerLaneSession(token, projectId ?? null);
        } catch {
          /* server draft is best-effort */
        }
      }
      if (cancelled || !session) return;
      applySession(session);
      suppressSaveUntilRef.current = Date.now() + 2000;
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function currentSession(): LaneSession {
    return {
      projectId: projectId ?? null,
      createMode,
      prompt,
      style,
      title: laneTitle,
      lyrics,
      showLyrics,
      instrumental,
      vocalGender,
      lengthSeconds,
      variantCount,
      personaId: activePersonaId,
      voiceId,
      voiceName,
      pickedVersion: lastGenerated
        ? {
            url: lastGenerated.url,
            storagePath: lastGenerated.storagePath,
            name: lastGenerated.name,
            durationSec: lastGenerated.durationSec,
          }
        : null,
      variants: lastVariants,
      pickedLabel,
      timestamp: Date.now(),
    };
  }

  const sessionHasContent = !!(
    prompt.trim() || style.trim() || lyrics.trim() || laneTitle.trim() || lastGenerated
  );

  /* Auto-save to localStorage (fast, same-browser) */
  useEffect(() => {
    if (!restoredRef.current || !sessionHasContent) return;
    if (Date.now() < suppressSaveUntilRef.current) return;
    saveLocalLaneSession(currentSession());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createMode, prompt, style, laneTitle, lyrics, showLyrics, instrumental, vocalGender, lengthSeconds, variantCount, activePersonaId, voiceId, voiceName, lastGenerated, lastVariants, pickedLabel]);

  /* Auto-save to the server draft (debounced 30 s, cross-session) */
  useEffect(() => {
    if (!restoredRef.current || !sessionHasContent || !user) return;
    if (serverSaveTimer.current) clearTimeout(serverSaveTimer.current);
    serverSaveTimer.current = setTimeout(async () => {
      if (Date.now() < suppressSaveUntilRef.current) return;
      try {
        const token = await getAccessToken();
        await saveServerLaneSession(token, currentSession());
      } catch {
        /* silent — local draft still saved */
      }
    }, 30_000);
    return () => {
      if (serverSaveTimer.current) clearTimeout(serverSaveTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createMode, prompt, style, laneTitle, lyrics, showLyrics, instrumental, vocalGender, lengthSeconds, variantCount, activePersonaId, voiceId, voiceName, lastGenerated, lastVariants, pickedLabel, user]);

  /* ── Phase B: load personas (own + public templates) ── */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        const list = await fetchLanePersonas(token);
        if (!cancelled) setPersonas(list);
      } catch {
        /* personas are optional — the lane works without them */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Load the voice library for the singing-voice picker ── */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        const list = await fetchLaneVoices(token);
        if (!cancelled) setLaneVoices(list);
      } catch {
        /* voices are optional — fetchLaneVoices already swallows errors */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Re-fetch the voice library (a successful clone adds a voice to it). */
  async function reloadVoices(): Promise<LaneVoice[]> {
    try {
      const token = await getAccessToken();
      const list = await fetchLaneVoices(token);
      setLaneVoices(list);
      return list;
    } catch {
      return laneVoices;
    }
  }

  /* ── Clone a new voice into the library, then select it ──
     The sample rides the lane's established upload path (uploadStemFile →
     R2 public URL), because /api/clone-voice takes a sampleUrl it downloads
     server-side. Its 500 VB charge is server-side; confirmedFetch confirms
     it via the CREDIT_COSTS registry entry. The route now sells ONLY a real
     library voice: its success response carries the library voice id
     (`voice.libraryVoiceId`), which is matched against the fresh
     GET /api/voices list deterministically (name-matching remains as a
     fallback for older responses). When the provider path can't produce a
     library voice the route fails BEFORE charging (503 with an honest
     message, surfaced in the form's error line) — the old silent
     "openai-match" fallback, which charged full price for a profile that
     could never sing, no longer exists on this route. */
  async function handleCloneVoice() {
    if (cloning) return;
    if (!user) {
      toast({ title: t("generateAudio.signInFirstTitle"), description: t("generateAudio.signInCloneDesc"), variant: "destructive" });
      return;
    }
    const name = cloneName.trim();
    if (!name) { setCloneError(t("generateAudio.cloneNameFirst")); return; }
    if (!cloneFile) { setCloneError(t("generateAudio.clonePickFirst")); return; }
    if (!cloneConsent) { setCloneError(t("generateAudio.cloneConsentFirst")); return; }
    setCloning(true);
    setCloneError(null);
    try {
      /* Client-side duration pre-check so a too-short sample never reaches
         the paid call — the route re-validates (10s minimum) and refunds. */
      const durationSec = await readAudioDuration(cloneFile);
      if (durationSec !== undefined && durationSec < 10) {
        setCloneError(t("generateAudio.cloneTooShort", { seconds: Math.max(1, Math.round(durationSec)) }));
        return;
      }
      const up = await uploadStemFile(user.id, cloneFile);
      const res = await confirmedFetch("/api/clone-voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, sampleUrl: up.url }),
      });
      if (!res) return; /* user cancelled the credit confirmation */
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        voice?: { name?: string; source?: string; libraryVoiceId?: string };
      };
      if (!res.ok) {
        if (res.status === 402 || data.error === "out_of_credits") {
          setOutOfCredits(true);
          return;
        }
        throw new Error(apiThrowMessage(data, t("generateAudio.cloneFailedFallback")));
      }
      const list = await reloadVoices();
      setCloneOpen(false);
      setCloneName("");
      setCloneFile(null);
      setCloneConsent(false);
      const libraryVoiceId = data.voice?.libraryVoiceId;
      if (libraryVoiceId) {
        /* Deterministic: the response names the exact library voice. Select
           it even if the reloaded list lags a beat behind the provider. */
        const match = list.find((v) => v.voice_id === libraryVoiceId);
        setVoiceId(libraryVoiceId);
        setVoiceName(match?.name ?? data.voice?.name ?? name);
        toast({ title: t("generateAudio.voiceClonedTitle"), description: t("generateAudio.voiceClonedDesc", { name }) });
      } else if (data.voice?.source === "elevenlabs") {
        /* Older response without the id: match the server-set library name
           `bdv-<userId8>-<name>` in the fresh list. */
        const expectedName = `bdv-${user.id.slice(0, 8)}-${name}`.slice(0, 100);
        const match =
          list.find((v) => v.name === expectedName) ??
          list.find((v) => v.category === "cloned" && v.name.endsWith(name));
        if (match) {
          setVoiceId(match.voice_id);
          setVoiceName(match.name);
          toast({ title: t("generateAudio.voiceClonedTitle"), description: t("generateAudio.voiceClonedDesc", { name }) });
        } else {
          toast({ title: t("generateAudio.voiceClonedTitle"), description: t("generateAudio.voiceClonedLibraryDesc", { name }) });
        }
      } else {
        toast({
          title: t("generateAudio.voiceProfileSavedTitle"),
          description: t("generateAudio.voiceProfileSavedDesc", { name }),
        });
      }
    } catch (err) {
      setCloneError(plainErrorText(err, t("generateAudio.cloneFailedFallback")));
    } finally {
      setCloning(false);
    }
  }

  function applyPersona(p: LanePersona) {
    const s = p.settings ?? {};
    if (s.stylePrompt) {
      setStyle(s.stylePrompt);
      setPrompt(s.stylePrompt);
    }
    if (s.vocalGender) setVocalGender(s.vocalGender);
    if (typeof s.instrumental === "boolean") setInstrumental(s.instrumental);
    if (s.lengthSeconds) setLengthSeconds(s.lengthSeconds);
    // The persona's singing voice is part of its sound: applying the persona
    // loads its bound voice — or clears the picker when it carries none, so
    // a song never silently sings in a voice the persona doesn't hold.
    setVoiceId(s.voiceId ?? null);
    setVoiceName(s.voiceId ? (s.voiceName ?? null) : null);
    setActivePersonaId(p.id);
    toast({
      title: t("generateAudio.personaAppliedTitle", { name: p.name }),
      description: s.voiceId
        ? t("generateAudio.personaAppliedVoiceDesc", { name: s.voiceName ?? t("generateAudio.personaVoiceFallback") })
        : t("generateAudio.personaAppliedDesc"),
    });
  }

  async function handleSavePersona() {
    if (!formPrompt) {
      toast({ title: t("generateAudio.nothingToSaveTitle"), description: t("generateAudio.nothingToSaveDesc"), variant: "destructive" });
      return;
    }
    const name = personaName.trim() || effectiveTitle?.trim() || i18n.t("generateAudio.myPersona");
    setSavingPersona(true);
    try {
      const token = await getAccessToken();
      const persona = await createLanePersona(token, {
        name,
        gender: vocalGender === "male" || vocalGender === "female" ? vocalGender : "neutral",
        settings: {
          stylePrompt: formPrompt,
          vocalGender,
          instrumental,
          lengthSeconds,
          // Carry the currently picked singing voice into the persona.
          ...(voiceId ? { voiceId, voiceName: voiceName ?? undefined } : {}),
        },
      });
      setPersonas((prev) => [persona, ...prev.filter((p) => p.id !== persona.id)]);
      setActivePersonaId(persona.id);
      setShowPersonaSave(false);
      setPersonaName("");
      toast({ title: t("generateAudio.personaSavedTitle"), description: t("generateAudio.personaSavedDesc", { name: persona.name }) });
    } catch (err) {
      toast({ title: t("generateAudio.couldNotSavePersonaTitle"), description: plainErrorText(err, t("generateAudio.tryAgainMoment")), variant: "destructive" });
    } finally {
      setSavingPersona(false);
    }
  }

  async function handleDeletePersona() {
    const p = personas.find((x) => x.id === activePersonaId);
    if (!p) return;
    try {
      const token = await getAccessToken();
      await deleteLanePersona(token, p.id);
      setPersonas((prev) => prev.filter((x) => x.id !== p.id));
      setActivePersonaId(null);
      toast({ title: t("generateAudio.personaDeletedTitle"), description: t("generateAudio.personaDeletedDesc", { name: p.name }) });
    } catch (err) {
      toast({ title: t("generateAudio.couldNotDeletePersonaTitle"), description: plainErrorText(err, t("generateAudio.templatesCantDelete")), variant: "destructive" });
    }
  }

  function buildStem(url: string, storagePath: string, name: string, durationSec?: number): AudioStem {
    return {
      id: `stem-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name,
      type: "Full Song Mix",
      url,
      storagePath,
      fileType: "audio/mpeg",
      fileSize: 0,
      uploadedAt: new Date().toISOString(),
      durationSec,
      muted: false,
      solo: false,
      locked: false,
      volume: 100,
      pan: 0,
      trimStart: 0,
      trimEnd: 0,
      startTime: 0,
      effects: defaultStemEffects(),
      fxChain: [],
    };
  }

  /** Swap the working stem in place (keeps its slot at the top of the stems). */
  function swapWorkingStem(next: AudioStem) {
    if (!lastGenerated) return;
    onChange({
      ...settings,
      musicStudio: {
        ...ms,
        stems: [next, ...ms.stems.filter((s) => s.id !== lastGenerated.id)],
      },
    });
    setLastGenerated(next);
  }

  function handleApiError(err: unknown, fallback: string) {
    const msg = err instanceof Error ? err.message : fallback;
    if (msg === "out_of_credits") {
      setOutOfCredits(true);
      refreshProfile();
    } else {
      setError(msg);
    }
  }

  async function handleGenerate() {
    if (!formPrompt) {
      toast({
        title: createMode === "custom" ? t("generateAudio.describeStyleTitle") : t("generateAudio.addPromptTitle"),
        description: createMode === "custom"
          ? t("generateAudio.describeStyleDesc")
          : t("generateAudio.addPromptDesc"),
        variant: "destructive",
      });
      return;
    }
    setGenerating(true);
    setError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("generateAudio.signInGenerateError"));
      // Mirror the server's tiered pricing so the confirm dialog shows the real cost.
      const lenMs = Number(lengthSeconds) * 1000;
      const baseCost = lenMs <= 60_000 ? 400 : lenMs <= 180_000 ? 800 : 1200;
      const actualCost = baseCost * Number(variantCount);
      const resp = await generateMusicAudio(token, {
        prompt: formPrompt,
        lengthSeconds: Number(lengthSeconds),
        artistName,
        songTitle: effectiveTitle,
        artistVaultId,
        personaVoiceId: !instrumental && voiceId ? voiceId : undefined,
        lyrics: formLyrics,
        instrumental,
        vocalGender: vocalGender === "auto" ? undefined : vocalGender,
        variants: Number(variantCount),
      }, confirmedFetch, actualCost);
      if (!resp) return; // user cancelled the credit confirmation

      const variants = resp.variants?.length ? resp.variants : [{ url: resp.url, storagePath: resp.storagePath, label: i18n.t("generateAudio.text") }];
      setLastVariants(variants.map((v) => ({ url: v.url, storagePath: v.storagePath, label: v.label })));
      setPickedLabel(variants[0].label);

      const stem = buildStem(
        variants[0].url,
        variants[0].storagePath,
        effectiveTitle ? i18n.t("generateAudio.effectivetitleAIGenerated", { effectiveTitle: effectiveTitle }) : i18n.t("generateAudio.aiGeneratedAudio"),
        resp.durationMs / 1000,
      );

      /* Prepend so it becomes the fallback audio source (ms.stems[0]) used by the timeline. */
      onChange({ ...settings, musicStudio: { ...ms, stems: [stem, ...ms.stems] } });
      setLastGenerated(stem);
      setOpenPanel(null);
      setExtendStart(null);
      setStemsPhase("idle");
      setStemsNote(null);
      setRemasterPhase("idle");
      setRemasterNote(null);
      setCaptionsDone(false);
      refreshProfile();
      toast({
        title: t("generateAudio.audioGeneratedTitle"),
        description: resp.voiceSwapped && voiceId
          ? t("generateAudio.generatedSungDesc", { name: voiceName ?? t("generateAudio.yourPickedVoice") })
          : t("generateAudio.generatedDesc"),
      });
    } catch (err) {
      handleApiError(err, t("generateAudio.couldNotGenerate"));
    } finally {
      setGenerating(false);
    }
  }

  /* ── Version picking: the picked take becomes the lane's working song ── */
  function pickVariant(v: { url: string; storagePath: string; label: string }) {
    if (!lastGenerated || v.label === pickedLabel) return;
    const base = effectiveTitle ? i18n.t("generateAudio.effectivetitleAIGenerated", { effectiveTitle: effectiveTitle }) : i18n.t("generateAudio.aiGeneratedAudio");
    const stem = buildStem(v.url, v.storagePath, i18n.t("generateAudio.baseVersionLabel", { base: base, label: v.label }), lastGenerated.durationSec);
    swapWorkingStem(stem);
    setPickedLabel(v.label);
    setExtendStart(null);
    setCaptionsDone(false);
    toast({ title: t("generateAudio.versionPickedTitle", { label: v.label }), description: t("generateAudio.versionPickedDesc") });
  }

  /* ── Style Enhance (Custom mode) ──
     Polishes the rough style text via /api/improve-style — the music-side
     sibling of /api/improve-prompt (which is hard-wired to video scenes).
     Free, exactly like improve-prompt: no credit cost is registered for
     either endpoint, so confirmedFetch passes straight through. */
  async function handleEnhanceStyle() {
    const rough = style.trim();
    if (!rough) {
      toast({ title: t("generateAudio.writeStyleFirstTitle"), description: t("generateAudio.writeStyleFirstDesc"), variant: "destructive" });
      return;
    }
    if (styleEnhancing) return;
    setStyleEnhancing(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("generateAudio.signInEnhanceError"));
      const res = await confirmedFetch("/api/improve-style", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ style: rough }),
      });
      if (!res) return; // user cancelled (no confirm exists for a free call — defensive)
      const data = (await res.json().catch(() => ({}))) as { improvedStyle?: string; error?: string };
      if (!res.ok) throw new Error(apiThrowMessage(data, t("generateAudio.styleEnhanceFailedFallback")));
      const improved = (data.improvedStyle ?? "").trim();
      if (!improved || improved === rough) {
        toast({ title: t("generateAudio.alreadyPolishedTitle"), description: t("generateAudio.alreadyPolishedDesc") });
        return;
      }
      setEnhanceUndo({ prev: style, enhanced: improved });
      setStyle(improved);
      toast({ title: t("generateAudio.styleEnhancedTitle"), description: t("generateAudio.styleEnhancedDesc") });
    } catch (err) {
      toast({
        title: t("generateAudio.couldNotEnhanceTitle"),
        description: plainErrorText(err, t("generateAudio.styleEnhanceFailedRetry")),
        variant: "destructive",
      });
    } finally {
      setStyleEnhancing(false);
    }
  }

  /* ── Extend (shared by the working song and an uploaded track) ──
     Returns the extended stem, or null when the user cancels the credit
     confirmation. Throws on API failure — callers surface the error.
     `startSeconds` (optional) joins the continuation at that point in the
     track instead of the end; omitting it sends the exact pre-existing
     request and the result keeps the whole original. */
  async function extendStem(
    target: AudioStem,
    extendText: string,
    seconds: string,
    startSeconds?: number,
  ): Promise<AudioStem | null> {
    const token = await getAccessToken();
    if (!token) throw new Error(t("generateAudio.signInExtendError"));
    const lenMs = Number(seconds) * 1000;
    const cost = lenMs <= 60_000 ? 400 : lenMs <= 180_000 ? 800 : 1200;
    /* Only a real mid-track point is sent: 0/end/out-of-range all collapse
       to "no field", i.e. today's append behavior. */
    const fromSec =
      startSeconds != null && Number.isFinite(startSeconds) && startSeconds > 0 &&
      (target.durationSec == null || startSeconds < target.durationSec)
        ? startSeconds
        : undefined;
    const res = await confirmedFetch("/api/generate-music-audio/extend", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        originalAudioUrl: target.url,
        originalPrompt: formPrompt || target.name,
        extendPrompt: extendText,
        extendSeconds: Number(seconds),
        ...(fromSec != null ? { startSeconds: fromSec } : {}),
        lyrics: formLyrics,
        instrumental,
        vocalGender: vocalGender === "auto" ? undefined : vocalGender,
        songTitle: effectiveTitle,
        artistName,
      }),
      overrideCost: cost,
      overrideFeature: "Extend Song",
    });
    if (!res) return null; // user cancelled
    const data = await res.json();
    if (!res.ok) throw new Error(apiThrowMessage(data, t("generateAudio.extensionFailedFallback")));
    return {
      ...target,
      id: `stem-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: `${target.name} (Extended)`,
      url: data.url,
      storagePath: data.storagePath,
      /* Joined track = kept original (up to the join point) + the new
         section — the same shape the old append math used. */
      durationSec: (fromSec ?? target.durationSec ?? 0) + Number(seconds),
    };
  }

  async function handleExtend() {
    if (!lastGenerated || !extendPrompt.trim()) {
      toast({ title: t("generateAudio.describeExtensionTitle"), description: t("generateAudio.describeExtensionDesc"), variant: "destructive" });
      return;
    }
    setExtending(true);
    setError(null);
    try {
      const fromSec = extendStart ?? undefined;
      const extendedStem = await extendStem(lastGenerated, extendPrompt.trim(), extendSeconds, fromSec);
      if (!extendedStem) return; // user cancelled
      // Replace the stem with the extended version.
      onChange({ ...settings, musicStudio: { ...ms, stems: [extendedStem, ...ms.stems.filter((s) => s.id !== lastGenerated.id)] } });
      setLastGenerated(extendedStem);
      setLastVariants([]);
      setOpenPanel(null);
      setExtendPrompt("");
      setExtendStart(null);
      refreshProfile();
      toast({
        title: t("generateAudio.songExtendedTitle"),
        description: fromSec != null
          ? t("generateAudio.extendedAtDesc", { time: formatTime(fromSec) })
          : t("generateAudio.extendedEndDesc"),
      });
    } catch (err) {
      handleApiError(err, t("generateAudio.couldNotExtend"));
    } finally {
      setExtending(false);
    }
  }

  /* ── Upload-your-audio: pick a track, then Finish / Extend / Cover it ── */
  async function handleUploadPick(file: File | undefined) {
    if (!file) return;
    if (!user) {
      toast({ title: t("generateAudio.signInFirstTitle"), description: t("generateAudio.signInUploadDesc"), variant: "destructive" });
      return;
    }
    setUploading(true);
    setUploadError(null);
    try {
      const up = await uploadStemFile(user.id, file);
      const durationSec = await readAudioDuration(file);
      const stem = makeStem(file, up, "Full Song Mix", durationSec);
      onChange({ ...settings, musicStudio: { ...ms, stems: [stem, ...ms.stems] } });
      setUploadTrack({ stem, file });
      setUploadExtendOpen(false);
      setUploadExtendStart(null);
      toast({ title: t("generateAudio.trackUploadedTitle"), description: t("generateAudio.trackUploadedDesc") });
    } catch (err) {
      setUploadError(plainErrorText(err, t("generateAudio.uploadFailedFallback")));
    } finally {
      setUploading(false);
    }
  }

  function handleRemoveUpload() {
    if (!uploadTrack) return;
    const target = uploadTrack;
    onChange({ ...settings, musicStudio: { ...ms, stems: ms.stems.filter((s) => s.id !== target.stem.id) } });
    setUploadTrack(null);
    setUploadError(null);
    void removeStemFile(target.stem.storagePath);
  }

  async function handleFinishMySong() {
    if (!uploadTrack || finishing) return;
    setFinishing(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append("demo", uploadTrack.file);
      if (finishNotes.trim()) form.append("notes", finishNotes.trim());
      const res = await confirmedFetch("/api/finish-my-song/complete", {
        method: "POST",
        body: form,
        overrideCost: 400,
        overrideFeature: i18n.t("generateAudio.finishMySong"),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as {
        songUrl?: string; lyrics?: string; influenceNote?: string; error?: string; message?: string;
      };
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.songUrl) {
        throw new Error(apiThrowMessage(data, t("generateAudio.couldNotFinish")));
      }
      const stem = buildStem(data.songUrl, "", `${uploadTrack.stem.name} (Finished)`);
      onChange({ ...settings, musicStudio: { ...ms, stems: [stem, ...ms.stems] } });
      setLastGenerated(stem);
      setLastVariants([]);
      setPickedLabel(i18n.t("generateAudio.text"));
      setExtendStart(null);
      if (data.lyrics) {
        setLyrics(data.lyrics);
        setCreateMode("custom");
      }
      refreshProfile();
      toast({
        title: t("generateAudio.songFinishedTitle"),
        description: data.influenceNote || t("generateAudio.songFinishedDesc"),
      });
    } catch (err) {
      const msg = plainErrorText(err, t("generateAudio.couldNotFinish"));
      if (msg === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
      } else {
        setUploadError(msg);
      }
    } finally {
      setFinishing(false);
    }
  }

  async function handleUploadExtend() {
    if (!uploadTrack || !uploadExtendPrompt.trim()) {
      toast({ title: t("generateAudio.describeExtensionTitle"), description: t("generateAudio.describeExtensionDesc"), variant: "destructive" });
      return;
    }
    setUploadExtending(true);
    setUploadError(null);
    try {
      const fromSec = uploadExtendStart ?? undefined;
      const extendedStem = await extendStem(uploadTrack.stem, uploadExtendPrompt.trim(), uploadExtendSeconds, fromSec);
      if (!extendedStem) return; // user cancelled
      onChange({
        ...settings,
        musicStudio: { ...ms, stems: ms.stems.map((s) => (s.id === uploadTrack.stem.id ? extendedStem : s)) },
      });
      setUploadTrack({ stem: extendedStem, file: uploadTrack.file });
      setUploadExtendPrompt("");
      setUploadExtendStart(null);
      setUploadExtendOpen(false);
      refreshProfile();
      toast({
        title: t("generateAudio.trackExtendedTitle"),
        description: fromSec != null
          ? t("generateAudio.extendedAtDesc", { time: formatTime(fromSec) })
          : t("generateAudio.extendedEndDesc"),
      });
    } catch (err) {
      const msg = plainErrorText(err, t("generateAudio.couldNotExtend"));
      if (msg === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
      } else {
        setUploadError(msg);
      }
    } finally {
      setUploadExtending(false);
    }
  }

  /* ── Cover: the shared cover flow, result lands back here as a track ── */
  function handleCoverCreated(cover: CoverRecord) {
    const stem = buildStem(cover.audio_url, "", cover.title);
    onChange({ ...settings, musicStudio: { ...ms, stems: [stem, ...ms.stems] } });
    refreshProfile();
    toast({ title: t("generateAudio.coverAddedTitle"), description: t("generateAudio.coverAddedDesc", { title: cover.title }) });
  }

  /* ── Replace Section ── */
  async function handleReplaceSection() {
    if (!lastGenerated) return;
    const sections = sectionsFor(lyrics);
    const idx = Math.min(sectionIdx, sections.length - 1);
    const section = sections[idx];
    if (!section) return;
    setReplacing(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        title: lastGenerated.name,
        section: section.name,
        sectionIndex: idx,
        totalSections: sections.length,
        sectionLyrics: section.lyrics || undefined,
        styleTweak: replaceDirection.trim() || undefined,
        audioUrl: lastGenerated.url,
      };
      const s = Number(startSec);
      const e = Number(endSec);
      if (Number.isFinite(s) && s >= 0 && startSec !== "") body.startSec = s;
      if (Number.isFinite(e) && e > 0 && endSec !== "") body.endSec = e;

      const res = await confirmedFetch("/api/song-replace-section", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as {
        song?: { id: string; title: string; audio_url: string };
        error?: string; code?: string; message?: string;
      };
      if (res.status === 402 || data.error === "out_of_credits" || data.code === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.song) {
        throw new Error(apiThrowMessage(data, t("generateAudio.couldNotReplace")));
      }
      const stem = buildStem(data.song.audio_url, "", i18n.t("generateAudio.lastgeneratednameSectionReplaced", { lastGeneratedName: lastGenerated.name }), lastGenerated.durationSec);
      swapWorkingStem(stem);
      setLastVariants([]);
      setOpenPanel(null);
      setCaptionsDone(false);
      refreshProfile();
      toast({ title: t("generateAudio.sectionReplacedTitle"), description: t("generateAudio.sectionReplacedDesc", { name: section.name }) });
    } catch (err) {
      handleApiError(err, t("generateAudio.couldNotReplace"));
    } finally {
      setReplacing(false);
    }
  }

  /* ── Stems: split the working song, drop each stem on the tracks ── */
  async function handleStems() {
    if (!lastGenerated || stemsPhase === "loading" || stemsPhase === "splitting") return;
    stemsCancelRef.current = false;
    setStemsPhase("loading");
    setStemsNote(t("generateAudio.loadingSongNote"));
    setError(null);
    try {
      const songRes = await fetch(lastGenerated.url);
      if (!songRes.ok) throw new Error(t("generateAudio.couldNotLoadSplit"));
      const blob = await songRes.blob();
      const fileName = `${(effectiveTitle || "song").replace(/[^\w-]+/g, "-")}.mp3`;
      const form = new FormData();
      form.append("audio", new File([blob], fileName, { type: blob.type || "audio/mpeg" }));
      if (stemsPro) form.append("stems", "pro");

      const res = await confirmedFetch("/api/stems", { method: "POST", body: form });
      if (!res) { setStemsPhase("idle"); setStemsNote(null); return; } // user cancelled
      const start = (await res.json().catch(() => ({}))) as { jobId?: string; error?: string; message?: string };
      if (res.status === 402 || start.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        setStemsPhase("idle");
        setStemsNote(null);
        return;
      }
      if (!res.ok || !start.jobId) {
        throw new Error(apiThrowMessage(start, t("generateAudio.couldNotStartSplit")));
      }

      setStemsPhase("splitting");
      setStemsNote(stemsPro
        ? t("generateAudio.splittingProNote")
        : t("generateAudio.splittingNote"));
      const jobId = start.jobId;
      const deadline = Date.now() + 10 * 60 * 1000;
      let doneData: { stems?: Record<string, string | null> | null; durationSeconds?: number } | null = null;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 4000));
        if (stemsCancelRef.current) { setStemsPhase("idle"); setStemsNote(null); return; }
        let data: { status?: string; stems?: Record<string, string | null> | null; durationSeconds?: number; error?: string } | null = null;
        try {
          const pr = await fetch(`/api/stems/${jobId}`);
          data = (await pr.json().catch(() => null)) as { status?: string; stems?: Record<string, string | null> | null; durationSeconds?: number; error?: string } | null;
          if (!pr.ok) throw new Error(apiThrowMessage(data, t("generateAudio.stemSplitFailedFallback")));
        } catch (pollErr) {
          // Job-level failures stop the loop; transient network errors keep polling.
          if (pollErr instanceof Error && /failed|not found/i.test(pollErr.message)) throw pollErr;
          continue;
        }
        if (!data) continue;
        if (data.status === "done") { doneData = data; break; }
        if (data.status === "failed") throw new Error(apiThrowMessage(data, t("generateAudio.stemSplitRefunded")));
      }
      if (!doneData) throw new Error(t("generateAudio.splitSlowError"));

      const order: Array<{ key: string; label: string; type: string }> = [
        { key: "vocals", label: i18n.t("generateAudio.vocalsLabel"), type: i18n.t("generateAudio.leadVocals") },
        { key: "drums", label: i18n.t("generateAudio.drums"), type: i18n.t("generateAudio.drums") },
        { key: "bass", label: i18n.t("generateAudio.bass"), type: i18n.t("generateAudio.n808Bass") },
        { key: "other", label: i18n.t("generateAudio.other"), type: i18n.t("generateAudio.otherStem") },
        /* Pro tier only — the loop below skips keys the response doesn't
           carry, so classic 4-stem results are unaffected. */
        { key: "guitar", label: i18n.t("generateAudio.guitar"), type: i18n.t("generateAudio.guitar") },
        { key: "piano", label: i18n.t("generateAudio.piano"), type: i18n.t("generateAudio.piano") },
      ];
      const base = effectiveTitle ? i18n.t("generateAudio.effectivetitleAIGenerated", { effectiveTitle: effectiveTitle }) : i18n.t("generateAudio.aiGeneratedAudio");
      const newStems: AudioStem[] = [];
      for (const part of order) {
        const url = doneData.stems?.[part.key];
        if (!url) continue;
        const stem = buildStem(url, "", `${base} — ${part.label}`, doneData.durationSeconds);
        stem.type = part.type;
        newStems.push(stem);
      }
      if (newStems.length === 0) throw new Error(t("generateAudio.splitNoStemsError"));
      onChange({ ...settings, musicStudio: { ...ms, stems: [...newStems, ...ms.stems] } });
      setStemsPhase("done");
      setStemsNote(t("generateAudio.stemsAddedNote", { count: newStems.length }));
      refreshProfile();
      toast({ title: t("generateAudio.stemsReadyTitle"), description: stemsPro
        ? t("generateAudio.stemsReadyProDesc")
        : t("generateAudio.stemsReadyDesc") });
    } catch (err) {
      setStemsPhase("failed");
      setStemsNote(null);
      handleApiError(err, t("generateAudio.couldNotSplit"));
    }
  }

  /* ── Remaster: one-tap express mastering of the working song ──
     The same endpoint, preset default and charge as Audio Studio's Quick
     Master panel: POST /api/mastering (credit registry: "Mastering",
     400 Visual Bucs — the confirmedFetch dialog shows the cost before any
     charge). The working song is a URL, so it is fetched and re-uploaded
     as the audio file, exactly like handleStems does for /api/stems.
     Preset "streaming" is the Quick Master panel's own default
     (-14 LUFS · -1.0 dBTP) — the one parameter a one-tap honestly
     defaults. The mastered file swaps in as the working song. */
  async function handleRemaster() {
    if (!lastGenerated || remasterPhase === "loading" || remasterPhase === "mastering") return;
    remasterCancelRef.current = false;
    setRemasterPhase("loading");
    setRemasterNote(t("generateAudio.loadingSongNote"));
    setError(null);
    try {
      const songRes = await fetch(lastGenerated.url);
      if (!songRes.ok) throw new Error(t("generateAudio.couldNotLoadMaster"));
      const blob = await songRes.blob();
      const fileName = `${(effectiveTitle || "song").replace(/[^\w-]+/g, "-")}.mp3`;
      const form = new FormData();
      form.append("audio", new File([blob], fileName, { type: blob.type || "audio/mpeg" }));
      form.append("preset", "streaming");

      const res = await confirmedFetch("/api/mastering", { method: "POST", body: form });
      if (!res) { setRemasterPhase("idle"); setRemasterNote(null); return; } // user cancelled the credit confirmation
      const start = (await res.json().catch(() => ({}))) as { jobId?: string; error?: string; message?: string };
      if (res.status === 402 || start.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        setRemasterPhase("idle");
        setRemasterNote(null);
        return;
      }
      if (!res.ok || !start.jobId) {
        throw new Error(apiThrowMessage(start, t("generateAudio.couldNotStartMastering")));
      }

      setRemasterPhase("mastering");
      setRemasterNote(t("generateAudio.masteringNote"));
      const jobId = start.jobId;
      const deadline = Date.now() + 10 * 60 * 1000;
      let doneData: { wavUrl?: string | null; mp3Url?: string | null } | null = null;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000));
        if (remasterCancelRef.current) { setRemasterPhase("idle"); setRemasterNote(null); return; }
        let data: { status?: string; wavUrl?: string | null; mp3Url?: string | null; error?: string } | null = null;
        try {
          const pr = await fetch(`/api/mastering/${jobId}`);
          data = (await pr.json().catch(() => null)) as { status?: string; wavUrl?: string | null; mp3Url?: string | null; error?: string } | null;
          if (!pr.ok) throw new Error(apiThrowMessage(data, t("generateAudio.masteringFailedFallback")));
        } catch (pollErr) {
          // Job-level failures stop the loop; transient network errors keep polling.
          if (pollErr instanceof Error && /failed|not found/i.test(pollErr.message)) throw pollErr;
          continue;
        }
        if (!data) continue;
        if (data.status === "done") { doneData = data; break; }
        if (data.status === "failed") throw new Error(apiThrowMessage(data, t("generateAudio.masteringRefunded")));
      }
      if (!doneData) throw new Error(t("generateAudio.masteringSlowError"));

      const masteredUrl = doneData.mp3Url || doneData.wavUrl;
      if (!masteredUrl) throw new Error(t("generateAudio.masteringNoAudioError"));
      const stem = buildStem(masteredUrl, "", `${lastGenerated.name} (Remastered)`, lastGenerated.durationSec);
      swapWorkingStem(stem);
      setLastVariants([]);
      setRemasterPhase("done");
      setRemasterNote(t("generateAudio.remasteredNote"));
      refreshProfile();
      toast({ title: t("generateAudio.remasteredTitle"), description: t("generateAudio.remasteredDesc") });
    } catch (err) {
      setRemasterPhase("failed");
      setRemasterNote(null);
      handleApiError(err, t("generateAudio.couldNotRemaster"));
    }
  }

  /* ── Lyrics to Captions: time the lyrics, land them on the caption track ── */
  async function handleLyricsToCaptions() {
    if (!lastGenerated || captionsBusy) return;
    const text = lyrics.trim();
    if (!text) {
      setShowLyrics(true);
      toast({
        title: t("generateAudio.addLyricsFirstTitle"),
        description: t("generateAudio.addLyricsFirstDesc"),
        variant: "destructive",
      });
      return;
    }
    setCaptionsBusy(true);
    setError(null);
    try {
      const res = await confirmedFetch("/api/wave9a/lyrics/timing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        overrideCost: 50,
        overrideFeature: i18n.t("generateAudio.lyricsToTimeline"),
        body: JSON.stringify({
          lyrics: text,
          durationSec: Math.round(lastGenerated.durationSec ?? Number(lengthSeconds)),
          title: (effectiveTitle ?? "").trim(),
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json().catch(() => ({}))) as {
        lines?: Array<{ text: string; start: number; end: number }>;
        error?: string; message?: string;
      };
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !Array.isArray(data.lines) || data.lines.length === 0) {
        throw new Error(apiThrowMessage(data, t("generateAudio.couldNotTime")));
      }
      const newLines = data.lines.map((l, i) => ({
        id: `wave9a-${Date.now()}-${i}`,
        startSec: Number.isFinite(Number(l.start)) ? Number(l.start) : 0,
        endSec: Number.isFinite(Number(l.end)) ? Number(l.end) : 0,
        text: String(l.text).trim(),
      }));
      onChange({
        ...settings,
        captions: {
          ...settings.captions,
          lyricsText: text,
          lines: [...settings.captions.lines, ...newLines],
        },
      });
      setCaptionsDone(true);
      refreshProfile();
      toast({ title: t("generateAudio.lyricsOnTrackTitle"), description: t("generateAudio.lyricsOnTrackDesc", { count: newLines.length }) });
      onGoToCaptions?.();
    } catch (err) {
      handleApiError(err, t("generateAudio.couldNotTime"));
    } finally {
      setCaptionsBusy(false);
    }
  }

  const sections = sectionsFor(lyrics);
  const activeSection = sections[Math.min(sectionIdx, sections.length - 1)];
  const stemsBusy = stemsPhase === "loading" || stemsPhase === "splitting";
  const remasterBusy = remasterPhase === "loading" || remasterPhase === "mastering";

  const actionBtn = (active: boolean) =>
    `inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border text-[11px] font-bold transition-colors disabled:opacity-40 ${
      active
        ? "border-primary/50 bg-primary/10 text-primary"
        : "border-white/10 bg-white/[0.04] text-white/70 hover:text-white hover:border-white/25"
    }`;

  /* Insert a [Section] tag at the lyrics editor's cursor. */
  function insertSectionTag(tag: string) {
    const insert = `[${tag}]\n`;
    const el = lyricsRef.current;
    if (!el) {
      setLyrics((prev) => (prev && !prev.endsWith("\n") ? `${prev}\n${insert}` : `${prev}${insert}`));
      return;
    }
    const start = el.selectionStart ?? lyrics.length;
    const end = el.selectionEnd ?? lyrics.length;
    const before = lyrics.slice(0, start);
    const prefix = before && !before.endsWith("\n") ? "\n" : "";
    setLyrics(before + prefix + insert + lyrics.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = (before + prefix + insert).length;
      el.setSelectionRange(pos, pos);
    });
  }

  const presetRow = (
    <div className="flex flex-wrap gap-1.5">
      {STYLE_PRESETS.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => {
            setPrompt(s);
            setStyle(s);
          }}
          className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11px] text-white/60 hover:border-primary/40 hover:text-white transition"
        >
          {s}
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-4">
    <EditorCard title={t("generateAudio.cardTitle")} subtitle={t("generateAudio.cardSubtitle")} icon={<Music className="h-4 w-4" />}>
      <div className="space-y-4">
        {/* ── Simple ⇄ Custom ── */}
        <Field
          label={t("generateAudio.modeLabel")}
          hint={createMode === "custom" ? t("generateAudio.modeHintCustom") : t("generateAudio.modeHintSimple")}
        >
          <Segmented
            value={createMode}
            options={[
              { value: "simple", label: t("generateAudio.modeTurbo") },
              { value: "custom", label: t("generateAudio.modeAdvanced") },
            ]}
            onChange={(v) => setCreateMode(v === "custom" ? "custom" : "simple")}
          />
        </Field>

        {/* ── Persona picker ── */}
        {personas.length > 0 && (
          <Field label={t("generateAudio.personaLabel")} hint={t("generateAudio.personaHint")}>
            <div className="flex items-center gap-1.5">
              <select aria-label={t("generateAudio.personaAria")}
                value={activePersonaId ?? ""}
                onChange={(e) => {
                  const id = e.target.value;
                  if (!id) {
                    setActivePersonaId(null);
                    return;
                  }
                  const p = personas.find((x) => x.id === id);
                  if (p) applyPersona(p);
                }}
                className="min-w-0 flex-1 rounded-xl bg-black/40 border border-white/10 px-3.5 py-2.5 text-sm text-white outline-none focus:border-primary/50 transition-colors"
                style={{ colorScheme: "dark" }}
                data-testid="select-persona"
              >
                <option value="">{t("generateAudio.noPersona")}</option>
                {personas.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}{p.isPublic && p.userId !== user?.id ? t("generateAudio.templateSuffix") : ""}{p.settings?.voiceName ? t("generateAudio.voiceSuffix", { name: p.settings.voiceName }) : ""}
                  </option>
                ))}
              </select>
              {activePersonaId && (
                <button
                  type="button"
                  onClick={() => void handleDeletePersona()}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white/50 transition-colors hover:border-red-500/40 hover:text-red-300"
                  aria-label={t("generateAudio.deletePersona")}
                  title={t("generateAudio.deletePersona")}
                  data-testid="btn-delete-persona"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          </Field>
        )}

        {/* ── Singing voice picker ── */}
        <Field
          label={t("generateAudio.singingVoiceLabel")}
          hint={instrumental
            ? t("generateAudio.singingVoiceHintInstrumental")
            : t("generateAudio.singingVoiceHint")}
        >
          <div className="flex items-center gap-1.5">
            <Mic className="h-4 w-4 shrink-0 text-primary/70" />
            <select aria-label={t("generateAudio.singingVoiceLabel")}
              value={voiceId ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                if (!id) {
                  setVoiceId(null);
                  setVoiceName(null);
                  return;
                }
                const v = laneVoices.find((x) => x.voice_id === id);
                setVoiceId(id);
                setVoiceName(v?.name ?? voiceName ?? null);
              }}
              className="min-w-0 flex-1 rounded-xl bg-black/40 border border-white/10 px-3.5 py-2.5 text-sm text-white outline-none focus:border-primary/50 transition-colors"
              style={{ colorScheme: "dark" }}
              data-testid="select-persona-voice"
            >
              <option value="">{t("generateAudio.aiVoiceOption")}</option>
              {laneVoices.map((v) => (
                <option key={v.voice_id} value={v.voice_id}>
                  {v.name}{v.category === "cloned" ? t("generateAudio.cloneSuffix") : ""}
                </option>
              ))}
              {voiceId && !laneVoices.some((v) => v.voice_id === voiceId) && (
                <option value={voiceId}>{voiceName ?? t("generateAudio.personaVoiceFallback")}</option>
              )}
            </select>
            <button aria-expanded={cloneOpen}
              type="button"
              onClick={() => { setCloneOpen((v) => !v); setCloneError(null); }}
              className="flex h-10 shrink-0 items-center gap-1 rounded-xl border border-primary/30 bg-primary/[0.08] px-3 text-xs font-black text-primary transition hover:bg-primary/[0.16]"
              title={t("generateAudio.cloneTitle")}
              data-testid="btn-clone-voice-open"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("generateAudio.cloneButton")}
            </button>
          </div>
          {voiceId && !instrumental && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-white/50">
              {t("generateAudio.voicePickedNote", { name: voiceName ?? t("generateAudio.pickedVoiceFallback") })}
            </p>
          )}
          {cloneOpen && (
            <div className="mt-3 space-y-3 rounded-xl border border-white/10 bg-black/30 p-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-white/50">{t("generateAudio.cloneHeading")}</p>
              <TextInput
                value={cloneName}
                onChange={setCloneName}
                placeholder={t("generateAudio.cloneNamePlaceholder")}
                testId="input-clone-voice-name"
              />
              <input aria-label={t("generateAudio.cloneSampleAria")}
                ref={cloneInputRef}
                type="file"
                accept="audio/*"
                className="hidden"
                data-testid="input-clone-voice-file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) { setCloneFile(f); setCloneError(null); }
                }}
              />
              <button
                type="button"
                onClick={() => cloneInputRef.current?.click()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 bg-white/[0.03] px-3 py-2.5 text-xs font-bold text-white/70 transition hover:border-primary/40 hover:text-white"
                data-testid="btn-clone-voice-pick"
              >
                <Upload className="h-4 w-4 shrink-0 text-primary/80" />
                <span className="min-w-0 truncate">{cloneFile ? cloneFile.name : t("generateAudio.chooseVoiceRecording")}</span>
              </button>
              <p className="text-[11px] leading-relaxed text-white/50">
                {t("generateAudio.cloneGuidance")}
              </p>
              <label className="flex cursor-pointer items-start gap-2 text-[11px] leading-relaxed text-white/60">
                <input
                  type="checkbox"
                  checked={cloneConsent}
                  onChange={(e) => setCloneConsent(e.target.checked)}
                  className="mt-px h-3.5 w-3.5 shrink-0 accent-primary"
                  data-testid="check-clone-voice-consent"
                />
                <span>{t("generateAudio.cloneConsent")}</span>
              </label>
              {cloneError && (
                <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-red-300">
                  <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
                  <span>{cloneError}</span>
                </p>
              )}
              <button
                type="button"
                onClick={() => void handleCloneVoice()}
                disabled={cloning || !cloneName.trim() || !cloneFile || !cloneConsent}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary px-3 py-2.5 text-xs font-black text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
                data-testid="btn-clone-voice-submit"
              >
                {cloning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mic className="h-3.5 w-3.5" />}
                {cloning ? t("generateAudio.cloningLabel") : t("generateAudio.cloneSubmit")}
              </button>
              <p className="text-[11px] leading-relaxed text-white/50">
                {t("generateAudio.cloneSavedNote")}
              </p>
            </div>
          )}
        </Field>

        {createMode === "simple" ? (
          <>
            <Field label={t("generateAudio.musicPromptLabel")} hint={t("generateAudio.musicPromptHint")}>
              <TextInput
                value={prompt}
                onChange={setPrompt}
                placeholder={t("generateAudio.musicPromptPlaceholder")}
                testId="input-generate-audio-prompt"
              />
            </Field>
            {presetRow}
          </>
        ) : (
          <>
            <Field label={t("generateAudio.songTitleLabel")}>
              <TextInput
                value={laneTitle}
                onChange={setLaneTitle}
                placeholder={t("generateAudio.songTitlePlaceholder")}
                testId="input-lane-title"
              />
            </Field>
            <Field label={t("generateAudio.styleLabel")} hint={t("generateAudio.styleHint")}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <TextInput
                    value={style}
                    onChange={setStyle}
                    placeholder={t("generateAudio.stylePlaceholder")}
                    testId="input-lane-style"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleEnhanceStyle()}
                  disabled={styleEnhancing || !style.trim()}
                  className="flex h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/[0.08] px-3 text-xs font-black text-primary transition hover:bg-primary/[0.16] disabled:cursor-not-allowed disabled:opacity-40"
                  title={t("generateAudio.enhanceTitle")}
                  data-testid="btn-enhance-style"
                >
                  {styleEnhancing
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <Wand2 className="h-3.5 w-3.5" />}
                  {styleEnhancing ? t("generateAudio.polishing") : t("generateAudio.styleEnhance")}
                </button>
              </div>
              {enhanceUndo && style === enhanceUndo.enhanced && (
                <button
                  type="button"
                  onClick={() => {
                    setStyle(enhanceUndo.prev);
                    setEnhanceUndo(null);
                  }}
                  className="mt-1.5 text-[11px] font-bold text-primary hover:underline"
                  data-testid="btn-enhance-style-undo"
                >
                  {t("generateAudio.enhanceUndoLabel")}
                </button>
              )}
            </Field>
            {presetRow}
          </>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label={t("generateAudio.lengthLabel")}>
            <Segmented value={lengthSeconds} options={LENGTH_OPTIONS} onChange={setLengthSeconds} />
          </Field>
          <Field label={t("generateAudio.vocalsLabel")} hint={instrumental ? t("generateAudio.vocalsOffHint") : undefined}>
            <Segmented value={vocalGender} options={VOCAL_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))} onChange={setVocalGender} />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t("generateAudio.takesLabel")} hint={t("generateAudio.takesHint")}>
            <Segmented value={variantCount} options={VARIANT_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))} onChange={setVariantCount} />
          </Field>
          <Field label={t("generateAudio.instrumentalLabel")}>
            <button
              type="button"
              role="switch"
              aria-checked={instrumental}
              onClick={() => setInstrumental(!instrumental)}
              className={`relative h-6 w-11 rounded-full transition bdv-touch-switch ${instrumental ? "bg-primary" : "bg-white/15"}`}
            >
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${instrumental ? "left-[22px]" : "left-0.5"}`} />
            </button>
          </Field>
        </div>

        {/* Lyrics — full editor in Custom mode; collapsible in Simple */}
        {createMode === "custom" ? (
          <Field label={t("generateAudio.yourLyricsLabel")} hint={t("generateAudio.lyricsHintCustom")}>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {SECTION_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => insertSectionTag(tag)}
                  className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11px] font-bold text-white/60 hover:border-primary/40 hover:text-white transition"
                  data-testid={`btn-tag-${tag.replace(/\s+/g, "-").toLowerCase()}`}
                >
                  [{tag}]
                </button>
              ))}
            </div>
            <textarea aria-label={t("generateAudio.yourLyricsLabel")}
              ref={lyricsRef}
              value={lyrics}
              onChange={(e) => setLyrics(e.target.value)}
              placeholder={t("generateAudio.lyricsPlaceholder")}
              rows={8}
              className="w-full rounded-xl bg-white/[0.04] border-white/[0.08] text-white placeholder:text-white/50 text-sm p-3 focus:border-primary/50 focus:outline-none resize-y"
              data-testid="input-generate-audio-lyrics"
            />
          </Field>
        ) : (
          <div>
            <button aria-expanded={showLyrics}
              type="button"
              onClick={() => setShowLyrics(!showLyrics)}
              className="text-xs font-bold text-primary hover:underline"
            >
              {showLyrics ? t("generateAudio.hideLyrics") : t("generateAudio.addLyrics")}
            </button>
            {showLyrics && (
              <div className="mt-2">
                <Field label={t("generateAudio.yourLyricsLabel")} hint={t("generateAudio.lyricsHintSimple")}>
                  <textarea aria-label={t("generateAudio.yourLyricsLabel")}
                    ref={lyricsRef}
                    value={lyrics}
                    onChange={(e) => setLyrics(e.target.value)}
                    placeholder={t("generateAudio.lyricsPlaceholder")}
                    rows={6}
                    className="w-full rounded-xl bg-white/[0.04] border-white/[0.08] text-white placeholder:text-white/50 text-sm p-3 focus:border-primary/50 focus:outline-none resize-y"
                    data-testid="input-generate-audio-lyrics"
                  />
                </Field>
              </div>
            )}
          </div>
        )}

        {outOfCredits && <OutOfCredits />}

        {error && (
          <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/[0.08] border border-red-500/25">
            <AlertCircle className="h-3.5 w-3.5 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-[11px] text-red-200/90 leading-relaxed">{error}</p>
          </div>
        )}

        <Button
          onClick={handleGenerate}
          disabled={generating || outOfCredits}
          className="w-full h-11 text-sm font-black bg-primary text-black hover:bg-primary/90"
          data-testid="btn-generate-real-audio"
        >
          {generating ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {t("generateAudio.generatingAudio")}</> : <><Sparkles className="h-4 w-4 mr-2" /> {t("generateAudio.generateAudioButton")}</>}
        </Button>

        {lastGenerated && !generating && (
          <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              <p className="text-xs font-black text-emerald-300">{lastGenerated.name}</p>
            </div>

            {/* ── Version A / Version B cards ── */}
            {lastVariants.length > 1 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {lastVariants.map((v) => {
                  const picked = v.label === pickedLabel;
                  return (
                    <div
                      key={v.label}
                      className={`rounded-xl border p-3 space-y-2 ${picked ? "border-primary/50 bg-primary/[0.06]" : "border-white/10 bg-black/30"}`}
                      data-testid={`version-card-${v.label}`}
                    >
                      <div className="flex items-center gap-2">
                        <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-black ${picked ? "bg-primary text-black" : "bg-primary/20 text-primary"}`}>
                          {v.label}
                        </span>
                        <p className="text-xs font-black text-white">{t("generateAudio.versionLabel", { label: v.label })}</p>
                        <span className="ml-auto text-[10px] font-mono text-white/50 tabular-nums">{formatTime(lastGenerated.durationSec)}</span>
                      </div>
                      <VersionWaveform seedKey={v.label + v.url} active={picked} />
                      <audio controls src={v.url} className="w-full h-8" data-testid={`version-player-${v.label}`} />
                      {picked ? (
                        <p className="flex items-center gap-1.5 text-[11px] font-bold text-primary">
                          <Check className="h-3.5 w-3.5" /> {t("generateAudio.workingSongNote")}
                        </p>
                      ) : (
                        <button
                          type="button"
                          onClick={() => pickVariant(v)}
                          className="w-full h-8 rounded-lg bg-primary text-black text-[11px] font-black hover:bg-primary/90 transition-colors"
                          data-testid={`btn-pick-version-${v.label}`}
                        >
                          {t("generateAudio.pickThisOne")}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <audio controls src={lastGenerated.url} className="w-full" data-testid="audio-generate-real-preview" />
            )}

            {/* ── Working-song action row ── */}
            <div className="flex flex-wrap gap-1.5" data-testid="song-action-row">
              <button aria-expanded={openPanel === "extend"}
                type="button"
                onClick={() => setOpenPanel(openPanel === "extend" ? null : "extend")}
                className={actionBtn(openPanel === "extend")}
                data-testid="btn-action-extend"
              >
                <ChevronsRight className="h-3.5 w-3.5" /> {t("generateAudio.actionExtend")}
              </button>
              <button
                type="button"
                onClick={() => lastGenerated && setCoverSource({
                  title: effectiveTitle?.trim() || lastGenerated.name,
                  audioUrl: lastGenerated.url,
                  artistName,
                })}
                className={actionBtn(false)}
                data-testid="btn-action-cover"
              >
                <Disc3 className="h-3.5 w-3.5" /> {t("generateAudio.actionCover")}
              </button>
              <button aria-expanded={openPanel === "replace"}
                type="button"
                onClick={() => setOpenPanel(openPanel === "replace" ? null : "replace")}
                className={actionBtn(openPanel === "replace")}
                data-testid="btn-action-replace"
              >
                <Scissors className="h-3.5 w-3.5" /> {t("generateAudio.actionReplace")}
              </button>
              <button
                type="button"
                onClick={() => void handleStems()}
                disabled={stemsBusy}
                className={actionBtn(stemsPhase === "done")}
                data-testid="btn-action-stems"
              >
                {stemsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />} {t("generateAudio.actionStems")}
              </button>
              <button aria-pressed={stemsPro}
                type="button"
                onClick={() => setStemsPro((v) => !v)}
                disabled={stemsBusy}
                className={actionBtn(stemsPro)}
                data-testid="btn-toggle-pro-stems"
                title={t("generateAudio.proStemsTitle")}
              >
                <Sparkles className="h-3.5 w-3.5" /> {t("generateAudio.actionProStems")}
              </button>
              <button
                type="button"
                onClick={() => void handleRemaster()}
                disabled={remasterBusy}
                className={actionBtn(remasterPhase === "done")}
                data-testid="btn-action-remaster"
              >
                {remasterBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />} {t("generateAudio.actionRemaster")}
              </button>
              <button
                type="button"
                onClick={() => void handleLyricsToCaptions()}
                disabled={captionsBusy}
                className={actionBtn(captionsDone)}
                data-testid="btn-action-captions"
              >
                {captionsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />} {t("generateAudio.actionCaptions")}
              </button>
              <button aria-expanded={showPersonaSave}
                type="button"
                onClick={() => setShowPersonaSave((v) => !v)}
                className={actionBtn(showPersonaSave)}
                data-testid="btn-action-persona"
              >
                <Save className="h-3.5 w-3.5" /> {t("generateAudio.actionPersona")}
              </button>
            </div>

            {/* ── Save as Persona form ── */}
            {showPersonaSave && (
              <div className="space-y-2 rounded-xl border border-white/[0.07] bg-black/30 p-3">
                <Field label={t("generateAudio.personaNameLabel")} hint={t("generateAudio.personaNameHint")}>
                  <TextInput
                    value={personaName}
                    onChange={setPersonaName}
                    placeholder={effectiveTitle ? t("generateAudio.personaNamePlaceholderNamed", { title: effectiveTitle }) : t("generateAudio.personaNamePlaceholder")}
                    testId="input-persona-name"
                  />
                </Field>
                <Button
                  onClick={() => void handleSavePersona()}
                  disabled={savingPersona}
                  className="w-full h-9 text-xs font-black bg-primary text-black hover:bg-primary/90"
                  data-testid="btn-save-persona"
                >
                  {savingPersona ? <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> {t("generateAudio.savingLabel")}</> : <><Save className="h-3.5 w-3.5 mr-2" /> {t("generateAudio.savePersonaButton")}</>}
                </Button>
              </div>
            )}

            {stemsNote && (
              <p className={`text-[11px] leading-relaxed ${stemsPhase === "failed" ? "text-red-300" : stemsPhase === "done" ? "text-emerald-300" : "text-white/50"}`}>
                {stemsNote}
              </p>
            )}
            {stemsPro && !stemsNote && (
              <p className="text-[11px] leading-relaxed text-white/50">
                {t("generateAudio.proStemsNote")}
              </p>
            )}
            {remasterNote && (
              <p className={`text-[11px] leading-relaxed ${remasterPhase === "failed" ? "text-red-300" : remasterPhase === "done" ? "text-emerald-300" : "text-white/50"}`}>
                {remasterNote}
              </p>
            )}
            {captionsDone && (
              <p className="text-[11px] text-emerald-300">{t("generateAudio.captionsDoneNote")}</p>
            )}

            {/* ── Extend panel ── */}
            {openPanel === "extend" && (
              <div className="space-y-3 rounded-xl border border-white/[0.07] bg-black/30 p-3">
                <Field label={t("generateAudio.whatToAddLabel")} hint={t("generateAudio.whatToAddHint")}>
                  <TextInput
                    value={extendPrompt}
                    onChange={setExtendPrompt}
                    placeholder={t("generateAudio.extendPromptPlaceholder")}
                    testId="input-extend-prompt"
                  />
                </Field>
                <Field label={t("generateAudio.extensionLengthLabel")}>
                  <Segmented
                    value={extendSeconds}
                    options={[
                      { value: "15", label: "15s" },
                      { value: "30", label: "30s" },
                      { value: "60", label: "60s" },
                    ]}
                    onChange={setExtendSeconds}
                  />
                </Field>
                {lastGenerated.durationSec != null && lastGenerated.durationSec > 10 && (
                  <ExtendStartField
                    durationSec={lastGenerated.durationSec}
                    value={extendStart}
                    onChange={setExtendStart}
                    testId="input-extend-start"
                  />
                )}
                <Button
                  onClick={handleExtend}
                  disabled={extending}
                  className="w-full h-10 text-sm font-black bg-primary text-black hover:bg-primary/90"
                >
                  {extending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {t("generateAudio.extendingLabel")}</> : t("generateAudio.extendSongButton")}
                </Button>
                <p className="text-[11px] text-white/50">
                  {extendStart != null && lastGenerated.durationSec != null && extendStart < lastGenerated.durationSec
                    ? t("generateAudio.extendNoteAt", { time: formatTime(extendStart) })
                    : t("generateAudio.extendNoteEnd")}
                </p>
              </div>
            )}

            {/* ── Replace Section panel ── */}
            {openPanel === "replace" && (
              <div className="space-y-3 rounded-xl border border-white/[0.07] bg-black/30 p-3">
                <Field label={t("generateAudio.sectionToRedoLabel")}>
                  <select aria-label={t("generateAudio.sectionToRedoLabel")}
                    value={Math.min(sectionIdx, sections.length - 1)}
                    onChange={(e) => {
                      const idx = Number(e.target.value);
                      setSectionIdx(idx);
                      const r = sectionRanges?.[idx];
                      if (r) {
                        setStartSec(String(Math.round(r.start)));
                        setEndSec(String(Math.round(r.end)));
                      }
                    }}
                    disabled={replacing}
                    className="w-full rounded-xl bg-black/40 border border-white/10 px-3.5 py-2.5 text-sm text-white outline-none focus:border-primary/50 transition-colors"
                    style={{ colorScheme: "dark" }}
                    data-testid="select-replace-section"
                  >
                    {sections.map((s, i) => (
                      <option key={`${s.name}-${i}`} value={i}>
                        [{s.name}]{sectionRanges?.[i] ? ` · ${formatTime(sectionRanges[i]!.start)}–${formatTime(sectionRanges[i]!.end)}` : ""}
                      </option>
                    ))}
                  </select>
                </Field>
                {sectionRanges && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap gap-1.5" data-testid="replace-section-marks">
                      {sectionRanges.map((r, i) => {
                        const active = i === Math.min(sectionIdx, sections.length - 1);
                        return (
                          <button aria-pressed={active}
                            key={`${r.name}-${i}`}
                            type="button"
                            disabled={replacing}
                            onClick={() => {
                              setSectionIdx(i);
                              setStartSec(String(Math.round(r.start)));
                              setEndSec(String(Math.round(r.end)));
                              setShowTiming(true);
                            }}
                            className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-40 ${
                              active
                                ? "border-primary/50 bg-primary/10 text-primary"
                                : "border-white/10 bg-white/[0.03] text-white/60 hover:border-primary/40 hover:text-white"
                            }`}
                          >
                            [{r.name}] {formatTime(r.start)}–{formatTime(r.end)}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[11px] text-white/50">
                      {t("generateAudio.sectionTimesNote")}
                    </p>
                  </div>
                )}
                {activeSection?.lyrics ? (
                  <p className="text-[11px] text-white/50 leading-relaxed rounded-lg border border-white/[0.07] bg-black/30 p-2.5 max-h-24 overflow-y-auto whitespace-pre-wrap">
                    {activeSection.lyrics}
                  </p>
                ) : (
                  <p className="text-[11px] text-white/50">
                    {t("generateAudio.sectionsByPositionNote")}
                  </p>
                )}
                <Field label={t("generateAudio.newDirectionLabel")} hint={t("generateAudio.newDirectionHint")}>
                  <TextInput
                    value={replaceDirection}
                    onChange={setReplaceDirection}
                    placeholder={t("generateAudio.replaceDirectionPlaceholder")}
                    testId="input-replace-direction"
                  />
                </Field>
                <button aria-expanded={showTiming}
                  type="button"
                  onClick={() => setShowTiming((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-white/50 hover:text-white transition-colors"
                >
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showTiming ? "rotate-180" : ""}`} />
                  {t("generateAudio.fineTuneTiming")}
                </button>
                {showTiming && (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t("generateAudio.startSecLabel")}>
                      <TextInput value={startSec} onChange={setStartSec} placeholder="0" testId="input-replace-start" />
                    </Field>
                    <Field label={t("generateAudio.endSecLabel")}>
                      <TextInput value={endSec} onChange={setEndSec} placeholder="30" testId="input-replace-end" />
                    </Field>
                  </div>
                )}
                <Button
                  onClick={handleReplaceSection}
                  disabled={replacing}
                  className="w-full h-10 text-sm font-black bg-primary text-black hover:bg-primary/90"
                  data-testid="btn-replace-section"
                >
                  {replacing ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {t("generateAudio.replacingLabel")}</> : <><Scissors className="h-4 w-4 mr-2" /> {t("generateAudio.replaceSectionButton")}</>}
                </Button>
                <p className="text-[11px] text-white/50">
                  {t("generateAudio.replaceNote")}
                </p>
              </div>
            )}

            <PublishToShowcase
              mediaType="song"
              mediaUrl={lastGenerated.url}
              defaultTitle={lastGenerated.name}
            />
            <a
              href="/video-editor?tab=lyric-video"
              className="inline-flex items-center gap-2 text-xs font-bold text-primary hover:underline"
            >
              {t("generateAudio.lyricVideoLink")}
            </a>
          </div>
        )}

        {/* Cover flow — shared modal, result chained back into the tracks */}
        <CoverSongModal
          open={coverSource !== null}
          onClose={() => setCoverSource(null)}
          source={coverSource}
          initialLyrics={lyrics}
          initialTitle={coverSource?.title ?? ""}
          onCoverCreated={handleCoverCreated}
        />
      </div>
    </EditorCard>

    {/* ── Upload-your-audio: Finish / Extend / Cover your own track ── */}
    <EditorCard title={t("generateAudio.uploadCardTitle")} subtitle={t("generateAudio.uploadCardSubtitle")} icon={<Upload className="h-4 w-4" />}>
      <div className="space-y-4">
        <input aria-label={t("generateAudio.uploadTrackAria")}
          ref={uploadInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.ogg,.oga,.flac,.aac,.opus,.webm"
          className="hidden"
          onChange={(e) => {
            void handleUploadPick(e.target.files?.[0]);
            e.target.value = "";
          }}
          data-testid="input-upload-track"
        />

        {uploadError && (
          <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/[0.08] border border-red-500/25">
            <AlertCircle className="h-3.5 w-3.5 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-[11px] text-red-200/90 leading-relaxed">{uploadError}</p>
          </div>
        )}

        {!uploadTrack ? (
          <div>
            <button
              type="button"
              onClick={() => uploadInputRef.current?.click()}
              disabled={uploading}
              className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-white/15 bg-white/[0.03] px-4 py-6 text-center transition hover:border-primary/40 disabled:opacity-50"
              data-testid="btn-upload-track"
            >
              {uploading
                ? <Loader2 className="h-6 w-6 animate-spin text-primary" />
                : <Upload className="h-6 w-6 text-primary" />}
              <span className="text-sm font-black text-white">{uploading ? t("generateAudio.uploadingLabel") : t("generateAudio.uploadYourAudio")}</span>
              <span className="text-[11px] leading-relaxed text-white/50">
                {t("generateAudio.uploadFormatsNote")}
              </span>
            </button>
            <p className="mt-2 text-[11px] text-white/50">
              {t("generateAudio.uploadFreeNote")}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Music className="h-4 w-4 shrink-0 text-primary" />
              <p className="min-w-0 flex-1 truncate text-xs font-black text-white">{uploadTrack.stem.name}</p>
              <span className="text-[10px] font-mono tabular-nums text-white/50">{formatTime(uploadTrack.stem.durationSec)}</span>
              <button
                type="button"
                onClick={handleRemoveUpload}
                className="shrink-0 text-white/50 transition-colors hover:text-white"
                aria-label={t("generateAudio.removeUploadAria")}
                data-testid="btn-upload-remove"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <audio controls src={uploadTrack.stem.url} className="w-full" data-testid="audio-upload-preview" />

            <Field label={t("generateAudio.whatsMissingLabel")} hint={t("generateAudio.whatsMissingHint")}>
              <TextInput
                value={finishNotes}
                onChange={setFinishNotes}
                placeholder={t("generateAudio.finishNotesPlaceholder")}
                testId="input-finish-notes"
              />
            </Field>

            <div className="flex flex-wrap gap-1.5">
              <Button
                onClick={() => void handleFinishMySong()}
                disabled={finishing}
                className="h-9 px-3 text-[11px] font-black bg-primary text-black hover:bg-primary/90"
                data-testid="btn-finish-my-song"
              >
                {finishing
                  ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> {t("generateAudio.finishingLabel")}</>
                  : <><Wand2 className="h-3.5 w-3.5 mr-1.5" /> {t("generateAudio.finishMySongButton")}</>}
              </Button>
              <button aria-expanded={uploadExtendOpen}
                type="button"
                onClick={() => setUploadExtendOpen((v) => !v)}
                className={actionBtn(uploadExtendOpen)}
                data-testid="btn-upload-extend"
              >
                <ChevronsRight className="h-3.5 w-3.5" /> {t("generateAudio.actionExtend")}
              </button>
              <button
                type="button"
                onClick={() => setCoverSource({
                  title: uploadTrack.stem.name,
                  audioUrl: uploadTrack.stem.url,
                  artistName,
                })}
                className={actionBtn(false)}
                data-testid="btn-upload-cover"
              >
                <Disc3 className="h-3.5 w-3.5" /> {t("generateAudio.actionCover")}
              </button>
            </div>

            {uploadExtendOpen && (
              <div className="space-y-3 rounded-xl border border-white/[0.07] bg-black/30 p-3">
                <Field label={t("generateAudio.whatToAddLabel")} hint={t("generateAudio.whatToAddHint")}>
                  <TextInput
                    value={uploadExtendPrompt}
                    onChange={setUploadExtendPrompt}
                    placeholder={t("generateAudio.extendPromptPlaceholder")}
                    testId="input-upload-extend-prompt"
                  />
                </Field>
                <Field label={t("generateAudio.extensionLengthLabel")}>
                  <Segmented
                    value={uploadExtendSeconds}
                    options={[
                      { value: "15", label: "15s" },
                      { value: "30", label: "30s" },
                      { value: "60", label: "60s" },
                    ]}
                    onChange={setUploadExtendSeconds}
                  />
                </Field>
                {uploadTrack.stem.durationSec != null && uploadTrack.stem.durationSec > 10 && (
                  <ExtendStartField
                    durationSec={uploadTrack.stem.durationSec}
                    value={uploadExtendStart}
                    onChange={setUploadExtendStart}
                    testId="input-upload-extend-start"
                  />
                )}
                <Button
                  onClick={() => void handleUploadExtend()}
                  disabled={uploadExtending}
                  className="w-full h-10 text-sm font-black bg-primary text-black hover:bg-primary/90"
                  data-testid="btn-upload-extend-run"
                >
                  {uploadExtending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {t("generateAudio.extendingLabel")}</> : t("generateAudio.extendTrackButton")}
                </Button>
                <p className="text-[11px] text-white/50">
                  {uploadExtendStart != null && uploadTrack.stem.durationSec != null && uploadExtendStart < uploadTrack.stem.durationSec
                    ? t("generateAudio.extendNoteAt", { time: formatTime(uploadExtendStart) })
                    : t("generateAudio.extendNoteEnd")}
                </p>
              </div>
            )}

            <p className="text-[11px] leading-relaxed text-white/50">
              {t("generateAudio.finishNote")}
            </p>
          </div>
        )}
      </div>
    </EditorCard>
    </div>
  );
}
