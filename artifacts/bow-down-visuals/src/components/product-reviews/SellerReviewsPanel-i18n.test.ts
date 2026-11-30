import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./SellerReviewsPanel.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["sellerReviewsPanel"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("sellerReviewsPanel i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (31 keys)", () => { expect(nsKeys.length).toBe(31); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](sellerReviewsPanel)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(31);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Every review here is from a verified buyer. You can respond to any review, and flag abusive ones for platform moderation \u2014 flagging records your reason, and hiding a review while it is reviewed is disclosed on the product page. Reviews can't be deleted, by anyone, from here.")).toBe(false);
    expect(SRC.includes("A low rating is never a flag reason \u2014 honest negative reviews stay up. Flagging is for abusive content only, and the reason stays on record.")).toBe(false);
    expect(SRC.includes(". This review is not deleted: its author can still see it, and the product page counts it as hidden pending review.")).toBe(false);
    expect(SRC.includes("No reviews yet. When a verified buyer reviews one of your products, it lands here \u2014 ready for your response.")).toBe(false);
    expect(SRC.includes("Your reviews couldn't load just now \u2014 they're safe, this panel just hiccuped.")).toBe(false);
    expect(SRC.includes("Thank the buyer, answer the point, say what's changing\u2026")).toBe(false);
  });
});
