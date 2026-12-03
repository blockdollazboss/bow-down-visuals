import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  EditorSettings, PreProductionState, ProductionBible, StoryboardShot, ProductionAsset,
  defaultProductionBible,
} from "@/lib/editor-settings";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import { vaultToPayload } from "@/lib/prompt-improve";
import { Button } from "@/components/ui/button";
import { BookOpen, Film, Package, Lock, Unlock, Sparkles, Loader2, Download, Trash2, Plus } from "lucide-react";

interface PreProductionSectionProps {
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  songTitle?: string;
  genre?: string;
  mood?: string;
}

type SubTab = "bible" | "storyboard" | "assets";

const BIBLE_FIELDS: { key: keyof Omit<ProductionBible, "locked">; labelKey: string; hintKey: string; rows: number }[] = [
  { key: "concept", labelKey: "preProductionSection.fields.concept.label", hintKey: "preProductionSection.fields.concept.hint", rows: 2 },
  { key: "visualStyle", labelKey: "preProductionSection.fields.visualStyle.label", hintKey: "preProductionSection.fields.visualStyle.hint", rows: 2 },
  { key: "colorPalette", labelKey: "preProductionSection.fields.colorPalette.label", hintKey: "preProductionSection.fields.colorPalette.hint", rows: 2 },
  { key: "locations", labelKey: "preProductionSection.fields.locations.label", hintKey: "preProductionSection.fields.locations.hint", rows: 2 },
  { key: "wardrobe", labelKey: "preProductionSection.fields.wardrobe.label", hintKey: "preProductionSection.fields.wardrobe.hint", rows: 2 },
  { key: "propsNeeded", labelKey: "preProductionSection.fields.propsNeeded.label", hintKey: "preProductionSection.fields.propsNeeded.hint", rows: 2 },
  { key: "cast", labelKey: "preProductionSection.fields.cast.label", hintKey: "preProductionSection.fields.cast.hint", rows: 1 },
  { key: "mood", labelKey: "preProductionSection.fields.mood.label", hintKey: "preProductionSection.fields.mood.hint", rows: 1 },
  { key: "doNotChange", labelKey: "preProductionSection.fields.doNotChange.label", hintKey: "preProductionSection.fields.doNotChange.hint", rows: 2 },
];

/* ASSET_CATEGORIES values are stored on assets and sent to the API —
   they stay English forever; only their display is keyed. */
const ASSET_CATEGORY_KEYS: Record<(typeof ASSET_CATEGORIES)[number], string> = {
  "Prop": "preProductionSection.categories.prop",
  "Wardrobe": "preProductionSection.categories.wardrobe",
  "Location": "preProductionSection.categories.location",
  "Vehicle": "preProductionSection.categories.vehicle",
  "Set Piece": "preProductionSection.categories.setPiece",
  "Other": "preProductionSection.categories.other",
};

const ASSET_CATEGORIES = ["Prop", "Wardrobe", "Location", "Vehicle", "Set Piece", "Other"] as const;

const fieldClass =
  "w-full rounded-xl bg-white/[0.04] border border-white/[0.08] text-white text-sm px-3 py-2 focus:outline-none focus:border-[#C9A84C]/50 placeholder:text-white/50";

export function PreProductionSection({ settings, setSettings, songTitle, genre, mood }: PreProductionSectionProps) {
  const { confirmedFetch } = useConfirmedApi();
  const { t } = useTranslation();
  const { activeArtist } = useActiveArtist();
  const [subTab, setSubTab] = useState<SubTab>("bible");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pp: PreProductionState = settings.preProduction;

  const updatePP = (patch: Partial<PreProductionState>) =>
    setSettings({ ...settings, preProduction: { ...pp, ...patch } });

  const updateBible = (patch: Partial<ProductionBible>) =>
    updatePP({ bible: { ...pp.bible, ...patch } });

  const vaultPayload = activeArtist ? vaultToPayload(activeArtist) : null;

  /* Every call through here SPENDS credits (bible / storyboard /
     image are all in the credit-costs registry), so the helper rides
     confirmedFetch: the member confirms the price before the charge,
     and a cancelled confirmation returns null — callers treat null
     as "nothing happened", never as a failure. confirmedFetch
     attaches the access token itself. */
  async function api(path: string, body: Record<string, unknown>) {
    const res = await confirmedFetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res) return null; // user cancelled the credit confirmation — nothing charged
    const data = await res.json();
    if (!res.ok) throw new Error(apiErrorMessage(data, t("preProductionSection.errRequestFailed")));
    return data;
  }

  /* ── Bible ── */
  async function generateBible() {
    setGenerating(true); setError(null);
    try {
      const data = await api("/api/pre-production/bible", {
        songTitle, genre, mood,
        artistName: activeArtist?.artist_name,
        artistVault: vaultPayload,
      });
      if (!data) return; // user cancelled the credit confirmation (finally resets state)
      updateBible({ ...defaultProductionBible(), ...data.bible, locked: pp.bible.locked });
    } catch (e) {
      setError(plainErrorText(e, t("preProductionSection.errBibleFailed")));
    } finally {
      setGenerating(false);
    }
  }

  /* ── Storyboard ── */
  async function generateStoryboard() {
    setGenerating(true); setError(null);
    try {
      const data = await api("/api/pre-production/storyboard", {
        songTitle,
        bible: pp.bible,
        shotCount: 10,
        artistVault: vaultPayload,
      });
      if (!data) return; // user cancelled the credit confirmation (finally resets state)
      const shots: StoryboardShot[] = (data.shots || []).map((s: any, i: number) => ({
        id: `shot-${Date.now()}-${i}`,
        shotNumber: s.shotNumber ?? i + 1,
        description: s.description ?? "",
        cameraAngle: s.cameraAngle ?? "",
        durationSec: s.durationSec ?? 4,
        startFrameUrl: null, startFrameStatus: "idle",
        endFrameUrl: null, endFrameStatus: "idle",
      }));
      updatePP({ storyboard: shots });
    } catch (e) {
      setError(plainErrorText(e, t("preProductionSection.errStoryboardFailed")));
    } finally {
      setGenerating(false);
    }
  }

  async function generateFrame(shotId: string, which: "start" | "end") {
    const shot = pp.storyboard.find((s) => s.id === shotId);
    if (!shot) return;
    const statusKey = which === "start" ? "startFrameStatus" : "endFrameStatus";
    const urlKey = which === "start" ? "startFrameUrl" : "endFrameUrl";
    const errKey = which === "start" ? "startFrameError" : "endFrameError";
    updatePP({
      storyboard: pp.storyboard.map((s) =>
        s.id === shotId ? { ...s, [statusKey]: "generating", [errKey]: undefined } : s,
      ),
    });
    try {
      const data = await api("/api/pre-production/image", {
        kind: which === "start" ? "startframe" : "endframe",
        shotDescription: shot.description,
        cameraAngle: shot.cameraAngle,
        bible: pp.bible.locked ? pp.bible : null,
        artistVault: vaultPayload,
      });
      if (!data) {
        // User cancelled the credit confirmation — nothing charged;
        // put the frame slot back to idle, not error.
        updatePP({
          storyboard: pp.storyboard.map((s) =>
            s.id === shotId ? { ...s, [statusKey]: "idle", [errKey]: undefined } : s,
          ),
        });
        return;
      }
      updatePP({
        storyboard: pp.storyboard.map((s) =>
          s.id === shotId ? { ...s, [statusKey]: "done", [urlKey]: data.imageUrl } : s,
        ),
      });
    } catch (e) {
      updatePP({
        storyboard: pp.storyboard.map((s) =>
          s.id === shotId
            ? { ...s, [statusKey]: "error", [errKey]: plainErrorText(e, t("preProductionSection.errFailed")) }
            : s,
        ),
      });
    }
  }

  function removeShot(shotId: string) {
    updatePP({
      storyboard: pp.storyboard
        .filter((s) => s.id !== shotId)
        .map((s, i) => ({ ...s, shotNumber: i + 1 })),
    });
  }

  /* ── Assets ── */
  const [assetCategory, setAssetCategory] = useState<(typeof ASSET_CATEGORIES)[number]>("Prop");
  const [assetPrompt, setAssetPrompt] = useState("");
  const [assetGenerating, setAssetGenerating] = useState(false);

  async function generateAsset() {
    if (!assetPrompt.trim() || assetGenerating) return;
    setAssetGenerating(true); setError(null);
    const id = `asset-${Date.now()}`;
    const asset: ProductionAsset = {
      id, category: assetCategory, prompt: assetPrompt.trim(),
      imageUrl: null, status: "generating", createdAt: new Date().toISOString(),
    };
    updatePP({ assets: [asset, ...pp.assets] });
    try {
      const data = await api("/api/pre-production/image", {
        kind: "asset",
        category: assetCategory,
        prompt: assetPrompt.trim(),
        bible: pp.bible.locked ? pp.bible : null,
        artistVault: vaultPayload,
      });
      if (!data) {
        // User cancelled the credit confirmation — nothing charged;
        // drop the placeholder asset instead of marking it failed.
        updatePP({ assets: [asset, ...pp.assets].filter((a) => a.id !== id) });
        return;
      }
      updatePP({
        assets: pp.assets.map((a) =>
          a.id === id ? { ...a, status: "done", imageUrl: data.imageUrl } : a,
        ),
      });
      setAssetPrompt("");
    } catch (e) {
      updatePP({
        assets: pp.assets.map((a) =>
          a.id === id ? { ...a, status: "error", error: plainErrorText(e, t("preProductionSection.errFailed")) } : a,
        ),
      });
    } finally {
      setAssetGenerating(false);
    }
  }

  function removeAsset(id: string) {
    updatePP({ assets: pp.assets.filter((a) => a.id !== id) });
  }

  const tabs: { id: SubTab; label: string; icon: React.ReactNode }[] = [
    { id: "bible", label: t("preProductionSection.tabBible"), icon: <BookOpen className="w-4 h-4" /> },
    { id: "storyboard", label: t("preProductionSection.tabStoryboard"), icon: <Film className="w-4 h-4" /> },
    { id: "assets", label: t("preProductionSection.tabAssets", { count: pp.assets.length }), icon: <Package className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-white font-bold text-base">{t("preProductionSection.title")}</h3>
        <p className="text-white/50 text-xs mt-0.5">
          {t("preProductionSection.subtitle", { look: activeArtist ? t("preProductionSection.artistLook", { name: activeArtist.artist_name }) : t("preProductionSection.yourArtist") })}
        </p>
      </div>

      {/* Sub-tabs */}
      <div className="flex gap-2">
        {tabs.map((t) => (
          <button aria-pressed={subTab === t.id}
            key={t.id}
            onClick={() => setSubTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
              subTab === t.id
                ? "bg-[#C9A84C]/20 text-[#C9A84C] border border-[#C9A84C]/40"
                : "bg-white/[0.04] text-white/50 border border-white/[0.08] hover:text-white/80"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {error}
        </div>
      )}

      {/* ── BIBLE ── */}
      {subTab === "bible" && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              onClick={generateBible}
              disabled={generating}
              className="bg-[#C9A84C] hover:bg-[#b8963f] text-black font-bold text-xs"
            >
              {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : <Sparkles className="w-3.5 h-3.5 mr-1.5" />}
              {generating ? t("preProductionSection.writingBible") : t("preProductionSection.generateBible")}
            </Button>
            <button
              onClick={() => updateBible({ locked: !pp.bible.locked })}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                pp.bible.locked
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                  : "bg-white/[0.04] text-white/50 border-white/[0.08] hover:text-white/80"
              }`}
            >
              {pp.bible.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              {pp.bible.locked ? t("preProductionSection.lockedIn") : t("preProductionSection.lockBible")}
            </button>
            {pp.bible.locked && (
              <span className="text-[11px] text-emerald-300/70">{t("preProductionSection.lockedNote")}</span>
            )}
          </div>

          <div className="space-y-3">
            {BIBLE_FIELDS.map((f) => (
              <div key={f.key}>
                <label className="text-[11px] font-bold text-white/60 uppercase tracking-wide">{t(f.labelKey)}</label>
                <textarea aria-label={t(f.labelKey)}
                  value={pp.bible[f.key]}
                  onChange={(e) => updateBible({ [f.key]: e.target.value } as Partial<ProductionBible>)}
                  placeholder={t(f.hintKey)}
                  rows={f.rows}
                  className={`${fieldClass} mt-1 resize-y`}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── STORYBOARD ── */}
      {subTab === "storyboard" && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              onClick={generateStoryboard}
              disabled={generating}
              className="bg-[#C9A84C] hover:bg-[#b8963f] text-black font-bold text-xs"
            >
              {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : <Sparkles className="w-3.5 h-3.5 mr-1.5" />}
              {generating ? t("preProductionSection.storyboarding") : t("preProductionSection.generateStoryboard")}
            </Button>
            {!pp.bible.locked && pp.storyboard.length > 0 && (
              <span className="text-[11px] text-amber-300">{t("preProductionSection.tipStoryboard")}</span>
            )}
          </div>

          {pp.storyboard.length === 0 ? (
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-6 text-center">
              <Film className="w-8 h-8 text-white/50 mx-auto mb-2" />
              <p className="text-white/50 text-sm">{t("preProductionSection.emptyStoryboard")}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {pp.storyboard.map((shot) => (
                <div key={shot.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-black text-[#C9A84C] bg-[#C9A84C]/15 rounded px-1.5 py-0.5">
                          {t("preProductionSection.shotBadge", { n: shot.shotNumber })}
                        </span>
                        <span className="text-[11px] text-white/50">{t("preProductionSection.shotMeta", { sec: shot.durationSec, angle: shot.cameraAngle })}</span>
                      </div>
                      <p className="text-white/75 text-sm mt-1.5">{shot.description}</p>
                    </div>
                    <button
                      onClick={() => removeShot(shot.id)}
                      className="text-white/50 hover:text-red-300 p-1"
                      title={t("preProductionSection.removeShot")}
                      aria-label={t("preProductionSection.removeShot")}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Start / End frames */}
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { which: "start" as const, label: t("preProductionSection.frameStart"), url: shot.startFrameUrl, status: shot.startFrameStatus, err: shot.startFrameError },
                        { which: "end" as const, label: t("preProductionSection.frameEnd"), url: shot.endFrameUrl, status: shot.endFrameStatus, err: shot.endFrameError },
                      ]
                    ).map((f) => (
                      <div key={f.which} className="rounded-lg overflow-hidden border border-white/[0.08] bg-black/40">
                        <div className="text-[9px] font-black tracking-widest text-white/50 px-2 py-1 bg-white/[0.03]">
                          {f.label}
                        </div>
                        {f.url ? (
                          <div className="relative group">
                            <img loading="lazy" src={f.url} alt={t("preProductionSection.frameAlt", { label: f.label, n: shot.shotNumber })} className="w-full aspect-video object-cover" />
                            <a
                              href={f.url}
                              download={`shot-${shot.shotNumber}-${f.which}-frame.png`}
                              className="absolute bottom-1.5 right-1.5 p-1.5 rounded-lg bg-black/60 text-white/70 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                              title={t("preProductionSection.downloadFrame")}
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        ) : (
                          <button
                            onClick={() => generateFrame(shot.id, f.which)}
                            disabled={f.status === "generating"}
                            className="w-full aspect-video flex flex-col items-center justify-center gap-1.5 text-white/50 hover:text-[#C9A84C] hover:bg-[#C9A84C]/5 transition-colors"
                          >
                            {f.status === "generating" ? (
                              <Loader2 className="w-5 h-5 animate-spin" />
                            ) : (
                              <Plus className="w-5 h-5" />
                            )}
                            <span className="text-[10px] font-bold">
                              {f.status === "generating" ? t("preProductionSection.frameGenerating") : f.status === "error" ? t("preProductionSection.frameRetry") : t("preProductionSection.frameGenerate")}
                            </span>
                            {f.status === "error" && f.err && (
                              <span className="text-[9px] text-red-300/70 px-2 text-center">{f.err}</span>
                            )}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── ASSETS ── */}
      {subTab === "assets" && (
        <div className="space-y-3">
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3 space-y-2.5">
            <div className="flex flex-wrap gap-1.5">
              {ASSET_CATEGORIES.map((c) => (
                <button aria-pressed={assetCategory === c}
                  key={c}
                  onClick={() => setAssetCategory(c)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                    assetCategory === c
                      ? "bg-[#C9A84C]/20 text-[#C9A84C] border-[#C9A84C]/40"
                      : "bg-white/[0.04] text-white/50 border-white/[0.08] hover:text-white/80"
                  }`}
                >
                  {t(ASSET_CATEGORY_KEYS[c])}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input aria-label={t("preProductionSection.assetDescribeAria", { category: t(ASSET_CATEGORY_KEYS[assetCategory]).toLowerCase() })}
                value={assetPrompt}
                onChange={(e) => setAssetPrompt(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && generateAsset()}
                placeholder={t("preProductionSection.assetDescribePlaceholder", { category: t(ASSET_CATEGORY_KEYS[assetCategory]).toLowerCase() })}
                className={fieldClass}
              />
              <Button
                onClick={generateAsset}
                disabled={!assetPrompt.trim() || assetGenerating}
                className="bg-[#C9A84C] hover:bg-[#b8963f] text-black font-bold text-xs shrink-0"
              >
                {assetGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t("preProductionSection.generateAsset")}
              </Button>
            </div>
            {!pp.bible.locked && (
              <p className="text-[11px] text-amber-300">{t("preProductionSection.tipAssets")}</p>
            )}
          </div>

          {pp.assets.length === 0 ? (
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-6 text-center">
              <Package className="w-8 h-8 text-white/50 mx-auto mb-2" />
              <p className="text-white/50 text-sm">{t("preProductionSection.emptyAssets")}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {pp.assets.map((a) => (
                <div key={a.id} className="rounded-xl overflow-hidden border border-white/[0.08] bg-white/[0.02]">
                  {a.imageUrl ? (
                    <div className="relative group">
                      <img loading="lazy" src={a.imageUrl} alt={a.prompt} className="w-full aspect-square object-cover" />
                      <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/80 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end justify-between">
                        <span className="text-[10px] text-white/80 line-clamp-2 flex-1">{a.prompt}</span>
                        <div className="flex gap-1 shrink-0 ml-1">
                          <a href={a.imageUrl} download={`asset-${a.id}.png`} className="p-1.5 rounded-lg bg-black/60 text-white/70 hover:text-white" aria-label={t("common.download")} title={t("common.download")}>
                            <Download className="w-3.5 h-3.5" />
                          </a>
                          <button onClick={() => removeAsset(a.id)} className="p-1.5 rounded-lg bg-black/60 text-white/70 hover:text-red-300" aria-label={t("preProductionSection.remove")} title={t("preProductionSection.remove")}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="aspect-square flex flex-col items-center justify-center gap-2 p-3 text-center">
                      {a.status === "generating" ? (
                        <Loader2 className="w-6 h-6 animate-spin text-[#C9A84C]" />
                      ) : (
                        <span className="text-xs text-red-300/80">{a.error || t("preProductionSection.errFailed")}</span>
                      )}
                      <span className="text-[10px] text-white/50 line-clamp-2">{a.prompt}</span>
                      {a.status === "error" && (
                        <button onClick={() => removeAsset(a.id)} className="text-[10px] text-white/50 hover:text-white/70 underline">
                          {t("preProductionSection.dismiss")}
                        </button>
                      )}
                    </div>
                  )}
                  <div className="px-2 py-1.5 flex items-center justify-between">
                    <span className="text-[9px] font-black uppercase tracking-widest text-[#C9A84C]">{t(ASSET_CATEGORY_KEYS[a.category])}</span>
                    {a.imageUrl && (
                      <button onClick={() => removeAsset(a.id)} className="text-white/50 hover:text-red-300" aria-label={t("preProductionSection.remove")}>
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
