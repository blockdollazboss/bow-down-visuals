/**
 * ScenesPanel — the scene list for the parity studio: create, rename
 * (inline), duplicate, delete; each scene previews on click and can be
 * Taken straight to Program. The Program scene carries a LIVE badge,
 * the framed one a PVW badge (OBS studio-mode language).
 *
 * Below the list, the scene preset list (lib/stream-kit/scene-presets):
 * one tap builds a ready-made scene from a preset through the stage's
 * own add/update path and frames it in Preview — free, and never
 * straight to Program.
 */
import { useState } from "react";
import { Copy, LayoutTemplate, MonitorPlay, Plus, Trash2 } from "lucide-react";
import type { Stage } from "@/lib/stream-kit/stage";
import type { Scene } from "@/lib/stream-kit/scenes";
import {
  SCENE_PRESETS,
  applyScenePreset,
  type ScenePreset,
} from "@/lib/stream-kit/scene-presets";
import { ClipContextMenu } from "@/components/editor/ClipContextMenu";
import { buildSceneContextItems } from "@/lib/studio-context-menu";
import { useTranslation } from "react-i18next";

export default function ScenesPanel({
  stage,
  isLight,
  onTake,
  onPresetApplied,
}: {
  stage: Stage;
  isLight: boolean;
  onTake: (sceneId: string) => void;
  onPresetApplied?: (scene: Scene, preset: ScenePreset) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; sceneId: string } | null>(null);
  const label = isLight ? "text-[#6B5B36]" : "text-zinc-400";

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className={`text-[11px] font-semibold uppercase tracking-wide ${label}`}>{t("wave9.scenesPanel.heading")}</p>
        <button
          type="button"
          onClick={() => stage.addScene()}
          className="inline-flex items-center gap-1 rounded-md border border-[#C9A84C]/50 px-2 py-1 text-[11px] font-semibold text-[#8a6d1f] transition hover:bg-[#C9A84C]/10 dark:text-[#e8cf8a]"
        >
          <Plus className="h-3 w-3" /> {t("wave9.scenesPanel.addScene")}
        </button>
      </div>
      <div className="space-y-1.5">
        {stage.scenes.map((scene, i) => {
          const isProgram = scene.id === stage.programId;
          const isPreview = scene.id === stage.previewId;
          return (
            <div
              key={scene.id}
              onContextMenu={(e) => {
                if (editingId === scene.id) return; // the rename field keeps its own menu
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, sceneId: scene.id });
              }}
              className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-sm ${
                isPreview
                  ? "border-[#C9A84C]/70 bg-[#C9A84C]/10"
                  : isLight
                    ? "border-[#C9A84C]/25 bg-white/40"
                    : "border-white/10 bg-white/[0.03]"
              }`}
            >
              <span className={`w-4 text-center text-[11px] font-bold ${label}`}>{i + 1}</span>
              {editingId === scene.id ? (
                <input aria-label={t("wave9.scenesPanel.sceneNameAria")}
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    if (draft.trim()) stage.renameScene(scene.id, draft.trim());
                    setEditingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  className={`min-w-0 flex-1 rounded border border-[#C9A84C]/50 bg-transparent px-1.5 py-0.5 text-sm outline-none ${isLight ? "text-[#2A1E07]" : "text-zinc-100"}`}
                />
              ) : (
                <button
                  type="button"
                  className={`min-w-0 flex-1 truncate text-left font-medium ${isLight ? "text-[#2A1E07]" : "text-zinc-100"}`}
                  onClick={() => stage.setPreview(scene.id)}
                  onDoubleClick={() => {
                    setDraft(scene.name);
                    setEditingId(scene.id);
                  }}
                  title={t("wave9.scenesPanel.previewTitle")}
                >
                  {scene.name}
                </button>
              )}
              {isProgram ? (
                <span className="rounded bg-red-600 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">{t("wave9.scenesPanel.liveBadge")}</span>
              ) : isPreview ? (
                <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">{t("wave9.scenesPanel.previewBadge")}</span>
              ) : null}
              <button aria-label={t("wave9.scenesPanel.takeAria")}
                type="button"
                title={t("wave9.scenesPanel.takeAria")}
                onClick={() => onTake(scene.id)}
                className="rounded p-1 text-zinc-400 transition hover:text-[#C9A84C]"
              >
                <MonitorPlay className="h-3.5 w-3.5" />
              </button>
              <button aria-label={t("wave9.scenesPanel.duplicateAria")}
                type="button"
                title={t("wave9.scenesPanel.duplicateAria")}
                onClick={() => stage.duplicateSceneById(scene.id)}
                className="rounded p-1 text-zinc-400 transition hover:text-[#C9A84C]"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button aria-label={stage.scenes.length <= 1 ? t("wave9.scenesPanel.needOneScene") : t("wave9.scenesPanel.deleteScene")}
                type="button"
                title={stage.scenes.length <= 1 ? t("wave9.scenesPanel.needOneScene") : t("wave9.scenesPanel.deleteScene")}
                disabled={stage.scenes.length <= 1}
                onClick={() => stage.deleteScene(scene.id)}
                className="rounded p-1 text-zinc-400 transition hover:text-red-400 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
      <p className={`mt-2 text-[11px] leading-snug ${label}`}>
        {t("wave9.scenesPanel.helpLine")}
      </p>
      <div className="mt-4" data-testid="scene-presets">
        <p className={`mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide ${label}`}>
          <LayoutTemplate className="h-3.5 w-3.5" /> {t("wave9.scenesPanel.presetsHeading")}
        </p>
        <div className="space-y-1.5">
          {SCENE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`scene-preset-${preset.id}`}
              onClick={() => {
                const applied = applyScenePreset(stage, preset.id);
                if (applied) onPresetApplied?.(applied, preset);
              }}
              className={`block w-full rounded-lg border px-2.5 py-2 text-left transition hover:border-[#C9A84C]/70 hover:bg-[#C9A84C]/10 ${
                isLight ? "border-[#C9A84C]/25 bg-white/40" : "border-white/10 bg-white/[0.03]"
              }`}
            >
              <span className={`block text-sm font-medium ${isLight ? "text-[#2A1E07]" : "text-zinc-100"}`}>
                {preset.name}
              </span>
              <span className={`mt-0.5 block text-[11px] leading-snug ${label}`}>{preset.blurb}</span>
            </button>
          ))}
        </div>
        <p className={`mt-2 text-[11px] leading-snug ${label}`}>
          {t("wave9.scenesPanel.presetsNote")}
        </p>
      </div>
      {menu && (() => {
        const scene = stage.scenes.find((s) => s.id === menu.sceneId);
        if (!scene) return null;
        return (
          <ClipContextMenu
            x={menu.x}
            y={menu.y}
            onClose={() => setMenu(null)}
            testId="scene-context-menu"
            items={buildSceneContextItems(stage, scene, {
              onTake,
              onRename: (s) => {
                setDraft(s.name);
                setEditingId(s.id);
              },
            })}
          />
        );
      })()}
    </div>
  );
}
