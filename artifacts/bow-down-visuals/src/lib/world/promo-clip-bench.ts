/* ─── Promo Clip bench in-world (Stack-50 world-tools,
   census item 4) ──────────────────────────────────────────
   The Promo Clip generator native in the Promote Room — the
   /promo-clip page's own flow on its own rails:

     GET  /api/projects → { projects } (the project picker)
     POST /api/generate-promo-clips (via lib/generate-api's
          callGenerateApi, through confirmedFetch)

   This seam carries the page's own presentation data and
   pure helpers — the option lists (ids stay English for the
   API; labels ride the page's promo-clip.* catalog keys),
   the lyrics/clips extraction from a project, the search
   rule, and the two request-body builders — so the bench
   sends byte-identical bodies to the page's:

   - The price is NEVER retyped here. The registry row
     (/api/generate-promo-clips, 100) is read through
     getCreditCost only to pin the rail's identity in tests;
     callGenerateApi runs the spend through confirmedFetch,
     which resolves that same registry figure and shows the
     page's own CreditConfirm before anything is sent.
     Declining sends no request and charges nothing; an
     out-of-Bucs answer surfaces as the page's own
     out_of_credits state.
   - From a project: the body pulls the project's own
     artist/song/genre/mood, its extracted lyrics as the
     hook (or the member's override), its demo clips'
     count + the picked clip ids, and the font instruction —
     the page's composition, verbatim.
   - From scratch: the form's fields + the loaded artist
     vault, the page's composition, verbatim.
   - A finished plan lands in the hub project as a script
     asset, the page's own next step, kept in-World.

   Copy: the bench renders the page's own promo-clip.*
   catalog strings throughout; only the desk's title /
   subtitle / result lines are new, under
   worldPromoClipBench.* (English-verbatim in the other nine
   catalogs, UNREVIEWED — the house convention). */
import { getCreditCost } from "@/lib/credit-costs";
import type { SceneData } from "@/lib/scene-parser";

export const WORLD_PROMO_PATH = "/api/generate-promo-clips";
export const WORLD_PROMO_PROJECTS_PATH = "/api/projects";

/** The registry's row for the rail (100) — the rail's
 *  identity pin, read through getCreditCost, never retyped.
 *  The confirmed figure is this same registry row, resolved
 *  by confirmedFetch at send time. */
export const WORLD_PROMO_REGISTRY_COST =
  getCreditCost(WORLD_PROMO_PATH)?.cost ?? -1;

/** The confirmation's feature name — the registry's own
 *  words for this charge. */
export const WORLD_PROMO_FEATURE =
  getCreditCost(WORLD_PROMO_PATH)?.feature ?? "Generate Promo Clips";

/* ── The page's option lists (ids are the API's words; the
      labels are the catalog's, under promo-clip.*) ─────── */

export const PROMO_TYPES = [
  { id: "Hook Promo", i18nKey: "hookPromo" },
  { id: "Best Bar Clip", i18nKey: "bestBarClip" },
  { id: "Release Announcement", i18nKey: "releaseAnnouncement" },
  { id: "Music Video Teaser", i18nKey: "musicVideoTeaser" },
  { id: "Behind The Song", i18nKey: "behindTheSong" },
  { id: "Lyrics Clip", i18nKey: "lyricsClip" },
  { id: "Countdown Post", i18nKey: "countdownPost" },
  { id: "Streaming Call-To-Action", i18nKey: "streamingCta" },
] as const;

export const PROMO_PLATFORMS = [
  { id: "TikTok 9:16", i18nKey: "tiktok", aspect: "9:16" },
  { id: "Instagram Reels 9:16", i18nKey: "reels", aspect: "9:16" },
  { id: "YouTube Shorts 9:16", i18nKey: "shorts", aspect: "9:16" },
  { id: "Square 1:1", i18nKey: "square", aspect: "1:1" },
  { id: "All Platforms", i18nKey: "allPlatforms", aspect: "" },
] as const;

export const PROMO_PLATFORM_IDS = PROMO_PLATFORMS.map((p) => p.id);

export const PROMO_GENRES = [
  { id: "Hip Hop", i18nKey: "hipHop" },
  { id: "Drill", i18nKey: "drill" },
  { id: "Trap", i18nKey: "trap" },
  { id: "R&B", i18nKey: "rnb" },
  { id: "Pop", i18nKey: "pop" },
  { id: "Afrobeats", i18nKey: "afrobeats" },
  { id: "Dancehall", i18nKey: "dancehall" },
  { id: "Gospel", i18nKey: "gospel" },
  { id: "Kids Music", i18nKey: "kidsMusic" },
  { id: "Rock", i18nKey: "rock" },
  { id: "Country", i18nKey: "country" },
  { id: "Other", i18nKey: "other" },
] as const;

export const PROMO_MOODS = [
  { id: "Luxury", i18nKey: "luxury" },
  { id: "Dark", i18nKey: "dark" },
  { id: "Emotional", i18nKey: "emotional" },
  { id: "Street", i18nKey: "street" },
  { id: "Romantic", i18nKey: "romantic" },
  { id: "Energetic", i18nKey: "energetic" },
  { id: "Pain", i18nKey: "pain" },
  { id: "Victory", i18nKey: "victory" },
  { id: "Party", i18nKey: "party" },
  { id: "Inspirational", i18nKey: "inspirational" },
  { id: "Funny", i18nKey: "funny" },
  { id: "Kid-Friendly", i18nKey: "kidFriendly" },
] as const;

export const PROMO_GOALS = [
  { id: "Build hype before release", i18nKey: "buildHype" },
  { id: "Promote new song", i18nKey: "promoteSong" },
  { id: "Push music video", i18nKey: "pushMusicVideo" },
  { id: "Get more streams", i18nKey: "getStreams" },
  { id: "Go viral with hook", i18nKey: "goViral" },
  { id: "Promote artist brand", i18nKey: "promoteBrand" },
  { id: "Announce release date", i18nKey: "announceReleaseDate" },
] as const;

/** The page's default on-screen-text font. */
export const PROMO_DEFAULT_FONT = "Anton";

/** The font line folded into both modes' instructions —
 *  the page's own sentence. */
export function promoFontInstruction(font: string): string {
  return font ? `On-screen text and titles: set them in the "${font}" typeface.` : "";
}

/** Both modes compose instructions the same way: the
 *  member's words first, the font line after. */
export function joinPromoInstructions(instructions: string, font: string): string {
  return [instructions, promoFontInstruction(font)].filter(Boolean).join("\n");
}

/* ── Projects — the page's shape and its pure helpers ──── */

export interface PromoProject {
  id: string;
  title: string;
  project_type: string;
  artist_name: string | null;
  song_title: string | null;
  genre: string | null;
  mood: string | null;
  input_data: Record<string, unknown> | null;
  output_data: {
    result?: string;
    scenes?: SceneData[];
  } | null;
  credits_used: number;
  created_at: string;
}

/** The projects read, defended the page's way: a non-array
 *  payload is a failed load (null), never a fake empty list. */
export function parsePromoProjects(data: unknown): PromoProject[] | null {
  const projects = (data as { projects?: unknown } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  return projects as PromoProject[];
}

/** The page's lyrics extraction: the project's own lyrics
 *  input, else its existing-lyrics input, else the FULL
 *  LYRICS section of its result — each only when it's real
 *  content (>10 chars). */
export function extractPromoLyrics(project: PromoProject): string | null {
  const inputLyrics = project.input_data?.["lyrics"];
  if (typeof inputLyrics === "string" && inputLyrics.length > 10) return inputLyrics;
  const inputExisting = project.input_data?.["existingLyrics"];
  if (typeof inputExisting === "string" && inputExisting.length > 10) return inputExisting;
  const result = project.output_data?.result ?? "";
  const match = result.match(/##\s*FULL LYRICS\s*\n([\s\S]+?)(?=\n##|$)/i);
  if (match) {
    const extracted = match[1].trim();
    if (extracted.length > 10) return extracted;
  }
  return null;
}

/** The page's clip extraction: the project's scenes that
 *  carry a demo clip. */
export function getPromoClips(project: PromoProject): SceneData[] {
  return (project.output_data?.scenes ?? []).filter((s) => !!s.demoClipUrl);
}

/** The page's project search: artist, song or title,
 *  case-insensitive substring. */
export function filterPromoProjects(projects: PromoProject[], search: string): PromoProject[] {
  if (!search) return projects;
  const q = search.toLowerCase();
  return projects.filter(
    (p) =>
      (p.artist_name ?? "").toLowerCase().includes(q) ||
      (p.song_title ?? "").toLowerCase().includes(q) ||
      (p.title ?? "").toLowerCase().includes(q),
  );
}

/** Whether the project is a video project (the page's rule
 *  for its editor door). */
export function isPromoVideoProject(type: string): boolean {
  return type === "Make a Music Video" || type === "Make Song + Video";
}

/* ── The two request bodies — the page's, verbatim ─────── */

export function buildProjectPromoBody(args: {
  project: PromoProject;
  platform: string;
  promoType: string;
  hookOverride: string;
  specialInstructions: string;
  font: string;
  selectedClipIds: string[];
}): Record<string, unknown> {
  const { project } = args;
  const lyrics = extractPromoLyrics(project);
  const clips = getPromoClips(project);
  return {
    artistName: project.artist_name ?? "",
    songTitle: project.song_title ?? "",
    genre: project.genre ?? "",
    mood: project.mood ?? "",
    platform: args.platform,
    promoGoal: args.promoType,
    songHook: args.hookOverride || (lyrics ? lyrics.slice(0, 500) : ""),
    instructions: joinPromoInstructions(args.specialInstructions, args.font),
    promoType: args.promoType,
    lyrics: lyrics ?? "",
    hasRunwayClips: clips.length > 0,
    clipCount: clips.length,
    selectedClipIds: args.selectedClipIds,
  };
}

export interface PromoScratchValues {
  artistName: string;
  songTitle: string;
  genre: string;
  mood: string;
  platform: string;
  promoGoal: string;
  songHook: string;
  specialInstructions: string;
}

export function buildScratchPromoBody(args: {
  values: PromoScratchValues;
  font: string;
  artistVault: unknown;
}): Record<string, unknown> {
  const v = args.values;
  return {
    artistName: v.artistName,
    songTitle: v.songTitle,
    genre: v.genre,
    mood: v.mood,
    platform: v.platform,
    promoGoal: v.promoGoal,
    songHook: v.songHook,
    instructions: joinPromoInstructions(v.specialInstructions, args.font),
    artistVault: args.artistVault,
  };
}
