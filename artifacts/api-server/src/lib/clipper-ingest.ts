/**
 * Auto-Clipper ingest — source resolution (Step 1).
 *
 * The clipper's front door takes either a pasted link or — Twitch
 * only — a bare creator name, and resolves it to ONE concrete public
 * source the member can confirm before any scan charge: the found-
 * source card (title, creator, length, thumbnail). Resolution is
 * read-only metadata work over yt-dlp; it downloads nothing and
 * charges nothing.
 *
 * Scope (owner ruling, Nov 14, 2026): public sources are in scope,
 * including other creators' public streams. Attribution is carried by
 * design — the creator name and canonical source URL resolved here
 * ride every clip cut from the source — and the DMCA rail
 * (POST /api/dmca/report) is the objection path.
 *
 * The yt-dlp executor is injectable (`YtDlpRunner`) so tests drive the
 * resolver with fakes; the default runner shells yt-dlp the same way
 * the Media Importer does (standalone binary, `python3 -m yt_dlp`
 * fallback). A resolution that can't be proven returns a typed
 * ClipperResolveError — never a guessed source.
 */
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export type ClipperKind = "twitch" | "youtube";

/** A resolved, confirmable clipper source. Uncaptured fields are null. */
export interface ClipperSource {
  kind: ClipperKind;
  /** Canonical URL of the concrete video/VOD that will be scanned. */
  sourceUrl: string;
  title: string;
  /** Source creator / channel name — the attribution credit. */
  creatorName: string | null;
  durationSec: number | null;
  thumbnailUrl: string | null;
}

export type ClipperResolveErrorCode =
  | "INVALID_QUERY"
  | "UNSUPPORTED_HOST"
  | "NOT_FOUND"
  | "RESOLUTION_FAILED";

/** Typed resolution failure — carries the HTTP status the route answers. */
export class ClipperResolveError extends Error {
  readonly code: ClipperResolveErrorCode;
  readonly status: number;
  constructor(code: ClipperResolveErrorCode, status: number, message: string) {
    super(message);
    this.name = "ClipperResolveError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Injectable yt-dlp executor: runs yt-dlp with the given args and
 * resolves with its stdout. Rejects on any failure (missing binary,
 * non-zero exit, timeout) — the resolver maps that to an honest error.
 */
export type YtDlpRunner = (args: string[]) => Promise<string>;

/** Metadata lookups are small JSON reads; two minutes is generous. */
const RESOLVE_TIMEOUT_MS = 2 * 60_000;

let ytDlpProbe: Promise<{ cmd: string; args: string[] } | null> | undefined;

function findYtDlp(): Promise<{ cmd: string; args: string[] } | null> {
  ytDlpProbe ??= (async () => {
    for (const candidate of [
      { cmd: "yt-dlp", args: [] as string[] },
      { cmd: "python3", args: ["-m", "yt_dlp"] },
    ]) {
      try {
        await execFileAsync(candidate.cmd, [...candidate.args, "--version"], { timeout: 15_000 });
        return candidate;
      } catch {
        /* try the next candidate */
      }
    }
    return null;
  })();
  return ytDlpProbe;
}

/** The production runner: shells yt-dlp exactly like the Media Importer. */
export const defaultYtDlpRunner: YtDlpRunner = async (args) => {
  const ytdlp = await findYtDlp();
  if (!ytdlp) {
    throw new Error("The media downloader isn't available on this server right now — try again later.");
  }
  const result = await execFileAsync(ytdlp.cmd, [...ytdlp.args, ...args], {
    timeout: RESOLVE_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return result.stdout ?? "";
};

/* ─── Host + shape rules ────────────────────────────────────────────────
   Mirrors the Media Importer's allowlist for the two clipper kinds.
   Only the shapes the clipper can actually scan are accepted: Twitch
   VODs and channels, YouTube videos. */

const TWITCH_HOSTS = new Set(["twitch.tv", "www.twitch.tv"]);
const YOUTUBE_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
]);

/** Twitch login names: 3–25 chars, letters/digits/underscore. */
const TWITCH_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_]{2,24}$/;

function looksLikeUrl(query: string): boolean {
  return /^https?:\/\//i.test(query) || /^(www\.)?(twitch\.tv|youtube\.com|youtu\.be|m\.youtube\.com)\//i.test(query);
}

function parseUrl(query: string): URL {
  const withScheme = /^https?:\/\//i.test(query) ? query : `https://${query}`;
  try {
    return new URL(withScheme);
  } catch {
    throw new ClipperResolveError("INVALID_QUERY", 400, "That doesn't look like a valid link — include the full URL.");
  }
}

/** Canonicalize a Twitch URL to a VOD URL, or extract its channel name. */
function classifyTwitchUrl(parsed: URL): { vodUrl: string } | { channel: string } {
  const segments = parsed.pathname.split("/").filter((s) => s.length > 0);
  if (segments.length === 2 && segments[0] === "videos" && /^\d+$/.test(segments[1]!)) {
    return { vodUrl: `https://www.twitch.tv/videos/${segments[1]}` };
  }
  if (segments.length >= 1 && TWITCH_NAME_RE.test(segments[0]!)) {
    // /<channel> and /<channel>/videos both name the channel.
    if (segments.length === 1 || (segments.length === 2 && segments[1] === "videos")) {
      return { channel: segments[0]!.toLowerCase() };
    }
  }
  throw new ClipperResolveError(
    "INVALID_QUERY", 400,
    "That Twitch link isn't a VOD or a channel — paste a twitch.tv/videos/… link or a channel link.",
  );
}

/** Canonicalize a YouTube URL to its watch URL. */
function canonicalizeYouTubeUrl(parsed: URL): string {
  const host = parsed.hostname.toLowerCase();
  let videoId: string | null = null;
  if (host === "youtu.be") {
    videoId = parsed.pathname.split("/").filter((s) => s.length > 0)[0] ?? null;
  } else if (parsed.pathname === "/watch") {
    videoId = parsed.searchParams.get("v");
  } else {
    const m = /^\/(?:shorts|live|embed)\/([^/?#]+)/.exec(parsed.pathname);
    if (m) videoId = m[1]!;
  }
  if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
    throw new ClipperResolveError(
      "INVALID_QUERY", 400,
      "That YouTube link isn't a video — paste a link to the video itself.",
    );
  }
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/* ─── yt-dlp JSON reads ───────────────────────────────────────────────── */

interface YtDlpVideoJson {
  title?: unknown;
  uploader?: unknown;
  channel?: unknown;
  duration?: unknown;
  thumbnail?: unknown;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asDuration(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

async function runJson(runner: YtDlpRunner, args: string[], failureMessage: string): Promise<Record<string, unknown>> {
  let stdout: string;
  try {
    stdout = await runner(args);
  } catch {
    throw new ClipperResolveError("RESOLUTION_FAILED", 502, failureMessage);
  }
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new ClipperResolveError("RESOLUTION_FAILED", 502, failureMessage);
  }
}

/** Fetch one video's metadata and shape it as a ClipperSource. */
async function fetchSource(kind: ClipperKind, canonicalUrl: string, runner: YtDlpRunner): Promise<ClipperSource> {
  const json = (await runJson(
    runner,
    ["--no-playlist", "--no-warnings", "--no-progress", "--socket-timeout", "30", "-J", canonicalUrl],
    "Couldn't read that source — it may be private, removed, or region-locked.",
  )) as YtDlpVideoJson;
  const title = asString(json.title);
  if (!title) {
    throw new ClipperResolveError("NOT_FOUND", 404, "Couldn't find a playable video at that link.");
  }
  return {
    kind,
    sourceUrl: canonicalUrl,
    title: title.slice(0, 300),
    creatorName: asString(json.uploader) ?? asString(json.channel),
    durationSec: asDuration(json.duration),
    thumbnailUrl: asString(json.thumbnail),
  };
}

/**
 * Resolve a Twitch channel to its LATEST VOD: a flat-playlist read of
 * the channel's videos page, first entry, then that VOD's metadata.
 * A channel with no VODs is an honest NOT_FOUND — never a guess.
 */
async function resolveLatestTwitchVod(channel: string, runner: YtDlpRunner): Promise<ClipperSource> {
  const channelVideosUrl = `https://www.twitch.tv/${channel}/videos`;
  const json = await runJson(
    runner,
    ["--flat-playlist", "--playlist-end", "1", "--no-warnings", "--no-progress", "--socket-timeout", "30", "-J", channelVideosUrl],
    `Couldn't look up ${channel} on Twitch — the channel may not exist or Twitch may be unreachable.`,
  );
  const entries = Array.isArray(json["entries"]) ? (json["entries"] as Array<Record<string, unknown>>) : [];
  const first = entries.find((e) => e && typeof e === "object");
  if (!first) {
    throw new ClipperResolveError("NOT_FOUND", 404, `No public VODs found for ${channel} — the channel may have no saved streams.`);
  }
  // Flat entries carry the VOD url (or just its numeric id).
  let vodUrl: string | null = null;
  const entryUrl = asString(first["url"]);
  const entryId = first["id"] !== undefined && first["id"] !== null ? String(first["id"]) : null;
  if (entryUrl) {
    try {
      const classified = classifyTwitchUrl(new URL(entryUrl));
      if ("vodUrl" in classified) vodUrl = classified.vodUrl;
    } catch { /* fall through to the id */ }
  }
  if (!vodUrl && entryId && /^\d+$/.test(entryId)) {
    vodUrl = `https://www.twitch.tv/videos/${entryId}`;
  }
  if (!vodUrl) {
    throw new ClipperResolveError("RESOLUTION_FAILED", 502, `Found ${channel}'s videos but couldn't identify the latest VOD.`);
  }
  const source = await fetchSource("twitch", vodUrl, runner);
  // The channel the member named is the creator when yt-dlp's own
  // uploader field comes back empty — it is the lookup key, not a guess.
  if (!source.creatorName) source.creatorName = channel;
  return source;
}

/**
 * Resolve a clipper source query to a concrete, confirmable source.
 *
 * - URL query: the host must belong to the kind (Twitch VOD/channel
 *   shapes; YouTube video shapes) and is canonicalized.
 * - Bare creator name (Twitch only): resolves to the channel's latest
 *   VOD. A YouTube query that isn't a link is an honest error.
 *
 * Throws ClipperResolveError on any failure — never returns a guessed
 * or partial source.
 */
export async function resolveClipperSource(
  input: { kind: ClipperKind; query: string },
  runner: YtDlpRunner = defaultYtDlpRunner,
): Promise<ClipperSource> {
  const kind = input?.kind;
  if (kind !== "twitch" && kind !== "youtube") {
    throw new ClipperResolveError("INVALID_QUERY", 400, "Pick a source kind: twitch or youtube.");
  }
  const query = (input.query ?? "").trim();
  if (!query) {
    throw new ClipperResolveError("INVALID_QUERY", 400, kind === "twitch" ? "Type a creator name or paste a Twitch link." : "Paste a YouTube link.");
  }
  if (query.length > 2048) {
    throw new ClipperResolveError("INVALID_QUERY", 400, "That query is too long to be a link or a creator name.");
  }

  if (looksLikeUrl(query)) {
    const parsed = parseUrl(query);
    const host = parsed.hostname.toLowerCase();
    if (kind === "twitch") {
      if (!TWITCH_HOSTS.has(host)) {
        throw new ClipperResolveError("UNSUPPORTED_HOST", 400, "That link isn't a Twitch link — switch the source kind or paste a twitch.tv link.");
      }
      const classified = classifyTwitchUrl(parsed);
      if ("vodUrl" in classified) return fetchSource("twitch", classified.vodUrl, runner);
      return resolveLatestTwitchVod(classified.channel, runner);
    }
    if (!YOUTUBE_HOSTS.has(host)) {
      throw new ClipperResolveError("UNSUPPORTED_HOST", 400, "That link isn't a YouTube link — switch the source kind or paste a youtube.com link.");
    }
    return fetchSource("youtube", canonicalizeYouTubeUrl(parsed), runner);
  }

  if (kind === "youtube") {
    throw new ClipperResolveError("INVALID_QUERY", 400, "YouTube needs a link — paste the video's URL. (Creator-name lookup is Twitch-only.)");
  }
  if (!TWITCH_NAME_RE.test(query)) {
    throw new ClipperResolveError("INVALID_QUERY", 400, "That doesn't look like a Twitch creator name or link.");
  }
  return resolveLatestTwitchVod(query.toLowerCase(), runner);
}
