import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — worldDmCalls (Stack 50 Wave 5, B5-05) ──────────
   The worldDmCalls namespace (DM video calls in the World Post
   Office) follows the locale-wave pattern: every key exists in all
   10 catalogs with matching interpolation placeholders. The nine
   non-en catalogs carry the English source VERBATIM, flagged
   UNREVIEWED here — the house treatment for new namespaces. When a
   reviewed translation lands for a locale, that locale's verbatim
   pin below is the thing to relax, key by key.

   Also pins: every key the desk actually references exists in en,
   and en carries no unreferenced key in this namespace (a renamed
   key fails here, not as a raw key in the palace). */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const NS = "worldDmCalls";
const enBlock = catalogs.en?.[NS] as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});
const referenced = new Set<string>();
for (const m of read("../components/world/native/SocialDesk.tsx").matchAll(
  new RegExp(`${NS}\\.([A-Za-z]+)`, "g"),
)) {
  referenced.add(m[1]!);
}

describe(`locale parity — ${NS} (UNREVIEWED English-verbatim in the other nine)`, () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(5);
  });

  it("every key the desk references exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThanOrEqual(5);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${NS}.${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${NS}.${key} is not referenced by the desk`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))(
    "%s has every key, non-empty, English-verbatim (UNREVIEWED)",
    (loc) => {
      const block = catalogs[loc]?.[NS] as Record<string, string> | undefined;
      expect(block, `${loc} missing ${NS}`).toBeDefined();
      expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
      for (const key of enKeys) {
        expect(block![key], `${loc}:${NS}.${key}`).toBe(enBlock[key]);
      }
    },
  );

  it.each(LOCALES)("%s placeholders match en exactly per key", (loc) => {
    const block = catalogs[loc][NS] as Record<string, string>;
    for (const key of enKeys) {
      expect(placeholders(block[key]), `${loc}:${NS}.${key}`).toEqual(placeholders(enBlock[key]));
    }
  });
});
