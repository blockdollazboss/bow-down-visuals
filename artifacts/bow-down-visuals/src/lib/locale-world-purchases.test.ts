import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — worldPurchases ────────────────────────────────
   The worldPurchases namespace (Stack 50 wave 3, item B-06: the
   World's Library Purchases desk) follows the Wave 2 pattern:
   every key exists in all 10 catalogs with matching interpolation
   placeholders, and the nine non-en catalogs carry REAL drafted
   translations (agent-drafted, UNREVIEWED — the W2-13 treatment).
   No key in this namespace states a figure, so no key is a money
   key; amounts reach the desk's lines by interpolation from the
   rails, never from copy.

   ALLOWLIST: keys whose drafted translation legitimately comes
   out identical to the English source (loanwords / identically
   spelled words) are registered in IDENTICAL_ALLOWLIST below —
   the registration is the allowlist the wave pattern requires.
   Every other non-en value must differ from en, and an allowlist
   entry whose value no longer matches en is stale and fails.

   Also pins: every key the desk references exists in en, and en
   carries no unreferenced key. (The desk's row copy that reuses
   the 2D panels' library.* keys is pinned by those keys' own
   suites, not here.) */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const NON_EN = LOCALES.filter((l) => l !== "en");
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.["worldPurchases"] as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

/** Registered legit-identical values, per locale — see header. */
const IDENTICAL_ALLOWLIST: Record<string, string[]> = {};

const referenced = new Set<string>();
for (const rel of ["../components/world/native/PurchasesDesk.tsx"]) {
  for (const m of read(rel).matchAll(/worldPurchases\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — worldPurchases (real drafted translations, UNREVIEWED)", () => {
  it("en carries the full namespace", () => {
    expect(enKeys.length).toBe(13);
  });

  it("every key the desk references exists in en — and en carries no unreferenced key", () => {
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the desk`).toContain(key);
    }
  });

  it.each(NON_EN)("%s has every worldPurchases key, non-empty, placeholders matching", (loc) => {
    const block = catalogs[loc]?.["worldPurchases"] as Record<string, string> | undefined;
    expect(block, `${loc} missing worldPurchases`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key]!.trim().length, `${loc}:${key}`).toBeGreaterThan(0);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });

  it.each(NON_EN)("%s values are real translations — differing from en outside the allowlist", (loc) => {
    const block = catalogs[loc]?.["worldPurchases"] as Record<string, string>;
    const allowed = new Set(IDENTICAL_ALLOWLIST[loc] ?? []);
    for (const key of enKeys) {
      if (allowed.has(key)) continue;
      expect(block[key], `${loc}:${key} is still the English source — translate it or allowlist it`).not.toBe(enBlock[key]);
    }
  });

  it("the allowlist names only keys still identical to en (no stale entries)", () => {
    for (const [loc, keys] of Object.entries(IDENTICAL_ALLOWLIST)) {
      const block = catalogs[loc]?.["worldPurchases"] as Record<string, string>;
      for (const key of keys) {
        expect(block[key], `${loc} allowlist entry ${key} no longer matches en — drop it`).toBe(enBlock[key]);
      }
    }
  });
});
