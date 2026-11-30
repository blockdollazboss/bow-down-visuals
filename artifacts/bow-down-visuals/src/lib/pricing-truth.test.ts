/**
 * pricing-truth.test.ts — payfix lane 3 (pricing-truth).
 *
 * /pricing used to sell a FAKE 6-plan rank-named ladder at invented
 * prices, every button joining the beta list under a billing-not-live
 * note, while /creator-pricing sold the real plans
 * (Free $0 / Pro $12 / Elite $29, checkout live in test mode). These pins
 * hold the fix: ONE shared FE source (@/lib/pricing-plans) consumed by
 * BOTH pages, re-derived against the server's own sources of truth
 * (platform-fees.ts TIER_PLANS + stripe-payments.ts PACK_MAP) so the
 * pages cannot drift apart or away from the rails again.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CREATOR_PLANS, CREDIT_PACKS, PRICING_PAGE_DESCRIPTION_LIVE, PRICING_TEST_MODE_NOTE } from "./pricing-plans";

function readFe(rel: string): string {
  return readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
}
function readApi(rel: string): string {
  return readFileSync(new URL(`../../../api-server/src/${rel}`, import.meta.url), "utf8");
}

describe("shared source carries the ratified plans only", () => {
  it("plan names + prices are Free $0 / Pro $12 / Elite $29", () => {
    expect(CREATOR_PLANS.map((p) => p.name)).toEqual(["Free", "Pro", "Elite"]);
    expect(CREATOR_PLANS.map((p) => p.priceUsdPerMonth)).toEqual([0, 12, 29]);
    expect(CREATOR_PLANS.map((p) => p.tier)).toEqual(["free", "pro", "elite"]);
  });

  it("flat 5% fee + boosts 3/25/100 on every tier", () => {
    expect(CREATOR_PLANS.map((p) => p.feeBps)).toEqual([500, 500, 500]);
    expect(CREATOR_PLANS.map((p) => p.feePct)).toEqual(["5%", "5%", "5%"]);
    expect(CREATOR_PLANS.map((p) => p.aiBoostsPerMonth)).toEqual([3, 25, 100]);
  });

  it("matches the server TIER_PLANS names, prices and feature labels exactly", () => {
    const fees = readApi("lib/platform-fees.ts");
    const block = fees.slice(fees.indexOf("export const TIER_PLANS"), fees.indexOf("export function breakEvenSalesUsd"));
    const serverNames = [...block.matchAll(/name: "([^"]+)"/g)].map((m) => m[1]);
    expect(serverNames).toEqual(CREATOR_PLANS.map((p) => p.name));
    const serverPrices = [...block.matchAll(/priceUsdPerMonth: (null|\d+)/g)].map((m) =>
      m[1] === "null" ? 0 : Number(m[1]),
    );
    expect(serverPrices).toEqual(CREATOR_PLANS.map((p) => p.priceUsdPerMonth));
    const serverLabels = [...block.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
    const sharedLabels = CREATOR_PLANS.flatMap((p) => p.features.map((f) => f.label));
    expect(sharedLabels).toEqual(serverLabels);
  });

  it("credit packs match the server PACK_MAP (keys, credits) at $9/$39/$99/$249", () => {
    const stripe = readApi("routes/stripe-payments.ts");
    const block = stripe.slice(stripe.indexOf("const PACK_MAP"), stripe.indexOf("function getStripe"));
    const serverPacks = [...block.matchAll(/"(\d+)":\s*\{\s*envKey: "[^"]+",\s*credits: (\d+)/g)].map((m) => ({
      packKey: m[1],
      credits: Number(m[2]),
    }));
    expect(CREDIT_PACKS.map((p) => ({ packKey: p.packKey, credits: p.credits }))).toEqual(serverPacks);
    expect(CREDIT_PACKS.map((p) => p.priceUsd)).toEqual([9, 39, 99, 249]);
    expect(CREDIT_PACKS.map((p) => p.priceLabel)).toEqual(["$9", "$39", "$99", "$249"]);
  });
});

describe("both pages render the shared source — identical names/prices", () => {
  it("/pricing maps CREATOR_PLANS + CREDIT_PACKS from pricing-plans", () => {
    const page = readFe("pages/pricing.tsx");
    expect(page).toContain('from "@/lib/pricing-plans"');
    expect(page).toContain("CREATOR_PLANS.map");
    expect(page).toContain("CREDIT_PACKS.map");
    expect(page).toContain("PRICING_TEST_MODE_NOTE");
  });

  it("/creator-pricing builds its rendered plans from the same CREATOR_PLANS", () => {
    const page = readFe("pages/creator-pricing.tsx");
    expect(page).toContain('from "@/lib/pricing-plans"');
    expect(page).toContain("CREATOR_PLANS.map");
    // Names/prices/features may NOT be re-declared locally on either page.
    for (const src of [page, readFe("pages/pricing.tsx")]) {
      expect(src).not.toMatch(/price:\s*(19|49|99|199|399|799)\b/);
    }
  });
});

describe("the fake ladder is gone from pricing contexts", () => {
  const FAKE_STRINGS = [
    "Billing is not live yet",
    "All plan buttons join the beta list",
    "Payments are not live yet",
    "Become a Crime Boss",
    "Claim the Kingpin Crown",
    "Become a Gangster",
    "Become a Shot Caller",
    "150,000 Visual Bucs monthly",
    "400,000 Visual Bucs monthly",
    "60,000 Visual Bucs monthly",
    "25,000 Visual Bucs monthly",
  ];

  it("neither pricing page carries a fake-ladder string", () => {
    for (const rel of ["pages/pricing.tsx", "pages/creator-pricing.tsx"]) {
      const src = readFe(rel);
      for (const fake of FAKE_STRINGS) {
        expect(src, `${rel}: ${fake}`).not.toContain(fake);
      }
      expect(src, `${rel}: beta-access plan CTA`).not.toContain('href="/beta-access"');
    }
  });

  it("no locale catalog carries the fake plan ladder", () => {
    const dir = new URL("../locales/", import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
    expect(files).toHaveLength(10);
    for (const file of files) {
      const cat = JSON.parse(readFileSync(new URL(`../locales/${file}`, import.meta.url), "utf8"));
      expect(cat.pricing.plans, `${file}: pricing.plans ladder`).toBeUndefined();
    }
  });

  it("the test-mode note is honest: checkout open, no real money", () => {
    expect(PRICING_TEST_MODE_NOTE).toContain("test mode");
    expect(PRICING_TEST_MODE_NOTE).toContain("no real money is charged");
    expect(PRICING_TEST_MODE_NOTE).not.toContain("not live");
  });
});

/* ─── A4-01 (Stack-50 Wave 4) + C5-01 (Stack-50 Wave 5): the dead
   catalog strings are retired,
   and the anti-false-billing guards now target LIVE surfaces ────────
   pricing.betaNotice.* / pricing.faq.a2 / pricing.bottomCta.{title,
   text,joinBeta} sat in all 10 catalogs with NO rendering consumer —
   ungated "test mode / no real money" copy one t() call away from
   shipping false copy the day Stripe goes live. They are deleted
   everywhere (pricing.bottomCta.tryTools stays — it is live at
   pricing.tsx). The guards below pin the surfaces users actually
   read, so a future UNGATED test-mode string on a live surface
   fails: every test-mode claim on the pricing page must sit behind
   the server-mode gate (showTestModeNote) with a live variant that
   drops the claim. */
describe("A4-01 — dead pricing strings retired; live surfaces carry the guard", () => {
  const catalogs = (() => {
    const dir = new URL("../locales/", import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
    expect(files).toHaveLength(10);
    return files.map((file) => ({
      file,
      cat: JSON.parse(readFileSync(new URL(`../locales/${file}`, import.meta.url), "utf8")),
    }));
  })();

  it("the dead keys are gone from all 10 catalogs; the live tryTools key stays", () => {
    for (const { file, cat } of catalogs) {
      expect(cat.pricing.betaNotice, `${file}: betaNotice retired`).toBeUndefined();
      expect(cat.pricing.faq.a2, `${file}: faq.a2 retired`).toBeUndefined();
      // C5-01 (Stack-50 Wave 5): the rest of the A-05 dead family —
      // the catalog FAQ twins (the page renders its hardcoded FAQ /
      // FAQ_LIVE_ANSWERS consts), the two planCard leaves with no
      // consumer, and the whole wantedMeter sub-namespace (the
      // component no longer exists on the page).
      for (const k of ["q1", "q2", "q3", "q4", "q5", "q6", "a1", "a3", "a4", "a5", "a6"]) {
        expect(cat.pricing.faq[k], `${file}: faq.${k} retired`).toBeUndefined();
      }
      expect(typeof cat.pricing.faq.title, `${file}: faq.title live`).toBe("string");
      for (const k of ["bestFor", "wantedStarsAria"]) {
        expect(cat.pricing.planCard[k], `${file}: planCard.${k} retired`).toBeUndefined();
      }
      expect(typeof cat.pricing.planCard.perMonth, `${file}: planCard.perMonth live`).toBe("string");
      expect(cat.pricing.wantedMeter, `${file}: wantedMeter retired`).toBeUndefined();
      expect(cat.pricing.bottomCta.title, `${file}: bottomCta.title retired`).toBeUndefined();
      expect(cat.pricing.bottomCta.text, `${file}: bottomCta.text retired`).toBeUndefined();
      expect(cat.pricing.bottomCta.joinBeta, `${file}: bottomCta.joinBeta retired`).toBeUndefined();
      expect(typeof cat.pricing.bottomCta.tryTools, `${file}: bottomCta.tryTools live`).toBe("string");
      expect(cat.pricing.bottomCta.tryTools.length, `${file}: bottomCta.tryTools`).toBeGreaterThan(0);
    }
  });

  it("pricing hero is wired to the catalog, and every catalog carries the current en hero wording (no fake-ladder resurrection)", () => {
    const page = readFe("pages/pricing.tsx");
    expect(page).toContain('t("pricing.hero.titleLine1")');
    expect(page).toContain('t("pricing.hero.titleLine2")');
    expect(page).toContain('t("pricing.hero.subtitle")');
    const en = catalogs.find((c) => c.file === "en.json")!.cat.pricing.hero;
    expect(en.titleLine1).toBe("Plans &");
    expect(en.titleLine2).toBe("Visual Bucs");
    // C5-01 wire-and-reset: the non-en titleLines were translations
    // of the RETIRED fake-ladder hero ("choose your rank") — they
    // were reset to the current en verbatim (UNREVIEWED) before the
    // H1 was wired, so no catalog may carry ladder wording here.
    for (const { file, cat } of catalogs) {
      for (const k of ["titleLine1", "titleLine2", "subtitle"]) {
        expect(cat.pricing.hero[k], `${file}: hero.${k} is current en verbatim`).toBe(en[k]);
      }
    }
  });

  it("pricing.tsx never references the retired catalog keys", () => {
    const page = readFe("pages/pricing.tsx");
    expect(page).not.toContain("pricing.betaNotice");
    expect(page).not.toContain("pricing.faq.a2");
    expect(page).not.toContain("pricing.planCard.bestFor");
    expect(page).not.toContain("pricing.planCard.wantedStarsAria");
    expect(page).not.toContain("pricing.wantedMeter");
    expect(page).not.toContain("pricing.bottomCta.title");
    expect(page).not.toContain("pricing.bottomCta.text");
    expect(page).not.toContain("pricing.bottomCta.joinBeta");
    expect(page).toContain('t("pricing.bottomCta.tryTools")');
  });

  it("every test-mode claim in the pricing.tsx FAQ has a gated LIVE variant that drops the claim", () => {
    const page = readFe("pages/pricing.tsx");
    const en = catalogs.find((c) => c.file === "en.json")!.cat.pricing;
    const faqBlock = page.slice(page.indexOf("const FAQ = ["), page.indexOf("/* W3 A-05"));
    /* Keyed form: { q: i18n.t("pricing.…"), a: i18n.t("pricing.…") } —
       resolve each key through en and run the same guard on values. */
    const entries = [...faqBlock.matchAll(/\{\s*q:\s*i18n\.t\("([^"]+)"\),\s*a:\s*i18n\.t\("([^"]+)"\)/g)].map(
      (m) => ({ q: en[m[1].split(".")[1]], a: en[m[2].split(".")[1]] }),
    );
    expect(entries.length).toBeGreaterThanOrEqual(6);
    const liveBlock = page.slice(page.indexOf("const FAQ_LIVE_ANSWERS"), page.indexOf("/* ─── page"));
    const live = Object.fromEntries(
      [...liveBlock.matchAll(/"([^"]+)":\s*i18n\.t\("([^"]+)"\)/g)].map((m) => [
        m[1],
        en[m[2].split(".")[1]],
      ]),
    );
    const claiming = entries.filter((e) => /test mode/i.test(e.a));
    // The guard must not be vacuous: the FAQ does claim test mode today.
    expect(claiming.length).toBeGreaterThanOrEqual(1);
    for (const e of claiming) {
      expect(live[e.q], `FAQ live variant for "${e.q}"`).toBeDefined();
      expect(live[e.q], `FAQ live variant for "${e.q}"`).not.toMatch(/test mode|no real money/i);
    }
    // The swap itself is wired to the server-mode gate.
    expect(page).toContain("showTestModeNote\n    ? FAQ\n    : FAQ.map");
  });

  it("the pricing.tsx bottom CTA test-mode sentence sits behind the showTestModeNote gate", () => {
    const page = readFe("pages/pricing.tsx");
    const cta = page.slice(page.indexOf("BOTTOM CTA"), page.indexOf("</section>", page.indexOf("BOTTOM CTA")));
    const en = catalogs.find((c) => c.file === "en.json")!.cat.pricing;
    expect(cta).toContain("showTestModeNote");
    expect(cta).toContain('t("pricing.startFreeGoProOr")');
    expect(en.startFreeGoProOr).toContain("checkout is open in test mode.");
    // The live branch of the same ternary drops the claim entirely.
    expect(cta).toContain('t("pricing.startFreeGoProOr2")');
    expect(en.startFreeGoProOr2).toBe(
      "Start free, go Pro or Elite when the features pay for themselves.",
    );
    expect(cta).toContain('t("pricing.bottomCta.tryTools")');
  });

  it("pricing.pageDescription's test-mode sentence is gated by its LIVE variant in every catalog", () => {
    const page = readFe("pages/pricing.tsx");
    expect(page).toContain('showTestModeNote ? t("pricing.pageDescription") : PRICING_PAGE_DESCRIPTION_LIVE');
    const en = catalogs.find((c) => c.file === "en.json")!.cat;
    // The LIVE variant is exactly the en description minus its test-mode sentence.
    expect(en.pricing.pageDescription.replace(" Checkout is open in test mode.", "")).toBe(PRICING_PAGE_DESCRIPTION_LIVE);
    expect(PRICING_PAGE_DESCRIPTION_LIVE).not.toMatch(/test mode/i);
    for (const { file, cat } of catalogs) {
      expect(typeof cat.pricing.pageDescription, `${file}: pageDescription`).toBe("string");
      expect(cat.pricing.pageDescription, `${file}: pageDescription`).not.toMatch(/not live|not yet live|coming soon|payments are coming/i);
    }
  });

  it("pricing.creditPacks.testMode* (live, gated) stays honest and never claims not-live/coming-soon", () => {
    for (const { file, cat } of catalogs) {
      const cp = cat.pricing.creditPacks;
      for (const k of ["testModeLead", "testModeStrong", "testModeTail"]) {
        expect(typeof cp[k], `${file}: creditPacks.${k}`).toBe("string");
        expect(cp[k].length, `${file}: creditPacks.${k}`).toBeGreaterThan(0);
      }
    }
    const en = catalogs.find((c) => c.file === "en.json")!.cat.pricing.creditPacks;
    expect(en.testModeStrong).toBe("test mode");
    const joined = `${en.testModeLead}${en.testModeStrong}${en.testModeTail}`;
    expect(joined).toContain("No real money is charged.");
    expect(joined).not.toMatch(/not live|not yet live|coming soon/i);
    // And its rendering stays behind the same server-mode gate (see stripe-mode.test.ts for the full pin).
    const page = readFe("pages/pricing.tsx");
    expect(page).toContain("pricing.creditPacks.testModeLead");
    expect(page).toContain("showTestModeNote");
  });
});
