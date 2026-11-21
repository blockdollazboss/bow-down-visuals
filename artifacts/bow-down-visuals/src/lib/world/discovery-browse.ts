/**
 * discovery-browse.ts — the pure logic behind the World's
 * Discovery Browse desk (Stack 50 wave 4, item B4-09): the 2D
 * discovery taxonomy — browse-by-vertical (/browse,
 * pages/discovery/browse.tsx), browse-by-genre (/genres,
 * pages/discovery/genres.tsx), one genre's hub (/genre/:genre,
 * pages/discovery/genre.tsx) and one lane's hub
 * (/vertical/:vertical, pages/discovery/vertical.tsx) — had no
 * World form. A walker could only search (ExploreDesk) or read
 * charts; the catalog's own taxonomy was a 2D-only door. This
 * desk stacks in the Community Hall beside ExploreDesk, on the
 * pages' own rails.
 *
 * THE RAILS ARE THE PAGES' OWN — no parallel API:
 *   GET /api/discovery/verticals            every lane + counts
 *   GET /api/discovery/genres?vertical=     every genre + counts
 *   GET /api/discovery/genre/:genre?limit=12&vertical=
 *                                           one genre's creators,
 *                                           tracks and videos
 *   GET /api/discovery/vertical/:vertical?limit=8
 *                                           one lane's creators,
 *                                           tracks, videos, fresh
 *                                           drops and rising
 * All four are public rails (the pages fetch them with no
 * token), so guests browse the taxonomy too.
 *
 * THE SHAPES, narrowed from the rails' own answers: the detail
 * rails join the creator profile flat onto each track/video row
 * (slug / display_name / avatar_url beside the media fields —
 * the discovery route's PROFILE_COLS), and they do NOT select
 * audio_url / video_url for these two payloads, so a row's
 * media URL narrows to null unless a future rail starts sending
 * one — the desk plays a row in-World when its URL is present
 * and otherwise renders it the way ExploreDesk renders its
 * items: a named row, in the room, never an ejection to 2D.
 *
 * HONESTY: a payload whose container is missing or the wrong
 * shape parses to null and the desk renders its failed state
 * with a retry — a failed load never reads as an empty lane or
 * an unclaimed genre (the 2D pages' own Stack-28 honesty
 * ruling, carried here). A malformed ROW drops out rather than
 * rendering as an invented creator or drop.
 *
 * WAVE 5 (B5-03) — the creator rows act: a FOLLOW toggle on the
 * discovery follow rails (the ChartsBoard's seam, the pages'
 * own useFollowStates pattern — members only, as on the pages)
 * and a PROFILE DOOR: the row's name/avatar walks the walker
 * into that creator's palace room (creator:<slug> — the
 * in-World form of the 2D card's /artist/:slug link).
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/DiscoveryBrowseDesk.tsx
 * is the shell that fetches and renders.
 */

export const DISCOVERY_VERTICALS_PATH = "/api/discovery/verticals";

/** The genres page's own rail: all lanes, or one lane's genres
 *  when the walker picked a vertical chip first. */
export function discoveryGenresPath(vertical: string | null): string {
  return vertical
    ? `/api/discovery/genres?vertical=${encodeURIComponent(vertical)}`
    : "/api/discovery/genres";
}

/** The genre page's own rail (its exact limit), carrying the
 *  lane filter through when the walker arrived with one. */
export function discoveryGenrePath(genre: string, vertical: string | null): string {
  const base = `/api/discovery/genre/${encodeURIComponent(genre)}?limit=12`;
  return vertical ? `${base}&vertical=${encodeURIComponent(vertical)}` : base;
}

/** The vertical page's own rail (its exact limit). */
export function discoveryVerticalPath(vertical: string): string {
  return `/api/discovery/vertical/${encodeURIComponent(vertical)}?limit=8`;
}

/** The batched follow-state read for the creator rows on show
 *  (B5-03) — the genre/vertical pages' own pattern
 *  (useFollowStates) and the ChartsBoard's: one GET
 *  /api/discovery/following?ids= for every row's profile id,
 *  members only. The toggle itself rides the charts seam's
 *  rails (lib/world/charts-board followUrl / followRequest /
 *  followStateFromResponse / normalizeFollowStates) — imported,
 *  never re-derived, so a follow made here and a follow made
 *  on the Charts board can never disagree. */
export function discoveryFollowingPath(ids: string[]): string {
  return `/api/discovery/following?ids=${encodeURIComponent(ids.join(","))}`;
}

/* ─── The taxonomy lists ────────────────────────────────────────── */

export interface DiscoveryVerticalStat {
  key: string;
  label: string;
  creators: number;
  followers: number;
  plays: number;
}

export interface DiscoveryGenreRow {
  genre: string;
  items: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/** GET /api/discovery/verticals → the lane stats, or null when
 *  the payload carries no verticals array (a failed read in
 *  shape — the desk reports the failure, never an empty grid). */
export function parseDiscoveryVerticals(payload: unknown): DiscoveryVerticalStat[] | null {
  if (!isRecord(payload) || !Array.isArray(payload["verticals"])) return null;
  const rows: DiscoveryVerticalStat[] = [];
  for (const row of payload["verticals"]) {
    if (!isRecord(row) || typeof row["key"] !== "string" || !row["key"]) continue;
    rows.push({
      key: row["key"],
      label: typeof row["label"] === "string" && row["label"] ? row["label"] : row["key"],
      creators: num(row["creators"]),
      followers: num(row["followers"]),
      plays: num(row["plays"]),
    });
  }
  return rows;
}

/** GET /api/discovery/genres → the genre rows, or null on the
 *  same shape rule as the verticals. */
export function parseDiscoveryGenres(payload: unknown): DiscoveryGenreRow[] | null {
  if (!isRecord(payload) || !Array.isArray(payload["genres"])) return null;
  const rows: DiscoveryGenreRow[] = [];
  for (const row of payload["genres"]) {
    if (!isRecord(row) || typeof row["genre"] !== "string" || !row["genre"]) continue;
    rows.push({ genre: row["genre"], items: num(row["items"]) });
  }
  return rows;
}

/* ─── The detail payloads (one genre / one lane) ────────────────── */

export interface DiscoveryCreator {
  id: string;
  slug: string;
  displayName: string;
  avatarUrl: string | null;
  vertical: string;
  followerCount: number;
  totalPlays: number;
}

export interface DiscoveryTrack {
  id: string;
  title: string;
  genre: string | null;
  artworkUrl: string | null;
  /** The genre/vertical rails do not select audio_url today;
   *  when one is present the desk plays the row in-World. */
  audioUrl: string | null;
  playCount: number;
  likeCount: number;
  creatorSlug: string;
  creatorName: string;
}

export interface DiscoveryVideo {
  id: string;
  title: string;
  genre: string | null;
  thumbnailUrl: string | null;
  /** Same rule as the track's audioUrl. */
  videoUrl: string | null;
  viewCount: number;
  likeCount: number;
  creatorSlug: string;
  creatorName: string;
}

export interface DiscoveryFreshDrop {
  kind: string;
  id: string;
  title: string;
  thumb: string | null;
  playCount: number;
  creatorName: string;
}

export interface DiscoveryGenreDetail {
  genre: string;
  tracks: DiscoveryTrack[];
  videos: DiscoveryVideo[];
  creators: DiscoveryCreator[];
}

export interface DiscoveryVerticalDetail {
  vertical: string;
  label: string;
  creators: DiscoveryCreator[];
  tracks: DiscoveryTrack[];
  videos: DiscoveryVideo[];
  fresh: DiscoveryFreshDrop[];
  rising: DiscoveryCreator[];
}

function parseCreator(v: unknown): DiscoveryCreator | null {
  if (!isRecord(v)) return null;
  if (typeof v["id"] !== "string" || !v["id"] || typeof v["slug"] !== "string") return null;
  return {
    id: v["id"],
    slug: v["slug"],
    displayName: typeof v["display_name"] === "string" && v["display_name"] ? v["display_name"] : v["slug"],
    avatarUrl: strOrNull(v["avatar_url"]),
    vertical: typeof v["vertical"] === "string" ? v["vertical"] : "",
    followerCount: num(v["follower_count"]),
    totalPlays: num(v["total_plays"]),
  };
}

function parseTrack(v: unknown): DiscoveryTrack | null {
  if (!isRecord(v)) return null;
  if (typeof v["id"] !== "string" || !v["id"] || typeof v["title"] !== "string") return null;
  return {
    id: v["id"],
    title: v["title"],
    genre: strOrNull(v["genre"]),
    artworkUrl: strOrNull(v["artwork_url"]),
    audioUrl: strOrNull(v["audio_url"]),
    playCount: num(v["play_count"]),
    likeCount: num(v["like_count"]),
    creatorSlug: typeof v["slug"] === "string" ? v["slug"] : "",
    creatorName: typeof v["display_name"] === "string" ? v["display_name"] : "",
  };
}

function parseVideo(v: unknown): DiscoveryVideo | null {
  if (!isRecord(v)) return null;
  if (typeof v["id"] !== "string" || !v["id"] || typeof v["title"] !== "string") return null;
  return {
    id: v["id"],
    title: v["title"],
    genre: strOrNull(v["genre"]),
    thumbnailUrl: strOrNull(v["thumbnail_url"]),
    videoUrl: strOrNull(v["video_url"]),
    viewCount: num(v["view_count"]),
    likeCount: num(v["like_count"]),
    creatorSlug: typeof v["slug"] === "string" ? v["slug"] : "",
    creatorName: typeof v["display_name"] === "string" ? v["display_name"] : "",
  };
}

function parseFresh(v: unknown): DiscoveryFreshDrop | null {
  if (!isRecord(v)) return null;
  if (typeof v["id"] !== "string" || !v["id"] || typeof v["title"] !== "string") return null;
  return {
    kind: typeof v["kind"] === "string" ? v["kind"] : "track",
    id: v["id"],
    title: v["title"],
    thumb: strOrNull(v["thumb"]),
    playCount: num(v["play_count"]),
    creatorName: typeof v["display_name"] === "string" ? v["display_name"] : "",
  };
}

function list<T>(v: unknown, parse: (row: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  return v.map(parse).filter((r): r is T => r !== null);
}

/** GET /api/discovery/genre/:genre → the genre's hub, or null
 *  when any of its three shelves is missing (shape drift is a
 *  failed load, never an invented empty genre). */
export function parseDiscoveryGenreDetail(payload: unknown): DiscoveryGenreDetail | null {
  if (!isRecord(payload) || typeof payload["genre"] !== "string" || !payload["genre"]) return null;
  const tracks = list(payload["tracks"], parseTrack);
  const videos = list(payload["videos"], parseVideo);
  const creators = list(payload["creators"], parseCreator);
  if (!tracks || !videos || !creators) return null;
  return { genre: payload["genre"], tracks, videos, creators };
}

/** GET /api/discovery/vertical/:vertical → the lane's hub, on
 *  the same shape rule (fresh drops ride the rail's
 *  new_this_week key, exactly as the page reads it). */
export function parseDiscoveryVerticalDetail(payload: unknown): DiscoveryVerticalDetail | null {
  if (!isRecord(payload) || typeof payload["vertical"] !== "string" || !payload["vertical"]) return null;
  const creators = list(payload["creators"], parseCreator);
  const tracks = list(payload["tracks"], parseTrack);
  const videos = list(payload["videos"], parseVideo);
  const fresh = list(payload["new_this_week"], parseFresh);
  const rising = list(payload["rising"], parseCreator);
  if (!creators || !tracks || !videos || !fresh || !rising) return null;
  return {
    vertical: payload["vertical"],
    label: typeof payload["label"] === "string" && payload["label"] ? payload["label"] : payload["vertical"],
    creators,
    tracks,
    videos,
    fresh,
    rising,
  };
}

/** A detail is honestly empty when every shelf the rail sent
 *  is empty — the desk's empty state, distinct from a failure. */
export function discoveryGenreDetailEmpty(d: DiscoveryGenreDetail): boolean {
  return d.tracks.length === 0 && d.videos.length === 0 && d.creators.length === 0;
}

export function discoveryVerticalDetailEmpty(d: DiscoveryVerticalDetail): boolean {
  return (
    d.creators.length === 0 && d.tracks.length === 0 && d.videos.length === 0 &&
    d.fresh.length === 0 && d.rising.length === 0
  );
}

/** The pages' count format, mirrored (lib/streaming formatCount
 *  as the browse/genres pages print it): 999 / 1.0K / 1.0M. */
export function fmtDiscoveryCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}
