/**
 * Tests for the Media Importer.
 *
 * Covers: the 2-credit price constant, URL validation (platform allowlist,
 * direct media extensions, SSRF blocks, garbage rejection), import format
 * resolution, yt-dlp argument construction, filename sanitization, and
 * automatic refund when the job fails.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../../../lib/credits", () => ({
  chargeCredits: vi.fn(),
  buildChargeIdempotencyKey: (scope: string, userId: string, clientKey: unknown, intent: unknown) => {
    const ck = typeof clientKey === "string" && clientKey.trim().length >= 8 ? clientKey.trim() : null;
    return ck ? `${scope}:${userId}:client:${ck}` : `${scope}:${userId}:${JSON.stringify(intent ?? {})}`;
  },
  voidChargeIdempotencyKey: async () => {},
  refundCredits: vi.fn(),
  OutOfCreditsError: class OutOfCreditsError extends Error {},
  LedgerWriteError: class LedgerWriteError extends Error {},
}));

vi.mock("../../../lib/objectStorage", () => ({
  uploadMediaToSupabaseStorage: vi.fn(),
  refreshSupabaseStorageUrl: vi.fn(),
}));

vi.mock("child_process", () => ({
  execFile: vi.fn(),
}));

import {
  MEDIA_IMPORT_CREDIT_COST,
  MAX_IMPORT_BYTES,
  CLIPPER_MAX_IMPORT_BYTES,
  CLIPPER_YTDLP_TIMEOUT_MS,
  capsForImportJob,
  validateImportUrl,
  resolveImportFormat,
  buildYtDlpArgs,
  parseYtDlpPrintMeta,
  importJobSourceMeta,
  sanitizeFileName,
  runMediaImportJob,
  getMediaImportJob,
  __clearMediaImportJobs,
  type MediaImportJob,
} from "../media-importer";
import { refundCredits } from "../../../lib/credits";

const mockRefund = vi.mocked(refundCredits);

beforeEach(() => {
  __clearMediaImportJobs();
  vi.clearAllMocks();
});

function makeJob(overrides: Partial<MediaImportJob> = {}): MediaImportJob {
  return {
    id: "job-123",
    userId: "user-456",
    status: "queued",
    source: "platform",
    sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    sourceHost: "www.youtube.com",
    format: "video",
    title: null,
    mediaType: null,
    outputUrl: null,
    outputRef: null,
    fileSize: null,
    error: null,
    creditsCharged: MEDIA_IMPORT_CREDIT_COST,
    chargeKey: "media-importer:test-job",
    createdAt: Date.now(),
    ...overrides,
  };
}

describe("pricing", () => {
  it("charges 2 credits per import", () => {
    expect(MEDIA_IMPORT_CREDIT_COST).toBe(200);
  });

  it("caps imports at 500 MB", () => {
    expect(MAX_IMPORT_BYTES).toBe(500 * 1024 * 1024);
  });
});

describe("validateImportUrl", () => {
  it("accepts YouTube watch URLs as platform sources", () => {
    const r = validateImportUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.source).toBe("platform");
      expect(r.value.host).toBe("www.youtube.com");
    }
  });

  it("accepts youtu.be short links", () => {
    const r = validateImportUrl("https://youtu.be/dQw4w9WgXcQ");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.source).toBe("platform");
  });

  it("accepts SoundCloud, TikTok, Instagram, X, and Vimeo", () => {
    for (const u of [
      "https://soundcloud.com/artist/track",
      "https://www.tiktok.com/@user/video/123",
      "https://www.instagram.com/reel/abc123/",
      "https://x.com/user/status/123",
      "https://vimeo.com/123456",
    ]) {
      const r = validateImportUrl(u);
      expect(r.ok).toBe(true);
    }
  });

  it("accepts direct media file links", () => {
    for (const u of [
      "https://example.com/song.mp3",
      "https://cdn.example.com/video.MP4",
      "https://example.com/audio.wav?token=abc",
    ]) {
      const r = validateImportUrl(u);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.value.source).toBe("direct");
    }
  });

  it("rejects unsupported hosts", () => {
    const r = validateImportUrl("https://random-blog.com/post");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/supported source/i);
  });

  it("rejects non-media direct links", () => {
    const r = validateImportUrl("https://example.com/page.html");
    expect(r.ok).toBe(false);
  });

  it("rejects garbage input", () => {
    expect(validateImportUrl("").ok).toBe(false);
    expect(validateImportUrl("not a url").ok).toBe(false);
    expect(validateImportUrl("ftp://example.com/song.mp3").ok).toBe(false);
  });

  it("blocks localhost and private-network targets (SSRF)", () => {
    for (const u of [
      "http://localhost/song.mp3",
      "http://127.0.0.1/video.mp4",
      "http://10.0.0.5/song.mp3",
      "http://192.168.1.1/video.mp4",
    ]) {
      const r = validateImportUrl(u);
      expect(r.ok).toBe(false);
    }
  });

  it("blocks link-local / metadata and non-canonical IP forms (W8-D02)", () => {
    for (const u of [
      "http://169.254.169.254/latest/meta-data.mp4", // cloud metadata, link-local
      "http://169.254.1.1/song.mp3",
      "http://172.16.0.9/video.mp4",
      "http://[::1]/song.mp3",
      "http://2852039166/song.mp3", // decimal spelling of 169.254.169.254
      "http://0xa9fea9fe/song.mp3", // hex spelling of 169.254.169.254
      "http://2130706433/video.mp4", // decimal spelling of 127.0.0.1
    ]) {
      const r = validateImportUrl(u);
      expect(r.ok, u).toBe(false);
    }
  });

  it("still accepts ordinary public direct-media URLs (W8-D02)", () => {
    for (const u of [
      "https://8.8.8.8/song.mp3",
      "https://172.32.0.1/video.mp4", // just outside 172.16/12
      "https://cdn.example.com/video.MP4",
    ]) {
      expect(validateImportUrl(u).ok, u).toBe(true);
    }
  });
});

describe("media-importer fetch path (W8-D02)", () => {
  it("fetchDirectMedia goes through the house guard — no blind redirect following", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(
      fileURLToPath(new URL("../media-importer.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toContain("fetchPublicUrl(url, {");
    expect(src).not.toContain('redirect: "follow"');
    expect(src).toContain("isPublicIp(bareHost)");
  });
});

describe("validateImportUrl — Twitch (Auto-Clipper Step 1)", () => {
  it("accepts Twitch VOD URLs as platform sources", () => {
    const r = validateImportUrl("https://www.twitch.tv/videos/1234567890");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.source).toBe("platform");
      expect(r.value.host).toBe("www.twitch.tv");
    }
  });

  it("accepts Twitch channel URLs (bare and www, with /videos)", () => {
    for (const u of [
      "https://twitch.tv/somechannel",
      "https://www.twitch.tv/somechannel",
      "https://www.twitch.tv/somechannel/videos",
    ]) {
      expect(validateImportUrl(u).ok).toBe(true);
    }
  });

  it("still rejects Twitch lookalike hosts", () => {
    for (const u of [
      "https://twitch.tv.evil.com/videos/123",
      "https://nottwitch.tv/videos/123",
      "https://evil-twitch.tv/somechannel",
    ]) {
      expect(validateImportUrl(u).ok).toBe(false);
    }
  });
});

describe("parseYtDlpPrintMeta", () => {
  it("maps title, uploader, canonical URL, and duration positionally", () => {
    const meta = parseYtDlpPrintMeta(
      "Big Stream Night\nsomechannel\nhttps://www.twitch.tv/videos/1234567890\n7542.4\nNA\n",
    );
    expect(meta).toEqual({
      title: "Big Stream Night",
      creatorName: "somechannel",
      canonicalUrl: "https://www.twitch.tv/videos/1234567890",
      durationSec: 7542,
    });
  });

  it("maps NA fields to null — never guessed", () => {
    const meta = parseYtDlpPrintMeta("Only A Title\nNA\nNA\nNA\nNA\n");
    expect(meta.title).toBe("Only A Title");
    expect(meta.creatorName).toBeNull();
    expect(meta.canonicalUrl).toBeNull();
    expect(meta.durationSec).toBeNull();
  });

  it("yields all nulls on empty output", () => {
    expect(parseYtDlpPrintMeta("")).toEqual({
      title: null, creatorName: null, canonicalUrl: null, durationSec: null,
    });
  });
});

describe("importJobSourceMeta", () => {
  it("reads {title, creatorName, sourceUrl, durationSec} off the job record", () => {
    const job = makeJob({
      title: "Big Stream Night",
      creatorName: "somechannel",
      canonicalSourceUrl: "https://www.twitch.tv/videos/1234567890",
      durationSec: 7542,
    });
    expect(importJobSourceMeta(job)).toEqual({
      title: "Big Stream Night",
      creatorName: "somechannel",
      sourceUrl: "https://www.twitch.tv/videos/1234567890",
      durationSec: 7542,
    });
  });

  it("falls back to the pasted URL and nulls when nothing was captured", () => {
    const job = makeJob();
    const meta = importJobSourceMeta(job);
    expect(meta.sourceUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(meta.creatorName).toBeNull();
    expect(meta.durationSec).toBeNull();
  });
});

describe("buildYtDlpArgs — clipper options", () => {
  it("prints the attribution metadata fields in order", () => {
    const args = buildYtDlpArgs("https://www.twitch.tv/videos/1", "video", "/tmp/dl.%(ext)s");
    const prints = args.filter((a, i) => args[i - 1] === "--print");
    expect(prints).toEqual(["%(title)s", "%(uploader)s", "%(webpage_url)s", "%(duration)s", "NA"]);
  });

  it("audio mode selects the audio-only format and skips extraction", () => {
    const args = buildYtDlpArgs("https://www.twitch.tv/videos/1", "video", "/tmp/dl.%(ext)s", { mode: "audio" });
    const fIdx = args.indexOf("-f");
    expect(args[fIdx + 1]).toBe("bestaudio/best");
    expect(args).not.toContain("--extract-audio");
    expect(args).not.toContain("--merge-output-format");
    expect(args[args.length - 1]).toBe("https://www.twitch.tv/videos/1");
  });

  it("honors a raised byte cap only when one is passed", () => {
    const raised = buildYtDlpArgs("https://www.twitch.tv/videos/1", "video", "/tmp/dl.%(ext)s", { maxBytes: CLIPPER_MAX_IMPORT_BYTES });
    expect(raised[raised.indexOf("--max-filesize") + 1]).toBe(String(CLIPPER_MAX_IMPORT_BYTES));
    const standard = buildYtDlpArgs("https://www.twitch.tv/videos/1", "video", "/tmp/dl.%(ext)s");
    expect(standard[standard.indexOf("--max-filesize") + 1]).toBe(String(MAX_IMPORT_BYTES));
  });
});

describe("capsForImportJob", () => {
  it("keeps standard caps for unflagged jobs", () => {
    const caps = capsForImportJob({});
    expect(caps.maxBytes).toBe(MAX_IMPORT_BYTES);
    expect(caps.maxLabel).toBe("500 MB");
  });

  it("raises caps only for clipper-flagged jobs", () => {
    const caps = capsForImportJob({ clipper: true });
    expect(caps.maxBytes).toBe(CLIPPER_MAX_IMPORT_BYTES);
    expect(caps.timeoutMs).toBe(CLIPPER_YTDLP_TIMEOUT_MS);
    expect(CLIPPER_MAX_IMPORT_BYTES).toBeGreaterThan(MAX_IMPORT_BYTES);
    expect(CLIPPER_YTDLP_TIMEOUT_MS).toBeGreaterThan(8 * 60_000);
  });
});

describe("resolveImportFormat", () => {
  it("accepts video and audio", () => {
    expect(resolveImportFormat("video")).toBe("video");
    expect(resolveImportFormat("audio")).toBe("audio");
  });

  it("rejects anything else", () => {
    expect(resolveImportFormat("best")).toBeNull();
    expect(resolveImportFormat("")).toBeNull();
    expect(resolveImportFormat(undefined)).toBeNull();
  });
});

describe("buildYtDlpArgs", () => {
  it("never downloads playlists and caps file size", () => {
    const args = buildYtDlpArgs("https://www.youtube.com/watch?v=x", "video", "/tmp/dl.%(ext)s");
    expect(args).toContain("--no-playlist");
    expect(args).toContain("--max-filesize");
    expect(args[args.indexOf("--max-filesize") + 1]).toBe(String(MAX_IMPORT_BYTES));
  });

  it("extracts MP3 audio for audio imports", () => {
    const args = buildYtDlpArgs("https://soundcloud.com/a/b", "audio", "/tmp/dl.%(ext)s");
    expect(args).toContain("--extract-audio");
    expect(args).toContain("mp3");
    expect(args[args.length - 1]).toBe("https://soundcloud.com/a/b");
  });

  it("prefers MP4 for video imports", () => {
    const args = buildYtDlpArgs("https://www.youtube.com/watch?v=x", "video", "/tmp/dl.%(ext)s");
    const fIdx = args.indexOf("-f");
    expect(args[fIdx + 1]).toMatch(/mp4/);
    expect(args).toContain("--merge-output-format");
  });
});

describe("sanitizeFileName", () => {
  it("strips dangerous characters", () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe("etcpasswd");
    expect(sanitizeFileName("My Song (Official).mp4")).toBe("My-Song-Official.mp4");
  });

  it("falls back to a safe default", () => {
    expect(sanitizeFileName("///")).toBe("import");
  });
});

describe("runMediaImportJob success — metadata capture", () => {
  it("captures creator, canonical URL, and duration onto the job", async () => {
    const { execFile } = await import("child_process");
    const { writeFile } = await import("fs/promises");
    const objectStorage = await import("../../../lib/objectStorage");
    vi.mocked(objectStorage.uploadMediaToSupabaseStorage).mockResolvedValue("media-imports/u/x.mp4" as never);
    vi.mocked(objectStorage.refreshSupabaseStorageUrl).mockResolvedValue("https://storage.example/x.mp4" as never);

    vi.mocked(execFile).mockImplementation(((_cmd: unknown, args: unknown, opts: unknown, cb: unknown) => {
      const callback = (typeof opts === "function" ? opts : cb) as (err: Error | null, out?: { stdout: string; stderr: string }) => void;
      const argList = args as string[];
      if (argList.includes("--version")) { callback(null, { stdout: "2026.01.01", stderr: "" }); return {} as never; }
      // Download invocation: emit the --print metadata block and write the file.
      const template = argList[argList.indexOf("-o") + 1]!;
      void writeFile(template.replace("%(ext)s", "mp4"), Buffer.from("fake-video-bytes")).then(() => {
        callback(null, {
          stdout: "Big Stream Night\nsomechannel\nhttps://www.twitch.tv/videos/1234567890\n7542\nNA\n",
          stderr: "",
        });
      });
      return {} as never;
    }) as never);

    const job = makeJob({
      sourceUrl: "https://www.twitch.tv/videos/1234567890",
      sourceHost: "www.twitch.tv",
    });
    await runMediaImportJob(job);

    expect(job.status).toBe("done");
    expect(job.title).toBe("Big Stream Night");
    expect(job.creatorName).toBe("somechannel");
    expect(job.canonicalSourceUrl).toBe("https://www.twitch.tv/videos/1234567890");
    expect(job.durationSec).toBe(7542);
    expect(importJobSourceMeta(job)).toEqual({
      title: "Big Stream Night",
      creatorName: "somechannel",
      sourceUrl: "https://www.twitch.tv/videos/1234567890",
      durationSec: 7542,
    });
  });
});

describe("runMediaImportJob failure", () => {
  it("marks the job failed and refunds when yt-dlp is unavailable", async () => {
    // findYtDlp probes candidates; make every probe fail.
    const { execFile } = await import("child_process");
    vi.mocked(execFile).mockImplementation(((_cmd: unknown, args: unknown, opts: unknown, cb: unknown) => {
      const callback = (typeof opts === "function" ? opts : cb) as (err: Error) => void;
      callback(new Error("not found"));
      return {} as never;
    }) as never);

    const job = makeJob();
    await runMediaImportJob(job);

    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/downloader/i);
    expect(mockRefund).toHaveBeenCalledWith(
      job.userId,
      MEDIA_IMPORT_CREDIT_COST,
      expect.objectContaining({ action: expect.stringMatching(/refund/i) }),
    );
  });

  it("exposes the job through the getter", () => {
    const job = makeJob({ id: "getter-test" });
    // jobs map is internal; the getter returns undefined for unknown ids
    expect(getMediaImportJob("nope")).toBeUndefined();
    expect(getMediaImportJob("getter-test")).toBeUndefined(); // not registered until POST
    expect(job.id).toBe("getter-test");
  });
});
