/**
 * Auto-Clipper ingest resolver — fakes only, no live yt-dlp.
 *
 * Pins: URL passthrough + canonicalization for Twitch VODs and YouTube
 * links, creator-name → latest VOD via a fake runner (flat-playlist
 * first entry, then that VOD's metadata), host/kind mismatches, and
 * honest typed failures (never a guessed source).
 */
import { describe, expect, it, vi } from "vitest";
import {
  resolveClipperSource,
  ClipperResolveError,
  type YtDlpRunner,
} from "../clipper-ingest";

const VOD_JSON = JSON.stringify({
  title: "Big Stream Night — ranked grind",
  uploader: "somechannel",
  duration: 7542,
  thumbnail: "https://static-cdn.jtvnw.net/cf_vods/abc/1234567890/thumb.jpg",
});

const YT_JSON = JSON.stringify({
  title: "How I edit shorts",
  uploader: "Creator Channel",
  duration: 612.5,
  thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
});

/** Fake runner: metadata reads return `meta`; anything else throws. */
function metaRunner(meta: string, calls?: string[][]): YtDlpRunner {
  return vi.fn(async (args: string[]) => {
    calls?.push(args);
    if (args.includes("-J") && !args.includes("--flat-playlist")) return meta;
    throw new Error("unexpected runner call");
  });
}

describe("resolveClipperSource — URL passthrough + canonicalization", () => {
  it("resolves a Twitch VOD URL, stripping tracking params", async () => {
    const calls: string[][] = [];
    const source = await resolveClipperSource(
      { kind: "twitch", query: "https://www.twitch.tv/videos/1234567890?t=1h2m3s&filter=all" },
      metaRunner(VOD_JSON, calls),
    );
    expect(source).toEqual({
      kind: "twitch",
      sourceUrl: "https://www.twitch.tv/videos/1234567890",
      title: "Big Stream Night — ranked grind",
      creatorName: "somechannel",
      durationSec: 7542,
      thumbnailUrl: "https://static-cdn.jtvnw.net/cf_vods/abc/1234567890/thumb.jpg",
    });
    // The metadata read ran against the canonical VOD URL.
    expect(calls[0]![calls[0]!.length - 1]).toBe("https://www.twitch.tv/videos/1234567890");
  });

  it("canonicalizes a youtu.be short link to the watch URL", async () => {
    const source = await resolveClipperSource(
      { kind: "youtube", query: "https://youtu.be/dQw4w9WgXcQ?si=tracking" },
      metaRunner(YT_JSON),
    );
    expect(source.kind).toBe("youtube");
    expect(source.sourceUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(source.creatorName).toBe("Creator Channel");
    expect(source.durationSec).toBe(613); // rounded from 612.5
  });

  it("canonicalizes YouTube watch + shorts URLs and drops extra params", async () => {
    for (const q of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "youtube.com/watch?v=dQw4w9WgXcQ",
    ]) {
      const source = await resolveClipperSource({ kind: "youtube", query: q }, metaRunner(YT_JSON));
      expect(source.sourceUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    }
  });

  it("maps missing optional metadata to null — never guessed", async () => {
    const source = await resolveClipperSource(
      { kind: "youtube", query: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
      metaRunner(JSON.stringify({ title: "Bare Bones" })),
    );
    expect(source.creatorName).toBeNull();
    expect(source.durationSec).toBeNull();
    expect(source.thumbnailUrl).toBeNull();
  });
});

describe("resolveClipperSource — creator name → latest VOD", () => {
  function latestVodRunner(calls: string[][]): YtDlpRunner {
    return vi.fn(async (args: string[]) => {
      calls.push(args);
      if (args.includes("--flat-playlist")) {
        return JSON.stringify({
          entries: [
            { id: "2222", url: "https://www.twitch.tv/videos/2222", title: "Latest stream" },
            { id: "1111", url: "https://www.twitch.tv/videos/1111", title: "Older stream" },
          ],
        });
      }
      return JSON.stringify({
        title: "Latest stream",
        uploader: "somechannel",
        duration: 3600,
        thumbnail: "https://static-cdn.jtvnw.net/thumb2.jpg",
      });
    });
  }

  it("resolves a bare creator name to the channel's FIRST (latest) VOD", async () => {
    const calls: string[][] = [];
    const source = await resolveClipperSource({ kind: "twitch", query: "SomeChannel" }, latestVodRunner(calls));
    expect(source.sourceUrl).toBe("https://www.twitch.tv/videos/2222");
    expect(source.creatorName).toBe("somechannel");
    expect(source.durationSec).toBe(3600);
    // First call is the flat-playlist lookup on the channel's videos page.
    expect(calls[0]).toContain("--flat-playlist");
    expect(calls[0]![calls[0]!.length - 1]).toBe("https://www.twitch.tv/somechannel/videos");
  });

  it("resolves a pasted channel URL the same way", async () => {
    const calls: string[][] = [];
    const source = await resolveClipperSource(
      { kind: "twitch", query: "https://www.twitch.tv/SomeChannel/videos" },
      latestVodRunner(calls),
    );
    expect(source.sourceUrl).toBe("https://www.twitch.tv/videos/2222");
  });

  it("falls back to the entry id when the flat entry has no URL", async () => {
    const runner: YtDlpRunner = vi.fn(async (args: string[]) => {
      if (args.includes("--flat-playlist")) return JSON.stringify({ entries: [{ id: 3333 }] });
      return JSON.stringify({ title: "From id", uploader: "somechannel", duration: 10 });
    });
    const source = await resolveClipperSource({ kind: "twitch", query: "somechannel" }, runner);
    expect(source.sourceUrl).toBe("https://www.twitch.tv/videos/3333");
  });

  it("uses the looked-up channel name when the VOD metadata has no uploader", async () => {
    const runner: YtDlpRunner = vi.fn(async (args: string[]) => {
      if (args.includes("--flat-playlist")) {
        return JSON.stringify({ entries: [{ url: "https://www.twitch.tv/videos/4444" }] });
      }
      return JSON.stringify({ title: "No uploader field", duration: 5 });
    });
    const source = await resolveClipperSource({ kind: "twitch", query: "somechannel" }, runner);
    expect(source.creatorName).toBe("somechannel");
  });
});

describe("resolveClipperSource — honest failures", () => {
  it("rejects a YouTube link under the twitch kind (and vice versa)", async () => {
    await expect(
      resolveClipperSource({ kind: "twitch", query: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }, metaRunner(YT_JSON)),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_HOST", status: 400 });
    await expect(
      resolveClipperSource({ kind: "youtube", query: "https://www.twitch.tv/videos/123" }, metaRunner(VOD_JSON)),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_HOST", status: 400 });
  });

  it("rejects a non-allowlisted host outright", async () => {
    await expect(
      resolveClipperSource({ kind: "twitch", query: "https://twitch.tv.evil.com/videos/123" }, metaRunner(VOD_JSON)),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_HOST" });
  });

  it("rejects a bare name for YouTube — creator lookup is Twitch-only", async () => {
    await expect(
      resolveClipperSource({ kind: "youtube", query: "somechannel" }, metaRunner(YT_JSON)),
    ).rejects.toMatchObject({ code: "INVALID_QUERY", status: 400 });
  });

  it("rejects garbage queries", async () => {
    await expect(resolveClipperSource({ kind: "twitch", query: "  " }, metaRunner(VOD_JSON)))
      .rejects.toMatchObject({ code: "INVALID_QUERY" });
    await expect(resolveClipperSource({ kind: "twitch", query: "not a name!!" }, metaRunner(VOD_JSON)))
      .rejects.toMatchObject({ code: "INVALID_QUERY" });
    await expect(resolveClipperSource({ kind: "youtube", query: "https://www.youtube.com/@somechannel" }, metaRunner(YT_JSON)))
      .rejects.toMatchObject({ code: "INVALID_QUERY" });
  });

  it("returns NOT_FOUND when the channel has no VODs", async () => {
    const runner: YtDlpRunner = vi.fn(async () => JSON.stringify({ entries: [] }));
    await expect(resolveClipperSource({ kind: "twitch", query: "quietchannel" }, runner))
      .rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });

  it("returns a typed RESOLUTION_FAILED when the runner fails — never a guess", async () => {
    const runner: YtDlpRunner = vi.fn(async () => { throw new Error("yt-dlp exploded"); });
    const err = await resolveClipperSource({ kind: "twitch", query: "https://www.twitch.tv/videos/123" }, runner)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClipperResolveError);
    expect(err).toMatchObject({ code: "RESOLUTION_FAILED", status: 502 });
  });

  it("returns RESOLUTION_FAILED on malformed runner output", async () => {
    const runner: YtDlpRunner = vi.fn(async () => "this is not json");
    await expect(resolveClipperSource({ kind: "youtube", query: "https://youtu.be/dQw4w9WgXcQ" }, runner))
      .rejects.toMatchObject({ code: "RESOLUTION_FAILED", status: 502 });
  });

  it("returns NOT_FOUND when the metadata has no title (nothing playable)", async () => {
    const runner: YtDlpRunner = vi.fn(async () => JSON.stringify({ uploader: "x" }));
    await expect(resolveClipperSource({ kind: "twitch", query: "https://www.twitch.tv/videos/123" }, runner))
      .rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });
});
