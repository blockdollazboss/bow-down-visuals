import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/require-auth";
import { chargeCredits, refundCredits,
  refundCreditsGuaranteed, OutOfCreditsError, buildChargeIdempotencyKey, voidChargeIdempotencyKey } from "../../lib/credits";import { getTextModel } from "../../lib/ai-clients";
import {
  findStoredGenerationResult,
  storeGenerationResult,
} from "../../lib/generation-stored-results";
import { BIO_COST } from "./bio-pricing";

/* Re-exported so existing importers (public API) keep one source:
   the constant itself lives in ./bio-pricing (pure, route-free). */
export { BIO_COST };

/* Served with a replayed result on the website surface (C-36
   honesty): the stored bios come back verbatim and say an identical
   ask cannot be re-bought. */
export const BIO_REPLAY_NOTE = "These are the bios you already made for this request — tweak the words for a fresh set.";

const router = Router();

/* ─── AI social media bio generator ───
   Generates optimized profile bios for Instagram, TikTok, Twitter/X, and
   YouTube from a niche, personality traits, and achievements — each platform
   bio respects that platform's character limit.
   100 Visual Bucs — priced by BIO_COST in ./bio-pricing, the source of
   truth for this rail's price (do not restate a different figure here). */

/** Character limits enforced per platform (generous-safe margins). */
export const PLATFORM_LIMITS = {
  instagram: { limit: 150, label: "Instagram" },
  tiktok: { limit: 80, label: "TikTok" },
  twitter: { limit: 160, label: "Twitter/X" },
  youtube: { limit: 400, label: "YouTube" },
} as const;

type PlatformId = keyof typeof PLATFORM_LIMITS;

export const bioSchema = z.object({
  /** Creator's niche / content vertical. */
  niche: z.string().trim().min(2).max(120),
  /** Personality traits / vibe words, e.g. funny, bold, luxury. */
  personality: z.array(z.string().trim().min(1).max(40)).min(1).max(8),
  /** Achievements, stats, or proof points to brag about. */
  achievements: z.array(z.string().trim().min(1).max(120)).max(6).optional().default([]),
  /** Optional call-to-action line (link in bio, booking, etc.). */
  cta: z.string().trim().min(1).max(120).optional(),
  /** Optional name/handle to mention. */
  handle: z.string().trim().min(1).max(60).optional(),
});

interface PlatformBio {
  platform: string;
  bio: string;
  charCount: number;
  limit: number;
}

router.get("/bio-platforms", requireAuth, (_req, res) => {
  res.json({
    platforms: Object.entries(PLATFORM_LIMITS).map(([id, meta]) => ({
      id,
      label: meta.label,
      charLimit: meta.limit,
    })),
  });
});

interface BioGenerationResult {
  bios: PlatformBio[];
  creditsRemaining: number;
  /** True only when served from a replay store (the durable
   *  0333 table or the CA-KEY in-process cache): the caller already
   *  paid for this exact ask; no second charge, no provider call.
   *  Set by generateBiosForUser, absent on fresh generations. */
  replayed?: boolean;
}

/* CA-KEY replay store: keyed by the charge's idempotency key.
   (BIO_REPLAY_NOTE is declared once, above.) Join15 composition: the
   durable stored-result table (migration 0333) sits in front of this
   in-process layer inside generateBiosForUser. */
const bioStoredResults = new Map<string, { result: BioGenerationResult; at: number }>();
const bioInFlight = new Map<string, Promise<BioGenerationResult>>();
const BIO_MAX_STORED_RESULTS = 500;

/** Test hook: forget every stored result and in-flight wait. */
export function __resetBioReplayCache(): void {
  bioStoredResults.clear();
  bioInFlight.clear();}

/**
 * The Bio Generator rail's charging core — shared VERBATIM by the website
 * route below and the Public Creator API (POST /api/v1/generate/bio), so
 * both surfaces charge the SAME BIO_COST from this one constant, through
 * the SAME ledger, with the SAME refund-on-failure behaviour. The price
 * is never client-supplied on either surface.
 *
 * Charge discipline (mirrors the operator-hands law):
 * - chargeCredits() lands exactly one ledger row per completed call;
 *   OutOfCreditsError propagates BEFORE any generation runs, so a key
 *   (or click) can never spend past the owner's balance.
 * - Any generation failure refunds in full under "<action> — Refund"
 *   and VOIDS the charge's idempotency key, so the retry charges fresh
 *   instead of being suppressed as a replay. * - `action` is the ledger label: the website passes "Bio Generator";
 *   the API passes "API: Bio Generator" so every API charge is
 *   identifiable as API-originated in the ledger/activity.
 * - `idempotencyKey` (CA-KEY): a caller-supplied key is threaded through
 *   verbatim (the public API's `api:<keyId>:<header>` form and the
 *   operator's `operator:<pendingId>` form keep their exact shape).
 *   When NO caller supplies one, the server derives the key itself from
 *   the request intent (member + payload hash) — protection never
 *   depends on the client's behavior. A replay of an already-served ask
 *   returns the stored bios flagged `replayed` (C-36: an identical ask
 *   cannot be re-bought; the surfaces say so via BIO_REPLAY_NOTE). * - Durable stored results (migration 0333): before any funding, a
 *   landed key's stored result is served back with `replayed: true`
 *   — no charge, no provider call, even after a server restart. A
 *   success persists its result under the key before returning.
 *   Storage reads/writes are fail-open.
 */
export async function generateBiosForUser(
  userId: string,
  data: z.infer<typeof bioSchema>,
  opts: { action: string; idempotencyKey?: string | null },
): Promise<BioGenerationResult> {
  const suppliedKey = typeof opts.idempotencyKey === "string" && opts.idempotencyKey.trim().length > 0
    ? opts.idempotencyKey
    : null;
  const idempotencyKey = suppliedKey ?? buildChargeIdempotencyKey("bio-generator", userId, null, {
    niche: data.niche,
    personality: data.personality,
    achievements: data.achievements ?? [],
    cta: data.cta ?? null,
    handle: data.handle ?? null,
  });

  /* Stored-result pre-check (migration 0333; join15 composition:
     durable-first, here in the CA-KEY wrapper) BEFORE any funding:
     a landed key's durable row is served back — no charge, no
     provider call, even after a server restart. A malformed stored
     payload is treated as a miss, never served. Fail-open. */
  const durable = await findStoredGenerationResult("bio-generator", idempotencyKey, userId);
  if (durable && Array.isArray(durable["bios"])) {
    return {
      bios: durable["bios"] as PlatformBio[],
      creditsRemaining: typeof durable["creditsRemaining"] === "number" ? durable["creditsRemaining"] : 0,
      replayed: true,
    };
  }

  const stored = bioStoredResults.get(idempotencyKey);
  if (stored) {
    return { ...stored.result, replayed: true };
  }
  const pending = bioInFlight.get(idempotencyKey);
  if (pending) {
    const twin = await pending.catch(() => null);
    if (twin) return { ...twin, replayed: true };
    /* The twin failed (refunded + key voided) — fall through fresh. */
  }

  const run = runBioGeneration(userId, data, opts, idempotencyKey);
  bioInFlight.set(idempotencyKey, run);
  let result: BioGenerationResult;
  try {
    result = await run;
  } finally {
    if (bioInFlight.get(idempotencyKey) === run) bioInFlight.delete(idempotencyKey);
  }

  /* Store BEFORE returning (contracts/post-assist pattern), fail-open. */
  try {
    if (bioStoredResults.size >= BIO_MAX_STORED_RESULTS) {
      const oldest = bioStoredResults.keys().next().value as string | undefined;
      if (oldest !== undefined) bioStoredResults.delete(oldest);
    }
    bioStoredResults.set(idempotencyKey, { result, at: Date.now() });
  } catch { /* storing is best-effort */ }

  const postCharge = bioStoredResults.get(idempotencyKey);
  if (postCharge && postCharge.result !== result) {
    return { ...postCharge.result, replayed: true };
  }
  return result;
}

async function runBioGeneration(
  userId: string,
  data: z.infer<typeof bioSchema>,
  opts: { action: string; idempotencyKey?: string | null },
  idempotencyKey: string,
): Promise<BioGenerationResult> {  const creditsAfter = await chargeCredits(userId, BIO_COST, { action: opts.action }, {
    idempotencyKey,
  });

  try {
    const model = getTextModel();
    const { niche, personality, achievements, cta, handle } = data;

    const achievementLine = achievements.length > 0
      ? `Achievements / proof to weave in: ${achievements.join(" \u2022 ")}\n`
      : "";
    const ctaLine = cta ? `Call to action to include where it fits: ${cta}\n` : "";
    const handleLine = handle ? `Handle/name: ${handle}\n` : "";

    const prompt =
      `You are a social media branding expert. Write optimized profile bios for a creator.\n\n` +
      `Niche: ${niche}\n` +
      `Personality: ${personality.join(", ")}\n` +
      `${achievementLine}` +
      `${ctaLine}` +
      `${handleLine}\n` +
      `Write ONE bio per platform, each respecting its hard character limit (including spaces and emojis):\n` +
      `- instagram: max ${PLATFORM_LIMITS.instagram.limit} characters \u2014 punchy, line breaks allowed, 1-2 emojis\n` +
      `- tiktok: max ${PLATFORM_LIMITS.tiktok.limit} characters \u2014 ultra short, hooky, Gen-Z energy\n` +
      `- twitter: max ${PLATFORM_LIMITS.twitter.limit} characters \u2014 witty, keyword-rich\n` +
      `- youtube: max ${PLATFORM_LIMITS.youtube.limit} characters \u2014 slightly longer channel bio, what viewers get\n\n` +
      `Rules:\n` +
      `- Never exceed a platform's character limit \u2014 shorten rather than overflow\n` +
      `- Make each bio distinct; do not copy-paste the same bio across platforms\n` +
      `- No hashtags in bios unless they fit naturally on TikTok/Instagram\n` +
      `- Keep it honest to the niche and achievements provided\n\n` +
      `Return ONLY valid JSON: {"instagram": "...", "tiktok": "...", "twitter": "...", "youtube": "..."}`;

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!response.ok) throw new Error("Bio generation failed.");
    const respData = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = respData.choices?.[0]?.message?.content;
    if (!content) throw new Error("Empty bio generation result.");

    const parsedContent = JSON.parse(content) as Record<string, unknown>;

    const bios: PlatformBio[] = (Object.keys(PLATFORM_LIMITS) as PlatformId[]).map((id) => {
      const meta = PLATFORM_LIMITS[id];
      const raw = String(parsedContent[id] ?? "").trim();
      // Hard-enforce the platform limit server-side (trim at a word boundary).
      let bio = raw;
      if (bio.length > meta.limit) {
        const cut = bio.slice(0, meta.limit);
        const lastSpace = cut.lastIndexOf(" ");
        bio = (lastSpace > meta.limit * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
      }
      if (!bio) throw new Error(`No bio was generated for ${meta.label}.`);
      return {
        platform: meta.label,
        bio,
        charCount: bio.length,
        limit: meta.limit,
      };
    });

    const result: BioGenerationResult = { bios, creditsRemaining: creditsAfter };
    /* Persist BEFORE returning: the row is what a post-restart replay
       is served from. Fail-open inside the helper — a storage failure
       never fails this paid success. */
    await storeGenerationResult("bio-generator", idempotencyKey, userId, {
      bios: result.bios,
      creditsRemaining: result.creditsRemaining,
    });
    return result;
  } catch (err) {
    // Failed generations do NOT keep the charge — full refund, exactly as
    // the website rail has always behaved. CA-KEY: when the refund lands,
    // VOID the charge's idempotency key too — the void was missing here,
    // so a refunded attempt's retry was suppressed as a replay and the
    // regeneration ran FREE.
    /* Guaranteed refund (charge-on-failure lane): retried once on
       failure, logged loudly, key voided inside the helper only when
       the refund landed — the flag-and-catch form this replaces gave
       a failed refund no retry and no trace. */
    await refundCreditsGuaranteed(userId, BIO_COST, {
      action: `${opts.action} \u2014 Refund`,
    }, { idempotencyKey });
    throw err;
  }
}

router.post("/generate-bio", requireAuth, async (req, res) => {
  const parsed = bioSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }

  const currentCredits = req.userCredits ?? 0;
  if (currentCredits < BIO_COST) {
    res.status(402).json({
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating.",
    });
    return;
  }

  try {
    const result = await generateBiosForUser(req.userId!, parsed.data, {
      action: "Bio Generator",
    });
    res.json({
      bios: result.bios,
      niche: parsed.data.niche,
      creditsRemaining: result.creditsRemaining,
      ...(result.replayed ? { replayed: true, replayNote: BIO_REPLAY_NOTE } : {}),
    });
  } catch (err) {
    if (err instanceof OutOfCreditsError) {
      res.status(402).json({ error: "out_of_credits", message: "Not enough Visual Bucs. Buy more Visual Bucs to keep creating." });
      return;
    }
    const message = err instanceof Error ? err.message : "Bio generation failed.";
    req.log.error({ err }, "[bio-generator] failed");
    res.status(500).json({ error: "Bio generation failed." });
  }
});

export default router;
