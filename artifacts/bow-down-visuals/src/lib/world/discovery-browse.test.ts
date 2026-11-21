/**
 * discovery-browse — the World Discovery Browse desk's pure
 * logic + Hall placement (Stack 50 wave 4, item B4-09: the 2D
 * discovery taxonomy — /browse, /genres, /genre/:genre,
 * /vertical/:vertical — in-World). Pins:
 * (a) the rails are the pages' exact paths, limits included,
 *     and the genre rail carries the lane filter through;
 * (b) the parses are honest: a missing container is null (a
 *     failed load, never an invented empty lane), a malformed
 *     row drops out, and an honestly empty hub parses as a hub;
 * (c) the detail shapes narrow the rails' flat profile join
 *     (slug / display_name beside the media fields), and media
 *     URLs narrow to null when the rail didn't send one;
 * (d) source pins: the desk fetches the rails, renders its
 *     failed states with retries, plays a URL'd row in-World,
 *     and StationPanel stacks it in the Community Hall right
 *     after ExploreDesk.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DISCOVERY_VERTICALS_PATH,
  discoveryFollowingPath,
  discoveryGenreDetailEmpty,
  discoveryGenrePath,
  discoveryGenresPath,
  discoveryVerticalDetailEmpty,
  discoveryVerticalPath,
  fmtDiscoveryCount,
  parseDiscoveryGenreDetail,
  parseDiscoveryGenres,
  parseDiscoveryVerticalDetail,
  parseDiscoveryVerticals,
} from "./discovery-browse";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/DiscoveryBrowseDesk.tsx");
const panelSource = read("../../components/world/StationPanel.tsx");

const CREATOR = {
  id: "p1", slug: "maker", display_name: "Maker", avatar_url: null,
  vertical: "music", follower_count: 1500, total_plays: 9000,
};
const TRACK = {
  id: "t1", profile_id: "p1", title: "Anthem", genre: "Hip-Hop",
  artwork_url: "https://x/a.jpg", play_count: 2000, like_count: 40,
  slug: "maker", display_name: "Maker", avatar_url: null,
};
const VIDEO = {
  id: "v1", profile_id: "p1", title: "Clip", genre: "Hip-Hop",
  thumbnail_url: null, view_count: 300, like_count: 9,
  slug: "maker", display_name: "Maker", avatar_url: null,
};

describe("discovery-browse — the rails", () => {
  it("the paths are the pages' exact rails", () => {
    expect(DISCOVERY_VERTICALS_PATH).toBe("/api/discovery/verticals");
    expect(discoveryGenresPath(null)).toBe("/api/discovery/genres");
    expect(discoveryGenresPath("music")).toBe("/api/discovery/genres?vertical=music");
    expect(discoveryGenrePath("Hip-Hop", null)).toBe("/api/discovery/genre/Hip-Hop?limit=12");
    expect(discoveryGenrePath("Hip-Hop", "music")).toBe("/api/discovery/genre/Hip-Hop?limit=12&vertical=music");
    expect(discoveryGenrePath("a b", null)).toBe("/api/discovery/genre/a%20b?limit=12");
    expect(discoveryVerticalPath("music")).toBe("/api/discovery/vertical/music?limit=8");
  });
});

describe("discovery-browse — honest list parsing", () => {
  it("vertical stats narrow through with counts", () => {
    const rows = parseDiscoveryVerticals({
      verticals: [{ key: "music", label: "Music", creators: 12, followers: 300, plays: 4500 }],
    });
    expect(rows).toEqual([{ key: "music", label: "Music", creators: 12, followers: 300, plays: 4500 }]);
  });

  it("genre rows narrow through; malformed rows drop out", () => {
    const rows = parseDiscoveryGenres({
      genres: [{ genre: "Hip-Hop", items: 42 }, { items: 3 }, { genre: "", items: 1 }],
    });
    expect(rows).toEqual([{ genre: "Hip-Hop", items: 42 }]);
  });

  it("a missing container is a failed load, never an invented empty list", () => {
    expect(parseDiscoveryVerticals(null)).toBeNull();
    expect(parseDiscoveryVerticals({})).toBeNull();
    expect(parseDiscoveryVerticals({ verticals: "x" })).toBeNull();
    expect(parseDiscoveryGenres(null)).toBeNull();
    expect(parseDiscoveryGenres({ genres: null })).toBeNull();
    expect(parseDiscoveryVerticals({ verticals: [] })).toEqual([]);
    expect(parseDiscoveryGenres({ genres: [] })).toEqual([]);
  });
});

describe("discovery-browse — detail parsing", () => {
  it("a genre hub narrows the flat profile join; absent media URLs stay null", () => {
    const detail = parseDiscoveryGenreDetail({
      genre: "Hip-Hop", tracks: [TRACK], videos: [VIDEO], creators: [CREATOR],
    });
    expect(detail?.genre).toBe("Hip-Hop");
    expect(detail?.tracks[0]?.creatorName).toBe("Maker");
    expect(detail?.tracks[0]?.audioUrl).toBeNull();
    expect(detail?.videos[0]?.videoUrl).toBeNull();
    expect(detail?.creators[0]?.followerCount).toBe(1500);
    expect(discoveryGenreDetailEmpty(detail!)).toBe(false);
  });

  it("a media URL the rail does send narrows through for the in-World player", () => {
    const detail = parseDiscoveryGenreDetail({
      genre: "Hip-Hop",
      tracks: [{ ...TRACK, audio_url: "https://x/a.mp3" }],
      videos: [{ ...VIDEO, video_url: "https://x/v.mp4" }],
      creators: [],
    });
    expect(detail?.tracks[0]?.audioUrl).toBe("https://x/a.mp3");
    expect(detail?.videos[0]?.videoUrl).toBe("https://x/v.mp4");
  });

  it("a vertical hub narrows fresh drops from new_this_week and rising creators", () => {
    const detail = parseDiscoveryVerticalDetail({
      vertical: "music", label: "Music",
      creators: [CREATOR], tracks: [TRACK], videos: [],
      new_this_week: [{ kind: "track", id: "t9", title: "Fresh", thumb: null, play_count: 5, slug: "maker", display_name: "Maker" }],
      rising: [CREATOR],
    });
    expect(detail?.label).toBe("Music");
    expect(detail?.fresh[0]?.title).toBe("Fresh");
    expect(detail?.rising[0]?.slug).toBe("maker");
    expect(discoveryVerticalDetailEmpty(detail!)).toBe(false);
  });

  it("an honestly empty hub is a hub — not a failure", () => {
    const genre = parseDiscoveryGenreDetail({ genre: "New", tracks: [], videos: [], creators: [] });
    expect(genre).not.toBeNull();
    expect(discoveryGenreDetailEmpty(genre!)).toBe(true);
    const vertical = parseDiscoveryVerticalDetail({
      vertical: "tv", label: "TV", creators: [], tracks: [], videos: [], new_this_week: [], rising: [],
    });
    expect(vertical).not.toBeNull();
    expect(discoveryVerticalDetailEmpty(vertical!)).toBe(true);
  });

  it("shape drift is a failed load, never an invented empty hub", () => {
    expect(parseDiscoveryGenreDetail(null)).toBeNull();
    expect(parseDiscoveryGenreDetail({ genre: "x" })).toBeNull();
    expect(parseDiscoveryGenreDetail({ genre: "x", tracks: [], videos: [] })).toBeNull();
    expect(parseDiscoveryVerticalDetail({ vertical: "music" })).toBeNull();
    expect(parseDiscoveryVerticalDetail({ vertical: "music", creators: [], tracks: [], videos: [], new_this_week: [] })).toBeNull();
  });

  it("the count format mirrors the pages' formatCount", () => {
    expect(fmtDiscoveryCount(999)).toBe("999");
    expect(fmtDiscoveryCount(1000)).toBe("1K");
    expect(fmtDiscoveryCount(1500)).toBe("1.5K");
    expect(fmtDiscoveryCount(2_500_000)).toBe("2.5M");
  });
});

describe("discovery-browse — desk + placement pins", () => {
  it("the desk renders failed states with retries, never false empties", () => {
    expect(deskSource).toContain('data-testid="world-discovery-browse-verticals-failed"');
    expect(deskSource).toContain('data-testid="world-discovery-browse-genres-failed"');
    expect(deskSource).toContain('data-testid="world-discovery-browse-detail-failed"');
    expect(deskSource).toContain("NativeErrorState");
    expect(deskSource).toContain("DISCOVERY_VERTICALS_PATH");
    expect(deskSource).toContain("discoveryGenrePath(genre, genreFilter)");
    expect(deskSource).toContain("discoveryVerticalPath(key)");
  });

  it("rows play in-World when the rail sent a URL — no ejection to the 2D pages", () => {
    expect(deskSource).toContain('data-testid="world-discovery-browse-player"');
    expect(deskSource).toContain("<video controls autoPlay");
    expect(deskSource).toContain("<audio controls autoPlay");
    expect(deskSource).not.toContain('href="/genre');
    expect(deskSource).not.toContain('href="/vertical');
    expect(deskSource).not.toContain('href="/browse');
    expect(deskSource).not.toContain("window.location");
  });

  it("StationPanel stacks the desk in the Community Hall right after ExploreDesk", () => {
    expect(panelSource).toContain('import("@/components/world/native/DiscoveryBrowseDesk")');
    const exploreAt = panelSource.indexOf("<ExploreDesk");
    const browseAt = panelSource.indexOf("<DiscoveryBrowseDesk");
    expect(exploreAt).toBeGreaterThan(-1);
    expect(browseAt).toBeGreaterThan(exploreAt);
    /* B5-03: the desk now also takes the guest flag (the follow
       gate) and the room door (the profile door) — the pin
       follows the render, same strictness. */
    expect(panelSource).toContain("<DiscoveryBrowseDesk isLight={isLight} isGuest={isGuest} onEnterRoom={props.onEnterRoom} />");
  });
});

describe("discovery-browse — creator rows act: follow + profile door (B5-03)", () => {
  it("the batched follow-state path is the pages' own rail", () => {
    expect(discoveryFollowingPath(["p1", "p2"])).toBe("/api/discovery/following?ids=p1%2Cp2");
    expect(discoveryFollowingPath([])).toBe("/api/discovery/following?ids=");
  });

  it("the follow toggle rides the ChartsBoard's seam — imported, never re-derived", () => {
    expect(deskSource).toContain('from "@/lib/world/charts-board"');
    expect(deskSource).toContain("normalizeFollowStates(await res.json())");
    expect(deskSource).toContain("fetch(discoveryFollowingPath(creatorKey.split(\",\"))");
    expect(deskSource).toContain("const { method } = followRequest(following);");
    expect(deskSource).toContain("fetch(followUrl(c.id, following)");
    expect(deskSource).toContain("followStateFromResponse(await res.json().catch(() => null))");
    /* The labels are the Charts board's own keys — one follow
       vocabulary across the palace. */
    expect(deskSource).toContain('t("worldBoards.chFollowing")');
    expect(deskSource).toContain('t("worldBoards.chFollow")');
    expect(deskSource).toContain('data-testid="world-discovery-browse-follow"');
  });

  it("the follow gate is the Charts board's: members only", () => {
    expect(deskSource).toContain("if (isGuest || !creatorKey) return;");
    expect(deskSource).toContain("!isGuest ? (");
  });

  it("the profile door walks into the creator's palace room — no 2D ejection", () => {
    expect(deskSource).toContain('data-testid="world-discovery-browse-creator-door"');
    expect(deskSource).toContain("onClick={() => onEnterRoom(creatorRoomId(c.slug))}");
    expect(deskSource).toContain('from "@/lib/world/palace-layout"');
    expect(deskSource).not.toContain('href="/artist');
    expect(deskSource).toContain('t("worldDiscoveryBrowse.creatorRoomAria"');
  });
});
