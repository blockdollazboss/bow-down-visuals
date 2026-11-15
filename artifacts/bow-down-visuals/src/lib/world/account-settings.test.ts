/**
 * account-settings.test.ts — STACK-50 world-settings seam pins.
 *
 * The seam carries the Settings remainder's rails for the World's
 * account surface: every path is the 2D card's own endpoint, the
 * pickers degrade to the cards' own defaults (never an invented
 * state), and the normalizers refuse malformed payloads instead of
 * dressing them up as loaded settings.
 */
import { describe, expect, it } from "vitest";
import {
  SOUND_PREFS_PATH, FEEDBACK_PREFS_PATH, VIRAL_SPIKE_PREFS_PATH,
  MONTH_WRAPPED_PREFS_PATH, GROUP_DIGEST_PREFS_PATH,
  SECOND_LIFE_PREFS_PATH, SECOND_LIFE_REVIVALS_PATH,
  DISCORD_STATUS_PATH, DISCORD_WEBHOOK_PATH,
  API_KEYS_PATH, API_WEBHOOKS_PATH, VAULT_PATH,
  apiKeyPath, apiWebhookPath, webhookDeliveriesPath,
  secondLifeDecisionPath, vaultJobPath,
  SOUND_KIND_ROWS, SOUND_PREFS_ALL_ON, pickSoundPrefs,
  GROUP_DIGEST_DEFAULTS, pickGroupDigestPrefs, enabledOf,
  PUSH_CATEGORY_ROWS, normalizeDiscordStatus,
  API_KEY_ACTIVE_LIMIT_FALLBACK, normalizeApiKeysLoad,
  activeKeyCountOf, activeKeyLimitOf,
  normalizeWebhooks, normalizeDeliveries,
  pickSecondLifePrefs, normalizeRevivals,
} from "./account-settings";

describe("rail paths are the 2D cards' own endpoints", () => {
  it("pins every settings rail byte for byte", () => {
    expect(SOUND_PREFS_PATH).toBe("/api/sound-prefs");
    expect(FEEDBACK_PREFS_PATH).toBe("/api/pitch-fix/feedback-prefs");
    expect(VIRAL_SPIKE_PREFS_PATH).toBe("/api/viral-spike-prefs");
    expect(MONTH_WRAPPED_PREFS_PATH).toBe("/api/month-wrapped/prefs");
    expect(GROUP_DIGEST_PREFS_PATH).toBe("/api/group-digest-prefs");
    expect(SECOND_LIFE_PREFS_PATH).toBe("/api/second-life/prefs");
    expect(SECOND_LIFE_REVIVALS_PATH).toBe("/api/second-life/revivals?status=proposed");
    expect(DISCORD_STATUS_PATH).toBe("/api/discord/status");
    expect(DISCORD_WEBHOOK_PATH).toBe("/api/discord/webhook");
    expect(API_KEYS_PATH).toBe("/api/api-keys");
    expect(API_WEBHOOKS_PATH).toBe("/api/api-webhooks");
    expect(VAULT_PATH).toBe("/api/account/vault");
  });

  it("builds the per-item paths the cards build", () => {
    expect(apiKeyPath("k1")).toBe("/api/api-keys/k1");
    expect(apiWebhookPath("w1")).toBe("/api/api-webhooks/w1");
    expect(webhookDeliveriesPath("w1")).toBe("/api/api-webhooks/w1/deliveries");
    expect(secondLifeDecisionPath("r1")).toBe("/api/second-life/revivals/r1/decision");
    expect(vaultJobPath("j1")).toBe("/api/account/vault/j1");
  });
});

describe("sound prefs — the card's table and picker", () => {
  it("carries the five kind rows in the card's order, each with its engine test kind", () => {
    expect(SOUND_KIND_ROWS.map((r) => r.key)).toEqual([
      "notifications_enabled", "messages_enabled", "success_stings_enabled",
      "errors_enabled", "ringtone_enabled",
    ]);
    expect(SOUND_KIND_ROWS.map((r) => r.testKind)).toEqual([
      "notification", "message", "success", "error", "ringtone",
    ]);
  });

  it("pickSoundPrefs fills gaps from the fallback and keeps explicit values", () => {
    expect(pickSoundPrefs({}, SOUND_PREFS_ALL_ON)).toEqual(SOUND_PREFS_ALL_ON);
    expect(pickSoundPrefs({ master_enabled: false }, SOUND_PREFS_ALL_ON)).toEqual({
      ...SOUND_PREFS_ALL_ON, master_enabled: false,
    });
    const off = { ...SOUND_PREFS_ALL_ON, errors_enabled: false };
    expect(pickSoundPrefs({ ringtone_enabled: true }, off).errors_enabled).toBe(false);
  });
});

describe("group digest — defaults and picker", () => {
  it("defaults match the card: on, weekly, email off", () => {
    expect(GROUP_DIGEST_DEFAULTS).toEqual({ enabled: true, frequency: "weekly", email_enabled: false });
    expect(pickGroupDigestPrefs({}, GROUP_DIGEST_DEFAULTS)).toEqual(GROUP_DIGEST_DEFAULTS);
  });

  it("an unknown frequency falls back instead of inventing a third cadence", () => {
    const bad = { frequency: "monthly" } as unknown as Partial<{ frequency: "daily" | "weekly" }>;
    expect(pickGroupDigestPrefs(bad, GROUP_DIGEST_DEFAULTS).frequency).toBe("weekly");
    expect(pickGroupDigestPrefs({ frequency: "daily" }, GROUP_DIGEST_DEFAULTS).frequency).toBe("daily");
  });
});

describe("enabledOf — the one-switch cards default ON", () => {
  it("missing means on; explicit false stays off", () => {
    expect(enabledOf({})).toBe(true);
    expect(enabledOf(null)).toBe(true);
    expect(enabledOf({ enabled: false })).toBe(false);
    expect(enabledOf({ enabled: true })).toBe(true);
  });
});

describe("push category rows are the card's five, in order", () => {
  it("money, messages, live, mentions, social", () => {
    expect(PUSH_CATEGORY_ROWS.map((r) => r.key)).toEqual(["money", "messages", "live", "mentions", "social"]);
    for (const row of PUSH_CATEGORY_ROWS) {
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.description.length).toBeGreaterThan(0);
    }
  });
});

describe("normalizeDiscordStatus", () => {
  it("accepts the card's shape and defaults the flags closed", () => {
    expect(normalizeDiscordStatus({
      configured: true, channel_name: "#live", mention_everyone: true, crypto_ready: true,
    })).toEqual({ configured: true, channel_name: "#live", mention_everyone: true, crypto_ready: true });
    expect(normalizeDiscordStatus({ configured: false })).toEqual({
      configured: false, channel_name: null, mention_everyone: false, crypto_ready: false,
    });
  });

  it("refuses payloads without a boolean configured — never a fake status", () => {
    expect(normalizeDiscordStatus(null)).toBeNull();
    expect(normalizeDiscordStatus({})).toBeNull();
    expect(normalizeDiscordStatus({ configured: "yes" })).toBeNull();
  });
});

describe("normalizeApiKeysLoad + the active-key cap", () => {
  const key = (over: Record<string, unknown> = {}) => ({
    id: "k1", name: "Agent", keyPrefix: "bdv_live_ab", scopes: ["profile:read"],
    createdAt: "2026-11-01T00:00:00Z", lastUsedAt: null, revokedAt: null, ...over,
  });

  it("parses keys and the server's count/limit when present", () => {
    const load = normalizeApiKeysLoad({
      keys: [key()], availableScopes: ["profile:read"], activeKeyCount: 3, activeKeyLimit: 10,
    });
    expect(load?.keys).toHaveLength(1);
    expect(load && activeKeyCountOf(load)).toBe(3);
    expect(load && activeKeyLimitOf(load)).toBe(10);
  });

  it("falls back to counting unrevoked keys and the ruled cap of 10", () => {
    const load = normalizeApiKeysLoad({
      keys: [key(), key({ id: "k2", revokedAt: "2026-11-02T00:00:00Z" })],
      availableScopes: [],
    });
    expect(load && activeKeyCountOf(load)).toBe(1);
    expect(load && activeKeyLimitOf(load)).toBe(API_KEY_ACTIVE_LIMIT_FALLBACK);
    expect(API_KEY_ACTIVE_LIMIT_FALLBACK).toBe(10);
  });

  it("refuses a payload whose keys are not a list of keyed rows", () => {
    expect(normalizeApiKeysLoad({ keys: "nope" })).toBeNull();
    expect(normalizeApiKeysLoad({ keys: [{ name: "no id" }] })).toBeNull();
    expect(normalizeApiKeysLoad(null)).toBeNull();
  });
});

describe("normalizeWebhooks + normalizeDeliveries", () => {
  it("parses endpoints and event types; a malformed row refuses the load", () => {
    const parsed = normalizeWebhooks({
      webhooks: [{
        id: "w1", url: "https://example.com/hook", events: ["new-sale"],
        secretPrefix: "whsec_ab", status: "active", consecutiveFailures: 2,
        createdAt: "2026-11-01T00:00:00Z", disabledAt: null,
      }],
      availableEventTypes: ["new-sale", "new-follower", "new-member"],
    });
    expect(parsed?.webhooks[0]?.consecutiveFailures).toBe(2);
    expect(parsed?.eventTypes).toHaveLength(3);
    expect(normalizeWebhooks({ webhooks: [{ url: "no id" }] })).toBeNull();
  });

  it("deliveries parse with their attempt facts; junk refuses", () => {
    const rows = normalizeDeliveries({
      deliveries: [{
        id: "d1", eventId: "evt-123456", eventType: "new-sale", attempt: 2,
        status: "failed", responseStatus: 500, error: "boom", createdAt: "2026-11-01T00:00:00Z",
      }],
    });
    expect(rows?.[0]).toMatchObject({ attempt: 2, status: "failed", responseStatus: 500 });
    expect(normalizeDeliveries({ deliveries: "nope" })).toBeNull();
    expect(normalizeDeliveries({})).toBeNull();
  });
});

describe("Second Life — prefs default ON, revivals normalize defensively", () => {
  it("pickSecondLifePrefs: no row means the watch is on", () => {
    expect(pickSecondLifePrefs({})).toEqual({ watch_enabled: true });
    expect(pickSecondLifePrefs({ watch_enabled: false })).toEqual({ watch_enabled: false });
  });

  it("keeps only well-formed revival steps with real create links", () => {
    const rows = normalizeRevivals({
      revivals: [{
        id: "r1", kind: "video", mediaId: "m1", currentPlays: 900, baselineDaily: 40,
        plan: {
          steps: [
            { action: "recut_short", createLink: "/create?panel=shorts&source=m1&intent=recut-short" },
            { action: "teleport", createLink: "/nowhere" },
            { action: "fresh_cover", createLink: 42 },
          ],
        },
        createdAt: "2026-11-01T00:00:00Z",
      }, { noId: true }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.plan.steps).toEqual([
      { action: "recut_short", createLink: "/create?panel=shorts&source=m1&intent=recut-short" },
    ]);
    expect(normalizeRevivals(null)).toEqual([]);
    expect(normalizeRevivals({})).toEqual([]);
  });
});
