/**
 * randomizer-bench — Stack 300 world parity (Lane B item 8)
 * seam pins. The bench rolls the page's own dice: the
 * category keys are the route's enum, the free lists are
 * the page's lists verbatim (pinned against pages/hooks.tsx
 * itself so the two can never silently drift), the AI roll
 * posts the page's body at the registry's price.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  RANDOMIZER_CATEGORIES,
  RANDOMIZER_FREE_IDEAS,
  RANDOMIZER_PATH,
  buildRandomizerPayload,
  freeRollIdea,
  pickRandomIdea,
  randomizerCost,
  randomizerIdeasOf,
} from "./randomizer-bench";
import { getCreditCost } from "../credit-costs";

describe("the rail + the price", () => {
  it("posts where the page posts, at the registry's 100", () => {
    expect(RANDOMIZER_PATH).toBe("/api/randomizer");
    expect(getCreditCost(RANDOMIZER_PATH)?.cost).toBe(100);
    expect(randomizerCost()).toBe(100);
    expect(buildRandomizerPayload("hooks")).toEqual({ category: "hooks" });
  });

  it("carries the route's category enum verbatim", () => {
    expect(RANDOMIZER_CATEGORIES).toEqual([
      "video-ideas",
      "hooks",
      "thumbnails",
      "song-concepts",
      "niche-picker",
      "challenges",
    ]);
  });
});

describe("the free lists — the page's own dice", () => {
  it("every category carries the page's 12 ideas, verbatim in hooks.tsx", () => {
    const page = readFileSync(new URL("../../pages/hooks.tsx", import.meta.url), "utf8");
    const en = JSON.parse(
      readFileSync(new URL("../../locales/en.json", import.meta.url), "utf8"),
    ) as Record<string, any>;
    const resolveKey = (path: string): string => {
      const v = path.split(".").reduce((o: any, p: string) => o?.[p], en);
      expect(typeof v, `en key ${path}`).toBe("string");
      return v as string;
    };
    /* Keyed form: the page stores catalog key paths in each
       category's freeIdeas — resolve them, in order, to the seam's
       strings, so the two can never silently drift. */
    for (const cat of RANDOMIZER_CATEGORIES) {
      const list = RANDOMIZER_FREE_IDEAS[cat];
      expect(list, cat).toHaveLength(12);
      const start = page.indexOf(`key: "${cat}"`);
      const listStart = page.indexOf("freeIdeas: [", start);
      const block = page.slice(listStart, page.indexOf("],", listStart));
      const keys = [...block.matchAll(/"([a-z0-9_.]+)"/g)].map((m) => m[1]!);
      expect(keys, `${cat}: key count`).toHaveLength(12);
      expect(keys.map(resolveKey), cat).toEqual([...list]);
    }
  });

  it("a free roll never repeats the current idea when the list has more", () => {
    const rolls = [0, 0, 0.5];
    let i = 0;
    const roll = () => rolls[Math.min(i++, rolls.length - 1)];
    const list = RANDOMIZER_FREE_IDEAS.hooks;
    const pick = pickRandomIdea(list, list[0], roll);
    expect(pick).toBe(list[6]);
    expect(RANDOMIZER_FREE_IDEAS.challenges).toContain(freeRollIdea("challenges"));
  });
});

describe("the AI answer guard", () => {
  it("takes a non-empty string list and nothing else", () => {
    expect(randomizerIdeasOf({ ideas: ["a", "b"] })).toEqual(["a", "b"]);
    expect(randomizerIdeasOf({ ideas: [] })).toBeNull();
    expect(randomizerIdeasOf({ ideas: [1, 2] })).toBeNull();
    expect(randomizerIdeasOf({})).toBeNull();
    expect(randomizerIdeasOf(null)).toBeNull();
  });
});
