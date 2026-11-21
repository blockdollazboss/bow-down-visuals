/**
 * PhotoCanvasBench — Stack 50 Wave 5, item B5-04: the Photo
 * Canvas Editor's World form, as a SHARED-EDITOR WRAPPER. This
 * bench mounts the real 2D editor component
 * (`components/photo/PhotoCanvasEditor` — the very component
 * the thumbnail-studio "editor" tab mounts) whole inside the
 * Photo Desk: layered canvas, develop sliders, built-in + saved
 * looks, server multi-recipe export, batch look-sync, preset
 * packs and the server draft all arrive by construction, on the
 * editor's own rails (lib/world/photo-canvas-desk.ts). Nothing
 * of the editor's logic is forked or re-implemented here.
 */
import { Layers } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PhotoCanvasEditor } from "@/components/photo/PhotoCanvasEditor";

export function PhotoCanvasBench({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";

  return (
    <div className="space-y-4" data-testid="world-photo-canvas-bench">
      <div>
        <p className={`flex items-center gap-2 text-base font-black ${strong}`}>
          <Layers className={`h-5 w-5 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />
          {t("worldPhotoCanvasDesk.title")}
        </p>
        <p className={`mt-1 text-xs ${muted}`}>{t("worldPhotoCanvasDesk.subtitle")}</p>
      </div>
      <PhotoCanvasEditor />
    </div>
  );
}
