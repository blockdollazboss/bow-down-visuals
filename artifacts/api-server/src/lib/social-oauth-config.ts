import { resolveSiteOrigin } from "./site-origin";
import { TikTokApiError, type TikTokOAuthConfig } from "./social-tiktok";
import { XApiError, type XOAuthConfig } from "./social-x";

/* ── Shared TikTok / X OAuth configs (Stack 50 Wave 5, D5-01) ──────────
   The ONE builder pair for the TikTok and X auto-post configs. The
   social routes (routes/social.ts) and the Content Scheduler worker
   (lib/scheduler-jobs.ts) both build their configs here, so the two
   surfaces can never drift apart again: the scheduler's private copies
   leaked env-var names into member-visible errors and defaulted the X
   redirect to the production origin.

   House rules, mirroring the canonical route configs (D4-05/D4-06):
   - not-configured errors speak house copy only — never env names;
   - the X redirect comes from X_REDIRECT_URI when set, else is
     derived from this deployment's own resolved site origin (an
     explicitly configured origin, or the request's allowlisted
     origin). There is NO production default: when no origin resolves,
     the redirect is "" and callers answer honest not-configured. */

type OriginRequestArg = Parameters<typeof resolveSiteOrigin>[0];

export function tiktokOAuthConfig(): TikTokOAuthConfig {
  const clientKey = (process.env.TIKTOK_CLIENT_KEY || "").trim();
  const clientSecret = (process.env.TIKTOK_CLIENT_SECRET || "").trim();
  const redirectUri = (process.env.TIKTOK_REDIRECT_URI || "").trim();
  if (!clientKey || !clientSecret || !redirectUri) {
    throw new TikTokApiError("TikTok auto-post isn't configured yet.");
  }
  return { clientKey, clientSecret, redirectUri };
}

export function xOAuthConfig(req?: OriginRequestArg): XOAuthConfig {
  const clientId = (process.env.X_CLIENT_ID || "").trim();
  const clientSecret = (process.env.X_CLIENT_SECRET || "").trim();
  const origin = resolveSiteOrigin(req);
  const redirectUri =
    (process.env.X_REDIRECT_URI || "").trim() ||
    (origin ? `${origin}/api/social/x/callback` : "");
  if (!clientId || !clientSecret) {
    throw new XApiError("X auto-post isn't configured yet.");
  }
  return { clientId, clientSecret, redirectUri };
}
