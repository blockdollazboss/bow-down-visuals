/**
 * photo-canvas-desk — Stack 50 Wave 5, item B5-04 pins. The
 * Photo Canvas Editor's World form is a SHARED-EDITOR WRAPPER:
 * the Photo Desk's new "editor" bench mounts the real 2D editor
 * component whole (the thumbnail-studio "editor" tab's own
 * component), so layers / develop / looks / multi-recipe export
 * / batch look-sync / presets / drafts exist in-World by
 * construction, on the editor's own free rails. These pins fail
 * if the bench ever forks the editor, drops a rail, or loses
 * its tab.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PHOTO_CANVAS_BENCH_ID,
  PHOTO_CANVAS_DRAFT_WORKFLOW,
  PHOTO_CANVAS_EDITOR_RAILS,
  PHOTO_CANVAS_STATION_ID,
  PHOTO_EDITOR_BATCH_LOOK_SYNC_PATH,
  PHOTO_EDITOR_RENDER_MULTI_PATH,
  PHOTO_PRESETS_PATH,
  PHOTO_CANVAS_DRAFTS_PATH,
} from "./photo-canvas-desk";
import { STATION_BY_ID } from "./stations";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const editor = read("../../components/photo/PhotoCanvasEditor.tsx");
const bench = read("../../components/world/native/PhotoCanvasBench.tsx");
const desk = read("../../components/world/native/PhotoDesk.tsx");
const studioPage = read("../../pages/thumbnail-studio.tsx");

describe("B5-04 — seam rails are the shared editor's own rails", () => {
  it("names the photo-desk station and the editor bench", () => {
    expect(PHOTO_CANVAS_STATION_ID).toBe("photo-desk");
    expect(STATION_BY_ID.get(PHOTO_CANVAS_STATION_ID)).toBeDefined();
    expect(PHOTO_CANVAS_BENCH_ID).toBe("editor");
    expect(PHOTO_CANVAS_DRAFT_WORKFLOW).toBe("photo-canvas");
  });

  it("every seam rail appears verbatim in the shared editor source", () => {
    for (const rail of PHOTO_CANVAS_EDITOR_RAILS) {
      expect(editor, `editor no longer rides ${rail}`).toContain(rail);
    }
    expect(PHOTO_EDITOR_RENDER_MULTI_PATH).toBe("/api/photo-editor/render-multi");
    expect(PHOTO_EDITOR_BATCH_LOOK_SYNC_PATH).toBe("/api/photo-editor/batch-look-sync");
    expect(PHOTO_PRESETS_PATH).toBe("/api/photo-presets");
    expect(PHOTO_CANVAS_DRAFTS_PATH).toBe("/api/drafts");
    expect(editor).toContain(`workflowType: "photo-canvas"`);
  });

  it("the editor's defining surfaces are present in the shared component", () => {
    for (const marker of [
      "data-testid=\"builtin-looks\"",
      't("photoCanvasEditor.exportTitle")',
      't("photoCanvasEditor.batchTitle")',
      't("photoCanvasEditor.presetPacksTitle")',
      't("photoCanvasEditor.downloadLayerSet")',
      't("photoCanvasEditor.removeBg")',
    ]) {
      expect(editor, `shared editor lost: ${marker}`).toContain(marker);
    }
  });
});

describe("B5-04 — the World bench wraps the shared editor, never a fork", () => {
  it("2D and World mount the exact same component", () => {
    expect(studioPage).toContain("<PhotoCanvasEditor />");
    expect(bench).toContain('import { PhotoCanvasEditor } from "@/components/photo/PhotoCanvasEditor";');
    expect(bench).toContain("<PhotoCanvasEditor />");
    expect(bench).toContain('data-testid="world-photo-canvas-bench"');
  });

  it("the wrapper carries no editor logic or rails of its own", () => {
    for (const rail of PHOTO_CANVAS_EDITOR_RAILS) {
      expect(bench, `wrapper forked rail ${rail}`).not.toContain(rail);
    }
    expect(bench).not.toContain("confirmedFetch");
    expect(bench).not.toContain("drawFlattenPlan");
  });

  it("the Photo Desk carries the editor as its first bench tab", () => {
    expect(desk).toContain('import { PhotoCanvasBench } from "./PhotoCanvasBench";');
    expect(desk).toContain('| "editor"');
    expect(desk).toContain('id: "editor"');
    expect(desk).toContain('t("worldPhotoCanvasDesk.tabLabel")');
    expect(desk).toContain('bench === "editor" ? <PhotoCanvasBench isLight={isLight} /> : null');
    expect(desk).toContain("world-photo-desk-tab-");
  });
});
