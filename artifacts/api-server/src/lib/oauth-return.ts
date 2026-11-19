/**
 * oauth-return.ts — the OAuth return-target allowlist (Stack 50
 * wave 3, item B-13).
 *
 * Connecting a social or calendar account from inside the World
 * launches the provider's full-page OAuth flow (the sanctioned
 * redirect, same as the 2D surfaces). Before B-13 every callback
 * hard-landed on a 2D page (/settings for social, /store/dashboard
 * for calendar), so a member who connected from a World desk never
 * returned to the World.
 *
 * The fix carries the return target through the OAuth state
 * itself — the HMAC-signed calendar state, and the server-side
 * social login state the opaque token maps to — never through a
 * callback query param. The connect endpoints are authenticated;
 * they read an origin MARKER (`from=world`, or the literal
 * `/world`) and resolve it through this allowlist at mint time.
 * Only two landings exist:
 *
 *   - "/world"  — when the signed/stored state carries it;
 *   - the caller's existing 2D default — in every other case.
 *
 * Anything else (an absolute URL, a protocol-relative URL, another
 * site path, a tampered value) resolves to null here and re-checks
 * to the default in oauthLandingPath, so no caller can turn this
 * into an open redirect even by passing a raw value through.
 */

export const OAUTH_WORLD_RETURN = "/world" as const;

export type OAuthReturnTarget = typeof OAUTH_WORLD_RETURN;

/** Resolve a connect-time origin marker to the allowlisted return
 *  target, or null (→ the caller's 2D default). Only the World
 *  marker resolves; every other value — including other site
 *  paths and any URL — is not a return target at all. */
export function resolveOAuthReturnTarget(input: unknown): OAuthReturnTarget | null {
  if (input === "world" || input === OAUTH_WORLD_RETURN) return OAUTH_WORLD_RETURN;
  return null;
}

/** The callback landing path: the World only when the verified
 *  state carries exactly the allowlisted target; the caller's
 *  existing 2D default otherwise. The target is re-validated here
 *  (never trusted as stored), so a forged or off-allowlist value
 *  falls back to the default landing — never an open redirect. */
export function oauthLandingPath(returnTarget: unknown, defaultPath: string): string {
  return returnTarget === OAUTH_WORLD_RETURN ? OAUTH_WORLD_RETURN : defaultPath;
}
