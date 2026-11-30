/**
 * showcase-desk — Stack 50 Wave 6 B6-07 pins.
 *
 * The Showcase's audience half comes in-World: the browse
 * list, the item view and the like ride the 2D gallery's own
 * public rails (/api/showcase, filterable by type;
 * /api/showcase/:slug; POST /api/showcase/:slug/like — free,
 * no CreditConfirm anywhere). These pins hold: the paths are
 * the pages' exact rails; the parsers shape the rail's
 * snake_case rows and drop rows that can't render honestly
 * (no slug / title / media); a malformed payload reads null
 * (the desk's error state) while a well-formed EMPTY list
 * stays an empty list — never an error dressed as empty or
 * an empty dressed as an error; the like count folds from
 * the server's answer only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SHOWCASE_PATH,
  SHOWCASE_TYPE_FILTERS,
  parseShowcaseItem,
  parseShowcaseList,
  showcaseItemPath,
  showcaseLikeCountOf,
  showcaseLikePath,
  showcaseListPath,
  showcaseRowOf,
} from "./showcase-desk";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("../../components/world/native/ShowcaseDesk.tsx");
const panel = read("../../components/world/StationPanel.tsx");

const ROW = {
  id: "s1",
  slug: "crown-heavy-thumb",
  title: "Crown Heavy",
  description: "Made for the new single.",
  media_type: "image",
  media_url: "https://cdn.example/thumb.png",
  thumbnail_url: null,
  creator_name: "Thy Cheat Code",
  likes: 12,
  views: 340,
  created_at: "2026-11-01T00:00:00.000Z",
};

describe("the rails — the gallery's own public three", () => {
  it("paths match the 2D pages' fetches exactly", () => {
    expect(SHOWCASE_PATH).toBe("/api/showcase");
    expect(showcaseListPath("")).toBe("/api/showcase");
    expect(showcaseListPath("video")).toBe("/api/showcase?type=video");
    expect(showcaseItemPath("crown heavy")).toBe("/api/showcase/crown%20heavy");
    expect(showcaseLikePath("crown-heavy-thumb")).toBe("/api/showcase/crown-heavy-thumb/like");
    expect(SHOWCASE_TYPE_FILTERS.map((f) => f.key)).toEqual(["", "image", "video", "song"]);
  });
});

describe("the row shaper", () => {
  it("reads the rail's snake_case row whole", () => {
    expect(showcaseRowOf(ROW)).toEqual({
      id: "s1",
      slug: "crown-heavy-thumb",
      title: "Crown Heavy",
      description: "Made for the new single.",
      mediaType: "image",
      mediaUrl: "https://cdn.example/thumb.png",
      thumbnailUrl: null,
      creatorName: "Thy Cheat Code",
      likes: 12,
      views: 340,
      createdAt: "2026-11-01T00:00:00.000Z",
    });
  });

  it("drops rows missing slug, title, media or a known media type", () => {
    expect(showcaseRowOf({ ...ROW, slug: "" })).toBeNull();
    expect(showcaseRowOf({ ...ROW, title: "" })).toBeNull();
    expect(showcaseRowOf({ ...ROW, media_url: "" })).toBeNull();
    expect(showcaseRowOf({ ...ROW, media_type: "hologram" })).toBeNull();
    expect(showcaseRowOf(null)).toBeNull();
  });
});

describe("the payload parsers — honest states live here", () => {
  it("a well-formed empty list stays an empty list", () => {
    expect(parseShowcaseList({ items: [] })).toEqual([]);
  });

  it("a malformed payload reads null (error), never a fake empty", () => {
    expect(parseShowcaseList(null)).toBeNull();
    expect(parseShowcaseList({})).toBeNull();
    expect(parseShowcaseList({ items: "nope" })).toBeNull();
    expect(parseShowcaseList({ items: [ROW, { ...ROW, slug: "" }] })).toHaveLength(1);
  });

  it("the item parser reads { item } and nothing else", () => {
    expect(parseShowcaseItem({ item: ROW })?.slug).toBe("crown-heavy-thumb");
    expect(parseShowcaseItem({})).toBeNull();
    expect(parseShowcaseItem({ item: { ...ROW, title: "" } })).toBeNull();
    expect(parseShowcaseItem(null)).toBeNull();
  });

  it("the like count folds from the server's answer only", () => {
    expect(showcaseLikeCountOf({ likes: 13 })).toBe(13);
    expect(showcaseLikeCountOf({})).toBeNull();
    expect(showcaseLikeCountOf({ likes: "13" })).toBeNull();
    expect(showcaseLikeCountOf(null)).toBeNull();
  });
});

describe("the desk contract (source pins)", () => {
  it("mounts in the Community Hall stack beside Discovery Browse", () => {
    expect(panel).toContain('const ShowcaseDesk = lazy(() => import("@/components/world/native/ShowcaseDesk")');
    expect(panel).toContain("<ShowcaseDesk isLight={isLight} />");
    expect(panel.indexOf("<ShowcaseDesk isLight={isLight} />")).toBeGreaterThan(
      panel.indexOf("<DiscoveryBrowseDesk"),
    );
  });

  it("honest states: list error + retry is its own state, never the empty state", () => {
    for (const needle of [
      'data-testid="world-showcase-desk"',
      'data-testid="world-showcase-desk-failed"',
      'data-testid="world-showcase-desk-grid"',
      'data-testid="world-showcase-desk-item-failed"',
      'data-testid="world-showcase-desk-item-notfound"',
      'data-testid="world-showcase-desk-like"',
      'data-testid="world-showcase-desk-like-failed"',
      "res.status === 404",
      "onRetry={() => void loadList()}",
      "onRetry={() => void openItem(openSlug)}",
    ]) {
      expect(desk, needle).toContain(needle);
    }
  });

  it("the like is a free rail — no CreditConfirm, no confirmedFetch", () => {
    expect(desk).toContain('fetch(showcaseLikePath(openSlug), { method: "POST" })');
    /* W9-B23 mounts ShowcaseVideoTools whole; its comment names the
       panel's own confirmedFetch (the tools' seam, not the like's).
       The desk itself calls no spend seam, so the negative pins run
       over code, not prose. */
    const code = desk.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toContain("confirmedFetch");
    expect(code).not.toContain("CreditConfirm");
    expect(code).not.toContain("useConfirmedApi");
  });
});
