/**
 * D-03 — Lulu live-mode gate pins.
 *
 * Before D-03, production was reached by LULU_USE_SANDBOX=false
 * alone: any other value silently meant sandbox, and one copied-over
 * env var flipped real-money print orders live. The gate now
 * mirrors W2-33's STRIPE_LIVE_ENABLED shape:
 *   - live requires BOTH LULU_USE_SANDBOX=false AND
 *     LULU_LIVE_ENABLED exactly "1";
 *   - the default posture stays sandbox;
 *   - requesting production without the gate is refused at order
 *     time (assertLuluConfigured throws before any network call) —
 *     never a silent sandbox fulfillment under prod intent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  isLuluLiveEnabled,
  isLuluSandbox,
  createPrintOrder,
  __resetLuluTokenCacheForTests,
} from "../lulu-print";

const ENV_KEYS = ["LULU_USE_SANDBOX", "LULU_LIVE_ENABLED", "LULU_CLIENT_KEY", "LULU_CLIENT_SECRET"] as const;
const savedEnv: Record<string, string | undefined> = {};

let fetchUrls: string[];
let fetchMock: ReturnType<typeof vi.fn>;

function stubFetch() {
  fetchUrls = [];
  fetchMock = vi.fn(async (url: string) => {
    fetchUrls.push(String(url));
    const isToken = String(url).includes("/auth/");
    const payload = isToken
      ? { access_token: "test-token", expires_in: 300 }
      : { id: 4242, status: "CREATED" };
    return {
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    } as any;
  });
  vi.stubGlobal("fetch", fetchMock);
}

const ORDER_INPUT = {
  contactEmail: "buyer@example.com",
  externalId: "ext-test-1",
  title: "Test Book",
  quantity: 1,
  podPackageId: "sku-bw",
  coverUrl: "https://cdn.example/cover.pdf",
  interiorUrl: "https://cdn.example/interior.pdf",
  shippingAddress: {
    name: "Buyer",
    street1: "1 Main St",
    city: "Springfield",
    country_code: "US",
    postcode: "01101",
    phone_number: "555-0100",
  },
  shippingLevel: "MAIL" as const,
};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  __resetLuluTokenCacheForTests();
  stubFetch();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.unstubAllGlobals();
});

describe("D-03 — the LULU_LIVE_ENABLED gate shape", () => {
  it("only the exact value \"1\" enables live mode", () => {
    expect(isLuluLiveEnabled({})).toBe(false);
    expect(isLuluLiveEnabled({ LULU_LIVE_ENABLED: "1" })).toBe(true);
    expect(isLuluLiveEnabled({ LULU_LIVE_ENABLED: "true" })).toBe(false);
    expect(isLuluLiveEnabled({ LULU_LIVE_ENABLED: "0" })).toBe(false);
    expect(isLuluLiveEnabled({ LULU_LIVE_ENABLED: "yes" })).toBe(false);
  });

  it("defaults to sandbox when nothing is set", () => {
    expect(isLuluSandbox({})).toBe(true);
    expect(isLuluSandbox()).toBe(true);
  });

  it("LULU_USE_SANDBOX=false WITHOUT the gate stays sandbox (fail-closed)", () => {
    expect(isLuluSandbox({ LULU_USE_SANDBOX: "false" })).toBe(true);
    expect(isLuluSandbox({ LULU_USE_SANDBOX: "false", LULU_LIVE_ENABLED: "true" })).toBe(true);
  });

  it("the gate alone does not go live — non-sandbox must also be requested", () => {
    expect(isLuluSandbox({ LULU_LIVE_ENABLED: "1" })).toBe(true);
    expect(isLuluSandbox({ LULU_USE_SANDBOX: "true", LULU_LIVE_ENABLED: "1" })).toBe(true);
  });

  it("BOTH legs together select production", () => {
    expect(isLuluSandbox({ LULU_USE_SANDBOX: "false", LULU_LIVE_ENABLED: "1" })).toBe(false);
    expect(isLuluSandbox({ LULU_USE_SANDBOX: "FALSE", LULU_LIVE_ENABLED: "1" })).toBe(false);
  });
});

describe("D-03 — order-time behavior", () => {
  it("refuses at order time when production is requested without the gate — no network call", async () => {
    process.env["LULU_CLIENT_KEY"] = "key";
    process.env["LULU_CLIENT_SECRET"] = "secret";
    process.env["LULU_USE_SANDBOX"] = "false";
    await expect(createPrintOrder(ORDER_INPUT)).rejects.toThrow(/LULU_LIVE_ENABLED/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("places sandbox orders against the sandbox base by default", async () => {
    process.env["LULU_CLIENT_KEY"] = "key";
    process.env["LULU_CLIENT_SECRET"] = "secret";
    await createPrintOrder(ORDER_INPUT);
    expect(fetchUrls.length).toBeGreaterThan(0);
    for (const u of fetchUrls) expect(u.startsWith("https://api.sandbox.lulu.com")).toBe(true);
  });

  it("places live orders against the production base only with BOTH legs set", async () => {
    process.env["LULU_CLIENT_KEY"] = "key";
    process.env["LULU_CLIENT_SECRET"] = "secret";
    process.env["LULU_USE_SANDBOX"] = "false";
    process.env["LULU_LIVE_ENABLED"] = "1";
    await createPrintOrder(ORDER_INPUT);
    expect(fetchUrls.length).toBeGreaterThan(0);
    for (const u of fetchUrls) expect(u.startsWith("https://api.lulu.com")).toBe(true);
  });
});
