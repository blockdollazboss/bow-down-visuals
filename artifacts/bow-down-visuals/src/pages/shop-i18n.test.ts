import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./shop.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["shop"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("shop i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (79 keys)", () => { expect(nsKeys.length).toBe(79); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["addOn", "addOns", "addTitleToThisOrder", "addedToThisSameCheckout", "apply", "bowDownVisuals", "bowDownVisualsShop", "codePercentOffOffApplied", "couldnTCheckThatCode", "creatorStorefrontOnBowDown", "digitalProduct", "discountCode", "discountCodeOptional", "giftCardCode", "giftCardCodeOptionalBDV", "noShopInPayload", "payingWithGiftCardFrom", "percentoffOffAsAddOn", "shop", "thatCodeDoesnTWork", "thatPaymentHasnTConfirmed", "yourCodeAppliesToItems", "yourPaymentCouldnTBe"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["addOn", "addOns", "addTitleToThisOrder", "addedToThisSameCheckout", "apply", "bowDownVisuals", "bowDownVisualsShop", "codePercentOffOffApplied", "couldnTCheckThatCode", "creatorStorefrontOnBowDown", "digitalProduct", "discountCode", "discountCodeOptional", "giftCardCode", "giftCardCodeOptionalBDV", "noShopInPayload", "payingWithGiftCardFrom", "percentoffOffAsAddOn", "shop", "thatCodeDoesnTWork", "thatPaymentHasnTConfirmed", "yourCodeAppliesToItems", "yourPaymentCouldnTBe"]) expect(SRC.includes(`shop.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Paying with a gift card from this creator? It covers what it can, the rest goes on your card, and what's left stays on the gift card.")).toBe(false);
    expect(SRC.includes("Couldn't check that code just now \u2014 you can still check out and the code is verified again there.")).toBe(false);
    expect(SRC.includes("That payment hasn't confirmed yet \u2014 if you completed it, give it a moment and reopen your cart.")).toBe(false);
    expect(SRC.includes("Your payment couldn't be confirmed just now \u2014 the order stays pending until it does.")).toBe(false);
    expect(SRC.includes("Your code applies to the items \u2014 add-ons carry their own seller-set price.")).toBe(false);
    expect(SRC.includes("Gift card code (optional) \u2014 BDV-XXXX-XXXX-XXXX-XXXX")).toBe(false);
  });
});
