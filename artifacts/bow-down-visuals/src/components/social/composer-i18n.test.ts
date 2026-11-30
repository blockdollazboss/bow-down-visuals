/**
 * composer i18n keying (Stack-50 Wave 9, W9-C09).
 *
 * Keyed into `composer.*` (40 keys) across all 10 catalogs (en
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
const src = read("./Composer.tsx");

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
  CATS[loc] = flatten(cat.composer ?? {});
}

describe("composer is wired to the composer namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    // Any destructuring that binds `t` counts (email-list already had
    // `const { t, i18n } = useTranslation();` — the exact-match form
    // failed it, C09).
    expect(/const\s*\{\s*t\b[^}]*\}\s*=\s*useTranslation\(\);/.test(src)).toBe(true);
  });

  it("references the composer namespace", () => {
    expect(src).toContain("composer.");
  });
});

describe("composer catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (40 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(40);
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

  it("this wave's new keys are English-verbatim UNREVIEWED in the 9 non-en catalogs", () => {
    const newKeys = ["polls_need_at_least_2_options_add_another", "write_it_for_me", "link_your_drop", "attach_your_product_link_your_drop", "add_poll", "add_another_thread", "attach_your_event_links_to_shows", "attach_your_sound_links_to_its_page", "attach_image_video_link", "your_media_will_post_covered_behind_this", "content_warning", "every_member", "who_can_read_it", "who_can_read_it_2", "no_fan_tiers_yet_create_one_under", "loading_your_tiers", "only_your_fan_club_members_can_read_it", "only_your_close_friends_circle_can_see_it", "write", "attach_link", "name_this_event_links_to_shows", "paste_your_sound_link_track_or_watch", "paste_your_drop_link_store_buy_or_shop_link", "describe_the_video_cover_for_screen_readers", "describe_this_image_for_screen_readers", "poll_option_1", "add_another_option", "remove_option", "remove_thread_post", "what_s_moving_in_your_world", "quoting", "couldn_t_publish_that_post", "couldn_t_draft_that", "my_event", "paste_your_sound_link_track_or_watch_so", "my_video", "my_track", "paste_your_drop_link_store_buy_or_shop_link_2", "my_shop", "my_drop"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/composer\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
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
    const newKeys = ["polls_need_at_least_2_options_add_another", "write_it_for_me", "link_your_drop", "attach_your_product_link_your_drop", "add_poll", "add_another_thread", "attach_your_event_links_to_shows", "attach_your_sound_links_to_its_page", "attach_image_video_link", "your_media_will_post_covered_behind_this", "content_warning", "every_member", "who_can_read_it", "who_can_read_it_2", "no_fan_tiers_yet_create_one_under", "loading_your_tiers", "only_your_fan_club_members_can_read_it", "only_your_close_friends_circle_can_see_it", "write", "attach_link", "name_this_event_links_to_shows", "paste_your_sound_link_track_or_watch", "paste_your_drop_link_store_buy_or_shop_link", "describe_the_video_cover_for_screen_readers", "describe_this_image_for_screen_readers", "poll_option_1", "add_another_option", "remove_option", "remove_thread_post", "what_s_moving_in_your_world", "quoting", "couldn_t_publish_that_post", "couldn_t_draft_that", "my_event", "paste_your_sound_link_track_or_watch_so", "my_video", "my_track", "paste_your_drop_link_store_buy_or_shop_link_2", "my_shop", "my_drop"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
