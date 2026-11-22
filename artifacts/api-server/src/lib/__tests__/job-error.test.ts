/* D6-01: the shared job-error mapping. A HouseJobError's member copy
   survives into the stored job error; every other error (raw provider /
   ffmpeg / storage / DB text) collapses to the site's house fallback. */
import { describe, it, expect } from "vitest";
import { HouseJobError, memberJobError } from "../job-error";

describe("memberJobError (D6-01)", () => {
  it("a HouseJobError keeps its house message", () => {
    expect(memberJobError(new HouseJobError("This source has no link to scan."), "The scan failed."))
      .toBe("This source has no link to scan.");
  });

  it("a plain Error collapses to the fallback — raw text never survives", () => {
    expect(memberJobError(new Error("Scribe exploded: upstream 500 at 10.0.0.1"), "The scan failed."))
      .toBe("The scan failed.");
  });

  it("non-Error throwables collapse to the fallback", () => {
    expect(memberJobError("raw string failure", "Fallback.")).toBe("Fallback.");
    expect(memberJobError(undefined, "Fallback.")).toBe("Fallback.");
    expect(memberJobError(null, "Fallback.")).toBe("Fallback.");
  });

  it("HouseJobError is a real Error with its name set", () => {
    const err = new HouseJobError("house copy");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("HouseJobError");
    expect(err.message).toBe("house copy");
  });
});
