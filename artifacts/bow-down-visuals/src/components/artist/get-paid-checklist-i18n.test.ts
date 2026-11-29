import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./get-paid-checklist.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["getPaidChecklist"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("getPaidChecklist i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (25 keys)", () => { expect(nsKeys.length).toBe(25); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](getPaidChecklist)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(25);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Nothing earns on an empty page. Feature the thing people will pay for \u2014 here's how it earns: plays \u2192 fans \u2192 tips, merch, collabs.")).toBe(false);
    expect(SRC.includes("Nobody can pay you if nobody sees you. Shares carry your ?ref= code \u2014 new fans earn you referral credit.")).toBe(false);
    expect(SRC.includes("Your shelf is a store. Put a price on it \u2014 every profile visitor is a customer who hasn't bought yet.")).toBe(false);
    expect(SRC.includes("Brands pay creators with media kits. Add your stats and rates once \u2014 the collab CTA does the rest.")).toBe(false);
    expect(SRC.includes("Beautiful page? Done. Now make it pay. Five moves \u2014 this is the guide to the money.")).toBe(false);
    expect(SRC.includes("Fans tip creators they love. It takes one tap and it never closes.")).toBe(false);
  });
});
