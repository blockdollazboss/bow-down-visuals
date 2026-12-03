import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { Mic, Upload, Loader2, Square, Music2, Share2, Wand2, Image as ImageIcon, Scissors, Check, RefreshCw, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useHubProject, type HubAsset } from "@/lib/hub-project";
import { notifyQualifyingMoment } from "@/lib/feedback-prompt";
import { AssetHandoffs } from "@/components/hub/AssetHandoffs";
import { OutOfCredits } from "@/components/OutOfCredits";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { downloadMidi } from "@/lib/midi-export";
import { getCreditCost } from "@/lib/credit-costs";
import i18n from "@/lib/i18n";

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const HUM_PRICE = getCreditCost("/api/hum-to-song")?.cost ?? 500;
const MAX_HUM_SECONDS = 65;

interface MelodyNote {
  midi: number;
  startSec: number;
  durationSec: number;
}

interface MelodyAnalysis {
  durationSec: number;
  tempoBpm: number | null;
  keyEstimate: string | null;
  pitchConfidence: number;
  noteCount: number;
  confidence: "high" | "medium" | "low";
  /** Segmented melody notes — absent on hums saved before they existed. */
  notes?: MelodyNote[];
}

interface SongResult {
  url: string;
  humRef: string;
  humUrl: string | null;
  analysis: MelodyAnalysis;
  influence: "audio-conditioning" | "text-reference";
  influenceNote: string;
}

const inputClass =
  "h-11 bg-[linear-gradient(180deg,hsl(0_0%_100%/0.04),hsl(0_0%_100%/0.015))] border border-white/[0.10] text-white px-3.5 placeholder:text-white/50 focus:border-[hsl(45_95%_55%/0.6)] rounded-xl w-full";

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <Label htmlFor={htmlFor} className="text-sm font-semibold text-white/70 uppercase tracking-wider">{children}</Label>
  );
}

function AnalysisBadges({ analysis }: { analysis: MelodyAnalysis }) {
  const { t } = useTranslation();
  const items: Array<{ label: string; value: string }> = [
    { label: t("humToSong.lengthLabel"), value: `${analysis.durationSec.toFixed(0)}s` },
    { label: t("humToSong.tempoLabel"), value: analysis.tempoBpm ? t("humToSong.tempoValue", { bpm: analysis.tempoBpm }) : t("humToSong.notAvailable") },
    { label: t("humToSong.keyLabel"), value: analysis.keyEstimate ?? t("humToSong.notAvailable") },
    { label: t("humToSong.notesLabel"), value: String(analysis.noteCount) },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((it) => (
        <div
          key={it.label}
          className="rounded-lg border border-primary/25 bg-primary/[0.07] px-3 py-1.5 text-xs"
        >
          <span className="text-white/50 uppercase tracking-wider mr-1.5">{it.label}</span>
          <span className="text-primary font-bold">{it.value}</span>
        </div>
      ))}
      <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs self-center">
        <span className="text-white/50">{t("humToSong.detectionLine", { confidence: analysis.confidence })}</span>
      </div>
    </div>
  );
}

export function HumToSong() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const { refreshProfile } = useAuth();
  const [, setLocation] = useLocation();
  const { setProjectName, setProjectType, addAsset, latestOfKind, getShareLink } = useHubProject();

  const [phase, setPhase] = useState<"capture" | "analyzing" | "ready" | "generating" | "done">("capture");
  const [humFile, setHumFile] = useState<File | null>(null);
  const [humObjectUrl, setHumObjectUrl] = useState<string | null>(null);
  const [humRef, setHumRef] = useState<string | null>(null);
  const [humUrl, setHumUrl] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<MelodyAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  // Recording state
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Custom-mode options
  const [mode, setMode] = useState<"simple" | "custom">("simple");
  const [stylePrompt, setStylePrompt] = useState("");
  const [vocalGender, setVocalGender] = useState<"" | "male" | "female">("");
  const [instrumental, setInstrumental] = useState(false);
  const [lyrics, setLyrics] = useState("");
  const [songTitle, setSongTitle] = useState("");
  const [artistName, setArtistName] = useState("");

  const [result, setResult] = useState<SongResult | null>(null);
  const [songAsset, setSongAsset] = useState<HubAsset | null>(null);

  // Extend
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendPrompt, setExtendPrompt] = useState("");
  const [extending, setExtending] = useState(false);
  const [extendedUrl, setExtendedUrl] = useState<string | null>(null);

  // Share
  const [shared, setShared] = useState(false);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      recorderRef.current?.stream.getTracks().forEach((t) => t.stop());
      if (humObjectUrl) URL.revokeObjectURL(humObjectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function fail(msg: string) {
    setError(msg);
    setPhase(humFile ? "ready" : "capture");
  }

  function pickMime(): string {
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
    for (const c of candidates) {
      try {
        if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c)) return c;
      } catch {
        /* ignore */
      }
    }
    return "";
  }

  async function startRecording() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickMime();
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size === 0) {
          fail(t("humToSong.recordingEmpty"));
          return;
        }
        const ext = (rec.mimeType || "").includes("mp4") ? "m4a" : "webm";
        acceptFile(new File([blob], `hum-${Date.now()}.${ext}`, { type: blob.type }));
      };
      recorderRef.current = rec;
      rec.start(250);
      setRecording(true);
      setRecSecs(0);
      timerRef.current = setInterval(() => {
        setRecSecs((s) => {
          if (s + 1 >= 60) {
            stopRecording();
            return 60;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      setError(t("humToSong.micBlocked"));
    }
  }

  function stopRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setRecording(false);
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== "inactive") rec.stop();
  }

  function acceptFile(file: File) {
    if (file.size > 25 * 1024 * 1024) {
      setError(t("humToSong.fileTooBig"));
      return;
    }
    setError(null);
    setResult(null);
    setSongAsset(null);
    setExtendedUrl(null);
    setHumRef(null);
    setHumUrl(null);
    setAnalysis(null);
    if (humObjectUrl) URL.revokeObjectURL(humObjectUrl);
    const url = URL.createObjectURL(file);
    setHumFile(file);
    setHumObjectUrl(url);
    // Client-side duration guard (server also trims to 60s).
    const probe = document.createElement("audio");
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      const d = probe.duration;
      if (isFinite(d) && d > MAX_HUM_SECONDS) {
        URL.revokeObjectURL(url);
        setHumFile(null);
        setHumObjectUrl(null);
        setError(t("humToSong.recordingTooLong", { seconds: Math.round(d) }));
        setPhase("capture");
      } else {
        analyze(file);
      }
    };
    probe.onerror = () => analyze(file); // let the server decide
    probe.src = url;
  }

  async function analyze(file: File) {
    setPhase("analyzing");
    setError(null);
    try {
      const form = new FormData();
      form.append("hum", file);
      form.append("analyzeOnly", "true");
      const res = await confirmedFetch("/api/hum-to-song", {
        method: "POST",
        body: form,
        skipConfirm: true, // analysis is free — no credit prompt
      });
      if (!res) {
        setPhase("capture");
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        humRef?: string;
        humUrl?: string;
        analysis?: MelodyAnalysis;
        error?: string;
        message?: string;
      };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("humToSong.analyzeFailed")));
      if (!data.humRef || !data.analysis) throw new Error(t("humToSong.analysisIncomplete"));
      setHumRef(data.humRef);
      setHumUrl(data.humUrl ?? null);
      setAnalysis(data.analysis);
      addAsset({
        kind: "hum",
        url: data.humUrl ?? "",
        label: songTitle.trim() || file.name.replace(/\.[^.]+$/, "") || "Hum recording",
        detail: i18n.t("humToSong.humMelodyReference"),
        meta: {
          humRef: data.humRef,
          ...(data.analysis.tempoBpm ? { tempoBpm: String(data.analysis.tempoBpm) } : {}),
          ...(data.analysis.keyEstimate ? { key: data.analysis.keyEstimate } : {}),
        },
      });
      setPhase("ready");
    } catch (err) {
      fail(plainErrorText(err, t("humToSong.analyzeFailed")));
    }
  }

  async function generate() {
    if (!humRef || phase === "generating") return;
    setPhase("generating");
    setError(null);
    setOutOfCredits(false);
    try {
      const form = new FormData();
      form.append("humRef", humRef);
      form.append("mode", mode);
      if (mode === "custom") {
        if (stylePrompt.trim()) form.append("stylePrompt", stylePrompt.trim());
        if (vocalGender) form.append("vocalGender", vocalGender);
        if (instrumental) form.append("instrumental", "true");
        if (lyrics.trim()) form.append("lyrics", lyrics.trim());
      }
      if (songTitle.trim()) form.append("songTitle", songTitle.trim());
      if (artistName.trim()) form.append("artistName", artistName.trim());

      const res = await confirmedFetch("/api/hum-to-song", { method: "POST", body: form });
      if (!res) {
        setPhase("ready"); // user cancelled the credit confirmation
        return;
      }
      const data = (await res.json().catch(() => ({}))) as SongResult & {
        error?: string;
        message?: string;
        creditsRemaining?: number;
      };
      if (!res.ok) {
        if (data.error === "out_of_credits") {
          setOutOfCredits(true);
          refreshProfile();
          setPhase("ready");
          return;
        }
        throw new Error(apiErrorMessage(data, t("humToSong.generationFailed")));
      }
      const title = songTitle.trim() || i18n.t("humToSong.humSong");
      const asset = addAsset({
        kind: "song",
        url: data.url,
        label: title,
        detail: i18n.t("humToSong.builtFromYourHum"),
        meta: {
          title,
          artist: artistName.trim(),
          humRef: data.humRef,
          influence: data.influence,
          ...(data.analysis.tempoBpm ? { tempoBpm: String(data.analysis.tempoBpm) } : {}),
          ...(data.analysis.keyEstimate ? { key: data.analysis.keyEstimate } : {}),
        },
      });
      setSongAsset(asset);
      setResult(data);
      setProjectName(title);
      setProjectType("song");
      if (data.creditsRemaining !== undefined) refreshProfile();
      setPhase("done");
      toast({ title: t("humToSong.songReadyTitle"), description: t("humToSong.songReadyDesc") });
      /* Feedback Pop-Ups (UPGRADES 180): a creation that just succeeded
         is a qualifying moment — the host's gates (toggle, 7-day cap,
         suppression, roll) decide whether anything follows. */
      notifyQualifyingMoment("creation_succeeded");
      setTimeout(() => {
        document.getElementById("hum-result")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
    } catch (err) {
      fail(plainErrorText(err, t("humToSong.generationFailed")));
    }
  }

  async function extendSong() {
    if (!result || extending || !extendPrompt.trim()) return;
    setExtending(true);
    try {
      const res = await confirmedFetch("/api/generate-music-audio/extend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          originalAudioUrl: result.url,
          originalPrompt: `Hum-to-song arrangement (${result.analysis.keyEstimate ?? "unknown key"}, ~${result.analysis.tempoBpm ?? "?"} BPM)`,
          extendPrompt: extendPrompt.trim(),
          extendSeconds: 30,
          vocalGender: vocalGender || undefined,
          instrumental,
          songTitle: songTitle.trim() || undefined,
          artistName: artistName.trim() || undefined,
        }),
        overrideCost: 400,
        overrideFeature: "Extend Audio",
      });
      if (!res) {
        setExtending(false);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("humToSong.extensionFailed")));
      if (!data.url) throw new Error(t("humToSong.extensionEmpty"));
      setExtendedUrl(data.url);
      addAsset({
        kind: "song",
        url: data.url,
        label: `${songTitle.trim() || i18n.t("humToSong.humSong")} (Extended)`,
        detail: i18n.t("humToSong.extendedArrangement"),
        meta: { sourceAsset: songAsset?.id ?? "", handoff: "extend" },
      });
      refreshProfile();
      toast({ title: t("humToSong.extendedTitle"), description: t("humToSong.extendedDesc") });
    } catch (err) {
      toast({
        title: t("humToSong.extensionFailedTitle"),
        description: plainErrorText(err, t("humToSong.extendFailedDesc")),
        variant: "destructive",
      });
    } finally {
      setExtending(false);
    }
  }

  async function shareSong() {
    const link = getShareLink("hum-song");
    const text = `I hummed a melody and Bow Down Visuals turned it into a full song — ${link}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: i18n.t("humToSong.myHumBecameSong"), text, url: link });
      } else {
        await navigator.clipboard.writeText(link);
        toast({ title: t("humToSong.shareCopiedTitle"), description: t("humToSong.shareCopiedDesc") });
      }
      setShared(true);
    } catch {
      /* user dismissed the share sheet */
    }
  }

  function resetAll() {
    if (humObjectUrl) URL.revokeObjectURL(humObjectUrl);
    setHumFile(null);
    setHumObjectUrl(null);
    setHumRef(null);
    setHumUrl(null);
    setAnalysis(null);
    setResult(null);
    setSongAsset(null);
    setExtendedUrl(null);
    setError(null);
    setOutOfCredits(false);
    setPhase("capture");
  }

  const busy = phase === "analyzing" || phase === "generating";

  return (
    <div className="space-y-6">
      {/* Step 1 — capture */}
      <div className={`rounded-2xl border p-5 md:p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
        <div className="flex items-center gap-2 mb-1">
          <Mic className="h-4 w-4 text-primary" />
          <h3 className="font-bold text-white">{t("humToSong.step1Title")}</h3>
        </div>
        <p className="text-sm text-white/50 mb-4">
          {t("humToSong.step1Desc")}
        </p>

        {phase === "capture" && !humFile && (
          <div className="flex flex-col sm:flex-row gap-3">
            {!recording ? (
              <Button
                type="button"
                onClick={startRecording}
                className="gold-glow font-bold gap-2 flex-1 h-12"
              >
                <Mic className="h-4 w-4" /> {t("humToSong.recordBtn")}
              </Button>
            ) : (
              <Button
                type="button"
                onClick={stopRecording}
                variant="destructive"
                className="font-bold gap-2 flex-1 h-12"
              >
                <Square className="h-4 w-4" />
                {t("humToSong.stopBtn", { seconds: recSecs })}
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-white" />
                </span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              className="gap-2 flex-1 h-12 border-white/15 text-white/70 hover:text-white"
            >
              <Upload className="h-4 w-4" /> {t("humToSong.uploadBtn")}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) acceptFile(f);
              }}
            />
          </div>
        )}

        {phase === "analyzing" && (
          <div className="flex items-center gap-3 py-4">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            <p className="text-sm text-white/60">{t("humToSong.analyzingText")}</p>
          </div>
        )}

        {(phase === "ready" || phase === "generating" || phase === "done") && humObjectUrl && (
          <div className="space-y-4">
            <div className="rounded-xl border border-white/10 bg-black/40 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex items-center gap-2 text-xs text-white/50 shrink-0">
                <Music2 className="h-4 w-4 text-primary" />
                <span className="max-w-[180px] truncate">{humFile?.name ?? t("humToSong.yourHumFallback")}</span>
              </div>
              <audio src={humObjectUrl} controls className="h-9 flex-1 min-w-0 w-full" />
              {phase === "ready" && (
                <button
                  type="button"
                  onClick={resetAll}
                  className="text-xs text-white/50 hover:text-white underline underline-offset-2 shrink-0"
                >
                  {t("humToSong.reRecordBtn")}
                </button>
              )}
            </div>
            {analysis && <AnalysisBadges analysis={analysis} />}
            {analysis?.notes && analysis.notes.length > 0 && (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => downloadMidi(analysis.notes!, analysis.tempoBpm, songTitle.trim() || undefined)}
                  className="gap-2 border-white/15 text-white/70 hover:text-white"
                >
                  <Download className="h-4 w-4" /> {t("humToSong.exportMidiBtn")}
                </Button>
                <p className="text-xs text-white/50">
                  {t("humToSong.midiNote")}
                </p>
              </div>
            )}
            {humUrl && (
              <p className="text-xs text-white/50">
                <Check className="h-3 w-3 inline mr-1 text-emerald-400" />
                {t("humToSong.humSavedNote")}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Step 2 — options + generate */}
      {(phase === "ready" || phase === "generating" || phase === "done") && (
        <div className={`rounded-2xl border p-5 md:p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <div className="flex items-center gap-2 mb-4">
            <Wand2 className="h-4 w-4 text-primary" />
            <h3 className="font-bold text-white">{t("humToSong.step2Title")}</h3>
          </div>

          <div className="flex gap-2 mb-5">
            {(["simple", "custom"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                disabled={busy}
                className={`px-5 py-2.5 rounded-xl font-medium transition-all ${
                  mode === m ? "bg-primary text-black" : "bg-white/5 text-white/60 hover:bg-white/10"
                }`}
              >
                {m === "simple" ? t("humToSong.modeTurbo") : t("humToSong.modeAdvanced")}
              </button>
            ))}
          </div>

          {mode === "simple" ? (
            <p className="text-sm text-white/50 mb-5">
              {t("humToSong.simpleDesc")}
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5">
              <div className="space-y-2">
                <FieldLabel htmlFor="hum-song-title">{t("humToSong.songTitleLabel")}</FieldLabel>
                <Input id="hum-song-title" value={songTitle} onChange={(e) => setSongTitle(e.target.value)} placeholder={t("humToSong.songTitlePlaceholder")} className={inputClass} disabled={busy} />
              </div>
              <div className="space-y-2">
                <FieldLabel htmlFor="hum-artist-name">{t("humToSong.artistNameLabel")}</FieldLabel>
                <Input id="hum-artist-name" value={artistName} onChange={(e) => setArtistName(e.target.value)} placeholder={t("humToSong.artistNamePlaceholder")} className={inputClass} disabled={busy} />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <FieldLabel htmlFor="hum-style-direction">{t("humToSong.styleDirectionLabel")}</FieldLabel>
                <Input
                  id="hum-style-direction"
                  value={stylePrompt}
                  onChange={(e) => setStylePrompt(e.target.value)}
                  placeholder={t("humToSong.styleDirectionPlaceholder")}
                  className={inputClass}
                  disabled={busy}
                />
              </div>
              <div className="space-y-2">
                <FieldLabel>{t("humToSong.vocalGenderLabel")}</FieldLabel>
                <div className="flex gap-2">
                  {["", "male", "female"].map((g) => (
                    <button
                      key={g || "auto"}
                      type="button"
                      onClick={() => setVocalGender(g as "" | "male" | "female")}
                      disabled={busy}
                      className={`flex-1 px-3 py-2.5 rounded-xl text-sm font-medium transition-all capitalize ${
                        vocalGender === g ? "bg-primary text-black" : "bg-white/5 text-white/60 hover:bg-white/10"
                      }`}
                    >
                      {g === "male" ? t("humToSong.genderMale") : g === "female" ? t("humToSong.genderFemale") : t("humToSong.genderAuto")}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <FieldLabel>{t("humToSong.arrangementLabel")}</FieldLabel>
                <button aria-pressed={instrumental}
                  type="button"
                  onClick={() => setInstrumental((v) => !v)}
                  disabled={busy}
                  className={`w-full px-3 py-2.5 rounded-xl text-sm font-medium transition-all ${
                    instrumental ? "bg-primary text-black" : "bg-white/5 text-white/60 hover:bg-white/10"
                  }`}
                >
                  {instrumental ? t("humToSong.instrumentalLabel") : t("humToSong.withVocalsLabel")}
                </button>
              </div>
              {!instrumental && (
                <div className="space-y-2 sm:col-span-2">
                  <FieldLabel htmlFor="hum-lyrics">{t("humToSong.lyricsLabel")}</FieldLabel>
                  <textarea id="hum-lyrics" aria-label={t("humToSong.lyricsPlaceholder")}
                    value={lyrics}
                    onChange={(e) => setLyrics(e.target.value)}
                    placeholder={t("humToSong.lyricsPlaceholder")}
                    rows={3}
                    disabled={busy}
                    className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder:text-white/50 focus:outline-none focus:border-primary/50 resize-none text-sm"
                  />
                </div>
              )}
            </div>
          )}

          <Button
            type="button"
            onClick={generate}
            disabled={busy || !humRef}
            className="w-full gold-glow font-bold text-base h-13 gap-2"
            style={{ height: "52px" }}
          >
            {phase === "generating" ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" /> {t("humToSong.generatingBtn")}
              </>
            ) : (
              <>
                <Wand2 className="h-5 w-5" /> {t("humToSong.generateBtn", { price: HUM_PRICE })}
              </>
            )}
          </Button>
          <p className="text-white/50 text-xs mt-3">
            {t("humToSong.refundNote", { price: HUM_PRICE })}
          </p>
        </div>
      )}

      {outOfCredits && <OutOfCredits />}

      {error && (
        <div className="p-4 rounded-xl border border-red-500/20 bg-red-500/5">
          <p role="alert" className="text-red-400 text-sm font-medium">{error}</p>
        </div>
      )}

      {/* Step 3 — result + handoffs */}
      {phase === "done" && result && (
        <div id="hum-result" className="rounded-2xl border border-primary/25 bg-primary/[0.04] p-5 md:p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Check className="h-5 w-5 text-emerald-400" />
            <h3 className="font-bold text-white text-lg">{t("humToSong.songReadyTitle")}</h3>
          </div>

          <audio src={result.url} controls className="w-full h-10" />

          <div className="rounded-xl border border-white/10 bg-black/30 p-4">
            <p className="text-xs text-white/50 leading-relaxed">
              <span className="text-white/70 font-semibold">{t("humToSong.howUsedLabel")}</span>
              {result.influenceNote}
            </p>
          </div>

          {/* Handoff chain */}
          <div>
            <p className="text-xs uppercase tracking-wider text-white/50 font-semibold mb-3">{t("humToSong.takeItFurther")}</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Button
                type="button"
                variant="outline"
                className="h-auto py-3.5 border-white/15 text-white/80 hover:text-white hover:border-primary/40 flex-col gap-1.5"
                onClick={() => {
                  if (!songTitle.trim() && mode === "custom") {
                    toast({ title: t("humToSong.nameItFirstTitle"), description: t("humToSong.nameItFirstDesc") });
                  }
                  setProjectName(songTitle.trim() || t("humToSong.humSong"));
                  setLocation("/cover-art");
                }}
              >
                <ImageIcon className="h-5 w-5 text-primary" />
                <span className="text-sm font-bold">{t("humToSong.designCoverArtBtn")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setExtendOpen((v) => !v)}
                aria-expanded={extendOpen}
                className="h-auto py-3.5 border-white/15 text-white/80 hover:text-white hover:border-primary/40 flex-col gap-1.5"
              >
                <Scissors className="h-5 w-5 text-primary" />
                <span className="text-sm font-bold">{t("humToSong.extendPlusBtn")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={shareSong}
                className="h-auto py-3.5 border-white/15 text-white/80 hover:text-white hover:border-primary/40 flex-col gap-1.5"
              >
                <Share2 className="h-5 w-5 text-primary" />
                <span className="text-sm font-bold">{shared ? t("humToSong.shareReadyLabel") : t("humToSong.shareItLabel")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-auto py-3.5 border-white/15 text-white/80 hover:text-white hover:border-primary/40 flex-col gap-1.5"
                onClick={() => {
                  const concept = [songTitle.trim(), lyrics.trim()].filter(Boolean).join("\n\n");
                  setLocation(`/create?panel=song${concept ? `&concept=${encodeURIComponent(concept)}` : ""}`);
                }}
              >
                <Music2 className="h-5 w-5 text-primary" />
                <span className="text-sm font-bold">{t("humToSong.makeItSongBtn")}</span>
              </Button>
            </div>
            <p className="text-xs text-white/50 mt-2">
              {t("humToSong.referralNote")}
            </p>
          </div>

          {extendOpen && (
            <div className="rounded-xl border border-white/10 bg-black/30 p-4 space-y-3">
              <p className="text-sm font-semibold text-white">{t("humToSong.extendPanelTitle")}</p>
              <Input
                aria-label={t("humToSong.extendPanelTitle")}
                value={extendPrompt}
                onChange={(e) => setExtendPrompt(e.target.value)}
                placeholder={t("humToSong.extendPlaceholder")}
                className={inputClass}
                disabled={extending}
              />
              <Button
                type="button"
                onClick={extendSong}
                disabled={extending || !extendPrompt.trim()}
                className="gold-glow font-bold gap-2"
              >
                {extending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
                {extending ? t("humToSong.extendingBtn") : t("humToSong.extendCostBtn")}
              </Button>
              {extendedUrl && (
                <div className="pt-2">
                  <p className="text-xs text-white/50 mb-2">{t("humToSong.extendedVersionNote")}</p>
                  <audio src={extendedUrl} controls className="w-full h-9" />
                </div>
              )}
            </div>
          )}

          {songAsset && (
            <AssetHandoffs
              asset={songAsset}
              handoffs={["karaoke", "audiogram"]}
              lyricsText={lyrics.trim() || undefined}
              coverUrl={latestOfKind("image")?.url}
              brandName={artistName.trim() || undefined}
              tagline={songTitle.trim() || undefined}
            />
          )}

          <button
            type="button"
            onClick={resetAll}
            className="inline-flex items-center gap-1.5 text-xs text-white/50 hover:text-white underline underline-offset-2"
          >
            <RefreshCw className="h-3 w-3" /> {t("humToSong.startOverBtn")}
          </button>
        </div>
      )}
    </div>
  );
}
