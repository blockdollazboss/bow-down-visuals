/**
 * cache-policy.ts — Cache-Control for the statically served frontend.
 *
 * Three classes:
 *  - index.html → no-cache: it references the hashed asset filenames,
 *    so a browser must always revalidate it or it can sit on a stale
 *    shell and never pick up a new deploy.
 *  - /engines/* HEAVY BINARIES → immutable for a year: the vendored
 *    engine payloads (WASM, models, task files — tens of MB) ship
 *    under stable, version-pinned names whose content never changes
 *    under the name (a new model is a new filename), so the
 *    hashed-asset rule never matched them and repeat visits
 *    revalidated/re-downloaded them (Lane F audit, cache flag).
 *  - /engines/* SCRIPT GLUE (.js/.mjs) → NO immutable policy: the
 *    worker and bundle scripts are mutable code whose content DOES
 *    change under a stable name — rvm-worker.js was rewritten on
 *    Oct 29, 2026 (the fp16 feed fix) eleven days after the blanket
 *    engines rule made it immutable for a year, so a browser that
 *    had fetched the pre-fix worker held it against every later
 *    client and the Pro engine parked on its fp16 type contract
 *    (the owner's Oct 30, 2026 live-retest failure). Glue
 *    revalidates like everything else; the RVM worker additionally
 *    carries a content-hash query on its URL (rvm-engine.ts), so
 *    even an already-pinned copy is bypassed by a new URL.
 *  - hashed build assets (name contains a ≥8-char content hash) →
 *    immutable for a year, the original rule.
 * Everything else → null (serve-static's default: revalidate).
 *
 * PERF AUDIT Dec 8, 2026 — the hashed-asset rule was matching ZERO real
 * files. Rolldown (the Vite bundler) stamps build outputs with an 8-char
 * BASE64URL hash (index-BQ20rPpk.js, hall-scene-CtXApAA_.js), but the
 * rule's pattern only accepted lowercase hex, so every chunk in
 * /assets/ fell through to serve-static's default max-age=0 and
 * browsers revalidated the whole chunk set on every visit. The unit
 * test never caught it: its fixture used a hex-shaped hash
 * (index-a1b2c3d4.js) that real builds never produce. Fix: files under
 * /assets/ — the build-output directory, where every file is
 * content-hashed by construction — match the hash in the alphabet the
 * bundler actually emits. The rule stays scoped to /assets/ on
 * purpose: the same 8-char shape appears in stable public names
 * (videos/signin-drone-bg.mp4, sounds/signature-ringtone.wav,
 * og-fallback.png), and those files' content DOES change under the
 * name, so they keep the old hex-only rule below.
 */
const ENGINE_IMMUTABLE_EXTENSIONS = new Set(["wasm", "onnx", "tflite", "task", "bin", "data", "binarypb"]);

export function cacheControlForFile(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized.endsWith("index.html")) return "no-cache";
  if (normalized.includes("/engines/")) {
    const ext = normalized.slice(normalized.lastIndexOf(".") + 1).toLowerCase();
    if (ENGINE_IMMUTABLE_EXTENSIONS.has(ext)) return "public, max-age=31536000, immutable";
    return null;
  }
  if (
    normalized.includes("/assets/") &&
    /-[0-9A-Za-z_-]{8}\.[^.]+$/.test(normalized)
  ) {
    return "public, max-age=31536000, immutable";
  }
  if (/[.-][0-9a-f]{8,}\.[^.]+$/.test(normalized)) return "public, max-age=31536000, immutable";
  return null;
}

/* SPA fallback status (Lane V5 F-2): the fallback serves index.html for
   every non-API GET, but it used to hardcode an allowlist of literal
   page paths for the 200 — every parameterized page (/artist/:slug,
   /live/:id, /unlock/:slug, …) and every page added after the list was
   written got a 404 status with a perfectly good page body, so smoke
   checks and uptime monitors read live pages as missing.
   Rule now: a path is a PAGE (200) unless its last segment names a
   static-asset file (a known asset extension) — a file-looking path
   that reached the fallback is a genuinely missing asset (404).
   Genuine /api misses never reach this helper (handled upstream). */
const ASSET_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "css", "map", "json", "txt", "xml", "webmanifest",
  "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif",
  "woff", "woff2", "ttf", "otf", "eot",
  "mp3", "wav", "ogg", "mp4", "webm", "mov",
  "wasm", "pdf", "zip", "onnx", "task", "bin",
]);

export function spaFallbackStatus(path: string): 200 | 404 {
  const clean = path.split("?")[0] ?? path;
  const last = clean.slice(clean.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  if (dot > 0) {
    const ext = last.slice(dot + 1).toLowerCase();
    if (ASSET_EXTENSIONS.has(ext)) return 404;
  }
  return 200;
}
