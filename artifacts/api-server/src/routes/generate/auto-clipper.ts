import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/require-auth";
import { publicApiLimiter } from "../../lib/rate-limit";
import { logger } from "../../lib/logger";
import {
  OutOfCreditsError,
  LedgerWriteError,
} from "../../lib/credits";
import {
  submitAutoClipperScan,
  getAutoClipperScan,
  listAutoClipperScans,
  findInAutoClipperScan,
  autoClipperScanPriceVb,
  type AutoClipperScanRecord,
} from "../../lib/clipper-scan";

/* ─── Auto-Clipper — scan endpoints (steps 2 + 3) ───────────────────────
   POST /api/auto-clipper/scans        submit a long scan (charged,
                                        durable background job)
   GET  /api/auto-clipper/scans/:id    one scan: status, stage,
                                        moments, source credit
   GET  /api/auto-clipper/scans        the member's scans
   POST /api/auto-clipper/scans/:id/find
                                        Quick Find (step 3): describe
                                        a moment, search the finished
                                        scan's stored transcript —
                                        FREE, unlimited re-asks

   The scan itself — stages, windowed scoring, energy merge, the
   exactly-once refunds — lives in lib/clipper-scan.ts, and so does
   the find (windowed direction search + transcript confirmation).
   Source RESOLUTION (paste a link / name a creator → the found
   source) is step 1's surface and is NOT here: this rail accepts
   step 1's already-resolved source object. */

const router = Router();

const sourceSchema = z.object({
  kind: z.enum(["twitch", "youtube", "upload", "bdv-live"]),
  sourceUrl: z.string().max(2000).nullable(),
  title: z.string().min(1).max(500),
  creatorName: z.string().max(200).nullable(),
  durationSec: z.number().positive(),
  storageRef: z.string().max(2000).optional(),
  /* Step 8: for kind 'bdv-live', the live_streams id of the
     member's own broadcast — the room bridge's key. Optional:
     a broadcast submitted without it scans words + energy only. */
  liveStreamId: z.string().max(200).optional(),
});

const submitSchema = z.object({
  source: sourceSchema,
  direction: z
    .object({
      vibe: z.string().max(40).optional(),
      text: z.string().max(500).optional(),
    })
    .optional(),
});

function scanView(record: AutoClipperScanRecord) {
  return {
    id: record.id,
    status: record.status,
    stage: record.stage,
    progress: record.progress,
    source: {
      kind: record.sourceKind,
      sourceUrl: record.sourceUrl,
      title: record.sourceTitle,
      creatorName: record.sourceCreator,
      durationSec: record.durationSec,
    },
    credit: record.credit,
    moments: record.moments,
    priceVb: record.priceVb,
    creditsRefunded: record.creditsRefunded,
    error: record.error,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/* POST /api/auto-clipper/scans — reserve the scan price (300 VB for
   the first hour + 150 per additional started hour — the scope §4
   recommendation the owner approved proceeding on; the one helper
   in lib/clipper-scan.ts is the charge's source), create the scan
   row + durable job, and answer with the scan id + the price
   charged. The job refunds in full on failure OR on an empty find. */
router.post(
  "/auto-clipper/scans",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = submitSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid scan request.",
        details: parsed.error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      });
      return;
    }
    const { source, direction } = parsed.data;
    if ((source.kind === "twitch" || source.kind === "youtube") && !source.sourceUrl) {
      res.status(400).json({ error: "A link source needs its sourceUrl." });
      return;
    }
    if ((source.kind === "upload" || source.kind === "bdv-live") && !source.storageRef && !source.sourceUrl) {
      res.status(400).json({ error: "An uploaded or broadcast source needs its storageRef." });
      return;
    }

    const priceVb = autoClipperScanPriceVb(source.durationSec);
    const balance = req.userCredits ?? 0;
    if (balance < priceVb) {
      res.status(402).json({
        error: "out_of_credits",
        message: `Scanning this source costs ${priceVb} Visual Bucs — top up to continue.`,
      });
      return;
    }

    try {
      const result = await submitAutoClipperScan(req.userId!, source, direction ?? {});
      res.status(202).json({
        scanId: result.scan.id,
        status: result.scan.status,
        stage: result.scan.stage,
        priceVb: result.priceVb,
        creditsCharged: result.priceVb,
        creditsRemaining: result.creditsRemaining,
        ...(result.replayed ? { replayed: true } : {}),
      });
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: "You're out of Visual Bucs — top up to scan a stream.",
        });
        return;
      }
      if (err instanceof LedgerWriteError) {
        res.status(500).json({ error: "Could not record the Visual Buc charge. Please try again." });
        return;
      }
      logger.error({ err }, "[auto-clipper] scan submit failed");
      res.status(500).json({ error: "Could not start the scan. Please try again." });
    }
  },
);

/* GET /api/auto-clipper/scans/:id — owner-scoped status read. A
   non-terminal job found only in the durable store is rehydrated
   (and its worker resumed) by this read. */
router.get("/auto-clipper/scans/:id", requireAuth, async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0]! : req.params.id!;
  const record = await getAutoClipperScan(id, req.userId!);
  if (!record) {
    res.status(404).json({ error: "Scan not found" });
    return;
  }
  res.json(scanView(record));
});

/* GET /api/auto-clipper/scans — the member's scans, newest first. */
router.get("/auto-clipper/scans", requireAuth, async (req: Request, res: Response) => {
  const records = await listAutoClipperScans(req.userId!);
  res.json({ scans: records.map(scanView) });
});

const findSchema = z.object({
  description: z.string().trim().min(1).max(500),
});

/* POST /api/auto-clipper/scans/:id/find — Quick Find (step 3).
   FREE: there is deliberately no credits import on this path — a
   re-ask reads the scan's already-paid-for persisted transcript
   and never charges, refunds, or re-transcribes, however many
   times the member asks. Only a completed scan can be searched:
   'ready' and 'empty' both answer (an empty scan's find honestly
   reports not-found); a still-running scan is a 409, a failed
   scan its own honest error state, and another member's scan the
   same 404 the reads give. Matches come back in the scan's moment
   shape; zero confirmed matches is 200 + matches: [] +
   notFound: true — "not in this one", never an invented window.
   The scan's stored moments are untouched; the page merges. */
router.post(
  "/auto-clipper/scans/:id/find",
  requireAuth,
  publicApiLimiter,
  async (req: Request, res: Response) => {
    const parsed = findSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Describe the moment you're looking for.",
        details: parsed.error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      });
      return;
    }
    const id = Array.isArray(req.params.id) ? req.params.id[0]! : req.params.id!;
    try {
      const outcome = await findInAutoClipperScan(id, req.userId!, parsed.data.description);
      switch (outcome.kind) {
        case "missing":
          res.status(404).json({ error: "Scan not found" });
          return;
        case "running":
          res.status(409).json({
            error: "This scan is still running — you can search it as soon as it finishes.",
            status: "running",
            stage: outcome.stage,
          });
          return;
        case "failed":
          res.status(409).json({
            error: "This scan didn't finish, so there's nothing to search in it.",
            status: "failed",
            ...(outcome.error ? { scanError: outcome.error } : {}),
          });
          return;
        case "ok":
          res.json({ matches: outcome.matches, notFound: outcome.matches.length === 0 });
          return;
      }
    } catch (err) {
      logger.error({ err, scanId: id }, "[auto-clipper] quick find failed");
      res.status(500).json({ error: "The moment search couldn't run just now — try again in a bit." });
    }
  },
);

export default router;
