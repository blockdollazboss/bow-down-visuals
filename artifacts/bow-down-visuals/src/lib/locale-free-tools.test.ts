import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — freeTools ─────────────────────────────────────
   The freeTools namespace (Final Stack item 12: the public
   /free-tools lead-magnet page) follows the locale-wave pattern:
   every key exists in all 10 catalogs with matching interpolation
   placeholders. The nine non-en catalogs carry the English source
   VERBATIM, flagged UNREVIEWED here — the house treatment for new
   namespaces (the gameLink precedent). When a reviewed translation
   lands for a locale, that locale's verbatim pin below is the
   thing to relax, key by key.

   Also pins: every key the page actually references exists in en,
   and en carries no unreferenced key (a renamed key fails here,
   not as a raw key on the page). The page references keys through
   its tt("…") helper, which resolves freeTools.<key> with the
   English fallback inline. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.freeTools as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const pageSrc = read("../pages/free-tools.tsx");
const referenced = new Set<string>();
for (const m of pageSrc.matchAll(/tt\("([A-Za-z_]+)"/g)) referenced.add(m[1]!);
/* Stack-50 Wave 9: four keys are referenced outside the tt() helper —
   TITLE / DESCRIPTION resolve through t(TITLE) / t(DESCRIPTION) for the
   SEO title + meta + JSON-LD, and the SeoCtaBanner heading/blurb call
   t("freeTools.<key>") directly. Collect those forms too, or the
   no-orphan pin goes blind to live references. */
for (const m of pageSrc.matchAll(/freeTools\.([A-Za-z_]+)/g)) referenced.add(m[1]!);

describe("locale parity — freeTools (UNREVIEWED English-verbatim in the other nine)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(30);
  });

  it("every key the page references exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThanOrEqual(30);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the page`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))("%s has every freeTools key, non-empty, English-verbatim (UNREVIEWED)", (loc) => {
    const block = catalogs[loc]?.freeTools as Record<string, string> | undefined;
    expect(block, `${loc} missing freeTools`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key], `${loc}:${key}`).toBe(enBlock[key]);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });
});
