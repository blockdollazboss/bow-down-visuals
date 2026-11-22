/**
 * StudioEditorSection i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The section was hardcoded English with no catalog namespace. It is
 * now keyed into `studioEditorSection.*` across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation).
 * Validation/readiness/debug row labels ride label-key tuples
 * rendered t(k), the AutoAiEditSection rows precedent.
 * TIMELINE_LOCKED_MESSAGE stays in lib/timeline-lock.ts (a shared lib
 * string, not this section's copy).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./StudioEditorSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { studioEditorSection?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.studioEditorSection ?? {};
}

describe("StudioEditorSection is wired to the studioEditorSection namespace", () => {
  it("imports and calls useTranslation in all three components", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src.match(/const \{ t \} = useTranslation\(\);/g)?.length).toBe(3);
  });

  it("reuses the literally identical common.copied string instead of duplicating it", () => {
    expect(src).toContain('t("common.copied")');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      ">Bow Down Studio Editor",
      '"Unknown error"',
      "Clip URL Repair</p>",
      "Master Player Stable</p>",
      "`Missing video URL: Clip #",
      'aria-label="Clear selection"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("studioEditorSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (127 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(127);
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

  it("every literal studioEditorSection key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/studioEditorSection\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(127);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
