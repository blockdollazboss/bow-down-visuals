import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/require-auth";
import { publicApiLimiter } from "../../lib/rate-limit";
import { logger } from "../../lib/logger";
import {
  CLIPPER_UPLOAD_MAX_BYTES,
  CLIPPER_UPLOAD_MAX_LABEL,
  CLIPPER_UPLOAD_MAX_PARTS,
  CLIPPER_UPLOAD_PART_BYTES,
  buildClipperUploadKey,
  clipperStorageRefForKey,
  defaultClipperUploadR2,
  isClipperUploadKeyOwnedBy,
  isNoSuchUploadError,
  type ClipperUploadR2,
} from "../../lib/clipper-upload";

/* ─── Auto-Clipper — chunked resumable upload (step 5) ────────────────
   POST /api/auto-clipper/uploads/init     { fileName, sizeBytes,
                                             contentType }
                                           → { uploadId, key, partSizeBytes }
   POST /api/auto-clipper/uploads/part-url { uploadId, key, partNumber }
                                           → { url }   (presigned PUT)
   GET  /api/auto-clipper/uploads/parts?key&uploadId
                                           → { parts } (the server's own
                                             part list — resume reconciles
                                             against this, never hope)
   POST /api/auto-clipper/uploads/complete { uploadId, key, parts }
                                           → { storageRef } — exactly the
                                             ref the scan submit consumes
                                             as source.storageRef for
                                             kind 'upload'
   POST /api/auto-clipper/uploads/abort    { uploadId, key } → { ok: true }

   Part upload is PRESIGNED (the house r2-client pattern): the browser
   PUTs each part straight to R2 with a signed URL; no bytes transit
   this server. Keys are minted at init under the caller's own
   `auto-clipper/<userId>/` prefix and every later door re-checks that
   prefix server-side. Upload is FREE — nothing on this path charges;
   the scan charges at submit (step 2), never here. */

const initSchema = z.object({
  fileName: z.string().min(1).max(500),
  sizeBytes: z.number().int().positive(),
  contentType: z.string().min(1).max(120).optional(),
});

const scopedSchema = z.object({
  uploadId: z.string().min(1).max(500),
  key: z.string().min(1).max(1000),
});

const partUrlSchema = scopedSchema.extend({
  partNumber: z.number().int().min(1).max(CLIPPER_UPLOAD_MAX_PARTS),
});

const completeSchema = scopedSchema.extend({
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(CLIPPER_UPLOAD_MAX_PARTS),
        etag: z.string().min(1).max(200),
      }),
    )
    .min(1)
    .max(CLIPPER_UPLOAD_MAX_PARTS),
});

/* S3 ETags come back quoted ("\"abc…\"") from some doors and bare from
   others; the VALUE is the identity, so reconciliation compares the
   unquoted form on both sides (the r2-upload door's rule). */
function normalizeEtag(etag: string): string {
  return etag.replace(/^"+|"+$/g, "");
}

function ceilingError(res: Response): void {
  res.status(413).json({
    error: `That file is larger than the ${CLIPPER_UPLOAD_MAX_LABEL} upload limit. Split it or export a smaller copy, then try again.`,
    maxBytes: CLIPPER_UPLOAD_MAX_BYTES,
  });
}

export function createClipperUploadRouter(r2: ClipperUploadR2 = defaultClipperUploadR2): Router {
  const router = Router();

  function r2Ready(res: Response): boolean {
    if (!r2.isConfigured()) {
      res.status(503).json({ error: "Upload storage is not configured right now." });
      return false;
    }
    return true;
  }

  function ownerKeyOr403(req: Request, res: Response, key: string): boolean {
    if (!isClipperUploadKeyOwnedBy(key, req.userId as string)) {
      res.status(403).json({ error: "That upload doesn't belong to your account." });
      return false;
    }
    return true;
  }

  router.post(
    "/auto-clipper/uploads/init",
    requireAuth,
    publicApiLimiter,
    async (req: Request, res: Response) => {
      try {
        if (!r2Ready(res)) return;
        const parsed = initSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: "fileName, a positive sizeBytes, and contentType are required." });
          return;
        }
        const { fileName, sizeBytes, contentType } = parsed.data;
        if (sizeBytes > CLIPPER_UPLOAD_MAX_BYTES) {
          ceilingError(res);
          return;
        }
        const key = buildClipperUploadKey(req.userId as string, fileName);
        const uploadId = await r2.createMultipartUpload(key, contentType ?? "application/octet-stream");
        res.json({ uploadId, key, partSizeBytes: CLIPPER_UPLOAD_PART_BYTES });
      } catch (err) {
        logger.error({ err }, "[auto-clipper] upload init failed");
        res.status(500).json({ error: "Could not start the upload. Please try again." });
      }
    },
  );

  router.post(
    "/auto-clipper/uploads/part-url",
    requireAuth,
    publicApiLimiter,
    async (req: Request, res: Response) => {
      try {
        if (!r2Ready(res)) return;
        const parsed = partUrlSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: "uploadId, key, and a valid partNumber are required." });
          return;
        }
        const { uploadId, key, partNumber } = parsed.data;
        if (!ownerKeyOr403(req, res, key)) return;
        const url = await r2.getPresignedPartUrl(key, uploadId, partNumber);
        res.json({ url });
      } catch (err) {
        logger.error({ err }, "[auto-clipper] upload part-url failed");
        res.status(500).json({ error: "Could not create a part upload URL. Please try again." });
      }
    },
  );

  /* The parts the server already holds — a resumed upload reconciles
     against this list (the house multipart rule), and it is also how a
     part whose ETag the browser couldn't read back gets its ETag. */
  router.get(
    "/auto-clipper/uploads/parts",
    requireAuth,
    publicApiLimiter,
    async (req: Request, res: Response) => {
      try {
        if (!r2Ready(res)) return;
        const key = String(req.query.key ?? "");
        const uploadId = String(req.query.uploadId ?? "");
        if (!key || !uploadId) {
          res.status(400).json({ error: "key and uploadId are required." });
          return;
        }
        if (!ownerKeyOr403(req, res, key)) return;
        const parts = await r2.listParts(key, uploadId);
        res.json({ parts });
      } catch (err) {
        if (isNoSuchUploadError(err)) {
          res.status(404).json({ error: "That upload session is no longer active — start the upload again." });
          return;
        }
        logger.error({ err }, "[auto-clipper] upload list-parts failed");
        res.status(500).json({ error: "Could not check the uploaded parts. Please try again." });
      }
    },
  );

  router.post(
    "/auto-clipper/uploads/complete",
    requireAuth,
    publicApiLimiter,
    async (req: Request, res: Response) => {
      try {
        if (!r2Ready(res)) return;
        const parsed = completeSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: "uploadId, key, and a non-empty parts list are required." });
          return;
        }
        const { uploadId, key, parts } = parsed.data;
        if (!ownerKeyOr403(req, res, key)) return;

        /* The client's part list is a claim, not the truth (the
           r2-upload door's C-09 rule): reconcile it against the
           server's own ListParts before completing — the submitted
           (partNumber, etag) set must match what R2 actually holds,
           exactly: nothing forged, nothing missing, nothing extra. */
        let serverParts;
        try {
          serverParts = await r2.listParts(key, uploadId);
        } catch (err) {
          if (isNoSuchUploadError(err)) {
            res.status(409).json({
              error: "That upload session is no longer active. Start the upload again.",
            });
            return;
          }
          throw err;
        }
        const serverByNumber = new Map(
          serverParts.map((p) => [p.partNumber, normalizeEtag(p.etag)]),
        );
        const matches =
          parts.length === serverParts.length &&
          parts.every((p) => serverByNumber.get(p.partNumber) === normalizeEtag(p.etag));
        if (!matches) {
          res.status(409).json({
            error:
              "The uploaded parts don't match what the server received. Resume the upload so it can reconcile, then try completing again.",
          });
          return;
        }
        /* The ceiling, measured on the server's sizes (post-
           reconciliation the submitted set IS the server set, so this
           is the true total — a client that understated sizeBytes at
           init still cannot land more than the ceiling). */
        const totalBytes = serverParts.reduce((sum, p) => sum + p.size, 0);
        if (totalBytes > CLIPPER_UPLOAD_MAX_BYTES) {
          ceilingError(res);
          return;
        }
        await r2.completeMultipartUpload(key, uploadId, parts);
        res.json({ storageRef: clipperStorageRefForKey(key) });
      } catch (err) {
        logger.error({ err }, "[auto-clipper] upload complete failed");
        res.status(500).json({ error: "Could not finish the upload. Please try again." });
      }
    },
  );

  router.post(
    "/auto-clipper/uploads/abort",
    requireAuth,
    publicApiLimiter,
    async (req: Request, res: Response) => {
      try {
        if (!r2Ready(res)) return;
        const parsed = scopedSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: "uploadId and key are required." });
          return;
        }
        const { uploadId, key } = parsed.data;
        if (!ownerKeyOr403(req, res, key)) return;
        try {
          await r2.abortMultipartUpload(key, uploadId);
        } catch (err) {
          /* Idempotent: aborting an upload that is already gone
             (aborted, completed, or expired) is a success. */
          if (!isNoSuchUploadError(err)) throw err;
        }
        res.json({ ok: true });
      } catch (err) {
        logger.error({ err }, "[auto-clipper] upload abort failed");
        res.status(500).json({ error: "Could not cancel the upload. Please try again." });
      }
    },
  );

  return router;
}

export default createClipperUploadRouter();
