/**
 * oauth-return (Stack 50 wave 3, item B-13) — the OAuth
 * return-target allowlist. Pins the security contract the social
 * and calendar-sync callbacks rely on:
 *  - only the World marker resolves to a return target;
 *  - the landing is /world ONLY for exactly the allowlisted
 *    target — every other value (absolute URLs, protocol-relative
 *    URLs, other site paths, junk) falls back to the caller's 2D
 *    default, so the mechanism can never become an open redirect.
 */
import { describe, it, expect } from "vitest";
import { OAUTH_WORLD_RETURN, oauthLandingPath, resolveOAuthReturnTarget } from "../oauth-return";

describe("oauth-return — resolveOAuthReturnTarget", () => {
  it("resolves the World marker (word or path form) to /world", () => {
    expect(resolveOAuthReturnTarget("world")).toBe("/world");
    expect(resolveOAuthReturnTarget("/world")).toBe("/world");
    expect(OAUTH_WORLD_RETURN).toBe("/world");
  });

  it("resolves nothing else — URLs, other paths and junk are not targets", () => {
    for (const v of [
      "https://evil.example.com",
      "http://evil.example.com/world",
      "//evil.example.com",
      "/settings",
      "/store/dashboard",
      "/world.evil.example.com",
      "/world/../settings",
      "World",
      " world",
      "",
      null,
      undefined,
      42,
      {},
      ["/world"],
    ]) {
      expect(resolveOAuthReturnTarget(v), String(v)).toBeNull();
    }
  });
});

describe("oauth-return — oauthLandingPath", () => {
  it("lands on /world only for the exact allowlisted target", () => {
    expect(oauthLandingPath("/world", "/settings")).toBe("/world");
    expect(oauthLandingPath("/world", "/store/dashboard")).toBe("/world");
  });

  it("falls back to the caller's default for anything else — never an open redirect", () => {
    for (const v of [
      "https://evil.example.com",
      "//evil.example.com",
      "/settings?social=error",
      "/world/extra",
      null,
      undefined,
      "",
    ]) {
      expect(oauthLandingPath(v, "/settings"), String(v)).toBe("/settings");
      expect(oauthLandingPath(v, "/store/dashboard"), String(v)).toBe("/store/dashboard");
    }
  });
});
