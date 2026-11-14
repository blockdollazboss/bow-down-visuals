/**
 * Auto-Clipper — found-source confirmation feed (Step 1).
 *
 * POST /api/auto-clipper/resolve { kind, query }
 *
 * Resolves a pasted Twitch/YouTube link — or, Twitch only, a bare
 * creator name (→ that channel's latest VOD) — to the concrete source
 * the member confirms on the found-source card BEFORE any scan charge.
 * Read-only metadata work: nothing is downloaded, nothing is charged.
 *
 * Answers 200 { source: ClipperSource }, or an honest error status
 * from the resolver (400 bad query/host, 404 nothing found, 502 the
 * platform read failed). Resolution never guesses a source.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/require-auth";
import {
  resolveClipperSource,
  ClipperResolveError,
  type YtDlpRunner,
} from "../../lib/clipper-ingest";
import { logger } from "../../lib/logger";

const resolveSchema = z.object({
  kind: z.enum(["twitch", "youtube"]),
  query: z.string().min(1, "Paste a link or type a creator name.").max(2048),
});

/** Build the router around an injectable yt-dlp runner (tests fake it). */
export function createClipperResolveRouter(runner?: YtDlpRunner): Router {
  const router = Router();

  router.post("/auto-clipper/resolve", requireAuth, async (req, res) => {
    const parsed = resolveSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "INVALID_REQUEST",
        message: parsed.error.issues[0]?.message ?? "Invalid resolve request.",
      });
      return;
    }
    try {
      const source = await resolveClipperSource(parsed.data, runner);
      res.json({ source });
    } catch (err) {
      if (err instanceof ClipperResolveError) {
        res.status(err.status).json({ error: err.code, message: err.message });
        return;
      }
      logger.warn({ err }, "[auto-clipper] resolve failed unexpectedly");
      res.status(500).json({ error: "RESOLUTION_FAILED", message: "Something went wrong looking that up — try again." });
    }
  });

  return router;
}

export default createClipperResolveRouter();
