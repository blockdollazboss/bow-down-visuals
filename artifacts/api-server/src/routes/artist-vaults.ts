import { Router } from "express";
import { attachJobMapTtl } from "../lib/job-map-sweeper";
import { requireAuth } from "../middlewares/require-auth";
import { generationLimiter } from "../lib/rate-limit";
import { z } from "zod";
import RunwayML from "@runwayml/sdk";
import { db, artistVaultsTable, artistCharacterLinksTable, CHARACTER_LINK_ROLES } from "@workspace/db";
import { eq, and, desc, isNull, or, sql } from "drizzle-orm";
import { chargeCredits as chargeCreditsAtomic, refundCredits, LedgerWriteError, OutOfCreditsError, voidChargeIdempotencyKey } from "../lib/credits";
import { getSupabaseAdmin } from "../lib/supabase-admin";
import { r2Upload } from "../lib/r2-client";
import { getUserActiveTeam } from "../lib/teams";
import { SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT } from "./generate/clip-pricing";
import { mirrorExternalMediaUrl } from "../lib/mirrorMedia";
import { refreshSupabaseStorageUrlsDeep } from "../lib/objectStorage";
import { randomUUID } from "crypto";
import { readFile, rm } from "fs/promises";
import { loopVideoFromUrl, VideoLoopError } from "../lib/video-loop";
import { logger } from "../lib/logger";
import { sanitizeCharacterVoiceProfile } from "../lib/character-voice-profile";
import multer from "multer";
import {
  VAULT_MODEL_MAX_BYTES,
  VAULT_MODEL_CONTENT_TYPE,
  validateGlbUpload,
  vaultModelKey,
} from "../lib/vault-model";
import { fetchPublicUrl } from "../lib/safe-fetch";


const router = Router();

/**
 * Returns a vault if the user can USE it: they own it, or it's shared with
 * their active team. Use for read operations.
 * For MANAGE operations (edit, delete, share — and every reference-video
 * write: attach, generate, loop), require strict ownership
 * via eq(artistVaultsTable.user_id, userId) instead: those writes are
 * owner-scoped, so a use-access caller's save could never land.
 */
async function getAccessibleVault(userId: string, vaultId: string) {
  const [vault] = await db
    .select()
    .from(artistVaultsTable)
    .where(and(eq(artistVaultsTable.id, vaultId), isNull(artistVaultsTable.deleted_at)))
    .limit(1);
  if (!vault) return null;
  // Owner always has access.
  if (vault.user_id === userId) return vault;
  // Team members can use vaults shared with their active team.
  if (vault.team_id) {
    const activeTeam = await getUserActiveTeam(userId);
    if (activeTeam && activeTeam.team.id === vault.team_id) return vault;
  }
  return null;
}

/**
 * Returns the caller's OWN vault row id, scoped exactly like the manage
 * writes below (owner-only; soft-deleted rows excluded unless
 * `includeDeleted`). Manage rails check this BEFORE writing so a
 * PUT/DELETE against a vault the caller doesn't own — a team-shared
 * row, an already-deleted row, or a nonexistent id — fails honestly
 * with a 404 instead of answering success over a zero-row update.
 */
async function getOwnedVaultRow(userId: string, vaultId: string, includeDeleted = false) {
  const conds = [
    eq(artistVaultsTable.id, vaultId),
    eq(artistVaultsTable.user_id, userId),
  ];
  if (!includeDeleted) conds.push(isNull(artistVaultsTable.deleted_at));
  const [vault] = await db
    .select({ id: artistVaultsTable.id })
    .from(artistVaultsTable)
    .where(and(...conds))
    .limit(1);
  return vault ?? null;
}

const ArtistVaultSchema = z.object({
  artistName: z.string().min(1),
  artistType: z.string().optional().nullable(),
  genre: z.string().optional().nullable(),
  voiceStyle: z.string().optional().nullable(),
  visualStyle: z.string().optional().nullable(),
  hair: z.string().optional().nullable(),
  tattoos: z.string().optional().nullable(),
  jewelry: z.string().optional().nullable(),
  clothingStyle: z.string().optional().nullable(),
  brandColors: z.string().optional().nullable(),
  themeId: z.string().optional().nullable(),
  personality: z.string().optional().nullable(),
  doNotChangeRules: z.string().optional().nullable(),
  artistDescription: z.string().optional().nullable(),
  specialStyleRules: z.string().optional().nullable(),
  referenceImageUrl: z.string().optional().nullable(),
  referenceImagePath: z.string().optional().nullable(),
  consistencyPrompt: z.string().optional().nullable(),
  /* World voice-shaping profile (0142, G4): raw JSON, sanitized by
     sanitizeCharacterVoiceProfile before it is stored. Explicit null
     clears the profile (the character sounds like its speaker again). */
  voiceProfile: z.record(z.string(), z.unknown()).optional().nullable(),
});

router.post("/artist-vaults", requireAuth, async (req, res) => {
  const parsed = ArtistVaultSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid artist vault data" });
    return;
  }
  const d = parsed.data;
  /* Mirror-on-save: an external photo URL is re-hosted into permanent
     storage so the character's photo can never expire (2026-10-13). */
  d.referenceImageUrl = await mirrorExternalMediaUrl(d.referenceImageUrl, { kind: "image", ownerKey: req.userId! });

  try {
    /* New vaults go to the end of the user's spotlight order. */
    const maxRow = (await db.execute(
      sql`SELECT COALESCE(MAX(spotlight_order), -1)::int AS "maxOrder" FROM artist_vaults WHERE user_id = ${req.userId!} AND deleted_at IS NULL`,
    )).rows[0] as { maxOrder: number } | undefined;
    const [row] = await db
      .insert(artistVaultsTable)
      .values({
        user_id: req.userId!,
        spotlight_order: (maxRow?.maxOrder ?? -1) + 1,
        artist_name: d.artistName,
        artist_type: d.artistType ?? null,
        genre: d.genre ?? null,
        voice_style: d.voiceStyle ?? null,
        visual_style: d.visualStyle ?? null,
        hair: d.hair ?? null,
        tattoos: d.tattoos ?? null,
        jewelry: d.jewelry ?? null,
        clothing_style: d.clothingStyle ?? null,
        brand_colors: d.brandColors ?? null,
        theme_id: d.themeId ?? "gold-royalty",
        personality: d.personality ?? null,
        do_not_change_rules: d.doNotChangeRules ?? null,
        description: d.artistDescription ?? null,
        special_style_rules: d.specialStyleRules ?? null,
        reference_image_url: d.referenceImageUrl ?? null,
        reference_image_path: d.referenceImagePath ?? null,
        consistency_prompt: d.consistencyPrompt ?? null,
        voice_profile: d.voiceProfile ? sanitizeCharacterVoiceProfile(d.voiceProfile) : null,
      })
      .returning({ id: artistVaultsTable.id });

    res.status(201).json({ id: row?.id });
  } catch (err) {
    req.log.error({ err, userId: req.userId }, "artist-vaults: insert failed");
    /* House copy only — the raw error is in the log line above (D5-03). */
    res.status(500).json({
      error: "Could not save the vault. Please try again.",
    });
  }
});

router.get("/artist-vaults", requireAuth, async (req, res) => {
  const activeTeam = await getUserActiveTeam(req.userId!);

  const vaults = await db
    .select()
    .from(artistVaultsTable)
    .where(
      and(
        isNull(artistVaultsTable.deleted_at),
        activeTeam
          ? or(
              eq(artistVaultsTable.user_id, req.userId!),
              eq(artistVaultsTable.team_id, activeTeam.team.id),
            )
          : eq(artistVaultsTable.user_id, req.userId!),
      ),
    )
    .orderBy(desc(artistVaultsTable.created_at));

  /* Stored media may be storage refs (mirrored at save) or legacy
     public-bucket URLs — resolve R2-first / re-sign on every read,
     same as the creator-profile reads. */
  res.json({ vaults: await refreshSupabaseStorageUrlsDeep(vaults) });
});

/* ─── Spotlight slot order ──────────────────────────────────────────────
   PUT /artist-vaults/spotlight-order { order: [<vaultId>, ...] }
   The user drag-and-drops which artist/character holds each spotlight slot
   on the choose-artist page. Only the user's OWN vaults can be reordered. */
router.put("/artist-vaults/spotlight-order", requireAuth, async (req, res) => {
  const parsed = z.object({ order: z.array(z.string().uuid()).max(50) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "order must be an array of vault UUIDs" });
    return;
  }
  const ids = parsed.data.order;
  for (let i = 0; i < ids.length; i++) {
    await db
      .update(artistVaultsTable)
      .set({ spotlight_order: i, updated_at: new Date() })
      .where(and(eq(artistVaultsTable.id, ids[i]), eq(artistVaultsTable.user_id, req.userId!)));
  }
  res.json({ ok: true });
});

router.put("/artist-vaults/:id", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);
  const parsed = ArtistVaultSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid artist vault data" });
    return;
  }
  const d = parsed.data;
  /* The update below is scoped to the caller's own rows, so without
     this check a non-owner's PUT (e.g. a rename attempt on a
     team-shared row) would write nothing and still answer success.
     404 is the codebase's no-leak answer for "not yours / not there". */
  const owned = await getOwnedVaultRow(req.userId!, id);
  if (!owned) {
    res.status(404).json({ error: "Character not found" });
    return;
  }
  d.referenceImageUrl = await mirrorExternalMediaUrl(d.referenceImageUrl, { kind: "image", ownerKey: req.userId! });

  await db
    .update(artistVaultsTable)
    .set({
      artist_name: d.artistName,
      artist_type: d.artistType ?? null,
      genre: d.genre ?? null,
      voice_style: d.voiceStyle ?? null,
      visual_style: d.visualStyle ?? null,
      hair: d.hair ?? null,
      tattoos: d.tattoos ?? null,
      jewelry: d.jewelry ?? null,
      clothing_style: d.clothingStyle ?? null,
      brand_colors: d.brandColors ?? null,
      theme_id: d.themeId ?? "gold-royalty",
      personality: d.personality ?? null,
      do_not_change_rules: d.doNotChangeRules ?? null,
      description: d.artistDescription ?? null,
      special_style_rules: d.specialStyleRules ?? null,
      reference_image_url: d.referenceImageUrl ?? null,
      reference_image_path: d.referenceImagePath ?? null,
      consistency_prompt: d.consistencyPrompt ?? null,
      /* Only touch the voice profile when the caller sent the field —
         partial editors that don't know about it must not clear it. */
      ...(d.voiceProfile !== undefined
        ? { voice_profile: d.voiceProfile ? sanitizeCharacterVoiceProfile(d.voiceProfile) : null }
        : {}),
      updated_at: new Date(),
    })
    .where(
      and(
        eq(artistVaultsTable.id, id),
        eq(artistVaultsTable.user_id, req.userId!),
        isNull(artistVaultsTable.deleted_at),
      ),
    );

  res.json({ success: true });
});

router.delete("/artist-vaults/:id", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);

  /* Same honesty rule as the PUT above: a delete against a vault the
     caller doesn't own (or one already deleted) must not answer
     success over a zero-row update. */
  const owned = await getOwnedVaultRow(req.userId!, id);
  if (!owned) {
    res.status(404).json({ error: "Character not found" });
    return;
  }

  /* Soft delete only — never hard-delete. The vault is hidden but the data
     is preserved and can be restored. User data must never be permanently lost. */
  await db
    .update(artistVaultsTable)
    .set({ deleted_at: new Date(), updated_at: new Date() })
    .where(
      and(
        eq(artistVaultsTable.id, id),
        eq(artistVaultsTable.user_id, req.userId!),
        isNull(artistVaultsTable.deleted_at),
      ),
    );

  res.json({ success: true });
});

/* ── Character links: let other characters star in this character's content ── */

const CharacterLinkSchema = z.object({
  linkedCharacterId: z.string().uuid(),
  role: z.string().min(1).max(40).optional().nullable(),
});

/** List characters linked to this character (co-stars), with their vault data. */
router.get("/artist-vaults/:id/links", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);

  // Verify ownership of the character
  const [owner] = await db
    .select({ id: artistVaultsTable.id })
    .from(artistVaultsTable)
    .where(
      and(
        eq(artistVaultsTable.id, id),
        eq(artistVaultsTable.user_id, req.userId!),
        isNull(artistVaultsTable.deleted_at),
      ),
    );
  if (!owner) {
    res.status(404).json({ error: "Character not found" });
    return;
  }

  const links = await db
    .select()
    .from(artistCharacterLinksTable)
    .where(
      and(
        eq(artistCharacterLinksTable.character_id, id),
        eq(artistCharacterLinksTable.user_id, req.userId!),
      ),
    )
    .orderBy(desc(artistCharacterLinksTable.created_at));

  // Attach the linked character's vault data. A soft-deleted co-star is
  // NOT an active cast member: vault deletion is soft and links survive
  // it, so dead links are filtered out of the response entirely —
  // otherwise the manager and Scene Studio would keep presenting (and
  // describing) a deleted character as a co-star. Restoring the
  // character (deleted_at cleared) revives the link.
  const enriched = await Promise.all(
    links.map(async (link) => {
      const [vault] = await db
        .select()
        .from(artistVaultsTable)
        .where(
          and(
            eq(artistVaultsTable.id, link.linked_character_id),
            isNull(artistVaultsTable.deleted_at),
          ),
        );
      return { ...link, character: vault ?? null };
    }),
  );
  const live = enriched.filter((l) => l.character !== null);

  /* Linked vault rows ride along in full — same R2-first refresh as
     the vault list above. */
  res.json({ links: await refreshSupabaseStorageUrlsDeep(live) });
});

/** Link another character to star in this character's content. */
router.post("/artist-vaults/:id/links", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);
  const parsed = CharacterLinkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid link data" });
    return;
  }
  const { linkedCharacterId, role } = parsed.data;

  if (linkedCharacterId === id) {
    res.status(400).json({ error: "A character cannot link to itself" });
    return;
  }

  /* The role rides verbatim into generation prompts and FE labels, so it
     must be one of the known link roles — a junk role is a 400, not a
     silently accepted string. Absent role keeps the default. */
  const finalRole = role ?? "collaborator";
  if (!CHARACTER_LINK_ROLES.some((r) => r.id === finalRole)) {
    res.status(400).json({ error: "Unknown link role" });
    return;
  }

  // Both characters must belong to the user AND be live — a soft-deleted
  // character cannot be linked as the main character or as a co-star.
  const owned = await db
    .select({ id: artistVaultsTable.id })
    .from(artistVaultsTable)
    .where(
      and(
        eq(artistVaultsTable.user_id, req.userId!),
        isNull(artistVaultsTable.deleted_at),
      ),
    );
  const ownedIds = new Set(owned.map((o) => o.id));
  if (!ownedIds.has(id) || !ownedIds.has(linkedCharacterId)) {
    res.status(404).json({ error: "Character not found" });
    return;
  }

  const [link] = await db
    .insert(artistCharacterLinksTable)
    .values({
      user_id: req.userId!,
      character_id: id,
      linked_character_id: linkedCharacterId,
      role: finalRole,
    })
    .onConflictDoNothing({
      target: [
        artistCharacterLinksTable.character_id,
        artistCharacterLinksTable.linked_character_id,
      ],
    })
    .returning({ id: artistCharacterLinksTable.id });

  res.status(201).json({ id: link?.id ?? null, alreadyLinked: !link });
});

/** Remove a character link. */
router.delete("/artist-vaults/:id/links/:linkId", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);
  const linkId = String(req.params["linkId"]);

  /* The delete below is scoped to the caller's own links; without this
     check, removing a link that isn't theirs (or doesn't exist) would
     answer success over a zero-row delete. */
  const [link] = await db
    .select({ id: artistCharacterLinksTable.id })
    .from(artistCharacterLinksTable)
    .where(
      and(
        eq(artistCharacterLinksTable.id, linkId),
        eq(artistCharacterLinksTable.character_id, id),
        eq(artistCharacterLinksTable.user_id, req.userId!),
      ),
    )
    .limit(1);
  if (!link) {
    res.status(404).json({ error: "Link not found" });
    return;
  }

  await db
    .delete(artistCharacterLinksTable)
    .where(
      and(
        eq(artistCharacterLinksTable.id, linkId),
        eq(artistCharacterLinksTable.character_id, id),
        eq(artistCharacterLinksTable.user_id, req.userId!),
      ),
    );

  res.json({ success: true });
});

/* ── Character reference video (paid) ────────────────────────────────────
 * Generates a 5s "living portrait" video from the character's reference photo
 * via Seedance 2.5 image-to-video. RESERVE-AT-SUBMIT (stack1400 ruling
 * #43 Part B): credits are charged in full at submit, before the provider
 * call; provider failure / no-output / save failure refunds in full.
 * When set, character selection shows the autoplaying video instead of the photo. */

const REF_VIDEO_DURATION_SEC = 5;
const REF_VIDEO_CREDITS =
  REF_VIDEO_DURATION_SEC * SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT; // 1500

interface RefVideoTask {
  userId: string;
  vaultId: string;
  credits: number;
  /** Reserve-at-submit bookkeeping: amount actually charged at submit,
   *  its idempotency key, and the exactly-once refund claim. */
  chargedAmount?: number;
  chargeKey?: string;
  refunded?: boolean;
}

/* OOM fix (2026-10-25): abandoned tasks were never deleted — bounded
 * by the house job-map TTL (2h), like the other pending-task maps.
 * NOTE (pre-existing exposure): this map is in-memory only, so a server
 * restart between submit and poll loses the task record — and with it
 * the refund path for a job whose charge already landed at submit.
 * Durable job storage is out of this lane. */
const refVideoTasks = attachJobMapTtl(new Map<string, RefVideoTask>());

/** Refund a reference-video reserve exactly once. Returns true when a
 *  refund actually landed; no-op (false) for never-charged tasks and
 *  for tasks whose refund was already claimed. The claim flag is set
 *  synchronously before the refund awaits, so a replayed/concurrent
 *  completion cannot double-refund. */
async function refundRefVideoCharge(pending: RefVideoTask, action: string): Promise<boolean> {
  const amount = pending.chargedAmount ?? 0;
  if (amount <= 0 || pending.refunded) return false;
  pending.refunded = true; // claim synchronously — exactly once
  try {
    await refundCredits(pending.userId, amount, { action, projectId: null });
    if (pending.chargeKey) await voidChargeIdempotencyKey(pending.chargeKey);
    return true;
  } catch {
    return false; // caller logs CRITICAL with its request logger
  }
}

/** Submit a reference-video generation for a character. */
router.post("/artist-vaults/:id/reference-video", requireAuth, generationLimiter, async (req, res) => {
  const id = String(req.params["id"]);

  const vault = await getAccessibleVault(req.userId!, id);
  if (!vault) {
    res.status(404).json({ error: "Character not found" });
    return;
  }

  /* The generated video is SAVED onto the vault by the poll below
     (owner-scoped update) and the charge lands on the caller — so
     generation is a manage write, not a use. A team member's save
     could never land, yet the poll would still have charged them and
     answered "succeeded". Refuse here, before the balance check and
     before any provider submission, with the same no-leak 404
     (Stack-4 wave-2 #1). */
  if (vault.user_id !== req.userId!) {
    res.status(404).json({ error: "Character not found" });
    return;
  }

  const photoUrl = vault.reference_image_url?.trim();
  if (!photoUrl || !/^https:\/\//i.test(photoUrl)) {
    res.status(400).json({
      error: "Add a reference photo for this character first — the video is generated from it.",
    });
    return;
  }

  /* Credit check before submitting. */
  const { data: profile } = await req.userSupabase!
    .from("profiles")
    .select("credits")
    .eq("id", req.userId!)
    .single();
  const credits: number = (profile as { credits?: number } | null)?.credits ?? 0;
  if (credits < REF_VIDEO_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: `Not enough Visual Bucs. A character video costs ${REF_VIDEO_CREDITS.toLocaleString("en-US")} Visual Bucs.`,
      required: REF_VIDEO_CREDITS,
      balance: credits,
    });
    return;
  }

  const apiKey = process.env["RUNWAYML_API_SECRET"];
  if (!apiKey) {
    // Unconfigured → no charge, ever (checked before the reserve).
    res.status(500).json({ error: "Video generation is not configured on the server" });
    return;
  }

  /* RESERVE-AT-SUBMIT: charge the full price BEFORE the provider call.
     chargeCredits re-reads the balance fresh (the snapshot check above
     only shapes the early 402); an insufficient balance refuses here
     and the provider is never called. The charge is keyed on a local
     submit id — the provider task id does not exist yet — and that key
     is carried on the task record for the poll's refund path. */
  const chargeKey = `artist-vault-ref-video:${randomUUID()}`;
  try {
    await chargeCreditsAtomic(req.userId!, REF_VIDEO_CREDITS, {
      action: "Character Reference Video",
      projectId: null,
    }, { idempotencyKey: chargeKey });
  } catch (e) {
    if (e instanceof OutOfCreditsError) {
      res.status(402).json({
        error: "out_of_credits",
        message: `Not enough Visual Bucs. A character video costs ${REF_VIDEO_CREDITS.toLocaleString("en-US")} Visual Bucs.`,
        required: REF_VIDEO_CREDITS,
        balance: credits,
      });
      return;
    }
    if (e instanceof LedgerWriteError) {
      // chargeCredits rolled the deduction itself back — no standing charge.
      req.log.error({ vaultId: id, err: e.message }, "[ref-video] ledger write failed on reserve — no charge stands");
      res.status(500).json({ error: "Charging failed — no Visual Bucs were taken and nothing was generated." });
      return;
    }
    req.log.error({ vaultId: id, err: e instanceof Error ? e.message : String(e) }, "[ref-video] reserve charge failed");
    res.status(500).json({ error: "Charging failed — no Visual Bucs were taken and nothing was generated." });
    return;
  }

  try {
    const client = new RunwayML({ apiKey });
    const prompt =
      `Living portrait of ${vault.artist_name || "this character"}: subtle idle motion, ` +
      `gentle breathing, slight natural head movement and slow blink, clean light grey studio background, soft even lighting. ` +
      `Keep the face, hairstyle, clothing and overall appearance exactly as in the reference photo — ` +
      `no new elements, no camera cuts.`;
    const task = await client.imageToVideo.create({
      model: "seedance2_5",
      promptImage: photoUrl,
      promptText: prompt,
      duration: REF_VIDEO_DURATION_SEC,
      ratio: "720:1280",
      audio: false,
    });

    refVideoTasks.set(task.id, {
      userId: req.userId!,
      vaultId: id,
      credits: REF_VIDEO_CREDITS,
      chargedAmount: REF_VIDEO_CREDITS,
      chargeKey,
      refunded: false,
    });
    req.log.info({ taskId: task.id, vaultId: id }, "[ref-video] task submitted — credits reserved at submit");
    res.json({ taskId: task.id, creditCost: REF_VIDEO_CREDITS });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // The reserve already landed — a provider submission failure
    // refunds it in full, exactly once.
    const refunded = await refundRefVideoCharge(
      { userId: req.userId!, vaultId: id, credits: REF_VIDEO_CREDITS, chargedAmount: REF_VIDEO_CREDITS, chargeKey, refunded: false },
      "Character Reference Video — Refund (provider failed to start)",
    );
    if (!refunded) {
      req.log.error({ err: msg }, "[ref-video] CRITICAL: refund failed after submission failure — manual reconciliation required");
    }
    req.log.error({ err: msg }, "[ref-video] submission failed — reserve refunded");
    res.status(502).json({ error: "Video generation failed to start. Your Visual Bucs were refunded." });
  }
});

/** Poll a reference-video task. Charged at SUBMIT; on SUCCEEDED this
 *  only saves to the vault (the reserve is kept). Any terminal failure
 *  — provider FAILED/CANCELLED, no output, ownership lost, or a save
 *  failure — refunds the reserve exactly once. */
router.get("/artist-vaults/:id/reference-video/:taskId", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);
  const taskId = String(req.params["taskId"]);

  const pending = refVideoTasks.get(taskId);
  if (!pending || pending.userId !== req.userId || pending.vaultId !== id) {
    res.status(404).json({ error: "Unknown video task" });
    return;
  }

  const apiKey = process.env["RUNWAYML_API_SECRET"];
  if (!apiKey) {
    res.status(500).json({ error: "Video generation is not configured on the server" });
    return;
  }

  /* Set once this poll claims the terminal state (task record deleted).
     Only a claimed poll may refund: an unclaimed (still-processing or
     transiently errored) poll leaves the record — and the reserve —
     in place for the next poll. */
  let claimed = false;
  try {
    const client = new RunwayML({ apiKey });
    const task = await client.tasks.retrieve(taskId);

    if (task.status === "SUCCEEDED") {
      const videoUrl = (task.output as string[] | undefined)?.[0] ?? null;
      claimed = true;
      refVideoTasks.delete(taskId);
      if (!videoUrl) {
        // No-output: the provider delivered nothing — refund in full.
        const refunded = await refundRefVideoCharge(pending, "Character Reference Video — Refund (no output)");
        if (!refunded && (pending.chargedAmount ?? 0) > 0) {
          req.log.error({ taskId }, "[ref-video] CRITICAL: refund failed after no-output — manual reconciliation required");
        }
        res.json({ status: "failed", error: "The video finished without any output — your Visual Bucs were refunded." });
        return;
      }
      /* The save below is owner-scoped; a save that cannot land must
         not keep the reserve. Ownership was proven at submit —
         re-check it here before saving (Stack-4 wave-2 #1). */
      const owned = await getOwnedVaultRow(req.userId!, id);
      if (!owned) {
        const refunded = await refundRefVideoCharge(pending, "Character Reference Video — Refund (character no longer yours)");
        if (!refunded && (pending.chargedAmount ?? 0) > 0) {
          req.log.error({ taskId }, "[ref-video] CRITICAL: refund failed after ownership loss — manual reconciliation required");
        }
        res.json({ status: "failed" });
        return;
      }
      /* Mirror-on-save: the provider's output URL is a CDN link that can
         vanish — re-host it into permanent storage before saving to the
         vault, same as the reference photo above (2026-10-13 law). */
      const storedVideoUrl =
        (await mirrorExternalMediaUrl(videoUrl, { kind: "video", ownerKey: req.userId! })) ?? videoUrl;
      /* Save to the vault. Success after save keeps the reserve — no
         charge happens here any more. A save throw lands in the catch,
         which refunds (the record is already deleted, so that refund
         is the member's only path back to whole — D5 sweep G1). */
      await db
        .update(artistVaultsTable)
        .set({ reference_video_url: storedVideoUrl, updated_at: new Date() })
        .where(
          and(
            eq(artistVaultsTable.id, id),
            eq(artistVaultsTable.user_id, req.userId!),
          ),
        );
      res.json({ status: "succeeded", url: videoUrl });
      return;
    }

    if (task.status === "FAILED" || task.status === "CANCELLED") {
      claimed = true;
      refVideoTasks.delete(taskId);
      const refunded = await refundRefVideoCharge(pending, "Character Reference Video — Refund (provider failed)");
      if (!refunded && (pending.chargedAmount ?? 0) > 0) {
        req.log.error({ taskId }, "[ref-video] CRITICAL: refund failed after provider failure — manual reconciliation required");
      }
      res.json({ status: "failed" });
      return;
    }

    res.json({ status: "processing" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    req.log.error({ taskId, err: msg }, "[ref-video] poll failed");
    if (claimed) {
      /* Terminal was claimed but the save after it failed — refund the
         exact reserved amount, exactly once. */
      const refunded = await refundRefVideoCharge(pending, "Character Reference Video — Refund (save failed)");
      if (!refunded && (pending.chargedAmount ?? 0) > 0) {
        req.log.error({ taskId }, "[ref-video] CRITICAL: refund failed after save failure — manual reconciliation required");
      }
      res.status(502).json({ error: "The video finished but saving it failed — your Visual Bucs were refunded." });
      return;
    }
    res.status(502).json({ error: "Could not check video status" });
  }
});

/** Remove a character's reference video (keeps the photo). */
router.delete("/artist-vaults/:id/reference-video", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);
  /* The update below is scoped to the caller's own rows (and, like the
     update, does not exclude soft-deleted rows); a non-owner's DELETE
     must 404 instead of answering success over a zero-row update. */
  const owned = await getOwnedVaultRow(req.userId!, id, true);
  if (!owned) {
    res.status(404).json({ error: "Character not found" });
    return;
  }
  await db
    .update(artistVaultsTable)
    .set({ reference_video_url: null, reference_video_path: null, updated_at: new Date() })
    .where(
      and(
        eq(artistVaultsTable.id, id),
        eq(artistVaultsTable.user_id, req.userId!),
      ),
    );
  res.json({ success: true });
});

/* ── Character 3D model (GLB install path, migration 0352) ──────────────
 * A creator uploads a GLB body for their character; the World figure
 * loader then stands that body in the hall instead of the flat
 * portrait (the portrait/living loop remains the fallback when the
 * body is unset or cannot load). PLUMBING ONLY: installing any
 * specific model stays Gate-1, and assigning costs ZERO credits —
 * no charge rail is touched here, by design. Manage write: the
 * ownership check runs BEFORE the upload is even parsed, so a
 * non-owner's 25 MB can never be buffered for a vault that isn't
 * theirs (the same no-leak 404 as every other manage rail). */

const vaultModelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: VAULT_MODEL_MAX_BYTES, files: 1 },
});

router.post("/artist-vaults/:id/model", requireAuth, async (req, res, next) => {
  const id = String(req.params["id"]);
  const owned = await getOwnedVaultRow(req.userId!, id);
  if (!owned) {
    res.status(404).json({ error: "Character not found" });
    return;
  }
  vaultModelUpload.single("model")(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({
          error: `That GLB is too large — a character's 3D body can be at most ${Math.floor(VAULT_MODEL_MAX_BYTES / (1024 * 1024))} MB.`,
        });
        return;
      }
      res.status(400).json({ error: "That upload couldn't be read — try again with a .glb file." });
      return;
    }
    next();
  });
}, async (req, res) => {
  const id = String(req.params["id"]);
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "Choose a .glb file to upload." });
    return;
  }
  const verdict = validateGlbUpload({
    originalname: file.originalname,
    size: file.size,
    header: file.buffer.subarray(0, 12),
  });
  if (!verdict.ok) {
    res.status(verdict.status).json({ error: verdict.error });
    return;
  }
  try {
    const key = vaultModelKey(req.userId!, id, randomUUID());
    const url = await r2Upload(key, file.buffer, VAULT_MODEL_CONTENT_TYPE);
    await db
      .update(artistVaultsTable)
      .set({ model_url: url, model_path: key, updated_at: new Date() })
      .where(
        and(
          eq(artistVaultsTable.id, id),
          eq(artistVaultsTable.user_id, req.userId!),
          isNull(artistVaultsTable.deleted_at),
        ),
      );
    res.json({ success: true, url, path: key });
  } catch (err) {
    req.log.error({ err, vaultId: id }, "[vault-model] assign failed");
    res.status(500).json({ error: "Saving the 3D model failed — nothing was changed. Please try again." });
  }
});

/** Remove a character's 3D model (the flat portrait stands again).
 *  Clears the vault fields only — the stored file is kept, like the
 *  reference-video remove: user data is never permanently lost. */
router.delete("/artist-vaults/:id/model", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);
  const owned = await getOwnedVaultRow(req.userId!, id, true);
  if (!owned) {
    res.status(404).json({ error: "Character not found" });
    return;
  }
  await db
    .update(artistVaultsTable)
    .set({ model_url: null, model_path: null, updated_at: new Date() })
    .where(
      and(
        eq(artistVaultsTable.id, id),
        eq(artistVaultsTable.user_id, req.userId!),
      ),
    );
  res.json({ success: true });
});

/**
 * Attach an existing video as the character's reference video (no AI generation, no credits).
 * Body: { videoUrl: string } — must be an https URL to an mp4.
 * The server downloads it, stores it in the artist-references bucket, and sets it on the vault.
 */
router.post("/artist-vaults/:id/reference-video/attach", requireAuth, async (req, res) => {
  const id = String(req.params["id"]);
  const { videoUrl } = req.body as { videoUrl?: string };
  const userId = req.userId!;
  const vaultId = id;
  if (!videoUrl || typeof videoUrl !== "string" || !videoUrl.startsWith("https://")) {
    res.status(400).json({ error: "A valid https videoUrl is required." });
    return;
  }
  try {
    /* Attaching REPLACES the character's reference video — a manage
       write. The update below is scoped to the caller's own rows, so
       a team member (use-access) would write zero rows and still be
       answered success. Require ownership BEFORE any download/mirror
       work, with the same no-leak 404 as the other manage rails
       (Stack-4 wave-2 #1). */
    const owned = await getOwnedVaultRow(userId, vaultId);
    if (!owned) {
      res.status(404).json({ error: "Vault not found." });
      return;
    }
    /* Validate the URL points to a video (server-side HEAD check). */
    try {
      const head = await fetchPublicUrl(videoUrl, { method: "HEAD" });
      const ct = head.headers.get("content-type") || "";
      if (head.ok && ct && !ct.includes("video") && !ct.includes("mp4") && !ct.includes("octet-stream")) {
        throw new Error(`Not a video file (content-type: ${ct}).`);
      }
    } catch (e) {
      /* If HEAD fails, fall through — the URL may still be valid. */
    }
    /* Mirror-on-save: download + re-host into permanent storage so an
       arbitrary external link can never expire under the vault (the same
       law the reference photo follows). Best-effort — the helper returns
       the original URL if the download fails. */
    const publicUrl =
      (await mirrorExternalMediaUrl(videoUrl, { kind: "video", ownerKey: userId })) ?? videoUrl;
    await db
      .update(artistVaultsTable)
      .set({ reference_video_url: publicUrl, reference_video_path: null, updated_at: new Date() })
      .where(
        and(
          eq(artistVaultsTable.id, vaultId),
          eq(artistVaultsTable.user_id, userId!),
        ),
      );
    res.json({ success: true, url: publicUrl });
  } catch (err: unknown) {
    req.log.error({ err }, "[ref-video] attach failed");
    req.log?.error({ err }, "[artist-vaults] attach failed");
    res.status(500).json({ error: "Attach failed." });
  }
});

/* ── Seamless loop: make the current reference video loop without a jump ── */

const LOOP_VIDEO_CREDITS = 200;

interface RefVideoLoopTask {
  userId: string;
  vaultId: string;
  credits: number;
  status: "processing" | "done" | "failed";
  url?: string;
  path?: string | null;
  error?: string;
  /** Reserve-at-submit bookkeeping (stack1400 ruling #43 Part B):
   *  amount charged at submit, its idempotency key, the balance the
   *  charge returned (reported on success, as the old poll-charge
   *  did), and the exactly-once refund claim. */
  chargedAmount?: number;
  chargeKey?: string;
  newBalance?: number;
  refunded?: boolean;
}

/** Refund a loop reserve exactly once (same claim pattern as
 *  refundRefVideoCharge). True when a refund actually landed. */
async function refundLoopCharge(task: RefVideoLoopTask, action: string): Promise<boolean> {
  const amount = task.chargedAmount ?? 0;
  if (amount <= 0 || task.refunded) return false;
  task.refunded = true; // claim synchronously — exactly once
  try {
    await refundCredits(task.userId, amount, { action, projectId: null });
    if (task.chargeKey) await voidChargeIdempotencyKey(task.chargeKey);
    return true;
  } catch {
    return false; // caller logs CRITICAL with its request logger
  }
}

/** In-memory; mirrors refVideoTasks (durable export-jobs upgrade tracked separately).
 *  OOM fix (2026-10-25): bounded by the house job-map TTL (2h).
 *  Same restart exposure as refVideoTasks: a restart between submit
 *  and poll loses the record — and the refund path for the reserve. */
const refVideoLoopTasks = attachJobMapTtl(new Map<string, RefVideoLoopTask>());

async function runRefVideoLoop(taskId: string, videoUrl: string) {
  const task = refVideoLoopTasks.get(taskId);
  if (!task) return;
  let workDir: string | null = null;
  try {
    const { outPath, workDir: wd } = await loopVideoFromUrl(videoUrl);
    workDir = wd;
    const fileBytes = await readFile(outPath);
    const filePath = `${task.userId}/reference-videos/${randomUUID()}-loop.mp4`;
    const publicUrl = await r2Upload(filePath, fileBytes, "video/mp4");
    task.status = "done";
    task.url = publicUrl;
    task.path = filePath;
  } catch (err) {
    task.status = "failed";
    task.error = err instanceof VideoLoopError ? err.message : "Loop processing failed.";
    logger.error({ err, taskId }, "[artist-vaults] reference-video loop failed");
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Share a vault with the caller's team (or unshare it). Only the vault owner can change sharing. */
router.post("/artist-vaults/:id/share", requireAuth, async (req, res) => {
  try {
    const rawId = req.params.id;
    const id = Array.isArray(rawId) ? rawId[0]! : rawId;
    const [vault] = await db
      .select()
      .from(artistVaultsTable)
      .where(and(eq(artistVaultsTable.id, id), eq(artistVaultsTable.user_id, req.userId!)))
      .limit(1);
    if (!vault) {
      res.status(404).json({ error: "Vault not found." });
      return;
    }
    const share = req.body?.share === true;
    if (share) {
      const activeTeam = await getUserActiveTeam(req.userId!);
      if (!activeTeam) {
        res.status(400).json({ error: "Join a team first to share this vault." });
        return;
      }
      await db.update(artistVaultsTable).set({ team_id: activeTeam.team.id }).where(eq(artistVaultsTable.id, id));
      res.json({ ok: true, teamId: activeTeam.team.id });
    } else {
      await db.update(artistVaultsTable).set({ team_id: null }).where(eq(artistVaultsTable.id, id));
      res.json({ ok: true, teamId: null });
    }
  } catch (err: unknown) {
    req.log.error({ err }, "artist-vaults: share failed");
    res.status(500).json({ error: "Failed to update sharing." });
  }
});

/** Start a seamless-loop job for the vault's current reference video.
 *  RESERVE-AT-SUBMIT: credits charged in full here, before the loop job
 *  starts; the poll keeps the reserve on a successful save and refunds
 *  it exactly once on processing failure or save failure. */
router.post("/artist-vaults/:id/reference-video/loop", requireAuth, generationLimiter, async (req, res) => {
  const rawId = req.params.id;
  const id = Array.isArray(rawId) ? rawId[0]! : rawId;
  try {
    const vault = await getAccessibleVault(req.userId!, id);
    if (!vault) {
      res.status(404).json({ error: "Artist vault not found." });
      return;
    }

    /* Looping REPLACES the vault's reference video via the poll's
       owner-scoped save, charged to the caller — a manage write, not
       a use. A team member's save could never land, yet the poll
       would still have charged them and answered "succeeded".
       Refuse here, before the balance check, with the same no-leak
       404 (Stack-4 wave-2 #1). */
    if (vault.user_id !== req.userId!) {
      res.status(404).json({ error: "Artist vault not found." });
      return;
    }
    const src = vault.reference_video_url;
    if (!src || !src.startsWith("https://")) {
      res.status(400).json({ error: "This vault has no reference video to loop yet." });
      return;
    }
    const { data: profile } = await req.userSupabase!
      .from("profiles")
      .select("credits")
      .eq("id", req.userId!)
      .single();
    const balance: number = (profile as { credits?: number } | null)?.credits ?? 0;
    if (balance < LOOP_VIDEO_CREDITS) {
      res.status(402).json({ error: `Not enough Visual Bucs. This costs ${LOOP_VIDEO_CREDITS.toLocaleString("en-US")} Visual Bucs.`, required: LOOP_VIDEO_CREDITS, balance });
      return;
    }
    /* RESERVE-AT-SUBMIT: charge the full price BEFORE the loop job
       starts. chargeCredits re-reads the balance fresh (the snapshot
       check above only shapes the early 402); insufficient refuses
       here and no job is created. Keyed on the job's task id. */
    const taskId = randomUUID();
    const chargeKey = `artist-vault-ref-video-loop:${taskId}`;
    let newBalance: number;
    try {
      newBalance = await chargeCreditsAtomic(req.userId!, LOOP_VIDEO_CREDITS, {
        action: "Artist Vault Video Loop",
        projectId: null,
      }, { idempotencyKey: chargeKey });
    } catch (e) {
      if (e instanceof OutOfCreditsError) {
        res.status(402).json({ error: `Not enough Visual Bucs. This costs ${LOOP_VIDEO_CREDITS.toLocaleString("en-US")} Visual Bucs.`, required: LOOP_VIDEO_CREDITS, balance });
        return;
      }
      if (e instanceof LedgerWriteError) {
        req.log.error({ vaultId: id, err: e.message }, "[ref-video-loop] ledger write failed on reserve — no charge stands");
      } else {
        req.log.error({ vaultId: id, err: e instanceof Error ? e.message : String(e) }, "[ref-video-loop] reserve charge failed");
      }
      res.status(500).json({ error: "Charging failed — no Visual Bucs were taken and nothing was generated." });
      return;
    }
    refVideoLoopTasks.set(taskId, {
      userId: req.userId!,
      vaultId: id,
      credits: LOOP_VIDEO_CREDITS,
      status: "processing",
      chargedAmount: LOOP_VIDEO_CREDITS,
      chargeKey,
      newBalance,
      refunded: false,
    });
    void runRefVideoLoop(taskId, src);
    res.json({ taskId, creditCost: LOOP_VIDEO_CREDITS, status: "processing" });
  } catch (err) {
    req.log?.error({ err }, "[artist-vaults] loop failed to start");
    res.status(500).json({ error: "Loop failed to start." });
  }
});

/** Poll a seamless-loop job. Charged at SUBMIT; on success this only
 *  swaps the vault's video to the looped version (reserve kept).
 *  Processing failure, ownership loss, or a save failure refunds the
 *  reserve exactly once. */
router.get("/artist-vaults/:id/reference-video/loop/:taskId", requireAuth, async (req, res) => {
  const rawId = req.params.id;
  const rawTaskId = req.params.taskId;
  const id = Array.isArray(rawId) ? rawId[0]! : rawId;
  const taskId = Array.isArray(rawTaskId) ? rawTaskId[0]! : rawTaskId;
  const task = refVideoLoopTasks.get(taskId);
  if (!task || task.userId !== req.userId || task.vaultId !== id) {
    res.status(404).json({ error: "Loop job not found." });
    return;
  }
  if (task.status === "processing") {
    res.json({ status: "processing" });
    return;
  }
  // Terminal — delete first so the refund/save below happens exactly
  // once even on retry (a second poll 404s).
  refVideoLoopTasks.delete(taskId);
  if (task.status === "failed" || !task.url) {
    const refunded = await refundLoopCharge(task, "Artist Vault Video Loop — Refund (processing failed)");
    if (!refunded && (task.chargedAmount ?? 0) > 0) {
      req.log.error({ taskId }, "[ref-video-loop] CRITICAL: refund failed after processing failure — manual reconciliation required");
    }
    res.json({ status: "failed", error: task.error ?? "Loop processing failed." });
    return;
  }
  /* The save below is owner-scoped; a save that cannot land must not
     keep the reserve. Ownership was proven at submit — re-check it
     here, before the save (Stack-4 wave-2 #1). */
  const owned = await getOwnedVaultRow(req.userId!, id);
  if (!owned) {
    const refunded = await refundLoopCharge(task, "Artist Vault Video Loop — Refund (character no longer yours)");
    if (!refunded && (task.chargedAmount ?? 0) > 0) {
      req.log.error({ taskId }, "[ref-video-loop] CRITICAL: refund failed after ownership loss — manual reconciliation required");
    }
    res.json({ status: "failed", error: "This character isn't yours to change — your Visual Bucs were refunded." });
    return;
  }
  try {
    await db
      .update(artistVaultsTable)
      .set({
        reference_video_url: task.url,
        reference_video_path: task.path ?? null,
        updated_at: new Date(),
      })
      .where(and(eq(artistVaultsTable.id, id), eq(artistVaultsTable.user_id, req.userId!)));
    res.json({ status: "succeeded", url: task.url, newBalance: task.newBalance });
  } catch (err) {
    /* The save failed — refund the exact reserved amount, exactly
       once (D5 sweep G4). */
    const refunded = await refundLoopCharge(task, "Artist Vault Video Loop — Refund (save failed)");
    if (!refunded) {
      req.log.error({ taskId, err }, "[ref-video-loop] CRITICAL: refund failed after save failure — manual reconciliation required");
      res.json({ status: "failed", error: "Saving the looped video failed." });
      return;
    }
    res.json({ status: "failed", error: "Saving the looped video failed — your Visual Bucs were refunded." });
  }
});

export default router;
