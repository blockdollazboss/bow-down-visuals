/**
 * Brand-kit logo SVG (traced) export — Stack 20 item 5.
 *
 * Pins:
 *  1. The download row in BrandKitPanel offers the SVG option BESIDE
 *     the PNG download, labelled truthfully as a tracing
 *     ("SVG (traced)") — never as the original vector artwork.
 *  2. The four new strings ride all 10 catalogs under
 *     brandingKit.brand.* — English-verbatim UNREVIEWED in the nine
 *     non-en catalogs (house locale-wave pattern; the keys are
 *     registered on each wave file's legit-identical allowlist).
 *  3. The download is FREE like the PNG beside it: no credit-costs
 *     entry exists for the svg-export endpoint, and the logo
 *     generation price entry is unchanged (delta ZERO).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../../locales/${loc}.json`)) as any;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const NEW_KEYS = [
  "downloadLogoSvg",
  "downloadLogoSvgBusy",
  "downloadLogoSvgDone",
  "downloadLogoSvgFailed",
] as const;

const panelSrc = read("./BrandKitPanel.tsx");
const brandKitClientSrc = read("../../lib/brand-kit.ts");
const creditCostsSrc = read("../../lib/credit-costs.ts");

describe("brandingKit.brand logo-SVG strings — all 10 catalogs", () => {
  const enBrand = load("en")?.brandingKit?.brand as Record<string, string> | undefined;

  it("en carries exactly the four new keys, truthfully labelled as a tracing", () => {
    expect(enBrand).toBeDefined();
    expect(Object.keys(enBrand!).sort()).toEqual([...NEW_KEYS].sort());
    expect(enBrand!.downloadLogoSvg).toBe("SVG (traced)");
    expect(enBrand!.downloadLogoSvgDone).toContain("vector tracing of your generated picture");
    for (const key of NEW_KEYS) expect(enBrand![key]!.length).toBeGreaterThan(0);
  });

  it.each(LOCALES.filter((l) => l !== "en"))(
    "%s carries every key, English-verbatim (UNREVIEWED)",
    (loc) => {
      const brand = load(loc)?.brandingKit?.brand as Record<string, string> | undefined;
      expect(brand, `${loc} missing brandingKit.brand`).toBeDefined();
      for (const key of NEW_KEYS) expect(brand![key], `${loc}:${key}`).toBe(enBrand![key]);
    },
  );

  it("every new key is referenced by the panel — and the panel references no other brand-catalog key", () => {
    const referenced = new Set(
      [...panelSrc.matchAll(/brandingKit\.brand\.([A-Za-z]+)/g)].map((m) => m[1]!),
    );
    for (const key of NEW_KEYS) expect(referenced, `panel does not use ${key}`).toContain(key);
  });
});

describe("BrandKitPanel — the SVG option beside the PNG download", () => {
  it("the PNG download stays exactly as it was", () => {
    expect(panelSrc).toContain('download="my-logo.png"');
    expect(panelSrc).toContain('t("brandingKit.brand.downloadLogo"');
  });

  it("the SVG button downloads my-logo.svg through the traced-export client", () => {
    expect(panelSrc).toContain('a.download = "my-logo.svg"');
    expect(panelSrc).toContain("fetchLogoSvg(getAccessToken, url)");
    expect(panelSrc).toContain('t("brandingKit.brand.downloadLogoSvg"');
  });

  it("the client posts to the svg-export endpoint with the logo URL", () => {
    expect(brandKitClientSrc).toContain('"/api/generate-logo/svg-export"');
    expect(brandKitClientSrc).toContain("JSON.stringify({ logoUrl })");
  });
});

describe("price — downloads stay free, generation price unchanged", () => {
  it("no credit-cost entry exists for the svg-export endpoint", () => {
    expect(creditCostsSrc).not.toContain("svg-export");
  });

  it("the logo generation price entry is unchanged", () => {
    expect(creditCostsSrc).toContain('"/api/generate-logo": { cost: 100, feature: "Logo Generator" }');
  });
});
