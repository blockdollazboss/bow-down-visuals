/**
 * D6-04 — checkoutBaseUrl is the ONE base-URL builder for checkout return
 * URLs. Pins:
 *  - deployed runtime (production NODE_ENV or Render) + loopback base +
 *    a configured Stripe key → refuses with the house sentence;
 *  - deployed + public host → returns it;
 *  - local/dev loopback → returns it (dev keeps working);
 *  - deployed + loopback but NO key → returns it (sandbox posture
 *    byte-identical to before the guard);
 *  - REPLIT env precedence (REPLIT_DOMAINS → REPLIT_DEV_DOMAIN → request
 *    host → localhost) is unchanged.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkoutBaseUrl } from "../stripe-checkout";

const KEYS = [
  "NODE_ENV",
  "RENDER",
  "REPLIT_DOMAINS",
  "REPLIT_DEV_DOMAIN",
  "STRIPE_SECRET_KEY",
] as const;
const saved: Record<string, string | undefined> = {};

const TEST_KEY_FIXTURE = "sk_" + "test_" + "0".repeat(24);
const HOUSE_SENTENCE =
  "Refusing to build a checkout return URL on a loopback base — no public base URL is configured for this deployment";

function reqWith(host: string, proto?: string) {
  return {
    headers: {
      host,
      ...(proto ? { "x-forwarded-proto": proto } : {}),
    },
  } as never;
}

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("checkoutBaseUrl deployed-loopback guard (D6-04)", () => {
  it("throws on deployed (production) + loopback request host + key", () => {
    process.env["NODE_ENV"] = "production";
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    expect(() => checkoutBaseUrl(reqWith("localhost:5000", "http"))).toThrow(
      HOUSE_SENTENCE,
    );
  });

  it("throws on deployed (Render) + fallback localhost base + key", () => {
    process.env["RENDER"] = "true";
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    expect(() => checkoutBaseUrl()).toThrow(HOUSE_SENTENCE);
  });

  it("throws on deployed + 127.0.0.1 and [::1] loopback hosts + key", () => {
    process.env["NODE_ENV"] = "production";
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    expect(() => checkoutBaseUrl(reqWith("127.0.0.1:8080", "http"))).toThrow(
      HOUSE_SENTENCE,
    );
    expect(() => checkoutBaseUrl(reqWith("[::1]:8080", "http"))).toThrow(
      HOUSE_SENTENCE,
    );
  });

  it("returns a public host on a deployed runtime with a key", () => {
    process.env["NODE_ENV"] = "production";
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    expect(checkoutBaseUrl(reqWith("bowdownvisuals.com"))).toBe(
      "https://bowdownvisuals.com",
    );
  });

  it("returns loopback locally (non-deployed) even with a key", () => {
    process.env["NODE_ENV"] = "development";
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    expect(checkoutBaseUrl(reqWith("localhost:5000", "http"))).toBe(
      "http://localhost:5000",
    );
    expect(checkoutBaseUrl()).toBe("http://localhost");
  });

  it("returns loopback on a deployed runtime when NO key is configured (sandbox unchanged)", () => {
    process.env["NODE_ENV"] = "production";
    expect(checkoutBaseUrl(reqWith("localhost:5000", "http"))).toBe(
      "http://localhost:5000",
    );
  });
});

describe("checkoutBaseUrl REPLIT precedence (unchanged)", () => {
  it("REPLIT_DOMAINS first entry beats REPLIT_DEV_DOMAIN and the request host", () => {
    process.env["REPLIT_DOMAINS"] = "first.example.com,second.example.com";
    process.env["REPLIT_DEV_DOMAIN"] = "dev.example.com";
    expect(checkoutBaseUrl(reqWith("req.example.com"))).toBe(
      "https://first.example.com",
    );
  });

  it("REPLIT_DEV_DOMAIN beats the request host", () => {
    process.env["REPLIT_DEV_DOMAIN"] = "dev.example.com";
    expect(checkoutBaseUrl(reqWith("req.example.com"))).toBe(
      "https://dev.example.com",
    );
  });

  it("a public REPLIT_DOMAINS base is returned on a deployed runtime with a key", () => {
    process.env["NODE_ENV"] = "production";
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    process.env["REPLIT_DOMAINS"] = "app.example.com";
    expect(checkoutBaseUrl(reqWith("localhost:5000", "http"))).toBe(
      "https://app.example.com",
    );
  });
});
