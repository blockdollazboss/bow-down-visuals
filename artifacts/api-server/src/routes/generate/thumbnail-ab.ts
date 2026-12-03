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

/* ─── Thumbnail A/B testing ───
   Generates 3 different thumbnail variations from one prompt, each with a
   different style/angle, so the user can A/B test which performs best.
   300 Visual Bucs (covers 3 generations). */

const THUMBNAIL_AB_COST = 300;

const thumbnailAbSchema = z.object({
  prompt: z.string().trim().min(3).max(2000),
  /** Optional overlay text baked into the art direction. */
  overlayText: z.string().trim().max(120).optional().default(""),
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]).optional().default("16:9"),
});

/* Three distinct style/angle directions for the A/B variants. */
const VARIATIONS = [
  {
    id: "bold-pop",
    label: "Bold Pop",
    blurb: "High-contrast, punchy colors, big visual energy",
    styleSuffix:
      "bold vibrant high-contrast thumbnail style, saturated punchy colors, dramatic lighting, eye-catching composition",
  },
  {
    id: "cinematic",
    label: "Cinematic",
    blurb: "Moody, film-still look with depth",
    styleSuffix:
      "cinematic film-still style, moody lighting, shallow depth of field, dramatic atmosphere, premium look",
  },
  {
    id: "clean-minimal",
    label: "Clean Minimal",
    blurb: "Simple, uncluttered, strong focal point",
    styleSuffix:
      "clean minimalist thumbnail style, simple uncluttered composition, strong single focal point, soft balanced lighting",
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

router.get("/thumbnail-ab/variations", requireAuth, (_req, res) => {
  res.json({
    variations: VARIATIONS.map((v) => ({
      id: v.id,
      label: v.label,
      blurb: v.blurb,
    })),
  });
});

router.post("/thumbnail-ab", requireAuth, async (req, res) => {
  const parsed = thumbnailAbSchema.safeParse(req.body ?? {});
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
  const idempotencyKey = buildChargeIdempotencyKey("thumbnail-ab", req.userId!, null, {
    prompt: parsed.data.prompt,
    overlayText: parsed.data.overlayText ?? null,
    aspectRatio: parsed.data.aspectRatio ?? null,
  });

  try {
    const outcome = await withReplayProtection("thumbnail-ab", idempotencyKey, req.userId!, async () => {
  const currentCredits = req.userCredits ?? 0;
  if (currentCredits < THUMBNAIL_AB_COST) {
    throw new ReplayShortCircuit(402, {
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating.",
    });
  }

  let creditsAfter: number;
  try {
    creditsAfter = await chargeCredits(req.userId!, THUMBNAIL_AB_COST, {
      action: "Thumbnail A/B Test",
    }, { idempotencyKey });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      throw new ReplayShortCircuit(402, { error: "out_of_credits", message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating." });
    }
    throw err;
  }

  const workDir = await mkdtemp(join(tmpdir(), "thumbnail-ab-"));

  try {
    const { prompt, overlayText, aspectRatio } = parsed.data;
    const textHint = overlayText
      ? ` Leave clear negative space for the text overlay: "${overlayText}".`
      : "";
    const ratioHint =
      aspectRatio === "9:16"
        ? " Vertical 9:16 composition."
        : aspectRatio === "1:1"
          ? " Square 1:1 composition."
          : " Wide 16:9 composition.";

    const results = await Promise.all(
      VARIATIONS.map(async (variation, i) => {
        const fullPrompt = `${prompt}. ${variation.styleSuffix}.${textHint}${ratioHint}`;
        const imagePath = join(workDir, `variant-${i}.png`);
        await generateImage(fullPrompt, imagePath);

        const buffer = await readFile(imagePath);
        const objectName = `thumbnail-ab/${req.userId}/${randomUUID()}.png`;
        const storageRef = await uploadMediaToSupabaseStorage(objectName, buffer, "image/png");
        const url = await refreshSupabaseStorageUrl(storageRef);

        return {
          variationId: variation.id,
          label: variation.label,
          blurb: variation.blurb,
          url,
          storageRef,
        };
      })
    );

    return {
      variants: results,
      prompt,
      creditsRemaining: creditsAfter,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Thumbnail A/B generation failed.";
    req.log.error({ err: message }, "[thumbnail-ab] failed");
    /* Guaranteed refund (charge-on-failure lane): retried once on
       failure, logged loudly, and the key voids inside the helper
       only when the refund landed (CA-6) — the flag-and-catch form
       this replaces gave a failed refund no retry and no trace. */
    await refundCreditsGuaranteed(req.userId!, THUMBNAIL_AB_COST, {
      action: "Thumbnail A/B Test — Refund",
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
    req.log?.error({ err }, "[thumbnail-ab] request failed");
    const message = err instanceof Error ? err.message : "Thumbnail A/B generation failed.";
    res.status(500).json({ error: "Thumbnail A/B generation failed." });
  }
});

export default router;
