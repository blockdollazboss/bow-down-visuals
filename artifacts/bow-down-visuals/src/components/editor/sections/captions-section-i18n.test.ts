/**
 * CaptionsSection i18n keying (Stack-50 Wave 5, C5-05; Wave 6, C6-01/C6-02).
 *
 * The editor's caption desk was 2,346 lines of hardcoded English with no
 * catalog namespace. It is now keyed into `captionsSection.*` across all
 * 10 catalogs (en source; the 9 non-en catalogs carry the English text
 * verbatim, UNREVIEWED, per the house pattern — no agent translation).
 * Wave 6 keyed the shared lib defs that render inside the section too:
 * CAPTION_MODE_DEFS / CAPTION_STYLE_PRESET_DEFS / CAPTION_ANIMATIONS carry
 * labelKey/descKey/nameKey fields (rendered via t(...) at the render
 * sites, including the CaptionTemplatesSection applies-as line), the
 * animation id `none` reuses the existing `captionsSection.none` key, and
 * CAPTION_FONT_SIZES / FONT_VIBES are keyed DISPLAY-ONLY (their strings
 * are stored values / filter keys and stay English in storage forever;
 * only the rendered label maps value -> key). The def families are
 * nested objects in the catalog, so counts below are LEAF counts.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./CaptionsSection.tsx");
const templatesSrc = read("./CaptionTemplatesSection.tsx");
const settingsSrc = read("../../../lib/editor-settings.ts");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { captionsSection?: Record<string, unknown> };
/** Flatten a (possibly nested) catalog section into dotted leaf keys. */
function leaves(obj: Record<string, unknown>, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const q = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") leaves(v as Record<string, unknown>, q, out);
    else out[q] = v as string;
  }
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = leaves(cat.captionsSection ?? {});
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
  it("en carries the full namespace (282 leaf keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(290);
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

  it("every literal captionsSection key across the render + def sources resolves in en", () => {
    // Full dotted leaf refs: flat keys in the components plus the def
    // labelKey/descKey/nameKey strings in editor-settings.ts and the
    // display-only font-size / font-vibe key maps in CaptionsSection.
    const all = [src, templatesSrc, settingsSrc].join("\n");
    const refs = new Set([...all.matchAll(/captionsSection\.([A-Za-z0-9]+(?:\.[A-Za-z0-9-]+)*)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(290);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("the Wave 6 def families are pinned: modes / presets / animations / font sizes / font vibes", () => {
    expect(CATS.en!["modes.auto.label"]).toBe("Auto from Lyrics");
    expect(CATS.en!["modes.best-bar.description"]).toBe("Burn one standout bar as a text overlay");
    expect(CATS.en!["presets.karaoke-word.name"]).toBe("Word Karaoke");
    expect(CATS.en!["presets.clean-white.description"]).toBe("Bold white · black outline · light shadow");
    expect(CATS.en!["animations.slide-up.label"]).toBe("Slide Up");
    // animation id `none` deliberately reuses the pre-existing flat key.
    expect(settingsSrc).toContain('labelKey: "captionsSection.none"');
    expect(CATS.en!["animations.none"]).toBeUndefined();
    expect(src).toContain("t(m.labelKey)");
    expect(src).toContain("t(p.nameKey)");
    expect(src).toContain("t(a.labelKey)");
    expect(templatesSrc).toContain("t(presetDef.nameKey)");
    expect(templatesSrc).toContain("t(animDef.labelKey)");
    // C6-02 display-only: stored values stay English, rendered labels keyed.
    expect(CATS.en!["fontSizes.small"]).toBe("Small");
    expect(CATS.en!["fontSizes.xl"]).toBe("XL");
    expect(CATS.en!["fontVibes.street"]).toBe("Street");
    expect(CATS.en!["fontVibes.luxury"]).toBe("Luxury");
    expect(src).toContain("t(CAPTION_FONT_SIZE_KEYS[s])");
    expect(src).toContain("t(FONT_VIBE_KEYS[vibe])");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
    expect(src).toContain('"captionsSection.generatedSavedOther" : "captionsSection.generatedSavedOne"');
    expect(src).toContain('"captionsSection.aiSyncNeedsReviewOther" : "captionsSection.aiSyncNeedsReviewOne"');
  });
});
