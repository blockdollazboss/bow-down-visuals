import { useMemo, useState } from "react";
import { Plus, Trash2, Diamond } from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import {
  getClipEdit,
  type ClipEdit,
  type EditorSettings,
  type Keyframe,
  keyframeAt,
} from "@/lib/editor-settings";
import { keyframeAtEased, EASING_PRESETS } from "@/lib/motion-pro";
import { parseRawSceneDuration } from "@/lib/scene-timing";
import { useTranslation } from "react-i18next";
import { EditorCard } from "@/components/editor/controls";
import { useToast } from "@/hooks/use-toast";

interface Props {
  scenes: SceneData[];
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
}

function newKeyframeId(): string {
  return `kf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function KeyframesSection({ scenes, settings, setSettings }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [graphProp, setGraphProp] = useState<"scale" | "x" | "y" | "rotation" | "opacity">("scale");

  const clips = useMemo(() => scenes.filter((s) => s.demoClipUrl), [scenes]);
  const activeScene = clips.find((s) => s.id === sceneId) ?? clips[0] ?? null;
  const clip: ClipEdit | null = activeScene ? getClipEdit(settings, activeScene.id) : null;

  // Clip duration (Stack-100 #3 Lane D, N-06): was hardcoded to 10s, which
  // mis-scaled the track and the time slider for every clip ≠ 10s. It is
  // now the active scene's real slot length from its own timestamp range
  // (the editor's canonical parse); 10s remains only as the no-scene
  // fallback.
  const clipDuration = activeScene
    ? parseRawSceneDuration(activeScene.timestamp).durationSec
    : 10;
  // This panel receives no playback position (props are scenes/settings),
  // so there is no live playhead here: "add" places at the start (0s) and
  // the readout below is the value at 0s. Users place precisely by
  // clicking the track or dragging a keyframe's Time slider. The UI copy
  // says "at start", never "at playhead".
  const currentTime = 0;

  const keyframes = [...(clip?.keyframes ?? [])].sort((a, b) => a.time - b.time);
  const selected = keyframes.find((k) => k.id === selectedId) ?? null;

  // Interpolated values at t=0 (for the readout below).
  const live = keyframeAt(keyframes, currentTime);

  function patchKeyframes(kfs: Keyframe[]) {
    if (!activeScene || !clip) return;
    setSettings({
      ...settings,
      clips: {
        ...settings.clips,
        [activeScene.id]: { ...clip, keyframes: kfs },
      },
    });
  }

  function addKeyframe() {
    const tSec = Math.min(clipDuration, Math.max(0, currentTime));
    // Start from the current interpolated values so the new keyframe doesn't cause a jump.
    const base = keyframeAt(keyframes, tSec);
    const kf: Keyframe = {
      id: newKeyframeId(),
      time: Math.round(tSec * 100) / 100,
      x: base.x,
      y: base.y,
      scale: base.scale,
      rotation: base.rotation,
      opacity: base.opacity,
    };
    patchKeyframes([...keyframes, kf]);
    setSelectedId(kf.id);
    toast({ title: t("keyframesSection.toastTitle"), description: t("keyframesSection.toastDesc", { time: kf.time.toFixed(2) }) });
  }

  function deleteKeyframe(id: string) {
    patchKeyframes(keyframes.filter((k) => k.id !== id));
    if (selectedId === id) setSelectedId(null);
  }

  function updateSelected(patch: Partial<Keyframe>) {
    if (!selected) return;
    patchKeyframes(keyframes.map((k) => (k.id === selected.id ? { ...k, ...patch } : k)));
  }

  if (!activeScene || !clip) {
    return (
      <EditorCard
        title={t("keyframesSection.title")}
        subtitle={t("keyframesSection.subtitle")}
        icon={<Diamond className="h-4 w-4" />}
      >
        <p className="text-xs text-white/50">{t("keyframesSection.emptyNote")}</p>
      </EditorCard>
    );
  }

  return (
    <EditorCard
      title={t("keyframesSection.title")}
      subtitle={t("keyframesSection.subtitle")}
      icon={<Diamond className="h-4 w-4" />}
      data-testid="keyframes-card"
    >
      {/* Clip picker */}
      {clips.length > 1 && (
        <div className="flex flex-wrap gap-1.5 mb-4">
          {clips.map((s, i) => (
            <button aria-pressed={activeScene.id === s.id}
              key={s.id}
              type="button"
              onClick={() => { setSceneId(s.id); setSelectedId(null); }}
              className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${
                activeScene.id === s.id
                  ? "bg-primary/20 border-primary text-primary"
                  : "border-white/15 text-white/50 hover:border-white/30"
              }`}
            >
              {t("keyframesSection.clipBtn", { n: i + 1 })}
            </button>
          ))}
        </div>
      )}
      <div className="space-y-4">
        {/* Timeline track */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <p className="text-[11px] font-bold text-white/60">
              {t(keyframes.length === 1 ? "keyframesSection.countOne" : "keyframesSection.countOther", { count: keyframes.length })}
            </p>
            <button
              type="button"
              onClick={addKeyframe}
              className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
            >
              <Plus className="h-3.5 w-3.5" /> {t("keyframesSection.addAtStart", { secs: currentTime.toFixed(1) })}
            </button>
          </div>
          <div
            className="relative h-10 rounded bg-white/5 border border-white/10 cursor-pointer"
            role="button"
            tabIndex={0}
            aria-label={t("keyframesSection.trackLabel")}
              onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const f = (e.clientX - rect.left) / rect.width;
              const t = Math.min(clipDuration, Math.max(0, f * clipDuration));
              const base = keyframeAt(keyframes, t);
              const kf: Keyframe = {
                id: newKeyframeId(),
                time: Math.round(t * 100) / 100,
                x: base.x, y: base.y, scale: base.scale,
                rotation: base.rotation, opacity: base.opacity,
              };
              patchKeyframes([...keyframes, kf]);
              setSelectedId(kf.id);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              const t = Math.min(clipDuration, Math.max(0, currentTime));
              const base = keyframeAt(keyframes, t);
              const kf: Keyframe = {
                id: newKeyframeId(),
                time: Math.round(t * 100) / 100,
                x: base.x, y: base.y, scale: base.scale,
                rotation: base.rotation, opacity: base.opacity,
              };
              patchKeyframes([...keyframes, kf]);
              setSelectedId(kf.id);
            }}
            data-testid="keyframes-track"
          >
            {/* Start marker (t=0) — this panel has no live playhead */}
            <div
              className="absolute top-0 bottom-0 w-px bg-primary/70 pointer-events-none"
              style={{ left: `${(currentTime / (clipDuration || 1)) * 100}%` }}
            />
            {/* Keyframe diamonds */}
            {keyframes.map((k) => (
              <button aria-pressed={selectedId === k.id}
                key={k.id}
                type="button"
                onClick={(e) => { e.stopPropagation(); setSelectedId(k.id); }}
                onDoubleClick={(e) => { e.stopPropagation(); deleteKeyframe(k.id); }}
                className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rotate-45 border-2 transition-colors ${
                  selectedId === k.id
                    ? "bg-primary border-primary"
                    : "bg-black/60 border-white/50 hover:border-primary"
                }`}
                style={{ left: `${(k.time / (clipDuration || 1)) * 100}%` }}
                aria-label={t("keyframesSection.kfAria", { time: k.time.toFixed(2) })}
                title={t("keyframesSection.kfTitle", { time: k.time.toFixed(2) })}
              />
            ))}
            {keyframes.length === 0 && (
              <p className="absolute inset-0 flex items-center justify-center text-[11px] text-white/50 pointer-events-none">
                {t("keyframesSection.firstKf")}
              </p>
            )}
          </div>
          <p className="text-[10px] text-white/50 mt-1">
            {t("keyframesSection.trackHint")}
          </p>
        </div>

        {/* Selected keyframe editor */}
        {selected && (
          <div className="space-y-3 rounded border border-primary/30 bg-primary/5 p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-white/80">
                {t("keyframesSection.selectedTitle", { time: selected.time.toFixed(2) })}
              </p>
              <button
                type="button"
                onClick={() => deleteKeyframe(selected.id)}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-red-400 hover:underline"
              >
                <Trash2 className="h-3 w-3" /> {t("common.delete")}
              </button>
            </div>

            <label className="block">
              <span className="text-[11px] text-white/60">{t("keyframesSection.timeLabel", { time: selected.time.toFixed(2) })}</span>
              <input
                type="range" min={0} max={clipDuration} step={0.05} value={selected.time}
                onChange={(e) => updateSelected({ time: Number(e.target.value) })}
                className="w-full h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }}
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-[11px] text-white/60">{t("keyframesSection.xLabel", { pct: (selected.x * 100).toFixed(0) })}</span>
                <input type="range" min={0} max={1} step={0.01} value={selected.x}
                  onChange={(e) => updateSelected({ x: Number(e.target.value) })}
                  className="w-full h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }} />
              </label>
              <label className="block">
                <span className="text-[11px] text-white/60">{t("keyframesSection.yLabel", { pct: (selected.y * 100).toFixed(0) })}</span>
                <input type="range" min={0} max={1} step={0.01} value={selected.y}
                  onChange={(e) => updateSelected({ y: Number(e.target.value) })}
                  className="w-full h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }} />
              </label>
              <label className="block">
                <span className="text-[11px] text-white/60">{t("keyframesSection.scaleLabel", { value: selected.scale.toFixed(2) })}</span>
                <input type="range" min={0.1} max={3} step={0.05} value={selected.scale}
                  onChange={(e) => updateSelected({ scale: Number(e.target.value) })}
                  className="w-full h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }} />
              </label>
              <label className="block">
                <span className="text-[11px] text-white/60">{t("keyframesSection.rotationLabel", { value: selected.rotation.toFixed(0) })}</span>
                <input type="range" min={-180} max={180} step={1} value={selected.rotation}
                  onChange={(e) => updateSelected({ rotation: Number(e.target.value) })}
                  className="w-full h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }} />
              </label>
            </div>

            <label className="block">
              <span className="text-[11px] text-white/60">{t("keyframesSection.opacityLabel", { pct: (selected.opacity * 100).toFixed(0) })}</span>
              <input type="range" min={0} max={1} step={0.01} value={selected.opacity}
                onChange={(e) => updateSelected({ opacity: Number(e.target.value) })}
                className="w-full h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }} />
            </label>
          </div>
        )}

        {/* ── Keyframe graph (Stack 5 #8): per-property eased curve ── */}
        {keyframes.length > 0 && (
          <div className="rounded border border-white/10 bg-black/30 p-3 space-y-2" data-testid="keyframe-graph">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-[11px] font-bold text-white/60 mr-1">{t("keyframesSection.graphTitle")}</p>
              {(["scale", "x", "y", "rotation", "opacity"] as const).map((prop) => (
                <button aria-pressed={graphProp === prop} key={prop} type="button" onClick={() => setGraphProp(prop)}
                  className={`text-[10px] font-bold px-2 py-1 rounded-full border ${
                    graphProp === prop ? "bg-primary/20 border-primary text-primary" : "border-white/15 text-white/50"
                  }`}>
                  {t(`keyframesSection.graphProps.${prop}`)}
                </button>
              ))}
            </div>
            <svg viewBox="0 0 100 40" className="w-full h-20 rounded bg-white/[0.03] border border-white/10" preserveAspectRatio="none">
              {(() => {
                const vals = Array.from({ length: 41 }, (_, i) => keyframeAtEased(keyframes, (i / 40) * clipDuration)[graphProp]);
                const min = Math.min(...vals), max = Math.max(...vals);
                const span = Math.max(0.001, max - min);
                const d = vals.map((v, i) => `${i === 0 ? "M" : "L"}${(i / 40) * 100},${36 - ((v - min) / span) * 32}`).join(" ");
                return <path d={d} fill="none" stroke="#C9A84C" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />;
              })()}
              {keyframes.map((k) => (
                <circle key={k.id} cx={(k.time / clipDuration) * 100}
                  cy={36 - ((keyframeAtEased(keyframes, k.time)[graphProp] - Math.min(...keyframes.map((q) => q[graphProp]))) /
                    Math.max(0.001, Math.max(...keyframes.map((q) => q[graphProp])) - Math.min(...keyframes.map((q) => q[graphProp])))) * 32}
                  r="1.6" fill={selectedId === k.id ? "#C9A84C" : "#fff"} />
              ))}
            </svg>
            <p className="text-[10px] text-white/50">
              {t("keyframesSection.graphNote")}
            </p>
            {selected && (
              <div className="space-y-2 border-t border-white/[0.06] pt-2">
                <p className="text-[11px] font-bold text-white/60">
                  {t("keyframesSection.easingTitle", { time: selected.time.toFixed(2) })}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {EASING_PRESETS.map((preset) => (
                    <button key={preset.id} type="button"
                      onClick={() => {
                        const idx = keyframes.findIndex((k) => k.id === selected.id);
                        const nextKf = keyframes[idx + 1];
                        patchKeyframes(keyframes.map((k, i) => {
                          if (i === idx) return { ...k, easeOutCp: { ...preset.out } };
                          if (nextKf && k.id === nextKf.id) return { ...k, easeInCp: { ...preset.in } };
                          return k;
                        }));
                      }}
                      className="text-[10px] font-bold px-2 py-1 rounded-full border border-white/15 text-white/60 hover:border-primary hover:text-primary">
                      {t(preset.labelKey)}
                    </button>
                  ))}
                  <button type="button"
                    onClick={() => updateSelected({ easeOutCp: undefined, easeInCp: undefined })}
                    className="text-[10px] font-bold px-2 py-1 rounded-full border border-white/15 text-white/50 hover:text-white">
                    {t("keyframesSection.legacySmooth")}
                  </button>
                </div>
                {(["easeOutCp", "easeInCp"] as const).map((which) => {
                  const cp = which === "easeOutCp"
                    ? (selected.easeOutCp ?? { x: 0.33, y: 0 })
                    : (selected.easeInCp ?? { x: 0.67, y: 1 });
                  return (
                    <div key={which} className="grid grid-cols-2 gap-3">
                      {(["x", "y"] as const).map((axis) => (
                        <label key={axis} className="block">
                          <span className="text-[11px] text-white/60">
                            {t(which === "easeOutCp" ? "keyframesSection.handleOut" : "keyframesSection.handleIn", { axis: axis.toUpperCase(), value: cp[axis].toFixed(2) })}
                          </span>
                          <input type="range" min={0} max={1} step={0.01} value={cp[axis]}
                            onChange={(e) => updateSelected({ [which]: { ...cp, [axis]: Number(e.target.value) } })}
                            className="w-full h-1 cursor-pointer" style={{ accentColor: "#C9A84C" }} />
                        </label>
                      ))}
                    </div>
                  );
                })}
                <p className="text-[10px] text-white/50">
                  {t("keyframesSection.handlesNote")}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Live readout */}
        {keyframes.length > 0 && (
          <p className="text-[11px] text-white/50">
            {t("keyframesSection.readout", { x: (live.x * 100).toFixed(0), y: (live.y * 100).toFixed(0), scale: live.scale.toFixed(2), rot: live.rotation.toFixed(0), opacity: (live.opacity * 100).toFixed(0) })}
          </p>
        )}
      </div>
    </EditorCard>
  );
}
