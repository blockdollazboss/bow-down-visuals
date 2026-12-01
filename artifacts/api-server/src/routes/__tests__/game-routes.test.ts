/**
 * Game routes over the real web doors (S1000-E02).
 *
 * Buying game items with Visual Bucs is tested in the library
 * underneath (lib/__tests__/game-bucs.test.ts, 30 tests) but never
 * once over the real web route — a wrong price, wrong 402/409
 * answer, or a missing login check at the door would ship
 * silently. Pinned here: the REAL game router + the REAL
 * lib/game-bucs functions over an in-memory fake store (the same
 * FakeGameStore shape as the lib suite), with the rate limiters
 * passed through (their live behavior is S1000-E04's job) and a
 * controllable requireAuth for the member doors:
 *   - POST /game/link-code mints a code; a missing install id is a 400;
 *   - POST /game/link-poll answers pending, then delivers token +
 *     signing secret EXACTLY ONCE, and reads unknown for a wrong
 *     install id;
 *   - POST /game/purchase: no/bad token → 401, unknown item → 404,
 *     success charges the SERVER price (250) and returns a grant
 *     whose signature verifies with the install secret,
 *     insufficient balance → 402 with NO charge, already-owned →
 *     409 with NO second charge, amount fields → 400;
 *   - GET /game/balance: no token → 401, valid token → balance,
 *     owned items, and the shared pool view.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";

const NOW = new Date("2026-11-16T17:00:00.000Z");
const USER = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  store: null as any,
  userId: "11111111-1111-4111-8111-111111111111" as string,
}));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!h.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    req.userId = h.userId;
    next();
  },
}));

vi.mock("../../lib/rate-limit", () => ({
  publicApiLimiter: (_req: any, _res: any, next: any) => next(),
  gameLinkCodeLimiter: (_req: any, _res: any, next: any) => next(),
  gameLinkPollLimiter: (_req: any, _res: any, next: any) => next(),
  gameTokenLimiter: (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/* The real lib/game-bucs (real link flow, real purchase math,
 * real grant signing) with only the DB store swapped for the
 * in-memory fake — the same shape as lib/__tests__/game-bucs.test.ts. */
vi.mock("../../lib/game-bucs", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { OutOfCreditsError, CreditsDisabledError } = await import("../../lib/credits");
  class FakeGameStore {
    codes = new Map<string, any>();
    links = new Map<string, any>();
    receipts = new Map<string, any>();
    purchases: any[] = [];
    balances = new Map<string, number>();
    grants: { userId: string; amountVb: number }[] = [];
    receiptLedger: { userId: string; runUuid: string; amountVb: number }[] = [];
    charges: { userId: string; amountVb: number; nonce: string }[] = [];
    refunds: { userId: string; amountVb: number; nonce: string }[] = [];
    grantFails = false;
    ledgerFails = false;
    insertPurchaseFails = false;
    creditsDisabled = false;
    balanceOf(userId: string) { return this.balances.get(userId) ?? 0; }
    setBalance(userId: string, vb: number) { this.balances.set(userId, vb); }
    async createLinkCode(row: { code: string; installId: string; expiresAt: Date }) {
      if (this.codes.has(row.code)) throw new Error("unique violation");
      this.codes.set(row.code, {
        id: randomUUID(), code: row.code, installId: row.installId, userId: null,
        linkId: null, tokenPlain: null, createdAt: NOW, expiresAt: row.expiresAt,
        redeemedAt: null, deliveredAt: null,
      });
    }
    async findLinkCode(code: string) { return this.codes.get(code) ?? null; }
    async createLink(row: { userId: string; installId: string; tokenHash: string; signingSecret: string }) {
      const id = randomUUID();
      this.links.set(id, {
        id, userId: row.userId, installId: row.installId, tokenHash: row.tokenHash,
        signingSecret: row.signingSecret, createdAt: NOW, lastUsedAt: null, revokedAt: null,
      });
      return id;
    }
    async markCodeRedeemed(code: string, userId: string, linkId: string, tokenPlain: string, now: Date) {
      const row = this.codes.get(code);
      if (!row || row.redeemedAt) return false;
      row.userId = userId; row.linkId = linkId; row.tokenPlain = tokenPlain; row.redeemedAt = now;
      return true;
    }
    async markCodeDelivered(code: string, now: Date) {
      const row = this.codes.get(code);
      if (!row || row.deliveredAt) return false;
      row.deliveredAt = now; row.tokenPlain = null;
      return true;
    }
    async findLinkById(id: string) { return this.links.get(id) ?? null; }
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
    async findReceipt(runUuid: string) { return this.receipts.get(runUuid) ?? null; }
    async insertReceipt(row: any) {
      if (this.receipts.has(row.runUuid)) return false;
      this.receipts.set(row.runUuid, {
        id: randomUUID(), runUuid: row.runUuid, userId: row.userId, linkId: row.linkId,
        installId: row.installId, questIds: row.questIds, stars: row.stars, won: row.won,
        floorsCleared: row.floorsCleared, bestFloor: row.bestFloor, creditedVb: row.creditedVb,
        weekStart: row.weekStart, balanceAfter: null, poolRemainingVb: null, createdAt: NOW,
      });
      return true;
    }
    async deleteReceipt(runUuid: string) { this.receipts.delete(runUuid); }
    async stampReceiptResult(runUuid: string, balanceAfter: number, poolRemainingVb: number) {
      const row = this.receipts.get(runUuid);
      if (row) { row.balanceAfter = balanceAfter; row.poolRemainingVb = poolRemainingVb; }
    }
    async insertPurchase(row: any) {
      if (this.insertPurchaseFails) throw new Error("db write failed");
      if (row.runId !== null && this.purchases.some((p) => p.userId === row.userId && p.itemId === row.itemId && p.runId === row.runId)) {
        throw new Error("unique violation");
      }
      this.purchases.push({
        id: randomUUID(), userId: row.userId, linkId: row.linkId, itemId: row.itemId,
        priceVb: row.priceVb, grantNonce: row.grantNonce, runId: row.runId, createdAt: NOW,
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
    async balance(userId: string) { return this.balanceOf(userId); }
  }
  const store = new FakeGameStore();
  h.store = store;
  return { ...actual, dbGameBucsStore: store };
});

/* The real quest-pool math (cap 300, shared view) with an empty
 * pool — no claims anywhere, so the balance door's pool block
 * reads the full remainder. */
vi.mock("../../lib/quest-pool", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const fakeStore = {
    questClaimsVb: async () => 0,
    kingClaimsVb: async () => 0,
    tutorialClaimsVb: async () => 0,
    dailyClaimsVb: async () => 0,
    gameClaimsVb: async () => 0,
  };
  return { ...actual, dbQuestPoolStore: fakeStore };
});

import gameRouter from "../game";
import {
  createGameLinkCode,
  pollGameLinkCode,
  redeemGameLinkCode,
  canonicalGameGrant,
  verifyGameSignature,
} from "../../lib/game-bucs";

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    next();
  });
  app.use("/api", gameRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  h.userId = USER;
  const s = h.store;
  s.codes.clear();
  s.links.clear();
  s.receipts.clear();
  s.purchases = [];
  s.balances.clear();
  s.charges = [];
  s.refunds = [];
  s.grantFails = false;
  s.ledgerFails = false;
  s.insertPurchaseFails = false;
  s.creditsDisabled = false;
});

let installSeq = 0;
/** Run the whole link flow over the REAL lib functions and return
 *  the live credential set. */
async function linkedInstall(userId = USER) {
  installSeq += 1;
  const installId = `install-e02-${installSeq}`;
  const created = await createGameLinkCode(h.store, installId, NOW);
  if (!created.ok) throw new Error("code creation failed");
  const redeemed = await redeemGameLinkCode(h.store, created.code, userId, NOW);
  if (!redeemed.ok) throw new Error("redeem failed");
  const polled = await pollGameLinkCode(h.store, created.code, installId, NOW);
  if (polled.status !== "linked") throw new Error("poll did not deliver");
  return { installId, token: polled.token, signingSecret: polled.signingSecret, code: created.code };
}

async function call(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["authorization"] = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}

describe("POST /api/game/link-code", () => {
  it("mints an 8-character code with a 10-minute expiry", async () => {
    const { status, json } = await call("POST", "/api/game/link-code", { installId: "install-1" });
    expect(status).toBe(200);
    expect(typeof json.code).toBe("string");
    expect(json.code).toHaveLength(8);
    expect(Date.parse(json.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("refuses a missing install id with 400 and mints nothing", async () => {
    const { status } = await call("POST", "/api/game/link-code", {});
    expect(status).toBe(400);
    expect(h.store.codes.size).toBe(0);
  });
});

describe("POST /api/game/link-poll", () => {
  it("answers pending before redemption, delivers exactly once after, then already-delivered", async () => {
    const { json: minted } = await call("POST", "/api/game/link-code", { installId: "install-poll-1" });
    const pending = await call("POST", "/api/game/link-poll", { code: minted.code, installId: "install-poll-1" });
    expect(pending.status).toBe(200);
    expect(pending.json.status).toBe("pending");
    expect(pending.json.token).toBeUndefined();

    const redeemed = await redeemGameLinkCode(h.store, minted.code, USER, NOW);
    expect(redeemed.ok).toBe(true);
    const first = await call("POST", "/api/game/link-poll", { code: minted.code, installId: "install-poll-1" });
    expect(first.status).toBe(200);
    expect(first.json.status).toBe("linked");
    expect(typeof first.json.token).toBe("string");
    expect(typeof first.json.signingSecret).toBe("string");

    const second = await call("POST", "/api/game/link-poll", { code: minted.code, installId: "install-poll-1" });
    expect(second.status).toBe(200);
    expect(second.json.status).toBe("already-delivered");
    expect(second.json.token).toBeUndefined();
  });

  it("a wrong install id reads as unknown and leaks nothing", async () => {
    const { json: minted } = await call("POST", "/api/game/link-code", { installId: "install-poll-2" });
    const res = await call("POST", "/api/game/link-poll", { code: minted.code, installId: "install-someone-else" });
    expect(res.status).toBe(200);
    expect(res.json.status).toBe("unknown");
    expect(res.json.token).toBeUndefined();
  });
});

describe("POST /api/game/purchase", () => {
  it("refuses a missing token with 401", async () => {
    const { status } = await call("POST", "/api/game/purchase", { itemId: "second_wind" });
    expect(status).toBe(401);
  });

  it("refuses an unknown token with 401", async () => {
    const { status } = await call("POST", "/api/game/purchase", { itemId: "second_wind" }, "x".repeat(40));
    expect(status).toBe(401);
  });

  it("refuses an unknown item with 404 and charges nothing", async () => {
    const { token } = await linkedInstall();
    h.store.setBalance(USER, 1000);
    const { status, json } = await call("POST", "/api/game/purchase", { itemId: "not_a_shelf_item" }, token);
    expect(status).toBe(404);
    expect(json.code).toBe("UNKNOWN_ITEM");
    expect(h.store.charges).toHaveLength(0);
  });

  it("sells a skin at the SERVER price and returns a grant whose signature verifies", async () => {
    const { token, signingSecret } = await linkedInstall();
    h.store.setBalance(USER, 1000);
    const { status, json } = await call("POST", "/api/game/purchase", { itemId: "skin_robe_crimson" }, token);
    expect(status).toBe(200);
    expect(json.itemId).toBe("skin_robe_crimson");
    expect(json.priceVb).toBe(250);
    expect(json.balanceVb).toBe(750);
    expect(verifyGameSignature(signingSecret, canonicalGameGrant(json.grant), json.signature)).toBe(true);
    expect(h.store.charges).toHaveLength(1);
    expect(h.store.charges[0]).toMatchObject({ userId: USER, amountVb: 250 });
  });

  it("insufficient balance → 402 with NO charge", async () => {
    const { token } = await linkedInstall();
    h.store.setBalance(USER, 50);
    const { status, json } = await call("POST", "/api/game/purchase", { itemId: "second_wind" }, token);
    expect(status).toBe(402);
    expect(json.code).toBe("INSUFFICIENT_BUCS");
    expect(h.store.charges).toHaveLength(0);
    expect(h.store.balanceOf(USER)).toBe(50);
  });

  it("already-owned skin → 409 with NO second charge", async () => {
    const { token } = await linkedInstall();
    h.store.setBalance(USER, 1000);
    const first = await call("POST", "/api/game/purchase", { itemId: "skin_robe_midnight" }, token);
    expect(first.status).toBe(200);
    const second = await call("POST", "/api/game/purchase", { itemId: "skin_robe_midnight" }, token);
    expect(second.status).toBe(409);
    expect(second.json.code).toBe("ALREADY_OWNED");
    expect(h.store.charges).toHaveLength(1);
    expect(h.store.balanceOf(USER)).toBe(1000 - 350);
  });

  it("amount-shaped fields → 400 and nothing is charged", async () => {
    const { token } = await linkedInstall();
    h.store.setBalance(USER, 1000);
    const { status, json } = await call("POST", "/api/game/purchase", { itemId: "second_wind", priceVb: 1 }, token);
    expect(status).toBe(400);
    expect(json.code).toBe("AMOUNT_FIELDS_REFUSED");
    expect(h.store.charges).toHaveLength(0);
  });
});

describe("GET /api/game/balance", () => {
  it("refuses a missing token with 401", async () => {
    const { status } = await call("GET", "/api/game/balance");
    expect(status).toBe(401);
  });

  it("returns balance, owned items, and the shared pool view", async () => {
    const { token } = await linkedInstall();
    h.store.setBalance(USER, 1000);
    const bought = await call("POST", "/api/game/purchase", { itemId: "skin_robe_crimson" }, token);
    expect(bought.status).toBe(200);
    const { status, json } = await call("GET", "/api/game/balance", undefined, token);
    expect(status).toBe(200);
    expect(json.balanceVb).toBe(750);
    expect(json.ownedItems).toHaveLength(1);
    expect(json.ownedItems[0]).toMatchObject({ itemId: "skin_robe_crimson", label: "Crimson Robe" });
    expect(json.secondWindPurchases).toBe(0);
    expect(json.pool).toMatchObject({ capVb: 300, spentVb: 0, remainingVb: 300 });
  });

  it("a second member's install reads only its own balance", async () => {
    const a = await linkedInstall(USER);
    const b = await linkedInstall(USER_B);
    h.store.setBalance(USER, 1000);
    h.store.setBalance(USER_B, 40);
    const resA = await call("GET", "/api/game/balance", undefined, a.token);
    const resB = await call("GET", "/api/game/balance", undefined, b.token);
    expect(resA.json.balanceVb).toBe(1000);
    expect(resB.json.balanceVb).toBe(40);
  });
});
