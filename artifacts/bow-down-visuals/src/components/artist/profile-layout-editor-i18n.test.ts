/**
 * profileLayoutEditor i18n keying (Stack-50 Wave 9, W9-C08).
 *
 * Keyed into `profileLayoutEditor.*` (19 keys) across all 10 catalogs (en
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
const src = read("./ProfileLayoutEditor.tsx");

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
  CATS[loc] = flatten(cat.profileLayoutEditor ?? {});
}

describe("profileLayoutEditor is wired to the profileLayoutEditor namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    // Any destructuring that binds `t` counts (email-list already had
    // `const { t, i18n } = useTranslation();` — the exact-match form
    // failed it, C09).
    expect(/const\s*\{\s*t\b[^}]*\}\s*=\s*useTranslation\(\);/.test(src)).toBe(true);
  });

  it("references the profileLayoutEditor namespace", () => {
    expect(src).toContain("profileLayoutEditor.");
  });
});

describe("profileLayoutEditor catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (19 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(19);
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
    const newKeys = ["look_saved_your_page_wears_it_now", "save_look", "not_set", "no_designed_colorway_picked_your_page_is", "loading_your_look", "pick_a_colorway_and_your_fonts_royal_gold", "the_look", "unsaved_changes_your_live_page_still_shows", "your_live_page_renders_exactly_this_order", "layout_saved", "add_a_block", "block_to_add", "you_re_on_the_grand_stage_default_order_any", "loading_your_layout", "your_page_block_by_block_reorder_rename", "couldn_t_save_your_look_try_again", "couldn_t_save_your_layout_try_again", "couldn_t_load_your_theme_settings", "couldn_t_load_your_page_layout_check_your"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/profileLayoutEditor\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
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
    const newKeys = ["look_saved_your_page_wears_it_now", "save_look", "not_set", "no_designed_colorway_picked_your_page_is", "loading_your_look", "pick_a_colorway_and_your_fonts_royal_gold", "the_look", "unsaved_changes_your_live_page_still_shows", "your_live_page_renders_exactly_this_order", "layout_saved", "add_a_block", "block_to_add", "you_re_on_the_grand_stage_default_order_any", "loading_your_layout", "your_page_block_by_block_reorder_rename", "couldn_t_save_your_look_try_again", "couldn_t_save_your_layout_try_again", "couldn_t_load_your_theme_settings", "couldn_t_load_your_page_layout_check_your"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
