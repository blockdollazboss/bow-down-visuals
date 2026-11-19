import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Stack50 Wave3 C-11 — InspoTab label association ──────────────
   Three <Label>s had no htmlFor and their fields no id; the main
   vibe Textarea had no label element at all and the preset-name
   Input was placeholder-only. All five fields are now named. */

const src = readFileSync(new URL("./InspoTab.tsx", import.meta.url), "utf8");

const IDS = ["inspo-artist-name", "inspo-song-title", "inspo-notes"];

describe("InspoTab — labels are associated (C-11)", () => {
  it.each(IDS)("%s has an htmlFor label and a matching field id", (id) => {
    expect(src).toContain(`htmlFor="${id}"`);
    expect(src).toContain(`id="${id}"`);
  });

  it("the main vibe Textarea carries an aria-label", () => {
    expect(src).toContain('aria-label="Playlist links or vibe description"');
  });

  it("the preset-name Input carries an aria-label", () => {
    expect(src).toContain('aria-label="Name this vibe"');
  });
});
