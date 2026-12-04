import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./store-dashboard.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["storeDashboard"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("storeDashboard i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (436 keys)", () => { expect(nsKeys.length).toBe(436); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](storeDashboard)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(436);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("At checkout, buyers see this one extra product with a tick box \u2014 same single charge, delivered together. If they skip it, they're offered it once more right after paying, in one click on the card they just used. The flat 5% platform fee applies to the add-on too. Free lead magnets can't ride as add-ons.")).toBe(false);
    expect(SRC.includes("Bring a Shopify catalog in, or take yours out \u2014 plain CSV files, no lock-in either way. Every variant becomes its own listing (store listings carry one price each), prices land exactly as the file states them, and re-importing the same file updates listings instead of duplicating them.")).toBe(false);
    expect(SRC.includes("You've submitted everything \u2014 it's being verified now. This page updates itself the moment you're flipped to verified; if anything else is needed, the exact reason shows here. Still mid-form? Finish your setup instead.")).toBe(false);
    expect(SRC.includes("The key is the buyer's proof of ownership \u2014 it lands in their receipt and library. Downloads count against the key itself, so minting a fresh link never resets them. Changing the limit only affects new purchases.")).toBe(false);
    expect(SRC.includes("Package 2 or more of your products at one price. Fans get everything in one tap; you keep 95% of the bundle total. Price it under the bought-separately total and the saving sells itself.")).toBe(false);
    expect(SRC.includes("Stored value for your whole store. Fans buy a card for someone else; it lands in the recipient's email and spends like money at your checkout \u2014 a little at a time or all at once.")).toBe(false);
  });
});
