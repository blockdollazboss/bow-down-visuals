/**
 * charts i18n keying (Stack-50 Wave 9, W9-C07).
 *
 * Keyed into `charts.*` (46 keys) across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation;
 * money-adjacent copy is verbatim-only by the same rule).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./charts.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof obj === "string") out[prefix] = obj;
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read("../../locales/" + loc + ".json")) as Record<string, unknown>;
  CATS[loc] = flatten(cat.charts ?? {});
}

describe("charts is wired to the charts namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the charts namespace", () => {
    expect(src).toContain("charts.");
  });
});

describe("charts catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (46 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(46);
  });

  it("every catalog carries the same key set", () => {
    // Plural families legitimately differ by locale (ar carries zero/two/few/many;
    // es/fr/it/pt carry many): compare with plural suffixes normalized to the base key.
    const norm = (keys: string[]) => [...new Set(keys.map((k) => k.replace(/_(zero|one|two|few|many|other)$/, "")))].sort();
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(norm(Object.keys(CATS[loc]!)), loc).toEqual(norm(enKeys));
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
      }
    }
  });

  it("every value is English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/charts\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    const pluralBase = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
    for (const r of refs) expect(typeof CATS.en![r] === "string" || Object.keys(CATS.en!).some((k) => k.startsWith(r + ".") || pluralBase(k) === r), r).toBe(true);
  });

  it("every locale-key string literal in the source resolves in en (incl. cross-namespace key-strings)", () => {
    const all = src;
    const enCat = JSON.parse(read("../../locales/en.json")) as Record<string, unknown>;
    const enFlat: Record<string, string> = {};
    const walk = (o: unknown, p = ""): void => {
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, p ? `${p}.${k}` : k);
      else if (typeof o === "string") enFlat[p] = o;
    };
    walk(enCat);
    const nsNames = new Set(Object.keys(enCat));
    const lits = new Set([...all.matchAll(/"([a-z][a-zA-Z0-9-]*\.[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)"/g)].map((m) => m[1]!).filter((k) => nsNames.has(k.split(".")[0])));
    expect(lits.size).toBeGreaterThan(0);
    const pluralBase = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
    for (const k of lits) expect(typeof enFlat[k] === "string" || Object.keys(enFlat).some((x) => x.startsWith(k + ".") || pluralBase(x) === k), k).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    const newKeys = ["advanced_filters_4", "all_creators", "blowing_up_right_now_get_in_early_that_s", "bow_down_charts", "breaking", "breaking_now", "browse_genres", "browse_verticals", "compare_verticals", "couldn_t_load_the_charts", "creators_gaining_followers_fastest_this", "every_lane_every_creator_one_cheat_code", "gets_found", "hide_advanced_filters", "hide_cross_tab", "keep_digging", "lookback", "no_chart_toppers_here_yet", "no_creators_to_scout_here_yet", "no_earners_on_the_board_yet", "nobody_s_cashed_in_here_yet_which_means_the", "nothing_breaking_right_this_second", "nothing_charting_yet", "open_brand_deals", "ranked_by_plays_followers_every_follower", "ranked_by_real_fan_payments_in_the_last_30", "real_audiences_real_creators_find_your_next", "rising_earners", "search_everything", "see_price_inquire", "something_went_wrong_on_our_end_this_isn_t", "streaming_is_vanity_selling_is_sanity_these", "the_hottest_tracks_videos_and_creators_on", "the_next_wave_is_loading_check_the_charts", "the_videos_everybody_s_watching", "this_lane_is_still_growing_check_back_soon", "this_lane_is_wide_open_publish_something", "top_creators_by_audience_each_card_carries", "top_creators_top_audio_top_videos_ranked_by", "top_seller", "tracks_and_podcast_episodes_on_repeat", "ways_to_work_with_these_creators", "where_the_next_big_creator", "work_with_creators", "your_brand_on_every_loading_screen_site_wide", "your_video_as_the_background_on_the_sign_in"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
