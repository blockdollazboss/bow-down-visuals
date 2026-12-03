import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { eq, and, desc, sql, gt, lt, or, inArray, ilike, isNull, lte } from "drizzle-orm";
import {
  db,
  socialAccountsTable,
  storiesTable,
  storyHighlightsTable,
  postsTable,
  postReplyDraftsTable,
  postAssistResultsTable,
  POST_REPLY_DRAFT_TONES,
  reactionsTable,
  savesTable,
  pollOptionsTable,
  pollVotesTable,
  creatorProfilesTable,
  followsTable,
  notificationsTable,
  profileTracksTable,
  profileVideosTable,
  likesTable,
  playEventsTable,
  closeFriendsTable,
  conversationsTable,
  messagesTable,
  fanTiersTable,
  fanMembersTable,
  contentWarningPreferencesTable,
  CONTENT_WARNING_LABELS,
  normalizeContentWarnings,
  type Attachment,
} from "@workspace/db";
import { requireAuth } from "../middlewares/require-auth";
import { getOpenAI, getTextModel, LOW_REASONING_PARAMS } from "../lib/ai-clients";
import { chargeCredits, refundCredits, buildChargeIdempotencyKey, voidChargeIdempotencyKey, getCreditBalance, OutOfCreditsError, LedgerWriteError } from "../lib/credits";
import { notifyUserEvent, type UserEventInput } from "../lib/push-events";
import { getSupabaseAdmin, addCreditsToProfile } from "../lib/supabase-admin";
import { encryptToken, decryptToken, isSocialTokenKeyConfigured } from "../lib/social-crypto";
import { refreshSupabaseStorageUrl, refreshSupabaseStorageUrlsDeep, isStorageRef } from "../lib/objectStorage";
import { mirrorExternalMediaUrl } from "../lib/mirrorMedia";
import { queueKeywordComment } from "../lib/keyword-automations";
import { isMissingSchemaError } from "../lib/pg-errors";
import { resolveCreatorTier } from "../middlewares/require-tier";
import { isAdminUserId } from "../lib/admin";
import { postingGate } from "../lib/moderation-enforcement";
import {
  fundingFor,
  getAiBoostState,
  refundAiBoost,
  tryConsumeAiBoost,
  type AiBoostState,
} from "../lib/ai-boosts";

/* Mirror-on-save (2026-10-13 law): post attachments, story media and
   highlight covers are re-hosted into permanent storage at save time.
   Attachment media fields are url/thumb/artwork/image; the url kind
   follows the attachment kind (track → audio, watch → video, else image). */
const ATTACHMENT_URL_KIND: Record<string, "image" | "video" | "audio"> = {
  track: "audio",
  watch: "video",
};

async function mirrorAttachments<T extends Record<string, unknown>>(atts: T[], ownerKey: string): Promise<T[]> {
  return Promise.all(
    atts.map(async (att) => {
      const out: Record<string, unknown> = { ...att };
      const kind = ATTACHMENT_URL_KIND[String(att["kind"] ?? "")] ?? "image";
      if (typeof out["url"] === "string") {
        out["url"] = (await mirrorExternalMediaUrl(out["url"], { kind, ownerKey })) ?? out["url"];
      }
      for (const f of ["thumb", "artwork", "image"] as const) {
        if (typeof out[f] === "string") {
          out[f] = (await mirrorExternalMediaUrl(out[f] as string, { kind: "image", ownerKey })) ?? out[f];
        }
      }
      return out as T;
    }),
  );
}
import {
  buildAuthUrl,
  buildFacebookAuthUrl,
  exchangeCodeForLongLivedToken,
  exchangeFacebookCodeForLongLivedToken,
  fetchInstagramProfile,
  listPages,
  publishReelToInstagram,
  publishVideoToPage,
  MetaApiError,
  type FacebookOAuthConfig,
  type MetaOAuthConfig,
  type PageConnection,
} from "../lib/social-meta";
import {
  claimPublishAttempt,
  createDrizzleAttemptStore,
  type PublishAttemptResult,
} from "../lib/social-idempotency";
import {
  buildTikTokAuthUrl,
  exchangeCodeForTikTokTokens,
  refreshTikTokTokens,
  fetchTikTokUserInfo,
  uploadDraftToTikTok,
  downloadVideoBytes,
  TikTokApiError,
} from "../lib/social-tiktok";
import {
  buildXAuthUrl,
  generateCodeVerifier,
  codeChallengeS256,
  exchangeCodeForXTokens,
  refreshXTokens,
  fetchXUserInfo,
  publishToX,
  downloadMediaBytes,
  TWEET_MAX_CHARS,
  XApiError,
  type XMediaCategory,
} from "../lib/social-x";
import {
  tiktokOAuthConfig as tiktokConfig,
  xOAuthConfig as xConfig,
} from "../lib/social-oauth-config";
import { logger } from "../lib/logger";
import {
  audienceVisible,
  circleAuthorIdsFor,
  evaluateMemberPost,
  buildMemberPostLock,
  type AudienceContext,
  type MemberPostLock,
} from "../lib/close-friends";
import { orderFanTiers } from "../lib/fan-tier-gate";
import { contentCoverFor } from "../lib/content-warnings";
import { affinityScore, forYouScore, whyReason } from "../lib/for-you";
import { deriveCoPostState, isCoPostVisibleInFeed } from "../lib/co-posts";
import { loadCoPostsGuarded, coAuthorSummaries, fetchProfilesById } from "../lib/co-posts-db";
import { verifyAccessToken } from "../lib/live-ws";
import { ALT_TEXT_MAX_CHARS, sanitizeAttachmentAlts } from "../lib/alt-text";
import {
  oauthLandingPath,
  resolveOAuthReturnTarget,
  type OAuthReturnTarget,
} from "../lib/oauth-return";
import { resolveSiteOrigin } from "../lib/site-origin";

/* D4-05: OAuth redirect URIs and callback landings resolve through
   the shared site-origin helper (lib/site-origin) — an explicitly
   configured redirect URI wins, else the URI is derived from this
   deployment's own origin. There is NO production default: when no
   origin can be determined the flow fails with the house
   not-configured shape rather than silently targeting production. */
function derivedRedirectUri(req: Request | undefined, path: string): string | null {
  const origin = resolveSiteOrigin(req);
  return origin ? `${origin}${path}` : null;
}

function callbackSiteOrigin(req: Request, redirectEnv: string | undefined): string | null {
  if (redirectEnv) {
    try {
      return new URL(redirectEnv).origin;
    } catch { /* fall through to the resolved origin */ }
  }
  return resolveSiteOrigin(req);
}

/* ── Instagram auto-post MVP ─────────────────────────────────────────────
   GET  /social/instagram/auth-url   (authed)  → Meta OAuth authorize URL
   GET  /social/instagram/callback  (public)  → OAuth callback, stores account
   GET  /social/accounts            (authed)  → connected accounts (no tokens)
   DELETE /social/accounts/:id      (authed)  → disconnect
   POST /social/instagram/publish   (authed)  → 2 credits → publish reel

   Tokens are AES-256-GCM encrypted at rest (SOCIAL_TOKEN_KEY, fail closed).
   Publishing costs 2 credits, deducted BEFORE the Meta call and refunded
   when Meta fails — same pre-check + deduct + record pattern as chat and
   hook-studio. */

const router = Router();

/* 2 credits per Instagram post — env-overridable without a deploy. The Meta
   API itself is free, so this is pure margin at ~$1.00 retail per post. */
const INSTAGRAM_POST_CREDITS = Number(process.env["INSTAGRAM_POST_CREDITS"]) || 100;
const FACEBOOK_POST_CREDITS = Number(process.env["FACEBOOK_POST_CREDITS"]) || 100;

function metaConfig(req?: Request): MetaOAuthConfig {
  /* Instagram Login credentials: the Instagram app ID/secret from the Meta
     app's Instagram product (API setup with Instagram login) — NOT the
     Facebook app ID (META_APP_ID), which belongs to the legacy flow. */
  const appId = process.env["INSTAGRAM_APP_ID"] ?? "";
  const appSecret = process.env["INSTAGRAM_APP_SECRET"] ?? "";
  const redirectUri =
    process.env["META_REDIRECT_URI"] ??
    derivedRedirectUri(req, "/api/social/instagram/callback") ??
    "";
  if (!appId || !appSecret || !redirectUri) {
    throw new MetaApiError("Instagram auto-post isn't configured yet.");
  }
  return { appId, appSecret, redirectUri };
}

/* Facebook Pages uses the Facebook app ID/secret (META_APP_ID /
   META_APP_SECRET) -- a different product on the same Meta app than the
   Instagram credentials metaConfig() reads. Never derive this from
   metaConfig(): the Instagram Login token can't hit graph.facebook.com. */
function facebookConfig(req?: Request): FacebookOAuthConfig {
  const appId = process.env["META_APP_ID"] ?? "";
  const appSecret = process.env["META_APP_SECRET"] ?? "";
  const redirectUri =
    process.env["META_FACEBOOK_REDIRECT_URI"] ??
    derivedRedirectUri(req, "/api/social/facebook/callback") ??
    "";
  if (!appId || !appSecret || !redirectUri) {
    throw new MetaApiError("Facebook auto-post isn't configured yet.");
  }
  return { appId, appSecret, redirectUri };
}

/* OAuth `state` bound to the user, kept in memory with a 10-minute TTL.
   (Matches the codebase's in-memory job stores; a deploy invalidates
   in-flight logins, which is acceptable — the user just reconnects.)
   Shared by the Instagram and TikTok callbacks; the platform is checked on
   consume so a state minted for one platform can't be replayed on the other. */
type LoginPlatform = "instagram" | "tiktok" | "facebook" | "x";
interface PendingLogin {
  userId: string;
  platform: LoginPlatform;
  expiresAt: number;
  /* X OAuth2 requires PKCE: the verifier minted with the auth URL is
     kept server-side, bound to the state, and sent at code exchange. */
  codeVerifier?: string;
  /* B-13: the allowlisted OAuth return target, bound server-side to
     this state at mint time (lib/oauth-return). "/world" only when
     the connect started in the World; the callbacks land there
     instead of /settings. Never read from the callback request. */
  returnTarget?: OAuthReturnTarget | null;
}
const pendingLogins = new Map<string, PendingLogin>();
const STATE_TTL_MS = 10 * 60 * 1000;

function createLoginState(
  userId: string,
  platform: LoginPlatform,
  codeVerifier?: string,
  returnTarget?: OAuthReturnTarget | null,
): string {
  const state = randomBytes(24).toString("hex");
  pendingLogins.set(state, { userId, platform, expiresAt: Date.now() + STATE_TTL_MS, codeVerifier, returnTarget: returnTarget ?? null });
  if (pendingLogins.size > 1000) {
    const now = Date.now();
    for (const [k, v] of pendingLogins) if (v.expiresAt < now) pendingLogins.delete(k);
  }
  return state;
}

function consumeLoginEntry(state: string, platform: LoginPlatform): PendingLogin | null {
  const entry = pendingLogins.get(state);
  pendingLogins.delete(state);
  if (!entry || entry.expiresAt < Date.now() || entry.platform !== platform) return null;
  return entry;
}

function consumeLoginState(state: string, platform: LoginPlatform): string | null {
  return consumeLoginEntry(state, platform)?.userId ?? null;
}

/* B-13: a social callback's full landing URL — /world only when the
   consumed login state carries the allowlisted World return, else
   today's /settings, with the caller's exact ?social=… signalling
   preserved either way. oauthLandingPath re-validates the target,
   so a state entry can never become an open redirect. */
function socialCallbackUrl(
  siteOrigin: string,
  returnTarget: OAuthReturnTarget | null | undefined,
  query: string,
): string {
  return `${siteOrigin}${oauthLandingPath(returnTarget, "/settings")}?${query}`;
}

function maskUsername(username: string | null): string | null {
  if (!username) return null;
  if (username.length <= 4) return `${username[0] ?? ""}•••`;
  return `${username.slice(0, 3)}•••${username.slice(-1)}`;
}

/* Stores one platform='facebook' row per Page (delete-then-insert keeps
   reconnects idempotent without depending on the partial unique index).
   Page tokens minted from a long-lived user token effectively never expire,
   so token_expires_at stays NULL — a dead token surfaces as Meta code 190
   at publish time, which tells the user to reconnect. */
async function upsertFacebookPages(
  userId: string,
  pages: PageConnection[],
  log: typeof logger,
): Promise<number> {
  let stored = 0;
  for (const page of pages) {
    const encrypted = encryptToken(page.pageAccessToken); // fail closed when SOCIAL_TOKEN_KEY unset
    await db
      .delete(socialAccountsTable)
      .where(
        and(
          eq(socialAccountsTable.user_id, userId),
          eq(socialAccountsTable.platform, "facebook"),
          eq(socialAccountsTable.page_id, page.pageId),
        ),
      );
    await db.insert(socialAccountsTable).values({
      user_id: userId,
      platform: "facebook",
      ig_user_id: null,
      username: page.pageName,
      page_id: page.pageId,
      page_name: page.pageName,
      access_token_encrypted: encrypted,
      token_expires_at: null,
    });
    stored++;
  }
  log.info({ userId, stored }, "[social] Facebook Pages connected");
  return stored;
}

/* ── 1. OAuth authorize URL ───────────────────────────────────────────── */
router.get("/social/instagram/auth-url", requireAuth, (_req: Request, res: Response) => {
  try {
    const cfg = metaConfig(_req);
    if (!isSocialTokenKeyConfigured()) {
      res.status(503).json({
        error: "not_configured",
        message: "Instagram auto-post isn't configured yet.",
      });
      return;
    }
    const state = createLoginState(_req.userId!, "instagram", undefined, resolveOAuthReturnTarget(_req.query["from"]));
    res.json({ authUrl: buildAuthUrl(cfg, state) });
  } catch (err) {
    const message = err instanceof MetaApiError ? err.userMessage : "Instagram auto-post isn't configured yet.";
    res.status(503).json({ error: "not_configured", message });
  }
});

/* ── 2. OAuth callback (public — validates `state`) ───────────────────── */
router.get("/social/instagram/callback", async (req: Request, res: Response) => {
  const siteOrigin = callbackSiteOrigin(req, process.env["META_REDIRECT_URI"]);
  if (!siteOrigin) {
    res.status(503).json({ error: "not_configured", message: "Instagram auto-post isn't configured yet." });
    return;
  }
  const fail = (reason: string, returnTarget?: OAuthReturnTarget | null) =>
    res.redirect(socialCallbackUrl(siteOrigin, returnTarget, `social=error&reason=${encodeURIComponent(reason)}`));

  const { code, state } = req.query as { code?: string; state?: string };
  if (typeof code !== "string" || typeof state !== "string") return fail("missing_params");
  const entry = consumeLoginEntry(state, "instagram");
  const userId = entry?.userId ?? null;
  if (!userId) return fail("bad_state");
  const igReturn = entry!.returnTarget;

  try {
    const cfg = metaConfig(req);
    const { accessToken, expiresInSec, igUserId } = await exchangeCodeForLongLivedToken(cfg, code);
    const profile = await fetchInstagramProfile(accessToken).catch(() => ({ igUserId, username: "" }));
    const username = profile.username || "";
    const encrypted = encryptToken(accessToken); // fail closed when SOCIAL_TOKEN_KEY unset
    const expiresAt = new Date(Date.now() + expiresInSec * 1000);

    await db
      .insert(socialAccountsTable)
      .values({
        user_id: userId,
        platform: "instagram",
        ig_user_id: igUserId,
        provider_user_id: igUserId,
        username: username || null,
        page_id: null,
        access_token_encrypted: encrypted,
        token_expires_at: expiresAt,
      })
      .onConflictDoUpdate({
        target: [socialAccountsTable.user_id, socialAccountsTable.platform, socialAccountsTable.ig_user_id],
        set: {
          provider_user_id: igUserId,
          username: username || null,
          page_id: null,
          access_token_encrypted: encrypted,
          token_expires_at: expiresAt,
          updated_at: new Date(),
        },
      });

    logger.info({ userId, igUserId }, "[social] Instagram account connected");
    res.redirect(socialCallbackUrl(siteOrigin, igReturn, "social=instagram_connected"));
  } catch (err) {
    const message = err instanceof MetaApiError ? err.userMessage : "Instagram connection failed. Try again.";
    logger.warn({ err: message }, "[social] Instagram OAuth callback failed");
    fail("oauth_failed", igReturn);
  }
});

router.get("/social/facebook/auth-url", requireAuth, (_req: Request, res: Response) => {
  try {
    const cfg = facebookConfig(_req);
    if (!isSocialTokenKeyConfigured()) {
      res.status(503).json({
        error: "not_configured",
        message: "Facebook auto-post isn't configured yet.",
      });
      return;
    }
    const state = createLoginState(_req.userId!, "facebook", undefined, resolveOAuthReturnTarget(_req.query["from"]));
    res.json({ authUrl: buildFacebookAuthUrl(cfg, state) });
  } catch (err) {
    const message = err instanceof MetaApiError ? err.userMessage : "Facebook auto-post isn't configured yet.";
    res.status(503).json({ error: "not_configured", message });
  }
});

/* ── 2c. Facebook OAuth callback (public — validates `state`) ───────────
   For users without an Instagram Business account: connects every Page they
   admin as a publishable target. No Instagram permission is requested. */
router.get("/social/facebook/callback", async (req: Request, res: Response) => {
  const siteOrigin = callbackSiteOrigin(req, process.env["META_FACEBOOK_REDIRECT_URI"]);
  if (!siteOrigin) {
    res.status(503).json({ error: "not_configured", message: "Facebook auto-post isn't configured yet." });
    return;
  }
  const fail = (reason: string, returnTarget?: OAuthReturnTarget | null) =>
    res.redirect(socialCallbackUrl(siteOrigin, returnTarget, `social=error&reason=${encodeURIComponent(reason)}`));

  const { code, state } = req.query as { code?: string; state?: string };
  if (typeof code !== "string" || typeof state !== "string") return fail("facebook_missing_params");
  const fbEntry = consumeLoginEntry(state, "facebook");
  const userId = fbEntry?.userId ?? null;
  if (!userId) return fail("facebook_bad_state");
  const fbReturn = fbEntry!.returnTarget;

  try {
    const cfg = facebookConfig(req);
    const { accessToken } = await exchangeFacebookCodeForLongLivedToken(cfg, code);
    const stored = await upsertFacebookPages(userId, await listPages(accessToken), logger);
    if (stored === 0) {
      fail("facebook_no_pages", fbReturn);
      return;
    }
    res.redirect(socialCallbackUrl(siteOrigin, fbReturn, "social=facebook_connected"));
  } catch (err) {
    const message = err instanceof MetaApiError ? err.userMessage : "Facebook connection failed. Try again.";
    logger.warn({ err: message }, "[social] Facebook OAuth callback failed");
    fail("facebook_oauth_failed", fbReturn);
  }
});

/* ── 3. List connected accounts (no tokens) ───────────────────────────── */
router.get("/social/accounts", requireAuth, async (req: Request, res: Response) => {
  /* This handler used to have NO try/catch: any DB failure became an
     unhandled rejection and a bare 500, which the Settings card renders
     as a broken error card. A missing/mis-shaped social_accounts table
     (created only by baseline migrations 0002/0004/0007 — see migration
     0241) is not a user error: answer the honest not-ready state the
     house pattern uses, and keep real failures as logged 500s. */
  let rows;
  try {
    rows = await db
    .select({
      id: socialAccountsTable.id,
      platform: socialAccountsTable.platform,
      username: socialAccountsTable.username,
      page_name: socialAccountsTable.page_name,
      token_expires_at: socialAccountsTable.token_expires_at,
      refresh_token_encrypted: socialAccountsTable.refresh_token_encrypted,
      created_at: socialAccountsTable.created_at,
    })
    .from(socialAccountsTable)
    .where(eq(socialAccountsTable.user_id, req.userId!));
  } catch (err) {
    if (isMissingSchemaError(err)) {
      res.status(503).json({
        error: "social_accounts_not_ready",
        message: "Connected accounts aren't switched on for this server yet.",
      });
      return;
    }
    logger.error({ err }, "[social] accounts list failed");
    res.status(500).json({ error: "Couldn't load your connected accounts." });
    return;
  }
  res.json({
    accounts: rows.map((r) => {
      /* TikTok (~24h) and X (~2h) access tokens refresh silently server-side,
         so a row for either with a stored refresh token is never "expired"
         for UI purposes — the publish route refreshes it on demand. */
      const tokenExpired = r.token_expires_at ? r.token_expires_at.getTime() < Date.now() : false;
      const expired =
        (r.platform === "tiktok" || r.platform === "x") && r.refresh_token_encrypted ? false : tokenExpired;
      return {
        id: r.id,
        platform: r.platform,
        username: r.username,
        pageName: r.page_name,
        usernameMasked: maskUsername(r.username),
        expired,
        connectedAt: r.created_at,
      };
    }),
  });
});

/* ── 4. Disconnect ────────────────────────────────────────────────────── */
router.delete("/social/accounts/:id", requireAuth, async (req: Request, res: Response) => {
  const id = String(req.params["id"] ?? "");
  if (!z.string().uuid().safeParse(id).success) {
    res.status(400).json({ error: "Invalid account id." });
    return;
  }
  await db
    .delete(socialAccountsTable)
    .where(and(eq(socialAccountsTable.id, id), eq(socialAccountsTable.user_id, req.userId!)));
  res.json({ ok: true });
});

/* ── 5. Publish a reel (2 credits, idempotent) ────────────────────────────
   The client sends one idempotencyKey per publish intent (generated when the
   composer opens, reused across retries). The server claims a publish-attempt
   row for (user_id, idempotencyKey) BEFORE charging or calling Meta, so a
   double-click, two tabs, or a retry after a timeout can never post twice or
   charge twice: replays return the stored result, and a still-running first
   attempt answers 409 publish_in_progress instead of starting a duplicate. */
const publishSchema = z.object({
  accountId: z.string().uuid(),
  /* https URL, or a supabase:// storage ref from a completed export —
     storage refs are resolved to a fresh signed URL server-side. */
  videoUrl: z.string().min(1, "videoUrl is required.").max(2000),
  caption: z.string().max(2200, "Instagram captions cap at 2,200 characters.").default(""),
  /* Client-generated per publish intent; required so every publish is
     protected — an unkeyed request can never be deduplicated. */
  idempotencyKey: z.string().min(8, "idempotencyKey is required.").max(128),
});

/* Fresh balance read for the idempotency-reclaim path, where the original
   attempt already deducted and we must not deduct again. */
async function readCreditBalance(userId: string): Promise<number> {
  /* The shared spendable balance (credits + live bonus) — a private
     credits-column-only read here reported a balance that ignored the
     bonus pool charges draw from (Stack400 Lane 4). */
  try {
    return await getCreditBalance(userId);
  } catch {
    return 0;
  }
}

router.post("/social/instagram/publish", requireAuth, async (req: Request, res: Response) => {
  const parsed = publishSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid publish request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { accountId, caption, idempotencyKey } = parsed.data;
  let videoUrl: string = parsed.data.videoUrl;

  /* Completed exports persist a storage ref (supabase:// or r2://); Meta needs
     a real URL, so resolve to a fresh signed URL before the credit deduction. */
  if (isStorageRef(videoUrl)) {
    videoUrl = await refreshSupabaseStorageUrl(videoUrl);
  }
  if (!/^https:\/\//.test(videoUrl)) {
    res.status(400).json({
      error: "Invalid publish request.",
      details: [{ field: "videoUrl", message: "Couldn't resolve a public https URL for this video." }],
    });
    return;
  }

  /* Credit pre-check BEFORE claiming the attempt (chat/hook-studio pattern).
     deductCredits() re-checks against a fresh read, so this is just the
     fast 402 path. */
  const balance = req.userCredits ?? 0;
  if (balance < INSTAGRAM_POST_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: `Posting to Instagram costs ${INSTAGRAM_POST_CREDITS.toLocaleString("en-US")} Visual Bucs — top up to publish.`,
    });
    return;
  }

  /* Idempotency claim — before any charging or Meta call. */
  const attemptStore = createDrizzleAttemptStore();
  const claim = await claimPublishAttempt(attemptStore, {
    userId: req.userId!,
    platform: "instagram",
    idempotencyKey,
    accountId,
  });
  if (claim.outcome === "replay") {
    /* This key already published successfully: return the stored result
       without posting to Instagram or charging again. */
    res.json({ ...claim.result, deduped: true });
    return;
  }
  if (claim.outcome === "in_progress") {
    res.status(409).json({
      error: "publish_in_progress",
      message: "This post is already publishing. Give it a minute, then check your Instagram.",
    });
    return;
  }
  const attemptId = claim.attemptId;

  let creditsRemaining: number;
  if (claim.creditsAlreadyDeducted) {
    /* Reclaimed a stale processing attempt whose original run already
       charged: do NOT deduct again — just read the current balance for the
       response. */
    logger.info({ userId: req.userId }, "[social] reclaimed stale publish attempt, skipping duplicate charge");
    creditsRemaining = await readCreditBalance(req.userId!);
  } else {
    try {
      creditsRemaining = await chargeCredits(req.userId!, INSTAGRAM_POST_CREDITS, { action: "Instagram Auto-Post" });
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: `Posting to Instagram costs ${INSTAGRAM_POST_CREDITS.toLocaleString("en-US")} Visual Bucs — top up to publish.`,
        });
        return;
      }
      if (err instanceof LedgerWriteError) {
        res.status(500).json({ error: "ledger_write_failed", message: "Credit ledger write failed \u2014 no Visual Bucs were charged. Please try again." });
        return;
      }
      throw err;
    }
    /* Mark the deduction immediately so a reclaimed retry after a crash
       knows not to charge again. A failure here is logged, not fatal — the
       money is already taken, so the publish must proceed. */
    try {
      await attemptStore.markCreditsDeducted(attemptId);
    } catch (markErr) {
      logger.error({ userId: req.userId, err: markErr }, "[social] FAILED to mark publish attempt as charged");
    }
  }

  const failAttempt = async (message: string) => {
    try {
      await attemptStore.failAttempt(attemptId, message);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record publish attempt failure");
    }
  };

  const refund = async () => {
    try {
      await refundCredits(req.userId!, INSTAGRAM_POST_CREDITS, { action: "Instagram Auto-Post \u2014 Refund" });
      logger.info({ userId: req.userId }, "[social] refunded Instagram post credits after Meta failure");
    } catch (refundErr) {
      logger.error({ userId: req.userId, err: refundErr }, "[social] FAILED to refund Instagram post credits");
    }
  };

  try {
    const rows = await db
      .select()
      .from(socialAccountsTable)
      .where(
        and(
          eq(socialAccountsTable.id, accountId),
          eq(socialAccountsTable.user_id, req.userId!),
          eq(socialAccountsTable.platform, "instagram"),
        ),
      );
    const account = rows[0];
    if (!account?.access_token_encrypted) {
      await failAttempt("account_not_found");
      await refund();
      res.status(404).json({ error: "account_not_found", message: "That Instagram account isn't connected anymore." });
      return;
    }
    if (account.token_expires_at && account.token_expires_at.getTime() < Date.now()) {
      await failAttempt("token_expired");
      await refund();
      res.status(409).json({
        error: "token_expired",
        message: "Your Instagram connection expired. Reconnect it in Settings → Connected Accounts.",
      });
      return;
    }
    const accessToken = decryptToken(account.access_token_encrypted); // fail closed

    const { mediaId, permalink } = await publishReelToInstagram({
      igUserId: account.ig_user_id!,
      accessToken,
      videoUrl,
      caption,
    });

    const result: PublishAttemptResult = {
      mediaId,
      permalink,
      creditsUsed: INSTAGRAM_POST_CREDITS,
      creditsRemaining,
    };
    try {
      await attemptStore.completeAttempt(attemptId, result);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record publish attempt success");
    }
    /* Ledger entry written atomically by chargeCredits() above. */
    res.json(result);
  } catch (err) {
    const message = err instanceof MetaApiError ? err.userMessage : "Couldn't publish to Instagram.";
    await failAttempt(message);
    await refund();
    if (err instanceof MetaApiError) {
      res.status(502).json({ error: "instagram_error", message: err.userMessage });
      return;
    }
    logger.error({ err, userId: req.userId }, "[social] Instagram publish failed");
    res.status(500).json({ error: "publish_failed", message: "Couldn't publish to Instagram. Your Visual Bucs were refunded." });
  }
});


/* ── TikTok (drafts tier) ────────────────────────────────────────────────────
   GET  /api/social/tiktok/auth-url   (authed)  — TikTok Login Kit URL
   GET  /api/social/tiktok/callback   (public)  — OAuth code exchange
   POST /api/social/tiktok/publish    (authed)  — upload video to TikTok inbox

   Drafts-tier honesty contract: the response says the video was SENT TO THE
   USER'S TIKTOK INBOX for them to finish publishing — never "published". */

/* tiktokConfig is the shared builder (lib/social-oauth-config,
   D5-01) — one config for the routes and the scheduler worker. */

router.get("/social/tiktok/auth-url", requireAuth, (_req: Request, res: Response) => {
  try {
    const cfg = tiktokConfig();
    if (!isSocialTokenKeyConfigured()) {
      res.status(500).json({ error: "tiktok_not_configured", message: "TikTok auto-post isn't configured yet." });
      return;
    }
    const state = createLoginState(_req.userId!, "tiktok", undefined, resolveOAuthReturnTarget(_req.query["from"]));
    res.json({ authUrl: buildTikTokAuthUrl(cfg, state) });
  } catch (err) {
    logger.warn({ err }, "[social] tiktok auth-url failed");
    res.status(400).json({ error: "tiktok_not_configured", message: (err as Error).message });
  }
});

router.get("/social/tiktok/callback", async (req: Request, res: Response) => {
  const siteOrigin = callbackSiteOrigin(req, process.env["TIKTOK_REDIRECT_URI"]);
  if (!siteOrigin) {
    res.status(503).json({ error: "not_configured", message: "TikTok auto-post isn't configured yet." });
    return;
  }
  const fail = (reason: string, returnTarget?: OAuthReturnTarget | null) =>
    res.redirect(302, socialCallbackUrl(siteOrigin, returnTarget, `social=tiktok_error&reason=${encodeURIComponent(reason)}`));

  let ttEntry: PendingLogin | null = null;
  try {
    const { code, state } = req.query as { code?: string; state?: string };
    if (typeof code !== "string" || typeof state !== "string") return fail("missing_params");
    ttEntry = consumeLoginEntry(state, "tiktok");
    const userId = ttEntry?.userId ?? null;
    if (!userId) return fail("bad_state");

    const cfg = tiktokConfig();
    const tokens = await exchangeCodeForTikTokTokens(cfg, code);
    const info = await fetchTikTokUserInfo(tokens.accessToken);
    const encryptedAccess = encryptToken(tokens.accessToken); // fail closed
    const encryptedRefresh = encryptToken(tokens.refreshToken);
    const expiresAt = new Date(Date.now() + tokens.expiresInSec * 1000);

    await db
      .insert(socialAccountsTable)
      .values({
        user_id: userId,
        platform: "tiktok",
        provider_user_id: info.openId,
        username: info.displayName || null,
        access_token_encrypted: encryptedAccess,
        refresh_token_encrypted: encryptedRefresh,
        token_expires_at: expiresAt,
      })
      .onConflictDoUpdate({
        target: [socialAccountsTable.user_id, socialAccountsTable.platform, socialAccountsTable.provider_user_id],
        set: {
          username: info.displayName || null,
          access_token_encrypted: encryptedAccess,
          refresh_token_encrypted: encryptedRefresh,
          token_expires_at: expiresAt,
          updated_at: new Date(),
        },
      });

    logger.info({ userId }, "[social] tiktok account connected");
    res.redirect(302, socialCallbackUrl(siteOrigin, ttEntry?.returnTarget, "social=tiktok_connected"));
  } catch (err) {
    logger.error({ err }, "[social] tiktok callback failed");
    return fail("tiktok_error", ttEntry?.returnTarget);
  }
});

/* ── 6. Send to TikTok drafts (2 credits) ───────────────────────────────── */
const tiktokPublishSchema = z.object({
  accountId: z.string().uuid(),
  /* https URL, or a supabase:// storage ref from a completed export —
     storage refs are resolved to a fresh signed URL server-side. */
  videoUrl: z.string().min(1, "videoUrl is required.").max(2000),
  caption: z.string().max(2200, "TikTok captions cap at 2,200 characters.").default(""),
  /* Client-generated per upload intent; required so every upload is
     protected — an unkeyed request can never be deduplicated. */
  idempotencyKey: z.string().min(8, "idempotencyKey is required.").max(128),
});

/* 2 credits per TikTok draft — env-overridable without a deploy. TikTok's
   API itself is free, so this is pure margin at ~$1.00 retail per upload. */
const TIKTOK_POST_CREDITS = Number(process.env["TIKTOK_POST_CREDITS"]) || 100;

/* Hard server-side download cap (TikTok allows far more; our clips don't
   need it, and this keeps memory bounded on the 2GB box). */
const TIKTOK_MAX_BYTES = 128 * 1024 * 1024;

router.post("/social/tiktok/publish", requireAuth, async (req: Request, res: Response) => {
  const parsed = tiktokPublishSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid upload request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { accountId, idempotencyKey } = parsed.data;
  let videoUrl: string = parsed.data.videoUrl;

  /* Completed exports persist a storage ref (supabase:// or r2://); resolve to
     a fresh signed URL before the credit deduction. */
  if (isStorageRef(videoUrl)) {
    try {
      videoUrl = await refreshSupabaseStorageUrl(videoUrl);
    } catch (err) {
      logger.warn({ err }, "[social] tiktok publish: storage url refresh failed, using raw url");
    }
  }
  if (!/^https:\/\//.test(videoUrl)) {
    res.status(400).json({
      error: "Invalid upload request.",
      details: [{ field: "videoUrl", message: "Couldn't resolve a public https URL for this video." }],
    });
    return;
  }

  /* Credit pre-check BEFORE claiming the attempt (chat/hook-studio pattern).
     deductCredits() re-checks against a fresh read, so this is just the
     fast 402 path. */
  const balance = req.userCredits ?? 0;
  if (balance < TIKTOK_POST_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: `Sending to TikTok costs ${TIKTOK_POST_CREDITS} credits — top up to continue.`,
    });
    return;
  }

  /* Idempotency claim — before any charging or TikTok call. A double-click,
     two tabs, or a retry after a timeout can never upload twice or charge
     twice: replays return the stored result, and a still-running first
     attempt answers 409 instead of starting a duplicate. */
  const attemptStore = createDrizzleAttemptStore();
  const claim = await claimPublishAttempt(attemptStore, {
    userId: req.userId!,
    platform: "tiktok",
    idempotencyKey,
    accountId,
  });
  if (claim.outcome === "replay") {
    /* This key already delivered to the TikTok inbox: return the stored
       result without uploading or charging again. */
    res.json({ ...claim.result, deduped: true });
    return;
  }
  if (claim.outcome === "in_progress") {
    res.status(409).json({
      error: "publish_in_progress",
      message: "This video is already uploading. Give it a minute, then check your TikTok drafts.",
    });
    return;
  }
  const attemptId = claim.attemptId;

  let creditsRemaining: number;
  if (claim.creditsAlreadyDeducted) {
    /* Reclaimed a stale processing attempt whose original run already
       charged: do NOT deduct again — just read the current balance for the
       response. */
    logger.info({ userId: req.userId }, "[social] reclaimed stale tiktok attempt, skipping duplicate charge");
    creditsRemaining = await readCreditBalance(req.userId!);
  } else {
    try {
      /* Strict ledger + idempotency (P0-23). rollbackOnLedgerFailure=false:
         the money is already taken at this point so the upload must proceed;
         a ledger gap is logged as CRITICAL for manual reconciliation. */
      creditsRemaining = await chargeCredits(
        req.userId!,
        TIKTOK_POST_CREDITS,
        { action: "social_tiktok_post" },
        { idempotencyKey: `tiktok-post:${attemptId}`, personalOnly: true, rollbackOnLedgerFailure: false },
      );
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: `Sending to TikTok costs ${TIKTOK_POST_CREDITS} credits — top up to continue.`,
        });
        return;
      }
      if (err instanceof LedgerWriteError) {
        // Deduction stands, ledger missing — logged CRITICAL inside
        // chargeCredits. Upload must proceed; read balance for response.
        logger.error({ userId: req.userId, attemptId }, "[social] ledger write failed for tiktok charge — proceeding with upload, reconciliation needed");
        creditsRemaining = await readCreditBalance(req.userId!);
      } else {
        throw err;
      }
    }
    /* Mark the deduction immediately so a reclaimed retry after a crash
       knows not to charge again. A failure here is logged, not fatal — the
       money is already taken, so the upload must proceed. */
    try {
      await attemptStore.markCreditsDeducted(attemptId);
    } catch (markErr) {
      logger.error({ userId: req.userId, err: markErr }, "[social] FAILED to mark tiktok attempt as charged");
    }
  }

  const failAttempt = async (message: string) => {
    try {
      await attemptStore.failAttempt(attemptId, message);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record tiktok attempt failure");
    }
  };

  const refund = async () => {
    try {
      await addCreditsToProfile(req.userId!, TIKTOK_POST_CREDITS);
      /* S1000-R5-E02: void the charge's idempotency key now the refund
         has landed (CA-5/CA-6 pattern — shops.ts:2017, mastering.ts:292,
         post-assist in this file) so a retry charges fresh instead of
         being suppressed as a duplicate and delivering for net 0. */
      await voidChargeIdempotencyKey(`tiktok-post:${attemptId}`).catch(() => false);
      logger.info({ userId: req.userId }, "[social] refunded TikTok draft credits after TikTok failure");
    } catch (refundErr) {
      logger.error({ userId: req.userId, err: refundErr }, "[social] FAILED to refund TikTok draft credits");
    }
  };

  try {
    const rows = await db
      .select()
      .from(socialAccountsTable)
      .where(
        and(
          eq(socialAccountsTable.id, accountId),
          eq(socialAccountsTable.user_id, req.userId!),
          eq(socialAccountsTable.platform, "tiktok"),
        ),
      );
    const account = rows[0];
    if (!account?.access_token_encrypted) {
      await failAttempt("account_not_found");
      await refund();
      res.status(404).json({ error: "account_not_found", message: "That TikTok account isn't connected anymore." });
      return;
    }
    let accessToken = decryptToken(account.access_token_encrypted); // fail closed

    /* TikTok user tokens live ~24h and the refresh token ROTATES — refresh
       when expired and persist both new values. */
    if (account.token_expires_at && account.token_expires_at.getTime() < Date.now() + 60_000) {
      if (!account.refresh_token_encrypted) {
        await failAttempt("token_expired");
        await refund();
        res.status(409).json({
          error: "token_expired",
          message: "Your TikTok connection expired. Reconnect it in Settings → Connected Accounts.",
        });
        return;
      }
      try {
        const refreshed = await refreshTikTokTokens(tiktokConfig(), decryptToken(account.refresh_token_encrypted));
        accessToken = refreshed.accessToken;
        await db
          .update(socialAccountsTable)
          .set({
            access_token_encrypted: encryptToken(refreshed.accessToken),
            refresh_token_encrypted: encryptToken(refreshed.refreshToken),
            token_expires_at: new Date(Date.now() + refreshed.expiresInSec * 1000),
            updated_at: new Date(),
          })
          .where(eq(socialAccountsTable.id, accountId));
      } catch (refreshErr) {
        logger.warn({ err: refreshErr }, "[social] tiktok token refresh failed");
        await failAttempt("token_expired");
        await refund();
        const msg =
          refreshErr instanceof TikTokApiError
            ? refreshErr.userMessage
            : "Your TikTok connection expired. Reconnect it in Settings → Connected Accounts.";
        res.status(409).json({ error: "token_expired", message: msg });
        return;
      }
    }

    /* Drafts-tier flow: download the export, upload to the TikTok inbox. */
    const videoBytes = await downloadVideoBytes(videoUrl, TIKTOK_MAX_BYTES);
    const { publishId } = await uploadDraftToTikTok({ accessToken, videoBytes });

    const result: PublishAttemptResult = {
      mediaId: publishId,
      permalink: null,
      creditsUsed: TIKTOK_POST_CREDITS,
      creditsRemaining,
    };
    try {
      await attemptStore.completeAttempt(attemptId, result);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record tiktok attempt success");
    }
    /* Ledger row already written by chargeCredits above (Stack400 Lane 4 duplicate removed). */
    logger.info({ userId: req.userId }, "[social] tiktok draft delivered to inbox");
    res.json({
      publishId,
      status: "sent_to_tiktok_inbox",
      message: "Your video was sent to your TikTok drafts. Open TikTok to finish posting.",
      creditsUsed: TIKTOK_POST_CREDITS,
      creditsRemaining,
    });
  } catch (err) {
    const message = err instanceof TikTokApiError ? err.userMessage : "Couldn't send the video to TikTok.";
    await failAttempt(message);
    await refund();
    if (err instanceof TikTokApiError) {
      res.status(502).json({ error: "tiktok_error", message: err.userMessage });
      return;
    }
    logger.error({ err, userId: req.userId }, "[social] TikTok publish failed");
    res.status(500).json({ error: "publish_failed", message: "Couldn't send the video to TikTok. Your Visual Bucs were refunded." });
  }
});

/* ── X (Twitter) ───────────────────────────────────────────────────────────
   GET  /api/social/x/auth-url   (authed)  — X OAuth2 + PKCE authorize URL
   GET  /api/social/x/callback   (public)  — OAuth code exchange
   POST /api/social/x/publish    (authed)  — post a tweet (text + optional media)

   Honestly gated: without X_CLIENT_ID / X_CLIENT_SECRET (the owner's X
   developer app) every route answers the same not_configured state as the
   other platforms — nothing fakes a connection or a post. */

/* xConfig is the shared builder (lib/social-oauth-config, D5-01) —
   X_REDIRECT_URI wins, else the redirect is derived from this
   deployment's own origin via the shared site-origin resolver;
   no production default. */

/* Credits charged per X post — env-overridable without a deploy. Same
   100 Visual Bucs as the other publish rails (registry-pinned). */
const X_POST_CREDITS = Number(process.env["X_POST_CREDITS"]) || 100;

router.get("/social/x/auth-url", requireAuth, (_req: Request, res: Response) => {
  try {
    const cfg = xConfig(_req);
    if (!cfg.redirectUri || !isSocialTokenKeyConfigured()) {
      res.status(503).json({
        error: "not_configured",
        message: "X auto-post isn't configured yet.",
      });
      return;
    }
    /* PKCE: verifier stays server-side bound to the state; only its
       S256 challenge travels in the authorize URL. */
    const codeVerifier = generateCodeVerifier();
    const state = createLoginState(_req.userId!, "x", codeVerifier, resolveOAuthReturnTarget(_req.query["from"]));
    res.json({ authUrl: buildXAuthUrl(cfg, state, codeChallengeS256(codeVerifier)) });
  } catch (err) {
    const message = err instanceof XApiError ? err.userMessage : "X auto-post isn't configured yet.";
    res.status(503).json({ error: "not_configured", message });
  }
});

router.get("/social/x/callback", async (req: Request, res: Response) => {
  const siteOrigin = callbackSiteOrigin(req, process.env["X_REDIRECT_URI"]);
  if (!siteOrigin) {
    res.status(503).json({ error: "not_configured", message: "X auto-post isn't configured yet." });
    return;
  }
  const fail = (reason: string, returnTarget?: OAuthReturnTarget | null) =>
    res.redirect(socialCallbackUrl(siteOrigin, returnTarget, `social=x_error&reason=${encodeURIComponent(reason)}`));

  const { code, state } = req.query as { code?: string; state?: string };
  if (typeof code !== "string" || typeof state !== "string") return fail("x_missing_params");
  const entry = consumeLoginEntry(state, "x");
  if (!entry?.userId || !entry.codeVerifier) return fail("x_bad_state");
  const userId = entry.userId;

  try {
    const cfg = xConfig(req);
    const tokens = await exchangeCodeForXTokens(cfg, code, entry.codeVerifier);
    const info = await fetchXUserInfo(tokens.accessToken);
    const encryptedAccess = encryptToken(tokens.accessToken); // fail closed
    const encryptedRefresh = encryptToken(tokens.refreshToken);
    const expiresAt = new Date(Date.now() + tokens.expiresInSec * 1000);

    await db
      .insert(socialAccountsTable)
      .values({
        user_id: userId,
        platform: "x",
        provider_user_id: info.userId,
        username: info.username || null,
        access_token_encrypted: encryptedAccess,
        refresh_token_encrypted: encryptedRefresh,
        token_expires_at: expiresAt,
      })
      .onConflictDoUpdate({
        target: [socialAccountsTable.user_id, socialAccountsTable.platform, socialAccountsTable.provider_user_id],
        set: {
          username: info.username || null,
          access_token_encrypted: encryptedAccess,
          refresh_token_encrypted: encryptedRefresh,
          token_expires_at: expiresAt,
          updated_at: new Date(),
        },
      });

    logger.info({ userId }, "[social] X account connected");
    res.redirect(socialCallbackUrl(siteOrigin, entry.returnTarget, "social=x_connected"));
  } catch (err) {
    const message = err instanceof XApiError ? err.userMessage : "X connection failed. Try again.";
    logger.warn({ err: message }, "[social] X OAuth callback failed");
    fail("x_oauth_failed", entry.returnTarget);
  }
});

/* ── 5b. Post to X (100 credits, idempotent) ──────────────────────────────
   Text-first: the tweet body is `text` (1–280 chars, enforced here AND in
   the client lib — never truncated server-side). An optional videoUrl /
   imageUrl is downloaded and uploaded through X's chunked media upload,
   then attached to the tweet. Idempotency + charge/refund mirror the
   TikTok/Facebook rails exactly. */
const xPublishSchema = z.object({
  accountId: z.string().uuid(),
  text: z
    .string()
    .min(1, "Write something to post to X.")
    .max(TWEET_MAX_CHARS, `X posts cap at ${TWEET_MAX_CHARS} characters.`),
  /* https URL, or a supabase:// storage ref from a completed export —
     storage refs are resolved to a fresh signed URL server-side. */
  videoUrl: z.string().min(1).max(2000).optional(),
  imageUrl: z.string().min(1).max(2000).optional(),
  /* Client-generated per publish intent; required so every publish is
     protected — an unkeyed request can never be deduplicated. */
  idempotencyKey: z.string().min(8, "idempotencyKey is required.").max(128),
});

/* Hard server-side download cap, same as the TikTok rail. */
const X_MAX_BYTES = 128 * 1024 * 1024;

function xMediaKindFor(url: string, kind: "video" | "image"): { mediaType: string; mediaCategory: XMediaCategory } {
  const path = url.split("?")[0]!.toLowerCase();
  if (kind === "video") return { mediaType: "video/mp4", mediaCategory: "tweet_video" };
  if (path.endsWith(".gif")) return { mediaType: "image/gif", mediaCategory: "tweet_gif" };
  if (path.endsWith(".png")) return { mediaType: "image/png", mediaCategory: "tweet_image" };
  if (path.endsWith(".webp")) return { mediaType: "image/webp", mediaCategory: "tweet_image" };
  return { mediaType: "image/jpeg", mediaCategory: "tweet_image" };
}

router.post("/social/x/publish", requireAuth, async (req: Request, res: Response) => {
  const parsed = xPublishSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid publish request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { accountId, text, idempotencyKey } = parsed.data;
  const mediaKind: "video" | "image" | null = parsed.data.videoUrl ? "video" : parsed.data.imageUrl ? "image" : null;
  let mediaUrl: string | null = parsed.data.videoUrl ?? parsed.data.imageUrl ?? null;

  if (mediaUrl) {
    if (isStorageRef(mediaUrl)) {
      mediaUrl = await refreshSupabaseStorageUrl(mediaUrl);
    }
    if (!/^https:\/\//.test(mediaUrl)) {
      res.status(400).json({
        error: "Invalid publish request.",
        details: [{ field: "mediaUrl", message: "Couldn't resolve a public https URL for this media." }],
      });
      return;
    }
  }

  /* Credit pre-check BEFORE claiming the attempt (chat/hook-studio pattern). */
  const balance = req.userCredits ?? 0;
  if (balance < X_POST_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: `Posting to X costs ${X_POST_CREDITS.toLocaleString("en-US")} Visual Bucs — top up to publish.`,
    });
    return;
  }

  /* Idempotency claim — before any charging or X call. */
  const attemptStore = createDrizzleAttemptStore();
  const claim = await claimPublishAttempt(attemptStore, {
    userId: req.userId!,
    platform: "x",
    idempotencyKey,
    accountId,
  });
  if (claim.outcome === "replay") {
    const r = claim.result;
    res.json({ tweetId: r.mediaId, permalink: r.permalink, creditsUsed: r.creditsUsed, creditsRemaining: r.creditsRemaining, deduped: true });
    return;
  }
  if (claim.outcome === "in_progress") {
    res.status(409).json({
      error: "publish_in_progress",
      message: "This post is already publishing. Give it a minute, then check your X profile.",
    });
    return;
  }
  const attemptId = claim.attemptId;

  let creditsRemaining: number;
  if (claim.creditsAlreadyDeducted) {
    logger.info({ userId: req.userId }, "[social] reclaimed stale X publish attempt, skipping duplicate charge");
    creditsRemaining = await readCreditBalance(req.userId!);
  } else {
    try {
      /* Strict ledger + idempotency (P0-23), same as the TikTok/Facebook rails. */
      creditsRemaining = await chargeCredits(
        req.userId!,
        X_POST_CREDITS,
        { action: "social_x_post" },
        { idempotencyKey: `x-post:${attemptId}`, personalOnly: true, rollbackOnLedgerFailure: false },
      );
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: `Posting to X costs ${X_POST_CREDITS.toLocaleString("en-US")} Visual Bucs — top up to publish.`,
        });
        return;
      }
      if (err instanceof LedgerWriteError) {
        logger.error({ userId: req.userId, attemptId }, "[social] ledger write failed for X charge — proceeding with publish, reconciliation needed");
        creditsRemaining = await readCreditBalance(req.userId!);
      } else {
        throw err;
      }
    }
    try {
      await attemptStore.markCreditsDeducted(attemptId);
    } catch (markErr) {
      logger.error({ userId: req.userId, err: markErr }, "[social] FAILED to mark X publish attempt as charged");
    }
  }

  const failAttempt = async (message: string) => {
    try {
      await attemptStore.failAttempt(attemptId, message);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record X publish attempt failure");
    }
  };

  const refund = async () => {
    try {
      await addCreditsToProfile(req.userId!, X_POST_CREDITS);
      /* S1000-R5-E01: void the charge's idempotency key now the refund
         has landed (CA-5/CA-6 pattern — shops.ts:2017, mastering.ts:292,
         post-assist in this file) so a retry charges fresh instead of
         being suppressed as a duplicate and delivering for net 0. */
      await voidChargeIdempotencyKey(`x-post:${attemptId}`).catch(() => false);
      logger.info({ userId: req.userId }, "[social] refunded X post credits after X failure");
    } catch (refundErr) {
      logger.error({ userId: req.userId, err: refundErr }, "[social] FAILED to refund X post credits");
    }
  };

  try {
    const rows = await db
      .select()
      .from(socialAccountsTable)
      .where(
        and(
          eq(socialAccountsTable.id, accountId),
          eq(socialAccountsTable.user_id, req.userId!),
          eq(socialAccountsTable.platform, "x"),
        ),
      );
    const account = rows[0];
    if (!account?.access_token_encrypted) {
      await failAttempt("account_not_found");
      await refund();
      res.status(404).json({ error: "account_not_found", message: "That X account isn't connected anymore." });
      return;
    }
    let accessToken = decryptToken(account.access_token_encrypted); // fail closed

    /* X user tokens live ~2h and the refresh token ROTATES — refresh when
       expired and persist both new values (same as the TikTok rail). */
    if (account.token_expires_at && account.token_expires_at.getTime() < Date.now() + 60_000) {
      if (!account.refresh_token_encrypted) {
        await failAttempt("token_expired");
        await refund();
        res.status(409).json({
          error: "token_expired",
          message: "Your X connection expired. Reconnect it in Settings → Connected Accounts.",
        });
        return;
      }
      try {
        const refreshed = await refreshXTokens(xConfig(), decryptToken(account.refresh_token_encrypted));
        accessToken = refreshed.accessToken;
        await db
          .update(socialAccountsTable)
          .set({
            access_token_encrypted: encryptToken(refreshed.accessToken),
            refresh_token_encrypted: encryptToken(refreshed.refreshToken),
            token_expires_at: new Date(Date.now() + refreshed.expiresInSec * 1000),
            updated_at: new Date(),
          })
          .where(eq(socialAccountsTable.id, accountId));
      } catch (refreshErr) {
        logger.warn({ err: refreshErr }, "[social] X token refresh failed");
        await failAttempt("token_expired");
        await refund();
        const msg =
          refreshErr instanceof XApiError
            ? refreshErr.userMessage
            : "Your X connection expired. Reconnect it in Settings → Connected Accounts.";
        res.status(409).json({ error: "token_expired", message: msg });
        return;
      }
    }

    let mediaBytes: Buffer | undefined;
    let mediaType: string | undefined;
    let mediaCategory: XMediaCategory | undefined;
    if (mediaUrl && mediaKind) {
      const kind = xMediaKindFor(mediaUrl, mediaKind);
      mediaType = kind.mediaType;
      mediaCategory = kind.mediaCategory;
      mediaBytes = await downloadMediaBytes(mediaUrl, X_MAX_BYTES);
    }

    const { tweetId, permalink } = await publishToX({
      accessToken,
      text,
      mediaBytes,
      mediaType,
      mediaCategory,
      username: account.username ?? "",
    });

    const result: PublishAttemptResult = {
      mediaId: tweetId,
      permalink,
      creditsUsed: X_POST_CREDITS,
      creditsRemaining,
    };
    try {
      await attemptStore.completeAttempt(attemptId, result);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record X publish attempt success");
    }
    /* Ledger row already written by chargeCredits above (Stack400 Lane 4 duplicate removed). */
    res.json({ tweetId, permalink, creditsUsed: X_POST_CREDITS, creditsRemaining });
  } catch (err) {
    const message = err instanceof XApiError ? err.userMessage : "Couldn't publish to X.";
    await failAttempt(message);
    await refund();
    if (err instanceof XApiError) {
      res.status(502).json({ error: "x_error", message: err.userMessage });
      return;
    }
    logger.error({ err, userId: req.userId }, "[social] X publish failed");
    res.status(500).json({ error: "publish_failed", message: "Couldn't publish to X. Your Visual Bucs were refunded." });
  }
});

/* ── 6. Publish a video to a Facebook Page (2 credits, idempotent) ────
   POST /{page-id}/videos with file_url + description on graph-video.facebook.com.
   That POST *is* the publish (no second step like Instagram); we poll only
   until Meta finishes processing so the permalink is real. Since June 2025
   every Facebook video surfaces as a Reel — reflected in the copy.
   Idempotency mirrors the Instagram route: the client sends one idempotencyKey
   per publish intent, the server claims a publish-attempt row for
   (user_id, idempotencyKey) BEFORE charging or calling Meta, so a double-click,
   two tabs, or a retry after a timeout can never post twice or charge twice. */
const facebookPublishSchema = z.object({
  accountId: z.string().uuid(),
  videoUrl: z.string().min(1, "videoUrl is required.").max(2000),
  caption: z.string().max(5000, "Facebook descriptions cap at 5,000 characters.").default(""),
  /* Client-generated per publish intent; required so every publish is
     protected — an unkeyed request can never be deduplicated. */
  idempotencyKey: z.string().min(8, "idempotencyKey is required.").max(128),
});

router.post("/social/facebook/publish", requireAuth, async (req: Request, res: Response) => {
  const parsed = facebookPublishSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid publish request.",
      details: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  const { accountId, caption, idempotencyKey } = parsed.data;
  let videoUrl: string = parsed.data.videoUrl;

  /* Completed exports persist a storage ref (supabase:// or r2://); Meta needs
     a real URL, so resolve to a fresh signed URL before the credit deduction. */
  if (isStorageRef(videoUrl)) {
    videoUrl = await refreshSupabaseStorageUrl(videoUrl);
  }
  if (!/^https:\/\//.test(videoUrl)) {
    res.status(400).json({
      error: "Invalid publish request.",
      details: [{ field: "videoUrl", message: "Couldn't resolve a public https URL for this video." }],
    });
    return;
  }

  /* Credit pre-check BEFORE claiming the attempt (chat/hook-studio pattern).
     deductCredits() re-checks against a fresh read, so this is just the
     fast 402 path. */
  const balance = req.userCredits ?? 0;
  if (balance < FACEBOOK_POST_CREDITS) {
    res.status(402).json({
      error: "out_of_credits",
      message: `Posting to Facebook costs ${FACEBOOK_POST_CREDITS} credits — top up to publish.`,
    });
    return;
  }

  /* Idempotency claim — before any charging or Meta call. */
  const attemptStore = createDrizzleAttemptStore();
  const claim = await claimPublishAttempt(attemptStore, {
    userId: req.userId!,
    platform: "facebook",
    idempotencyKey,
    accountId,
  });
  if (claim.outcome === "replay") {
    /* This key already published successfully: return the stored result
       without posting to Facebook or charging again. */
    const r = claim.result;
    res.json({ videoId: r.mediaId, permalink: r.permalink, creditsUsed: r.creditsUsed, creditsRemaining: r.creditsRemaining, deduped: true });
    return;
  }
  if (claim.outcome === "in_progress") {
    res.status(409).json({
      error: "publish_in_progress",
      message: "This post is already publishing. Give it a minute, then check your Facebook Page.",
    });
    return;
  }
  const attemptId = claim.attemptId;

  let creditsRemaining: number;
  if (claim.creditsAlreadyDeducted) {
    /* Reclaimed a stale processing attempt whose original run already
       charged: do NOT deduct again — just read the current balance for the
       response. */
    logger.info({ userId: req.userId }, "[social] reclaimed stale Facebook publish attempt, skipping duplicate charge");
    creditsRemaining = await readCreditBalance(req.userId!);
  } else {
    try {
      /* Strict ledger + idempotency (P0-23). rollbackOnLedgerFailure=false:
         the money is already taken at this point so the publish must proceed;
         a ledger gap is logged as CRITICAL for manual reconciliation. */
      creditsRemaining = await chargeCredits(
        req.userId!,
        FACEBOOK_POST_CREDITS,
        { action: "social_facebook_post" },
        { idempotencyKey: `facebook-post:${attemptId}`, personalOnly: true, rollbackOnLedgerFailure: false },
      );
    } catch (err) {
      if (err instanceof OutOfCreditsError) {
        res.status(402).json({
          error: "out_of_credits",
          message: `Posting to Facebook costs ${FACEBOOK_POST_CREDITS} credits — top up to publish.`,
        });
        return;
      }
      if (err instanceof LedgerWriteError) {
        // Deduction stands, ledger missing — logged CRITICAL inside
        // chargeCredits. Publish must proceed; read balance for response.
        logger.error({ userId: req.userId, attemptId }, "[social] ledger write failed for facebook charge — proceeding with publish, reconciliation needed");
        creditsRemaining = await readCreditBalance(req.userId!);
      } else {
        throw err;
      }
    }
    /* Mark the deduction immediately so a reclaimed retry after a crash
       knows not to charge again. A failure here is logged, not fatal — the
       money is already taken, so the publish must proceed. */
    try {
      await attemptStore.markCreditsDeducted(attemptId);
    } catch (markErr) {
      logger.error({ userId: req.userId, err: markErr }, "[social] FAILED to mark Facebook publish attempt as charged");
    }
  }

  const failAttempt = async (message: string) => {
    try {
      await attemptStore.failAttempt(attemptId, message);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record Facebook publish attempt failure");
    }
  };

  const refund = async () => {
    try {
      await addCreditsToProfile(req.userId!, FACEBOOK_POST_CREDITS);
      /* S1000-R5-E03: void the charge's idempotency key now the refund
         has landed (CA-5/CA-6 pattern — shops.ts:2017, mastering.ts:292,
         post-assist in this file) so a retry charges fresh instead of
         being suppressed as a duplicate and delivering for net 0. */
      await voidChargeIdempotencyKey(`facebook-post:${attemptId}`).catch(() => false);
      logger.info({ userId: req.userId }, "[social] refunded Facebook post credits after Meta failure");
    } catch (refundErr) {
      logger.error({ userId: req.userId, err: refundErr }, "[social] FAILED to refund Facebook post credits");
    }
  };

  try {
    const rows = await db
      .select()
      .from(socialAccountsTable)
      .where(
        and(
          eq(socialAccountsTable.id, accountId),
          eq(socialAccountsTable.user_id, req.userId!),
          eq(socialAccountsTable.platform, "facebook"),
        ),
      );
    const account = rows[0];
    if (!account?.access_token_encrypted || !account.page_id) {
      await failAttempt("account_not_found");
      await refund();
      res.status(404).json({ error: "account_not_found", message: "That Facebook Page isn't connected anymore." });
      return;
    }
    const accessToken = decryptToken(account.access_token_encrypted); // fail closed

    const { videoId, permalink } = await publishVideoToPage({
      pageId: account.page_id,
      accessToken,
      videoUrl,
      description: caption,
    });

    const result: PublishAttemptResult = {
      mediaId: videoId,
      permalink,
      creditsUsed: FACEBOOK_POST_CREDITS,
      creditsRemaining,
    };
    try {
      await attemptStore.completeAttempt(attemptId, result);
    } catch (err) {
      logger.error({ userId: req.userId, err }, "[social] FAILED to record Facebook publish attempt success");
    }
    /* Ledger row already written by chargeCredits above (Stack400 Lane 4 duplicate removed). */
    res.json({ videoId, permalink, creditsUsed: FACEBOOK_POST_CREDITS, creditsRemaining });
  } catch (err) {
    const message = err instanceof MetaApiError ? err.userMessage : "Couldn't publish to Facebook.";
    await failAttempt(message);
    await refund();
    if (err instanceof MetaApiError) {
      res.status(502).json({ error: "facebook_error", message: err.userMessage });
      return;
    }
    logger.error({ err, userId: req.userId }, "[social] Facebook publish failed");
    res.status(500).json({ error: "publish_failed", message: "Couldn't publish to Facebook. Your Visual Bucs were refunded." });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   WORKER 8 — Creator Streaming Platform: STORIES / POSTS / REACTIONS / SAVES
   ───────────────────────────────────────────────────────────────────────────
   The best of Instagram + Twitter/X, in gold/black luxury — docked on the
   same router (routes/index.ts untouched; every path here is absolute under
   /api, exactly like the Meta auto-post routes above).

   Stories:  POST   /api/stories              (auth) 24h expiry
             GET    /api/stories/feed         (auth) followed creators, newest first
             POST   /api/stories/:id/view     (auth) bump view_count
             POST   /api/stories/:id/reply    (auth) reply → DM (conversations/messages)
             GET/POST/PUT/DELETE /api/stories/highlights (+/:id/stories)
   Posts:    POST   /api/posts                (auth) ≤500 chars, kind post|quote
             GET    /api/feed?mode=chrono|foryou (auth)
             GET    /api/posts/:id            (public) single post + thread context
             GET    /api/posts/:id/replies    (public) thread
             POST   /api/posts/:id/reply|repost|quote (auth)
             GET/PUT/DELETE /api/posts/:id/reply-draft (auth) my saved
                    reply draft for the post (0160; a landed reply
                    retires it)
             DELETE /api/posts/:id            (auth, own)
             GET    /api/posts/:id/analytics  (auth, own) engagement + earning hint
             POST   /api/posts/assist         (auth, 100 Visual Bucs) AI "write it for me"
             POST   /api/posts/:id/poll/vote  (auth)
   React:    POST   /api/react  DELETE /api/react  (auth)
             emoji ∈ {like, love, fire, clap, mindblown}; like is the default.
             Reactions live in their own table — they NEVER write to Worker 1's
             `likes` table (avoids double-counting with the media like buttons).
   Saves:    POST   /api/saves  DELETE /api/saves/:kind/:targetId  (auth)
             GET    /api/saves/mine (auth)
   Discover: GET    /api/trending/topics       hashtag velocity, 24h
             GET    /api/hashtag/:tag/posts    posts for a hashtag
                    (/api/hashtag/:tag itself is the shorts worker's media hub)

   Link-graph rule (standing): @mentions → /artist/:slug, avatars → profiles,
   story viewer header → creator profile, track attachments → /track/:id,
   video attachments → /watch/:id, product attachments → /store/buy/:kind/:id
   (REJECTED at write time if they can't resolve — a product mention with no
   link is a bug), event attachments → /shows, #hashtags → /hashtag/:tag.

   Expiry: every story read filters expires_at > now(). No cron — the
   migration also purges week-old corpses; scheduled posts appear when their
   time comes via the same time-filter trick (scheduled_for <= now()).
   ═══════════════════════════════════════════════════════════════════════════ */

const w8WriteLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.userId ?? (req.ip ? ipKeyGenerator(req.ip) : "unknown"),
  message: { error: "Easy, shark — slow down a little. 🦈" },
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Optional auth for public read surfaces: sets req.userId when a
 *  valid Bearer token rides along, never 401s. Close-friends content
 *  (Stack 9 #7) is enforced at READ time — a public surface can only
 *  serve it to a viewer it can actually identify as in the circle. */
async function optionalAuth(req: Request): Promise<void> {
  if ((req as Request & { userId?: string }).userId) return;
  const h = req.headers["authorization"];
  if (!h?.startsWith("Bearer ")) return;
  try {
    const v = await verifyAccessToken(h.slice(7));
    if (v) (req as Request & { userId?: string }).userId = v.userId;
  } catch { /* viewer stays anonymous — scoped content stays hidden */ }
}

/** Build the read-time audience context for a viewer (Stack 9 #7). */
async function audienceContext(viewerUserId: string | null): Promise<AudienceContext> {
  if (!viewerUserId) {
    return { viewerUserId: null, viewerProfileId: null, followedProfileIds: new Set(), circleAuthorUserIds: new Set(), memberGates: new Map() };
  }
  const [me, followed, circle] = await Promise.all([
    myProfile(viewerUserId),
    db.select({ profileId: followsTable.profileId }).from(followsTable).where(eq(followsTable.followerUserId, viewerUserId)),
    circleAuthorIdsFor(viewerUserId),
  ]);
  return {
    viewerUserId,
    viewerProfileId: me?.id ?? null,
    followedProfileIds: new Set(followed.map((f) => f.profileId)),
    circleAuthorUserIds: circle,
    memberGates: new Map(),
  };
}

/** Members-only posts (Wave 4 #33): load fan-club gate data for the
 *  given authors into the context — each author's tier ladder plus the
 *  viewer's membership rows with them. Batched (two queries for any
 *  number of authors) and memoised on the context: an author already
 *  present is never reloaded. Anonymous viewers load ladders only
 *  (their member set is empty — the teaser still names the tier). */
async function loadMemberGates(ctx: AudienceContext, authorUserIds: Iterable<string>): Promise<void> {
  const wanted = [...new Set(authorUserIds)].filter((id) => id && !ctx.memberGates.has(id));
  if (wanted.length === 0) return;
  const [tierRows, memberRows] = await Promise.all([
    db.select().from(fanTiersTable).where(inArray(fanTiersTable.user_id, wanted)),
    ctx.viewerUserId
      ? db.select().from(fanMembersTable).where(
          and(inArray(fanMembersTable.user_id, wanted), eq(fanMembersTable.fan_user_id, ctx.viewerUserId)),
        )
      : Promise.resolve([] as Array<typeof fanMembersTable.$inferSelect>),
  ]);
  for (const id of wanted) {
    ctx.memberGates.set(id, {
      tiers: orderFanTiers(tierRows.filter((t) => t.user_id === id)),
      members: memberRows.filter((m) => m.user_id === id),
    });
  }
}

/** Filter post rows through read-time audience enforcement. Author
 *  user ids resolve from the profiles table (posts carry profileId). */
async function filterVisiblePosts<T extends { profileId: string; audience: string; minTierId?: string | null; removedAt?: Date | string | null }>(
  rows: T[],
  ctx: AudienceContext,
  profilesById?: Map<string, { userId: string }>,
): Promise<T[]> {
  if (rows.length === 0) return rows;
  let byId = profilesById;
  if (!byId) {
    const ids = [...new Set(rows.map((r) => r.profileId))];
    const profiles = await db.select().from(creatorProfilesTable).where(inArray(creatorProfilesTable.id, ids));
    byId = new Map(profiles.map((pr) => [pr.id, pr]));
  }
  /* Members posts (Wave 4 #33) PASS this filter for every viewer —
     full for qualifying members, the locked teaser for everyone else;
     enrichPosts makes that call per post. Loading the gate data here
     means the teaser decision never has to guess. Removed members
     posts still leave every list, like any removed item. */
  const memberAuthorIds = rows
    .filter((r) => r.audience === "members" && !r.removedAt)
    .map((r) => byId!.get(r.profileId)?.userId)
    .filter((x): x is string => !!x);
  if (memberAuthorIds.length) await loadMemberGates(ctx, memberAuthorIds);
  return rows.filter((r) => {
    /* Moderation removal (Stack-4): list surfaces never serve a
       removed item — not even to its author. The author's honest
       view of their removed item is the single-post read
       (postVisibleTo), which attaches the moderation state. */
    if (r.removedAt) return false;
    const author = byId!.get(r.profileId);
    if (!author) return r.audience !== "close_friends" && r.audience !== "followers" && r.audience !== "members";
    if (r.audience === "members") return true; // full or teaser — enrichPosts decides
    return audienceVisible(r.audience, { userId: author.userId, profileId: r.profileId }, ctx, { minTierId: r.minTierId ?? null });
  });
}

async function myProfile(userId: string) {
  const [p] = await db
    .select()
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, userId))
    .limit(1);
  return p ?? null;
}

function pickProfile(p: typeof creatorProfilesTable.$inferSelect | undefined) {
  if (!p) return null;
  return {
    id: p.id,
    slug: p.slug,
    display_name: p.displayName,
    avatar_url: p.avatarUrl,
    is_verified: p.isVerified,
  };
}

/** Co-post gate for list/read surfaces (Stack-100 #3, #24): a post with
 *  co-author sides is Feed-visible only once BOTH sides have approved
 *  and at least one side still stands behind it. Pending / declined /
 *  fully-withdrawn co-posts never reach a list surface — the two
 *  creators manage them through /api/co-posts/mine. Guarded: before
 *  migration 0205 lands there are no co-post rows and this is a no-op. */
async function filterCoPostVisible<T extends { id: string }>(rows: T[]): Promise<T[]> {
  if (rows.length === 0) return rows;
  const coMap = await loadCoPostsGuarded(rows.map((r) => r.id));
  if (coMap.size === 0) return rows;
  return rows.filter((r) => {
    const co = coMap.get(r.id);
    return !co || isCoPostVisibleInFeed(co);
  });
}

/** One post's read-time FULL-access visibility for a viewer (Stack 9
 *  #7). For a members post (Wave 4 #33) this is the qualifying-member
 *  test only — a non-qualifying viewer is NOT fully visible-to here;
 *  the single-post read serves them the locked teaser instead, while
 *  every other consumer of this predicate (replies, drafts, quote and
 *  repost writes) correctly treats the post as not theirs to touch. */
async function postVisibleTo(
  post: { id?: string; profileId: string; audience: string; minTierId?: string | null; removedAt?: Date | string | null },
  viewerUserId: string | null,
): Promise<boolean> {
  if (post.removedAt) {
    /* Moderation removal (Stack-4): a removed item exists ONLY for
       its own author — who reads it with its moderation state
       attached. For everyone else it does not exist: no single read,
       no replies under it, no quoting or reposting it. */
    if (!viewerUserId) return false;
    const [author] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, post.profileId)).limit(1);
    return !!author && author.userId === viewerUserId;
  }
  /* Co-post gate (Stack-100 #3, #24): a co-post that hasn't gone live
     (or that both sides withdrew) exists only for its two creators —
     for everyone else it is not there to read, reply to, quote or
     repost. A live one-sided co-post stays visible: the remaining
     creator keeps theirs. */
  if (post.id) {
    const coMap = await loadCoPostsGuarded([post.id]);
    const co = coMap.get(post.id);
    if (co && !isCoPostVisibleInFeed(co)) {
      return !!viewerUserId && co.sides.some((s) => s.userId === viewerUserId);
    }
  }
  if (post.audience === "public") return true;
  const [author] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, post.profileId)).limit(1);
  if (!author) return false;
  const ctx = await audienceContext(viewerUserId);
  if (post.audience === "members") await loadMemberGates(ctx, [author.userId]);
  return audienceVisible(post.audience, { userId: author.userId, profileId: post.profileId }, ctx, { minTierId: post.minTierId ?? null });
}

/* Story DTO, field-by-field: the frontend Story contract
   (lib/social-api.ts) is snake_case — StoryViewer reads expires_at /
   media_kind / media_url. A raw row spread shipped camelCase table
   keys and the viewer silently broke. author is the pickProfile shape
   (null where the endpoint never joined the author). */
function toStoryDto(
  s: typeof storiesTable.$inferSelect,
  author: ReturnType<typeof pickProfile>,
) {
  return {
    id: s.id,
    profile_id: s.profileId,
    media_url: s.mediaUrl,
    media_kind: s.mediaKind,
    caption: s.caption,
    audience: s.audience ?? "public",
    view_count: s.viewCount,
    expires_at: s.expiresAt,
    created_at: s.createdAt,
    author,
  };
}

/* Highlight DTO, field-by-field: the frontend StoryHighlight contract
   (lib/social-api.ts) is snake_case — profile-sections gates the cover
   image on h.cover_url. GET /stories/highlights shipped the raw rows,
   so cover_url/story_ids/profile_id never arrived and every highlight
   ring fell back to the ✦ placeholder. */
function toHighlightDto(h: typeof storyHighlightsTable.$inferSelect) {
  return {
    id: h.id,
    profile_id: h.profileId,
    title: h.title,
    cover_url: h.coverUrl,
    story_ids: h.storyIds,
    created_at: h.createdAt,
  };
}

function extractHashtags(body: string): string[] {
  const out = new Set<string>();
  const re = /(^|[\s(])#([A-Za-z0-9_]{2,40})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) out.add(m[2].toLowerCase());
  return [...out];
}

function extractMentions(body: string): string[] {
  const out = new Set<string>();
  const re = /(^|[\s(])@([a-z0-9][a-z0-9-]{1,38}[a-z0-9])/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) out.add(m[2].toLowerCase());
  return [...out];
}

async function notifyUser(userId: string, kind: string, title: string, body: string, link: string) {
  try {
    await db.insert(notificationsTable).values({ userId, kind, title, body, link });
  } catch {
    /* best-effort — never break the write path over a notification */
  }
}

/* ── Mention push (push wiring #8) ───────────────────────────────────────
   The one mention site (post creation) rides the event door instead
   of the bell-only helper: the bell still always lands, and the ping
   obeys the mentioned creator's "mentions" preference. The mention is
   created exactly once per post (extractMentions dedupes handles and
   the caller excludes the author), so the insert is the moment. The
   other social kinds (replies, quotes, reposts) keep the bell-only
   helper — they are "social" interactions, not mentions. */
type MentionEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _mentionEventNotifier: MentionEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setMentionEventNotifier(fn: MentionEventNotifier | null): void {
  _mentionEventNotifier = fn ?? notifyUserEvent;
}

export async function notifyMention(userId: string, title: string, body: string, link: string): Promise<void> {
  try {
    await _mentionEventNotifier({ userId, category: "mentions", kind: "mention", title, body, link });
  } catch {
    /* best-effort — never break the write path over a notification */
  }
}

/** DE-17: a notification must land ON the thing it announces — the
 *  post's own page (/post/:id, backed by GET /posts/:id) — never the
 *  feed's front door. Every post-alert kind links the post that
 *  carries the action the alert describes. */
function postNotificationLink(postId: string): string {
  return `/post/${postId}`;
}

/* ── Link-graph guard: attachments that promise a destination must deliver ── */
const attachmentSchema = z
  .object({
    kind: z.string(),
    /* #29: creator-written / AI-suggested accessibility description of
       the attachment's image — sanitized (sanitizeAttachmentAlts) before
       it is stored in media_urls JSONB; renders as alt on public surfaces. */
    alt: z.string().max(ALT_TEXT_MAX_CHARS).optional(),
    url: z.string().max(2000).optional(),
    id: z.string().max(100).optional(),
    title: z.string().max(200).optional(),
    thumb: z.string().max(2000).optional(),
    artwork: z.string().max(2000).optional(),
    image: z.string().max(2000).optional(),
    artistSlug: z.string().max(60).optional(),
    kindSlug: z.string().max(60).optional(),
    storeSlug: z.string().max(60).optional(),
    date: z.string().max(60).optional(),
    venue: z.string().max(200).optional(),
  })
  .passthrough();

function assertLinkable(att: z.infer<typeof attachmentSchema>) {
  /* A post with a product mention that doesn't link to the product is a bug —
     reject it at write time. Same for sounds and events. */
  if (att.kind === "product" && !(att.id && att.kindSlug)) {
    throw new Error("Product attachments must include id + kindSlug so they link to /store/buy/:kind/:id.");
  }
  if ((att.kind === "track" || att.kind === "watch") && !att.id) {
    throw new Error("Sound/video attachments must include the media id so they link to /track/:id or /watch/:id.");
  }
  if (att.kind === "event" && !att.id) {
    throw new Error("Event attachments must include the event id so they link to /shows.");
  }
}

const createPostSchema = z.object({
  body: z.string().trim().min(1).max(500),
  media_urls: z.array(attachmentSchema).max(10).optional().default([]),
  kind: z.enum(["post", "quote"]).optional().default("post"),
  reply_to: z.string().uuid().optional().nullable(),
  quote_of: z.string().uuid().optional().nullable(),
  group_id: z.string().uuid().optional().nullable(),
  scheduled_for: z.string().datetime().optional().nullable(),
  audience: z.enum(["public", "followers", "close_friends", "members"]).optional().default("public"),
  /* Members posts (Wave 4 #33): the minimum fan tier on the AUTHOR's
     own ladder that opens the post ("this tier and up"). Omitted /
     null = any member. Validated against the author's own tiers in
     the handler; stored only for the members audience. */
  min_tier_id: z.string().uuid().optional().nullable(),
  /* Content warnings (Wave 4 #40): the AUTHOR's own labels for this
     post, any subset of the fixed set. Only the create route (and the
     author-only PATCH below) ever writes them — nobody can label
     another creator's post. */
  content_warnings: z.array(z.enum(CONTENT_WARNING_LABELS)).max(CONTENT_WARNING_LABELS.length).optional().default([]),
  poll: z.array(z.string().trim().min(1).max(80)).min(2).max(4).optional(),
});

type EnrichedPost = Record<string, unknown> & {
  author: ReturnType<typeof pickProfile>;
  viewer_emoji: string | null;
  viewer_saved: boolean;
  reaction_counts: Record<string, number>;
  quoted: EnrichedPost | null;
  poll: { options: Array<{ id: string; option_text: string; vote_count: number }>; viewer_option_id: string | null } | null;
};

async function enrichPosts(
  rows: Array<typeof postsTable.$inferSelect>,
  viewerUserId: string | null,
): Promise<EnrichedPost[]> {
  if (rows.length === 0) return [];
  const postIds = rows.map((p) => p.id);
  const profileIds = [...new Set(rows.map((p) => p.profileId))];

  const [profiles, reactions, saves, quotesPkg, pollOpts] = await Promise.all([
    db.select().from(creatorProfilesTable).where(inArray(creatorProfilesTable.id, profileIds)),
    db.select().from(reactionsTable).where(
      and(eq(reactionsTable.targetKind, "post"), inArray(reactionsTable.targetId, postIds)),
    ),
    viewerUserId
      ? db.select().from(savesTable).where(
          and(eq(savesTable.userId, viewerUserId), eq(savesTable.kind, "post"), inArray(savesTable.targetId, postIds)),
        )
      : Promise.resolve([]),
    (async () => {
      const qids = [...new Set(rows.map((p) => p.quoteOf).filter((x): x is string => !!x))];
      if (qids.length === 0) return { enriched: [] as EnrichedPost[], raw: [] as Array<typeof postsTable.$inferSelect> };
      const qp = await db.select().from(postsTable).where(inArray(postsTable.id, qids));
      return { enriched: await enrichPosts(qp, viewerUserId), raw: qp };
    })(),
    db.select().from(pollOptionsTable).where(inArray(pollOptionsTable.postId, postIds)).orderBy(pollOptionsTable.position),
  ]);
  const quotes = quotesPkg.enriched;

  /* Quoted-post enforcement (Stack 9 #7): a quote EMBEDS another
     post — if the viewer can't see the quoted post, it renders as
     null, exactly like a deleted quote. Members quotes (Wave 4 #33)
     are NOT judged here: the recursive enrich above already built
     each quoted post's DTO as full-or-teaser for this viewer, which
     is the honest embed — a locked members post shows its lock card
     inside the quote, never its content. */
  const invisibleQuoteIds = new Set<string>();
  if (viewerUserId) {
    const scopedQuotes = quotes.filter((q) => (q as { audience?: string }).audience && (q as { audience?: string }).audience !== "public" && (q as { audience?: string }).audience !== "members");
    if (scopedQuotes.length) {
      const ctx = await audienceContext(viewerUserId);
      const qProfileIds = [...new Set(scopedQuotes.map((q) => String((q as { profile_id?: string }).profile_id)))];
      const qProfiles = await db.select().from(creatorProfilesTable).where(inArray(creatorProfilesTable.id, qProfileIds));
      const qById = new Map(qProfiles.map((pr) => [pr.id, pr]));
      for (const q of scopedQuotes) {
        const author = qById.get(String((q as { profile_id?: string }).profile_id));
        if (!author || !audienceVisible(String((q as { audience?: string }).audience), { userId: author.userId, profileId: author.id }, ctx)) {
          invisibleQuoteIds.add(String(q.id));
        }
      }
    }
  }
  /* Moderation removal (Stack-4): a quote EMBEDS another post — a
     removed one renders as null, exactly like a deleted quote, for
     everyone except the removed post's own author. */
  const removedQuotes = quotesPkg.raw.filter((q) => q.removedAt);
  if (removedQuotes.length) {
    const me = viewerUserId ? await myProfile(viewerUserId) : null;
    for (const q of removedQuotes) {
      if (!me || q.profileId !== me.id) invisibleQuoteIds.add(q.id);
    }
  }
  const pmap = new Map(profiles.map((p) => [p.id, p]));
  /* Co-posts (Stack-100 #3, #24): attach BOTH author sides + the derived
     consent state. The counts on the DTO stay the post row's own single
     set — co_authors is attribution, never an extra engagement tally.
     Guarded: pre-migration 0205 the map is empty and every post reads
     exactly as before. */
  const coMap = await loadCoPostsGuarded(postIds);
  const coProfileIds = [...new Set([...coMap.values()].flatMap((co) => co.sides.map((s) => s.profileId)))].filter(
    (id) => !pmap.has(id),
  );
  const allProfiles = new Map(pmap);
  if (coProfileIds.length > 0) {
    const extra = await fetchProfilesById(coProfileIds);
    for (const [id, p] of extra) allProfiles.set(id, p);
  }
  const qmap = new Map(quotes.map((q) => [String(q.id), q]));
  const countMap = new Map<string, Record<string, number>>();
  const viewerEmoji = new Map<string, string>();
  for (const r of reactions) {
    const c = countMap.get(r.targetId) ?? {};
    c[r.emoji] = (c[r.emoji] ?? 0) + 1;
    countMap.set(r.targetId, c);
    if (viewerUserId && r.userId === viewerUserId) viewerEmoji.set(r.targetId, r.emoji);
  }
  const savedSet = new Set(saves.map((s) => s.targetId));
  const pollMap = new Map<string, Array<typeof pollOptionsTable.$inferSelect>>();
  for (const o of pollOpts) {
    const arr = pollMap.get(o.postId) ?? [];
    arr.push(o);
    pollMap.set(o.postId, arr);
  }
  let viewerVotes = new Map<string, string>();
  if (viewerUserId) {
    const vv = await db.select().from(pollVotesTable).where(
      and(eq(pollVotesTable.userId, viewerUserId), inArray(pollVotesTable.postId, postIds)),
    );
    viewerVotes = new Map(vv.map((v) => [v.postId, v.optionId]));
  }

  /* Members-only posts (Wave 4 #33): evaluate the fan-club gate for
     every members post in the batch. Qualifying members (and the
     author) get the full DTO below; everyone else gets the locked
     teaser — body, media, poll and quote embed never leave the
     server. Evaluated HERE, in the one place every post DTO is
     built, so no surface can forget: feed, single post, hashtag,
     saves and quote embeds (via the recursion above) all pass
     through this map. */
  const memberLocks = new Map<string, MemberPostLock>();
  const minTierByPost = new Map<string, { id: string; name: string } | null>();
  const memberRows = rows.filter((p) => p.audience === "members");
  if (memberRows.length) {
    const mctx = await audienceContext(viewerUserId);
    await loadMemberGates(
      mctx,
      memberRows.map((p) => pmap.get(p.profileId)?.userId).filter((x): x is string => !!x),
    );
    for (const p of memberRows) {
      const authorProfile = pmap.get(p.profileId);
      const gate = authorProfile ? mctx.memberGates.get(authorProfile.userId) : undefined;
      const minTier = p.minTierId && gate ? gate.tiers.find((t) => t.id === p.minTierId) : undefined;
      minTierByPost.set(p.id, minTier ? { id: minTier.id, name: minTier.name } : null);
      if (!authorProfile || !gate) {
        /* No resolvable author/gate — lock it down rather than guess. */
        memberLocks.set(p.id, {
          required_tier: null,
          creator_user_id: "",
          join_url: "/memberships",
          viewer_status: "not_member",
          viewer_tier: null,
          message: "This post is for members only. Join the fan club to read it.",
        });
        continue;
      }
      if (viewerUserId && authorProfile.userId === viewerUserId) continue; // the author reads their own
      const evaluation = evaluateMemberPost(gate, p.minTierId ?? null);
      if (!evaluation.hasAccess) {
        memberLocks.set(p.id, buildMemberPostLock({
          authorUserId: authorProfile.userId,
          authorDisplayName: authorProfile.displayName,
          evaluation,
        }));
      }
    }
  }

  /* Content warnings (Wave 4 #40): the viewer's own always-hide
     labels, loaded once per batch and only when the batch actually
     carries a labelled post — unlabelled batches never touch the
     preferences table. The decision itself is lib/content-warnings'
     contentCoverFor, applied per post in the map below. */
  let viewerHiddenLabels: ReturnType<typeof normalizeContentWarnings> = [];
  if (viewerUserId && rows.some((p) => ((p.contentWarnings ?? []) as string[]).length > 0)) {
    const [pref] = await db.select().from(contentWarningPreferencesTable)
      .where(eq(contentWarningPreferencesTable.userId, viewerUserId)).limit(1);
    viewerHiddenLabels = normalizeContentWarnings(pref?.hiddenLabels ?? []);
  }

  /* Stored media values may be storage refs (mirrored at save) — mint
     fresh URLs for attachments + author avatars on every read. Quoted
     posts arrive already refreshed via the recursive call above. */
  return (await Promise.all(
    rows.map(async (p) => {
      const author = pickProfile(pmap.get(p.profileId));
      const authorDto = author
        ? {
            ...author,
            avatar_url: author.avatar_url ? await refreshSupabaseStorageUrl(author.avatar_url) : author.avatar_url,
          }
        : author;
      const lock = memberLocks.get(p.id);
      if (lock) {
        /* The locked teaser (Wave 4 #33): the post exists, it's
           members-only, here's the door — and nothing else. The
           counts are the post's public shape (a locked post on any
           membership platform shows its shape); the words, the media,
           the poll and the quote embed are the content, and they
           stay on the server. */
        return {
          id: p.id,
          profile_id: p.profileId,
          body: "",
          media_urls: [],
          kind: p.kind,
          reply_to: p.replyTo,
          quote_of: null,
          repost_of: p.repostOf,
          group_id: p.groupId,
          scheduled_for: p.scheduledFor,
          audience: p.audience,
          min_tier_id: p.minTierId ?? null,
          min_tier: minTierByPost.get(p.id) ?? null,
          member_lock: lock,
          /* The lock dominates (Wave 4 #40 composition): the labels
             still ride the teaser — they are metadata, and a member
             deciding whether to join deserves to know the post is
             labelled too — but there is no cover to lift and no reveal
             behind a lock the viewer hasn't opened. */
          content_warnings: normalizeContentWarnings(p.contentWarnings ?? []),
          content_cover: null,
          like_count: p.likeCount,
          repost_count: p.repostCount,
          reply_count: p.replyCount,
          created_at: p.createdAt,
          moderation_removed: false,
          removal_reason: null,
          is_co_post: coMap.has(p.id),
          co_post_state: coMap.has(p.id) ? deriveCoPostState(coMap.get(p.id)!) : null,
          co_authors: coMap.has(p.id) ? coAuthorSummaries(coMap.get(p.id)!, allProfiles) : [],
          author: authorDto,
          viewer_emoji: null,
          viewer_saved: savedSet.has(p.id),
          reaction_counts: {},
          quoted: null,
          poll: null,
        };
      }
      /* DTO built field-by-field (the toPublicProfile pattern): the
         frontend contract (FeedPost in lib/social-api.ts) is snake_case
         end to end, so the camelCase table keys must never leak through
         a raw spread — media, timestamps and counts silently broke when
         they did (post.media_urls / created_at / *_count all read
         snake_case on the client). */
      /* Content warnings (Wave 4 #40): a labelled post's media is
         covered for everyone but its author — media_urls leaves EMPTY
         and content_cover names the warning, so the raw URL reaches no
         client that hasn't explicitly revealed this one item. The
         quoted post inside a quote was judged by the recursive call
         above under its own labels, never this post's. */
      const cwLabels = normalizeContentWarnings(p.contentWarnings ?? []);
      const cwCover = contentCoverFor({
        labels: cwLabels,
        mediaCount: (p.mediaUrls ?? []).length,
        isAuthor: !!viewerUserId && pmap.get(p.profileId)?.userId === viewerUserId,
        viewerHiddenLabels,
      });
      return {
        id: p.id,
        profile_id: p.profileId,
        body: p.body,
        media_urls: cwCover ? [] : await refreshSupabaseStorageUrlsDeep(p.mediaUrls ?? []),
        kind: p.kind,
        reply_to: p.replyTo,
        quote_of: p.quoteOf,
        repost_of: p.repostOf,
        group_id: p.groupId,
        scheduled_for: p.scheduledFor,
        audience: p.audience,
        min_tier_id: p.minTierId ?? null,
        min_tier: minTierByPost.get(p.id) ?? null,
        member_lock: null,
        content_warnings: cwLabels,
        content_cover: cwCover,
        like_count: p.likeCount,
        repost_count: p.repostCount,
        reply_count: p.replyCount,
        created_at: p.createdAt,
        /* Moderation state (Stack-4): read enforcement means a
           removed post only ever reaches this DTO for its own
           author (or embedded in their own view of a quote) — the
           flag + reason CATEGORY are for that author's honest
           "Removed by moderation" state. The admin's note and
           identity never ride this DTO. */
        moderation_removed: !!p.removedAt,
        removal_reason: p.removedAt ? (p.removalReason ?? null) : null,
        /* Co-post attribution (Stack-100 #3, #24): both creators, in
           side order, plus the consent state. A withdrawn side stays
           listed with status "withdrawn" for the remaining author's
           honest record, but the card only bylines sides still
           standing (status "accepted"). */
        is_co_post: coMap.has(p.id),
        co_post_state: coMap.has(p.id) ? deriveCoPostState(coMap.get(p.id)!) : null,
        co_authors: coMap.has(p.id) ? coAuthorSummaries(coMap.get(p.id)!, allProfiles) : [],
        author: authorDto,
        viewer_emoji: viewerEmoji.get(p.id) ?? null,
        viewer_saved: savedSet.has(p.id),
        reaction_counts: countMap.get(p.id) ?? {},
        quoted: p.quoteOf ? (invisibleQuoteIds.has(p.quoteOf) ? null : (qmap.get(p.quoteOf) ?? null)) : null,
        poll: pollMap.has(p.id)
          ? {
              options: (pollMap.get(p.id) ?? []).map((o) => ({ id: o.id, option_text: o.optionText, vote_count: o.voteCount })),
              viewer_option_id: viewerVotes.get(p.id) ?? null,
            }
          : null,
      };
    }),
  )) as EnrichedPost[];
}

function publishedOnly() {
  /* Published = not scheduled for the future AND not removed by
     moderation (Stack-4). Every list read (feed, replies, hashtag,
     trending) goes through this gate, so a removed item leaves all
     of them at once; the single-post read applies the author-only
     exception in postVisibleTo instead. */
  return and(
    or(isNull(postsTable.scheduledFor), lte(postsTable.scheduledFor, new Date())),
    isNull(postsTable.removedAt),
  );
}

/* ════════════════ STORIES ════════════════ */

const createStorySchema = z.object({
  media_url: z.string().url().max(2000),
  media_kind: z.enum(["image", "video"]).optional().default("image"),
  caption: z.string().max(280).optional().default(""),
  audience: z.enum(["public", "followers", "close_friends"]).optional().default("public"),
});

router.post("/stories", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile", message: "Create your creator profile first — then your stories live there for 24 hours." });
    const parsed = createStorySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const [story] = await db.insert(storiesTable).values({
      profileId: me.id,
      mediaUrl:
        (await mirrorExternalMediaUrl(parsed.data.media_url, {
          kind: parsed.data.media_kind === "video" ? "video" : "image",
          ownerKey: req.userId!,
        })) ?? parsed.data.media_url,
      mediaKind: parsed.data.media_kind,
      caption: parsed.data.caption,
      audience: parsed.data.audience,
      expiresAt: new Date(Date.now() + 24 * 3600_000),
    }).returning();
    return res.status(201).json({ story: await refreshSupabaseStorageUrlsDeep(story) });
  } catch (err) {
    return res.status(500).json({ error: "story_failed", message: "Couldn't post that story." });
  }
});

router.get("/stories/feed", requireAuth, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    const followed = await db.select({ profileId: followsTable.profileId })
      .from(followsTable).where(eq(followsTable.followerUserId, req.userId!));
    const ids = new Set(followed.map((f) => f.profileId));
    if (me) ids.add(me.id);
    /* Circle authors (Stack 9 #7): their close-friends stories are
       for the viewer even when the viewer doesn't follow them. */
    const circleRows = await db.select({ profileId: closeFriendsTable.owner_profile_id })
      .from(closeFriendsTable).where(eq(closeFriendsTable.friend_user_id, req.userId!));
    for (const c of circleRows) ids.add(c.profileId);
    if (ids.size === 0) return res.json({ stories: [] });
    /* Opportunistic corpse purge — expiry itself needs no cron. */
    db.delete(storiesTable).where(lt(storiesTable.expiresAt, new Date(Date.now() - 7 * 86400_000))).catch(() => {});
    const idArr = [...ids];
    const [rows, profiles] = await Promise.all([
      db.select().from(storiesTable)
        .where(and(inArray(storiesTable.profileId, idArr), gt(storiesTable.expiresAt, new Date())))
        .orderBy(desc(storiesTable.createdAt)).limit(200),
      db.select().from(creatorProfilesTable).where(inArray(creatorProfilesTable.id, idArr)),
    ]);
    const pmap = new Map(profiles.map((p) => [p.id, p]));
    /* Read-time audience enforcement (Stack 9 #7): the feed query is
       follow-scoped, but close-friends stories need the circle check
       too — a follower who isn't in the circle must not receive them.
       Authors outside the follow set (circle members the viewer
       doesn't follow) are added when they scoped to the circle. */
    const ctx = await audienceContext(req.userId!);
    const visible = rows.filter((st) => {
      const author = pmap.get(st.profileId);
      if (!author) return false;
      return audienceVisible(st.audience ?? "public", { userId: author.userId, profileId: st.profileId }, ctx);
    });
    return res.json(await refreshSupabaseStorageUrlsDeep({
      stories: visible.map((s) => toStoryDto(s, pickProfile(pmap.get(s.profileId)))),
    }));
  } catch (err) {
    return res.status(500).json({ error: "stories_feed_failed" });
  }
});

router.post("/stories/:id/view", requireAuth, async (req: Request, res: Response) => {
  try {
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const [storyRow] = await db.select().from(storiesTable).where(eq(storiesTable.id, id)).limit(1);
    if (!storyRow) return res.status(404).json({ error: "not_found" });
    if ((storyRow.audience ?? "public") !== "public") {
      const [authorProfile] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, storyRow.profileId)).limit(1);
      const ctx = await audienceContext(req.userId!);
      if (!authorProfile || !audienceVisible(storyRow.audience, { userId: authorProfile.userId, profileId: storyRow.profileId }, ctx)) {
        return res.status(404).json({ error: "not_found" });
      }
    }
    await db.update(storiesTable)
      .set({ viewCount: sql`${storiesTable.viewCount} + 1` })
      .where(eq(storiesTable.id, id));
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: "view_failed" });
  }
});

/* Story reply → DM: opens (or reuses) the canonical conversation with the
   story owner and drops the reply in as a message. */
const storyReplySchema = z.object({ body: z.string().trim().min(1).max(500) });

router.post("/stories/:id/reply", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const parsed = storyReplySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const [story] = await db.select().from(storiesTable).where(eq(storiesTable.id, id)).limit(1);
    if (!story) return res.status(404).json({ error: "not_found" });
    const [owner] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, story.profileId)).limit(1);
    if ((story.audience ?? "public") !== "public") {
      const ctx = await audienceContext(req.userId!);
      if (!owner || !audienceVisible(story.audience, { userId: owner.userId, profileId: story.profileId }, ctx)) {
        return res.status(404).json({ error: "not_found" });
      }
    }
    if (!owner) return res.status(404).json({ error: "not_found" });
    if (owner.userId === req.userId) return res.status(400).json({ error: "own_story", message: "That's your own story — no need to DM yourself. 🦈" });
    const [a, b] = [req.userId!, owner.userId].sort();
    let [conv] = await db.select().from(conversationsTable)
      .where(and(eq(conversationsTable.participantA, a), eq(conversationsTable.participantB, b))).limit(1);
    if (!conv) {
      [conv] = await db.insert(conversationsTable)
        .values({ participantA: a, participantB: b, requestedBy: req.userId! })
        .returning();
    }
    const [msg] = await db.insert(messagesTable).values({
      conversationId: conv.id,
      senderUserId: req.userId!,
      body: `↩️ Story reply: ${parsed.data.body}`,
    }).returning();
    await db.update(conversationsTable).set({ lastMessageAt: new Date() }).where(eq(conversationsTable.id, conv.id));
    await notifyUser(owner.userId, "story_reply", "New story reply 💬",
      `${parsed.data.body.slice(0, 120)}`, `/messages?to=${req.userId}`);
    return res.status(201).json({ message: msg, conversation_id: conv.id });
  } catch (err) {
    return res.status(500).json({ error: "reply_failed", message: "Couldn't send that reply." });
  }
});

/* ── Highlights CRUD (owner-only) ── */

/* Public: unexpired stories for one profile — powers the /artist/:slug
   profile page stories section (Worker 4 mount). */
router.get("/stories/by-profile/:profileId", async (req: Request, res: Response) => {
  try {
    await optionalAuth(req);
    const profileId = String(req.params["profileId"]);
    if (!UUID_RE.test(profileId)) return res.status(400).json({ error: "invalid_id" });
    const allRows = await db.select().from(storiesTable)
      .where(and(eq(storiesTable.profileId, profileId), gt(storiesTable.expiresAt, new Date())))
      .orderBy(desc(storiesTable.createdAt)).limit(50);
    /* Read-time audience enforcement (Stack 9 #7): anonymous and
       non-circle viewers never receive close-friends stories here. */
    const [authorProfile] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, profileId)).limit(1);
    const viewerId = (req as Request & { userId?: string }).userId ?? null;
    const ctx = await audienceContext(viewerId);
    const rows = authorProfile
      ? allRows.filter((st) => audienceVisible(st.audience ?? "public", { userId: authorProfile.userId, profileId }, ctx))
      : [];
    /* Same Story[] contract as the feed — the profile page's stories
       section consumes this payload as snake_case Story objects. */
    return res.json({ stories: rows.map((s) => toStoryDto(s, null)) });
  } catch {
    return res.status(500).json({ error: "stories_failed" });
  }
});

router.get("/stories/highlights", requireAuth, async (req: Request, res: Response) => {
  try {
    /* ?profile_id= views anyone's highlights (profile page); without it, mine. */
    const pid = String(req.query["profile_id"] ?? "");
    let profileId: string | null = null;
    if (UUID_RE.test(pid)) {
      profileId = pid;
    } else {
      const me = await myProfile(req.userId!);
      if (!me) return res.json({ highlights: [] });
      profileId = me.id;
    }
    const rows = await db.select().from(storyHighlightsTable)
      .where(eq(storyHighlightsTable.profileId, profileId))
      .orderBy(desc(storyHighlightsTable.createdAt));
    /* Refresh first (re-signs the cover URL), then map to the DTO. */
    const refreshed = await refreshSupabaseStorageUrlsDeep(rows);
    return res.json({ highlights: refreshed.map((h) => toHighlightDto(h)) });
  } catch {
    return res.status(500).json({ error: "highlights_failed" });
  }
});

const highlightSchema = z.object({
  title: z.string().trim().min(1).max(60),
  cover_url: z.string().url().max(2000).optional().nullable(),
  story_ids: z.array(z.string().uuid()).max(100).optional().default([]),
});

router.post("/stories/highlights", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile" });
    const parsed = highlightSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const [h] = await db.insert(storyHighlightsTable).values({
      profileId: me.id,
      title: parsed.data.title,
      coverUrl: (await mirrorExternalMediaUrl(parsed.data.cover_url ?? null, { kind: "image", ownerKey: req.userId! })) ?? null,
      storyIds: parsed.data.story_ids,
    }).returning();
    return res.status(201).json({ highlight: await refreshSupabaseStorageUrlsDeep(h) });
  } catch {
    return res.status(500).json({ error: "highlight_failed" });
  }
});

async function ownHighlight(req: Request) {
  const me = await myProfile(req.userId!);
  if (!me) return null;
  const [h] = await db.select().from(storyHighlightsTable)
    .where(and(eq(storyHighlightsTable.id, String(req.params["id"])), eq(storyHighlightsTable.profileId, me.id)))
    .limit(1);
  return h ?? null;
}

router.put("/stories/highlights/:id", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const h = await ownHighlight(req);
    if (!h) return res.status(404).json({ error: "not_found" });
    const parsed = highlightSchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const [updated] = await db.update(storyHighlightsTable).set({
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.cover_url !== undefined
        ? { coverUrl: (await mirrorExternalMediaUrl(parsed.data.cover_url, { kind: "image", ownerKey: req.userId! })) ?? parsed.data.cover_url }
        : {}),
      ...(parsed.data.story_ids !== undefined ? { storyIds: parsed.data.story_ids } : {}),
    }).where(eq(storyHighlightsTable.id, h.id)).returning();
    return res.json({ highlight: await refreshSupabaseStorageUrlsDeep(updated) });
  } catch {
    return res.status(500).json({ error: "highlight_failed" });
  }
});

router.delete("/stories/highlights/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const h = await ownHighlight(req);
    if (!h) return res.status(404).json({ error: "not_found" });
    await db.delete(storyHighlightsTable).where(eq(storyHighlightsTable.id, h.id));
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: "highlight_failed" });
  }
});

router.post("/stories/highlights/:id/stories", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const h = await ownHighlight(req);
    if (!h) return res.status(404).json({ error: "not_found" });
    const parsed = z.object({ story_ids: z.array(z.string().uuid()).min(1).max(100) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const merged = [...new Set([...(h.storyIds ?? []), ...parsed.data.story_ids])].slice(0, 100);
    const [updated] = await db.update(storyHighlightsTable)
      .set({ storyIds: merged })
      .where(eq(storyHighlightsTable.id, h.id)).returning();
    return res.json({ highlight: await refreshSupabaseStorageUrlsDeep(updated) });
  } catch {
    return res.status(500).json({ error: "highlight_failed" });
  }
});

/* ════════════════ POSTS ════════════════ */

router.post("/posts", requireAuth, postingGate, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile", message: "Create your creator profile first — posting is free, the profile is your stage." });
    const parsed = createPostSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const d = parsed.data;
    try {
      d.media_urls.forEach(assertLinkable);
    } catch (e) {
      return res.status(400).json({ error: "unlinked_attachment", message: (e as Error).message });
    }

    let kind: string = d.kind;
    if (d.reply_to) {
      const [parent] = await db.select().from(postsTable).where(eq(postsTable.id, d.reply_to)).limit(1);
      if (!parent) return res.status(404).json({ error: "reply_target_missing" });
      if (!(await postVisibleTo(parent, req.userId!))) return res.status(404).json({ error: "reply_target_missing" });
      kind = "thread_reply";
    }
    let quoteTarget: typeof postsTable.$inferSelect | null = null;
    if (d.quote_of) {
      const [q] = await db.select().from(postsTable).where(eq(postsTable.id, d.quote_of)).limit(1);
      if (!q) return res.status(404).json({ error: "quote_target_missing" });
      if (!(await postVisibleTo(q, req.userId!))) return res.status(404).json({ error: "quote_target_missing" });
      quoteTarget = q;
      kind = "quote";
    }
    const scheduledFor = d.scheduled_for ? new Date(d.scheduled_for) : null;
    if (scheduledFor && scheduledFor.getTime() <= Date.now()) {
      return res.status(400).json({ error: "bad_schedule", message: "Schedule it in the future — the cheat code can't time-travel. 🦈" });
    }

    /* Members posts (Wave 4 #33): the floor tier must be one of the
       AUTHOR's own fan tiers — a creator can only gate to their own
       club's ladder. Any other audience stores no floor at all. */
    let minTierId: string | null = null;
    if (d.audience === "members" && d.min_tier_id) {
      const [tier] = await db.select({ id: fanTiersTable.id }).from(fanTiersTable)
        .where(and(eq(fanTiersTable.id, d.min_tier_id), eq(fanTiersTable.user_id, req.userId!)))
        .limit(1);
      if (!tier) {
        return res.status(400).json({ error: "bad_min_tier", message: "That tier isn't one of yours — pick one of your own fan tiers as the floor, or leave the post open to every member." });
      }
      minTierId = d.min_tier_id;
    }

    const [post] = await db.insert(postsTable).values({
      profileId: me.id,
      body: d.body,
      mediaUrls: sanitizeAttachmentAlts(await mirrorAttachments(d.media_urls, req.userId!)) as unknown as Attachment[],
      kind,
      replyTo: d.reply_to ?? null,
      quoteOf: d.quote_of ?? null,
      groupId: d.group_id ?? null,
      scheduledFor,
      audience: d.audience,
      minTierId,
      contentWarnings: normalizeContentWarnings(d.content_warnings),
    }).returning();

    if (d.poll && d.poll.length >= 2 && !scheduledFor) {
      await db.insert(pollOptionsTable).values(
        d.poll.map((text, i) => ({ postId: post.id, optionText: text, position: i })),
      );
    }
    if (d.reply_to) {
      await db.update(postsTable)
        .set({ replyCount: sql`${postsTable.replyCount} + 1` })
        .where(eq(postsTable.id, d.reply_to));
    }

    /* @mentions → notify the mentioned creators (their handle links to /artist/:slug).
       A members post's words are members-only content (Wave 4 #33): the
       mention still notifies, but the body excerpt never rides along —
       the mentioned creator reads the post itself if they qualify. */
    const mentions = extractMentions(d.body);
    if (mentions.length > 0) {
      const mentioned = await db.select().from(creatorProfilesTable).where(inArray(creatorProfilesTable.slug, mentions));
      for (const m of mentioned) {
        if (m.userId !== req.userId) {
          await notifyMention(m.userId, `${me.displayName} mentioned you 📣`,
            d.audience === "members" ? "" : d.body.slice(0, 120), postNotificationLink(post.id));
        }
      }
    }
    if (d.reply_to) {
      const [parent] = await db.select().from(postsTable).where(eq(postsTable.id, d.reply_to)).limit(1);
      if (parent) {
        const [pa] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, parent.profileId)).limit(1);
        if (pa && pa.userId !== req.userId) {
          await notifyUser(pa.userId, "post_reply", `${me.displayName} replied to you 💬`, d.body.slice(0, 120), postNotificationLink(post.id));
        }
      }
    }
    if (quoteTarget) {
      const [qa] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, quoteTarget.profileId)).limit(1);
      if (qa && qa.userId !== req.userId) {
        await notifyUser(qa.userId, "post_quote", `${me.displayName} quoted your post 🔁`, d.body.slice(0, 120), postNotificationLink(post.id));
      }
    }

    const [enriched] = await enrichPosts([post], req.userId!);
    return res.status(201).json({ post: enriched });
  } catch (err) {
    return res.status(500).json({ error: "post_failed", message: "Couldn't publish that post." });
  }
});

/**
 * Per-creator affinity for a viewer, from behavior already recorded:
 * reactions on the creator's posts, likes on their tracks/videos,
 * plays of their tracks/videos, and follows. Weighted per
 * lib/for-you.ts AFFINITY_WEIGHTS. Bounded reads (latest 500 each).
 */
async function computeAffinity(viewerUserId: string): Promise<Map<string, number>> {
  const counts = new Map<string, { reactions: number; likes: number; plays: number; follows: number }>();
  const bump = (profileId: string, key: "reactions" | "likes" | "plays" | "follows") => {
    const c = counts.get(profileId) ?? { reactions: 0, likes: 0, plays: 0, follows: 0 };
    c[key] += 1;
    counts.set(profileId, c);
  };
  const [reactions, likes, plays, follows] = await Promise.all([
    db.select().from(reactionsTable).where(and(eq(reactionsTable.userId, viewerUserId), eq(reactionsTable.targetKind, "post"))).limit(500),
    db.select().from(likesTable).where(eq(likesTable.userId, viewerUserId)).limit(500),
    db.select().from(playEventsTable).where(eq(playEventsTable.userId, viewerUserId)).limit(500),
    db.select().from(followsTable).where(eq(followsTable.followerUserId, viewerUserId)).limit(500),
  ]);
  for (const f of follows) bump(f.profileId, "follows");
  const postIds = [...new Set(reactions.map((r) => r.targetId))];
  if (postIds.length) {
    const ps = await db.select({ id: postsTable.id, profileId: postsTable.profileId }).from(postsTable).where(inArray(postsTable.id, postIds));
    const byId = new Map(ps.map((x) => [x.id, x.profileId]));
    for (const r of reactions) {
      const pid = byId.get(r.targetId);
      if (pid) bump(pid, "reactions");
    }
  }
  const trackIds = [...new Set([...likes.filter((l) => l.kind === "track").map((l) => l.targetId), ...plays.filter((e) => e.kind === "track").map((e) => e.mediaId)])];
  if (trackIds.length) {
    const ts = await db.select({ id: profileTracksTable.id, profileId: profileTracksTable.profileId }).from(profileTracksTable).where(inArray(profileTracksTable.id, trackIds));
    const byId = new Map(ts.map((x) => [x.id, x.profileId]));
    for (const l of likes) if (l.kind === "track" && byId.get(l.targetId)) bump(byId.get(l.targetId)!, "likes");
    for (const e of plays) if (e.kind === "track" && byId.get(e.mediaId)) bump(byId.get(e.mediaId)!, "plays");
  }
  const videoIds = [...new Set([...likes.filter((l) => l.kind === "video").map((l) => l.targetId), ...plays.filter((e) => e.kind === "video").map((e) => e.mediaId)])];
  if (videoIds.length) {
    const vs = await db.select({ id: profileVideosTable.id, profileId: profileVideosTable.profileId }).from(profileVideosTable).where(inArray(profileVideosTable.id, videoIds));
    const byId = new Map(vs.map((x) => [x.id, x.profileId]));
    for (const l of likes) if (l.kind === "video" && byId.get(l.targetId)) bump(byId.get(l.targetId)!, "likes");
    for (const e of plays) if (e.kind === "video" && byId.get(e.mediaId)) bump(byId.get(e.mediaId)!, "plays");
  }
  const out = new Map<string, number>();
  for (const [pid, c] of counts) out.set(pid, affinityScore(c));
  return out;
}

/* Feed: ?mode=chrono (default — your timeline, no algorithm overlords 🦈)
   |foryou (followed + high-engagement + your own creators get a boost).
   ?before=ISO for pagination, ?limit. */
router.get("/feed", requireAuth, async (req: Request, res: Response) => {
  try {
    const mode = req.query["mode"] === "foryou" ? "foryou" : "chrono";
    const limit = Math.min(Math.max(Number(req.query["limit"]) || 30, 1), 100);
    const beforeRaw = String(req.query["before"] ?? "");
    const before = beforeRaw ? new Date(beforeRaw) : null;
    const me = await myProfile(req.userId!);
    const followed = await db.select({ profileId: followsTable.profileId })
      .from(followsTable).where(eq(followsTable.followerUserId, req.userId!));
    const followedIds = new Set(followed.map((f) => f.profileId));

    const conds = [publishedOnly(), sql`${postsTable.kind} != 'thread_reply'`];
    if (before && !isNaN(before.getTime())) conds.push(lt(postsTable.createdAt, before));

    /* Read-time audience enforcement (Stack 9 #7) applies to BOTH
       modes before any ranking: close-friends posts reach only the
       author's circle, followers posts only followers. */
    const actx = await audienceContext(req.userId!);

    if (mode === "chrono") {
      const rows = await db.select().from(postsTable)
        .where(and(...conds))
        .orderBy(desc(postsTable.createdAt)).limit(limit);
      const visible = await filterVisiblePosts(await filterCoPostVisible(rows), actx);
      const enriched = await enrichPosts(visible, req.userId!);
      return res.json({ mode, posts: enriched });
    }

    /* For-You v1 (Stack 9 #4): charts-and-recency blended with real
       interest signals — follows, plus per-creator affinity built
       from the viewer's recorded reactions / likes / plays. The
       factors are named in lib/for-you.ts; every item carries its
       honest `why` (the strongest true signal). NO paid boosting
       exists or is read here. */
    const rows = await db.select().from(postsTable)
      .where(and(...conds))
      .orderBy(desc(postsTable.createdAt)).limit(150);
    const visibleRows = await filterVisiblePosts(await filterCoPostVisible(rows), actx);
    const affinityByProfile = await computeAffinity(req.userId!);
    const now = Date.now();
    const scored = visibleRows
      .map((p) => {
        const signals = {
          isFollowed: followedIds.has(p.profileId),
          isOwn: !!me && p.profileId === me.id,
          affinity: affinityByProfile.get(p.profileId) ?? 0,
          likeCount: p.likeCount ?? 0,
          repostCount: p.repostCount ?? 0,
          replyCount: p.replyCount ?? 0,
          hasMedia: (((p.mediaUrls as unknown[]) ?? []).length > 0),
          createdAtMs: new Date(p.createdAt).getTime(),
        };
        return { p, score: forYouScore(signals, now), why: whyReason(signals, now) };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    const enriched = await enrichPosts(scored.map((x) => x.p), req.userId!);
    const whyById = new Map(scored.map((x) => [x.p.id, x.why]));
    for (const e of enriched) {
      const w = whyById.get(String(e.id));
      if (w) (e as Record<string, unknown>).why = w;
    }
    return res.json({ mode, posts: enriched });
  } catch (err) {
    return res.status(500).json({ error: "feed_failed" });
  }
});

router.get("/posts/:id", async (req: Request, res: Response) => {
  try {
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const [post] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
    if (!post) return res.status(404).json({ error: "not_found" });
    await optionalAuth(req);
    const viewer = (req as Request & { userId?: string }).userId ?? null;
    /* Read-time audience enforcement (Stack 9 #7): a scoped post is
       a 404 to anyone outside its audience — its existence doesn't
       leak either. Members posts (Wave 4 #33) are the one exception
       BY DESIGN: a non-qualifying viewer gets the locked teaser (the
       post exists, it's members-only, here's the door) — enrichPosts
       builds it; the content itself still never leaves the server.
       A REMOVED members post keeps the removal law: 404 to everyone
       but its author. */
    if (!(await postVisibleTo(post, viewer))) {
      if (post.removedAt || post.audience !== "members") return res.status(404).json({ error: "not_found" });
    }
    const [enriched] = await enrichPosts([post], viewer);
    return res.json({ post: enriched });
  } catch {
    return res.status(500).json({ error: "post_failed" });
  }
});

/* ── Content warnings (Wave 4 #40) ───────────────────────────────────
   The creator-applied label: set at publish (createPostSchema) or
   changed afterwards by the AUTHOR ALONE (the PATCH below). Reads
   cover a labelled post's media at the DTO layer (enrichPosts); the
   reveal endpoint is the one door back, per item, and it follows the
   exact visibility law of the single-post read above. */

const contentWarningBodySchema = z.object({
  content_warnings: z.array(z.enum(CONTENT_WARNING_LABELS)).max(CONTENT_WARNING_LABELS.length),
});

router.patch("/posts/:id/content-warning", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile" });
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const parsed = contentWarningBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    /* Author-only, by construction of the lookup: a post that isn't
       the caller's simply isn't found — nobody else can add a label to
       (or strip one from) another creator's post. */
    const [post] = await db.select().from(postsTable)
      .where(and(eq(postsTable.id, id), eq(postsTable.profileId, me.id))).limit(1);
    if (!post) return res.status(404).json({ error: "not_found", message: "Only the author can change a post's content warning." });
    const [updated] = await db.update(postsTable)
      .set({ contentWarnings: normalizeContentWarnings(parsed.data.content_warnings) })
      .where(eq(postsTable.id, id)).returning();
    const [enriched] = await enrichPosts([updated], req.userId!);
    return res.json({ post: enriched });
  } catch {
    return res.status(500).json({ error: "content_warning_failed" });
  }
});

router.post("/posts/:id/content-warning/reveal", async (req: Request, res: Response) => {
  try {
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const [post] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
    if (!post) return res.status(404).json({ error: "not_found" });
    const labels = normalizeContentWarnings(post.contentWarnings ?? []);
    if (labels.length === 0) {
      return res.status(400).json({ error: "no_content_warning", message: "This post carries no content warning — there is nothing to reveal." });
    }
    await optionalAuth(req);
    const viewer = (req as Request & { userId?: string }).userId ?? null;
    /* The reveal inherits the single-post read's visibility law: a
       scoped post is a 404 to outsiders (its media doubly so); a
       members post names its door instead — a members-only sensitive
       post stays locked AND covered for a non-member. */
    if (!(await postVisibleTo(post, viewer))) {
      if (!post.removedAt && post.audience === "members") {
        return res.status(403).json({ error: "members_only", message: "This post is for members only — join the fan club to see it." });
      }
      return res.status(404).json({ error: "not_found" });
    }
    /* The viewer's own stricter preference binds the reveal too: they
       chose to always hide this label, and the door stays shut until
       THEY change their own setting. Nobody else's preference — and
       no request flag — can loosen a label. */
    if (viewer) {
      const [pref] = await db.select().from(contentWarningPreferencesTable)
        .where(eq(contentWarningPreferencesTable.userId, viewer)).limit(1);
      const hidden = normalizeContentWarnings(pref?.hiddenLabels ?? []);
      const clash = labels.filter((l) => hidden.includes(l));
      if (clash.length > 0) {
        return res.status(403).json({
          error: "hidden_by_preference",
          labels: clash,
          message: "You've chosen to always hide posts with this label — change it in Settings → Content warnings if you want to see it.",
        });
      }
    }
    return res.json({
      post_id: post.id,
      content_warnings: labels,
      media_urls: await refreshSupabaseStorageUrlsDeep(post.mediaUrls ?? []),
    });
  } catch {
    return res.status(500).json({ error: "reveal_failed" });
  }
});

/* The viewer's own content-warning preference: which labels THEY
   always hide entirely in their own feeds. Read/write own row only;
   stricter-only by construction (see schema/content-warnings.ts). */
router.get("/content-warning/preferences", requireAuth, async (req: Request, res: Response) => {
  try {
    const [pref] = await db.select().from(contentWarningPreferencesTable)
      .where(eq(contentWarningPreferencesTable.userId, req.userId!)).limit(1);
    return res.json({ hidden_labels: normalizeContentWarnings(pref?.hiddenLabels ?? []) });
  } catch {
    return res.status(500).json({ error: "preferences_failed" });
  }
});

const contentWarningPrefsBodySchema = z.object({
  hidden_labels: z.array(z.enum(CONTENT_WARNING_LABELS)).max(CONTENT_WARNING_LABELS.length),
});

router.put("/content-warning/preferences", requireAuth, async (req: Request, res: Response) => {
  try {
    const parsed = contentWarningPrefsBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const hiddenLabels = normalizeContentWarnings(parsed.data.hidden_labels);
    await db.insert(contentWarningPreferencesTable)
      .values({ userId: req.userId!, hiddenLabels })
      .onConflictDoUpdate({
        target: contentWarningPreferencesTable.userId,
        set: { hiddenLabels, updatedAt: new Date() },
      });
    return res.json({ hidden_labels: hiddenLabels });
  } catch {
    return res.status(500).json({ error: "preferences_failed" });
  }
});

router.get("/posts/:id/replies", async (req: Request, res: Response) => {
  try {
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const [parent] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
    if (!parent) return res.status(404).json({ error: "not_found" });
    await optionalAuth(req);
    const viewer = (req as Request & { userId?: string }).userId ?? null;
    if (!(await postVisibleTo(parent, viewer))) return res.status(404).json({ error: "not_found" });
    const rows = await db.select().from(postsTable)
      .where(and(eq(postsTable.replyTo, id), publishedOnly()))
      .orderBy(postsTable.createdAt).limit(100);
    const ctx = await audienceContext(viewer);
    const visible = await filterVisiblePosts(rows, ctx);
    return res.json({ replies: await enrichPosts(visible, viewer) });
  } catch {
    return res.status(500).json({ error: "replies_failed" });
  }
});

const replySchema = z.object({ body: z.string().trim().min(1).max(500) });

router.post("/posts/:id/reply", requireAuth, postingGate, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile" });
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const parsed = replySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const [parent] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
    if (!parent) return res.status(404).json({ error: "not_found" });
    if (!(await postVisibleTo(parent, req.userId!))) return res.status(404).json({ error: "not_found" });
    const [post] = await db.insert(postsTable).values({
      profileId: me.id,
      body: parsed.data.body,
      mediaUrls: [],
      kind: "thread_reply",
      replyTo: id,
    }).returning();
    await db.update(postsTable)
      .set({ replyCount: sql`${postsTable.replyCount} + 1` })
      .where(eq(postsTable.id, id));
    /* A landed reply retires the SENDER's saved draft for this post
       (STACK-20 R2 #8, the dm_drafts lifecycle): the words live in the
       thread now, so the bench copy goes — the sender's own row only,
       best-effort: a clear failure never fails a reply that landed. */
    try {
      await clearOwnReplyDraft(id, req.userId!);
    } catch (draftErr) {
      logger.error({ err: draftErr, userId: req.userId }, "[social] reply landed but the draft clear failed");
    }
    const [pa] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, parent.profileId)).limit(1);
    if (pa && pa.userId !== req.userId) {
      await notifyUser(pa.userId, "post_reply", `${me.displayName} replied to you 💬`,
        parsed.data.body.slice(0, 120), postNotificationLink(post.id));
    }
    /* Keyword automations (Wave 4 #32): a reply carrying the post
       owner's keyword fires their rule — fire-and-forget, it can
       never fail the reply that landed. */
    if (pa) {
      queueKeywordComment({
        ownerUserId: pa.userId,
        commenterUserId: req.userId!,
        body: parsed.data.body,
        surface: "post",
        surfaceRefId: parent.id,
      });
    }
    const [enriched] = await enrichPosts([post], req.userId!);
    return res.status(201).json({ post: enriched });
  } catch {
    return res.status(500).json({ error: "reply_failed" });
  }
});

/* ── Post reply drafts (STACK-20 R2 #8 — UPGRADE-PROGRAM 2.19) ──────
   One in-progress reply per member per board post, held on the server
   (migration 0160) so a half-written answer at the Community Board
   survives a closed thread, leaving the Hall and a phone reload — the
   dm_drafts lifecycle (0157) on the post rail. Private scratch: the
   post's own visibility gate decides who may touch its drafts at all
   (an unseen post is a 404, existence included), and every read/write
   is then keyed by the caller's OWN user id, so another member can
   neither read nor overwrite my draft. The draft carries a tone — the
   Comment Reply Assistant's set — as metadata: the member's chosen
   voice for the reply, stored with the words; no generation is wired
   to it. Saving an empty (or all-whitespace) body IS clearing. A
   landed reply retires the sender's row (see the reply handler
   above). The body cap is the reply route's own 500 chars. */

const replyDraftSchema = z.object({
  body: z.string().max(500),
  tone: z.enum(POST_REPLY_DRAFT_TONES).optional(),
});

type ReplyDraftRow = typeof postReplyDraftsTable.$inferSelect;

function toReplyDraftDto(row: ReplyDraftRow) {
  return { body: row.body, tone: row.tone, updated_at: row.updatedAt };
}

async function readOwnReplyDraft(postId: string, userId: string) {
  const rows = await db.select().from(postReplyDraftsTable)
    .where(and(
      eq(postReplyDraftsTable.postId, postId),
      eq(postReplyDraftsTable.userId, userId),
    ))
    .limit(1);
  return rows[0] ?? null;
}

async function clearOwnReplyDraft(postId: string, userId: string) {
  await db.delete(postReplyDraftsTable)
    .where(and(
      eq(postReplyDraftsTable.postId, postId),
      eq(postReplyDraftsTable.userId, userId),
    ));
}

/** The post a draft hangs on: it must exist AND be visible to the
 *  caller — a scoped post is a 404 to anyone outside its audience,
 *  drafts included, exactly like the post's own read surfaces. */
async function replyDraftParent(req: Request, res: Response) {
  const id = String(req.params["id"]);
  if (!UUID_RE.test(id)) { res.status(400).json({ error: "invalid_id" }); return null; }
  const [parent] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
  if (!parent) { res.status(404).json({ error: "not_found" }); return null; }
  if (!(await postVisibleTo(parent, req.userId!))) { res.status(404).json({ error: "not_found" }); return null; }
  return parent;
}

type SaveReplyDraftOutcome =
  | { kind: "saved"; draft: { body: string; tone: string; updated_at: Date } }
  | { kind: "cleared" }
  | { kind: "invalid_id" }
  | { kind: "not_found" }
  | { kind: "invalid"; issues: z.ZodIssue[] };

/** THE post-reply-draft write path — the PUT route below and the
 *  operator's drafts.reply tool (Phase 2 Lane D) both ride this one
 *  function: the parent post must exist AND be visible to the caller
 *  (a scoped post is a not_found to anyone outside its audience,
 *  drafts included), the composer's own schema caps the words, and
 *  the upsert is keyed by (post, the caller's OWN user id) — another
 *  member's draft row is never the one written. An omitted tone
 *  keeps the tone already on the bench; an empty body clears. */
export async function savePostReplyDraft(
  userId: string,
  postId: string,
  input: unknown,
): Promise<SaveReplyDraftOutcome> {
  if (!UUID_RE.test(postId)) return { kind: "invalid_id" };
  const [parent] = await db.select().from(postsTable).where(eq(postsTable.id, postId)).limit(1);
  if (!parent) return { kind: "not_found" };
  if (!(await postVisibleTo(parent, userId))) return { kind: "not_found" };
  const parsed = replyDraftSchema.safeParse(input ?? {});
  if (!parsed.success) return { kind: "invalid", issues: parsed.error.issues };
  const { body, tone } = parsed.data;
  if (body.trim().length === 0) {
    await clearOwnReplyDraft(parent.id, userId);
    return { kind: "cleared" };
  }
  const existing = tone === undefined ? await readOwnReplyDraft(parent.id, userId) : null;
  const finalTone = tone ?? existing?.tone ?? "hype";
  const now = new Date();
  const [row] = await db.insert(postReplyDraftsTable)
    .values({ postId: parent.id, userId, body, tone: finalTone, updatedAt: now })
    .onConflictDoUpdate({
      target: [postReplyDraftsTable.postId, postReplyDraftsTable.userId],
      set: { body, tone: finalTone, updatedAt: now },
    })
    .returning();
  return { kind: "saved", draft: row ? toReplyDraftDto(row) : { body, tone: finalTone, updated_at: now } };
}

/** Read my saved reply draft for this post (or null). */
router.get("/posts/:id/reply-draft", requireAuth, async (req: Request, res: Response) => {
  try {
    const parent = await replyDraftParent(req, res);
    if (!parent) return;
    const row = await readOwnReplyDraft(parent.id, req.userId!);
    return res.json({ draft: row ? toReplyDraftDto(row) : null });
  } catch {
    return res.status(500).json({ error: "reply_draft_load_failed" });
  }
});

/** Save my reply draft for this post. An empty body clears it; an
 *  omitted tone keeps the tone already on the bench. */
router.put("/posts/:id/reply-draft", requireAuth, async (req: Request, res: Response) => {
  try {
    const outcome = await savePostReplyDraft(req.userId!, String(req.params["id"]), req.body);
    if (outcome.kind === "invalid_id") return res.status(400).json({ error: "invalid_id" });
    if (outcome.kind === "not_found") return res.status(404).json({ error: "not_found" });
    if (outcome.kind === "invalid") return res.status(400).json({ error: "invalid", details: outcome.issues });
    if (outcome.kind === "cleared") return res.json({ draft: null });
    return res.json({ draft: outcome.draft });
  } catch {
    return res.status(500).json({ error: "reply_draft_save_failed" });
  }
});

/** Clear my reply draft for this post. */
router.delete("/posts/:id/reply-draft", requireAuth, async (req: Request, res: Response) => {
  try {
    const parent = await replyDraftParent(req, res);
    if (!parent) return;
    await clearOwnReplyDraft(parent.id, req.userId!);
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: "reply_draft_clear_failed" });
  }
});

router.post("/posts/:id/repost", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile" });
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const [orig] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
    if (!orig) return res.status(404).json({ error: "not_found" });
    if (!(await postVisibleTo(orig, req.userId!))) return res.status(404).json({ error: "not_found" });
    if (orig.audience === "close_friends") return res.status(400).json({ error: "circle_only", message: "Close-friends posts stay in the circle — they can't be reposted or quoted." });
    /* Members posts (Wave 4 #33): a repost's whole job is carrying a
       post to the reposter's audience — for a members post that
       audience was never promised the content. The post stays in the
       fan club; members read, react and reply in place. */
    if (orig.audience === "members") return res.status(400).json({ error: "members_only", message: "Members-only posts stay in the fan club — they can't be reposted." });
    const [existing] = await db.select({ id: postsTable.id }).from(postsTable)
      .where(and(eq(postsTable.profileId, me.id), eq(postsTable.repostOf, id))).limit(1);
    if (existing) return res.status(409).json({ error: "already_reposted", post_id: existing.id });
    const [post] = await db.insert(postsTable).values({
      profileId: me.id,
      body: "",
      mediaUrls: [],
      kind: "repost",
      repostOf: id,
    }).returning();
    await db.update(postsTable)
      .set({ repostCount: sql`${postsTable.repostCount} + 1` })
      .where(eq(postsTable.id, id));
    const [oa] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, orig.profileId)).limit(1);
    if (oa && oa.userId !== req.userId) {
      await notifyUser(oa.userId, "post_repost", `${me.displayName} reposted you 🔁`, "", postNotificationLink(id));
    }
    return res.status(201).json({ post });
  } catch {
    return res.status(500).json({ error: "repost_failed" });
  }
});

const quoteSchema = z.object({
  body: z.string().trim().min(1).max(500),
  media_urls: z.array(attachmentSchema).max(10).optional().default([]),
  /* Content warnings (Wave 4 #40): the quoting author's own labels for
     their quote post's media — same author-only rule as create. */
  content_warnings: z.array(z.enum(CONTENT_WARNING_LABELS)).max(CONTENT_WARNING_LABELS.length).optional().default([]),
});

router.post("/posts/:id/quote", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile" });
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const parsed = quoteSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    try {
      parsed.data.media_urls.forEach(assertLinkable);
    } catch (e) {
      return res.status(400).json({ error: "unlinked_attachment", message: (e as Error).message });
    }
    const [orig] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
    if (!orig) return res.status(404).json({ error: "not_found" });
    if (!(await postVisibleTo(orig, req.userId!))) return res.status(404).json({ error: "not_found" });
    if (orig.audience === "close_friends") return res.status(400).json({ error: "circle_only", message: "Close-friends posts stay in the circle — they can't be reposted or quoted." });
    const [post] = await db.insert(postsTable).values({
      profileId: me.id,
      body: parsed.data.body,
      mediaUrls: sanitizeAttachmentAlts(await mirrorAttachments(parsed.data.media_urls, req.userId!)) as unknown as Attachment[],
      kind: "quote",
      quoteOf: id,
      contentWarnings: normalizeContentWarnings(parsed.data.content_warnings),
    }).returning();
    const [oa] = await db.select().from(creatorProfilesTable).where(eq(creatorProfilesTable.id, orig.profileId)).limit(1);
    if (oa && oa.userId !== req.userId) {
      await notifyUser(oa.userId, "post_quote", `${me.displayName} quoted your post 🔁`,
        parsed.data.body.slice(0, 120), postNotificationLink(post.id));
    }
    const [enriched] = await enrichPosts([post], req.userId!);
    return res.status(201).json({ post: enriched });
  } catch {
    return res.status(500).json({ error: "quote_failed" });
  }
});

router.delete("/posts/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    if (!me) return res.status(403).json({ error: "no_profile" });
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const [post] = await db.select().from(postsTable)
      .where(and(eq(postsTable.id, id), eq(postsTable.profileId, me.id))).limit(1);
    if (!post) return res.status(404).json({ error: "not_found", message: "Only your own posts can be deleted." });
    /* The thread dies with its parent; quotes keep a null quoted ref
       ("unavailable"). The reply subtree is collected level by level
       and deleted deepest-first: the reply_to FK is NO ACTION, and
       the old delete (all direct replies in one statement, then the
       post) violated it whenever a reply had replies of its own, so
       a thread deeper than one level could not be deleted at all.
       Deepest-first means no statement ever removes a row that a
       standing row still references.
       Counter truth (stack1100 X5): the counters THIS post moved on
       other posts move back on the landed delete — a deleted reply
       leaves its parent's reply_count, a deleted repost leaves the
       original's repost_count. (Replies inside the subtree fed only
       counts on posts that die with it.) */
    const levels: string[][] = [[id]];
    const seen = new Set<string>([id]);
    let frontier: string[] = [id];
    while (frontier.length > 0) {
      const children = await db.select({ id: postsTable.id }).from(postsTable)
        .where(inArray(postsTable.replyTo, frontier));
      const next = children.map((c) => c.id).filter((c) => !seen.has(c));
      if (next.length === 0) break;
      for (const c of next) seen.add(c);
      levels.push(next);
      frontier = next;
    }
    let deletedRoot = 0;
    for (let depth = levels.length - 1; depth >= 0; depth--) {
      const gone = await db.delete(postsTable)
        .where(inArray(postsTable.id, levels[depth]!))
        .returning({ id: postsTable.id });
      if (depth === 0) deletedRoot = gone.length;
    }
    if (deletedRoot > 0) {
      if (post.replyTo) {
        await db.update(postsTable)
          .set({ replyCount: sql`GREATEST(${postsTable.replyCount} - 1, 0)` })
          .where(eq(postsTable.id, post.replyTo));
      }
      if (post.kind === "repost" && post.repostOf) {
        await db.update(postsTable)
          .set({ repostCount: sql`GREATEST(${postsTable.repostCount} - 1, 0)` })
          .where(eq(postsTable.id, post.repostOf));
      }
    }
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: "delete_failed" });
  }
});

/* Post analytics (own posts): engagement breakdown + the money hint. */
router.get("/posts/:id/analytics", requireAuth, async (req: Request, res: Response) => {
  try {
    const me = await myProfile(req.userId!);
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const [post] = await db.select().from(postsTable).where(eq(postsTable.id, id)).limit(1);
    if (!post) return res.status(404).json({ error: "not_found" });
    if (!me || post.profileId !== me.id) return res.status(403).json({ error: "forbidden" });
    const reactions = await db.select({ emoji: reactionsTable.emoji })
      .from(reactionsTable)
      .where(and(eq(reactionsTable.targetKind, "post"), eq(reactionsTable.targetId, id)));
    const byEmoji: Record<string, number> = {};
    for (const r of reactions) byEmoji[r.emoji] = (byEmoji[r.emoji] ?? 0) + 1;
    const media = (post.mediaUrls as Array<{ kind?: string }>) ?? [];
    const hasProduct = media.some((m) => m.kind === "product");
    const hasSound = media.some((m) => m.kind === "track" || m.kind === "video");
    const engagement = (post.likeCount ?? 0) + (post.repostCount ?? 0) * 3 + (post.replyCount ?? 0) * 2;
    return res.json({
      analytics: {
        likes: post.likeCount ?? 0,
        reposts: post.repostCount ?? 0,
        replies: post.replyCount ?? 0,
        reactions: byEmoji,
        engagement_score: engagement,
        /* Guide them to the money: earning posts get the nudge inline. */
        earning_hint: hasProduct
          ? "This post links your drop — buyers can tap straight through. Posts with a buy link earn; posts without one just entertain. 🦈"
          : hasSound
            ? "This post pushes your sound. Attach your drop or merch next and turn the streams into sales — \"link your drop\" is one tap in the composer."
            : engagement >= 10
              ? "This one's moving — strike while it's hot: repost it with your product attached and let the engagement do the selling."
              : "Quiet so far. Posts that sell attach a product with a buy link — the composer suggests it when your words sound like money.",
      },
    });
  } catch {
    return res.status(500).json({ error: "analytics_failed" });
  }
});

/* AI "write it for me" (1 star): returns a draft. Never auto-posts.
   Price: 100 Visual Bucs (owner ruling, Oct 20, 2026 — supersedes the
   old 1 VB literal) — charged only past the caller's AI promotion
   boosts allowance: the plan terms have always included monthly
   boosts (Free 3 / Pro 25 / Elite 100, TIER_AI_BOOSTS), and since
   stack300 the allowance is real (lib/ai-boosts.ts, migration 0326):
   a member with boosts left pays one boost, not Bucs. The 100 VB
   price itself is unchanged. Admin accounts bypass the counter
   (admin-unrestricted ruling) and take the charge path as before.

   Stored results (Stack400 C-03/C-36): every successful generation
   is persisted in post_assist_results keyed by that same charge
   key, and a duplicate submit — mid-call or long after — is
   answered from the stored row instead of running the provider
   again for a second, different draft on the one boost/charge. */
export const POST_ASSIST_CREDITS = 100;
const assistSchema = z.object({
  prompt: z.string().trim().min(3).max(300),
  tone: z.enum(["hype", "chill", "professional", "funny"]).optional().default("hype"),
});

/* ── Stored results (Stack400 C-03 / C-36) ────────────────────────
   RESPONSE SHAPE CONTRACT — the same one the contract rail answers
   with (C-02), so a paid intent reads identically on every rail:

   - A FRESH success answers the bare body, with NO `replayed` field:
       { draft, boost }
   - A REPLAY answers the stored body VERBATIM plus exactly one
     added top-level field:  replayed: true.

   Nothing else differs — same draft bytes, same boost snapshot — so
   one paid intent can never surface two different drafts, and copy
   keyed on `replayed` can honestly say "this is the draft you
   already made for this request" (C-36).

   Both reads and writes are FAIL-OPEN against a lagging database:
   if the post_assist_results table is not there yet (migration 0330
   not applied), the rail generates exactly as it did before C-03 —
   a stored result is an upgrade, never a gate on a paid ask. */
export interface StoredPostAssistResult {
  draft: string;
  boost: {
    applied: boolean;
    allowance: number;
    used: number;
    remaining: number;
  } | null;
}

async function findStoredAssistResult(
  idempotencyKey: string,
  userId: string,
): Promise<StoredPostAssistResult | null> {
  try {
    const [row] = await db
      .select({
        userId: postAssistResultsTable.userId,
        result: postAssistResultsTable.result,
      })
      .from(postAssistResultsTable)
      .where(eq(postAssistResultsTable.idempotencyKey, idempotencyKey))
      .limit(1);
    /* The key is user-scoped by construction; a row naming another
       user is never served (defense in depth, not an expected path). */
    if (!row || row.userId !== userId || !row.result) return null;
    return row.result;
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      logger.warn(
        { err, idempotencyKey },
        "[social] post_assist stored-result lookup failed — generating fresh (fail-open)",
      );
    }
    return null;
  }
}

async function storeAssistResult(
  idempotencyKey: string,
  userId: string,
  result: StoredPostAssistResult,
): Promise<void> {
  try {
    await db
      .insert(postAssistResultsTable)
      .values({ userId, idempotencyKey, result })
      .onConflictDoNothing({ target: postAssistResultsTable.idempotencyKey });
  } catch (err) {
    /* Never fail a paid, successful generation over its bookkeeping:
       the member holds their draft; the worst case is a later replay
       generating fresh (the pre-C-03 behavior). Log loudly. */
    logger.error(
      { err, idempotencyKey },
      "[social] post_assist failed to store the assist result — a replay of this intent would generate fresh",
    );
  }
}

/* In-flight generations, per idempotency key (Stack400 C-03).
   The durable stored row answers a replay that arrives AFTER a
   generation lands; this map answers the twin that arrives WHILE it
   is still running — the twin waits for the one generation instead
   of starting a second provider call. In-process by design (the
   same pattern as the contract rail's): a cross-process twin still
   resolves through the two ledgers' replay outcomes and the
   stored-row checks — never a double boost, never a double charge.
   Entries are removed the moment the generation settles. */
const inflightAssists = new Map<string, Promise<StoredPostAssistResult>>();

router.post("/posts/assist", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  /* Set once the charge lands; a provider failure after it refunds the
     exact charged amount (D5 sweep G15). */
  let assistCharged = false;
  /* Set once a plan boost funds the assist; a provider failure after
     it gives the boost back, exactly like the credit refund. */
  let assistBoosted = false;
  let assistBoostState: AiBoostState | null = null;
  let assistIdempotencyKey: string | null = null;
  /* Set when the boost ledger reports this exact ask already holds a
     boost (a twin funded it) — C-03: never a second generation for
     the one boost. */
  let boostReplay = false;
  /* This request's in-flight settle handles, once it registers as
     the generating twin for its key (C-03); the failure path settles
     them so a waiting twin falls through to its own fresh attempt. */
  let settleInflight: {
    resolve: (r: StoredPostAssistResult) => void;
    reject: (e: unknown) => void;
  } | null = null;
  let clearInflight: (() => void) | null = null;
  try {
    const parsed = assistSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    /* Server-derived idempotency key — a double-submit of the same
       draft request can't charge twice for one delivery. The boost
       ledger keys on the same value, so a double-submit can't burn
       two boosts for one delivery either. */
    const idempotencyKey = buildChargeIdempotencyKey("post_assist", req.userId!, null, {
      prompt: parsed.data.prompt,
      tone: parsed.data.tone,
    });
    assistIdempotencyKey = idempotencyKey;
    /* C-03/C-36: a stored result under this key means this exact
       prompt+tone was already paid for and answered — serve the
       stored draft verbatim, marked as a replay so the surface can
       say so plainly. No boost, no charge, no provider call. */
    const prior = await findStoredAssistResult(idempotencyKey, req.userId!);
    if (prior) {
      logger.info(
        { userId: req.userId, idempotencyKey },
        "[social] post_assist replay served from the stored result",
      );
      return res.json({ ...prior, replayed: true });
    }
    /* A twin of this exact ask is generating right now: wait for its
       result instead of paying the provider twice for one draft. */
    const twinInFlight = inflightAssists.get(idempotencyKey);
    if (twinInFlight) {
      const twinResult = await twinInFlight.catch(() => null);
      if (twinResult) {
        return res.json({ ...twinResult, replayed: true });
      }
      /* The twin failed; its funding is refunded and its keys voided
         by its own failure path below — fall through and run this
         request as the fresh attempt it now is. */
    }
    /* Register this request as the generating twin BEFORE funding,
       so a duplicate arriving during funding or the provider call
       waits for this one generation instead of double-funding. */
    let resolveInflight!: (r: StoredPostAssistResult) => void;
    let rejectInflight!: (e: unknown) => void;
    const inflightPromise = new Promise<StoredPostAssistResult>((resolve, reject) => {
      resolveInflight = resolve;
      rejectInflight = reject;
    });
    /* A rejection with no waiter attached must never surface unhandled. */
    inflightPromise.catch(() => {});
    inflightAssists.set(idempotencyKey, inflightPromise);
    settleInflight = { resolve: resolveInflight, reject: rejectInflight };
    clearInflight = () => {
      if (inflightAssists.get(idempotencyKey) === inflightPromise) {
        inflightAssists.delete(idempotencyKey);
      }
    };
    /* Funding, in order: admin → the unchanged charge path; a boost
       remaining → the boost pays; otherwise → the 100 VB charge.
       A boosts-ledger failure degrades to the charge path (the
       pre-allowance behavior) — a broken counter never hands out
       free assists and never blocks a paying member. */
    const { tier } = await resolveCreatorTier(req.userId, req.userPlan);
    const isAdmin = await isAdminUserId(req.userId!);
    let funding = fundingFor({ isAdmin, remaining: 0 });
    if (funding !== "admin") {
      try {
        const state = await getAiBoostState(req.userId!, tier);
        funding = fundingFor({ isAdmin, remaining: state.remaining });
        if (funding === "boost") {
          const consumed = await tryConsumeAiBoost(req.userId!, tier, idempotencyKey);
          if (consumed.outcome === "replay") {
            /* C-03: this exact ask already holds its boost — a twin
               funded it (in another process, or one whose stored
               result has not landed yet). This request consumed
               nothing and must never generate a second draft for the
               one boost: the post-funding check below serves the
               landed draft or answers honestly that it is still
               being written. */
            boostReplay = true;
            assistBoostState = consumed.state;
          } else if (consumed.outcome !== "exhausted") {
            assistBoosted = true;
            assistBoostState = consumed.state;
          } else {
            /* Lost a race for the month's last boost — charge instead. */
            funding = "charge";
            assistBoostState = consumed.state;
          }
        } else {
          assistBoostState = state;
        }
      } catch (boostErr) {
        logger.warn({ err: boostErr, userId: req.userId }, "[social] post_assist boosts ledger unavailable — falling back to the charge path");
        funding = "charge";
        assistBoostState = null;
      }
    }
    if (!assistBoosted && !boostReplay) {
      try {
        await chargeCredits(req.userId!, POST_ASSIST_CREDITS, { action: "post_assist" }, { idempotencyKey });
        assistCharged = true;
      } catch (e) {
        if (e instanceof OutOfCreditsError) {
          /* Settle the in-flight entry before answering: a waiting
             twin falls through to its own attempt and its own 402. */
          settleInflight?.reject(e);
          clearInflight?.();
          return res.status(402).json({ error: "out_of_credits", message: "That draft costs 100 Visual Bucs — top up to keep the cheat code writing." });
        }
        throw e;
      }
    }
    if (boostReplay) {
      /* The boost ledger says this ask was already funded, but no
         stored draft was there when this request started. If the
         first generation has landed since, serve it; otherwise the
         honest answer is that the draft is still being written —
         never a second generation for the one boost. A twin waiting
         on THIS request falls through to its own attempt. */
      const landedForBoost = await findStoredAssistResult(idempotencyKey, req.userId!);
      if (landedForBoost) {
        settleInflight?.resolve(landedForBoost);
        clearInflight?.();
        return res.json({ ...landedForBoost, replayed: true });
      }
      settleInflight?.reject(new Error("post_assist boost replay while the first generation is still in flight"));
      clearInflight?.();
      return res.status(409).json({
        error: "assist_in_progress",
        message: "That draft is already being written — give it a moment, then ask again to pick it up.",
      });
    }
    /* The funding may have been a suppressed replay whose twin has
       since finished (the charge ledger's replay outcome, or a boost
       consumed a breath ago): if its draft is stored by now, serve
       it instead of generating a second, different draft for the
       same paid intent. */
    const landedAfterFunding = await findStoredAssistResult(idempotencyKey, req.userId!);
    if (landedAfterFunding) {
      settleInflight?.resolve(landedAfterFunding);
      clearInflight?.();
      return res.json({ ...landedAfterFunding, replayed: true });
    }
    const openai = getOpenAI();
    const completion = await openai.chat.completions.create({
      ...LOW_REASONING_PARAMS,
      model: getTextModel(),
      max_tokens: 220,
      messages: [
        {
          role: "system",
          content: "You write short social posts for creators on Bow Down Visuals (\"the content creation cheat code\"). Max 500 characters, one post, no hashtags unless asked. Voice: confident, gold-luxury, creator-to-fans. Never mention being an AI.",
        },
        { role: "user", content: `Tone: ${parsed.data.tone}. Topic: ${parsed.data.prompt}` },
      ],
    });
    const draft = completion.choices[0]?.message?.content?.trim().slice(0, 500) ?? "";
    const result: StoredPostAssistResult = {
      draft,
      /* How this assist was funded + the caller's boost standing, so
         the surfaces can say what it cost and what is left. Null when
         the boosts ledger could not be read (the charge path ran). */
      boost: assistBoostState
        ? {
            applied: assistBoosted,
            allowance: assistBoostState.allowance,
            used: assistBoostState.used,
            remaining: assistBoostState.remaining,
          }
        : null,
    };
    /* Persist BEFORE answering, and wake any waiting twin with the
       same body: the stored row is what every future duplicate of
       this ask is served from (C-03/C-36), and the twin is served
       this very draft, marked as the replay it is. */
    await storeAssistResult(idempotencyKey, req.userId!, result);
    settleInflight?.resolve(result);
    clearInflight?.();
    return res.json(result);
  } catch (err) {
    /* Settle the in-flight entry first: a twin waiting on this
       request falls through to its own fresh attempt — the refunds
       below restore this request's funding and void its keys, so
       the twin's attempt funds clean. */
    settleInflight?.reject(err);
    clearInflight?.();
    if (assistCharged) {
      try {
        await refundCredits(req.userId!, POST_ASSIST_CREDITS, { action: "post_assist — Refund (assist failed)" });
        /* Void the charge's key so a retry charges again instead of
           being suppressed as a replay and running free. */
        if (assistIdempotencyKey) await voidChargeIdempotencyKey(assistIdempotencyKey);
      } catch (refundErr) {
        logger.error({ err: refundErr, userId: req.userId }, "[social] CRITICAL: post_assist refund failed — manual reconciliation required");
      }
    }
    if (assistBoosted && assistIdempotencyKey) {
      try {
        /* The boost twin of the refund above: deleting the ledger row
           restores the member's remaining count, so the retry can be
           boost-funded again instead of charging for a failed draft. */
        await refundAiBoost(req.userId!, assistIdempotencyKey);
      } catch (refundErr) {
        logger.error({ err: refundErr, userId: req.userId }, "[social] CRITICAL: post_assist boost refund failed — manual reconciliation required");
      }
    }
    return res.status(500).json({ error: "assist_failed", message: "The cheat code's pen ran dry — try again." });
  }
});

/* Poll voting (one vote per user per post). */
const voteSchema = z.object({ option_id: z.string().uuid() });

router.post("/posts/:id/poll/vote", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const id = String(req.params["id"]);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "invalid_id" });
    const parsed = voteSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const [opt] = await db.select().from(pollOptionsTable)
      .where(and(eq(pollOptionsTable.id, parsed.data.option_id), eq(pollOptionsTable.postId, id))).limit(1);
    if (!opt) return res.status(404).json({ error: "option_not_found" });
    const [existing] = await db.select().from(pollVotesTable)
      .where(and(eq(pollVotesTable.userId, req.userId!), eq(pollVotesTable.postId, id))).limit(1);
    if (existing) return res.status(409).json({ error: "already_voted" });
    await db.insert(pollVotesTable).values({ userId: req.userId!, postId: id, optionId: opt.id });
    await db.update(pollOptionsTable)
      .set({ voteCount: sql`${pollOptionsTable.voteCount} + 1` })
      .where(eq(pollOptionsTable.id, opt.id));
    const options = await db.select().from(pollOptionsTable)
      .where(eq(pollOptionsTable.postId, id)).orderBy(pollOptionsTable.position);
    return res.json({
      poll: {
        options: options.map((o) => ({ id: o.id, option_text: o.optionText, vote_count: o.voteCount })),
        viewer_option_id: opt.id,
      },
    });
  } catch {
    return res.status(500).json({ error: "vote_failed" });
  }
});

/* ════════════════ REACTIONS ════════════════ */

const reactSchema = z.object({
  target_kind: z.enum(["post", "track", "video", "profile"]),
  target_id: z.string().uuid(),
  emoji: z.enum(["like", "love", "fire", "clap", "mindblown"]),
});

router.post("/react", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = reactSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const { target_kind, target_id, emoji } = parsed.data;
    const [existing] = await db.select().from(reactionsTable).where(
      and(
        eq(reactionsTable.userId, req.userId!),
        eq(reactionsTable.targetKind, target_kind),
        eq(reactionsTable.targetId, target_id),
      ),
    ).limit(1);
    if (existing?.emoji === emoji) return res.json({ ok: true, unchanged: true });
    const wasLike = existing?.emoji === "like";
    await db.insert(reactionsTable)
      .values({ userId: req.userId!, targetKind: target_kind, targetId: target_id, emoji })
      .onConflictDoUpdate({
        target: [reactionsTable.userId, reactionsTable.targetKind, reactionsTable.targetId],
        set: { emoji, createdAt: new Date() },
      });
    if (target_kind === "post") {
      const delta = (emoji === "like" ? 1 : 0) - (wasLike ? 1 : 0);
      if (delta !== 0) {
        await db.update(postsTable)
          .set({ likeCount: sql`${postsTable.likeCount} + ${delta}` })
          .where(eq(postsTable.id, target_id));
      }
    }
    return res.json({ ok: true, emoji });
  } catch {
    return res.status(500).json({ error: "react_failed" });
  }
});

router.delete("/react", requireAuth, async (req: Request, res: Response) => {
  try {
    const parsed = reactSchema.omit({ emoji: true }).safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    const { target_kind, target_id } = parsed.data;
    const [existing] = await db.select().from(reactionsTable).where(
      and(
        eq(reactionsTable.userId, req.userId!),
        eq(reactionsTable.targetKind, target_kind),
        eq(reactionsTable.targetId, target_id),
      ),
    ).limit(1);
    if (!existing) return res.json({ ok: true });
    await db.delete(reactionsTable).where(
      and(
        eq(reactionsTable.userId, req.userId!),
        eq(reactionsTable.targetKind, target_kind),
        eq(reactionsTable.targetId, target_id),
      ),
    );
    if (target_kind === "post" && existing.emoji === "like") {
      await db.update(postsTable)
        .set({ likeCount: sql`GREATEST(${postsTable.likeCount} - 1, 0)` })
        .where(eq(postsTable.id, target_id));
    }
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: "react_failed" });
  }
});

/* ════════════════ SAVES (bookmarks) ════════════════ */

const saveSchema = z.object({
  kind: z.enum(["post", "track", "video", "profile"]),
  target_id: z.string().uuid(),
});

router.post("/saves", requireAuth, w8WriteLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = saveSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid", details: parsed.error.issues });
    await db.insert(savesTable)
      .values({ userId: req.userId!, kind: parsed.data.kind, targetId: parsed.data.target_id })
      .onConflictDoNothing();
    return res.status(201).json({ ok: true });
  } catch {
    return res.status(500).json({ error: "save_failed" });
  }
});

router.delete("/saves/:kind/:targetId", requireAuth, async (req: Request, res: Response) => {
  try {
    const kind = String(req.params["kind"]);
    const targetId = String(req.params["targetId"]);
    if (!["post", "track", "video", "profile"].includes(kind) || !UUID_RE.test(targetId)) {
      return res.status(400).json({ error: "invalid" });
    }
    await db.delete(savesTable).where(
      and(eq(savesTable.userId, req.userId!), eq(savesTable.kind, kind), eq(savesTable.targetId, targetId)),
    );
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: "save_failed" });
  }
});

router.get("/saves/mine", requireAuth, async (req: Request, res: Response) => {
  try {
    const rows = await db.select().from(savesTable)
      .where(eq(savesTable.userId, req.userId!))
      .orderBy(desc(savesTable.createdAt)).limit(100);
    const byKind = new Map<string, string[]>();
    for (const r of rows) {
      const arr = byKind.get(r.kind) ?? [];
      arr.push(r.targetId);
      byKind.set(r.kind, arr);
    }
    const savedPostRows = byKind.has("post")
      ? await db.select().from(postsTable).where(inArray(postsTable.id, byKind.get("post")!))
      : [];
    /* A saved close-friends post leaves the saver's surfaces the
       moment they're out of the circle (Stack 9 #7, read-time). */
    const postRows = await filterVisiblePosts(savedPostRows, await audienceContext(req.userId!));
    const posts: EnrichedPost[] = await enrichPosts(postRows, req.userId!);
    const profiles: Array<typeof creatorProfilesTable.$inferSelect> = byKind.has("profile")
      ? await db.select().from(creatorProfilesTable).where(inArray(creatorProfilesTable.id, byKind.get("profile")!))
      : [];
    const tracks: Array<typeof profileTracksTable.$inferSelect> = byKind.has("track")
      ? await db.select().from(profileTracksTable).where(inArray(profileTracksTable.id, byKind.get("track")!))
      : [];
    const videos: Array<typeof profileVideosTable.$inferSelect> = byKind.has("video")
      ? await db.select().from(profileVideosTable).where(inArray(profileVideosTable.id, byKind.get("video")!))
      : [];
    const savedAt = new Map(rows.map((r) => [`${r.kind}:${r.targetId}`, r.createdAt]));
    /* Refresh at the response boundary: saved tracks/videos/profiles
       store media as storage refs (r2:// / supabase://), which are not
       playable URLs — the post branch already refreshes via enrichPosts,
       so wrap the whole assembled payload like sibling read endpoints. */
    return res.json(await refreshSupabaseStorageUrlsDeep({
      saves: rows.map((r) => {
        const key = `${r.kind}:${r.targetId}`;
        const base = { kind: r.kind, target_id: r.targetId, saved_at: savedAt.get(key) };
        if (r.kind === "post") {
          const p = posts.find((x) => String(x.id) === r.targetId);
          return { ...base, post: p ?? null };
        }
        if (r.kind === "profile") {
          const p = profiles.find((x) => x.id === r.targetId);
          return { ...base, profile: pickProfile(p) };
        }
        if (r.kind === "track") {
          const t = tracks.find((x) => x.id === r.targetId);
          return { ...base, track: t ? { id: t.id, title: t.title, artwork_url: t.artworkUrl, profile_id: t.profileId } : null };
        }
        const v = videos.find((x) => x.id === r.targetId);
        return { ...base, video: v ? { id: v.id, title: v.title, thumbnail_url: v.thumbnailUrl, profile_id: v.profileId } : null };
      }),
    }));
  } catch {
    return res.status(500).json({ error: "saves_failed" });
  }
});

/* ════════════════ DISCOVERY ════════════════ */

/* Hashtag velocity over the last 24h: post bodies + video tags.
   Charts OD4 (stack1400 ruling #7): velocity counts DISTINCT AUTHORS
   per tag per source — the same author posting 5 times with a tag
   counts ONCE for that tag in that source. Both tables key authors by
   profileId in the shared creator-profiles namespace (a post and a
   video by the same profile are the same author), so each source keeps
   its own Set of profileIds per tag and the counts are the set sizes.
   Velocity keeps the 2:1 weighting, applied to the distinct counts:
   velocity = distinctPostAuthors * 2 + distinctVideoAuthors.
   Response shape is unchanged: { topics: [{ tag, posts, videos, velocity }] }
   where posts/videos are now the distinct-author counts per source. */
router.get("/trending/topics", async (_req: Request, res: Response) => {
  try {
    const since = new Date(Date.now() - 24 * 3600_000);
    const [posts, videos] = await Promise.all([
      db.select({ body: postsTable.body, profileId: postsTable.profileId }).from(postsTable)
        .where(and(gt(postsTable.createdAt, since), publishedOnly(), eq(postsTable.audience, "public"))).limit(2000),
      db.select({ tags: profileVideosTable.tags, profileId: profileVideosTable.profileId }).from(profileVideosTable)
        .where(gt(profileVideosTable.createdAt, since)).limit(2000),
    ]);
    const counts = new Map<string, { postAuthors: Set<string>; videoAuthors: Set<string> }>();
    posts.forEach((p, i) => {
      // Rows without an author id (should not happen — profile_id is
      // NOT NULL) fall back to a per-row key so they are not collapsed
      // into a single phantom author.
      const author = p.profileId ? String(p.profileId) : `__row:post:${i}`;
      for (const t of extractHashtags(p.body)) {
        const c = counts.get(t) ?? { postAuthors: new Set<string>(), videoAuthors: new Set<string>() };
        c.postAuthors.add(author);
        counts.set(t, c);
      }
    });
    videos.forEach((v, i) => {
      const author = v.profileId ? String(v.profileId) : `__row:video:${i}`;
      for (const raw of v.tags ?? []) {
        const t = raw.replace(/^#/, "").toLowerCase();
        if (!t) continue;
        const c = counts.get(t) ?? { postAuthors: new Set<string>(), videoAuthors: new Set<string>() };
        c.videoAuthors.add(author);
        counts.set(t, c);
      }
    });
    const topics = [...counts.entries()]
      .map(([tag, c]) => ({ tag, posts: c.postAuthors.size, videos: c.videoAuthors.size, velocity: c.postAuthors.size * 2 + c.videoAuthors.size }))
      .sort((a, b) => b.velocity - a.velocity)
      .slice(0, 20);
    return res.json({ topics });
  } catch {
    return res.status(500).json({ error: "trending_failed" });
  }
});

/* Posts for a hashtag. NOTE: /api/hashtag/:tag itself belongs to the shorts
   worker (media hub); this sibling returns the *posts* for the tag so the
   hashtag page can add a Posts tab without colliding. */
router.get("/hashtag/:tag/posts", async (req: Request, res: Response) => {
  try {
    const tag = String(req.params["tag"]).replace(/^#/, "").toLowerCase();
    if (!/^[a-z0-9_]{2,40}$/.test(tag)) return res.status(400).json({ error: "invalid_tag" });
    const rows = await db.select().from(postsTable)
      .where(and(ilike(postsTable.body, `%#${tag}%`), publishedOnly()))
      .orderBy(desc(postsTable.createdAt)).limit(50);
    const boundary = new RegExp(`(^|[\\s(])#${tag}([\\s).,!?;:]|$)`, "i");
    const matched = rows.filter((p) => boundary.test(p.body));
    await optionalAuth(req);
    const viewer = (req as Request & { userId?: string }).userId ?? null;
    /* Read-time audience enforcement (Stack 9 #7) on the hashtag surface too. */
    const ctx = await audienceContext(viewer);
    const visible = await filterVisiblePosts(await filterCoPostVisible(matched), ctx);
    return res.json({ tag, posts: await enrichPosts(visible, viewer) });
  } catch {
    return res.status(500).json({ error: "hashtag_failed" });
  }
});

export default router;
