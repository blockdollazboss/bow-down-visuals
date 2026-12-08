/**
 * http-compression.ts — HTTP response compression for the API server.
 *
 * PERF AUDIT Dec 8, 2026, Finding 1 (🔴): no compression anywhere in
 * the serving path — the entry JS returned its full 2,669,494 B even
 * to clients offering gzip/br, so every first visit paid 3,666,177 B
 * raw for the shell instead of ~1,026,961 B gzipped, and whether a
 * visitor got compression at all depended on Render's edge adding it.
 * This middleware fixes the origin side: the answer no longer
 * depends on the edge.
 *
 * Middleware: `compression` (the Express team's maintained package)
 * negotiating gzip + deflate via Node's built-in zlib. Brotli is
 * deliberately NOT offered: the maintained middleware does not do
 * it, the alternatives are a less-maintained fork or a hand-rolled
 * streaming middleware, and gzip already captures the audit's
 * measured win. The middleware itself sets `Vary: Accept-Encoding`,
 * skips responses that already carry a Content-Encoding (the filter
 * below also refuses them, so no response is ever double-encoded),
 * and compresses only compressible content types (never media or
 * other binary) above the size threshold.
 *
 * EXCLUSIONS (the Dec 8 streaming/download audit — compressing any
 * of these is a defect):
 *  - Range requests: a 206 partial response must ship byte-exact;
 *    only express.static/sendFile answer ranges in this app, and
 *    the filter refuses any request carrying a Range header, so a
 *    partial response can never be encoded.
 *  - Downloads: every route that ships a file as an attachment
 *    (CSV exports, zip packs, invoice PDFs, the lip-sync fallback
 *    MP4, … — 18 route/lib files) sets Content-Disposition before
 *    the body moves; the filter refuses any response carrying it.
 *  - HLS: GET /api/live-streams/:id/hls/:file pipes .m3u8/.ts
 *    segments off disk — excluded by path.
 * There is no SSE anywhere in the app (chat/job families are
 * poll-based JSON) and WebSocket upgrades bypass the Express
 * response path, so nothing streaming needs an exclusion beyond
 * the three above.
 *
 * Mounted in app.ts immediately after the security headers, ahead
 * of the rate limiter, the API router, static serving, and the SPA
 * fallback, so API JSON, static assets, and the SPA shell all
 * compress — with the Dec 8 cache policy (lib/cache-policy.ts:
 * immutable hashed chunks, index.html no-cache) untouched.
 */
import compression from "compression";
import type { Request, Response } from "express";

/* Responses smaller than this ship identity — below ~1 KB the gzip
   framing costs more than it saves. (The middleware's own default;
   pinned here so it cannot drift silently.) */
export const COMPRESSION_THRESHOLD_BYTES = 1024;

/* The HLS file serve (routes/live-streams.ts): /api/live-streams/
   :id/hls/:file — playlist and segment files piped from disk. */
const HLS_PATH = /^\/api\/live-streams\/[^/]+\/hls(\/|$)/;

/* The middleware's stock filter (compressible content types only).
   Accessed through a narrow cast: the runtime exports it (it is the
   documented default), the bundled types do not declare it. */
const defaultCompressibleFilter = (
  compression as unknown as {
    filter: (req: Request, res: Response) => boolean;
  }
).filter;

/**
 * The compression decision for one response: the stock compressible-
 * type filter, minus the three audited exclusions and any response
 * that is already encoded. Exported so the pin suite can name the
 * contract; the middleware below is what app.ts mounts.
 */
export function shouldCompressResponse(req: Request, res: Response): boolean {
  /* Range request → the 206 partial must stay byte-exact. */
  if (req.headers.range) return false;
  /* Already encoded upstream → never double-encode. */
  if (res.getHeader("Content-Encoding")) return false;
  /* Attachment download → ships as-is (exports, packs, invoices). */
  if (res.getHeader("Content-Disposition")) return false;
  /* HLS playlists/segments → piped files, excluded by path. The
     path is read from originalUrl, never req.url/req.path: Express
     routers strip their mount prefix from req.url as the request
     descends, so by the time a nested route writes its response
     req.path no longer carries the /api prefix this pattern (and
     production's route shape) is anchored to. */
  const rawUrl = req.originalUrl ?? req.url ?? "";
  const path = rawUrl.split("?")[0] ?? "";
  if (HLS_PATH.test(path)) return false;
  return defaultCompressibleFilter(req, res);
}

export const httpCompression = compression({
  threshold: COMPRESSION_THRESHOLD_BYTES,
  filter: shouldCompressResponse,
});
