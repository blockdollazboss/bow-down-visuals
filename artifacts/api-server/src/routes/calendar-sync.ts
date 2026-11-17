/**
 * routes/calendar-sync.ts — Google Calendar connect for creators
 * (Stack 20 item 7, Google-only v1).
 *
 *   GET  /calendar-sync/status     auth: honest connect state machine
 *   POST /calendar-sync/connect    auth: returns the Google OAuth URL
 *                                  (calendar.events scope); when the
 *                                  OAuth client is unconfigured this
 *                                  answers 503 NOT_CONFIGURED — the FE
 *                                  shows "not available yet", never a
 *                                  broken connect button.
 *   GET  /calendar-sync/callback   OAuth return: exchange the code,
 *                                  store tokens ENCRYPTED (social-crypto),
 *                                  redirect back to the store dashboard.
 *   POST /calendar-sync/disconnect auth: wipe tokens, clear busy cache.
 *   POST /calendar-sync/reconcile  auth: run a reconcile pass for the
 *                                  caller's own calendar now (the same
 *                                  pass the job-poller runs on cadence).
 *
 * No credits are charged for any of this — credit-costs: ZERO.
 * Reconcile is poll-based; there is no webhook channel in v1.
 */
import { Router } from "express";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { publicApiLimiter } from "../lib/rate-limit";
import { logger } from "../lib/logger";
import {
  buildGoogleAuthUrl,
  disconnectConnection,
  getCalendarSyncConfig,
  getConnectStatus,
  reconcileCalendarSync,
  saveConnectionFromOAuth,
} from "../lib/calendar-sync";
import { getGoogleCalendarClient } from "../lib/google-calendar-client";

const router = Router();

/* OAuth state: HMAC-signed, single-use, 10-minute TTL. The signing key
   is the OAuth client secret itself (server-only), so a state token
   can never be forged client-side. */
const stateNonces = new Map<string, number>();
function stateSecret(): string {
  return getCalendarSyncConfig().clientSecret ?? "unconfigured";
}
function signState(userId: string): string {
  const nonce = randomBytes(16).toString("hex");
  stateNonces.set(nonce, Date.now() + 10 * 60_000);
  const payload = `${userId}.${nonce}`;
  const mac = createHmac("sha256", stateSecret()).update(payload).digest("hex");
  return `${payload}.${mac}`;
}
function verifyState(state: string, userIdHint?: string): string | null {
  const parts = state.split(".");
  if (parts.length !== 3) return null;
  const [userId, nonce, mac] = parts as [string, string, string];
  if (userIdHint && userId !== userIdHint) return null;
  const expected = createHmac("sha256", stateSecret()).update(`${userId}.${nonce}`).digest("hex");
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const exp = stateNonces.get(nonce);
  if (!exp || exp < Date.now()) return null;
  stateNonces.delete(nonce);
  return userId;
}

async function profileIdForUser(userId: string): Promise<string | null> {
  try {
    const r = await db.execute(sql`
      SELECT id FROM creator_profiles WHERE user_id = ${userId} LIMIT 1
    `);
    const row = r.rows[0] as Record<string, unknown> | undefined;
    return row ? String(row["id"]) : null;
  } catch {
    return null;
  }
}

router.get("/calendar-sync/status", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const status = await getConnectStatus(db, req.userId!);
    res.json({
      ...status,
      note: status.state === "unconfigured"
        ? "Google Calendar sync isn't available yet — the calendar connection isn't set up on this site."
        : "Bookings sync to your Google Calendar, and busy times on that calendar block booking slots here. Sync checks run on a regular poll — there can be a short delay, and new busy events block slots at the next check.",
    });
  } catch (err) {
    logger.error({ err }, "[calendar-sync] status failed");
    res.status(500).json({ error: "Could not load calendar sync status." });
  }
});

/* POST (not GET): auth here is Bearer-only, so the FE asks for the
   Google URL with its token and then navigates to it — the same
   shape as the Stripe Connect onboarding door. */
router.post("/calendar-sync/connect", requireAuth, publicApiLimiter, async (req, res) => {
  const cfg = getCalendarSyncConfig();
  if (!cfg.configured || !cfg.clientId || !cfg.redirectUri) {
    res.status(503).json({
      error: "NOT_CONFIGURED",
      message: "Google Calendar sync isn't available yet — the calendar connection isn't set up on this site.",
    });
    return;
  }
  const state = signState(req.userId!);
  res.json({ url: buildGoogleAuthUrl({ clientId: cfg.clientId, redirectUri: cfg.redirectUri, state }) });
});

router.get("/calendar-sync/callback", publicApiLimiter, async (req, res) => {
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const fail = (reason: string) => {
    logger.warn({ reason }, "[calendar-sync] callback failed");
    res.redirect("/store/dashboard?calendar=error");
  };
  const cfg = getCalendarSyncConfig();
  if (!cfg.configured || !cfg.clientId || !cfg.clientSecret || !cfg.redirectUri) {
    fail("unconfigured");
    return;
  }
  const userId = verifyState(state);
  if (!userId || !code) {
    fail("bad_state_or_code");
    return;
  }
  try {
    const tokens = await getGoogleCalendarClient().exchangeCode({
      code, clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: cfg.redirectUri,
    });
    const profileId = await profileIdForUser(userId);
    await saveConnectionFromOAuth(db, {
      userId,
      profileId,
      email: tokens.email,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresInSec: tokens.expiresInSec,
      scope: tokens.scope,
    });
    /* First busy pull happens on the next reconcile pass; the connect
       itself never pretends a sync already ran. */
    res.redirect("/store/dashboard?calendar=connected");
  } catch (err) {
    logger.error({ err }, "[calendar-sync] callback exchange failed");
    fail("exchange_failed");
  }
});

router.post("/calendar-sync/disconnect", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const done = await disconnectConnection(db, req.userId!);
    const status = await getConnectStatus(db, req.userId!);
    res.json({ ok: true, disconnected: done, ...status });
  } catch (err) {
    logger.error({ err }, "[calendar-sync] disconnect failed");
    res.status(500).json({ error: "Could not disconnect your calendar." });
  }
});

router.post("/calendar-sync/reconcile", requireAuth, publicApiLimiter, async (req, res) => {
  try {
    const result = await reconcileCalendarSync(db);
    const status = await getConnectStatus(db, req.userId!);
    res.json({ ok: true, reconcile: result, ...status });
  } catch (err) {
    logger.error({ err }, "[calendar-sync] reconcile failed");
    res.status(500).json({ error: "Could not run a calendar sync check." });
  }
});

export default router;
