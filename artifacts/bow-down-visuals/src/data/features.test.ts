/**
 * Tests for the feature registry (src/data/features.ts).
 *
 * The registry powers the /features showcase and the /promote generator's
 * feature picker, so it must stay internally consistent: unique keys,
 * well-formed routes, valid categories, and complete display fields.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  SITE_FEATURES,
  FEATURE_CATEGORIES,
  getFeature,
  featuresByCategory,
  type FeatureCategory,
} from "./features";
import { SHORTS_NAV_ENTRY } from "../lib/shorts-navigation";

const VALID_CATEGORIES: FeatureCategory[] = ["create", "branding", "promote", "social", "business", "studio"];

describe("feature registry", () => {
  it("has at least one feature in every category", () => {
    for (const cat of FEATURE_CATEGORIES) {
      expect(
        SITE_FEATURES.filter((f) => f.category === cat.key).length,
        `category ${cat.key} is empty`
      ).toBeGreaterThan(0);
    }
  });

  it("uses unique keys", () => {
    const keys = SITE_FEATURES.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("gives every feature a name, tagline, route, credit cost, icon and valid category", () => {
    for (const f of SITE_FEATURES) {
      expect(f.name.trim().length, `${f.key}: name`).toBeGreaterThan(0);
      expect(f.tagline.trim().length, `${f.key}: tagline`).toBeGreaterThan(0);
      expect(f.route, `${f.key}: route`).toMatch(/^\/[a-z0-9/?=&-]*$/);
      expect(f.creditCost.trim().length, `${f.key}: creditCost`).toBeGreaterThan(0);
      expect(f.icon, `${f.key}: icon`).toBeDefined();
      expect(VALID_CATEGORIES, `${f.key}: category`).toContain(f.category);
      if (f.badge) {
        expect(["POPULAR", "NEW"], `${f.key}: badge`).toContain(f.badge);
      }
    }
  });

  it("getFeature resolves every key and returns undefined for unknown keys", () => {
    for (const f of SITE_FEATURES) {
      expect(getFeature(f.key)?.name).toBe(f.name);
    }
    expect(getFeature("not-a-real-feature")).toBeUndefined();
  });

  it("featuresByCategory only returns features of that category", () => {
    for (const cat of VALID_CATEGORIES) {
      const list = featuresByCategory(cat);
      expect(list.length).toBeGreaterThan(0);
      for (const f of list) {
        expect(f.category).toBe(cat);
      }
    }
  });

  it("covers the core creator workflow (video, music, hooks, coach)", () => {
    const names = SITE_FEATURES.map((f) => f.name);
    for (const must of ["AI Video Generator", "Music Maker", "Hook Studio", "Monetization Coach"]) {
      expect(names, `missing ${must}`).toContain(must);
    }
  });
});

/* ─── Registry-vs-sidebar coverage (Stack-50 census, item 1) ─────────
   The /features page promises "every feature", and the sidebar footer
   calls this registry the safety net that "names every feature by its
   real name" — yet it drifted 15+ sidebar features behind (the census
   found Auto-Clipper, Arcade, Contracts, the World and more with a
   sidebar door and no registry card). This pin holds the promise:
   every sidebar door — SECTIONS + FOOTER_LINKS in app-sidebar.tsx,
   plus the dynamic Shorts entry — must be named by a registry entry
   whose route shares the door's base path. The only exempt doors are
   the shell/account surfaces that are not features, each listed with
   its reason. Extraction mirrors sidebar-door-census.test.ts. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const strip = (u: string) => u.split("?")[0].split("#")[0];

const sidebar = read("../components/layout/app-sidebar.tsx");
const sectionsBlock = sidebar.slice(
  sidebar.indexOf("const SECTIONS"),
  sidebar.indexOf("const FOOTER_LINKS"),
);
const footerBlock = sidebar.slice(sidebar.indexOf("const FOOTER_LINKS"));

function literalDoorHrefs(block: string): string[] {
  const out: string[] = [];
  for (const m of block.matchAll(
    /\{\s*href:\s*"([^"]+)",\s*labelKey:\s*"([^"]+)"/g,
  )) {
    out.push(m[1]!);
  }
  return out;
}

const doorHrefs = [
  ...literalDoorHrefs(sectionsBlock),
  SHORTS_NAV_ENTRY.href,
  ...literalDoorHrefs(footerBlock),
];

/* Shell/account surfaces a door may point at without being a feature:
   the site root, the member home shell (the /dashboard#quests anchor
   door rides the same base), the plans page, this registry itself,
   the account ledger, account settings, and the admin-only panel. */
const EXEMPT_DOOR_BASES = new Set([
  "/",
  "/dashboard",
  "/pricing",
  "/features",
  "/credit-history",
  "/settings",
  "/admin",
]);

const registryBases = new Set(SITE_FEATURES.map((f) => strip(f.route)));

describe("feature registry — sidebar coverage (Stack-50 item 1)", () => {
  it("the door extraction is not vacuous", () => {
    expect(doorHrefs.length).toBe(81);
    expect(registryBases.size).toBeGreaterThan(40);
  });

  it("every sidebar door's feature is named in the registry", () => {
    for (const href of doorHrefs) {
      const base = strip(href);
      if (EXEMPT_DOOR_BASES.has(base)) continue;
      expect(registryBases.has(base), `sidebar door ${href} has no registry entry`).toBe(true);
    }
  });

  it("names the features the Stack-50 census found missing", () => {
    for (const base of [
      "/auto-clipper", "/arcade", "/party", "/pitch-fix", "/community-grants",
      "/contracts", "/analytics-hub", "/live-shopping", "/nfc-cards",
      "/carousel-maker", "/detector", "/books", "/world", "/team",
      "/email-list", "/press-kit", "/label-pitch", "/tour", "/setlist",
      "/interview-prep", "/jewelry-shop", "/creator/domains",
    ]) {
      expect(registryBases.has(base), `registry is missing ${base}`).toBe(true);
    }
  });

  it("no registry route points at a legacy redirect", () => {
    const app = read("../App.tsx");
    const redirectPaths = new Set<string>();
    for (const m of app.matchAll(
      /<Route\s+path="([^"]+)"[^>]*>\s*<(?:CreateRedirect|QueryPreservingRedirect|Redirect)\b/g,
    )) {
      redirectPaths.add(m[1]!);
    }
    expect(redirectPaths.size).toBeGreaterThan(10);
    for (const f of SITE_FEATURES) {
      expect(
        redirectPaths.has(strip(f.route)),
        `${f.key} route ${f.route} targets a legacy redirect`,
      ).toBe(false);
    }
  });
});
