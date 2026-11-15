/**
 * trending-topics-components — stack-50 census item 8
 * source-contract pins. The Trending Topics board must sit
 * in the Community Hall stack as an ({ isLight }) desk
 * (its rail is public, like the page — no guest gate), with:
 * - the board loaded through the seam's parser from the
 *   page's own rail, rendered in server order with rank,
 *   posts/videos counts and heat;
 * - the subtitle on the board itself telling it apart from
 *   the Predictor and the Radar (the conflation guard);
 * - no spend seam and no hop to the Predictor/Radar desks:
 *   this board never renders their rails or their copy
 *   namespaces.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("../../components/world/native/TrendingTopicsDesk.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the desk shape + the Community Hall mount", () => {
  it("is a named ({ isLight }) desk rooted at its testid", () => {
    expect(desk).toContain("export function TrendingTopicsDesk({ isLight }: { isLight: boolean })");
    expect(desk).toContain('data-testid="world-trending-topics-desk"');
  });

  it("StationPanel stacks it in the Community Hall behind a DeskDoor", () => {
    expect(panel).toContain(
      'const TrendingTopicsDesk = lazy(() => import("@/components/world/native/TrendingTopicsDesk")',
    );
    expect(panel).toContain("<TrendingTopicsDesk isLight={isLight} />");
  });
});

describe("the board is the page's board — and only that board", () => {
  it("loads through the parser from the trending-topics rail", () => {
    expect(desk).toContain("apiJson<unknown>(getAccessToken, TRENDING_TOPICS_PATH)");
    expect(desk).toContain("const parsed = trendingTopicsOf(data);");
    expect(desk).toContain('data-testid="world-trending-topics-board"');
  });

  it("never touches the Predictor or Radar rails or namespaces", () => {
    expect(desk).not.toContain("/api/trend-predictor");
    expect(desk).not.toContain("/api/trend-radar");
    expect(desk).not.toContain("worldTrendsRadar");
    expect(desk).not.toContain("TrendsDesk");
    expect(desk).not.toContain("TrendsRadarDesk");
  });

  it("no spend seam: the board is free on both surfaces", () => {
    expect(desk).not.toContain("useConfirmedApi");
    expect(desk).not.toContain("confirmedFetch");
    expect(desk).not.toContain("CreditConfirm");
  });
});
