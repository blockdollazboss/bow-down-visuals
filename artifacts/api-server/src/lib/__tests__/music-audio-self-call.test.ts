/**
 * W2-32 (Stack 50 Wave 2) — lib/music-audio-self-call unit pins.
 *
 * The helper is the one in-process door bg-music + podcast-intro now
 * share into the music rail (runGenerateMusicAudio, the same entry
 * the operator Tier-3 song tools use). Pins:
 *   1. deps carry the CALLER's userId, a FRESH balance read (the
 *      requireAuth stand-in, exactly as operator railDeps builds it),
 *      and the logger;
 *   2. the body maps prompt / instrumental / durationSec →
 *      lengthSeconds (the rail's own schema field — the old HTTP
 *      body's `duration` was never read by that schema);
 *   3. a 200 rail result yields its URL (url, falling back to
 *      audioUrl); a missing URL throws;
 *   4. a non-200 rail result throws via railFailure — the throw is
 *      what lands in the callers' refund paths.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  balance: 777,
  railResult: { status: 200, body: { url: "https://r2.example/song.mp3" } } as any,
  railCalls: [] as Array<{ deps: any; body: any }>,
}));

vi.mock("../../routes/generate/music-audio", () => ({
  runGenerateMusicAudio: async (deps: any, body: any) => {
    h.railCalls.push({ deps, body });
    return h.railResult;
  },
}));

vi.mock("../credits", () => ({
  getCreditBalance: async () => h.balance,
}));

vi.mock("../logger", () => ({ logger: { info() {}, error() {}, warn() {}, debug() {} } }));

import { generateMusicAudioInProcess } from "../music-audio-self-call";

beforeEach(() => {
  h.balance = 777;
  h.railResult = { status: 200, body: { url: "https://r2.example/song.mp3" } };
  h.railCalls = [];
});

describe("generateMusicAudioInProcess", () => {
  it("runs the rail as the caller with a fresh balance and maps the body", async () => {
    const out = await generateMusicAudioInProcess("user-9", {
      prompt: "Instrumental background music",
      instrumental: true,
      durationSec: 45,
    });
    expect(out).toEqual({ url: "https://r2.example/song.mp3" });
    expect(h.railCalls).toHaveLength(1);
    expect(h.railCalls[0]!.deps.userId).toBe("user-9");
    expect(h.railCalls[0]!.deps.userCredits).toBe(777);
    expect(h.railCalls[0]!.body).toEqual({
      prompt: "Instrumental background music",
      instrumental: true,
      lengthSeconds: 45,
    });
  });

  it("falls back to audioUrl when url is absent", async () => {
    h.railResult = { status: 200, body: { audioUrl: "https://r2.example/alt.mp3" } };
    const out = await generateMusicAudioInProcess("user-9", { prompt: "p", instrumental: true, durationSec: 15 });
    expect(out.url).toBe("https://r2.example/alt.mp3");
  });

  it("throws when a 200 rail result carries no URL", async () => {
    h.railResult = { status: 200, body: {} };
    await expect(
      generateMusicAudioInProcess("user-9", { prompt: "p", instrumental: true, durationSec: 15 }),
    ).rejects.toThrow("No audio URL returned.");
  });

  it("throws via railFailure on a non-200 rail result", async () => {
    h.railResult = { status: 402, body: { error: "out_of_credits", message: "Not enough Visual Bucs." } };
    await expect(
      generateMusicAudioInProcess("user-9", { prompt: "p", instrumental: true, durationSec: 15 }),
    ).rejects.toThrow();
  });
});
