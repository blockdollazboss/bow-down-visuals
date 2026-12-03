import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import {
  Video, ArrowLeft, Loader2, Trash2, Copy, Check,
  Calendar, Film, AlertCircle, X, Layers, ChevronRight,
  CheckCircle2, Link2, Target, Gauge, AlertTriangle, RotateCcw,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { usePageTitle } from "@/hooks/use-page-title";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { PublishToShowcase } from "@/components/PublishToShowcase";
import { PublishToProfileButton } from "@/components/publish/PublishToProfileButton";
import { ShareForReviewButton, ReviewFeedbackBadge } from "@/components/ShareForReview";
import { SectionBoundary } from "@/components/SectionBoundary";
import i18n from "@/lib/i18n";

interface GeneratedClip {
  id: string;
  project_id: string | null;
  scene_id: string | null;
  title: string | null;
  prompt: string | null;
  final_prompt: string | null;
  runway_job_id: string | null;
  /* The character this clip was made as (0142, G8) — named via the
     vault list when it resolves. */
  artist_vault_id: string | null;
  video_url: string;
  thumbnail_url: string | null;
  status: string;
  created_at: string;
}

interface ProjectOption {
  id: string;
  title: string;
  artist_name: string | null;
  song_title: string | null;
  output_data: {
    scenes?: SceneItem[];
  } | null;
}

interface SceneItem {
  id: string;
  sceneNumber?: number;
  section?: string;
  timestamp?: string;
  lyricLine?: string;
  demoClipUrl?: string | null;
  generationStatus?: string | null;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function CopyBtn({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
      className="flex items-center gap-1 text-[10px] text-white/50 hover:text-primary transition-colors px-2 py-1 rounded hover:bg-primary/10"
    >
      {copied ? <><Check className="h-3 w-3 text-green-400" /> {t("myClips.copied")}</> : <><Copy className="h-3 w-3" /> {t("myClips.copyUrl")}</>}
    </button>
  );
}

/* ─── Attach Modal ─────────────────────────────────────────────────────────── */
interface AttachModalProps {
  clip: GeneratedClip;
  onClose: () => void;
  onSuccess: (clipId: string) => void;
  getAccessToken: () => Promise<string | null>;
}

function AttachModal({ clip, onClose, getAccessToken, onSuccess }: AttachModalProps) {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { toast } = useToast();
  const dialogRef = useModalA11y<HTMLDivElement>(true, onClose);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  /* Project-load failures get an in-modal error state with a retry —
     they must never render as the genuine "no projects" empty state. */
  const [loadError, setLoadError] = useState(false);
  const [selectedProject, setSelectedProject] = useState<ProjectOption | null>(null);
  const [selectedScene, setSelectedScene] = useState<SceneItem | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachedInfo, setAttachedInfo] = useState<{ section: string | null; index: number } | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    setLoadError(false);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/projects", {
        headers: { Authorization: `Bearer ${token ?? ""}` },
      });
      if (!res.ok) throw new Error(t("myClips.failedToLoadProjects"));
      const data = await res.json() as { projects: ProjectOption[] };
      /* Show ALL projects — the server now handles scenes-missing gracefully */
      const allProjects = data.projects ?? [];
      setProjects(allProjects);

      /* Pre-select project if clip has project_id */
      if (clip.project_id) {
        const match = allProjects.find((p) => p.id === clip.project_id);
        if (match) {
          setSelectedProject(match);
          /* Pre-select scene if clip has scene_id — fall back to first scene */
          const scenes = match.output_data?.scenes ?? [];
          if (clip.scene_id) {
            const sceneMatch = scenes.find((s) => s.id === clip.scene_id);
            if (sceneMatch) {
              setSelectedScene(sceneMatch);
            } else if (scenes.length > 0) {
              /* scene_id stale (scenes were rebuilt) — pick by index guess */
              setSelectedScene(scenes[scenes.length - 1] ?? null);
            }
          }
        }
      }
    } catch {
      setLoadError(true);
      toast({ title: t("myClips.errorLoadProjects"), variant: "destructive" });
    } finally {
      setLoadingProjects(false);
    }
  }, [clip.project_id, clip.scene_id, getAccessToken, toast, t]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  async function handleAttach() {
    if (!selectedProject || !selectedScene) return;
    setAttaching(true);
    setAttachError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/projects/${selectedProject.id}/scene-clip`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({
          clipUrl:     clip.video_url,
          clipId:      clip.id,
          sceneId:     selectedScene.id,
          sceneNumber: selectedScene.sceneNumber ?? null,
          sceneTitle:  selectedScene.section ?? null,
        }),
      });
      const json = await res.json() as {
        success?: boolean;
        error?: string;
        scene?: { index: number; section: string | null };
      };
      if (!res.ok || !json.success) {
        const errMsg = apiErrorMessage(json, t("myClips.errorAttachFailed"));
        setAttachError(errMsg);
        toast({ title: t("myClips.errorAttach"), description: errMsg, variant: "destructive" });
        return;
      }
      setAttachedInfo({ section: json.scene?.section ?? null, index: json.scene?.index ?? 0 });
      onSuccess(clip.id);
      toast({
        title: t("myClips.clipAttached"),
        description: t("myClips.attachedDesc", { index: json.scene?.index ?? "", section: json.scene?.section ? ` (${json.scene.section})` : "" }),
      });
    } catch (err) {
      const errMsg = plainErrorText(err, i18n.t("myClips.unknownError"));
      setAttachError(errMsg);
      toast({ title: t("myClips.errorAttachFailed"), description: errMsg, variant: "destructive" });
    } finally {
      setAttaching(false);
    }
  }

  const scenes = selectedProject?.output_data?.scenes ?? [];

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Panel */}
      <div className="relative z-10 w-full max-w-md rounded-2xl border border-white/[0.10] bg-zinc-950 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.07]">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-primary/15 border border-primary/25 flex items-center justify-center shrink-0">
              <Link2 className="h-4 w-4 text-primary" />
            </div>
            <div>
              <p className="text-sm font-bold text-white">{t("myClips.attachToScene")}</p>
              <p className="text-[11px] text-white/50">{t("myClips.noCharge")}</p>
            </div>
          </div>
          <button
            aria-label={t("myClips.close")}
            onClick={onClose}
            className="h-8 w-8 flex items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.03] text-white/50 hover:text-white transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-4">
          {/* Clip preview */}
          <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5 flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-black border border-white/[0.06] overflow-hidden shrink-0">
              <video src={clip.video_url} poster={clip.thumbnail_url ?? undefined} preload="none" className="w-full h-full object-cover" muted />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-white truncate">{clip.title || t("myClips.sceneClip")}</p>
              <p className="text-[10px] text-white/50">{formatDate(clip.created_at)}</p>
            </div>
          </div>

          {loadingProjects ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : loadError ? (
            <div className={`rounded-2xl border p-6 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
              <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
              <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("myClips.couldnTLoadYourProjects")}</p>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}> {t("myClips.somethingWentWrongOnOur")} </p>
              <button
                type="button"
                onClick={() => void loadProjects()}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
              >
                <RotateCcw className="h-4 w-4" /> {t("myClips.tryAgain")} </button>
            </div>
          ) : projects.length === 0 ? (
            <div className="text-center py-6">
              <Layers className="h-8 w-8 text-white/50 mx-auto mb-2" />
              <p className="text-sm text-white/50 font-medium">{t("myClips.noProjects")}</p>
              <p className="text-[11px] text-white/50 mt-1">{t("myClips.noProjectsHint")}</p>
            </div>
          ) : attachedInfo ? (
            /* Success state */
            <div className="flex flex-col items-center gap-3 py-6">
              <div className="h-12 w-12 rounded-full bg-green-400/15 border border-green-400/25 flex items-center justify-center">
                <CheckCircle2 className="h-6 w-6 text-green-400" />
              </div>
              <div className="text-center">
                <p className="text-sm font-bold text-white">{t("myClips.clipReady")}</p>
                <p className="text-[11px] text-white/50 mt-0.5"> {t("myClips.attachedToScene")} {attachedInfo.index}{attachedInfo.section ? ` — ${attachedInfo.section}` : ""}
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Project selector */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.project")}</p>
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {projects.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => { setSelectedProject(p); setSelectedScene(null); }}
                      className={`w-full text-left rounded-xl border px-3 py-2.5 flex items-center justify-between transition-colors ${
                        selectedProject?.id === p.id
                          ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                          : "border-white/[0.07] bg-white/[0.02] text-white/60 hover:text-white hover:border-white/15"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{p.title}</p>
                        {(p.artist_name || p.song_title) && (
                          <p className="text-[10px] text-white/50 truncate">
                            {[p.artist_name, p.song_title].filter(Boolean).join(" — ")}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 ml-2">
                        <span className="text-[10px] text-white/50">{(p.output_data?.scenes ?? []).length} {t("myClips.scenes")}</span>
                        {selectedProject?.id === p.id && <Check className="h-3.5 w-3.5 text-primary" />}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Scene selector */}
              {selectedProject && scenes.length === 0 && (
                <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] px-3 py-3 text-center">
                  <p className="text-xs font-bold text-amber-400">{t("myClips.noScenes")}</p>
                  <p className="text-[10px] text-white/50 mt-0.5"> {t("myClips.openVisualVibesLoadYour")} </p>
                  <Link
                    href={`/video-editor?project=${selectedProject.id}`}
                    className="inline-flex items-center gap-1 mt-2 text-[10px] font-bold text-primary hover:underline"
                    onClick={onClose}
                  >
                    <ChevronRight className="h-3 w-3" /> {t("myClips.openEditor")} </Link>
                </div>
              )}
              {selectedProject && scenes.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.scene")}</p>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                    {scenes.map((scene) => {
                      const hasClip = !!scene.demoClipUrl && scene.generationStatus === "completed";
                      return (
                        <button
                          key={scene.id}
                          onClick={() => setSelectedScene(scene)}
                          className={`w-full text-left rounded-xl border px-3 py-2.5 flex items-center justify-between transition-colors ${
                            selectedScene?.id === scene.id
                              ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                              : "border-white/[0.07] bg-white/[0.02] text-white/60 hover:text-white hover:border-white/15"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold"> {t("myClips.scene")} {scene.sceneNumber ?? "?"}{scene.section ? ` — ${scene.section}` : ""}
                            </p>
                            {scene.timestamp && (
                              <p className="text-[10px] text-white/50">{scene.timestamp}</p>
                            )}
                            {scene.lyricLine && (
                              <p className="text-[10px] text-white/50 truncate mt-0.5 italic">"{scene.lyricLine}"</p>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 ml-2">
                            {hasClip && (
                              <span className="text-[9px] font-bold text-amber-400 bg-amber-400/10 border border-amber-400/20 rounded-full px-1.5 py-0.5">
                                {t("myClips.hasClip")}
                              </span>
                            )}
                            {selectedScene?.id === scene.id && <Check className="h-3.5 w-3.5 text-primary" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Inline error — shown below scene picker */}
              {attachError && (
                <div className="rounded-xl border border-red-400/20 bg-red-400/[0.05] px-3 py-2.5">
                  <p className="text-[11px] font-bold text-red-400">{t("myClips.errorAttach")}</p>
                  <p className="text-[10px] text-white/50 mt-0.5 break-words">{attachError}</p>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!attachedInfo && !loadingProjects && projects.length > 0 && (
          <div className="px-5 pb-4 flex items-center justify-between gap-3">
            <button
              onClick={onClose}
              className="flex-1 py-2.5 rounded-xl text-sm font-bold text-white/50 border border-white/[0.07] bg-white/[0.02] hover:text-white/70 transition-colors"
            >
              {t("myClips.cancel")}
            </button>
            <button
              onClick={handleAttach}
              disabled={!selectedProject || !selectedScene || attaching}
              className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-primary text-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-primary/90 transition-colors flex items-center justify-center gap-2"
            >
              {attaching ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> {t("myClips.attaching")}</>
              ) : (
                <><Link2 className="h-4 w-4" /> {t("myClips.attachClip")}</>
              )}
            </button>
          </div>
        )}
        {attachedInfo && (
          <div className="px-5 pb-4 flex gap-2">
            <Link href={`/video-editor?project=${selectedProject?.id ?? ""}`} className="flex-1">
              <button className="w-full py-2.5 rounded-xl text-sm font-bold bg-primary text-white hover:bg-primary/90 transition-colors flex items-center justify-center gap-2">
                <ChevronRight className="h-4 w-4" /> {t("myClips.openEditor")} </button>
            </Link>
            <button
              onClick={onClose}
              className="py-2.5 px-4 rounded-xl text-sm font-bold text-white/50 border border-white/[0.07] bg-white/[0.02] hover:text-white/70 transition-colors"
            >
              {t("myClips.done")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── SEO Score Modal ────────────────────────────────────────────────────── */
interface SeoScoreIssue {
  severity: "high" | "medium" | "low";
  message: string;
  fix: string;
}

interface SeoScoreResult {
  overallScore: number;
  dimensions: {
    titleStrength: number;
    keywordCoverage: number;
    descriptionQuality: number;
    tagRelevance: number;
    packagingComplete: number;
  };
  issues: SeoScoreIssue[];
  optimizedTitle: string;
  optimizedDescriptionFirst150: string;
}

const SEO_DIMENSIONS: Array<{
  key: keyof SeoScoreResult["dimensions"];
  label: string;
}> = [
  { key: "titleStrength",      label: i18n.t("myClips.titleStrength") },
  { key: "keywordCoverage",    label: i18n.t("myClips.keywordCoverage") },
  { key: "descriptionQuality", label: i18n.t("myClips.descriptionQuality") },
  { key: "tagRelevance",       label: i18n.t("myClips.tagRelevance") },
  { key: "packagingComplete",  label: i18n.t("myClips.packagingComplete") },
];

function scoreTint(score: number): string {
  if (score >= 80) return "text-green-400";
  if (score >= 60) return "text-amber-400";
  return "text-red-400";
}

function barTint(score: number): string {
  if (score >= 80) return "bg-green-400";
  if (score >= 60) return "bg-amber-400";
  return "bg-red-400";
}

function severityStyle(sev: SeoScoreIssue["severity"]): string {
  if (sev === "high")   return "text-red-400 bg-red-400/10 border-red-400/25";
  if (sev === "medium") return "text-amber-400 bg-amber-400/10 border-amber-400/25";
  return "text-white/50 bg-white/[0.04] border-white/10";
}

function CopyTextBtn({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
      className="inline-flex items-center gap-1 text-[10px] font-bold text-primary hover:text-white transition-colors px-2 py-1 rounded hover:bg-primary/10 shrink-0"
    >
      {copied ? <><Check className="h-3 w-3 text-green-400" /> {t("myClips.copied")}</> : <><Copy className="h-3 w-3" /> {t("myClips.copy")} {label}</>}
    </button>
  );
}

const seoInputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-3.5 py-2.5 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

function SeoScoreModal({ clip, onClose }: { clip: GeneratedClip; onClose: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  const dialogRef = useModalA11y<HTMLDivElement>(true, onClose);
  const [title, setTitle] = useState(clip.title ?? "");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [niche, setNiche] = useState("");
  const [hasChapters, setHasChapters] = useState(false);
  const [hasCaptions, setHasCaptions] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SeoScoreResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleScore() {
    if (!title.trim() || !description.trim() || !niche.trim()) {
      setError(i18n.t("myClips.fillInTitleDescriptionAnd"));
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await confirmedFetch("/api/seo-score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          tags: tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 15),
          niche: niche.trim(),
          hasChapters,
          hasCaptions,
        }),
      });
      /* null = user cancelled the credit confirmation */
      if (!res) { setLoading(false); return; }
      const data = await res.json() as {
        result?: SeoScoreResult;
        error?: string;
        message?: string;
      };
      if (res.status === 402 || data.error === "out_of_credits") {
        refreshProfile();
        toast({
          title: i18n.t("myClips.notEnoughVisualBucs"),
          description: i18n.t("myClips.seoScoreCosts75Visual"),
          variant: "destructive",
        });
        setLoading(false);
        return;
      }
      if (!res.ok || !data.result) {
        throw new Error(apiErrorMessage(data, i18n.t("myClips.seoScoreFailed")));
      }
      setResult(data.result);
      refreshProfile();
    } catch (err) {
      setError(plainErrorText(err, i18n.t("myClips.seoScoreFailed")));
    } finally {
      setLoading(false);
    }
  }

  const needsTitleFix = result !== null && result.dimensions.titleStrength < 70;
  const needsDescFix = result !== null && result.dimensions.descriptionQuality < 70;

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />

      {/* Panel */}
      <div className="relative z-10 w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-white/[0.10] bg-zinc-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.07] sticky top-0 bg-zinc-950 z-10">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-primary/15 border border-primary/25 flex items-center justify-center shrink-0">
              <Gauge className="h-4 w-4 text-primary" />
            </div>
            <div>
              <p className="text-sm font-bold text-white">{t("myClips.videoSEOScore")}</p>
              <p className="text-[11px] text-white/50">{t("myClips.n75VisualBucsTitleDescription")}</p>
            </div>
          </div>
          <button
            aria-label={t("myClips.close")}
            onClick={onClose}
            className="h-8 w-8 flex items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.03] text-white/50 hover:text-white transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          {!result ? (
            /* ── Input form ── */
            <>
              <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5 flex items-center gap-3">
                <div className="h-10 w-10 rounded-lg bg-black border border-white/[0.06] overflow-hidden shrink-0">
                  <video src={clip.video_url} poster={clip.thumbnail_url ?? undefined} preload="none" className="w-full h-full object-cover" muted />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">{clip.title || t("myClips.sceneClip")}</p>
                  <p className="text-[10px] text-white/50">{t("myClips.scoreThisClipSPublish")}</p>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.title2")}</label>
                <input aria-label={t("myClips.title2")}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("myClips.titleAsItWillAppear")}
                  maxLength={150}
                  className={seoInputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.description")}</label>
                <textarea aria-label={t("myClips.description")}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("myClips.pasteFullDescriptionAsIt")}
                  rows={4}
                  maxLength={5000}
                  className={`${seoInputClass} resize-y`}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.tags")} <span className="normal-case font-normal text-white/50">{t("myClips.commaSeparated")}</span></label>
                <input aria-label={t("myClips.tagsCommaSeparated")}
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder={t("myClips.aiMusicCreatorTipsBehind")}
                  className={seoInputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.niche")}</label>
                <input aria-label={t("myClips.niche")}
                  value={niche}
                  onChange={(e) => setNiche(e.target.value)}
                  placeholder={t("myClips.eGAIMusicProduction")}
                  maxLength={100}
                  className={seoInputClass}
                />
              </div>

              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-sm text-white/60 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasChapters}
                    onChange={(e) => setHasChapters(e.target.checked)}
                    className="h-4 w-4 rounded accent-amber-500"
                  /> {t("myClips.hasChapters")} </label>
                <label className="flex items-center gap-2 text-sm text-white/60 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasCaptions}
                    onChange={(e) => setHasCaptions(e.target.checked)}
                    className="h-4 w-4 rounded accent-amber-500"
                  /> {t("myClips.hasCaptions")} </label>
              </div>

              {error && (
                <div className="rounded-xl border border-red-400/20 bg-red-400/[0.05] px-3 py-2.5">
                  <p role="alert" className="text-[11px] text-red-300">{error}</p>
                </div>
              )}

              <button
                onClick={handleScore}
                disabled={loading}
                className="w-full py-2.5 rounded-xl text-sm font-bold bg-primary text-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-primary/90 transition-colors flex items-center justify-center gap-2"
              >
                {loading ? (
                  <><Loader2 className="h-4 w-4 animate-spin" /> {t("myClips.scoring")}</>
                ) : (
                  <><Target className="h-4 w-4" /> {t("myClips.scoreMySEO75Visual")}</>
                )}
              </button>
            </>
          ) : (
            /* ── Results ── */
            <>
              {/* Overall score */}
              <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-5 py-4 flex items-center gap-5">
                <div className="relative h-20 w-20 shrink-0">
                  <svg viewBox="0 0 80 80" className="h-20 w-20 -rotate-90">
                    <circle cx="40" cy="40" r="34" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="8" />
                    <circle
                      cx="40" cy="40" r="34" fill="none"
                      stroke={result.overallScore >= 80 ? "#4ade80" : result.overallScore >= 60 ? "#fbbf24" : "#f87171"}
                      strokeWidth="8" strokeLinecap="round"
                      strokeDasharray={`${(result.overallScore / 100) * 2 * Math.PI * 34} ${2 * Math.PI * 34}`}
                    />
                  </svg>
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className={`text-2xl font-black ${scoreTint(result.overallScore)}`}>{result.overallScore}</span>
                  </div>
                </div>
                <div>
                  <p className="text-sm font-bold text-white">{t("myClips.publishReadiness")}</p>
                  <p className="text-[11px] text-white/50 mt-1 leading-relaxed">
                    {result.overallScore >= 80
                      ? t("myClips.lockedInPublishItPackaging")
                      : result.overallScore >= 60
                        ? t("myClips.solidBonesButFewFixes")
                        : t("myClips.needsWorkBeforePublishingFix")}
                  </p>
                </div>
              </div>

              {/* Dimensions */}
              <div className="space-y-2">
                {SEO_DIMENSIONS.map((dim) => {
                  const score = result.dimensions[dim.key];
                  return (
                    <div key={dim.key} className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-xs font-bold text-white/70">{dim.label}</span>
                        <span className={`text-xs font-black ${scoreTint(score)}`}>{score}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                        <div className={`h-full rounded-full ${barTint(score)} transition-all`} style={{ width: `${score}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Issues */}
              {result.issues.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.fixBeforePublishing")}</p>
                  {result.issues.map((issue, idx) => (
                    <div key={idx} className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5">
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-[9px] font-black uppercase tracking-wider rounded-full border px-1.5 py-0.5 ${severityStyle(issue.severity)}`}>
                          {issue.severity}
                        </span>
                        <p className="text-xs font-bold text-white/85">{issue.message}</p>
                      </div>
                      <p className="text-[11px] text-white/50 leading-relaxed">
                        <span className="text-primary font-bold">{t("myClips.fix")} </span>{issue.fix}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {/* AI rewrites */}
              <div className="space-y-2">
                <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.rewritesReadyToUse")}</p>
                <div className="rounded-xl border border-primary/20 bg-primary/[0.04] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold text-primary uppercase tracking-wider mb-1">{t("myClips.optimizedTitle")}</p>
                      <p className="text-sm font-bold text-white leading-snug">{result.optimizedTitle}</p>
                    </div>
                    <CopyTextBtn text={result.optimizedTitle} label="title" />
                  </div>
                </div>
                <div className="rounded-xl border border-primary/20 bg-primary/[0.04] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold text-primary uppercase tracking-wider mb-1">{t("myClips.optimizedFirst150Chars")}</p>
                      <p className="text-xs text-white/80 leading-relaxed">{result.optimizedDescriptionFirst150}</p>
                    </div>
                    <CopyTextBtn text={result.optimizedDescriptionFirst150} label="text" />
                  </div>
                </div>
              </div>

              {/* Handoffs — low scores route to the fixer tools */}
              {(needsTitleFix || needsDescFix) && (
                <div className="space-y-2">
                  <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("myClips.scoreTooLowFixIt")}</p>
                  {needsTitleFix && (
                    <Link href="/titles" onClick={onClose} className="block">
                      <div className="rounded-xl border border-primary/25 bg-primary/[0.06] px-4 py-3 flex items-center justify-between hover:bg-primary/10 transition-colors">
                        <div>
                          <p className="text-xs font-bold text-white">{t("myClips.fixWithTitleStudio")}</p>
                          <p className="text-[10px] text-white/50">{t("myClips.aiWrites10ClickRanked")}</p>
                        </div>
                        <ChevronRight className="h-4 w-4 text-primary shrink-0" />
                      </div>
                    </Link>
                  )}
                  {needsDescFix && (
                    <Link href="/titles" onClick={onClose} className="block">
                      <div className="rounded-xl border border-primary/25 bg-primary/[0.06] px-4 py-3 flex items-center justify-between hover:bg-primary/10 transition-colors">
                        <div>
                          <p className="text-xs font-bold text-white">{t("myClips.rewriteDescriptionInTitleStudio")}</p>
                          <p className="text-[10px] text-white/50">{t("myClips.fullDescriptionTimestampsCTATemplate")}</p>
                        </div>
                        <ChevronRight className="h-4 w-4 text-primary shrink-0" />
                      </div>
                    </Link>
                  )}
                </div>
              )}

              {error && (
                <div className="rounded-xl border border-red-400/20 bg-red-400/[0.05] px-3 py-2.5">
                  <p role="alert" className="text-[11px] text-red-300">{error}</p>
                </div>
              )}

              <button
                onClick={() => { setResult(null); setError(null); }}
                className="w-full py-2.5 rounded-xl text-sm font-bold text-white/50 border border-white/[0.07] bg-white/[0.02] hover:text-white/80 transition-colors"
              > {t("myClips.scoreAgainWithNewInputs")} </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ─── Clip Card ────────────────────────────────────────────────────────────── */
function ClipCard({
  clip,
  characterName,
  onDelete,
  onAttach,
  onSeoScore,
}: {
  clip: GeneratedClip;
  characterName?: string | null;
  onDelete: (id: string) => void;
  onAttach: (clip: GeneratedClip) => void;
  onSeoScore: (clip: GeneratedClip) => void;
}) {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const [showPrompt, setShowPrompt] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  async function handleExtractAudio() {
    setExtracting(true);
    try {
      const res = await confirmedFetch("/api/extract-audio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoUrl: clip.video_url, format: "mp3" }),
        overrideCost: 50,
        overrideFeature: t("myClips.extractAudio"),
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(apiErrorMessage(data, t("myClips.extractAudioFailed")));
      }
      setAudioUrl(data.url);
      toast({ title: t("myClips.extractAudioDone") });
    } catch (err) {
      toast({
        title: t("myClips.extractAudioFailed"),
        description:
          plainErrorText(err, t("myClips.extractAudioRefunded")),
      });
    } finally {
      setExtracting(false);
    }
  }

  return (
    <div className={`rounded-2xl border overflow-hidden ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
      {/* Video preview */}
      <div className="relative bg-black aspect-[9/16] max-h-72 w-full overflow-hidden">
        <video
          src={clip.video_url}
          controls
          playsInline
          className="w-full h-full object-contain"
        />
      </div>

      {/* Info */}
      <div className="px-4 py-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-white truncate">
              {clip.title || t("myClips.sceneClip")}
            </p>
            <div className="flex items-center gap-1.5 mt-0.5">
              <Calendar className="h-3 w-3 text-white/50 shrink-0" />
              <p className="text-[11px] text-white/50">{formatDate(clip.created_at)}</p>
            </div>
            {characterName && (
              <p className="text-[11px] text-[#C9A84C] mt-0.5 truncate">{t("myClips.madeAs")} {characterName}</p>
            )}
          </div>
          <span className="flex items-center gap-1 text-[10px] font-bold text-green-400 bg-green-400/10 border border-green-400/20 rounded-full px-2 py-0.5 shrink-0">
            <span className="h-1.5 w-1.5 rounded-full bg-green-400" />
            {t("myClips.ready")}
          </span>
        </div>

        {/* Prompt toggle */}
        {clip.prompt && (
          <div>
            <button aria-expanded={showPrompt}
              onClick={() => setShowPrompt((s) => !s)}
              className="text-[10px] text-white/50 hover:text-white/60 transition-colors flex items-center gap-1"
            >
              <Film className="h-3 w-3" />
              {showPrompt ? t("myClips.hidePrompt") : t("myClips.showPrompt")}
            </button>
            {showPrompt && (
              <p className="mt-1.5 text-[11px] text-white/50 leading-relaxed bg-white/[0.02] border border-white/[0.05] rounded-lg px-3 py-2">
                {clip.prompt}
              </p>
            )}
          </div>
        )}

        {/* Attach button */}
        <button
          onClick={() => onAttach(clip)}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl text-[11px] font-bold text-primary border border-primary/25 bg-primary/5 hover:bg-primary/10 hover:border-primary/40 transition-colors"
        >
          <Link2 className="h-3.5 w-3.5" />
          {t("myClips.attachToScene")}
        </button>

        {/* SEO Score — pre-publish audit of title + description + tags */}
        <button
          onClick={() => onSeoScore(clip)}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl text-[11px] font-bold text-amber-400 border border-amber-400/25 bg-amber-400/5 hover:bg-amber-400/10 hover:border-amber-400/40 transition-colors"
        >
          <Target className="h-3.5 w-3.5" /> {t("myClips.seoScore")} <span className="text-white/50 font-normal">· 75</span>
        </button>

        {/* Extract audio — pull the MP3 out of this clip */}
        {audioUrl ? (
          <a
            href={audioUrl}
            download
            target="_blank"
            rel="noopener noreferrer"
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl text-[11px] font-bold text-green-400 border border-green-400/25 bg-green-400/5 hover:bg-green-400/10 hover:border-green-400/40 transition-colors"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {t("myClips.downloadMp3")}
          </a>
        ) : (
          <button
            onClick={handleExtractAudio}
            disabled={extracting}
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl text-[11px] font-bold text-sky-300 border border-sky-400/25 bg-sky-400/5 hover:bg-sky-400/10 hover:border-sky-400/40 transition-colors disabled:opacity-40"
          >
            {extracting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Film className="h-3.5 w-3.5" />
            )}
            {extracting ? t("myClips.extracting") : t("myClips.extractAudio")}{" "}
            <span className="text-white/50 font-normal">· {t("myClips.extractAudioCost")}</span>
          </button>
        )}

        {/* Publish to showcase (opt-in) */}
        <PublishToShowcase
          mediaType="video"
          mediaUrl={clip.video_url}
          thumbnailUrl={clip.thumbnail_url}
          defaultTitle={clip.title || t("myClips.mySceneClip")}
        />

        {/* Publish to my profile: clip → /publish prefilled → live */}
        <PublishToProfileButton
          type="video"
          category="video"
          videoUrl={clip.video_url}
          title={clip.title || t("myClips.mySceneClip")}
          artworkUrl={clip.thumbnail_url ?? undefined}
          from="/my-clips"
          fromLabel={t("myClips.pageTitle")}
        />

        {/* Client review link (CapCut parity) — free shareable feedback page */}
        <ShareForReviewButton
          videoUrl={clip.video_url}
          title={clip.title || t("myClips.mySceneClip")}
          sourceType="clip"
          sourceId={clip.id}
        />

        {/* Creator feedback inbox — surfaces client comments on this clip */}
        <ReviewFeedbackBadge
          videoUrl={clip.video_url}
          sourceType="clip"
          sourceId={clip.id}
          projectId={clip.project_id}
        />

        {/* Actions */}
        <div className="flex items-center justify-between pt-1 border-t border-white/[0.05]">
          <CopyBtn text={clip.video_url} />
          <div className="flex items-center gap-1">
            {confirmDelete ? (
              <>
                <span className="text-[10px] text-white/50 mr-1">{t("myClips.deleteConfirm")}</span>
                <button
                  onClick={() => { onDelete(clip.id); setConfirmDelete(false); }}
                  className="text-[10px] font-bold text-red-400 hover:text-red-300 transition-colors px-2 py-1"
                >{t("myClips.yes")}</button>
                <button
                  onClick={() => setConfirmDelete(false)}
                  className="text-[10px] text-white/50 hover:text-white/60 transition-colors px-2 py-1"
                >{t("myClips.no")}</button>
              </>
            ) : (
              <button
                aria-label={t("myClips.deleteClip")}
                onClick={() => setConfirmDelete(true)}
                className="h-7 w-7 flex items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.02] text-white/50 hover:text-red-400 hover:border-red-500/20 hover:bg-red-500/5 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── Page ─────────────────────────────────────────────────────────────────── */
export default function MyClips() {
  const { t } = useTranslation();
  usePageTitle(t("myClips.pageTitle"), t("myClips.pageDescription"));
  const { getAccessToken } = useAuth();
  const { toast } = useToast();

  const [clips, setClips] = useState<GeneratedClip[]>([]);
  /* Vault id → character name, for the "Made as …" line (0142, G8).
     Best-effort: clips without a resolvable character show nothing. */
  const [vaultNames, setVaultNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attachingClip, setAttachingClip] = useState<GeneratedClip | null>(null);
  const [seoClip, setSeoClip] = useState<GeneratedClip | null>(null);

  const stableGetAccessToken = useCallback(getAccessToken, [getAccessToken]);

  useEffect(() => {
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/generated-clips", {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { clips: GeneratedClip[] };
        setClips(data.clips ?? []);
        /* Resolve character names for the clips that carry one. */
        try {
          const vRes = await fetch("/api/artist-vaults", {
            headers: { Authorization: `Bearer ${token ?? ""}` },
          });
          if (vRes.ok) {
            const vData = (await vRes.json()) as { vaults?: Array<{ id: string; artist_name?: string }> };
            const map: Record<string, string> = {};
            for (const v of vData.vaults ?? []) {
              if (v.id && v.artist_name) map[v.id] = v.artist_name;
            }
            setVaultNames(map);
          }
        } catch {
          /* names are a display nicety — never fail the list over them */
        }
      } catch (err) {
        setError(plainErrorText(err, t("myClips.failedToLoadClips")));
      } finally {
        setLoading(false);
      }
    })();
  }, [getAccessToken]);

  async function handleDelete(id: string) {
    try {
      const token = await getAccessToken();
      await fetch(`/api/generated-clips/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token ?? ""}` },
      });
      setClips((prev) => prev.filter((c) => c.id !== id));
      toast({ title: t("myClips.clipDeleted") });
    } catch {
      toast({ title: t("myClips.errorDelete"), variant: "destructive" });
    }
  }

  return (
    <div className="min-h-screen bg-black text-white">

      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[600px] h-[300px] bg-yellow-600/6 rounded-full blur-[100px]" />
      </div>

      {/* Attach Modal */}
      {attachingClip && (
        <AttachModal
          clip={attachingClip}
          onClose={() => setAttachingClip(null)}
          getAccessToken={stableGetAccessToken}
          onSuccess={() => { /* toast already shown inside */ }}
        />
      )}

      {/* SEO Score Modal */}
      {seoClip && (
        <SeoScoreModal
          clip={seoClip}
          onClose={() => setSeoClip(null)}
        />
      )}

      <div className="relative z-10 max-w-5xl mx-auto px-5 md:px-8 py-10 md:py-14">

        {/* Header */}
        <SectionBoundary name="my-clips-header">
        <Link href="/my-projects" className="inline-flex items-center gap-2 text-sm text-white/50 hover:text-white transition-colors mb-8 group">
          <ArrowLeft className="h-4 w-4 group-hover:-translate-x-0.5 transition-transform" />
          {t("myClips.backToProjects")}
        </Link>

        <div className="mb-8 flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-primary flex items-center justify-center shrink-0">
              <Video className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight">{t("myClips.title")}</h1>
              <p className="text-white/50 text-sm">
                {loading ? t("myClips.loading") : t("myClips.lengthClipSGenerated", { length: clips.length, s: clips.length !== 1 ? "s" : "" })}
              </p>
            </div>
          </div>
          <Link href="/make-video">
            <Button className="gold-glow font-bold gap-2">
              <Video className="h-4 w-4" /> {t("myClips.generateNew")} </Button>
          </Link>
        </div>
        </SectionBoundary>

        {/* Explainer */}
        {!loading && clips.length > 0 && (
          <SectionBoundary name="my-clips-explainer">
            <div className="mb-6 flex items-start gap-3 p-3.5 rounded-xl border border-primary/15 bg-primary/5">
              <Link2 className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <p className="text-[12px] text-white/50 leading-relaxed"> {t("myClips.use")} <span className="text-primary font-semibold">{t("myClips.attachToScene")}</span> {t("myClips.onAnyClipToLink")} <span className="text-green-400 font-semibold">{t("myClips.clipReady")}</span> {t("myClips.onSceneCard")} </p>
            </div>
          </SectionBoundary>
        )}

        {/* Loading */}
        {loading && (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="flex items-start gap-3 p-4 rounded-xl border border-red-500/25 bg-red-500/5">
            <AlertCircle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-sm text-red-300">{error}</p>
          </div>
        )}

        {/* Empty */}
        {!loading && !error && clips.length === 0 && (
          <div className="text-center py-20">
            <div className="h-16 w-16 rounded-2xl bg-white/[0.03] border border-white/[0.06] flex items-center justify-center mx-auto mb-4">
              <Film className="h-7 w-7 text-white/50" />
            </div>
            <h2 className="text-lg font-bold text-white/60 mb-2">{t("myClips.noClips")}</h2>
            <p className="text-sm text-white/50 mb-6 max-w-sm mx-auto">
              {t("myClips.noClipsHint")}
            </p>
            <Link href="/make-video">
              <Button className="gold-glow font-bold gap-2">
                <Video className="h-4 w-4" /> {t("myClips.videoForSong")} </Button>
            </Link>
          </div>
        )}

        {/* Grid */}
        {!loading && clips.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {clips.map((clip) => (
              <SectionBoundary key={clip.id} name="my-clips-clip-card" variant="compact">
                <ClipCard
                  clip={clip}
                  characterName={clip.artist_vault_id ? vaultNames[clip.artist_vault_id] ?? null : null}
                  onDelete={handleDelete}
                  onAttach={setAttachingClip}
                  onSeoScore={setSeoClip}
                />
              </SectionBoundary>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
