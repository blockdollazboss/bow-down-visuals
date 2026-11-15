/**
 * trending-topics — stack-50 census item 8 pins. The
 * Community Hall's Trending Topics board is the /trending
 * page's own board, so the pins hold: the seam reads the
 * ONE public rail the page reads (GET /api/trending/topics
 * — distinct-author hashtag velocity over 24h); it is NOT
 * the Predictor's /api/trend-predictor and NOT the Radar's
 * /api/trend-radar (the conflation that kept this board
 * missing); a payload that isn't the board parses to null
 * (the desk's error state — never a dressed-up empty
 * board); rows without a tag or with unreal counts are
 * DROPPED, never estimated; the server's velocity order is
 * preserved; and the rail stays FREE — no /api/trending
 * row exists in the price registry.
 *
 * TRANSLATION STATUS: the board's palace framing
 * (worldTrendingTopics.*) is en-source; the other nine
 * catalogs carry the English VERBATIM, flagged UNREVIEWED
 * in the locale pin — they are not translations.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { TRENDING_TOPICS_PATH, trendingTopicsOf } from "./trending-topics";

const apiSrc = (rel: string) =>
  readFileSync(new URL(`../../../../api-server/src/${rel}`, import.meta.url), "utf8");
const feSrc = (rel: string) =>
  readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

describe("the rail — the page's own board, not the Predictor or the Radar", () => {
  it("reads GET /api/trending/topics, the public rail the Trending page reads", () => {
    expect(TRENDING_TOPICS_PATH).toBe("/api/trending/topics");
    const route = apiSrc("routes/social.ts");
    expect(route).toContain('router.get("/trending/topics"');
    const page = feSrc("pages/trending.tsx");
    expect(page).toContain('"/api/trending/topics"');
  });

  it("trending topics carry no registry price — the board confirms no spend", () => {
    const costs = feSrc("lib/credit-costs.ts");
    expect(costs).not.toContain('"/api/trending/topics"');
  });
});

describe("the parse — honesty guards", () => {
  it("a well-formed board parses in server order; malformed rows drop", () => {
    const topics = trendingTopicsOf({
      topics: [
        { tag: "goldenhour", posts: 12, videos: 3, velocity: 27 },
        { tag: "  ", posts: 1, videos: 1, velocity: 3 },
        { tag: "nocounts", posts: "many", videos: 1, velocity: 3 },
        { tag: "studiolife", posts: 2, videos: 5, velocity: 9 },
      ],
    })!;
    expect(topics.map((t) => t.tag)).toEqual(["goldenhour", "studiolife"]);
    expect(topics[0]).toEqual({ tag: "goldenhour", posts: 12, videos: 3, velocity: 27 });
  });

  it("a payload that isn't the board parses to null; a quiet day parses empty", () => {
    expect(trendingTopicsOf(null)).toBeNull();
    expect(trendingTopicsOf({ error: "nope" })).toBeNull();
    expect(trendingTopicsOf({ topics: {} })).toBeNull();
    expect(trendingTopicsOf({ topics: [] })).toEqual([]);
  });
});
