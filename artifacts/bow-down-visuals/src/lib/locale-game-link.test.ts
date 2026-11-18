import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — gameLink ──────────────────────────────────────
   The gameLink namespace (Stack D: the /link-game page + the
   Settings installs card) follows the locale-wave pattern: every
   key exists in all 10 catalogs with matching interpolation
   placeholders. The nine non-en catalogs carry the English source
   VERBATIM, flagged UNREVIEWED here — the house treatment for new
   namespaces (money-adjacent copy is never agent-translated; the
   amounts themselves never come from copy at all — the server
   computes them). When a reviewed translation lands for a locale,
   that locale's verbatim pin below is the thing to relax, key by
   key.

   Also pins: every key the two surfaces actually reference exists
   in en, and en carries no unreferenced key (a renamed key fails
   here, not as a raw key on the page). */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.gameLink as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const referenced = new Set<string>();
for (const rel of [
  "../pages/link-game.tsx",
  "../components/GameLinksSettings.tsx",
  /* Stack 50 wave 2 (W2-15): the World's mirror of this surface —
     its extra keys (the board title, the receipt shelf, the
     quest-pool line) are referenced from here. */
  "../components/world/native/GameLinkDesk.tsx",
]) {
  for (const m of read(rel).matchAll(/gameLink\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — gameLink (UNREVIEWED English-verbatim in the other nine)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(30);
  });

  it("every key the surfaces reference exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThanOrEqual(30);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the surfaces`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))("%s has every gameLink key, non-empty, English-verbatim (UNREVIEWED)", (loc) => {
    const block = catalogs[loc]?.gameLink as Record<string, string> | undefined;
    expect(block, `${loc} missing gameLink`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key], `${loc}:${key}`).toBe(enBlock[key]);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });
});
