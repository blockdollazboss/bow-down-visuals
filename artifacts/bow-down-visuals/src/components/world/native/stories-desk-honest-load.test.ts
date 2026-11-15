/**
 * StoriesDesk (the in-World Stories rail + viewer + posting)
 * — honest load states (stack-50 census item 2, C-28
 * standard).
 *
 * A native desk on the shared states: the feed load passes
 * through its parser (storyFeedOf) before anything renders
 * and a null parse throws into NativeErrorState with the
 * desk's own loadError copy; loading lands on
 * NativeLoadingState; a genuinely empty feed renders the
 * rail (your-story tile stands) with NativeEmptyState —
 * never a fake story, never a silent blank. The composer
 * keeps its draft on failure and shows the server's reason
 * through plainErrorText.
 *
 * The FE suite runs in node (no DOM), so these tests pin
 * the machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./StoriesDesk.tsx");

describe("the feed loads proven, parsed, or error — in that order", () => {
  it("the parser, the throw, and the three states are pinned", () => {
    expect(src).toContain("const parsed = storyFeedOf(data);");
    expect(src).toContain('if (!parsed) throw new Error("stories payload was not the feed");');
    expect(src).toContain('message={t("worldStories.loadError")}');
    expect(src).toContain('message={t("worldStories.loading")}');
    expect(src).toContain('message={t("worldStories.empty")}');
    expect(src).toContain('detail={t("worldStories.emptyDetail")}');
  });

  it("a failed post keeps the draft and speaks the server's reason", () => {
    expect(src).toContain('setPostError(plainErrorText(e, t("worldStories.postFailed")));');
    expect(src).toContain("if (!mediaUrl.trim() || posting) return;");
  });
});
