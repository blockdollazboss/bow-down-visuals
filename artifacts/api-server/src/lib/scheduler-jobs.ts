import { sql, eq, and } from "drizzle-orm";
import {
  db as defaultDb,
  scheduledPostsTable,
  socialAccountsTable,
  type ScheduledPost,
  type SchedulerPlatform,
  type ScheduledPlatformResult,
} from "@workspace/db";
import { logger } from "./logger";
import { decryptToken, encryptToken } from "./social-crypto";
import {
  claimPublishAttempt,
  createDrizzleAttemptStore,
  type AttemptStore,
} from "./social-idempotency";
import {
  publishReelToInstagram,
  publishImageToInstagram,
  publishVideoToPage,
  publishPhotoToPage,
  MetaApiError,
} from "./social-meta";
import {
  uploadDraftToTikTok,
  downloadVideoBytes,
  refreshTikTokTokens,
  TikTokApiError,
} from "./social-tiktok";
import {
  publishToX,
  refreshXTokens,
  tweetCharCount,
  TWEET_MAX_CHARS,
  XApiError,
  type XMediaCategory,
} from "./social-x";
import {
  tiktokOAuthConfig as tiktokConfig,
  xOAuthConfig as xConfig,
} from "./social-oauth-config";
import { refreshSupabaseStorageUrl, isStorageRef } from "./objectStorage";
import { refundCredits } from "./credits";
import { captionWithDisclosure, disclosureChannelFor } from "./publish-provenance";

/**
 * Server-owned Content Scheduler worker.
 *
 * DB-backed and restart-safe: the job-poller tick calls
 * publishDueScheduledPosts(), which atomically claims due rows
 * (status='scheduled' AND scheduled_at <= now) with a single
 * UPDATE … WHERE — never in-memory state, so a deploy or restart can
 * neither lose nor double-fire a scheduled post. Image posts
 * (media_type='image', e.g. a release announcement with its cover art)
 * fire through the image helpers (publishImageToInstagram /
 * publishPhotoToPage); TikTok stays video-only and fails image posts
 * with a clear per-platform reason — a permanent failure that settles
 * that platform on the first attempt rather than riding the retry
 * path (Stack-30 C4).
 *
 * Money: scheduling reserves 1 credit per scheduled post up front
 * (regardless of platform count). The worker publishes through the EXISTING
 * provider helpers (publishReelToInstagram / uploadDraftToTikTok /
 * publishVideoToPage) and marks each idempotency attempt as
 * credits-deducted — never charging twice. A completely failed post gets
 * its Visual Buc refunded automatically; a partial success (≥1 platform posted)
 * is not refunded.
 *
 * Exactly-once per platform comes from the shared publish-attempt ledger:
 * the idempotency key is deterministic (`sched:<postId>:<platform>`), so a
 * crash between "provider accepted" and "row updated" replays the stored
 * result instead of posting twice.
 */

const SCHEDULER_CLAIM_LIMIT = 10;
export const SCHEDULER_MAX_ATTEMPTS = 3;
const TIKTOK_MAX_BYTES = 256 * 1024 * 1024;

/** A platform failure that can never succeed on retry: the platform
 *  cannot accept this post's media type at all. Classified at the
 *  throw site (today: TikTok × image — the TikTok posting API used
 *  here is video-only) so the settle logic finalizes that platform on
 *  the first attempt instead of riding the generic retry path until
 *  attempts exhaust. Transient provider failures are never classified
 *  this way and keep the existing retry behavior. */
class PermanentPlatformError extends Error {}

/* TikTok/X OAuth configs come from the ONE shared builder
   (lib/social-oauth-config, D5-01) — the same configs the social
   routes use: house not-configured copy (never env names) and an
   X redirect derived from this deployment's own origin, never a
   hardcoded production default. The scheduler has no request, so
   the builder resolves the configured site origin only. */

/* ── Dependency injection seams (tests stub these; production uses the
      real provider helpers). Mirrors the __testHooks pattern in job-poller. */

interface SchedulerPublishers {
  instagram: (input: {
    igUserId: string;
    accessToken: string;
    videoUrl: string;
    caption: string;
  }) => Promise<{ mediaId: string; permalink: string | null }>;
  instagramImage: (input: {
    igUserId: string;
    accessToken: string;
    imageUrl: string;
    caption: string;
  }) => Promise<{ mediaId: string; permalink: string | null }>;
  tiktok: (input: {
    accessToken: string;
    videoBytes: Buffer;
  }) => Promise<{ publishId: string }>;
  facebook: (input: {
    pageId: string;
    accessToken: string;
    videoUrl: string;
    description: string;
  }) => Promise<{ videoId: string; permalink: string }>;
  facebookPhoto: (input: {
    pageId: string;
    accessToken: string;
    imageUrl: string;
    caption: string;
  }) => Promise<{ photoId: string; permalink: string }>;
  x: (input: {
    accessToken: string;
    text: string;
    mediaBytes?: Buffer;
    mediaType?: string;
    mediaCategory?: XMediaCategory;
    username?: string;
  }) => Promise<{ tweetId: string; permalink: string }>;
}

interface LoadedAccount {
  accessToken: string;
  igUserId: string | null;
  pageId: string | null;
  username: string | null;
}export interface SchedulerDeps {
  db?: typeof defaultDb;
  attemptStore?: AttemptStore;
  publishers?: Partial<SchedulerPublishers>;
  now?: () => Date;
  /** Overrides the atomic due-claim (tests inject a fake; production SQL below). */
  claimDue?: (limit: number) => Promise<ScheduledPost[]>;
  /** Overrides the terminal row update (tests inject a fake). */
  updatePost?: (id: string, patch: Partial<ScheduledPost>) => Promise<void>;
  refund?: (userId: string, amount: number, action: string) => Promise<void>;
  /** Overrides the connected-account lookup + token refresh (tests inject a fake). */
  loadAccount?: (userId: string, platform: SchedulerPlatform, accountId: string) => Promise<LoadedAccount>;
  /** Overrides the media download (tests inject a fake; avoids network). */
  downloadVideo?: (url: string) => Promise<Buffer>;
}

const defaultPublishers: SchedulerPublishers = {
  instagram: (input) => publishReelToInstagram(input),
  instagramImage: (input) => publishImageToInstagram(input),
  tiktok: async (input) => uploadDraftToTikTok(input),
  facebook: (input) => publishVideoToPage(input),
  facebookPhoto: (input) => publishPhotoToPage(input),
  x: (input) => publishToX(input),
};

function resolveDeps(deps: SchedulerDeps = {}): Required<
  Pick<SchedulerDeps, "db" | "attemptStore" | "now" | "refund" | "loadAccount" | "downloadVideo">
> & {
  publishers: SchedulerPublishers;
  claimDue: (limit: number) => Promise<ScheduledPost[]>;
  updatePost: (id: string, patch: Partial<ScheduledPost>) => Promise<void>;
} {
  const db = deps.db ?? defaultDb;
  const now = deps.now ?? (() => new Date());
  return {
    db,
    attemptStore: deps.attemptStore ?? createDrizzleAttemptStore(),
    publishers: { ...defaultPublishers, ...(deps.publishers ?? {}) },
    now,
    loadAccount:
      deps.loadAccount ??
      ((userId: string, platform: SchedulerPlatform, accountId: string) =>
        loadPlatformAccount(db, userId, platform, accountId)),
    downloadVideo: deps.downloadVideo ?? ((url: string) => downloadVideoBytes(url, TIKTOK_MAX_BYTES)),
    claimDue:
      deps.claimDue ??
      (async (limit: number) => {
        const rows = await db.execute(sql`
          UPDATE scheduled_posts
          SET status = 'publishing',
              attempts = attempts + 1,
              updated_at = NOW()
          WHERE id IN (
            SELECT id FROM scheduled_posts
            WHERE status = 'scheduled' AND scheduled_at <= NOW()
            ORDER BY scheduled_at ASC
            LIMIT ${limit}
          )
          RETURNING *;
        `);
        return (rows.rows as ScheduledPost[]).map(normalizePost);
      }),
    updatePost:
      deps.updatePost ??
      (async (id: string, patch: Partial<ScheduledPost>) => {
        await db
          .update(scheduledPostsTable)
          .set({ ...patch, updated_at: new Date() })
          .where(eq(scheduledPostsTable.id, id));
      }),
    refund:
      deps.refund ??
      (async (userId: string, amount: number, action: string) => {
        await refundCredits(userId, amount, { action });
      }),
  };
}

/* pg's jsonb comes back parsed; pg-mem/raw paths may hand strings. */
function normalizePost(row: ScheduledPost): ScheduledPost {
  const asArray = (v: unknown) =>
    typeof v === "string" ? JSON.parse(v) : (v ?? []);
  const asObj = (v: unknown) =>
    typeof v === "string" ? JSON.parse(v) : (v ?? {});
  return {
    ...row,
    platforms: asArray(row.platforms) as ScheduledPost["platforms"],
    account_ids: asObj(row.account_ids) as ScheduledPost["account_ids"],
    results: asArray(row.results) as ScheduledPost["results"],
    provenance:
      typeof row.provenance === "string"
        ? (JSON.parse(row.provenance) as ScheduledPost["provenance"])
        : (row.provenance ?? null),
  };
}

function fullCaption(post: ScheduledPost): string {
  const tags = (post.hashtags || "").trim();
  const cap = (post.caption || "").trim();
  return [cap, tags].filter(Boolean).join("\n");
}

/* W7-A02: the one house literal resolveMediaUrl itself authors. Its
   other thrower, refreshSupabaseStorageUrl, can surface raw storage /
   network error text — the fire path maps anything that is not this
   literal to the house fallback before it is stored as last_error. */
const RESOLVE_MEDIA_HOUSE_ERROR = "Couldn't resolve a public https URL for the scheduled media.";

/** W7-A02: stored last_error for a media-resolution failure — the
    helper's own house literal passes through; anything else (raw
    storage/network text from refreshSupabaseStorageUrl) maps to the
    house fallback. */
function memberMediaError(err: unknown): string {
  return err instanceof Error && err.message === RESOLVE_MEDIA_HOUSE_ERROR
    ? err.message
    : "Couldn't load the scheduled media.";
}

async function resolveMediaUrl(mediaUrl: string): Promise<string> {
  let url = mediaUrl;
  if (isStorageRef(url)) {
    url = await refreshSupabaseStorageUrl(url);
  }
  if (!/^https:\/\//.test(url)) {
    throw new Error(RESOLVE_MEDIA_HOUSE_ERROR);
  }
  return url;
}

async function loadPlatformAccount(
  db: typeof defaultDb,
  userId: string,
  platform: SchedulerPlatform,
  accountId: string,
): Promise<LoadedAccount> {
  const rows = await db
    .select()
    .from(socialAccountsTable)
    .where(
      and(
        eq(socialAccountsTable.id, accountId),
        eq(socialAccountsTable.user_id, userId),
        eq(socialAccountsTable.platform, platform),
      ),
    );
  const account = rows[0];
  if (!account?.access_token_encrypted) {
    throw new Error(`The connected ${platform} account is no longer available.`);
  }
  let accessToken = decryptToken(account.access_token_encrypted); // fail closed

  /* TikTok user tokens live ~24h and the refresh token ROTATES — refresh
     when expired and persist both new values (same as the live route). */
  if (
    platform === "tiktok" &&
    account.token_expires_at &&
    account.token_expires_at.getTime() < Date.now() + 60_000
  ) {
    if (!account.refresh_token_encrypted) {
      throw new Error("The TikTok connection expired. Reconnect it in Settings → Connected Accounts.");
    }
    const refreshed = await refreshTikTokTokens(
      tiktokConfig(),
      decryptToken(account.refresh_token_encrypted),
    );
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
  }

  /* X user tokens live ~2h and the refresh token ROTATES — same
     refresh-and-persist pattern as TikTok above. */
  if (
    platform === "x" &&
    account.token_expires_at &&
    account.token_expires_at.getTime() < Date.now() + 60_000
  ) {
    if (!account.refresh_token_encrypted) {
      throw new Error("The X connection expired. Reconnect it in Settings → Connected Accounts.");
    }
    const refreshed = await refreshXTokens(
      xConfig(),
      decryptToken(account.refresh_token_encrypted),
    );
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
  }

  return {
    accessToken,
    igUserId: account.ig_user_id ?? null,
    pageId: account.page_id ?? null,
    username: account.username ?? null,
  };
}

/** Media kind X should declare for a scheduled post's media URL. */
function xMediaFor(mediaUrl: string, isImage: boolean): { mediaType: string; mediaCategory: XMediaCategory } {
  const path = mediaUrl.split("?")[0]!.toLowerCase();
  if (!isImage) return { mediaType: "video/mp4", mediaCategory: "tweet_video" };
  if (path.endsWith(".gif")) return { mediaType: "image/gif", mediaCategory: "tweet_gif" };
  if (path.endsWith(".png")) return { mediaType: "image/png", mediaCategory: "tweet_image" };
  if (path.endsWith(".webp")) return { mediaType: "image/webp", mediaCategory: "tweet_image" };
  return { mediaType: "image/jpeg", mediaCategory: "tweet_image" };
}

/* W7-A02: member-visible publish errors are house copy only. The
   scheduler page renders the stored per-platform `error` and the post's
   `last_error` verbatim, so a non-typed thrower's raw message (platform
   API wording, network / storage infra text) must never be stored.
   Typed platform errors keep their curated userMessage; this module's
   own house literals pass through (the media-detector A6-07 pattern);
   everything else maps to the file's fallback sentence and the raw
   error goes to the logger only. */
const PUBLISH_FALLBACK_ERROR = "Couldn't publish to this platform.";
const HOUSE_PUBLISH_ERRORS: ReadonlyArray<string | RegExp> = [
  "The Instagram account is missing its IG user id.",
  "The Facebook connection is missing its Page id.",
  "The TikTok connection expired. Reconnect it in Settings → Connected Accounts.",
  "The X connection expired. Reconnect it in Settings → Connected Accounts.",
  /^The connected (instagram|tiktok|facebook|x) account is no longer available\.$/,
];

function memberPublishError(err: unknown): string {
  if (err instanceof MetaApiError || err instanceof TikTokApiError || err instanceof XApiError) {
    return err.userMessage;
  }
  if (err instanceof PermanentPlatformError) return err.message;
  if (err instanceof Error) {
    for (const house of HOUSE_PUBLISH_ERRORS) {
      if (typeof house === "string" ? err.message === house : house.test(err.message)) {
        return err.message;
      }
    }
  }
  return PUBLISH_FALLBACK_ERROR;
}

/** Publish one platform for a claimed post. Returns the per-platform result. */
async function firePlatform(
  post: ScheduledPost,
  platform: SchedulerPlatform,
  mediaUrl: string,
  r: ReturnType<typeof resolveDeps>,
): Promise<ScheduledPlatformResult> {
  /* Provenance disclosure delivery for THIS platform, from the snapshot
     stamped at schedule time (never re-derived at fire time). Only
     recorded on results when the post carries a snapshot at all. */
  const disclosure = post.provenance
    ? disclosureChannelFor(platform, post.provenance)
    : undefined;
  const withDisclosure = (r: ScheduledPlatformResult): ScheduledPlatformResult =>
    disclosure ? { ...r, disclosure } : r;

  const accountId = post.account_ids[platform];
  if (!accountId) {
    return withDisclosure({ platform, status: "skipped", error: "No connected account selected for this platform." });
  }
  const idempotencyKey = `sched:${post.id}:${platform}`;
  const claim = await claimPublishAttempt(r.attemptStore, {
    userId: post.user_id,
    platform,
    idempotencyKey,
    accountId,
  });

  if (claim.outcome === "replay") {
    /* A previous worker pass already posted this platform (crash between
       provider-accept and row update). Never post twice. */
    logger.info({ postId: post.id, platform }, "[scheduler] replaying already-posted platform");
    return withDisclosure({
      platform,
      status: "posted",
      mediaId: claim.result.mediaId,
      permalink: claim.result.permalink,
    });
  }
  if (claim.outcome === "in_progress") {
    return withDisclosure({ platform, status: "skipped", error: "Another worker pass is already publishing this platform." });
  }
  const attemptId = claim.attemptId;

  /* Credits were reserved at schedule time — mark the attempt so a
     reclaimed retry never charges again. */
  try {
    await r.attemptStore.markCreditsDeducted(attemptId);
  } catch (err) {
    logger.error({ postId: post.id, err }, "[scheduler] FAILED to mark attempt as charged");
  }

  const failAttempt = async (message: string) => {
    try {
      await r.attemptStore.failAttempt(attemptId, message);
    } catch (err) {
      logger.error({ postId: post.id, err }, "[scheduler] FAILED to record attempt failure");
    }
  };

  try {
    const account = await r.loadAccount(post.user_id, platform, accountId);
    /* Caption-channel platforms (Instagram/Facebook) carry the AI
       disclosure line inside the caption text; TikTok's draft upload
       takes no caption at all, so its caption stays untouched and the
       disclosure remains on the asset's record page (record_only). */
    const caption = captionWithDisclosure(fullCaption(post), post.provenance, platform);
    /* media_type="image" posts (a release announcement carrying its
       cover art) fire through the image publishers — never through
       the video ones. TikTok's posting API here is video-only, so an
       image post fails that one platform with a clear reason while
       Instagram/Facebook still deliver. That failure is PERMANENT
       (the platform can never accept the media type), classified via
       PermanentPlatformError below so the settle logic finalizes the
       platform on this attempt — see fireScheduledPost. */
    const isImage = post.media_type === "image";

    if (platform === "instagram") {
      if (!account.igUserId) throw new Error("The Instagram account is missing its IG user id.");
      const { mediaId, permalink } = isImage
        ? await r.publishers.instagramImage({
            igUserId: account.igUserId,
            accessToken: account.accessToken,
            imageUrl: mediaUrl,
            caption,
          })
        : await r.publishers.instagram({
            igUserId: account.igUserId,
            accessToken: account.accessToken,
            videoUrl: mediaUrl,
            caption,
          });
      await r.attemptStore.completeAttempt(attemptId, {
        mediaId,
        permalink,
        creditsUsed: 1,
        creditsRemaining: 0,
      });
      return withDisclosure({ platform, status: "posted", mediaId, permalink });
    }

    if (platform === "tiktok") {
      if (isImage) {
        throw new PermanentPlatformError("TikTok posts need a video — this image post can still go to Instagram and Facebook.");
      }
      const videoBytes = await r.downloadVideo(mediaUrl);
      const { publishId } = await r.publishers.tiktok({
        accessToken: account.accessToken,
        videoBytes,
      });
      await r.attemptStore.completeAttempt(attemptId, {
        mediaId: publishId,
        permalink: null,
        creditsUsed: 1,
        creditsRemaining: 0,
      });
      return withDisclosure({ platform, status: "posted", mediaId: publishId, permalink: null });
    }

    if (platform === "x") {
      /* X is text-first with a hard 280-character cap. A scheduled
         caption over the cap can NEVER post — retrying changes nothing,
         so it settles as a permanent failure on this attempt (the other
         platforms still deliver) instead of being silently truncated. */
      const count = tweetCharCount(caption);
      if (count > TWEET_MAX_CHARS) {
        throw new PermanentPlatformError(
          `X posts cap at ${TWEET_MAX_CHARS} characters — this caption is ${count}. Shorten it to post to X.`,
        );
      }
      const kind = xMediaFor(mediaUrl, isImage);
      /* The shared byte-download seam (TikTok's helper) fetches the
         media; X uploads it through its chunked media upload. */
      const mediaBytes = await r.downloadVideo(mediaUrl);
      const { tweetId, permalink } = await r.publishers.x({
        accessToken: account.accessToken,
        text: caption,
        mediaBytes,
        mediaType: kind.mediaType,
        mediaCategory: kind.mediaCategory,
        username: account.username ?? "",
      });
      await r.attemptStore.completeAttempt(attemptId, {
        mediaId: tweetId,
        permalink,
        creditsUsed: 1,
        creditsRemaining: 0,
      });
      return withDisclosure({ platform, status: "posted", mediaId: tweetId, permalink });
    }

    /* facebook */
    if (!account.pageId) throw new Error("The Facebook connection is missing its Page id.");
    if (isImage) {
      const { photoId, permalink } = await r.publishers.facebookPhoto({
        pageId: account.pageId,
        accessToken: account.accessToken,
        imageUrl: mediaUrl,
        caption,
      });
      await r.attemptStore.completeAttempt(attemptId, {
        mediaId: photoId,
        permalink,
        creditsUsed: 1,
        creditsRemaining: 0,
      });
      return withDisclosure({ platform, status: "posted", mediaId: photoId, permalink });
    }
    const { videoId, permalink } = await r.publishers.facebook({
      pageId: account.pageId,
      accessToken: account.accessToken,
      videoUrl: mediaUrl,
      description: caption,
    });
    await r.attemptStore.completeAttempt(attemptId, {
      mediaId: videoId,
      permalink,
      creditsUsed: 1,
      creditsRemaining: 0,
    });
    return withDisclosure({ platform, status: "posted", mediaId: videoId, permalink });
  } catch (err) {
    /* W7-A02: only house copy is stored/rendered — typed userMessage,
       this module's own house literals, or the fallback sentence. The
       raw error goes to the logger only. */
    const message = memberPublishError(err);
    await failAttempt(message);
    logger.warn({ postId: post.id, platform, err }, "[scheduler] platform publish failed");
    /* A permanent failure (platform × media-type incompatibility) is
       marked on the result so the settle logic can finalize the
       platform immediately instead of retrying it. */
    return err instanceof PermanentPlatformError
      ? withDisclosure({ platform, status: "failed", error: message, permanent: true })
      : withDisclosure({ platform, status: "failed", error: message });
  }
}

/** Fire one claimed post across its platforms, then settle the row. */
export async function fireScheduledPost(
  rawPost: ScheduledPost,
  deps: SchedulerDeps = {},
): Promise<ScheduledPost> {
  const r = resolveDeps(deps);
  const post = normalizePost(rawPost);
  const results: ScheduledPlatformResult[] = [];

  let mediaUrl: string;
  try {
    mediaUrl = await resolveMediaUrl(post.media_url);
  } catch (err) {
    /* W7-A02: resolveMediaUrl's own house literal passes through; any
       other throw (refreshSupabaseStorageUrl's raw storage/network
       text) maps to the house fallback — raw goes to the logger only,
       never into the stored last_error the scheduler page renders. */
    const message = memberMediaError(err);
    if (message !== (err instanceof Error ? err.message : undefined)) {
      logger.warn({ postId: post.id, err }, "[scheduler] media URL resolution failed");
    }
    await r.updatePost(post.id, { status: "failed", last_error: message, results });
    await refundReservation(r, post);
    return { ...post, status: "failed", last_error: message, results };
  }

  /* Platforms that already failed PERMANENTLY on an earlier pass
     (their stored result rides the claimed row) stay settled: they
     are never re-fired — the failure would be identical — and their
     stored result carries into this pass's settle. */
  const priorByPlatform = new Map((post.results ?? []).map((x) => [x.platform, x]));
  for (const platform of post.platforms) {
    const prior = priorByPlatform.get(platform);
    if (prior?.status === "failed" && prior.permanent) {
      results.push(prior);
      continue;
    }
    results.push(await firePlatform(post, platform, mediaUrl, r));
  }

  const posted = results.filter((x) => x.status === "posted");
  const failed = results.filter((x) => x.status === "failed");
  const failedCount = failed.length;
  /* Only TRANSIENT failures hold the post open for a retry. A
     permanent failure (platform × media-type incompatibility) is
     final on the attempt that produced it: the post settles now,
     under the same terminal rules as an attempts-exhausted pass. */
  const transientFailed = failed.filter((f) => !f.permanent);

  if (transientFailed.length > 0 && post.attempts < SCHEDULER_MAX_ATTEMPTS) {
    /* Transient failure — back to `scheduled` so the next tick retries the
       failed platforms (posted ones replay safely via idempotency). */
    const retryAt = new Date(r.now().getTime() + 5 * 60 * 1000);
    await r.updatePost(post.id, {
      status: "scheduled",
      scheduled_at: retryAt,
      last_error: failed.map((f) => `${f.platform}: ${f.error}`).join(" | "),
      results,
    });
    logger.info(
      { postId: post.id, attempt: post.attempts },
      "[scheduler] post will retry failed platforms on the next tick",
    );
    return { ...post, status: "scheduled", results };
  }

  /* Terminal: if NOTHING posted, refund the 1-credit reservation. A partial
     success (at least one platform posted) is not refunded — the scheduled
     post delivered. */
  if (failedCount > 0 && posted.length === 0) {
    await refundReservation(r, post);
  }
  const status: ScheduledPost["status"] = posted.length > 0 ? "posted" : "failed";
  const patch: Partial<ScheduledPost> = {
    status,
    results,
    last_error: failedCount > 0 ? failed.map((f) => `${f.platform}: ${f.error}`).join(" | ") : null,
  };
  if (status === "posted") patch.posted_at = r.now();
  await r.updatePost(post.id, patch);
  logger.info({ postId: post.id, status, posted: posted.length, failed: failedCount }, "[scheduler] post settled");
  return { ...post, ...patch };
}

async function refundReservation(
  r: ReturnType<typeof resolveDeps>,
  post: ScheduledPost,
): Promise<void> {
  /* The reservation is 1 credit per scheduled post, taken up front. A
     completely failed post refunds it; a post that delivered to at least
     one platform is not refunded. credits_refunded guards against
     double refunds. */
  if (post.credits_refunded || post.credits_charged <= 0) return;
  const amount = post.credits_charged;
  try {
    await r.refund(post.user_id, amount, "Content Scheduler — Refund (post failed)");
    await r.updatePost(post.id, { credits_refunded: true });
    logger.info({ postId: post.id, amount }, "[scheduler] refunded reservation");
  } catch (err) {
    logger.error({ postId: post.id, err }, "[scheduler] FAILED to refund reservation");
  }
}

/** One worker pass: claim due posts and fire them. Called from the job-poller tick. */
export async function publishDueScheduledPosts(deps: SchedulerDeps = {}): Promise<number> {
  const r = resolveDeps(deps);
  let due: ScheduledPost[];
  try {
    due = await r.claimDue(SCHEDULER_CLAIM_LIMIT);
  } catch (err) {
    logger.error({ err }, "[scheduler] due-claim failed");
    return 0;
  }
  for (const post of due) {
    try {
      await fireScheduledPost(post, deps);
    } catch (err) {
      logger.error({ postId: post.id, err }, "[scheduler] fire failed");
      try {
        await r.updatePost(post.id, {
          status: "failed",
          last_error: "Scheduler error — your reserved credits were refunded.",
          results: [],
        });
        await refundReservation(r, normalizePost(post));
      } catch {
        /* best effort */
      }
    }
  }
  return due.length;
}

/* Test seam — mirrors job-poller's __testHooks. */
export const __testHooks = {
  fireScheduledPost,
  publishDueScheduledPosts,
  normalizePost,
  fullCaption,
  memberPublishError,
  memberMediaError,
};
