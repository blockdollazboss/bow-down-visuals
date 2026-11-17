/**
 * dark-lock-preview-surfaces.test.ts — Stack 20, item 3.
 *
 * Four preview surfaces are dark BY DESIGN — video-frame simulations
 * whose white/gold caption ink is authored against black — but they
 * carried no data-dark-lock, so the light theme's global class remap
 * (index.css) repainted their bg-black/60–80 grounds cream and washed
 * the previews out. The fix applies the tree's existing dark-lock
 * treatment (the ClipSequencePlayer / PhotoLightbox /
 * CaptionTemplatesSection pattern): the surface element carries
 * data-dark-lock, and the remap's :not([data-dark-lock]) /
 * :not([data-dark-lock] *) guards exempt it and everything inside it.
 *
 * These pins hold each surface's lock AND the scope discipline:
 * neighbouring non-preview bg-black surfaces (form inputs, transcript
 * lists, theme-branched party controls) stay unlocked and remappable.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const captionStyler = read("../wave8/CaptionStyler.tsx");
const motionGraphics = read("../editor/sections/MotionGraphicsSection.tsx");
const captionSuite = read("../editor/sections/AiCaptionSuite.tsx");
const party = read("../../pages/party.tsx");
const indexCss = read("../../index.css");

describe("the mechanism itself stays in index.css", () => {
  it("the light remap still exempts dark-locked subtrees", () => {
    expect(indexCss).toContain(":not([data-dark-lock]):not([data-dark-lock] *)");
    expect(indexCss).toContain(".bg-black\\/60:not([data-dark-lock])");
    expect(indexCss).toContain(".bg-black\\/80:not([data-dark-lock])");
  });
});

describe("CaptionStyler — the styler root is the locked surface", () => {
  it("root carries data-dark-lock on its bg-black/60 card", () => {
    expect(captionStyler).toContain(
      '<div id="caption-styler" data-dark-lock className="mt-10 rounded-2xl border border-primary/25 bg-black/60 p-5 md:p-6">',
    );
  });

  it("the cited preview boxes sit inside the locked root (descendants inherit the exemption)", () => {
    const lock = captionStyler.indexOf('id="caption-styler" data-dark-lock');
    expect(lock).toBeGreaterThan(-1);
    /* Preset mini-previews (bg-black/80) and the result preview panel
       (bg-black/80 over a bg-black/60 stage) render after the root opens. */
    expect(captionStyler.indexOf("bg-black/80 border border-white/10 flex items-center justify-center")).toBeGreaterThan(lock);
    expect(captionStyler.indexOf("rounded-2xl bg-black/80 border border-white/10 p-4")).toBeGreaterThan(lock);
    expect(captionStyler.indexOf("rounded-xl bg-black/60")).toBeGreaterThan(lock);
  });
});

describe("MotionGraphicsSection — tiles and their stage frame are locked", () => {
  it("every TemplatePreview tile root (all 7 preview kinds) carries data-dark-lock", () => {
    const tiles = motionGraphics.match(/<div data-dark-lock className="w-full h-full[^"]*bg-black\/80/g) ?? [];
    expect(tiles).toHaveLength(7);
  });

  it("the live-preview stage frame is locked with its tiles", () => {
    expect(motionGraphics).toContain(
      '<div data-dark-lock className="rounded-lg overflow-hidden border border-white/10 aspect-video bg-black">',
    );
  });

  it("the customizer's form inputs stay unlocked (they are controls, not previews)", () => {
    expect(motionGraphics).toContain(
      'className="w-full rounded-lg border border-white/10 bg-black/60 px-3 py-2 text-sm text-white',
    );
    expect(motionGraphics).not.toContain("data-dark-lock className=\"w-full rounded-lg");
  });
});

describe("AiCaptionSuite — the live style-preview frame is locked", () => {
  it("the video preview frame carries data-dark-lock on its bg-black surface", () => {
    expect(captionSuite).toContain(
      '<div data-dark-lock className="relative rounded-xl overflow-hidden border border-white/10 bg-black max-w-md">',
    );
  });

  it("the caption chips render inside the locked frame", () => {
    const lock = captionSuite.indexOf("data-dark-lock className=\"relative rounded-xl");
    expect(lock).toBeGreaterThan(-1);
    /* The end-card chip (bg-black/70) and the word-by-word style class
       (bg-black/80 in PREVIEW_STYLE_CLASS) paint on elements inside it. */
    expect(captionSuite.indexOf('bg-black/70 px-4 py-1.5 rounded-xl')).toBeGreaterThan(lock);
    expect(captionSuite).toContain('"word-by-word": "font-black text-white text-xl md:text-2xl bg-black/80 px-3 py-1 rounded-lg"');
  });

  it("exactly one dark-lock attribute in the suite — transcript lists stay unlocked", () => {
    expect(captionSuite.match(/data-dark-lock className/g) ?? []).toHaveLength(1);
    expect(captionSuite).toContain("bg-black/30 p-3");
  });
});

describe("party CategoryIntro — the category scrim is locked", () => {
  it("the scrim root carries data-dark-lock on its bg-black/45 surface", () => {
    const start = party.indexOf("function CategoryIntro");
    const end = party.indexOf("function CrownJewels");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const intro = party.slice(start, end);
    expect(intro).toContain("data-dark-lock");
    expect(intro).toContain("bg-black/45");
    expect(intro).toContain("text-[#f0d878]");
  });

  it("exactly one dark-lock in party.tsx — the theme-branched controls stay branched", () => {
    expect(party.match(/data-dark-lock/g) ?? []).toHaveLength(1);
  });
});
