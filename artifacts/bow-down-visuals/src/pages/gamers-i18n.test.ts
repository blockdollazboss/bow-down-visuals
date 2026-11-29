/**
 * gamers i18n keying (Stack-50 Wave 9, W9-C12).
 *
 * Keyed into `gamers.*` (71 keys) across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation;
 * no agent translation).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./gamers.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof obj === "string") out[prefix] = obj;
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read("../locales/" + loc + ".json")) as Record<string, unknown>;
  CATS[loc] = flatten(cat.gamers ?? {});
}

describe("gamers is wired to the gamers namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the gamers namespace", () => {
    expect(src).toContain("gamers.");
  });
});

describe("gamers catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (71 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(71);
  });

  it("every catalog carries the same key set", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
      }
    }
  });

  it("this wave's new keys are English-verbatim UNREVIEWED in the 9 non-en catalogs", () => {
    const newKeys = ["generate_ideas", "ai_powered", "visual_bucs_per_idea_pack", "content_types", "gamer_tools_wired_in", "end_every_stream_by_sending_your_community", "raid_up_not_down", "curiosity_stakes_in_under_70_characters_if", "title_like_a_thumbnail", "mark_timestamps_mid_stream_your_future_self", "clip_it_while_it_s_hot", "the_first_30_seconds_decide_everything", "open_with_the_play_not_the_lobby", "match_your_overlay_palette_lighting_is", "that_crisp_facecam_look_the_big_streamers", "broadcast_voice_with_the_preamp_built_in", "see_them_before_they_see_you_motion_clarity", "4k_high_refresh_gaming_while_encoding_the", "a_4k_ready_battle_station_tuned_for", "the_neon_citadel", "sports", "soulslike", "ugc_platform", "battle_royale", "moba", "open_world", "sandbox", "fps", "tactical_fps", "ranked_with_randoms_zero_comms_full_chaos", "breaking_down_a_pro_aim_routine_frame_by", "1v1ing_viewers_until_i_lose_winner_gets_a", "testing_the_worst_ranked_agent_combos_so", "i_hired_a_radiant_coach_for_7_days_here_s", "ranked_but_every_death_10_pushups", "pro_coach_reviews_my_vod_live_roast_incoming", "iron_to_immortal_the_comeback_arc_starts_now", "i_1v5_clutched_with_1hp_and_my_chat_lost_it", "radiant_grind_day_12_no_breaks_no_mercy"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/gamers\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("every locale-key string literal in the source resolves in en (incl. cross-namespace key-strings)", () => {
    const all = src;
    const enCat = JSON.parse(read("../locales/en.json")) as Record<string, unknown>;
    const enFlat: Record<string, string> = {};
    const walk = (o: unknown, p = ""): void => {
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, p ? `${p}.${k}` : k);
      else if (typeof o === "string") enFlat[p] = o;
    };
    walk(enCat);
    const lits = new Set([...all.matchAll(/"([a-z][a-zA-Z0-9-]*\.[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)"/g)].map((m) => m[1]!));
    expect(lits.size).toBeGreaterThan(0);
    for (const k of lits) expect(typeof enFlat[k] === "string", k).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
