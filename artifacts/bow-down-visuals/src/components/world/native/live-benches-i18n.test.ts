/**
 * W9-C01 liveBenches i18n — Wave 9 C-World keying.
 * en source; non-en byte-identical English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "wave9.liveBenches";
const EXPECTED_KEYS = 24;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = flat(cat["wave9"]?.["liveBenches"] ?? {}, NS);
}
const SRC = read("./LiveBenches.tsx");

describe("W9-C01 liveBenches i18n", () => {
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

  it("every key is referenced from the component source", () => {
    const refs = new Set([...SRC.matchAll(/wave9\.liveBenches\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("renders keyed copy: TYPE_LABEL_KEYS[opp.type] ? t(TYPE_LABEL", () => {
    expect(SRC).toContain("TYPE_LABEL_KEYS[opp.type] ? t(TYPE_LABEL_KEYS[opp.type]) : opp.type");
  });

  it("renders keyed copy: GENRE_LABEL_KEYS[g] ? t(GENRE_LABEL_KEYS", () => {
    expect(SRC).toContain("GENRE_LABEL_KEYS[g] ? t(GENRE_LABEL_KEYS[g]) : g");
  });

  it("renders keyed copy: overrideFeature: t(\"wave9.liveBenches.sh", () => {
    expect(SRC).toContain("overrideFeature: t(\"wave9.liveBenches.showFinderFeature\")");
  });

});
