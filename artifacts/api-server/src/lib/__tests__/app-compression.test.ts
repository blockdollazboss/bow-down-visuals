/**
 * Compression pin — HTTP response compression on settled app
 * responses (perf audit Dec 8, 2026, Finding 1: no compression
 * anywhere in the serving path).
 *
 * The fix is lib/http-compression.ts (the `compression` middleware
 * with the audited exclusion filter), mounted in app.ts immediately
 * after the security headers. Two layers of pin, mirroring
 * app-hsts.test.ts:
 *
 * 1. Live HTTP checks against the real `httpCompression` middleware
 *    mounted in app.ts's position on a representative app (raw
 *    node:http requests, so the exact wire bytes are asserted —
 *    fetch would transparently decompress and hide the encoding):
 *    a hashed static JS chunk and the SPA fallback's index.html
 *    return Content-Encoding: gzip when offered and gunzip back to
 *    the exact original bytes; a client that does not offer an
 *    encoding gets identity; the Dec 8 cache policy is unchanged
 *    (immutable hashed chunks, index.html no-cache); and the three
 *    audited exclusions ship byte-exact — a Range request (206),
 *    a Content-Disposition download, and the HLS path — plus a
 *    response that already carries Content-Encoding is never
 *    double-encoded.
 * 2. A source contract on app.ts + lib/http-compression.ts: the
 *    middleware is imported from the lib and mounted after the
 *    security headers and before the rate limiter, the /api router,
 *    and static serving; the lib carries the three exclusion checks.
 *    (Importing the whole of app.ts in a unit test pulls the entire
 *    route graph and never settles — the suite's established pattern
 *    for app-level wiring, cf. app-hsts.test.ts / app-csp.test.ts.)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { request as httpRequest } from "node:http";
import { gunzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { httpCompression, COMPRESSION_THRESHOLD_BYTES } from "../http-compression";
import { cacheControlForFile } from "../cache-policy";

let port = 0;
let server: Server;
let fixtureDir: string;

/* See app-hsts.test.ts: the SPA fallback's no-root res.sendFile
   404s under a dotfile path segment, so fixtures live under the
   first dot-segment-free parent. */
function dotFreeParent(): string {
  const hasDotSegment = (p: string) =>
    p.split(sep).some((part) => part.length > 1 && part.startsWith("."));
  for (const candidate of [tmpdir(), "/tmp", process.cwd()]) {
    if (!hasDotSegment(candidate)) return candidate;
  }
  return tmpdir();
}

/* Fixture bodies — all comfortably above the compression threshold
   and highly compressible, like the real shell/JSON they stand in
   for. The JS chunk's name carries a Rolldown-shaped base64url hash
   under /assets/ so lib/cache-policy.ts gives it the immutable
   rule, exactly as production's build output is served. */
const JS_BODY = Buffer.from(
  Array.from({ length: 400 }, (_, i) => `export const fixtureChunk${i} = "bow-down-visuals-shell-${i}";`).join("\n"),
  "utf8",
);
const INDEX_BODY = Buffer.from(
  "<!doctype html><html><head><title>Compression fixture</title>" +
    `<!-- ${"shell-padding ".repeat(200)}--></head><body>compression-spa-entry</body></html>`,
  "utf8",
);
const CSV_BODY = Buffer.from(
  "email,source,subscribed_at\n" +
    Array.from({ length: 300 }, (_, i) => `fixture${i}@example.com,landing,2026-10-21`).join("\n"),
  "utf8",
);
const HLS_BODY = Buffer.from(
  "#EXTM3U\n" + Array.from({ length: 300 }, (_, i) => `#EXTINF:6.006,\nsegment-${i}.ts`).join("\n"),
  "utf8",
);
const PREENCODED_BODY = Buffer.from(
  Array.from({ length: 300 }, (_, i) => `already-encoded-payload-line-${i}`).join("\n"),
  "utf8",
);
const BIG_JSON = { items: Array.from({ length: 300 }, (_, i) => ({ id: i, name: `fixture-item-${i}` })) };

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function rawGet(path: string, headers: Record<string, string> = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method: "GET", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  fixtureDir = mkdtempSync(join(dotFreeParent(), "bdv-compression-frontend-"));
  writeFileSync(join(fixtureDir, "index.html"), INDEX_BODY);
  mkdirSync(join(fixtureDir, "assets"), { recursive: true });
  writeFileSync(join(fixtureDir, "assets", "index-BQ20rPpk.js"), JS_BODY);

  /* Mount order mirrors app.ts for the layers under test:
     compression → /api fixtures → static (with the production
     cache-policy setHeaders) → SPA fallback → JSON 404. */
  const app = express();
  app.use(httpCompression);
  const api = express.Router();
  api.get("/big-json", (_req, res) => {
    res.json(BIG_JSON);
  });
  api.get("/download-fixture", (_req, res) => {
    res.setHeader("Content-Disposition", 'attachment; filename="fixture-export.csv"');
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.status(200).send(CSV_BODY);
  });
  /* The production HLS serve pipes files with their native segment
     types (video/mp2t is incompressible anyway); this fixture sends
     a deliberately compressible type at the HLS path so identity
     here can only be explained by the path exclusion firing. */
  api.get("/live-streams/:id/hls/:file", (_req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.status(200).send(HLS_BODY);
  });
  api.get("/preencoded-fixture", (_req, res) => {
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.status(200).send(PREENCODED_BODY);
  });
  app.use("/api", api);
  app.use(
    express.static(fixtureDir, {
      setHeaders: (res, filePath) => {
        const cc = cacheControlForFile(filePath);
        if (cc) res.setHeader("Cache-Control", cc);
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api/")) return next();
    res.set("Cache-Control", "no-cache");
    res.status(200).sendFile(join(fixtureDir, "index.html"), (err) => {
      if (err) next(err);
    });
  });
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
});

describe("HTTP compression — compressed responses", () => {
  it("the threshold pin is the recorded 1 KB", () => {
    expect(COMPRESSION_THRESHOLD_BYTES).toBe(1024);
    expect(JS_BODY.length).toBeGreaterThan(COMPRESSION_THRESHOLD_BYTES);
    expect(INDEX_BODY.length).toBeGreaterThan(COMPRESSION_THRESHOLD_BYTES);
  });

  it("a hashed static JS chunk returns gzip when offered, byte-identical after decompression", async () => {
    const res = await rawGet("/assets/index-BQ20rPpk.js", { "Accept-Encoding": "gzip" });
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(String(res.headers["vary"] ?? "")).toContain("Accept-Encoding");
    expect(res.body.length).toBeLessThan(JS_BODY.length);
    expect(gunzipSync(res.body).equals(JS_BODY)).toBe(true);
  });

  it("the same chunk keeps its immutable cache policy and JS content type while compressed", async () => {
    const res = await rawGet("/assets/index-BQ20rPpk.js", { "Accept-Encoding": "gzip" });
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(String(res.headers["content-type"] ?? "")).toContain("javascript");
  });

  it("a client that offers no encoding gets the chunk identity, cache policy unchanged", async () => {
    const res = await rawGet("/assets/index-BQ20rPpk.js");
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body.equals(JS_BODY)).toBe(true);
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("the SPA fallback's index.html compresses and keeps its no-cache policy", async () => {
    const res = await rawGet("/some/client-side/route", { "Accept-Encoding": "gzip" });
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(String(res.headers["content-type"] ?? "")).toContain("text/html");
    expect(gunzipSync(res.body).equals(INDEX_BODY)).toBe(true);
  });

  it("a large API JSON response compresses and parses back to the same payload", async () => {
    const res = await rawGet("/api/big-json", { "Accept-Encoding": "gzip" });
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(String(res.headers["content-type"] ?? "")).toContain("application/json");
    expect(JSON.parse(gunzipSync(res.body).toString("utf8"))).toEqual(BIG_JSON);
  });
});

describe("HTTP compression — audited exclusions stay byte-exact", () => {
  it("a Range request on a static asset answers 206 identity even when gzip is offered", async () => {
    const res = await rawGet("/assets/index-BQ20rPpk.js", {
      "Accept-Encoding": "gzip",
      Range: "bytes=0-99",
    });
    expect(res.status).toBe(206);
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body.equals(JS_BODY.subarray(0, 100))).toBe(true);
  });

  it("a Content-Disposition download ships identity even when gzip is offered", async () => {
    const res = await rawGet("/api/download-fixture", { "Accept-Encoding": "gzip" });
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(String(res.headers["content-disposition"] ?? "")).toContain("attachment");
    expect(res.body.equals(CSV_BODY)).toBe(true);
  });

  it("the HLS path ships identity even when gzip is offered", async () => {
    const res = await rawGet("/api/live-streams/fixture-stream/hls/playlist.m3u8", {
      "Accept-Encoding": "gzip",
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body.equals(HLS_BODY)).toBe(true);
  });

  it("a response that already carries Content-Encoding is never double-encoded", async () => {
    const res = await rawGet("/api/preencoded-fixture", { "Accept-Encoding": "gzip" });
    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.body.equals(PREENCODED_BODY)).toBe(true);
  });
});

describe("HTTP compression — app.ts wiring (source contract)", () => {
  const appSrc = readFileSync(new URL("../../app.ts", import.meta.url), "utf8");
  const libSrc = readFileSync(new URL("../http-compression.ts", import.meta.url), "utf8");

  it("app.ts imports httpCompression from lib/http-compression", () => {
    expect(appSrc).toContain('import { httpCompression } from "./lib/http-compression";');
  });

  it("the middleware mounts after the security headers and before the limiter, router, and static serving", () => {
    const mount = appSrc.indexOf("app.use(httpCompression);");
    expect(mount).toBeGreaterThan(-1);
    const headers = appSrc.indexOf("app.use(securityHeaders);");
    expect(headers).toBeGreaterThan(-1);
    expect(mount).toBeGreaterThan(headers);
    for (const later of [
      "app.use(globalLimiter);",
      "app.use(stagingGate);",
      'app.use("/api", router);',
      "express.static(frontendDist",
    ]) {
      const idx = appSrc.indexOf(later);
      expect(idx, `${later} present in app.ts`).toBeGreaterThan(-1);
      expect(mount, `httpCompression mounts before ${later}`).toBeLessThan(idx);
    }
  });

  it("the lib carries the three audited exclusion checks and the already-encoded guard", () => {
    expect(libSrc).toContain("req.headers.range");
    expect(libSrc).toContain('getHeader("Content-Disposition")');
    expect(libSrc).toContain('getHeader("Content-Encoding")');
    expect(libSrc).toContain("/api/live-streams/");
    expect(libSrc).toContain("hls");
    /* The HLS path must be read from originalUrl — routers strip
       req.url's mount prefix as the request descends. */
    expect(libSrc).toContain("req.originalUrl");
  });
});
