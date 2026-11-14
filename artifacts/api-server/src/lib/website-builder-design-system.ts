/**
 * website-builder-design-system.ts — STEP 1 of the builder brand-system
 * build (brand-system-scope.md §3 + §5 step 1).
 *
 * One resolved DesignSystem object per build, assembled server-side from
 * what the member's account ALREADY holds (their saved brand kit + profile,
 * loaded by lib/website-builder-seed) plus the build-time answers captured
 * in the brand step and carried on the project brief. Every field names
 * its real source; nothing is invented:
 *
 *  - Palette comes from the kit's colors. With no kit colors, the brief's
 *    `colorScheme` free text is recorded verbatim as an UNPARSED
 *    `paletteNote` — no hex is ever guessed from prose — and 'palette'
 *    is still flagged missing.
 *  - Typography is the kit font pair the member picked (`fontPairIndex`
 *    on the brief, default 0) — not always pair 1.
 *  - A profile photo is NEVER silently the logo: with no kit logo, the
 *    profile `avatar_url` is exposed only as a `logoCandidate` flagged
 *    `needsConfirmation` and labeled a profile photo, and 'logo' stays
 *    in the missing list until the member confirms it.
 *  - Imagery style / avoid-list: the brief answer wins, the kit's
 *    save-back fields are the fallback, otherwise missing.
 *  - Layout density has NO default: answers are captured, not guessed
 *    (scope §3) — an unanswered density is missing, not 'balanced'.
 *
 * Discipline matches the seed: resolving NEVER throws. Any failure (or
 * garbage-shaped input) degrades to an all-missing system so a later
 * step can proceed on the honest "what's missing" path instead of
 * failing a build.
 */
import type { StoredBrandKit } from "./brand-record";
import { logger } from "./logger";

export type LayoutDensity = "big-hero" | "balanced" | "compact";

const LAYOUT_DENSITIES: readonly LayoutDensity[] = ["big-hero", "balanced", "compact"];

/** The pieces a design system can be honestly missing. */
export type DesignSystemMissingPiece =
  | "palette"
  | "typography"
  | "logo"
  | "brandName"
  | "voice"
  | "imageryStyle"
  | "avoidList"
  | "layoutDensity";

export interface DesignSystemColor {
  hex: string;
  name: string;
  role: string;
}

export interface DesignSystemTypography {
  heading: string;
  body: string;
  usage: string;
  /** 0-based index into the kit's stored font pairs — the member's pick. */
  fontPairIndex: number;
}

export interface DesignSystem {
  /** Up to 5 kit colors; empty when the kit holds none. */
  palette: DesignSystemColor[];
  /** The brief's colorScheme free text, verbatim and unparsed, recorded
   *  ONLY when there is no kit palette. Never a source of hexes. */
  paletteNote: string | null;
  typography: DesignSystemTypography | null;
  /** The confirmed logo — only ever the kit's logoUrl. */
  logo: { url: string; source: "kit" } | null;
  /** The profile photo offered as a logo stand-in. NOT a logo: it is
   *  labeled as a profile photo and must be confirmed by the member
   *  before any later step may use it as one. */
  logoCandidate: {
    url: string;
    source: "profile-avatar";
    label: "profile photo";
    needsConfirmation: true;
  } | null;
  brandName: string | null;
  tagline: string | null;
  voice: {
    vibe: string;
    bioLines: string[];
    source: "kit" | "brief";
  } | null;
  imageryStyle: string | null;
  avoidList: string | null;
  layoutDensity: LayoutDensity | null;
}

/** The build-time answers, as carried on the generate request / stored
 *  project brief (WebsiteBuildBrief), plus the brief's site name under
 *  either of its live names. All fields optional. */
export interface DesignSystemBriefAnswers {
  siteName?: string | null;
  businessName?: string | null;
  style?: string | null;
  colorScheme?: string | null;
  avoidList?: string | null;
  imageryStyle?: string | null;
  layoutDensity?: LayoutDensity | string | null;
  fontPairIndex?: number | null;
}

/** The seed-shaped slice the resolver reads: the profile material and
 *  the stored kit, exactly as loadCreatorSeed returns them. Structural —
 *  a full CreatorSeed satisfies this; songs/videos/products/shows are
 *  content the look wraps, not part of the design system itself. */
export interface DesignSystemSeedLike {
  profile: { avatarUrl?: string | null } | null;
  brandKit?: StoredBrandKit | null;
}

export interface ResolveDesignSystemInput {
  /** Already-loaded seed (preferred — no re-querying). */
  seed?: DesignSystemSeedLike | null;
  /** Direct overrides/alternatives to the seed's slices. */
  profile?: { avatarUrl?: string | null } | null;
  brandKit?: StoredBrandKit | null;
  brief?: DesignSystemBriefAnswers | null;
  /** The brief's site name, when it travels outside the brief object
   *  (the generate request's businessName). */
  siteName?: string | null;
  businessName?: string | null;
}

export interface ResolvedDesignSystem {
  system: DesignSystem;
  missing: DesignSystemMissingPiece[];
}

const ALL_MISSING: readonly DesignSystemMissingPiece[] = [
  "palette",
  "typography",
  "logo",
  "brandName",
  "voice",
  "imageryStyle",
  "avoidList",
  "layoutDensity",
];

function emptySystem(): DesignSystem {
  return {
    palette: [],
    paletteNote: null,
    typography: null,
    logo: null,
    logoCandidate: null,
    brandName: null,
    tagline: null,
    voice: null,
    imageryStyle: null,
    avoidList: null,
    layoutDensity: null,
  };
}

function clean(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function cleanOrNull(v: unknown): string | null {
  const s = clean(v);
  return s ? s : null;
}

function resolveInternal(input: ResolveDesignSystemInput): ResolvedDesignSystem {
  const seed = input.seed ?? null;
  const kit = (input.brandKit ?? seed?.brandKit ?? null) as StoredBrandKit | null;
  const profile = input.profile ?? seed?.profile ?? null;
  const brief = input.brief ?? null;

  const missing: DesignSystemMissingPiece[] = [];
  const system = emptySystem();

  /* ── Palette ─────────────────────────────────────────────────────── */
  const kitColors = Array.isArray(kit?.colors) ? kit.colors : [];
  system.palette = kitColors
    .filter((c): c is DesignSystemColor => !!c && typeof c === "object")
    .map((c) => ({ hex: clean(c.hex), name: clean(c.name), role: clean(c.role) }))
    .filter((c) => c.hex)
    .slice(0, 5);
  if (system.palette.length === 0) {
    /* Fallback is the brief's free text, recorded unparsed — a note,
       never a palette — and palette is still honestly missing. */
    system.paletteNote = cleanOrNull(brief?.colorScheme);
    missing.push("palette");
  }

  /* ── Typography — the member's picked pair, not just pair 1 ──────── */
  const kitFonts = Array.isArray(kit?.fonts) ? kit.fonts : [];
  const picked = brief?.fontPairIndex;
  const fontPairIndex =
    typeof picked === "number" && Number.isInteger(picked) && picked >= 0 ? picked : 0;
  const pair =
    kitFonts[fontPairIndex] ?? (fontPairIndex !== 0 ? kitFonts[0] : undefined);
  if (pair && (clean(pair.heading) || clean(pair.body))) {
    system.typography = {
      heading: clean(pair.heading),
      body: clean(pair.body),
      usage: clean(pair.usage),
      fontPairIndex: pair === kitFonts[fontPairIndex] ? fontPairIndex : 0,
    };
  } else {
    missing.push("typography");
  }

  /* ── Logo — the kit's logo, or an honestly flagged candidate ─────── */
  const kitLogo = cleanOrNull(kit?.logoUrl);
  if (kitLogo) {
    system.logo = { url: kitLogo, source: "kit" };
  } else {
    const avatar = cleanOrNull(profile?.avatarUrl);
    if (avatar) {
      system.logoCandidate = {
        url: avatar,
        source: "profile-avatar",
        label: "profile photo",
        needsConfirmation: true,
      };
    }
    missing.push("logo");
  }

  /* ── Brand name + tagline ────────────────────────────────────────── */
  system.brandName =
    cleanOrNull(kit?.brandName) ??
    cleanOrNull(brief?.siteName) ??
    cleanOrNull(brief?.businessName) ??
    cleanOrNull(input.siteName) ??
    cleanOrNull(input.businessName);
  if (!system.brandName) missing.push("brandName");
  const kitTaglines = Array.isArray(kit?.taglines) ? kit.taglines : [];
  system.tagline =
    cleanOrNull(kit?.selectedTagline) ?? cleanOrNull(kitTaglines[0]);

  /* ── Voice — kit vibe + bio lines, else the brief's style text ───── */
  const kitVibe = clean(kit?.vibe);
  const kitBioLines = Array.isArray(kit?.bioLines)
    ? kit.bioLines.map((b) => clean(b)).filter(Boolean)
    : [];
  if (kitVibe || kitBioLines.length > 0) {
    system.voice = { vibe: kitVibe, bioLines: kitBioLines, source: "kit" };
  } else {
    const briefStyle = cleanOrNull(brief?.style);
    if (briefStyle) {
      system.voice = { vibe: briefStyle, bioLines: [], source: "brief" };
    } else {
      missing.push("voice");
    }
  }

  /* ── Imagery style + avoid-list — brief answer over kit save-back ── */
  system.imageryStyle =
    cleanOrNull(brief?.imageryStyle) ?? cleanOrNull(kit?.imageryStyle);
  if (!system.imageryStyle) missing.push("imageryStyle");

  system.avoidList = cleanOrNull(brief?.avoidList) ?? cleanOrNull(kit?.avoidList);
  if (!system.avoidList) missing.push("avoidList");

  /* ── Layout density — captured, never guessed (no default) ───────── */
  const density = brief?.layoutDensity;
  if (typeof density === "string" && (LAYOUT_DENSITIES as readonly string[]).includes(density)) {
    system.layoutDensity = density as LayoutDensity;
  } else {
    missing.push("layoutDensity");
  }

  return { system, missing };
}

/**
 * Resolve the member's design system from their already-loaded seed/kit
 * plus the brief answers. NEVER throws — on any failure it returns an
 * all-missing system in the seed's honest style.
 */
export function resolveDesignSystem(input: ResolveDesignSystemInput): ResolvedDesignSystem {
  try {
    if (!input || typeof input !== "object") {
      return { system: emptySystem(), missing: [...ALL_MISSING] };
    }
    return resolveInternal(input);
  } catch (err) {
    logger.error({ err }, "[website-builder] design-system resolve failed — all-missing system");
    return { system: emptySystem(), missing: [...ALL_MISSING] };
  }
}

export interface DesignSystemSummary {
  paletteCount: number;
  /** "Heading / Body" for the resolved pair, or null when there is none. */
  fontPair: string | null;
  logoPresent: boolean;
  logoCandidatePresent: boolean;
  brandName: string | null;
  layoutDensity: LayoutDensity | null;
  /** One-line display summary, e.g. "5 colors · Cinzel / Inter · logo present". */
  label: string;
}

/**
 * The short display summary of a resolved system (palette count, font
 * pair names, logo present/absent) — step 7 persists this alongside the
 * project, and the brand step / built-from lines display it.
 */
export function summarizeDesignSystem(system: DesignSystem): DesignSystemSummary {
  const paletteCount = Array.isArray(system?.palette) ? system.palette.length : 0;
  const fontPair = system?.typography
    ? [system.typography.heading, system.typography.body].filter(Boolean).join(" / ") || null
    : null;
  const logoPresent = !!system?.logo;
  const label = [
    `${paletteCount} color${paletteCount === 1 ? "" : "s"}`,
    fontPair ?? "no font pair",
    logoPresent ? "logo present" : "no logo",
  ].join(" · ");
  return {
    paletteCount,
    fontPair,
    logoPresent,
    logoCandidatePresent: !!system?.logoCandidate,
    brandName: system?.brandName ?? null,
    layoutDensity: system?.layoutDensity ?? null,
    label,
  };
}
