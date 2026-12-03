import { plainErrorText } from "../../lib/api-error";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";
import {
  Plus, Trash2, Copy, ArrowUp, ArrowDown, Eye, EyeOff, Download, Loader2,
  Type, Square, Image as ImageIcon, Save, FolderOpen, Share2, Eraser,
} from "lucide-react";
import {
  createStillMattingEngine, cutoutDataUrl, type StillMattingEngine,
} from "@/lib/photo-matting";
import {
  createPhotoCanvasDoc, makeImageLayer, makeTextLayer, makeShapeLayer,
  addLayer, removeLayer, duplicateLayer, reorderLayer, updateLayer, layerAtPoint,
  drawFlattenPlan, clampDevelop, recipeFromDevelop, parseDoc, serializeDoc,
  SAFE_FONTS, DEFAULT_DEVELOP,
  type PhotoCanvasDoc, type PhotoLayer, type ImageLayer, type TextLayer, type DevelopSettings,
} from "@/lib/photo-canvas";
import { ClipContextMenu } from "@/components/editor/ClipContextMenu";
import { buildPhotoLayerContextItems } from "@/lib/photo-context-menu";
import {
  buildSvgExport, buildLayerSetManifest, layerFileName, summarizeDesignExport,
} from "@/lib/photo-design-export";
import {
  PHOTO_DEVELOP_PRESETS, developMatchesPreset, type PhotoDevelopPreset,
} from "@/lib/photo-develop-presets";
import { createZip, type ZipEntry } from "@/lib/sfx";
import i18n from "@/lib/i18n";

/**
 * PhotoCanvasEditor — the Photo desk as a real editor (Stack 7):
 * layered canvas (image/text/shape), editable text layers, develop
 * sliders, server multi-recipe export, batch look-sync and preset
 * packs. Editing is free; the canvas preview and the export share the
 * same layer model/flatten plan (geometry, order, text identical;
 * color develop is applied server-side at export).
 *
 * Editor Pass Job 1 dock: Pro matting (Stack 7's still engine, the
 * stream desk's matting run one frame at a time) also lives HERE, on
 * the selected image layer — before this pass it could only be reached
 * by leaving the editor for the separate Background tab, so a creator
 * compositing layers had no way to cut out the photo they were working
 * on. Same engine, same words as the Background tab; nothing forked.
 */

const LS_KEY = "bdv-photo-canvas-doc-v1";

const DEVELOP_SLIDER_LABEL_KEYS: Record<string, string> = {
  exposure: "photoCanvasEditor.slider_exposure", brightness: "photoCanvasEditor.slider_brightness", contrast: "photoCanvasEditor.slider_contrast", temperature: "photoCanvasEditor.slider_temperature", hue: "photoCanvasEditor.slider_hue", saturation: "photoCanvasEditor.slider_saturation", lightness: "photoCanvasEditor.slider_lightness", rotateDeg: "photoCanvasEditor.slider_rotate",
};

const DEVELOP_SLIDERS: { key: keyof Omit<DevelopSettings, "crop">; min: number; max: number; step: number }[] = [
  { key: "exposure", min: -2, max: 2, step: 0.05 },
  { key: "brightness", min: -100, max: 100, step: 1 },
  { key: "contrast", min: -100, max: 100, step: 1 },
  { key: "temperature", min: -100, max: 100, step: 1 },
  { key: "hue", min: -180, max: 180, step: 1 },
  { key: "saturation", min: -100, max: 100, step: 1 },
  { key: "lightness", min: -100, max: 100, step: 1 },
  { key: "rotateDeg", min: -45, max: 45, step: 0.5 },
];

interface ExportOutput { specId: string; ok: boolean; url: string | null; error: string | null; watermark: boolean }
interface BatchRow { imageUrl: string; ok: boolean; url: string | null; error: string | null }
interface PresetDto { id: string; name: string; recipe: { develop: DevelopSettings }; isPublic: boolean; shareSlug: string | null; storeProductId: string | null }

export function PhotoCanvasEditor() {
  const { t } = useTranslation();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imagesRef = useRef(new Map<string, HTMLImageElement>());
  const [, setImgTick] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  const [doc, setDoc] = useState<PhotoCanvasDoc>(() => {
    try {
      const saved = localStorage.getItem(LS_KEY);
      const parsed = saved ? parseDoc(saved) : null;
      if (parsed) return parsed;
    } catch { /* fresh doc */ }
    return createPhotoCanvasDoc(1280, 720);
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; layerId: string } | null>(null);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [exportOutputs, setExportOutputs] = useState<ExportOutput[] | null>(null);
  const [batchInput, setBatchInput] = useState("");
  const [batchRows, setBatchRows] = useState<BatchRow[] | null>(null);
  const [presetName, setPresetName] = useState("");
  const [presetPublic, setPresetPublic] = useState(false);
  const [presets, setPresets] = useState<PresetDto[]>([]);
  const [presetsFailed, setPresetsFailed] = useState(false);

  const selected = doc.layers.find((l) => l.id === selectedId) ?? null;
  const selectedImage: ImageLayer | null = selected?.kind === "image" ? selected : null;
  const firstImage = doc.layers.find((l): l is ImageLayer => l.kind === "image") ?? null;
  const activeImage: ImageLayer | null = selected?.kind === "image" ? selected : firstImage;
  const recipe = useMemo(() => recipeFromDevelop(activeImage?.develop), [activeImage]);
  const designSummary = summarizeDesignExport(doc);

  /* persist locally (house draft pattern: local mirror + server draft) */
  useEffect(() => {
    try { localStorage.setItem(LS_KEY, serializeDoc(doc)); } catch { /* quota — server draft still works */ }
  }, [doc]);

  /* ── canvas render: load layer images, then draw the flatten plan ── */
  const ensureImage = useCallback((layer: ImageLayer) => {
    if (imagesRef.current.has(layer.id)) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => { imagesRef.current.set(layer.id, img); setImgTick((n) => n + 1); };
    img.onerror = () => {
      const plain = new Image();
      plain.onload = () => { imagesRef.current.set(layer.id, plain); setImgTick((n) => n + 1); };
      plain.src = layer.src;
    };
    img.src = layer.src;
  }, []);

  useEffect(() => {
    for (const l of doc.layers) if (l.kind === "image") ensureImage(l);
  }, [doc, ensureImage]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    drawFlattenPlan(ctx as never, doc, imagesRef.current);
  }, [doc]);

  /* ── right-click menus: layer rows and the canvas itself share one
        menu (the model's own stack operations via the builder). */
  const openLayerMenu = (e: React.MouseEvent, layer: PhotoLayer) => {
    e.preventDefault();
    setSelectedId(layer.id);
    setMenu({ x: e.clientX, y: e.clientY, layerId: layer.id });
  };

  const onCanvasContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((e.clientX - rect.left) / rect.width) * doc.width;
    const y = ((e.clientY - rect.top) / rect.height) * doc.height;
    const layer = layerAtPoint(doc, x, y);
    if (!layer) return; // empty canvas: leave the browser menu alone
    openLayerMenu(e, layer);
  };

  const commitLayerDoc = (layerId: string) => (next: PhotoCanvasDoc) => {
    setDoc(next);
    if (!next.layers.some((l) => l.id === layerId)) {
      setSelectedId((cur) => (cur === layerId ? null : cur));
    }
  };

  const renderLayerMenu = () => {
    if (!menu) return null;
    const layer = doc.layers.find((l) => l.id === menu.layerId);
    if (!layer) return null;
    return (
      <ClipContextMenu
        x={menu.x}
        y={menu.y}
        onClose={() => setMenu(null)}
        testId="photo-layer-context-menu"
        items={buildPhotoLayerContextItems(doc, layer, commitLayerDoc(layer.id))}
      />
    );
  };

  const patch = (layer: PhotoLayer, p: Partial<PhotoLayer>) => setDoc((d) => updateLayer(d, layer.id, p));
  const patchTransform = (layer: PhotoLayer, p: Partial<PhotoLayer["transform"]>) =>
    patch(layer, { transform: { ...layer.transform, ...p } } as Partial<PhotoLayer>);

  function addPhotoFromFile(f: File | undefined) {
    if (!f) return;
    const url = URL.createObjectURL(f);
    setDoc((d) => addLayer(d, makeImageLayer(url, d, f.name || "Photo")));
  }
  function addPhotoFromUrl() {
    const url = imageUrlInput.trim();
    if (!url) return;
    setDoc((d) => addLayer(d, makeImageLayer(url, d, "Photo")));
    setImageUrlInput("");
  }

  /* ── Pro matting, docked on the layer (Editor Pass Job 1) ──
     The Background tab's engine (lib/photo-matting), run on the
     selected image layer without leaving the editor. The layer's src
     becomes the cut-out; the original photo file is never touched. */
  const [matting, setMatting] = useState(false);
  const matteEngineRef = useRef<StillMattingEngine | null>(null);
  useEffect(() => () => { void matteEngineRef.current?.dispose().catch(() => undefined); }, []);

  async function removeLayerBackground(layer: ImageLayer) {
    if (matting) return;
    setMatting(true);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = "anonymous";
        el.onload = () => resolve(el);
        el.onerror = () => {
          /* Same CORS fallback as ensureImage: retry without the flag. */
          const plain = new Image();
          plain.onload = () => resolve(plain);
          plain.onerror = () => reject(new Error(t("photoCanvasEditor.photoUnreadable")));
          plain.src = layer.src;
        };
        el.src = layer.src;
      });
      if (!matteEngineRef.current) matteEngineRef.current = createStillMattingEngine();
      const matte = await matteEngineRef.current.processStill(img);
      const cutout = cutoutDataUrl(img, matte);
      imagesRef.current.delete(layer.id); // drop the pre-cutout bitmap so the layer reloads
      patch(layer, { src: cutout } as Partial<PhotoLayer>);
      toast({
        title: t("photoCanvasEditor.bgRemovedTitle"),
        description: t("photoCanvasEditor.bgRemovedDesc"),
      });
    } catch (e) {
      toast({
        title: t("photoCanvasEditor.bgRemoveFailedTitle"),
        description: plainErrorText(e, t("photoCanvasEditor.bgRemoveFailedFallback")),
        variant: "destructive",
      });
    } finally {
      setMatting(false);
    }
  }

  /* ── export: PNG from the same canvas (client flatten) ── */
  function downloadPng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = "photo-canvas.png";
    a.click();
  }

  /* ── design files: true-vector SVG + layered PNG set ──────────────
     Free, like all editing/exports on this desk (editor-free law).
     The SVG is generated from the flatten plan's text/shape ops only —
     photo layers are excluded and named, never embedded. The layer
     set renders each layer alone on a transparent full canvas through
     the same drawFlattenPlan, so a layer file can never drift from
     what the flatten shows. */
  function downloadBlobFile(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function downloadSvg() {
    const result = buildSvgExport(doc);
    if (!result.svg) {
      toast({ title: t("photoCanvasEditor.noSvgTitle"), description: result.reason ?? undefined, variant: "destructive" });
      return;
    }
    downloadBlobFile(new Blob([result.svg], { type: "image/svg+xml" }), "design.svg");
    if (result.excludedRaster.length) {
      toast({
        title: t("photoCanvasEditor.svgExcludedTitle"),
        description: t("photoCanvasEditor.svgExcludedDesc", { names: result.excludedRaster.map((e) => e.name).join(", ") }),
      });
    } else {
      toast({ title: t("photoCanvasEditor.svgDownloadedTitle"), description: t("photoCanvasEditor.svgDownloadedDesc") });
    }
  }

  function renderLayerPngBlob(layer: PhotoLayer): Promise<Blob | null> {
    try {
      const c = document.createElement("canvas");
      c.width = doc.width; c.height = doc.height;
      const ctx = c.getContext("2d");
      if (!ctx) return Promise.resolve(null);
      const single: PhotoCanvasDoc = { ...doc, background: "rgba(0,0,0,0)", layers: [layer] };
      const { drawn } = drawFlattenPlan(ctx as never, single, imagesRef.current);
      if (!drawn.includes(layer.id)) return Promise.resolve(null); // photo not loaded — never ship a blank layer file
      return new Promise((resolve) => {
        try { c.toBlob((b) => resolve(b), "image/png"); } catch { resolve(null); }
      });
    } catch { return Promise.resolve(null); }
  }

  async function downloadLayerSet() {
    if (doc.layers.length === 0) return;
    setBusy("layers");
    try {
      const files = new Map<string, string | null>();
      const pngEntries: ZipEntry[] = [];
      for (let i = 0; i < doc.layers.length; i++) {
        const layer = doc.layers[i]!;
        const blob = await renderLayerPngBlob(layer);
        if (!blob) { files.set(layer.id, null); continue; }
        const name = layerFileName(i, layer);
        files.set(layer.id, name);
        pngEntries.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
      }
      const manifest = buildLayerSetManifest(doc, files);
      const manifestEntry: ZipEntry = {
        name: "manifest.json",
        data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
      };
      const zip = createZip([manifestEntry, ...pngEntries]);
      downloadBlobFile(new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" }), "design-layers.zip");
      const failed = manifest.layers.filter((l) => !l.rendered);
      if (failed.length) {
        toast({
          title: t("photoCanvasEditor.layerSetMissingTitle"),
          description: t("photoCanvasEditor.layerSetMissingDesc", { names: failed.map((f) => f.name).join(", ") }),
          variant: "destructive",
        });
      } else {
        toast({ title: t("photoCanvasEditor.layerSetDownloadedTitle"), description: t("photoCanvasEditor.layerSetDownloadedDesc") });
      }
    } catch (e) {
      toast({ title: t("photoCanvasEditor.layerSetFailedTitle"), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    } finally { setBusy(null); }
  }

  /* ── export: server multi-recipe (develop applied per output) ── */
  async function serverMultiExport() {
    if (!firstImage || !/^https?:\/\//i.test(firstImage.src)) {
      toast({ title: t("photoCanvasEditor.serverExportNeedsHostedTitle"), description: t("photoCanvasEditor.serverExportNeedsHostedDesc") });
      return;
    }
    setBusy("export"); setExportOutputs(null);
    try {
      const res = await confirmedFetch("/api/photo-editor/render-multi", {
        method: "POST", headers: { "Content-Type": "application/json" }, skipConfirm: true,
        body: JSON.stringify({
          imageUrl: firstImage.src, recipe,
          outputs: [
            { id: "wide-png", format: "png", width: 1920, height: 1080, watermark: false },
            { id: "vertical-png", format: "png", width: 1080, height: 1920, watermark: false },
            { id: "square-jpg-stamped", format: "jpg", width: 1080, height: 1080, watermark: true },
          ],
        }),
      });
      if (!res?.ok) throw new Error(t("photoCanvasEditor.serverExportFailedError"));
      const data = (await res.json()) as { outputs: ExportOutput[] };
      setExportOutputs(data.outputs);
    } catch (e) {
      toast({ title: t("photoCanvasEditor.serverExportFailedTitle"), description: e instanceof Error ? e.message : undefined });
    } finally { setBusy(null); }
  }

  /* ── batch look-sync ── */
  async function runBatch() {
    const urls = batchInput.split("\n").map((s) => s.trim()).filter(Boolean);
    if (!urls.length) return;
    setBusy("batch"); setBatchRows(null);
    try {
      const res = await confirmedFetch("/api/photo-editor/batch-look-sync", {
        method: "POST", headers: { "Content-Type": "application/json" }, skipConfirm: true,
        body: JSON.stringify({ imageUrls: urls, recipe, format: "jpg" }),
      });
      if (!res?.ok) throw new Error(t("photoCanvasEditor.batchFailedError"));
      const data = (await res.json()) as { results: BatchRow[] };
      setBatchRows(data.results);
    } catch (e) {
      toast({ title: t("photoCanvasEditor.batchFailedTitle"), description: e instanceof Error ? e.message : undefined });
    } finally { setBusy(null); }
  }

  /* ── presets ── */
  const loadPresets = useCallback(async () => {
    try {
      const res = await confirmedFetch("/api/photo-presets", { skipConfirm: true });
      if (!res?.ok) throw new Error("presets load failed");
      setPresets(((await res.json()) as { presets: PresetDto[] }).presets);
      setPresetsFailed(false);
    } catch {
      /* A failed load is NOT "No presets saved yet" — the failure line
         below renders instead of the empty line. */
      setPresetsFailed(true);
    }
  }, [confirmedFetch]);
  useEffect(() => { void loadPresets(); }, [loadPresets]);

  async function savePreset() {
    if (!presetName.trim()) return;
    setBusy("preset");
    try {
      const res = await confirmedFetch("/api/photo-presets", {
        method: "POST", headers: { "Content-Type": "application/json" }, skipConfirm: true,
        body: JSON.stringify({ name: presetName.trim(), recipe, isPublic: presetPublic }),
      });
      if (!res?.ok) throw new Error(t("photoCanvasEditor.presetSaveError"));
      setPresetName("");
      await loadPresets();
      toast({ title: t("photoCanvasEditor.presetSavedTitle") });
    } catch (e) {
      toast({ title: t("photoCanvasEditor.presetNotSavedTitle"), description: e instanceof Error ? e.message : undefined });
    } finally { setBusy(null); }
  }

  function applyPreset(p: PresetDto) {
    if (!activeImage) { toast({ title: t("photoCanvasEditor.addPhotoFirstTitle"), description: t("photoCanvasEditor.addPhotoFirstDesc") }); return; }
    patch(activeImage, { develop: clampDevelop(p.recipe.develop) } as Partial<PhotoLayer>);
  }

  /* Built-in looks (lib/photo-develop-presets) apply through the exact
     same patch as a member's saved preset — one tap lands the whole
     develop set on the layer, free like all editing here. Once applied
     it IS the layer's develop state, so the sliders can tune it and the
     save form below can keep it as the member's own preset. */
  function applyBuiltinPreset(p: PhotoDevelopPreset) {
    if (!activeImage) { toast({ title: t("photoCanvasEditor.addPhotoFirstTitle"), description: t("photoCanvasEditor.addPhotoFirstDesc") }); return; }
    patch(activeImage, { develop: clampDevelop(p.develop) } as Partial<PhotoLayer>);
  }

  /* ── server draft (house /api/drafts slot) ── */
  async function saveDraft() {
    setBusy("draft");
    try {
      const res = await confirmedFetch("/api/drafts", {
        method: "POST", headers: { "Content-Type": "application/json" }, skipConfirm: true,
        body: JSON.stringify({ workflowType: "photo-canvas", title: "Photo canvas", draftData: { doc } }),
      });
      if (!res?.ok) throw new Error(t("photoCanvasEditor.draftSaveError"));
      toast({ title: t("photoCanvasEditor.draftSavedTitle") });
    } catch (e) {
      toast({ title: t("photoCanvasEditor.draftNotSavedTitle"), description: e instanceof Error ? e.message : undefined });
    } finally { setBusy(null); }
  }
  async function loadDraft() {
    setBusy("draft");
    try {
      const res = await confirmedFetch("/api/drafts?workflow=photo-canvas", { skipConfirm: true });
      if (!res?.ok) throw new Error(t("photoCanvasEditor.noDraftError"));
      const data = (await res.json()) as { drafts: { draft_data: { doc?: unknown } }[] };
      const loaded = data.drafts[0]?.draft_data?.doc ? parseDoc(data.drafts[0].draft_data.doc) : null;
      if (!loaded) throw new Error(t("photoCanvasEditor.noDraftSavedError"));
      setDoc(loaded);
    } catch (e) {
      toast({ title: t("photoCanvasEditor.loadDraftFailedTitle"), description: e instanceof Error ? e.message : undefined });
    } finally { setBusy(null); }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}><ImageIcon className="mr-1.5 h-4 w-4" />{t("photoCanvasEditor.addPhoto")}</Button>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { addPhotoFromFile(e.target.files?.[0]); e.target.value = ""; }} />
        <div className="flex gap-1">
          <Input aria-label={t("photoCanvasEditor.pasteUrlPlaceholder")} value={imageUrlInput} onChange={(e) => setImageUrlInput(e.target.value)} placeholder={t("photoCanvasEditor.pasteUrlPlaceholder")} className="h-9 w-56" />
          <Button size="sm" variant="outline" onClick={addPhotoFromUrl}><Plus className="h-4 w-4" /></Button>
        </div>
        <Button size="sm" variant="outline" onClick={() => setDoc((d) => addLayer(d, makeTextLayer("YOUR HEADLINE", d)))}><Type className="mr-1.5 h-4 w-4" />{t("photoCanvasEditor.addText")}</Button>
        <Button size="sm" variant="outline" onClick={() => setDoc((d) => addLayer(d, makeShapeLayer(d)))}><Square className="mr-1.5 h-4 w-4" />{t("photoCanvasEditor.addShape")}</Button>
        <span className="flex-1" />
        <Button size="sm" variant="outline" onClick={() => void saveDraft()} disabled={busy === "draft"}><Save className="mr-1.5 h-4 w-4" />{t("photoCanvasEditor.saveDraft")}</Button>
        <Button size="sm" variant="outline" onClick={() => void loadDraft()} disabled={busy === "draft"}><FolderOpen className="mr-1.5 h-4 w-4" />{t("photoCanvasEditor.loadDraft")}</Button>
        <Button size="sm" onClick={downloadPng} className="bg-gradient-to-r from-[#fbbf24] to-[#d4a017] text-black font-bold"><Download className="mr-1.5 h-4 w-4" />{t("photoCanvasEditor.downloadPng")}</Button>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-black/40">
          <canvas ref={canvasRef} width={doc.width} height={doc.height} className="h-auto w-full" onContextMenu={onCanvasContextMenu} />
          <p className="px-4 py-2 text-[11px] text-white/50">
            {t("photoCanvasEditor.previewNote")}
          </p>
        </div>

        {/* layer stack */}
        <div className="space-y-4">
          <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <h3 className="mb-3 text-sm font-bold text-white">{t("photoCanvasEditor.layersTitle")}</h3>
            {doc.layers.length === 0 && <p className="text-sm text-white/50">{t("photoCanvasEditor.layersEmpty")}</p>}
            <ul className="space-y-1.5">
              {[...doc.layers].reverse().map((layer) => (
                <li key={layer.id} onContextMenu={(e) => openLayerMenu(e, layer)} className={`flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm ${selectedId === layer.id ? "bg-amber-400/15 text-white" : "text-white/60"}`}>
                  <button type="button" className="flex-1 text-left" onClick={() => setSelectedId(layer.id)}>
                    {layer.kind === "text" ? t("photoCanvasEditor.t") : layer.kind === "shape" ? "▬" : "▣"} {layer.name}
                  </button>
                  <button type="button" aria-label={t("photoCanvasEditor.moveUp")} onClick={() => setDoc((d) => reorderLayer(d, layer.id, 1))}><ArrowUp className="h-3.5 w-3.5" /></button>
                  <button type="button" aria-label={t("photoCanvasEditor.moveDown")} onClick={() => setDoc((d) => reorderLayer(d, layer.id, -1))}><ArrowDown className="h-3.5 w-3.5" /></button>
                  <button type="button" aria-label={t("photoCanvasEditor.duplicate")} onClick={() => setDoc((d) => duplicateLayer(d, layer.id))}><Copy className="h-3.5 w-3.5" /></button>
                  <button type="button" aria-label={t("photoCanvasEditor.toggleVisible")} onClick={() => patch(layer, { visible: !layer.visible })}>{layer.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}</button>
                  <button type="button" aria-label={t("photoCanvasEditor.deleteLayer")} onClick={() => setDoc((d) => removeLayer(d, layer.id))}><Trash2 className="h-3.5 w-3.5" /></button>
                </li>
              ))}
            </ul>
          </section>

          {selected && (
            <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
              <h3 className="text-sm font-bold text-white">{t("photoCanvasEditor.placementTitle", { name: selected.name })}</h3>
              {(["x", "y", "width", "height"] as const).map((k) => (
                <div key={k} className="flex items-center gap-2">
                  <Label className="w-14 text-xs capitalize text-white/50">{k}</Label>
                  <Input aria-label={k} type="number" value={Math.round(selected.transform[k])} onChange={(e) => patchTransform(selected, { [k]: Number(e.target.value) })} className="h-8" />
                </div>
              ))}
              <div className="flex items-center gap-2">
                <Label className="w-14 text-xs text-white/50">{t("photoCanvasEditor.rotation")}</Label>
                <Input aria-label={t("photoCanvasEditor.rotation")} type="range" min={-180} max={180} step={1} value={selected.transform.rotationDeg} onChange={(e) => patchTransform(selected, { rotationDeg: Number(e.target.value) })} className="accent-amber-400" />
                <span className="text-xs text-white/50">{selected.transform.rotationDeg}°</span>
              </div>
              <div className="flex items-center gap-2">
                <Label className="w-14 text-xs text-white/50">{t("photoCanvasEditor.opacity")}</Label>
                <Input aria-label={t("photoCanvasEditor.opacity")} type="range" min={0} max={1} step={0.05} value={selected.transform.opacity} onChange={(e) => patchTransform(selected, { opacity: Number(e.target.value) })} className="accent-amber-400" />
              </div>

              {selectedImage && (
                <div className="space-y-2 border-t border-white/10 pt-3">
                  <Button size="sm" variant="outline" onClick={() => void removeLayerBackground(selectedImage)} disabled={matting} className="w-full">
                    {matting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Eraser className="mr-1.5 h-4 w-4" />}
                    {matting ? t("photoCanvasEditor.removingBg") : t("photoCanvasEditor.removeBg")}
                  </Button>
                  <p className="text-[11px] text-white/50">
                    {t("photoCanvasEditor.mattingNote")}
                  </p>
                </div>
              )}
              {selected.kind === "text" && (
                <TextControls layer={selected} onPatch={(p) => patch(selected, p as Partial<PhotoLayer>)} />
              )}
              {selected.kind === "shape" && (
                <div className="flex items-center gap-2">
                  <Label className="text-xs text-white/50">{t("photoCanvasEditor.fill")}</Label>
                  <Input aria-label={t("photoCanvasEditor.fill")} type="color" value={selected.fill} onChange={(e) => patch(selected, { fill: e.target.value } as Partial<PhotoLayer>)} className="h-8 w-16 p-0" />
                  <Button size="sm" variant="outline" onClick={() => patch(selected, { shape: selected.shape === "rect" ? "ellipse" : "rect" } as Partial<PhotoLayer>)}>{selected.shape === "rect" ? t("photoCanvasEditor.rectangle") : t("photoCanvasEditor.ellipse")}</Button>
                </div>
              )}
            </section>
          )}

          {activeImage && (
            <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">{t("photoCanvasEditor.developTitle", { name: activeImage.name })}</h3>
                <Button size="sm" variant="ghost" onClick={() => patch(activeImage, { develop: { ...DEFAULT_DEVELOP } } as Partial<PhotoLayer>)}>{t("photoCanvasEditor.reset")}</Button>
              </div>
              <p className="text-[11px] text-white/50">{t("photoCanvasEditor.developNote")}</p>
              {DEVELOP_SLIDERS.map((s) => (
                <div key={s.key} className="flex items-center gap-2">
                  <Label className="w-32 text-xs text-white/50">{t(DEVELOP_SLIDER_LABEL_KEYS[s.key]!)}</Label>
                  <Input aria-label={t(DEVELOP_SLIDER_LABEL_KEYS[s.key]!)} type="range" min={s.min} max={s.max} step={s.step}
                    value={activeImage.develop[s.key]}
                    onChange={(e) => patch(activeImage, { develop: clampDevelop({ ...activeImage.develop, [s.key]: Number(e.target.value) }) } as Partial<PhotoLayer>)}
                    className="accent-amber-400" />
                  <span className="w-10 text-right text-xs text-white/50">{activeImage.develop[s.key]}</span>
                </div>
              ))}
            </section>
          )}
        </div>
      </div>

      {/* export + batch + presets */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">{t("photoCanvasEditor.exportTitle")}</h3>
          <p className="text-xs text-white/50">{t("photoCanvasEditor.exportDesc")}</p>
          <Button size="sm" onClick={() => void serverMultiExport()} disabled={busy === "export"} className="bg-gradient-to-r from-[#fbbf24] to-[#d4a017] text-black font-bold">
            {busy === "export" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}{t("photoCanvasEditor.exportAll")}
          </Button>
          {exportOutputs && (
            <ul className="space-y-1 text-sm">
              {exportOutputs.map((o) => (
                <li key={o.specId} className={o.ok ? "text-emerald-300" : "text-red-300"}>
                  {o.ok ? <a className="underline" href={o.url!} target="_blank" rel="noreferrer">{o.specId}{o.watermark ? t("photoCanvasEditor.stampedSuffix") : ""}{t("photoCanvasEditor.downloadSuffix")}</a> : t("photoCanvasEditor.failedLine", { specId: o.specId, error: plainErrorText(o.error, t("photoCanvasEditor.renderFailedFallback")) })}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">{t("photoCanvasEditor.batchTitle")}</h3>
          <p className="text-xs text-white/50">{t("photoCanvasEditor.batchDesc")}</p>
          <textarea aria-label={t("photoCanvasEditor.batchPlaceholder")} value={batchInput} onChange={(e) => setBatchInput(e.target.value)} rows={4} className="w-full rounded-lg border border-white/10 bg-black/30 p-2 text-xs text-white" placeholder={t("photoCanvasEditor.batchPlaceholder")} />
          <Button size="sm" variant="outline" onClick={() => void runBatch()} disabled={busy === "batch"}>
            {busy === "batch" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}{t("photoCanvasEditor.syncAll")}
          </Button>
          {batchRows && (
            <ul className="space-y-1 text-xs">
              {batchRows.map((r, i) => (
                <li key={i} className={r.ok ? "text-emerald-300" : "text-red-300"}>
                  {r.ok ? <a className="underline" href={r.url!} target="_blank" rel="noreferrer">{r.imageUrl}{t("photoCanvasEditor.batchDoneSuffix")}</a> : t("photoCanvasEditor.batchFailedLine", { url: r.imageUrl, error: plainErrorText(r.error, t("photoCanvasEditor.renderFailedFallback")) })}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">{t("photoCanvasEditor.presetPacksTitle")}</h3>
          {/* Built-in starter shelf (Stack 100 A12): real looks on day
              one, before the member has saved anything of their own. */}
          <div className="space-y-2" data-testid="builtin-looks">
            <h4 className="text-xs font-bold uppercase tracking-wide text-white/60">{t("photoCanvasEditor.builtinLooksTitle")}</h4>
            <p className="text-xs text-white/50">{t("photoCanvasEditor.builtinLooksDesc")}</p>
            <div className="grid grid-cols-2 gap-2">
              {PHOTO_DEVELOP_PRESETS.map((p) => {
                const active = !!activeImage && developMatchesPreset(activeImage.develop, p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`builtin-look-${p.id}`}
                    aria-pressed={active}
                    onClick={() => applyBuiltinPreset(p)}
                    className={`rounded-xl border p-2 text-left transition ${active ? "border-amber-400/70 bg-amber-400/10" : "border-white/10 bg-black/30 hover:border-white/25"}`}
                  >
                    <span aria-hidden="true" className="mb-1.5 block h-7 rounded-md" style={{ background: `linear-gradient(135deg, ${p.swatch[0]}, ${p.swatch[1]})` }} />
                    <span className="block text-xs font-bold text-white">{p.name}</span>
                    <span className="block text-[11px] leading-snug text-white/50">{p.blurb}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <h4 className="border-t border-white/10 pt-3 text-xs font-bold uppercase tracking-wide text-white/60">{t("photoCanvasEditor.savedPresetsTitle")}</h4>
          <p className="text-xs text-white/50">{t("photoCanvasEditor.savedPresetsDesc")}</p>
          <div className="flex gap-1">
            <Input aria-label={t("photoCanvasEditor.presetNamePlaceholder")} value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder={t("photoCanvasEditor.presetNamePlaceholder")} className="h-9" />
            <Button size="sm" onClick={() => void savePreset()} disabled={busy === "preset"}>{t("common.save")}</Button>
          </div>
          <label className="flex items-center gap-2 text-xs text-white/50">
            <input type="checkbox" checked={presetPublic} onChange={(e) => setPresetPublic(e.target.checked)} className="accent-amber-400" />
            {t("photoCanvasEditor.publicShareable")}
          </label>
          {presetsFailed ? (
            <p className="text-xs text-red-300">
              {t("photoCanvasEditor.presetsLoadFailed")}{" "}
              <button type="button" className="font-bold underline underline-offset-2 hover:text-white" onClick={() => void loadPresets()} data-testid="btn-retry-presets">
                {t("common.tryAgain")}
              </button>
            </p>
          ) : presets.length === 0 && <p className="text-xs text-white/50">{t("photoCanvasEditor.noPresetsSavedYet")}</p>}
          <ul className="space-y-1.5">
            {presets.map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-sm text-white/70">
                <button type="button" className="flex-1 text-left underline-offset-2 hover:underline" onClick={() => applyPreset(p)}>{p.name}</button>
                {p.shareSlug && (
                  <button type="button" aria-label={t("photoCanvasEditor.copyShareLink")} onClick={() => { void navigator.clipboard?.writeText(`${window.location.origin}/photo-preset/${p.shareSlug}`); toast({ title: t("photoCanvasEditor.shareLinkCopied") }); }}>
                    <Share2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* design files: true-vector SVG + layered PNG set (Gate-1: new section) */}
      <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
        <h3 className="text-sm font-bold text-white">{t("photoCanvasEditor.designFilesTitle")}</h3>
        <p className="text-xs text-white/50">
          {t("photoCanvasEditor.designFilesDesc")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={downloadSvg} disabled={doc.layers.length === 0}>
            <Download className="mr-1.5 h-4 w-4" />{t("photoCanvasEditor.downloadSvg")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void downloadLayerSet()} disabled={doc.layers.length === 0 || busy === "layers"}>
            {busy === "layers" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />}{t("photoCanvasEditor.downloadLayerSet")}
          </Button>
        </div>
        {designSummary.rasterCount > 0 && (
          <p className="text-[11px] text-white/50">
            {t(designSummary.rasterCount === 1 ? "photoCanvasEditor.photoLayerCountOne" : "photoCanvasEditor.photoLayerCountMany", { count: designSummary.rasterCount })}
          </p>
        )}
        {doc.layers.length > 0 && designSummary.vectorCount === 0 && (
          <p className="text-[11px] text-white/50">
            {t("photoCanvasEditor.noVectorLayersNote")}
          </p>
        )}
      </section>
      {renderLayerMenu()}
    </div>
  );
}

function TextControls({ layer, onPatch }: { layer: TextLayer; onPatch: (p: Partial<TextLayer>) => void }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 border-t border-white/10 pt-3">
      <Label className="text-xs text-white/50">{t("photoCanvasEditor.headlineTextLabel")}</Label>
      <Input aria-label={t("photoCanvasEditor.headlineTextLabel")} value={layer.text} onChange={(e) => onPatch({ text: e.target.value })} />
      <div className="flex items-center gap-2">
        <Label className="w-14 text-xs text-white/50">{t("photoCanvasEditor.font")}</Label>
        <select aria-label={t("photoCanvasEditor.font")} value={layer.fontId} onChange={(e) => onPatch({ fontId: e.target.value as TextLayer["fontId"] })} className="h-9 flex-1 rounded-lg border border-white/10 bg-black/40 px-2 text-sm text-white">
          {SAFE_FONTS.map((f) => <option key={f.id} value={f.id}>{f.id}</option>)}
        </select>
      </div>
      <div className="flex items-center gap-2">
        <Label className="w-14 text-xs text-white/50">{t("photoCanvasEditor.size")}</Label>
        <Input aria-label={t("photoCanvasEditor.size")} type="number" value={layer.fontSize} onChange={(e) => onPatch({ fontSize: Number(e.target.value) })} className="h-8" />
        <Label className="text-xs text-white/50">{t("photoCanvasEditor.color")}</Label>
        <Input aria-label={t("photoCanvasEditor.color")} type="color" value={layer.color} onChange={(e) => onPatch({ color: e.target.value })} className="h-8 w-14 p-0" />
      </div>
      <div className="flex items-center gap-2">
        <Label className="w-14 text-xs text-white/50">{t("photoCanvasEditor.stroke")}</Label>
        <Input aria-label={t("photoCanvasEditor.stroke")} type="color" value={layer.strokeColor ?? "#000000"} onChange={(e) => onPatch({ strokeColor: e.target.value })} className="h-8 w-14 p-0" />
        <Input aria-label={t("photoCanvasEditor.stroke")} type="number" value={layer.strokeWidth} onChange={(e) => onPatch({ strokeWidth: Number(e.target.value) })} className="h-8" />
        <Button size="sm" variant="ghost" onClick={() => onPatch({ strokeColor: layer.strokeColor ? null : "#000000" })}>{layer.strokeColor ? t("common.off") : t("common.on")}</Button>
      </div>
      <div className="flex items-center gap-2">
        <Label className="w-14 text-xs text-white/50">{t("photoCanvasEditor.shadow")}</Label>
        <Input aria-label={t("photoCanvasEditor.shadow")} type="number" value={layer.shadowBlur} onChange={(e) => onPatch({ shadowBlur: Number(e.target.value) })} className="h-8" />
        <Button size="sm" variant="ghost" onClick={() => onPatch({ shadowColor: layer.shadowColor ? null : "rgba(0,0,0,0.55)" })}>{layer.shadowColor ? t("common.off") : t("common.on")}</Button>
        <Button size="sm" variant="ghost" onClick={() => onPatch({ bold: !layer.bold })}>{layer.bold ? t("photoCanvasEditor.bold") : t("photoCanvasEditor.regular")}</Button>
      </div>
    </div>
  );
}
