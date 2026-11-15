/* ─── Media Import bench in-world (Stack-50 world-tools,
   census item 6) ──────────────────────────────────────────
   The Media Importer native at the My Studio board, beside
   the Auto-Clipper desk whose ingest it shares a rail
   family with — the /import page's own flow on its own
   rails:

     POST /api/media-import { url, format, rightsConfirmed }
          → { jobId, creditsRemaining }
     GET  /api/media-import/:id → the import job

   The clipper's in-World ingest pulls a link in for
   CLIPPING only; this bench is the library door the census
   found missing — the finished file lands in the member's
   library and flows into the hub project, exactly as the
   page's import does.

   - The price is NEVER retyped here. The server charges
     200 — the figure the page's own CREDIT_COST states and
     its button names. The registry carries no media-import
     row, so the bench passes that exact page figure as
     overrideCost to confirmedFetch: the member confirms
     precisely what the server charges before anything is
     sent, and declining sends no request. A 402 carries
     the page's own out-of-Bucs state; a failed job refunds
     server-side, in the page's own words.
   - The rights framing is the page's, verbatim and up
     front: only your own content, backups, client work or
     royalty-free material — and the per-import rights
     confirmation is required before the button arms, the
     page's exact gate (the server enforces it too).
   - The job is server-owned and polls at the page's own
     3-second cadence with the page's plain read; closing
     the panel loses nothing.

   Copy: the bench renders the page's own importPage.*
   catalog strings throughout; only the desk's title lines
   are new, under worldMediaImportBench.* (English-verbatim
   in the other nine catalogs, UNREVIEWED — the house
   convention). */
import { getCreditCost } from "@/lib/credit-costs";

export const WORLD_IMPORT_PATH = "/api/media-import";

export function worldImportJobPath(jobId: string): string {
  return `/api/media-import/${jobId}`;
}

/** The import's price — the server's charge, stated by the
 *  /import page's own CREDIT_COST and named on its button.
 *  The registry carries no row for this rail (pinned by the
 *  seam test), so the bench confirms exactly this figure
 *  via overrideCost; no registry entry was invented and no
 *  price changed. */
export const WORLD_IMPORT_COST = 200;

/** The confirmation's feature name for the import. */
export const WORLD_IMPORT_FEATURE = "Media Import";

/** The page's poll cadence for the server-owned job. */
export const WORLD_IMPORT_POLL_MS = 3000;

/** The page's own supported-sources list, rendered through
 *  its worksWith line. */
export const WORLD_IMPORT_PLATFORMS = [
  "YouTube", "SoundCloud", "TikTok", "Instagram", "X", "Vimeo",
] as const;

export type WorldImportFormat = "video" | "audio";
export type WorldImportStatus =
  | "idle" | "starting" | "queued" | "processing" | "done" | "failed";

export interface WorldImportJob {
  jobId: string | null;
  status: string | null;
  title: string | null;
  mediaType: "video" | "audio" | null;
  format: string | null;
  outputUrl: string | null;
  fileSize: number | null;
  error: string | null;
  creditsRemaining: number | null;
  creditsUsed: number | null;
}

/** The page's link gate: an http(s) URL with a dot in it. */
export function importUrlLooksValid(url: string): boolean {
  return /^https?:\/\/.+\..+/.test(url.trim());
}

/** Whether the job is still in flight (the page's busy
 *  set: starting, queued, processing). */
export function isImportBusy(status: WorldImportStatus): boolean {
  return status === "starting" || status === "queued" || status === "processing";
}

/** A job answer (start or poll) in the page's shape,
 *  defended field by field — missing figures read as null,
 *  never invented. */
export function parseImportJob(data: unknown): WorldImportJob {
  const d = (data ?? {}) as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const str = (v: unknown): string | null =>
    typeof v === "string" && v ? v : null;
  return {
    jobId: str(d.jobId),
    status: str(d.status),
    title: str(d.title),
    mediaType: d.mediaType === "video" || d.mediaType === "audio" ? d.mediaType : null,
    format: str(d.format),
    outputUrl: str(d.outputUrl),
    fileSize: num(d.fileSize),
    error: str(d.error),
    creditsRemaining: num(d.creditsRemaining),
    creditsUsed: num(d.creditsUsed),
  };
}

/** The start request body — the page's exact payload. */
export function buildImportBody(args: {
  url: string;
  format: WorldImportFormat;
  rightsConfirmed: boolean;
}): { url: string; format: WorldImportFormat; rightsConfirmed: boolean } {
  return {
    url: args.url.trim(),
    format: args.format,
    rightsConfirmed: args.rightsConfirmed,
  };
}

/** The page's byte-size line, through its own catalog keys. */
export function formatImportBytes(
  n: number | null | undefined,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  if (n == null || !Number.isFinite(n)) return "";
  if (n < 1024 * 1024) return t("importPage.kbSize", { size: (n / 1024).toFixed(0) });
  return t("importPage.mbSize", { size: (n / 1024 / 1024).toFixed(1) });
}

/** The registry check the seam's header states: this rail
 *  has no registry row, which is why the confirmed figure
 *  rides overrideCost. Exported for the pin. */
export function importRegistryRow(): { cost: number; feature: string } | null {
  return getCreditCost(WORLD_IMPORT_PATH);
}
