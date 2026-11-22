/**
 * fin-d601-b1-house-errors.test.ts — Stack 50 Finishing Stack, Lane FIN-D601-B1-R.
 *
 * D6-01 Tier B (first half): member-visible job.error stores must never
 * forward a raw external error. House-authored throws are converted to
 * HouseJobError (message unchanged) and survive via memberJobError;
 * everything else stores the rail's house fallback sentence while the
 * raw error goes to the logger only.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HouseJobError, memberJobError } from "../../../lib/job-error";

const read = (name: string) => readFileSync(join(__dirname, "..", name), "utf8");

const audioCleanup = read("audio-cleanup.ts");
const captionStyler = read("caption-styler.ts");
const deverb = read("deverb.ts");
const fillerRemoval = read("filler-removal.ts");
const lufsMeter = read("lufs-meter.ts");
const mastering = read("mastering.ts");
const mediaImporter = read("media-importer.ts");
const mixMaster = read("mix-master.ts");

describe("memberJobError mapping", () => {
  it("keeps a house throw's message", () => {
    expect(memberJobError(new HouseJobError("house copy"), "fallback")).toBe("house copy");
  });
  it("maps a raw external error to the fallback", () => {
    expect(memberJobError(new Error("raw provider boom"), "fallback")).toBe("fallback");
  });
  it("maps a non-Error throw to the fallback", () => {
    expect(memberJobError("raw string", "fallback")).toBe("fallback");
  });
});

describe("no rail forwards the raw catch message into job.error", () => {
  const files: Array<[string, string]> = [
    ["audio-cleanup", audioCleanup],
    ["caption-styler", captionStyler],
    ["deverb", deverb],
    ["filler-removal", fillerRemoval],
    ["lufs-meter", lufsMeter],
    ["mastering", mastering],
    ["media-importer", mediaImporter],
    ["mix-master", mixMaster],
  ];
  for (const [name, src] of files) {
    it(`${name} has no raw job.error forward`, () => {
      expect(src).not.toContain("job.error = err instanceof Error ? err.message");
    });
  }
});

describe("each rail stores its house fallback via memberJobError", () => {
  it("audio-cleanup", () => {
    expect(audioCleanup).toContain('job.error = memberJobError(err, "Audio cleanup failed");');
  });
  it("caption-styler", () => {
    expect(captionStyler).toContain('job.error = memberJobError(err, "Caption styling failed");');
    expect(captionStyler).toContain("throw new HouseJobError(");
  });
  it("filler-removal analyze + render", () => {
    expect(fillerRemoval).toContain('job.error = memberJobError(err, "Filler analysis failed.");');
    expect(fillerRemoval).toContain('job.error = memberJobError(err, "Filler render failed.");');
    expect(fillerRemoval).toContain("throw new HouseJobError(");
  });
  it("lufs-meter", () => {
    expect(lufsMeter).toContain('job.error = memberJobError(err, "Loudness normalization failed");');
    expect(lufsMeter).toContain("throw new HouseJobError(");
  });
  it("mastering keeps the loudness house message", () => {
    expect(mastering).toContain('job.error = memberJobError(err, "Mastering failed");');
    expect(mastering).toContain(
      'throw new HouseJobError("Could not analyze the mix loudness',
    );
  });
  it("media-importer", () => {
    expect(mediaImporter).toContain('job.error = memberJobError(err, "Import failed");');
    expect(mediaImporter).toContain("throw new HouseJobError(");
  });
  it("mix-master refundJob", () => {
    expect(mixMaster).toContain('job.error = memberJobError(err, "Processing failed");');
    expect(mixMaster).toContain("throw new HouseJobError(");
  });
});

describe("deverb deviation: literal house sentence kept, raw error logged", () => {
  it("keeps the pinned literal assignment", () => {
    expect(deverb).toContain('job.error = "De-reverb failed — please try again.";');
  });
  it("does not route the catch through memberJobError", () => {
    expect(deverb).not.toContain("memberJobError");
  });
  it("logs the raw error in the catch", () => {
    expect(deverb).toContain('logger.error({ err, jobId: job.id }, "[deverb] job failed");');
  });
});
