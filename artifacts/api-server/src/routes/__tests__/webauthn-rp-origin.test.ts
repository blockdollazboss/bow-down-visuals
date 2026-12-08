/**
 * webauthn-rp-origin.test.ts — SOLVE-EVERYTHING Stack 2 (hole-hunt).
 *
 * The RP ID / expected origin used to be derived from the raw Host
 * header by substring match: any host CONTAINING "bowdownvisuals.com"
 * (e.g. bowdownvisuals.com.evil.com) was accepted, and any
 * *.onrender.com host became the RP ID. They now resolve through the
 * shared site-origin allowlist; anything else fails closed (null →
 * the handlers answer 503 not-configured).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getRpId, getOrigin } from "../webauthn";

function fakeReq(headers: Record<string, string>): any {
  return {
    headers,
    protocol: "https",
    get: (name: string) => headers[name.toLowerCase()],
  };
}

const ORIGIN_ENV_KEYS = [
  "SITE_ORIGIN",
  "PUBLIC_SITE_URL",
  "APP_PUBLIC_URL",
  "PUBLIC_URL",
  "SITE_URL",
  "PUBLIC_BASE_URL",
  "WEBAUTHN_RP_ID",
] as const;

beforeEach(() => {
  for (const k of ORIGIN_ENV_KEYS) vi.stubEnv(k, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("WebAuthn RP/origin resolution", () => {
  it("accepts the production host", () => {
    const req = fakeReq({ host: "bowdownvisuals.com" });
    expect(getRpId(req)).toBe("bowdownvisuals.com");
    expect(getOrigin(req)).toBe("https://bowdownvisuals.com");
  });

  it("accepts the staging host as its own RP", () => {
    const req = fakeReq({ host: "bow-down-visuals-staging.onrender.com" });
    expect(getRpId(req)).toBe("bow-down-visuals-staging.onrender.com");
  });

  it("REFUSES a lookalike host that merely contains the domain", () => {
    const req = fakeReq({ host: "bowdownvisuals.com.evil.com" });
    expect(getRpId(req)).toBeNull();
    expect(getOrigin(req)).toBeNull();
  });

  it("REFUSES an arbitrary onrender.com host", () => {
    const req = fakeReq({ host: "attacker-app.onrender.com" });
    expect(getRpId(req)).toBeNull();
    expect(getOrigin(req)).toBeNull();
  });

  it("REFUSES a forged X-Forwarded-Host even on an allowlisted connection", () => {
    const req = fakeReq({
      host: "bowdownvisuals.com",
      "x-forwarded-host": "evil.com",
    });
    expect(getRpId(req)).toBeNull();
    expect(getOrigin(req)).toBeNull();
  });

  it("honours the explicit WEBAUTHN_RP_ID operator override", () => {
    vi.stubEnv("WEBAUTHN_RP_ID", "bowdownvisuals.com");
    const req = fakeReq({ host: "unrelated.example" });
    expect(getRpId(req)).toBe("bowdownvisuals.com");
  });
});
