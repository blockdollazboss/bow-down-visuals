import { fetchPublicUrl } from "../lib/safe-fetch";
import { Router, type Request, type Response, type NextFunction } from "express";
import { createHash } from "crypto";
import { getOpenAI, getPlainTranscribeModel } from "../lib/ai-clients";
import {
  splitAudioIntoChunks,
  transcribeAudioPlainChunked,
  transcribeAudioTimedChunked,
} from "../lib/transcription-chunking";
import { toFile } from "openai";
import multer from "multer";
import { requireAuth } from "../middlewares/require-auth";
import { freeAiLimiter } from "../lib/rate-limit";
import {
  chargeCredits,
  refundCredits,
  voidChargeIdempotencyKey,
  OutOfCreditsError,
  LedgerWriteError,
  buildChargeIdempotencyKey,
} from "../lib/credits";
import {
  probeAudioDurationSeconds,
  transcribeCreditCost,
} from "../lib/transcription-pricing";

const router = Router();

/* Charged server-side. Until the owner's 2026-10-14 ruling both routes
   called the paid transcription models for free; from then until the
   2026-11-02 length-pricing ruling (by delegation) the price was a
   flat 100 Visual Bucs at any length. The price is now length-based —
   100 VB up to 5 minutes, +20 VB per additional minute rounded up —
   computed by lib/transcription-pricing.ts from a duration the SERVER
   measures on the actual audio bytes with ffprobe before charging
   (see that file's header for the trustworthy-source reasoning and
   the flat-base fallback when a duration cannot be measured). The
   frontend registry records the 100 VB base as the fallback/default
   for these endpoints, per its dynamic-cost convention. */

/**
 * Charge the length-based transcription price before the paid
 * provider call. Returns the balance after the charge AND the
 * idempotency key the charge landed under (the refund path needs it
 * to void the key — see refundTranscription), or null after sending
 * the standard error response (402 out_of_credits / 500 ledger) —
 * the caller must return immediately on null. The idempotency key is
 * stable per (user, endpoint, request-intent): a double-tap or retry
 * of the same transcription can't double-charge.
 */
async function chargeForTranscription(
  req: Request,
  res: Response,
  scope: "transcribe" | "transcribe-url",
  clientKey: unknown,
  intent: unknown,
  cost: number,
): Promise<{ creditsAfter: number; idempotencyKey: string } | null> {
  /* Balance fast-fail on the middleware balance (skipped in dev, the
     thumbnail-generator pattern); chargeCredits re-reads fresh and is
     authoritative. */
  const isDev = process.env["NODE_ENV"] === "development";
  if (!isDev && (req.userCredits ?? 0) < cost) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You are out of Visual Bucs. Buy more Visual Bucs to keep creating.",
      required: cost,
    });
    return null;
  }
  const idempotencyKey = buildChargeIdempotencyKey(scope, req.userId!, clientKey, intent);
  try {
    const creditsAfter = await chargeCredits(req.userId!, cost, {
      action: scope === "transcribe" ? "Transcribe Audio" : "Transcribe",
    }, { idempotencyKey });
    return { creditsAfter, idempotencyKey };
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You are out of Visual Bucs. Buy more Visual Bucs to keep creating.",
        required: cost,
      });
      return null;
    }
    if (err instanceof LedgerWriteError) {
      res.status(500).json({ error: "ledger_write_failed", message: "Credit ledger write failed — no Visual Bucs were charged. Please try again." });
      return null;
    }
    throw err;
  }
}

/**
 * Refund a transcription charge after a provider-side failure, then
 * void the charge's idempotency key (the avatar-presenter / mastering
 * pattern): refundCredits alone leaves the key standing over refunded
 * money, so a retry of the same transcription would be suppressed as
 * a replay and delivered FREE. Voiding only once the refund has
 * landed keeps an unrefunded charge's key standing, so a retry after
 * a FAILED refund is still funded by the charge that stands. One fix
 * site covers both rails — /transcribe and /transcribe-url share
 * this helper.
 */
async function refundTranscription(
  req: Request,
  cost: number,
  idempotencyKey?: string | null,
): Promise<void> {
  try {
    await refundCredits(req.userId!, cost, {
      action: "Transcribe — Refund (transcription failed)",
    });
    if (idempotencyKey) await voidChargeIdempotencyKey(idempotencyKey);
  } catch {
    /* The refund itself failed — the charge stands, its key stays
       landed, and the caller's failure response stays honest. */
  }
}

/**
 * Measure the audio's duration server-side and price it. A null
 * probe result prices at the flat base (the documented fallback in
 * lib/transcription-pricing.ts) and is logged, never hidden.
 */
async function priceTranscription(
  req: Request,
  buffer: Buffer,
  filename: string | undefined,
): Promise<{ cost: number; durationSeconds: number | null }> {
  const durationSeconds = await probeAudioDurationSeconds(buffer, filename);
  if (durationSeconds === null) {
    req.log.warn(
      "transcription duration probe failed — charging the flat base price",
    );
  }
  return { cost: transcribeCreditCost(durationSeconds), durationSeconds };
}

/**
 * The provider's hard per-request file-size limit. Files over it are
 * no longer rejected: lib/transcription-chunking splits them into
 * chunks under this limit, transcribes the chunks in order, and
 * stitches the results back together (auto-chunking). The ceiling
 * below is only the memory-safety bound on what one request may
 * carry at all — far above any real song.
 */
const TRANSCRIBE_UPLOAD_MAX_BYTES = 200 * 1024 * 1024; // 200 MB request ceiling

/**
 * Bound one provider call so a slow/stalled transcription never hangs
 * the request forever. Chunked transcriptions make one such call per
 * chunk, sequentially. The frontend uses a slightly longer timeout so
 * this server-side error (with its clearer message) wins the race.
 */
const WHISPER_TIMEOUT_MS = 240_000; // 4 minutes

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    /timed out|timeout|aborted/i.test(err.message)
  );
}

function timeoutResponse(res: Response) {
  res.status(504).json({
    error: "TRANSCRIBE_TIMEOUT",
    message:
      "Transcription took too long. Please try again, or paste your lyrics manually.",
  });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TRANSCRIBE_UPLOAD_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("audio/") || file.mimetype.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Only audio files are allowed"));
    }
  },
});

router.post("/transcribe", requireAuth, freeAiLimiter, upload.single("audio"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No audio file provided" });
    return;
  }
  /* Price from the server-measured duration, then charge before the
     paid provider call. The request-intent is the uploaded file
     itself (bytes hash), so a retry of the same upload can't
     double-charge. */
  const fileHash = createHash("sha256").update(req.file.buffer).digest("hex");
  const { cost } = await priceTranscription(req, req.file.buffer, req.file.originalname);
  const charge = await chargeForTranscription(
    req,
    res,
    "transcribe",
    (req.body as { idempotencyKey?: unknown } | undefined)?.idempotencyKey,
    { fileHash, name: req.file.originalname ?? "" },
    cost,
  );
  if (charge === null) return; // error response already sent
  const creditsAfter = charge.creditsAfter;
  try {
    /* Plain text only — this route returns just the transcript, so it
       runs on the plain-transcription model (gpt-transcribe). Files
       over the provider's per-request limit are auto-chunked by
       lib/transcription-chunking: split under the limit, one plain
       call per chunk in order, texts joined. The /transcribe-url
       route below uses the timed seam (lib/transcription.ts): its
       clients align captions to the word timestamps it returns. */
    const transcript = await transcribeAudioPlainChunked(
      { buffer: req.file.buffer, filename: req.file.originalname || "audio.mp3" },
      {
        split: splitAudioIntoChunks,
        transcribeOne: async ({ buffer, filename }) => {
          const audioFile = await toFile(buffer, filename, {
            type: req.file!.mimetype,
          });
          const transcription = await getOpenAI().audio.transcriptions.create(
            {
              file: audioFile,
              model: getPlainTranscribeModel(),
              response_format: "json",
            },
            { signal: AbortSignal.timeout(WHISPER_TIMEOUT_MS) },
          );
          return transcription.text;
        },
      },
    );
    res.json({ transcript, creditsRemaining: creditsAfter });
  } catch (err) {
    req.log.error({ err }, "Transcription failed");
    /* Provider failure after the charge — refund with a ledger trace
       and void the charge key so the retry charges fresh. */
    await refundTranscription(req, cost, charge.idempotencyKey);
    if (isTimeoutError(err)) {
      timeoutResponse(res);
      return;
    }
    res.status(500).json({ error: "Transcription failed" });
  }
});

/** Transcribe an already-uploaded audio file by URL (Supabase storage). */
router.post("/transcribe-url", requireAuth, freeAiLimiter, async (req, res) => {
  const { audioUrl, idempotencyKey: clientIdempotencyKey } = req.body as {
    audioUrl?: string;
    idempotencyKey?: unknown;
  };

  if (!audioUrl) {
    res.status(400).json({ error: "audioUrl is required" });
    return;
  }

  /* SSRF protection — only allow URLs from the project's Supabase storage */
  const supabaseUrl = process.env["SUPABASE_URL"] ?? "";
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(audioUrl);
  } catch {
    res.status(400).json({ error: "Invalid audio URL." });
    return;
  }

  /* W8-D03: fail CLOSED — an unset SUPABASE_URL used to skip the host
     check entirely, and a malformed one logged a warning and skipped
     it too. With no verifiable storage host, the request is refused
     with the same house copy as a host mismatch. */
  let allowedHost = "";
  try {
    allowedHost = supabaseUrl ? new URL(supabaseUrl).hostname : "";
  } catch {
    allowedHost = "";
  }
  if (!allowedHost || parsedUrl.hostname !== allowedHost) {
    res.status(400).json({ error: "Audio URL must be from your project storage." });
    return;
  }

  /* Tracks whether the charge landed, so the catch block refunds only
     failures that happen after it (fetch/size failures before the
     charge were never charged) — and the amount charged, since the
     length-based price varies per file. */
  let charged = false;
  let chargedCost = 0;
  let chargedKey: string | null = null;
  try {
    /* ── HEAD request: check Content-Length before downloading ──
       Size no longer rejects the song — files over the provider's
       per-request limit are auto-chunked after download (see the
       transcription call below). The HEAD check only enforces the
       request ceiling above, so an absurd file is refused before
       its bytes are pulled into memory. */
    // W8-D03: HEAD and download go through the house SSRF guard as
    // well as the host pin above — every redirect hop is re-validated
    // instead of followed blindly.
    const headRes = await fetchPublicUrl(audioUrl, {
      method: "HEAD",
      signal: AbortSignal.timeout(15_000),
    });
    const contentLength = headRes.headers.get("content-length");
    if (contentLength && Number(contentLength) > TRANSCRIBE_UPLOAD_MAX_BYTES) {
      const sizeMB = (Number(contentLength) / (1024 * 1024)).toFixed(1);
      res.status(413).json({
        error: "FILE_TOO_LARGE",
        message: `This song file is ${sizeMB} MB, which is beyond the largest file transcription can take. Please upload a smaller file or paste your lyrics manually.`,
      });
      return;
    }

    /* ── Download ── */
    const audioRes = await fetchPublicUrl(audioUrl, { signal: AbortSignal.timeout(90_000) });
    if (!audioRes.ok) {
      res.status(400).json({ error: `Could not fetch audio: HTTP ${audioRes.status}` });
      return;
    }

    const contentType = audioRes.headers.get("content-type") ?? "audio/mpeg";
    const buffer = Buffer.from(await audioRes.arrayBuffer());

    /* ── Ceiling guard (catches files where Content-Length was missing) ── */
    if (buffer.length > TRANSCRIBE_UPLOAD_MAX_BYTES) {
      const sizeMB = (buffer.length / (1024 * 1024)).toFixed(1);
      res.status(413).json({
        error: "FILE_TOO_LARGE",
        message: `This song file is ${sizeMB} MB, which is beyond the largest file transcription can take. Please upload a smaller file or paste your lyrics manually.`,
      });
      return;
    }

    /* ── Charge the length-based price — every free validation (SSRF,
       reachability, size) has passed and the downloaded bytes are in
       hand, so the duration is priced from the server-side probe of
       those bytes; the paid provider call is next. The
       request-intent is the audio URL, so a retry of the same
       transcription can't double-charge. ── */
    const fileName = parsedUrl.pathname.split("/").pop() ?? "audio.mp3";
    const { cost } = await priceTranscription(req, buffer, fileName);
    chargedCost = cost;
    const charge = await chargeForTranscription(
      req,
      res,
      "transcribe-url",
      clientIdempotencyKey,
      { audioUrl },
      cost,
    );
    if (charge === null) return; // error response already sent
    const creditsAfter = charge.creditsAfter;
    chargedKey = charge.idempotencyKey;
    charged = true;

    // Word-level timestamps (in addition to segment-level) give much
    // finer-grained timing than segment boundaries alone — segments can
    // span several seconds/several words, which is too coarse to track
    // sung vocals (melisma, held notes, word stretching) accurately.
    // Word timestamps let the client align each caption line to the
    // actual words being sung rather than the whole segment they fall
    // within. The timed seam returns exactly this shape — and for a
    // song over the provider's per-request size limit, the chunked
    // runner splits it, transcribes each chunk through that same seam,
    // and stitches the results with timestamps preserved, so a large
    // song transcribes whole instead of failing into the paste-your-
    // lyrics workaround. The price charged above is unchanged: it was
    // priced once from the whole file's duration, chunking adds no
    // further charge, and any chunk failure lands in the catch below
    // and refunds that charge in full.
    const transcription = await transcribeAudioTimedChunked({
      buffer,
      filename: decodeURIComponent(fileName),
      mimeType: contentType,
      /* Per-chunk budget, not one budget for the whole song: a large
         song is several provider calls in sequence, and each gets
         the same bound a single-pass call always had. */
      chunkTimeoutMs: WHISPER_TIMEOUT_MS,
    });

    res.json({
      transcript: transcription.text,
      segments: transcription.segments ?? null,
      words: transcription.words ?? null,
      duration: transcription.duration ?? null,
      language: transcription.language ?? null,
      creditsRemaining: creditsAfter,
    });
  } catch (err) {
    req.log.error({ err }, "URL transcription failed");
    /* Provider failure after the charge — refund with a ledger trace
       and void the charge key so the retry charges fresh. */
    if (charged) await refundTranscription(req, chargedCost, chargedKey);
    /* Admin-only lockdown (thrown by the charge): use the same shape
       the global error handler gives it, not a transcription 500. */
    if (err instanceof Error && err.name === "CreditsDisabledError") {
      res.status(403).json({
        error: "credits_disabled",
        message: "Credit spending is temporarily disabled. Please try again later.",
      });
      return;
    }
    const msg = err instanceof Error ? err.message : "Transcription failed";
    if (isTimeoutError(err)) {
      timeoutResponse(res);
      return;
    }
    /* A provider size rejection should be unreachable now that
       oversize songs are auto-chunked under the per-request limit —
       but if one ever surfaces, answer it cleanly rather than as a
       raw provider error. The charge was already refunded above. */
    if (msg.toLowerCase().includes("413") || msg.toLowerCase().includes("content size") || msg.toLowerCase().includes("too large")) {
      res.status(413).json({
        error: "FILE_TOO_LARGE",
        message: "This song file could not be transcribed. Please try again or paste your lyrics manually.",
      });
      return;
    }
    res.status(500).json({ error: "Could not transcribe song." });
  }
});

/** Turn multer upload errors into clean JSON the frontend can display. */
router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({
        error: "FILE_TOO_LARGE",
        message:
          "This song file is beyond the largest file transcription can take. Please upload a smaller file or paste your lyrics manually.",
      });
      return;
    }
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof Error && err.message === "Only audio files are allowed") {
    res.status(400).json({ error: err.message });
    return;
  }
  next(err);
});

export default router;
