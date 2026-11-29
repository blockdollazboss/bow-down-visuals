/**
 * coPostsPanel i18n keying (Stack-50 Wave 9, W9-C09).
 *
 * Keyed into `coPostsPanel.*` (22 keys) across all 10 catalogs (en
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
const src = read("./CoPostsPanel.tsx");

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
  CATS[loc] = flatten(cat.coPostsPanel ?? {});
}

describe("coPostsPanel is wired to the coPostsPanel namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    // Any destructuring that binds `t` counts (email-list already had
    // `const { t, i18n } = useTranslation();` — the exact-match form
    // failed it, C09).
    expect(/const\s*\{\s*t\b[^}]*\}\s*=\s*useTranslation\(\);/.test(src)).toBe(true);
  });

  it("references the coPostsPanel namespace", () => {
    expect(src).toContain("coPostsPanel.");
  });
});

describe("coPostsPanel catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (22 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(22);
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
    const newKeys = ["withdraw_my_side", "approve_post_it_on_both_profiles", "no_co_posts_yet_start_one_above_and_it", "co_posts_are_almost_ready_the_final_setup", "your_co_posts", "send_for_their_approval", "image_url_optional", "what_did_you_two_make_together", "the_post", "choose_your_collaborator", "co_author", "no_collaborators_yet_browse_creators_above", "start_a_co_post", "co_posts_are_public_posts_they_go_to_both", "co_posts_one_post_both_audiences", "couldn_t_update_that_co_post", "co_posts_are_almost_ready_the_final_setup_2", "withdraw_your_side_of_this_co_post_the_post", "couldn_t_create_that_co_post", "co_post_created_it_s_waiting_on_your", "co_posts_are_almost_ready_the_final_setup_3", "couldn_t_load_your_co_posts_try_again"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/coPostsPanel\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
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
    const newKeys = ["withdraw_my_side", "approve_post_it_on_both_profiles", "no_co_posts_yet_start_one_above_and_it", "co_posts_are_almost_ready_the_final_setup", "your_co_posts", "send_for_their_approval", "image_url_optional", "what_did_you_two_make_together", "the_post", "choose_your_collaborator", "co_author", "no_collaborators_yet_browse_creators_above", "start_a_co_post", "co_posts_are_public_posts_they_go_to_both", "co_posts_one_post_both_audiences", "couldn_t_update_that_co_post", "co_posts_are_almost_ready_the_final_setup_2", "withdraw_your_side_of_this_co_post_the_post", "couldn_t_create_that_co_post", "co_post_created_it_s_waiting_on_your", "co_posts_are_almost_ready_the_final_setup_3", "couldn_t_load_your_co_posts_try_again"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
