import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./beats.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["beats"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("beats i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (140 keys)", () => { expect(nsKeys.length).toBe(140); });
  it("every catalog same key set, non-empty (except the pre-existing plural family)", () => {
    // beats.beatCount is a REVIEWED plural family (i18n-plural-categories.test.ts):
    // en/de/hi/ja/ko carry one+other, ar adds few/many/two/zero, es/fr/it/pt add many.
    // Parity is asserted over every other key; the family's per-locale forms are pinned below.
    const noPlural = (ks: string[]) => ks.filter((k) => !k.startsWith("beatCount_")).sort();
    for (const loc of LOCALES) {
      expect(noPlural(Object.keys(CATS[loc]!)), loc).toEqual(noPlural(nsKeys));
      for (const k of noPlural(nsKeys)) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("plural family beatCount carries the reviewed per-locale forms", () => {
    const forms: Record<string, string[]> = {
      en: ["beatCount_one", "beatCount_other"],
      ar: ["beatCount_few", "beatCount_many", "beatCount_one", "beatCount_other", "beatCount_two", "beatCount_zero"],
      de: ["beatCount_one", "beatCount_other"],
      es: ["beatCount_many", "beatCount_one", "beatCount_other"],
      fr: ["beatCount_many", "beatCount_one", "beatCount_other"],
      hi: ["beatCount_one", "beatCount_other"],
      it: ["beatCount_many", "beatCount_one", "beatCount_other"],
      ja: ["beatCount_one", "beatCount_other"],
      ko: ["beatCount_one", "beatCount_other"],
      pt: ["beatCount_many", "beatCount_one", "beatCount_other"],
    };
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).filter((k) => k.startsWith("beatCount_")).sort(), loc).toEqual(forms[loc]);
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["beatMarketplace", "bpmBPM", "buyAndSellBeatsProducers", "close", "closeNothingIsChargedUntil", "couldnTLoadBeats", "couldnTLoadYourDashboard", "dismiss", "genreBpmBPM", "inPlainWords", "loadFailed", "paymentConfirmedYourLicenseIs", "prodBy", "rB", "somethingWentWrongOnOur", "somethingWentWrongOnOur2", "tryAgain", "unlimitedLease", "weCouldnTConfirmThat", "worldwide"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["beatMarketplace", "bpmBPM", "buyAndSellBeatsProducers", "close", "closeNothingIsChargedUntil", "couldnTLoadBeats", "couldnTLoadYourDashboard", "dismiss", "genreBpmBPM", "inPlainWords", "loadFailed", "paymentConfirmedYourLicenseIs", "prodBy", "rB", "somethingWentWrongOnOur", "somethingWentWrongOnOur2", "tryAgain", "unlimitedLease", "weCouldnTConfirmThat", "worldwide"]) expect(SRC.includes(`beats.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Something went wrong on our end \u2014 your beats and sales are safe, this page just couldn't load them.")).toBe(false);
    expect(SRC.includes("Buy and sell beats: producers list instrumentals, and artists preview and license them by tier.")).toBe(false);
    expect(SRC.includes("Something went wrong on our end \u2014 the marketplace is safe, this page just couldn't reach it.")).toBe(false);
    expect(SRC.includes("We couldn't confirm that payment. If you were charged, contact support.")).toBe(false);
    expect(SRC.includes("Payment confirmed \u2014 your license is active. Find it in your dashboard.")).toBe(false);
    expect(SRC.includes("Close \u2014 nothing is charged until you finish paying")).toBe(false);
  });
});
