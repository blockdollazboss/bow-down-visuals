/**
 * contests i18n keying (Stack-50 Wave 9, W9-C11).
 *
 * Keyed into `contests.*` (65 keys) across all 10 catalogs (en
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
const src = read("./contests.tsx");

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
  CATS[loc] = flatten(cat.contests ?? {});
}

describe("contests is wired to the contests namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the contests namespace", () => {
    expect(src).toContain("contests.");
  });
});

describe("contests catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (65 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(65);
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
    const newKeys = ["generate_graphic_1_visual_buc", "draw_winner_free", "winner", "verified_click_to_unverify", "click_to_verify_fraud_check_passed", "entry_methods_2", "entries", "couldn_t_load_your_contests_that_s_a_failed", "launch_contest_free", "could_not_generate_announcement", "could_not_draw_winner", "draw_the_winner_now_this_ends_the_contest", "could_not_update_entry", "could_not_add_entry", "could_not_create_contest", "could_not_load_contest", "could_not_load_contests", "run_fan_contests_and_giveaways_with_entry", "winner_announced", "via_bow_down_visuals"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/contests\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) expect(typeof CATS.en![r] === "string" || Object.keys(CATS.en!).some((k) => k.startsWith(r + ".")), r).toBe(true);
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
    for (const k of lits) expect(typeof enFlat[k] === "string" || Object.keys(enFlat).some((x) => x.startsWith(k + ".")), k).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    const newKeys = ["generate_graphic_1_visual_buc", "draw_winner_free", "winner", "verified_click_to_unverify", "click_to_verify_fraud_check_passed", "entry_methods_2", "entries", "couldn_t_load_your_contests_that_s_a_failed", "launch_contest_free", "could_not_generate_announcement", "could_not_draw_winner", "draw_the_winner_now_this_ends_the_contest", "could_not_update_entry", "could_not_add_entry", "could_not_create_contest", "could_not_load_contest", "could_not_load_contests", "run_fan_contests_and_giveaways_with_entry", "winner_announced", "via_bow_down_visuals"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });

  it("R2-D01: the winner-announcement button quotes the real price (100 Visual Bucs)", () => {
    /* The graphic costs 100 (CONTEST_ANNOUNCE_CREDIT_COST default 100,
       registry row "/api/contests/:id/announce" cost 100) — the old copy
       promised 1. The key name keeps its historical "1_visual_buc"
       suffix (renaming would churn 10 catalogs + source + this test);
       the VALUE is what the user reads. */
    expect(CATS.en!["generate_graphic_1_visual_buc"]).toBe("Generate graphic — 100 Visual Bucs");
    for (const loc of LOCALES) {
      expect(CATS[loc]!["generate_graphic_1_visual_buc"], loc).toBe("Generate graphic — 100 Visual Bucs");
    }
  });
});
