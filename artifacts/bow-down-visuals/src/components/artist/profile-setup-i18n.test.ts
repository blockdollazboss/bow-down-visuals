/**
 * W9-B17 + W9-B18 — the profile-setup trio, keyed whole:
 * profileTemplateStudio (50 keys) + royalCourtPicker (27 keys) +
 * supporterBoardControls (17 keys), every value byte-identical
 * English-verbatim in all 10 catalogs (UNREVIEWED). The perks heading
 * is keyed only through `t(key, { defaultValue: CONSTANT })` so the
 * lib constant stays the source of truth.
 *
 * Deliberately NOT keyed (excluded classes, stay English):
 * - server data: template names/taglines, block titles/labels,
 *   colorway names, font names, member display names/slugs.
 * - lib-computed copy: draftSummary (template name + block count +
 *   colorway + fonts), draft.ops (lib op strings),
 *   courtSaveSummary (the server's read-back of the stored court).
 * - the single-char avatar initial "?" and the rank "#N" (data).
 * - SocialWave2 itself: zero member-facing remainder (verified with
 *   the JSX extractor — only internal state tokens remain).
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

function namespaceTests(ns: string, srcFile: string, expectedCount: number) {
  const SRC = read(srcFile);
  describe(`W9-B17/B18 ${ns} namespace`, () => {
    it(`has exactly ${expectedCount} keys in en`, () => {
      expect(Object.keys(CATS["en"]!).filter((k) => k.startsWith(`${ns}.`)).length).toBe(expectedCount);
    });
    it("is byte-identical English-verbatim in the other 9 catalogs", () => {
      for (const loc of LOCALES.slice(1)) {
        for (const k of Object.keys(CATS["en"]!).filter((x) => x.startsWith(`${ns}.`))) {
          expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS["en"]![k]);
        }
      }
    });
    it("every key the component references exists, and no catalog key is unreferenced", () => {
      const re = new RegExp(`${ns}\\.([A-Za-z0-9]+)`, "g");
      const refs = new Set([...SRC.matchAll(re)].map((m) => `${ns}.${m[1]}`));
      const cat = new Set(Object.keys(CATS["en"]!).filter((k) => k.startsWith(`${ns}.`)));
      expect([...refs].sort()).toEqual([...cat].sort());
    });
  });
}

namespaceTests("profileTemplateStudio", "./ProfileTemplateStudio.tsx", 50);

describe("W9-B17 spot pins", () => {
  it("the studio gate copy is exact", () => {
    expect(CATS["en"]!["profileTemplateStudio.title"]).toBe("Profile templates");
    expect(CATS["en"]!["profileTemplateStudio.approvePublish"]).toBe("Approve & publish");
    expect(CATS["en"]!["profileTemplateStudio.approveNotice"]).toBe("Published — your page wears the new template now.");
    expect(CATS["en"]!["profileTemplateStudio.draftExplainer"]).toContain("This draft is NOT live.");
  });
  it("excluded classes stay English in the source", () => {
    expect(read("./ProfileTemplateStudio.tsx")).toContain("draftSummary(draft, state.templates, colorwayName)");
  });
});

namespaceTests("royalCourtPicker", "./RoyalCourtPicker.tsx", 27);
namespaceTests("supporterBoardControls", "./SupporterBoardControls.tsx", 17);

describe("W9-B18 spot pins", () => {
  it("the court cap and the board perks heading are exact", () => {
    expect(CATS["en"]!["royalCourtPicker.intro"]).toContain("Seat up to {{max}} creators");
    expect(CATS["en"]!["royalCourtPicker.fullNote"]).toContain("all {{max}} seats are taken");
    expect(CATS["en"]!["supporterBoardControls.perksHeading"]).toBe("What top supporters get — in the creator's own words");
    expect(CATS["en"]!["supporterBoardControls.counterLine"]).toBe(
      "{{count}}/{{max}} — your words, printed on the board exactly as written.",
    );
  });
  it("excluded classes stay English in the sources", () => {
    expect(read("./RoyalCourtPicker.tsx")).toContain("setSavedMessage(courtSaveSummary(saved))");
    expect(read("./SupporterBoardControls.tsx")).toContain("SUPPORTER_BOARD_COPY.perksHeading");
  });
});
