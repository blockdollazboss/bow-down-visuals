/**
 * shorts-desk.test.ts — stack50 world parity, census item 1.
 *
 * The claim under test: the in-World Shorts desk rides the EXACT
 * rails the /shorts page rides (the path builders below are the
 * page's own strings), guests are gated out of every member
 * action while never losing the watch, and every payload the
 * desk reads coerces to an honest shape — a partial payload is a
 * smaller truth, never an undefined in state.
 */
import { describe, it, expect } from "vitest";
import {
  MY_PROFILE_PATH,
  REFERRAL_CODE_PATH,
  STORE_CHECKOUT_PATH,
  clampFeedIndex,
  creatorFollowPath,
  duetSettingsPath,
  fmtShortCount,
  memberActionAllowed,
  mergeFeedItems,
  normalizeShortChildren,
  normalizeShortComments,
  parseMyProfile,
  parseRefCode,
  parseShortStoreItem,
  seedShortIntoFeed,
  shortChildrenPath,
  shortCommentsPath,
  shortLikePath,
  shortPath,
  shortPlayPath,
  shortShareText,
  shortShareUrl,
  shortsFeedPath,
  shouldCountView,
  storeItemPath,
} from "./shorts-desk";
import type { ShortItem } from "@/pages/shorts";

function makeShort(id: string, patch: Partial<ShortItem> = {}): ShortItem {
  return {
    id,
    profile_id: "prof-1",
    title: `Short ${id}`,
    video_url: `https://cdn.example/${id}.mp4`,
    thumbnail_url: null,
    description: "",
    tags: [],
    duration_sec: 30,
    view_count: 0,
    like_count: 0,
    repost_count: 0,
    comment_count: 0,
    download_price_cents: 0,
    duet_with: null,
    stitch_with: null,
    sound: null,
    duets_enabled: true,
    king_featured_at: null,
    score: 1,
    creator: { id: "prof-1", slug: "maker", display_name: "Maker", avatar_url: null },
    duet_parent: null,
    stitch_parent: null,
    duet_count: 0,
    stitch_count: 0,
    challenges: [],
    viewer_liked: false,
    viewer_following: false,
    created_at: "2026-11-01T00:00:00Z",
    ...patch,
  };
}

describe("the rails — the page's own strings", () => {
  it("feed, one short, and the keyset cursor", () => {
    expect(shortsFeedPath(null)).toBe("/api/shorts/feed");
    expect(shortsFeedPath("a b/c")).toBe("/api/shorts/feed?cursor=a%20b%2Fc");
    expect(shortPath("vid 1")).toBe("/api/shorts/vid%201");
  });

  it("engagement rails — play, like, comments, follow, the duet switch, children", () => {
    expect(shortPlayPath("v1")).toBe("/api/media/video/v1/play");
    expect(shortLikePath("v1", true)).toBe("/api/media/video/v1/like");
    expect(shortLikePath("v1", false)).toBe("/api/media/video/v1/unlike");
    expect(shortCommentsPath("v1")).toBe("/api/media/video/v1/comments");
    expect(creatorFollowPath("p1", true)).toBe("/api/creator-profiles/p1/follow");
    expect(creatorFollowPath("p1", false)).toBe("/api/creator-profiles/p1/unfollow");
    expect(duetSettingsPath("v1")).toBe("/api/videos/v1/duet-settings");
    expect(shortChildrenPath("v1", "duet")).toBe("/api/videos/v1/duets");
    expect(shortChildrenPath("v1", "stitch")).toBe("/api/videos/v1/stitches");
  });

  it("identity + the download's store rails", () => {
    expect(MY_PROFILE_PATH).toBe("/api/creator-profiles/me");
    expect(REFERRAL_CODE_PATH).toBe("/api/referrals/me");
    expect(storeItemPath("video", "v1")).toBe("/api/store/item/video/v1");
    expect(STORE_CHECKOUT_PATH).toBe("/api/store/checkout");
  });
});

describe("the guest gate — guests watch, members act", () => {
  it("a guest may never fire a member action; a member always may", () => {
    expect(memberActionAllowed(true)).toBe(false);
    expect(memberActionAllowed(false)).toBe(true);
  });
});

describe("feed shaping", () => {
  it("merge keeps order and never seats an id twice", () => {
    const prev = [makeShort("a"), makeShort("b")];
    const merged = mergeFeedItems(prev, [makeShort("b"), makeShort("c")]);
    expect(merged.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });

  it("seeding a jump target: an existing id keeps its seat, a new one takes the front", () => {
    const prev = [makeShort("a"), makeShort("b")];
    const existing = seedShortIntoFeed(prev, makeShort("b"));
    expect(existing.index).toBe(1);
    expect(existing.items.map((i) => i.id)).toEqual(["a", "b"]);
    const fresh = seedShortIntoFeed(prev, makeShort("z"));
    expect(fresh.index).toBe(0);
    expect(fresh.items.map((i) => i.id)).toEqual(["z", "a", "b"]);
  });

  it("the index clamps to the rail, and a view counts once per short", () => {
    expect(clampFeedIndex(-2, 5)).toBe(0);
    expect(clampFeedIndex(9, 5)).toBe(4);
    expect(clampFeedIndex(3, 0)).toBe(0);
    const seen = new Set(["a"]);
    expect(shouldCountView(seen, "a")).toBe(false);
    expect(shouldCountView(seen, "b")).toBe(true);
  });

  it("counts format like the page's", () => {
    expect(fmtShortCount(0)).toBe("0");
    expect(fmtShortCount(999)).toBe("999");
    expect(fmtShortCount(1000)).toBe("1.0K");
    expect(fmtShortCount(12_340)).toBe("12.3K");
    expect(fmtShortCount(1_500_000)).toBe("1.5M");
  });
});

describe("payload parsers — partial payloads coerce, never crash", () => {
  it("my profile: id + the house flag, or null", () => {
    expect(parseMyProfile({ id: "p1", is_official: true })).toEqual({ id: "p1", isOfficial: true });
    expect(parseMyProfile({ id: "p1" })).toEqual({ id: "p1", isOfficial: false });
    expect(parseMyProfile({ is_official: true })).toBeNull();
    expect(parseMyProfile(null)).toBeNull();
    expect(parseMyProfile("p1")).toBeNull();
  });

  it("the share code rides when the rail gives one", () => {
    expect(parseRefCode({ code: "QRBCBEVG" })).toBe("QRBCBEVG");
    expect(parseRefCode({})).toBe("");
    expect(parseRefCode(null)).toBe("");
  });

  it("comments: rows without id or body drop; the camelCase stamp is read too", () => {
    const rows = normalizeShortComments({
      comments: [
        { id: "c1", body: "first", created_at: "2026-11-01T00:00:00Z", user_id: "u1" },
        { id: "c2", body: "second", createdAt: "2026-11-02T00:00:00Z" },
        { body: "no id" },
        { id: "c3" },
        "junk",
      ],
    });
    expect(rows).toEqual([
      { id: "c1", body: "first", created_at: "2026-11-01T00:00:00Z", user_id: "u1" },
      { id: "c2", body: "second", created_at: "2026-11-02T00:00:00Z", user_id: null },
    ]);
    expect(normalizeShortComments({})).toEqual([]);
    expect(normalizeShortComments(null)).toEqual([]);
  });

  it("children: the pick stamp rides; the creator name reads either casing", () => {
    const rows = normalizeShortChildren({
      items: [
        { id: "k1", title: "Kid", thumbnail_url: null, king_featured_at: "2026-11-03T00:00:00Z", creator: { display_name: "Fan" } },
        { id: "k2", title: "Kid 2", creator: { displayName: "Fan Two" } },
        { title: "no id" },
      ],
    });
    expect(rows).toEqual([
      { id: "k1", title: "Kid", thumbnail_url: null, king_featured_at: "2026-11-03T00:00:00Z", creator_name: "Fan" },
      { id: "k2", title: "Kid 2", thumbnail_url: null, king_featured_at: null, creator_name: "Fan Two" },
    ]);
    expect(normalizeShortChildren({ items: "nope" })).toEqual([]);
  });

  it("the store card: the server's formatted price is the price, or no card", () => {
    expect(
      parseShortStoreItem({ item: { title: "Drop", artistName: "Maker", price: "$5.00", priceCents: 500 } }),
    ).toEqual({ title: "Drop", artistName: "Maker", price: "$5.00", priceCents: 500 });
    expect(parseShortStoreItem({ item: { title: "Drop" } })).toBeNull();
    expect(parseShortStoreItem({})).toBeNull();
    expect(parseShortStoreItem(null)).toBeNull();
  });
});

describe("share — the page's own link and words", () => {
  it("the link is the feed's deep link, the ref riding when held", () => {
    expect(shortShareUrl("https://bowdownvisuals.com", "v1", "")).toBe(
      "https://bowdownvisuals.com/shorts?start=v1",
    );
    expect(shortShareUrl("https://bowdownvisuals.com", "v1", "CODE9")).toBe(
      "https://bowdownvisuals.com/shorts?start=v1&ref=CODE9",
    );
  });

  it("the text names the short, its creator, and the house", () => {
    expect(shortShareText("Big One", "Maker")).toBe("⚡ Big One by Maker\nMade with Bow Down Visuals 🦈");
  });
});
