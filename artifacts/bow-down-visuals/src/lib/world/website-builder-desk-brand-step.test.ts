/**
 * Website Builder desk — brand step (brand-system step 5, World parity).
 *
 * Step 4 put "the brand we'll build with" on the 2D builder page;
 * this step brings the SAME panel into the in-World desk. Parity is
 * achieved by sharing, not copying: the desk reads/writes the kit
 * through the shared lib/brand-kit rail and decides through the
 * shared lib/website-builder-brand helpers, its generate body folds
 * the brand answers through generateBrandFields inside the seam's
 * buildWebsiteGenerateBody, and every label is step 4's own
 * websiteBuilder.* key. These pins hold that line: a forked copy of
 * the patch/capture/generate-field logic in the desk or the seam
 * fails here, as does a typed money literal on the no-kit door.
 *
 * The FE suite runs in node, no DOM — source pins for the component,
 * real unit tests for the seam's pure functions.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getCreditCost } from "../credit-costs";
import {
  WEBSITE_BRAND_KIT_COST_VB,
  WEBSITE_BRAND_KIT_FEATURE,
  WEBSITE_BRAND_KIT_PATH,
  buildWebsiteGenerateBody,
  normalizeWebsiteBrandCheck,
  normalizeWebsiteGenerateResult,
  normalizeWebsiteSeededFrom,
} from "./website-builder-desk";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("../../components/world/native/WebsiteBuilderDesk.tsx");
const seam = read("./website-builder-desk.ts");
const panel = read("../../components/world/StationPanel.tsx");
const panelSlice = desk.slice(
  desk.indexOf("{/* Brand step (brand-system step 5)"),
  desk.indexOf("{/* The working build */}"),
);

const FILES = {
  "index.html": "<html><head><link rel=\"stylesheet\" href=\"styles.css\"></head><body>Hi</body></html>",
  "styles.css": "body { margin: 0; }",
};

describe("the desk shares step 4's rail + helpers — no forked brand logic", () => {
  it("imports the kit rail and the pure helpers from the shared libs", () => {
    expect(desk).toContain("fetchBrandKit");
    expect(desk).toContain("saveBrandKit");
    expect(desk).toContain("saveLogoToBrandKit");
    expect(desk).toContain("brandKitColorRoleLabel");
    expect(desk).toContain('from "@/lib/brand-kit"');
    expect(desk).toContain("captureQuestionsFor");
    expect(desk).toContain("pickedTagline");
    expect(desk).toContain("withEditedColor");
    expect(desk).toContain("kitSavePatch");
    expect(desk).toContain("designSystemParts");
    expect(desk).toContain('from "@/lib/website-builder-brand"');
  });

  it("defines no local copy of the patch / capture / generate-field logic", () => {
    for (const src of [desk, seam]) {
      expect(src).not.toContain("function kitSavePatch");
      expect(src).not.toContain("function captureQuestionsFor");
      expect(src).not.toContain("function generateBrandFields");
      expect(src).not.toContain("function pickedTagline");
      expect(src).not.toContain("function withEditedColor");
    }
    /* The seam folds the answers through the shared helper itself. */
    expect(seam).toContain('from "../website-builder-brand"');
    expect(seam).toContain("...(args.brand ? generateBrandFields(args.brand) : {})");
  });

  it("loads the kit via fetchBrandKit (GET /api/brand-kit) on mount", () => {
    expect(desk).toContain("fetchBrandKit(getAccessToken)");
    expect(desk).toContain('t("websiteBuilder.brandLoading")');
    expect(desk).toContain('t("websiteBuilder.brandLoadFailed")');
  });
});

describe("the panel states — the 2D panel's content in the desk's chrome", () => {
  it("sits between the brief's step 1 (pick the shape) and step 2 (describe) — scope §2 order", () => {
    const step1At = desk.indexOf("worldDeskRemainder.bldStep1");
    const panelAt = desk.indexOf('data-testid="world-website-builder-brand"');
    const step2At = desk.indexOf("worldDeskRemainder.bldStep2");
    expect(step1At).toBeGreaterThan(-1);
    expect(panelAt).toBeGreaterThan(step1At);
    expect(step2At).toBeGreaterThan(panelAt);
  });

  it("renders brand name + vibe, swatches with name + role, the logo image, font pairs, the picked tagline", () => {
    expect(panelSlice).toContain('data-testid="world-website-builder-brand"');
    expect(panelSlice).toContain('t("websiteBuilder.brandPanelTitle")');
    expect(panelSlice).toContain("brandKit.brandName");
    expect(panelSlice).toContain("brandKit.vibe");
    expect(panelSlice).toContain('data-testid="world-website-builder-brand-color"');
    expect(panelSlice).toContain("style={{ backgroundColor: c.hex }}");
    expect(panelSlice).toContain("brandKitColorRoleLabel(c.role");
    expect(panelSlice).toContain('data-testid="world-website-builder-brand-logo"');
    expect(panelSlice).toContain("src={brandKit.logoUrl}");
    expect(panelSlice).toContain('data-testid="world-website-builder-brand-font-pair"');
    expect(panelSlice).toContain('data-testid="world-website-builder-brand-tagline"');
  });

  it("adjustments write through the rail: PUT patch for color/tagline/save-back, logo route for the logo", () => {
    expect(desk).toContain("saveBrandKit(getAccessToken, kitSavePatch(next))");
    expect(desk).toContain("withEditedColor(brandKit, editingColorIndex");
    expect(desk).toContain("selectedTagline: value");
    expect(desk).toContain("saveLogoToBrandKit(getAccessToken, logoUrlDraft.trim())");
    expect(desk).toContain("imageryStyle: imageryStyle.trim() || null");
    expect(desk).toContain("avoidList: avoidList.trim() || null");
    expect(desk).toContain('t("websiteBuilder.brandKeepInBrand")');
    expect(desk).toContain('t("websiteBuilder.brandSaving")');
    expect(desk).toContain('t("websiteBuilder.brandSaved")');
    expect(desk).toContain('t("websiteBuilder.brandSaveFailed")');
  });

  it("picking a font pair is local state that rides the request (no kit write)", () => {
    expect(panelSlice).toContain("onClick={() => setFontPairIndex(i)}");
  });

  it("capture questions render behind the captureQuestionsFor gates, missing pieces only", () => {
    expect(desk).toContain("const capture = captureQuestionsFor(brandKit);");
    expect(desk).toContain('data-testid="world-website-builder-brand-capture"');
    expect(desk).toContain("{capture.imagery && (");
    expect(desk).toContain("{capture.avoid && (");
    expect(desk).toContain("{capture.density && (");
    expect(desk).toContain('t("websiteBuilder.brandImageryQuestion")');
    expect(desk).toContain('t("websiteBuilder.brandAvoidQuestion")');
    expect(desk).toContain('t("websiteBuilder.brandDensityQuestion")');
    expect(desk).toContain('"big-hero", "websiteBuilder.brandDensityBigHero"');
    expect(desk).toContain('"balanced", "websiteBuilder.brandDensityBalanced"');
    expect(desk).toContain('"compact", "websiteBuilder.brandDensityCompact"');
    /* The capture block renders in BOTH panel states (kit + no-kit). */
    expect(panelSlice.split("{captureBlock}")).toHaveLength(3);
  });
});

describe("generate carries the brand answers identically to the 2D page", () => {
  it("the desk hands its brand answers to the seam's body builder", () => {
    const generate = desk.slice(desk.indexOf("async function generate()"), desk.indexOf("async function applyEdit()"));
    expect(generate).toContain("brand: {");
    expect(generate).toContain("imageryStyle,");
    expect(generate).toContain("avoidList,");
    expect(generate).toContain("layoutDensity,");
    expect(generate).toContain("fontPairIndex,");
    expect(generate).toContain("hasKit: !!brandKit,");
  });

  it("with a kit: fontPairIndex + trimmed answers + density ride the body", () => {
    const body = buildWebsiteGenerateBody({
      template: "artist-site",
      businessName: "TRGDY TRBLZ",
      description: "A homepage with my latest single front and center.",
      style: "",
      colorScheme: "",
      clientRef: "ref-1",
      brand: {
        imageryStyle: "  real photos, bold and warm ",
        avoidList: " no purple gradients ",
        layoutDensity: "big-hero",
        fontPairIndex: 2,
        hasKit: true,
      },
    });
    expect(body["fontPairIndex"]).toBe(2);
    expect(body["imageryStyle"]).toBe("real photos, bold and warm");
    expect(body["avoidList"]).toBe("no purple gradients");
    expect(body["layoutDensity"]).toBe("big-hero");
  });

  it("without a kit: no fontPairIndex, and blank answers are omitted, never sent empty", () => {
    const body = buildWebsiteGenerateBody({
      template: "artist-site",
      businessName: "TRGDY TRBLZ",
      description: "A homepage with my latest single front and center.",
      style: "",
      colorScheme: "",
      clientRef: "ref-1",
      brand: { imageryStyle: " ", avoidList: "", layoutDensity: null, fontPairIndex: 0, hasKit: false },
    });
    expect(body).not.toHaveProperty("fontPairIndex");
    expect(body).not.toHaveProperty("imageryStyle");
    expect(body).not.toHaveProperty("avoidList");
    expect(body).not.toHaveProperty("layoutDensity");
  });

  it("without brand answers the body is byte-identical to the pre-step-5 body", () => {
    const body = buildWebsiteGenerateBody({
      template: "artist-site",
      businessName: " TRGDY TRBLZ ",
      description: " A homepage. ",
      style: " bold ",
      colorScheme: " black and gold ",
      clientRef: "ref-1",
    });
    expect(Object.keys(body)).toEqual([
      "template",
      "businessName",
      "description",
      "style",
      "colorScheme",
      "clientRef",
    ]);
  });
});

describe("no-kit state — the door plus the honest build-time brand", () => {
  it("says plainly there is no saved brand, with the build-time alternative labeled", () => {
    expect(panelSlice).toContain('t("websiteBuilder.brandNoKitTitle")');
    expect(panelSlice).toContain('t("websiteBuilder.brandNoKitDesc")');
    expect(panelSlice).toContain('t("websiteBuilder.brandBuildTimeLabel")');
    expect(panelSlice).toContain('t("websiteBuilder.brandBuildTimeDesc")');
    expect(panelSlice).toContain('t("websiteBuilder.brandMakeFirst")');
  });

  it("the door goes in-world to the native Branding Kit desk when the host offers navigation", () => {
    expect(panelSlice).toContain('data-testid="world-website-builder-brand-door"');
    expect(panelSlice).toContain('onOpenStation("branding-kit-desk")');
    expect(panel).toContain("<WebsiteBuilderDesk isLight={isLight} onOpenStation={props.onOpenStation} />");
  });

  it("a host without navigation gets the prescribed new-tab website door, never a redirect", () => {
    expect(panelSlice).toContain('href="/branding-kit"');
    expect(panelSlice).toContain('target="_blank"');
    expect(panelSlice).toContain('rel="noopener noreferrer"');
  });

  it("the door price is the registry's brand-kit row, read through the seam — no typed literal", () => {
    expect(WEBSITE_BRAND_KIT_PATH).toBe("/api/brand-kit");
    expect(getCreditCost(WEBSITE_BRAND_KIT_PATH)).toEqual({ cost: 200, feature: "Brand Kit" });
    expect(WEBSITE_BRAND_KIT_COST_VB).toBe(200);
    expect(WEBSITE_BRAND_KIT_FEATURE).toBe("Brand Kit");
    expect(seam).toContain("getCreditCost(WEBSITE_BRAND_KIT_PATH)?.cost ?? -1");
    expect(panelSlice).toContain('t("websiteBuilder.brandKitPrice", { cost: WEBSITE_BRAND_KIT_COST_VB })');
    expect(panelSlice).not.toContain("200 Bucs");
    expect(panelSlice).not.toContain("200 Visual");
  });
});

describe("the results surface — design-system summary + the step-6 brand check", () => {
  it("the seededFrom line gains the design-system summary through step 4's keys + helper", () => {
    expect(desk).toContain('t("websiteBuilder.seededDesignSystem", {');
    expect(desk).toContain("designSystemParts(seededFrom.designSystem)");
    expect(desk).toContain('t("websiteBuilder.seededDesignSystemNoFont")');
    expect(desk).toContain('t("websiteBuilder.seededDesignSystemLogo")');
    expect(desk).toContain('t("websiteBuilder.seededDesignSystemNoLogo")');
  });

  it("the desk renders the brandCheck line for every status through the shared keys", () => {
    expect(desk).toContain('data-testid="world-website-builder-brand-check"');
    expect(desk).toContain("setBrandCheck(result.brandCheck)");
    expect(desk).toContain('t("websiteBuilder.brandCheckPassed")');
    expect(desk).toContain('t("websiteBuilder.brandCheckRepaired")');
    expect(desk).toContain('t("websiteBuilder.brandCheckFailed", {');
    expect(desk).toContain("brandCheck.violations.join(\"; \")");
    expect(desk).toContain('t("websiteBuilder.brandCheckSkipped")');
  });

  it("seededFrom parses the designSystem summary — and keeps its exact legacy shape without one", () => {
    const legacy = normalizeWebsiteSeededFrom({
      profile: true, brandKit: true, songs: 2, videos: 1, products: 0, shows: 3,
    });
    expect(legacy).toEqual({ profile: true, brandKit: true, songs: 2, videos: 1, products: 0, shows: 3 });
    const withSystem = normalizeWebsiteSeededFrom({
      profile: true, brandKit: true, songs: 2, videos: 1, products: 0, shows: 3,
      designSystem: {
        label: "Royal Gold · Cinzel / Inter · logo",
        paletteCount: 5,
        fontPair: "Cinzel / Inter",
        logoPresent: true,
      },
    });
    expect(withSystem?.designSystem).toEqual({
      label: "Royal Gold · Cinzel / Inter · logo",
      paletteCount: 5,
      fontPair: "Cinzel / Inter",
      logoPresent: true,
    });
    /* A garbage summary is dropped whole, never half-rendered. */
    const garbage = normalizeWebsiteSeededFrom({
      profile: false, brandKit: false, songs: 0, videos: 0, products: 0, shows: 0,
      designSystem: { paletteCount: "five" },
    });
    expect(garbage?.designSystem).toBeUndefined();
  });

  it("brandCheck normalizes the rail's statuses and refuses invented ones", () => {
    for (const status of ["passed", "repaired", "failed", "skipped"] as const) {
      expect(
        normalizeWebsiteBrandCheck({ status, violations: [], checkedAgainst: "Royal Gold" }),
      ).toEqual({ status, violations: [], checkedAgainst: "Royal Gold" });
    }
    expect(
      normalizeWebsiteBrandCheck({
        status: "failed",
        violations: ["#FF00FF is not in the palette", 42, null],
        checkedAgainst: "Royal Gold",
      }),
    ).toEqual({
      status: "failed",
      violations: ["#FF00FF is not in the palette"],
      checkedAgainst: "Royal Gold",
    });
    expect(normalizeWebsiteBrandCheck({ status: "mostly-fine", violations: [] })).toBeNull();
    expect(normalizeWebsiteBrandCheck(null)).toBeNull();
    expect(normalizeWebsiteBrandCheck(undefined)).toBeNull();
  });

  it("the generate result carries brandCheck — null on a pre-step-6 response", () => {
    const checked = normalizeWebsiteGenerateResult({
      files: FILES,
      brandCheck: { status: "repaired", violations: [], checkedAgainst: "Royal Gold" },
    });
    expect(checked?.brandCheck?.status).toBe("repaired");
    const legacy = normalizeWebsiteGenerateResult({ files: FILES });
    expect(legacy?.brandCheck).toBeNull();
  });
});

describe("the four brandCheck keys exist in all 10 catalogs, English-verbatim (house law)", () => {
  const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"] as const;
  const NEW_KEYS = ["brandCheckPassed", "brandCheckRepaired", "brandCheckFailed", "brandCheckSkipped"].map(
    (k) => `websiteBuilder.${k}`,
  );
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

  it.each(LOCALES)("%s carries every new websiteBuilder brandCheck key", (loc) => {
    const cat = flat(JSON.parse(read(`../../locales/${loc}.json`)));
    const en = flat(JSON.parse(read("../../locales/en.json")));
    for (const k of NEW_KEYS) {
      expect(typeof cat[k] === "string" && cat[k].length > 0).toBe(true);
      expect(cat[k]).toBe(en[k]);
    }
  });
});
