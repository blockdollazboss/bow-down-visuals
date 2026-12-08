/** Flag S-4 (Lane F perf audit): TTL sweep for process-local timestamp maps. */
import { describe, it, expect } from "vitest";
import { cacheControlForFile, spaFallbackStatus } from "../cache-policy";
import { sweepIfLarge, sweepStaleEntries, sweepTtlEntries, sweepTtlIfLarge, capMapSize } from "../sweep-map";

describe("sweepStaleEntries", () => {
  it("deletes only entries older than the TTL", () => {
    const now = 1_000_000;
    const map = new Map<string, number>([
      ["fresh", now - 1_000],
      ["stale", now - 61_000],
      ["ancient", now - 3_600_000],
    ]);
    expect(sweepStaleEntries(map, 60_000, now)).toBe(2);
    expect([...map.keys()]).toEqual(["fresh"]);
  });
  it("sweepIfLarge does nothing under the threshold (amortized cost)", () => {
    const now = 1_000_000;
    const map = new Map<string, number>([["stale", now - 3_600_000]]);
    expect(sweepIfLarge(map, 5000, 60_000, now)).toBe(0);
    expect(map.size).toBe(1);
  });
});

describe("sweepTtlEntries / sweepTtlIfLarge (OOM fix 2026-10-25)", () => {
  it("deletes { at } cache entries older than the TTL only", () => {
    const now = 1_000_000;
    const map = new Map<string, { at: number; v: string }>([
      ["fresh", { at: now - 1_000, v: "a" }],
      ["stale", { at: now - 61_000, v: "b" }],
    ]);
    expect(sweepTtlEntries(map, 60_000, (e) => e.at, now)).toBe(1);
    expect([...map.keys()]).toEqual(["fresh"]);
  });
  it("ages hit-window arrays by their newest hit", () => {
    const now = 1_000_000;
    const map = new Map<string, number[]>([
      ["active", [now - 50_000, now - 1_000]],
      ["quiet", [now - 120_000, now - 90_000]],
    ]);
    const newest = (hits: number[]) => (hits.length ? hits[hits.length - 1]! : 0);
    expect(sweepTtlEntries(map, 60_000, newest, now)).toBe(1);
    expect([...map.keys()]).toEqual(["active"]);
  });
  it("sweepTtlIfLarge is a no-op under the threshold", () => {
    const now = 1_000_000;
    const map = new Map<string, { at: number }>([["stale", { at: now - 3_600_000 }]]);
    expect(sweepTtlIfLarge(map, 5000, 60_000, (e) => e.at, now)).toBe(0);
    expect(map.size).toBe(1);
  });
});

describe("capMapSize (OOM fix 2026-10-25)", () => {
  it("evicts least-recently-touched entries down to the cap", () => {
    const map = new Map<string, { at: number }>([
      ["oldest", { at: 100 }],
      ["middle", { at: 200 }],
      ["newest", { at: 300 }],
    ]);
    expect(capMapSize(map, 2, (e) => e.at)).toBe(1);
    expect([...map.keys()]).toEqual(["middle", "newest"]);
  });
  it("falls back to insertion order without a timestamp accessor", () => {
    const map = new Map<string, number>([["a", 1], ["b", 2], ["c", 3]]);
    expect(capMapSize(map, 1)).toBe(2);
    expect([...map.keys()]).toEqual(["c"]);
  });
  it("is a no-op at or under the cap", () => {
    const map = new Map<string, number>([["a", 1]]);
    expect(capMapSize(map, 5)).toBe(0);
    expect(map.size).toBe(1);
  });
});

describe("cacheControlForFile (engines cache fix)", () => {
  it("vendored engine files are immutable for a year (the audit's top client fix)", () => {
    expect(cacheControlForFile("/srv/dist/public/engines/rvm/rvm_mobilenetv3_fp32.onnx")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(cacheControlForFile("/srv/dist/public/engines/onnxruntime/ort-wasm-simd-threaded.jsep.wasm")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(cacheControlForFile("/srv/dist/public/engines/face-landmarker/face_landmarker.task")).toBe(
      "public, max-age=31536000, immutable",
    );
  });
  it("engine SCRIPT GLUE is never immutable — it is mutable code under a stable name", () => {
    /* Oct 30, 2026: the blanket engines rule made rvm-worker.js
       immutable for a year on Oct 16; the worker's content was
       rewritten Oct 29 (fp16 feed fix) under the same name, and a
       browser holding the pre-fix copy ran it against the new
       client until the engine parked. Glue (.js/.mjs) gets no
       explicit policy — it revalidates; only the heavy binaries
       whose content never changes under their name stay pinned. */
    expect(cacheControlForFile("/srv/dist/public/engines/rvm/rvm-worker.js")).toBeNull();
    expect(cacheControlForFile("/srv/dist/public/engines/face-landmarker/vision_bundle.mjs")).toBeNull();
    expect(cacheControlForFile("/srv/dist/public/engines/onnxruntime/ort.all.min.js")).toBeNull();
    expect(cacheControlForFile("/srv/dist/public/engines/onnxruntime/ort-wasm-simd-threaded.mjs")).toBeNull();
    expect(cacheControlForFile("/srv/dist/public/engines/selfie-segmentation/selfie_segmentation.js")).toBeNull();
    /* …while the binaries those scripts load keep the year. */
    expect(cacheControlForFile("/srv/dist/public/engines/selfie-segmentation/selfie_segmentation.tflite")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(cacheControlForFile("/srv/dist/public/engines/tasks-segmenter/selfie_segmenter.tflite")).toBe(
      "public, max-age=31536000, immutable",
    );
  });
  it("index.html always revalidates; hashed assets stay immutable; other files get no explicit policy", () => {
    expect(cacheControlForFile("/srv/dist/public/index.html")).toBe("no-cache");
    expect(cacheControlForFile("/srv/dist/public/assets/index-a1b2c3d4.js")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(cacheControlForFile("/srv/dist/public/llms.txt")).toBeNull();
    expect(cacheControlForFile("/srv/dist/public/opengraph.jpg")).toBeNull();
  });
  it("Rolldown's real base64url hashes are immutable; stable public names that merely look hash-shaped are not", () => {
    /* Perf audit Dec 8, 2026: the hex-only pattern matched 0 of the 844
       files a real build puts in /assets/ — Rolldown stamps an 8-char
       base64url hash (uppercase, '-' and '_' included). These fixtures
       are the shapes a production build actually emits. */
    for (const p of [
      "/srv/dist/public/assets/index-BQ20rPpk.js",
      "/srv/dist/public/assets/hall-scene-CtXApAA_.js",
      "/srv/dist/public/assets/vendor-radix-CtNZ4P_Z.js",
      "/srv/dist/public/assets/index-1M-9FNic.css",
    ]) {
      expect(cacheControlForFile(p)).toBe("public, max-age=31536000, immutable");
    }
    /* The same 8-char shape in a STABLE public name must stay
       revalidating — these files' content changes under the name. */
    for (const p of [
      "/srv/dist/public/videos/signin-drone-bg.mp4",
      "/srv/dist/public/sounds/signature-ringtone.wav",
      "/srv/dist/public/og-fallback.png",
      "/srv/dist/public/images/shark-king-final-banner-light-v1.webp",
    ]) {
      expect(cacheControlForFile(p)).toBeNull();
    }
  });
});

describe("spaFallbackStatus (Lane V5 F-2: SPA pages 200, missing assets 404)", () => {
  it("literal and parameterized page paths are 200", () => {
    for (const p of [
      "/", "/shorts", "/pricing", "/go-live", "/go-live/controller",
      "/artist/thy-cheat-code", "/live/9f2c1d", "/unlock/goldwater1",
      "/invite/abc123", "/presave/goldwater1", "/splits/abcdef0123",
      "/video-editor", "/some/future/page",
    ]) expect(spaFallbackStatus(p)).toBe(200);
  });
  it("file-looking paths are 404 (genuinely missing assets)", () => {
    for (const p of [
      "/assets/index-a1b2c3d4.js", "/assets/app.css", "/engines/rvm/model.onnx",
      "/favicon.ico", "/missing.png", "/fonts/inter.woff2", "/media/clip.mp4",
      "/models/face_landmarker.task", "/data.json",
    ]) expect(spaFallbackStatus(p)).toBe(404);
  });
  it("a dotted slug that is not an asset extension still reads as a page", () => {
    expect(spaFallbackStatus("/artist/dr.dre")).toBe(200);
    expect(spaFallbackStatus("/files/my.song")).toBe(200);
  });
});
