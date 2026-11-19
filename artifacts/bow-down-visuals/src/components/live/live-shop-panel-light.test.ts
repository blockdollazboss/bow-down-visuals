import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Stack50 Wave3 C-13 — LiveShopPanel light-theme fall-through ──
   LiveShopPanel has no isLight branch and no data-dark-lock, so in
   light theme its copy depends entirely on the index.css .light
   ladders. Two classes it uses had no rung — text-red-100/60 (error
   sub-copy) and text-amber-100/85 (notice copy) — and rendered at
   their pale dark-theme values on ivory. The fix adds the two
   missing stepped rungs to index.css ONLY, modelled on the sibling
   text-green-100/85 rung; the component and dark theme are untouched. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const panel = read("./LiveShopPanel.tsx");
const css = read("../../index.css");

describe("LiveShopPanel — light ladder rungs (C-13)", () => {
  it("the panel still uses the two pale classes (no component change)", () => {
    expect(panel).toContain("text-red-100/60");
    expect(panel).toContain("text-amber-100/85");
  });

  it("the amber-100/85 rung deepens to antique gold, stepped between /90 and /80", () => {
    expect(css).toContain(
      ".light .text-amber-100\\/85:not([data-dark-lock]):not([data-dark-lock] *) { color: rgb(138 107 31 / 0.9); }",
    );
    expect(css).toContain(
      ".light .text-amber-100\\/90:not([data-dark-lock]):not([data-dark-lock] *) { color: rgb(138 107 31 / 0.92); }",
    );
    expect(css).toContain(
      ".light .text-amber-100\\/80:not([data-dark-lock]):not([data-dark-lock] *) { color: rgb(138 107 31 / 0.88); }",
    );
  });

  it("the red-100/60 rung deepens to the red 700 step, stepped below /80", () => {
    expect(css).toContain(
      ".light .text-red-100\\/60:not([data-dark-lock]):not([data-dark-lock] *) { color: rgb(185 28 28 / 0.78); }",
    );
    expect(css).toContain(
      ".light .text-red-100\\/80:not([data-dark-lock]):not([data-dark-lock] *) { color: rgb(185 28 28 / 0.88); }",
    );
  });

  it("the model sibling rung (green-100/85) is unchanged and dark theme is untouched", () => {
    expect(css).toContain(
      ".light .text-green-100\\/85:not([data-dark-lock]):not([data-dark-lock] *) { color: rgb(21 128 61 / 0.9); }",
    );
    /* Both new rules are .light-scoped only — every occurrence of the
       class selector is the .light-scoped rung, no unscoped rule exists. */
    const count = (needle: string) => css.split(needle).length - 1;
    expect(count(".text-amber-100\\/85")).toBe(count(".light .text-amber-100\\/85"));
    expect(count(".text-red-100\\/60")).toBe(count(".light .text-red-100\\/60"));
  });
});
