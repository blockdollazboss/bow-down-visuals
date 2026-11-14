import { randomUUID } from "node:crypto";
import {
  isR2Configured,
  r2CreateMultipartUpload,
  r2GetPresignedPartUrl,
  r2ListParts,
  r2CompleteMultipartUpload,
  r2AbortMultipartUpload,
  type R2UploadedPart,
} from "./r2-client";
import { SUPABASE_CLIPS_BUCKET } from "./objectStorage";

/* ─── Auto-Clipper chunked upload (step 5) ──────────────────────────────
   The byte door for "Upload a video": a member's long file (a 3-hour
   720p VOD is 1–2 GB) cannot ride the 80 MB multer path, so it goes
   browser → R2 directly as a multipart upload — independently
   retriable parts, resumable across a dropped connection — and lands
   under an owner-scoped key in the clips bucket. Completing hands
   back the `r2://…` storage ref the scan submit (lib/clipper-scan)
   consumes verbatim for kind 'upload': the scan's fetch branch sends
   non-http refs through refreshSupabaseStorageUrl, which parses
   `r2://<bucket>/<objectPath>` and mints a presigned GET for exactly
   the R2 key this module builds (`<bucket>/<objectPath>`).

   Upload is FREE — no credit surface exists anywhere on this path;
   the scan is what charges, later, at submit.

   The R2 seam is an injectable client (ClipperUploadR2) so tests run
   against fakes only — no live R2 traffic in the suite. */

/** v1 upload ceiling (scope §2): 4 GiB — covers a 3-hour 720p VOD.
 *  Printed in the flow before an upload starts; enforced at init on
 *  the declared size AND at complete on the server's measured part
 *  sizes, so a client that lies at init still cannot land more. */
export const CLIPPER_UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;
export const CLIPPER_UPLOAD_MAX_LABEL = "4 GB";

/** Part size: the house multipart cut (lib/r2-storage's
 *  R2_MULTIPART_PART_BYTES) — 8 MiB keeps a 4 GiB upload at 512 parts,
 *  far under the S3 10,000-part limit, and each part is cheap to
 *  retry alone. */
export const CLIPPER_UPLOAD_PART_BYTES = 8 * 1024 * 1024;
export const CLIPPER_UPLOAD_MAX_PARTS = Math.ceil(
  CLIPPER_UPLOAD_MAX_BYTES / CLIPPER_UPLOAD_PART_BYTES,
);

/** The injectable R2 seam — the subset of lib/r2-client this rail
 *  needs, shaped so a fake is a plain object of async functions. */
export interface ClipperUploadR2 {
  isConfigured(): boolean;
  createMultipartUpload(key: string, contentType: string): Promise<string>;
  getPresignedPartUrl(key: string, uploadId: string, partNumber: number): Promise<string>;
  listParts(key: string, uploadId: string): Promise<R2UploadedPart[]>;
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<string>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
}

export const defaultClipperUploadR2: ClipperUploadR2 = {
  isConfigured: () => isR2Configured(),
  createMultipartUpload: (key, contentType) => r2CreateMultipartUpload(key, contentType),
  getPresignedPartUrl: (key, uploadId, partNumber) =>
    r2GetPresignedPartUrl(key, uploadId, partNumber),
  listParts: (key, uploadId) => r2ListParts(key, uploadId),
  completeMultipartUpload: (key, uploadId, parts) =>
    r2CompleteMultipartUpload(key, uploadId, parts),
  abortMultipartUpload: (key, uploadId) => r2AbortMultipartUpload(key, uploadId),
};

/* ── Keys, ownership, and the storage ref ──────────────────────────────
   Keys are minted SERVER-side at init — the client names a file, never
   a key — under `<bucket>/auto-clipper/<userId>/<uuid>/<fileName>`.
   Every later door (part-url / parts / complete / abort) re-checks the
   presented key against the caller's own prefix: a member can never
   operate on another member's upload, however they learned its id. */

export function clipperUploadOwnerPrefix(userId: string): string {
  return `${SUPABASE_CLIPS_BUCKET}/auto-clipper/${userId}/`;
}

export function sanitizeClipperFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : "video";
}

export function buildClipperUploadKey(userId: string, fileName: string): string {
  return `${clipperUploadOwnerPrefix(userId)}${randomUUID()}/${sanitizeClipperFileName(fileName)}`;
}

export function isClipperUploadKeyOwnedBy(key: string, userId: string): boolean {
  if (!key || key.includes("..") || key.startsWith("/")) return false;
  return key.startsWith(clipperUploadOwnerPrefix(userId));
}

/** The ref the scan submit stores and later fetches through:
 *  `r2://<bucket>/<objectPath>` — parseSupabaseStorageRefBucketed
 *  resolves it back to exactly `key` via r2KeyForBucket. */
export function clipperStorageRefForKey(key: string): string {
  return `r2://${key}`;
}

/** S3 "the upload is already gone" — aborting an upload that was
 *  already aborted/completed/expired is a success, not an error
 *  (abort is idempotent by design). */
export function isNoSuchUploadError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  const code = (err as { code?: unknown } | null)?.code;
  return (
    (typeof name === "string" && name.includes("NoSuchUpload")) ||
    (typeof code === "string" && code.includes("NoSuchUpload"))
  );
}
