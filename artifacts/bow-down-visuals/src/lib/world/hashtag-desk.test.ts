/**
 * hashtag-desk — the World Hashtag desk's pure logic + the
 * ShortsDesk chip wiring (Stack 50 wave 3, item B-10: the
 * /hashtag/:tag hub, in-World). Pins:
 * (a) the rail is the 2D page's exact path, and tag
 *     normalization mirrors the rail's (trim, strip leading
 *     #s, lowercase; empty / over-60 is not a tag at all);
 * (b) the parse is honest: only the rail's real shape narrows
 *     through — anything else is null, so the desk reports a
 *     failed load instead of an invented empty hub;
 * (c) the count + format helpers mirror the page's (shorts +
 *     videos + tracks; 999 / 1.0K / 1.0M);
 * (d) the payload channel: kind "hashtag" is addressed to the
 *     community-hall station only — other stations parse it to
 *     null, and shape drift parses to null everywhere;
 * (e) source pins: the desk fetches the rail and renders its
 *     failed state with a retry; StationPanel stacks it under
 *     the Shorts desk in the Hall with the panel payload; and
 *     the ShortsDesk challenge chips are buttons that hand
 *     their tag through hashtagPayload — the inert <span> chip
 *     survives only as the no-navigation fallback;
 * (f) wave 4 (B4-14): the hub's challenge rows are buttons
 *     that open the challenge in-World on its own rail
 *     (GET /api/challenges/:slug), standings shaped by the
 *     games lobby's seam — a failed open is the failed state
 *     with a retry, never an invented empty board, and no row
 *     ejects to the 2D challenge page.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashtagPayload, parsePanelPayloadFor } from "./panel-payload";
import {
  fmtHashtagCount,
  hashtagChallengePath,
  hashtagContentCount,
  hashtagPath,
  normalizeHashtag,
  parseHashtagHub,
} from "./hashtag-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/HashtagDesk.tsx");
const shortsSource = read("../../components/world/native/ShortsDesk.tsx");
const panelSource = read("../../components/world/StationPanel.tsx");

const MEDIA = {
  id: "v1", title: "Clip", video_url: "https://x/v.mp4", thumbnail_url: null,
  view_count: 1200, like_count: 30, download_price_cents: 0,
  creator: { slug: "maker", display_name: "Maker", avatar_url: null },
};
const TRACK = {
  id: "t1", title: "Song", audio_url: "https://x/a.mp3", artwork_url: "https://x/a.jpg",
  play_count: 55, like_count: 4,
  creator: { slug: "maker", display_name: "Maker", avatar_url: null },
};
const HUB = {
  tag: "kingenergy",
  shorts: [MEDIA],
  videos: [],
  tracks: [TRACK],
  challenges: [{ slug: "c1", title: "King Challenge", hashtag: "kingenergy", entry_count: 7, prize_text: "500 VB" }],
};

describe("hashtag-desk — the rail and the tag", () => {
  it("the path is the page's exact rail", () => {
    expect(hashtagPath("kingenergy")).toBe("/api/hashtag/kingenergy");
    expect(hashtagPath("a b")).toBe("/api/hashtag/a%20b");
  });

  it("normalization mirrors the rail's", () => {
    expect(normalizeHashtag("KingEnergy")).toBe("kingenergy");
    expect(normalizeHashtag("  ##KingEnergy ")).toBe("kingenergy");
    expect(normalizeHashtag("")).toBeNull();
    expect(normalizeHashtag("###")).toBeNull();
    expect(normalizeHashtag("x".repeat(61))).toBeNull();
    expect(normalizeHashtag("x".repeat(60))).toBe("x".repeat(60));
  });
});

describe("hashtag-desk — honest parsing", () => {
  it("a real hub narrows through with the page's fields", () => {
    const hub = parseHashtagHub(HUB);
    expect(hub?.tag).toBe("kingenergy");
    expect(hub?.shorts[0]?.videoUrl).toBe("https://x/v.mp4");
    expect(hub?.shorts[0]?.viewCount).toBe(1200);
    expect(hub?.tracks[0]?.audioUrl).toBe("https://x/a.mp3");
    expect(hub?.tracks[0]?.thumbnailUrl).toBe("https://x/a.jpg");
    expect(hub?.challenges[0]?.entryCount).toBe(7);
    expect(hub?.challenges[0]?.prizeText).toBe("500 VB");
  });

  it("an honestly empty hub is a hub — not a failure", () => {
    const hub = parseHashtagHub({ tag: "new", shorts: [], videos: [], tracks: [], challenges: [] });
    expect(hub).not.toBeNull();
    expect(hashtagContentCount(hub!)).toBe(0);
  });

  it("shape drift is a failed load, never an invented empty hub", () => {
    expect(parseHashtagHub(null)).toBeNull();
    expect(parseHashtagHub({})).toBeNull();
    expect(parseHashtagHub({ tag: "x" })).toBeNull();
    expect(parseHashtagHub({ ...HUB, shorts: [{ id: 1 }] })).toBeNull();
    expect(parseHashtagHub({ ...HUB, challenges: [{ slug: "c" }] })).toBeNull();
    expect(parseHashtagHub({ ...HUB, tracks: "x" })).toBeNull();
  });

  it("the count and format mirror the page's", () => {
    expect(hashtagContentCount(parseHashtagHub(HUB)!)).toBe(2);
    expect(fmtHashtagCount(999)).toBe("999");
    expect(fmtHashtagCount(1500)).toBe("1.5K");
    expect(fmtHashtagCount(2_500_000)).toBe("2.5M");
  });

  it("the desk renders the failed state with a retry, not an empty hub", () => {
    expect(deskSource).toContain('data-testid="world-hashtag-failed"');
    expect(deskSource).toContain("NativeErrorState");
    expect(deskSource).toContain("hashtagPath(next)");
  });
});

describe("hashtag-desk — the payload channel", () => {
  it("the hashtag kind is addressed to the Community Hall only", () => {
    expect(hashtagPayload("kingenergy")).toEqual({ kind: "hashtag", tag: "kingenergy" });
    expect(parsePanelPayloadFor("community-hall", hashtagPayload("kingenergy")))
      .toEqual({ kind: "hashtag", tag: "kingenergy" });
    expect(parsePanelPayloadFor("video-desk", hashtagPayload("kingenergy"))).toBeNull();
    expect(parsePanelPayloadFor("community-hall", { kind: "hashtag", tag: "" })).toBeNull();
    expect(parsePanelPayloadFor("community-hall", { kind: "hashtag" })).toBeNull();
    expect(parsePanelPayloadFor("community-hall", null)).toBeNull();
  });

  it("the desk applies its payload through the channel parse", () => {
    expect(deskSource).toContain('parsePanelPayloadFor("community-hall", panelPayload)');
  });
});

describe("hashtag-desk — placement and the ShortsDesk chips", () => {
  it("StationPanel stacks the hub under the Shorts desk with the panel payload", () => {
    expect(panelSource).toContain('import("@/components/world/native/HashtagDesk")');
    const shortsAt = panelSource.indexOf("<ShortsDesk");
    const hashtagAt = panelSource.indexOf("<HashtagDesk");
    expect(shortsAt).toBeGreaterThan(-1);
    expect(hashtagAt).toBeGreaterThan(shortsAt);
    expect(panelSource).toContain("<HashtagDesk isLight={isLight} isGuest={isGuest} panelPayload={target.payload ?? null} />");
  });

  it("the ShortsDesk challenge chips are buttons that open the hub in-World", () => {
    expect(shortsSource).toContain('data-testid="world-shorts-hashtag-chip"');
    expect(shortsSource).toContain('onOpenStation("community-hall", hashtagPayload(c.hashtag))');
    expect(shortsSource).toContain("hashtagPayload");
    /* No chip ejects to the 2D hub. */
    expect(shortsSource).not.toContain("/hashtag/");
  });

  it("rows play in-World — the inline player, never a page ejection", () => {
    expect(deskSource).toContain('data-testid="world-hashtag-player"');
    expect(deskSource).toContain("<video controls autoPlay");
    expect(deskSource).toContain("<audio controls autoPlay");
    /* No anchor ejects to the 2D hub (the header comment naming
       the route it mirrors is not a door). */
    expect(deskSource).not.toContain('href="/hashtag');
    expect(deskSource).not.toContain("window.location");
  });
});

describe("hashtag-desk — challenge rows open the challenge in-World (B4-14)", () => {
  it("the challenge path is the 2D challenge page's exact rail", () => {
    expect(hashtagChallengePath("king-challenge")).toBe("/api/challenges/king-challenge");
    expect(hashtagChallengePath("a b")).toBe("/api/challenges/a%20b");
  });

  it("the row is a button that expands the challenge — no longer an inert div", () => {
    expect(deskSource).toContain('data-testid="world-hashtag-challenge"');
    expect(deskSource).toContain("aria-expanded={openChallengeSlug === c.slug}");
    expect(deskSource).toContain("onClick={() => toggleChallenge(c)}");
    expect(deskSource).toContain('t("worldHashtag.openChallenge")');
  });

  it("the opening reads the challenge rail and shapes standings with the games lobby's seam", () => {
    expect(deskSource).toContain('data-testid="world-hashtag-challenge-open"');
    expect(deskSource).toContain("fetch(hashtagChallengePath(challenge.slug))");
    expect(deskSource).toContain("parseChallengeStandings(await res.json(), 5)");
    expect(deskSource).toContain('from "@/lib/world/games-lobby"');
  });

  it("a failed challenge read is the failed state with a retry, never an invented empty board", () => {
    expect(deskSource).toContain("setChallengeFailed(true);");
    expect(deskSource).toContain('t("worldHashtag.challengeLoadFailedTitle")');
    expect(deskSource).toContain("onRetry={() => void loadChallenge(c)}");
    /* And the row never ejects to the 2D challenge page. */
    expect(deskSource).not.toContain('href="/challenge');
    expect(deskSource).not.toContain("window.open");
  });
});

describe("hashtag-desk — the opened challenge votes in-World (B5-02)", () => {
  const gamesSource = read("../../components/world/native/GamesPanels.tsx");

  it("the expansion reads the voting gate off the same challenge read", () => {
    expect(deskSource).toContain("parseChallengeVoting(await detailClone.json().catch(() => null))");
    expect(deskSource).toContain("setVoteState(");
    expect(deskSource).toContain("viewerVoted");
  });

  it("each standing carries a vote toggle on the challenge page's own rail", () => {
    expect(deskSource).toContain('data-testid="world-hashtag-challenge-vote"');
    expect(deskSource).toContain("fetch(challengeVotePath(openChallengeSlug)");
    expect(deskSource).toContain("body: JSON.stringify(buildChallengeVotePayload(entryId))");
    expect(deskSource).toContain("parseChallengeVote(json)");
    expect(deskSource).toContain("challengeVoteServerError(json)");
    /* Voting is free — the toggle never routes through the
       credit-confirmation flow the paid rails use. */
    expect(deskSource).not.toContain("confirmedFetch");
    expect(deskSource).not.toContain("useConfirmedApi");
  });

  it("the gate is honest: closed challenges say so, guests are told to sign in", () => {
    expect(deskSource).toContain('t("worldHashtag.challengeVotingClosed")');
    expect(deskSource).toContain('t("worldHashtag.challengeVoteSignin")');
    expect(deskSource).toContain('t("worldHashtag.challengeVoteNote")');
    expect(deskSource).toContain("voting?.canVote && user");
  });

  it("a refused vote is named, never a silent no-flip", () => {
    expect(deskSource).toContain("setVoteError(plainErrorText(err, t(\"worldHashtag.challengeVoteFailed\")))");
    expect(deskSource).toContain('role="alert"');
  });

  it("the Contests Wall carries the same vote on the same seam", () => {
    expect(gamesSource).toContain('data-testid="world-contest-vote"');
    expect(gamesSource).toContain("fetch(challengeVotePath(weekly.slug)");
    expect(gamesSource).toContain("challengeCanVote(weekly.status)");
    expect(gamesSource).toContain('t("worldPrimitives.gmVoteSignin")');
    expect(gamesSource).toContain("parseChallengeVote(json)");
  });
});
