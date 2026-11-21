/**
 * photo-canvas-desk — Stack 50 Wave 5, item B5-04: the Photo
 * Canvas Editor's World form. The settled design is a
 * SHARED-EDITOR WRAPPER: the World desk mounts the real 2D
 * editor (`components/photo/PhotoCanvasEditor.tsx`, the
 * thumbnail-studio "editor" tab's component) whole — layers,
 * develop sliders, built-in + saved looks, server multi-recipe
 * export, batch look-sync, presets and the server draft — rather
 * than re-implementing any of it in-World. This seam names the
 * rails the shared editor rides so the pins can prove the World
 * bench and the 2D tab are the same editor on the same rails.
 *
 * Every rail below is FREE (editor-free law: editing, exports,
 * presets and drafts charge nothing), so no CreditConfirm cost
 * applies — the editor's own calls ride `confirmedFetch` with
 * `skipConfirm: true` inside the shared component, exactly as
 * they do on the 2D tab.
 */

/** The station whose desk carries the canvas-editor bench. */
export const PHOTO_CANVAS_STATION_ID = "photo-desk";

/** The PhotoDesk bench tab id for the shared editor. */
export const PHOTO_CANVAS_BENCH_ID = "editor";

/** Server multi-recipe export rail (develop applied per output). */
export const PHOTO_EDITOR_RENDER_MULTI_PATH = "/api/photo-editor/render-multi";

/** Batch look-sync rail (one develop recipe applied to many photos). */
export const PHOTO_EDITOR_BATCH_LOOK_SYNC_PATH = "/api/photo-editor/batch-look-sync";

/** Preset packs rail (list + save; public presets get a share slug). */
export const PHOTO_PRESETS_PATH = "/api/photo-presets";

/** Server draft rail (the house /api/drafts slot, workflow photo-canvas). */
export const PHOTO_CANVAS_DRAFTS_PATH = "/api/drafts";

/** The draft workflow slot the shared editor saves/loads under. */
export const PHOTO_CANVAS_DRAFT_WORKFLOW = "photo-canvas";

/** Every rail the shared editor rides — pinned against its source. */
export const PHOTO_CANVAS_EDITOR_RAILS = [
  PHOTO_EDITOR_RENDER_MULTI_PATH,
  PHOTO_EDITOR_BATCH_LOOK_SYNC_PATH,
  PHOTO_PRESETS_PATH,
  PHOTO_CANVAS_DRAFTS_PATH,
] as const;
