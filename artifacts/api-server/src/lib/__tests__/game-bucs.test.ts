/**
 * Crownfall Run's real-Bucs layer (lib/game-bucs, Stack D §7).
 *
 * Pinned contract:
 * - The link flow: a code is minted for an install, redeemed by
 *   the signed-in member (redemption creates the credentials),
 *   and the poll hands token + signing secret over EXACTLY ONCE —
 *   a second poll, a wrong install id, an expired or twice-used
 *   code all answer without credentials.
 * - Receipts: milestone ids only (an amount-shaped field refuses
 *   the whole body), HMAC-SHA256 over the canonical form (a bad
 *   signature credits nothing and stores nothing), quest-prefix /
 *   stars bounds, the 7-day bank expiry, the server reward table
 *   (5/quest, 25 win, 50/run cap), and idempotency on the run
 *   UUID — a replay returns the ORIGINAL result and never a
 *   second credit; another install claiming the same run gets
 *   nothing.
 * - The pool is SHARED: game credits draw from the same ≤300 VB
 *   weekly envelope as the site quests (the pool fake's game
 *   source sums this fake's receipt rows, the way
 *   dbQuestPoolStore sums the real table), partial credit when
 *   the pool has less than the reward left, and zero — honestly
 *   reported — when it is full.
 * - Purchases: item id only, the server price table, skins
 *   one-time (already-owned refuses with NO debit), Second Wind
 *   charges repeatable, the grant's signature verifies with the
 *   install secret and every grant nonce is unique; insufficient
 *   balance refuses before any row; a failed ownership write
 *   reverses the debit through the refund rail.
 * - Second Wind's per-run cap (0347): a purchase MAY carry a run
 *   id — with one, a second Second Wind for the same run refuses
 *   with NO debit, a different run sells, and the run id is
 *   stored on the row but NEVER enters the signed grant (the §7
 *   canonical form stays { itemId, nonce, userId }); without
 *   one, the sale is exactly the pre-0347 repeatable behavior.
 * - The kill switch declines receipts and purchases with no
 *   state change; a revoked install's token authenticates
 *   nothing.
 * - Rollback: a failed grant or ledger write on a receipt rolls
 *   the claim back whole (anchor row deleted, grant reversed),
 *   so the game may retry — the daily-claim pattern.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import {
  authenticateGameToken,
  canonicalGameGrant,
  canonicalGameReceipt,
  createGameLinkCode,
  gameReceiptRewardVb,
  generateLinkCode,
  getGameBalanceView,
  hashGameToken,
  parseGameReceiptBody,
  pollGameLinkCode,
  purchaseGameItem,
  redeemGameLinkCode,
  signGamePayload,
  submitGameReceipt,
  verifyGameSignature,
  GAME_QUEST_CHAIN,
  GAME_SHOP_ITEMS,
  type GameBucsStore,
  type GameLinkRow,
  type GameLinkCodeRow,
  type GameReceiptRow,
  type GamePurchaseRow,
  type GameReceiptBody,
} from "../game-bucs";
import { questPoolSpendVb, type QuestPoolStore } from "../quest-pool";
import { OutOfCreditsError, CreditsDisabledError } from "../credits";

/* ── Fakes ──────────────────────────────────────────────────────── */

const NOW = new Date("2026-11-16T17:00:00.000Z"); // a Monday, 12:00 EST
const USER = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const RUN_1 = "33333333-3333-4333-8333-333333333333";
const RUN_2 = "44444444-4444-4444-8444-444444444444";

class FakeGameStore implements GameBucsStore {
  codes = new Map<string, GameLinkCodeRow>();
  links = new Map<string, GameLinkRow>();
  receipts = new Map<string, GameReceiptRow>();
  purchases: GamePurchaseRow[] = [];
  balances = new Map<string, number>();
  grants: { userId: string; amountVb: number }[] = [];
  receiptLedger: { userId: string; runUuid: string; amountVb: number }[] = [];
  charges: { userId: string; amountVb: number; nonce: string }[] = [];
  refunds: { userId: string; amountVb: number; nonce: string }[] = [];
  grantFails = false;
  ledgerFails = false;
  insertPurchaseFails = false;
  creditsDisabled = false;

  balanceOf(userId: string): number {
    return this.balances.get(userId) ?? 0;
  }
  setBalance(userId: string, vb: number) {
    this.balances.set(userId, vb);
  }

  async createLinkCode(row: { code: string; installId: string; expiresAt: Date }) {
    if (this.codes.has(row.code)) throw new Error("unique violation");
    this.codes.set(row.code, {
      id: randomUUID(),
      code: row.code,
      installId: row.installId,
      userId: null,
      linkId: null,
      tokenPlain: null,
      createdAt: NOW,
      expiresAt: row.expiresAt,
      redeemedAt: null,
      deliveredAt: null,
    });
  }
  async findLinkCode(code: string) {
    return this.codes.get(code) ?? null;
  }
  async createLink(row: { userId: string; installId: string; tokenHash: string; signingSecret: string }) {
    const id = randomUUID();
    this.links.set(id, {
      id,
      userId: row.userId,
      installId: row.installId,
      tokenHash: row.tokenHash,
      signingSecret: row.signingSecret,
      createdAt: NOW,
      lastUsedAt: null,
      revokedAt: null,
    });
    return id;
  }
  async markCodeRedeemed(code: string, userId: string, linkId: string, tokenPlain: string, now: Date) {
    const row = this.codes.get(code);
    if (!row || row.redeemedAt) return false;
    row.userId = userId;
    row.linkId = linkId;
    row.tokenPlain = tokenPlain;
    row.redeemedAt = now;
    return true;
  }
  async markCodeDelivered(code: string, now: Date) {
    const row = this.codes.get(code);
    if (!row || row.deliveredAt) return false;
    row.deliveredAt = now;
    row.tokenPlain = null;
    return true;
  }
  async findLinkById(id: string) {
    return this.links.get(id) ?? null;
  }
  async findLinkByTokenHash(tokenHash: string) {
    for (const link of this.links.values()) if (link.tokenHash === tokenHash) return link;
    return null;
  }
  async listLinksForUser(userId: string) {
    return [...this.links.values()].filter((l) => l.userId === userId);
  }
  async revokeLink(id: string, now: Date) {
    const link = this.links.get(id);
    if (link && !link.revokedAt) link.revokedAt = now;
  }
  async touchLink(id: string, now: Date) {
    const link = this.links.get(id);
    if (link) link.lastUsedAt = now;
  }
  async findReceipt(runUuid: string) {
    return this.receipts.get(runUuid) ?? null;
  }
  async insertReceipt(row: Parameters<GameBucsStore["insertReceipt"]>[0]) {
    if (this.receipts.has(row.runUuid)) return false;
    this.receipts.set(row.runUuid, {
      id: randomUUID(),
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
      balanceAfter: null,
      poolRemainingVb: null,
      createdAt: NOW,
    });
    return true;
  }
  async deleteReceipt(runUuid: string) {
    this.receipts.delete(runUuid);
  }
  async stampReceiptResult(runUuid: string, balanceAfter: number, poolRemainingVb: number) {
    const row = this.receipts.get(runUuid);
    if (row) {
      row.balanceAfter = balanceAfter;
      row.poolRemainingVb = poolRemainingVb;
    }
  }
  async insertPurchase(row: Parameters<GameBucsStore["insertPurchase"]>[0]) {
    if (this.insertPurchaseFails) throw new Error("db write failed");
    /* Mirror the partial unique index on (user, item, run): a
     * second row for the same run cannot land. */
    if (row.runId !== null && this.purchases.some((p) => p.userId === row.userId && p.itemId === row.itemId && p.runId === row.runId)) {
      throw new Error("unique violation");
    }
    this.purchases.push({
      id: randomUUID(),
      userId: row.userId,
      linkId: row.linkId,
      itemId: row.itemId,
      priceVb: row.priceVb,
      grantNonce: row.grantNonce,
      runId: row.runId,
      createdAt: NOW,
    });
  }
  async deletePurchase(grantNonce: string) {
    this.purchases = this.purchases.filter((p) => p.grantNonce !== grantNonce);
  }
  async listPurchasesForUser(userId: string) {
    return this.purchases.filter((p) => p.userId === userId);
  }
  async grant(userId: string, amountVb: number) {
    if (this.grantFails) throw new Error("grant failed");
    this.grants.push({ userId, amountVb });
    this.balances.set(userId, this.balanceOf(userId) + amountVb);
  }
  async recordReceiptLedger(userId: string, runUuid: string, amountVb: number) {
    if (this.ledgerFails) throw new Error("ledger failed");
    this.receiptLedger.push({ userId, runUuid, amountVb });
  }
  async charge(userId: string, amountVb: number, grantNonce: string) {
    if (this.creditsDisabled) throw new CreditsDisabledError();
    if (this.balanceOf(userId) < amountVb) throw new OutOfCreditsError();
    this.charges.push({ userId, amountVb, nonce: grantNonce });
    this.balances.set(userId, this.balanceOf(userId) - amountVb);
    return this.balanceOf(userId);
  }
  async refundCharge(userId: string, amountVb: number, grantNonce: string) {
    this.refunds.push({ userId, amountVb, nonce: grantNonce });
    this.balances.set(userId, this.balanceOf(userId) + amountVb);
    return true;
  }
  async balance(userId: string) {
    return this.balanceOf(userId);
  }
}

/** The pool as the db store computes it: four fixed sources plus
 *  the game source summed from the fake's receipt rows — so a
 *  game credit provably moves the SAME sum the site rails read. */
function poolOf(store: FakeGameStore, sums: { quests?: number; king?: number; tutorial?: number; daily?: number } = {}): QuestPoolStore {
  return {
    questClaimsVb: async () => sums.quests ?? 0,
    kingClaimsVb: async () => sums.king ?? 0,
    tutorialClaimsVb: async () => sums.tutorial ?? 0,
    dailyClaimsVb: async () => sums.daily ?? 0,
    gameClaimsVb: async (userId, weekStart) => {
      let total = 0;
      for (const r of store.receipts.values()) {
        if (r.userId === userId && r.weekStart === weekStart) total += r.creditedVb;
      }
      return total;
    },
  };
}

/** Run the whole link flow and return the live credential set. */
async function linkedInstall(store: FakeGameStore, userId = USER, installId = "install-1") {
  const created = await createGameLinkCode(store, installId, NOW);
  if (!created.ok) throw new Error("code creation failed");
  const redeemed = await redeemGameLinkCode(store, created.code, userId, NOW);
  if (!redeemed.ok) throw new Error("redeem failed");
  const polled = await pollGameLinkCode(store, created.code, installId, NOW);
  if (polled.status !== "linked") throw new Error("poll did not deliver");
  const link = await store.findLinkById(redeemed.linkId);
  if (!link) throw new Error("link row missing");
  return { link, token: polled.token, signingSecret: polled.signingSecret, code: created.code };
}

function receiptBody(overrides: Partial<GameReceiptBody> = {}): Record<string, unknown> {
  return {
    runId: RUN_1,
    quests: ["first_steps", "glitch_hunter"],
    stars: 3,
    won: false,
    timestamp: NOW.toISOString(),
    ...overrides,
  };
}

function signedReceipt(secret: string, body: Record<string, unknown>): string {
  const parsed = parseGameReceiptBody(body);
  if (!parsed.ok) throw new Error("test body does not parse");
  return signGamePayload(secret, canonicalGameReceipt(parsed.body));
}

/* ── The link flow ──────────────────────────────────────────────── */

describe("the link flow", () => {
  it("mints 8-char codes from the unambiguous alphabet, 10-minute life", async () => {
    const store = new FakeGameStore();
    const created = await createGameLinkCode(store, "install-1", NOW);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(created.expiresAt.getTime() - NOW.getTime()).toBe(10 * 60_000);
    expect(generateLinkCode()).not.toBe(created.code);
  });

  it("polls pending before redemption, delivers credentials exactly once, then never again", async () => {
    const store = new FakeGameStore();
    const created = await createGameLinkCode(store, "install-1", NOW);
    if (!created.ok) throw new Error("no code");
    await expect(pollGameLinkCode(store, created.code, "install-1", NOW)).resolves.toEqual({ status: "pending" });
    await expect(pollGameLinkCode(store, created.code, "install-OTHER", NOW)).resolves.toEqual({ status: "unknown" });

    const redeemed = await redeemGameLinkCode(store, created.code, USER, NOW);
    if (!redeemed.ok) throw new Error("redeem failed");
    const polled = await pollGameLinkCode(store, created.code, "install-1", NOW);
    if (polled.status !== "linked") throw new Error("poll did not deliver");
    const { token, signingSecret } = polled;
    const link = await store.findLinkById(redeemed.linkId);
    if (!link) throw new Error("link row missing");
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(signingSecret).toMatch(/^[0-9a-f]{64}$/);
    /* The link row stores only the token's hash — the plaintext
     * exists nowhere on it. */
    expect(link.tokenHash).toBe(hashGameToken(token));
    expect(JSON.stringify(link)).not.toContain(token);

    await expect(pollGameLinkCode(store, created.code, "install-1", NOW)).resolves.toEqual({
      status: "already-delivered",
    });
    /* And the delivered token authenticates the install. */
    await expect(authenticateGameToken(store, token, NOW)).resolves.toMatchObject({ id: link.id });
  });

  it("refuses redemption of unknown, expired, and twice-used codes", async () => {
    const store = new FakeGameStore();
    await expect(redeemGameLinkCode(store, "ZZZZZZZZ", USER, NOW)).resolves.toEqual({ ok: false, reason: "unknown" });

    const created = await createGameLinkCode(store, "install-1", NOW);
    if (!created.ok) throw new Error("no code");
    const afterExpiry = new Date(NOW.getTime() + 11 * 60_000);
    await expect(redeemGameLinkCode(store, created.code, USER, afterExpiry)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    await expect(pollGameLinkCode(store, created.code, "install-1", afterExpiry)).resolves.toEqual({ status: "expired" });

    const live = await createGameLinkCode(store, "install-2", NOW);
    if (!live.ok) throw new Error("no code");
    const first = await redeemGameLinkCode(store, live.code, USER, NOW);
    expect(first.ok).toBe(true);
    await expect(redeemGameLinkCode(store, live.code, USER_B, NOW)).resolves.toEqual({ ok: false, reason: "used" });
  });

  it("a revoked install's token authenticates nothing; an unknown token neither", async () => {
    const store = new FakeGameStore();
    const { link, token } = await linkedInstall(store);
    await expect(authenticateGameToken(store, token, NOW)).resolves.toMatchObject({ id: link.id });
    expect(link.lastUsedAt).toEqual(NOW);
    await store.revokeLink(link.id, NOW);
    await expect(authenticateGameToken(store, token, NOW)).resolves.toBeNull();
    await expect(authenticateGameToken(store, "not-a-real-token-value", NOW)).resolves.toBeNull();
  });
});

/* ── Receipts ───────────────────────────────────────────────────── */

describe("run receipts", () => {
  it("settles a signed receipt from the server table: 2 quests, no win = 10 VB, ledger tagged and keyed", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const body = receiptBody();
    const result = await submitGameReceipt(store, poolOf(store), {
      link,
      rawBody: body,
      signature: signedReceipt(signingSecret, body),
      layerEnabled: true,
      now: NOW,
    });
    expect(result).toEqual({ ok: true, creditedVb: 10, balanceVb: 10, poolRemainingVb: 290, replayed: false });
    expect(store.grants).toEqual([{ userId: USER, amountVb: 10 }]);
    expect(store.receiptLedger).toEqual([{ userId: USER, runUuid: RUN_1, amountVb: 10 }]);
    const row = await store.findReceipt(RUN_1);
    expect(row?.creditedVb).toBe(10);
    expect(row?.questIds).toEqual(["first_steps", "glitch_hunter"]);
  });

  it("the reward table: full chain + win hits the 50 cap exactly; quests alone pay 5 each", () => {
    const base: GameReceiptBody = {
      runId: RUN_1, quests: [], stars: 0, won: false,
      timestamp: NOW.toISOString(), timestampMs: NOW.getTime(),
      floorsCleared: null, bestFloor: null,
    };
    expect(gameReceiptRewardVb({ ...base, quests: [...GAME_QUEST_CHAIN], won: true })).toBe(50);
    expect(gameReceiptRewardVb({ ...base, quests: [...GAME_QUEST_CHAIN] })).toBe(25);
    expect(gameReceiptRewardVb({ ...base, won: true })).toBe(25);
    expect(gameReceiptRewardVb(base)).toBe(0);
  });

  it("rejects a bad signature — nothing credited, nothing stored", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const body = receiptBody();
    const parsed = parseGameReceiptBody(body);
    if (!parsed.ok) throw new Error("test body does not parse");
    const forged = signGamePayload("f".repeat(64), canonicalGameReceipt(parsed.body));
    expect(forged).not.toBe(signedReceipt(signingSecret, body));
    const result = await submitGameReceipt(store, poolOf(store), {
      link, rawBody: body, signature: forged, layerEnabled: true, now: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "signature" });
    expect(store.grants).toEqual([]);
    expect(await store.findReceipt(RUN_1)).toBeNull();
  });

  it("refuses amount-shaped fields outright — the game never names a number", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    for (const field of ["amountVb", "credits", "reward", "balance"]) {
      const body = { ...receiptBody(), [field]: 9999 };
      const result = await submitGameReceipt(store, poolOf(store), {
        link, rawBody: body, signature: "0".repeat(64), layerEnabled: true, now: NOW,
      });
      expect(result, field).toEqual({ ok: false, reason: "amount-fields" });
    }
    expect(store.grants).toEqual([]);
    expect(signingSecret).toBeTruthy();
  });

  it("bounds: a non-prefix quest list, a sixth quest, an unknown quest, stars 7 and -1 all refuse", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const cases: Record<string, unknown>[] = [
      receiptBody({ quests: ["glitch_hunter"] }),
      receiptBody({ quests: [...GAME_QUEST_CHAIN, "crown_hunter"] }),
      receiptBody({ quests: ["first_steps", "made_up_quest"] }),
      receiptBody({ quests: ["first_steps", "first_steps"] }),
      receiptBody({ stars: 7 }),
      receiptBody({ stars: -1 }),
    ];
    for (const body of cases) {
      const parsed = parseGameReceiptBody(body);
      expect(parsed.ok, JSON.stringify(body)).toBe(false);
      if (!parsed.ok) expect(parsed.reason).toBe("bounds");
      const result = await submitGameReceipt(store, poolOf(store), {
        link, rawBody: body, signature: "0".repeat(64), layerEnabled: true, now: NOW,
      });
      expect(result).toEqual({ ok: false, reason: "bounds" });
    }
    expect(store.grants).toEqual([]);
  });

  it("a replayed receipt returns the ORIGINAL result and never a second credit", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const body = receiptBody({ quests: [...GAME_QUEST_CHAIN], won: true });
    const signature = signedReceipt(signingSecret, body);
    const first = await submitGameReceipt(store, poolOf(store), { link, rawBody: body, signature, layerEnabled: true, now: NOW });
    expect(first).toEqual({ ok: true, creditedVb: 50, balanceVb: 50, poolRemainingVb: 250, replayed: false });
    const replay = await submitGameReceipt(store, poolOf(store), { link, rawBody: body, signature, layerEnabled: true, now: NOW });
    expect(replay).toEqual({ ok: true, creditedVb: 50, balanceVb: 50, poolRemainingVb: 250, replayed: true });
    expect(store.grants).toHaveLength(1);
    expect(store.receiptLedger).toHaveLength(1);
  });

  it("another install claiming the same run UUID gets nothing — no credit, no result leak", async () => {
    const store = new FakeGameStore();
    const a = await linkedInstall(store, USER, "install-1");
    const b = await linkedInstall(store, USER_B, "install-2");
    const body = receiptBody();
    const first = await submitGameReceipt(store, poolOf(store), {
      link: a.link, rawBody: body, signature: signedReceipt(a.signingSecret, body), layerEnabled: true, now: NOW,
    });
    expect(first.ok).toBe(true);
    const stolen = await submitGameReceipt(store, poolOf(store), {
      link: b.link, rawBody: body, signature: signedReceipt(b.signingSecret, body), layerEnabled: true, now: NOW,
    });
    expect(stolen).toEqual({ ok: false, reason: "signature" });
    expect(store.grants.filter((g) => g.userId === USER_B)).toEqual([]);
  });

  it("a banked receipt older than 7 days is stale; one inside the window settles", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const old = receiptBody({ timestamp: new Date(NOW.getTime() - 8 * 24 * 60 * 60_000).toISOString() });
    const staleResult = await submitGameReceipt(store, poolOf(store), {
      link, rawBody: old, signature: signedReceipt(signingSecret, old), layerEnabled: true, now: NOW,
    });
    expect(staleResult).toEqual({ ok: false, reason: "stale" });
    const fresh = receiptBody({ runId: RUN_2, timestamp: new Date(NOW.getTime() - 6 * 24 * 60 * 60_000).toISOString() });
    const okResult = await submitGameReceipt(store, poolOf(store), {
      link, rawBody: fresh, signature: signedReceipt(signingSecret, fresh), layerEnabled: true, now: NOW,
    });
    expect(okResult.ok).toBe(true);
  });

  it("the pool is shared and combined: 280 of site-quest spend leaves 20 of a 50 reward; the next run gets 0, honestly", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const pool = poolOf(store, { quests: 240, king: 25, daily: 15 }); // 280 already drawn by site rails
    const body = receiptBody({ quests: [...GAME_QUEST_CHAIN], won: true });
    const first = await submitGameReceipt(store, pool, {
      link, rawBody: body, signature: signedReceipt(signingSecret, body), layerEnabled: true, now: NOW,
    });
    expect(first).toEqual({ ok: true, creditedVb: 20, balanceVb: 20, poolRemainingVb: 0, replayed: false });
    /* The game credit now counts in the SAME sum every rail reads. */
    await expect(questPoolSpendVb(pool, USER, "2026-11-16")).resolves.toBe(300);

    const body2 = receiptBody({ runId: RUN_2, quests: [...GAME_QUEST_CHAIN], won: true });
    const second = await submitGameReceipt(store, pool, {
      link, rawBody: body2, signature: signedReceipt(signingSecret, body2), layerEnabled: true, now: NOW,
    });
    expect(second).toEqual({ ok: true, creditedVb: 0, balanceVb: 20, poolRemainingVb: 0, replayed: false });
    expect(store.grants).toHaveLength(1);
  });

  it("partial credit: 290 spent leaves exactly 10 of the next reward", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const body = receiptBody({ quests: [...GAME_QUEST_CHAIN] }); // worth 25
    const result = await submitGameReceipt(store, poolOf(store, { quests: 290 }), {
      link, rawBody: body, signature: signedReceipt(signingSecret, body), layerEnabled: true, now: NOW,
    });
    expect(result).toEqual({ ok: true, creditedVb: 10, balanceVb: 10, poolRemainingVb: 0, replayed: false });
  });

  it("a failed grant rolls the claim back whole — the retry settles", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const body = receiptBody();
    const signature = signedReceipt(signingSecret, body);
    store.grantFails = true;
    const failed = await submitGameReceipt(store, poolOf(store), { link, rawBody: body, signature, layerEnabled: true, now: NOW });
    expect(failed).toEqual({ ok: false, reason: "error" });
    expect(await store.findReceipt(RUN_1)).toBeNull();
    store.grantFails = false;
    const retried = await submitGameReceipt(store, poolOf(store), { link, rawBody: body, signature, layerEnabled: true, now: NOW });
    expect(retried.ok).toBe(true);
    expect(store.grants).toEqual([{ userId: USER, amountVb: 10 }]);
  });

  it("a failed ledger write reverses the grant and rolls the claim back", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const body = receiptBody();
    store.ledgerFails = true;
    const failed = await submitGameReceipt(store, poolOf(store), {
      link, rawBody: body, signature: signedReceipt(signingSecret, body), layerEnabled: true, now: NOW,
    });
    expect(failed).toEqual({ ok: false, reason: "error" });
    expect(await store.findReceipt(RUN_1)).toBeNull();
    /* Grant + reversal net to zero; the balance never moved. */
    expect(store.grants.reduce((s, g) => s + g.amountVb, 0)).toBe(0);
    expect(store.balanceOf(USER)).toBe(0);
  });

  it("the kill switch declines receipts with no state change", async () => {
    const store = new FakeGameStore();
    const { link, signingSecret } = await linkedInstall(store);
    const body = receiptBody();
    const result = await submitGameReceipt(store, poolOf(store), {
      link, rawBody: body, signature: signedReceipt(signingSecret, body), layerEnabled: false, now: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "disabled" });
    expect(store.grants).toEqual([]);
    expect(await store.findReceipt(RUN_1)).toBeNull();
  });
});

/* ── Purchases ──────────────────────────────────────────────────── */

describe("the second shelf", () => {
  it("the price table honors the ruled bands: skins 250–500, Second Wind 100", () => {
    for (const item of GAME_SHOP_ITEMS) {
      if (item.kind === "skin") {
        expect(item.priceVb, item.id).toBeGreaterThanOrEqual(250);
        expect(item.priceVb, item.id).toBeLessThanOrEqual(500);
      }
    }
    expect(GAME_SHOP_ITEMS.find((i) => i.id === "second_wind")?.priceVb).toBe(100);
    expect(GAME_SHOP_ITEMS.some((i) => i.id.startsWith("skin_robe_"))).toBe(true);
    expect(GAME_SHOP_ITEMS.some((i) => i.id.startsWith("skin_crown_"))).toBe(true);
    expect(GAME_SHOP_ITEMS.some((i) => i.id.startsWith("skin_gun_"))).toBe(true);
  });

  it("buys a skin: server price debited, ownership recorded, the grant verifies with the install secret", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link, signingSecret } = await linkedInstall(store);
    const result = await purchaseGameItem(store, { link, rawBody: { itemId: "skin_robe_crimson" }, layerEnabled: true, now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.priceVb).toBe(250);
    expect(result.balanceVb).toBe(750);
    expect(store.charges).toEqual([{ userId: USER, amountVb: 250, nonce: result.grant.nonce }]);
    expect(store.purchases.map((p) => p.itemId)).toEqual(["skin_robe_crimson"]);
    expect(verifyGameSignature(signingSecret, canonicalGameGrant(result.grant), result.signature)).toBe(true);
    expect(verifyGameSignature(signingSecret, canonicalGameGrant({ ...result.grant, itemId: "skin_robe_royal_gold" }), result.signature)).toBe(false);
  });

  it("an owned skin refuses already-owned with NO second debit", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link } = await linkedInstall(store);
    const first = await purchaseGameItem(store, { link, rawBody: { itemId: "skin_crown_obsidian" }, layerEnabled: true, now: NOW });
    expect(first.ok).toBe(true);
    const second = await purchaseGameItem(store, { link, rawBody: { itemId: "skin_crown_obsidian" }, layerEnabled: true, now: NOW });
    expect(second).toEqual({ ok: false, reason: "already-owned" });
    expect(store.charges).toHaveLength(1);
    expect(store.balanceOf(USER)).toBe(700);
  });

  it("Second Wind charges repeat — each with its own one-time nonce", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link } = await linkedInstall(store);
    const one = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: true, now: NOW });
    const two = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: true, now: NOW });
    expect(one.ok && two.ok).toBe(true);
    if (!one.ok || !two.ok) return;
    expect(one.grant.nonce).not.toBe(two.grant.nonce);
    expect(store.balanceOf(USER)).toBe(800);
    expect(store.purchases.filter((p) => p.itemId === "second_wind")).toHaveLength(2);
  });

  it("Second Wind with a run id: a second buy for the SAME run refuses with NO debit", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link } = await linkedInstall(store);
    const first = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind", runId: RUN_1 }, layerEnabled: true, now: NOW });
    expect(first.ok).toBe(true);
    expect(store.purchases.map((p) => p.runId)).toEqual([RUN_1]);
    const second = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind", runId: RUN_1 }, layerEnabled: true, now: NOW });
    expect(second).toEqual({ ok: false, reason: "second-wind-run-used" });
    /* No second debit, no second row, balance untouched by the refusal. */
    expect(store.charges).toHaveLength(1);
    expect(store.purchases).toHaveLength(1);
    expect(store.balanceOf(USER)).toBe(900);
  });

  it("Second Wind with a run id: a DIFFERENT run sells normally", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link } = await linkedInstall(store);
    const one = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind", runId: RUN_1 }, layerEnabled: true, now: NOW });
    const two = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind", runId: RUN_2 }, layerEnabled: true, now: NOW });
    expect(one.ok && two.ok).toBe(true);
    expect(store.balanceOf(USER)).toBe(800);
    expect(store.purchases.map((p) => p.runId)).toEqual([RUN_1, RUN_2]);
  });

  it("Second Wind WITHOUT a run id is today's behavior exactly — repeatable, and it neither blocks nor is blocked by run buys", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link } = await linkedInstall(store);
    const bare1 = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: true, now: NOW });
    const bare2 = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: true, now: NOW });
    const withRun = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind", runId: RUN_1 }, layerEnabled: true, now: NOW });
    const bare3 = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: true, now: NOW });
    expect([bare1, bare2, withRun, bare3].every((r) => r.ok)).toBe(true);
    expect(store.purchases.map((p) => p.runId)).toEqual([null, null, RUN_1, null]);
    expect(store.balanceOf(USER)).toBe(600);
  });

  it("a malformed run id refuses as malformed before any debit; another user's same run is their own cap", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    store.setBalance(USER_B, 1000);
    const a = await linkedInstall(store, USER, "install-1");
    const b = await linkedInstall(store, USER_B, "install-2");
    await expect(
      purchaseGameItem(store, { link: a.link, rawBody: { itemId: "second_wind", runId: "not-a-run" }, layerEnabled: true, now: NOW }),
    ).resolves.toEqual({ ok: false, reason: "malformed" });
    await expect(
      purchaseGameItem(store, { link: a.link, rawBody: { itemId: "second_wind", runId: 42 }, layerEnabled: true, now: NOW }),
    ).resolves.toEqual({ ok: false, reason: "malformed" });
    expect(store.charges).toEqual([]);
    /* The cap is per (user, run): user B buying for the same run
     * id is a different account's run and sells. */
    const aBuy = await purchaseGameItem(store, { link: a.link, rawBody: { itemId: "second_wind", runId: RUN_1 }, layerEnabled: true, now: NOW });
    const bBuy = await purchaseGameItem(store, { link: b.link, rawBody: { itemId: "second_wind", runId: RUN_1 }, layerEnabled: true, now: NOW });
    expect(aBuy.ok && bBuy.ok).toBe(true);
  });

  it("the run id never enters the signed grant — the §7 canonical form stays { itemId, nonce, userId }", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link, signingSecret } = await linkedInstall(store);
    const result = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind", runId: RUN_1 }, layerEnabled: true, now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.grant)).toEqual(["itemId", "nonce", "userId"]);
    expect(JSON.stringify(result.grant)).not.toContain(RUN_1);
    expect(canonicalGameGrant(result.grant)).toBe(
      JSON.stringify({ itemId: "second_wind", nonce: result.grant.nonce, userId: USER }),
    );
    expect(verifyGameSignature(signingSecret, canonicalGameGrant(result.grant), result.signature)).toBe(true);
  });

  it("insufficient balance refuses before any debit or row; unknown items and amount fields refuse too", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 100);
    const { link } = await linkedInstall(store);
    await expect(
      purchaseGameItem(store, { link, rawBody: { itemId: "skin_robe_royal_gold" }, layerEnabled: true, now: NOW }),
    ).resolves.toEqual({ ok: false, reason: "insufficient" });
    await expect(
      purchaseGameItem(store, { link, rawBody: { itemId: "skin_robe_silk" }, layerEnabled: true, now: NOW }),
    ).resolves.toEqual({ ok: false, reason: "unknown-item" });
    await expect(
      purchaseGameItem(store, { link, rawBody: { itemId: "second_wind", priceVb: 1 }, layerEnabled: true, now: NOW }),
    ).resolves.toEqual({ ok: false, reason: "amount-fields" });
    expect(store.charges).toEqual([]);
    expect(store.purchases).toEqual([]);
    expect(store.balanceOf(USER)).toBe(100);
  });

  it("a failed ownership write reverses the debit through the refund rail — the purchase keeps nothing", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link } = await linkedInstall(store);
    store.insertPurchaseFails = true;
    const result = await purchaseGameItem(store, { link, rawBody: { itemId: "skin_gun_midnight" }, layerEnabled: true, now: NOW });
    expect(result).toEqual({ ok: false, reason: "error" });
    expect(store.refunds).toEqual([{ userId: USER, amountVb: 350, nonce: store.charges[0]!.nonce }]);
    expect(store.balanceOf(USER)).toBe(1000);
    expect(store.purchases).toEqual([]);
  });

  it("the kill switch declines purchases with no debit", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 1000);
    const { link } = await linkedInstall(store);
    const result = await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: false, now: NOW });
    expect(result).toEqual({ ok: false, reason: "disabled" });
    expect(store.charges).toEqual([]);
    expect(store.balanceOf(USER)).toBe(1000);
  });

  it("the balance view restores ownership: skins listed once, charges counted, pool state honest", async () => {
    const store = new FakeGameStore();
    store.setBalance(USER, 2000);
    const { link, signingSecret } = await linkedInstall(store);
    await purchaseGameItem(store, { link, rawBody: { itemId: "skin_robe_crimson" }, layerEnabled: true, now: NOW });
    await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: true, now: NOW });
    await purchaseGameItem(store, { link, rawBody: { itemId: "second_wind" }, layerEnabled: true, now: NOW });
    const body = receiptBody();
    await submitGameReceipt(store, poolOf(store), {
      link, rawBody: body, signature: signedReceipt(signingSecret, body), layerEnabled: true, now: NOW,
    });
    const view = await getGameBalanceView(store, poolOf(store), link, NOW);
    expect(view.balanceVb).toBe(2000 - 250 - 100 - 100 + 10);
    expect(view.ownedItems.map((o) => o.itemId)).toEqual(["skin_robe_crimson"]);
    expect(view.secondWindPurchases).toBe(2);
    expect(view.pool).toEqual({ capVb: 300, spentVb: 10, remainingVb: 290 });
  });
});
