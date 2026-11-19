import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Stack50 Wave3 C-09 — Press Release Panel label association ───
   The whole form rendered <label>s with no htmlFor above fields with
   no id, and the per-fact remove button was icon-only with an empty
   accessible name. All 9 labels now pair with field ids and the
   remove-fact button is named. */

const src = readFileSync(new URL("./PressReleasePanel.tsx", import.meta.url), "utf8");

const IDS = [
  "press-release-announcement-type",
  "press-release-artist-name",
  "press-release-topic",
  "press-release-quote",
  "press-release-contact-name",
  "press-release-contact-email",
  "press-release-contact-phone",
  "press-release-dateline-city",
];

describe("PressReleasePanel — labels are associated (C-09)", () => {
  it.each(IDS)("%s has an htmlFor label and a matching field id", (id) => {
    expect(src).toContain(`htmlFor="${id}"`);
    expect(src).toContain(`id="${id}"`);
  });

  it("the Key Facts label points at the first fact input (dynamic ids)", () => {
    expect(src).toContain('htmlFor="press-release-fact-0"');
    expect(src).toContain("id={`press-release-fact-${i}`}");
  });

  it("the icon-only remove-fact button has an accessible name", () => {
    expect(src).toContain('aria-label="Remove fact"');
  });
});
