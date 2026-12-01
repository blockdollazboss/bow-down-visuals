/**
 * Game rate limiters, fired for real (S1000-E04).
 *
 * The speed limits on the game link + purchase doors
 * (gameLinkCodeLimiter 10/min/IP, gameLinkPollLimiter 120/min/IP,
 * gameTokenLimiter 60/min/install) were only ever faked as "let
 * everything through" in tests (game-my-pool.test.ts:45-47) — no
 * test proved a flood of link codes or purchases gets stopped.
 * Pinned here: the REAL game router + the REAL limiters (nothing
 * mocked off) over the same in-memory fake store as the E02 route
 * suite, with only auth, logging, and the DB store faked:
 *   - the 11th link-code mint in a minute is a 429;
 *   - the 121st link poll in a minute is a 429;
 *   - the 61st token-authed call in a minute is a 429, while a
 *     second install's token is unaffected (per-install buckets).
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

/* NOTE: lib/rate-limit is deliberately NOT mocked here — the real
   limiters are the thing under test. */

vi.mock("../../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/* The real lib/game-bucs with only the DB store swapped for the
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
import { createGameLinkCode, pollGameLinkCode, redeemGameLinkCode } from "../../lib/game-bucs";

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
});

let installSeq = 0;
async function linkedInstall(userId = USER) {
  installSeq += 1;
  const installId = `install-e04-${installSeq}`;
  const created = await createGameLinkCode(h.store, installId, NOW);
  if (!created.ok) throw new Error("code creation failed");
  const redeemed = await redeemGameLinkCode(h.store, created.code, userId, NOW);
  if (!redeemed.ok) throw new Error("redeem failed");
  const polled = await pollGameLinkCode(h.store, created.code, installId, NOW);
  if (polled.status !== "linked") throw new Error("poll did not deliver");
  return { installId, token: polled.token, code: created.code };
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

describe("gameLinkCodeLimiter — live", () => {
  it("lets 10 link-code mints through, 429s the 11th in the minute", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await call("POST", "/api/game/link-code", { installId: `install-flood-${i}` });
      expect(res.status).toBe(200);
    }
    const over = await call("POST", "/api/game/link-code", { installId: "install-flood-10" });
    expect(over.status).toBe(429);
    expect(over.json?.error).toMatch(/Too many link codes/i);
  });
});

describe("gameLinkPollLimiter — live", () => {
  it("lets 120 link polls through, 429s the 121st in the minute", async () => {
    /* The code is minted directly against the fake store: the
       link-code bucket is already exhausted by the block above,
       and this block is about the poll limiter, not the mint.
       Minted at real-now: the route polls with real-now, and a
       code stamped at the suite's fixed NOW would read expired. */
    const created = await createGameLinkCode(h.store, "install-poll-flood", new Date());
    if (!created.ok) throw new Error("code creation failed");
    for (let i = 0; i < 120; i++) {
      const res = await call("POST", "/api/game/link-poll", { code: created.code, installId: "install-poll-flood" });
      expect(res.status).toBe(200);
      expect(res.json?.status).toBe("pending");
    }
    const over = await call("POST", "/api/game/link-poll", { code: created.code, installId: "install-poll-flood" });
    expect(over.status).toBe(429);
    expect(over.json?.error).toMatch(/Too many link checks/i);
  });
});

describe("gameTokenLimiter — live", () => {
  it("lets 60 token calls through, 429s the 61st, and leaves a second install alone", async () => {
    const a = await linkedInstall(USER);
    const b = await linkedInstall(USER_B);
    h.store.setBalance(USER, 1000);
    h.store.setBalance(USER_B, 1000);
    for (let i = 0; i < 60; i++) {
      const res = await call("GET", "/api/game/balance", undefined, a.token);
      expect(res.status).toBe(200);
    }
    const over = await call("GET", "/api/game/balance", undefined, a.token);
    expect(over.status).toBe(429);
    expect(over.json?.error).toMatch(/Too many game requests/i);
    // Per-install buckets: the second install is unaffected.
    const other = await call("GET", "/api/game/balance", undefined, b.token);
    expect(other.status).toBe(200);
  });
});
