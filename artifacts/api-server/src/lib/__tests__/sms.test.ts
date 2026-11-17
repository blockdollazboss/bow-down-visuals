/**
 * Final Stack item 11 — SMS fan channel to the activation line.
 *
 * The contract under test:
 *  - Config gating: with no live provider env, the channel reports
 *    NOT_CONFIGURED and getSmsProvider returns null — the send door
 *    therefore has nothing to fake a send with.
 *  - Capture plumbing is real: phone normalization to E.164, the
 *    exact consent copy that gets recorded, STOP/START/HELP keyword
 *    classification, and the absolute opt-out audience rule.
 *  - Route wiring (source pins): consent is a hard input on both
 *    capture doors, the send door refuses 503 not_configured BEFORE
 *    any status stamp, and nothing in the channel charges credits
 *    (delta ZERO — no price was invented).
 *  - No provider/vendor name appears in the route or the lib's
 *    user-facing strings.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  SMS_CONSENT_COPY,
  classifyInboundSms,
  createHttpSmsProvider,
  getSmsProvider,
  isSmsAudienceMember,
  isSmsEnabled,
  normalizePhone,
  smsConfigStatus,
  smsConsentTextFor,
} from "../sms";

const OFF: Record<string, string | undefined> = {};
const ON: Record<string, string | undefined> = {
  SMS_ENABLED: "1",
  SMS_PROVIDER_URL: "https://provider.example/messages",
  SMS_PROVIDER_TOKEN: "test-token",
  SMS_FROM_NUMBER: "+15550001111",
};

describe("smsConfigStatus — the activation line", () => {
  it("is not_configured by default, listing every missing gate", () => {
    const s = smsConfigStatus(OFF);
    expect(s.configured).toBe(false);
    expect(s.state).toBe("not_configured");
    expect(s.missing).toEqual(["SMS_ENABLED", "SMS_PROVIDER_URL", "SMS_PROVIDER_TOKEN", "SMS_FROM_NUMBER"]);
  });
  it("stays dark when the flag is on but provider values are absent (trial-only reality)", () => {
    const s = smsConfigStatus({ SMS_ENABLED: "true" });
    expect(s.configured).toBe(false);
    expect(s.state).toBe("not_configured");
    expect(s.missing).toEqual(["SMS_PROVIDER_URL", "SMS_PROVIDER_TOKEN", "SMS_FROM_NUMBER"]);
  });
  it("stays dark when values exist but the flag is off", () => {
    const { SMS_ENABLED: _drop, ...rest } = ON;
    expect(smsConfigStatus(rest).configured).toBe(false);
  });
  it("is ready only when the flag and every value are present and the number is dialable", () => {
    expect(smsConfigStatus(ON)).toEqual({ configured: true, state: "ready", missing: [] });
    const bad = smsConfigStatus({ ...ON, SMS_FROM_NUMBER: "not-a-number" });
    expect(bad.configured).toBe(false);
    expect(bad.missing).toContain("SMS_FROM_NUMBER");
  });
  it("isSmsEnabled accepts only affirmative values", () => {
    expect(isSmsEnabled({ SMS_ENABLED: "1" })).toBe(true);
    expect(isSmsEnabled({ SMS_ENABLED: " TRUE " })).toBe(true);
    expect(isSmsEnabled({ SMS_ENABLED: "yes" })).toBe(false);
    expect(isSmsEnabled(OFF)).toBe(false);
  });
  it("getSmsProvider is null at the line — no provider, no fake sends", () => {
    expect(getSmsProvider(OFF)).toBeNull();
    expect(getSmsProvider({ SMS_ENABLED: "1" })).toBeNull();
    expect(getSmsProvider(ON)).not.toBeNull();
  });
});

describe("normalizePhone — capture stores E.164 or nothing", () => {
  it("normalizes common fan-entered shapes", () => {
    expect(normalizePhone("5551234567")).toBe("+15551234567");
    expect(normalizePhone("(555) 123-4567")).toBe("+15551234567");
    expect(normalizePhone("1-555-123-4567")).toBe("+15551234567");
    expect(normalizePhone("+1 555 123 4567")).toBe("+15551234567");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
  });
  it("refuses anything that cannot be dialed", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("555-CALL-NOW")).toBeNull();
    expect(normalizePhone("+0123456789")).toBeNull();
    expect(normalizePhone("5551234567 ext 9")).toBeNull();
    expect(normalizePhone("555123456789012345")).toBeNull();
  });
});

describe("consent record copy", () => {
  it("carries the list name, the STOP instruction, and rates disclosure", () => {
    const text = smsConsentTextFor("My Fan List");
    expect(text).toContain("My Fan List");
    expect(text).toContain("Reply STOP to opt out");
    expect(text).toContain("Message and data rates may apply");
    expect(SMS_CONSENT_COPY).toContain("{{listName}}");
  });
  it("falls back honestly when a list name is missing", () => {
    expect(smsConsentTextFor("")).toContain("this creator");
  });
});

describe("classifyInboundSms — STOP is absolute, keywords lead", () => {
  it("classifies the carrier keyword sets", () => {
    for (const w of ["STOP", "stop", "STOPALL", "UNSUBSCRIBE", "END", "QUIT", "CANCEL"]) {
      expect(classifyInboundSms(w), w).toBe("opt_out");
    }
    for (const w of ["START", "YES", "UNSTOP"]) {
      expect(classifyInboundSms(w), w).toBe("opt_in");
    }
    expect(classifyInboundSms("HELP")).toBe("help");
    expect(classifyInboundSms("INFO")).toBe("help");
  });
  it("only the first word decides — a keyword in a sentence is a fan talking", () => {
    expect(classifyInboundSms("please stop texting me")).toBe("other");
    expect(classifyInboundSms("STOP.")).toBe("opt_out");
    expect(classifyInboundSms("")).toBe("other");
    expect(classifyInboundSms("love the new drop!")).toBe("other");
  });
});

describe("audience rule — opt-out suppression is absolute", () => {
  it("excludes opted-out rows, includes active rows", () => {
    expect(isSmsAudienceMember({ optedOutAt: null })).toBe(true);
    expect(isSmsAudienceMember({ optedOutAt: new Date() })).toBe(false);
    expect(isSmsAudienceMember({ optedOutAt: "2026-01-01T00:00:00Z" })).toBe(false);
  });
});

describe("createHttpSmsProvider — the adapter behind the line", () => {
  it("posts one JSON message with the configured from-number and reads the id back", async () => {
    const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
    const provider = createHttpSmsProvider(ON, async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ id: "msg_1" }) };
    });
    const result = await provider.sendOne("+15551234567", "New drop Friday");
    expect(result).toEqual({ ok: true, providerMessageId: "msg_1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://provider.example/messages");
    const body = JSON.parse(String((calls[0]!.init as { body: string }).body));
    expect(body).toEqual({ to: "+15551234567", from: "+15550001111", body: "New drop Friday" });
    const headers = (calls[0]!.init as { headers: Record<string, string> }).headers;
    expect(headers.Authorization).toBe("Bearer test-token");
  });
  it("reports provider rejection as a failure, never as delivered", async () => {
    const provider = createHttpSmsProvider(ON, async () => ({
      ok: false, status: 400, json: async () => ({}),
    }));
    expect(await provider.sendOne("+15551234567", "hi")).toEqual({ ok: false, error: "provider_status_400" });
  });
  it("reports an unreachable provider as a failure", async () => {
    const provider = createHttpSmsProvider(ON, async () => { throw new Error("socket closed"); });
    const result = await provider.sendOne("+15551234567", "hi");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("socket closed");
  });
});

describe("route + schema wiring (source pins)", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const route = read("../../routes/generate/sms-fans.ts");

  it("consent is a hard literal-true input on BOTH capture doors", () => {
    const occurrences = route.match(/consent: z\.literal\(true\)/g) ?? [];
    expect(occurrences).toHaveLength(2);
    expect(route).toContain('code: "consent_required"');
  });
  it("the send door checks the provider BEFORE any campaign status stamp", () => {
    const providerCheck = route.indexOf("getSmsProvider()");
    const notConfigured = route.indexOf('code: "not_configured"');
    const firstStamp = route.indexOf('status: "sending"');
    expect(providerCheck).toBeGreaterThan(-1);
    expect(notConfigured).toBeGreaterThan(providerCheck);
    expect(firstStamp).toBeGreaterThan(notConfigured);
    expect(route).toContain("res.status(503)");
  });
  it("STOP handling stamps opted_out + writes the consent event; START never creates a subscriber", () => {
    expect(route).toContain('optOutSource: "stop_keyword"');
    expect(route).toContain('kind: "opt_out", source: "stop_keyword"');
    expect(route).toContain('kind: "re_opt_in", source: "start_keyword"');
    const inbound = route.slice(route.indexOf("/email-list/sms/inbound"), route.indexOf("/email-list/lists/:id/sms-subscribers"));
    expect(inbound).not.toContain(".insert(smsSubscribersTable)");
  });
  it("charges ZERO credits anywhere in the channel — no price was invented", () => {
    expect(route).not.toContain("chargeCredits");
    expect(route).not.toContain("refundCredits");
    const lib = read("../sms.ts");
    expect(lib).not.toContain("chargeCredits");
  });
  it("no provider/vendor name appears in the route or lib (user copy says 'text message')", () => {
    for (const src of [route, read("../sms.ts")]) {
      expect(src.toLowerCase()).not.toContain("twilio");
    }
    expect(route).toContain("Text message sending isn't turned on yet");
  });
  it("the schema carries the consent record + opt-out on the subscriber row", () => {
    const schema = read("../../../../../lib/db/src/schema/sms-fans.ts");
    for (const token of ["consentAt", "consentSource", "consentText", "optedOutAt", "optOutSource", "smsConsentEventsTable", "smsCampaignsTable"]) {
      expect(schema, token).toContain(token);
    }
  });
  it("migration 0350 creates the three tables idempotently", () => {
    const sql = read("../../../../../lib/db/migrations/0350_sms_fan_channel.sql");
    for (const table of ["sms_subscribers", "sms_consent_events", "sms_campaigns"]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(sql).not.toMatch(/^\s*BEGIN\b/m);
    expect(sql).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY/);
  });
});
