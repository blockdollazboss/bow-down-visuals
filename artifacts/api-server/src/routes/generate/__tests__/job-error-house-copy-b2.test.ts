/**
 * FIN-D601-B2 pins (D6-01 Tier B, second half + artist-voices cousin).
 *
 * Job stores must hold ONLY house copy: a house-authored throw survives
 * via HouseJobError (lib/job-error, landed by lane FIN-D601-A); every
 * other failure stores the rail's fallback sentence via memberJobError,
 * with the raw error going to the logger only. Shape pins in the
 * stripe-webhook-house-codes / admin-guard-sweep precedent.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");

const CASES: Array<{
  file: string;
  store: string;
  houseThrows: string[];
  plainLeft?: string[];
}> = [
  {
    file: "../repurpose.ts",
    store: 'job.error = memberJobError(err, "Clip cutting failed");',
    houseThrows: ["throw new HouseJobError(`Could not download source video (${resp.status})`)"],
  },
  {
    file: "../stem-splitter.ts",
    store: 'job.error = memberJobError(err, "Stem splitting failed");',
    houseThrows: [
      'throw new HouseJobError("Could not probe audio duration.")',
    ],
    plainLeft: [
      "throw new Error(`Stem download failed (${res.status})`)",
      'throw new Error("Stem download returned no body")',
    ],
  },
  {
    file: "../streamer-clips.ts",
    store: 'job.error = memberJobError(err, "Clip cutting failed");',
    houseThrows: ["throw new HouseJobError(`Could not download source video (${resp.status})`)"],
    plainLeft: ['throw new Error("streamer-clips cut job has no persisted worker input")'],
  },
  {
    file: "../upscale.ts",
    store: 'job.error = memberJobError(err, "Upscale failed");',
    houseThrows: ["throw new HouseJobError("],
  },
  {
    file: "../video-translator.ts",
    store: 'job.error = memberJobError(err, "Translation failed");',
    houseThrows: [
      'throw new HouseJobError("No speech detected in this video — nothing to translate.")',
      "throw new HouseJobError(job.outputs[0]?.error ?? \"Translation failed for all languages.\")",
    ],
    plainLeft: ["throw new Error(`Unsupported language: ${targetCode}`)"],
  },
  {
    file: "../vocal-polish.ts",
    store: 'job.error = memberJobError(err, "Vocal polish failed");',
    houseThrows: [
      'throw new HouseJobError("Source audio exceeds the 50 MB limit")',
      'throw new HouseJobError("Source audio is empty or exceeds the 50 MB limit")',
    ],
  },
  {
    file: "../vocal-removal.ts",
    store: 'job.error = memberJobError(err, "Vocal removal failed");',
    houseThrows: [],
  },
  {
    file: "../vocal-tune.ts",
    store: 'job.error = memberJobError(err, "Vocal tuning failed");',
    houseThrows: [],
  },
  {
    file: "../watermark-removal.ts",
    store: 'job.error = memberJobError(err, "Watermark removal failed");',
    houseThrows: ["throw new HouseJobError(\"Could not read this video's dimensions"],
  },
];

describe("D6-01 Tier B2 job stores hold house copy only", () => {
  for (const c of CASES) {
    describe(c.file, () => {
      const src = read(c.file);
      it("stores via memberJobError with the rail fallback", () => {
        expect(src).toContain(c.store);
      });
      it("does not store the raw err.message in the job store", () => {
        expect(src).not.toMatch(/job\.error = err instanceof Error \? err\.message/);
      });
      for (const h of c.houseThrows) {
        it(`converts house throw: ${h.slice(0, 60)}`, () => {
          expect(src).toContain(h);
        });
      }
      for (const p of c.plainLeft ?? []) {
        it(`leaves plain throw: ${p.slice(0, 60)}`, () => {
          expect(src).toContain(p);
        });
      }
    });
  }

  it("repurpose thumbnail job is a pure fallback store", () => {
    expect(read("../repurpose.ts")).toContain(
      'job.error = memberJobError(err, "Thumbnail generation failed");',
    );
  });

  it("video-translator per-language store is mapped, not raw", () => {
    const src = read("../video-translator.ts");
    expect(src).toContain(
      "output.error = memberJobError(langErr, `Failed to dub ${languageLabel(langCode)}`);",
    );
    expect(src).not.toMatch(/output\.error =\s*langErr instanceof Error/);
  });

  it("artist-voices cousin preserves message only for numeric-status errors", () => {
    const src = read("../../artist-voices.ts");
    expect(src).toContain('const hasHouseStatus = typeof err?.status === "number";');
    expect(src).toContain("res.status(hasHouseStatus ? err.status : 500)");
    expect(src).toContain('"Could not build a voice from this song. Please try again."');
    expect(src).not.toContain("err?.message ??");
  });
});
