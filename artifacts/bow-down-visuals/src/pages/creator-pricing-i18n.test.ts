import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./creator-pricing.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["creatorPricing"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("creatorPricing i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (112 keys)", () => { expect(nsKeys.length).toBe(112); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](creatorPricing)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(112);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Yes \u2014 use the gift desk on this page. A gift is a one-time payment (not a subscription): it does not auto-renew and no card is charged again. The recipient holds the tier for the gifted period, then glides back to Free unless they subscribe on their own. If they already have a gift running, yours queues up behind it so no paid time is lost.")).toBe(false);
    expect(SRC.includes("Yes. Free sells with the same flat 5% platform fee as every tier and your full earnings dashboard is always visible. Paid tiers add features \u2014 pro analytics and more AI promotion boosts; Elite adds priority placement, every premium theme pack, and Hosting with your own domain included.")).toBe(false);
    expect(SRC.includes("You keep your tier until the end of the billing period, then glide back to Free. No lock-in, no penalty \u2014 cancel or undo it any time, manage it yourself right here in Settings \u2192 Billing.")).toBe(false);
    expect(SRC.includes("The two house themes are free forever. Premium theme packs cost 1,000 Visual Bucs each and are yours forever once bought \u2014 and every premium pack is included while you're Creator Elite.")).toBe(false);
    expect(SRC.includes("No. Tiers are real USD subscriptions (test mode \u2014 no real money is charged until launch). Visual Bucs are the separate AI-credit system \u2014 the two never mix.")).toBe(false);
    expect(SRC.includes("Creator Level is rank, and rank comes from your work: published tracks and videos, completed exports, followers, streams, tips, sales and paid memberships.")).toBe(false);
  });
});
