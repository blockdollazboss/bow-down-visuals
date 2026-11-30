/**
 * discordRoles i18n parity (Stack 20 item 2).
 *
 * The namespace must exist, non-empty, in ALL 10 catalogs, with the
 * exact en key set — a key added to en without its nine siblings
 * fails here. Non-en values are agent-drafted translations
 * (standing practice, unreviewed); en is pinned literally for the
 * honesty-critical lines (not-connected, sync states) so the copy
 * the member reads about a FAILED or ABSENT sync can never drift
 * into claiming success.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"];

function load(locale: string): Record<string, any> {
  return JSON.parse(readFileSync(new URL(`../locales/${locale}.json`, import.meta.url), "utf8"));
}

const CATS: Record<string, Record<string, any>> = {};
for (const loc of LOCALES) CATS[loc] = load(loc);
const EN_KEYS = Object.keys(CATS.en.discordRoles ?? {}).sort();

describe("discordRoles exists in all 10 catalogs with the en key set", () => {
  it("en carries the full namespace", () => {
    /* Stack-50 Wave 9 (W9-B10, commit 42122f9ba) keyed the DiscordSection
       role-sync fallbacks into discordRoles.* (+4: startLinkFailed,
       confirmCodeFailed, saveRoleFailed, unlinkFailed — all four are
       referenced by components and mirrored in all 10 catalogs). */
    expect(EN_KEYS.length).toBe(40);
  });
  for (const loc of LOCALES.filter((l) => l !== "en")) {
    it(`${loc} mirrors every en key, non-empty`, () => {
      const ns = CATS[loc].discordRoles ?? {};
      expect(Object.keys(ns).sort()).toEqual(EN_KEYS);
      for (const key of EN_KEYS) {
        expect(typeof ns[key]).toBe("string");
        expect(ns[key].trim().length).toBeGreaterThan(0);
      }
    });
  }
});

describe("the honesty-critical en lines are pinned", () => {
  it("not-connected copy never claims roles are syncing", () => {
    expect(CATS.en.discordRoles.notConnectedBody).toContain("can't sync right now");
    expect(CATS.en.discordRoles.syncNotConnected).toBe("Not connected");
    expect(CATS.en.discordRoles.syncFailed).toBe("Last sync failed");
    expect(CATS.en.discordRoles.syncSynced).toBe("Synced");
  });
  it("no locale's synced label leaks into its not-connected label", () => {
    for (const loc of LOCALES) {
      const ns = CATS[loc].discordRoles;
      expect(ns.syncNotConnected).not.toBe(ns.syncSynced);
    }
  });
});
