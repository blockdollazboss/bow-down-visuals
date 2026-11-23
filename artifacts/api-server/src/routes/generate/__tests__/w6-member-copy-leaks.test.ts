/**
 * w6-member-copy-leaks.test.ts — Stack 50 Wave 6, Lane A-API pins.
 *
 * A6-01: "not configured" payloads named the server's env keys
 * (ELEVENLABS_API_KEY / OPENAI_API_KEY / RUNWAYML_API_SECRET /
 * DEVERB_API_KEY) and the FE renders those fields verbatim. The env
 * names are gone from every member payload; the house `error`/`message`
 * sentences beside them are what members see.
 * A6-02: idea-validator (and lyrics-generator, payload hardening)
 * forwarded the raw AI SDK error (`error: message` from the catch) as
 * the member-facing 500. Both now return a house fallback sentence;
 * the raw error stays in the server log. Charges/refunds untouched.
 * A6-07: media-detector forwarded a rejected fetch()'s raw network
 * message in the `message` field. Rejections now map to a house
 * sentence; the helper's own house literals still pass through.
 * W7-A01: the Discord webhook save (member route, routes/discord.ts)
 * answered its 503 with the SOCIAL_TOKEN_KEY env name in the payload,
 * and the FE renders that sentence verbatim as a toast. The
 * parenthetical is gone; the house sentence beside it is what members
 * see.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (name: string) => readFileSync(join(__dirname, "..", name), "utf8");

const producerTag = read("producer-tag.ts");
const coverInMotion = read("cover-in-motion.ts");
const deverb = read("deverb.ts");
const ideaValidator = read("idea-validator.ts");
const lyricsGenerator = read("lyrics-generator.ts");
const mediaDetector = read("media-detector.ts");
const discordRoute = readFileSync(join(__dirname, "..", "..", "discord.ts"), "utf8");

describe("A6-01 producer-tag 503 payloads name no env keys", () => {
  it("drops the ELEVENLABS_API_KEY detail", () => {
    expect(producerTag).not.toContain("Missing ELEVENLABS_API_KEY");
  });
  it("drops the OPENAI_API_KEY detail", () => {
    expect(producerTag).not.toContain("Missing OPENAI_API_KEY");
  });
  it("keeps the house error sentences", () => {
    expect(producerTag).toContain("Cloned-voice tags are not available right now.");
    expect(producerTag).toContain("Producer Tag voice service is not configured.");
  });
});

describe("A6-01 cover-in-motion 503 payload names no env secret", () => {
  it("drops the RUNWAYML_API_SECRET message", () => {
    expect(coverInMotion).not.toContain("RUNWAYML_API_SECRET is not set");
  });
  it("keeps house copy in error and message", () => {
    expect(coverInMotion).toContain("Video generation isn't configured on this server.");
    expect(coverInMotion).toContain("Cover in Motion can't animate right now");
  });
});

describe("A6-01 deverb 503 payload names no env key", () => {
  it("drops the DEVERB_API_KEY parenthetical from the member message", () => {
    expect(deverb).not.toContain("(DEVERB_API_KEY is not set on the server)");
  });
  it("keeps the house message including the no-charge note", () => {
    expect(deverb).toContain("the AI de-reverb provider hasn't been connected.");
    expect(deverb).toContain("No credits were charged.");
  });
  it("the member-visible job error is house copy, never the raw error", () => {
    expect(deverb).toContain('job.error = "De-reverb failed — please try again.";');
    expect(deverb).not.toContain("job.error = err instanceof Error ? err.message");
  });
});

describe("A6-02 idea-validator catch returns house copy, not the raw SDK error", () => {
  it("does not return the caught message as the payload error", () => {
    expect(ideaValidator).not.toContain("return { __status: 500, error: message };");
  });
  it("returns the house fallback sentence", () => {
    expect(ideaValidator).toContain(
      'error: "Idea validation failed — please try again. Your credits were refunded."',
    );
  });
  it("still logs the raw error server-side", () => {
    expect(ideaValidator).toContain('log.error({ err: message }, "[idea-validator] failed")');
  });
});

describe("A6-02 lyrics-generator catch returns house copy, not the raw SDK error", () => {
  it("does not return the caught message as the payload error", () => {
    expect(lyricsGenerator).not.toContain("return { __status: 500, error: message };");
  });
  it("returns the house fallback sentence", () => {
    expect(lyricsGenerator).toContain(
      'error: "Lyrics generation failed — please try again. Your credits were refunded."',
    );
  });
  it("still logs the raw error server-side", () => {
    expect(lyricsGenerator).toContain('log.error({ err: message }, "[generate-lyrics] failed")');
  });
});

describe("W7-A01 discord webhook 503 payload names no env key", () => {
  it("drops the SOCIAL_TOKEN_KEY parenthetical", () => {
    expect(discordRoute).not.toContain("(SOCIAL_TOKEN_KEY)");
    expect(discordRoute).not.toContain("SOCIAL_TOKEN_KEY).");
  });
  it("keeps the house error sentence", () => {
    expect(discordRoute).toContain("Secure storage isn't configured on the server yet.");
  });
});

describe("A6-07 media-detector fetch failures map to a house sentence", () => {
  it("no longer forwards the caught error message verbatim", () => {
    expect(mediaDetector).not.toContain("message: e instanceof Error ? e.message");
  });
  it("maps rejected fetches to the house sentence", () => {
    expect(mediaDetector).toContain("Could not fetch that URL — check the link and try again.");
  });
  it("keeps the helper's own house literals passing through", () => {
    expect(mediaDetector).toContain("Remote image exceeds 15MB");
    expect(mediaDetector).toContain("URL did not return an image");
  });
});
