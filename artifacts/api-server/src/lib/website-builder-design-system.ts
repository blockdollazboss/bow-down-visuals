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

/**
 * The missing list for a system that already exists (e.g. a persisted
 * snapshot being rendered without re-resolving): the same rules
 * resolveInternal applies — a piece is missing exactly when the
 * system carries nothing for it. Pure; never throws.
 */
export function missingPiecesOfDesignSystem(system: DesignSystem): DesignSystemMissingPiece[] {
  const missing: DesignSystemMissingPiece[] = [];
  if (!system || typeof system !== "object") return [...ALL_MISSING];
  if (!Array.isArray(system.palette) || system.palette.length === 0) missing.push("palette");
  if (!system.typography) missing.push("typography");
  if (!system.logo) missing.push("logo");
  if (!system.brandName) missing.push("brandName");
  if (!system.voice) missing.push("voice");
  if (!system.imageryStyle) missing.push("imageryStyle");
  if (!system.avoidList) missing.push("avoidList");
  if (!system.layoutDensity) missing.push("layoutDensity");
  return missing;
}

/* ─── STEP 2 — the DESIGN SYSTEM prompt block (scope §4 Layer 1) ──────
   A resolved system rendered as BINDING design tokens, not material:
   the palette as named CSS variables, the font pair as the only
   permitted font-family values, the logo as the header image, the
   imagery rule, and the avoid-list as HARD PROHIBITIONS in the same
   voice as BUILDER_FACT_RULES. Missing pieces are stated as plainly
   as present ones — an unparsed paletteNote is direction, never
   tokens, and an unconfirmed profile photo is never the logo. When
   no visual tokens resolve at all, the block degrades to a short
   honest note instead of empty token tables. Pure and deterministic;
   never throws (garbage degrades to the honest note). */

const MISSING_LABELS: Record<DesignSystemMissingPiece, string> = {
  palette: "palette — no saved brand colors were resolved",
  typography: "typography — no saved font pair was resolved",
  logo: "logo — no confirmed logo was resolved (the site ships a text wordmark)",
  brandName: "brand name — use the site name from the brief",
  voice: "voice — no saved brand voice; write in the brief's own tone",
  imageryStyle: "imagery style — the member has not stated one",
  avoidList: "avoid-list — the member has not named anything the site must never do",
  layoutDensity: "layout density — the member has not picked one",
};

const DENSITY_GUIDANCE: Record<LayoutDensity, string> = {
  "big-hero": "lead with a large hero section; give the opening screen room to breathe",
  balanced: "a balanced layout — a clear hero, then evenly weighted sections",
  compact: "a compact layout — tighter sections, more content per screen, less empty space",
};

function sanitizeRole(role: string, index: number): string {
  const cleaned = role
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `color-${index + 1}`;
}

/** The CSS variable for a palette color, derived from its role
 *  (`primary` → `--brand-primary`), sanitized, and de-duplicated
 *  within the palette so two same-role colors never collide. */
function cssVarFor(color: DesignSystemColor, index: number, used: Set<string>): string {
  const base = `--brand-${sanitizeRole(color.role, index)}`;
  let name = base;
  let n = 2;
  while (used.has(name)) {
    name = `${base}-${n}`;
    n += 1;
  }
  used.add(name);
  return name;
}

function renderBlock(system: DesignSystem, missing: DesignSystemMissingPiece[]): string {
  const palette = Array.isArray(system?.palette) ? system.palette : [];
  const missingList = Array.isArray(missing) ? missing : [];
  const hasVisualTokens = palette.length > 0 || !!system?.typography || !!system?.logo;
  const lines: string[] = [];

  lines.push(
    "DESIGN SYSTEM — THE MEMBER'S OWN BRAND, AS BINDING DESIGN TOKENS:",
    "This is the design system resolved from the member's Bow Down Visuals account and the answers on this build. It is LAW for the look of the site, not inspiration: where it speaks, it overrides any default look of yours.",
  );

  if (!hasVisualTokens) {
    lines.push(
      "",
      "NO SAVED BRAND TOKENS WERE RESOLVED FOR THIS BUILD — no palette, no font pair, and no confirmed logo. " +
        "Build the look from the brief's own style and color notes and the creator's niche; use a text wordmark for the header (never draw or invent a logo), " +
        "and do not claim any palette, font, or logo on the site is the member's official brand.",
    );
  }

  /* ── Palette ─────────────────────────────────────────────────────── */
  if (palette.length > 0) {
    const used = new Set<string>();
    const vars = palette.map((c, i) => ({ c, varName: cssVarFor(c, i, used) }));
    lines.push(
      "",
      "Palette — styles.css MUST define these tokens in :root and USE them for the site's colors:",
      ":root {",
      ...vars.map(
        ({ c, varName }) =>
          `  ${varName}: ${c.hex};${c.name || c.role ? ` /* ${[c.name, c.role].filter(Boolean).join(" — ")} */` : ""}`,
      ),
      "}",
      "TOKEN RULE: no color outside this palette may appear anywhere in the site, except neutrals derived from these palette colors (tints, shades, and mixes of them toward black, white, or gray). Do not introduce any other hue.",
    );
  } else if (system?.paletteNote) {
    lines.push(
      "",
      `Color direction (NOT tokens): the member described their colors as "${system.paletteNote}". ` +
        "Treat these words as direction for choosing colors, NOT as a palette — no hex was taken from them, they are not CSS variables, and do not claim the chosen colors are the member's saved palette.",
    );
  }

  /* ── Typography ──────────────────────────────────────────────────── */
  if (system?.typography) {
    const t = system.typography;
    lines.push(
      "",
      "Typography — the ONLY permitted font-family values are this pair (load both from Google Fonts):",
    );
    if (t.heading) lines.push(`- Headings: "${t.heading}" — font-family: '${t.heading}', sans-serif;`);
    if (t.body) lines.push(`- Body: "${t.body}" — font-family: '${t.body}', sans-serif;`);
    lines.push(
      "FONT RULE: no font-family outside this pair may appear anywhere in the site (generic fallbacks — sans-serif, serif — at the END of one of these two stacks are fine).",
    );
  }

  /* ── Brand name / tagline / voice ────────────────────────────────── */
  if (system?.brandName) lines.push("", `Brand name: ${system.brandName}`);
  if (system?.tagline) lines.push(`Tagline: "${system.tagline}"`);
  if (system?.voice && (system.voice.vibe || system.voice.bioLines.length > 0)) {
    const bits: string[] = [];
    if (system.voice.vibe) bits.push(`vibe: ${system.voice.vibe}`);
    if (system.voice.bioLines.length > 0) bits.push(`their words: ${system.voice.bioLines.map((b) => `"${b}"`).join(" · ")}`);
    lines.push(`Voice (write in this voice): ${bits.join(" — ")}`);
  }

  /* ── Logo — the exact image, or an honest wordmark ───────────────── */
  lines.push("");
  if (system?.logo) {
    lines.push(
      `Logo: ${system.logo.url} (use THIS logo image in the header; never draw, redraw, or substitute a different logo)`,
    );
  } else if (system?.logoCandidate) {
    lines.push(
      `Logo: NONE confirmed. The member's profile photo (${system.logoCandidate.url}) is labeled a profile photo, NOT a logo, and has not been confirmed as one — do NOT use it as the logo. The site ships a text wordmark: the brand name set in the heading font.`,
    );
  } else {
    lines.push(
      "Logo: NONE resolved — the site ships a text wordmark: the brand name set in the heading font. Never draw, redraw, or invent a logo.",
    );
  }

  /* ── Imagery ─────────────────────────────────────────────────────── */
  if (system?.imageryStyle) {
    lines.push(
      `Imagery rule: ${system.imageryStyle}. Use the member's real artwork, cover art, photos, and thumbnails from their material for imagery; anything they have not provided stays a visibly labeled placeholder (see FACT RULES).`,
    );
  }

  /* ── Layout density ──────────────────────────────────────────────── */
  if (system?.layoutDensity) {
    lines.push(`Layout density: ${system.layoutDensity} — ${DENSITY_GUIDANCE[system.layoutDensity]}.`);
  }

  /* ── Avoid-list — hard prohibitions, FACT-RULES voice ────────────── */
  if (system?.avoidList) {
    lines.push(
      "",
      "HARD PROHIBITIONS — THE SITE MUST NEVER DO ANY OF THE FOLLOWING:",
      `- NEVER: ${system.avoidList}`,
      "These prohibitions override style preferences, template habits, and your own defaults. If an edit or a section idea conflicts with one, the prohibition wins.",
    );
  }

  /* ── What's missing, stated as plainly as what's present ─────────── */
  if (missingList.length > 0) {
    lines.push(
      "",
      "NOT RESOLVED — the member's account and this brief do not provide the following. Do not invent them or claim them as the member's brand:",
      ...missingList.map((m) => `- ${MISSING_LABELS[m] ?? m}`),
    );
  }

  if (hasVisualTokens) {
    lines.push(
      "",
      "TOKEN LAW: styles.css MUST define the tokens above and the site MUST be built from them — colors and fonts come from this design system, not from your defaults.",
    );
  }

  return lines.join("\n");
}

/**
 * Render a resolved DesignSystem (the resolver's `{ system, missing }`)
 * as the prompt's DESIGN SYSTEM section. NEVER throws.
 */
export function buildDesignSystemContext(resolved: ResolvedDesignSystem): string {
  try {
    if (!resolved || typeof resolved !== "object" || !resolved.system) {
      return renderBlock(emptySystem(), [...ALL_MISSING]);
    }
    return renderBlock(resolved.system, resolved.missing);
  } catch (err) {
    logger.error({ err }, "[website-builder] design-system block render failed — honest note");
    return [
      "DESIGN SYSTEM — NO SAVED BRAND TOKENS WERE RESOLVED FOR THIS BUILD:",
      "Build the look from the brief's own style and color notes; use a text wordmark and do not claim any palette, font, or logo is the member's official brand.",
    ].join("\n");
  }
}

/** Alias matching the renderer's other natural name. */
export const renderDesignSystemBlock = buildDesignSystemContext;
/* ─── Step 7 — the persisted snapshot ──────────────────────────────────
   A build stores its resolved DesignSystem inside the project brief
   (JSONB — see routes/generate/website-builder.ts). These two helpers
   are the ONLY way back out of storage: shape validation lives here so
   every reader (the route's normalizeBrief, the edit lane, the page's
   built-from line) validates a stored snapshot the exact same way.
   Both NEVER throw and fabricate nothing: absent stays absent (a
   pre-step-7 brief has no snapshot and gains none), and a value that
   is not shaped like a resolver-produced system is dropped whole —
   never partially repaired into something the build didn't use. */

const DESIGN_SYSTEM_KEYS = [
  "palette",
  "paletteNote",
  "typography",
  "logo",
  "logoCandidate",
  "brandName",
  "tagline",
  "voice",
  "imageryStyle",
  "avoidList",
  "layoutDensity",
] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isStringOrNull(v: unknown): v is string | null {
  return v === null || typeof v === "string";
}

/**
 * Validate an unknown value as a persisted DesignSystem. Returns a
 * clean copy carrying exactly the known top-level keys (in resolver
 * order, nested shapes rebuilt the same way) when the value is a
 * complete, well-typed system — and null for anything else: not an
 * object, a missing top-level key, or a wrongly-typed field anywhere.
 */
export function normalizeDesignSystem(value: unknown): DesignSystem | null {
  try {
    if (!isRecord(value)) return null;
    for (const key of DESIGN_SYSTEM_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) return null;
    }

    if (!Array.isArray(value.palette)) return null;
    const palette: DesignSystemColor[] = [];
    for (const entry of value.palette) {
      if (!isRecord(entry)) return null;
      if (typeof entry.hex !== "string" || !entry.hex) return null;
      if (typeof entry.name !== "string" || typeof entry.role !== "string") return null;
      palette.push({ hex: entry.hex, name: entry.name, role: entry.role });
    }

    if (!isStringOrNull(value.paletteNote)) return null;
    if (!isStringOrNull(value.brandName)) return null;
    if (!isStringOrNull(value.tagline)) return null;
    if (!isStringOrNull(value.imageryStyle)) return null;
    if (!isStringOrNull(value.avoidList)) return null;

    let typography: DesignSystemTypography | null = null;
    if (value.typography !== null) {
      const t = value.typography;
      if (!isRecord(t)) return null;
      if (typeof t.heading !== "string" || typeof t.body !== "string" || typeof t.usage !== "string") return null;
      if (typeof t.fontPairIndex !== "number" || !Number.isInteger(t.fontPairIndex) || t.fontPairIndex < 0) return null;
      typography = { heading: t.heading, body: t.body, usage: t.usage, fontPairIndex: t.fontPairIndex };
    }

    let logo: DesignSystem["logo"] = null;
    if (value.logo !== null) {
      const l = value.logo;
      if (!isRecord(l)) return null;
      if (typeof l.url !== "string" || !l.url || l.source !== "kit") return null;
      logo = { url: l.url, source: "kit" };
    }

    let logoCandidate: DesignSystem["logoCandidate"] = null;
    if (value.logoCandidate !== null) {
      const c = value.logoCandidate;
      if (!isRecord(c)) return null;
      if (typeof c.url !== "string" || !c.url) return null;
      if (c.source !== "profile-avatar" || c.label !== "profile photo" || c.needsConfirmation !== true) return null;
      logoCandidate = { url: c.url, source: "profile-avatar", label: "profile photo", needsConfirmation: true };
    }

    let voice: DesignSystem["voice"] = null;
    if (value.voice !== null) {
      const v = value.voice;
      if (!isRecord(v)) return null;
      if (typeof v.vibe !== "string") return null;
      if (!Array.isArray(v.bioLines) || v.bioLines.some((b) => typeof b !== "string")) return null;
      if (v.source !== "kit" && v.source !== "brief") return null;
      voice = { vibe: v.vibe, bioLines: [...(v.bioLines as string[])], source: v.source };
    }

    let layoutDensity: LayoutDensity | null = null;
    if (value.layoutDensity !== null) {
      if (
        typeof value.layoutDensity !== "string" ||
        !(LAYOUT_DENSITIES as readonly string[]).includes(value.layoutDensity)
      ) {
        return null;
      }
      layoutDensity = value.layoutDensity as LayoutDensity;
    }

    return {
      palette,
      paletteNote: value.paletteNote,
      typography,
      logo,
      logoCandidate,
      brandName: value.brandName,
      tagline: value.tagline,
      voice,
      imageryStyle: value.imageryStyle,
      avoidList: value.avoidList,
      layoutDensity,
    };
  } catch {
    return null;
  }
}

/**
 * Extract the persisted DesignSystem from a stored brief (the project /
 * version brief JSONB, as an object or its JSON string form). Returns
 * the snapshot exactly as the build stored it, or null when the brief
 * carries none (every pre-step-7 brief) or carries a malformed one.
 */
export function designSystemFromBrief(brief: unknown): DesignSystem | null {
  try {
    let value: unknown = brief;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return null;
      }
    }
    if (!isRecord(value)) return null;
    return normalizeDesignSystem(value["designSystem"]);
  } catch {
    return null;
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
