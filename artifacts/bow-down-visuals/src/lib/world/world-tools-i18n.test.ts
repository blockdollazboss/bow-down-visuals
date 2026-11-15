/**
 * world-tools-i18n — Stack-50 world-tools (census items
 * 3–6) locale contract. The four benches reuse their 2D
 * twins' catalog namespaces for shared copy; the desk-only
 * lines live in four new namespaces (worldTranslatorBench,
 * worldLyricVideoBench, worldPromoClipBench,
 * worldMediaImportBench). This test pins the house wave
 * convention for them, the same pins the auto-clipper desk
 * carries:
 *   - every new-namespace key the benches reference exists
 *     in en.json (and no unreferenced keys rot);
 *   - all 10 catalogs carry every key, non-empty;
 *   - the nine non-en catalogs hold the English verbatim
 *     (UNREVIEWED — money-bearing strings are never
 *     agent-translated; a later reviewed wave replaces
 *     them), so every locale shows the exact same figure;
 *   - interpolation placeholders match en per key.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"] as const;

function load(locale: string): Record<string, unknown> {
  const url = new URL(`../../locales/${locale}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Record<string, unknown>;
}

function readSource(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

const NAMESPACES = [
  "worldTranslatorBench",
  "worldLyricVideoBench",
  "worldPromoClipBench",
  "worldMediaImportBench",
] as const;

const BENCH_SOURCES = [
  "../../components/world/native/TranslatorBench.tsx",
  "../../components/world/native/LyricVideoBench.tsx",
  "../../components/world/native/PromoClipBench.tsx",
  "../../components/world/native/MediaImportBench.tsx",
];

function referencedKeys(): Record<string, Set<string>> {
  const out: Record<string, Set<string>> = {};
  for (const ns of NAMESPACES) out[ns] = new Set();
  const source = BENCH_SOURCES.map(readSource).join("\n");
  for (const ns of NAMESPACES) {
    const pattern = new RegExp(`"${ns}\\.([A-Za-z0-9_]+)"`, "g");
    for (const m of source.matchAll(pattern)) out[ns].add(m[1]);
  }
  return out;
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
}

describe("world-tools bench namespaces — every referenced key exists, none rots", () => {
  const en = load("en");
  const refs = referencedKeys();

  it("each bench references at least one key in its namespace", () => {
    for (const ns of NAMESPACES) {
      expect(refs[ns].size, `${ns} referenced keys`).toBeGreaterThan(0);
    }
  });

  it("en carries exactly the referenced keys per namespace (no missing, no dead)", () => {
    for (const ns of NAMESPACES) {
      const catalog = (en[ns] ?? {}) as Record<string, string>;
      expect(Object.keys(catalog).sort(), ns).toEqual([...refs[ns]].sort());
    }
  });
});

describe("world-tools bench namespaces — 10-catalog parity, English-verbatim (UNREVIEWED)", () => {
  const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
  const en = catalogs.en;

  it("every catalog carries every key, non-empty", () => {
    for (const ns of NAMESPACES) {
      const enKeys = Object.keys((en[ns] ?? {}) as Record<string, string>);
      for (const locale of LOCALES) {
        const cat = (catalogs[locale][ns] ?? {}) as Record<string, string>;
        expect(Object.keys(cat).sort(), `${locale}.${ns}`).toEqual([...enKeys].sort());
        for (const key of enKeys) {
          expect(typeof cat[key], `${locale}.${ns}.${key}`).toBe("string");
          expect(cat[key].length, `${locale}.${ns}.${key}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("the nine non-en catalogs hold the English verbatim — money copy never agent-translated", () => {
    for (const ns of NAMESPACES) {
      const enCat = (en[ns] ?? {}) as Record<string, string>;
      for (const locale of LOCALES.slice(1)) {
        const cat = (catalogs[locale][ns] ?? {}) as Record<string, string>;
        for (const [key, value] of Object.entries(enCat)) {
          expect(cat[key], `${locale}.${ns}.${key}`).toBe(value);
        }
      }
    }
  });

  it("interpolation placeholders match en per key in every catalog", () => {
    for (const ns of NAMESPACES) {
      const enCat = (en[ns] ?? {}) as Record<string, string>;
      for (const [key, value] of Object.entries(enCat)) {
        for (const locale of LOCALES) {
          const cat = (catalogs[locale][ns] ?? {}) as Record<string, string>;
          expect(placeholders(cat[key] ?? ""), `${locale}.${ns}.${key}`).toEqual(placeholders(value));
        }
      }
    }
  });
});
