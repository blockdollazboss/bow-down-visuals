/**
 * W8-C14 — artist-public keyed into artistPublic.* (27 keys).
 * Public profile chrome only: identity badges (recruiter, crowns,
 * official, feature verse, producer tag, live now), page-title
 * fallbacks, load-error and not-found states. Excluded: member
 * content (names, bios, section titles), the JsonLd SEO payload,
 * and the social platform keys. Money-bearing badge lines
 * (bookFeatureVerse / liveTicketSuffix / recruiterTitle) stay
 * en-verbatim in ALL catalogs. en source; non-en byte-identical
 * English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "artistPublic";
const EXPECTED_KEYS = 27;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat[NS] ?? {}, NS);
}
const SRC = read("./artist-public.tsx");

describe("W8-C14 artistPublic i18n", () => {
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

  it("literal key references in the page equal the catalog key set", () => {
    const refs = new Set([...SRC.matchAll(/artistPublic\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("money-bearing badge lines stay verbatim in every catalog", () => {
    for (const loc of LOCALES) {
      expect(CATS[loc]!["artistPublic.bookFeatureVerse"], loc).toBe("Book a feature verse · {{price}} VB");
      expect(CATS[loc]!["artistPublic.liveTicketSuffix"], loc).toBe(" · {{price}} VB ticket");
      expect(CATS[loc]!["artistPublic.recruiterTitle"], loc).toBe("{{signups}} creators recruited · {{ratePct}}% referral cut");
    }
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const lit of [
      '"Couldn\'t load this profile."', '"This page doesn\'t exist — yet."',
      '"Build my page"', '"Hear my tag"', '"Creator Profile"',
    ]) expect(SRC, lit).not.toContain(lit);
  });
});
