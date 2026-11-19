/**
 * game-bucs.ts — Crownfall Run's real Visual Bucs layer, server side
 * (Stack D §7, owner-approved Nov 16, 2026; design:
 * ~/workspace/crownfall-unreal/stack-d-design/STACK-D-DESIGN.md).
 *
 * The downloadable game links to a member's account with a device
 * code — no password is ever typed into the game — and from then on
 * proves itself with a per-install token and signs its run receipts
 * with a per-install HMAC secret. THE SERVER DECIDES EVERY AMOUNT:
 * the game reports milestone ids only (any amount field in a receipt
 * or purchase body is refused outright), the reward comes from the
 * server table below, and the credit draws from the SHARED weekly
 * quest pool (lib/quest-pool — the same ≤300 VB envelope the site
 * quests, King gifts, tutorial and Daily Trio draw from; game
 * receipts are the pool's fifth source, so the combined total can
 * never pass 300 in either direction).
 *
 * The money rails are the house rails, tagged "Crownfall Run" in
 * the ledger: receipt credits ride the quest-grant pattern
 * (addCreditsAtomic + recordCreditUsageStrict with a negative
 * creditsUsed), purchases ride chargeCredits (personal balance,
 * idempotency-keyed, ledger failure rolls the debit back) with a
 * guaranteed-refund fallback if the ownership write fails after
 * the debit. Charge-on-failure law holds throughout: a failed
 * purchase never keeps a debit, a failed receipt credit rolls its
 * anchor row back so the game may retry.
 *
 * Everything DB-shaped sits behind GameBucsStore so the money
 * rules are unit-tested against fakes; the route layer
 * (routes/game.ts) is the HTTP shape only.
 */

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  db,
  gameLinksTable,
  gameLinkCodesTable,
  gameReceiptsTable,
  gamePurchasesTable,
  type GameLinkRow,
  type GameLinkCodeRow,
  type GameReceiptRow,
  type GamePurchaseRow,
} from "@workspace/db";
import { addCreditsAtomic } from "./supabase-admin";
import { recordCreditUsageStrict } from "./payment-record";
import {
  chargeCredits,
  getCreditBalance,
  refundCreditsGuaranteed,
  OutOfCreditsError,
  CreditsDisabledError,
} from "./credits";
import {
  getQuestPoolView,
  questPoolSpendVb,
  questPoolWeekStart,
  WEEKLY_QUEST_POOL_VB,
  type QuestPoolStore,
} from "./quest-pool";
import { logger } from "./logger";

export type { GameLinkRow, GameLinkCodeRow, GameReceiptRow, GamePurchaseRow };

/* ── The ledger tag ─────────────────────────────────────────────── */

/** Every credit and debit this layer writes carries this action
 *  tag verbatim in the member's credit history. */
export const GAME_BUCS_TAG = "Crownfall Run";

/* ── The kill switch ────────────────────────────────────────────── */

/**
 * The whole real-Bucs layer's server-side off switch (design §6):
 * GAME_BUCS_LAYER_ENABLED=0/false/off disables it. Default is
 * ENABLED. When off, receipts and purchases decline politely
 * (503, no credit, no debit); the link flow and the balance read
 * stay live so a linked install is ready the moment the layer
 * returns — the game hides the layer and plays purse-only.
 */
export function gameBucsLayerEnabled(): boolean {
  const v = process.env["GAME_BUCS_LAYER_ENABLED"];
  if (v === undefined) return true;
  const s = v.trim().toLowerCase();
  return !(s === "0" || s === "false" || s === "off" || s === "no");
}

/* ── The reward table (the server's — the game never sees it) ──── */

/** The game's quest chain, strictly ordered (design §3): a valid
 *  receipt's quest list is always a PREFIX of this chain. */
export const GAME_QUEST_CHAIN = [
  "first_steps",
  "glitch_hunter",
  "take_the_stairs",
  "content_machine",
  "crown_hunter",
] as const;

export const GAME_QUEST_REWARD_VB = 5;
export const GAME_WIN_REWARD_VB = 25;
/** Per-run cap: a perfect run (5 quests + the win) earns exactly
 *  the cap — 25 + 25 = 50 — so the cap binds only a malformed
 *  reward computation, never an honest run. */
export const GAME_RUN_CAP_VB = 50;
/** Stars are plausibility data (they pay nothing): the game's own
 *  maximum is 6. Zero is the honest floor — a run can earn no
 *  stars — so the accepted range is 0–6 and anything outside it
 *  (or non-integer) is refused as out of bounds. */
export const GAME_MAX_STARS = 6;

/* ── The second shelf (server price table — single source) ─────── */

export type GameShopItemKind = "skin" | "charge";

export interface GameShopItem {
  id: string;
  /** Display label the API returns with balance/ownership reads.
   *  Product naming, not UI copy — the game renders its own shelf. */
  label: string;
  kind: GameShopItemKind;
  priceVb: number;
}

/**
 * The shelf, priced inside the owner's ruled bands (skins
 * 250–500 VB one-time owned forever; Second Wind 100 VB per
 * charge, max 1 per run — the charge is held in the game's save
 * game, and since migration 0347 the server enforces the max
 * itself whenever the purchase carries a run id: a second
 * Second Wind for the same (user, run) refuses with no debit.
 * A purchase WITHOUT a run id sells exactly as it always did —
 * the field is optional, so the game side adopts it on its own
 * schedule. Item ids are the contract the game side builds
 * to — stable, canonical strings, relayed verbatim.
 */
export const GAME_SHOP_ITEMS: readonly GameShopItem[] = [
  { id: "skin_robe_crimson",    label: "Crimson Robe",          kind: "skin",   priceVb: 250 },
  { id: "skin_robe_midnight",   label: "Midnight Robe",         kind: "skin",   priceVb: 350 },
  { id: "skin_robe_royal_gold", label: "Royal Gold Robe",       kind: "skin",   priceVb: 500 },
  { id: "skin_crown_obsidian",  label: "Obsidian Crown",        kind: "skin",   priceVb: 300 },
  { id: "skin_crown_royal_gold", label: "Royal Gold Crown",     kind: "skin",   priceVb: 500 },
  { id: "skin_gun_crimson",     label: "Crimson Gun Finish",    kind: "skin",   priceVb: 250 },
  { id: "skin_gun_midnight",    label: "Midnight Gun Finish",   kind: "skin",   priceVb: 350 },
  { id: "skin_gun_royal_gold",  label: "Royal Gold Gun Finish", kind: "skin",   priceVb: 500 },
  { id: "second_wind",          label: "Second Wind",           kind: "charge", priceVb: 100 },
];

export const GAME_SHOP_ITEM_BY_ID: ReadonlyMap<string, GameShopItem> = new Map(
  GAME_SHOP_ITEMS.map((item) => [item.id, item]),
);

/** The one charge with a per-run cap (max 1 per run). */
export const SECOND_WIND_ITEM_ID = "second_wind";

/* ── The link flow's numbers ────────────────────────────────────── */

/** Device codes live 10 minutes (design §2). */
export const GAME_LINK_CODE_TTL_MS = 10 * 60_000;
export const GAME_LINK_CODE_LENGTH = 8;
/** Unambiguous alphabet — no 0/O/1/I/L to misread off a TV screen. */
const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Banked receipts expire after 7 days (design §5): a receipt
 *  timestamp older than this is refused as stale; the pool is
 *  applied at claim time, against the week the claim lands in. */
export const GAME_RECEIPT_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Clock-skew allowance for a receipt timestamp in the future. */
export const GAME_RECEIPT_FUTURE_SKEW_MS = 5 * 60_000;

/* ── Crypto helpers ─────────────────────────────────────────────── */

export function hashGameToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function generateGameToken(): string {
  return randomBytes(32).toString("base64url");
}

function generateSigningSecret(): string {
  return randomBytes(32).toString("hex");
}

export function generateLinkCode(): string {
  const bytes = randomBytes(GAME_LINK_CODE_LENGTH);
  let code = "";
  for (let i = 0; i < GAME_LINK_CODE_LENGTH; i++) {
    code += LINK_CODE_ALPHABET[bytes[i]! % LINK_CODE_ALPHABET.length];
  }
  return code;
}

/** HMAC-SHA256 (hex) over the canonical payload — the one signing
 *  rule for receipts and grants alike. */
export function signGamePayload(signingSecret: string, canonical: string): string {
  return createHmac("sha256", signingSecret).update(canonical, "utf8").digest("hex");
}

export function verifyGameSignature(signingSecret: string, canonical: string, signature: string): boolean {
  if (typeof signature !== "string" || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = signGamePayload(signingSecret, canonical);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signature, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ── Receipt body: shape, bounds, canonical form ────────────────── */

export interface GameReceiptBody {
  runId: string;
  quests: string[];
  stars: number;
  won: boolean;
  /** The exact timestamp value the game sent (ISO string or epoch
   *  ms) — it is part of the signed canonical form, so it is kept
   *  verbatim alongside its parsed milliseconds. */
  timestamp: string | number;
  timestampMs: number;
  floorsCleared: number | null;
  bestFloor: number | null;
}

export type GameReceiptParse =
  | { ok: true; body: GameReceiptBody }
  | { ok: false; reason: "amount-fields" | "malformed" | "bounds" };

/** Amount-shaped keys a game client must never send — the server
 *  computes every amount, so their presence is a protocol breach,
 *  refused before anything else is read. */
const AMOUNT_FIELD_NAMES = new Set([
  "amount",
  "amountvb",
  "amount_vb",
  "credits",
  "creditsused",
  "reward",
  "rewardvb",
  "balance",
  "balancevb",
  "price",
  "pricevb",
  "cost",
  "payout",
  "vb",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasAmountFields(raw: Record<string, unknown>): boolean {
  return Object.keys(raw).some((k) => AMOUNT_FIELD_NAMES.has(k.toLowerCase().replace(/[^a-z]/g, "")));
}

/**
 * Validate a run-receipt body. Pure — the caller checks the
 * timestamp's age against its clock. Rules (design §3/§6): run id
 * is a UUID; quests is a prefix of the known chain (strictly
 * ordered, at most 5, no strangers, no duplicates — the prefix
 * check covers all four); stars an integer in 0–6; won a boolean;
 * floors/best-floor, when present, non-negative integers.
 */
export function parseGameReceiptBody(raw: unknown): GameReceiptParse {
  if (!isPlainObject(raw)) return { ok: false, reason: "malformed" };
  if (hasAmountFields(raw)) return { ok: false, reason: "amount-fields" };

  const runId = raw["runId"];
  if (typeof runId !== "string" || !UUID_RE.test(runId)) return { ok: false, reason: "malformed" };

  const questsRaw = raw["quests"];
  if (!Array.isArray(questsRaw) || questsRaw.some((q) => typeof q !== "string")) {
    return { ok: false, reason: "malformed" };
  }
  const quests = questsRaw as string[];
  if (quests.length > GAME_QUEST_CHAIN.length) return { ok: false, reason: "bounds" };
  for (let i = 0; i < quests.length; i++) {
    if (quests[i] !== GAME_QUEST_CHAIN[i]) return { ok: false, reason: "bounds" };
  }

  const stars = raw["stars"];
  if (typeof stars !== "number" || !Number.isInteger(stars)) return { ok: false, reason: "malformed" };
  if (stars < 0 || stars > GAME_MAX_STARS) return { ok: false, reason: "bounds" };

  const won = raw["won"];
  if (typeof won !== "boolean") return { ok: false, reason: "malformed" };

  const tsRaw = raw["timestamp"];
  let timestampMs: number;
  if (typeof tsRaw === "number" && Number.isFinite(tsRaw)) {
    timestampMs = tsRaw;
  } else if (typeof tsRaw === "string") {
    timestampMs = Date.parse(tsRaw);
    if (!Number.isFinite(timestampMs)) return { ok: false, reason: "malformed" };
  } else {
    return { ok: false, reason: "malformed" };
  }

  const optCount = (v: unknown): number | null | "bad" => {
    if (v === undefined || v === null) return null;
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v;
    return "bad";
  };
  const floorsCleared = optCount(raw["floorsCleared"]);
  const bestFloor = optCount(raw["bestFloor"]);
  if (floorsCleared === "bad" || bestFloor === "bad") return { ok: false, reason: "malformed" };

  return {
    ok: true,
    body: {
      runId,
      quests,
      stars,
      won,
      timestamp: tsRaw as string | number,
      timestampMs,
      floorsCleared,
      bestFloor,
    },
  };
}

/**
 * THE canonical receipt string the game's HMAC signs — relayed to
 * the game side verbatim:
 *   JSON.stringify of an object whose keys are inserted in exactly
 *   this order — bestFloor, floorsCleared, quests, runId, stars,
 *   timestamp, won — with absent optionals as null and the
 *   timestamp carried exactly as sent (string or number).
 */
export function canonicalGameReceipt(body: GameReceiptBody): string {
  return JSON.stringify({
    bestFloor: body.bestFloor,
    floorsCleared: body.floorsCleared,
    quests: body.quests,
    runId: body.runId,
    stars: body.stars,
    timestamp: body.timestamp,
    won: body.won,
  });
}

export interface GameGrant {
  itemId: string;
  nonce: string;
  userId: string;
}

/** The canonical grant string the server signs (same rule: keys in
 *  exactly this order — itemId, nonce, userId). The game verifies
 *  the signature with its install secret before applying the item;
 *  the nonce is spent the moment the purchase row exists. */
export function canonicalGameGrant(grant: GameGrant): string {
  return JSON.stringify({ itemId: grant.itemId, nonce: grant.nonce, userId: grant.userId });
}

/** The server reward for a validated receipt, before the pool:
 *  5 VB per quest + 25 VB for the win, capped per run. */
export function gameReceiptRewardVb(body: GameReceiptBody): number {
  const raw = body.quests.length * GAME_QUEST_REWARD_VB + (body.won ? GAME_WIN_REWARD_VB : 0);
  return Math.min(raw, GAME_RUN_CAP_VB);
}

/* ── The store ──────────────────────────────────────────────────── */

export interface GameBucsStore {
  createLinkCode(row: {
    code: string;
    installId: string;
    expiresAt: Date;
  }): Promise<void>;
  findLinkCode(code: string): Promise<GameLinkCodeRow | null>;
  /** Create the install's link row at redemption; returns its id. */
  createLink(row: {
    userId: string;
    installId: string;
    tokenHash: string;
    signingSecret: string;
  }): Promise<string>;
  /** Conditional redemption stamp: lands only while the code is
   *  unredeemed and unexpired. False = the race was lost. */
  markCodeRedeemed(code: string, userId: string, linkId: string, tokenPlain: string, now: Date): Promise<boolean>;
  /** Conditional delivery stamp: lands only while undelivered, and
   *  wipes the transiting plaintext token in the same write. */
  markCodeDelivered(code: string, now: Date): Promise<boolean>;
  findLinkById(id: string): Promise<GameLinkRow | null>;
  findLinkByTokenHash(tokenHash: string): Promise<GameLinkRow | null>;
  listLinksForUser(userId: string): Promise<GameLinkRow[]>;
  revokeLink(id: string, now: Date): Promise<void>;
  touchLink(id: string, now: Date): Promise<void>;
  findReceipt(runUuid: string): Promise<GameReceiptRow | null>;
  /** The idempotency anchor: false when the run UUID already has
   *  a row (unique index) — the run has been answered. */
  insertReceipt(row: {
    runUuid: string;
    userId: string;
    linkId: string;
    installId: string;
    questIds: string[];
    stars: number;
    won: boolean;
    floorsCleared: number | null;
    bestFloor: number | null;
    creditedVb: number;
    weekStart: string;
  }): Promise<boolean>;
  deleteReceipt(runUuid: string): Promise<void>;
  stampReceiptResult(runUuid: string, balanceAfter: number, poolRemainingVb: number): Promise<void>;
  insertPurchase(row: {
    userId: string;
    linkId: string;
    itemId: string;
    priceVb: number;
    grantNonce: string;
    /** The run the charge was bought for (migration 0347), or
     *  null when the purchase arrived without a run id. */
    runId: string | null;
  }): Promise<void>;
  deletePurchase(grantNonce: string): Promise<void>;
  listPurchasesForUser(userId: string): Promise<GamePurchaseRow[]>;
  /** Pay VB — the site's atomic credit grant (either direction:
   *  the claim rollback grants the negative). */
  grant(userId: string, amountVb: number): Promise<void>;
  /** The member-facing ledger row for a receipt credit: the strict
   *  house record, tagged "Crownfall Run", keyed per run. */
  recordReceiptLedger(userId: string, runUuid: string, amountVb: number): Promise<void>;
  /** Debit VB for a purchase through chargeCredits (personal
   *  balance, keyed per grant nonce). Returns the new balance;
   *  throws OutOfCreditsError / CreditsDisabledError /
   *  LedgerWriteError from the rail. */
  charge(userId: string, amountVb: number, grantNonce: string): Promise<number>;
  /** Undo a purchase debit whose ownership write failed — the
   *  guaranteed refund rail (one retry, key voided on landing). */
  refundCharge(userId: string, amountVb: number, grantNonce: string): Promise<boolean>;
  balance(userId: string): Promise<number>;
}

export const dbGameBucsStore: GameBucsStore = {
  async createLinkCode(row) {
    await db.insert(gameLinkCodesTable).values({
      code: row.code,
      installId: row.installId,
      expiresAt: row.expiresAt,
    });
  },

  async findLinkCode(code) {
    const [found] = await db
      .select()
      .from(gameLinkCodesTable)
      .where(eq(gameLinkCodesTable.code, code))
      .limit(1);
    return found ?? null;
  },

  async createLink(row) {
    const [created] = await db
      .insert(gameLinksTable)
      .values({
        userId: row.userId,
        installId: row.installId,
        tokenHash: row.tokenHash,
        signingSecret: row.signingSecret,
      })
      .returning({ id: gameLinksTable.id });
    return created!.id;
  },

  async markCodeRedeemed(code, userId, linkId, tokenPlain, now) {
    const updated = await db
      .update(gameLinkCodesTable)
      .set({ userId, linkId, tokenPlain, redeemedAt: now })
      .where(
        and(
          eq(gameLinkCodesTable.code, code),
          isNull(gameLinkCodesTable.redeemedAt),
        ),
      )
      .returning({ id: gameLinkCodesTable.id });
    return updated.length > 0;
  },

  async markCodeDelivered(code, now) {
    const updated = await db
      .update(gameLinkCodesTable)
      .set({ deliveredAt: now, tokenPlain: null })
      .where(
        and(
          eq(gameLinkCodesTable.code, code),
          isNull(gameLinkCodesTable.deliveredAt),
        ),
      )
      .returning({ id: gameLinkCodesTable.id });
    return updated.length > 0;
  },

  async findLinkById(id) {
    const [found] = await db
      .select()
      .from(gameLinksTable)
      .where(eq(gameLinksTable.id, id))
      .limit(1);
    return found ?? null;
  },

  async findLinkByTokenHash(tokenHash) {
    const [found] = await db
      .select()
      .from(gameLinksTable)
      .where(eq(gameLinksTable.tokenHash, tokenHash))
      .limit(1);
    return found ?? null;
  },

  async listLinksForUser(userId) {
    return db
      .select()
      .from(gameLinksTable)
      .where(eq(gameLinksTable.userId, userId))
      .orderBy(asc(gameLinksTable.createdAt));
  },

  async revokeLink(id, now) {
    await db
      .update(gameLinksTable)
      .set({ revokedAt: now })
      .where(and(eq(gameLinksTable.id, id), isNull(gameLinksTable.revokedAt)));
  },

  async touchLink(id, now) {
    await db
      .update(gameLinksTable)
      .set({ lastUsedAt: now })
      .where(eq(gameLinksTable.id, id));
  },

  async findReceipt(runUuid) {
    const [found] = await db
      .select()
      .from(gameReceiptsTable)
      .where(eq(gameReceiptsTable.runUuid, runUuid))
      .limit(1);
    return found ?? null;
  },

  async insertReceipt(row) {
    const inserted = await db
      .insert(gameReceiptsTable)
      .values({
        runUuid: row.runUuid,
        userId: row.userId,
        linkId: row.linkId,
        installId: row.installId,
        questIds: row.questIds,
        stars: row.stars,
        won: row.won,
        floorsCleared: row.floorsCleared,
        bestFloor: row.bestFloor,
        creditedVb: row.creditedVb,
        weekStart: row.weekStart,
      })
      .onConflictDoNothing({ target: gameReceiptsTable.runUuid })
      .returning({ id: gameReceiptsTable.id });
    return inserted.length > 0;
  },

  async deleteReceipt(runUuid) {
    await db.delete(gameReceiptsTable).where(eq(gameReceiptsTable.runUuid, runUuid));
  },

  async stampReceiptResult(runUuid, balanceAfter, poolRemainingVb) {
    await db
      .update(gameReceiptsTable)
      .set({ balanceAfter, poolRemainingVb })
      .where(eq(gameReceiptsTable.runUuid, runUuid));
  },

  async insertPurchase(row) {
    await db.insert(gamePurchasesTable).values({
      userId: row.userId,
      linkId: row.linkId,
      itemId: row.itemId,
      priceVb: row.priceVb,
      grantNonce: row.grantNonce,
      runId: row.runId,
    });
  },

  async deletePurchase(grantNonce) {
    await db.delete(gamePurchasesTable).where(eq(gamePurchasesTable.grantNonce, grantNonce));
  },

  async listPurchasesForUser(userId) {
    return db
      .select()
      .from(gamePurchasesTable)
      .where(eq(gamePurchasesTable.userId, userId))
      .orderBy(asc(gamePurchasesTable.createdAt));
  },

  async grant(userId, amountVb) {
    await addCreditsAtomic(userId, amountVb);
  },

  async recordReceiptLedger(userId, runUuid, amountVb) {
    await recordCreditUsageStrict({
      userId,
      action: GAME_BUCS_TAG,
      creditsUsed: -amountVb,
      idempotencyKey: `crownfall-receipt:${runUuid}`,
    });
  },

  async charge(userId, amountVb, grantNonce) {
    return chargeCredits(
      userId,
      amountVb,
      { action: GAME_BUCS_TAG },
      { personalOnly: true, idempotencyKey: `crownfall-purchase:${grantNonce}` },
    );
  },

  async refundCharge(userId, amountVb, grantNonce) {
    return refundCreditsGuaranteed(
      userId,
      amountVb,
      { action: GAME_BUCS_TAG },
      { idempotencyKey: `crownfall-purchase:${grantNonce}` },
    );
  },

  async balance(userId) {
    return getCreditBalance(userId);
  },
};

/* ── The link flow ──────────────────────────────────────────────── */

export type CreateLinkCodeResult =
  | { ok: true; code: string; expiresAt: Date }
  | { ok: false; reason: "error" };

/** The game asks for a code: a fresh 8-character code bound to
 *  its install id, living 10 minutes. A collision on the unique
 *  code index retries with a fresh code (three attempts — the
 *  alphabet makes a second collision vanishingly unlikely). */
export async function createGameLinkCode(
  store: GameBucsStore,
  installId: string,
  now: Date = new Date(),
): Promise<CreateLinkCodeResult> {
  const expiresAt = new Date(now.getTime() + GAME_LINK_CODE_TTL_MS);
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = generateLinkCode();
    try {
      await store.createLinkCode({ code, installId, expiresAt });
      return { ok: true, code, expiresAt };
    } catch (err) {
      logger.warn({ err, attempt }, "[game-bucs] link code insert failed — retrying with a fresh code");
    }
  }
  return { ok: false, reason: "error" };
}

export type RedeemLinkCodeResult =
  | { ok: true; linkId: string }
  | { ok: false; reason: "unknown" | "expired" | "used" | "error" };

/**
 * The member enters the code on the site (/link-game, signed in):
 * the redemption CREATES the install credentials — a fresh token
 * (only its hash is kept on the link row) and a per-install
 * signing secret — and parks the plaintext token on the code row
 * for the game's exactly-once poll delivery. The conditional
 * stamp is the race anchor: two members racing one code, one
 * wins; the loser's just-created link row is revoked on the spot
 * so no orphan live credential survives.
 */
export async function redeemGameLinkCode(
  store: GameBucsStore,
  code: string,
  userId: string,
  now: Date = new Date(),
): Promise<RedeemLinkCodeResult> {
  try {
    const row = await store.findLinkCode(code);
    if (!row) return { ok: false, reason: "unknown" };
    if (row.redeemedAt) return { ok: false, reason: "used" };
    if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };

    const token = generateGameToken();
    const linkId = await store.createLink({
      userId,
      installId: row.installId,
      tokenHash: hashGameToken(token),
      signingSecret: generateSigningSecret(),
    });
    const stamped = await store.markCodeRedeemed(code, userId, linkId, token, now);
    if (!stamped) {
      await store.revokeLink(linkId, now).catch(() => undefined);
      return { ok: false, reason: "used" };
    }
    logger.info({ userId, linkId, installId: row.installId }, "[game-bucs] game install linked");
    return { ok: true, linkId };
  } catch (err) {
    logger.error({ err, userId }, "[game-bucs] link code redemption failed");
    return { ok: false, reason: "error" };
  }
}

export type PollLinkCodeResult =
  | { status: "linked"; token: string; signingSecret: string }
  | { status: "pending" | "expired" | "already-delivered" | "revoked" | "unknown" };

/**
 * The game polls with code + install id. Credentials are handed
 * over EXACTLY ONCE: the delivery stamp lands conditionally and
 * wipes the transiting plaintext in the same write, so a second
 * poll — or a race between two — reads already-delivered and
 * never sees the token again. A code whose install id does not
 * match reads as unknown (nothing about other installs leaks).
 */
export async function pollGameLinkCode(
  store: GameBucsStore,
  code: string,
  installId: string,
  now: Date = new Date(),
): Promise<PollLinkCodeResult> {
  const row = await store.findLinkCode(code);
  if (!row || row.installId !== installId) return { status: "unknown" };
  if (row.deliveredAt) return { status: "already-delivered" };
  if (!row.redeemedAt) {
    return row.expiresAt.getTime() <= now.getTime() ? { status: "expired" } : { status: "pending" };
  }
  if (!row.linkId || !row.tokenPlain) return { status: "already-delivered" };
  const link = await store.findLinkById(row.linkId);
  if (!link) return { status: "unknown" };
  /* The member unlinked this install from the site before the
   * game ever collected its credentials — the poll answers
   * honestly instead of pretending a delivery happened. */
  if (link.revokedAt) return { status: "revoked" };
  /* Capture the plaintext BEFORE the delivery stamp: the stamp
   * wipes it in the same write, and a store whose reads alias its
   * rows would otherwise hand back the wiped value. */
  const tokenPlain = row.tokenPlain;
  const delivered = await store.markCodeDelivered(code, now);
  if (!delivered) return { status: "already-delivered" };
  return { status: "linked", token: tokenPlain, signingSecret: link.signingSecret };
}

/**
 * Token authentication for the game doors: the bearer token's
 * hash names the link row; a revoked (or unknown) token is no
 * credential at all. A live authentication stamps last-used.
 */
export async function authenticateGameToken(
  store: GameBucsStore,
  token: string,
  now: Date = new Date(),
): Promise<GameLinkRow | null> {
  if (typeof token !== "string" || token.length < 16 || token.length > 256) return null;
  const link = await store.findLinkByTokenHash(hashGameToken(token));
  if (!link || link.revokedAt) return null;
  await store.touchLink(link.id, now).catch(() => undefined);
  return link;
}

/* ── Run receipts ───────────────────────────────────────────────── */

export type GameReceiptResult =
  | {
      ok: true;
      creditedVb: number;
      balanceVb: number;
      poolRemainingVb: number;
      /** True when this run UUID was already answered — the stored
       *  original result, never a second credit. */
      replayed: boolean;
    }
  | {
      ok: false;
      reason: "disabled" | "amount-fields" | "malformed" | "bounds" | "signature" | "stale" | "error";
    };

/**
 * Settle one signed run receipt. The order is the money rule:
 * validate → verify the signature → replay check → compute from
 * the server table → cap by the shared weekly pool → anchor the
 * receipt row → grant → ledger → stamp the answer on the row so
 * every retry returns the ORIGINAL result. A grant or ledger
 * failure rolls the whole claim back (the daily-claim pattern) so
 * the game may retry; nothing half-lands.
 */
export async function submitGameReceipt(
  store: GameBucsStore,
  pool: QuestPoolStore,
  input: {
    link: GameLinkRow;
    rawBody: unknown;
    signature: string;
    layerEnabled: boolean;
    now?: Date;
  },
): Promise<GameReceiptResult> {
  const now = input.now ?? new Date();
  const { link } = input;
  try {
    if (!input.layerEnabled) return { ok: false, reason: "disabled" };

    const parsed = parseGameReceiptBody(input.rawBody);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    const body = parsed.body;

    if (
      body.timestampMs < now.getTime() - GAME_RECEIPT_MAX_AGE_MS ||
      body.timestampMs > now.getTime() + GAME_RECEIPT_FUTURE_SKEW_MS
    ) {
      return { ok: false, reason: "stale" };
    }

    if (!verifyGameSignature(link.signingSecret, canonicalGameReceipt(body), input.signature)) {
      return { ok: false, reason: "signature" };
    }

    const existing = await store.findReceipt(body.runId);
    if (existing) {
      if (existing.userId !== link.userId || existing.linkId !== link.id) {
        /* A run UUID another install already claimed: never a
         * second credit, and never the other install's result. */
        return { ok: false, reason: "signature" };
      }
      return {
        ok: true,
        creditedVb: existing.creditedVb,
        balanceVb: existing.balanceAfter ?? (await store.balance(link.userId)),
        poolRemainingVb: existing.poolRemainingVb ?? 0,
        replayed: true,
      };
    }

    const weekStart = questPoolWeekStart(now);
    const spentVb = await questPoolSpendVb(pool, link.userId, weekStart);
    const poolLeftVb = Math.max(0, WEEKLY_QUEST_POOL_VB - spentVb);
    const creditedVb = Math.min(gameReceiptRewardVb(body), poolLeftVb);
    const poolRemainingVb = poolLeftVb - creditedVb;

    const anchored = await store.insertReceipt({
      runUuid: body.runId,
      userId: link.userId,
      linkId: link.id,
      installId: link.installId,
      questIds: body.quests,
      stars: body.stars,
      won: body.won,
      floorsCleared: body.floorsCleared,
      bestFloor: body.bestFloor,
      creditedVb,
      weekStart,
    });
    if (!anchored) {
      /* A concurrent twin won the anchor race — answer with the
       * winner's stored result, exactly like a replay. */
      const winner = await store.findReceipt(body.runId);
      if (winner && winner.userId === link.userId && winner.linkId === link.id) {
        return {
          ok: true,
          creditedVb: winner.creditedVb,
          balanceVb: winner.balanceAfter ?? (await store.balance(link.userId)),
          poolRemainingVb: winner.poolRemainingVb ?? 0,
          replayed: true,
        };
      }
      return { ok: false, reason: "error" };
    }

    if (creditedVb > 0) {
      try {
        await store.grant(link.userId, creditedVb);
      } catch (err) {
        await store.deleteReceipt(body.runId).catch(() => undefined);
        logger.error({ err, userId: link.userId, runId: body.runId }, "[game-bucs] receipt grant failed — claim rolled back");
        return { ok: false, reason: "error" };
      }
      try {
        await store.recordReceiptLedger(link.userId, body.runId, creditedVb);
      } catch (err) {
        await store.grant(link.userId, -creditedVb).catch(() => undefined);
        await store.deleteReceipt(body.runId).catch(() => undefined);
        logger.error({ err, userId: link.userId, runId: body.runId }, "[game-bucs] receipt ledger failed after grant — claim rolled back");
        return { ok: false, reason: "error" };
      }
    }

    const balanceVb = await store.balance(link.userId);
    await store
      .stampReceiptResult(body.runId, balanceVb, poolRemainingVb)
      .catch((err) => logger.error({ err, runId: body.runId }, "[game-bucs] receipt result stamp failed — replay will recompute the balance"));
    logger.info(
      { userId: link.userId, runId: body.runId, creditedVb, poolRemainingVb },
      "[game-bucs] run receipt settled",
    );
    return { ok: true, creditedVb, balanceVb, poolRemainingVb, replayed: false };
  } catch (err) {
    logger.error({ err, userId: link.userId }, "[game-bucs] run receipt failed");
    return { ok: false, reason: "error" };
  }
}

/* ── The second shelf ───────────────────────────────────────────── */

export type GamePurchaseResult =
  | {
      ok: true;
      itemId: string;
      priceVb: number;
      balanceVb: number;
      grant: GameGrant;
      signature: string;
    }
  | {
      ok: false;
      reason:
        | "disabled"
        | "amount-fields"
        | "malformed"
        | "unknown-item"
        | "already-owned"
        | "second-wind-run-used"
        | "insufficient"
        | "credits-disabled"
        | "error";
    };

/**
 * Sell one shelf item. The game sends an item id — the price is
 * the server table's — plus, optionally, the run id the buy is
 * for. Skins are one-time: an owned skin refuses as
 * already-owned with NO debit (ownership is restored from the
 * balance read, never re-bought). Second Wind is max 1 per run:
 * when the purchase carries a run id, a prior Second Wind row
 * for the same (user, run) refuses as second-wind-run-used with
 * NO debit, before any charge is attempted; when it carries
 * none, the sale is exactly the pre-0347 behavior (back-compat —
 * the game side adopts the field on its own schedule). The run
 * id is stored on the purchase row ONLY: it never enters the
 * signed grant, whose canonical form stays
 * JSON.stringify({ itemId, nonce, userId }) per the §7 contract
 * the game verifies — adding a field would break every shipped
 * verifier. The debit rides chargeCredits keyed by the grant
 * nonce; the ownership row is written after the debit lands,
 * and if that write fails the debit is reversed through the
 * guaranteed refund rail before the error answers — a failed
 * purchase never keeps a debit. (The partial unique index on
 * (user, item, run) is the race backstop for the cap: a
 * concurrent twin's row write fails and its debit refunds the
 * same way.)
 */
export async function purchaseGameItem(
  store: GameBucsStore,
  input: {
    link: GameLinkRow;
    rawBody: unknown;
    layerEnabled: boolean;
    now?: Date;
  },
): Promise<GamePurchaseResult> {
  const { link } = input;
  try {
    if (!input.layerEnabled) return { ok: false, reason: "disabled" };
    if (!isPlainObject(input.rawBody)) return { ok: false, reason: "malformed" };
    if (hasAmountFields(input.rawBody)) return { ok: false, reason: "amount-fields" };
    const itemId = input.rawBody["itemId"];
    if (typeof itemId !== "string" || itemId.length === 0) return { ok: false, reason: "malformed" };
    const item = GAME_SHOP_ITEM_BY_ID.get(itemId);
    if (!item) return { ok: false, reason: "unknown-item" };

    /* The OPTIONAL run id (migration 0347): absent or null keeps
     * the pre-0347 behavior exactly; present it must be a run
     * UUID, the same shape receipts carry — anything else is a
     * malformed purchase, refused before any debit. */
    const runIdRaw = input.rawBody["runId"];
    let runId: string | null = null;
    if (runIdRaw !== undefined && runIdRaw !== null) {
      if (typeof runIdRaw !== "string" || !UUID_RE.test(runIdRaw)) {
        return { ok: false, reason: "malformed" };
      }
      runId = runIdRaw;
    }

    if (item.kind === "skin") {
      const owned = await store.listPurchasesForUser(link.userId);
      if (owned.some((p) => p.itemId === item.id)) return { ok: false, reason: "already-owned" };
    }

    if (item.id === SECOND_WIND_ITEM_ID && runId !== null) {
      const prior = await store.listPurchasesForUser(link.userId);
      if (prior.some((p) => p.itemId === item.id && p.runId === runId)) {
        return { ok: false, reason: "second-wind-run-used" };
      }
    }

    const nonce = randomUUID();
    let balanceVb: number;
    try {
      balanceVb = await store.charge(link.userId, item.priceVb, nonce);
    } catch (err) {
      if (err instanceof OutOfCreditsError) return { ok: false, reason: "insufficient" };
      if (err instanceof CreditsDisabledError) return { ok: false, reason: "credits-disabled" };
      logger.error({ err, userId: link.userId, itemId: item.id }, "[game-bucs] purchase charge failed");
      return { ok: false, reason: "error" };
    }

    try {
      await store.insertPurchase({
        userId: link.userId,
        linkId: link.id,
        itemId: item.id,
        priceVb: item.priceVb,
        grantNonce: nonce,
        runId,
      });
    } catch (err) {
      logger.error(
        { err, userId: link.userId, itemId: item.id },
        "[game-bucs] purchase ownership write failed after debit — reversing through the guaranteed refund rail",
      );
      const refunded = await store.refundCharge(link.userId, item.priceVb, nonce).catch(() => false);
      if (!refunded) {
        logger.error(
          { userId: link.userId, itemId: item.id, priceVb: item.priceVb },
          "[game-bucs] CRITICAL: purchase debit stands without ownership — manual reconciliation required",
        );
      }
      return { ok: false, reason: "error" };
    }

    const grant: GameGrant = { itemId: item.id, nonce, userId: link.userId };
    const signature = signGamePayload(link.signingSecret, canonicalGameGrant(grant));
    logger.info({ userId: link.userId, itemId: item.id, priceVb: item.priceVb }, "[game-bucs] shelf purchase settled");
    return { ok: true, itemId: item.id, priceVb: item.priceVb, balanceVb, grant, signature };
  } catch (err) {
    logger.error({ err, userId: link.userId }, "[game-bucs] purchase failed");
    return { ok: false, reason: "error" };
  }
}

/* ── Balance + ownership read ───────────────────────────────────── */

export interface GameBalanceView {
  balanceVb: number;
  /** Owned skins (one-time items), first purchase first — a
   *  relink or reinstall restores from this list. */
  ownedItems: { itemId: string; label: string; purchasedAt: Date }[];
  /** Second Wind charges ever bought server-side. Charges HELD
   *  are the game's local count (it burns them in-run); this is
   *  the reconciliation total. */
  secondWindPurchases: number;
  pool: { capVb: number; spentVb: number; remainingVb: number };
}

export async function getGameBalanceView(
  store: GameBucsStore,
  pool: QuestPoolStore,
  link: GameLinkRow,
  now: Date = new Date(),
): Promise<GameBalanceView> {
  const [balanceVb, purchases, poolView] = await Promise.all([
    store.balance(link.userId),
    store.listPurchasesForUser(link.userId),
    /* The pool block rides the ONE shared computation
     * (lib/quest-pool getQuestPoolView) — the member-session
     * rail GET /api/game/my-pool reads the same view, so the
     * install door and the World desk can never disagree. */
    getQuestPoolView(pool, link.userId, now),
  ]);
  const ownedItems: GameBalanceView["ownedItems"] = [];
  const seenSkins = new Set<string>();
  let secondWindPurchases = 0;
  for (const p of purchases) {
    const item = GAME_SHOP_ITEM_BY_ID.get(p.itemId);
    if (item?.kind === "charge") {
      secondWindPurchases++;
    } else if (!seenSkins.has(p.itemId)) {
      seenSkins.add(p.itemId);
      ownedItems.push({
        itemId: p.itemId,
        label: item?.label ?? p.itemId,
        purchasedAt: p.createdAt,
      });
    }
  }
  return {
    balanceVb,
    ownedItems,
    secondWindPurchases,
    pool: {
      capVb: poolView.capVb,
      spentVb: poolView.spentVb,
      remainingVb: poolView.remainingVb,
    },
  };
}

/** The settings surface's view of one link — never the secret,
 *  never the token hash. */
export interface GameLinkSummary {
  id: string;
  installId: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  active: boolean;
}

export function summarizeGameLink(link: GameLinkRow): GameLinkSummary {
  return {
    id: link.id,
    installId: link.installId,
    createdAt: link.createdAt,
    lastUsedAt: link.lastUsedAt,
    revokedAt: link.revokedAt,
    active: link.revokedAt === null,
  };
}
