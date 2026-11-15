/**
 * stories-desk — the seam behind the Community Hall's native
 * Stories desk (stack-50 census item 2: stories had no rail,
 * no viewer, and no posting anywhere in the World).
 *
 * Source of truth: artifacts/api-server/src/routes/social.ts
 * (the stories family) rendered on the website by
 * components/social/StoriesRail.tsx + StoryViewer.tsx. The
 * desk rides the SAME rails the rail and viewer ride:
 *   GET  /api/stories/feed        (auth) followed creators +
 *                                 own + circle, newest first,
 *                                 unexpired only
 *   POST /api/stories             (auth) { media_url, caption,
 *                                 audience } — 24h expiry is
 *                                 the server's, never the desk's
 *   POST /api/stories/:id/view    (auth) bump view_count
 *   POST /api/stories/:id/reply   (auth) reply → DM
 * Stories are FREE — there is no /api/stories row in
 * lib/credit-costs.ts, so the desk confirms no spend, exactly
 * like its 2D twin.
 *
 * Honesty rules, mirroring the house seams: a payload that
 * isn't the feed's shape parses to null (the desk's error
 * state — never a dressed-up empty rail); a row that cannot
 * be labeled honestly (no id, no author profile, no media)
 * is DROPPED, never repaired with invented values. Grouping
 * is the rail's own: one entry per creator, newest story
 * first within a creator, creators ordered by recency.
 */
import type { SocialAuthor, Story } from "@/lib/social-api";

export const STORIES_FEED_PATH = "/api/stories/feed";
export const STORIES_PATH = "/api/stories";

export function storyViewPath(storyId: string): string {
  return `/api/stories/${encodeURIComponent(storyId)}/view`;
}

export function storyReplyPath(storyId: string): string {
  return `/api/stories/${encodeURIComponent(storyId)}/reply`;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function authorOf(raw: unknown): SocialAuthor | null {
  const o = obj(raw);
  if (!o || typeof o["display_name"] !== "string") return null;
  return o as unknown as SocialAuthor;
}

function storyOf(raw: unknown): Story | null {
  const o = obj(raw);
  if (!o) return null;
  const id = typeof o["id"] === "string" ? o["id"] : "";
  const profileId = typeof o["profile_id"] === "string" ? o["profile_id"] : "";
  const mediaUrl = typeof o["media_url"] === "string" ? o["media_url"] : "";
  if (!id || !profileId || !mediaUrl) return null;
  return {
    id,
    profile_id: profileId,
    media_url: mediaUrl,
    media_kind: typeof o["media_kind"] === "string" ? o["media_kind"] : "image",
    caption: typeof o["caption"] === "string" ? o["caption"] : "",
    audience: typeof o["audience"] === "string" ? o["audience"] : undefined,
    view_count:
      typeof o["view_count"] === "number" && Number.isFinite(o["view_count"])
        ? o["view_count"]
        : 0,
    expires_at: typeof o["expires_at"] === "string" ? o["expires_at"] : "",
    created_at: typeof o["created_at"] === "string" ? o["created_at"] : "",
    author: authorOf(o["author"]),
  };
}

/** Parse the feed rail's answer. Null = the payload is not
 *  the feed (an error body, a shape drift) — the desk shows
 *  its honest error state rather than an empty rail. A
 *  genuinely quiet feed parses fine with zero stories. */
export function storyFeedOf(data: unknown): Story[] | null {
  const o = obj(data);
  if (!o || !Array.isArray(o["stories"])) return null;
  return o["stories"].map(storyOf).filter((s): s is Story => s !== null);
}

export interface StoryGroup {
  profileId: string;
  /** The group's stories in feed order (newest first). */
  stories: Story[];
  author: SocialAuthor | null;
  /** How many of the group's stories this viewer hasn't seen. */
  unviewed: number;
}

/** The rail's grouping, shared so the desk and any future
 *  consumer can never drift: group by creator in feed order,
 *  then order creators by their newest story. */
export function groupStories(stories: Story[], seen: ReadonlySet<string>): StoryGroup[] {
  const map = new Map<string, Story[]>();
  for (const s of stories) {
    const arr = map.get(s.profile_id) ?? [];
    arr.push(s);
    map.set(s.profile_id, arr);
  }
  return [...map.entries()]
    .sort(
      (a, b) =>
        new Date(b[1][0].created_at).getTime() - new Date(a[1][0].created_at).getTime(),
    )
    .map(([profileId, arr]) => ({
      profileId,
      stories: arr,
      author: arr[0].author,
      unviewed: arr.filter((s) => !seen.has(s.id)).length,
    }));
}

/** The viewer's flat walk: every group's stories, in rail order. */
export function flattenStoryGroups(groups: StoryGroup[]): Story[] {
  return groups.flatMap((g) => g.stories);
}

/** Whole hours/minutes left before a story expires — the
 *  viewer's countdown math, clamped at zero like the twin's. */
export function storyTimeLeft(
  expiresAt: string,
  now: number,
): { hours: number; minutes: number } {
  const msLeft = Math.max(0, new Date(expiresAt).getTime() - now);
  return {
    hours: Math.floor(msLeft / 3600_000),
    minutes: Math.floor((msLeft % 3600_000) / 60_000),
  };
}
