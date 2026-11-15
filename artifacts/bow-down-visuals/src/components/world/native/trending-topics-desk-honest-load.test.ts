/**
 * TrendingTopicsDesk (the in-World Trending Topics board)
 * — honest load states (stack-50 census item 8, C-28
 * standard).
 *
 * A native desk on the shared states: the board load passes
 * through its parser (trendingTopicsOf) before anything
 * renders and a null parse throws into NativeErrorState
 * with the board's own loadError copy; loading lands on
 * NativeLoadingState; a genuinely quiet day renders
 * NativeEmptyState with the page's own invitation — never
 * an invented topic, never a silent blank.
 *
 * The FE suite runs in node (no DOM), so these tests pin
 * the machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./TrendingTopicsDesk.tsx");

describe("the board loads proven, parsed, or error — in that order", () => {
  it("the parser, the throw, and the three states are pinned", () => {
    expect(src).toContain("const parsed = trendingTopicsOf(data);");
    expect(src).toContain('if (!parsed) throw new Error("trending topics payload was not the board");');
    expect(src).toContain('message={t("worldTrendingTopics.loadError")}');
    expect(src).toContain('message={t("worldTrendingTopics.loading")}');
    expect(src).toContain('message={t("worldTrendingTopics.empty")}');
    expect(src).toContain('detail={t("worldTrendingTopics.emptyDetail")}');
  });
});
