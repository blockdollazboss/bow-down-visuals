/**
 * Choose Artist — the bottom name strip must reach EVERY featured card,
 * including the shark/default card (a vault with no reference photo,
 * which renders the Shark King placeholder instead).
 *
 * The defect (spotlight-card goal, still open at the Stack 20 tip
 * 5dd2a262c): the shark/default card's bottom name strip went missing
 * while photo vault cards kept theirs. From the code, the featured
 * strip itself is unconditional — the weak points were all in the
 * shark card's own layer stack:
 *
 *   1. The no-photo shark placeholder layer was the ONLY full-card
 *      layer with no z-index (wash, video and both scrims all sit at
 *      zIndex 1; the strip at 2). Its paint order against the strip
 *      rested on DOM order alone instead of the explicit stack every
 *      other layer uses.
 *   2. The strip's gradient only reached full darkness at the very
 *      bottom edge (transparent → 0.82 black at 100%), so at the
 *      name's own line the backing was still mostly transparent. On a
 *      photo card the photo itself backs the name; on the light
 *      theme's ivory-repainted shark card (index.css repaints
 *      [data-spot-slot] cards without a photo to white/ivory) over the
 *      pale 0.3-opacity placeholder, the gold name washed out — a
 *      strip that reads as missing.
 *
 * These pins hold the fixed shape in source, like the sibling
 * choose-artist pins (the FE suite runs in node, no DOM): the shark
 * layer is pinned into the explicit stack, the strip sits above every
 * full-card layer, its gradient carries real darkness at the name
 * line, and the strip renders the name with no photo/video condition
 * anywhere between the featured map and the strip.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const page = read("./choose-artist.tsx");

const featuredAt = page.indexOf("{featuredVaults.map((vault, index) => {");
const stripAt = page.indexOf("{/* Bottom name strip");
const featured = page.slice(featuredAt, page.indexOf("{remainingVaults.length > 0", featuredAt));
const strip = page.slice(stripAt, page.indexOf("{/* Theme border glow on selected */", stripAt));
const sharkAt = page.indexOf("{!vault.reference_image_url && (", featuredAt);
const sharkLayer = page.slice(sharkAt, page.indexOf("{/* VIP rank badge */", sharkAt));

describe("the shark/default layer is pinned into the explicit stack", () => {
  it("the featured map and the shark layer exist", () => {
    expect(featuredAt).toBeGreaterThan(-1);
    expect(sharkAt).toBeGreaterThan(featuredAt);
  });

  it("the no-photo shark placeholder carries zIndex 1, like the wash, video and scrims", () => {
    expect(sharkLayer).toContain("zIndex: 1");
    expect(sharkLayer).toContain("placeholderShark");
  });

  it("the shark layer never intercepts the card's own pointer handlers", () => {
    expect(sharkLayer).toContain('pointerEvents: "none"');
  });
});

describe("the name strip paints above every full-card layer", () => {
  it("the strip exists inside the featured map", () => {
    expect(stripAt).toBeGreaterThan(featuredAt);
    expect(featured).toContain("Bottom name strip");
  });

  it("the strip sits at zIndex 3 — above the zIndex 1 layers and the zIndex 2 focus corners", () => {
    expect(strip).toContain("zIndex: 3");
    expect(featured).toContain("zIndex: 1");
    expect(featured).toContain("zIndex: 2");
  });

  it("the gradient carries real darkness at the name's own line, not only at the bottom edge", () => {
    expect(strip).toContain("rgba(0,0,0,0.55) 55%");
    expect(strip).toContain("rgba(0,0,0,0.88) 100%");
    expect(strip).not.toContain("rgba(0,0,0,0.82) 100%");
  });
});

describe("the strip is unconditional — no media condition can drop it", () => {
  it("the strip renders the vault's name", () => {
    expect(strip).toContain(">{vault.artist_name}</p>");
  });

  it("no photo/video gate opens between the featured map and the strip", () => {
    const between = page.slice(featuredAt, stripAt);
    /* The only media gates allowed before the strip are the layer
       renders themselves (video, scrims, shark placeholder) — the
       strip must never be nested inside one of them. It is a direct
       sibling: the strip block starts at the same JSX depth as the
       layer blocks, right after the focus corners. */
    const cornersAt = between.lastIndexOf("Viewfinder focus corners");
    expect(cornersAt).toBeGreaterThan(-1);
    const afterCorners = between.slice(cornersAt);
    expect(afterCorners).not.toContain("vault.reference_image_url &&");
    expect(afterCorners).not.toContain("vault.reference_video_url &&");
    expect(afterCorners).not.toContain("{!vault.reference_image_url && (");
  });

  it("the shark placeholder is gated on no-photo only — it never replaces the strip", () => {
    expect(sharkLayer).not.toContain("artist_name");
    expect(sharkLayer).not.toContain("Bottom name strip");
  });
});
