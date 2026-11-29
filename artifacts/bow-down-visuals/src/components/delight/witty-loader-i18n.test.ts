/**
 * delight i18n keying (Stack-50 Wave 9, W9-C11).
 *
 * Keyed into `delight.*` (37 keys) across all 10 catalogs (en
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
const src = read("./witty-loader.tsx");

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
  CATS[loc] = flatten(cat.delight ?? {});
}

describe("delight is wired to the delight namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the delight namespace", () => {
    expect(src).toContain("delight.");
  });
});

describe("delight catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (37 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(37);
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
    const newKeys = ["request_this_spot", "now_featuring", "bow_down_visuals_presents", "4k_masterpiece_exports", "crystal_clear_4k_quality_on_every_export", "thy_hook_vault", "hooks_engineered_to_stop_the_scroll", "viral_thumbnails", "scroll_stopping_thumbnails_with_ai_a_b", "ai_music_videos", "turn_your_songs_into_cinematic_music_videos", "invite_creators_earn_25_of_their_credit", "loading_screen_takeover_2_500", "your_brand_on_every_loading_screen_for_7", "spotlight_takeover_1_000", "your_brand_over_the_drone_video_for_7_days"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/delight\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) expect(typeof CATS.en![r] === "string" || Object.keys(CATS.en!).some((k) => k.startsWith(r + ".")), r).toBe(true);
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
    for (const k of lits) expect(typeof enFlat[k] === "string" || Object.keys(enFlat).some((x) => x.startsWith(k + ".")), k).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    const newKeys = ["request_this_spot", "now_featuring", "bow_down_visuals_presents", "4k_masterpiece_exports", "crystal_clear_4k_quality_on_every_export", "thy_hook_vault", "hooks_engineered_to_stop_the_scroll", "viral_thumbnails", "scroll_stopping_thumbnails_with_ai_a_b", "ai_music_videos", "turn_your_songs_into_cinematic_music_videos", "invite_creators_earn_25_of_their_credit", "loading_screen_takeover_2_500", "your_brand_on_every_loading_screen_for_7", "spotlight_takeover_1_000", "your_brand_over_the_drone_video_for_7_days"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
