import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Check, Save, Loader2, FileText, FileDown, ChevronDown, ChevronUp, Music, AlertCircle, AudioWaveform } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { downloadTxt, downloadPdf } from "@/lib/export-utils";
import type { SongStructure } from "@/lib/song-structure";
import { SongSectionAnalysis } from "@/components/SongSectionAnalysis";
import { SceneStudio } from "@/components/SceneStudio";
import { OpenVideoEditorButton } from "@/components/OpenVideoEditorButton";
import { parseScenes, type SceneData } from "@/lib/scene-parser";
import type { ArtistVault } from "@/components/ArtistVaultSelector";
import { generateMusicAudio } from "@/lib/generate-music-audio";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import ShareMenu from "@/components/ShareMenu";
import { PublishToShowcase } from "@/components/PublishToShowcase";
import { useHubProject } from "@/lib/hub-project";
import i18n from "@/lib/i18n";

interface Section {
  title: string;
  content: string;
  isSceneBreakdown?: boolean;
}

function parseSections(raw: string): Section[] {
  const lines = raw.split("\n");
  const sections: Section[] = [];
  let current: Section | null = null;

  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (current) sections.push(current);
      const title = line.replace(/^## /, "").trim();
      current = {
        title,
        content: "",
        isSceneBreakdown: /scene.by.scene|scene breakdown/i.test(title),
      };
    } else if (current) {
      current.content += line + "\n";
    }
  }
  if (current) sections.push(current);

  return sections
    .map((s) => ({ ...s, content: s.content.trim() }))
    .filter((s) => s.content.length > 0);
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  function handleCopy() {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  return (
    <button
      onClick={handleCopy}
      className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary transition-colors px-2 py-1 rounded-md hover:bg-primary/10"
      data-testid="btn-copy-section"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-green-400" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? t("generationResult.copiedLabel") : t("generationResult.copyLabel")}
    </button>
  );
}

function CollapsibleSection({ index, title, content, defaultOpen }: { index: number; title: string; content: string; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="bg-card border border-card-border rounded-xl overflow-hidden" data-testid={`result-section-${index}`}>
      <div className="flex items-center justify-between px-5 py-3 border-b border-border bg-secondary/50">
        <button aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-3 flex-1 text-left"
          data-testid={`btn-toggle-section-${index}`}
        >
          <span className="text-xs font-bold text-primary/50 tabular-nums">{String(index + 1).padStart(2, "0")}</span>
          <h3 className="font-bold text-white text-sm tracking-wide uppercase flex-1">{title}</h3>
          {open ? <ChevronUp className="h-4 w-4 text-white/50" /> : <ChevronDown className="h-4 w-4 text-white/50" />}
        </button>
        <div className="pl-3">
          <CopyButton text={content} />
        </div>
      </div>
      {open && (
        <div className="px-5 py-4">
          <pre className="whitespace-pre-wrap font-sans text-sm text-foreground leading-relaxed">{content}</pre>
        </div>
      )}
    </div>
  );
}

export interface SaveMetadata {
  projectType: string;
  artistName?: string;
  songTitle?: string;
  genre?: string;
  mood?: string;
  inputData: Record<string, unknown>;
  creditsUsed?: number;
  songStructure?: SongStructure;
  thumbnailImageUrl?: string | null;
}

interface GenerationResultProps {
  result: string;
  onReset: () => void;
  saveMetadata: SaveMetadata;
  initialScenes?: SceneData[];
  scenes?: SceneData[];
  onScenesChange?: (s: SceneData[]) => void;
  artistVault?: ArtistVault | null;
  onSaved?: (projectId: string) => void;
  showScenes?: boolean;
  collapsibleSections?: boolean;
}

export function GenerationResult({ result, onReset, saveMetadata, initialScenes, scenes: externalScenes, onScenesChange, artistVault, onSaved, showScenes = true, collapsibleSections = false }: GenerationResultProps) {
  const { t } = useTranslation();
  const { addAsset } = useHubProject();
  const sections = parseSections(result);
  const musicPromptSection = sections.find((s) => /ai music prompt/i.test(s.title));
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [generatingAudio, setGeneratingAudio] = useState(false);
  const [audioOutOfCredits, setAudioOutOfCredits] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [generatedAudioUrl, setGeneratedAudioUrl] = useState<string | null>(null);
  const [projectTitle, setProjectTitle] = useState(
    [saveMetadata.artistName, saveMetadata.songTitle].filter(Boolean).join(" — ") ||
    saveMetadata.songTitle ||
    saveMetadata.artistName ||
    ""
  );

  // Internal fallback scenes (uncontrolled mode)
  const [internalScenes, setInternalScenes] = useState<SceneData[]>(() => {
    if (initialScenes && initialScenes.length > 0) return initialScenes;
    const breakdownSection = sections.find((s) => s.isSceneBreakdown);
    if (breakdownSection) return parseScenes(breakdownSection.content);
    return [];
  });

  // Use external scenes if caller is controlling them, else internal
  const scenes = externalScenes !== undefined ? externalScenes : internalScenes;

  const handleScenesChange = useCallback((updated: SceneData[]) => {
    if (onScenesChange) onScenesChange(updated);
    else setInternalScenes(updated);
  }, [onScenesChange]);

  function handleCopyAll() {
    navigator.clipboard.writeText(result);
    toast({ title: t("generationResult.copiedAllTitle"), description: t("generationResult.copiedAllDesc") });
  }

  function handleDownloadTxt() {
    downloadTxt({
      projectType: saveMetadata.projectType,
      artistName:  saveMetadata.artistName,
      songTitle:   saveMetadata.songTitle,
      genre:       saveMetadata.genre,
      mood:        saveMetadata.mood,
      result,
    });
  }

  function handleDownloadPdf() {
    downloadPdf({
      projectType: saveMetadata.projectType,
      artistName:  saveMetadata.artistName,
      songTitle:   saveMetadata.songTitle,
      genre:       saveMetadata.genre,
      mood:        saveMetadata.mood,
      result,
    });
  }

  async function handleGenerateAudio() {
    if (!musicPromptSection) return;
    setGeneratingAudio(true);
    setAudioError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("generationResult.signInForAudioError"));
      const resp = await generateMusicAudio(token, {
        prompt: musicPromptSection.content,
        artistName: saveMetadata.artistName,
        songTitle: saveMetadata.songTitle,
        artistVaultId: artistVault?.id,
      }, confirmedFetch);
      if (!resp) return; // user cancelled the credit confirmation
      setGeneratedAudioUrl(resp.url);
      addAsset({
        kind: "song",
        url: resp.url,
        label: saveMetadata.songTitle || saveMetadata.artistName || i18n.t("generationResult.aiSong"),
        detail: saveMetadata.projectType ? i18n.t("generationResult.projecttypeAIAudio", { projectType: saveMetadata.projectType }) : i18n.t("generationResult.aiAudio"),
      });
      refreshProfile();
      toast({ title: t("generationResult.audioGeneratedTitle"), description: t("generationResult.audioGeneratedDesc") });
    } catch (err) {
      const msg = plainErrorText(err, t("generationResult.generateAudioFailedFallback"));
      if (msg === "out_of_credits") {
        setAudioOutOfCredits(true);
        refreshProfile();
      } else {
        setAudioError(msg);
      }
    } finally {
      setGeneratingAudio(false);
    }
  }

  async function handleSave() {
    if (!user) {
      toast({ title: t("generationResult.signInRequiredTitle"), description: t("generationResult.signInRequiredDesc"), variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token ?? ""}`,
        },
        body: JSON.stringify({
          projectType: saveMetadata.projectType,
          title: projectTitle || saveMetadata.projectType,
          artistName: saveMetadata.artistName ?? null,
          songTitle: saveMetadata.songTitle ?? null,
          genre: saveMetadata.genre ?? null,
          mood: saveMetadata.mood ?? null,
          inputData: {
            ...saveMetadata.inputData,
            ...(generatedAudioUrl ? { audioUrl: generatedAudioUrl } : {}),
          },
          outputData: {
            result,
            ...(saveMetadata.songStructure ? { songStructure: saveMetadata.songStructure } : {}),
            ...(scenes.length > 0 ? { scenes } : {}),
            ...(saveMetadata.thumbnailImageUrl ? { thumbnailImageUrl: saveMetadata.thumbnailImageUrl } : {}),
          },
          creditsUsed: saveMetadata.creditsUsed ?? 1,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({ error: t("generationResult.saveFailed") }))) as { error?: string };
        throw new Error(apiErrorMessage(err, t("generationResult.saveFailed")));
      }
      const saved_data = (await res.json()) as { id: string };
      setSaved(true);
      setSavedProjectId(saved_data.id ?? null);
      if (onSaved && saved_data.id) onSaved(saved_data.id);
      toast({ title: t("generationResult.projectSavedTitle"), description: t("generationResult.projectSavedDesc") });
    } catch (err: unknown) {
      toast({
        title: t("generationResult.saveFailed"),
        description: plainErrorText(err, t("generationResult.saveFailedDescFallback")),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 mt-10" data-testid="generation-result">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/[0.06]">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <div className="h-2 w-2 rounded-full bg-primary animate-pulse" />
            <span className="text-xs font-bold tracking-widest text-primary uppercase">{t("generationResult.resultReadyLabel")}</span>
          </div>
          <h2 className="text-2xl font-black text-white">{saveMetadata.projectType}</h2>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" size="sm" onClick={handleCopyAll}
            className="border-white/10 bg-white/5 text-white hover:bg-white/10 gap-2"
            data-testid="btn-copy-all">
            <Copy className="h-4 w-4" /> {t("generationResult.copyAllBtn")}
          </Button>
          <Button variant="outline" size="sm" onClick={onReset}
            className="border-white/10 bg-white/5 text-white/50 hover:bg-white/10 hover:text-white gap-2"
            data-testid="btn-generate-again">
            {t("generationResult.generateAgainBtn")}
          </Button>
          <Button variant="outline" size="sm" onClick={handleDownloadTxt}
            className="border-white/10 bg-white/5 text-white hover:bg-white/10 gap-2"
            data-testid="btn-download-txt">
            <FileText className="h-3.5 w-3.5" /> {t("generationResult.txt")} </Button>
          <Button variant="outline" size="sm" onClick={handleDownloadPdf}
            className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 gap-2"
            data-testid="btn-download-pdf">
            <FileDown className="h-3.5 w-3.5" /> {t("generationResult.pdf")} </Button>
        </div>
      </div>

      {/* Save Project Panel */}
      {!saved ? (
        <div className="bg-primary/5 border border-primary/20 rounded-xl p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <Save className="h-5 w-5 text-primary shrink-0 mt-0.5 sm:mt-0" />
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-white text-sm mb-2">{t("generationResult.savePanelHeading")}</p>
            <Input aria-label={t("generationResult.projectTitlePlaceholder")}
              value={projectTitle}
              onChange={e => setProjectTitle(e.target.value)}
              placeholder={t("generationResult.projectTitlePlaceholder")}
              className="max-w-xs h-8 text-sm bg-white/[0.04] border-white/[0.08] text-white placeholder:text-white/50 focus:border-primary/50 rounded-lg"
              data-testid="input-project-title"
            />
          </div>
          <Button
            onClick={handleSave}
            disabled={saving || !user}
            className="gold-glow shrink-0"
            size="sm"
            data-testid="btn-save-project"
          >
            {saving ? <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> {t("generationResult.savingLabel")}</> : t("generationResult.saveProjectBtn")}
          </Button>
        </div>
      ) : (
        <div className="bg-green-500/10 border border-green-500/20 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Check className="h-5 w-5 text-green-400 shrink-0" />
            <p className="text-green-400 font-medium text-sm">{t("generationResult.savedLead")} <a href="/my-projects" className="underline underline-offset-2">{t("generationResult.myProjectsLink")}</a>.</p>
          </div>
          {savedProjectId && scenes.length > 0 && (
            <OpenVideoEditorButton projectId={savedProjectId} size="sm" testId="btn-result-open-video-editor" />
          )}
        </div>
      )}

      {/* Generate Real Audio Panel */}
      {musicPromptSection && (
        <div className="bg-card border border-card-border rounded-xl p-5 space-y-3">
          <div className="flex items-start gap-3">
            <Music className="h-5 w-5 text-primary shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-white text-sm">{t("generationResult.audioPanelHeading")}</p>
              <p className="text-xs text-white/50 mt-0.5">
                {t("generationResult.audioPanelDesc")}
              </p>
            </div>
            <Button
              onClick={handleGenerateAudio}
              disabled={generatingAudio || audioOutOfCredits}
              size="sm"
              className="gold-glow shrink-0"
              data-testid="btn-generate-audio"
            >
              {generatingAudio ? <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> {t("generationResult.generatingLabel")}</> : t("generationResult.generateAudioBtn")}
            </Button>
          </div>

          {audioOutOfCredits && <OutOfCredits />}

          {audioError && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-red-500/[0.08] border border-red-500/25">
              <AlertCircle className="h-3.5 w-3.5 text-red-400 shrink-0 mt-0.5" />
              <p className="text-[11px] text-red-200/90 leading-relaxed">{audioError}</p>
            </div>
          )}

          {generatedAudioUrl && (
            <div className="space-y-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
              <div className="flex items-center gap-2">
                <Check className="h-4 w-4 text-emerald-400 shrink-0" />
                <p className="text-xs font-black text-emerald-300">{t("generationResult.audioReadyLabel")}</p>
              </div>
              <audio controls src={generatedAudioUrl} className="w-full" data-testid="audio-generated-preview" />
              <div className="flex flex-wrap gap-2 pt-1">
                <div className="flex-1 min-w-[120px]" data-testid="btn-result-share-audio">
                  <ShareMenu
                    getToken={getAccessToken}
                    shareUrl={generatedAudioUrl}
                    text={projectTitle}
                    contentType="song"
                  />
                </div>
                <div className="flex-1 min-w-[120px] flex" data-testid="btn-result-showcase-audio">
                  <PublishToShowcase
                    mediaType="song"
                    mediaUrl={generatedAudioUrl}
                    defaultTitle={projectTitle}
                  />
                </div>
                {/* Handoff: a finished song flows into Audio Studio to be
                    mastered/polished — the studio's established deep-link
                    protocol (?tab=master&audioUrl=) pre-loads the track,
                    the same mechanism the Vocal Polish handoff uses. */}
                <a
                  href={`/audio-studio?tab=master&audioUrl=${encodeURIComponent(generatedAudioUrl)}`}
                  className="flex-1 min-w-[120px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-primary/[0.06] px-3 py-2 text-xs font-bold text-primary hover:bg-primary/10 transition-all"
                  data-testid="btn-result-open-audio-studio"
                >
                  <AudioWaveform className="h-3.5 w-3.5 shrink-0" />
                  {t("generationResult.openInAudioStudio")}
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Song Structure Analysis (if available) */}
      {saveMetadata.songStructure && (
        <SongSectionAnalysis analysis={saveMetadata.songStructure} />
      )}

      {/* Plan sections — raw AI output */}
      <div className="space-y-4">
        {sections.length > 0 ? sections.map((section, i) => (
          collapsibleSections ? (
            <CollapsibleSection
              key={i}
              index={i}
              title={section.title}
              content={section.content}
              defaultOpen={i === 0}
            />
          ) : (
          <div key={i} className="bg-card border border-card-border rounded-xl overflow-hidden"
            data-testid={`result-section-${i}`}>
            <div className="flex items-center justify-between px-5 py-3 border-b border-border bg-secondary/50">
              <div className="flex items-center gap-3">
                <span className="text-xs font-bold text-primary/50 tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="font-bold text-white text-sm tracking-wide uppercase">{section.title}</h3>
              </div>
              <CopyButton text={section.content} />
            </div>
            <div className="px-5 py-4">
              <pre className="whitespace-pre-wrap font-sans text-sm text-foreground leading-relaxed">{section.content}</pre>
            </div>
          </div>
          )
        )) : (
          <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-6">
            <pre className="whitespace-pre-wrap font-sans text-sm text-white/70 leading-relaxed">{result}</pre>
          </div>
        )}
      </div>

      {/* Scene Cards For Video Generation — shown below the full plan */}
      {showScenes && scenes.length > 0 && (
        <div className="pt-4 border-t border-white/[0.06]">
          <SceneStudio
            scenes={scenes}
            onScenesChange={handleScenesChange}
            artistVault={artistVault}
            videoStyle={typeof saveMetadata.inputData?.["videoStyle"] === "string" ? (saveMetadata.inputData["videoStyle"] as string) : undefined}
            platform={typeof saveMetadata.inputData?.["platform"] === "string" ? (saveMetadata.inputData["platform"] as string) : undefined}
          />
        </div>
      )}
    </div>
  );
}
