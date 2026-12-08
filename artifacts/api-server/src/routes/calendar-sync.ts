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
 *                                  redirect back to the store dashboard —
 *                                  or to /world when the signed state
 *                                  carries the World return (B-13).
 *   POST /calendar-sync/disconnect auth: wipe tokens, clear busy cache.
 *   POST /calendar-sync/reconcile  auth: run a reconcile pass for the
 *                                  caller's own calendar now (the same
 *                                  pass the job-poller runs on cadence).
 *   POST /calendar-sync/webhook    NO auth (Google calls it): the v2
 *                                  watch-channel doorbell. Verified by
 *                                  channel id + token hash inside the
 *                                  handler — a verified doorbell runs
 *                                  the v1 incremental sync for that
 *                                  creator; anything unverified syncs
 *                                  nothing. Notifications carry no
 *                                  event data.
 *
 * No credits are charged for any of this — credit-costs: ZERO.
 * v2: a watch channel rings the doorbell so busy times update right
 * away; the poll reconcile keeps running as the fallback for absent
 * or expired channels.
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
  ensureWatchChannel,
  getCalendarSyncConfig,
  getConnectStatus,
  handleCalendarNotification,
  reconcileCalendarSync,
  saveConnectionFromOAuth,
} from "../lib/calendar-sync";
import { getGoogleCalendarClient } from "../lib/google-calendar-client";
import {
  oauthLandingPath,
  resolveOAuthReturnTarget,
  type OAuthReturnTarget,
} from "../lib/oauth-return";

const router = Router();

/* OAuth state: HMAC-signed, single-use, 10-minute TTL. The signing key
   is the OAuth client secret itself (server-only), so a state token
   can never be forged client-side.
   B-13: the signed payload also carries the return flag — "w" when
   the connect started in the World (the callback then lands on
   /world), "s" for the store dashboard (today's landing). The flag
   lives INSIDE the MAC, so a tampered state can never steer the
   redirect; the landing itself is re-checked against the allowlist
   (lib/oauth-return) at redirect time. Legacy 3-part states minted
   before this change verify as store-dashboard returns. */
const stateNonces = new Map<string, number>();
function stateSecret(): string {
  /* SOLVE-EVERYTHING Stack 2 (hole-hunt): the HMAC key must never fall
     back to a public literal. The old `?? "unconfigured"` meant that
     on a deployment missing the client secret, OAuth state tokens
     were signed with a key anyone can read in the source — forgeable
     by anyone. Both callers (connect, callback) already refuse when
     the OAuth client is unconfigured, so this throw is unreachable in
     the guarded flow; it exists so no future caller can silently sign
     or verify with a known key. Fail closed, always. */
  const secret = getCalendarSyncConfig().clientSecret;
  if (!secret) {
    throw new Error(
      "calendar-sync OAuth state signing requires the configured client secret",
    );
  }
  return secret;
}
function signState(userId: string, returnTarget?: OAuthReturnTarget | null): string {
  const nonce = randomBytes(16).toString("hex");
  stateNonces.set(nonce, Date.now() + 10 * 60_000);
  const payload = `${userId}.${nonce}.${returnTarget === "/world" ? "w" : "s"}`;
  const mac = createHmac("sha256", stateSecret()).update(payload).digest("hex");
  return `${payload}.${mac}`;
}
interface VerifiedState {
  userId: string;
  returnTarget: OAuthReturnTarget | null;
}
function verifyStateFull(state: string, userIdHint?: string): VerifiedState | null {
  const parts = state.split(".");
  let userId: string, nonce: string, mac: string, flag: string | undefined;
  if (parts.length === 3) {
    [userId, nonce, mac] = parts as [string, string, string];
  } else if (parts.length === 4) {
    [userId, nonce, flag, mac] = parts as [string, string, string, string];
    if (flag !== "w" && flag !== "s") return null;
  } else {
    return null;
  }
  if (userIdHint && userId !== userIdHint) return null;
  const payload = flag === undefined ? `${userId}.${nonce}` : `${userId}.${nonce}.${flag}`;
  const expected = createHmac("sha256", stateSecret()).update(payload).digest("hex");
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const exp = stateNonces.get(nonce);
  if (!exp || exp < Date.now()) return null;
  stateNonces.delete(nonce);
  return { userId, returnTarget: flag === "w" ? "/world" : null };
}
function verifyState(state: string, userIdHint?: string): string | null {
  return verifyStateFull(state, userIdHint)?.userId ?? null;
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
        : status.reconcileMode === "webhook"
          ? "Bookings sync to your Google Calendar, and busy times on that calendar block booking slots here. Updates arrive right away when your calendar changes, and regular sync checks still run as a backup."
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
  /* B-13: a connect started in the World (the CalendarSyncDesk
     sends { from: "world" }) carries the allowlisted /world return
     inside the signed state; the 2D card sends no marker and its
     flow is byte-identical to before. The marker is resolved
     through the allowlist here — it is never a redirect target
     taken from the request. */
  const body = (req.body ?? {}) as Record<string, unknown>;
  const returnTarget = resolveOAuthReturnTarget(body["from"] ?? req.query["from"]);
  const state = signState(req.userId!, returnTarget);
  res.json({ url: buildGoogleAuthUrl({ clientId: cfg.clientId, redirectUri: cfg.redirectUri, state }) });
});

router.get("/calendar-sync/callback", publicApiLimiter, async (req, res) => {
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";
  /* B-13: the landing comes ONLY from the verified signed state,
     re-checked against the allowlist — a forged/tampered state
     verifies as nothing and falls back to the store dashboard,
     and no query param on this callback can steer the redirect.
     Failures known only after verification (exchange) keep the
     state's landing with the same ?calendar=error signalling. */
  const fail = (reason: string, returnTarget?: OAuthReturnTarget | null) => {
    logger.warn({ reason }, "[calendar-sync] callback failed");
    res.redirect(`${oauthLandingPath(returnTarget, "/store/dashboard")}?calendar=error`);
  };
  const cfg = getCalendarSyncConfig();
  if (!cfg.configured || !cfg.clientId || !cfg.clientSecret || !cfg.redirectUri) {
    fail("unconfigured");
    return;
  }
  const verified = verifyStateFull(state);
  if (!verified || !code) {
    fail("bad_state_or_code", verified?.returnTarget);
    return;
  }
  const userId = verified.userId;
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
    /* v2: register the watch channel now so updates ring the
       doorbell right away. Best-effort — if registration fails the
       connection still stands and the reconcile sweep retries on
       its cadence; the connect itself never pretends a sync or a
       channel already ran when it didn't. */
    await ensureWatchChannel(db, userId).catch(() => null);
    /* First busy pull happens on the next reconcile pass; the connect
       itself never pretends a sync already ran. */
    res.redirect(`${oauthLandingPath(verified.returnTarget, "/store/dashboard")}?calendar=connected`);
  } catch (err) {
    logger.error({ err }, "[calendar-sync] callback exchange failed");
    fail("exchange_failed", verified.returnTarget);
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

/* The v2 doorbell. Google POSTs here with an EMPTY body — all the
   signal is in the X-Goog-* headers. Verification (channel id +
   token hash + resource id) happens in the handler; unverified
   notifications sync nothing. Status mapping: Google retries on
   5xx, so recorded sync failures still ack 200 (the failure lives
   on the connection, visible in the status surface); only
   "this channel/token is not ours" (404/401) and "the feature is
   not configured here" (503 NOT_CONFIGURED) are non-200. */
router.post("/calendar-sync/webhook", publicApiLimiter, async (req, res) => {
  try {
    const outcome = await handleCalendarNotification(db, {
      channelId: req.header("x-goog-channel-id"),
      channelToken: req.header("x-goog-channel-token"),
      resourceId: req.header("x-goog-resource-id"),
      resourceState: req.header("x-goog-resource-state"),
    });
    switch (outcome.status) {
      case "not_configured":
        res.status(503).json({ error: "NOT_CONFIGURED", message: "Calendar sync isn't available yet — the calendar connection isn't set up on this site." });
        return;
      case "absent":
        res.status(503).json({ error: "NOT_AVAILABLE", message: "Calendar sync isn't available yet." });
        return;
      case "unknown_channel":
        res.status(404).json({ error: "UNKNOWN_CHANNEL" });
        return;
      case "bad_token":
        res.status(401).json({ error: "BAD_TOKEN" });
        return;
      case "failed":
        res.json({ ok: false, outcome: outcome.status });
        return;
      default:
        res.json({ ok: true, outcome: outcome.status });
        return;
    }
  } catch (err) {
    logger.error({ err }, "[calendar-sync] webhook handler failed");
    res.status(500).json({ error: "Could not process the calendar update." });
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
