/**
 * Builder brand-system STEP 1 — the design-system resolver + the kit
 * DTO save-back fields (brand-system-scope.md §3, §5 step 1).
 *
 * Pure unit tests with fakes only — no DB, no HTTP, no provider calls:
 *  - a full kit resolves to a complete system with an empty missing list
 *  - no kit falls back to the brief answers, honestly listing what's absent
 *  - the member's font-pair pick is honored (not just pair 1)
 *  - a profile photo is NEVER silently the logo — it surfaces only as a
 *    flagged candidate and 'logo' stays missing
 *  - brief answers beat kit save-backs for imageryStyle / avoidList
 *  - palette fallback records the brief's colorScheme text UNPARSED and
 *    still flags palette missing (no invented hexes)
 *  - the brand-record DTO round-trips imageryStyle / avoidList and
 *    drops garbage types
 *  - the generate brief schema carries the new answers (and old
 *    requests without them parse exactly as before)
 *  - the resolver never throws, whatever garbage it is handed
 */
import { describe, it, expect } from "vitest";
import {
  resolveDesignSystem,
  summarizeDesignSystem,
} from "../../lib/website-builder-design-system";
import {
  blankBrandKit,
  brandKitDto,
  mergeGeneratedKit,
  type StoredBrandKit,
} from "../../lib/brand-record";
import { generateSchema } from "../generate/website-builder";

const FULL_KIT: StoredBrandKit = {
  brandName: "Nova Reign",
  vibe: "royal, cinematic",
  industry: "music",
  colors: [
    { hex: "#D4AF37", name: "Royal Gold", role: "primary" },
    { hex: "#7A1FA2", name: "Velvet Purple", role: "secondary" },
    { hex: "#F5D67B", name: "Crown Light", role: "accent" },
    { hex: "#8A7B5C", name: "Old Bronze", role: "neutral" },
    { hex: "#0B0B0F", name: "Midnight", role: "background" },
    { hex: "#FFFFFF", name: "Extra White", role: "extra" },
  ],
  fonts: [
    { heading: "Cinzel", body: "Inter", usage: "Default" },
    { heading: "Playfair Display", body: "Source Sans", usage: "Editorial" },
    { heading: "Bebas Neue", body: "Space Grotesk", usage: "Posters" },
  ],
  logoPrompt: "a crown",
  taglines: ["First tagline.", "Crowned in gold."],
  selectedTagline: "Crowned in gold.",
  logoUrl: "https://cdn.example.com/nova/logo.png",
  bioLines: ["Atlanta-born. Crown-wearing."],
  pressFacts: ["Sold out The Loft in 2025"],
  imageryStyle: "photo-forward, real artwork only",
  avoidList: "no stock photos",
  generatedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function seedWith(kit: StoredBrandKit | null, avatarUrl: string | null = null) {
  return {
    profile: {
      displayName: "Nova Reign",
      bio: "",
      vertical: "music",
      avatarUrl,
      bannerUrl: null,
      socialLinks: {},
    },
    brandKit: kit,
    songs: [],
    videos: [],
    products: [],
    shows: [],
  };
}

describe("resolveDesignSystem — full kit", () => {
  it("resolves a complete system with an empty missing list", () => {
    const { system, missing } = resolveDesignSystem({
      seed: seedWith(FULL_KIT, "https://cdn.example.com/nova/avatar.jpg"),
      brief: { layoutDensity: "balanced" },
    });
    expect(missing).toEqual([]);
    /* Palette is capped at the kit's first 5 colors, shapes preserved. */
    expect(system.palette).toHaveLength(5);
    expect(system.palette[0]).toEqual({ hex: "#D4AF37", name: "Royal Gold", role: "primary" });
    expect(system.paletteNote).toBeNull();
    expect(system.typography).toEqual({
      heading: "Cinzel",
      body: "Inter",
      usage: "Default",
      fontPairIndex: 0,
    });
    /* The kit logo is the logo — the avatar is not even a candidate. */
    expect(system.logo).toEqual({ url: "https://cdn.example.com/nova/logo.png", source: "kit" });
    expect(system.logoCandidate).toBeNull();
    expect(system.brandName).toBe("Nova Reign");
    expect(system.tagline).toBe("Crowned in gold.");
    expect(system.voice).toEqual({
      vibe: "royal, cinematic",
      bioLines: ["Atlanta-born. Crown-wearing."],
      source: "kit",
    });
    expect(system.imageryStyle).toBe("photo-forward, real artwork only");
    expect(system.avoidList).toBe("no stock photos");
    expect(system.layoutDensity).toBe("balanced");
  });

  it("falls back to the first tagline when none was selected", () => {
    const kit = { ...FULL_KIT, selectedTagline: null };
    const { system } = resolveDesignSystem({ seed: seedWith(kit), brief: { layoutDensity: "big-hero" } });
    expect(system.tagline).toBe("First tagline.");
  });

  it("summarizeDesignSystem reports palette count, font pair names, logo presence", () => {
    const { system } = resolveDesignSystem({
      seed: seedWith(FULL_KIT),
      brief: { layoutDensity: "compact" },
    });
    const summary = summarizeDesignSystem(system);
    expect(summary.paletteCount).toBe(5);
    expect(summary.fontPair).toBe("Cinzel / Inter");
    expect(summary.logoPresent).toBe(true);
    expect(summary.logoCandidatePresent).toBe(false);
    expect(summary.brandName).toBe("Nova Reign");
    expect(summary.layoutDensity).toBe("compact");
    expect(summary.label).toBe("5 colors · Cinzel / Inter · logo present");
  });
});

describe("resolveDesignSystem — font pair pick", () => {
  it("honors fontPairIndex: pair 2 (index 1) and pair 3 (index 2) are used when picked", () => {
    const pair2 = resolveDesignSystem({
      seed: seedWith(FULL_KIT),
      brief: { fontPairIndex: 1, layoutDensity: "balanced" },
    });
    expect(pair2.system.typography).toEqual({
      heading: "Playfair Display",
      body: "Source Sans",
      usage: "Editorial",
      fontPairIndex: 1,
    });
    const pair3 = resolveDesignSystem({
      seed: seedWith(FULL_KIT),
      brief: { fontPairIndex: 2, layoutDensity: "balanced" },
    });
    expect(pair3.system.typography?.heading).toBe("Bebas Neue");
    expect(pair3.system.typography?.fontPairIndex).toBe(2);
  });

  it("an out-of-range pick falls back to pair 1 and says so in the index", () => {
    const { system } = resolveDesignSystem({
      seed: seedWith(FULL_KIT),
      brief: { fontPairIndex: 9, layoutDensity: "balanced" },
    });
    expect(system.typography?.heading).toBe("Cinzel");
    expect(system.typography?.fontPairIndex).toBe(0);
  });
});

describe("resolveDesignSystem — no kit: brief fallbacks + honest missing", () => {
  it("uses brief answers, records colorScheme as an unparsed note, and lists the rest missing", () => {
    const { system, missing } = resolveDesignSystem({
      seed: seedWith(null),
      brief: {
        businessName: "Typed Name",
        style: "warm and loud",
        colorScheme: "sunset oranges and deep teal",
        imageryStyle: "illustration-led",
        avoidList: "no purple gradients, no autoplay",
        layoutDensity: "compact",
      },
    });
    /* No hex was invented from the prose — palette is empty + missing,
       the text survives verbatim as a note. */
    expect(system.palette).toEqual([]);
    expect(system.paletteNote).toBe("sunset oranges and deep teal");
    expect(system.brandName).toBe("Typed Name");
    expect(system.voice).toEqual({ vibe: "warm and loud", bioLines: [], source: "brief" });
    expect(system.imageryStyle).toBe("illustration-led");
    expect(system.avoidList).toBe("no purple gradients, no autoplay");
    expect(system.layoutDensity).toBe("compact");
    expect(missing).toEqual(["palette", "typography", "logo"]);
  });

  it("an empty everything resolves to the full honest missing list — layoutDensity has no default", () => {
    const { system, missing } = resolveDesignSystem({ seed: seedWith(null), brief: {} });
    expect(system.palette).toEqual([]);
    expect(system.paletteNote).toBeNull();
    expect(system.typography).toBeNull();
    expect(system.logo).toBeNull();
    expect(system.logoCandidate).toBeNull();
    expect(system.brandName).toBeNull();
    expect(system.voice).toBeNull();
    expect(system.imageryStyle).toBeNull();
    expect(system.avoidList).toBeNull();
    expect(system.layoutDensity).toBeNull();
    expect(missing).toEqual([
      "palette",
      "typography",
      "logo",
      "brandName",
      "voice",
      "imageryStyle",
      "avoidList",
      "layoutDensity",
    ]);
    const summary = summarizeDesignSystem(system);
    expect(summary).toMatchObject({ paletteCount: 0, fontPair: null, logoPresent: false });
    expect(summary.label).toBe("0 colors · no font pair · no logo");
  });

  it("an invalid layoutDensity string is missing, never coerced to a default", () => {
    const { system, missing } = resolveDesignSystem({
      seed: seedWith(null),
      brief: { layoutDensity: " sprawling " },
    });
    expect(system.layoutDensity).toBeNull();
    expect(missing).toContain("layoutDensity");
  });
});

describe("resolveDesignSystem — the avatar is never silently the logo", () => {
  it("exposes the profile photo only as a needsConfirmation candidate; logo stays missing", () => {
    const kitNoLogo = { ...FULL_KIT, logoUrl: null };
    const { system, missing } = resolveDesignSystem({
      seed: seedWith(kitNoLogo, "https://cdn.example.com/nova/avatar.jpg"),
      brief: { layoutDensity: "balanced" },
    });
    expect(system.logo).toBeNull();
    expect(system.logoCandidate).toEqual({
      url: "https://cdn.example.com/nova/avatar.jpg",
      source: "profile-avatar",
      label: "profile photo",
      needsConfirmation: true,
    });
    expect(missing).toContain("logo");
    const summary = summarizeDesignSystem(system);
    expect(summary.logoPresent).toBe(false);
    expect(summary.logoCandidatePresent).toBe(true);
  });
});

describe("resolveDesignSystem — brief-over-kit precedence", () => {
  it("brief imageryStyle / avoidList beat the kit save-back fields; kit fields serve when the brief is silent", () => {
    const briefWins = resolveDesignSystem({
      seed: seedWith(FULL_KIT),
      brief: {
        imageryStyle: "minimal, lots of empty space",
        avoidList: "no gradients at all",
        layoutDensity: "balanced",
      },
    });
    expect(briefWins.system.imageryStyle).toBe("minimal, lots of empty space");
    expect(briefWins.system.avoidList).toBe("no gradients at all");

    const kitServes = resolveDesignSystem({
      seed: seedWith(FULL_KIT),
      brief: { layoutDensity: "balanced" },
    });
    expect(kitServes.system.imageryStyle).toBe("photo-forward, real artwork only");
    expect(kitServes.system.avoidList).toBe("no stock photos");
  });

  it("accepts the kit/profile directly without a seed wrapper", () => {
    const { system, missing } = resolveDesignSystem({
      brandKit: FULL_KIT,
      profile: { avatarUrl: null },
      brief: { layoutDensity: "big-hero" },
    });
    expect(missing).toEqual([]);
    expect(system.brandName).toBe("Nova Reign");
  });
});

describe("resolveDesignSystem — never throws", () => {
  it("garbage inputs degrade to an all-missing system", () => {
    const garbage: unknown[] = [
      null,
      undefined,
      42,
      "nope",
      {},
      { seed: null, brief: null },
      { seed: { profile: null, brandKit: { colors: "x", fonts: 7, taglines: {} } }, brief: { fontPairIndex: -3 } },
      { brandKit: { colors: [null, { hex: 5 }], fonts: [null] } },
    ];
    for (const g of garbage) {
      const { system, missing } = resolveDesignSystem(g as never);
      expect(system.palette).toEqual([]);
      expect(system.logo).toBeNull();
      expect(missing).toContain("palette");
      expect(missing).toContain("layoutDensity");
    }
    const empty = resolveDesignSystem(null as never);
    expect(empty.missing).toHaveLength(8);
  });
});

describe("brand-record DTO — imageryStyle / avoidList save-back fields", () => {
  const RAW_KIT = {
    brandName: "Nova Reign",
    vibe: "royal",
    colors: [{ hex: "#D4AF37", name: "Royal Gold", role: "primary" }],
    fonts: [{ heading: "Cinzel", body: "Inter", usage: "Default" }],
    logoPrompt: "a crown",
    taglines: ["Crowned in gold."],
    imageryStyle: "photo-forward",
    avoidList: "no purple gradients",
  };

  it("round-trips the two new fields through normalize → serialize → normalize", () => {
    const dto = brandKitDto(RAW_KIT);
    expect(dto?.imageryStyle).toBe("photo-forward");
    expect(dto?.avoidList).toBe("no purple gradients");
    const stored = JSON.parse(JSON.stringify(dto)) as unknown;
    const again = brandKitDto(stored);
    expect(again?.imageryStyle).toBe("photo-forward");
    expect(again?.avoidList).toBe("no purple gradients");
  });

  it("absent fields normalize to null; garbage types are dropped, never carried", () => {
    const absent = brandKitDto({ ...RAW_KIT, imageryStyle: undefined, avoidList: undefined });
    expect(absent?.imageryStyle).toBeNull();
    expect(absent?.avoidList).toBeNull();

    const garbage = brandKitDto({ ...RAW_KIT, imageryStyle: 42, avoidList: { nope: true } });
    expect(garbage?.imageryStyle).toBeNull();
    expect(garbage?.avoidList).toBeNull();

    const blankish = brandKitDto({ ...RAW_KIT, imageryStyle: "   ", avoidList: "" });
    expect(blankish?.imageryStyle).toBeNull();
    expect(blankish?.avoidList).toBeNull();
  });

  it("blank kits start with the fields null and a regeneration preserves them", () => {
    const blank = blankBrandKit("2026-01-01T00:00:00.000Z");
    expect(blank.imageryStyle).toBeNull();
    expect(blank.avoidList).toBeNull();

    const existing = brandKitDto(RAW_KIT);
    const merged = mergeGeneratedKit(
      existing,
      { brandName: "Nova Reign", vibe: "royal" },
      { colors: [], fonts: [], logoPrompt: "new prompt", taglines: [] },
      "2026-02-01T00:00:00.000Z",
    );
    expect(merged.imageryStyle).toBe("photo-forward");
    expect(merged.avoidList).toBe("no purple gradients");
  });
});

describe("generate brief schema — brand-system answers", () => {
  const BASE = {
    template: "artist-site" as const,
    businessName: "Nova Reign",
    description: "Homepage for my music — latest single up front, videos, store, and shows.",
  };

  it("carries avoidList, imageryStyle, layoutDensity and fontPairIndex when answered", () => {
    const parsed = generateSchema.parse({
      ...BASE,
      avoidList: "no purple gradients",
      imageryStyle: "photo-forward",
      layoutDensity: "big-hero",
      fontPairIndex: 2,
    });
    expect(parsed.avoidList).toBe("no purple gradients");
    expect(parsed.imageryStyle).toBe("photo-forward");
    expect(parsed.layoutDensity).toBe("big-hero");
    expect(parsed.fontPairIndex).toBe(2);
  });

  it("a request without the answers parses exactly as before (all optional)", () => {
    const parsed = generateSchema.parse(BASE);
    expect(parsed.avoidList).toBeUndefined();
    expect(parsed.imageryStyle).toBeUndefined();
    expect(parsed.layoutDensity).toBeUndefined();
    expect(parsed.fontPairIndex).toBeUndefined();
    expect(parsed.style).toBe("");
    expect(parsed.colorScheme).toBe("");
  });

  it("rejects an unknown density and a negative or fractional font pick", () => {
    expect(generateSchema.safeParse({ ...BASE, layoutDensity: "sprawling" }).success).toBe(false);
    expect(generateSchema.safeParse({ ...BASE, fontPairIndex: -1 }).success).toBe(false);
    expect(generateSchema.safeParse({ ...BASE, fontPairIndex: 1.5 }).success).toBe(false);
  });
});
