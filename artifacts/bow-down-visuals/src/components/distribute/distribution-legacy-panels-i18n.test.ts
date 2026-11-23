/**
 * W8-C14 — DistributionLegacyPanels keyed into
 * distributionLegacyPanels.* (112 keys). All eight legacy panels:
 * landing content, lyrics package, change requests, permanence,
 * split statements chrome, label roster, delivery connection and
 * release delivery. Excluded: platform/API data literals and
 * server-returned text rendered as-is (statement lines, roster
 * statuses, covers/excludes lists, request rows, d.note / d.notice),
 * the timed-lyrics format example (notation), and the money()
 * currency formatter. Election + social labels display-key by stored
 * value. en source; non-en byte-identical English-verbatim
 * UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const NS = "distributionLegacyPanels";
const EXPECTED_KEYS = 112;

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
const SRC = read("./DistributionLegacyPanels.tsx");

describe("W8-C14 distributionLegacyPanels i18n", () => {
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
    const refs = new Set([...SRC.matchAll(/distributionLegacyPanels\.([A-Za-z0-9]+)/g)].map((m) => `${NS}.${m[1]}`));
    expect([...refs].sort()).toEqual(Object.keys(CATS.en!).sort());
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const lit of [
      '"Label roster"', '"Delivery connection"', '"Release delivery"',
      '"Couldn\'t load the roster."', '"Takedown"', '"Apply period"',
    ]) expect(SRC, lit).not.toContain(lit);
  });

  it("excluded classes stay English in source", () => {
    /* Timed-lyrics format example (notation) + server-shaped rows. */
    expect(SRC).toContain('"0|1.5|First line\\n1.5|3|Second line"');
    expect(SRC).toContain("{r.kind}");
    expect(SRC).toContain("setMsg(d.note);");
    expect(SRC).toContain("const money = (v: string) => `$${v}`;");
  });
});
