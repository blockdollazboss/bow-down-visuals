import { apiErrorMessage, apiThrowMessage, plainErrorText } from "../lib/api-error";
    import { useState, useCallback, useEffect, useRef } from "react";
    import { useTranslation } from "react-i18next";
    import i18n from "@/lib/i18n";
    import {
      Film,
      ArrowUp,
      ArrowDown,
      Trash2,
      Plus,
      Pencil,
      CheckCircle2,
      Circle,
      Save,
      Loader2,
      Clock,
      X,
      Check,
      Music2,
      Clapperboard,
      Eye,
      AlertCircle,
      AlertTriangle,
      RefreshCw,
      Zap,
      Sparkles,
    } from "lucide-react";
    import { Button } from "@/components/ui/button";
    import type { SceneData } from "@/lib/scene-parser";
    import { sceneProviderLabel } from "@/lib/provider-display-labels";
    import { useAuth } from "@/contexts/AuthContext";
    import { useActiveArtist } from "@/contexts/ActiveArtistContext";
    import { useToast } from "@/hooks/use-toast";
    import { useConfirmedApi } from "@/hooks/use-confirmed-api";
    import { OutOfCredits } from "@/components/OutOfCredits";
    import {
      requestImprovedPrompt,
      sceneSeedPrompt,
      isWeakPrompt,
      type ArtistVaultPayload,
    } from "@/lib/prompt-improve";

    /* ─── Helpers ─── */

    function parseDuration(ts: string | undefined | null): string {
      if (!ts) return "";
      const m = ts.match(/(\d+):(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+):(\d+(?:\.\d+)?)/);
      if (!m) return "";
      const start = parseInt(m[1]!) * 60 + parseFloat(m[2]!);
      const end = parseInt(m[3]!) * 60 + parseFloat(m[4]!);
      const diff = end - start;
      return diff > 0 ? `${Math.round(diff * 10) / 10}s` : "";
    }

    const SECTION_COLORS: Record<string, string> = {
      intro: "bg-purple-500/20 text-purple-300 border-purple-500/30",
      verse: "bg-blue-500/20  text-blue-300  border-blue-500/30",
      hook: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
      chorus: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",
      bridge: "bg-cyan-500/20  text-cyan-300  border-cyan-500/30",
      outro: "bg-rose-500/20  text-rose-300  border-rose-500/30",
      pre: "bg-orange-500/20 text-orange-300 border-orange-500/30",
      break: "bg-green-500/20 text-green-300 border-green-500/30",
    };

    function sectionColor(s: string): string {
      const l = s.toLowerCase();
      for (const key of Object.keys(SECTION_COLORS)) {
        if (l.includes(key)) return SECTION_COLORS[key]!;
      }
      return "bg-white/10 text-white/50 border-white/20";
    }

    function statusBadge(scene: SceneData, isPolling: boolean) {
      if (isPolling) {
        return {
          label: i18n.t("musicVideoTimeline.statusGenerating"),
          cls: "text-yellow-300 bg-yellow-500/10 border-yellow-500/25",
        };
      }

      if (scene.approved && scene.generationStatus === "completed") {
        return {
          label: i18n.t("musicVideoTimeline.statusApproved"),
          cls: "text-primary bg-primary/15 border-primary/30",
        };
      }

      if (scene.generationStatus === "completed") {
        return {
          label: i18n.t("musicVideoTimeline.statusCompleted"),
          cls: "text-green-300 bg-green-500/10 border-green-500/25",
        };
      }

      if (scene.generationStatus === "failed") {
        return {
          label: i18n.t("musicVideoTimeline.statusFailed"),
          cls: "text-red-300 bg-red-500/10 border-red-500/25",
        };
      }

      return {
        label: i18n.t("musicVideoTimeline.statusNotGenerated"),
        cls: "text-white/50 bg-white/5 border-white/10",
      };
    }

    /* ─── Runway Clip Generator ─── */

    const IS_DEV = import.meta.env.DEV;

    interface RunwayClipProps {
      scene: SceneData;
      onUpdate: (patch: Partial<SceneData>) => void;
      isLocked: boolean;
      onGeneratingStart: () => void;
      onGeneratingEnd: () => void;
      projectId?: string | null;
    }

    function RunwayClipGenerator({
      scene,
      onUpdate,
      isLocked,
      onGeneratingStart,
      onGeneratingEnd,
      projectId,
    }: RunwayClipProps) {
      const { t } = useTranslation();
      const { getAccessToken, refreshProfile } = useAuth();
      const { toast } = useToast();
      const { confirmedFetch } = useConfirmedApi();
      /* The character in front of the camera — clips record who they
         were made as (0142, G8). */
      const { activeArtist } = useActiveArtist();

      const [isPolling, setIsPolling] = useState(false);
      const [taskId, setTaskId] = useState<string | null>(null);
      const [progress, setProgress] = useState<number | null>(null);
      const [error, setError] = useState<string | null>(null);
      const [urlError, setUrlError] = useState(false);
      const [outOfCredits, setOutOfCredits] = useState(false);

      const onUpdateRef = useRef(onUpdate);
      const promptUsedRef = useRef<string>("");
      const onGeneratingEndRef = useRef(onGeneratingEnd);

      useEffect(() => {
        onUpdateRef.current = onUpdate;
        onGeneratingEndRef.current = onGeneratingEnd;
      });

      const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

      function stopPolling() {
        if (pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      }

      useEffect(() => {
        return () => stopPolling();
      }, []);

      async function autoSaveClip(clipUrl: string, jobId: string) {
        try {
          const token = await getAccessToken();

          const res = await fetch("/api/generated-clips", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token ?? ""}`,
            },
            body: JSON.stringify({
              projectId: projectId ?? null,
              sceneId: scene.id ?? null,
              title: scene.section || scene.timestamp || "Scene Clip",
              prompt: scene.aiVideoPrompt || null,
              finalPrompt: promptUsedRef.current || null,
              runwayJobId: jobId,
              artistVaultId: activeArtist?.id ?? null,
              videoUrl: clipUrl,
              status: "completed",
            }),
          });

          if (res.ok) {
            refreshProfile();
          } else {
            const body = (await res.json().catch(() => ({}))) as {
              creditMessage?: string;
            };

            toast({
              title: t("musicVideoTimeline.saveFailedTitle"),
              description: body.creditMessage ?? t("musicVideoTimeline.saveFailedDesc"),
              variant: "destructive",
            });

            refreshProfile();
          }
        } catch {
          // The clip is already in the UI, but it did NOT persist — say
          // so, exactly like the non-ok branch above; silence here would
          // let the creator believe a clip was saved when it was not.
          toast({
            title: t("musicVideoTimeline.saveFailedTitle"),
            description: t("musicVideoTimeline.saveFailedDesc"),
            variant: "destructive",
          });

          refreshProfile();
        }
      }

      function startPolling(id: string) {
        stopPolling();

        pollRef.current = setInterval(async () => {
          try {
            const token = await getAccessToken();

            const res = await fetch(`/api/generate-runway-clip/${id}`, {
              headers: {
                Authorization: `Bearer ${token ?? ""}`,
              },
            });

            const data = (await res.json()) as {
              status: string;
              url?: string;
              progress?: number;
              error?: string;
            };

            if (IS_DEV) {
              if (IS_DEV) console.log("[Runway] poll:", data.status, data.progress ?? "");
            }

            if (data.status === "succeeded" && data.url) {
              stopPolling();
              setIsPolling(false);
              onGeneratingEndRef.current();

              void autoSaveClip(data.url, id);

              onUpdateRef.current({
                demoClipUrl: data.url,
                provider: i18n.t("musicVideoTimeline.runway"),
                generationStatus: "completed",
                promptUsed: promptUsedRef.current,
                generatedAt: new Date().toISOString(),
              });

              if (IS_DEV) console.log("[Runway] done:", data.url);
            } else if (data.status === "failed" || data.status === "cancelled") {
              stopPolling();
              setIsPolling(false);
              setError(apiErrorMessage(data, t("musicVideoTimeline.pollFailedFallback")));
              onUpdateRef.current({ generationStatus: "failed" });
              onGeneratingEndRef.current();

              if (IS_DEV) console.log("[Runway] failed:", data.error);
            } else {
              setProgress(typeof data.progress === "number" ? data.progress : null);
            }
          } catch (e) {
            stopPolling();
            setIsPolling(false);
            setError(plainErrorText(e, t("musicVideoTimeline.pollNetworkError")));
            onUpdateRef.current({ generationStatus: "failed" });
            onGeneratingEndRef.current();
          }
        }, 5000);
      }

      function buildPrompt(): string {
        if (scene.aiVideoPrompt?.trim()) return scene.aiVideoPrompt.trim();

        const fallback = [
          scene.action,
          scene.location,
          scene.cameraMovement,
          scene.lighting,
          scene.mood,
        ]
          .filter(Boolean)
          .join(", ");

        return (
          fallback ||
          "cinematic music video scene, dramatic lighting, luxury aesthetic"
        );
      }

      async function doGenerate() {
        const promptText = buildPrompt();
        promptUsedRef.current = promptText;

        if (IS_DEV) console.log("[Runway] starting:", promptText.slice(0, 80));

        setIsPolling(true);
        setError(null);
        setProgress(null);
        setUrlError(false);
        onGeneratingStart();

        try {
          const token = await getAccessToken();

          const res = await confirmedFetch("/api/generate-runway-clip", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token ?? ""}`,
            },
            body: JSON.stringify({
              promptText,
              negativePrompt: scene.negativePrompt ?? "",
              ratio: "720:1280",
            }),
          });
          if (!res) { setIsPolling(false); return; } // user cancelled

          const data = (await res.json()) as {
            taskId?: string;
            error?: string;
          };

          if (!res.ok || !data.taskId) {
            throw new Error(apiThrowMessage(data, t("musicVideoTimeline.createFailedFallback")));
          }

          if (IS_DEV) console.log("[Runway] task:", data.taskId);

          setTaskId(data.taskId);
          startPolling(data.taskId);
        } catch (e) {
          const msg =
            plainErrorText(e, t("musicVideoTimeline.startFailedFallback"));

          setIsPolling(false);

          if (msg === "out_of_credits") {
            setOutOfCredits(true);
            refreshProfile();
            onGeneratingEndRef.current();
            return;
          }

          setError(msg);
          onUpdateRef.current({ generationStatus: "failed" });
          onGeneratingEndRef.current();

          if (IS_DEV) console.log("[Runway] error:", msg);
        }
      }

      function handleRemoveClip() {
        stopPolling();

        if (isPolling) onGeneratingEndRef.current();

        setIsPolling(false);
        setTaskId(null);
        setError(null);
        setProgress(null);
        setUrlError(false);

        onUpdateRef.current({
          demoClipUrl: null,
          generationStatus: null,
          provider: null,
          promptUsed: null,
          generatedAt: null,
          approved: false,
        });
      }

      const hasPrompt = !!scene.aiVideoPrompt?.trim();

      return (
        <div className="mt-4 space-y-3 border-t border-white/[0.04] pt-4">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[9px] font-black text-white/50 uppercase tracking-widest">
              {t("musicVideoTimeline.sceneClipHeading")}
            </span>

            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                isPolling
                  ? "text-yellow-300 bg-yellow-500/10 border-yellow-500/25"
                  : scene.approved && scene.generationStatus === "completed"
                    ? "text-primary bg-primary/15 border-primary/30"
                    : scene.generationStatus === "completed"
                      ? "text-green-300 bg-green-500/10 border-green-500/25"
                      : scene.generationStatus === "failed"
                        ? "text-red-300 bg-red-500/10 border-red-500/25"
                        : "text-white/50 bg-white/5 border-white/10"
              }`}
            >
              {isPolling && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
              {scene.approved && scene.generationStatus === "completed" && (
                <CheckCircle2 className="h-2.5 w-2.5" />
              )}
              {scene.generationStatus === "completed" && !scene.approved && (
                <Zap className="h-2.5 w-2.5" />
              )}

              {isPolling
                ? t("musicVideoTimeline.statusGenerating")
                : scene.approved && scene.generationStatus === "completed"
                  ? t("musicVideoTimeline.statusApproved")
                  : scene.generationStatus === "completed"
                    ? t("musicVideoTimeline.statusCompleted")
                    : scene.generationStatus === "failed"
                      ? t("musicVideoTimeline.statusFailed")
                      : t("musicVideoTimeline.statusNotGenerated")}
            </span>

            {scene.generatedAt && !isPolling && (
              <span className="text-[9px] text-white/50">
                {new Date(scene.generatedAt).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            )}
          </div>

          {isPolling && (
            <div className="flex items-center gap-3 px-4 py-3 rounded-xl border border-primary/20 bg-primary/5">
              <Loader2 className="h-4 w-4 text-primary animate-spin shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-primary/80">
                  {t("musicVideoTimeline.generatingClipText")}
                </p>
                <p className="text-[11px] text-white/50 mt-0.5">
                  {t("musicVideoTimeline.takesTimeNote")}
                </p>

                {progress !== null && (
                  <div className="mt-2 w-full h-1 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-primary rounded-full transition-all duration-1000"
                      style={{ width: `${Math.round(progress * 100)}%` }}
                    />
                  </div>
                )}

                {IS_DEV && taskId && (
                  <p className="text-[9px] font-mono text-white/50 mt-1">
                    DEV · taskId: {taskId}
                  </p>
                )}
              </div>
            </div>
          )}

          {!isPolling && error && (
            <div className="flex gap-2 px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/5">
              <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
              <p role="alert" className="text-[11px] text-red-300/70 leading-relaxed break-words flex-1">
                {error}
              </p>
            </div>
          )}

          {!isPolling && (
            <div className="space-y-1.5">
              {urlError || !scene.demoClipUrl ? (
                <div className="flex items-center gap-3 px-4 py-3 rounded-xl border border-yellow-500/25 bg-yellow-500/5">
                  <AlertCircle className="h-4 w-4 text-yellow-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-yellow-300">
                      {!scene.demoClipUrl ? t("musicVideoTimeline.noVideoYetTitle") : t("musicVideoTimeline.clipExpiredTitle")}
                    </p>
                    <p className="text-[11px] text-yellow-300/60 mt-0.5">
                      {t("musicVideoTimeline.generateHint")}
                    </p>
                  </div>
                </div>
              ) : (
                <video
                  key={scene.demoClipUrl}
                  src={scene.demoClipUrl}
                  controls
                  preload="metadata"
                  autoPlay
                  poster="https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=500&q=80"
                  muted
                  loop
                  playsInline
                  className="w-full rounded-xl border border-green-500/20"
                  style={{ background: "#000" }}
                  onError={() => setUrlError(true)}
                />
              )}

              {IS_DEV && scene.demoClipUrl && (
                <p className="text-[9px] font-mono text-white/50 break-all px-0.5">
                  DEV · {scene.demoClipUrl.slice(0, 72)}…
                </p>
              )}
            </div>
          )}

          {!isPolling && (
            <div className="flex flex-wrap gap-2">
              {!scene.demoClipUrl && (
                <button
                  onClick={doGenerate}
                  disabled={isLocked}
                  title={
                    isLocked
                      ? t("musicVideoTimeline.lockedNote")
                      : undefined
                  }
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-primary/30 bg-primary/10 text-primary text-xs font-bold hover:border-primary/50 hover:bg-primary/20 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                  data-testid="btn-generate-runway-clip"
                >
                  <Zap className="h-3.5 w-3.5" />
                  {t("musicVideoTimeline.generateClipBtn")}
                  {!hasPrompt && (
                    <span className="text-primary/50 font-normal">
                      {t("musicVideoTimeline.usingSceneInfo")}
                    </span>
                  )}
                </button>
              )}

              {scene.demoClipUrl && (
                <button
                  onClick={doGenerate}
                  disabled={isLocked}
                  title={
                    isLocked
                      ? t("musicVideoTimeline.lockedNote")
                      : undefined
                  }
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.03] text-white/50 text-xs font-bold hover:border-primary/30 hover:text-primary hover:bg-primary/10 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                  data-testid="btn-regenerate-runway-clip"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> {t("musicVideoTimeline.regenerateBtn")}
                </button>
              )}

              {scene.demoClipUrl && (
                <button
                  onClick={() => onUpdate({ approved: !scene.approved })}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-bold transition-all ${
                    scene.approved
                      ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/5 hover:border-primary/20"
                      : "border-white/10 bg-white/[0.03] text-white/50 hover:border-primary/30 hover:text-primary hover:bg-primary/10"
                  }`}
                  data-testid="btn-approve-clip"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {scene.approved ? t("musicVideoTimeline.approvedBtn") : t("musicVideoTimeline.approveClipBtn")}
                </button>
              )}

              {scene.demoClipUrl && (
                <button
                  onClick={handleRemoveClip}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.03] text-white/50 text-xs font-bold hover:border-red-500/30 hover:text-red-400 hover:bg-red-500/5 transition-all"
                  data-testid="btn-remove-clip"
                >
                  <X className="h-3.5 w-3.5" /> {t("musicVideoTimeline.removeClipBtn")}
                </button>
              )}
            </div>
          )}

          {outOfCredits && (
            <div className="mt-2">
              <OutOfCredits />
            </div>
          )}

          {isLocked && !isPolling && !scene.demoClipUrl && (
            <p className="text-[11px] text-white/50 flex items-center gap-1.5 pl-0.5">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t("musicVideoTimeline.lockedNote")}
            </p>
          )}

          {IS_DEV && !isPolling && (
            <p className="text-[9px] font-mono text-white/50 leading-relaxed">
              DEV ·{" "}
              {hasPrompt
                ? `prompt: "${scene.aiVideoPrompt.slice(0, 50)}…"`
                : `fallback: "${buildPrompt().slice(0, 50)}…"`}
            </p>
          )}
        </div>
      );
    }

    /* ─── Timeline Scene Row ─── */

    interface TimelineRowProps {
      scene: SceneData;
      index: number;
      isFirst: boolean;
      isLast: boolean;
      onUpdate: (patch: Partial<SceneData>) => void;
      onMoveUp: () => void;
      onMoveDown: () => void;
      onRemove: () => void;
      isLocked: boolean;
      isThisGenerating: boolean;
      onGeneratingStart: () => void;
      onGeneratingEnd: () => void;
      projectId?: string | null;
      artistVault?: ArtistVaultPayload | null;
      videoStyle?: string;
      platform?: string;
      /** Driven by "Improve All Prompts" — shows progress on this row during a bulk run. */
      externalImproving?: boolean;
    }

    function TimelineRow({
      scene,
      index,
      isFirst,
      isLast,
      onUpdate,
      onMoveUp,
      onMoveDown,
      onRemove,
      isLocked,
      isThisGenerating,
      onGeneratingStart,
      onGeneratingEnd,
      projectId,
      artistVault,
      videoStyle,
      platform,
      externalImproving,
    }: TimelineRowProps) {
      const { t } = useTranslation();
      const { getAccessToken } = useAuth();
      const { toast } = useToast();
      const { confirmedFetch } = useConfirmedApi();

      const [editing, setEditing] = useState(false);
      const [editedPrompt, setEditedPrompt] = useState(scene.aiVideoPrompt ?? "");
      const [copied, setCopied] = useState(false);
      const [improving, setImproving] = useState(false);

      const duration = parseDuration(scene.timestamp);
      const status = statusBadge(scene, isThisGenerating);
      const busyImproving = improving || !!externalImproving;

      function handleSaveEdit() {
        onUpdate({ aiVideoPrompt: editedPrompt });
        setEditing(false);
      }

      function handleCopyPrompt() {
        navigator.clipboard.writeText(scene.aiVideoPrompt ?? "");
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }

      async function handleImprovePrompt() {
        const seed = sceneSeedPrompt(scene);
        if (!seed) {
          toast({
            title: t("musicVideoTimeline.nothingToImproveTitle"),
            description: t("musicVideoTimeline.nothingToImproveRowDesc"),
            variant: "destructive",
          });
          return;
        }
        setImproving(true);
        try {
          const token = await getAccessToken();
          const improvedPrompt = await requestImprovedPrompt({
            token, prompt: seed, scene, artistVault, videoStyle, platform,
            fetchImpl: confirmedFetch,
          });
          if (!improvedPrompt) return; // user cancelled
          onUpdate({ aiVideoPrompt: improvedPrompt });
          setEditedPrompt(improvedPrompt);
          toast({ title: t("musicVideoTimeline.promptImprovedTitle"), description: t("musicVideoTimeline.promptImprovedDesc") });
        } catch {
          toast({ title: t("musicVideoTimeline.improveFailedTitle"), variant: "destructive" });
        } finally {
          setImproving(false);
        }
      }

      return (
        <div
          className={`rounded-xl border overflow-hidden transition-all duration-200 ${
            scene.approved
              ? "border-primary/40 shadow-[0_0_20px_rgba(234,179,8,0.04)]"
              : "border-white/[0.07]"
          } bg-[#0a0a0a]`}
          data-testid={`timeline-scene-${index}`}
        >
          <div
            className={`flex items-center gap-2 px-4 py-3 border-b border-white/[0.05] ${
              scene.approved ? "bg-primary/[0.03]" : "bg-white/[0.01]"
            }`}
          >
            <button
              onClick={() => onUpdate({ approved: !scene.approved })}
              className="shrink-0 transition-transform hover:scale-110"
              title={scene.approved ? t("musicVideoTimeline.removeApprovalTitle") : t("musicVideoTimeline.approveSceneTitle")}
              data-testid={`timeline-approve-toggle-${index}`}
            >
              {scene.approved ? (
                <CheckCircle2 className="h-5 w-5 text-primary" />
              ) : (
                <Circle className="h-5 w-5 text-white/50 hover:text-white/50 transition-colors" />
              )}
            </button>

            <span className="text-xs font-black text-white/50 tabular-nums w-5 shrink-0">
              {String(index + 1).padStart(2, "0")}
            </span>

            {scene.section && (
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${sectionColor(
                  scene.section,
                )}`}
              >
                {scene.section}
              </span>
            )}

            {scene.timestamp && (
              <span className="flex items-center gap-1 text-xs text-white/50 shrink-0">
                <Clock className="h-3 w-3" /> {scene.timestamp}
                {duration && <span className="text-white/50">· {duration}</span>}
              </span>
            )}

            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border hidden sm:inline-flex ${status.cls}`}
            >
              {status.label}
            </span>

            {sceneProviderLabel(scene.provider) && scene.generationStatus === "completed" && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-green-500/30 bg-green-500/10 text-green-400 hidden sm:inline-flex items-center gap-1">
                <Zap className="h-2.5 w-2.5" /> {sceneProviderLabel(scene.provider)}
              </span>
            )}

            {!busyImproving && isWeakPrompt(scene) && (
              <button
                onClick={handleImprovePrompt}
                className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 transition-colors inline-flex items-center gap-1 shrink-0"
                title={t("musicVideoTimeline.weakPromptTitle")}
                data-testid={`badge-weak-prompt-${index}`}
              >
                <AlertTriangle className="h-2.5 w-2.5" /> {t("musicVideoTimeline.weakPromptBadge")}
              </button>
            )}

            <div className="ml-auto flex items-center gap-1">
              <button aria-label={t("musicVideoTimeline.moveUpLabel")}
                onClick={onMoveUp}
                disabled={isFirst}
                className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-white/60 hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                title={t("musicVideoTimeline.moveUpLabel")}
                data-testid={`timeline-move-up-${index}`}
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>

              <button aria-label={t("musicVideoTimeline.moveDownLabel")}
                onClick={onMoveDown}
                disabled={isLast}
                className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-white/60 hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                title={t("musicVideoTimeline.moveDownLabel")}
                data-testid={`timeline-move-down-${index}`}
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>

              <button aria-label={t("musicVideoTimeline.removeSceneLabel")}
                onClick={onRemove}
                className="h-8 w-8 rounded-lg flex items-center justify-center text-white/50 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                title={t("musicVideoTimeline.removeSceneLabel")}
                data-testid={`timeline-remove-${index}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {scene.lyricLine && (
            <div className="px-4 py-2 border-b border-white/[0.04]">
              <p className="text-xs italic text-white/50">"{scene.lyricLine}"</p>
            </div>
          )}

          <div className="p-4 space-y-4">
            {(scene.action ||
              scene.location ||
              scene.cameraMovement ||
              scene.lighting) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-3 border-b border-white/[0.04]">
                {(scene.action || scene.location) && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-black text-white/50 uppercase tracking-widest flex items-center gap-1.5">
                      <Eye className="h-3 w-3" /> {t("musicVideoTimeline.visualDescriptionLabel")}
                    </span>
                    <p className="text-xs text-white/50 leading-relaxed">
                      {[scene.action, scene.location].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                )}

                {scene.cameraMovement && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-black text-white/50 uppercase tracking-widest flex items-center gap-1.5">
                      <Film className="h-3 w-3" /> {t("musicVideoTimeline.cameraDirectionLabel")}
                    </span>
                    <p className="text-xs text-white/50 leading-relaxed">
                      {scene.cameraMovement}
                    </p>
                  </div>
                )}

                {scene.lighting && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-black text-white/50 uppercase tracking-widest flex items-center gap-1.5">
                      <Music2 className="h-3 w-3" /> {t("musicVideoTimeline.lightingLabel")}
                    </span>
                    <p className="text-xs text-white/50 leading-relaxed">
                      {scene.lighting}
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black text-primary/50 uppercase tracking-widest">
                  {t("musicVideoTimeline.videoPromptLabel")}
                </span>

                <div className="flex items-center gap-1">
                  <button
                    onClick={handleImprovePrompt}
                    disabled={busyImproving}
                    className="flex items-center gap-1 text-[11px] text-primary/60 hover:text-primary transition-colors px-1.5 py-0.5 rounded hover:bg-primary/10 disabled:opacity-40 disabled:cursor-not-allowed"
                    data-testid={`timeline-improve-prompt-${index}`}
                  >
                    {busyImproving ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" /> {t("musicVideoTimeline.improvingLabel")}
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3 w-3" /> {t("musicVideoTimeline.improveLabel")}
                      </>
                    )}
                  </button>

                  <button
                    onClick={handleCopyPrompt}
                    className="flex items-center gap-1 text-[11px] text-white/50 hover:text-primary transition-colors px-1.5 py-0.5 rounded hover:bg-primary/10"
                  >
                    {copied ? (
                      <Check className="h-3 w-3 text-green-400" />
                    ) : (
                      <span>{t("musicVideoTimeline.copyLabel")}</span>
                    )}
                  </button>

                  {!editing && (
                    <button
                      onClick={() => {
                        setEditedPrompt(scene.aiVideoPrompt ?? "");
                        setEditing(true);
                      }}
                      className="flex items-center gap-1 text-[11px] text-white/50 hover:text-primary transition-colors px-1.5 py-0.5 rounded hover:bg-primary/10"
                      data-testid={`timeline-edit-prompt-${index}`}
                    >
                      <Pencil className="h-3 w-3" /> {t("musicVideoTimeline.editLabel")}
                    </button>
                  )}
                </div>
              </div>

              {editing ? (
                <div className="space-y-2">
                  <textarea aria-label={t("musicVideoTimeline.promptPlaceholder")}
                    value={editedPrompt}
                    onChange={(e) => setEditedPrompt(e.target.value)}
                    rows={4}
                    className="w-full bg-white/[0.04] border border-primary/30 rounded-lg px-3 py-2 text-sm text-white/80 leading-relaxed resize-none focus:outline-none focus:border-primary/60 transition-colors"
                    placeholder={t("musicVideoTimeline.promptPlaceholder")}
                    data-testid={`timeline-prompt-textarea-${index}`}
                  />

                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={handleSaveEdit}
                      className="gold-glow h-7 text-xs"
                      data-testid={`timeline-save-prompt-${index}`}
                    >
                      {t("common.save")}
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing(false)}
                      className="border-white/10 bg-white/5 text-white/50 h-7 text-xs"
                    >
                      {t("common.cancel")}
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-white/55 leading-relaxed bg-white/[0.02] rounded-lg px-3 py-2.5 border border-white/[0.05] min-h-[60px]">
                  {scene.aiVideoPrompt || (
                    <span className="italic text-white/50">
                      {t("musicVideoTimeline.noPromptYet")}
                    </span>
                  )}
                </p>
              )}
            </div>

            {scene.negativePrompt && (
              <p className="text-[11px] text-white/50 leading-relaxed bg-white/[0.02] rounded-lg px-3 py-2 border border-white/[0.04]">
                <span className="font-black text-white/50 uppercase tracking-wider text-[9px]">
                  {t("musicVideoTimeline.negativeLabel")}
                </span>
                {scene.negativePrompt}
              </p>
            )}

            <RunwayClipGenerator
              scene={scene}
              onUpdate={onUpdate}
              isLocked={isLocked}
              onGeneratingStart={onGeneratingStart}
              onGeneratingEnd={onGeneratingEnd}
              projectId={projectId}
            />
          </div>
        </div>
      );
    }

    /* ─── Main Export ─── */

    interface ExportRecord {
      final_video_url: string;
      export_status: string;
      export_created_at: string;
      clips_used: number;
      audio_used: boolean;
      timeline_order?: string[];
    }

    interface MusicVideoTimelineProps {
      scenes: SceneData[];
      onScenesChange: (scenes: SceneData[]) => void;
      audioUrl?: string | null;
      projectId?: string | null;
      onSaveSuccess?: () => void;
      existingExport?: ExportRecord | null;
      onExportComplete?: (record: ExportRecord) => void;
      artistVault?: ArtistVaultPayload | null;
      videoStyle?: string;
      platform?: string;
    }

    export function MusicVideoTimeline({
      scenes,
      onScenesChange,
      audioUrl,
      projectId,
      onSaveSuccess,
      artistVault,
      videoStyle,
      platform,
    }: MusicVideoTimelineProps) {
      const { t } = useTranslation();
      const { getAccessToken } = useAuth();
      const { toast } = useToast();

      const [saving, setSaving] = useState(false);
      const [activeGeneratingId, setActiveGeneratingId] = useState<string | null>(
        null,
      );
      const [improvingIds, setImprovingIds] = useState<Set<string>>(new Set());
      const [improveAllTotal, setImproveAllTotal] = useState(0);
      const improveAllActive = improveAllTotal > 0;

      const approvedCount = scenes.filter((s) => s.approved).length;
      const clippedCount = scenes.filter((s) => s.demoClipUrl).length;

      // Guards against overlapping in-flight autosave PATCH requests while
      // "Improve All Prompts" is running — always saves the latest snapshot,
      // never an older one that raced ahead of it.
      const autosaveInFlightRef = useRef(false);
      const autosavePendingScenesRef = useRef<SceneData[] | null>(null);

      const persistScenesInBackground = useCallback(
        async (scenesToSave: SceneData[]) => {
          if (!projectId) return;

          if (autosaveInFlightRef.current) {
            autosavePendingScenesRef.current = scenesToSave;
            return;
          }

          autosaveInFlightRef.current = true;
          try {
            const token = await getAccessToken();
            await fetch(`/api/projects/${projectId}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token ?? ""}`,
              },
              body: JSON.stringify({ scenes: scenesToSave }),
            });
          } catch {
            // Best-effort autosave — the explicit "Save Timeline" action
            // remains the source of truth and will surface real errors.
          } finally {
            autosaveInFlightRef.current = false;
            const pending = autosavePendingScenesRef.current;
            if (pending) {
              autosavePendingScenesRef.current = null;
              void persistScenesInBackground(pending);
            }
          }
        },
        [projectId, getAccessToken],
      );

      // Warn the user before they close/reload the tab mid-bulk-run so
      // improved prompts already returned by the server aren't lost.
      useEffect(() => {
        if (!improveAllActive) return;

        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
          e.preventDefault();
          e.returnValue = "";
        };

        window.addEventListener("beforeunload", handleBeforeUnload);
        return () => window.removeEventListener("beforeunload", handleBeforeUnload);
      }, [improveAllActive]);

      const handleImproveAllPrompts = useCallback(async () => {
        if (improveAllActive) return;
        const targets = scenes.filter((s) => sceneSeedPrompt(s).length > 0);
        if (targets.length === 0) {
          toast({
            title: t("musicVideoTimeline.nothingToImproveTitle"),
            description: t("musicVideoTimeline.nothingToImproveAllDesc"),
            variant: "destructive",
          });
          return;
        }

        setImproveAllTotal(targets.length);
        setImprovingIds(new Set(targets.map((s) => s.id)));

        let working = [...scenes];
        let ok = 0;
        let fail = 0;
        try {
          const token = await getAccessToken();

          await Promise.allSettled(
            targets.map(async (scene) => {
              try {
                const improved = await requestImprovedPrompt({
                  token, prompt: sceneSeedPrompt(scene), scene, artistVault, videoStyle, platform,
                });
                if (!improved) { fail++; return; } // user cancelled
                working = working.map((s) => (s.id === scene.id ? { ...s, aiVideoPrompt: improved } : s));
                onScenesChange(working);
                void persistScenesInBackground(working);
                ok++;
              } catch {
                fail++;
              } finally {
                setImprovingIds((prev) => {
                  const next = new Set(prev);
                  next.delete(scene.id);
                  return next;
                });
              }
            }),
          );

          toast({
            title: fail === 0 ? t("musicVideoTimeline.improveAllDoneTitle") : t("musicVideoTimeline.improveAllPartialTitle", { ok, total: targets.length }),
            description:
              fail === 0
                ? t(ok === 1 ? "musicVideoTimeline.enhancedCountOne" : "musicVideoTimeline.enhancedCountOther", { ok })
                : t(fail === 1 ? "musicVideoTimeline.failedCountOne" : "musicVideoTimeline.failedCountOther", { fail }),
            variant: fail === 0 ? undefined : "destructive",
          });
        } catch {
          toast({
            title: t("musicVideoTimeline.improveAllFailedTitle"),
            description: t("musicVideoTimeline.improveAllFailedDesc"),
            variant: "destructive",
          });
        } finally {
          setImproveAllTotal(0);
          setImprovingIds(new Set());
        }
      }, [scenes, artistVault, videoStyle, platform, getAccessToken, onScenesChange, toast, improveAllActive, persistScenesInBackground]);

      const handleUpdate = useCallback(
        async (id: string, patch: Partial<SceneData>) => {
          const updatedScenes = scenes.map((s) =>
            s.id === id ? { ...s, ...patch } : s,
          );

          onScenesChange(updatedScenes);

          const shouldAutoSave =
            projectId &&
            (("demoClipUrl" in patch && patch.demoClipUrl) ||
              "approved" in patch ||
              ("generationStatus" in patch &&
                patch.generationStatus === "completed"));

          if (shouldAutoSave) {
            try {
              const token = await getAccessToken();

              await fetch(`/api/projects/${projectId}`, {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${token ?? ""}`,
                },
                body: JSON.stringify({ scenes: updatedScenes }),
              });

              if ("demoClipUrl" in patch && patch.demoClipUrl) {
                toast({
                  title: t("musicVideoTimeline.clipSavedTitle"),
                  description: t("musicVideoTimeline.clipSavedDesc"),
                });
              }
            } catch {
              toast({
                title: t("musicVideoTimeline.changesNotSavedTitle"),
                description: t("musicVideoTimeline.changesNotSavedDesc"),
                variant: "destructive",
              });
            }
          }
        },
        [scenes, onScenesChange, projectId, getAccessToken, toast],
      );

      function handleMoveUp(index: number) {
        if (index === 0) return;

        const next = [...scenes];
        [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];

        onScenesChange(next);
      }

      function handleMoveDown(index: number) {
        if (index === scenes.length - 1) return;

        const next = [...scenes];
        [next[index], next[index + 1]] = [next[index + 1]!, next[index]!];

        onScenesChange(next);
      }

      function handleRemove(index: number) {
        const next = scenes.filter((_, i) => i !== index);
        onScenesChange(next);
      }

      function handleAddScene() {
        const newScene = {
          id: crypto.randomUUID(),
          section: i18n.t("musicVideoTimeline.custom"),
          timestamp: "",
          lyricLine: "",
          action: "",
          location: "",
          cameraMovement: "",
          lighting: "",
          mood: "",
          aiVideoPrompt: "",
          negativePrompt: "distorted face, deformed hands, extra fingers, extra limbs, blurry, low quality, watermark, text overlay, cartoon, anime, oversaturated, harsh shadows on face",
          approved: false,
          demoClipUrl: null,
          generationStatus: null,
          provider: null,
          promptUsed: null,
          generatedAt: null,
        } as SceneData;

        onScenesChange([...scenes, newScene]);
      }

      async function handleSaveTimeline() {
        if (!projectId) {
          toast({
            title: t("musicVideoTimeline.noProjectTitle"),
            description: t("musicVideoTimeline.noProjectDesc"),
            variant: "destructive",
          });
          return;
        }

        setSaving(true);

        try {
          const token = await getAccessToken();

          const res = await fetch(`/api/projects/${projectId}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token ?? ""}`,
            },
            body: JSON.stringify({ scenes }),
          });

          if (!res.ok) {
            throw new Error(t("musicVideoTimeline.saveLayoutFailedError"));
          }

          toast({
            title: t("musicVideoTimeline.timelineSavedTitle"),
            description: t("musicVideoTimeline.timelineSavedDesc"),
          });

          onSaveSuccess?.();
        } catch (error) {
          console.error(i18n.t("musicVideoTimeline.failedToSaveTimeline"), error);

          toast({
            title: t("musicVideoTimeline.saveFailedTitle"),
            description:
              error instanceof Error
                ? error.message
                : t("musicVideoTimeline.saveTimelineFailedDesc"),
            variant: "destructive",
          });
        } finally {
          setSaving(false);
        }
      }

      return (
        <section className="rounded-2xl border border-white/[0.08] bg-black/40 p-4 sm:p-5 space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <Clapperboard className="h-5 w-5 text-primary" />
                <h2 className="text-lg font-black text-white">
                  {t("musicVideoTimeline.timelineTitle")}
                </h2>
              </div>

              <p className="text-xs text-white/50 mt-1">
                {t("musicVideoTimeline.timelineSubtitle")}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] px-3 py-1 rounded-full border border-white/10 bg-white/[0.03] text-white/50">
                {t("musicVideoTimeline.scenesCount", { count: scenes.length })}
              </span>

              <span className="text-[11px] px-3 py-1 rounded-full border border-green-500/20 bg-green-500/5 text-green-300/70">
                {t("musicVideoTimeline.clipsCount", { count: clippedCount })}
              </span>

              <span className="text-[11px] px-3 py-1 rounded-full border border-primary/20 bg-primary/5 text-primary/80">
                {t("musicVideoTimeline.approvedCountLabel", { count: approvedCount })}
              </span>
            </div>
          </div>

          {audioUrl && (
            <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3">
              <p className="text-[10px] font-black text-white/50 uppercase tracking-widest mb-2">
                {t("musicVideoTimeline.referenceAudioLabel")}
              </p>

              <audio src={audioUrl} controls className="w-full" />
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={handleSaveTimeline}
              disabled={saving}
              className="gold-glow"
              data-testid="btn-save-timeline"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : (
                <Save className="h-4 w-4 mr-2" />
              )}
              {saving ? t("musicVideoTimeline.savingLabel") : t("musicVideoTimeline.saveTimelineBtn")}
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={handleAddScene}
              className="border-white/10 bg-white/5 text-white/60 hover:bg-white/10"
              data-testid="btn-add-timeline-scene"
            >
              <Plus className="h-4 w-4 mr-2" />
              {t("musicVideoTimeline.addSceneBtn")}
            </Button>

            {scenes.length > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={handleImproveAllPrompts}
                disabled={improveAllActive}
                className="border-primary/20 bg-primary/5 text-primary/80 hover:bg-primary/15 hover:text-primary font-bold"
                data-testid="btn-improve-all-prompts"
              >
                {improveAllActive ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    {t("musicVideoTimeline.improvingProgress", { done: improveAllTotal - improvingIds.size, total: improveAllTotal })}
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4 mr-2" />
                    {t("musicVideoTimeline.improveAllBtn")}
                  </>
                )}
              </Button>
            )}
          </div>

          {scenes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] p-8 text-center">
              <Film className="h-8 w-8 text-white/50 mx-auto mb-3" />
              <p className="text-sm font-bold text-white/50">{t("musicVideoTimeline.noScenesTitle")}</p>
              <p className="text-xs text-white/50 mt-1">
                {t("musicVideoTimeline.noScenesDesc")}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {scenes.map((scene, index) => (
                <TimelineRow
                  key={scene.id ?? index}
                  scene={scene}
                  index={index}
                  isFirst={index === 0}
                  isLast={index === scenes.length - 1}
                  onUpdate={(patch) => handleUpdate(scene.id, patch)}
                  onMoveUp={() => handleMoveUp(index)}
                  onMoveDown={() => handleMoveDown(index)}
                  onRemove={() => handleRemove(index)}
                  isLocked={
                    activeGeneratingId !== null && activeGeneratingId !== scene.id
                  }
                  isThisGenerating={activeGeneratingId === scene.id}
                  onGeneratingStart={() => setActiveGeneratingId(scene.id)}
                  onGeneratingEnd={() => setActiveGeneratingId(null)}
                  projectId={projectId}
                  artistVault={artistVault}
                  videoStyle={videoStyle}
                  platform={platform}
                  externalImproving={improvingIds.has(scene.id)}
                />
              ))}
            </div>
          )}
        </section>
      );
    }