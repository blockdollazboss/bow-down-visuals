/**
 * D5-05 — spotifyRedirectUri / buildSpotifyAuthUrl follow the shared
 * site-origin doctrine (lib/site-origin, the canonical social.ts
 * shape): an explicitly configured SPOTIFY_REDIRECT_URI wins, else the
 * URI is derived from this deployment's own resolved origin, else the
 * honest answer is "" (not-configured). There is NO silent production
 * default — on staging the old `?? "https://bowdownvisuals.com/…"`
 * presented the production callback to Spotify.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spotifyRedirectUri, buildSpotifyAuthUrl } from "../distribution-legacy";

const ORIGIN_KEYS = [
  "SITE_ORIGIN",
  "PUBLIC_SITE_URL",
  "APP_PUBLIC_URL",
  "PUBLIC_URL",
  "SITE_URL",
  "PUBLIC_BASE_URL",
] as const;
const KEYS = ["SPOTIFY_REDIRECT_URI", ...ORIGIN_KEYS] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function clearAll() {
  for (const k of KEYS) delete process.env[k];
}

function req(host: string, proto = "https") {
  return {
    headers: { host, "x-forwarded-proto": proto },
    protocol: proto,
    get: (name: string) => (name === "host" ? host : undefined),
  };
}

describe("spotifyRedirectUri (D5-05 site-origin doctrine)", () => {
  it("is honestly empty with no explicit env and no resolvable origin — never the production callback", () => {
    clearAll();
    expect(spotifyRedirectUri()).toBe("");
    expect(spotifyRedirectUri(req("evil.example.com"))).toBe("");
  });

  it("derives from the deployment's configured origin", () => {
    clearAll();
    process.env["SITE_ORIGIN"] = "https://bow-down-visuals-staging.onrender.com";
    expect(spotifyRedirectUri()).toBe(
      "https://bow-down-visuals-staging.onrender.com/api/distribution/spotify/callback",
    );
  });

  it("derives from an allowlisted request origin (staging stays staging)", () => {
    clearAll();
    expect(spotifyRedirectUri(req("bow-down-visuals-staging.onrender.com"))).toBe(
      "https://bow-down-visuals-staging.onrender.com/api/distribution/spotify/callback",
    );
    expect(spotifyRedirectUri(req("127.0.0.1:4100", "http"))).toBe(
      "http://127.0.0.1:4100/api/distribution/spotify/callback",
    );
  });

  it("explicit SPOTIFY_REDIRECT_URI wins over any derived origin", () => {
    clearAll();
    process.env["SPOTIFY_REDIRECT_URI"] = "https://staging.test/api/distribution/spotify/callback";
    process.env["SITE_ORIGIN"] = "https://bow-down-visuals-staging.onrender.com";
    expect(spotifyRedirectUri(req("bowdownvisuals.com"))).toBe(
      "https://staging.test/api/distribution/spotify/callback",
    );
  });

  it("buildSpotifyAuthUrl carries the derived redirect URI, not production", () => {
    clearAll();
    const url = new URL(buildSpotifyAuthUrl("client-1", "state-1", req("bow-down-visuals-staging.onrender.com")));
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://bow-down-visuals-staging.onrender.com/api/distribution/spotify/callback",
    );
  });
});
