import { fetchPublicUrl } from "../../lib/safe-fetch";
import { Router } from "express";
import { z } from "zod";
import { execFile } from "child_process";
import { promisify } from "util";
import { writeFile, readFile, unlink, mkdtemp } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { randomUUID } from "crypto";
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

/* CA-1 replay note (CA-KEY wording pattern). */
const AUDIO_DUCKING_REPLAY_NOTE =
  "This is the mix you already made for this request — change the tracks or settings for a fresh one.";
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";
import { buildDuckingMixFilter } from "./ducking-filter";

const router = Router();
const execFileAsync = promisify(execFile);

/* ─── Audio ducking (podcast/video narration parity) ───
   Mixes a narration track over background music, automatically ducking
   (lowering) the music whenever the voice is present via ffmpeg
   sidechaincompress. 150 Visual Bucs per mix. */

const DUCK_COST = Number(process.env["DUCK_AUDIO_CREDITS"]) || 150;

const duckSchema = z.object({
  voiceUrl: z.string().trim().min(1).max(2048),
  musicUrl: z.string().trim().min(1).max(2048),
  /** Attack time in ms — how fast the music ducks (default 200). */
  attackMs: z.number().min(20).max(2000).optional().default(200),
  /** Release time in ms — how fast the music returns (default 500). */
  releaseMs: z.number().min(50).max(3000).optional().default(500),
  /** Base music level multiplier before ducking (default 0.6). */
  musicLevel: z.number().min(0.1).max(1).optional().default(0.6),
  /** Sidechain threshold (Stack 5 #5 — the editor's payload shape sends its
   *  simple-terms mapping; previously threshold/ratio were hardcoded and
   *  any caller-supplied values were silently ignored). */
  threshold: z.number().min(0.005).max(0.2).optional(),
  /** Sidechain ratio 1..20. */
  ratio: z.number().min(1).max(20).optional(),
});

router.post("/duck-audio", requireAuth, async (req, res) => {
  const parsed = duckSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }

  /* CA-1: server-derived key + stored-result pre-check BEFORE funding. */
  const idempotencyKey = buildChargeIdempotencyKey(
    "audio-ducking", req.userId!, undefined, parsed.data,
  );
  const stored = await findStoredGenerationResult("audio-ducking", idempotencyKey, req.userId!);
  if (stored) {
    res.json({ ...stored, replayed: true, replayNote: AUDIO_DUCKING_REPLAY_NOTE });
    return;
  }

  const currentCredits = req.userCredits ?? 0;
  if (currentCredits < DUCK_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating.",
    });
    return;
  }

  let creditsAfter: number;
  try {
    creditsAfter = await chargeCredits(req.userId!, DUCK_COST, {
      action: "Audio Ducking",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({ error: "out_of_credits", message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating." });
      return;
    }
    throw err;
  }

  const workDir = await mkdtemp(join(tmpdir(), "duck-audio-"));
  const voicePath = join(workDir, "voice.mp3");
  const musicPath = join(workDir, "music.mp3");
  const outputPath = join(workDir, "mixed.mp3");

  try {
    const [voiceRes, musicRes] = await Promise.all([
      fetchPublicUrl(parsed.data.voiceUrl, { signal: AbortSignal.timeout(120_000) }),
      fetchPublicUrl(parsed.data.musicUrl, { signal: AbortSignal.timeout(120_000) }),
    ]);
    if (!voiceRes.ok) throw new Error("Could not download the narration audio.");
    if (!musicRes.ok) throw new Error("Could not download the background music.");
    await Promise.all([
      writeFile(voicePath, Buffer.from(await voiceRes.arrayBuffer())),
      writeFile(musicPath, Buffer.from(await musicRes.arrayBuffer())),
    ]);

    const { attackMs, releaseMs, musicLevel } = parsed.data;
    // sidechaincompress uses the voice (input 1) to duck the music (input 0).
    // Defaults preserve the original proven sound (threshold 0.02, ratio 20);
    // caller-supplied threshold/ratio (editor simple-terms mapping) now win.
    const filterComplex = buildDuckingMixFilter({
      threshold: parsed.data.threshold ?? 0.02,
      ratio: parsed.data.ratio ?? 20,
      attackMs,
      releaseMs,
      musicLevel,
    });

    await execFileAsync("ffmpeg", [
      "-y", "-i", musicPath, "-i", voicePath,
      "-filter_complex", filterComplex,
      "-map", "[aout]",
      "-c:a", "libmp3lame", "-b:a", "192k",
      outputPath,
    ], { timeout: 300_000 });

    const buffer = await readFile(outputPath);
    const objectName = `duck-audio/${req.userId}/${randomUUID()}.mp3`;
    const storageRef = await uploadMediaToSupabaseStorage(objectName, buffer, "audio/mpeg");
    const url = await refreshSupabaseStorageUrl(storageRef);

    const resultBody = {
      url,
      storageRef,
      creditsRemaining: creditsAfter,
    };
    await storeGenerationResult("audio-ducking", idempotencyKey, req.userId!, resultBody);
    res.json(resultBody);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Audio ducking failed.";
    req.log.error({ err }, "[duck-audio] failed");
    /* CA-1: a landed refund VOIDS the key so the retry charges fresh. */
    await refundCreditsGuaranteed(req.userId!, DUCK_COST, {
      action: "Audio Ducking — Refund",
    }, { idempotencyKey: idempotencyKey });
    res.status(500).json({ error: "Audio ducking failed." });
  } finally {
    await unlink(voicePath).catch(() => {});
    await unlink(musicPath).catch(() => {});
    await unlink(outputPath).catch(() => {});
    const { rm } = await import("fs/promises");
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
});

export default router;
