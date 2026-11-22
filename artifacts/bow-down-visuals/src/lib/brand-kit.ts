/* ─── Brand kit client — the ONE brand record every surface reads ────────
   Backs GET/PUT/POST /api/brand-kit (the kit persisted on the creator's
   profile record server-side). The Branding hub owns generation + edits;
   the editor's branding picker, the Intros logo field, the press kit and
   the link-in-bio builder all READ from here instead of asking the
   creator to re-upload or re-type their brand (linkage fix, audit DE-5).

   Reads/saves/applies are free; only generateBrandKit charges (200 Visual
   Bucs, server-side, exactly as the endpoint always has). Throws on
   failure: callers show an honest error state, never a fake empty kit. */

import type { FetchImpl } from "@/hooks/use-confirmed-api";

export interface BrandKitColor {
  hex: string;
  name: string;
  role: string;
}

export interface BrandKitFont {
  heading: string;
  body: string;
  usage: string;
}

export interface BrandKit {
  brandName: string;
  vibe: string;
  industry: string | null;
  colors: BrandKitColor[];
  fonts: BrandKitFont[];
  logoPrompt: string;
  taglines: string[];
  selectedTagline: string | null;
  logoUrl: string | null;
  bioLines: string[];
  pressFacts: string[];
  /** Builder brand-system save-backs (step 1): the member's declared
   *  imagery style / avoid-list, saved onto the kit from the website
   *  builder's brand step. Optional in this client type because kits
   *  stored before the save-back existed simply don't carry them —
   *  the server normalizes them to null on read. */
  imageryStyle?: string | null;
  avoidList?: string | null;
  generatedAt: string | null;
  updatedAt: string | null;
}

export interface BrandKitPatch {
  brandName?: string;
  logoUrl?: string | null;
  selectedTagline?: string | null;
  bioLines?: string[];
  pressFacts?: string[];
  /** Hand-tuned palette — replaces the stored palette wholesale. Roles
   *  must be unique (the server enforces the generator's vocabulary). */
  colors?: BrandKitColor[];
  /** Hand-tuned font pairings — replaces the stored pairings wholesale. */
  fonts?: BrandKitFont[];
  /** Builder brand-system save-backs — the imagery-style / avoid-list
   *  answers from the website builder's brand step (PUT whitelist on
   *  the server; empty string / null clears the field). */
  imageryStyle?: string | null;
  avoidList?: string | null;
}

/** The palette roles the generator uses — the only roles consumers
 *  resolve by (apply-to-theme, the UGC snapshot's primary color). */
export const BRAND_KIT_COLOR_ROLES = ["primary", "secondary", "accent", "neutral", "background"] as const;

/* ─── Locale strings (Stack 200 Lane E1, item E-2) ───────────────────
   Optional string bundle for the color-role display labels. The
   roles themselves are machine keys (they ride payloads and the
   generator's vocabulary); only their DISPLAY words localize.
   Defaults are the English display words VERBATIM — the panel used
   to render the raw key with CSS `capitalize`, which reads exactly
   as these — so existing callers see identical output; a localized
   caller passes its catalog's words through (the
   brandingKit.colorRole.* catalog keys). An unknown role still
   reads as the key itself. */

export interface BrandKitColorRoleStrings {
  primary: string;
  secondary: string;
  accent: string;
  neutral: string;
  background: string;
}

export const DEFAULT_BRAND_KIT_COLOR_ROLE_STRINGS: BrandKitColorRoleStrings = {
  primary: "Primary",
  secondary: "Secondary",
  accent: "Accent",
  neutral: "Neutral",
  background: "Background",
};

export function brandKitColorRoleLabel(
  role: string,
  strings?: Partial<BrandKitColorRoleStrings>,
): string {
  const s = { ...DEFAULT_BRAND_KIT_COLOR_ROLE_STRINGS, ...strings };
  switch (role) {
    case "primary": return s.primary;
    case "secondary": return s.secondary;
    case "accent": return s.accent;
    case "neutral": return s.neutral;
    case "background": return s.background;
    default: return role;
  }
}

interface GenerateBrandKitResult {
  /** Raw generated kit, as the endpoint has always returned it. */
  kit: {
    colors: BrandKitColor[];
    fonts: BrandKitFont[];
    logoPrompt: string;
    taglines: string[];
  };
  /** The full stored record (generated core + the creator's manual
   *  fields), or null when nothing was stored. */
  brandKit: BrandKit | null;
  /** True when the kit was persisted onto the creator's brand record. */
  saved: boolean;
  creditsRemaining: number | null;
}

export class BrandKitRequestError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "BrandKitRequestError";
    this.status = status;
    this.code = code;
  }
  get outOfCredits(): boolean {
    return this.status === 402 || this.code === "out_of_credits";
  }
}

type GetAccessToken = () => Promise<string | null>;

async function brandKitFetch(
  getAccessToken: GetAccessToken,
  path: string,
  init?: RequestInit,
  fetchImpl?: FetchImpl,
): Promise<any> {
  /* A passed confirmed fetch (the charged generate rail, Stack 50
     Wave 6 A6-05) attaches the auth token itself and resolves null
     when the member cancels the spend confirmation — no request
     sent, nothing charged; the caller reads that null as a cancel. */
  if (fetchImpl) {
    const confirmedRes = await fetchImpl(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (confirmedRes === null) return null;
    const confirmedData = (await confirmedRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!confirmedRes.ok) {
      throw new BrandKitRequestError(
        confirmedRes.status,
        typeof confirmedData["message"] === "string"
          ? (confirmedData["message"] as string)
          : typeof confirmedData["error"] === "string"
            ? (confirmedData["error"] as string)
            : `brand kit request failed: ${confirmedRes.status}`,
        typeof confirmedData["error"] === "string" ? (confirmedData["error"] as string) : null,
      );
    }
    return confirmedData;
  }
  const token = await getAccessToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new BrandKitRequestError(
      res.status,
      typeof data["message"] === "string"
        ? (data["message"] as string)
        : typeof data["error"] === "string"
          ? (data["error"] as string)
          : `brand kit request failed: ${res.status}`,
      typeof data["error"] === "string" ? (data["error"] as string) : null,
    );
  }
  return data;
}

/**
 * Trace one of the creator's OWN generated logos into a true SVG and
 * return it as a downloadable Blob (POST /api/generate-logo/svg-export).
 * The result is a vector TRACING of the generated picture — real paths,
 * never the raster embedded in an SVG wrapper (the server pins that).
 * Free, exactly like the PNG download beside it: generation charges,
 * downloads never have. Throws BrandKitRequestError on failure so the
 * panel can show the server's honest reason.
 */
export async function fetchLogoSvg(
  getAccessToken: GetAccessToken,
  logoUrl: string,
): Promise<Blob> {
  const token = await getAccessToken();
  const res = await fetch("/api/generate-logo/svg-export", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ logoUrl }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    throw new BrandKitRequestError(
      res.status,
      typeof data["error"] === "string" ? (data["error"] as string) : `logo SVG export failed: ${res.status}`,
      typeof data["error"] === "string" ? (data["error"] as string) : null,
    );
  }
  return res.blob();
}

/** The creator's saved kit, or null when they haven't got one yet. */
export async function fetchBrandKit(getAccessToken: GetAccessToken): Promise<BrandKit | null> {
  const data = await brandKitFetch(getAccessToken, "/api/brand-kit");
  return (data.brandKit as BrandKit | null) ?? null;
}

/** Generate a fresh kit (charges 200 Visual Bucs server-side) and persist
 *  it as the brand record. Manual fields survive the re-generation.
 *  Pass confirmedFetch (useConfirmedApi) as fetchImpl to confirm the
 *  spend first — the panel always does; a cancel resolves null. */
export async function generateBrandKit(
  getAccessToken: GetAccessToken,
  input: { brandName: string; vibe: string; industry?: string },
  fetchImpl?: FetchImpl,
): Promise<GenerateBrandKitResult | null> {
  const data = await brandKitFetch(getAccessToken, "/api/brand-kit", {
    method: "POST",
    body: JSON.stringify(input),
  }, fetchImpl);
  if (data === null) return null; /* member cancelled the spend confirmation */
  return {
    kit: data.kit,
    brandKit: (data.brandKit as BrandKit | null) ?? null,
    saved: data.saved === true,
    creditsRemaining: typeof data.creditsRemaining === "number" ? data.creditsRemaining : null,
  };
}

interface SaveLogoToBrandKitResult {
  brandKit: BrandKit;
  /** The URL actually stored — the permanent storage URL. When the
   *  source was an external/temp URL the server re-hosts it first
   *  (mirror-on-save), so this can differ from the URL handed in. */
  logoUrl: string;
  /** True when the server re-hosted an external URL into our storage. */
  mirrored: boolean;
  /** True when a different logo was already in the kit and got replaced
   *  (the kit holds ONE logo — a save never duplicates). */
  replaced: boolean;
}

/** Save a generated logo as the kit's logo. Free. Rides
 *  POST /api/brand-kit/logo; throws BrandKitRequestError on failure so
 *  callers show an honest failed state with a retry. */
export async function saveLogoToBrandKit(
  getAccessToken: GetAccessToken,
  logoUrl: string,
): Promise<SaveLogoToBrandKitResult> {
  const data = await brandKitFetch(getAccessToken, "/api/brand-kit/logo", {
    method: "POST",
    body: JSON.stringify({ logoUrl }),
  });
  return {
    brandKit: data.brandKit as BrandKit,
    logoUrl: data.logoUrl as string,
    mirrored: data.mirrored === true,
    replaced: data.replaced === true,
  };
}

/** Save manual fields (logo, tagline pick, bio lines, press facts) and
 *  hand-tuned colors/fonts. Free. */
export async function saveBrandKit(getAccessToken: GetAccessToken, patch: BrandKitPatch): Promise<BrandKit> {
  const data = await brandKitFetch(getAccessToken, "/api/brand-kit", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
  return data.brandKit as BrandKit;
}

/** Write the kit's colors + fonts into the profile's live theme. Free. */
export async function applyBrandKit(getAccessToken: GetAccessToken): Promise<BrandKit> {
  const data = await brandKitFetch(getAccessToken, "/api/brand-kit/apply", { method: "POST" });
  return data.brandKit as BrandKit;
}

/* ── Consumer projections (pure) ───────────────────────────────────────────
   Each consumer fills ONLY its empty fields from these — the kit never
   overwrites words the creator already wrote on that surface. */

/** The kit's color for a role ("primary" | "accent" | "background" …). */
export function brandKitColor(kit: BrandKit | null, role: string): string | null {
  return kit?.colors.find((c) => c.role === role)?.hex ?? null;
}

/** Fields the press kit can take from the brand kit. The kit's logo is
 *  deliberately NOT offered as a press photo — a logo is not a photo. */
export function pressKitFieldsFromBrandKit(kit: BrandKit | null): {
  artistName?: string;
  tagline?: string;
  bio?: string;
  achievements?: string[];
} {
  if (!kit) return {};
  const out: ReturnType<typeof pressKitFieldsFromBrandKit> = {};
  if (kit.brandName.trim()) out.artistName = kit.brandName;
  const tagline = kit.selectedTagline ?? kit.taglines[0];
  if (tagline) out.tagline = tagline;
  if (kit.bioLines.length) out.bio = kit.bioLines.join("\n\n");
  if (kit.pressFacts.length) out.achievements = [...kit.pressFacts];
  return out;
}

/** Fields the link-in-bio page can take from the brand kit. Here the
 *  logo DOES belong: a bio page's avatar is the creator's mark. */
export function bioPageFieldsFromBrandKit(kit: BrandKit | null): {
  displayName?: string;
  headline?: string;
  bio?: string;
  avatarUrl?: string;
} {
  if (!kit) return {};
  const out: ReturnType<typeof bioPageFieldsFromBrandKit> = {};
  if (kit.brandName.trim()) out.displayName = kit.brandName;
  const tagline = kit.selectedTagline ?? kit.taglines[0];
  if (tagline) out.headline = tagline;
  if (kit.bioLines.length) out.bio = kit.bioLines.join(" ");
  if (kit.logoUrl) out.avatarUrl = kit.logoUrl;
  return out;
}
