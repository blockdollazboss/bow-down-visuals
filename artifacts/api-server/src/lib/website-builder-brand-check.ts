/**
 * website-builder-brand-check.ts — STEP 6 of the builder brand-system
 * build (brand-system-scope.md §4 Layer 3 + §5 step 6).
 *
 * The deterministic brand checker: pure code, NO AI, that lints a
 * generated site's file map against the member's resolved design
 * system (lib/website-builder-design-system). It never throws —
 * garbage in produces violations (or a trivial pass when there is
 * nothing enforceable), never a crash — so a checker bug can never
 * eat a paid build. The /generate handler runs it before delivery
 * and, on violations, spends ONE in-charge repair pass (same 3,000 VB
 * build charge, inside the same replay-protected body); this module
 * is only the lint.
 *
 * CHECKED SURFACES (the whole rule surface, stated once):
 *  - CSS text: every `*.css` file in the map, plus `<style>…</style>`
 *    blocks and `style="…"` attributes in every `*.html` file. Hex
 *    literals, `font-family` declarations, and the gradient ban are
 *    enforced on CSS text only — a hex-looking string in prose or a
 *    README is not a color the site uses.
 *  - The logo rule reads `index.html` only.
 *  - Avoid-list literal terms scan the FULL text of every file in
 *    the map (a banned word in copy is still a banned word).
 *
 * DERIVED NEUTRAL — the precise rule for colors that are neither in
 * the palette nor violations. A hex is a derived neutral when EITHER:
 *  1. it is a true gray: r === g === b (black, white, every gray); OR
 *  2. it is an HSL LIGHTNESS VARIANT of a palette color: converting
 *     both to HSL, the hue differs by at most 3 degrees (circular)
 *     and the saturation by at most 0.05 — i.e. the palette color
 *     with only its lightness adjusted (tints/shades done the HSL
 *     way). Palette colors that are themselves achromatic (s ≈ 0)
 *     mint no hue family; their variants are the grays of rule 1.
 * Anything else — a new hue, or the palette hue at a materially
 * different saturation (an RGB mix toward white/gray is a different
 * color, not a lightness variant) — is a violation. Conservative on
 * purpose: a false violation costs one repair pass; a false pass
 * ships an off-brand site.
 */
import type { DesignSystem } from "./website-builder-design-system";

export type BrandViolationKind =
  | "color"
  | "font"
  | "logo"
  | "avoid-term"
  | "avoid-pattern"
  | "files";

export interface BrandViolation {
  kind: BrandViolationKind;
  /** Human-readable, names the offending value and where it was seen. */
  detail: string;
}

export interface BrandCheckResult {
  /** True when no violations were found (including the trivial case). */
  passed: boolean;
  /**
   * True when at least one rule was actually enforceable against the
   * resolved system (a palette color, a font pair, a logo, or an
   * avoid-list term/pattern). When false the pass is trivial — the
   * caller reports it as "skipped", never as a real pass.
   */
  checked: boolean;
  violations: BrandViolation[];
}

/* ─── small color helpers ──────────────────────────────────────────── */

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Hsl {
  h: number; // 0–360
  s: number; // 0–1
  l: number; // 0–1
}

/** Parse a hex literal (#rgb, #rgba, #rrggbb, #rrggbbaa) to RGB,
 *  ignoring any alpha — an alpha variant of a palette color is the
 *  palette color. Returns null for anything that is not a hex. */
function parseHex(raw: string): Rgb | null {
  let hex = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(hex) || /^[0-9a-fA-F]{4}$/.test(hex)) {
    hex = hex
      .split("")
      .map((c) => c + c)
      .join("");
  }
  if (/^[0-9a-fA-F]{8}$/.test(hex)) hex = hex.slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return { h, s, l };
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The derived-neutral rule stated in the module header. */
function isDerivedNeutral(rgb: Rgb, paletteHsl: Hsl[]): boolean {
  if (rgb.r === rgb.g && rgb.g === rgb.b) return true; // true gray
  const hsl = rgbToHsl(rgb);
  return paletteHsl.some(
    (p) => p.s > 0.02 && hueDistance(hsl.h, p.h) <= 3 && Math.abs(hsl.s - p.s) <= 0.05,
  );
}

/* ─── surface extraction ─────────────────────────────────────────────── */

/* A hex literal, but NOT an id selector: a match followed by an
   identifier character or by a selector's `{` (e.g. `#fade { … }`)
   is a selector, not a color. */
const HEX_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-]|\s*\{)/g;
const FONT_FAMILY_RE = /font-family\s*:\s*([^;}]+)/gi;
const STYLE_BLOCK_RE = /<style[^>]*>([\s\S]*?)<\/style>/gi;
const STYLE_ATTR_RE = /style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/gi;

/** CSS text of one file: the whole file for stylesheets; for HTML,
 *  only its <style> blocks and inline style attributes. */
function cssTextOf(fileName: string, content: string): string {
  const name = fileName.toLowerCase();
  if (name.endsWith(".css")) return content;
  if (!name.endsWith(".html") && !name.endsWith(".htm")) return "";
  const parts: string[] = [];
  for (const m of content.matchAll(STYLE_BLOCK_RE)) parts.push(m[1] ?? "");
  for (const m of content.matchAll(STYLE_ATTR_RE)) parts.push(m[1] ?? m[2] ?? "");
  return parts.join("\n");
}

/** The header region of index.html: everything up to and including
 *  the end of the first <header> element; when the page has no
 *  <header>, its first 2,000 characters. */
const HEADER_FALLBACK_CHARS = 2000;
function headerRegion(indexHtml: string): string {
  const close = indexHtml.toLowerCase().indexOf("</header>");
  if (close >= 0) return indexHtml.slice(0, close + "</header>".length);
  return indexHtml.slice(0, HEADER_FALLBACK_CHARS);
}

/* ─── fonts ──────────────────────────────────────────────────────────── */

/** Generic fallbacks and system-stack names that are always allowed
 *  alongside (or instead of) the chosen pair — they name no brand
 *  font, they name the platform's. Compared lowercased, unquoted. */
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
  "segoe ui",
  "inherit",
  "initial",
  "unset",
  "revert",
]);

function normalizeFamily(raw: string): string {
  return raw
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/* ─── avoid-list ─────────────────────────────────────────────────────── */

/**
 * The literal terms an avoid-list bans, split on commas, semicolons,
 * and newlines. Each trimmed phrase is scanned literally; a phrase
 * that opens with a negation ("no purple gradients", "never
 * autoplay", "avoid stock photos") ALSO contributes the phrase with
 * the negation stripped ("purple gradients", "autoplay", "stock
 * photos") — the member banned the thing, not the sentence. Terms
 * shorter than 3 characters are dropped (a 1–2 letter scan matches
 * everything and bans nothing real).
 */
function avoidTermsOf(avoidList: string): string[] {
  const terms = new Set<string>();
  for (const rawPhrase of avoidList.split(/[,;\n]+/)) {
    const phrase = rawPhrase.trim();
    if (!phrase) continue;
    if (phrase.length >= 3) terms.add(phrase);
    const stripped = phrase.replace(/^(no|never|not|avoid|don'?t|do not)\s+/i, "").trim();
    if (stripped !== phrase && stripped.length >= 3) terms.add(stripped);
  }
  return [...terms];
}

/* ─── the checker ────────────────────────────────────────────────────── */

function checkInternal(
  files: Record<string, string>,
  system: DesignSystem,
): BrandCheckResult {
  const violations: BrandViolation[] = [];
  const seen = new Set<string>();
  const add = (kind: BrandViolationKind, detail: string) => {
    const key = `${kind}:${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({ kind, detail });
  };

  const fileNames = Object.keys(files);
  const textOf = (name: string): string =>
    typeof files[name] === "string" ? (files[name] as string) : "";
  const cssSurfaces = fileNames
    .map((name) => ({ name, css: cssTextOf(name, textOf(name)) }))
    .filter((s) => s.css.length > 0);

  /* Enforceability is computed up front: a rule with nothing resolved
     to check against is not run and cannot fail. */
  const palette = Array.isArray(system?.palette) ? system.palette : [];
  const paletteRgbs: Rgb[] = [];
  for (const c of palette) {
    const rgb = c && typeof c.hex === "string" ? parseHex(c.hex) : null;
    if (rgb) paletteRgbs.push(rgb);
  }
  const paletteHsl = paletteRgbs.map(rgbToHsl);

  const typography = system?.typography ?? null;
  const pairNames = typography
    ? [typography.heading, typography.body]
        .filter((f): f is string => typeof f === "string" && !!f.trim())
        .map(normalizeFamily)
    : [];

  const logoUrl =
    system?.logo && typeof system.logo.url === "string" ? system.logo.url : null;

  const avoidList = typeof system?.avoidList === "string" ? system.avoidList : "";
  const avoidTerms = avoidList ? avoidTermsOf(avoidList) : [];
  const gradientsBanned = /\bgradient/i.test(avoidList);

  const checked =
    paletteRgbs.length > 0 ||
    pairNames.length > 0 ||
    !!logoUrl ||
    avoidTerms.length > 0 ||
    gradientsBanned;

  /* ── Colors: every hex in CSS text is a palette color or a
        derived neutral (rule in the module header). ── */
  if (paletteRgbs.length > 0) {
    for (const { name, css } of cssSurfaces) {
      for (const m of css.matchAll(HEX_RE)) {
        const raw = m[0];
        const rgb = parseHex(raw);
        if (!rgb) continue;
        if (paletteRgbs.some((p) => p.r === rgb.r && p.g === rgb.g && p.b === rgb.b)) continue;
        if (isDerivedNeutral(rgb, paletteHsl)) continue;
        add(
          "color",
          `Color ${raw} in ${name} is not in the brand palette and is not a neutral derived from it`,
        );
      }
    }
  }

  /* ── Fonts: every font-family in CSS text is the chosen pair or a
        generic/system fallback. A value routed through a CSS
        variable (var(--…)) cannot be resolved by a literal scan and
        is skipped — the variable's own declaration is scanned where
        it is written out. ── */
  if (pairNames.length > 0) {
    const pairLabel = [typography?.heading, typography?.body].filter(Boolean).join(" / ");
    for (const { name, css } of cssSurfaces) {
      for (const m of css.matchAll(FONT_FAMILY_RE)) {
        const value = (m[1] ?? "").trim();
        if (!value || value.includes("var(")) continue;
        for (const part of value.split(",")) {
          const family = normalizeFamily(part);
          if (!family) continue;
          if (pairNames.includes(family) || GENERIC_FAMILIES.has(family)) continue;
          add(
            "font",
            `Font "${part.trim().replace(/^["']|["']$/g, "")}" in ${name} is not the brand font pair (${pairLabel})`,
          );
        }
      }
    }
  }

  /* ── Logo: the exact logo URL appears in index.html's header. ── */
  if (logoUrl) {
    const indexName = fileNames.find((n) => n.toLowerCase().endsWith("index.html"));
    const region = indexName ? headerRegion(textOf(indexName)) : "";
    if (!region.includes(logoUrl)) {
      add(
        "logo",
        `The brand logo (${logoUrl}) does not appear in the header of index.html`,
      );
    }
  }

  /* ── Avoid-list: literal terms anywhere in the file map; the
        gradient pattern ban on CSS text when the list names
        gradients (the only pattern rule the scope names). ── */
  if (avoidTerms.length > 0) {
    for (const name of fileNames) {
      const text = textOf(name).toLowerCase();
      if (!text) continue;
      for (const term of avoidTerms) {
        if (text.includes(term.toLowerCase())) {
          add("avoid-term", `Avoid-list term "${term}" appears in ${name}`);
        }
      }
    }
  }
  if (gradientsBanned) {
    for (const { name, css } of cssSurfaces) {
      for (const fn of ["linear-gradient", "radial-gradient"]) {
        if (css.toLowerCase().includes(fn)) {
          add(
            "avoid-pattern",
            `${fn} appears in ${name} but the member's avoid-list bans gradients`,
          );
        }
      }
    }
  }

  return { passed: violations.length === 0, checked, violations };
}

/**
 * Check a generated file map against the resolved design system.
 * Deterministic, no AI, NEVER throws: unusable input degrades to
 * violations (a file map that is not a map cannot pass), and an
 * unusable system degrades to the nothing-to-check trivial pass.
 */
export function checkBrandCompliance(
  files: Record<string, string> | null | undefined,
  system: DesignSystem | null | undefined,
): BrandCheckResult {
  try {
    if (!files || typeof files !== "object" || Array.isArray(files)) {
      return {
        passed: false,
        checked: true,
        violations: [
          { kind: "files", detail: "The generated file map is not readable, so it cannot be brand-checked" },
        ],
      };
    }
    if (!system || typeof system !== "object") {
      return { passed: true, checked: false, violations: [] };
    }
    return checkInternal(files, system);
  } catch {
    return {
      passed: false,
      checked: true,
      violations: [
        { kind: "files", detail: "The brand check itself failed to run on the generated files" },
      ],
    };
  }
}
