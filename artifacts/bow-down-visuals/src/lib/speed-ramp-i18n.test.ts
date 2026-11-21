import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import en from "../locales/en.json";
import ar from "../locales/ar.json";
import de from "../locales/de.json";
import es from "../locales/es.json";
import fr from "../locales/fr.json";
import hi from "../locales/hi.json";
import itCatalog from "../locales/it.json";
import ja from "../locales/ja.json";
import ko from "../locales/ko.json";
import pt from "../locales/pt.json";

/* ─── Stack 50 Wave 5, C5-04 — SpeedRampSection speaks through the
   catalogs (speedRamp.*).

   The Video Editor's speed section rendered entirely in hardcoded
   English while its complete speedRamp.* namespace (32 leaves, all
   10 catalogs) sat unused — 16 of its keys were on the dead-key
   ratchet. The section now resolves every catalogued string through
   useTranslation; the charged rails (slow-mo / presets via
   useConfirmedApi, costs single-sourced from the credit registry)
   are untouched.

   The namespace's two interpolation templates were authored with
   single braces ({slow}/{preset} in priceBadge, {cost} in
   slowmo.desc), which i18next never interpolates. Wiring fixed the
   en format to {{…}} and mirrored the placeholder SHAPE across the
   9 catalogs — shape only, no retranslation (money-adjacent copy is
   never agent-translated; the figures ride in as values).

   This pin keeps the wiring from silently rotting back: the section
   must import useTranslation, must call t() for every speedRamp
   leaf, and must not carry any of the catalog's distinctive en
   strings as a bare literal again. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const SECTION = read("../components/editor/sections/SpeedRampSection.tsx");
/* Comments may legitimately name the copy; only code is pinned. */
const CODE = SECTION.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

type Catalog = { speedRamp: Record<string, unknown> };
const CATALOGS: Record<string, Catalog> = {
  en: en as Catalog,
  ar: ar as Catalog,
  de: de as Catalog,
  es: es as Catalog,
  fr: fr as Catalog,
  hi: hi as Catalog,
  it: itCatalog as Catalog,
  ja: ja as Catalog,
  ko: ko as Catalog,
  pt: pt as Catalog,
};

function leaves(obj: Record<string, unknown>, prefix = "", out: string[] = []): string[] {
  for (const [k, v] of Object.entries(obj)) {
    const q = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") leaves(v as Record<string, unknown>, q, out);
    else out.push(q);
  }
  return out;
}

const SPEED_RAMP_KEYS = leaves(en.speedRamp as Record<string, unknown>, "speedRamp");

/* Distinctive full en strings from the catalog set: none of these may
   reappear as a bare literal in the section's code. (Short generic
   leaves like "Apply"/"Download" are covered by the t()-call pin
   below instead — the words legitimately appear in identifiers.) */
const BARE_LITERAL_BAN = [
  "No clips on the timeline yet",
  "Add a clip to a scene first, then retime it here.",
  "Clip to retime",
  "Buttery slow-mo",
  "Speed presets",
  "Speed ramps",
  "Slow-mo rendered",
  "Your slow-motion clip is ready.",
  "In the timeline",
  "Use in editor",
  "Multi-ratio export",
  "Loading presets…",
  "Rendering…",
  "Attaching…",
  "Slow motion failed — no Visual Bucs were spent.",
  "Speed change failed — no Visual Bucs were spent.",
  "Slow-mo, speed presets & animated ramps — pro-style",
  "Constant speeds from 0.25x to 4x.",
  "Animated speed curves — slow in, burst out.",
  "Ramps are preset curves for now — custom-drawn curves need a future update.",
  "Apply this speed",
];

describe("SpeedRampSection is wired to the speedRamp.* catalog namespace (C5-04)", () => {
  it("the namespace carries exactly the 32 leaves this pin was written against", () => {
    expect(SPEED_RAMP_KEYS).toHaveLength(32);
  });

  it("the section imports and calls useTranslation", () => {
    expect(SECTION).toContain('import { useTranslation } from "react-i18next"');
    expect(SECTION).toContain("const { t } = useTranslation();");
  });

  it("every speedRamp leaf is rendered through a t() call", () => {
    const missing = SPEED_RAMP_KEYS.filter((k) => !CODE.includes(`t("${k}"`));
    expect(missing).toEqual([]);
  });

  it("no distinctive catalog string survives as a bare literal in the section", () => {
    const bare = BARE_LITERAL_BAN.filter((s) => CODE.includes(s));
    expect(bare).toEqual([]);
  });

  it("the two interpolation templates use i18next {{…}} placeholders in every catalog", () => {
    for (const [loc, cat] of Object.entries(CATALOGS)) {
      const sr = cat.speedRamp as {
        priceBadge: string;
        slowmo: { desc: string };
      };
      expect(sr.priceBadge, loc).toContain("{{slow}}");
      expect(sr.priceBadge, loc).toContain("{{preset}}");
      expect(sr.slowmo.desc, loc).toContain("{{cost}}");
      const singleBrace = /\{(slow|preset|cost)\}/.test(
        sr.priceBadge.replace(/\{\{(slow|preset|cost)\}\}/g, ""),
      ) || /\{(slow|preset|cost)\}/.test(
        sr.slowmo.desc.replace(/\{\{(slow|preset|cost)\}\}/g, ""),
      );
      expect(singleBrace, loc).toBe(false);
    }
  });
});
