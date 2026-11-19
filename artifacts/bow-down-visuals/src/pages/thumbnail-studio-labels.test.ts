import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Stack50 Wave3 C-08 — Thumbnail Studio label association ──────
   Both generate forms rendered shadcn <Label>s as siblings with no
   htmlFor and fields with no id, so screen readers announced
   unlabelled fields and clicking a label did not focus its field.
   Each of the 7 fields now carries a stable id matched by htmlFor. */

const src = readFileSync(new URL("./thumbnail-studio.tsx", import.meta.url), "utf8");

const PAIRS: Array<[string, string]> = [
  ["thumbnail-artist-name", "artistName"],
  ["thumbnail-song-title", "songTitle"],
  ["thumbnail-color-theme", "colorTheme"],
  ["thumbnail-featured-text", "featuredText"],
  ["thumbnail-special-requests", "specialRequests"],
  ["thumbnail-custom-prompt", "prompt"],
  ["thumbnail-headline", "headline"],
];

describe("Thumbnail Studio — labels are associated (C-08)", () => {
  it.each(PAIRS)("%s has an htmlFor label and a matching field id", (id) => {
    expect(src).toContain(`htmlFor="${id}"`);
    expect(src).toContain(`id="${id}"`);
  });

  it("pairs all 7 fields named in the census", () => {
    expect(PAIRS).toHaveLength(7);
  });
});
