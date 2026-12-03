import { apiErrorMessage } from "../../../lib/api-error";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Palette, Upload, Loader2, CheckCircle2, XCircle, Trash2, Play,
  Share2, Copy, Scissors, Film, Download, Sparkles,
} from "lucide-react";
import type { SceneData } from "@/lib/scene-parser";
import { EditorCard } from "@/components/editor/controls";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";
import { getCreditCost } from "@/lib/credit-costs";

/* ─── LUT Import (.cube / .3dl) — CapCut color parity ─────────────────────
   Docks inside the Video Editor Color panel (rendered from EffectsSection).
   House presets (teal-orange, moody, vibrant, noir) work with zero upload;
   users can upload .cube/.3dl files, save them to "My LUTs", preview free,
   and burn the LUT into a scene clip for 150 Visual Bucs via /api/apply-lut. */

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const APPLY_COST = getCreditCost("/api/apply-lut")?.cost ?? 150;

interface HousePreset {
  id: string;
  name: string;
  description: string;
  file: string;
  swatches: string[];
}

interface SavedLut {
  id: string;
  name: string;
  format: string;
  size: number | null;
  url: string | null;
  createdAt: string;
}

type LutSource =
  | { kind: "preset"; preset: HousePreset }
  | { kind: "mylut"; lut: SavedLut }
  | { kind: "upload"; file: File; validated: { title: string; size: number; format: string } };

interface ApplyResult {
  url: string;
  storageRef: string;
  lut: string;
  creditsRemaining: number;
}

export function LutImportSection({
  scenes,
  onReplaceClipVideo,
  onGoToCaptions,
  onGoToExport,
}: {
  scenes: SceneData[];
  /** Replaces a scene's clip URL with the LUT-graded render. */
  onReplaceClipVideo?: (sceneId: string, url: string) => void;
  /** Handoff: jump to the Captions tab. */
  onGoToCaptions?: () => void;
  /** Handoff: jump to the Export tab with the graded clip queued for multi-ratio export. */
  onGoToExport?: (videoUrl?: string) => void;
}) {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [presets, setPresets] = useState<HousePreset[]>([]);
  const [myLuts, setMyLuts] = useState<SavedLut[]>([]);
  const [source, setSource] = useState<LutSource | null>(null);
  const [sceneId, setSceneId] = useState<string>("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [using, setUsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const clips = scenes.filter((s) => !!s.demoClipUrl);
  const activeScene = clips.find((s) => s.id === sceneId) ?? clips[0] ?? null;

  useEffect(() => {
    if (!sceneId && clips[0]) setSceneId(clips[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips.length]);

  /* ── Load presets + saved LUTs (free) ── */
  const loadAll = useCallback(async () => {
    let failed = false;
    try {
      const pr = await confirmedFetch("/api/lut/presets", { skipConfirm: true });
      if (pr?.ok) {
        const data = (await pr.json()) as { presets: HousePreset[] };
        setPresets(data.presets ?? []);
      } else failed = true;
    } catch { failed = true; }
    try {
      const mr = await confirmedFetch("/api/lut/my", { skipConfirm: true });
      if (mr?.ok) {
        const data = (await mr.json()) as { luts: SavedLut[] };
        setMyLuts(data.luts ?? []);
      } else failed = true;
    } catch { failed = true; }
    /* A failed load is NOT an empty library — the failure line below
       renders with a Retry instead of the sections silently standing
       empty (house presets gone, saved LUTs reading as none). */
    setLoadFailed(failed);
  }, [confirmedFetch]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  /* ── Upload + validate a LUT file (free) ── */
  async function handleFilePicked(file: File | undefined) {
    if (!file) return;
    setError(null);
    setResult(null);
    setValidating(true);
    try {
      const form = new FormData();
      form.append("lut", file);
      const res = await confirmedFetch("/api/lut/validate", {
        method: "POST",
        body: form,
        skipConfirm: true,
      });
      const data = (await res!.json()) as { valid: boolean; error?: string; title?: string; size?: number; format?: string };
      if (!res!.ok || !data.valid) {
        setError(apiErrorMessage(data, t("lutImportSection.errReadLut")));
        return;
      }
      setSource({ kind: "upload", file, validated: { title: data.title ?? file.name, size: data.size ?? 0, format: data.format ?? "cube" } });
      setPreviewUrl(null);
      toast({ title: t("lutImportSection.toastValidTitle"), description: t("lutImportSection.toastValidDesc", { title: data.title, size: data.size }) });
    } catch {
      setError(t("lutImportSection.errValidate"));
    } finally {
      setValidating(false);
    }
  }

  /* ── Save an uploaded LUT to "My LUTs" (free) ── */
  async function handleSaveUpload() {
    if (source?.kind !== "upload") return;
    setSaving(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("lut", source.file);
      const res = await confirmedFetch("/api/lut/upload", { method: "POST", body: form, skipConfirm: true });
      const data = (await res!.json()) as { id?: string; name?: string; error?: string };
      if (!res!.ok) {
        setError(apiErrorMessage(data, t("lutImportSection.errSaveLut")));
        return;
      }
      toast({ title: t("lutImportSection.toastSavedTitle"), description: t("lutImportSection.toastSavedDesc", { name: data.name }) });
      await loadAll();
      /* Best-effort: re-select the saved LUT. A failed refresh here must
         NOT misreport the save that already landed — the catch below
         belongs to the save, not to this read. */
      try {
        const savedRes = await confirmedFetch("/api/lut/my", { skipConfirm: true });
        if (savedRes?.ok) {
          const saved = (await savedRes.json()) as { luts: SavedLut[] };
          const row = saved.luts.find((l) => l.id === data.id);
          if (row) setSource({ kind: "mylut", lut: row });
        }
      } catch { /* the save stands; the list above already refreshed */ }
    } catch {
      setError(t("lutImportSection.errSaveLut"));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteSaved(id: string) {
    try {
      const res = await confirmedFetch(`/api/lut/my/${id}`, { method: "DELETE", skipConfirm: true });
      if (res?.ok) {
        setMyLuts((prev) => prev.filter((l) => l.id !== id));
        if (source?.kind === "mylut" && source.lut.id === id) setSource(null);
        toast({ title: t("lutImportSection.toastDeletedTitle") });
      } else {
        toast({ title: t("lutImportSection.toastDeleteFailed"), variant: "destructive" });
      }
    } catch {
      toast({ title: t("lutImportSection.toastDeleteFailed"), variant: "destructive" });
    }
  }

  /* ── Build the multipart payload for preview/apply ── */
  function buildForm(): FormData | null {
    if (!source || !activeScene?.demoClipUrl) return null;
    const form = new FormData();
    form.append("videoUrl", activeScene.demoClipUrl);
    if (source.kind === "preset") form.append("presetId", source.preset.id);
    else if (source.kind === "mylut") form.append("lutId", source.lut.id);
    else form.append("lut", source.file);
    return form;
  }

  /* ── Free thumbnail preview ── */
  async function handlePreview() {
    const form = buildForm();
    if (!form) return;
    setPreviewing(true);
    setError(null);
    try {
      const res = await confirmedFetch("/api/lut/preview", { method: "POST", body: form, skipConfirm: true });
      if (!res!.ok) {
        const data = (await res!.json().catch(() => ({}))) as { error?: string };
        setError(apiErrorMessage(data, t("lutImportSection.errPreview")));
        return;
      }
      const blob = await res!.blob();
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
    } catch {
      setError(t("lutImportSection.errPreviewRetry"));
    } finally {
      setPreviewing(false);
    }
  }

  /* ── Paid apply (150 Visual Bucs) ── */
  async function handleApply() {
    const form = buildForm();
    if (!form) return;
    setApplying(true);
    setError(null);
    try {
      const res = await confirmedFetch("/api/apply-lut", {
        method: "POST",
        body: form,
        overrideCost: APPLY_COST,
        overrideFeature: t("lutImportSection.applyFeature"),
      });
      if (res === null) return; // user cancelled the credit confirm
      const data = (await res.json().catch(() => ({}))) as Partial<ApplyResult> & { error?: string; message?: string };
      if (!res.ok || !data.url) {
        setError(apiErrorMessage(data, t("lutImportSection.errApply")));
        return;
      }
      setResult({ url: data.url!, storageRef: data.storageRef ?? "", lut: data.lut ?? "LUT", creditsRemaining: data.creditsRemaining ?? 0 });
      toast({ title: t("lutImportSection.toastAppliedTitle"), description: t("lutImportSection.toastAppliedDesc", { lut: data.lut, cost: APPLY_COST }) });
    } catch {
      setError(t("lutImportSection.errApply"));
    } finally {
      setApplying(false);
    }
  }

  /* ── Handoff: use the graded clip in the editor ── */
  function handleUseInEditor() {
    if (!result || !activeScene || !onReplaceClipVideo) return;
    setUsing(true);
    try {
      onReplaceClipVideo(activeScene.id, result.url);
      toast({ title: t("lutImportSection.toastInTimelineTitle"), description: t("lutImportSection.toastInTimelineDesc", { n: activeScene.sceneNumber, lut: result.lut }) });
    } finally {
      setUsing(false);
    }
  }

  /* ── Virality: one-click share of the graded output ── */
  async function handleNativeShare() {
    if (!result) return;
    try {
      if (navigator.share) {
        await navigator.share({
          title: t("lutImportSection.shareTitle"),
          text: t("lutImportSection.shareText", { lut: result.lut }),
          url: result.url,
        });
      } else {
        await navigator.clipboard.writeText(result.url);
        setShared(true);
        setTimeout(() => setShared(false), 2000);
      }
    } catch { /* user cancelled */ }
  }

  function socialShareHref(network: "x" | "facebook" | "whatsapp" | "telegram") {
    if (!result) return "#";
    const url = encodeURIComponent(result.url);
    const text = encodeURIComponent(t("lutImportSection.shareText", { lut: result.lut }));
    switch (network) {
      case "x": return `https://twitter.com/intent/tweet?text=${text}&url=${url}`;
      case "facebook": return `https://www.facebook.com/sharer/sharer.php?u=${url}`;
      case "whatsapp": return `https://wa.me/?text=${text}%20${url}`;
      case "telegram": return `https://t.me/share/url?url=${url}&text=${text}`;
    }
  }

  const sourceLabel =
    source?.kind === "preset" ? source.preset.name
    : source?.kind === "mylut" ? source.lut.name
    : source?.kind === "upload" ? source.validated.title
    : null;

  if (clips.length === 0) {
    return (
      <EditorCard title={t("lutImportSection.cardTitle")} subtitle={t("lutImportSection.cardSubtitle")} icon={<Palette className="h-4 w-4" />}>
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5 text-center">
          <Film className="h-6 w-6 mx-auto text-white/50 mb-2" />
          <p className="text-sm font-semibold text-white/80">{t("lutImportSection.emptyTitle")}</p>
          <p className="text-xs text-white/50 mt-1">{t("lutImportSection.emptyText")}</p>
        </div>
      </EditorCard>
    );
  }

  return (
    <EditorCard
      title={t("lutImportSection.cardTitle")}
      subtitle={t("lutImportSection.cardSubtitle")}
      icon={<Palette className="h-4 w-4" />}
      right={
        <span className="text-[10px] font-black uppercase tracking-wider text-[#C9A84C] border border-[#C9A84C]/40 bg-[#C9A84C]/10 rounded-full px-2 py-0.5">
          {t("lutImportSection.costBadge", { cost: APPLY_COST })}
        </span>
      }
    >
      <div className="space-y-4">
        {/* ── Scene picker ── */}
        <div>
          <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider mb-2">{t("lutImportSection.clipToGrade")}</p>
          <div className="flex flex-wrap gap-2">
            {clips.map((s) => (
              <button aria-pressed={s.id === activeScene?.id}
                key={s.id}
                onClick={() => { setSceneId(s.id); setPreviewUrl(null); setResult(null); }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                  s.id === activeScene?.id
                    ? "bg-[#C9A84C] text-black border-[#C9A84C]"
                    : "border-white/10 bg-white/5 text-white/70 hover:bg-white/10"
                }`}
              >
                {t("lutImportSection.sceneChip", { n: s.sceneNumber })}
              </button>
            ))}
          </div>
        </div>

        {loadFailed && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5">
            <p className="text-xs text-red-200">{t("lutImportSection.loadFailedText")}</p>
            <button
              onClick={() => void loadAll()}
              className="shrink-0 text-xs font-bold text-red-200 underline underline-offset-2 hover:text-white"
              data-testid="btn-retry-luts"
            >
              {t("lutImportSection.tryAgainBtn")}
            </button>
          </div>
        )}

        {/* ── House presets ── */}
        <div>
          <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider mb-2">{t("lutImportSection.houseLutsLabel")}</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {presets.map((p) => {
              const active = source?.kind === "preset" && source.preset.id === p.id;
              return (
                <button aria-pressed={active}
                  key={p.id}
                  onClick={() => { setSource({ kind: "preset", preset: p }); setPreviewUrl(null); setResult(null); setError(null); }}
                  className={`rounded-xl border p-2.5 text-left transition-all ${
                    active ? "border-[#C9A84C] bg-[#C9A84C]/10" : "border-white/10 bg-white/[0.02] hover:border-white/25"
                  }`}
                  title={p.description}
                >
                  <div className="flex h-6 rounded-md overflow-hidden mb-1.5 border border-black/40">
                    {p.swatches.map((c) => (
                      <span key={c} className="flex-1" style={{ backgroundColor: c }} />
                    ))}
                  </div>
                  <p className="text-xs font-black text-white">{p.name}</p>
                  <p className="text-[10px] text-white/50 leading-tight mt-0.5 line-clamp-2">{p.description}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* ── Upload your own ── */}
        <div>
          <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider mb-2">{t("lutImportSection.importOwnLabel")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label={t("lutImportSection.importAria")}
              ref={fileInputRef}
              type="file"
              accept=".cube,.3dl"
              className="hidden"
              onChange={(e) => { void handleFilePicked(e.target.files?.[0]); e.target.value = ""; }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={validating}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black text-black bg-[#C9A84C] hover:bg-[#d9b95c] disabled:opacity-50 transition-colors"
            >
              {validating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {validating ? t("lutImportSection.validating") : t("lutImportSection.uploadBtn")}
            </button>
            {source?.kind === "upload" && (
              <button
                onClick={() => void handleSaveUpload()}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-[#C9A84C]/40 text-[#C9A84C] hover:bg-[#C9A84C]/10 disabled:opacity-50 transition-colors"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {saving ? t("lutImportSection.saving") : t("lutImportSection.saveToMyLuts")}
              </button>
            )}
            {source?.kind === "upload" && (
              <span className="text-[11px] text-white/50">
                {t("lutImportSection.uploadedChip", { title: source.validated.title, format: source.validated.format.toUpperCase(), size: source.validated.size })}
              </span>
            )}
          </div>
        </div>

        {/* ── My LUTs ── */}
        {myLuts.length > 0 && (
          <div>
            <p className="text-[11px] font-bold text-white/50 uppercase tracking-wider mb-2">{t("lutImportSection.myLutsLabel")}</p>
            <div className="flex flex-wrap gap-2">
              {myLuts.map((l) => {
                const active = source?.kind === "mylut" && source.lut.id === l.id;
                return (
                  <div
                    key={l.id}
                    className={`group flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                      active ? "border-[#C9A84C] bg-[#C9A84C]/10 text-white" : "border-white/10 bg-white/5 text-white/70 hover:bg-white/10"
                    }`}
                  >
                    <button
                      onClick={() => { setSource({ kind: "mylut", lut: l }); setPreviewUrl(null); setResult(null); setError(null); }}
                      className="flex items-center gap-1.5"
                      title={t("lutImportSection.savedLutTitle", { format: l.format.toUpperCase(), size: l.size })}
                    >
                      <Sparkles className="h-3 w-3 text-[#C9A84C]" />
                      {l.name}
                    </button>
                    <button
                      onClick={() => void handleDeleteSaved(l.id)}
                      className="p-1 rounded text-white/50 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-all"
                      aria-label={t("lutImportSection.deleteLut")}
                      title={t("lutImportSection.deleteLut")}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5">
            <XCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-xs text-red-200">{error}</p>
          </div>
        )}

        {/* ── Preview + Apply ── */}
        {source && (
          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <button
                onClick={() => void handlePreview()}
                disabled={previewing}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black border border-white/15 text-white hover:bg-white/10 disabled:opacity-50 transition-colors"
              >
                {previewing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                {previewing ? t("lutImportSection.rendering") : t("lutImportSection.previewFree")}
              </button>
              <button
                onClick={() => void handleApply()}
                disabled={applying}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black text-black bg-[#C9A84C] hover:bg-[#d9b95c] disabled:opacity-50 transition-colors"
              >
                {applying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Palette className="h-3.5 w-3.5" />}
                {applying ? t("lutImportSection.burningLut") : t("lutImportSection.applyBtn", { label: sourceLabel, cost: APPLY_COST })}
              </button>
            </div>
            {previewUrl && (
              <div className="rounded-lg overflow-hidden border border-white/10">
                <img src={previewUrl} alt={t("lutImportSection.previewAlt", { label: sourceLabel })} className="w-full max-h-56 object-contain bg-black" />
                <p className="text-[10px] text-white/50 px-2 py-1.5 bg-black/60">{t("lutImportSection.previewCaption", { label: sourceLabel })}</p>
              </div>
            )}
          </div>
        )}

        {/* ── Graded result + handoffs ── */}
        {result && (
          <div className="rounded-xl border border-[#C9A84C]/40 bg-[#C9A84C]/[0.05] p-3 space-y-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-[#C9A84C]" />
              <p className="text-sm font-black text-white">{t("lutImportSection.gradedWith", { lut: result.lut })}</p>
            </div>
            <video src={result.url} controls playsInline className="w-full rounded-lg border border-white/10 max-h-64 bg-black" />
            <div className="flex flex-wrap gap-2">
              {onReplaceClipVideo && activeScene && (
              <button
                onClick={handleUseInEditor}
                disabled={using}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black text-black bg-[#C9A84C] hover:bg-[#d9b95c] disabled:opacity-50 transition-colors"
              >
                {using ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Scissors className="h-3.5 w-3.5" />}
                {using ? t("lutImportSection.attaching") : t("lutImportSection.useInEditor")}
              </button>
              )}
              {onGoToCaptions && (
                <button
                  onClick={onGoToCaptions}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-white/15 text-white hover:bg-white/10 transition-colors"
                >
                  {t("lutImportSection.addCaptions")}
                </button>
              )}
              {onGoToExport && (
                <button
                  onClick={() => onGoToExport(result.url)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-white/15 text-white hover:bg-white/10 transition-colors"
                >
                  {t("lutImportSection.multiRatioExport")}
                </button>
              )}
              <a
                href={result.url}
                download={`lut-graded-${result.lut.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.mp4`}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-white/15 text-white hover:bg-white/10 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                {t("common.download")}
              </a>
            </div>
            {/* Virality: one-click share */}
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/[0.06]">
              <span className="text-[11px] font-bold text-white/50 uppercase tracking-wider flex items-center gap-1">
                <Share2 className="h-3 w-3" /> {t("common.share")}
              </span>
              <button
                onClick={() => void handleNativeShare()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white/10 text-white hover:bg-white/10 transition-colors"
              >
                {shared ? <CheckCircle2 className="h-3.5 w-3.5 text-green-400" /> : <Share2 className="h-3.5 w-3.5" />}
                {shared ? t("lutImportSection.linkCopied") : t("common.share")}
              </button>
              <button
                onClick={async () => { await navigator.clipboard.writeText(result.url); setShared(true); setTimeout(() => setShared(false), 2000); }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white/10 text-white hover:bg-white/10 transition-colors"
              >
                <Copy className="h-3.5 w-3.5" /> {t("lutImportSection.copyLink")}
              </button>
              {(["x", "facebook", "whatsapp", "telegram"] as const).map((n) => (
                <a
                  key={n}
                  href={socialShareHref(n)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white/10 text-white hover:bg-white/10 transition-colors capitalize"
                >
                  {n === "x" ? "X" : n}
                </a>
              ))}
            </div>
          </div>
        )}
      </div>
    </EditorCard>
  );
}
