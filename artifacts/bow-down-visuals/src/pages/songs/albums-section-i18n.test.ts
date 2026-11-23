/**
 * W8-C14 — albums-section keyed into albumsSection.* (66 keys).
 * Album CRUD, cover-art flow, publish states, tracklist editor and
 * handoff chain. Money lines (publishBtn / publishForTitle /
 * aiCoverNote, registry-priced via PUBLISH_COST) stay en-verbatim in
 * ALL catalogs. Excluded: the cover-art API payload values
 * ("Untitled Album" fallback, style/tier literals). Cancel reuses
 * common.cancel. en source; non-en byte-identical English-verbatim
 * UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "albumsSection";
const EXPECTED_KEYS = 66;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat[NS] ?? {}, NS);
}
const SRC = read("./albums-section.tsx");

describe("W8-C14 albumsSection i18n", () => {
  it("namespace has exactly the expected key count in en", () => {
    expect(Object.keys(CATS.en!).length).toBe(EXPECTED_KEYS);
  });

  it("all 10 catalogs carry the namespace with exact key parity", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
  });

  it("non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
    for (const loc of LOCALES.slice(1))
      for (const k of Object.keys(CATS.en!)) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
  });

  it("literal key references in the component equal the catalog key set", () => {
    const refs = new Set([...SRC.matchAll(/albumsSection\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("money lines stay verbatim in every catalog, priced from the registry const", () => {
    for (const loc of LOCALES) {
      expect(CATS[loc]!["albumsSection.publishBtn"], loc).toBe("Publish · {{cost}} VB");
      expect(CATS[loc]!["albumsSection.publishForTitle"], loc).toBe("Publish for {{cost}} Visual Bucs");
      expect(CATS[loc]!["albumsSection.aiCoverNote"], loc).toBe("or generate with AI (200 Visual Bucs)");
    }
    expect(SRC).toContain('t("albumsSection.publishBtn", { cost: PUBLISH_COST })');
  });

  it("track-count line selects the full key literally (no plural families)", () => {
    expect(SRC).toContain('album.track_count === 1 ? "albumsSection.metaLineOne" : "albumsSection.metaLineOther"');
    expect(Object.keys(CATS.en!).some((k) => k.endsWith("_one") || k.endsWith("_other"))).toBe(false);
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const lit of [
      '"Back to albums"', '"New album / EP"', '"No albums yet"',
      '"Could not load albums."', '"Save draft (free)"', '"Pitch to playlist"',
    ]) expect(SRC, lit).not.toContain(lit);
  });

  it("excluded payload values stay English in source", () => {
    expect(SRC).toContain('songTitle: title.trim() || "Untitled Album"');
    expect(SRC).toContain('style: "luxury-gold"');
  });
});
