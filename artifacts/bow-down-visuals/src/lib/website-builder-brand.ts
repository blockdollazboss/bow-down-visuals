/* ─── Website Builder brand step — pure logic ─────────────────────────────
   Step 4 of the builder brand-system build: the 2D builder page's
   "brand we'll build with" panel reads the member's saved brand kit
   through the shared lib/brand-kit rail (GET /api/brand-kit) and every
   adjustment writes back through the same rail (PUT /api/brand-kit,
   POST /api/brand-kit/logo) — the builder never keeps a private copy
   of the brand. This module holds the panel's pure decisions so they
   are testable without a DOM:

   - which capture questions are still missing (only those are asked);
   - the read-modify-write patch built from the GET kit shape;
   - the brand answers that ride the /generate request;
   - the built-from design-system line rendered from the generate
     response's seededFrom.designSystem summary. */

import type { BrandKit, BrandKitColor, BrandKitPatch } from "./brand-kit";

/** The layout-density capture — the exact enum the generate API accepts. */
export type LayoutDensity = "big-hero" | "balanced" | "compact";
export const LAYOUT_DENSITIES: readonly LayoutDensity[] = ["big-hero", "balanced", "compact"] as const;

export function isLayoutDensity(v: unknown): v is LayoutDensity {
  return typeof v === "string" && (LAYOUT_DENSITIES as readonly string[]).includes(v);
}

/** Which capture questions the account does not already answer.
 *  imageryStyle / avoidList live on the kit once saved back; layout
 *  density has no saved source anywhere (scope §3), so it is asked on
 *  every build. A member with no kit is missing all three. */
export interface CaptureQuestions {
  imagery: boolean;
  avoid: boolean;
  density: boolean;
}

export function captureQuestionsFor(kit: BrandKit | null): CaptureQuestions {
  return {
    imagery: !kit?.imageryStyle?.trim(),
    avoid: !kit?.avoidList?.trim(),
    density: true,
  };
}

/** The member's tagline pick: the selected one, else the first stored. */
export function pickedTagline(kit: BrandKit | null): string | null {
  if (!kit) return null;
  return kit.selectedTagline ?? kit.taglines[0] ?? null;
}

/** Immutable single-color edit (hex + name) on the GET kit shape. */
export function withEditedColor(
  kit: BrandKit,
  index: number,
  patch: { hex: string; name: string },
): BrandKit {
  const colors: BrandKitColor[] = kit.colors.map((c, i) =>
    i === index ? { ...c, hex: patch.hex, name: patch.name } : c,
  );
  return { ...kit, colors };
}

/** The PUT /api/brand-kit body for a brand-step save: read-modify-write
 *  from the GET shape — every patchable field of the (already edited)
 *  kit rides along, so a save can never silently drop a sibling field
 *  the panel didn't touch. Mirrors the server patch whitelist exactly
 *  (vibe / industry / logoPrompt / timestamps are not patchable and
 *  are not sent). */
export function kitSavePatch(kit: BrandKit): BrandKitPatch {
  return {
    brandName: kit.brandName,
    logoUrl: kit.logoUrl,
    selectedTagline: kit.selectedTagline,
    bioLines: kit.bioLines,
    pressFacts: kit.pressFacts,
    colors: kit.colors,
    fonts: kit.fonts,
    imageryStyle: kit.imageryStyle ?? null,
    avoidList: kit.avoidList ?? null,
  };
}

/** The brand answers as they ride the POST /api/website-builder/generate
 *  request (the fields the API's generate schema already accepts).
 *  Blank answers are omitted rather than sent empty; the font-pair pick
 *  only rides when there is a kit to pick from. */
export interface BrandAnswers {
  imageryStyle: string;
  avoidList: string;
  layoutDensity: LayoutDensity | null;
  fontPairIndex: number;
  hasKit: boolean;
}

export function generateBrandFields(a: BrandAnswers): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (a.imageryStyle.trim()) out.imageryStyle = a.imageryStyle.trim();
  if (a.avoidList.trim()) out.avoidList = a.avoidList.trim();
  if (a.layoutDensity) out.layoutDensity = a.layoutDensity;
  if (a.hasKit) out.fontPairIndex = a.fontPairIndex;
  return out;
}

/** The generate response's seededFrom.designSystem summary (the API's
 *  summarizeDesignSystem shape). */
export interface DesignSystemSummary {
  label: string;
  paletteCount: number;
  fontPair: string | null;
  logoPresent: boolean;
  logoCandidatePresent?: boolean;
  brandName?: string | null;
  layoutDensity?: LayoutDensity | null;
}

/** The built-from brand line's values, formatted from the summary's
 *  structured parts (never the server's pre-joined label, so the page
 *  renders it through its own locale keys). */
export function designSystemParts(s: DesignSystemSummary): {
  colors: number;
  fontPair: string;
  logoPresent: boolean;
} {
  return {
    colors: s.paletteCount,
    fontPair: s.fontPair ?? "",
    logoPresent: s.logoPresent,
  };
}
