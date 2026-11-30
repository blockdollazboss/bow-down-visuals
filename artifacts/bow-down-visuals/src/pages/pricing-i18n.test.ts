import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./pricing.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["pricing"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("pricing i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (66 keys)", () => { expect(nsKeys.length).toBe(66); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["arePaymentsLiveYet", "bowDownVisuals", "canIReallyEarnOn", "checkoutIsOpenInTest", "dismiss", "doPaidTiersLowerMy", "go", "isThisVisualBucs", "luxCardFlexFlexCol", "mo", "mostCreatorsPickThis", "noPlatformFeeIsFlat", "or", "pickYourPlan", "plansAreRealUSDSubscriptions", "plansAreRealUSDSubscriptions2", "platformFeeOnEverySale", "pricesApproved20261007", "seeCreatorPlans", "seeCreatorPlans2", "startFree", "startFreeGoProOr", "startFreeGoProOr2", "testMode", "tolocalestringVisualBucsAdded", "tolocalestringVisualBucsAdded2", "visualBucsAreUsedEach", "whatAreVisualBucs", "whatIfICancel", "yesCheckoutIsOpenYou", "yesFreeSellsWithSame", "youKeepYourTierUntil", "yourCurrentPlan", "yourPaymentWentThroughWe"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["arePaymentsLiveYet", "bowDownVisuals", "canIReallyEarnOn", "checkoutIsOpenInTest", "dismiss", "doPaidTiersLowerMy", "go", "isThisVisualBucs", "luxCardFlexFlexCol", "mo", "mostCreatorsPickThis", "noPlatformFeeIsFlat", "or", "pickYourPlan", "plansAreRealUSDSubscriptions", "plansAreRealUSDSubscriptions2", "platformFeeOnEverySale", "pricesApproved20261007", "seeCreatorPlans", "seeCreatorPlans2", "startFree", "startFreeGoProOr", "startFreeGoProOr2", "testMode", "tolocalestringVisualBucsAdded", "tolocalestringVisualBucsAdded2", "visualBucsAreUsedEach", "whatAreVisualBucs", "whatIfICancel", "yesCheckoutIsOpenYou", "yesFreeSellsWithSame", "youKeepYourTierUntil", "yourCurrentPlan", "yourPaymentWentThroughWe"]) expect(SRC.includes(`pricing.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Visual Bucs are used each time you run an AI generation \u2014 making a song, generating a video plan, creating promo clips, or producing music video clips. Each action draws from your Visual Bucs balance, and you see the cost before you create.")).toBe(false);
    expect(SRC.includes("Yes. Free sells with the same flat 5% platform fee as every tier and your full earnings dashboard is always visible. Paid tiers add features \u2014 pro analytics and more AI promotion boosts.")).toBe(false);
    expect(SRC.includes("Plans are real USD subscriptions (test mode \u2014 no real money is charged until launch). Visual Bucs are the separate AI-credit system \u2014 the packs below top them up, and the two never mix.")).toBe(false);
    expect(SRC.includes("Checkout is open in test mode: you can subscribe to Pro or Elite and buy Visual Buc packs today, and no real money is charged. Real payments turn on at launch.")).toBe(false);
    expect(SRC.includes("You keep your tier until the end of the billing period, then glide back to Free. No lock-in, no penalty, manage it yourself from the billing portal.")).toBe(false);
    expect(SRC.includes("Plans are real USD subscriptions. Visual Bucs are the separate AI-credit system \u2014 the packs below top them up, and the two never mix.")).toBe(false);
  });
});
