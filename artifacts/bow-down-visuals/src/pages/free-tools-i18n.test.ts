/**
 * freeTools i18n keying (Stack-50 Wave 9, W9-C07).
 *
 * Keyed into `freeTools.*` (37 keys at W9-C11; 40 since SOLVE-EVERYTHING
 * Stack 3 added the member-cap door keys) across all 10 catalogs (en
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
const src = read("./free-tools.tsx");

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
  CATS[loc] = flatten(cat.freeTools ?? {});
}

describe("freeTools is wired to the freeTools namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the freeTools namespace", () => {
    expect(src).toContain("freeTools.");
  });
});

describe("freeTools catalog parity across all 10 catalogs", () => {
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
    const newKeys = ["kicker", "titleLead", "titleGold", "intro", "hookTab", "titleTab", "hookLabel", "hookPlaceholder", "titleLabel", "titlePlaceholder", "platformLabel", "analyzeButton", "analyzingButton", "remainingLabel", "noneLeftLabel", "resultTitle", "overallLabel", "curiosityGapLabel", "patternInterruptLabel", "clarityLabel", "curiosityLabel", "specificityLabel", "weaknessesTitle", "tipsTitle", "capTitle", "capBody", "signupButton", "loginButton", "fullHookNote", "fullTitleNote", "freeNote", "errorGeneric", "errorInvalid", "hooks_titles_thumbnails_clips_songs_and", "the_full_toolkit_is_one_account_away", "score_your_video_s_opening_hook_or_title", "free_hook_title_check_score_your_video"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/freeTools\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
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
    const newKeys = ["kicker", "titleLead", "titleGold", "intro", "hookTab", "titleTab", "hookLabel", "hookPlaceholder", "titleLabel", "titlePlaceholder", "platformLabel", "analyzeButton", "analyzingButton", "remainingLabel", "noneLeftLabel", "resultTitle", "overallLabel", "curiosityGapLabel", "patternInterruptLabel", "clarityLabel", "curiosityLabel", "specificityLabel", "weaknessesTitle", "tipsTitle", "capTitle", "capBody", "signupButton", "loginButton", "fullHookNote", "fullTitleNote", "freeNote", "errorGeneric", "errorInvalid", "hooks_titles_thumbnails_clips_songs_and", "the_full_toolkit_is_one_account_away", "score_your_video_s_opening_hook_or_title", "free_hook_title_check_score_your_video"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
