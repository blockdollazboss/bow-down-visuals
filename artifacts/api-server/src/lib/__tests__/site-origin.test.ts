/**
 * site-origin (Stack 50 Wave 4, D4-05/D4-06) — the shared resolver
 * every absolute-URL surface now routes through. The law it pins:
 * an explicitly configured origin wins, an allowlisted request host
 * resolves to itself, and NOTHING ever falls back to the production
 * domain silently.
 */
import { describe, it, expect } from "vitest";
import {
  configuredSiteOrigin,
  requestSiteOrigin,
  resolveSiteOrigin,
} from "../site-origin";

function req(host: string, proto = "https", forwardedHost?: string) {
  return {
    headers: {
      host,
      ...(forwardedHost ? { "x-forwarded-host": forwardedHost } : {}),
      "x-forwarded-proto": proto,
    },
    protocol: proto,
    get: (name: string) => (name === "host" ? host : undefined),
  };
}

describe("configuredSiteOrigin", () => {
  it("returns null when nothing is configured — never a production default", () => {
    expect(configuredSiteOrigin({})).toBeNull();
  });

  it("reads the house origin envs in priority order and strips paths/slashes", () => {
    expect(configuredSiteOrigin({ PUBLIC_SITE_URL: "https://bow-down-visuals-staging.onrender.com/" })).toBe(
      "https://bow-down-visuals-staging.onrender.com",
    );
    expect(
      configuredSiteOrigin({ SITE_ORIGIN: "https://a.example", PUBLIC_SITE_URL: "https://b.example" }),
    ).toBe("https://a.example");
    expect(configuredSiteOrigin({ APP_PUBLIC_URL: "https://c.example/some/path" })).toBe("https://c.example");
  });

  it("skips unparseable and non-http(s) values", () => {
    expect(configuredSiteOrigin({ SITE_ORIGIN: "not a url", PUBLIC_URL: "ftp://x.example" })).toBeNull();
    expect(configuredSiteOrigin({ SITE_ORIGIN: "not a url", SITE_URL: "https://ok.example" })).toBe(
      "https://ok.example",
    );
  });
});

describe("requestSiteOrigin", () => {
  it("resolves allowlisted hosts to themselves (staging stays staging)", () => {
    expect(requestSiteOrigin(req("bow-down-visuals-staging.onrender.com"))).toBe(
      "https://bow-down-visuals-staging.onrender.com",
    );
    expect(requestSiteOrigin(req("bowdownvisuals.com"))).toBe("https://bowdownvisuals.com");
    expect(requestSiteOrigin(req("127.0.0.1:4100", "http"))).toBe("http://127.0.0.1:4100");
  });

  it("refuses a non-allowlisted (spoofed) host", () => {
    expect(requestSiteOrigin(req("evil.example.com"))).toBeNull();
    expect(requestSiteOrigin(req("bowdownvisuals.com.evil.example.com"))).toBeNull();
  });

  it("honors the forwarded host first, still allowlisted", () => {
    expect(requestSiteOrigin(req("internal:3000", "https", "bow-down-visuals-staging.onrender.com"))).toBe(
      "https://bow-down-visuals-staging.onrender.com",
    );
    expect(requestSiteOrigin(req("internal:3000", "https", "evil.example.com"))).toBeNull();
  });
});

describe("resolveSiteOrigin", () => {
  it("is null with no config and no request — the no-silent-production pin", () => {
    const saved = { ...process.env };
    for (const k of ["SITE_ORIGIN", "PUBLIC_SITE_URL", "APP_PUBLIC_URL", "PUBLIC_URL", "SITE_URL", "PUBLIC_BASE_URL"]) {
      delete process.env[k];
    }
    try {
      expect(resolveSiteOrigin()).toBeNull();
      expect(resolveSiteOrigin(req("evil.example.com"))).toBeNull();
      expect(resolveSiteOrigin(req("bow-down-visuals-staging.onrender.com"))).toBe(
        "https://bow-down-visuals-staging.onrender.com",
      );
    } finally {
      Object.assign(process.env, saved);
    }
  });
});
