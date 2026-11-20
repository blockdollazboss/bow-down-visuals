/**
 * site-origin.ts — the ONE shared site-origin resolution (Stack 50
 * Wave 4, D4-05/D4-06).
 *
 * Wave 3's D-08 removed the production-default shape from the Discord
 * bot runtime ("a missing base must never silently target the
 * production domain"); Wave 4 finishes the family. Every surface that
 * builds an absolute URL for THIS deployment resolves its origin here:
 *
 *   1. an explicitly configured origin env (operator intent wins), else
 *   2. the request's own origin — but ONLY for allowlisted hosts (the
 *      qr-login allowlist posture: production, www, the staging host,
 *      localhost), so a spoofed Host header can never mint links, else
 *   3. null — there is NO silent production fallback. Each caller
 *      decides what null means for its surface: redirect flows answer
 *      their honest not-configured shape, JSON URL fields fall back to
 *      the site-relative path, and email/embed builders emit the
 *      relative URL rather than a production one.
 */

const ORIGIN_ENV_KEYS = [
  "SITE_ORIGIN",
  "PUBLIC_SITE_URL",
  "APP_PUBLIC_URL",
  "PUBLIC_URL",
  "SITE_URL",
  "PUBLIC_BASE_URL",
] as const;

function cleanOrigin(raw: string | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  try {
    const url = new URL(v);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The operator-configured site origin, or null when no origin env is
 *  set (or none parses as an http(s) origin). Never defaults. */
export function configuredSiteOrigin(
  env: Record<string, string | undefined> = process.env,
): string | null {
  for (const key of ORIGIN_ENV_KEYS) {
    const origin = cleanOrigin(env[key]);
    if (origin) return origin;
  }
  return null;
}

const ALLOWED_HOSTS = new Set([
  "bowdownvisuals.com",
  "www.bowdownvisuals.com",
  "bow-down-visuals-staging.onrender.com",
]);

interface OriginRequest {
  headers: Record<string, string | string[] | undefined>;
  protocol?: string;
  get?: (name: string) => string | undefined;
}

function firstHeader(req: OriginRequest, name: string): string {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return (value ?? "").split(",")[0]?.trim() ?? "";
}

/** The request's own origin when its host is allowlisted (the qr-login
 *  posture), else null. Localhost / 127.0.0.1 are allowed for dev and
 *  tests; every other host is refused so a forged Host header cannot
 *  steer generated links off-deployment. */
export function requestSiteOrigin(req: OriginRequest): string | null {
  const rawHost = firstHeader(req, "x-forwarded-host") || (req.get ? req.get("host") ?? "" : firstHeader(req, "host"));
  if (!rawHost) return null;
  const hostname = rawHost.split(":")[0]!.toLowerCase();
  const allowed =
    ALLOWED_HOSTS.has(hostname) || hostname === "localhost" || hostname === "127.0.0.1";
  if (!allowed) return null;
  const proto = firstHeader(req, "x-forwarded-proto") || req.protocol || "https";
  return cleanOrigin(`${proto}://${rawHost}`);
}

/** Resolve this deployment's site origin: explicit configuration
 *  first, then the allowlisted request origin. Null when neither
 *  exists — callers must NOT substitute a production default. */
export function resolveSiteOrigin(req?: OriginRequest | null): string | null {
  return configuredSiteOrigin() ?? (req ? requestSiteOrigin(req) : null);
}
