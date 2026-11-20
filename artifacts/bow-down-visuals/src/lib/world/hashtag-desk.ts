/**
 * hashtag-desk.ts — the pure logic behind the World's Hashtag
 * desk (Stack 50 wave 3, item B-10): the hashtag hub the 2D site
 * serves at /hashtag/:tag (pages/hashtag.tsx) — shorts + videos
 * + tracks + challenges aggregated for one tag — and the World
 * had no form for. In the Shorts desk the same tags rendered as
 * inert <span> chips; those chips are now buttons that hand the
 * tag to this desk through the panel-payload channel
 * (panel-payload.ts, kind "hashtag", addressed to the
 * community-hall station both desks stack in), so the doorway
 * the 2D hub promises exists in-World too.
 *
 * THE RAIL IS THE PAGE'S OWN — no parallel API:
 *   GET /api/hashtag/:tag   (routes/shorts.ts — public, no auth)
 * The response shape is the page's own HashtagData, narrowed
 * strictly below: a payload that isn't that shape parses to
 * null and the desk renders its failed state with a retry —
 * a failed load never reads as an empty hub (the page's own
 * Stack-28 honesty ruling, carried here word for word in
 * spirit). Tag normalization mirrors the rail's: trim, strip
 * leading #s, lowercase; the rail 400s anything over 60 chars
 * and the desk refuses to fire such a tag at all.
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/HashtagDesk.tsx is the
 * shell that fetches and renders.
 */

export interface HashtagMedia {
  id: string;
  title: string;
  videoUrl: string | null;
  audioUrl: string | null;
  thumbnailUrl: string | null;
  viewCount: number;
  playCount: number;
  likeCount: number;
  downloadPriceCents: number;
  creatorSlug: string;
  creatorName: string;
  creatorAvatarUrl: string | null;
}

export interface HashtagChallenge {
  slug: string;
  title: string;
  hashtag: string;
  entryCount: number;
  prizeText: string;
}

export interface HashtagHub {
  tag: string;
  shorts: HashtagMedia[];
  videos: HashtagMedia[];
  tracks: HashtagMedia[];
  challenges: HashtagChallenge[];
}

/** The tag as the rail normalizes it: trimmed, leading #s
 *  stripped, lowercased. Empty or over the rail's 60-char cap
 *  is not a tag the desk will fire. */
export function normalizeHashtag(raw: string): string | null {
  const tag = raw.trim().replace(/^#+/, "").toLowerCase();
  if (!tag || tag.length > 60) return null;
  return tag;
}

/** The hub's rail — the page's exact path for the tag. */
export function hashtagPath(tag: string): string {
  return `/api/hashtag/${encodeURIComponent(tag)}`;
}

/** The challenge's own rail (Stack 50 wave 4, B4-14) — the path
 *  the 2D challenge page reads for one challenge
 *  (GET /api/challenges/:slug, public). A hub challenge row
 *  opens its challenge in-World on this rail; the standings
 *  shaping is the games lobby's (games-lobby.ts
 *  parseChallengeStandings — the Contests Wall reads the same
 *  rail the same way), reused not re-derived. */
export function hashtagChallengePath(slug: string): string {
  return `/api/challenges/${encodeURIComponent(slug)}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function parseMedia(v: unknown): HashtagMedia | null {
  if (!isRecord(v)) return null;
  if (typeof v["id"] !== "string" || typeof v["title"] !== "string") return null;
  const creator = v["creator"];
  if (!isRecord(creator) || typeof creator["slug"] !== "string" || typeof creator["display_name"] !== "string") {
    return null;
  }
  return {
    id: v["id"],
    title: v["title"],
    videoUrl: typeof v["video_url"] === "string" ? v["video_url"] : null,
    audioUrl: typeof v["audio_url"] === "string" ? v["audio_url"] : null,
    thumbnailUrl:
      typeof v["thumbnail_url"] === "string" ? v["thumbnail_url"]
      : typeof v["artwork_url"] === "string" ? v["artwork_url"]
      : null,
    viewCount: num(v["view_count"]),
    playCount: num(v["play_count"]),
    likeCount: num(v["like_count"]),
    downloadPriceCents: num(v["download_price_cents"]),
    creatorSlug: creator["slug"],
    creatorName: creator["display_name"],
    creatorAvatarUrl: typeof creator["avatar_url"] === "string" ? creator["avatar_url"] : null,
  };
}

function parseMediaList(v: unknown): HashtagMedia[] | null {
  if (!Array.isArray(v)) return null;
  const rows: HashtagMedia[] = [];
  for (const row of v) {
    const parsed = parseMedia(row);
    if (!parsed) return null;
    rows.push(parsed);
  }
  return rows;
}

function parseChallenge(v: unknown): HashtagChallenge | null {
  if (!isRecord(v)) return null;
  if (typeof v["slug"] !== "string" || typeof v["title"] !== "string" || typeof v["hashtag"] !== "string") {
    return null;
  }
  return {
    slug: v["slug"],
    title: v["title"],
    hashtag: v["hashtag"],
    entryCount: num(v["entry_count"]),
    prizeText: typeof v["prize_text"] === "string" ? v["prize_text"] : "",
  };
}

/** GET /api/hashtag/:tag → the hub, or null when the payload
 *  isn't the rail's shape (the desk reports a failed load —
 *  never an invented "nothing tagged"). */
export function parseHashtagHub(payload: unknown): HashtagHub | null {
  if (!isRecord(payload)) return null;
  if (typeof payload["tag"] !== "string" || !payload["tag"]) return null;
  const shorts = parseMediaList(payload["shorts"]);
  const videos = parseMediaList(payload["videos"]);
  const tracks = parseMediaList(payload["tracks"]);
  if (!shorts || !videos || !tracks) return null;
  if (!Array.isArray(payload["challenges"])) return null;
  const challenges: HashtagChallenge[] = [];
  for (const row of payload["challenges"]) {
    const parsed = parseChallenge(row);
    if (!parsed) return null;
    challenges.push(parsed);
  }
  return { tag: payload["tag"], shorts, videos, tracks, challenges };
}

/** The header count the page shows: shorts + videos + tracks. */
export function hashtagContentCount(hub: HashtagHub): number {
  return hub.shorts.length + hub.videos.length + hub.tracks.length;
}

/** The page's count format, mirrored: 999 / 1.0K / 1.0M. */
export function fmtHashtagCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}
