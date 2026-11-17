import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — calendarSync ──────────────────────────────────
   The calendarSync namespace (Stack 20 item 7: the creator bookings
   Calendar connect card, Google-only v1) follows the locale-wave
   pattern: every key exists in all 10 catalogs with matching
   interpolation placeholders. The nine non-en catalogs carry the
   English source VERBATIM, flagged UNREVIEWED here — the house
   treatment for new namespaces. When a reviewed translation lands
   for a locale, that locale's verbatim pin below is the thing to
   relax, key by key.

   Also pins: every key the card actually references exists in en,
   and en carries no unreferenced key. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.["calendarSync"] as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const referenced = new Set<string>();
for (const rel of ["../components/storefront/CalendarSyncCard.tsx"]) {
  for (const m of read(rel).matchAll(/calendarSync\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — calendarSync (UNREVIEWED English-verbatim in the other nine)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(20);
  });

  it("every key the card references exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThanOrEqual(20);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the card`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))("%s has every calendarSync key, non-empty, English-verbatim (UNREVIEWED)", (loc) => {
    const block = catalogs[loc]?.["calendarSync"] as Record<string, string> | undefined;
    expect(block, `${loc} missing calendarSync`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key], `${loc}:${key}`).toBe(enBlock[key]);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });
});
