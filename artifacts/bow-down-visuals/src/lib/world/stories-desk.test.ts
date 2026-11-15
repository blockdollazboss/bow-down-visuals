/**
 * stories-desk — stack-50 census item 2 pins. The Community
 * Hall's Stories desk is the 2D rail + viewer's native form,
 * so the pins hold: the seam rides the website's own story
 * rails (feed / post / view / reply — the exact paths
 * StoriesRail and StoryViewer ride); a payload that isn't
 * the feed parses to null (the desk's error state — never a
 * dressed-up empty rail); rows that cannot be labeled
 * honestly are DROPPED, never repaired; grouping is the
 * rail's own (per creator, newest first, creators by
 * recency, unviewed counted from the seen set); and the
 * rails stay FREE — no /api/stories row exists in the price
 * registry, so the desk confirms no spend, like its twin.
 *
 * TRANSLATION STATUS: the desk's palace framing
 * (worldStories.*) is en-source; the other nine catalogs
 * carry the English VERBATIM, flagged UNREVIEWED in the
 * locale pin — they are not translations.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  STORIES_FEED_PATH,
  STORIES_PATH,
  flattenStoryGroups,
  groupStories,
  storyFeedOf,
  storyReplyPath,
  storyTimeLeft,
  storyViewPath,
} from "./stories-desk";
import type { Story } from "@/lib/social-api";

const apiSrc = (rel: string) =>
  readFileSync(new URL(`../../../../api-server/src/${rel}`, import.meta.url), "utf8");
const feSrc = (rel: string) =>
  readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

const AUTHOR = {
  id: "u1",
  slug: "thycheatcode",
  display_name: "Thy Cheat Code",
  avatar_url: null,
  is_verified: true,
};

function story(id: string, profileId: string, createdAt: string, extra: object = {}): Story {
  return {
    id,
    profile_id: profileId,
    media_url: `https://cdn.example/${id}.jpg`,
    media_kind: "image",
    caption: "",
    view_count: 0,
    expires_at: "2026-11-15T12:00:00.000Z",
    created_at: createdAt,
    author: AUTHOR as Story["author"],
    ...extra,
  };
}

describe("the rails — the website's own, free", () => {
  it("reads and posts the exact paths StoriesRail + StoryViewer ride", () => {
    expect(STORIES_FEED_PATH).toBe("/api/stories/feed");
    expect(STORIES_PATH).toBe("/api/stories");
    expect(storyViewPath("s 1")).toBe("/api/stories/s%201/view");
    expect(storyReplyPath("s1")).toBe("/api/stories/s1/reply");
    const route = apiSrc("routes/social.ts");
    expect(route).toContain('router.get("/stories/feed", requireAuth');
    expect(route).toContain('router.post("/stories", requireAuth');
    expect(route).toContain('router.post("/stories/:id/view", requireAuth');
    expect(route).toContain('router.post("/stories/:id/reply", requireAuth');
    const rail = feSrc("components/social/StoriesRail.tsx");
    expect(rail).toContain('"/api/stories/feed"');
    expect(rail).toContain('"/api/stories"');
  });

  it("stories carry no registry price — the desk confirms no spend, like the twin", () => {
    const costs = feSrc("lib/credit-costs.ts");
    expect(costs).not.toContain('"/api/stories"');
    expect(costs).not.toContain('"/api/stories/feed"');
  });
});

describe("the parse — honesty guards", () => {
  it("a well-formed feed parses; malformed rows drop, never get repaired", () => {
    const feed = storyFeedOf({
      stories: [
        story("a", "p1", "2026-11-14T10:00:00.000Z"),
        { id: "b", profile_id: "p1" }, // no media — cannot render honestly
        { profile_id: "p2", media_url: "https://x/y.jpg" }, // no id
        "junk",
        story("c", "p2", "2026-11-14T09:00:00.000Z", { media_kind: "video" }),
      ],
    })!;
    expect(feed.map((s) => s.id)).toEqual(["a", "c"]);
    expect(feed[1].media_kind).toBe("video");
  });

  it("a payload that isn't the feed parses to null", () => {
    expect(storyFeedOf(null)).toBeNull();
    expect(storyFeedOf({ error: "nope" })).toBeNull();
    expect(storyFeedOf({ stories: "many" })).toBeNull();
    expect(storyFeedOf({ stories: [] })).toEqual([]);
  });
});

describe("the grouping — the rail's own", () => {
  it("groups per creator, creators by recency, unviewed counted from the seen set", () => {
    const stories = [
      story("a2", "p1", "2026-11-14T11:00:00.000Z"),
      story("b1", "p2", "2026-11-14T10:30:00.000Z"),
      story("a1", "p1", "2026-11-14T09:00:00.000Z"),
    ];
    const groups = groupStories(stories, new Set(["a1"]));
    expect(groups.map((g) => g.profileId)).toEqual(["p1", "p2"]);
    expect(groups[0].stories.map((s) => s.id)).toEqual(["a2", "a1"]);
    expect(groups[0].unviewed).toBe(1);
    expect(groups[1].unviewed).toBe(1);
    expect(flattenStoryGroups(groups).map((s) => s.id)).toEqual(["a2", "a1", "b1"]);
  });

  it("the countdown clamps at zero and splits hours/minutes", () => {
    const now = Date.parse("2026-11-14T10:00:00.000Z");
    expect(storyTimeLeft("2026-11-14T12:30:00.000Z", now)).toEqual({ hours: 2, minutes: 30 });
    expect(storyTimeLeft("2026-11-14T09:00:00.000Z", now)).toEqual({ hours: 0, minutes: 0 });
  });
});
