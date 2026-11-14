import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — autoClipper ─────────────────────────────────────
   The Auto-Clipper namespace (step 4) follows the locale-wave
   pattern: every key exists in all 10 catalogs with matching
   interpolation placeholders. The nine non-en catalogs carry the
   English source VERBATIM, flagged UNREVIEWED here — the house
   treatment for new namespaces (money-adjacent copy is never
   agent-translated; prices interpolate from the registry / the
   lib's price helper, never from translated copy). When a reviewed
   translation lands for a locale, that locale's verbatim pin below
   is the thing to relax, key by key.

   Also pins: every key the flow/page/desk actually references
   exists in en (a renamed key fails here, not as a raw key on the
   page), and nav.autoClipper exists in every catalog (the sidebar
   door's label). */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.autoClipper as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const referenced = new Set<string>();
for (const rel of [
  "../components/auto-clipper/AutoClipperFlow.tsx",
  "../components/world/native/AutoClipperDesk.tsx",
  "../pages/auto-clipper.tsx",
]) {
  for (const m of read(rel).matchAll(/autoClipper\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — autoClipper (UNREVIEWED English-verbatim in the other nine)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(100);
  });

  it("every key the surface references exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThan(100);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the surface`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))("%s has every autoClipper key, non-empty, English-verbatim (UNREVIEWED)", (loc) => {
    const block = catalogs[loc]?.autoClipper as Record<string, string> | undefined;
    expect(block, `${loc} missing autoClipper`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key], `${loc}:${key}`).toBe(enBlock[key]);
    }
  });

  it.each(LOCALES)("%s placeholders match en exactly per key, and nav.autoClipper exists", (loc) => {
    const block = catalogs[loc].autoClipper as Record<string, string>;
    for (const key of enKeys) {
      expect(placeholders(block[key]), `${loc}:${key}`).toEqual(placeholders(enBlock[key]));
    }
    expect(catalogs[loc].nav?.autoClipper).toBe("Auto-Clipper");
  });
});
