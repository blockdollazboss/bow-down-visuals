/**
 * Website Builder brand step — page pins (brand-system step 4).
 *
 * The FE suite runs in node, no DOM (the honest-load suite's style):
 * these pins assert the page's wiring — the panel reads the kit
 * through the shared brand rail, adjustments write back through
 * PUT /api/brand-kit + POST /api/brand-kit/logo (via lib/brand-kit),
 * the font-pair pick and capture answers ride the generate request,
 * the no-kit state offers the Branding Kit door at the registry
 * price, and the built-from line renders the design-system summary.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const page = read("./website-builder.tsx");
const brandLib = read("../lib/brand-kit.ts");

const panelAt = page.indexOf('data-testid="builder-brand-panel"');
const panel = page.slice(page.indexOf("{/* Brand step"), page.indexOf("{/* Brief */}"));
const generateAt = page.indexOf("async function generate()");
const generate = page.slice(generateAt, page.indexOf("async function applyEdit()", generateAt));

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"] as const;
function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object" && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, out);
      else out[key] = v as string;
    }
  }
  return out;
}

const NEW_KEYS = [
  "brandPanelTitle", "brandLoading", "brandLoadFailed", "brandColorsTitle",
  "brandEditColor", "brandColorHexLabel", "brandColorNameLabel", "brandSaveColor",
  "brandLogoLabel", "brandNoLogo", "brandLogoUrlLabel", "brandLogoUrlPlaceholder",
  "brandSaveLogo", "brandFontsTitle", "brandFontPair", "brandFontPairSelected",
  "brandTaglinePickLabel", "brandSaving", "brandSaved", "brandSaveFailed",
  "brandImageryQuestion", "brandImageryPlaceholder", "brandAvoidQuestion",
  "brandAvoidPlaceholder", "brandDensityQuestion", "brandDensityBigHero",
  "brandDensityBalanced", "brandDensityCompact", "brandKeepInBrand",
  "brandNoKitTitle", "brandNoKitDesc", "brandMakeFirst", "brandKitPrice",
  "brandBuildTimeLabel", "brandBuildTimeDesc", "seededDesignSystem",
  "seededDesignSystemNoFont", "seededDesignSystemLogo", "seededDesignSystemNoLogo",
].map((k) => `websiteBuilder.${k}`);

describe("the panel reads the member's saved kit through the brand rail", () => {
  it("loads via fetchBrandKit (GET /api/brand-kit) on mount for a signed-in member", () => {
    expect(page).toContain("fetchBrandKit(getAccessToken)");
    expect(brandLib).toContain('"/api/brand-kit"');
    expect(panelAt).toBeGreaterThan(-1);
  });

  it("renders the kit's colors with name + role, the logo image, font pairs, tagline and vibe", () => {
    expect(panel).toContain('data-testid="builder-brand-color"');
    expect(panel).toContain("style={{ backgroundColor: c.hex }}");
    expect(panel).toContain("brandKitColorRoleLabel(c.role");
    expect(panel).toContain('data-testid="builder-brand-logo"');
    expect(panel).toContain("src={brandKit.logoUrl}");
    expect(panel).toContain('data-testid="builder-brand-font-pair"');
    expect(panel).toContain('data-testid="builder-brand-tagline"');
    expect(panel).toContain("brandKit.vibe");
  });

  it("sits after the template picker and before the describe form (scope §2 order)", () => {
    const pickerAt = page.indexOf('name="website-builder-templates"');
    const briefAt = page.indexOf('name="website-builder-brief"');
    expect(pickerAt).toBeGreaterThan(-1);
    expect(panelAt).toBeGreaterThan(pickerAt);
    expect(briefAt).toBeGreaterThan(panelAt);
  });
});

describe("adjustments write through the existing kit rail — never a private copy", () => {
  it("color edits, tagline pick and save-backs go through saveBrandKit (PUT /api/brand-kit)", () => {
    expect(page).toContain("saveBrandKit(getAccessToken, kitSavePatch(next))");
    expect(page).toContain("withEditedColor(brandKit, editingColorIndex");
    expect(page).toContain("selectedTagline: value");
    expect(brandLib).toContain('method: "PUT"');
  });

  it("logo swap goes through saveLogoToBrandKit (POST /api/brand-kit/logo)", () => {
    expect(page).toContain("saveLogoToBrandKit(getAccessToken, logoUrlDraft.trim())");
    expect(brandLib).toContain('"/api/brand-kit/logo"');
  });

  it("the 'keep these in my brand' save-back writes imageryStyle / avoidList onto the kit", () => {
    expect(page).toContain("imageryStyle: imageryStyle.trim() || null");
    expect(page).toContain("avoidList: avoidList.trim() || null");
    expect(page).toContain('t("websiteBuilder.brandKeepInBrand")');
  });

  it("saving / saved / error states are honest", () => {
    expect(page).toContain('t("websiteBuilder.brandSaving")');
    expect(page).toContain('t("websiteBuilder.brandSaved")');
    expect(page).toContain('t("websiteBuilder.brandSaveFailed")');
  });
});

describe("capture questions — only the missing pieces", () => {
  it("the questions render behind the captureQuestionsFor gates", () => {
    expect(page).toContain("const capture = captureQuestionsFor(brandKit);");
    expect(page).toContain("{capture.imagery && (");
    expect(page).toContain("{capture.avoid && (");
    expect(page).toContain("{capture.density && (");
    expect(page).toContain('t("websiteBuilder.brandImageryQuestion")');
    expect(page).toContain('t("websiteBuilder.brandAvoidQuestion")');
    expect(page).toContain('t("websiteBuilder.brandDensityQuestion")');
  });

  it("density offers Big hero / Balanced / Compact as the API enum", () => {
    expect(page).toContain('"big-hero", "websiteBuilder.brandDensityBigHero"');
    expect(page).toContain('"balanced", "websiteBuilder.brandDensityBalanced"');
    expect(page).toContain('"compact", "websiteBuilder.brandDensityCompact"');
  });
});

describe("generate carries the brand answers", () => {
  it("the generate body spreads generateBrandFields with fontPairIndex + answers", () => {
    expect(generate).toContain("...generateBrandFields({");
    expect(generate).toContain("fontPairIndex,");
    expect(generate).toContain("layoutDensity,");
    expect(generate).toContain("hasKit: !!brandKit,");
  });

  it("picking a font pair is local state that rides the request (no kit write)", () => {
    expect(panel).toContain("onClick={() => setFontPairIndex(i)}");
  });
});

describe("no-kit state — the door plus the honest build-time brand", () => {
  it("says plainly there is no saved brand and links to /branding-kit", () => {
    expect(panel).toContain('t("websiteBuilder.brandNoKitTitle")');
    expect(panel).toContain('href="/branding-kit"');
    expect(panel).toContain('t("websiteBuilder.brandMakeFirst")');
  });

  it("the price comes from the credit registry, not a typed literal", () => {
    expect(page).toContain('getCreditCost("/api/brand-kit")?.cost ?? 200');
    expect(panel).toContain('t("websiteBuilder.brandKitPrice", { cost: BRAND_KIT_COST })');
    expect(panel).not.toContain("200 Bucs");
    expect(panel).not.toContain("200 Visual");
  });

  it("the build-time brand is labeled as not the saved brand, and capture still shows", () => {
    expect(panel).toContain('t("websiteBuilder.brandBuildTimeLabel")');
    expect(panel).toContain('t("websiteBuilder.brandBuildTimeDesc")');
    expect(panel.split("{captureBlock}")).toHaveLength(3); // kit state + no-kit state
  });
});

describe("built-from line gains the design-system summary", () => {
  it("seededFrom renders the design-system parts through the locale keys", () => {
    expect(page).toContain("designSystem?: DesignSystemSummary;");
    expect(page).toContain('t("websiteBuilder.seededDesignSystem", {');
    expect(page).toContain("designSystemParts(seededFrom.designSystem)");
  });
});

describe("copy keys exist in all 10 catalogs, English-verbatim (house law)", () => {
  it.each(LOCALES)("%s carries every new websiteBuilder brand key", (loc) => {
    const cat = flat(JSON.parse(read(`../locales/${loc}.json`)));
    const en = flat(JSON.parse(read("../locales/en.json")));
    for (const k of NEW_KEYS) {
      expect(typeof cat[k] === "string" && cat[k].length > 0).toBe(true);
      expect(cat[k]).toBe(en[k]);
    }
  });
});
