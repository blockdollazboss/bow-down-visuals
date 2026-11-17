import { pgTable, uuid, text, integer, boolean, timestamp, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * Crownfall Run real-Bucs layer (migration 0342, Stack D §7,
 * owner-approved Nov 16, 2026). The drizzle mirror of the four
 * tables the migration creates; the behavior lives in the
 * api-server's lib/game-bucs.ts.
 *
 * game_links — one row per linked game install. The install token
 * itself is NEVER stored: only its SHA-256 hash (the plaintext is
 * handed to the game exactly once, at link-poll delivery). The
 * signing_secret IS stored, server-held: the server needs the
 * per-install HMAC key to verify run receipts and sign purchase
 * grants, and it is never returned after that same one delivery.
 * Revocation is a timestamp (revoked_at) — a revoked install can
 * link again fresh with a new row.
 *
 * game_link_codes — the device-code flow's short-lived codes
 * (10-minute expiry). token_plain is the one deliberate exception
 * to "never store the token": it transits this row between the
 * member's redemption (which creates the game_links row) and the
 * game's first poll, and is wiped in the same write that stamps
 * delivered_at — credentials are delivered exactly once.
 *
 * game_receipts — one row per run (run_uuid UNIQUE: a run pays
 * once, ever). The game sends milestone ids only; credited_vb is
 * what the SERVER computed and paid (per-run cap + the shared
 * weekly quest pool, lib/quest-pool), week_start attributes the
 * credit to its pool week, and balance_after / pool_remaining_vb
 * preserve the original answer so a re-sent receipt returns the
 * original result verbatim.
 *
 * game_purchases — one row per second-shelf purchase at the
 * server price actually charged; grant_nonce is UNIQUE so a
 * replayed grant fails. Skin rows are ownership (owned forever,
 * restored on any relink); second_wind rows are consumable
 * charges the game burns locally. run_id (migration 0347) is the
 * run the charge was bought for when the buyer sent one — the
 * server-side anchor for Second Wind's max-1-per-run cap; it is
 * NULL on purchases that arrive without a run id (the field is
 * optional for back-compat) and never enters the signed grant.
 */

export const gameLinksTable = pgTable("game_links", {
  id:            uuid("id").primaryKey().defaultRandom(),
  userId:        uuid("user_id").notNull(),
  installId:     text("install_id").notNull(),
  tokenHash:     text("token_hash").notNull(),
  signingSecret: text("signing_secret").notNull(),
  createdAt:     timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastUsedAt:    timestamp("last_used_at", { withTimezone: true }),
  revokedAt:     timestamp("revoked_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("game_links_token_hash_idx").on(t.tokenHash),
  index("game_links_user_idx").on(t.userId, t.createdAt),
  index("game_links_install_idx").on(t.installId),
]);

export const gameLinkCodesTable = pgTable("game_link_codes", {
  id:          uuid("id").primaryKey().defaultRandom(),
  code:        text("code").notNull(),
  installId:   text("install_id").notNull(),
  userId:      uuid("user_id"),
  linkId:      uuid("link_id"),
  tokenPlain:  text("token_plain"),
  createdAt:   timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt:   timestamp("expires_at", { withTimezone: true }).notNull(),
  redeemedAt:  timestamp("redeemed_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
}, (t) => [
  uniqueIndex("game_link_codes_code_idx").on(t.code),
  index("game_link_codes_install_idx").on(t.installId, t.createdAt),
]);

export const gameReceiptsTable = pgTable("game_receipts", {
  id:              uuid("id").primaryKey().defaultRandom(),
  runUuid:         uuid("run_uuid").notNull(),
  userId:          uuid("user_id").notNull(),
  linkId:          uuid("link_id").notNull(),
  installId:       text("install_id").notNull(),
  questIds:        jsonb("quest_ids").$type<string[]>().notNull().default([]),
  stars:           integer("stars").notNull().default(0),
  won:             boolean("won").notNull().default(false),
  floorsCleared:   integer("floors_cleared"),
  bestFloor:       integer("best_floor"),
  creditedVb:      integer("credited_vb").notNull().default(0),
  weekStart:       text("week_start").notNull(),
  balanceAfter:    integer("balance_after"),
  poolRemainingVb: integer("pool_remaining_vb"),
  createdAt:       timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("game_receipts_run_uuid_idx").on(t.runUuid),
  index("game_receipts_user_week_idx").on(t.userId, t.weekStart, t.createdAt),
]);

export const gamePurchasesTable = pgTable("game_purchases", {
  id:         uuid("id").primaryKey().defaultRandom(),
  userId:     uuid("user_id").notNull(),
  linkId:     uuid("link_id").notNull(),
  itemId:     text("item_id").notNull(),
  priceVb:    integer("price_vb").notNull(),
  grantNonce: text("grant_nonce").notNull(),
  runId:      uuid("run_id"),
  createdAt:  timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("game_purchases_nonce_idx").on(t.grantNonce),
  index("game_purchases_user_idx").on(t.userId, t.createdAt),
  uniqueIndex("game_purchases_user_item_run_idx").on(t.userId, t.itemId, t.runId).where(sql`${t.runId} IS NOT NULL`),
]);

const insertGameLinkSchema = createInsertSchema(gameLinksTable).omit({ id: true, createdAt: true });
export type InsertGameLink = z.infer<typeof insertGameLinkSchema>;
export type GameLinkRow = typeof gameLinksTable.$inferSelect;

const insertGameLinkCodeSchema = createInsertSchema(gameLinkCodesTable).omit({ id: true, createdAt: true });
export type InsertGameLinkCode = z.infer<typeof insertGameLinkCodeSchema>;
export type GameLinkCodeRow = typeof gameLinkCodesTable.$inferSelect;

const insertGameReceiptSchema = createInsertSchema(gameReceiptsTable).omit({ id: true, createdAt: true });
export type InsertGameReceipt = z.infer<typeof insertGameReceiptSchema>;
export type GameReceiptRow = typeof gameReceiptsTable.$inferSelect;

const insertGamePurchaseSchema = createInsertSchema(gamePurchasesTable).omit({ id: true, createdAt: true });
export type InsertGamePurchase = z.infer<typeof insertGamePurchaseSchema>;
export type GamePurchaseRow = typeof gamePurchasesTable.$inferSelect;
