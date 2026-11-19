/**
 * song-harmony-provider-free.test.ts — stack50-wave3 A-14 pins.
 *
 * The GET /generate-harmony/modes capability probe returned
 * `missing: ["ELEVENLABS_API_KEY", "HARMONY_VOICE_IDS"]` to any
 * signed-in user — server env-var names in a user-facing payload,
 * against the file's own "server-side only — never named to users"
 * rule. The probe now answers the generic configured shape only:
 * each mode carries `available` + `cost`, and no `missing` field
 * exists anywhere in the handler. The FE modal declares no
 * `missing` field either (it never rendered it).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(__dirname, "../song-harmony.ts"), "utf8");
const probeStart = src.indexOf('router.get("/generate-harmony/modes"');
const probeEnd = src.indexOf("const harmonySchema");
const probe = src.slice(probeStart, probeEnd);

describe("A-14 harmony modes probe exposes no env-var names", () => {
  it("the probe handler exists and keeps the available/cost shape", () => {
    expect(probeStart).toBeGreaterThan(-1);
    expect(probe).toContain("available: true,");
    expect(probe).toContain("available: aiConfigured,");
    expect(probe).toContain("cost: HARMONY_CREDIT_COST_AI,");
    expect(probe).toContain("cost: HARMONY_CREDIT_COST_CLASSIC,");
  });

  it("no missing[] field is built or attached in the probe", () => {
    expect(probe).not.toContain("missing");
    expect(probe).not.toContain("missing.push");
    // The env names may be READ server-side (process.env[...]) but are
    // never placed into the payload as values.
    expect(probe).not.toContain("push(ELEVENLABS_API_KEY)");
    expect(probe).not.toContain("push(HARMONY_VOICE_IDS)");
  });
});

describe("A-17 harmony POST forwards no raw internal/provider error text", () => {
  it("no POST exit returns err.message to the client", () => {
    expect(src).not.toContain("json({ error: err instanceof Error ? err.message");
  });

  it("each stage answers with its house sentence", () => {
    expect(src).toContain('res.status(400).json({ error: house });');
    expect(src).toContain('"Could not load the source audio."');
    expect(src).toContain('res.status(400).json({ error: "Could not read the source audio." });');
    expect(src).toContain('res.status(500).json({ error: "Harmony generation failed." });');
    expect(src).toContain('res.status(500).json({ error: "Could not save the harmonies." });');
  });

  it("raw errors still reach req.log at the download/normalize stages", () => {
    expect(src).toContain('req.log.error({ err }, "song-harmony: source download failed");');
    expect(src).toContain('req.log.error({ err }, "song-harmony: source normalize failed");');
    expect(src).toContain('req.log.error({ err }, "song-harmony: part generation failed");');
  });
});
