/**
 * logo-vectorize.ts — SVG (traced vector) export for generated logos.
 *
 * A generated logo is a raster picture (PNG/JPEG in the logos bucket).
 * This module traces that raster into a TRUE SVG: real <path> shapes
 * with fills, produced by the VTracer-backed @neplex/vectorizer.
 *
 * HONESTY LAW (the reason this file exists):
 *  - The output must contain real path/shape elements and must NEVER
 *    embed the source raster — no <image> element, no data: URI, no
 *    "PNG in an SVG wrapper". `inspectTracedSvg` pins that, and
 *    `traceLogoRasterToSvg` refuses to hand back anything that fails.
 *  - The export is a TRACING of the generated picture, and every
 *    surface labels it exactly that ("SVG (traced)").
 *
 * PRICE: free — exactly like the PNG download it sits beside. Logo
 * generation charges (routes/generate/logo.ts); downloading a file
 * you already own never has. No charge rail is touched here.
 *
 * OWNERSHIP: a logo generation lives at `logos/<userId>/<file>` in
 * the generated-clips bucket (see uploadLogoImage in
 * routes/generate/logo.ts). Only a ref whose owner segment is the
 * requesting user resolves — the same ownership the PNG download
 * path implies (the file is only ever handed to its owner).
 */
import { vectorize, ColorMode, Hierarchical, PathSimplifyMode } from "@neplex/vectorizer";
import { parseSupabaseStorageRefBucketed } from "./objectStorage";

/** The bucket generated logos live in (routes/generate/logo.ts LOGO_BUCKET). */
export const LOGO_SVG_BUCKET = "generated-clips";

/** Generated logos are 1024×1024 rasters; anything past this is not one. */
export const LOGO_SVG_MAX_BYTES = 20 * 1024 * 1024;

const LOGO_EXT_RE = /\.(png|jpe?g|webp)$/i;

export interface OwnedLogoRef {
  bucket: string;
  objectPath: string;
}

export type OwnedLogoResolution =
  | { ok: true; ref: OwnedLogoRef }
  | { ok: false; reason: "not_owned" | "invalid" };

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Validate a candidate object path as a generated-logo path and split
 * out its owner segment. Returns null when the shape is not exactly
 * `logos/<owner>/<file>.<raster-ext>` (no traversal, no nesting).
 */
function splitLogoObjectPath(raw: string): { owner: string; objectPath: string } | null {
  const objectPath = safeDecode(raw).replace(/^\/+/, "");
  if (objectPath.includes("\\") || objectPath.includes("\0")) return null;
  const parts = objectPath.split("/");
  if (parts.length !== 3) return null;
  const [head, owner, file] = parts as [string, string, string];
  if (head !== "logos" || !owner || !file) return null;
  if (owner === "." || owner === ".." || file === "." || file === "..") return null;
  if (!LOGO_EXT_RE.test(file)) return null;
  return { owner, objectPath };
}

/**
 * Resolve a logo download input (an explicit storage `path`, as the
 * generation response returns, or a `logoUrl`, as the brand kit
 * stores) to the storage ref of a logo OWNED by `userId`.
 *
 * - Another user's logo path → "not_owned" (the caller answers 403).
 * - Anything that is not a generated-logo ref at all → "invalid".
 */
export function resolveOwnedLogoRef(
  userId: string,
  input: { logoUrl?: string | null; path?: string | null },
): OwnedLogoResolution {
  const candidates: string[] = [];

  const explicitPath = typeof input.path === "string" ? input.path.trim() : "";
  if (explicitPath) candidates.push(explicitPath);

  const logoUrl = typeof input.logoUrl === "string" ? input.logoUrl.trim() : "";
  if (logoUrl) {
    const parsed = parseSupabaseStorageRefBucketed(logoUrl);
    if (parsed) {
      /* Our storage, but a different bucket is not a generated logo. */
      if (parsed.bucket !== LOGO_SVG_BUCKET) return { ok: false, reason: "invalid" };
      candidates.push(parsed.objectPath);
    } else if (/^https?:\/\//i.test(logoUrl)) {
      /* Public URL forms (R2 public host / CDN): the object path is
         the tail of the pathname — `<bucket>/logos/<owner>/<file>`
         or a bare `/logos/<owner>/<file>`. */
      try {
        const pathname = safeDecode(new URL(logoUrl).pathname);
        const idx = pathname.indexOf("/logos/");
        if (idx >= 0) candidates.push(pathname.slice(idx + 1));
      } catch {
        /* not a URL — falls through to invalid */
      }
    }
  }

  let sawForeignLogo = false;
  for (const candidate of candidates) {
    const split = splitLogoObjectPath(candidate);
    if (!split) continue;
    if (split.owner !== userId) {
      sawForeignLogo = true;
      continue;
    }
    return { ok: true, ref: { bucket: LOGO_SVG_BUCKET, objectPath: split.objectPath } };
  }
  return { ok: false, reason: sawForeignLogo ? "not_owned" : "invalid" };
}

/* ── Traced-SVG inspection — the no-raster-embed pin ────────────────── */

export interface TracedSvgInspection {
  ok: boolean;
  pathCount: number;
  shapeCount: number;
  hasRasterEmbed: boolean;
}

const SHAPE_RE = /<(path|rect|circle|ellipse|polygon|polyline|line)[\s>]/gi;

/**
 * An honest traced SVG: an <svg> root, at least one real path/shape
 * element, and NO raster embed of any kind (<image>, data: URI).
 */
export function inspectTracedSvg(svg: string): TracedSvgInspection {
  const hasRasterEmbed = /<image[\s>]/i.test(svg) || /data:/i.test(svg);
  const shapes = svg.match(SHAPE_RE) ?? [];
  const pathCount = shapes.filter((s) => /^<path/i.test(s)).length;
  const ok = /<svg[\s>]/.test(svg) && shapes.length > 0 && !hasRasterEmbed;
  return { ok, pathCount, shapeCount: shapes.length, hasRasterEmbed };
}

/* ── The trace itself ───────────────────────────────────────────────── */

/**
 * Trace a logo raster buffer into a true SVG string. Throws when the
 * buffer is not a traceable image or when the result would not be an
 * honest vector file (see inspectTracedSvg) — the caller turns that
 * into an honest error, never a fake SVG.
 */
export async function traceLogoRasterToSvg(buffer: Buffer): Promise<string> {
  if (!buffer || buffer.length === 0) throw new Error("empty logo image");
  if (buffer.length > LOGO_SVG_MAX_BYTES) throw new Error("logo image too large to trace");
  const raw = await vectorize(buffer, {
    colorMode: ColorMode.Color,
    hierarchical: Hierarchical.Stacked,
    mode: PathSimplifyMode.Spline,
    filterSpeckle: 4,
    colorPrecision: 6,
    layerDifference: 16,
    cornerThreshold: 60,
    lengthThreshold: 5,
    maxIterations: 10,
    spliceThreshold: 45,
    pathPrecision: 2,
  });
  /* The tracer stamps an XML comment naming its library into the
     file. User-facing files stay free of library names — strip all
     XML comments; the shapes are untouched. */
  const svg = raw.replace(/<!--[\s\S]*?-->/g, "").trim();
  const inspection = inspectTracedSvg(svg);
  if (!inspection.ok) {
    throw new Error(
      inspection.hasRasterEmbed
        ? "trace produced a raster embed — refusing to serve it as an SVG"
        : "trace produced no vector shapes",
    );
  }
  return svg;
}
