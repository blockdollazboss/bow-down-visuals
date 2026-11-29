import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./StudioGearShop.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["studioGearShop"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("studioGearShop i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (85 keys)", () => { expect(nsKeys.length).toBe(85); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](studioGearShop)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(85);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Delivered \u2014 enjoy your gear. Defect or misprint? The partner replaces it; lights carry a 12-month electronics warranty, partner-backed.")).toBe(false);
    expect(SRC.includes("This order was canceled \u2014 it will not go to production. Questions? Reach out to support and reference the order number above.")).toBe(false);
    expect(SRC.includes("Secure payment isn't available in this browser right now \u2014 your order is saved below and you can pay from My gear orders.")).toBe(false);
    expect(SRC.includes("Order placed \u2014 your design proof comes first. Once you approve it, checkout opens on the order below.")).toBe(false);
    expect(SRC.includes("For your custom design, add your text, notes, or artwork first \u2014 your design proof is built from it.")).toBe(false);
    expect(SRC.includes("Your proof is being prepared from your artwork and notes \u2014 production has not started.")).toBe(false);
  });
});
