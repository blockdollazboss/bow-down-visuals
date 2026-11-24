/**
 * W8-A04 pins — direct-response raw-error residuals in three generate
 * routes. Each catch wraps a fetch / exec / storage seam, so err.message
 * is raw seam prose (Node fetch causes, ffmpeg command lines, temp
 * paths); the member response must carry house copy only, with the raw
 * error going to the logger. Shape pins in the
 * job-error-house-copy-b2 precedent.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");

describe("vocal-tune source download (W8-A04)", () => {
  const src = read("../vocal-tune.ts");
  it("answers the house sentence with no interpolated err.message", () => {
    expect(src).toContain('error: "Could not download the source audio."');
    expect(src).not.toContain("Could not download the source audio (${");
    expect(src).toContain('"[vocal-tune] source audio download failed"');
  });
});

describe("song-cover source download (W8-A04)", () => {
  const src = read("../song-cover.ts");
  it("the helper's house throws are typed HouseJobError", () => {
    expect(src).toContain('throw new HouseJobError("Song not found in your library.")');
    expect(src).toContain(
      "throw new HouseJobError(`Could not download the original audio (${r.status}).`)",
    );
    expect(src).toContain(
      "throw new HouseJobError(`Could not download the source audio (${r.status}).`)",
    );
  });
  it("the route catch maps through memberJobError to the house fallback", () => {
    expect(src).toContain(
      'error: memberJobError(err, "Could not load the source song.")',
    );
    expect(src).not.toContain(
      'err instanceof Error ? err.message : "Could not load the source song."',
    );
  });
});

describe("upscale-image generation failure (W8-A04)", () => {
  const src = read("../upscale-image.ts");
  it("the 500 short-circuit carries the house sentence, never err.message", () => {
    expect(src).toContain('error: "Image upscale failed",');
    expect(src).not.toContain(
      'err instanceof Error ? err.message : "Image upscale failed"',
    );
    expect(src).toContain('"[upscale-image] generation failed"');
  });
});
