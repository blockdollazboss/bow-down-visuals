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
 *
 * Wave 9 (W9-D01/D02/D03) extends the same table to the remainder Wave 8's
 * enumeration could not see — loop variables, local download helpers,
 * stored-URL fallback legs, shared lib helpers, the lip-sync probeUrl
 * HEAD residual, the filler-removal fail-open host check, and the
 * redirect legs behind the isAllowedStemUrl pin — plus behavioral pins
 * proving the guard refuses a loopback literal, a redirect to loopback,
 * and a stored-URL leg.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fetchPublicUrl, UnsafeUrlError } from "../../../lib/safe-fetch";
import { loopVideoFromUrl } from "../../../lib/video-loop";
import { downloadVideoBytes } from "../../../lib/social-tiktok";

const SRC = fileURLToPath(new URL("../../../", import.meta.url));

const WIRED: { file: string; forbidden: string[]; minGuarded: number }[] = [
  { file: "lib/download-to-file.ts", forbidden: ["const res = await fetch(url, timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : undefined);"], minGuarded: 1 },
  { file: "lib/lip-sync-core.ts", forbidden: ["const dlRes = await fetch(audioUrl, {", "const dlRes = await fetch(clipUrl, {", "const res = await fetch(url, {"], minGuarded: 3 },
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
  // ── W9-D01 subclass A: loop variables + local download helpers ──
  { file: "routes/generate/beat-sync.ts", forbidden: ["const r = await fetch(url, { signal: AbortSignal.timeout(180_000) });"], minGuarded: 1 },
  { file: "routes/generate/reaction-video.ts", forbidden: ["const resp = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/video-merger.ts", forbidden: ["const vidRes = await fetch(urls[i]!, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/split-screen.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });"], minGuarded: 1 },
  { file: "routes/generate/video-template.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });"], minGuarded: 1 },
  { file: "routes/generate/export-multi-ratio.ts", forbidden: ["const vidRes = await fetch(job.videoUrl, { signal: AbortSignal.timeout(180_000) });"], minGuarded: 1 },
  { file: "routes/generate/repurpose.ts", forbidden: ["const resp = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/streamer-clips.ts", forbidden: ["const resp = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/freeze-mask.ts", forbidden: ["const vidRes = await fetch(videoUrl, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/motion-track.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/media-detector.ts", forbidden: ["const res = await fetch(url, { signal: controller.signal });"], minGuarded: 1 },
  { file: "routes/lut.ts", forbidden: ["const res = await fetch(videoUrl, { signal: AbortSignal.timeout(180_000) });"], minGuarded: 1 },
  { file: "routes/wave8-thumbnail-ab.ts", forbidden: ["const resp = await fetch(sourceImageUrl, { redirect: \"follow\" });"], minGuarded: 1 },
  { file: "routes/song-remix.ts", forbidden: ["const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/alt-text.ts", forbidden: ["const res = await fetch(source.url!, { signal: AbortSignal.timeout(30_000) });"], minGuarded: 1 },
  { file: "routes/generate/ctr-predictor.ts", forbidden: ["const res = await fetch(imageUrl, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/meme-generator.ts", forbidden: ["const imgRes = await fetch(imageUrl, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "routes/generate/photo-editor.ts", forbidden: ["const res = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });"], minGuarded: 1 },
  { file: "routes/generate/photo-enhance.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/artist-image.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/product-photo.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/brand-kit.ts", forbidden: ["const res = await fetch(logoUrl, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/podcast-multiplier.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });"], minGuarded: 1 },
  { file: "routes/generate/podcast.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });"], minGuarded: 1 },
  { file: "routes/generate/music-audio.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/promo-cards.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/generate/runway-clip.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });", "const imgRes = await fetch(refPlan.singleUrl, { signal: AbortSignal.timeout(60_000) });", "const efRes = await fetch(endFrameUrl, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 3 },
  { file: "routes/generate/headshot-studio.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  { file: "routes/artist-vaults.ts", forbidden: ["const head = await fetch(videoUrl, { method: \"HEAD\" });"], minGuarded: 1 },
  { file: "routes/artist-voices.ts", forbidden: ["const r = await fetch(song.audio_url);", "const r = await fetch(url);"], minGuarded: 2 },
  { file: "routes/mashup.ts", forbidden: ["const r = await fetch(song.audio_url, { signal: AbortSignal.timeout(120_000) });", "const r = await fetch(src.audioUrl!, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 2 },
  // ── W9-D01 subclass B: stored-URL fallback legs ──
  { file: "routes/songs.ts", forbidden: ["const r = await fetch(song.audio_url);"], minGuarded: 1 },
  { file: "routes/dj.ts", forbidden: ["const r = await fetch(song.audio_url);"], minGuarded: 1 },
  { file: "lib/video-loop.ts", forbidden: ["const dl = await fetch(videoUrl);"], minGuarded: 1 },
  { file: "routes/generate/pre-production.ts", forbidden: ["const res = await fetch(url);"], minGuarded: 1 },
  { file: "lib/clipper-scan.ts", forbidden: ["const resp = await fetch(url, { signal: AbortSignal.timeout(STORAGE_FETCH_TIMEOUT_MS) });"], minGuarded: 1 },
  { file: "lib/vault-runner.ts", forbidden: ["const res = await fetch(url);"], minGuarded: 1 },
  { file: "lib/drop-day-kit-render.ts", forbidden: ["const res = await fetch(fetchUrl, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
  // ── W9-D01 subclass C: shared helpers ──
  { file: "lib/mirrorMedia.ts", forbidden: ["const res = await fetch(url, {"], minGuarded: 1 },
  { file: "lib/avatar-client.ts", forbidden: ["res = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "lib/social-tiktok.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  { file: "lib/social-x.ts", forbidden: ["const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });"], minGuarded: 1 },
  // ── W9-D02 + W9-D03 ──
  { file: "routes/generate/filler-removal.ts", forbidden: ["await fetch(mediaUrl, {"], minGuarded: 2 },
  { file: "routes/generate/thumbnail.ts", forbidden: ["const resp = await fetch(url);"], minGuarded: 1 },
  { file: "lib/audioExport.ts", forbidden: ["res = await fetch(url, { signal: AbortSignal.timeout(60_000) });"], minGuarded: 1 },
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

describe("W9-D01/D02/D03 behavioral pins", () => {
  it("loopback literal refused (subclass A representative: the guard every D01 site routes through)", async () => {
    await expect(
      fetchPublicUrl("http://127.0.0.1:9/x.mp4", { signal: AbortSignal.timeout(5_000) }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    // Cloud metadata address: same refusal, no request issued.
    await expect(
      fetchPublicUrl("http://169.254.169.254/latest/meta-data/"),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("redirect-to-loopback refused (subclass A + D03: every hop re-validated)", async () => {
    let calls = 0;
    const fetchFn = async (_url: string, _init: RequestInit): Promise<Response> => {
      calls += 1;
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1:9/evil" },
      });
    };
    await expect(
      fetchPublicUrl("http://cdn.example.com/x.mp4", {}, {
        lookupFn: async () => ["93.184.216.34"],
        fetchFn,
      }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    // Only the public first hop was ever fetched; the loopback hop never was.
    expect(calls).toBe(1);
  });

  it("stored-URL leg refused (subclass B representative: loopVideoFromUrl)", async () => {
    await expect(loopVideoFromUrl("http://127.0.0.1:9/x.mp4")).rejects.toBeInstanceOf(
      UnsafeUrlError,
    );
  });

  it("shared-helper leg refused (subclass C representative: downloadVideoBytes)", async () => {
    await expect(
      downloadVideoBytes("http://127.0.0.1:9/x.mp4", 10 * 1024 * 1024),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("W9-D02 filler-removal fails closed with unset/malformed env (W8-D03 copy)", () => {
    const source = readFileSync(SRC + "routes/generate/filler-removal.ts", "utf8");
    // The old warn-and-continue leg is gone.
    expect(source).not.toContain("warn and continue");
    // Fail-closed: no verifiable storage host OR mismatch -> same house refusal.
    expect(source).toContain("if (!allowedHost || parsed.hostname !== allowedHost) {");
    // HEAD + download go through the guard.
    expect(source).toContain("await fetchPublicUrl(mediaUrl, {");
    expect(source).not.toContain("await fetch(mediaUrl, {");
  });

  it("W9-D03 host pin kept, fetch behind it guarded (thumbnail + audioExport)", () => {
    const thumb = readFileSync(SRC + "routes/generate/thumbnail.ts", "utf8");
    expect(thumb).toContain("if (!isAllowedStemUrl(url)) return null;");
    expect(thumb).toContain("const resp = await fetchPublicUrl(url);");
    expect(thumb).not.toContain("const resp = await fetch(url);");
    const audio = readFileSync(SRC + "lib/audioExport.ts", "utf8");
    expect(audio).toContain("if (!isAllowedStemUrl(url)) {");
    expect(audio).toContain("res = await fetchPublicUrl(url, { signal: AbortSignal.timeout(60_000) });");
    expect(audio).not.toContain("res = await fetch(url, { signal: AbortSignal.timeout(60_000) });");
  });
});
