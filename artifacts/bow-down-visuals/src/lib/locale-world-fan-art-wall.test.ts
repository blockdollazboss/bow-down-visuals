import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — worldFanArtWall ───────────────────────────────
   The in-World Fan Art Wall namespace (Stack 50 wave 6,
   B6-03) follows the locale-wave pattern: every key exists in
   all 10 catalogs with matching interpolation placeholders.
   The nine non-en catalogs carry the English source VERBATIM,
   flagged UNREVIEWED here — the house treatment for new
   namespaces. When a reviewed translation lands for a locale,
   that locale's verbatim pin below is the thing to relax, key
   by key.

   Also pins: every key the block (and its seam's status-key
   table) actually references exists in en, and en carries no
   unreferenced key. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.worldFanArtWall as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

const referenced = new Set<string>();
for (const rel of ["../components/world/native/FanArtWallBlock.tsx", "./world/fan-art-wall.ts"]) {
  for (const m of read(rel).matchAll(/worldFanArtWall\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — worldFanArtWall (UNREVIEWED English-verbatim in the other nine)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBeGreaterThanOrEqual(29);
  });

  it("every key the block references exists in en — and en carries no unreferenced key", () => {
    expect(referenced.size).toBeGreaterThanOrEqual(29);
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the block/seam`).toContain(key);
    }
  });

  it.each(LOCALES.filter((l) => l !== "en"))("%s has every worldFanArtWall key, non-empty, English-verbatim (UNREVIEWED)", (loc) => {
    const block = catalogs[loc]?.worldFanArtWall as Record<string, string> | undefined;
    expect(block, `${loc} missing worldFanArtWall`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key], `${loc}:${key}`).toBe(enBlock[key]);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });
});
