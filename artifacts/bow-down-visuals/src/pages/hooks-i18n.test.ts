/**
 * hooks i18n keying (Stack-50 Wave 9, W9-C12).
 *
 * Keyed into `hooks.*` (180 keys) across all 10 catalogs (en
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
const src = read("./hooks.tsx");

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
  CATS[loc] = flatten(cat.hooks ?? {});
}

describe("hooks is wired to the hooks namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the hooks namespace", () => {
    expect(src).toContain("hooks.");
  });
});

describe("hooks catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (180 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(180);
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
    const newKeys = ["golden_tide", "one_tap_we_ll_write_10_hooks_for_you", "announcement", "big_news", "tutorial", "how_to", "podcast_clip", "podcast_episode", "song_promo", "my_new_song", "write_scroll_stopping_hooks_for_your_videos", "speedrun_your_entire_release_rollout_in_24", "no_face_challenge_promote_a_song_for_a_week", "teach_a_fan_your_chorus_over_video_call", "flip_the_same_sample_3_different_ways_in_3", "perform_your_song_in_the_weirdest_location", "collab_with_a_creator_you_ve_never_met_full", "drop_a_15_second_teaser_every_day_for_a", "go_live_and_write_a_verse_with_chat_voting", "recreate_a_viral_video_shot_for_shot_with", "let_your_comments_pick_your_next_beat_then", "make_a_song_using_only_sounds_from_your", "post_one_clip_every_day_for_30_days_no", "tiny_desk_style_intimate_performer_raw_no", "lyric_breakdown_analyst_you_decode_bars", "the_remix_royalty_you_flip_trending_sounds", "ai_vs_human_collaborator_every_song_is_a", "hometown_hero_documentarian_you_put_your", "character_artist_every_release_is_a_new", "behind_the_beat_educator_you_teach", "the_hook_doctor_you_fix_weak_choruses_live", "genre_blender_you_fuse_two_genres_nobody", "one_song_a_day_challenger_relentless_output", "the_sample_detective_you_find_and_flip", "ai_music_video_director_you_make_other_idea", "cinematic_intro_track_for_your_alter_ego_s", "afrobeats_fusion_celebrating_your_roots", "storytelling_rap_one_verse_one_night_one_idea", "party_starter_built_around_a_viral_dance", "a_breakup_song_where_the_ex_is_your_old", "gospel_tinged_hook_about_making_it_out", "drill_track_narrated_like_a_nature", "love_song_for_the_grind_romance_between_you", "a_diss_track_aimed_at_your_own_self_doubt", "trap_banger_about_your_hometown_finally", "a_late_night_r_b_confession_recorded_like_a", "an_anthem_about_quitting_your_9_to_5_to", "big_shocked_expression_the_song_title_in", "dark_room_single_spotlight_gold_jewelry", "stacked_polaroids_of_every_look_from_the", "freeze_the_exact_frame_the_beat_drops_add", "neon_city_backdrop_you_silhouetted_in_the", "you_vs_the_ai_side_by_side_portrait_showdown", "red_circle_arrow_pointing_at_the_wildest", "close_up_of_hands_on_the_mic_dramatic_side", "before_after_rough_demo_vs_final_master", "your_artist_portrait_with_a_glowing_crown", "giant_gold_text_over_a_dark_stage_3_words", "split_face_calm_on_the_left_full", "comment_fire_and_i_ll_drop_the_full_version", "the_label_said_no_so_i_did_it_myself", "one_take_no_edits_full_song", "this_is_what_heartbreak_sounds_like_in_2026", "your_playlist_is_missing_this", "i_asked_ai_to_finish_my_verse_here_s_what", "nobody_talks_about_this_part_of_being_an", "wait_for_the_drop_at_0_07", "this_song_was_made_entirely_by_ai_or_was_it", "i_bet_you_can_t_name_this_sample", "pov_you_just_found_your_new_favorite_artist", "stop_scrolling_this_took_47_tries_to_get", "ask_fans_to_pick_your_next_single_s_cover", "acoustic_to_anthem_start_stripped_down_drop", "your_song_a_trending_meme_format_instant", "speedrun_write_record_and_shoot_a_hook_in", "green_screen_yourself_into_famous_album", "teach_one_bar_of_your_verse_then_challenge", "pov_your_song_plays_as_the_villain_walks_in", "behind_the_scenes_of_your_ai_video", "film_the_same_chorus_in_5_wildly_different", "turn_your_song_s_lyrics_into_a_30_second", "react_to_your_own_old_songs_and_roast_your", "day_in_the_life_of_your_artist_persona_but"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/hooks\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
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
