import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — worldPhotoCanvasDesk ──────────────────────
   The worldPhotoCanvasDesk namespace (Stack 50 Wave 5, item
   B5-04: the Photo Canvas Editor's World bench wrapper) follows
   the locale-wave pattern: every key exists in all 10 catalogs
   with matching interpolation placeholders. The keys land
   English-verbatim in the nine non-en catalogs (the Wave-4
   UNREVIEWED pattern) and are registered in IDENTICAL_ALLOWLIST
   for every non-en locale below; an allowlist entry whose value
   no longer matches en is stale and fails. No key states a
   figure — the wrapper copy names no price (the editor is free).

   Also pins: every key the bench references exists in en, and
   en carries no unreferenced key. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const NON_EN = LOCALES.filter((l) => l !== "en");
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.["worldPhotoCanvasDesk"] as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

/** The B5-04 keys — English-verbatim in every non-en catalog
 *  (UNREVIEWED), registered per the header. */
const WAVE5_VERBATIM_KEYS = ["tabLabel", "title", "subtitle"];

const IDENTICAL_ALLOWLIST: Record<string, string[]> = Object.fromEntries(
  NON_EN.map((loc) => [loc, [...WAVE5_VERBATIM_KEYS]]),
);

const referenced = new Set<string>();
for (const rel of ["../components/world/native/PhotoCanvasBench.tsx", "../components/world/native/PhotoDesk.tsx"]) {
  for (const m of read(rel).matchAll(/worldPhotoCanvasDesk\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — worldPhotoCanvasDesk (wave-5 verbatim, UNREVIEWED)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBe(3);
  });

  it("every key the bench references exists in en — and en carries no unreferenced key", () => {
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the bench`).toContain(key);
    }
  });

  it.each(NON_EN)("%s has every worldPhotoCanvasDesk key, non-empty, placeholders matching", (loc) => {
    const block = catalogs[loc]?.["worldPhotoCanvasDesk"] as Record<string, string> | undefined;
    expect(block, `${loc} missing worldPhotoCanvasDesk`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key]!.trim().length, `${loc}:${key}`).toBeGreaterThan(0);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });

  it.each(NON_EN)("%s values differ from en outside the allowlist", (loc) => {
    const block = catalogs[loc]?.["worldPhotoCanvasDesk"] as Record<string, string>;
    const allowed = new Set(IDENTICAL_ALLOWLIST[loc] ?? []);
    for (const key of enKeys) {
      if (allowed.has(key)) continue;
      expect(block[key], `${loc}:${key} is still the English source — translate it or allowlist it`).not.toBe(enBlock[key]);
    }
  });

  it("the allowlist names only keys still identical to en (no stale entries)", () => {
    for (const [loc, keys] of Object.entries(IDENTICAL_ALLOWLIST)) {
      const block = catalogs[loc]?.["worldPhotoCanvasDesk"] as Record<string, string>;
      for (const key of keys) {
        expect(block[key], `${loc} allowlist entry ${key} no longer matches en — drop it`).toBe(enBlock[key]);
      }
    }
  });
});
