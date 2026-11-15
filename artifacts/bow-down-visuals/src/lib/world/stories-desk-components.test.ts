/**
 * stories-desk-components — stack-50 census item 2
 * source-contract pins. The Stories desk must sit at the
 * HEAD of the Community Hall stack as a ({ isLight,
 * isGuest }) desk with the house GuestGate, with:
 * - rail + composer + viewer all riding the seam's rails
 *   (feed / post / view / reply), the composer carrying the
 *   twin's exact post body (media_url, caption ≤280,
 *   audience public | close_friends);
 * - the story ReportButton dock kept — targetType "story",
 *   hidden only on the viewer's own stories;
 * - seen-state shared with the 2D rail (getSeenStories /
 *   markStorySeen — one seen list for both surfaces);
 * - no confirmed-spend seam anywhere: stories are free, so
 *   a CreditConfirm here would be a parity BREAK, not a fix.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("../../components/world/native/StoriesDesk.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("the desk shape + the Community Hall mount", () => {
  it("is a named ({ isLight, isGuest }) desk rooted at its testid, guests gated", () => {
    expect(desk).toContain(
      "export function StoriesDesk({ isLight, isGuest }: { isLight: boolean; isGuest: boolean })",
    );
    expect(desk).toContain('data-testid="world-stories-desk"');
    expect(desk).toContain("if (isGuest) return <GuestGate isLight={isLight} />;");
    expect(desk).toContain('data-testid="world-stories-desk-signin"');
  });

  it("StationPanel stacks it in the Community Hall behind a DeskDoor, ahead of the board", () => {
    expect(panel).toContain(
      'const StoriesDesk = lazy(() => import("@/components/world/native/StoriesDesk")',
    );
    expect(panel).toContain("<StoriesDesk isLight={isLight} isGuest={isGuest} />");
    expect(panel.indexOf("<StoriesDesk")).toBeLessThan(panel.indexOf("<CommunityHallBoard"));
  });
});

describe("rail, composer and viewer ride the seam's rails", () => {
  it("feed loads through the parser; posting carries the twin's body", () => {
    expect(desk).toContain("apiJson<unknown>(getAccessToken, STORIES_FEED_PATH)");
    expect(desk).toContain("const parsed = storyFeedOf(data);");
    expect(desk).toContain("apiJson(getAccessToken, STORIES_PATH, {");
    expect(desk).toContain("media_url: mediaUrl.trim()");
    expect(desk).toContain("caption: caption.trim().slice(0, 280)");
    expect(desk).toContain('audience,');
    expect(desk).toContain('useState<"public" | "close_friends">("public")');
  });

  it("the viewer bumps views, replies to DM, and shares the rail's seen list", () => {
    expect(desk).toContain('data-testid="world-stories-viewer"');
    expect(desk).toContain("fetch(storyViewPath(s.id), {");
    expect(desk).toContain("apiJson(getAccessToken, storyReplyPath(story.id), {");
    expect(desk).toContain("markStorySeen(s.id)");
    expect(desk).toContain("getSeenStories()");
    expect(desk).toContain("const STORY_MS = 5000;");
  });

  it("the report dock is the twin's own: story target, hidden only on own stories", () => {
    expect(desk).toContain('targetType="story"');
    expect(desk).toContain("targetId={story.id}");
    expect(desk).toContain("story.profile_id !== myProfileId");
    expect(desk).toContain("fetchMyProfile()");
  });

  it("no spend seam: stories are free on both surfaces", () => {
    expect(desk).not.toContain("useConfirmedApi");
    expect(desk).not.toContain("confirmedFetch");
    expect(desk).not.toContain("CreditConfirm");
  });
});
