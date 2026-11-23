import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Stack50 Wave3 C-10 — HumToSong FieldLabel association ────────
   FieldLabel rendered a shadcn <Label> with no htmlFor, so none of
   the fields under it were programmatically labelled. FieldLabel now
   forwards an htmlFor and the four fields carry matching ids; the
   placeholder-only Extend input gains an aria-label from its own
   visible heading. */

const src = readFileSync(new URL("./HumToSong.tsx", import.meta.url), "utf8");

const IDS = ["hum-song-title", "hum-artist-name", "hum-style-direction", "hum-lyrics"];

describe("HumToSong — FieldLabel actually labels (C-10)", () => {
  it("FieldLabel accepts and forwards htmlFor to the Label", () => {
    expect(src).toContain("htmlFor?: string");
    expect(src).toContain("<Label htmlFor={htmlFor}");
  });

  it.each(IDS)("%s has an htmlFor FieldLabel and a matching field id", (id) => {
    expect(src).toContain(`htmlFor="${id}"`);
    expect(src).toContain(`id="${id}"`);
  });

  it("the Extend input is labelled by its heading text, not placeholder only", () => {
    expect(src).toContain('aria-label={t("humToSong.extendPanelTitle")}');
  });
});
