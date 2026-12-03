import { plainErrorText } from "../lib/api-error";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

import {
  FolderOpen, Trash2, Loader2, Music, Video, Film, Download,
  Image as ImageIcon, Mic2, Copy, Check, X, ArrowLeft, FileText, FileDown, BarChart2,
  FileEdit, Play, ExternalLink, Clock, RefreshCcw, History, Globe,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsAdmin } from "@/lib/use-is-admin";
import { downloadTxt, downloadPdf } from "@/lib/export-utils";
import type { SongStructure } from "@/lib/song-structure";
import { SongSectionAnalysis } from "@/components/SongSectionAnalysis";
import { MusicVideoTimeline } from "@/components/MusicVideoTimeline";
import { OpenVideoEditorButton } from "@/components/OpenVideoEditorButton";
import { ShareForReviewButton, ReviewFeedbackBadge } from "@/components/ShareForReview";
import type { SceneData } from "@/lib/scene-parser";
import { deriveProjectContext } from "@/lib/prompt-improve";
import { usePageTitle } from "@/hooks/use-page-title";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { formatBucs } from "@/lib/visual-bucs";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import MyClips from "@/pages/my-clips";
import SongsPage from "@/pages/songs";
import { parseMyProjectsTab, type MyProjectsTab } from "@/lib/my-projects-tabs";
import HubProjectsSection from "@/components/HubProjectsSection";
import { deriveProjectTruth } from "@/lib/project-truth";
import { ThemedSharkImage } from "@/components/ThemedSharkImage";
import { SectionBoundary } from "@/components/SectionBoundary";

/** Project types that can be opened in the Video Editor. */
function isVideoProject(projectType: string): boolean {
  return (
    projectType === "Make a Music Video" ||
    projectType === "Make Song + Video" ||
    projectType === "Promo Clip Maker" ||
    projectType === "MUSIC_VIDEO"
  );
}

/* Display names for project types — stored values stay stable so old
   projects keep working; only what the user sees changes. */
const TYPE_DISPLAY_KEYS: Record<string, string> = {
  "Make Song + Video": "myProjects.typeStartFromScratch",
  "Make a Music Video": "myProjects.typeVideoForMySong",
};
function displayProjectType(projectType: string, t: (key: string) => string): string {
  const key = TYPE_DISPLAY_KEYS[projectType];
  return key ? t(key) : projectType;
}

interface ExportRecord {
  final_video_url: string;
  export_status: string;
  export_created_at: string;
  clips_used: number;
  audio_used: boolean;
  timeline_order?: string[];
}

interface Project {
  id: string;
  title: string;
  project_type: string;
  artist_name: string | null;
  song_title: string | null;
  genre: string | null;
  mood: string | null;
  input_data: Record<string, unknown> | null;
  output_data: {
    result?: string;
    songStructure?: SongStructure;
    scenes?: SceneData[];
    final_video_url?: string;
    export_status?: string;
    export_created_at?: string;
    clips_used?: number;
    audio_used?: boolean;
    timeline_order?: string[];
  } | null;
  credits_used: number;
  created_at: string;
}

/* A saved AI Website Builder project (migration 0196) — the summary
   shape of GET /api/website-builder/projects. The full files live
   behind the builder's version endpoints; this tab lists and opens,
   it never renders a stored preview (none exists — the preview
   renders live inside the builder). */
interface WebsiteBuildRow {
  id: string;
  name: string;
  template: string;
  templateLabel: string;
  versionCount: number;
  latestVersion: number;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
}

const WEBSITE_TEMPLATE_LABEL_KEYS: Record<string, string> = {
  "artist-site": "websiteBuilder.templateArtistSite",
  "press-kit": "websiteBuilder.templatePressKit",
  "link-in-bio": "websiteBuilder.templateLinkInBio",
  "tour-page": "websiteBuilder.templateTourPage",
};

function extractLyricsFromProject(project: Project): string | null {
  const inputLyrics = project.input_data?.["lyrics"];
  if (typeof inputLyrics === "string" && inputLyrics.length > 10) return inputLyrics;
  const inputExisting = project.input_data?.["existingLyrics"];
  if (typeof inputExisting === "string" && inputExisting.length > 10) return inputExisting;
  const result = project.output_data?.result ?? "";
  const match = result.match(/##\s*FULL LYRICS\s*\n([\s\S]+?)(?=\n##|$)/i);
  if (match) {
    const extracted = match[1].trim();
    if (extracted.length > 10) return extracted;
  }
  return null;
}

const TYPE_ICONS: Record<string, React.ReactNode> = {
  "Make a Song":       <Music className="h-4 w-4" />,
  "Make a Music Video":<Video className="h-4 w-4" />,
  "Make Song + Video": <Mic2 className="h-4 w-4" />,
  "Promo Clip Maker":  <Film className="h-4 w-4" />,
  "Thumbnail Maker":   <ImageIcon className="h-4 w-4" />,
};

const TYPE_COLORS: Record<string, string> = {
  "Make a Song":        "text-[#C9A84C]",
  "Make a Music Video": "text-blue-400",
  "Make Song + Video":  "text-pink-400",
  "Promo Clip Maker":   "text-green-400",
  "Thumbnail Maker":    "text-[#C9A84C]",
};
const TYPE_GRADIENTS: Record<string, string> = {
  "Make a Song":        "from-yellow-500/30 via-amber-600/10 to-black/40",
  "Make a Music Video": "from-blue-500/30 via-blue-600/10 to-black/40",
  "Make Song + Video":  "from-pink-500/30 via-pink-600/10 to-black/40",
  "Promo Clip Maker":   "from-green-500/30 via-emerald-600/10 to-black/40",
  "Thumbnail Maker":    "from-orange-500/30 via-amber-600/10 to-black/40",
};

/* ─── Result Modal ─── */
function ResultModal({
  project,
  onClose,
  onScenesSaved,
  onExportComplete,
}: {
  project: Project;
  onClose: () => void;
  onScenesSaved?: (scenes: SceneData[]) => void;
  onExportComplete?: (record: ExportRecord) => void;
}) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const content = project.output_data?.result ?? "";
  const dialogRef = useModalA11y<HTMLDivElement>(true, onClose);
  const [copied, setCopied] = useState(false);
  const [localSongStructure, setLocalSongStructure] = useState<SongStructure | null>(
    project.output_data?.songStructure ?? null
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [modalScenes, setModalScenes] = useState<SceneData[]>(project.output_data?.scenes ?? []);

  const audioUrl =
    (project.input_data?.["audioUrl"] as string | undefined) ??
    (project.input_data?.["audio_url"] as string | undefined) ??
    null;

  const { videoStyle, platform, artistVault: artistVaultPayload } = deriveProjectContext(
    project.input_data,
  );

  const existingExport: ExportRecord | null =
    project.output_data?.final_video_url
      ? {
          final_video_url: project.output_data.final_video_url,
          export_status: project.output_data.export_status ?? "completed",
          export_created_at: project.output_data.export_created_at ?? "",
          clips_used: project.output_data.clips_used ?? 0,
          audio_used: project.output_data.audio_used ?? false,
          timeline_order: project.output_data.timeline_order,
        }
      : null;

  const lyrics = extractLyricsFromProject(project);

  async function handleAnalyze() {
    if (!lyrics) return;
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const token = await getAccessToken();
      const res = await confirmedFetch("/api/analyze-sections", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({ lyrics }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      if (!res.ok) throw new Error(t("myProjects.analysisFailed"));
      const data = (await res.json()) as SongStructure;
      setLocalSongStructure(data);
    } catch {
      setAnalyzeError(t("myProjects.analysisFailedRetry"));
    } finally {
      setAnalyzing(false);
    }
  }

  function handleCopy() {
    navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleTxt() {
    downloadTxt({
      projectType: project.project_type,
      artistName:  project.artist_name,
      songTitle:   project.song_title,
      genre:       project.genre,
      mood:        project.mood,
      createdAt:   project.created_at,
      result:      content,
    });
  }

  function handlePdf() {
    downloadPdf({
      projectType: project.project_type,
      artistName:  project.artist_name,
      songTitle:   project.song_title,
      genre:       project.genre,
      mood:        project.mood,
      createdAt:   project.created_at,
      result:      content,
    });
  }

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-start justify-center bg-black/80 backdrop-blur-sm overflow-y-auto p-4 py-10">
      <div className="w-full max-w-3xl bg-[#0d0d0d] border border-white/[0.08] rounded-2xl shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.06]">
          <div>
            <p className="text-xs text-primary font-bold uppercase tracking-widest mb-0.5">
              {displayProjectType(project.project_type, t)}
            </p>
            <h2 className="text-lg font-black text-white">{project.title}</h2>
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {isVideoProject(project.project_type) && (
              <OpenVideoEditorButton
                projectId={project.id}
                size="sm"
                testId="btn-modal-open-video-editor"
              />
            )}
            <Button size="sm" variant="outline" onClick={handleCopy}
              className="border-white/10 bg-white/5 text-white hover:bg-white/10 gap-2"
              data-testid="btn-modal-copy">
              {copied ? <Check className="h-4 w-4 text-green-400" /> : <Copy className="h-4 w-4" />}
              {copied ? t("myProjects.copied") : t("myProjects.copyAll")}
            </Button>
            <Button size="sm" variant="outline" onClick={handleTxt}
              className="border-white/10 bg-white/5 text-white hover:bg-white/10 gap-2"
              data-testid="btn-modal-txt">
              <FileText className="h-4 w-4" /> TXT
            </Button>
            <Button size="sm" variant="outline" onClick={handlePdf}
              className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 gap-2"
              data-testid="btn-modal-pdf">
              <FileDown className="h-4 w-4" /> PDF
            </Button>
            <button aria-label="Close" onClick={onClose}
              className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-white hover:bg-white/5 transition-colors"
              data-testid="btn-modal-close">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Analyze Song Sections (shown when lyrics exist) */}
        {lyrics && (
          <div className="px-6 pt-4">
            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={handleAnalyze}
                disabled={analyzing}
                className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-colors border border-primary/25 bg-primary/10 text-primary hover:bg-primary/20 disabled:opacity-50"
              >
                {analyzing ? (
                  <><Loader2 className="h-4 w-4 animate-spin" /> {t("myProjects.analyzing")}</>
                ) : localSongStructure ? (
                  <><BarChart2 className="h-4 w-4" /> {t("myProjects.reanalyzeSections")}</>
                ) : (
                  <><BarChart2 className="h-4 w-4" /> {t("myProjects.findHookVerses")}</>
                )}
              </button>
              {localSongStructure && !analyzing && (
                <span className="text-xs text-primary/60 flex items-center gap-1.5">
                  <Check className="h-3 w-3" /> {t("myProjects.analysisComplete")}
                </span>
              )}
              {analyzeError && <p className="text-xs text-red-400/80">{analyzeError}</p>}
            </div>
            {localSongStructure && (
              <div className="mt-4">
                <SongSectionAnalysis analysis={localSongStructure} />
              </div>
            )}
          </div>
        )}

        {/* Client review (CapCut parity) — share the exported video for timestamped feedback */}
        {existingExport?.final_video_url && (
          <div className="px-6 pb-4 space-y-2">
            <ShareForReviewButton
              videoUrl={existingExport.final_video_url}
              title={project.title}
              sourceType="project_export"
              sourceId={project.id}
            />
            <ReviewFeedbackBadge
              videoUrl={existingExport.final_video_url}
              sourceType="project_export"
              sourceId={project.id}
              projectId={project.id}
            />
          </div>
        )}

        {/* Music Video Timeline (shown when scenes were saved with the project) */}
        {modalScenes.length > 0 && (
          <div className="px-6 pb-4">
            <MusicVideoTimeline
              scenes={modalScenes}
              onScenesChange={setModalScenes}
              projectId={project.id}
              audioUrl={audioUrl}
              onSaveSuccess={() => onScenesSaved?.(modalScenes)}
              existingExport={existingExport}
              onExportComplete={onExportComplete}
              artistVault={artistVaultPayload}
              videoStyle={videoStyle}
              platform={platform}
            />
          </div>
        )}

        <div className="p-6">
          {content ? (
            <pre className="whitespace-pre-wrap font-sans text-sm text-white/70 leading-relaxed">
              {content}
            </pre>
          ) : (
            <p className="text-white/50 italic text-sm">{t("myProjects.noContentSaved")}</p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ─── Project Card ─── */
function ProjectCard({
  project,
  onDelete,
  onOpen,
}: {
  project: Project;
  onDelete: (id: string) => void;
  onOpen: (project: Project) => void;
}) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const isLight = useIsLightTheme();

  const date = new Date(project.created_at).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });
  const displayTitle =
    project.title ||
    [project.artist_name, project.song_title].filter(Boolean).join(" — ") ||
    project.project_type;

  // Light theme: golden cream marble instead of pastel type colors.
  // Dark theme: keep the existing colored accents.
  const iconColor = isLight
    ? "text-[#8a6d2f]"
    : (TYPE_COLORS[project.project_type] ?? "text-primary");
  const icon = TYPE_ICONS[project.project_type] ?? <FolderOpen className="h-4 w-4" />;
  // Light theme: golden cream marble headers instead of pastel gradients.
  const headerGradient = isLight
    ? "from-[#FFFDF8] via-[#F7F1E3] to-[#EFE6D0]"
    : (TYPE_GRADIENTS[project.project_type] ?? "from-primary/30 via-primary/10 to-black/40");

  /* Project truth (audit rank 8): the card states what the project
     actually is — completed, export-failed, or in-progress with the
     real scene counts — derived only from the row's saved data,
     never an invented percentage. */
  const truth = deriveProjectTruth(project, isVideoProject(project.project_type));

  const savedScenes = (project.output_data?.scenes ?? []) as { demoClipUrl?: string | null; provider?: string | null }[];
  const clipCount = savedScenes.filter((s) => s.demoClipUrl).length;
  const clipUrls = savedScenes
    .map((s) => s.demoClipUrl)
    .filter((u): u is string => !!u)
    .slice(0, 3);

  function handleDelete() {
    if (!confirm(t("myProjects.deleteProjectConfirm", { title: displayTitle }))) return;
    setDeleting(true);
    onDelete(project.id);
  }

  return (
    <div
      className={`group rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden transition-all duration-300 hover:-translate-y-1 hover:border-primary/40 hover:shadow-[0_16px_48px_rgba(0,0,0,0.6)] ${
        deleting ? "opacity-40 pointer-events-none" : ""
      }`}
    >
      {/* ── Visual header: type-tinted banner always; filmstrip videos overlay it
           when scene clips exist (if the videos fail to load, the colored band
           still shows instead of an empty strip) ── */}
      <div className={`relative overflow-hidden bg-gradient-to-br ${headerGradient} ${clipUrls.length > 0 ? "h-28 md:h-32" : "h-20 md:h-24"}`}>
        {clipUrls.length > 0 && (
          <div
            className={`absolute inset-0 flex ${isLight ? "bg-gradient-to-br from-[#FFFDF8] via-[#F7F1E3] to-[#EFE6D0]" : "bg-black"}`}
            {...(!isLight ? { "data-dark-lock": true } : {})}
          >
            {/* Themed placeholder behind videos — shows if clips fail to load */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className={isLight ? "text-[#c9a84c]/40" : "text-white/50"}>
                <div className="[&>svg]:h-10 [&>svg]:w-10">{icon}</div>
              </div>
            </div>
            {clipUrls.map((url) => (
              <video
                key={url}
                src={url}
                muted
                playsInline
                preload="metadata"
                onError={(e) => { e.currentTarget.style.display = "none"; }}
                className="flex-1 min-w-0 h-full object-cover relative"
              />
            ))}
          </div>
        )}
        {clipUrls.length === 0 && (
          <div className={`absolute inset-0 flex items-center justify-center pointer-events-none ${isLight ? "text-[#8a6d2f] opacity-[0.22]" : "text-white opacity-[0.16]"} [&>svg]:h-12 [&>svg]:w-12`}>
            {icon}
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent pointer-events-none" />
        <span className={`absolute left-4 bottom-3 inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest ${iconColor}`}>
          {icon}
          {displayProjectType(project.project_type, t)}
        </span>
      </div>
      <div className="p-4 md:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1.5 flex-nowrap">
              <span className="text-xs text-white/50 whitespace-nowrap">{date}</span>
              {project.credits_used > 0 && (
                <Badge className="text-[10px] border-white/10 bg-white/5 text-white/50 ml-1 shrink-0 whitespace-nowrap">
                  {formatBucs(project.credits_used * 100)}
                </Badge>
              )}
            </div>
            <h3 className="text-base font-bold text-white line-clamp-2 break-words">{displayTitle}</h3>
            {(project.genre || project.mood) && (
              <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                {project.genre && (
                  <span className="text-[11px] bg-white/[0.04] border border-white/[0.07] text-white/50 px-2 py-0.5 rounded-full">
                    {project.genre}
                  </span>
                )}
                {project.mood && (
                  <span className="text-[11px] bg-white/[0.04] border border-white/[0.07] text-white/50 px-2 py-0.5 rounded-full">
                    {project.mood}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isVideoProject(project.project_type) && (
              <OpenVideoEditorButton
                projectId={project.id}
                size="sm"
                className="h-8 px-3 text-xs"
                testId={`btn-open-video-editor-card-${project.id}`}
              />
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpen(project)}
              className="border-white/10 bg-white/5 text-white hover:bg-white/10 h-8 px-3 text-xs gap-1.5"
            >
              <FolderOpen className="h-3.5 w-3.5" /> {t("myProjects.open")}
            </Button>
            <button aria-label={t("myProjects.deleteProject")}
              onClick={handleDelete}
              className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-red-400 hover:bg-red-500/5 transition-colors"
              title={t("myProjects.deleteProject")}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 mt-2.5 flex-wrap">
          <span
            data-testid={`project-truth-${project.id}`}
            data-state={truth.state}
            className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
              truth.state === "completed"
                ? isLight
                  ? "border-[#c9a84c]/30 bg-[#c9a84c]/15 text-[#8a6d2f]"
                  : "border-green-500/30 bg-green-500/10 text-green-400"
                : truth.state === "export-failed"
                  ? "border-red-400/20 bg-red-400/10 text-red-400"
                  : "border-white/10 bg-white/5 text-white/50"
            }`}
          >
            {truth.state === "completed" ? (
              <><Check className="h-2.5 w-2.5" /> {t("myProjects.projectCompleted", { defaultValue: "Completed" })}</>
            ) : truth.state === "export-failed" ? (
              <><X className="h-2.5 w-2.5" /> {t("myProjects.projectExportFailed", { defaultValue: "Export failed" })}</>
            ) : truth.scenesTotal > 0 ? (
              <><Clock className="h-2.5 w-2.5" /> {t("myProjects.projectInProgressScenes", { defaultValue: "In progress — {{clips}} of {{total}} scenes have clips", clips: truth.scenesWithClips, total: truth.scenesTotal })}</>
            ) : isVideoProject(project.project_type) ? (
              <><Clock className="h-2.5 w-2.5" /> {t("myProjects.projectInProgressNoVideo", { defaultValue: "In progress — no final video yet" })}</>
            ) : (
              <><Clock className="h-2.5 w-2.5" /> {t("myProjects.projectInProgress", { defaultValue: "In progress" })}</>
            )}
          </span>
        </div>

        {clipCount > 0 && (
          <div className="flex items-center gap-1.5 mt-2.5">
            <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
              isLight
                ? "border-[#c9a84c]/30 bg-[#c9a84c]/15 text-[#8a6d2f]"
                : "border-green-500/30 bg-green-500/10 text-green-400"
            }`}>
              <svg className="h-2.5 w-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              {t("myProjects.runwayClipsSaved", { count: clipCount })}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── Draft types ─── */
interface DraftRow {
  id: string;
  workflow_type: string;
  title: string | null;
  updated_at: string;
  draft_data: {
    formValues?: Record<string, string>;
    rawResult?: string;
    scenes?: SceneData[];
  };
}

interface ClipRow {
  id: string;
  title: string | null;
  prompt: string | null;
  final_prompt: string | null;
  video_url: string | null;
  runway_job_id: string | null;
  project_id: string | null;
  status: string;
  created_at: string;
}

const WORKFLOW_LABEL_KEYS: Record<string, string> = {
  "make-video":    "myProjects.typeVideoForMySong",
  "song-and-video": "myProjects.typeStartFromScratch",
};
const WORKFLOW_PATHS: Record<string, string> = {
  "make-video":    "/make-video",
  "song-and-video": "/song-and-video",
};

/* ─── Draft card ─── */
function DraftCard({ draft, onDelete }: { draft: DraftRow; onDelete: (id: string) => void }) {
  const { t } = useTranslation();
  const [, navigate] = useLocation();
  const [deleting, setDeleting] = useState(false);
  const date = new Date(draft.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const time = new Date(draft.updated_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const labelKey = WORKFLOW_LABEL_KEYS[draft.workflow_type];
  const label = labelKey ? t(labelKey) : draft.workflow_type;
  const path  = WORKFLOW_PATHS[draft.workflow_type] ?? "/dashboard";
  const title = draft.title ?? draft.draft_data?.formValues?.["artistName"] ?? t("myProjects.unsavedDraft");

  function handleRecover() {
    navigate(path);
  }

  function handleDelete() {
    if (!confirm(t("myProjects.deleteDraftConfirm"))) return;
    setDeleting(true);
    onDelete(draft.id);
  }

  function handleDownload() {
    try {
      const blob = new Blob([JSON.stringify(draft.draft_data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `bdv-draft-${draft.id.slice(0,8)}.json`; a.click();
      URL.revokeObjectURL(url);
    } catch { /* ignore */ }
  }

  return (
    <div className={`rounded-2xl border border-yellow-500/20 bg-yellow-500/[0.03] p-5 transition-all ${deleting ? "opacity-40 pointer-events-none" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1.5 flex-wrap">
            <FileEdit className="h-3.5 w-3.5 text-yellow-400/70 shrink-0" />
            <span className="text-[11px] font-semibold text-yellow-400/60">{label}</span>
            <span className="text-white/50 text-xs">·</span>
            <Clock className="h-3 w-3 text-white/50 shrink-0" />
            <span className="text-xs text-white/50">{date} {time}</span>
          </div>
          <h3 className="text-base font-bold text-white truncate">{title}</h3>
          {draft.draft_data?.rawResult && (
            <p className="text-xs text-green-400/60 mt-1 flex items-center gap-1">
              <Check className="h-3 w-3" /> {t("myProjects.generatedContentIncluded")}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          <button aria-label={t("myProjects.downloadBackupJson")} onClick={handleDownload} title={t("myProjects.downloadBackupJson")} data-min-stars="6"
            className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-white/60 hover:bg-white/5 transition-colors">
            <Download className="h-4 w-4" />
          </button>
          <Button size="sm" onClick={handleRecover}
            className="h-8 px-3 text-xs gap-1.5 bg-yellow-500/15 text-yellow-300 border border-yellow-500/30 hover:bg-yellow-500/25">
            <RefreshCcw className="h-3.5 w-3.5" /> {t("myProjects.recover")}
          </Button>
          <button aria-label="Delete project" onClick={handleDelete}
            className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-red-400 hover:bg-red-500/5 transition-colors">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Clip card ─── */
function ClipCard({ clip, onDelete }: { clip: ClipRow; onDelete: (id: string) => void }) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const date = new Date(clip.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  function handleDelete() {
    if (!confirm(t("myProjects.deleteClipConfirm"))) return;
    setDeleting(true);
    onDelete(clip.id);
  }

  return (
    <div className={`rounded-2xl border border-white/10 bg-[#0a0a0a] overflow-hidden transition-all hover:border-white/20 ${deleting ? "opacity-40 pointer-events-none" : ""}`}>
      {clip.video_url && (
        <div className="aspect-video bg-black">
          <video
            src={clip.video_url}
            className="w-full h-full object-cover"
            controls
            preload="metadata"
          />
        </div>
      )}
      <div className="p-4">
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-white/50 mb-1">{date}</p>
            {clip.title && <p className="text-sm font-bold text-white truncate">{clip.title}</p>}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {clip.video_url && (
              <a href={clip.video_url} target="_blank" rel="noopener noreferrer"
                className="h-7 w-7 rounded-lg flex items-center justify-center text-white/50 hover:text-white/70 hover:bg-white/5 transition-colors"
                title={t("myProjects.openVideoUrl")}>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            {clip.project_id && (
              <Link href={`/video-editor?project=${clip.project_id}`}>
                <button className="h-7 px-2 rounded-lg flex items-center gap-1 text-[11px] text-white/50 hover:text-primary hover:bg-primary/5 transition-colors font-semibold">
                  <Play className="h-3 w-3" /> {t("myProjects.editor")}
                </button>
              </Link>
            )}
            <button aria-label="Delete project" onClick={handleDelete}
              className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-red-400 hover:bg-red-500/5 transition-colors">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {clip.prompt && (
          <button aria-expanded={showPrompt} onClick={() => setShowPrompt(!showPrompt)} data-min-stars="4"
            className="text-[11px] text-white/50 hover:text-white/50 transition-colors text-left w-full">
            {showPrompt ? t("myProjects.hidePrompt") : t("myProjects.showPrompt")}
          </button>
        )}
        {showPrompt && clip.prompt && (
          <p className="text-xs text-white/50 mt-2 leading-relaxed line-clamp-4">{clip.prompt}</p>
        )}
      </div>
    </div>
  );
}

interface GenerationHistoryRow {
  id:              string;
  generation_type: string | null;
  credits_used:    number | null;
  save_status:     string;
  refunded:        boolean;
  project_id:      string | null;
  created_at:      string;
  artist_name:     string | null;
  song_title:      string | null;
  video_url:       string | null;
  thumbnail_url:   string | null;
  scene_id:        string | null;
  action_label:    string | null;
  result_preview:  string | null;
  result_content:  string | null;
}

/* ─── Page ─── */
export default function MyProjects() {
  const { t } = useTranslation();
  usePageTitle(t("myProjects.pageTitle"), t("myProjects.pageDescription"));
  const { user, getAccessToken } = useAuth();
  /* The Website Builder stays AdminRoute-gated until launch (the
     owner's call) — the Websites tab mirrors that gate with
     useIsAdmin so members get an honest state instead of a door
     that silently bounces them to the dashboard. */
  const isAdmin = useIsAdmin();
  /* Every tab is deep-linkable: shipped redirects promise specific
     tabs (/generations → ?tab=history, /my-clips → ?tab=myclips,
     /songs → ?tab=songs), and the parser honors all seven ids. */
  const [tab, setTab] = useState<MyProjectsTab>(() => {
    try {
      return parseMyProjectsTab(window.location.search);
    } catch { /* non-browser — default tab */ }
    return "projects";
  });

  /* Switching tabs updates the URL in place (no remount), so a
     refresh or a copied link lands on the tab the user is looking
     at. Other params (e.g. the songs tab's song=/addToAlbum=) ride
     along untouched. */
  function selectTab(next: MyProjectsTab) {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", next);
      window.history.replaceState(null, "", url);
    } catch { /* non-browser — the tab still switched */ }
  }

  const [history, setHistory]             = useState<GenerationHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError]   = useState<string | null>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [projLoading, setProjLoading] = useState(true);
  const [projError, setProjError] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftsError, setDraftsError] = useState<string | null>(null);

  const [clips, setClips] = useState<ClipRow[]>([]);
  const [clipsLoading, setClipsLoading] = useState(false);
  const [clipsError, setClipsError] = useState<string | null>(null);

  const [websites, setWebsites] = useState<WebsiteBuildRow[]>([]);
  const [websitesLoading, setWebsitesLoading] = useState(false);
  const [websitesError, setWebsitesError] = useState<string | null>(null);

  /* Delete failures surface in-page (house failure messaging, Stack 400
     D-44) — the same deleteError banner shape HubProjectsSection uses on
     this page; never the browser's native alert dialog. */
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [openProject, setOpenProject] = useState<Project | null>(null);

  useEffect(() => {
    if (user) {
      void loadProjects();
      void loadDrafts();
      void loadClips();
      void loadWebsites();
      void loadHistory();
    }
  }, [user]);

  async function loadProjects() {
    setProjLoading(true);
    setProjError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/projects", { headers: { Authorization: `Bearer ${token ?? ""}` } });
      if (!res.ok) throw new Error(t("myProjects.failedLoadProjects"));
      const data = (await res.json()) as { projects: Project[] };
      setProjects(data.projects);
    } catch (err) {
      setProjError(plainErrorText(err, t("myProjects.failedLoadProjects")));
    } finally {
      setProjLoading(false);
    }
  }

  async function loadDrafts() {
    setDraftsLoading(true);
    setDraftsError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/drafts", { headers: { Authorization: `Bearer ${token ?? ""}` } });
      if (!res.ok) throw new Error(t("myProjects.failedLoadDrafts"));
      const data = (await res.json()) as { drafts: DraftRow[] };
      setDrafts(data.drafts);
    } catch (err) {
      setDraftsError(plainErrorText(err, t("myProjects.failedLoadDrafts")));
    } finally {
      setDraftsLoading(false);
    }
  }

  async function loadClips() {
    setClipsLoading(true);
    setClipsError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/generated-clips", { headers: { Authorization: `Bearer ${token ?? ""}` } });
      if (!res.ok) throw new Error(t("myProjects.failedLoadClips"));
      const data = (await res.json()) as { clips: ClipRow[] };
      setClips(data.clips);
    } catch (err) {
      setClipsError(plainErrorText(err, t("myProjects.failedLoadClips")));
    } finally {
      setClipsLoading(false);
    }
  }

  async function loadWebsites() {
    setWebsitesLoading(true);
    setWebsitesError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/website-builder/projects", { headers: { Authorization: `Bearer ${token ?? ""}` } });
      if (!res.ok) throw new Error(t("myProjects.failedLoadWebsites"));
      const data = (await res.json()) as { projects: WebsiteBuildRow[] };
      setWebsites(data.projects);
    } catch (err) {
      setWebsitesError(plainErrorText(err, t("myProjects.failedLoadWebsites")));
    } finally {
      setWebsitesLoading(false);
    }
  }

  async function handleDeleteProject(id: string) {
    setDeleteError(null);
    try {
      const token = await getAccessToken();
      await fetch(`/api/projects/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token ?? ""}` } });
      setProjects((prev) => prev.filter((p) => p.id !== id));
      if (openProject?.id === id) setOpenProject(null);
    } catch { setDeleteError(t("myProjects.failedDeleteProject")); }
  }

  async function handleDeleteDraft(id: string) {
    setDeleteError(null);
    try {
      const token = await getAccessToken();
      await fetch(`/api/drafts/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token ?? ""}` } });
      setDrafts((prev) => prev.filter((d) => d.id !== id));
    } catch { setDeleteError(t("myProjects.failedDeleteDraft")); }
  }

  async function handleDeleteClip(id: string) {
    setDeleteError(null);
    try {
      const token = await getAccessToken();
      await fetch(`/api/generated-clips/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token ?? ""}` } });
      setClips((prev) => prev.filter((c) => c.id !== id));
    } catch { setDeleteError(t("myProjects.failedDeleteClip")); }
  }

  async function handleDeleteWebsite(id: string) {
    setDeleteError(null);
    try {
      const token = await getAccessToken();
      await fetch(`/api/website-builder/projects/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token ?? ""}` } });
      setWebsites((prev) => prev.filter((w) => w.id !== id));
    } catch { setDeleteError(t("myProjects.failedDeleteWebsite")); }
  }

  async function loadHistory() {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/generation-history", { headers: { Authorization: `Bearer ${token ?? ""}` } });
      if (!res.ok) throw new Error(t("myProjects.failedLoadHistory"));
      const data = (await res.json()) as { history: GenerationHistoryRow[] };
      setHistory(data.history);
    } catch (err) {
      setHistoryError(plainErrorText(err, t("myProjects.failedLoadHistory")));
    } finally {
      setHistoryLoading(false);
    }
  }

  const TABS = [
    { id: "projects" as const, labelKey: "myProjects.tabProjects",          count: projects.length },
    { id: "drafts"   as const, labelKey: "myProjects.tabDrafts",            count: drafts.length },
    { id: "clips"    as const, labelKey: "myProjects.tabClips",             count: clips.length },
    { id: "myclips"  as const, labelKey: "myProjects.tabMyClips",           count: 0 },
    { id: "songs"    as const, labelKey: "myProjects.tabSongs",             count: 0 },
    { id: "websites" as const, labelKey: "myProjects.tabWebsites",          count: websites.length },
    { id: "history"  as const, labelKey: "myProjects.tabHistory",           count: history.length },
  ];

  return (
    <div className="min-h-screen bg-black text-white">

      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[600px] h-[350px] bg-yellow-600/8 rounded-full blur-[100px]" />
      </div>

      {openProject && (
        <SectionBoundary name="my-projects-result-modal">
        <ResultModal
          project={openProject}
          onClose={() => setOpenProject(null)}
          onScenesSaved={(savedScenes) => {
            const up = { ...openProject, output_data: { ...openProject.output_data, scenes: savedScenes } };
            setOpenProject(up);
            setProjects((prev) => prev.map((p) => (p.id === openProject.id ? up : p)));
          }}
          onExportComplete={(record) => {
            const up = { ...openProject, output_data: { ...openProject.output_data, ...record } };
            setOpenProject(up);
            setProjects((prev) => prev.map((p) => (p.id === openProject.id ? up : p)));
          }}
        />
        </SectionBoundary>
      )}

      <div className="relative z-10 max-w-5xl mx-auto px-5 md:px-8 py-10 md:py-14">

        <Link href="/dashboard" className="inline-flex items-center gap-2 text-sm text-white/50 hover:text-white transition-colors mb-8 group">
          <ArrowLeft className="h-4 w-4 group-hover:-translate-x-0.5 transition-transform" />
          {t("myProjects.backToDashboard")}
        </Link>

        <div className="mb-8">
          <div className="flex items-center gap-3 mb-4">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-[#fbbf24] to-[#d4a017] flex items-center justify-center shadow-[0_0_28px_rgba(251,191,36,0.35)]">
              <FolderOpen className="h-5 w-5 text-black" />
            </div>
          </div>
          <h1 className="text-4xl md:text-5xl font-black text-white tracking-tight mb-2">{t("myProjects.heading")}</h1>
          <p className="text-white/50 text-base max-w-2xl">
            {t("myProjects.subheading")}
          </p>
          <div className="mt-3 flex flex-wrap gap-4">
            <Link href="/generations" className="text-xs font-semibold text-primary hover:underline">{t("myProjects.generationsLink", { defaultValue: "Generation history →" })}</Link>
            <Link href="/import" className="text-xs font-semibold text-primary hover:underline">{t("myProjects.importLink", { defaultValue: "Import media →" })}</Link>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 mb-8 border-b border-white/[0.06] pb-0 flex-wrap">
          {TABS.map((tabItem) => (
            <button
              key={tabItem.id}
              onClick={() => selectTab(tabItem.id)}
              className={`relative px-4 py-2.5 text-sm font-semibold transition-colors ${
                tab === tabItem.id
                  ? "text-white after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-primary"
                  : "text-white/50 hover:text-white/70"
              }`}
            >
              {t(tabItem.labelKey)}
              {tabItem.count > 0 && (
                <span className={`ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                  tab === tabItem.id ? "bg-primary/20 text-primary" : "bg-white/5 text-white/50"
                }`}>{tabItem.count}</span>
              )}
            </button>
          ))}
        </div>

        {deleteError && (
          <p role="alert" className="text-sm text-red-400 font-semibold mb-3">{deleteError}</p>
        )}

        {/* ── PROJECTS TAB ── */}
        {tab === "projects" && (
          <SectionBoundary name="my-projects-tab-projects">
          <>
          <SectionBoundary name="my-projects-hub-section">
            <HubProjectsSection />
          </SectionBoundary>
          {projLoading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="h-8 w-8 animate-spin text-primary/50" />
            </div>
          ) : projError ? (
            <div className="py-16 text-center space-y-3">
              <p className="text-red-400 font-semibold">{projError}</p>
              <Button onClick={() => void loadProjects()} variant="outline" size="sm"
                className="border-white/10 bg-white/5 text-white hover:bg-white/10">{t("myProjects.tryAgain")}</Button>
            </div>
          ) : projects.length === 0 ? (
            <div className="my-projects-empty flex flex-col items-center justify-center text-center py-24 space-y-5">
              <ThemedSharkImage className="h-36 w-36 rounded-3xl object-cover border-2 border-primary/30 shadow-[0_0_40px_rgba(201,168,76,0.25)]" />
              <div className="space-y-2">
                <h2 className="text-xl font-bold text-white">{t("myProjects.noProjects")}</h2>
                <p className="text-white/50 max-w-xs">{t("myProjects.noProjectsHint")}</p>
              </div>
              <Link href="/dashboard">
                <Button className="gold-glow font-semibold gap-2"><Music className="h-4 w-4" /> {t("myProjects.goToDashboard")}</Button>
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {projects.map((project) => (
                <SectionBoundary key={project.id} variant="compact" name="my-projects-project-card">
                  <ProjectCard project={project} onDelete={handleDeleteProject} onOpen={setOpenProject} />
                </SectionBoundary>
              ))}
            </div>
          )}
          </>
          </SectionBoundary>
        )}

        {/* ── DRAFTS TAB ── */}
        {tab === "drafts" && (
          <SectionBoundary name="my-projects-tab-drafts">
          {draftsLoading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="h-8 w-8 animate-spin text-primary/50" />
            </div>
          ) : draftsError ? (
            <div className="py-16 text-center space-y-3">
              <p className="text-red-400 font-semibold">{draftsError}</p>
              <Button onClick={() => void loadDrafts()} variant="outline" size="sm"
                className="border-white/10 bg-white/5 text-white hover:bg-white/10">{t("myProjects.tryAgain")}</Button>
            </div>
          ) : drafts.length === 0 ? (
            <div className="my-projects-empty flex flex-col items-center justify-center text-center py-24 space-y-5">
              <ThemedSharkImage className="h-36 w-36 rounded-3xl object-cover border-2 border-primary/30 shadow-[0_0_40px_rgba(201,168,76,0.25)]" />
              <div className="space-y-2">
                <h2 className="text-xl font-bold text-white">{t("myProjects.noDrafts")}</h2>
                <p className="text-white/50 max-w-xs">
                  {t("myProjects.noDraftsHint")}
                </p>
              </div>
              <Link href="/dashboard">
                <Button className="gold-glow font-semibold gap-2"><Music className="h-4 w-4" /> {t("myProjects.startProject")}</Button>
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-white/50 mb-4">
                {t("myProjects.draftsHint")}
              </p>
              {drafts.map((draft) => (
                <SectionBoundary key={draft.id} variant="compact" name="my-projects-draft-card">
                  <DraftCard draft={draft} onDelete={handleDeleteDraft} />
                </SectionBoundary>
              ))}
            </div>
          )}
          </SectionBoundary>
        )}

        {/* ── GENERATED CLIPS TAB ── */}
        {tab === "clips" && (
          <SectionBoundary name="my-projects-tab-clips">
          {clipsLoading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="h-8 w-8 animate-spin text-primary/50" />
            </div>
          ) : clipsError ? (
            <div className="py-16 text-center space-y-3">
              <p className="text-red-400 font-semibold">{clipsError}</p>
              <Button onClick={() => void loadClips()} variant="outline" size="sm"
                className="border-white/10 bg-white/5 text-white hover:bg-white/10">{t("myProjects.tryAgain")}</Button>
            </div>
          ) : clips.length === 0 ? (
            <div className="my-projects-empty flex flex-col items-center justify-center text-center py-24 space-y-5">
              <ThemedSharkImage className="h-36 w-36 rounded-3xl object-cover border-2 border-primary/30 shadow-[0_0_40px_rgba(201,168,76,0.25)]" />
              <div className="space-y-2">
                <h2 className="text-xl font-bold text-white">{t("myProjects.noClips")}</h2>
                <p className="text-white/50 max-w-xs">
                  {t("myProjects.noClipsHint")}
                </p>
              </div>
              <Link href="/make-video">
                <Button className="gold-glow font-semibold gap-2"><Video className="h-4 w-4" /> {t("myProjects.typeVideoForMySong")}</Button>
              </Link>
            </div>
          ) : (
            <div>
              <p className="text-xs text-white/50 mb-5">
                {t("myProjects.clipsSaved", { count: clips.length })}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {clips.map((clip) => (
                  <SectionBoundary key={clip.id} variant="compact" name="my-projects-clip-card">
                    <ClipCard clip={clip} onDelete={handleDeleteClip} />
                  </SectionBoundary>
                ))}
              </div>
            </div>
          )}
          </SectionBoundary>
        )}

        {/* ── WEBSITES TAB ──
            Saved AI Website Builder projects (0196). Cards carry
            metadata only — no preview image is stored anywhere; the
            preview renders live inside the builder on open. */}
        {tab === "websites" && (
          <SectionBoundary name="my-projects-tab-websites">
          {websitesLoading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="h-8 w-8 animate-spin text-primary/50" />
            </div>
          ) : websitesError ? (
            <div className="py-16 text-center space-y-3">
              <p className="text-red-400 font-semibold">{websitesError}</p>
              <Button onClick={() => void loadWebsites()} variant="outline" size="sm"
                className="border-white/10 bg-white/5 text-white hover:bg-white/10">{t("myProjects.tryAgain")}</Button>
            </div>
          ) : websites.length === 0 ? (
            <div className="my-projects-empty flex flex-col items-center justify-center text-center py-24 space-y-5">
              <div className="h-16 w-16 rounded-2xl bg-primary/[0.08] border border-primary/25 flex items-center justify-center">
                <Globe className="h-8 w-8 text-primary/60" />
              </div>
              <div className="space-y-2">
                <h2 className="text-xl font-bold text-white">{t("myProjects.noWebsites")}</h2>
                <p className="text-white/50 max-w-xs">
                  {t("myProjects.noWebsitesHint")}
                </p>
              </div>
              {isAdmin ? (
                <Link href="/website-builder">
                  <Button className="gold-glow font-semibold gap-2"><Globe className="h-4 w-4" /> {t("myProjects.buildWebsite")}</Button>
                </Link>
              ) : (
                <p className="max-w-xs text-sm text-white/50" data-testid="my-projects-builder-opens-at-launch">
                  {t("myProjects.builderOpensAtLaunch")}
                </p>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {websites.map((site) => (
                <SectionBoundary key={site.id} variant="compact" name="my-projects-website-card">
                <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-bold text-white">{site.name}</p>
                      <p className="text-sm font-semibold text-primary">
                        {t(WEBSITE_TEMPLATE_LABEL_KEYS[site.template] ?? "myProjects.tabWebsites")}
                      </p>
                    </div>
                    <Globe className="h-5 w-5 shrink-0 text-white/50" />
                  </div>
                  <p className="mt-2 text-xs text-white/50">
                    {t("myProjects.websiteVersionMeta", { version: site.latestVersion, count: site.fileCount })}
                    {" · "}
                    {new Date(site.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </p>
                  <div className="mt-4 flex gap-2">
                    <Link href={`/website-builder?project=${site.id}`}>
                      <Button size="sm" className="gold-glow font-semibold gap-2">
                        <FolderOpen className="h-4 w-4" /> {t("myProjects.openInBuilder")}
                      </Button>
                    </Link>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleDeleteWebsite(site.id)}
                      className="border-white/10 bg-white/5 text-white/60 hover:bg-white/10 hover:text-red-300 gap-2"
                    >
                      <Trash2 className="h-4 w-4" /> {t("websiteBuilder.deleteButton")}
                    </Button>
                  </div>
                </div>
                </SectionBoundary>
              ))}
            </div>
          )}
          </SectionBoundary>
        )}

        {/* ── GENERATION HISTORY TAB ── */}
        {tab === "history" && (
          <SectionBoundary name="my-projects-tab-history">
          {historyLoading ? (
            <div className="flex items-center justify-center py-24">
              <Loader2 className="h-8 w-8 animate-spin text-primary/50" />
            </div>
          ) : historyError ? (
            <div className="py-16 text-center space-y-3">
              <p className="text-red-400 font-semibold">{historyError}</p>
              <Button onClick={() => void loadHistory()} variant="outline" size="sm"
                className="border-white/10 bg-white/5 text-white hover:bg-white/10">{t("myProjects.tryAgain")}</Button>
            </div>
          ) : history.length === 0 ? (
            <div className="my-projects-empty flex flex-col items-center justify-center text-center py-24 space-y-5">
              <div className="h-16 w-16 rounded-2xl bg-primary/[0.08] border border-primary/25 flex items-center justify-center">
                <History className="h-8 w-8 text-primary/60" />
              </div>
              <div className="space-y-2">
                <h2 className="text-xl font-bold text-white">{t("myProjects.noHistory")}</h2>
                <p className="text-white/50 max-sm:max-w-xs">
                  {t("myProjects.noHistoryHint")}
                </p>
              </div>
              <Link href="/dashboard">
                <Button className="gold-glow font-semibold gap-2"><Music className="h-4 w-4" /> {t("myProjects.startGenerating")}</Button>
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-white/50 mb-4">
                {t("myProjects.generationsLogged", { count: history.length })}
              </p>
              {history.map((row) => {
                const isClip = row.generation_type === "runway_video_clip" || row.generation_type === "lip_sync_clip";
                const isThumbnail = row.generation_type === "thumbnail";
                const typeKey =
                  row.generation_type === "runway_video_clip"    ? "myProjects.typeRunwayClip"    :
                  row.generation_type === "lip_sync_clip"        ? "myProjects.typeLipSyncClip"   :
                  row.generation_type === "thumbnail"            ? "myProjects.typeThumbnail"     :
                  row.generation_type === "lyrics"               ? "myProjects.typeLyrics"        :
                  row.generation_type === "video_plan"           ? "myProjects.typeVideoPlan"     :
                  row.generation_type === "scene_prompt"         ? "myProjects.typeScenePrompt"   :
                  row.generation_type === "captions"             ? "myProjects.typeCaptions"      :
                  row.generation_type === "promo_clip"           ? "myProjects.typePromoClip"     :
                  row.generation_type === "thumbnail_prompt"     ? "myProjects.typeThumbnailPrompt" :
                  null;
                const typeLabel = row.action_label ?? (typeKey ? t(typeKey) : (row.generation_type ?? t("myProjects.typeGeneration")));
                const projectLabel = row.artist_name && row.song_title
                  ? `${row.artist_name} — ${row.song_title}`
                  : row.artist_name ?? row.song_title ?? null;
                const statusColor =
                  row.save_status === "saved"       ? "text-green-400 bg-green-400/10 border-green-400/20" :
                  row.save_status === "save_failed" ? "text-red-400 bg-red-400/10 border-red-400/20"       :
                  "text-white/50 bg-white/5 border-white/10";
                const statusLabel =
                  row.save_status === "saved"       ? t("myProjects.statusSaved") :
                  row.save_status === "save_failed" ? t("myProjects.statusSaveFailed") :
                  row.save_status === "charged"     ? t("myProjects.statusGenerated") : row.save_status;
                return (
                  <SectionBoundary key={row.id} variant="compact" name="my-projects-history-row">
                  <div className="rounded-xl border border-white/10 bg-[#0a0a0a] p-4 space-y-3 hover:border-white/20 transition-colors">
                    {/* Clip video preview (if video_url exists) */}
                    {isClip && row.video_url && (
                      <div className="rounded-lg overflow-hidden bg-black border border-white/[0.06]">
                        <video
                          src={row.video_url}
                          controls
                          playsInline
                          preload="metadata"
                          onError={(e) => { e.currentTarget.style.display = "none"; }}
                          className="w-full max-h-56 object-contain"
                        />
                      </div>
                    )}

                    {/* Thumbnail image preview */}
                    {isThumbnail && row.thumbnail_url && (
                      <div className="rounded-lg overflow-hidden bg-black border border-white/[0.06]">
                        <img
                          src={row.thumbnail_url}
                          alt={typeLabel}
                          loading="lazy"
                          onError={(e) => { e.currentTarget.style.display = "none"; }}
                          className="w-full max-h-56 object-contain"
                        />
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-white/70">{typeLabel}</span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${statusColor}`}>{statusLabel}</span>
                          {row.refunded && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border text-amber-400 bg-amber-400/10 border-amber-400/20">{t("myProjects.visualBucsRefunded")}</span>
                          )}
                          {row.credits_used != null && row.credits_used > 0 && (
                            <span className="text-[10px] text-white/50">{formatBucs(row.credits_used * 100)}</span>
                          )}
                        </div>
                        {projectLabel && (
                          <p className="text-sm font-semibold text-white truncate">{projectLabel}</p>
                        )}
                        {!isClip && row.result_preview && (
                          <p className="text-[11px] text-white/50 line-clamp-2">{row.result_preview}</p>
                        )}
                        <p className="text-[10px] text-white/50">{new Date(row.created_at).toLocaleString()}</p>
                      </div>

                      <div className="flex flex-row sm:flex-col gap-2 shrink-0 flex-wrap">
                        {/* Preview Clip button */}
                        {row.video_url && (
                          <a
                            href={row.video_url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <Button size="sm" variant="outline"
                              className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 text-xs gap-1.5 w-full">
                              <Play className="h-3.5 w-3.5" /> {t("myProjects.previewClip")}
                            </Button>
                          </a>
                        )}

                        {/* Open Project button */}
                        {row.project_id && (
                          <Link href={`/video-editor?project=${row.project_id}`}>
                            <Button size="sm" variant="outline" className="border-white/10 bg-white/5 text-white hover:bg-white/10 text-xs gap-1.5 w-full">
                              <FolderOpen className="h-3.5 w-3.5" /> {t("myProjects.openProject")}
                            </Button>
                          </Link>
                        )}

                        {/* Copy Content (text generations) */}
                        {!isClip && row.result_content && (
                          <Button size="sm" variant="outline"
                            className="border-white/10 bg-white/5 text-white hover:bg-white/10 text-xs gap-1.5"
                            onClick={() => { void navigator.clipboard.writeText(row.result_content ?? ""); }}>
                            <Copy className="h-3.5 w-3.5" /> {t("myProjects.copyContent")}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                  </SectionBoundary>
                );
              })}
            </div>
          )}
          </SectionBoundary>
        )}

        {/* ── MY CLIPS (FULL CLIPS MANAGER) ── */}
        {tab === "myclips" && (
          <SectionBoundary name="my-projects-tab-myclips">
            <MyClips />
          </SectionBoundary>
        )}

        {/* ── SONGS ── */}
        {tab === "songs" && (
          <SectionBoundary name="my-projects-tab-songs">
            <SongsPage />
          </SectionBoundary>
        )}

      </div>
    </div>
  );
}
