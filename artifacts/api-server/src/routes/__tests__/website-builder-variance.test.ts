/**
 * Builder brand-system STEP 8 — the VARIANCE TEST PACK
 * (brand-system-scope.md §4 "The variance test" + §5 step 8).
 *
 * The whole idea of the brand system is that two members with two
 * different brands, building from the SAME template + brief shape,
 * get two different sites. This pack proves the two banked levels:
 *
 *  - PROMPT LEVEL: two fixture members with disjoint brands resolve
 *    to disjoint design systems, and the DESIGN SYSTEM blocks
 *    rendered for the model carry disjoint token sets — A's palette
 *    hexes and font names appear in A's block and NOWHERE in B's
 *    (and vice versa); A builds with its logo, B builds with the
 *    honest no-logo / text-wordmark path.
 *  - CHECKER LEVEL: ONE concrete output built for Fixture A passes
 *    the brand checker against A's system and FAILS against B's
 *    system, with violations naming the palette and font mismatches.
 *    The same output being on-brand for A and off-brand for B is the
 *    cross-fixture discrimination proof: a pass means something.
 *
 * The LIVE level is explicitly NOT part of this pack: two real
 * builds from two test accounts on the settled staging site, judged
 * from a screenshot pair by eye. It needs the paid text model live
 * on staging (staging has no OpenAI key today, per scope §4) and
 * rides the post-push proof pattern with the other owed live
 * proofs. Everything here is pure function level — no DB, no HTTP,
 * no provider calls, no network.
 *
 * Fixture choices, stated honestly:
 *  - There is no FONT_PAIRS constant in the code: a stored kit
 *    carries its own 3 font pairs (lib/brand-record.ts), and the
 *    member's pick rides the brief as fontPairIndex. Both fixtures
 *    use pairs that already appear in the banked suites — Fixture A
 *    picks index 1, Playfair Display / Source Sans (the design-system
 *    suite's FULL_KIT pair 2, a serif display pair); Fixture B picks
 *    index 2, Quicksand / Nunito (the rounded sans pair the brand-
 *    check suite already discriminates against) — a DIFFERENT index,
 *    and no font name is shared between the two kits at any index.
 *  - Fixture B's no-logo state is the clean one: kit logoUrl is null
 *    AND the profile avatar is absent too (avatarUrl null), so B
 *    resolves with logo null and NO logoCandidate — the wordmark
 *    path with no image URL anywhere near it. (The present-but-
 *    unconfirmed avatar path is already pinned by the step-1 suite.)
 *  - The two briefs are identical except fontPairIndex — the font
 *    pick IS part of the member's brand (§3: "the kit font pair the
 *    member picked"), so it is the one brief field allowed to differ.
 *    The template does not enter resolution at all (the skeleton is
 *    step 3's layer); both fixtures stand for the same Artist Site
 *    brief shape.
 */
import { describe, it, expect } from "vitest";
import {
  resolveDesignSystem,
  buildDesignSystemContext,
  summarizeDesignSystem,
  type ResolvedDesignSystem,
} from "../../lib/website-builder-design-system";
import { checkBrandCompliance } from "../../lib/website-builder-brand-check";
import type { StoredBrandKit } from "../../lib/brand-record";

/* ─── Fixture A — crimson / black, serif display pair, logo present ── */

const LOGO_A = "https://cdn.example.com/crimson-hollow/logo.png";

const KIT_A: StoredBrandKit = {
  brandName: "Crimson Hollow",
  vibe: "dark, theatrical, crimson-soaked",
  industry: "music",
  colors: [
    { hex: "#8B0000", name: "Crimson Depths", role: "primary" },
    { hex: "#0A0A0A", name: "Stage Black", role: "background" },
    { hex: "#D7263D", name: "Signal Crimson", role: "accent" },
    { hex: "#5C0A0A", name: "Maroon Shadow", role: "surface" },
    { hex: "#B3122F", name: "Ruby Edge", role: "highlight" },
  ],
  fonts: [
    { heading: "Cinzel", body: "Inter", usage: "Default" },
    { heading: "Playfair Display", body: "Source Sans", usage: "Editorial" },
    { heading: "Bebas Neue", body: "Space Grotesk", usage: "Posters" },
  ],
  logoPrompt: "a crimson stage curtain",
  taglines: ["Songs from the hollow."],
  selectedTagline: "Songs from the hollow.",
  logoUrl: LOGO_A,
  bioLines: ["Crimson Hollow writes songs for the last row."],
  pressFacts: ["Sold out The Basement in 2025"],
  imageryStyle: "photo-forward, real artwork only",
  avoidList: "no stock photos",
  generatedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/* ─── Fixture B — cream / green, rounded sans pair, NO logo ────────── */

const KIT_B: StoredBrandKit = {
  brandName: "Meadow & Pine",
  vibe: "fresh, organic, sunlit",
  industry: "music",
  colors: [
    { hex: "#1E5631", name: "Forest Canopy", role: "primary" },
    { hex: "#F5EFE0", name: "Warm Cream", role: "background" },
    { hex: "#7FB069", name: "Leaf", role: "accent" },
    { hex: "#2F5233", name: "Deep Grove", role: "surface" },
    { hex: "#A7C957", name: "Meadow", role: "highlight" },
  ],
  fonts: [
    { heading: "Montserrat", body: "Open Sans", usage: "Default" },
    { heading: "Poppins", body: "Lato", usage: "Clean" },
    { heading: "Quicksand", body: "Nunito", usage: "Rounded" },
  ],
  logoPrompt: "a pine branch over a meadow",
  taglines: ["Grown, not made."],
  selectedTagline: "Grown, not made.",
  logoUrl: null,
  bioLines: ["Meadow & Pine sing in the open air."],
  pressFacts: ["Played the Harvest Festival in 2025"],
  imageryStyle: "photo-forward, real artwork only",
  avoidList: "no autoplay",
  generatedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function seedWith(kit: StoredBrandKit, avatarUrl: string | null) {
  return {
    profile: {
      displayName: kit.brandName,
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

/* The same brief shape for both fixtures; only the font-pair pick —
   part of the brand itself — differs (A: index 1, B: index 2). */
const resolvedA: ResolvedDesignSystem = resolveDesignSystem({
  seed: seedWith(KIT_A, "https://cdn.example.com/crimson-hollow/avatar.jpg"),
  brief: { layoutDensity: "balanced", fontPairIndex: 1 },
});
const resolvedB: ResolvedDesignSystem = resolveDesignSystem({
  /* B's avatar is absent by choice — see the header comment. */
  seed: seedWith(KIT_B, null),
  brief: { layoutDensity: "balanced", fontPairIndex: 2 },
});

const HEXES_A = KIT_A.colors.map((c) => c.hex);
const HEXES_B = KIT_B.colors.map((c) => c.hex);
const FONTS_A = ["Playfair Display", "Source Sans"];
const FONTS_B = ["Quicksand", "Nunito"];

/* ─── the resolved systems themselves ──────────────────────────────── */

describe("step 8 — variance: the two fixtures resolve to different systems", () => {
  it("both resolve completely except B's honestly missing logo", () => {
    expect(resolvedA.missing).toEqual([]);
    expect(resolvedB.missing).toEqual(["logo"]);
  });

  it("palettes are disjoint hex sets", () => {
    const a = resolvedA.system.palette.map((c) => c.hex.toUpperCase());
    const b = resolvedB.system.palette.map((c) => c.hex.toUpperCase());
    expect(a).toEqual(HEXES_A);
    expect(b).toEqual(HEXES_B);
    expect(a.filter((hex) => b.includes(hex))).toEqual([]);
    expect(resolvedA.system.palette).not.toEqual(resolvedB.system.palette);
  });

  it("typography differs — different pairs at different picked indexes", () => {
    expect(resolvedA.system.typography).toEqual({
      heading: "Playfair Display",
      body: "Source Sans",
      usage: "Editorial",
      fontPairIndex: 1,
    });
    expect(resolvedB.system.typography).toEqual({
      heading: "Quicksand",
      body: "Nunito",
      usage: "Rounded",
      fontPairIndex: 2,
    });
  });

  it("logo presence differs: A's kit logo vs B's nothing — no candidate either", () => {
    expect(resolvedA.system.logo).toEqual({ url: LOGO_A, source: "kit" });
    expect(resolvedA.system.logoCandidate).toBeNull();
    expect(resolvedB.system.logo).toBeNull();
    expect(resolvedB.system.logoCandidate).toBeNull();
  });

  it("the display summaries differ and name each fixture's own brand", () => {
    const sumA = summarizeDesignSystem(resolvedA.system);
    const sumB = summarizeDesignSystem(resolvedB.system);
    expect(sumA.label).toBe("5 colors · Playfair Display / Source Sans · logo present");
    expect(sumB.label).toBe("5 colors · Quicksand / Nunito · no logo");
    expect(sumA.brandName).toBe("Crimson Hollow");
    expect(sumB.brandName).toBe("Meadow & Pine");
  });
});

/* ─── prompt level — disjoint DESIGN SYSTEM blocks ─────────────────── */

describe("step 8 — variance: prompt-level disjointness of the DESIGN SYSTEM blocks", () => {
  const blockA = buildDesignSystemContext(resolvedA);
  const blockB = buildDesignSystemContext(resolvedB);

  it("the blocks are not the same block", () => {
    expect(blockA).not.toBe(blockB);
  });

  it("every A palette hex is a token in A's block and appears NOWHERE in B's block (and vice versa)", () => {
    /* The CSS variable NAMES are shared (--brand-primary in both) —
       that is the token system's grammar, not the brand. The token
       VALUES — the hexes — are the brand, and they are disjoint. */
    for (const hex of HEXES_A) {
      expect(blockA).toContain(hex);
      expect(blockB).not.toContain(hex);
    }
    for (const hex of HEXES_B) {
      expect(blockB).toContain(hex);
      expect(blockA).not.toContain(hex);
    }
    expect(blockA).toContain("--brand-primary: #8B0000");
    expect(blockB).toContain("--brand-primary: #1E5631");
  });

  it("each fixture's font family names appear only in its own block", () => {
    for (const font of FONTS_A) {
      expect(blockA).toContain(font);
      expect(blockB).not.toContain(font);
    }
    for (const font of FONTS_B) {
      expect(blockB).toContain(font);
      expect(blockA).not.toContain(font);
    }
  });

  it("brand names and taglines do not cross blocks either", () => {
    expect(blockA).toContain("Crimson Hollow");
    expect(blockA).toContain("Songs from the hollow.");
    expect(blockB).not.toContain("Crimson Hollow");
    expect(blockB).not.toContain("Songs from the hollow.");
    expect(blockB).toContain("Meadow & Pine");
    expect(blockB).toContain("Grown, not made.");
    expect(blockA).not.toContain("Meadow & Pine");
    expect(blockA).not.toContain("Grown, not made.");
  });

  it("A's block binds the logo as the header image; B's block carries no logo URL and states the wordmark path", () => {
    expect(blockA).toContain(LOGO_A);
    expect(blockA).toContain("use THIS logo image in the header");

    expect(blockB).not.toContain(LOGO_A);
    /* No image URL of any kind is offered to B as a logo: with the
       avatar absent there is no candidate line either. */
    expect(blockB).not.toContain("cdn.example.com");
    expect(blockA).toContain("cdn.example.com");
    expect(blockB).toContain("Logo: NONE resolved");
    expect(blockB).toContain("text wordmark");
    expect(blockB).toContain("logo — no confirmed logo was resolved");
  });
});

/* ─── checker level — one output, on-brand for A, off-brand for B ──── */

/* One concrete site built strictly on Fixture A: A's palette hexes
   only, A's font pair only (generic fallbacks at the end of the
   stacks), A's logo in the header, and none of either fixture's
   avoid-list terms ("stock photos" for A, "autoplay" for B). */
const SITE_FOR_A: Record<string, string> = {
  "index.html": `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><header class="site-header"><img src="${LOGO_A}" alt="Crimson Hollow logo"></header><main><h1>Crimson Hollow</h1><p>Songs from the hollow.</p></main></body></html>`,
  "styles.css": [
    ":root { --brand-primary: #8B0000; --brand-background: #0A0A0A; --brand-accent: #D7263D; --brand-surface: #5C0A0A; --brand-highlight: #B3122F; }",
    "body { background: var(--brand-background); color: #D7263D; font-family: 'Source Sans', sans-serif; }",
    "h1 { font-family: 'Playfair Display', serif; color: #8B0000; }",
    "a { color: #B3122F; } .card { background: #5C0A0A; border-color: #0A0A0A; }",
  ].join("\n"),
  "script.js": "console.log('crimson');",
  "README.md": "# Crimson Hollow site\n",
};

describe("step 8 — variance: checker-level cross-fixture discrimination", () => {
  it("the A-built output passes against A's system — a real, checked pass", () => {
    const r = checkBrandCompliance(SITE_FOR_A, resolvedA.system);
    expect(r).toEqual({ passed: true, checked: true, violations: [] });
  });

  it("the SAME output fails against B's system, with palette violations naming A's hexes", () => {
    const r = checkBrandCompliance(SITE_FOR_A, resolvedB.system);
    expect(r.passed).toBe(false);
    expect(r.checked).toBe(true);
    const colorDetails = r.violations.filter((v) => v.kind === "color").map((v) => v.detail);
    expect(colorDetails.length).toBeGreaterThan(0);
    expect(colorDetails.join(" ")).toContain("#8B0000");
    expect(colorDetails.join(" ")).toContain("#D7263D");
    expect(colorDetails.join(" ")).toContain("#B3122F");
    /* One honest exception, pinned on purpose: #0A0A0A (Stage Black)
       is a true gray (r=g=b), which the checker's derived-neutral
       rule accepts under EVERY palette — black/gray is a neutral,
       not a brand color, so it must NOT be named a violation here. */
    expect(colorDetails.join(" ")).not.toContain("#0A0A0A");
  });

  it("the SAME output fails against B's system on fonts too, naming A's pair against B's", () => {
    const r = checkBrandCompliance(SITE_FOR_A, resolvedB.system);
    const fontDetails = r.violations.filter((v) => v.kind === "font").map((v) => v.detail);
    expect(fontDetails.length).toBeGreaterThan(0);
    expect(fontDetails.join(" ")).toContain("Playfair Display");
    expect(fontDetails.join(" ")).toContain("Source Sans");
    /* The violation names the pair it was checked against — B's. */
    expect(fontDetails.join(" ")).toContain("Quicksand / Nunito");
  });

  it("no logo violation is raised against B — B has no logo to require (the logo rule only binds when a logo exists)", () => {
    const r = checkBrandCompliance(SITE_FOR_A, resolvedB.system);
    expect(r.violations.some((v) => v.kind === "logo")).toBe(false);
    /* And against A the logo rule WAS live and passed: A's summary
       says logo present, and the pass above carried checked=true
       with the logo sitting in the header region. */
    expect(summarizeDesignSystem(resolvedA.system).logoPresent).toBe(true);
  });
});
