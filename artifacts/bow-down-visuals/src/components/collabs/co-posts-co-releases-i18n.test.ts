/**
 * W9-B12 — the co-post / co-release payoff panels, keyed whole:
 * coPosts (34 keys) + coReleases (40 keys), every value byte-identical
 * English-verbatim in all 10 catalogs (UNREVIEWED). Consent copy is
 * keyed only through `t(key, { defaultValue: CONSTANT })` so the lib
 * constant stays the source of truth (its test pins the sentences).
 *
 * Deliberately NOT keyed (excluded classes, stay English):
 * - lib vocabulary: coPostStateLabel / coReleaseStateLabel (test-pinned
 *   in co-posts.test.ts / co-releases.test.ts), splitValidationError,
 *   displaySharePct, and the raw side-status token rendered as
 *   `(${s.status})` in the co-release sides line.
 * - the internal error code "load failed" (never renders).
 * - the image-URL placeholder "https://…" (notation, not copy).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>;
  const flat: Record<string, string> = {};
  const walk = (o: unknown, p = ""): void => {
    if (o && typeof o === "object")
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, p ? `${p}.${k}` : k);
    else if (typeof o === "string") flat[p] = o;
  };
  walk(cat);
  CATS[loc] = flat;
}
const CO_POSTS = read("./CoPostsPanel.tsx");
const CO_RELEASES = read("./CoReleasesPanel.tsx");

describe("W9-B12 coPosts namespace", () => {
  const NS = "coPosts";
  it("has exactly 34 keys in en", () => {
    expect(Object.keys(CATS["en"]!).filter((k) => k.startsWith(`${NS}.`)).length).toBe(34);
  });
  it("is byte-identical English-verbatim in the other 9 catalogs", () => {
    for (const loc of LOCALES.slice(1)) {
      for (const k of Object.keys(CATS["en"]!).filter((x) => x.startsWith(`${NS}.`))) {
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS["en"]![k]);
      }
    }
  });
  it("every key the component references exists, and no catalog key is unreferenced", () => {
    const refs = new Set([...CO_POSTS.matchAll(/coPosts\.([A-Za-z0-9]+)/g)].map((m) => `coPosts.${m[1]}`));
    const cat = new Set(Object.keys(CATS["en"]!).filter((k) => k.startsWith(`${NS}.`)));
    expect([...refs].sort()).toEqual([...cat].sort());
  });
  it("spot pins", () => {
    expect(CATS["en"]!["coPosts.title"]).toBe("Co-posts — one post, both audiences");
    expect(CATS["en"]!["coPosts.consentBothApprove"]).toBe("Both creators must approve before a co-post goes live.");
    expect(CATS["en"]!["coPosts.engagementLine"]).toBe(
      "{{likes}} likes · {{comments}} comments · {{reposts}} reposts — one shared set, the same on both profiles.",
    );
    expect(CATS["en"]!["coPosts.withdrawConfirm"]).toContain("This is exactly your side only.");
  });
  it("excluded classes stay English in the source", () => {
    expect(CO_POSTS).toContain("coPostStateLabel(item.co_post_state)");
    expect(CO_POSTS).toContain('throw new Error("load failed")');
    expect(CO_POSTS).toContain('placeholder="https://…"');
  });
});

describe("W9-B12 coReleases namespace", () => {
  const NS = "coReleases";
  it("has exactly 40 keys in en", () => {
    expect(Object.keys(CATS["en"]!).filter((k) => k.startsWith(`${NS}.`)).length).toBe(40);
  });
  it("is byte-identical English-verbatim in the other 9 catalogs", () => {
    for (const loc of LOCALES.slice(1)) {
      for (const k of Object.keys(CATS["en"]!).filter((x) => x.startsWith(`${NS}.`))) {
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS["en"]![k]);
      }
    }
  });
  it("every key the component references exists, and no catalog key is unreferenced", () => {
    const refs = new Set([...CO_RELEASES.matchAll(/coReleases\.([A-Za-z0-9]+)/g)].map((m) => `coReleases.${m[1]}`));
    const cat = new Set(Object.keys(CATS["en"]!).filter((k) => k.startsWith(`${NS}.`)));
    expect([...refs].sort()).toEqual([...cat].sort());
  });
  it("spot pins (money copy verbatim-only: the 5% fee is never part of the split)", () => {
    expect(CATS["en"]!["coReleases.consentFeeOutsideSplit"]).toBe(
      "The split divides what the creators earn together. The platform's flat 5% fee is taken by the store rail first and is never part of the split.",
    );
    expect(CATS["en"]!["coReleases.consentLockedAtPublish"]).toBe(
      "The split you both approve is locked in when the co-release goes live and can't be changed afterwards.",
    );
    expect(CATS["en"]!["coReleases.title"]).toBe("Co-release a song or product");
  });
  it("excluded classes stay English in the source", () => {
    expect(CO_RELEASES).toContain("coReleaseStateLabel(item.co_release_state)");
    expect(CO_RELEASES).toContain("splitValidationError(Number(authorPct), Number(coAuthorPct))");
    expect(CO_RELEASES).toContain("displaySharePct(item, s)");
    expect(CO_RELEASES).toContain('throw new Error("load failed")');
  });
});
