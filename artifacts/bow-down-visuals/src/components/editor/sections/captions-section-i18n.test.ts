/**
 * CaptionsSection i18n keying (Stack-50 Wave 5, C5-05).
 *
 * The editor's caption desk was 2,346 lines of hardcoded English with no
 * catalog namespace. It is now keyed into `captionsSection.*` across all
 * 10 catalogs (en source; the 9 non-en catalogs carry the English text
 * verbatim, UNREVIEWED, per the house pattern — no agent translation).
 * Shared data defs that render inside the section but live in lib files
 * (CAPTION_MODE_DEFS, CAPTION_STYLE_PRESET_DEFS, CAPTION_ANIMATIONS,
 * FONT_VIBES, CAPTION_FONT_SIZES) are a separate classification and are
 * NOT pinned here.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./CaptionsSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { captionsSection?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.captionsSection ?? {};
}

describe("CaptionsSection is wired to the captionsSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("reuses the two literally identical captionStyler strings instead of duplicating them", () => {
    expect(src).toContain('t("captionStyler.positionLabel")');
    expect(src).toContain('t("captionStyler.statusWorking")');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      ">Caption split style</p>",
      "Shift All Captions",
      ">Caption Timing Health</p>",
      "Rebuild Synced Captions From Vocals\"",
      'aria-label="Delete caption line"',
      'aria-label="Show Caption Safe Area"',
      "No timestamped segments returned.",
      "Existing captions were not overwritten.",
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("captionsSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (230 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(230);
  });

  it("every catalog carries the same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
      }
    }
  });

  it("every literal captionsSection key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/captionsSection\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(230);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
    expect(src).toContain('"captionsSection.generatedSavedOther" : "captionsSection.generatedSavedOne"');
    expect(src).toContain('"captionsSection.aiSyncNeedsReviewOther" : "captionsSection.aiSyncNeedsReviewOne"');
  });
});
