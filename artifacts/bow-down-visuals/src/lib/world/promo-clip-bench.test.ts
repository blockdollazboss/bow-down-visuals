/**
 * promo-clip-bench — Stack-50 world-tools (census item 4)
 * seam pins. The bench is a World face over the /promo-clip
 * page's seam: same rails, the registry's 100 as the rail's
 * identity pin, the page's option lists (English ids for the
 * API), its lyrics/clips extraction and search rule, and
 * request bodies byte-identical to the page's two generate
 * calls.
 */
import { describe, expect, it } from "vitest";
import { getCreditCost } from "@/lib/credit-costs";
import {
  PROMO_DEFAULT_FONT,
  PROMO_GENRES,
  PROMO_GOALS,
  PROMO_MOODS,
  PROMO_PLATFORMS,
  PROMO_PLATFORM_IDS,
  PROMO_TYPES,
  WORLD_PROMO_FEATURE,
  WORLD_PROMO_PATH,
  WORLD_PROMO_PROJECTS_PATH,
  WORLD_PROMO_REGISTRY_COST,
  buildProjectPromoBody,
  buildScratchPromoBody,
  extractPromoLyrics,
  filterPromoProjects,
  getPromoClips,
  isPromoVideoProject,
  joinPromoInstructions,
  parsePromoProjects,
  promoFontInstruction,
  type PromoProject,
} from "./promo-clip-bench";

const project = (patch: Partial<PromoProject> = {}): PromoProject => ({
  id: "p1",
  title: "Project One",
  project_type: "Make a Song",
  artist_name: "Thy Cheat Code",
  song_title: "Crown Season",
  genre: "Hip Hop",
  mood: "Victory",
  input_data: null,
  output_data: null,
  credits_used: 4,
  created_at: "2026-01-01T00:00:00Z",
  ...patch,
});

describe("the rails + the identity pin", () => {
  it("rides the page's exact rails", () => {
    expect(WORLD_PROMO_PATH).toBe("/api/generate-promo-clips");
    expect(WORLD_PROMO_PROJECTS_PATH).toBe("/api/projects");
  });

  it("the registry row for the rail is 100 — read, never retyped", () => {
    expect(WORLD_PROMO_REGISTRY_COST).toBe(100);
    expect(getCreditCost(WORLD_PROMO_PATH)?.cost).toBe(100);
    expect(WORLD_PROMO_REGISTRY_COST).toBe(getCreditCost(WORLD_PROMO_PATH)?.cost);
    expect(WORLD_PROMO_FEATURE).toBe("Generate Promo Clips");
    expect(WORLD_PROMO_FEATURE).toBe(getCreditCost(WORLD_PROMO_PATH)?.feature);
  });
});

describe("the page's option lists — English ids for the API", () => {
  it("carries the page's eight promo types, five platforms, genres, moods and goals", () => {
    expect(PROMO_TYPES.map((p) => p.id)).toEqual([
      "Hook Promo", "Best Bar Clip", "Release Announcement", "Music Video Teaser",
      "Behind The Song", "Lyrics Clip", "Countdown Post", "Streaming Call-To-Action",
    ]);
    expect(PROMO_PLATFORM_IDS).toEqual([
      "TikTok 9:16", "Instagram Reels 9:16", "YouTube Shorts 9:16", "Square 1:1", "All Platforms",
    ]);
    expect(PROMO_PLATFORMS.map((p) => p.aspect)).toEqual(["9:16", "9:16", "9:16", "1:1", ""]);
    expect(PROMO_GENRES).toHaveLength(12);
    expect(PROMO_MOODS).toHaveLength(12);
    expect(PROMO_GOALS).toHaveLength(7);
    expect(PROMO_GENRES[0]).toEqual({ id: "Hip Hop", i18nKey: "hipHop" });
    expect(PROMO_GOALS[0]).toEqual({ id: "Build hype before release", i18nKey: "buildHype" });
  });

  it("every option carries its catalog key beside its id", () => {
    for (const list of [PROMO_TYPES, PROMO_PLATFORMS, PROMO_GENRES, PROMO_MOODS, PROMO_GOALS]) {
      for (const o of list) {
        expect(o.id.length).toBeGreaterThan(0);
        expect(o.i18nKey.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("the page's extraction + search rules", () => {
  it("extracts lyrics from the inputs first, then the FULL LYRICS section", () => {
    expect(extractPromoLyrics(project({ input_data: { lyrics: "my own lyrics here" } }))).toBe("my own lyrics here");
    expect(extractPromoLyrics(project({ input_data: { existingLyrics: "existing words here" } }))).toBe("existing words here");
    expect(
      extractPromoLyrics(project({ output_data: { result: "## FULL LYRICS\nline one and two\n## NEXT\nx" } })),
    ).toBe("line one and two");
    expect(extractPromoLyrics(project({ input_data: { lyrics: "short" } }))).toBeNull();
    expect(extractPromoLyrics(project())).toBeNull();
  });

  it("clips are the scenes carrying a demo clip", () => {
    const p = project({
      output_data: {
        scenes: [
          { demoClipUrl: "https://x/1.mp4" } as never,
          { demoClipUrl: null } as never,
          { demoClipUrl: "https://x/2.mp4" } as never,
        ],
      },
    });
    expect(getPromoClips(p)).toHaveLength(2);
    expect(getPromoClips(project())).toEqual([]);
  });

  it("search matches artist, song or title, case-insensitively", () => {
    const list = [project(), project({ id: "p2", artist_name: "Nova", song_title: "Rise", title: "Other" })];
    expect(filterPromoProjects(list, "")).toHaveLength(2);
    expect(filterPromoProjects(list, "crown").map((p) => p.id)).toEqual(["p1"]);
    expect(filterPromoProjects(list, "NOVA").map((p) => p.id)).toEqual(["p2"]);
    expect(filterPromoProjects(list, "zzz")).toEqual([]);
  });

  it("video projects are the page's two video types", () => {
    expect(isPromoVideoProject("Make a Music Video")).toBe(true);
    expect(isPromoVideoProject("Make Song + Video")).toBe(true);
    expect(isPromoVideoProject("Make a Song")).toBe(false);
  });

  it("the projects read is defended — a non-array payload is a failed load", () => {
    expect(parsePromoProjects({ projects: [] })).toEqual([]);
    expect(parsePromoProjects({})).toBeNull();
    expect(parsePromoProjects(null)).toBeNull();
  });
});

describe("the two request bodies — the page's, verbatim", () => {
  it("composes instructions the page's way: member words, then the font line", () => {
    expect(promoFontInstruction("Anton")).toBe('On-screen text and titles: set them in the "Anton" typeface.');
    expect(promoFontInstruction("")).toBe("");
    expect(joinPromoInstructions("Drop Friday", "Anton")).toBe(
      'Drop Friday\nOn-screen text and titles: set them in the "Anton" typeface.',
    );
    expect(joinPromoInstructions("", "Anton")).toBe('On-screen text and titles: set them in the "Anton" typeface.');
    expect(PROMO_DEFAULT_FONT).toBe("Anton");
  });

  it("the project body pulls the project's own fields, lyrics hook and clip picks", () => {
    const p = project({
      input_data: { lyrics: "the hook line from the project lyrics" },
      output_data: { scenes: [{ demoClipUrl: "https://x/1.mp4" } as never] },
    });
    expect(
      buildProjectPromoBody({
        project: p, platform: "TikTok 9:16", promoType: "Hook Promo",
        hookOverride: "", specialInstructions: "", font: "Anton", selectedClipIds: ["https://x/1.mp4"],
      }),
    ).toEqual({
      artistName: "Thy Cheat Code",
      songTitle: "Crown Season",
      genre: "Hip Hop",
      mood: "Victory",
      platform: "TikTok 9:16",
      promoGoal: "Hook Promo",
      songHook: "the hook line from the project lyrics",
      instructions: 'On-screen text and titles: set them in the "Anton" typeface.',
      promoType: "Hook Promo",
      lyrics: "the hook line from the project lyrics",
      hasRunwayClips: true,
      clipCount: 1,
      selectedClipIds: ["https://x/1.mp4"],
    });
  });

  it("a hook override wins over the extracted lyrics (first 500 chars otherwise)", () => {
    const long = "x".repeat(600);
    const p = project({ input_data: { lyrics: long } });
    const withOverride = buildProjectPromoBody({
      project: p, platform: "Square 1:1", promoType: "Lyrics Clip",
      hookOverride: "my bar", specialInstructions: "", font: "", selectedClipIds: [],
    });
    expect(withOverride.songHook).toBe("my bar");
    const without = buildProjectPromoBody({
      project: p, platform: "Square 1:1", promoType: "Lyrics Clip",
      hookOverride: "", specialInstructions: "", font: "", selectedClipIds: [],
    });
    expect((without.songHook as string)).toHaveLength(500);
    expect(without.hasRunwayClips).toBe(false);
    expect(without.clipCount).toBe(0);
  });

  it("the scratch body carries the form + the loaded vault", () => {
    const vault = { id: "v1", artist_name: "Thy Cheat Code" };
    expect(
      buildScratchPromoBody({
        values: {
          artistName: "Thy Cheat Code", songTitle: "Crown Season", genre: "Trap", mood: "Dark",
          platform: "All Platforms", promoGoal: "Go viral with hook", songHook: "the hook",
          specialInstructions: "Friday",
        },
        font: "Anton",
        artistVault: vault,
      }),
    ).toEqual({
      artistName: "Thy Cheat Code",
      songTitle: "Crown Season",
      genre: "Trap",
      mood: "Dark",
      platform: "All Platforms",
      promoGoal: "Go viral with hook",
      songHook: "the hook",
      instructions: 'Friday\nOn-screen text and titles: set them in the "Anton" typeface.',
      artistVault: vault,
    });
  });
});
