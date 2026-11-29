/**
 * W9-B10 — AccountSettingsDesk Discord remainder keyed:
 * new discordLive.* (27 keys: the Discord webhook section's chrome,
 * labels, aria-labels, placeholders + note/error strings) and
 * discordRoles.* +4 (the role-sync fallback strings: startLinkFailed,
 * confirmCodeFailed, unlinkFailed, saveRoleFailed).
 * Excluded: internal error-code strings that never render ("load
 * failed", "unlink failed", "revoke failed", "update/delete/history
 * failed" — they set booleans or feed apiErrorMessage's code map),
 * status tokens, and the webhook URL format placeholder
 * ("https://discord.com/api/webhooks/…" — notation, per the
 * ReleaseDesk "https://…" precedent). en source; non-en
 * byte-identical English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const EXPECTED_DISCORD_LIVE_KEYS = 27;
const NEW_DISCORD_ROLES_KEYS = [
  "discordRoles.confirmCodeFailed",
  "discordRoles.saveRoleFailed",
  "discordRoles.startLinkFailed",
  "discordRoles.unlinkFailed",
] as const;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat, "");
}
const SRC = read("./AccountSettingsDesk.tsx");

describe("W9-B10 account-settings Discord i18n", () => {
  it("discordLive namespace has exactly the expected key count in en", () => {
    const keys = Object.keys(CATS.en!).filter((k) => k.startsWith("discordLive."));
    expect(keys.length).toBe(EXPECTED_DISCORD_LIVE_KEYS);
  });

  it("all 10 catalogs carry discordLive with exact key parity", () => {
    const enKeys = Object.keys(CATS.en!).filter((k) => k.startsWith("discordLive.")).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).filter((k) => k.startsWith("discordLive.")).sort(), loc).toEqual(enKeys);
    }
  });

  it("discordLive non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
    for (const loc of LOCALES.slice(1))
      for (const k of Object.keys(CATS.en!).filter((x) => x.startsWith("discordLive.")))
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
  });

  it("the four new discordRoles keys exist with exact values in all 10 catalogs", () => {
    const expected: Record<string, string> = {
      "discordRoles.confirmCodeFailed": "That code didn't work.",
      "discordRoles.saveRoleFailed": "Couldn't save the role.",
      "discordRoles.startLinkFailed": "Couldn't start the link.",
      "discordRoles.unlinkFailed": "Couldn't unlink — your Discord is still linked — try again.",
    };
    for (const k of NEW_DISCORD_ROLES_KEYS) {
      for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(expected[k]);
    }
  });

  it("literal key references in the component equal the discordLive catalog key set", () => {
    const refs = new Set([...SRC.matchAll(/discordLive\.([A-Za-z0-9]+)/g)].map((m) => `discordLive.${m[1]}`));
    expect([...refs].sort()).toEqual(
      Object.keys(CATS.en!).filter((k) => k.startsWith("discordLive.")).sort(),
    );
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const lit of [
      '"Discord Live"', '"Connected"', '"Disconnect"', '"Save changes"',
      '"Connect Discord"', '"Couldn\'t save the role."', '"Paste your webhook URL',
      '"Default @everyone ping"', '"LIVE NOW"', '"Channel label (optional)"',
      '"#announcements"', '"Webhook URL"', '"Replace webhook URL"',
      '"That code didn\'t work."', '"Couldn\'t start the link."',
    ]) expect(SRC, lit).not.toContain(lit);
  });

  it("excluded classes stay English in source", () => {
    /* Internal error-code strings (never rendered) + the webhook URL
       format placeholder (notation) + API route labels. */
    expect(SRC).toContain('throw new Error("load failed")');
    expect(SRC).toContain('placeholder="https://discord.com/api/webhooks/…"');
    expect(SRC).toContain("GET /api/v1/me");
  });
});
