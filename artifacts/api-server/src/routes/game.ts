/**
 * game.ts — Crownfall Run's real Visual Bucs layer over REST
 * (Stack D §7, owner-approved Nov 16, 2026). All money rules live
 * in lib/game-bucs; this file is the HTTP shape only.
 *
 *   POST /api/game/link-code     the game (no auth, per-IP
 *                                limiter) mints a 10-minute device
 *                                code bound to its install id.
 *   POST /api/game/link-redeem   the signed-in member enters the
 *                                code (the /link-game page) — the
 *                                redemption creates the install
 *                                credentials.
 *   POST /api/game/link-poll     the game polls code + install id;
 *                                on redemption it receives the
 *                                per-install token + signing
 *                                secret EXACTLY ONCE.
 *   POST /api/game/link-revoke   token-authenticated unlink from
 *                                the game.
 *   POST /api/game/run-receipt   token + HMAC-verified run receipt
 *                                (milestone ids only — the server
 *                                computes the reward, capped per
 *                                run and by the shared weekly
 *                                quest pool).
 *   POST /api/game/purchase      token-authenticated shelf buy
 *                                (item id + optional run id —
 *                                server price table; returns the
 *                                signed grant; a run id makes
 *                                Second Wind max-1-per-run
 *                                server-side).
 *   GET  /api/game/balance       token-authenticated balance +
 *                                owned items + pool state.
 *   GET  /api/game/my-links      the member's linked installs
 *                                (Settings card).
 *   POST /api/game/my-links/:id/revoke
 *                                the member unlinks an install
 *                                from the site side.
 *   GET  /api/game/my-pool       the member's shared weekly
 *                                quest-pool view (cap / spent /
 *                                remaining + the New York week
 *                                it belongs to) — the member-
 *                                session rail for the pool state
 *                                the install-token balance door
 *                                already serves the game.
 *
 * The game doors authenticate with the install token (Bearer) —
 * never a session, never a password. The web doors ride
 * requireAuth like every other member surface.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth } from "../middlewares/require-auth";
import {
  publicApiLimiter,
  gameLinkCodeLimiter,
  gameLinkPollLimiter,
  gameTokenLimiter,
} from "../lib/rate-limit";
import { logger } from "../lib/logger";
import { dbQuestPoolStore, getQuestPoolView } from "../lib/quest-pool";
import {
  authenticateGameToken,
  createGameLinkCode,
  dbGameBucsStore,
  gameBucsLayerEnabled,
  getGameBalanceView,
  pollGameLinkCode,
  purchaseGameItem,
  redeemGameLinkCode,
  submitGameReceipt,
  summarizeGameLink,
  type GameLinkRow,
} from "../lib/game-bucs";

const router = Router();

/* ── Shared shapes ──────────────────────────────────────────────── */

const installIdSchema = z.string().trim().min(1).max(128);
const linkCodeSchema = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().min(4).max(16));

function bearerToken(req: Request): string | null {
  const header = req.headers["authorization"];
  if (typeof header !== "string") return null;
  if (!header.toLowerCase().startsWith("bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

/** Token-authenticate a game door; answers 401 itself and returns
 *  null when the install has no live credential. */
async function requireGameLink(req: Request, res: Response): Promise<GameLinkRow | null> {
  const token = bearerToken(req);
  if (!token) {
    res.status(401).json({ error: "This install isn't linked. Link it from the game's menu first." });
    return null;
  }
  const link = await authenticateGameToken(dbGameBucsStore, token);
  if (!link) {
    res.status(401).json({ error: "This install isn't linked. Link it from the game's menu first." });
    return null;
  }
  return link;
}

const LAYER_DISABLED_BODY = {
  error: "The Crownfall Run Bucs layer is off right now. The game still plays — rewards and the Bucs shelf will be back when it returns.",
  code: "GAME_LAYER_DISABLED",
} as const;

/* ── The link flow ──────────────────────────────────────────────── */

const linkCodeBody = z.object({ installId: installIdSchema });

router.post("/game/link-code", gameLinkCodeLimiter, async (req: Request, res: Response) => {
  const parsed = linkCodeBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "A valid install id is required." });
    return;
  }
  const result = await createGameLinkCode(dbGameBucsStore, parsed.data.installId);
  if (!result.ok) {
    res.status(500).json({ error: "A link code couldn't be made. Try again." });
    return;
  }
  res.json({ code: result.code, expiresAt: result.expiresAt.toISOString() });
});

const linkRedeemBody = z.object({ code: linkCodeSchema });

router.post("/game/link-redeem", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = linkRedeemBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter the code from your game.", code: "BAD_CODE" });
    return;
  }
  const result = await redeemGameLinkCode(dbGameBucsStore, parsed.data.code, req.userId!);
  if (!result.ok) {
    const bodies = {
      unknown: { status: 404, error: "That code doesn't match a waiting game. Check it and try again.", code: "CODE_UNKNOWN" },
      expired: { status: 410, error: "That code has expired. Ask the game for a fresh one.", code: "CODE_EXPIRED" },
      used: { status: 409, error: "That code was already used. Ask the game for a fresh one.", code: "CODE_USED" },
      error: { status: 500, error: "The link couldn't be finished. Try again.", code: "LINK_ERROR" },
    } as const;
    const body = bodies[result.reason];
    res.status(body.status).json({ error: body.error, code: body.code });
    return;
  }
  res.json({ ok: true });
});

const linkPollBody = z.object({ code: linkCodeSchema, installId: installIdSchema });

router.post("/game/link-poll", gameLinkPollLimiter, async (req: Request, res: Response) => {
  const parsed = linkPollBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "A code and install id are required." });
    return;
  }
  try {
    const result = await pollGameLinkCode(dbGameBucsStore, parsed.data.code, parsed.data.installId);
    if (result.status === "linked") {
      res.json({ status: "linked", token: result.token, signingSecret: result.signingSecret });
      return;
    }
    res.json({ status: result.status });
  } catch (err) {
    logger.error({ err }, "[game-bucs] link poll failed");
    res.status(500).json({ error: "The link check failed. The game will keep trying." });
  }
});

router.post("/game/link-revoke", gameTokenLimiter, async (req: Request, res: Response) => {
  try {
    const link = await requireGameLink(req, res);
    if (!link) return;
    await dbGameBucsStore.revokeLink(link.id, new Date());
    logger.info({ userId: link.userId, linkId: link.id }, "[game-bucs] install unlinked from the game");
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err }, "[game-bucs] link revoke failed");
    res.status(500).json({ error: "The unlink couldn't be finished. Try again." });
  }
});

/* ── Run receipts ───────────────────────────────────────────────── */

router.post("/game/run-receipt", gameTokenLimiter, async (req: Request, res: Response) => {
  try {
    const link = await requireGameLink(req, res);
    if (!link) return;
    const signatureHeader = req.headers["x-game-signature"];
    const signature = typeof signatureHeader === "string" ? signatureHeader : "";
    const result = await submitGameReceipt(dbGameBucsStore, dbQuestPoolStore, {
      link,
      rawBody: req.body,
      signature,
      layerEnabled: gameBucsLayerEnabled(),
    });
    if (!result.ok) {
      switch (result.reason) {
        case "disabled":
          res.status(503).json(LAYER_DISABLED_BODY);
          return;
        case "amount-fields":
          res.status(400).json({
            error: "Receipts carry milestone ids only — the server computes every amount.",
            code: "AMOUNT_FIELDS_REFUSED",
          });
          return;
        case "malformed":
          res.status(400).json({ error: "That receipt couldn't be read.", code: "RECEIPT_MALFORMED" });
          return;
        case "bounds":
          res.status(422).json({ error: "That receipt claims more than the game allows.", code: "RECEIPT_OUT_OF_BOUNDS" });
          return;
        case "signature":
          res.status(401).json({ error: "That receipt's signature doesn't check out.", code: "BAD_SIGNATURE" });
          return;
        case "stale":
          res.status(400).json({ error: "That run is too old to claim — banked runs expire after 7 days.", code: "RECEIPT_STALE" });
          return;
        default:
          res.status(500).json({ error: "The run couldn't be settled. The game can safely send it again." });
          return;
      }
    }
    res.json({
      creditedVb: result.creditedVb,
      balanceVb: result.balanceVb,
      poolRemainingVb: result.poolRemainingVb,
      replayed: result.replayed,
    });
  } catch (err) {
    logger.error({ err }, "[game-bucs] run receipt route failed");
    res.status(500).json({ error: "The run couldn't be settled. The game can safely send it again." });
  }
});

/* ── The second shelf ───────────────────────────────────────────── */

router.post("/game/purchase", gameTokenLimiter, async (req: Request, res: Response) => {
  try {
    const link = await requireGameLink(req, res);
    if (!link) return;
    const result = await purchaseGameItem(dbGameBucsStore, {
      link,
      rawBody: req.body,
      layerEnabled: gameBucsLayerEnabled(),
    });
    if (!result.ok) {
      switch (result.reason) {
        case "disabled":
          res.status(503).json(LAYER_DISABLED_BODY);
          return;
        case "amount-fields":
          res.status(400).json({
            error: "Purchases carry an item id only — the server holds every price.",
            code: "AMOUNT_FIELDS_REFUSED",
          });
          return;
        case "malformed":
          res.status(400).json({ error: "That purchase couldn't be read.", code: "PURCHASE_MALFORMED" });
          return;
        case "unknown-item":
          res.status(404).json({ error: "That item isn't on the shelf.", code: "UNKNOWN_ITEM" });
          return;
        case "already-owned":
          res.status(409).json({ error: "Already owned — it is on the account for good.", code: "ALREADY_OWNED" });
          return;
        case "second-wind-run-used":
          res.status(409).json({ error: "Second Wind is already yours for this run — one per run.", code: "SECOND_WIND_RUN_USED" });
          return;
        case "insufficient":
          res.status(402).json({ error: "Not enough Visual Bucs for that item.", code: "INSUFFICIENT_BUCS" });
          return;
        case "credits-disabled":
          res.status(403).json({ error: "Spending is paused right now.", code: "SPENDING_PAUSED" });
          return;
        default:
          res.status(500).json({ error: "The purchase couldn't be finished. Nothing was charged." });
          return;
      }
    }
    res.json({
      itemId: result.itemId,
      priceVb: result.priceVb,
      balanceVb: result.balanceVb,
      grant: result.grant,
      signature: result.signature,
    });
  } catch (err) {
    logger.error({ err }, "[game-bucs] purchase route failed");
    res.status(500).json({ error: "The purchase couldn't be finished. Nothing was charged." });
  }
});

/* ── Balance + ownership ────────────────────────────────────────── */

router.get("/game/balance", gameTokenLimiter, async (req: Request, res: Response) => {
  try {
    const link = await requireGameLink(req, res);
    if (!link) return;
    const view = await getGameBalanceView(dbGameBucsStore, dbQuestPoolStore, link);
    res.json({
      balanceVb: view.balanceVb,
      ownedItems: view.ownedItems.map((o) => ({
        itemId: o.itemId,
        label: o.label,
        purchasedAt: o.purchasedAt.toISOString(),
      })),
      secondWindPurchases: view.secondWindPurchases,
      pool: view.pool,
    });
  } catch (err) {
    logger.error({ err }, "[game-bucs] balance route failed");
    res.status(500).json({ error: "The balance couldn't be read. Try again." });
  }
});

/* ── The member's own links (Settings) ──────────────────────────── */

router.get("/game/my-links", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  try {
    const links = await dbGameBucsStore.listLinksForUser(req.userId!);
    res.json({ links: links.map(summarizeGameLink) });
  } catch (err) {
    logger.error({ err, userId: req.userId }, "[game-bucs] my-links read failed");
    res.status(500).json({ error: "Your linked installs couldn't be loaded. Try again." });
  }
});

/* ── The member's quest-pool view (the World desk's rail) ──────── */

/* The pool state behind a member session: until this door the
 * pool's remainder was readable only through the install-token
 * balance door, so the World's Game Link desk could show the
 * member's own credits but never the pool remainder. The numbers
 * are the ONE shared computation (lib/quest-pool
 * getQuestPoolView — the same view the balance door's pool block
 * rides), and the response carries the New York weekStart the
 * numbers belong to so the desk frames its own week lines on the
 * server's week, never a locally re-anchored one. Read-only: no
 * cap, reward, or price moves here. */
router.get("/game/my-pool", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  try {
    const view = await getQuestPoolView(dbQuestPoolStore, req.userId!, new Date());
    res.json({
      capVb: view.capVb,
      spentVb: view.spentVb,
      remainingVb: view.remainingVb,
      weekStart: view.weekStart,
    });
  } catch (err) {
    logger.error({ err, userId: req.userId }, "[game-bucs] my-pool read failed");
    res.status(500).json({ error: "This week's quest pool couldn't be loaded. Try again." });
  }
});

const myLinkRevokeParams = z.object({ id: z.string().uuid() });

router.post("/game/my-links/:id/revoke", requireAuth, publicApiLimiter, async (req: Request, res: Response) => {
  const parsed = myLinkRevokeParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "That install id couldn't be read." });
    return;
  }
  try {
    const link = await dbGameBucsStore.findLinkById(parsed.data.id);
    if (!link || link.userId !== req.userId) {
      res.status(404).json({ error: "That linked install isn't on this account." });
      return;
    }
    await dbGameBucsStore.revokeLink(link.id, new Date());
    logger.info({ userId: req.userId, linkId: link.id }, "[game-bucs] install unlinked from the site");
    res.json({ ok: true });
  } catch (err) {
    logger.error({ err, userId: req.userId }, "[game-bucs] my-links revoke failed");
    res.status(500).json({ error: "The unlink couldn't be finished. Try again." });
  }
});

export default router;
