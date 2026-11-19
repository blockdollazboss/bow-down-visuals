/**
 * artist-image-provider-free.test.ts — stack50-wave3 A-15 pins.
 *
 * The Artist Image route's synchronous generation catches forwarded
 * the raw provider error (`res.status(500).json({ error: msg })`,
 * fallbacks naming OpenAI / Ideogram / Nano Banana) straight to the
 * client. Raw provider text now stays in `req.log` only; every
 * user-facing failure on the route is provider-free house copy.
 * Same-class poll/submission forwards in the same file are pinned
 * too (the W2-04 same-class sweep pattern).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(__dirname, "../artist-image.ts"), "utf8");

describe("A-15 artist-image failures are provider-free house copy", () => {
  it("no response forwards the raw caught error message", () => {
    expect(src).not.toContain("res.status(500).json({ error: msg })");
  });

  it("no fallback names a provider", () => {
    expect(src).not.toContain('"OpenAI image generation failed"');
    expect(src).not.toContain('"Ideogram image generation failed"');
    expect(src).not.toContain('"Nano Banana image generation failed"');
    expect(src).not.toContain('"Runway API returned an error"');
    expect(src).not.toContain("Runway rejected this image");
    expect(src).not.toContain("Runway image generation failed with no further details.");
  });

  it("the house failure sentence is what the 500s return", () => {
    expect(src).toContain(
      'res.status(500).json({ error: "Image generation failed — nothing was charged." })',
    );
  });

  it("raw provider text still reaches the server log on the poll path", () => {
    expect(src).toContain("rawFailure },");
  });
});
