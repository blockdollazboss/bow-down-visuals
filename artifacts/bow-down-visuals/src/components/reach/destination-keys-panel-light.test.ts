import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── W2-26 — DestinationKeysPanel light-theme pill contrast ────────
   The live/error status pills paired backgrounds that have NO .light
   rung in index.css (bg-red-600 / bg-red-950) with text colors that DO
   remap dark in light (.text-white → ink, .text-red-300 → mid-red), so
   both pills lost contrast exactly in light theme. The fix branches
   the two pills on useIsLightTheme: dark classes stay byte-identical,
   the light branches use ink the remap tables never touch. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const panel = read("./DestinationKeysPanel.tsx");
const css = read("../../index.css");

describe("DestinationKeysPanel — light pill branches (W2-26)", () => {
  it("branches on the house light-theme hook", () => {
    expect(panel).toContain('import { useIsLightTheme } from "@/hooks/use-is-light-theme"');
    expect(panel).toContain("const isLight = useIsLightTheme();");
  });

  it("keeps the dark live/error pills byte-identical and adds light branches", () => {
    expect(panel).toContain('isLight ? "bg-red-600 text-[#FFFFFF]" : "bg-red-600 text-white"');
    expect(panel).toContain('isLight ? "bg-red-100 text-red-800" : "bg-red-950 text-red-300"');
  });

  it("leaves the pending pill (which has light rungs) untouched", () => {
    expect(panel).toContain('"bg-white/10 text-white/60"');
  });

  it("the light branches rely on classes with no dark-remapping .light rule", () => {
    /* If a future index.css pass adds rungs for these classes, this
       guard fails on purpose: the pill pairs must be re-audited. */
    expect(css).not.toContain(".light .bg-red-600");
    expect(css).not.toContain(".light .bg-red-950");
    expect(css).not.toContain(".light .bg-red-100");
    expect(css).not.toContain(".light .text-red-800");
    /* …while the original defect ingredients stay documented in css: */
    expect(css).toContain(".light .text-white:not([data-dark-lock])");
    expect(css).toContain(".light .text-red-300:not([data-dark-lock])");
  });
});
