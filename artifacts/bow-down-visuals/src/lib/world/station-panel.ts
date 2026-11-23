/**
 * station-panel.ts — the pure seam between a door-station
 * (lib/world/stations) and its panel: who may actually open a
 * door, and what opening it resolves to under registry v2.
 *
 * Registry v2 (NATIVE-PLAN §3.0): a station NEVER resolves to a
 * website page component. `resolveStationPanel` below is the one
 * resolution the panel host renders from, and its union has no
 * page variant — that absence is the law, pinned by the tests.
 * The in-panel router table that once served bare-page targets
 * was deleted at the plan's Step 8, together with the router
 * itself: nothing in the palace can mount a website page anymore.
 */
import type { NativePattern, PalaceStation } from "./stations";
import { duetEditorHref, shortSoundEditorHref, stitchEditorHref } from "../short-publish";

/** A members-only door, met by a guest: the station still shows —
 *  its name, its pitch, and the sign-in ask — it just doesn't open.
 *  Never a dead button (the palace's guest rule). */
export function stationGuestBlocked(station: PalaceStation, isGuest: boolean): boolean {
  return station.membersOnly && isGuest;
}

/* ─── Registry v2 resolution ────────────────────────────────────────
   What opening a station yields. There is deliberately NO page
   variant: a station can never resolve to a mounted website page
   component again. Native stations resolve to their pattern —
   until that pattern's surface ships, the host renders the honest
   "being rebuilt" placeholder for the pattern (the placeholder IS
   the native resolution's rendered form in this framework step). */

/** The transfer footer's exact label — one quiet button, learned
 *  once, trusted everywhere (NATIVE-PLAN §3.0, owner ruling Q3). */
export const TRANSFER_BUTTON_LABEL = "Open on the website ↗";

/* ─── Locale resolution (Stack 200 Lane E1, item E-3) ──────────────
   The constant above stays the canonical English label (the value
   pins hold it); at render the footer resolves the words through
   the locale catalogs (worldStationPanel.transferButton) with the
   constant riding as the defaultValue, so a locale the catalogs
   haven't reached yet still reads exactly the learned label. */

export type StationPanelTranslate = (
  key: string,
  opts?: Record<string, unknown>,
) => string;

export function transferButtonLabel(
  t?: StationPanelTranslate,
  fallback: string = TRANSFER_BUTTON_LABEL,
): string {
  return t ? t("worldStationPanel.transferButton", { defaultValue: fallback }) : fallback;
}

/* ─── Station name + tagline resolution (Stack 50 Wave 8, W8-C04) ──
   The registry in lib/world/stations stays the canonical English
   (its name/tagline fields are data the value pins hold); at render
   the panel resolves the words through the locale catalogs by
   station id (worldStationPanel.stations.<id>.name / .tagline)
   with the registry's own words riding as the defaultValue, so a
   locale the catalogs haven't reached yet still reads exactly the
   registry's name. Display-only keying — the registry never
   changes. */

export function stationName(
  t: StationPanelTranslate | undefined,
  station: PalaceStation,
): string {
  return t
    ? t(`worldStationPanel.stations.${station.id}.name`, { defaultValue: station.name })
    : station.name;
}

export function stationTagline(
  t: StationPanelTranslate | undefined,
  station: PalaceStation,
): string {
  return t
    ? t(`worldStationPanel.stations.${station.id}.tagline`, { defaultValue: station.tagline })
    : station.tagline;
}

/* ─── The standing switch — the OTHER outbound door ─────────────────
   Owner addendum (Oct 17, 14:29 EDT): "vice versa, I should be in
   the VR world and have an option to switch [to] the actual
   website." Alongside the per-panel footer peeks there is a
   STANDING exit in the world page's chrome: "Switch to the
   website", always reachable in the room header, both themes,
   guests included. The two doors are deliberately distinct:
   - the footer (above) is a PEEK — a station's exact page, deep
     link included, in a NEW TAB; the palace stays where it was.
   - the switch is the plain EXIT — a same-tab navigation to the
     site root; you leave the palace for the 2D website.
   The labels are exact and never interchangeable. */
export const SWITCH_TO_WEBSITE_LABEL = "Switch to the website";

/** The standing switch's destination: the website's root — the
 *  simple way out, not any station's deep link. */
export const WEBSITE_HOME_PATH = "/";

type StationPanelResolution =
  | { type: "guest-pitch"; station: PalaceStation }
  /* A members-only door with a bounded public tier (the Hook
     Desk's free-tools tier, S50 W2-16): a guest resolves HERE —
     the free tier's own panel, riding the same durable daily cap
     and sign-up door as the 2D page — never the member surface. */
  | { type: "guest-tier"; station: PalaceStation; tier: "free-tools" }
  | {
      type: "native";
      station: PalaceStation;
      pattern: NativePattern;
      /** The transfer footer's href: the station's exact former
       *  website path. Registry tests pin a non-null websitePath
       *  for every native station, so the "/" fallback is
       *  unreachable in practice. */
      websitePath: string;
    }
  | {
      type: "custom";
      station: PalaceStation;
      id: string;
      /** The transfer footer's href when this custom station names
       *  one — websitePath IS the switch: customs born without a
       *  website page carry null and render no footer, exactly as
       *  they always have. Two customs name one: the Beat
       *  Marketplace (/beats, its exact former page) and — since
       *  S50 W2-18 — the creator-room store/music/screen doors
       *  (the host's /artist/<slug> page). The frame ends those
       *  panels with the standard footer. */
      websitePath: string | null;
    }
  | { type: "stepthrough"; station: PalaceStation; path: string };

/** Resolve a station open for this walker. Guests at members-only
 *  doors resolve to the guest pitch for EVERY kind — the pitch is
 *  checked before the kind, exactly as the host has always done. */
export function resolveStationPanel(
  station: PalaceStation,
  isGuest: boolean,
): StationPanelResolution {
  if (stationGuestBlocked(station, isGuest)) {
    /* The one exception to the pitch: a door carrying a bounded
       public tier hands the guest that tier (its own cap and
       sign-up door do the members-only talking). */
    if (station.guestTier) {
      return { type: "guest-tier", station, tier: station.guestTier };
    }
    return { type: "guest-pitch", station };
  }
  switch (station.panel.kind) {
    case "native":
      return {
        type: "native",
        station,
        pattern: station.panel.pattern,
        websitePath: station.websitePath ?? "/",
      };
    case "custom":
      return { type: "custom", station, id: station.panel.id, websitePath: station.websitePath };
    case "stepthrough":
      return { type: "stepthrough", station, path: station.panel.path };
  }
}

/* ─── The editor step-through's deep link ───────────────────────────
   Stepping through the Create Wing's editor door should land where
   the creator left off: the editor opens a project from its
   ?project= search param (the site-wide convention — dashboard's
   Continue button, My Projects, the review links all build
   /video-editor?project=<id>). Inside the palace there is no real
   URL to carry it, so the step-through seeds the editor's router
   location with the search instead. */

/** One row of GET /api/projects as the client reads it (the route
 *  orders newest-first and selects created_at — there is no
 *  updated_at on the wire). */
export interface EditorProjectRow {
  id: string;
  created_at?: string | null;
  createdAt?: string | null;
}

/** The creator's most recent editor project: the greatest
 *  created_at wins (the dashboard's Continue notion, made
 *  order-independent); ties and unreadable stamps keep list order.
 *  No projects — or none with an id — means null: the step-through
 *  opens the editor fresh, exactly as it always has. */
export function newestEditorProjectId(projects: ReadonlyArray<EditorProjectRow>): string | null {
  let bestId: string | null = null;
  let bestAt = -Infinity;
  for (const p of projects) {
    if (!p || typeof p.id !== "string" || p.id.length === 0) continue;
    const stamp = Date.parse(p.created_at ?? p.createdAt ?? "");
    const at = Number.isFinite(stamp) ? stamp : -Infinity;
    if (bestId === null || at > bestAt) {
      bestId = p.id;
      bestAt = at;
    }
  }
  return bestId;
}

/** A preset seed for the step-through: the editor query param
 *  the preset's 2D deep link carries, plus the preset slug.
 *  The editor applies it through its own param reader — the same
 *  reader the 2D link lands on (video-editor reads fx /
 *  textstyle / transition on load, and ?remix= through its
 *  Trending Remix deep-link reader — the Remix desk's fallback
 *  param, stack200 lane B1). */
export interface EditorPresetSeed {
  param: "fx" | "textstyle" | "transition" | "remix";
  slug: string;
}

/** A Shorts handoff seed for the step-through (stack50
 *  world-shorts): the Shorts desk's duet / stitch / use-this-sound
 *  doors. The seed is not a translation of the 2D deep link — it
 *  IS the 2D deep link's own query, taken from the same builders
 *  (lib/short-publish) the website's buttons use, so the editor's
 *  Repurpose tab receives exactly what the page would send. */
export interface EditorShortSeed {
  mode: "duet" | "stitch" | "sound";
  /** The short's profile-video id (duet/stitch) or the Shorts
   *  sound_id (sound) — the reference the mode's href carries. */
  id: string;
}

/** The query string a Shorts seed contributes: the search half of
 *  the mode's own editor href (tab=repurpose&duet=video:<id> and
 *  its siblings), verbatim. */
export function editorShortSearch(seed: EditorShortSeed): string {
  const href =
    seed.mode === "duet"
      ? duetEditorHref(seed.id)
      : seed.mode === "stitch"
        ? stitchEditorHref(seed.id)
        : shortSoundEditorHref(seed.id);
  const q = href.indexOf("?");
  return q >= 0 ? href.slice(q + 1) : "";
}

/** The search the step-through seeds for the editor: the project
 *  deep link when one exists, empty (a fresh editor) when not —
 *  plus the Library preset seed when a desk handed one over, plus
 *  the Shorts seed when the Shorts desk handed one over. */
export function editorStepthroughSearch(
  projectId: string | null,
  preset?: EditorPresetSeed | null,
  shortSeed?: EditorShortSeed | null,
): string {
  const parts: string[] = [];
  if (projectId) parts.push(`project=${encodeURIComponent(projectId)}`);
  if (preset) parts.push(`${preset.param}=${encodeURIComponent(preset.slug)}`);
  if (shortSeed) parts.push(editorShortSearch(shortSeed));
  return parts.join("&");
}
