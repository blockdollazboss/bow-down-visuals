/**
 * media-import-bench — Stack-50 world-tools (census item 6)
 * seam pins. The bench is a World face over the /import
 * page's seam: same rails, the page's own 200 as the
 * confirmed figure (the registry carries no row for this
 * rail — pinned, so the overrideCost route is a documented
 * fact, not an accident), the page's link gate and rights
 * gate inputs, its job shape and byte-size lines.
 */
import { describe, expect, it } from "vitest";
import {
  WORLD_IMPORT_COST,
  WORLD_IMPORT_FEATURE,
  WORLD_IMPORT_PATH,
  WORLD_IMPORT_PLATFORMS,
  WORLD_IMPORT_POLL_MS,
  buildImportBody,
  formatImportBytes,
  importRegistryRow,
  importUrlLooksValid,
  isImportBusy,
  parseImportJob,
  worldImportJobPath,
} from "./media-import-bench";

describe("the rails + the price pin", () => {
  it("rides the page's exact rails at the page's cadence", () => {
    expect(WORLD_IMPORT_PATH).toBe("/api/media-import");
    expect(worldImportJobPath("job-7")).toBe("/api/media-import/job-7");
    expect(WORLD_IMPORT_POLL_MS).toBe(3000);
  });

  it("the price is the page's own 200 — and the registry now records the same 200", () => {
    expect(WORLD_IMPORT_COST).toBe(200);
    expect(WORLD_IMPORT_FEATURE).toBe("Media Import");
    /* Stack-50 Wave 3 (A-23) registered this rail at the price
       it already charged — the row records the same 200. */
    expect(importRegistryRow()).toEqual({
      cost: 200,
      feature: "Media Import",
    });
  });

  it("carries the page's supported-sources list", () => {
    expect(WORLD_IMPORT_PLATFORMS).toEqual([
      "YouTube", "SoundCloud", "TikTok", "Instagram", "X", "Vimeo",
    ]);
  });
});

describe("the page's gates", () => {
  it("the link gate is the page's regex — http(s) with a dot", () => {
    expect(importUrlLooksValid("https://www.youtube.com/watch?v=abc")).toBe(true);
    expect(importUrlLooksValid("http://x.co/file.mp3")).toBe(true);
    expect(importUrlLooksValid("  https://vimeo.com/123  ")).toBe(true);
    expect(importUrlLooksValid("www.youtube.com/watch?v=abc")).toBe(false);
    expect(importUrlLooksValid("https://nodot")).toBe(false);
    expect(importUrlLooksValid("")).toBe(false);
  });

  it("busy is the page's in-flight set", () => {
    expect(isImportBusy("starting")).toBe(true);
    expect(isImportBusy("queued")).toBe(true);
    expect(isImportBusy("processing")).toBe(true);
    expect(isImportBusy("idle")).toBe(false);
    expect(isImportBusy("done")).toBe(false);
    expect(isImportBusy("failed")).toBe(false);
  });
});

describe("the job read + the start body", () => {
  it("parses the job in the page's shape, defended field by field", () => {
    expect(
      parseImportJob({
        jobId: "j1", status: "done", title: "My video", mediaType: "video",
        format: "mp4", outputUrl: "https://x/v.mp4", fileSize: 2048,
        creditsRemaining: 300, creditsUsed: 200,
      }),
    ).toEqual({
      jobId: "j1", status: "done", title: "My video", mediaType: "video",
      format: "mp4", outputUrl: "https://x/v.mp4", fileSize: 2048,
      error: null, creditsRemaining: 300, creditsUsed: 200,
    });
    expect(parseImportJob({ mediaType: "weird" }).mediaType).toBeNull();
    expect(parseImportJob({ fileSize: "big" }).fileSize).toBeNull();
    expect(parseImportJob(null)).toEqual({
      jobId: null, status: null, title: null, mediaType: null, format: null,
      outputUrl: null, fileSize: null, error: null, creditsRemaining: null, creditsUsed: null,
    });
  });

  it("the start body is the page's exact payload, URL trimmed", () => {
    expect(buildImportBody({ url: "  https://x.co/v.mp4 ", format: "audio", rightsConfirmed: true })).toEqual({
      url: "https://x.co/v.mp4",
      format: "audio",
      rightsConfirmed: true,
    });
  });
});

describe("the byte-size line — the page's own keys", () => {
  const t = (key: string, opts?: Record<string, unknown>) =>
    `${key}:${String(opts?.size)}`;

  it("formats KB under a megabyte, MB above, empty for nothing", () => {
    expect(formatImportBytes(2048, t)).toBe("importPage.kbSize:2");
    expect(formatImportBytes(5 * 1024 * 1024, t)).toBe("importPage.mbSize:5.0");
    expect(formatImportBytes(null, t)).toBe("");
    expect(formatImportBytes(undefined, t)).toBe("");
  });
});
