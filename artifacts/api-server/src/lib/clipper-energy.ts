import { execFile } from "child_process";
import { promisify } from "util";

/* ─── Auto-Clipper audio energy (the local signal) ──────────────────────
   The scan's second signal family (auto-clipper scope §3): an ffmpeg
   ebur128 pass over the fetched audio produces a per-frame momentary
   loudness envelope — the parsing pattern the house already runs in
   lib/stem-separation.ts (vocal-energy windows) and
   routes/generate/beat-sync.ts (loudness envelope → cuts). Laughter,
   shouting and celebration spikes stand out of the envelope as peaks.

   A peak is a REAL measured thing: it becomes a candidate moment
   labeled exactly "loud peak" with quote = null — energy has no
   words, and this module never invents any. A peak that coincides
   with a words candidate raises that candidate's rank instead
   (the merge lives in lib/clipper-scan.ts).

   Everything except runEbur128Envelope is pure and exported for
   tests; the ffmpeg pass itself is exercised through fakes there. */

const execFileAsync = promisify(execFile);

/** One parsed ebur128 frame: seconds from the start, momentary
 *  loudness in LUFS. Pure silence reads -inf at the source and is
 *  floored at SILENCE_FLOOR_LUFS (the stem-separation rule) so a
 *  silent stretch drags averages down instead of vanishing. */
export interface LoudnessPoint {
  t: number;
  m: number;
}

export const SILENCE_FLOOR_LUFS = -70;

/** A detected loud peak: the window a clip would cover, the exact
 *  peak time inside it, and the peak's measured loudness. */
export interface EnergyPeak {
  startSec: number;
  endSec: number;
  peakSec: number;
  peakLufs: number;
}

/** The label an energy-only moment carries — exact wording, pinned
 *  by the scope (§3) and by tests. */
export const LOUD_PEAK_LABEL = "loud peak";

/**
 * Parse ffmpeg's ebur128 stderr into loudness points. Per-frame
 * lines look like:
 *   [Parsed_ebur128_0 @ 0x...] t: 0.0999773  TARGET:-23 LUFS    M:-120.7 S:-120.7 ...
 * (the stem-separation / beat-sync parsing pattern). Pure.
 */
export function parseEbur128Envelope(stderr: string): LoudnessPoint[] {
  const points: LoudnessPoint[] = [];
  for (const line of stderr.split("\n")) {
    const match = /t:\s*([\d.]+)\b.*?M:\s*(-inf|[-+\d.eE]+)/.exec(line);
    if (!match) continue;
    const t = Number(match[1]);
    const m = match[2] === "-inf" ? SILENCE_FLOOR_LUFS : Number(match[2]);
    if (Number.isFinite(t) && Number.isFinite(m)) points.push({ t, m });
  }
  points.sort((a, b) => a.t - b.t);
  return points;
}

/**
 * Collapse the per-frame envelope to one point per second (the
 * loudest frame in each second — a shout is a spike, and a mean
 * would wash it out). Pure.
 */
export function perSecondEnvelope(points: LoudnessPoint[]): LoudnessPoint[] {
  const bySecond = new Map<number, number>();
  for (const p of points) {
    const sec = Math.floor(p.t);
    const prev = bySecond.get(sec);
    if (prev === undefined || p.m > prev) bySecond.set(sec, p.m);
  }
  return [...bySecond.entries()]
    .map(([t, m]) => ({ t, m }))
    .sort((a, b) => a.t - b.t);
}

export interface EnergyPeakOptions {
  /** Clip window a peak proposes, in seconds (centered on the peak). */
  windowSec?: number;
  /** Minimum seconds between two peaks — peaks are MOMENTS here,
   *  not beats, so the gap is wide. */
  minGapSec?: number;
  /** A peak must clear the envelope mean by at least this many dB
   *  AND sit within PEAK_HEADROOM_DB of the loudest second. */
  minRiseDb?: number;
  peakHeadroomDb?: number;
  maxPeaks?: number;
}

const DEFAULT_WINDOW_SEC = 30;
const DEFAULT_MIN_GAP_SEC = 20;
const DEFAULT_MIN_RISE_DB = 6;
const DEFAULT_PEAK_HEADROOM_DB = 9;
const DEFAULT_MAX_PEAKS = 12;

/**
 * Peak-pick the per-second envelope: local maxima that rise clearly
 * out of the surrounding loudness. A flat or near-silent envelope
 * (dynamic range under the rise threshold) yields NO peaks — the
 * honest-empty control depends on that. Pure.
 */
export function findEnergyPeaks(
  envelope: LoudnessPoint[],
  opts: EnergyPeakOptions = {},
): EnergyPeak[] {
  const windowSec = opts.windowSec ?? DEFAULT_WINDOW_SEC;
  const minGapSec = opts.minGapSec ?? DEFAULT_MIN_GAP_SEC;
  const minRiseDb = opts.minRiseDb ?? DEFAULT_MIN_RISE_DB;
  const headroomDb = opts.peakHeadroomDb ?? DEFAULT_PEAK_HEADROOM_DB;
  const maxPeaks = opts.maxPeaks ?? DEFAULT_MAX_PEAKS;
  if (envelope.length < 3) return [];

  const values = envelope.map((p) => p.m);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const maxM = Math.max(...values);
  // Not enough dynamic range to call anything a peak (flat ambience,
  // near-silence): no peaks, honestly.
  if (maxM - mean < minRiseDb) return [];
  const threshold = Math.max(mean + minRiseDb, maxM - headroomDb);

  const peaks: EnergyPeak[] = [];
  for (let i = 1; i < envelope.length - 1 && peaks.length < maxPeaks; i++) {
    const p = envelope[i]!;
    if (p.m < threshold) continue;
    if (p.m < envelope[i - 1]!.m || p.m < envelope[i + 1]!.m) continue;
    const last = peaks[peaks.length - 1];
    if (last && p.t - last.peakSec < minGapSec) {
      // A louder peak inside the gap replaces the weaker one.
      if (p.m > last.peakLufs) {
        last.peakSec = p.t;
        last.peakLufs = p.m;
        last.startSec = Math.max(0, p.t - windowSec / 2);
        last.endSec = p.t + windowSec / 2;
      }
      continue;
    }
    peaks.push({
      startSec: Math.max(0, Math.round((p.t - windowSec / 2) * 10) / 10),
      endSec: Math.round((p.t + windowSec / 2) * 10) / 10,
      peakSec: p.t,
      peakLufs: Math.round(p.m * 10) / 10,
    });
  }
  return peaks;
}

/**
 * Run the ffmpeg ebur128 pass over an audio/video file and return
 * the per-second loudness envelope. Decode-speed (no encode), the
 * beat-sync invocation shape. Throws on ffmpeg failure — the scan
 * treats a failed energy pass as a failed scan (refunded), never
 * as a silent "no peaks".
 */
export async function runEbur128Envelope(
  mediaPath: string,
  opts: { timeoutMs?: number } = {},
): Promise<LoudnessPoint[]> {
  const { stderr } = await execFileAsync(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i", mediaPath,
      "-map", "0:a",
      "-af", "ebur128=peak=true",
      "-f", "null", "-",
    ],
    { timeout: opts.timeoutMs ?? 600_000, maxBuffer: 256 * 1024 * 1024 },
  );
  return perSecondEnvelope(parseEbur128Envelope(stderr));
}

/** Convenience composition used by the scan: envelope → peaks. */
export async function detectEnergyPeaks(
  mediaPath: string,
  opts: EnergyPeakOptions & { timeoutMs?: number } = {},
): Promise<EnergyPeak[]> {
  const envelope = await runEbur128Envelope(mediaPath, { timeoutMs: opts.timeoutMs });
  return findEnergyPeaks(envelope, opts);
}
