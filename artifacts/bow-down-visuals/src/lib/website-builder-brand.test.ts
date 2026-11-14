/**
 * Website Builder brand step — pure logic (brand-system step 4).
 *
 * Pins the panel's decisions: only missing capture pieces are asked,
 * kit saves are read-modify-write patches built from the GET shape
 * (a save can never drop a sibling field), the generate request
 * carries exactly the brand answers the API accepts, and the
 * built-from line formats from the design-system summary's parts.
 */
import { describe, expect, it } from "vitest";
import type { BrandKit } from "./brand-kit";
import {
  captureQuestionsFor,
  pickedTagline,
  withEditedColor,
  kitSavePatch,
  generateBrandFields,
  designSystemParts,
  isLayoutDensity,
} from "./website-builder-brand";

const kit: BrandKit = {
  brandName: "Thy Cheat Code",
  vibe: "royal gold luxury",
  industry: "music",
  colors: [
    { hex: "#C9A84C", name: "Royal Gold", role: "primary" },
    { hex: "#0D0A04", name: "Palace Night", role: "background" },
  ],
  fonts: [
    { heading: "Cinzel", body: "Inter", usage: "Headlines and body" },
    { heading: "Playfair Display", body: "Lato", usage: "Alt pair" },
  ],
  logoPrompt: "A gold shark crest",
  taglines: ["Bow Down.", "The Cheat Code."],
  selectedTagline: "The Cheat Code.",
  logoUrl: "https://cdn.example/logo.png",
  bioLines: ["Gold-standard creator studio."],
  pressFacts: ["Featured on the Grand Stage"],
  generatedAt: "2026-11-14T00:00:00.000Z",
  updatedAt: "2026-11-14T00:00:00.000Z",
};

describe("captureQuestionsFor — only the missing pieces are asked", () => {
  it("asks everything when there is no kit", () => {
    expect(captureQuestionsFor(null)).toEqual({ imagery: true, avoid: true, density: true });
  });

  it("asks imagery + avoid (and always density) when the kit holds neither save-back", () => {
    expect(captureQuestionsFor(kit)).toEqual({ imagery: true, avoid: true, density: true });
  });

  it("skips imagery / avoid once they are saved on the kit", () => {
    const saved: BrandKit = { ...kit, imageryStyle: "real photos, warm", avoidList: "no purple gradients" };
    expect(captureQuestionsFor(saved)).toEqual({ imagery: false, avoid: false, density: true });
  });

  it("treats blank save-backs as missing", () => {
    const blank: BrandKit = { ...kit, imageryStyle: "  ", avoidList: "" };
    expect(captureQuestionsFor(blank)).toEqual({ imagery: true, avoid: true, density: true });
  });
});

describe("pickedTagline", () => {
  it("prefers the member's selected tagline, else the first stored", () => {
    expect(pickedTagline(kit)).toBe("The Cheat Code.");
    expect(pickedTagline({ ...kit, selectedTagline: null })).toBe("Bow Down.");
    expect(pickedTagline(null)).toBeNull();
  });
});

describe("withEditedColor + kitSavePatch — read-modify-write from the GET shape", () => {
  it("edits one color's hex + name without touching the kit or siblings", () => {
    const next = withEditedColor(kit, 0, { hex: "#FFD700", name: "New Gold" });
    expect(next.colors[0]).toEqual({ hex: "#FFD700", name: "New Gold", role: "primary" });
    expect(next.colors[1]).toEqual(kit.colors[1]);
    expect(kit.colors[0]!.hex).toBe("#C9A84C");
  });

  it("the PUT patch carries every patchable field of the edited kit", () => {
    const next: BrandKit = {
      ...withEditedColor(kit, 1, { hex: "#101010", name: "Night" }),
      imageryStyle: "illustration-led",
      avoidList: "no stock photos",
    };
    const patch = kitSavePatch(next);
    expect(patch.colors).toEqual(next.colors);
    expect(patch.fonts).toEqual(kit.fonts);
    expect(patch.selectedTagline).toBe("The Cheat Code.");
    expect(patch.brandName).toBe("Thy Cheat Code");
    expect(patch.logoUrl).toBe("https://cdn.example/logo.png");
    expect(patch.bioLines).toEqual(kit.bioLines);
    expect(patch.pressFacts).toEqual(kit.pressFacts);
    expect(patch.imageryStyle).toBe("illustration-led");
    expect(patch.avoidList).toBe("no stock photos");
  });

  it("a kit without save-backs patches them as null (cleared), never undefined-dropped", () => {
    const patch = kitSavePatch(kit);
    expect(patch.imageryStyle).toBeNull();
    expect(patch.avoidList).toBeNull();
  });
});

describe("generateBrandFields — the answers ride the generate request", () => {
  it("carries fontPairIndex + all answers for a kit build", () => {
    expect(
      generateBrandFields({
        imageryStyle: " photo-forward ",
        avoidList: " no autoplay ",
        layoutDensity: "big-hero",
        fontPairIndex: 1,
        hasKit: true,
      }),
    ).toEqual({
      imageryStyle: "photo-forward",
      avoidList: "no autoplay",
      layoutDensity: "big-hero",
      fontPairIndex: 1,
    });
  });

  it("omits blank answers and never sends fontPairIndex without a kit", () => {
    expect(
      generateBrandFields({
        imageryStyle: " ",
        avoidList: "",
        layoutDensity: null,
        fontPairIndex: 0,
        hasKit: false,
      }),
    ).toEqual({});
  });

  it("no-kit build-time answers still ride (imagery / avoid / density)", () => {
    expect(
      generateBrandFields({
        imageryStyle: "minimal",
        avoidList: "no gradients",
        layoutDensity: "compact",
        fontPairIndex: 0,
        hasKit: false,
      }),
    ).toEqual({ imageryStyle: "minimal", avoidList: "no gradients", layoutDensity: "compact" });
  });
});

describe("designSystemParts — the built-from brand line", () => {
  it("formats palette count, font pair and logo presence from the summary", () => {
    expect(
      designSystemParts({
        label: "5 colors · Cinzel / Inter · logo present",
        paletteCount: 5,
        fontPair: "Cinzel / Inter",
        logoPresent: true,
      }),
    ).toEqual({ colors: 5, fontPair: "Cinzel / Inter", logoPresent: true });
  });

  it("a missing font pair reads as empty (the page renders its no-pair copy)", () => {
    expect(
      designSystemParts({ label: "0 colors · no font pair · no logo", paletteCount: 0, fontPair: null, logoPresent: false }),
    ).toEqual({ colors: 0, fontPair: "", logoPresent: false });
  });
});

describe("isLayoutDensity", () => {
  it("accepts exactly the API's enum", () => {
    expect(isLayoutDensity("big-hero")).toBe(true);
    expect(isLayoutDensity("balanced")).toBe(true);
    expect(isLayoutDensity("compact")).toBe(true);
    expect(isLayoutDensity("wide")).toBe(false);
    expect(isLayoutDensity(null)).toBe(false);
  });
});
