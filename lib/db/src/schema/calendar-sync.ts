import { pgTable, uuid, text, timestamp, check, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * Two-way external calendar sync for bookings — Google-only v1
 * (migration 0346, Stack 20 item 7).
 *
 * calendar_connections: one Google OAuth grant per creator (keyed by
 * the creator's auth user_id; profile_id is their creator profile).
 * Tokens are AES-256-GCM encrypted at rest through the api-server's
 * existing helper (lib/social-crypto.ts, SOCIAL_TOKEN_KEY) — the same
 * pattern social_accounts uses. Never plaintext, never logged.
 *
 * calendar_event_links: the booking ↔ Google event link with a VISIBLE
 * sync state. A failed sync lands here as 'failed' + last_error —
 * sync success is never faked.
 *
 * calendar_busy_ranges: external busy times pulled from Google
 * freebusy by the poll-based reconcile on the existing job-poller.
 * These ranges block booking slots — external busy wins so a
 * creator is never double-booked.
 *
 * v2 (0349) adds calendar_watch_channels below: Google watch
 * channels ring a doorbell on calendar changes so busy times no
 * longer wait for the poll; the poll stays as the fallback.
 *
 * Apple Calendar is NOT part of v1: Apple offers no equivalent open
 * write API, so the honest first version is Google-only, labelled as
 * such everywhere it surfaces.
 */

export const calendarConnectionsTable = pgTable("calendar_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  profileId: uuid("profile_id"),
  provider: text("provider").notNull().default("google"),
  googleEmail: text("google_email"),
  calendarId: text("calendar_id").notNull().default("primary"),
  accessTokenEncrypted: text("access_token_encrypted"),
  refreshTokenEncrypted: text("refresh_token_encrypted"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  scopes: text("scopes"),
  status: text("status").notNull().default("connected"),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("calendar_connections_status_sane", sql`${t.status} IN ('connected', 'disconnected', 'error')`),
  check("calendar_connections_provider_sane", sql`${t.provider} IN ('google')`),
  uniqueIndex("calendar_connections_user_provider_ux").on(t.userId, t.provider),
  index("calendar_connections_profile_idx").on(t.profileId),
]);

export const insertCalendarConnectionSchema = createInsertSchema(calendarConnectionsTable).omit({
  id: true, createdAt: true, updatedAt: true,
});
export type InsertCalendarConnection = z.infer<typeof insertCalendarConnectionSchema>;
export type CalendarConnection = typeof calendarConnectionsTable.$inferSelect;

export const calendarEventLinksTable = pgTable("calendar_event_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull(),
  connectionId: uuid("connection_id"),
  profileId: uuid("profile_id").notNull(),
  productId: uuid("product_id"),
  googleEventId: text("google_event_id"),
  syncStatus: text("sync_status").notNull().default("pending"),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("calendar_event_links_status_sane", sql`${t.syncStatus} IN ('synced', 'pending', 'failed', 'deleted')`),
  uniqueIndex("calendar_event_links_order_ux").on(t.orderId),
  index("calendar_event_links_profile_idx").on(t.profileId, t.syncStatus),
  index("calendar_event_links_event_idx").on(t.googleEventId),
]);

export const insertCalendarEventLinkSchema = createInsertSchema(calendarEventLinksTable).omit({
  id: true, createdAt: true, updatedAt: true,
});
export type InsertCalendarEventLink = z.infer<typeof insertCalendarEventLinkSchema>;
export type CalendarEventLink = typeof calendarEventLinksTable.$inferSelect;

export const calendarBusyRangesTable = pgTable("calendar_busy_ranges", {
  id: uuid("id").primaryKey().defaultRandom(),
  connectionId: uuid("connection_id").notNull(),
  profileId: uuid("profile_id").notNull(),
  rangeStart: timestamp("range_start", { withTimezone: true }).notNull(),
  rangeEnd: timestamp("range_end", { withTimezone: true }).notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("calendar_busy_ranges_sane", sql`${t.rangeEnd} > ${t.rangeStart}`),
  index("calendar_busy_ranges_profile_idx").on(t.profileId, t.rangeStart),
  index("calendar_busy_ranges_connection_idx").on(t.connectionId),
]);

export type CalendarBusyRange = typeof calendarBusyRangesTable.$inferSelect;

/**
 * calendar_watch_channels (0349, webhook channel v2): one row per
 * Google watch channel registered for a connection. Google
 * notifications are a DOORBELL — they carry no event data; a verified
 * notification triggers the v1 incremental sync for that connection,
 * and the poll reconcile remains the fallback when a channel is
 * absent or expired. The channel token is stored ONLY as a SHA-256
 * hash (token_hash) — the raw token is never at rest.
 */
export const calendarWatchChannelsTable = pgTable("calendar_watch_channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  connectionId: uuid("connection_id").notNull(),
  userId: uuid("user_id").notNull(),
  channelId: text("channel_id").notNull(),
  resourceId: text("resource_id"),
  tokenHash: text("token_hash").notNull(),
  calendarId: text("calendar_id").notNull().default("primary"),
  address: text("address"),
  status: text("status").notNull().default("active"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastNotificationAt: timestamp("last_notification_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("calendar_watch_channels_status_sane", sql`${t.status} IN ('active', 'expired', 'stopped', 'error')`),
  uniqueIndex("calendar_watch_channels_channel_ux").on(t.channelId),
  index("calendar_watch_channels_connection_idx").on(t.connectionId, t.status),
  index("calendar_watch_channels_expires_idx").on(t.expiresAt),
]);

export const insertCalendarWatchChannelSchema = createInsertSchema(calendarWatchChannelsTable).omit({
  id: true, createdAt: true, updatedAt: true,
});
export type InsertCalendarWatchChannel = z.infer<typeof insertCalendarWatchChannelSchema>;
export type CalendarWatchChannel = typeof calendarWatchChannelsTable.$inferSelect;
