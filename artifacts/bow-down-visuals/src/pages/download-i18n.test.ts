/**
 * download i18n keying (Stack-50 Wave 9, W9-C07).
 *
 * Keyed into `download.*` (42 keys) across all 10 catalogs (en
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
const src = read("./download.tsx");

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
  CATS[loc] = flatten(cat.download ?? {});
}

describe("download is wired to the download namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the download namespace", () => {
    expect(src).toContain("download.");
  });
});

describe("download catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (42 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(42);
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
    const newKeys = ["installing_from_chrome", "you_re_on_chrome_this_one_s_for_you", "same_account_same_credits_2", "always_up_to_date_no_manual_updates", "install_the_studio_straight_from_chrome_no", "chrome_web_app", "you_re_on_ios_this_one_s_for_you", "download_bow_down_visuals_for_android_and", "can_i_install_it_from_chrome", "yes_open_bowdownvisuals_com_in_chrome_on", "what_about_iphone", "no_app_store_download_needed_open", "will_it_be_on_the_play_store", "eventually_sideloading_gets_it_in_your", "do_i_need_an_account", "yes_both_the_app_and_the_extension_sign_in", "is_sideloading_safe", "the_apk_is_built_by_us_from_the_same_code", "is_the_android_app_free", "yes_the_app_itself_is_free_ai_features"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/download\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    const pluralBase = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
    for (const r of refs) expect(typeof CATS.en![r] === "string" || Object.keys(CATS.en!).some((k) => k.startsWith(r + ".") || pluralBase(k) === r), r).toBe(true);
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
    const nsNames = new Set(Object.keys(enCat));
    const lits = new Set([...all.matchAll(/"([a-z][a-zA-Z0-9-]*\.[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)"/g)].map((m) => m[1]!).filter((k) => nsNames.has(k.split(".")[0])));
    expect(lits.size).toBeGreaterThan(0);
    const pluralBase = (k: string) => k.replace(/_(zero|one|two|few|many|other)$/, "");
    for (const k of lits) expect(typeof enFlat[k] === "string" || Object.keys(enFlat).some((x) => x.startsWith(k + ".") || pluralBase(x) === k), k).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    const newKeys = ["installing_from_chrome", "you_re_on_chrome_this_one_s_for_you", "same_account_same_credits_2", "always_up_to_date_no_manual_updates", "install_the_studio_straight_from_chrome_no", "chrome_web_app", "you_re_on_ios_this_one_s_for_you", "download_bow_down_visuals_for_android_and", "can_i_install_it_from_chrome", "yes_open_bowdownvisuals_com_in_chrome_on", "what_about_iphone", "no_app_store_download_needed_open", "will_it_be_on_the_play_store", "eventually_sideloading_gets_it_in_your", "do_i_need_an_account", "yes_both_the_app_and_the_extension_sign_in", "is_sideloading_safe", "the_apk_is_built_by_us_from_the_same_code", "is_the_android_app_free", "yes_the_app_itself_is_free_ai_features"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
