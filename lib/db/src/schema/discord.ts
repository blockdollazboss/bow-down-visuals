import { pgTable, uuid, text, timestamp, boolean, integer, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/* Discord Live integration (v1).
   The user streams on Discord via Go Live — it's their community hub.
   A per-user Discord channel webhook URL lets the site post rich "LIVE NOW"
   / "stream ended" / "new video" embeds straight to their server.

   The webhook URL is a secret: stored AES-256-GCM encrypted with
   SOCIAL_TOKEN_KEY (see social-crypto.ts) — never plaintext, never logged,
   never returned to the client. GET /discord/status only reports whether a
   webhook is configured (plus non-secret display prefs).

   Streams are lightweight records: scheduled (upcoming), live (currently
   announced), ended. The site never touches Discord's voice/video — it only
   posts webhook embeds; the user still hits Go Live in Discord itself. */

export const discordWebhooksTable = pgTable(
  "discord_webhooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id").notNull().unique(),
    /* AES-256-GCM encrypted webhook URL (encryptToken format). */
    webhook_url_encrypted: text("webhook_url_encrypted").notNull(),
    /* Display-only: the channel name shown in settings (not secret). */
    channel_name: text("channel_name"),
    mention_everyone: boolean("mention_everyone").notNull().default(false),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("discord_webhooks_user_id_idx").on(t.user_id)],
);

export const discordStreamsTable = pgTable(
  "discord_streams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id").notNull(),
    title: text("title").notNull(),
    game: text("game"),
    status: text("status").notNull().default("scheduled"),
    scheduled_for: timestamp("scheduled_for", { withTimezone: true }),
    started_at: timestamp("started_at", { withTimezone: true }),
    ended_at: timestamp("ended_at", { withTimezone: true }),
    vod_url: text("vod_url"),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("discord_streams_user_id_idx").on(t.user_id)],
);

const insertDiscordWebhookSchema = createInsertSchema(discordWebhooksTable).omit({
  id: true,
  created_at: true,
  updated_at: true,
});

const insertDiscordStreamSchema = createInsertSchema(discordStreamsTable).omit({
  id: true,
  created_at: true,
  updated_at: true,
});

/* Discord Live Companion Bot (Phase 1).
   A discord.js bot service (artifacts/discord-bot) watches the user's
   server for Go Live (VOICE_STATE_UPDATE with self_stream) and automates
   everything around the stream: announcements, watch-party threads, recaps.
   This config table holds the per-user wiring between the site and the bot;
   the bot authenticates to the API with DISCORD_BOT_SHARED_SECRET. */
export const discordBotConfigTable = pgTable(
  "discord_bot_config",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id").notNull().unique(),
    /* The Discord server (guild) the bot is installed on. */
    guild_id: text("guild_id"),
    /* Channel ID where LIVE announcements are posted. */
    announce_channel_id: text("announce_channel_id"),
    /* Role ID pinged on go-live (optional; falls back to @everyone if set). */
    announce_role_id: text("announce_role_id"),
    mention_everyone: boolean("mention_everyone").notNull().default(false),
    /* The streamer's Discord user ID — the bot only announces for this user. */
    streamer_discord_user_id: text("streamer_discord_user_id"),
    /* Streamer's Discord username, for display ("name#discrim" or @handle). */
    streamer_discord_username: text("streamer_discord_username"),
    enabled: boolean("enabled").notNull().default(true),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("discord_bot_config_user_id_idx").on(t.user_id)],
);

const insertDiscordBotConfigSchema = createInsertSchema(discordBotConfigTable).omit({
  id: true,
  created_at: true,
  updated_at: true,
});
export type DiscordBotConfig = typeof discordBotConfigTable.$inferSelect;

/* Live state, written by the bot service (POST /discord-bot/live) and read
   by the site (GET /discord-bot/live) to render the LIVE badge. One row per
   user; upserted on every transition. */
export const discordLiveStateTable = pgTable(
  "discord_live_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id").notNull().unique(),
    is_live: boolean("is_live").notNull().default(false),
    started_at: timestamp("started_at", { withTimezone: true }),
    ended_at: timestamp("ended_at", { withTimezone: true }),
    channel_id: text("channel_id"),
    channel_name: text("channel_name"),
    stream_title: text("stream_title"),
    announcement_message_id: text("announcement_message_id"),
    thread_id: text("thread_id"),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("discord_live_state_user_id_idx").on(t.user_id)],
);

const insertDiscordLiveStateSchema = createInsertSchema(discordLiveStateTable).omit({
  id: true,
  updated_at: true,
});

/* Discord membership role sync (migration 0345, Stack 20 item 2).
   A fan links their Discord account (bot-DM code proof), creators map
   each fan tier to a Discord role, and membership changes grant /
   revoke that role through the bot. Every sync outcome is recorded
   honestly — a bot that cannot act leaves 'not_connected' / 'failed',
   never a claimed success. See lib/discord-role-sync.ts. */

export const userDiscordLinksTable = pgTable(
  "user_discord_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id").notNull(),
    /* The claimed Discord account (snowflake id, as text). */
    discord_user_id: text("discord_user_id").notNull(),
    discord_username: text("discord_username"),
    /* 'pending' until the DM code is confirmed, then 'linked'. */
    link_state: text("link_state").notNull().default("pending"),
    /* SHA-256 of the one-time link code — the plaintext transits the
       bot's DM only and is never stored. */
    link_code_hash: text("link_code_hash"),
    link_code_expires_at: timestamp("link_code_expires_at", { withTimezone: true }),
    linked_at: timestamp("linked_at", { withTimezone: true }),
    last_sync_at: timestamp("last_sync_at", { withTimezone: true }),
    /* 'synced' | 'not_connected' | 'failed' | null (never synced). */
    last_sync_status: text("last_sync_status"),
    last_sync_error: text("last_sync_error"),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("user_discord_links_user_ux").on(t.user_id),
    uniqueIndex("user_discord_links_discord_ux").on(t.discord_user_id),
  ],
);

export type UserDiscordLink = typeof userDiscordLinksTable.$inferSelect;

/* Creator tier → Discord role mapping. One role per tier. */
export const discordTierRolesTable = pgTable(
  "discord_tier_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creator_user_id: uuid("creator_user_id").notNull(),
    tier_id: uuid("tier_id").notNull(),
    guild_id: text("guild_id").notNull(),
    discord_role_id: text("discord_role_id").notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("discord_tier_roles_tier_ux").on(t.tier_id),
    index("discord_tier_roles_creator_idx").on(t.creator_user_id),
  ],
);

export type DiscordTierRole = typeof discordTierRolesTable.$inferSelect;

/* Durable sync intents: membership writes enqueue, the job-poller
   drains, and the reconcile pass re-enqueues so missed events heal. */
export const discordRoleSyncQueueTable = pgTable(
  "discord_role_sync_queue",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fan_user_id: uuid("fan_user_id").notNull(),
    creator_user_id: uuid("creator_user_id").notNull(),
    reason: text("reason").notNull().default("membership_change"),
    /* 'pending' | 'done' | 'failed' */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    last_error: text("last_error"),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    processed_at: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [
    index("discord_role_sync_queue_pending_idx").on(t.status, t.created_at),
    index("discord_role_sync_queue_pair_idx").on(t.fan_user_id, t.creator_user_id),
  ],
);

/* Per (fan, creator) record of the roles the bot has ACTUALLY applied
   — the drain diffs desired roles against this set, and its status is
   the honest sync state surfaced to members and creators. */
export const discordRoleSyncStateTable = pgTable(
  "discord_role_sync_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fan_user_id: uuid("fan_user_id").notNull(),
    creator_user_id: uuid("creator_user_id").notNull(),
    guild_id: text("guild_id"),
    applied_role_ids: jsonb("applied_role_ids").$type<string[]>().notNull().default([]),
    /* 'pending' | 'synced' | 'not_connected' | 'failed' */
    last_status: text("last_status").notNull().default("pending"),
    last_error: text("last_error"),
    last_synced_at: timestamp("last_synced_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("discord_role_sync_state_pair_ux").on(t.fan_user_id, t.creator_user_id),
    index("discord_role_sync_state_fan_idx").on(t.fan_user_id),
  ],
);
