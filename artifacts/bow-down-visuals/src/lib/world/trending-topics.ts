/**
 * trending-topics — the seam behind the Community Hall's
 * native Trending Topics board (stack-50 census item 8:
 * the site's live hashtag board was absent in-World; the
 * Predictor and the Radar are different products and this
 * board is neither).
 *
 * Source of truth: artifacts/api-server/src/routes/
 * social.ts — GET /api/trending/topics (public), rendered
 * on the website by pages/trending.tsx. Hashtag velocity
 * over the last 24 hours across posts + video tags, counted
 * by DISTINCT authors per source (posts weigh 2:1 in the
 * velocity). Read-only and free — no /api/trending row
 * exists in lib/credit-costs.ts, so the board confirms no
 * spend, exactly like its 2D twin.
 *
 * Honesty rules, mirroring the house seams: a payload that
 * isn't the board's shape parses to null (the desk's error
 * state — never a dressed-up empty board); a row without a
 * tag or with numbers that aren't real counts is DROPPED,
 * never estimated. The server's order is the board's order
 * (velocity-ranked) — the seam never re-sorts.
 */
import type { TrendingTopic } from "@/lib/social-api";

export const TRENDING_TOPICS_PATH = "/api/trending/topics";

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function finiteNonNegative(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function topicOf(raw: unknown): TrendingTopic | null {
  const o = obj(raw);
  if (!o) return null;
  const tag = typeof o["tag"] === "string" ? o["tag"].trim() : "";
  const posts = finiteNonNegative(o["posts"]);
  const videos = finiteNonNegative(o["videos"]);
  const velocity = finiteNonNegative(o["velocity"]);
  if (!tag || posts === null || videos === null || velocity === null) return null;
  return { tag, posts, videos, velocity };
}

/** Parse the board rail's answer. Null = the payload is
 *  not the board (an error body, a shape drift) — the desk
 *  shows its honest error state rather than an empty board.
 *  A genuinely quiet day parses fine with zero topics. */
export function trendingTopicsOf(data: unknown): TrendingTopic[] | null {
  const o = obj(data);
  if (!o || !Array.isArray(o["topics"])) return null;
  return o["topics"].map(topicOf).filter((t): t is TrendingTopic => t !== null);
}
