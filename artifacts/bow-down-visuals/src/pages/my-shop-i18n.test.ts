import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./my-shop.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["myShop"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("myShop i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (186 keys)", () => { expect(nsKeys.length).toBe(186); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["activeshopnameShop", "addOnIsLiveBuyers", "addOnOfferOneMore", "addOnOfferRemoved", "addOnProduct", "addOnSellsAtIts", "applied", "apply", "applyLookNameLookStarter", "applyStarterNameDesignStarter", "applying", "attachedFileNameBuyersReceiveIt", "bowDownVisualsShop", "checkOutMyShopActiveShopName", "close", "cnameBowdownvisualsCom", "commissionYouPay", "couldNotSaveAddOn", "couldnTLoadYourProducts", "cutNeverAddedToBuyer", "deleteShop", "deliverableFileWhatBuyerReceives", "describeProductPhotoForScreen", "designStarters", "digitalBuyerDownloadsAfterPaying", "discountCodeNeverDiscountsAdd", "fansGetShareLinkFrom", "fileUploadFailedNothingWas", "fileUploadFailedNothingWas2", "freeAppliesInstantly", "letFansResellThisProduct", "lookSetsYourStorefrontS", "lookStarters", "n330CharactersLowercaseLetters", "noAddOn", "ofYourCut", "off", "orPasteHostedFileURL", "paused", "percentOffAddOn", "percentOffMustBeWhole", "physicalShippedInPerson", "platformFeeDoesnTChange", "productType", "productsLoadFailed", "replaceFile", "requiredForDigitalProductsFile", "saveAddOn", "savedAddOnIsnT", "setCommissionYouLlPay", "shopReviews", "somethingWentWrongOnOur", "somethingWentWrongOnOur2", "starterSetsYourBannerAnd", "storefrontLayout", "storefrontType", "tryAgain", "uploadDeliverableFile", "uploadFile", "your", "yourOwnStorefrontOnBow"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["activeshopnameShop", "addOnIsLiveBuyers", "addOnOfferOneMore", "addOnOfferRemoved", "addOnProduct", "addOnSellsAtIts", "applied", "apply", "applyLookNameLookStarter", "applyStarterNameDesignStarter", "applying", "attachedFileNameBuyersReceiveIt", "bowDownVisualsShop", "checkOutMyShopActiveShopName", "close", "cnameBowdownvisualsCom", "commissionYouPay", "couldNotSaveAddOn", "couldnTLoadYourProducts", "cutNeverAddedToBuyer", "deleteShop", "deliverableFileWhatBuyerReceives", "describeProductPhotoForScreen", "designStarters", "digitalBuyerDownloadsAfterPaying", "discountCodeNeverDiscountsAdd", "fansGetShareLinkFrom", "fileUploadFailedNothingWas", "fileUploadFailedNothingWas2", "freeAppliesInstantly", "letFansResellThisProduct", "lookSetsYourStorefrontS", "lookStarters", "n330CharactersLowercaseLetters", "noAddOn", "ofYourCut", "off", "orPasteHostedFileURL", "paused", "percentOffAddOn", "percentOffMustBeWhole", "physicalShippedInPerson", "platformFeeDoesnTChange", "productType", "productsLoadFailed", "replaceFile", "requiredForDigitalProductsFile", "saveAddOn", "savedAddOnIsnT", "setCommissionYouLlPay", "shopReviews", "somethingWentWrongOnOur", "somethingWentWrongOnOur2", "starterSetsYourBannerAnd", "storefrontLayout", "storefrontType", "tryAgain", "uploadDeliverableFile", "uploadFile", "your", "yourOwnStorefrontOnBow"]) expect(SRC.includes(`myShop.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("A look sets your storefront's layout and type \u2014 how products line up and the voice they're set in. Your colors, name, tagline, and about blurb stay exactly as they are.")).toBe(false);
    expect(SRC.includes("A starter sets your banner and accent colors \u2014 the two design settings your storefront renders. Your name, tagline, and about blurb stay exactly as they are.")).toBe(false);
    expect(SRC.includes("Required for digital products. The file stays hidden \u2014 a buyer sees it only in their own library after their payment goes through.")).toBe(false);
    expect(SRC.includes("Fans get a share link from the Earnings page. When someone buys through it, they earn the commission you set \u2014 paid out of")).toBe(false);
    expect(SRC.includes("The add-on sells at its own price (or your % off it) in the same checkout \u2014 one charge. The platform fee stays the flat")).toBe(false);
    expect(SRC.includes("Your own storefront on Bow Down Visuals \u2014 sell products with AI-written descriptions, images, and your own domain.")).toBe(false);
  });
});
