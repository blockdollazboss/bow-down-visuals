import { Router } from "express";
import express from "express";
import { randomUUID } from "crypto";
import { requireAuth } from "../middlewares/require-auth";
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../lib/objectStorage";

const router = Router();

router.post(
  "/upload-watermark",
  requireAuth,
  express.raw({ type: () => true, limit: "5mb" }),
  async (req, res) => {
    try {
      const buffer = req.body as Buffer;
      if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
        res.status(400).json({ error: "No valid image data received" });
        return;
      }

      const ct = (req.headers["content-type"] ?? "image/png").toLowerCase();
      const ext = ct.includes("jpeg") || ct.includes("jpg") ? "jpg"
        : ct.includes("webp") ? "webp"
        : "png";
      const contentType = `image/${ext === "jpg" ? "jpeg" : ext}`;

      /* R2/Supabase storage layer (the Replit sidecar at 127.0.0.1:1106
         does not exist on Render): upload via the shared helper, which
         writes to R2 when configured and Supabase Storage otherwise,
         then mint a fresh signed URL from the stable ref. When neither
         store is configured the helper throws and the catch answers the
         honest house 500 below — never a doomed sidecar call. */
      const objectName = `watermarks/${randomUUID()}.${ext}`;
      const ref = await uploadMediaToSupabaseStorage(objectName, buffer, contentType);
      const url = await refreshSupabaseStorageUrl(ref);
      req.log.info({ objectName, bytes: buffer.length }, "[upload-watermark] saved");
      res.json({ url });
    } catch (err) {
      req.log.error({ err }, "[upload-watermark] failed");
      res.status(500).json({ error: "Upload failed" });
    }
  },
);

export default router;
