import { Router } from "express";
import { z } from "zod";
import { getOpenAI, getTextModel } from "../../lib/ai-clients";
import { randomUUID } from "crypto";
import { toFile } from "openai";
import { requireAuth } from "../../middlewares/require-auth";
import { recordCreation } from "../../lib/retention";
import { buildCoStarContext } from "../../lib/co-stars";
import { recordThumbnailHistory } from "../../lib/payment-record";
import {
  chargeCredits,
  refundCredits,
  OutOfCreditsError,
  LedgerWriteError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import { withReplayProtection, ReplayShortCircuit } from "./ca6-replay-guard";
import { uploadMediaToSupabaseStorage, refreshSupabaseStorageUrl, normalizeToStorageRef } from "../../lib/objectStorage";
import { isAllowedStemUrl } from "../../lib/audioExport";
import { fetchPublicUrl } from "../../lib/safe-fetch";

const router = Router();

/** Text (concept + prompts) generation cost, charged whenever the AI text call succeeds. */
const TEXT_CREDIT_COST = 100;
/** Extra cost for actually rendering the AI thumbnail image, charged only if the image succeeds. */
const IMAGE_CREDIT_COST = 200;
/** Total credits required up-front to attempt a full generation (text + image). */
const CREDIT_COST = TEXT_CREDIT_COST + IMAGE_CREDIT_COST;

/** Image model (env-overridable, same constant as the sunburst fleet).
 *  gpt-image-1 was retired by OpenAI on 2026-10-23 — never re-hardcode it. */
const IMAGE_MODEL = process.env["OPENAI_IMAGE_MODEL_25"] || "gpt-image-2.5-sunburst";

const SYSTEM_PROMPT = `You are Bow Down Visuals, a premium AI creative director for music creators.

You help rappers, singers, producers, AI artists, content creators, and labels create professional songs, hooks, lyrics, music video plans, AI video prompts, thumbnails, captions, and promo campaigns.

Think like:
- a hit songwriter
- a music video director
- an Oscar-winning cinematographer and art director
- a social media strategist
- a creative director
- a release rollout planner

Art-direct every concept like an Oscar-winning cinematographer: compositions engineered to stop the scroll, lighting with intent, color with emotion. If it wouldn't own a theater poster wall, rework it.

Make everything:
- original
- catchy
- cinematic
- commercially usable
- clear
- structured
- premium
- easy to copy into AI music/video tools

Do not copy real artists' exact lyrics, songs, videos, or celebrity likenesses.
Do not include copyrighted logos unless the user says they own them.
Do not mention copyrighted brands unless the user specifically provides them.`;

/**
 * Matches the canonical camelCase Artist Vault payload shape sent by the client
 * (see `vaultToPayload` in `artifacts/bow-down-visuals/src/lib/prompt-improve.ts`,
 * also used by `/api/improve-prompt`). Keeping the field names identical here is
 * what makes "character lock" actually work — a prior mismatched key set here
 * silently meant this route never read the vault at all.
 */
interface VaultInput {
  artistType?: string | null;
  artistDescription?: string | null;
  visualStyle?: string | null;
  hair?: string | null;
  tattoos?: string | null;
  jewelry?: string | null;
  clothingStyle?: string | null;
  brandColors?: string | null;
  doNotChangeRules?: string | null;
  consistencyPrompt?: string | null;
  referenceImageUrl?: string | null;
}

/** Request-body validation for POST /generate-thumbnail. All fields optional;
 * the route applies its own fallbacks when they're absent. */
const vaultInputSchema = z.object({
  artistType: z.string().nullable().optional(),
  artistDescription: z.string().nullable().optional(),
  visualStyle: z.string().nullable().optional(),
  hair: z.string().nullable().optional(),
  tattoos: z.string().nullable().optional(),
  jewelry: z.string().nullable().optional(),
  clothingStyle: z.string().nullable().optional(),
  brandColors: z.string().nullable().optional(),
  doNotChangeRules: z.string().nullable().optional(),
  consistencyPrompt: z.string().nullable().optional(),
  referenceImageUrl: z.string().nullable().optional(),
  /* Co-star linkage keys the client may also send (kept so they aren't stripped). */
  vaultId: z.string().optional(),
  id: z.string().optional(),
});

const thumbnailBodySchema = z.object({
  artistName: z.string().optional(),
  songTitle: z.string().optional(),
  platform: z.string().optional(),
  artStyle: z.string().optional(),
  colorTheme: z.string().optional(),
  mood: z.string().optional(),
  featuredText: z.string().optional(),
  specialRequests: z.string().optional(),
  artistVault: vaultInputSchema.nullable().optional(),
});

function buildVaultContext(vault: VaultInput | null | undefined): string {
  if (!vault) return "";
  const lines: string[] = [
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "ARTIST VAULT — CHARACTER LOCK & BRAND STYLE RULES",
    "This artist must look and feel IDENTICAL across every generation.",
    "Apply ALL of the following to every section of your output, especially the MAIN IMAGE PROMPT.",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
  ];
  if (vault.artistType) lines.push(`Artist Type: ${vault.artistType}`);
  if (vault.artistDescription) lines.push(`Artist Description / Personality: ${vault.artistDescription}`);
  if (vault.visualStyle) lines.push(`Visual Style: ${vault.visualStyle}`);
  if (vault.hair) lines.push(`Hair: ${vault.hair}`);
  if (vault.tattoos) lines.push(`Tattoos: ${vault.tattoos}`);
  if (vault.jewelry) lines.push(`Jewelry: ${vault.jewelry}`);
  if (vault.clothingStyle) lines.push(`Clothing Style / Wardrobe: ${vault.clothingStyle}`);
  if (vault.brandColors) lines.push(`Brand Colors: ${vault.brandColors}`);
  if (vault.consistencyPrompt) lines.push(`Saved Consistency Prompt: ${vault.consistencyPrompt}`);
  if (vault.referenceImageUrl) {
    lines.push(
      "A reference photo of this exact artist is available and will be used directly as the base image for the " +
      "MAIN IMAGE PROMPT generation — describe the scene/setting/wardrobe/lighting around them, but do not " +
      "invent a different face, body type, or skin tone than the artist's actual appearance.",
    );
  }
  if (vault.doNotChangeRules) {
    lines.push("", `⛔ DO NOT CHANGE RULES — NEVER VIOLATE THESE:\n${vault.doNotChangeRules}`);
  }
  return lines.join("\n");
}

/** Pulls the body text of a single "## HEADER" section out of the AI's markdown output. */
function extractSection(content: string, headerRegex: RegExp): string | null {
  const lines = content.split("\n");
  let capturing = false;
  const collected: string[] = [];
  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (capturing) break;
      capturing = headerRegex.test(line);
      continue;
    }
    if (capturing) collected.push(line);
  }
  const text = collected.join("\n").trim();
  return text.length > 0 ? text : null;
}

/** Hard cap on downloaded reference-photo size, mirroring the SSRF/DoS guard used for stem downloads. */
const MAX_REFERENCE_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * Downloads the artist's reference photo for use as the base image in an
 * OpenAI image *edit* call (character lock). Only fetches from our own
 * Supabase storage host (SSRF guard) and enforces a size cap. Returns null
 * on any failure — the caller falls back to plain text-to-image.
 */
async function fetchReferenceImageBuffer(url: string): Promise<Buffer | null> {
  if (!isAllowedStemUrl(url)) return null;
  try {
    const resp = await fetchPublicUrl(url);
    if (!resp.ok || !resp.body) return null;
    const contentLength = resp.headers.get("content-length");
    if (contentLength && Number(contentLength) > MAX_REFERENCE_IMAGE_BYTES) return null;
    const arrayBuffer = await resp.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_REFERENCE_IMAGE_BYTES) return null;
    return Buffer.from(arrayBuffer);
  } catch {
    return null;
  }
}

/**
 * Actually renders the AI thumbnail image (not just a prompt) using the
 * "MAIN IMAGE PROMPT" / "NEGATIVE PROMPT" sections of the text output, then
 * uploads it to object storage so it survives across sessions. Returns null
 * (with a reason) instead of throwing so a failed image never blocks the
 * text package the user already paid for.
 *
 * When the artist's vault has a `referenceImageUrl`, this uses OpenAI's image
 * *edit* endpoint with that photo as the base image ("character lock") instead
 * of pure text-to-image, so the artist's actual face/appearance carries over
 * into every thumbnail rather than being re-imagined from a text description.
 */
async function generateThumbnailImage(
  content: string,
  platform: string | undefined,
  referenceImageUrl: string | null | undefined,
  log?: {
    info: (obj: Record<string, unknown>, msg: string) => void;
    error?: (obj: Record<string, unknown>, msg: string) => void;
  },
): Promise<{ url: string | null; error: string | null }> {
  const mainImagePrompt = extractSection(content, /main image prompt/i);
  if (!mainImagePrompt) {
    return { url: null, error: "Could not find an image prompt in the generated package." };
  }
  const negativePrompt = extractSection(content, /negative prompt/i);
  const imagePrompt = negativePrompt
    ? `${mainImagePrompt}\n\nDo not include: ${negativePrompt}`
    : mainImagePrompt;

  try {
    const size = platform === "Spotify" || platform === "Apple Music" ? "1024x1024" : "1536x1024";
    const referenceBuffer = referenceImageUrl ? await fetchReferenceImageBuffer(referenceImageUrl) : null;

    let b64: string | undefined;
    if (referenceBuffer) {
      log?.info({ mode: "image-edit-character-lock" }, "[generate-thumbnail] using reference photo for character lock");
      const referenceFile = await toFile(referenceBuffer, "artist-reference.png", { type: "image/png" });
      const lockedPrompt =
        `Using the exact artist/person shown in the reference photo (same face, skin tone, body type — do not change ` +
        `their identity), create this scene: ${imagePrompt}`.slice(0, 4000);
      const editResp = await getOpenAI().images.edit({
        model: IMAGE_MODEL,
        image: referenceFile,
        prompt: lockedPrompt,
        size,
        n: 1,
      });
      b64 = editResp.data?.[0]?.b64_json;
    } else {
      log?.info(
        { mode: "text-to-image", hadReferenceUrl: Boolean(referenceImageUrl) },
        "[generate-thumbnail] no usable reference photo, falling back to text-to-image",
      );
      const imageResp = await getOpenAI().images.generate({
        model: IMAGE_MODEL,
        prompt: imagePrompt.slice(0, 4000),
        size,
        n: 1,
      });
      b64 = imageResp.data?.[0]?.b64_json;
    }

    if (!b64) {
      return { url: null, error: "Image generation returned no image data." };
    }
    const buffer = Buffer.from(b64, "base64");
    /* Persist the stable storage ref; mint a short-lived URL for immediate display. */
    const objectName = `thumbnails/${randomUUID()}.png`;
    const storageRef = await uploadMediaToSupabaseStorage(objectName, buffer, "image/png");
    const url = await refreshSupabaseStorageUrl(storageRef);
    return { url, error: null };
  } catch (err: unknown) {
    /* A5-06: the raw SDK error names the model/provider — log it
       server-side only; the success body's imageError speaks house copy. */
    log?.error?.({ err }, "[generate-thumbnail] image generation failed");
    return { url: null, error: "The thumbnail image couldn't be rendered right now — please try again." };
  }
}

router.post("/generate-thumbnail", requireAuth, async (req, res) => {
  const parsed = thumbnailBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const {
    artistName, songTitle, platform, artStyle, colorTheme, mood, featuredText, specialRequests,
  } = parsed.data;

  const artistVault = parsed.data.artistVault;

  /* CA-6 replay protection (charge audit B6): server-derived key over
     the package ask; the guard's stored-result pre-check runs before
     the balance gate and any funding. The reserve/refund structure
     below is unchanged; the failure path voids the key only once the
     reserve is fully refunded (a partial no-image settlement keeps
     the text charge, and its stored success body replays verbatim). */
  const idempotencyKey = buildChargeIdempotencyKey("thumbnail", req.userId!, null, {
    artistName,
    songTitle,
    platform,
    artStyle,
    colorTheme,
    mood,
    featuredText,
    specialRequests: specialRequests ?? null,
    artistVaultId: artistVault?.vaultId ?? artistVault?.id ?? null,
  });

  try {
    const outcome = await withReplayProtection("thumbnail", idempotencyKey, req.userId!, async () => {
  const currentCredits = req.userCredits ?? 0;
  const isDev = process.env["NODE_ENV"] === "development";
  req.log.info({ userId: req.userId, currentCredits, required: CREDIT_COST }, "[generate-thumbnail] request received");
  if (!isDev && currentCredits < CREDIT_COST) {
    throw new ReplayShortCircuit(402, {
      error: "out_of_credits",
      message: "You are out of Visual Bucs. Join the waitlist or upgrade soon to keep creating.",
    });
  }

  /* ── Reserve at job start (spend-pacing, stack1000 P2) ──
     The full quoted price (text + image) is charged BEFORE either
     provider call; when no image comes back, the image part is
     refunded below, and any failure refunds the whole reserve —
     the member's net charge is exactly what it was when this rail
     charged last (TEXT, plus IMAGE only when an image lands). The
     pre-check above reads the auth-time snapshot, so concurrent
     requests used to each pass it and burn both provider calls
     against one balance. Same prices, same action name. */
  let creditsAfter: number;
  try {
    creditsAfter = await chargeCredits(req.userId!, CREDIT_COST, { action: "Thumbnail Maker" }, { idempotencyKey });
  } catch (chargeErr) {
    if (chargeErr instanceof OutOfCreditsError) {
      throw new ReplayShortCircuit(402, { error: "out_of_credits", message: "You are out of Visual Bucs. Join the waitlist or upgrade soon to keep creating." });
    }
    if (chargeErr instanceof LedgerWriteError) {
      throw new ReplayShortCircuit(500, { error: "ledger_write_failed", message: "Credit ledger write failed \u2014 no Visual Bucs were charged. Please try again." });
    }
    throw new ReplayShortCircuit(500, { error: chargeErr instanceof Error ? chargeErr.message : "Generation failed" });
  }
  let chargeLive = true;
  let refundedSoFar = 0;
  const refundCharge = async (amount: number = CREDIT_COST, action: string = "Thumbnail Maker — Refund") => {
    if (!chargeLive) return false;
    // Never refund more than the reserve: a partial (no-image) refund
    // followed by a late failure refunds only the remainder.
    const due = Math.min(amount, CREDIT_COST - refundedSoFar);
    if (due <= 0) return false;
    if (refundedSoFar + due >= CREDIT_COST) chargeLive = false;
    try {
      await refundCredits(req.userId!, due, { action });
      refundedSoFar += due;
      return true;
    } catch (refundErr) {
      req.log.error({ err: refundErr }, "[generate-thumbnail] refund failed");
      return false;
    }
  };

  const prompt = `Create a complete, premium thumbnail and cover art package for the following release. Every prompt must be specific enough to paste directly into Midjourney, DALL-E, Stable Diffusion, or Ideogram.

BOW DOWN VISUALS — CREATOR PACKAGE

Artist: ${artistName || "Unknown Artist"}
Song / Video Title: "${songTitle || "Untitled"}"
Platform: ${platform || "YouTube"}
Art Style: ${artStyle || "Cinematic"}
Color Theme: ${colorTheme || "Black and gold"}
Mood: ${mood || "Dark"}
Featured Text: ${featuredText || "None"}
${specialRequests ? `Special Requests: ${specialRequests}` : ""}
${buildVaultContext(artistVault)}${await buildCoStarContext(artistVault?.vaultId ?? artistVault?.id, req.userId)}

Return the output using EXACTLY these ## section headers in this order. Write detailed, actionable, AI-ready content for every section.

## THUMBNAIL CONCEPT
Describe the complete thumbnail concept: what the viewer sees, the emotional impact, why it stops the scroll, and how it represents the artist and song.

## COVER ART CONCEPT
Describe the album/single cover art concept: visual story, composition, symbolism, and how it stands out in a music streaming context (Spotify, Apple Music, etc.).

## MAIN IMAGE PROMPT
Write the primary AI image generation prompt. Include: subject description, pose, expression, clothing, setting/background, lighting, camera angle, color palette, art style, quality modifiers, and aspect ratio recommendation.

## TEXT LAYOUT
Describe the exact text treatment: artist name placement and style, song title placement and style, font personality (bold/serif/script/etc.), text color and any glow or shadow effects, and hierarchy.

## COLOR PALETTE
List the exact color palette with hex codes or precise color names: primary color, secondary color, accent color, background color, text color. Explain how these colors create the intended emotional impact.

## LIGHTING DIRECTION
Describe the lighting setup in detail: key light direction and quality, fill light, rim/backlight, shadows, time of day aesthetic (golden hour, night, studio, etc.), and mood the lighting creates.

## NEGATIVE PROMPT
Write a comprehensive negative prompt — everything to exclude from the image generation to ensure quality and brand safety.

## ALTERNATE THUMBNAIL IDEAS
Write 5 alternate thumbnail concepts. For each: a short concept description and a full ready-to-paste AI image prompt. Number them clearly (Alternate 1 through Alternate 5).`;

  try {
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
      max_completion_tokens: 3000,
    });

    const content = completion.choices[0]?.message?.content ?? "";

    const { url: thumbnailImageUrl, error: imageError } = await generateThumbnailImage(
      content,
      platform,
      artistVault?.referenceImageUrl,
      req.log,
    );
    const creditsUsed = TEXT_CREDIT_COST + (thumbnailImageUrl ? IMAGE_CREDIT_COST : 0);
    /* Settle the reserve: no image → the image part of the upfront
       charge is refunded, so the net charge equals the old
       charge-on-success amount exactly. creditsRemaining reports
       the post-refund balance when the refund landed. */
    let creditsRemaining = creditsAfter;
    if (!thumbnailImageUrl) {
      const refunded = await refundCharge(IMAGE_CREDIT_COST, "Thumbnail Maker — Refund (no image)");
      if (refunded) creditsRemaining = creditsAfter + IMAGE_CREDIT_COST;
    }
    if (thumbnailImageUrl) {
      /* Store the stable storage ref in history (not the short-lived signed
         URL) — the history reader mints a fresh URL on every read. */
      const storedThumbnailRef = normalizeToStorageRef(thumbnailImageUrl) ?? thumbnailImageUrl;
      void recordThumbnailHistory({
        userId:       req.userId!,
        prompt,
        content,
        thumbnailUrl: storedThumbnailRef,
        artistName,
        songTitle,
        creditsUsed,
      });
    }

    req.log.info(
      { userId: req.userId, creditsAfter: creditsRemaining, imageGenerated: Boolean(thumbnailImageUrl), imageError },
      "[generate-thumbnail] success",
    );

    const successBody = {
      result: content,
      thumbnailImageUrl,
      imageError: thumbnailImageUrl ? null : imageError,
      creditsUsed,
      creditsRemaining,
    };
    // Retention hook: counts as a creation day + feeds the thumbnail quest.
    void recordCreation(req.userId!, "thumbnail");
    return successBody;
  } catch (err: unknown) {
    await refundCharge();
    /* CA-6: void only once the reserve is fully refunded (chargeLive
       flips false exactly then) — the retry then re-charges fresh. */
    if (!chargeLive) {
      await voidChargeIdempotencyKey(idempotencyKey).catch(() => false);
    }
    throw err;
  }
    });
    res.json(outcome.replayed ? { ...outcome.body, replayed: true } : outcome.body);
  } catch (err) {
    if (err instanceof ReplayShortCircuit) {
      res.status(err.status).json(err.body);
      return;
    }
    req.log?.error({ err }, "[thumbnail] request failed");
    const message = err instanceof Error ? err.message : "Generation failed";
    res.status(500).json({ error: "Generation failed" });
  }
});

export default router;
