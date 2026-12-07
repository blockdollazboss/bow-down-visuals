import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { invokeRailHandler, type RailCoreDeps, type RailCoreResult } from "../../lib/rail-core";
import { attachJobMapTtl } from "../../lib/job-map-sweeper";
import { createWriteStream, unlinkSync, existsSync, readFileSync } from "fs";
import { pipeline } from "stream/promises";
import { randomUUID } from "crypto";
import { spawn } from "child_process";
import path from "path";
import os from "os";
import RunwayML from "@runwayml/sdk";
import { requireAuth } from "../../middlewares/require-auth";
import { generationLimiter } from "../../lib/rate-limit";
import {
  uploadMediaToSupabaseStorage,
  uploadFileStreamToSupabaseStorage,
  SUPABASE_CLIPS_BUCKET,
  refreshSupabaseStorageUrl,
  parseSupabaseStorageRef,
} from "../../lib/objectStorage";
import {
  generationChargeIntentStore,
  resolvePendingCharge,
  settleGenerationCharge,
  markGenerationIntentDelivered,
  markGenerationIntentFailed,
  chargeGenerationReserve,
  recordGenerationReserve,
  confirmGenerationReserve,
  refundOrFailGenerationIntent,
  generationChargeKey,
} from "../../lib/generation-charge-intents";
import { recordClipCharge } from "../../lib/clip-charge-obligations";
import {
  GEN45_CREDIT_COST,
  SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT,
  SEEDANCE_1080P_CREDITS_PER_SEC_DEFAULT,
  SEEDANCE_DRAFT_CREDITS_PER_SEC_DEFAULT,
  SEEDANCE_PRICING_APPROVED,
  SEEDANCE_PRICING_VERSION,
  VEO_CREDITS_PER_SEC_DEFAULT,
  VEO_PRICING_APPROVED,
  VEO_PRICING_VERSION,
  modelSupportsEndFrame,
  resolveClipPlan,
  resolveFormatDelivery,
  type ClipFormat,
} from "./clip-pricing";
import { reframeVideoFile } from "../../lib/feed-reframe";
import { submitVeoVideo, pollVeoOperation, downloadVeoVideoToFile } from "../../lib/veo-client";
import {
  MAX_STACKED_EFFECTS,
  resolveEffectRecipes,
  weaveEffectsBlock,
} from "../../lib/scene-effects";
import { getLockedPack } from "./pre-production";
import { weaveLookIntoPrompt } from "../../lib/scene-look";
import {
  planClipReferences,
  type SceneReference,
} from "./clip-references";
import type { ClipModel } from "./clip-pricing";
import type { PackIngredients } from "@workspace/db";
import { fetchPublicUrl } from "../../lib/safe-fetch";

const router = Router();
/* Site credits charged per second of Seedance 2.5 video, per resolution tier.
   Env-overridable so the rate can be tuned without a deploy; the client
   mirrors these defaults. A legacy flat SEEDANCE_CREDITS_PER_SEC is still
   honored as a fallback for both tiers when the per-tier vars are unset. */
const SEEDANCE_CREDITS_PER_SEC_720P =
  Number(process.env["SEEDANCE_CREDITS_PER_SEC_720P"]) ||
  Number(process.env["SEEDANCE_CREDITS_PER_SEC"]) ||
  SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT;
const SEEDANCE_CREDITS_PER_SEC_1080P =
  Number(process.env["SEEDANCE_CREDITS_PER_SEC_1080P"]) ||
  Number(process.env["SEEDANCE_CREDITS_PER_SEC"]) ||
  SEEDANCE_1080P_CREDITS_PER_SEC_DEFAULT;
const SEEDANCE_CREDITS_PER_SEC_DRAFT =
  Number(process.env["SEEDANCE_CREDITS_PER_SEC_DRAFT"]) ||
  SEEDANCE_DRAFT_CREDITS_PER_SEC_DEFAULT;
/* Veo 3.1 (Google) credits/sec at 720p. Env-overridable without a deploy. */
const VEO_CREDITS_PER_SEC =
  Number(process.env["VEO_CREDITS_PER_SEC"]) ||
  VEO_CREDITS_PER_SEC_DEFAULT;

/**
 * Tracks submitted Runway tasks. Reserve-at-submit (stack1400 ruling
 * #43): credits are CHARGED at submit, before the provider call; the
 * success poll CONFIRMS the reserve (no second charge), a failure /
 * no-output poll REFUNDS it in full, exactly once.
 * Key: Runway taskId (or veo-<uuid> for Veo)  Value: { userId, projectId, credits, veoOperation?, chargeKey }
 * Cleared on SUCCEEDED (after confirming) or FAILED/CANCELLED.
 *
 * This map is now only the FAST PATH: every submit also writes a
 * durable generation_charge_intents row (migration 0298; reserve
 * record since 0317), and the poller resolves the reserve from that
 * row when this map has lost the entry — a server restart between
 * submit and the success poll used to lose the charge entirely
 * (payments gate Pass 3). The reserve charge rides the credit_usage
 * idempotency key in extra.chargeKey ('gen-charge:<taskOrJobId>');
 * the refund's exactly-once gate is the row's reserved→refunded flip.
 */
/** Feed-format delivery tracked per task (#30): when delivery is "reframe",
 *  the poller Smart-Reframes the generated clip to reframeTarget before
 *  delivery and reports the exact notice — never a silent crop. */
interface PendingFormatDelivery {
  format: ClipFormat;
  delivery: "native" | "reframe";
  reframeTarget: "1:1" | "4:5" | null;
  notice: string | null;
}
/* OOM fix (2026-10-25): entries were deleted only on the poll paths,
 * so a task the client abandoned lived forever. The house job-map TTL
 * (2h — the lip-sync precedent) bounds it; provider tasks settle in
 * minutes, so a 2h-old pending entry is an abandoned one. */
const pendingTasks = attachJobMapTtl(new Map<string, { userId: string; projectId: string | null; credits: number; veoOperation?: string; formatDelivery?: PendingFormatDelivery; chargeKey: string }>());

/**
 * Tracks successfully charged tasks so generated-clips.ts can issue a refund
 * if the subsequent DB save fails.
 * Key: Runway taskId  Value: { userId, credits, refunded }
 * Auto-expires after 1 hour to prevent unbounded memory growth.
 *
 * D3 (migration 0184): this map is now only the FAST PATH. Every charge
 * also writes a durable clip_charge_obligations row at charge time —
 * that row is the source of truth, so a server restart between the
 * charge and the save no longer loses the refund (the stale sweeper
 * in lib/clip-charge-obligations.ts resolves orphaned rows).
 */
export const chargedTasks = new Map<string, { userId: string; credits: number; refunded: boolean }>();

/* Write the durable charge→refund obligation for a charge that just
   landed. A failed record must never break clip delivery — it is
   logged CRITICAL and the in-memory entry above remains the fallback
   (the pre-D3 behavior for this one task). */
async function recordDurableClipCharge(
  log: Request["log"],
  taskId: string,
  userId: string,
  credits: number,
  projectId: string | null,
): Promise<void> {
  try {
    await recordClipCharge({ taskId, userId, credits, projectId });
  } catch (err) {
    log.error(
      { err, taskId, userId, credits },
      "[runway-clip] CRITICAL: durable clip-charge record failed — refund protection is in-memory only for this task",
    );
  }
}

async function downloadToFile(url: string, dest: string): Promise<void> {
  const res = await fetchPublicUrl(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url.slice(0, 80)}`);
  const ws = createWriteStream(dest);
  await pipeline(res.body as Parameters<typeof pipeline>[0], ws);
}

function cleanup(f: string) {
  try { if (existsSync(f)) unlinkSync(f); } catch { /* best-effort */ }
}

/**
 * The provider's raw `task.failure` string is explicitly documented as
 * "not recommended to return to users directly without adding context" —
 * it never reaches the user. We map the machine-readable `failureCode`
 * to a clear, provider-free, actionable message — most importantly for
 * content-moderation rejections of the reference photo, which should
 * never look like a generic/confusing failure. Anything unrecognized
 * gets the house failure sentence (the caller refunds the reserve on
 * this path); the raw failure text is logged by the caller only.
 */
function describeRunwayFailure(failureCode: string | null, rawFailure: string | null): string {
  void rawFailure;
  const code = (failureCode ?? "").toUpperCase();
  if (code.includes("MODERATION") || code.includes("SAFETY") || code.includes("CONTENT")) {
    return "The reference photo was rejected by content moderation. Try a different vault photo, or remove it to generate from the text prompt alone.";
  }
  if (code.includes("INPUT_PREPROCESSING") || code.includes("IMAGE") || code.includes("ASSET")) {
    return "We couldn't process the reference photo. Try a different image — it may be corrupted, too small, or an unsupported format.";
  }
  return "Clip generation failed — your Visual Bucs were refunded. Please try again.";
}

/**
 * Grabs the last frame of a previously-generated clip and uploads it to
 * Supabase Storage so it can be used as Runway's `promptImage` for the next
 * scene — chaining wardrobe/lighting/pose across scenes instead of resetting
 * to the static vault photo every time. Returns a short-lived signed HTTPS
 * URL (Runway requires a public HTTPS URL) or null on any failure so callers
 * can fall back to the vault photo.
 */
async function extractLastFrameUrl(clipUrl: string): Promise<string | null> {
  const tmpVideo = path.join(os.tmpdir(), `chain-src-${randomUUID()}.mp4`);
  const tmpFrame = path.join(os.tmpdir(), `chain-frame-${randomUUID()}.jpg`);

  try {
    await downloadToFile(clipUrl, tmpVideo);

    await new Promise<void>((resolve, reject) => {
      /* Seek to ~1s before end-of-file and grab the single last decodable frame. */
      const ff = spawn("ffmpeg", [
        "-y",
        "-sseof", "-1",
        "-i", tmpVideo,
        "-update", "1",
        "-q:v", "2",
        "-frames:v", "1",
        tmpFrame,
      ]);
      let stderr = "";
      ff.stderr.on("data", (d) => { stderr += d.toString(); });
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0 && existsSync(tmpFrame)) resolve();
        else reject(new Error(`ffmpeg last-frame extraction exited ${code}: ${stderr.slice(-400)}`));
      });
    });

    const objectName = `chain-frames/${randomUUID()}.jpg`;
    const storageRef = await uploadMediaToSupabaseStorage(objectName, readFileSync(tmpFrame), "image/jpeg");
    /* Runway needs a plain HTTPS URL — mint one (consumed immediately as promptImage). */
    const signed = await refreshSupabaseStorageUrl(storageRef);
    return signed.startsWith("http") ? signed : null;
  } catch {
    return null;
  } finally {
    cleanup(tmpVideo);
    cleanup(tmpFrame);
  }
}

/** DEV: confirm RUNWAYML_API_SECRET exists without revealing its value */
router.get("/generate-runway-clip/debug-check", requireAuth, (_req, res) => {
  const key = process.env["RUNWAYML_API_SECRET"];
  res.json({ secretExists: !!key, secretLength: key ? key.length : 0 });
});

/* ─────────────────────────────────────────────────────────────────────────────
   POST /generate-runway-clip
   1. Credit pre-check — always enforced (no dev bypass).
   2. RESERVE the charge (ruling #43) — a refused reserve refuses the submit.
   3. Submit job to Runway/Veo.
   4. Track task in pendingTasks — credits RESERVED, confirmed at the success poll.
   5. Return { taskId }.
───────────────────────────────────────────────────────────────────────────── */
/* ── Request validation ── */
const runwayClipSchema = z.object({
  promptText: z.string().max(5000).optional(),
  negativePrompt: z.string().max(2000).optional().nullable(),
  ratio: z.enum(["1280:720", "720:1280", "960:960", "1080:1350"]).optional(),
  /** Requested output format (#30): "16:9" | "9:16" | "1:1" (square) |
   *  "4:5" (feed portrait). Wins over `ratio` when both are sent. Native
   *  vs reframe delivery is resolved per model in clip-pricing.ts and
   *  reported back — never silently cropped. A locked pack's ratio wins
   *  over this field, exactly as it wins over `ratio`. */
  format: z.enum(["16:9", "9:16", "1:1", "4:5"]).optional(),
  projectId: z.string().max(100).optional().nullable(),
  referenceImageUrl: z.string().max(2048).optional().nullable(),
  /** Final frame of the immediately-preceding scene's clip, used to chain
   *  wardrobe/lighting/pose across scenes. Falls back to referenceImageUrl
   *  (vault photo) when absent or unusable. */
  previousClipUrl: z.string().max(2048).optional().nullable(),
  /** Optional end-frame (last-frame) keyframe image: the visual the clip
   *  must land on. Only forwarded to models whose API accepts a last frame
   *  (seedance2_5, veo3_1 — see CLIP_END_FRAME_SUPPORT in clip-pricing.ts);
   *  gen4.5's PromptImage type allows position 'first' only, so the field
   *  is dropped for it. Part of the existing generation charge — no
   *  separate price. A locked pack's ingredient wins over this field. */
  endFrameImageUrl: z.string().max(2048).optional().nullable(),
  /** Video model: "gen4.5" (default, 5s), "seedance2_5" (premium, up to
   *  30s), or "veo3_1" (Cinematic premium upsell, 1,200 VB per 8s clip —
   *  owner ruling Oct 27, 2026; VEO_PRICING_APPROVED). */
  model: z.enum(["gen4.5", "seedance2_5", "veo3_1"]).optional(),
  /** Requested clip length in seconds. Only honored for seedance2_5 (3–30s). */
  durationSec: z.number().finite().min(1).max(60).optional(),
  /** Output resolution tier for seedance2_5. */
  resolution: z.enum(["720p", "1080p"]).optional(),
  /** Draft mode: cheap 480p preview for iterating on a shot. Only for seedance2_5.
   *  The response includes the seed — re-submit with the same seed +
   *  resolution "1080p" to enhance the keeper to full res. */
  draft: z.boolean().optional(),
  /** Explicit seed for reproducible generations (0–4294967295). The server
   *  generates one when omitted; the response always includes the seed used. */
  seed: z.number().int().min(0).max(4294967295).optional(),
  /** Locked pre-production pack + shot: when present, the prompt, negative
   *  prompt, model, duration, and ratio come from the pack's locked
   *  ingredients — the client's promptText is ignored. */
  packId: z.string().max(100).optional().nullable(),
  shotNumber: z.number().int().min(0).max(1000).optional().nullable(),
  /** Viral Effects (lib/scene-effects.ts): generation-time effect recipe
   *  ids picked in Scene Studio, woven into the prompt at submission.
   *  Stacked cap enforced here; unknown ids 400 below — never silently
   *  dropped. Effects ride this generation's existing charge. */
  effectIds: z.array(z.string().trim().min(1).max(64)).max(MAX_STACKED_EFFECTS).optional(),
  /** The scene's REFERENCE SET — labeled images (character / location /
   *  product / style) the generation should match. How much of the set a
   *  model actually receives is decided per model in clip-references.ts
   *  (Seedance takes the set; single-image models take the priority
   *  reference) and reported back in the response's `references` block —
   *  never silently dropped. Ignored in pack mode: a locked pack's own
   *  reference set is the source of truth. */
  referenceSet: z
    .array(
      z.object({
        role: z.enum(["character", "location", "product", "style"]),
        url: z.string().max(2048),
        label: z.string().max(200).optional(),
        source: z.string().max(60).optional(),
      }),
    )
    .max(12)
    .optional(),
});

const submitRunwayClipHandler = async (req: Request, res: Response) => {
  const parsed = runwayClipSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid runway clip request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { promptText, negativePrompt, ratio, format, projectId, referenceImageUrl, previousClipUrl, endFrameImageUrl, model, durationSec, resolution, draft, seed, packId, shotNumber, effectIds, referenceSet } = parsed.data;

  /* ── Locked pack mode: everything comes from the locked-in ingredients ─── */
  let lockedIngredients: PackIngredients | null = null;
  if (packId) {
    try {
      const pack = await getLockedPack(req.userId!, String(packId));
      const list = (pack.ingredients as PackIngredients[] | null) ?? [];
      lockedIngredients = list.find((g) => g.shotNumber === Number(shotNumber)) ?? null;
      if (!lockedIngredients) {
        res.status(404).json({ error: `Shot ${shotNumber} is not in the locked pack.` });
        return;
      }
    } catch (err: any) {
      /* W7-D04 (artist-voices cousin rule): getLockedPack's house
         throws carry a numeric status and keep their message; a raw
         DB/storage error has none → 500 + house fallback, raw to log. */
      if (typeof err?.status === "number") {
        res.status(err.status).json({ error: err?.message ?? "Failed to load the locked pack." });
      } else {
        req.log.error({ err }, "[runway-clip] locked pack load failed");
        res.status(500).json({ error: "Failed to load the locked pack." });
      }
      return;
    }
  }

  /* Locked pack look picks weave into the locked prompt through the shared
     composer (lib/scene-look.ts); a pack without picks is byte-identical. */
  const effectivePrompt = lockedIngredients
    ? weaveLookIntoPrompt(lockedIngredients.prompt, { look: lockedIngredients.look })
    : promptText;
  const effectiveNegative = lockedIngredients?.negativePrompt ?? negativePrompt;
  /* The end frame rides the locked pack like every other ingredient: a
     locked shot's end frame wins over the per-request field. */
  const effectiveEndFrame = lockedIngredients?.endFrameImageUrl ?? endFrameImageUrl;
  const effectiveModel = lockedIngredients?.model ?? model;
  const effectiveDuration = lockedIngredients?.durationSec ?? durationSec;
  const effectiveRatio = (lockedIngredients?.ratio === "1280:720" ? "1280:720" : "720:1280") as "1280:720" | "720:1280";

  if (!effectivePrompt?.trim()) {
    res.status(400).json({ error: "promptText is required" });
    return;
  }

  /* ── Viral Effects resolution ────────────────────────────────────────────
     Resolve the creator's picked effect recipes before any pricing gate
     or provider work: an unknown id is a client bug and 400s here rather
     than silently generating without the effect the creator picked. In
     pack mode the effect still applies — it is generation-time direction
     layered over the locked prompt, not a prompt override. */
  const { recipes: effectRecipes, unknownIds: unknownEffectIds } = resolveEffectRecipes(effectIds);
  if (unknownEffectIds.length > 0) {
    res.status(400).json({
      error: "unknown_effect",
      message: `Unknown effect: ${unknownEffectIds.join(", ")}. Pick effects from the Viral Effects rail.`,
    });
    return;
  }
  const effectBlock = weaveEffectsBlock(effectRecipes);
  const effectsApplied = effectRecipes.map((r) => r.id);

  /* ── Model + duration resolution ───────────────────────────────────────── */
  const plan = resolveClipPlan({
    model: effectiveModel,
    durationSec: effectiveDuration,
    resolution,
    ratio,
    /* Locked packs keep their locked ratio — the pack wins over the
       body's format exactly as it wins over the body's ratio. */
    format: lockedIngredients ? (effectiveRatio === "1280:720" ? "16:9" : "9:16") : format,
    draft,
    creditsPerSec720p: SEEDANCE_CREDITS_PER_SEC_720P,
    creditsPerSec1080p: SEEDANCE_CREDITS_PER_SEC_1080P,
    creditsPerSecDraft: SEEDANCE_CREDITS_PER_SEC_DRAFT,
    creditsPerSecVeo: VEO_CREDITS_PER_SEC,
  });
  const useSeedance = plan.useSeedance;
  const useVeo = plan.useVeo;
  const isDraft = plan.isDraft;
  const resolvedDurationSec = plan.durationSec;
  /* Duration-proportional pricing for the premium model; flat 5 for gen4.5. */
  const creditCost = plan.creditCost;

  /* ── Seedance pricing approval gate ──────────────────────────────────────
     The per-scene Seedance price is a proposal until the user approves it.
     Refuse here — BEFORE reference resolution, the Runway submission, the
     credit pre-check, and pending-task tracking — so no scene generation can
     run and no credits can move until the price is approved. Flip
     SEEDANCE_PRICING_APPROVED in clip-pricing.ts (reviewed commit) after the
     user's explicit approval. */
  if (useSeedance && !SEEDANCE_PRICING_APPROVED) {
    req.log.warn(
      { userId: req.userId, pricingVersion: SEEDANCE_PRICING_VERSION },
      "[runway-clip] Seedance submission BLOCKED — pricing pending user approval",
    );
    res.status(402).json({
      error: "seedance_pricing_pending_approval",
      message:
        "Seedance 2.5 scene pricing is pending approval, so generations are paused. No Visual Bucs were charged and no video was generated.",
      pricingVersion: SEEDANCE_PRICING_VERSION,
    });
    return;
  }

  /* ── Veo 3.1 pricing approval gate (same pattern as Seedance) ────────────
     Refuse BEFORE any Gemini call, credit check, or pending-task tracking. */
  if (useVeo && !VEO_PRICING_APPROVED) {
    req.log.warn(
      { userId: req.userId, pricingVersion: VEO_PRICING_VERSION },
      "[runway-clip] Veo 3.1 submission BLOCKED — pricing pending user approval",
    );
    res.status(402).json({
      error: "veo_pricing_pending_approval",
      message:
        "Veo 3.1 scene pricing is pending approval, so generations are paused. No Visual Bucs were charged and no video was generated.",
      pricingVersion: VEO_PRICING_VERSION,
    });
    return;
  }

  /* ── Reference image resolution ──────────────────────────────────────────
     Priority: 1) last frame of the previous scene's clip (continuity chain),
     2) the Artist Vault reference photo, 3) text-only (no image reference).
     Runway's image-to-video flow requires a public HTTPS URL. ─────────────── */
  let prevClip = previousClipUrl?.trim();
  /* The frontend may send a stable storage ref (supabase://…) instead of a
     signed URL — mint a fetchable HTTPS URL first so scene chaining keeps
     working regardless of which form arrives. */
  if (prevClip && !/^https:\/\//i.test(prevClip) && parseSupabaseStorageRef(prevClip)) {
    const resolved = await refreshSupabaseStorageUrl(prevClip);
    prevClip = resolved.startsWith("http") ? resolved : undefined;
  }
  const hasPrevClip = !!prevClip && /^https:\/\//i.test(prevClip);

  let refImage: string | undefined;
  let referenceSource: "previous_scene" | "vault_photo" | "none" = "none";

  if (hasPrevClip) {
    req.log.info({ prevClip: prevClip!.slice(0, 80) }, "[runway-clip] attempting scene-chain last-frame extraction");
    const chainedFrame = await extractLastFrameUrl(prevClip!);
    if (chainedFrame) {
      refImage = chainedFrame;
      referenceSource = "previous_scene";
      req.log.info("[runway-clip] using previous scene's last frame as reference");
    } else {
      req.log.warn("[runway-clip] last-frame extraction failed — falling back to vault photo");
    }
  }

  if (!refImage) {
    const vaultRef = referenceImageUrl?.trim();
    if (vaultRef && /^https:\/\//i.test(vaultRef)) {
      refImage = vaultRef;
      referenceSource = "vault_photo";
    }
  }

  /* ── Reference SET planning (multi-reference generation) ───────────────
     The scene's reference set comes from the locked pack when in pack
     mode (the client's set is ignored — the lock is the truth), else
     from the request body. What each model actually receives is planned
     in clip-references.ts from the model's real input shape: Seedance
     2.5 takes the set as reference images; Gen-4.5 / Veo take a single
     first frame (the anchor, else the highest-priority set member —
     character first). Reductions are reported, never silent.
     The resolved single image above (chain frame / vault photo) is the
     plan's ANCHOR — except in pack mode with a locked set, where a
     client-sent photo must not override the lock (the chain frame still
     anchors continuity). Legacy packs without a set keep today's
     behavior, with their locked plates riding as product references. */
  const hasLockedSet = !!lockedIngredients?.referenceSet?.length;
  let effectiveSet: SceneReference[] = [];
  if (lockedIngredients) {
    if (hasLockedSet) {
      effectiveSet = lockedIngredients.referenceSet!.map((r) => ({
        role: r.role,
        url: r.url,
        label: r.label,
        source: r.source,
      }));
    } else if (lockedIngredients.referenceAssetUrls?.length) {
      effectiveSet = lockedIngredients.referenceAssetUrls.map((url, i) => ({
        role: "product" as const,
        url,
        label: `Locked pack reference ${i + 1}`,
        source: "legacy",
      }));
    }
  } else if (referenceSet?.length) {
    effectiveSet = referenceSet.map((r) => ({
      role: r.role,
      url: r.url,
      label: r.label ?? "",
      source: r.source ?? "upload",
    }));
  }
  const anchorUrl = hasLockedSet
    ? referenceSource === "previous_scene"
      ? refImage ?? null
      : null
    : refImage ?? null;
  const planModel: ClipModel = useVeo ? "veo3_1" : useSeedance ? "seedance2_5" : "gen4.5";
  const refPlan = planClipReferences({
    model: planModel,
    referenceSet: effectiveSet,
    anchorUrl,
    anchorKind: referenceSource === "previous_scene" ? "previous_scene" : "single_photo",
  });
  const useImageRef = refPlan.submittedUrls.length > 0;
  /* ── Feed-format delivery resolution (#30) ──────────────────────────────
     Re-resolved now that reference reality is known: gen4.5's native
     square exists only in image-to-video, so the plan-time answer (made
     before references resolved) can upgrade to native here. Seedance and
     Veo answers are mode-independent and match the plan. The result
     drives the provider ratio, the POST response, and the poll-time
     Smart Reframe — one resolution, reported honestly. */
  const fmtDelivery = resolveFormatDelivery({
    model: plan.model,
    format: plan.format,
    hasImageRef: useImageRef,
    resolution,
    draft: isDraft,
  });
  const pendingFormat: PendingFormatDelivery = {
    format: fmtDelivery.format,
    delivery: fmtDelivery.delivery,
    reframeTarget: fmtDelivery.reframeTarget,
    notice: fmtDelivery.notice,
  };
  /* Legacy badge semantics, kept truthful under sets: a set-driven
     submission whose first image is the character reads as the vault
     photo it is; anchor-driven submissions keep their existing source. */
  const responseReferenceSource: typeof referenceSource = anchorUrl
    ? referenceSource
    : refPlan.submittedFromSet > 0 &&
        effectiveSet.find((r) => r.url === refPlan.submittedUrls[0])?.role === "character"
      ? "vault_photo"
      : referenceSource;
  let referencesReport = {
    mode: refPlan.mode,
    submitted: refPlan.submittedUrls.length,
    inSet: refPlan.setSize,
    reduced: refPlan.reduced,
    note: refPlan.note,
  };

  /* ── End-frame resolution ────────────────────────────────────────────────
     Only models whose provider API accepts a last frame ever see the end
     frame (seedance2_5 / veo3_1). For gen4.5 it is dropped here — the SDK's
     Gen4_5.PromptImage position is 'first' only — so the parameter is
     absent from the provider request, never sent-and-ignored. A stable
     storage ref is minted to HTTPS exactly like the chaining clip URL. */
  let endFrameUrl: string | undefined;
  if (modelSupportsEndFrame(plan.model)) {
    let ef = effectiveEndFrame?.trim();
    if (ef && !/^https:\/\//i.test(ef) && parseSupabaseStorageRef(ef)) {
      const resolved = await refreshSupabaseStorageUrl(ef);
      ef = resolved.startsWith("http") ? resolved : undefined;
    }
    if (ef && /^https:\/\//i.test(ef)) {
      endFrameUrl = ef;
    } else if (ef) {
      req.log.warn("[runway-clip] end frame supplied but not a usable HTTPS URL — generating without it");
    }
  }

  /* ── End-frame precedence over the reference set (stack5 integration) ──
     When a valid end frame will actually be submitted for Seedance, the
     keyframe submission wins over the reference-images plan (the SDK
     forbids mixing positioned keyframes with unpositioned references):
     only the plan's anchor-first image rides, as the 'first' keyframe.
     The report is rewritten to what truly rode, so the un-sent set
     members are reported — never silently dropped. */
  if (useSeedance && endFrameUrl && refPlan.mode === "reference_images") {
    const firstUrl = refPlan.submittedUrls[0];
    const firstFromSet = firstUrl ? effectiveSet.some((r) => r.url === firstUrl) : false;
    const notSent = refPlan.setSize - (firstFromSet ? 1 : 0);
    referencesReport = {
      mode: firstUrl ? "single" : "none",
      submitted: firstUrl ? 1 : 0,
      inSet: refPlan.setSize,
      reduced: notSent > 0,
      note: notSent > 0
        ? `An end frame was set for this scene, so the clip was made with first/last keyframes — keyframe mode can't mix with reference images, so ${notSent} of your ${refPlan.setSize} reference images weren't sent.`
        : refPlan.note,
    };
  }

  const apiKey = process.env["RUNWAYML_API_SECRET"];
  // Veo 3.1 runs on Gemini, never touches Runway — don't block it on the
  // Runway key.
  if (!apiKey && !useVeo) {
    res.status(500).json({ error: "This feature isn't available right now — nothing was charged." });
    return;
  }

  /* ── Credit pre-check — always enforced ── */
  const currentCredits = req.userCredits ?? 0;
  req.log.info(
    { userId: req.userId, currentCredits, requiredCredits: creditCost, model: plan.model },
    "[runway-clip] credit check started",
  );

  if (currentCredits < creditCost) {
    req.log.info(
      { userId: req.userId, currentCredits, requiredCredits: creditCost },
      "[runway-clip] credit check FAILED — insufficient credits",
    );
    res.status(402).json({
      error: "out_of_credits",
      message: "Not enough Visual Bucs. Please Buy more Visual Bucs to continue.",
    });
    return;
  }

  req.log.info(
    { userId: req.userId, currentCredits, requiredCredits: creditCost },
    "[runway-clip] credit check PASSED",
  );

  /* ── RESERVE at submit (ruling #43) ────────────────────────────────
     Charge BEFORE either provider submission, through chargeCredits
     (fresh balance read — the snapshot above is only the fast path).
     Veo's task id is ours (veo-<uuid>), minted here so the charge
     keys to it directly ('gen-charge:<taskId>', as today); Runway /
     Seedance mint their task id at the provider, so their charge
     keys to a submit-minted job id and the intent row recorded after
     submission carries the key in extra.chargeKey. A refused charge
     refuses the submit (the snapshot's 402 shape) — the provider is
     never called. */
  const veoTaskId = useVeo ? `veo-${randomUUID()}` : null;
  const chargeTaskOrJobId = veoTaskId ?? `job-${randomUUID()}`;
  const chargeKey = generationChargeKey(chargeTaskOrJobId);
  const reserveAction = useVeo ? "Veo Video Clip" : "Runway Video Clip";
  const reserve = await chargeGenerationReserve({
    userId: req.userId!,
    credits: creditCost,
    projectId: projectId ?? null,
    action: reserveAction,
    chargeKey,
  });
  if (!reserve.ok) {
    if (reserve.reason === "insufficient") {
      res.status(402).json({
        error: "out_of_credits",
        message: "Not enough Visual Bucs. Please Buy more Visual Bucs to continue.",
      });
      return;
    }
    if (reserve.reason === "disabled") {
      res.status(403).json({ error: "credits_disabled", message: "Credit spending is not enabled for this account." });
      return;
    }
    req.log.error({ err: reserve.err }, "[runway-clip] reserve charge failed at submit — submission refused");
    res.status(500).json({ error: "Could not reserve your Visual Bucs. Please try again." });
    return;
  }
  /* Provider submission failure after the reserve: refund in full
     in-request — no poll will ever come for a task that never was. */
  const refundSubmitReserve = async () => {
    const out = await refundOrFailGenerationIntent(generationChargeIntentStore, chargeTaskOrJobId, {
      userId: req.userId!,
      credits: creditCost,
      projectId: projectId ?? null,
      action: reserveAction,
      extra: null,
      intentStatus: null,
      source: "memory",
      reserved: true,
      chargeKey,
    }, "submission failed");
    if (out === "refund_failed") {
      req.log.error({ taskId: chargeTaskOrJobId, userId: req.userId }, "[runway-clip] CRITICAL: submission-failure refund failed — reserve stands under the job/task id for manual reconciliation");
    }
  };

  /* ── Motion enhancement ────────────────────────────────────────────────────
     Always inject motion direction so Runway generates real moving video
     instead of a still-image-style clip.
  ───────────────────────────────────────────────────────────────────────── */
  const MOTION_DIRECTIVE =
    "Real moving video: artist moves naturally with subtle body motion, " +
    "head turns, and live performance energy. " +
    "Slow tracking shot or cinematic handheld camera movement throughout. " +
    "Background has natural movement — light flicker, depth shifts, " +
    "street or environmental atmosphere in motion.";

  const OUTRO_DIRECTIVE =
    "Emotional closing shot: slow walk away, camera pulls back gradually, " +
    "gentle wind and shifting light, cinematic fade-out energy.";

  /* Lip-sync-friendly cinematography: appended to Seedance generations so
     downstream lip-sync jobs get a forward-facing, clearly-visible mouth —
     the single biggest lever on lip-sync quality. */
  const PERFORMANCE_DIRECTIVE =
    "Performance framing for lip sync: performer faces the camera directly, " +
    "mouth clearly visible and well lit, stable medium close-up, minimal " +
    "head turns, no hands or objects covering the mouth, smooth and minimal " +
    "camera movement.";

  const AVOID_TERMS =
    "frozen pose, static portrait, still image, slideshow, photo animation, " +
    "no camera movement, no body movement";

  /* Detect outro / closing scene from the prompt text */
  const isOutro = /\b(outro|closing|final scene|ending|walk away|farewell|fade out)\b/i.test(
    effectivePrompt,
  );

  const base = effectivePrompt.trim().slice(0, 480);
  const motionBlock = `${MOTION_DIRECTIVE}${isOutro ? ` ${OUTRO_DIRECTIVE}` : ""}`;
  /* Locked pack continuity: the ingredients' continuity notes ride along. */
  const continuityBlock = lockedIngredients?.continuityNotes?.trim()
    ? ` Continuity lock: ${lockedIngredients.continuityNotes.trim()}`.slice(0, 200)
    : "";
  /* Viral Effects weave — "" when no effects are picked, so a no-effect
     generation's prompt stays byte-identical to before this rail existed. */
  const content = `${base} ${motionBlock}${effectBlock}${continuityBlock}`.trim();

  const neg = effectiveNegative?.trim();
  const avoidBlock = [neg, AVOID_TERMS].filter(Boolean).join(", ");
  /* gen4.5 image-to-video caps promptText at 1000 UTF-16 code units; text-to-video allows more. */
  const promptCap = useImageRef ? 1000 : 1400;
  const finalPrompt = `${content} | Avoid: ${avoidBlock}`.slice(0, promptCap);

  /* ── Veo 3.1 (Google) path: cinematic clips with native audio ────────────
     Async like Runway: submit the long-running operation, track it in
     pendingTasks under a veo-<uuid> id, and let the GET poller below drive
     it to completion. The reserve already landed above (ruling #43);
     the poller confirms it on success and refunds it on failure. */
  if (useVeo) {
    try {
      let imageBase64: string | undefined;
      let imageMimeType: string | undefined;
      if (refPlan.singleUrl) {
        try {
          const imgRes = await fetchPublicUrl(refPlan.singleUrl, { signal: AbortSignal.timeout(60_000) });
          if (imgRes.ok) {
            const buf = Buffer.from(await imgRes.arrayBuffer());
            if (buf.length > 0 && buf.length <= 8 * 1024 * 1024) {
              imageBase64 = buf.toString("base64");
              imageMimeType = imgRes.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
            }
          }
        } catch {
          req.log.warn("[runway-clip] Veo reference image fetch failed — text-to-video fallback");
        }
      }
      /* End frame (Veo 3.1 first/last-frame interpolation): fetched with
         the same discipline as the first frame. Veo never accepts a lone
         last frame, so it is only forwarded when a first frame landed. */
      let lastFrameBase64: string | undefined;
      let lastFrameMimeType: string | undefined;
      if (endFrameUrl && imageBase64) {
        try {
          const efRes = await fetchPublicUrl(endFrameUrl, { signal: AbortSignal.timeout(60_000) });
          if (efRes.ok) {
            const buf = Buffer.from(await efRes.arrayBuffer());
            if (buf.length > 0 && buf.length <= 8 * 1024 * 1024) {
              lastFrameBase64 = buf.toString("base64");
              lastFrameMimeType = efRes.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
            }
          }
        } catch {
          req.log.warn("[runway-clip] Veo end-frame fetch failed — generating without an end frame");
        }
      }
      /* Veo generates its own audio natively (dialogue/SFX/ambience) — that
         is its signature strength, so unlike Seedance we leave it on. */
      const veoPrompt = `${content} ${PERFORMANCE_DIRECTIVE}`.slice(0, 4000);
      const operation = await submitVeoVideo({
        prompt: veoPrompt,
        /* Veo emits only 16:9/9:16: for feed formats fmtDelivery carries
           the nearest of those, and the poller reframes on delivery. */
        aspectRatio: fmtDelivery.providerRatio as "16:9" | "9:16",
        imageBase64,
        imageMimeType,
        lastFrameBase64,
        lastFrameMimeType,
        resolution: "720p",
      });
      pendingTasks.set(veoTaskId!, {
        userId: req.userId!,
        projectId: projectId ?? null,
        credits: creditCost,
        veoOperation: operation,
        formatDelivery: pendingFormat,
        chargeKey,
      });
      /* Durable reserve record (0317): the map entry dies with the
         process; this row lets a post-restart poll recover the task —
         including the Veo operation name, which exists nowhere else. */
      await recordGenerationReserve(generationChargeIntentStore, {
        taskId: veoTaskId!,
        rail: "runway-clip",
        userId: req.userId!,
        credits: creditCost,
        projectId: projectId ?? null,
        action: "Veo Video Clip",
        extra: { veoOperation: operation, formatDelivery: pendingFormat ?? null },
        chargeKey,
      });
      req.log.info({ taskId: veoTaskId, userId: req.userId, operation }, "[runway-clip] Veo 3.1 task submitted — credits reserved at submit");
      res.json({
        taskId: veoTaskId,
        referenceSource: responseReferenceSource,
        references: referencesReport,
        creditCost,
        model: "veo3_1",
        durationSec: resolvedDurationSec,
        endFrameUsed: !!lastFrameBase64,
        effectsApplied,
        format: fmtDelivery.format,
        delivery: fmtDelivery.delivery,
        formatNotice: fmtDelivery.notice,
      });
    } catch (err: unknown) {
      await refundSubmitReserve();
      const msg = err instanceof Error ? err.message : "Veo 3.1 submission failed";
      req.log.error({ err: msg }, "[runway-clip] Veo 3.1 submission failed — reserve refunded");
      res.status(500).json({ error: "Clip generation failed — your Visual Bucs were refunded. Please try again." });
    }
    return;
  }

  const client = new RunwayML({ apiKey });
  /* S27-72: effectiveRatio above is derived ONLY from locked-pack
     ingredients, so a non-pack submission used to reach the gen4.5
     provider as portrait 720:1280 no matter what ratio the client
     requested (the body ratio was honored only by the Seedance plan) —
     Video Studio's 16:9 picks rendered portrait. For NON-PACK
     submissions the gen4.5 provider ratio now honors the validated
     request-body ratio (the schema enum allows exactly "1280:720" |
     "720:1280"), defaulting to the previous portrait behavior when the
     body sends none — callers that hard-send 720:1280 (Scene Studio,
     Music Video Timeline) are unaffected. Locked-pack submissions keep
     effectiveRatio exactly as before (the pack wins over the body), and
     the Seedance (seedanceRatio) and Veo (effectiveRatio) paths are
     untouched. */
  const resolvedRatio = lockedIngredients ? effectiveRatio : (ratio ?? effectiveRatio);
  /* #30: for NON-PACK submissions the gen4.5 provider ratio comes from the
     feed-format resolution (which for 16:9/9:16 equals the legacy
     resolvedRatio above, since plan.format derives from the same body
     ratio when no explicit format is sent). Feed formats get their native
     ratio where the model supports one (gen4.5 image-to-video square:
     "960:960") or the nearest supported ratio + poll-time reframe. */
  const gen45Ratio = lockedIngredients ? resolvedRatio : fmtDelivery.providerRatio;
  /* Seedance 2.5 resolution mapping: 720p stays at the base ratio, 1080p
     steps up to the full-HD variant. Generated audio is always off — music
     videos get their audio from the song, not the video model. */
  const seedanceRatio = plan.seedanceRatio;

  req.log.info(
    { userId: req.userId, ratio: effectiveRatio, mode: useImageRef ? "image-to-video" : "text-to-video", model: effectiveModel, durationSec: resolvedDurationSec, packId: packId ?? null, shotNumber: shotNumber ?? null },
    "[runway-clip] Runway generation started",
  );

  try {
    /* Seedance 2.5 prompt: the model accepts up to 15000 characters, so keep
       the lip-sync-friendly performance direction intact instead of the
       aggressive truncation gen4.5 needs. */
    const seedancePrompt = `${content} ${PERFORMANCE_DIRECTIVE} | Avoid: ${avoidBlock}`.slice(0, 4000);

    /* Explicit seed for reproducibility — the draft→enhance flow re-submits
       with the draft's seed at 1080p to preserve its composition/motion.
       Random when the client doesn't supply one. */
    const resolvedSeed = useSeedance
      ? (typeof seed === "number" ? seed : Math.floor(Math.random() * 4294967296))
      : undefined;

    /* Image-to-video: anchor the artist's face/look to their references so
       every generated scene keeps the same visual identity. Seedance 2.5
       receives the reference SET (unpositioned reference images) when the
       plan says so; Gen-4.5 receives the single planned image. Falls back
       to text-to-video when the plan submits no image. */
    /* Seedance end-frame keyframes take precedence over the set: when an
       end frame is set, promptImage becomes the positioned keyframe array
       — the plan's anchor-first image (when one resolved) at 'first', the
       end frame at 'last'. Seedance's keyframe mode cannot mix positioned
       and unpositioned images, so the first frame is positioned too. With
       no end frame the request keeps its exact planned shape (reference
       array / plain string / text-to-video). gen4.5 never reaches this
       branch's keyframes — endFrameUrl is only resolved for models that
       support it. */
    const task = useSeedance
      ? endFrameUrl || refPlan.mode === "reference_images"
        ? await client.imageToVideo.create({
            model: "seedance2_5",
            promptImage: endFrameUrl
              ? [
                  ...(refPlan.submittedUrls[0] ? [{ uri: refPlan.submittedUrls[0], position: "first" as const }] : []),
                  { uri: endFrameUrl, position: "last" as const },
                ]
              : (refPlan.promptImage as Array<{ uri: string }>),
            promptText: seedancePrompt,
            duration: resolvedDurationSec,
            ratio: seedanceRatio,
            audio: false,
            seed: resolvedSeed,
          })
        : refPlan.mode === "single"
        ? await client.imageToVideo.create({
            model: "seedance2_5",
            promptImage: refPlan.singleUrl!,
            promptText: seedancePrompt,
            duration: resolvedDurationSec,
            ratio: seedanceRatio,
            audio: false,
            seed: resolvedSeed,
          })
        : await client.textToVideo.create({
            model: "seedance2_5",
            promptText: seedancePrompt,
            duration: resolvedDurationSec,
            ratio: seedanceRatio,
            audio: false,
            seed: resolvedSeed,
          })
      : useImageRef
      ? await client.imageToVideo.create({
          model: "gen4.5",
          promptImage: refPlan.singleUrl!,
          promptText: finalPrompt,
          duration: 5,
          /* i2v union includes native square + 3:4 — see clip-pricing. */
          ratio: gen45Ratio as "1280:720" | "720:1280" | "1104:832" | "960:960" | "832:1104" | "1584:672",
          contentModeration: { publicFigureThreshold: "low" },
        })
      : await client.textToVideo.create({
          model: "gen4.5",
          promptText: finalPrompt,
          duration: 5,
          /* t2v union is only wide/vertical; feed formats arrive here as
             their nearest of the two and are reframed at delivery. */
          ratio: gen45Ratio as "1280:720" | "720:1280",
        });

    pendingTasks.set(task.id, { userId: req.userId!, projectId: projectId ?? null, credits: creditCost, formatDelivery: pendingFormat, chargeKey });
    /* Durable reserve record (0317): survives the restarts the
       in-memory map cannot — the success poll confirms from this row
       when the map entry is gone, a failure poll refunds from it. */
    await recordGenerationReserve(generationChargeIntentStore, {
      taskId: task.id,
      rail: "runway-clip",
      userId: req.userId!,
      credits: creditCost,
      projectId: projectId ?? null,
      action: "Runway Video Clip",
      extra: { formatDelivery: pendingFormat ?? null },
      chargeKey,
    });
    req.log.info({ taskId: task.id, userId: req.userId }, "[runway-clip] task submitted — credits reserved at submit");

    res.json({
      taskId: task.id,
      referenceSource: responseReferenceSource,
      references: referencesReport,
      creditCost,
      model: useSeedance ? "seedance2_5" : "gen4.5",
      durationSec: resolvedDurationSec,
      endFrameUsed: useSeedance && !!endFrameUrl,
      effectsApplied,
      format: fmtDelivery.format,
      delivery: fmtDelivery.delivery,
      formatNotice: fmtDelivery.notice,
      ...(useSeedance ? { seed: resolvedSeed, isDraft } : {}),
    });
  } catch (err: unknown) {
    await refundSubmitReserve();
    const msg = err instanceof Error ? err.message : "Clip submission failed";
    req.log.error({ err: msg }, "[runway-clip] submission failed — reserve refunded");
    res.status(500).json({ error: "Clip generation failed — your Visual Bucs were refunded. Please try again." });
  }
};

router.post("/generate-runway-clip", requireAuth, generationLimiter, submitRunwayClipHandler);

/* Operator core (Phase 2 Lane E): the Tier 3 generate.video tool
   submits through this exact handler in-process (lib/rail-core) —
   same pre-check and same reserve-at-submit charge as the page's
   flow. (HTTP rate limiting stays on the route; the operator path
   carries the executor's own gates.) */
export async function runSubmitRunwayClip(
  deps: RailCoreDeps,
  body: unknown,
): Promise<RailCoreResult> {
  return invokeRailHandler(submitRunwayClipHandler as never, deps, { body });
}

/* ─────────────────────────────────────────────────────────────────────────────
   GET /generate-runway-clip/:taskId
   Poll Runway task status. Owner-only: a task recorded under another
   member (pending map or durable reserve row) is answered exactly
   like an unknown task — the finished clip's URL never leaves with
   the wrong member (launch-prep, Dec 7).
   - SUCCEEDED → confirm the submit reserve → record usage → return signed URL
   - FAILED/CANCELLED → refund the reserve in full → return error
   - Still running → return { status: "processing", progress }
───────────────────────────────────────────────────────────────────────────── */
/* ── Feed-format delivery at poll time (#30) ───────────────────────────────
   When the tracked delivery is "reframe", Smart-Reframe the downloaded
   clip to the target aspect before upload. On reframe failure the clip is
   still delivered in its generated ratio — but the response says exactly
   that (delivery "reframe_failed"), never a silent wrong-format clip and
   never a reframe labelled as native. No extra charge either way: the
   reframe is part of this generation's delivery. */
async function applyPendingReframe(
  log: Request["log"],
  taskId: string,
  tmpFile: string,
  fmt: PendingFormatDelivery | undefined,
): Promise<{ file: string; cleanupFile: string | null; fields: Record<string, unknown> }> {
  if (!fmt || fmt.delivery !== "reframe" || !fmt.reframeTarget) {
    return {
      file: tmpFile,
      cleanupFile: null,
      fields: fmt
        ? { format: fmt.format, delivery: fmt.delivery, formatNotice: fmt.notice }
        : {},
    };
  }
  const reframed = path.join(os.tmpdir(), `reframed-${randomUUID()}.mp4`);
  try {
    await reframeVideoFile(tmpFile, reframed, fmt.reframeTarget);
    log.info({ taskId, target: fmt.reframeTarget }, "[runway-clip] feed-format reframe applied on delivery");
    return {
      file: reframed,
      cleanupFile: reframed,
      fields: { format: fmt.format, delivery: "reframe", formatNotice: fmt.notice },
    };
  } catch (err) {
    cleanup(reframed);
    log.error({ err, taskId }, "[runway-clip] feed-format reframe FAILED — delivering generated ratio with an honest notice");
    return {
      file: tmpFile,
      cleanupFile: null,
      fields: {
        format: fmt.format,
        delivery: "reframe_failed",
        formatNotice: `Reframe to ${fmt.format === "1:1" ? "square" : "4:5"} failed — this clip is in its generated ratio, not ${fmt.format}.`,
      },
    };
  }
}

const pollRunwayClipHandler = async (req: Request, res: Response) => {
  const { taskId } = req.params as { taskId: string };

  /* ── Veo 3.1 poll branch ─────────────────────────────────────────────────
     Veo tasks are tracked under veo-<uuid> ids with the Gemini operation
     name in pendingTasks. Same money rules as Runway: charge only on
     success, once, guarded by pendingTasks presence. */
  if (taskId.startsWith("veo-")) {
    /* Resolve the task from the in-memory map OR the durable intent
       (Lane 4): the Veo operation name rides the intent's extra, so a
       restart no longer orphans a paid-for task as "unknown". */
    const memPending = pendingTasks.get(taskId);
    const resolved = await resolvePendingCharge(
      generationChargeIntentStore,
      taskId,
      memPending
        ? {
            userId: memPending.userId,
            credits: memPending.credits,
            projectId: memPending.projectId,
            action: "Veo Video Clip",
            extra: {
              veoOperation: memPending.veoOperation,
              formatDelivery: memPending.formatDelivery ?? null,
            },
            reserved: true,
            chargeKey: memPending.chargeKey,
          }
        : null,
    );
    const veoOperation =
      (typeof resolved?.extra?.["veoOperation"] === "string"
        ? (resolved.extra["veoOperation"] as string)
        : undefined) ?? memPending?.veoOperation;
    if (!resolved || !veoOperation) {
      res.json({ status: "failed", error: "Unknown or expired clip task." });
      return;
    }
    /* Ownership gate (launch-prep, Dec 7): the resolved record names
       the member who submitted this task — anyone else gets the exact
       unknown-task answer. No provider poll, no confirm, no refund,
       and the finished clip's URL never leaves with the wrong member.
       Mirrors the house job-poll pattern (`!job || job.userId !==
       req.userId` → not found) used by the sibling generation routes. */
    if (resolved.userId !== req.userId) {
      req.log.warn({ taskId, submitter: resolved.userId, poller: req.userId }, "[runway-clip] Veo poll by non-owner — refused as unknown task");
      res.json({ status: "failed", error: "Unknown or expired clip task." });
      return;
    }
    const pending = {
      userId: resolved.userId,
      credits: resolved.credits,
      projectId: resolved.projectId,
      veoOperation,
      formatDelivery:
        (resolved.extra?.["formatDelivery"] as PendingFormatDelivery | null | undefined) ??
        memPending?.formatDelivery,
    };
    try {
      const poll = await pollVeoOperation(pending.veoOperation);
      if (!poll.done) {
        res.json({ status: "processing", progress: null });
        return;
      }
      if (poll.error || !poll.videoUri) {
        /* Provider failure / no output — refund the reserve in full,
           exactly once (legacy rows: bookkeeping only). */
        pendingTasks.delete(taskId);
        await refundOrFailGenerationIntent(generationChargeIntentStore, taskId, resolved, poll.error ? "provider failed" : "no output");
        req.log.info({ taskId, error: poll.error }, "[runway-clip] Veo 3.1 task failed — reserve refunded");
        res.json({ status: "failed", error: "Clip generation failed — your Visual Bucs were refunded. Please try again." });
        return;
      }
      /* ── Download from Google, persist to Supabase Storage ──
         The reserve is CONFIRMED only after the clip is safely
         stored: if the download/upload fails, the reserve is
         refunded in full and the user can retry. */
      const tmpFile = path.join(os.tmpdir(), `veo-${randomUUID()}.mp4`);
      try {
        req.log.info({ taskId }, "[runway-clip] downloading clip from Veo");
        // 2026-10-12 OOM fix: stream Veo download + upload via disk —
        // the whole clip used to sit in RAM twice (download Buffer,
        // then upload).
        await downloadVeoVideoToFile(poll.videoUri, tmpFile);
        const delivery = await applyPendingReframe(req.log, taskId, tmpFile, pending.formatDelivery);
        try {
        const objectName = `clips/${randomUUID()}.mp4`;
        const storageRef = await uploadFileStreamToSupabaseStorage(SUPABASE_CLIPS_BUCKET, objectName, delivery.file, "video/mp4");
        const previewUrl = await refreshSupabaseStorageUrl(storageRef);

        /* ── Confirm the reserve through the durable intent (0317):
           NO second charge. Legacy pre-0317 rows still settle. ── */
        if (pending.userId === req.userId) {
          const cost = pending.credits;
          let kept = false;
          if (resolved.reserved) {
            const c = await confirmGenerationReserve(generationChargeIntentStore, taskId, resolved);
            kept = c === "confirmed" || c === "already";
            if (c === "refunded") {
              req.log.error({ taskId }, "[runway-clip] Veo SUCCEEDED poll found the reserve already refunded — delivering; the member was not charged");
            }
          } else {
            const outcome = await settleGenerationCharge(generationChargeIntentStore, taskId, resolved);
            kept = outcome !== "charge_failed";
            /* charge_failed: settle logged CRITICAL and left the intent
               awaiting — delivery proceeds and is stamped below, so the
               retry sweeper settles it. Never a silent free clip. */
          }
          if (kept) {
            req.log.info({ taskId, userId: req.userId, deducted: cost, source: resolved.source }, "[runway-clip] Veo 3.1 credits confirmed (reserved at submit)");
            chargedTasks.set(taskId, { userId: req.userId!, credits: cost, refunded: false });
            setTimeout(() => chargedTasks.delete(taskId), 60 * 60 * 1000);
            await recordDurableClipCharge(req.log, taskId, req.userId!, cost, pending.projectId ?? null);
          }
        } else {
          req.log.warn({ taskId }, "[runway-clip] Veo userId mismatch on poll — skipping confirm");
        }
        pendingTasks.delete(taskId);
        await markGenerationIntentDelivered(generationChargeIntentStore, taskId);

        req.log.info({ objectName, taskId }, "[runway-clip] Veo clip saved — returning storage ref + preview URL");
        res.json({ status: "succeeded", url: previewUrl, storageRef, objectPath: storageRef, ...delivery.fields });
        } finally {
          if (delivery.cleanupFile) cleanup(delivery.cleanupFile);
        }
      } catch (uploadErr: unknown) {
        /* Save failure — refund the reserve in full, exactly once. */
        await refundOrFailGenerationIntent(generationChargeIntentStore, taskId, resolved, "save failed");
        req.log.error({ err: uploadErr }, "[runway-clip] Veo clip download/upload failed — reserve refunded");
        res.json({ status: "failed", error: "Your clip was generated but saving it failed. Your Visual Bucs were refunded — please try again." });
      } finally {
        cleanup(tmpFile);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Veo poll failed";
      req.log.error({ err: msg, taskId }, "[runway-clip] Veo poll error");
      res.status(500).json({ error: "Couldn't check your clip's progress. Please try again." });
    }
    return;
  }

  const apiKey = process.env["RUNWAYML_API_SECRET"];
  if (!apiKey) {
    res.status(500).json({ error: "This feature isn't available right now — nothing was charged." });
    return;
  }

  /* Ownership gate (launch-prep, Dec 7): resolve the task's owner
     from the in-memory pending entry OR the durable reserve row
     (0317) BEFORE the provider is called. A task recorded under
     another member is answered exactly like an unknown task — no
     progress, no finished clip URL, and no confirm/refund of the
     owner's reserve. When NEITHER record exists the poll falls
     through to the documented legacy handling below (pre-0298 tasks
     carry no owner record to check against). Mirrors the house
     job-poll pattern (`!job || job.userId !== req.userId` → not
     found) used by the sibling generation routes. */
  const gatePending = pendingTasks.get(taskId);
  const gateResolved = await resolvePendingCharge(
    generationChargeIntentStore,
    taskId,
    gatePending
      ? {
          userId: gatePending.userId,
          credits: gatePending.credits,
          projectId: gatePending.projectId,
          action: "Runway Video Clip",
          extra: { formatDelivery: gatePending.formatDelivery ?? null },
          reserved: true,
          chargeKey: gatePending.chargeKey,
        }
      : null,
  );
  if (gateResolved && gateResolved.userId !== req.userId) {
    req.log.warn({ taskId, submitter: gateResolved.userId, poller: req.userId }, "[runway-clip] poll by non-owner — refused as unknown task");
    res.json({ status: "failed", error: "Unknown or expired clip task." });
    return;
  }

  const client = new RunwayML({ apiKey });

  try {
    const task = await client.tasks.retrieve(taskId);

    /* ── SUCCEEDED ── */
    if (task.status === "SUCCEEDED") {
      const pending = pendingTasks.get(taskId);
      const resolvedEarly = await resolvePendingCharge(
        generationChargeIntentStore,
        taskId,
        pending
          ? {
              userId: pending.userId,
              credits: pending.credits,
              projectId: pending.projectId,
              action: "Runway Video Clip",
              extra: { formatDelivery: pending.formatDelivery ?? null },
              reserved: true,
              chargeKey: pending.chargeKey,
            }
          : null,
      );
      const runwayUrl = (task.output as string[] | undefined)?.[0] ?? null;
      if (!runwayUrl) {
        /* SUCCEEDED but no output — refund the reserve in full,
           exactly once (legacy rows: bookkeeping only). */
        pendingTasks.delete(taskId);
        if (resolvedEarly) {
          await refundOrFailGenerationIntent(generationChargeIntentStore, taskId, resolvedEarly, "no output");
        } else {
          await markGenerationIntentFailed(generationChargeIntentStore, taskId);
        }
        req.log.warn({ taskId }, "[runway-clip] SUCCEEDED but no output URL — reserve refunded");
        res.json({ status: "succeeded", url: null });
        return;
      }

      /* ── Confirm the reserve (only once) — resolved above from the
         in-memory map OR the durable reserve row (0317). Confirming
         moves NO money: the charge landed at submit. Legacy pre-0317
         rows still settle here via settleGenerationCharge. When
         NEITHER record exists the delivery is logged as unchargeable
         at error level, never silently assumed paid. ── */
      const resolved = resolvedEarly;
      /* The delivery shape rides the same resolution (a restart loses
         the map's formatDelivery too). */
      const resolvedFormatDelivery =
        pending?.formatDelivery ??
        (resolved?.extra?.["formatDelivery"] as PendingFormatDelivery | null | undefined) ??
        undefined;

      if (resolved && resolved.userId === req.userId) {
        /* Duration-proportional cost for Seedance, flat 5 for gen4.5. */
        const cost = resolved.credits ?? GEN45_CREDIT_COST;
        let kept = false;
        if (resolved.reserved) {
          const c = await confirmGenerationReserve(generationChargeIntentStore, taskId, resolved);
          kept = c === "confirmed" || c === "already";
          if (c === "refunded") {
            req.log.error({ taskId }, "[runway-clip] SUCCEEDED poll found the reserve already refunded — delivering; the member was not charged");
          }
        } else {
          const outcome = await settleGenerationCharge(generationChargeIntentStore, taskId, resolved);
          kept = outcome !== "charge_failed";
          /* legacy charge_failed: settle logged CRITICAL and left the
             intent awaiting — delivery proceeds and is stamped below,
             so the retry sweeper settles it. Never a silent free clip. */
        }
        if (kept) {
          req.log.info(
            { taskId, userId: req.userId, deducted: cost, source: resolved.source },
            "[runway-clip] credits confirmed (reserved at submit)",
          );
          /* Track for possible refund if the subsequent save fails —
             the clip_charge_obligations row is recorded at confirm
             time, the same point the charge used to land. */
          chargedTasks.set(taskId, { userId: req.userId!, credits: cost, refunded: false });
          setTimeout(() => chargedTasks.delete(taskId), 60 * 60 * 1000); /* expire after 1 h */
          await recordDurableClipCharge(req.log, taskId, req.userId!, cost, resolved.projectId ?? null);
        }
        pendingTasks.delete(taskId);
      } else if (resolved && resolved.userId !== req.userId) {
        req.log.warn({ taskId, submitter: resolved.userId, poller: req.userId }, "[runway-clip] userId mismatch on poll — skipping confirm");
      } else if (!resolved) {
        req.log.error(
          { taskId },
          "[runway-clip] SUCCEEDED with NO charge record (no memory entry, no intent row) — delivering uncharged; only possible for tasks submitted before migration 0298 or a failed intent record (logged CRITICAL at submit)",
        );
      }

      /* ── Upload to Supabase Storage and persist the STABLE STORAGE REF ──
         Short-lived signed URLs are minted per-read (GET handlers), so
         playback never rots the way 7-day GCS signatures did. The frontend
         gets a playable preview URL right now plus `storageRef` to persist;
         POST /api/generated-clips also normalizes server-side, so even if
         the client saves the preview URL, the DB still ends up with the ref. */
      const tmpFile = path.join(os.tmpdir(), `runway-${randomUUID()}.mp4`);
      let reframedFile: string | null = null;
      try {
        req.log.info({ taskId }, "[runway-clip] downloading clip from Runway");
        await downloadToFile(runwayUrl, tmpFile);

        /* #30: reframe deliveries are reframed BEFORE upload so the
           stored clip itself is the requested feed format. */
        const delivery = await applyPendingReframe(req.log, taskId, tmpFile, resolvedFormatDelivery);
        reframedFile = delivery.cleanupFile;

        const objectName = `clips/${randomUUID()}.mp4`;
        req.log.info({ objectName }, "[runway-clip] uploading clip to Supabase Storage");
        // 2026-10-12 OOM fix: stream the upload from disk — readFileSync
        // used to load the entire MP4 into RAM (and block the event loop).
        const storageRef = await uploadFileStreamToSupabaseStorage(SUPABASE_CLIPS_BUCKET, objectName, delivery.file, "video/mp4");

        const previewUrl = await refreshSupabaseStorageUrl(storageRef);
        req.log.info({ objectName, taskId }, "[runway-clip] clip saved to Supabase Storage — returning storage ref + preview URL");

        await markGenerationIntentDelivered(generationChargeIntentStore, taskId);
        res.json({ status: "succeeded", url: previewUrl, storageRef, objectPath: storageRef, ...delivery.fields });
      } catch (uploadErr: unknown) {
        req.log.error({ err: uploadErr }, "[runway-clip] Supabase upload failed — returning raw Runway URL as fallback");
        await markGenerationIntentDelivered(generationChargeIntentStore, taskId);
        res.json({ status: "succeeded", url: runwayUrl });
      } finally {
        cleanup(tmpFile);
        if (reframedFile) cleanup(reframedFile);
      }

    /* ── FAILED / CANCELLED — refund the reserve in full ── */
    } else if (task.status === "FAILED" || task.status === "CANCELLED") {
      const rawFailure = (task as { failure?: string }).failure ?? null;
      const failureCode = (task as { failureCode?: string }).failureCode ?? null;
      const errMsg = describeRunwayFailure(failureCode, rawFailure);
      req.log.info(
        { taskId, status: task.status, failureCode, rawFailure },
        "[runway-clip] task failed — reserve refunded",
      );
      const pendingF = pendingTasks.get(taskId);
      const resolvedF = await resolvePendingCharge(
        generationChargeIntentStore,
        taskId,
        pendingF
          ? {
              userId: pendingF.userId,
              credits: pendingF.credits,
              projectId: pendingF.projectId,
              action: "Runway Video Clip",
              extra: { formatDelivery: pendingF.formatDelivery ?? null },
              reserved: true,
              chargeKey: pendingF.chargeKey,
            }
          : null,
      );
      pendingTasks.delete(taskId);
      if (resolvedF) {
        await refundOrFailGenerationIntent(generationChargeIntentStore, taskId, resolvedF, task.status === "CANCELLED" ? "provider cancelled" : "provider failed");
      } else {
        await markGenerationIntentFailed(generationChargeIntentStore, taskId);
      }
      const status = task.status === "CANCELLED" ? "cancelled" : "failed";
      res.json({ status, error: errMsg });

    /* ── Still running ── */
    } else {
      const running = task as { progress?: number };
      res.json({ status: "processing", progress: running.progress ?? null });
    }

  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Failed to poll clip task";
    req.log.error({ err: msg, taskId }, "[runway-clip] poll error");
    res.status(500).json({ error: "Couldn't check your clip's progress. Please try again." });
  }
};

router.get("/generate-runway-clip/:taskId", requireAuth, pollRunwayClipHandler);

/* Operator core (Phase 2 Lane E): the generate.video completion
   driver polls through this exact handler in-process (lib/rail-core)
   so an operator-started clip finishes — its reserve confirmed on
   success — by the rail's own code, not a copy of it. */
export async function runPollRunwayClip(
  deps: RailCoreDeps,
  taskId: string,
): Promise<RailCoreResult> {
  return invokeRailHandler(pollRunwayClipHandler as never, deps, { params: { taskId } });
}

export default router;
