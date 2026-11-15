import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — worldShorts ───────────────────────────────────
   The in-World Shorts desk namespace (stack50 world parity,
   census item 1) follows the locale-wave pattern: every key
   exists in all 10 catalogs with matching interpolation
   placeholders. The nine non-en catalogs carry the English source
   VERBATIM, flagged UNREVIEWED here — the house treatment for new
   namespaces (agent-drafted translations are never shipped as
   reviewed copy; prices interpolate from the server's own
   formatted strings, never from translated copy). When a reviewed
   translation lands for a locale, that locale's verbatim pin
   below is the thing to relax, key by key.

   Also pins: every key the desk actually references exists in
   en, and en carries no key the desk doesn't reference (a renamed
   key fails here, not as a raw key on the desk). */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.worldShorts as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const referenced = new Set<string>();
for (const rel of [
  "../components/world/native/ShortsDesk.tsx",
  "../components/world/native/ShortsBuy.tsx",
]) {
  for (const m of read(rel).matchAll(/worldShorts\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — worldShorts (UNREVIEWED English-verbatim in the other nine)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(80);
  });

  it("every key the surface references exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThanOrEqual(80);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the surface`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))("%s has every worldShorts key, non-empty, English-verbatim (UNREVIEWED)", (loc) => {
    const block = catalogs[loc]?.worldShorts as Record<string, string> | undefined;
    expect(block, `${loc} missing worldShorts`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key], `${loc}:${key}`).toBe(enBlock[key]);
    }
  });

  it.each(LOCALES)("%s placeholders match en exactly per key", (loc) => {
    const block = catalogs[loc].worldShorts as Record<string, string>;
    for (const key of enKeys) {
      expect(placeholders(block[key]), `${loc}:${key}`).toEqual(placeholders(enBlock[key]));
    }
  });
});
