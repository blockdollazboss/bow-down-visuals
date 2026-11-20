import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — worldProductGifts ─────────────────────────────
   The in-World product-gifting namespace (Stack 50 wave 4,
   B4-11) follows the locale-wave pattern: every key exists in
   all 10 catalogs with matching interpolation placeholders.
   The nine non-en catalogs carry the English source VERBATIM,
   flagged UNREVIEWED here — the house treatment for new
   namespaces (money copy is never agent-translated; the amounts
   themselves interpolate from the rails' own figures). When a
   reviewed translation lands for a locale, that locale's
   verbatim pin below is the thing to relax, key by key.

   Also pins: every key the desks actually reference exists in
   en, and en carries no unreferenced key. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.worldProductGifts as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const referenced = new Set<string>();
for (const rel of ["../components/world/native/ProductGiftingDesk.tsx"]) {
  for (const m of read(rel).matchAll(/worldProductGifts\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — worldProductGifts (UNREVIEWED English-verbatim in the other nine)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(40);
  });

  it("every key the desks reference exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThanOrEqual(40);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the desk`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))("%s has every worldProductGifts key, non-empty, English-verbatim (UNREVIEWED)", (loc) => {
    const block = catalogs[loc]?.worldProductGifts as Record<string, string> | undefined;
    expect(block, `${loc} missing worldProductGifts`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key], `${loc}:${key}`).toBe(enBlock[key]);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });
});
