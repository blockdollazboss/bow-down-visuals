/**
 * w8-ssrf-guard-wiring.test.ts — W8-D01 pin.
 *
 * The house SSRF guard (lib/safe-fetch.ts) covered exactly 2 routes
 * while 44+ generate routes fetched caller-supplied URLs with bare
 * fetch(). Wave 8 wired the enumerated family onto fetchPublicUrl.
 * The guard's own rejection behavior (private IP, metadata address,
 * redirect-to-private) is pinned in lib/__tests__/safe-fetch.test.ts;
 * this pin holds the WIRING: every file below must import the guard
 * and must not fetch its caller-supplied URL expressions bare again.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../../", import.meta.url));

const WIRED: { file: string; forbidden: string[]; minGuarded: number }[] = [
  { file: "lib/download-to-file.ts", forbidden: ["const res = await fetch(url, timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : undefined);"], minGuarded: 1 },
  { file: "lib/lip-sync-core.ts", forbidden: ["const dlRes = await fetch(audioUrl, {", "const dlRes = await fetch(clipUrl, {"], minGuarded: 2 },
  { file: "routes/books.ts", forbidden: ["const artRes = await fetch(data.cover_url);"], minGuarded: 1 },
  { file: "routes/generate/aspect-convert.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/audio-ducking.ts", forbidden: ["fetch(parsed.data.voiceUrl,", "fetch(parsed.data.musicUrl,"], minGuarded: 2 },
  { file: "routes/generate/audiogram.ts", forbidden: ["fetch(parsed.data.audioUrl,", "fetch(parsed.data.coverUrl,"], minGuarded: 2 },
  { file: "routes/generate/auto-chapters.ts", forbidden: ["await fetch(audioUrl,"], minGuarded: 1 },
  { file: "routes/generate/auto-reframe.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/background-removal.ts", forbidden: ["await fetch(parsed.data.imageUrl,"], minGuarded: 1 },
  { file: "routes/generate/bg-replacer.ts", forbidden: ["await fetch(videoUrl,", "await fetch(backgroundImageUrl!,"], minGuarded: 2 },
  { file: "routes/generate/canvas.ts", forbidden: ["await fetch(coverUrl,", "await fetch(audioUrl,"], minGuarded: 2 },
  { file: "routes/generate/chapters.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/cinematic-fx.ts", forbidden: ["await fetch(videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/collage.ts", forbidden: ["await fetch(parsed.data.videoUrls[i]!,"], minGuarded: 1 },
  { file: "routes/generate/color-grade.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/end-screen.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/export-video.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/extract-audio.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/gif-converter.ts", forbidden: ["await fetch(videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/logo-animator.ts", forbidden: ["await fetch(data.logoUrl,"], minGuarded: 1 },
  { file: "routes/generate/logo.ts", forbidden: ["await fetch(parsed.data.logoUrl,"], minGuarded: 1 },
  { file: "routes/generate/loop-maker.ts", forbidden: ["await fetch(data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/lyric-video.ts", forbidden: ["const r = await fetch(audioUrl);"], minGuarded: 1 },
  { file: "routes/generate/quote-finder.ts", forbidden: ["await fetch(audioUrl,"], minGuarded: 1 },
  { file: "routes/generate/reverse-video.ts", forbidden: ["await fetch(videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/show-notes.ts", forbidden: ["await fetch(audioUrl,"], minGuarded: 1 },
  { file: "routes/generate/silence-removal.ts", forbidden: ["await fetch(parsed.data.mediaUrl,"], minGuarded: 1 },
  { file: "routes/generate/slideshow.ts", forbidden: ["await fetch(images[i]!,", "await fetch(musicUrl,"], minGuarded: 2 },
  { file: "routes/generate/slow-motion.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/song-cover.ts", forbidden: ["await fetch(song.audio_url,", "await fetch(audioUrl!,"], minGuarded: 2 },
  { file: "routes/generate/song-harmony.ts", forbidden: ["await fetch(song.audio_url,", "await fetch(audioUrl!,"], minGuarded: 2 },
  { file: "routes/generate/speed-presets.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/stabilize.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/testimonial.ts", forbidden: ["await fetch(photoUrl,", "await fetch(musicUrl,"], minGuarded: 2 },
  { file: "routes/generate/thumb-extract.ts", forbidden: ["await fetch(videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/transitions.ts", forbidden: ["fetch(parsed.data.videoUrl1,", "fetch(parsed.data.videoUrl2,"], minGuarded: 2 },
  { file: "routes/generate/video-background-removal.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/video-dub.ts", forbidden: ["await fetch(videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/video-styles.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/video-to-shorts.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/video-trim.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/virtual-bg.ts", forbidden: ["await fetch(parsed.data.videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/vocal-tune.ts", forbidden: ["const dl = await fetch(audioUrl);"], minGuarded: 1 },
  { file: "routes/generate/voice-clone.ts", forbidden: ["await fetch(parsed.data.sampleUrl,"], minGuarded: 1 },
  { file: "routes/generate/voice-effects.ts", forbidden: ["await fetch(parsed.data.audioUrl,"], minGuarded: 1 },
  { file: "routes/generate/volume-norm.ts", forbidden: ["await fetch(videoUrl,"], minGuarded: 1 },
  { file: "routes/generate/watermark.ts", forbidden: ["await fetch(parsed.data.videoUrl,", "await fetch(parsed.data.watermarkUrl,"], minGuarded: 2 },
  { file: "routes/lip-sync.ts", forbidden: ["const clipRes = await fetch(params.clipUrl, {", "const audioRes = await fetch(params.audioUrl, {"], minGuarded: 2 },
  { file: "routes/wallpapers.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
];

describe("W8-D01 SSRF guard wiring", () => {
  for (const { file, forbidden, minGuarded } of WIRED) {
    it(`${file} routes caller-URL downloads through fetchPublicUrl`, () => {
      const source = readFileSync(SRC + file, "utf8");
      expect(source).toMatch(/import \{ fetchPublicUrl \} from "[^"]*safe-fetch"/);
      const guarded = source.split("fetchPublicUrl(").length - 1;
      expect(guarded).toBeGreaterThanOrEqual(minGuarded);
      for (const bare of forbidden) {
        expect(source, `${file} still fetches bare: ${bare}`).not.toContain(bare);
      }
    });
  }
});
