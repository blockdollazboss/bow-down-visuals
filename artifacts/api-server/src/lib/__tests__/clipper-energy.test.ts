/**
 * Auto-Clipper energy signal (lib/clipper-energy.ts) — pure pins:
 * ebur128 stderr parsing (the stem-separation / beat-sync pattern),
 * the per-second envelope, and peak picking. A flat near-silent
 * envelope must yield NO peaks — the scan's honest-empty control
 * depends on energy never inventing a moment out of quiet.
 */
import { describe, it, expect } from "vitest";
import {
  parseEbur128Envelope,
  perSecondEnvelope,
  findEnergyPeaks,
  LOUD_PEAK_LABEL,
  SILENCE_FLOOR_LUFS,
} from "../clipper-energy";

function frameLine(t: number, m: string): string {
  return `[Parsed_ebur128_0 @ 0x7f8] t: ${t}  TARGET:-23 LUFS    M:${m} S:${m}     I: -23.0 LUFS       LRA:   0.0 LU`;
}

describe("parseEbur128Envelope", () => {
  it("parses t/M pairs and floors -inf at the silence floor", () => {
    const stderr = [
      frameLine(0.1, "-30.5"),
      frameLine(0.2, "-inf"),
      "some unrelated ffmpeg noise",
      frameLine(1.05, "-8.25"),
    ].join("\n");
    const points = parseEbur128Envelope(stderr);
    expect(points).toEqual([
      { t: 0.1, m: -30.5 },
      { t: 0.2, m: SILENCE_FLOOR_LUFS },
      { t: 1.05, m: -8.25 },
    ]);
  });

  it("returns [] for unparseable output", () => {
    expect(parseEbur128Envelope("")).toEqual([]);
    expect(parseEbur128Envelope("ffmpeg version 8.0")).toEqual([]);
  });
});

describe("perSecondEnvelope", () => {
  it("keeps the loudest frame per second (a shout is a spike)", () => {
    const out = perSecondEnvelope([
      { t: 0.1, m: -40 },
      { t: 0.5, m: -12 },
      { t: 0.9, m: -30 },
      { t: 1.2, m: -25 },
    ]);
    expect(out).toEqual([
      { t: 0, m: -12 },
      { t: 1, m: -25 },
    ]);
  });
});

describe("findEnergyPeaks", () => {
  it("finds a loud spike in a quiet stretch, windowed ±15s", () => {
    const envelope = Array.from({ length: 120 }, (_, t) => ({
      t,
      m: t === 60 ? -6 : -38 + (t % 3),
    }));
    const peaks = findEnergyPeaks(envelope);
    expect(peaks).toHaveLength(1);
    expect(peaks[0]!.peakSec).toBe(60);
    expect(peaks[0]!.startSec).toBe(45);
    expect(peaks[0]!.endSec).toBe(75);
    expect(peaks[0]!.peakLufs).toBe(-6);
  });

  it("near-silence yields no peaks — energy never invents a moment", () => {
    const envelope = Array.from({ length: 120 }, (_, t) => ({
      t,
      m: SILENCE_FLOOR_LUFS + (t % 2),
    }));
    expect(findEnergyPeaks(envelope)).toEqual([]);
  });

  it("a flat loud envelope (no dynamic range) yields no peaks", () => {
    const envelope = Array.from({ length: 60 }, (_, t) => ({ t, m: -10 }));
    expect(findEnergyPeaks(envelope)).toEqual([]);
  });

  it("the label is exactly 'loud peak'", () => {
    expect(LOUD_PEAK_LABEL).toBe("loud peak");
  });
});
