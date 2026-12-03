import { Router } from "express";
import { z } from "zod";
import { writeFile, readFile, mkdtemp } from "fs/promises";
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
import { withReplayProtection, ReplayShortCircuit } from "./ca6-replay-guard";
import { getOpenAI } from "../../lib/ai-clients";
import {
  uploadMediaToSupabaseStorage,
  refreshSupabaseStorageUrl,
} from "../../lib/objectStorage";

const router = Router();

/* ─── AI thumbnail background generator ───
   Generates 3 thumbnail background images from a theme/mood — pure visuals
   with NO text, composed with clear negative space so the user's own
   overlay text reads perfectly on top.
   200 Visual Bucs (covers 3 generations). */

const THUMB_BG_COST = 200;

const thumbBgSchema = z.object({
  theme: z.string().trim().min(2).max(300),
  /** Optional extra mood/vibe to steer the art direction. */
  mood: z.string().trim().max(200).optional().default(""),
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]).optional().default("16:9"),
});

/* Three composition directions — all leave room for text overlay. */
const COMPOSITIONS = [
  {
    id: "dark-drama",
    label: "Dark Drama",
    blurb: "Dark moody background, open space at top for big text",
    styleSuffix:
      "dark dramatic thumbnail background, rich shadows, cinematic depth, wide open negative space at the top third for text overlay",
  },
  {
    id: "bright-pop",
    label: "Bright Pop",
    blurb: "Bright vibrant background, clean area on the left for text",
    styleSuffix:
      "bright vibrant thumbnail background, punchy saturated colors, clean uncluttered negative space on the left third for text overlay",
  },
  {
    id: "depth-side",
    label: "Depth Focus",
    blurb: "Shallow depth of field, subject right, text space left",
    styleSuffix:
      "shallow depth of field thumbnail background, blurred bokeh, single striking visual element on the right side, generous empty space on the left for text overlay",
  },
] as const;

export async function generateImage(prompt: string, outputPath: string): Promise<void> {
  const model = process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.5-sunburst";
  /* GPT Image models return base64 (b64_json), never a hosted URL — same
     SDK call shape as the cover-art / thumbnail-generator fleet. */
  let b64: string | undefined;
  try {
    const imageResp = await getOpenAI().images.generate(
      {
        model,
        prompt,
        size: "1536x1024",
        quality: "high",
      },
      { signal: AbortSignal.timeout(180_000) },
    );
    b64 = imageResp.data?.[0]?.b64_json;
  } catch {
    throw new Error("Image generation failed.");
  }
  if (!b64) throw new Error("No image data returned.");
  await writeFile(outputPath, Buffer.from(b64, "base64"));
}

router.get("/thumb-background/styles", requireAuth, (_req, res) => {
  res.json({
    styles: COMPOSITIONS.map((c) => ({
      id: c.id,
      label: c.label,
      blurb: c.blurb,
    })),
  });
});

router.post("/thumb-background", requireAuth, async (req, res) => {
  const parsed = thumbBgSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({
        field: i.path.join("."),
        message: i.message,
      })),
    });
    return;
  }

  /* CA-6 replay protection (charge audit B6): key derived from the
     request intent; the guard's stored-result pre-check runs before
     the balance gate and any funding. A failed generation refunds
     as before and voids the key, so a genuine retry can re-charge. */
  const idempotencyKey = buildChargeIdempotencyKey("thumb-background", req.userId!, null, {
    theme: parsed.data.theme,
    mood: parsed.data.mood ?? null,
    aspectRatio: parsed.data.aspectRatio ?? null,
  });

  try {
    const outcome = await withReplayProtection("thumb-background", idempotencyKey, req.userId!, async () => {
  const currentCredits = req.userCredits ?? 0;
  if (currentCredits < THUMB_BG_COST) {
    throw new ReplayShortCircuit(402, {
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating.",
    });
  }

  let creditsAfter: number;
  try {
    creditsAfter = await chargeCredits(req.userId!, THUMB_BG_COST, {
      action: "Thumbnail Backgrounds (3)",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      throw new ReplayShortCircuit(402, { error: "out_of_credits", message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating." });
    }
    throw err;
  }

  const workDir = await mkdtemp(join(tmpdir(), "thumb-bg-"));

  try {
    const { theme, mood, aspectRatio } = parsed.data;
    const moodHint = mood ? ` ${mood} mood,` : "";
    const ratioHint =
      aspectRatio === "9:16"
        ? " Vertical 9:16 composition."
        : aspectRatio === "1:1"
          ? " Square 1:1 composition."
          : " Wide 16:9 composition.";

    const results = await Promise.all(
      COMPOSITIONS.map(async (composition, i) => {
        const fullPrompt =
          `YouTube thumbnail background image about "${theme}".` +
          `${moodHint} ${composition.styleSuffix}.` +
          " IMPORTANT: no text, no words, no letters, no typography anywhere in the image — pure visual background only." +
          ratioHint;
        const imagePath = join(workDir, `bg-${i}.png`);
        await generateImage(fullPrompt, imagePath);

        const buffer = await readFile(imagePath);
        const objectName = `thumb-bg/${req.userId}/${randomUUID()}.png`;
        const storageRef = await uploadMediaToSupabaseStorage(objectName, buffer, "image/png");
        const url = await refreshSupabaseStorageUrl(storageRef);

        return {
          styleId: composition.id,
          label: composition.label,
          blurb: composition.blurb,
          url,
          storageRef,
        };
      })
    );

    return {
      backgrounds: results,
      theme,
      creditsRemaining: creditsAfter,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Thumbnail background generation failed.";
    req.log.error({ err: message }, "[thumb-background] failed");
    /* Guaranteed refund (charge-on-failure lane): retried once on
       failure, logged loudly, and the key voids inside the helper
       only when the refund landed (CA-6) — the flag-and-catch form
       this replaces gave a failed refund no retry and no trace. */
    await refundCreditsGuaranteed(req.userId!, THUMB_BG_COST, {
      action: "Thumbnail Backgrounds — Refund",
    }, { idempotencyKey });
    throw err;
  } finally {
    const { rm } = await import("fs/promises");
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
    });
    res.json(outcome.replayed ? { ...outcome.body, replayed: true } : outcome.body);
  } catch (err) {
    if (err instanceof ReplayShortCircuit) {
      res.status(err.status).json(err.body);
      return;
    }
    req.log?.error({ err }, "[thumb-bg] request failed");
    const message = err instanceof Error ? err.message : "Thumbnail background generation failed.";
    res.status(500).json({ error: "Thumbnail background generation failed." });
  }
});

export default router;
