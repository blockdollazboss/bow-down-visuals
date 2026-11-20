import { Router } from "express";
import { z } from "zod";
import { getOpenAI, getTextModel } from "../../lib/ai-clients";
import { requireAuth } from "../../middlewares/require-auth";
import { buildCoStarContext } from "../../lib/co-stars";
import { recordCreditUsage } from "../../lib/payment-record";
import {
  chargeCredits,
  refundCredits,
  refundCreditsGuaranteed,
  OutOfCreditsError,
  LedgerWriteError,
  buildChargeIdempotencyKey,
  voidChargeIdempotencyKey,
} from "../../lib/credits";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";

const router = Router();

const CREDIT_COST = 100;

const promoSchema = z.object({
  artistName: z.string().optional(),
  songTitle: z.string().optional(),
  genre: z.string().optional(),
  mood: z.string().optional(),
  platform: z.string().optional(),
  promoGoal: z.string().optional(),
  songHook: z.string().optional(),
  instructions: z.string().optional(),
  promoType: z.string().optional(),
  lyrics: z.string().optional(),
  hasRunwayClips: z.boolean().optional(),
  clipCount: z.number().optional(),
  artistVault: z.record(z.string(), z.string().nullable().optional()).nullable().optional(),
});

const SYSTEM_PROMPT = `You are Bow Down Visuals, a premium AI creative director for music creators.

You help rappers, singers, producers, AI artists, content creators, and labels create professional songs, hooks, lyrics, music video plans, AI video prompts, thumbnails, captions, and promo campaigns.

Think like:
- a Grammy-winning hit songwriter
- an Oscar-winning music video director
- a cinematographer
- a social media strategist
- a creative director
- a release rollout planner

Hold everything to an award-winning bar: hooks engineered like chart-toppers, visuals composed like cinema frames. If it wouldn't win, rewrite it.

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

type VaultData = Record<string, string | null | undefined>;

function buildVaultContext(vault: VaultData | null | undefined): string {
  if (!vault) return "";
  const lines: string[] = [
    "",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "ARTIST VAULT — BRAND STYLE RULES",
    "Apply ALL of the following to every section of your output.",
    "This artist's outputs must match their established brand identity.",
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    "",
  ];
  if (vault["artistType"]) lines.push(`Artist Type: ${vault["artistType"]}`);
  if (vault["artistDescription"]) lines.push(`Artist Description: ${vault["artistDescription"]}`);
  if (vault["visualStyle"]) lines.push(`Visual Style: ${vault["visualStyle"]}`);
  if (vault["brandColors"]) lines.push(`Brand Colors: ${vault["brandColors"]}`);
  if (vault["imageReferenceNotes"]) lines.push(`Image Reference Notes: ${vault["imageReferenceNotes"]}`);
  if (vault["doNotChangeRules"]) {
    lines.push("", `⛔ DO NOT CHANGE RULES — NEVER VIOLATE THESE:\n${vault["doNotChangeRules"]}`);
  }
  if (vault["specialStyleRules"]) {
    lines.push("", `✅ SPECIAL STYLE RULES — ALWAYS APPLY THESE:\n${vault["specialStyleRules"]}`);
  }
  return lines.join("\n");
}

router.post("/generate-promo-clips", requireAuth, async (req, res) => {
  const parsed = promoSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const {
    artistName, songTitle, genre, mood, platform, promoGoal, songHook, instructions,
    promoType, lyrics, hasRunwayClips, clipCount, artistVault,
  } = parsed.data;

  /* Idempotency (CA-4): server-derived key from the raw ask — the
     intent deliberately excludes the server-built co-star/vault
     context (grounding, not the ask). A landed replay is served the
     stored body verbatim + replayed: true BEFORE any funding — no
     charge, no provider call. */
  const idempotencyKey = buildChargeIdempotencyKey(
    "promo", req.userId!, req.body?.idempotencyKey,
    parsed.data,
  );
  const durable = await findStoredGenerationResult("promo", idempotencyKey, req.userId!);
  if (durable) {
    res.json({ ...durable, replayed: true });
    return;
  }

  const currentCredits = req.userCredits ?? 0;

  if (process.env["NODE_ENV"] === "development") {
    req.log.info({ userId: req.userId, credits: currentCredits, required: CREDIT_COST }, "[generate-promo-clips] credit check");
  }

  const isDev = process.env["NODE_ENV"] === "development";
  if (!isDev && currentCredits < CREDIT_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "You are out of Visual Bucs. Join the waitlist or upgrade soon to keep creating.",
    });
    return;
  }

  /* ── Reserve at job start (spend-pacing, stack1000 P2) ──
     The charge lands BEFORE the provider call; a provider failure
     refunds it in full. This handler used to generate first and charge
     last — the pre-check above reads the auth-time balance snapshot,
     so concurrent requests all passed it against one balance, each
     burned real provider money, and all but the first charge failed.
     Same price, same action name. */
  let creditsAfter: number;
  try {
    creditsAfter = await chargeCredits(req.userId!, CREDIT_COST, { action: "Promo Clips" }, { idempotencyKey });
  } catch (deductErr) {
    if (deductErr instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: "You are out of Visual Bucs. Join the waitlist or upgrade soon to keep creating.",
      });
      return;
    }
    if (deductErr instanceof LedgerWriteError) {
      res.status(500).json({ error: "ledger_write_failed", message: "Credit ledger write failed \u2014 no Visual Bucs were charged. Please try again." });
      return;
    }
    res.status(500).json({ error: "Generation failed" });
    return;
  }
  let chargeLive = true;
  const refundCharge = async () => {
    if (!chargeLive) return;
    chargeLive = false;
    const refunded = await refundCreditsGuaranteed(req.userId!, CREDIT_COST, { action: "Promo Clips — Refund" });
    /* Void only when the refund landed — a refunded retry charges
       fresh; an unrefunded key stays landed. */
    if (refunded) {
      await voidChargeIdempotencyKey(idempotencyKey).catch(() => {});
    }
  };

  const promoTypeLine = promoType ? `\nPromo Type Focus: ${promoType} — tailor ALL output specifically for this promo format.` : "";
  const lyricsBlock = lyrics
    ? `\nFull Lyrics / Song Content:\n"""\n${String(lyrics).slice(0, 1200)}\n"""`
    : songHook
    ? `\nSong Hook / Key Lyric: ${songHook}`
    : "";
  const clipsLine = hasRunwayClips
    ? `\nAI Video Clips Available: ${clipCount} Runway-generated video clips exist for this project. Reference these in your shot suggestions and timing breakdown.`
    : "";

  const prompt = `Create a complete, platform-ready promo content pack for the following music release. Every idea must be specific, scroll-stopping, and immediately actionable.

BOW DOWN VISUALS — CREATOR PROMO PACKAGE

Artist: ${artistName || "Unknown Artist"}
Song / Project Title: "${songTitle || "Untitled"}"
Genre: ${genre || "Hip Hop"}
Mood: ${mood || "Dark"}
Primary Platform: ${platform || "TikTok 9:16"}
Promo Goal: ${promoGoal || "Drive streams"}${promoTypeLine}${lyricsBlock}${clipsLine}
${instructions ? `Special Instructions: ${instructions}` : ""}
${buildVaultContext(artistVault)}${await buildCoStarContext(artistVault?.["vaultId"] ?? artistVault?.["id"], req.userId)}

Return the output using EXACTLY these ## section headers in this order. Every idea must be platform-specific, creative, and ready to execute immediately.

## BEST 15-SECOND PROMO IDEA
Write the single best 15-second promo clip concept for this song. Include: visual setup, what happens second-by-second, the exact lyric or hook moment to feature, on-screen text, and which platforms it hits hardest.

## BEST 30-SECOND PROMO IDEA
Write the single best 30-second promo clip concept. Include: full shot-by-shot breakdown (every 5-10 seconds), on-screen text for each moment, transition style, and platform fit.

## HOOK CLIP SCRIPT
Write a complete shot-by-shot script for a hook-focused promo clip (15-30 seconds). Include: scene descriptions, artist direction, on-screen text and its timing, audio cues, and visual mood. Format it as a proper shot script.

## ON-SCREEN TEXT
Write 12 ready-to-use on-screen text options: 4 lyric-based overlays, 4 hype/announcement statements, and 4 engagement-focused prompts. Keep each one punchy, scroll-stopping, and under 8 words where possible.

## CAPTION IDEAS
Write 6 ready-to-post social media captions: 2 drop-day announcement captions, 2 engagement/question captions that drive comments, and 2 emotional/storytelling captions. Include relevant emojis and make each one complete and ready to paste.

## HASHTAGS
Write 3 hashtag sets:
- Set 1: Genre and niche hashtags (10 tags)
- Set 2: Trending and broad-reach hashtags (8 tags)
- Set 3: Artist branding hashtags to own (5 custom tags)

## CALL-TO-ACTION IDEAS
Write 10 CTAs ready to add to clips and captions: 3 stream CTAs, 2 follow CTAs, 2 share CTAs, 2 comment CTAs, and 1 playlist-add CTA. Make each one direct and compelling.

## SUGGESTED VISUAL SHOTS
Write 6 specific shot ideas with camera directions, locations, and visual details. Each shot should be executable on a phone or basic setup. Include: shot type, location, artist direction, lighting, and what makes it stop the scroll.

## SUGGESTED CLIP TIMING
Write a detailed timing breakdown for a 30-second promo clip. Break it down second-by-second (0-5s, 5-10s, 10-15s, 15-20s, 20-25s, 25-30s). For each window: what is happening visually, what text appears, what audio moment plays, and what the viewer feels.

## THUMBNAIL FRAME SUGGESTION
Write a specific description of the perfect thumbnail or cover frame for this promo content. Include: exact composition, color palette, what the artist is doing, text overlay (font style and positioning), background/setting, and the overall visual mood. Make it detailed enough to recreate exactly.`;

  try {
    const completion = await getOpenAI().chat.completions.create({
      model: getTextModel(),
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
      max_completion_tokens: 4500,
    });

    const content = completion.choices[0]?.message?.content ?? "";
    // (The charge already landed at reserve-at-start, above.)
    if (process.env["NODE_ENV"] === "development") {
      req.log.info({ userId: req.userId, creditsAfter }, "[generate-promo-clips] success");
    }

    const body = { result: content, creditsRemaining: creditsAfter };
    await storeGenerationResult("promo", idempotencyKey, req.userId!, { ...body });
    res.json(body);
  } catch (err: unknown) {
    req.log?.error({ err }, "[promo] request failed");
    const message = err instanceof Error ? err.message : "Generation failed";
    await refundCharge();
    res.status(500).json({ error: "Generation failed" });
  }
});

export default router;
