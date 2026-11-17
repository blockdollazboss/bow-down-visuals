import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import {
  db,
  userDiscordLinksTable,
  discordTierRolesTable,
  discordRoleSyncStateTable,
  discordBotConfigTable,
  fanTiersTable,
  fanMembersTable,
} from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { isMissingSchemaError } from "../lib/pg-errors";
import { getDiscordRoleBot } from "../lib/discord-role-bot";
import {
  generateLinkCode,
  hashLinkCode,
  isDiscordSnowflake,
  LINK_CODE_TTL_MS,
  enqueueDiscordRoleSync,
  enqueueDiscordRoleSyncForTier,
} from "../lib/discord-role-sync";

/* ── Discord membership role sync (Stack 20 item 2) ───────────────────
   Member link + creator tier→role mapping.

   LINK MECHANISM: the existing Discord routes offer no user OAuth —
   routes/discord.ts is webhook-paste and routes/discord-bot.ts only
   carries the BOT's install OAuth — so the smallest honest link is a
   bot-issued code: the member enters their Discord user ID, the bot
   DMs a one-time code to that account over REST, and the member
   types it back. Control of the Discord account is what the code
   proves; only its SHA-256 is stored, it expires in 10 minutes, and
   a fresh start always replaces it.

   HONESTY: when the bot is not connected (no DISCORD_BOT_TOKEN) the
   link cannot start — the endpoint says 'not_connected' (503)
   instead of issuing a code that can never arrive. When the DM is
   refused (member's DMs are closed) the pending link is kept and the
   response says dm_sent:false so the UI can tell the member to open
   their DMs and try again. Role sync itself is a pure integration:
   ZERO credits are charged on every endpoint here.

   Endpoints (all authed, all free):
   GET    /discord-roles/link            → my link + last sync state
   POST   /discord-roles/link/start      → { discord_user_id } → DM a code
   POST   /discord-roles/link/confirm    → { code } → linked
   DELETE /discord-roles/link            → unlink (roles get revoked)
   GET    /discord-roles/mappings        → my tiers + their role mapping
   PUT    /discord-roles/mappings/:tierId → { discord_role_id | null } */

const router = Router();

function notReady(res: Response): void {
  res.status(503).json({
    error: "discord_not_ready",
    message: "Discord role sync isn't switched on for this server yet.",
  });
}

function handleErr(res: Response, err: unknown, what: string): void {
  if (isMissingSchemaError(err)) {
    notReady(res);
    return;
  }
  logger.error({ err }, `[discord-roles] ${what} failed`);
  res.status(500).json({ error: `Could not ${what}.` });
}

async function getLink(userId: string) {
  const rows = await db
    .select()
    .from(userDiscordLinksTable)
    .where(eq(userDiscordLinksTable.user_id, userId))
    .limit(1);
  return rows[0] ?? null;
}

function linkJson(link: Awaited<ReturnType<typeof getLink>>, botConnected: boolean) {
  if (!link) {
    return {
      state: "none" as const,
      discord_user_id: null,
      discord_username: null,
      last_sync_status: null,
      last_sync_at: null,
      last_sync_error: null,
      bot_connected: botConnected,
    };
  }
  return {
    state: link.link_state,
    discord_user_id: link.discord_user_id,
    discord_username: link.discord_username,
    linked_at: link.linked_at,
    last_sync_status: link.last_sync_status,
    last_sync_at: link.last_sync_at,
    last_sync_error: link.last_sync_error,
    bot_connected: botConnected,
  };
}

async function resolveGuildId(creatorUserId: string): Promise<string | null> {
  const rows = await db
    .select()
    .from(discordBotConfigTable)
    .where(eq(discordBotConfigTable.user_id, creatorUserId))
    .limit(1);
  return rows[0]?.guild_id ?? process.env["DISCORD_GUILD_ID"] ?? null;
}

/* ── Link ───────────────────────────────────────────────────────────── */

router.get("/discord-roles/link", requireAuth, async (req: Request, res: Response) => {
  try {
    const link = await getLink(req.userId!);
    res.json({ link: linkJson(link, getDiscordRoleBot() !== null) });
  } catch (err) {
    handleErr(res, err, "read your Discord link");
  }
});

const startSchema = z.object({
  discord_user_id: z.string().min(1, "Your Discord user ID is required."),
  discord_username: z.string().max(100).optional(),
});

router.post("/discord-roles/link/start", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = startSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request." });
    return;
  }
  const discordUserId = parsed.data.discord_user_id.trim();
  if (!isDiscordSnowflake(discordUserId)) {
    res.status(400).json({
      error:
        "That doesn't look like a Discord user ID. In Discord: Settings → Advanced → turn on Developer Mode, then right-click your name → Copy User ID.",
    });
    return;
  }
  const bot = getDiscordRoleBot();
  if (!bot) {
    /* No code is issued: with no bot connected the DM can never
       arrive, and pretending otherwise would strand the member. */
    res.status(503).json({
      error: "not_connected",
      message: "Discord isn't connected on this site yet, so link codes can't be sent. Try again once the bot is running.",
    });
    return;
  }
  try {
    const taken = await db
      .select()
      .from(userDiscordLinksTable)
      .where(eq(userDiscordLinksTable.discord_user_id, discordUserId))
      .limit(1);
    if (taken[0] && taken[0].user_id !== req.userId) {
      res.status(409).json({ error: "That Discord account is already linked to a different account here." });
      return;
    }

    const code = generateLinkCode();
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    const existing = await getLink(req.userId!);
    const values = {
      discord_user_id: discordUserId,
      discord_username: parsed.data.discord_username?.trim() || existing?.discord_username || null,
      link_state: "pending",
      link_code_hash: hashLinkCode(code),
      link_code_expires_at: expiresAt,
      linked_at: null,
      updated_at: new Date(),
    };
    if (existing) {
      await db.update(userDiscordLinksTable).set(values).where(eq(userDiscordLinksTable.user_id, req.userId!));
    } else {
      await db.insert(userDiscordLinksTable).values({ user_id: req.userId!, ...values });
    }

    let dmSent = true;
    try {
      await bot.sendDirectMessage(
        discordUserId,
        `Your Bow Down Visuals Discord link code is **${code}** — enter it back on the site within 10 minutes to finish linking. If you didn't ask for this, ignore this message.`,
      );
    } catch (dmErr) {
      dmSent = false;
      logger.warn({ err: dmErr }, "[discord-roles] link code DM failed");
    }
    res.json({
      ok: true,
      state: "pending",
      dm_sent: dmSent,
      expires_at: expiresAt,
      message: dmSent
        ? "We sent a link code to that Discord account — check your DMs."
        : "We couldn't DM that Discord account (DMs may be closed). Open your DMs for server members, then start again.",
    });
  } catch (err) {
    handleErr(res, err, "start the Discord link");
  }
});

const confirmSchema = z.object({ code: z.string().min(1, "Enter the code from your DMs.") });

router.post("/discord-roles/link/confirm", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = confirmSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request." });
    return;
  }
  try {
    const link = await getLink(req.userId!);
    if (!link || link.link_state !== "pending" || !link.link_code_hash) {
      res.status(400).json({ error: "There's no link waiting for a code. Start the link first." });
      return;
    }
    if (!link.link_code_expires_at || new Date(link.link_code_expires_at) <= new Date()) {
      res.status(400).json({ error: "That code expired. Start the link again for a fresh one.", expired: true });
      return;
    }
    if (hashLinkCode(parsed.data.code) !== link.link_code_hash) {
      res.status(400).json({ error: "That code doesn't match. Check your DMs and try again." });
      return;
    }
    const now = new Date();
    await db
      .update(userDiscordLinksTable)
      .set({
        link_state: "linked",
        link_code_hash: null,
        link_code_expires_at: null,
        linked_at: now,
        updated_at: now,
      })
      .where(eq(userDiscordLinksTable.user_id, req.userId!));

    /* Join every creator this fan belongs to — their roles land on
       the next poller drain. */
    const memberships = await db
      .select({ user_id: fanMembersTable.user_id })
      .from(fanMembersTable)
      .where(eq(fanMembersTable.fan_user_id, req.userId!));
    for (const creator of new Set(memberships.map((m) => m.user_id))) {
      await enqueueDiscordRoleSync(req.userId!, creator, "discord_linked");
    }
    const fresh = await getLink(req.userId!);
    res.json({ ok: true, link: linkJson(fresh, getDiscordRoleBot() !== null) });
  } catch (err) {
    handleErr(res, err, "confirm the Discord link");
  }
});

router.delete("/discord-roles/link", requireAuth, async (req: Request, res: Response) => {
  try {
    const link = await getLink(req.userId!);
    if (!link) {
      res.json({ ok: true, state: "none" });
      return;
    }
    /* Enqueue revokes BEFORE flipping the state: the drain reads the
       stored Discord id from this row and revokes what was applied. */
    const states = await db
      .select()
      .from(discordRoleSyncStateTable)
      .where(eq(discordRoleSyncStateTable.fan_user_id, req.userId!));
    const creators = new Set(states.map((s) => s.creator_user_id));
    const memberships = await db
      .select({ user_id: fanMembersTable.user_id })
      .from(fanMembersTable)
      .where(eq(fanMembersTable.fan_user_id, req.userId!));
    for (const m of memberships) creators.add(m.user_id);
    for (const creator of creators) {
      await enqueueDiscordRoleSync(req.userId!, creator, "discord_unlinked");
    }
    await db
      .update(userDiscordLinksTable)
      .set({
        link_state: "unlinked",
        link_code_hash: null,
        link_code_expires_at: null,
        linked_at: null,
        updated_at: new Date(),
      })
      .where(eq(userDiscordLinksTable.user_id, req.userId!));
    res.json({ ok: true, state: "unlinked" });
  } catch (err) {
    handleErr(res, err, "unlink Discord");
  }
});

/* ── Creator mappings ───────────────────────────────────────────────── */

router.get("/discord-roles/mappings", requireAuth, async (req: Request, res: Response) => {
  try {
    const tiers = await db
      .select()
      .from(fanTiersTable)
      .where(eq(fanTiersTable.user_id, req.userId!))
      .orderBy(fanTiersTable.sort_order, fanTiersTable.created_at);
    const mappings = await db
      .select()
      .from(discordTierRolesTable)
      .where(eq(discordTierRolesTable.creator_user_id, req.userId!));
    const byTier = new Map(mappings.map((m) => [m.tier_id, m]));
    res.json({
      guild_id: await resolveGuildId(req.userId!),
      bot_connected: getDiscordRoleBot() !== null,
      tiers: tiers.map((t) => ({
        tier_id: t.id,
        tier_name: t.name,
        discord_role_id: byTier.get(t.id)?.discord_role_id ?? null,
        guild_id: byTier.get(t.id)?.guild_id ?? null,
      })),
    });
  } catch (err) {
    handleErr(res, err, "read the Discord role mapping");
  }
});

const mappingSchema = z.object({
  discord_role_id: z.string().max(64).nullable(),
  guild_id: z.string().max(64).optional(),
});

router.put("/discord-roles/mappings/:tierId", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = mappingSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request." });
    return;
  }
  const tierId = String(req.params["tierId"] ?? "");
  try {
    const [tier] = await db
      .select()
      .from(fanTiersTable)
      .where(and(eq(fanTiersTable.id, tierId), eq(fanTiersTable.user_id, req.userId!)))
      .limit(1);
    if (!tier) {
      res.status(404).json({ error: "Tier not found." });
      return;
    }
    const roleId = parsed.data.discord_role_id?.trim() || null;
    if (roleId === null) {
      await db
        .delete(discordTierRolesTable)
        .where(eq(discordTierRolesTable.tier_id, tierId));
      await enqueueDiscordRoleSyncForTier(req.userId!, tierId, "mapping_removed");
      res.json({ ok: true, tier_id: tierId, discord_role_id: null });
      return;
    }
    if (!isDiscordSnowflake(roleId)) {
      res.status(400).json({
        error: "That doesn't look like a Discord role ID. In Discord: Server Settings → Roles → right-click the role → Copy Role ID (Developer Mode on).",
      });
      return;
    }
    const guildId = parsed.data.guild_id?.trim() || (await resolveGuildId(req.userId!));
    if (!guildId) {
      res.status(400).json({
        error: "Set your server (guild) ID in the Discord bot settings first, so we know which server the role lives in.",
      });
      return;
    }
    const existing = await db
      .select()
      .from(discordTierRolesTable)
      .where(eq(discordTierRolesTable.tier_id, tierId))
      .limit(1);
    if (existing[0]) {
      await db
        .update(discordTierRolesTable)
        .set({ discord_role_id: roleId, guild_id: guildId, creator_user_id: req.userId!, updated_at: new Date() })
        .where(eq(discordTierRolesTable.tier_id, tierId));
    } else {
      await db.insert(discordTierRolesTable).values({
        creator_user_id: req.userId!,
        tier_id: tierId,
        guild_id: guildId,
        discord_role_id: roleId,
      });
    }
    await enqueueDiscordRoleSyncForTier(req.userId!, tierId, "mapping_changed");
    res.json({ ok: true, tier_id: tierId, discord_role_id: roleId, guild_id: guildId });
  } catch (err) {
    handleErr(res, err, "save the Discord role mapping");
  }
});

export default router;
