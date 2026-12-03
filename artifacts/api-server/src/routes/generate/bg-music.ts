import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/require-auth";
import {
  chargeCredits,
  refundCredits,
  refundCreditsGuaranteed,
  OutOfCreditsError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";
import { generateMusicAudioInProcess } from "../../lib/music-audio-self-call";

/* CA-1 replay note (CA-KEY wording pattern). */
const BG_MUSIC_REPLAY_NOTE =
  "This is the background music you already made for this request — change the mood, genre, or length for a fresh one.";

const router = Router();

/* ─── AI background music ───
   Generates royalty-free background music for videos.
   Specify mood, genre, and duration. Uses the music generation pipeline
   with instrumental-only output optimized for background use.
   400 Visual Bucs. */

const BG_MUSIC_COST = Number(process.env["BG_MUSIC_CREDITS"]) || 400;

const bgMusicSchema = z.object({
  mood: z.string().trim().min(1).max(100),
  genre: z.string().trim().max(100).optional().default("ambient"),
  /** Duration in seconds (15-180) */
  durationSec: z.number().int().min(15).max(180).optional().default(60),
  /** Energy level 1-10 */
  energy: z.number().int().min(1).max(10).optional().default(5),
});

const MOOD_PRESETS = [
  { id: "upbeat", label: "Upbeat", genre: "pop", energy: 8 },
  { id: "chill", label: "Chill", genre: "lo-fi", energy: 3 },
  { id: "epic", label: "Epic", genre: "cinematic", energy: 9 },
  { id: "corporate", label: "Corporate", genre: "ambient", energy: 5 },
  { id: "emotional", label: "Emotional", genre: "piano", energy: 4 },
  { id: "energetic", label: "Energetic", genre: "electronic", energy: 8 },
] as const;

router.get("/bg-music-presets", requireAuth, (_req, res) => {
  res.json({ presets: MOOD_PRESETS });
});

router.post("/bg-music", requireAuth, async (req, res) => {
  const parsed = bgMusicSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }

  /* CA-1: server-derived key + stored-result pre-check BEFORE funding. */
  const idempotencyKey = buildChargeIdempotencyKey(
    "bg-music", req.userId!, undefined, parsed.data,
  );
  const stored = await findStoredGenerationResult("bg-music", idempotencyKey, req.userId!);
  if (stored) {
    res.json({ ...stored, replayed: true, replayNote: BG_MUSIC_REPLAY_NOTE });
    return;
  }

  const currentCredits = req.userCredits ?? 0;
  if (currentCredits < BG_MUSIC_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating.",
    });
    return;
  }

  let creditsAfter: number;
  try {
    creditsAfter = await chargeCredits(req.userId!, BG_MUSIC_COST, {
      action: "Background Music",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({ error: "out_of_credits", message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating." });
      return;
    }
    throw err;
  }

  try {
    // Build a music generation prompt optimized for background use
    const { mood, genre, durationSec, energy } = parsed.data;
    const musicPrompt =
      `Instrumental background music, ${genre} style, ${mood} mood. ` +
      `Energy level ${energy}/10. No vocals, no lyrics. ` +
      `Designed to sit under dialogue/narration. ${durationSec} seconds. ` +
      `Royalty-free, clean mix with space for voiceover.`;

    /* W2-32: the music rail runs IN-PROCESS (lib/music-audio-self-call)
       — the old self-HTTP call defaulted to localhost:3001, a port this
       server never listens on, so it failed every call with
       API_BASE_URL unset. The rail's own charge/refund machinery runs
       exactly as the operator path runs it; a rail failure throws into
       the refund path below, unchanged. */
    const { url } = await generateMusicAudioInProcess(req.userId!, {
      prompt: musicPrompt,
      instrumental: true,
      durationSec,
    });

    const resultBody = {
      url,
      mood,
      genre,
      durationSec,
      creditsRemaining: creditsAfter,
    };
    await storeGenerationResult("bg-music", idempotencyKey, req.userId!, resultBody);
    res.json(resultBody);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Background music generation failed.";
    req.log.error({ err }, "[bg-music] failed");
    /* CA-1: a landed refund VOIDS the key so the retry charges fresh. */
    await refundCreditsGuaranteed(req.userId!, BG_MUSIC_COST, {
      action: "Background Music — Refund",
    }, { idempotencyKey: idempotencyKey });
    res.status(500).json({ error: "Background music generation failed." });
  }
});

export default router;
