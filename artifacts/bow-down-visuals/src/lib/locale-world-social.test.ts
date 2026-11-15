import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — stack-50 world-social ───────────────────────────
   The three new World desk namespaces (worldStories,
   worldCollection, worldTrendingTopics) follow the locale-wave
   pattern: every key exists in all 10 catalogs with matching
   interpolation placeholders. The nine non-en catalogs carry the
   English source VERBATIM, flagged UNREVIEWED here — the house
   treatment for new namespaces (no money copy lives in these
   namespaces; the collection's prices interpolate through the
   page's own collectionMoney, never from catalog copy). When a
   reviewed translation lands for a locale, that locale's verbatim
   pin below is the thing to relax, key by key.

   Also pins: every key the desks actually reference exists in
   en, and en carries no unreferenced key in these namespaces
   (a renamed key fails here, not as a raw key in the palace). */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const SURFACES: Record<string, { files: string[]; minKeys: number }> = {
  worldStories: { files: ["../components/world/native/StoriesDesk.tsx"], minKeys: 29 },
  worldCollection: { files: ["../components/world/native/CollectionDesk.tsx"], minKeys: 14 },
  worldTrendingTopics: {
    files: ["../components/world/native/TrendingTopicsDesk.tsx"],
    minKeys: 9,
  },
};

for (const [ns, { files, minKeys }] of Object.entries(SURFACES)) {
  const enBlock = catalogs.en?.[ns] as Record<string, string>;
  const enKeys = Object.keys(enBlock ?? {});
  const referenced = new Set<string>();
  for (const rel of files) {
    for (const m of read(rel).matchAll(new RegExp(`${ns}\\.([A-Za-z]+)`, "g"))) {
      referenced.add(m[1]!);
    }
  }

  describe(`locale parity — ${ns} (UNREVIEWED English-verbatim in the other nine)`, () => {
    it("en carries the full namespace", () => {
      expect(enKeys.length).toBeGreaterThanOrEqual(minKeys);
    });

    it("every key the desk references exists in en — and en carries no unreferenced key", () => {
      expect(referenced.size).toBeGreaterThanOrEqual(minKeys);
      for (const key of referenced) {
        expect(enBlock, `en missing referenced key ${ns}.${key}`).toHaveProperty(key);
      }
      for (const key of enKeys) {
        expect(referenced, `en key ${ns}.${key} is not referenced by the desk`).toContain(key);
      }
    });

    it.each(LOCALES.filter((l) => l !== "en"))(
      "%s has every key, non-empty, English-verbatim (UNREVIEWED)",
      (loc) => {
        const block = catalogs[loc]?.[ns] as Record<string, string> | undefined;
        expect(block, `${loc} missing ${ns}`).toBeDefined();
        expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
        for (const key of enKeys) {
          expect(block![key], `${loc}:${ns}.${key}`).toBe(enBlock[key]);
        }
      },
    );

    it.each(LOCALES)("%s placeholders match en exactly per key", (loc) => {
      const block = catalogs[loc][ns] as Record<string, string>;
      for (const key of enKeys) {
        expect(placeholders(block[key]), `${loc}:${ns}.${key}`).toEqual(placeholders(enBlock[key]));
      }
    });
  });
}
