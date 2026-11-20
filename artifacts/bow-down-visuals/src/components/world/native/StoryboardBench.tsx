import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Clapperboard, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { callGenerateApi } from "@/lib/generate-api";
import { extractBreakdownContent, parseScenes, type SceneData } from "@/lib/scene-parser";
import type { SongStructure } from "@/lib/song-structure";
import { runAudioSceneFlow } from "@/lib/generate-scenes-from-audio-flow";
import {
  analyzeSectionsCost,
  buildAnalyzeSectionsPayload,
  buildGeneratedClipSavePayload,
  buildRunwayClipPayload,
  buildStoryboardDraftPayload,
  buildStoryboardProjectPayload,
  buildVideoPlanPayload,
  clipPlanCost,
  DEFAULT_CLIP_SETTINGS,
  interpretTaskPoll,
  storyboardStepOf,
  transcribeCostLabel,
  videoPlanCost,
  withSceneApproval,
  withSceneClip,
  type ClipSettings,
} from "@/lib/world/create-desks";
import {
  saveGeneratedClipToLibrary,
  useDeskAuthHeaders,
} from "./CreateDeskLeaf";
import {
  QuestProgressChip,
  useQuestProgressChip,
} from "./CreateResultLeaf";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";

/* ─── Ring 2 (2.3) — the storyboard bench ───────────────────────────
   make-video.tsx's storyboard machinery docked at the Video Desk
   (and reused by the Song + Video wizard's scene step): lyrics →
   section analysis (POST /api/analyze-sections) → scenes (from the
   audio flow or the video plan's parsed breakdown) → per-scene
   review + approval → per-scene clips (POST
   /api/generate-runway-clip, polled like the page) → autosave
   (POST /api/drafts, workflow "make-video") → saved project
   (POST /api/projects, make-video's performSave shape) that the
   editor step-through seeds from. Every price is shown before its
   step runs, from the registry via lib/world/create-desks.
   Creation Desk lane: per-scene clips run on the Video Desk's
   picked model settings (confirmedFetch — price shown, member
   confirms, the rail charges on success only) and every finished
   clip is saved to My Clips (POST /api/generated-clips) the
   moment it lands, exactly as SceneStudio saves it. */

/* The storyboard machine's step tokens render through the catalog
   (worldCreateMedia) — en values are the tokens verbatim. */
const STEP_LABEL_KEYS: Record<string, string> = {
  intake: "worldCreateMedia.sbStepIntake",
  analysis: "worldCreateMedia.sbStepAnalysis",
  scenes: "worldCreateMedia.sbStepScenes",
  review: "worldCreateMedia.sbStepReview",
  clips: "worldCreateMedia.sbStepClips",
  done: "worldCreateMedia.sbStepDone",
};

export function StoryboardBench(props: {
  isLight: boolean;
  /** Save-as-project + step through to the seeded editor. */
  onSendToEditor?: (payload: Record<string, unknown>) => void;
  editorBusy?: boolean;
  /** Extra scenes source for the Song+Video wizard: the finished
   *  package's raw text, parsed into scenes on demand. */
  packageResult?: string | null;
  onScenesReady?: (scenes: SceneData[]) => void;
  /** The Video Desk's model picker state — per-scene clips are
   *  made with the picked model at its plan price. Defaults to
   *  the desk default (Standard) when a host doesn't pass it. */
  clipSettings?: ClipSettings;
}) {
  const { isLight } = props;
  const { t, i18n } = useTranslation();
  const { getAccessToken, refreshProfile } = useAuth();
  const authHeaders = useDeskAuthHeaders();
  const { confirmedFetch } = useConfirmedApi();
  const clipSettings = props.clipSettings ?? DEFAULT_CLIP_SETTINGS;
  const quest = useQuestProgressChip();
  const [lyrics, setLyrics] = useState("");
  const [structure, setStructure] = useState<SongStructure | null>(null);
  const [scenes, setScenes] = useState<SceneData[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [savedProject, setSavedProject] = useState(false);
  const [clipBusy, setClipBusy] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
    if (saveTimer.current) clearTimeout(saveTimer.current);
  }, []);

  const approvedScenes = scenes.filter((s) => s.approved);
  const clipped = approvedScenes.filter((s) => s.demoClipUrl).length;
  /* Approval is an explicit per-scene checkbox (default off = decided
     "don't film"), so every scene present counts as decided and the
     machine's review step is "scenes exist, none approved yet". */
  const step = storyboardStepOf({
    hasLyrics: lyrics.trim().length >= 10,
    hasStructure: structure !== null,
    sceneCount: scenes.length,
    decidedCount: scenes.length,
    approvedCount: approvedScenes.length,
    clippedApprovedCount: clipped,
  });

  /* Autosave — the page's server draft, debounced, whenever the
     storyboard's truth changes. Best-effort like the page's. */
  useEffect(() => {
    if (scenes.length === 0 && !structure) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void (async () => {
        try {
          await fetch("/api/drafts", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(await authHeaders()) },
            body: JSON.stringify(
              buildStoryboardDraftPayload({
                title: "Storyboard — Video Desk",
                formValues: { lyrics },
                rawResult: "",
                scenes: scenes as unknown as unknown[],
                songStructure: structure,
              }),
            ),
          });
        } catch {
          /* autosave is a convenience — never mask the work */
        }
      })();
    }, 800);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenes, structure]);

  const analyze = async () => {
    if (busy || lyrics.trim().length < 10) return;
    setBusy("analyze");
    setError(null);
    void quest.snapshot();
    try {
      const res = await confirmedFetch("/api/analyze-sections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildAnalyzeSectionsPayload(lyrics)),
      });
      if (!res) return; // user cancelled the credit confirmation
      if (!res.ok) throw new Error(t("worldCreateMedia.sbErrAnalysisCharge"));
      setStructure((await res.json()) as SongStructure);
      refreshProfile();
    } catch (err) {
      setError(plainErrorText(err, t("worldCreateMedia.sbErrAnalysis")));
    } finally {
      setBusy(null);
    }
  };

  const scenesFromAudio = async () => {
    if (busy || !audioUrl) return;
    setBusy("audio-scenes");
    setError(null);
    try {
      const flow = await runAudioSceneFlow({
        lyrics,
        audioUrl,
        audioFile,
        songStructure: structure,
        getAccessToken,
      });
      if (!flow) return;
      setStructure(flow.songStructure);
      setScenes(flow.scenes);
      props.onScenesReady?.(flow.scenes);
    } catch (err) {
      setError(plainErrorText(err, t("worldCreateMedia.sbErrSongScenes")));
    } finally {
      setBusy(null);
    }
  };

  const scenesFromPlan = async () => {
    if (busy) return;
    setBusy("plan-scenes");
    setError(null);
    try {
      const token = await getAccessToken();
      const source = props.packageResult ?? lyrics;
      const result = await callGenerateApi("/api/generate-video-plan", buildVideoPlanPayload(source), token);
      if (!result) throw new Error(t("worldCreateMedia.sbErrPlanStart"));
      const parsed = parseScenes(extractBreakdownContent(result.rawResult));
      if (parsed.length === 0) throw new Error(t("worldCreateMedia.sbErrPlanNoScenes"));
      setScenes(parsed);
      props.onScenesReady?.(parsed);
      if (result.creditsRemaining !== undefined) refreshProfile();
    } catch (err) {
      setError(plainErrorText(err, t("worldCreateMedia.sbErrSceneBuilding")));
    } finally {
      setBusy(null);
    }
  };

  const makeClip = (scene: SceneData) => {
    if (clipBusy) return;
    setClipBusy(scene.id);
    setError(null);
    void (async () => {
      try {
        const scenePrompt = scene.aiVideoPrompt || scene.action || `Scene ${scene.sceneNumber}`;
        /* Price shown on the button, confirmed before it runs,
           charged by the rail on success only (confirmedFetch —
           the UGC Ads station's pattern). */
        const res = await confirmedFetch("/api/generate-runway-clip", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildRunwayClipPayload(scenePrompt, scene.negativePrompt ?? "", clipSettings)),
          overrideCost: clipPlanCost(clipSettings),
          overrideFeature: "Generate Video Clip",
        });
        if (!res) {
          /* The member declined the price — nothing ran. */
          setClipBusy(null);
          return;
        }
        const data = (await res.json().catch(() => ({}))) as { taskId?: string; error?: string; message?: string };
        if (!res.ok || !data.taskId) throw new Error(apiErrorMessage(data, t("worldCreateMedia.sbErrClipStart")));
        const taskId = data.taskId;
        pollRef.current = setInterval(async () => {
          try {
            const poll = await fetch(`/api/generate-runway-clip/${taskId}`, { headers: await authHeaders() });
            const pdata = (await poll.json()) as Parameters<typeof interpretTaskPoll>[0];
            const read = interpretTaskPoll(pdata);
            if (read.done) {
              if (pollRef.current) clearInterval(pollRef.current);
              setClipBusy(null);
              if (read.failed || !read.url) {
                setError(apiErrorMessage(read, t("worldCreateMedia.sbErrClip")));
              } else {
                setScenes((prev) => withSceneClip(prev, scene.id, read.url!));
                refreshProfile();
                /* SceneStudio's library save: the finished scene
                   clip lands in My Clips, not just this bench. */
                void saveGeneratedClipToLibrary(
                  authHeaders,
                  buildGeneratedClipSavePayload({
                    title: `Scene ${scene.sceneNumber}${scene.section ? ` — ${scene.section}` : ""}`,
                    prompt: scenePrompt,
                    videoUrl: read.url,
                    runwayJobId: taskId,
                    sceneId: scene.id,
                  }),
                );
              }
            }
          } catch {
            if (pollRef.current) clearInterval(pollRef.current);
            setClipBusy(null);
            setError(t("worldCreateMedia.sbErrClipNetwork"));
          }
        }, 5000);
      } catch (err) {
        setClipBusy(null);
        setError(plainErrorText(err, t("worldCreateMedia.sbErrClip")));
      }
    })();
  };

  const saveProject = async () => {
    if (busy) return;
    setBusy("save");
    setError(null);
    const payload = buildStoryboardProjectPayload({
      title: "Video Desk storyboard",
      inputData: { lyrics },
      resultText: "",
      songStructure: structure,
      scenes: scenes as unknown as unknown[],
    });
    try {
      if (props.onSendToEditor) {
        props.onSendToEditor(payload);
      } else {
        const res = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await authHeaders()) },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(t("worldCreateMedia.sbErrSaveDraft"));
      }
      setSavedProject(true);
      void quest.checkAfter();
    } catch (err) {
      setError(plainErrorText(err, t("worldCreateMedia.saveProjectFailed")));
    } finally {
      setBusy(null);
    }
  };

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const chipCls = `inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;

  return (
    <div data-testid="world-storyboard-bench" className={`space-y-3 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40" : "border-white/10"}`}>
      <p className={`flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.12em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
        <Clapperboard className="h-3.5 w-3.5" /> {t("worldCreateMedia.sbHeading")}
      </p>
      <label className="block">
        <span className={`mb-1 block text-[11px] font-bold uppercase tracking-[0.12em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("worldCreateMedia.sbLyricsLabel")}</span>
        <textarea value={lyrics} onChange={(e) => setLyrics(e.target.value)} rows={3} className={`w-full rounded-xl border px-3 py-2 text-sm outline-none focus:border-[#d4af37] bdv-touch-target ${isLight ? "border-[#C9A84C]/40 bg-white/60 text-[#2a1e07]" : "border-white/10 bg-white/5 text-white"}`} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <label className={`cursor-pointer ${chipCls}`}>
          {audioFile ? t("worldCreateMedia.sbSongFile", { name: audioFile.name }) : t("worldCreateMedia.sbUploadSong")}
          <input
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                setAudioFile(f);
                setAudioUrl(URL.createObjectURL(f));
              }
            }}
          />
        </label>
        <button type="button" data-testid="world-storyboard-analyze" onClick={() => void analyze()} disabled={busy !== null || lyrics.trim().length < 10} className={chipCls}>
          {busy === "analyze" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {t("worldCreateMedia.sbAnalyzeButton", { cost: analyzeSectionsCost().toLocaleString(i18n.language) })}
        </button>
        {structure ? (
          <span className={`text-xs font-semibold ${muted}`}>
            {t("worldCreateMedia.sbSectionsFound", { count: structure.sections.length, hook: structure.promo15?.section ?? "—" })}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" data-testid="world-storyboard-scenes-audio" onClick={() => void scenesFromAudio()} disabled={busy !== null || !audioUrl || lyrics.trim().length < 10} className={chipCls}>
          {busy === "audio-scenes" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {structure
            ? t("worldCreateMedia.sbScenesFromSongFree")
            : t("worldCreateMedia.sbScenesFromSongPaid", { cost: analyzeSectionsCost().toLocaleString(i18n.language) })}
        </button>
        <button type="button" data-testid="world-storyboard-scenes-plan" onClick={() => void scenesFromPlan()} disabled={busy !== null || (!props.packageResult && lyrics.trim().length < 3)} className={chipCls}>
          {busy === "plan-scenes" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {t("worldCreateMedia.sbScenesFromPlan", { cost: videoPlanCost().toLocaleString(i18n.language) })}
        </button>
      </div>
      {error ? <p className={`text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}>{error}</p> : null}
      {scenes.length > 0 ? (
        <div className="space-y-2" data-testid="world-storyboard-scenes">
          <p className={`text-xs font-semibold ${muted}`}>
            {t("worldCreateMedia.sbReviewLine", { step: t(STEP_LABEL_KEYS[step] ?? "worldCreateMedia.sbStepIntake") })}
          </p>
          {scenes.map((scene) => (
            <div key={scene.id} className={`rounded-xl border p-2.5 ${isLight ? "border-[#C9A84C]/30 bg-white/40" : "border-white/10 bg-white/[0.03]"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-black">{t("worldCreateMedia.sbSceneLabel", { number: scene.sceneNumber })}</span>
                <span className={`text-[11px] ${muted}`}>{scene.section} · {scene.timestamp}</span>
                <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-xs font-bold bdv-touch-target">
                  <input
                    type="checkbox"
                    data-testid="world-storyboard-approve"
                    checked={scene.approved}
                    onChange={(e) => setScenes((prev) => withSceneApproval(prev, scene.id, e.target.checked))}
                  />
                  {t("worldCreateMedia.sbApprove")}
                </label>
              </div>
              <p className={`mt-1 text-xs ${muted}`}>{scene.lyricLine || scene.action}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {scene.demoClipUrl ? (
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-500"><Check className="h-3.5 w-3.5" /> {t("worldCreateMedia.sbClipMade")}</span>
                ) : scene.approved ? (
                  <button type="button" data-testid="world-storyboard-make-clip" onClick={() => makeClip(scene)} disabled={clipBusy !== null} className={chipCls}>
                    {clipBusy === scene.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {t("worldCreateMedia.sbMakeClip", { cost: clipPlanCost(clipSettings).toLocaleString(i18n.language) })}
                  </button>
                ) : (
                  <span className={`text-[11px] ${muted}`}>{t("worldCreateMedia.sbApproveToFilm")}</span>
                )}
              </div>
              {scene.demoClipUrl ? <video src={scene.demoClipUrl} controls playsInline className="mt-2 max-h-[200px] w-full rounded-lg" /> : null}
            </div>
          ))}
          <button type="button" data-testid="world-storyboard-save" onClick={() => void saveProject()} disabled={busy !== null || props.editorBusy} className="inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50 bdv-touch-target">
            {props.onSendToEditor ? t("worldCreateMedia.sbSaveOpenEditor") : t("worldCreateMedia.sbSaveProject")}
          </button>
          {savedProject ? <p className={`text-xs font-semibold ${muted}`}>{t("worldCreateMedia.sbSavedNote")}</p> : null}
        </div>
      ) : null}
      <QuestProgressChip isLight={isLight} lines={quest.lines} />
      <p className={`text-[11px] ${muted}`}>{t("worldCreateMedia.sbTranscribeNote", { label: transcribeCostLabel() })}</p>
    </div>
  );
}
