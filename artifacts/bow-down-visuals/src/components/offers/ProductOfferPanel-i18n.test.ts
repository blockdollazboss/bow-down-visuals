import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./ProductOfferPanel.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["productOfferPanel"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("productOfferPanel i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (23 keys)", () => { expect(nsKeys.length).toBe(23); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("every catalog English-verbatim UNREVIEWED", () => {
    for (const loc of LOCALES) { for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every key referenced in the source", () => {
    const refs = new Set([...SRC.matchAll(/t\(["'](productOfferPanel)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(23);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("list price. If the seller accepts, that's the price you pay at checkout \u2014 the platform fee still comes out of the seller's cut, never on top.")).toBe(false);
    expect(SRC.includes("is your price. Check out before the offer expires and it's yours at that price.")).toBe(false);
    expect(SRC.includes("\u2014 the seller can accept, decline, or counter.")).toBe(false);
    expect(SRC.includes("That didn't go through \u2014 try again.")).toBe(false);
    expect(SRC.includes("Your counter-offer, in dollars")).toBe(false);
    expect(SRC.includes("The seller countered at")).toBe(false);
  });
});
