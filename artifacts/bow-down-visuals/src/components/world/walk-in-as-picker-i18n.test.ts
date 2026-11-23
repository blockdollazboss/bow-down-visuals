/**
 * WalkInAsPicker i18n keying (Stack-50 Wave 8, W8-C12).
 *
 * The "Walk in as" picker on the world page mixed member-facing copy
 * with vault data. KEYED into `walkInAsPicker.*` (71 keys; en source;
 * the 9 non-en catalogs carry the English text verbatim, UNREVIEWED,
 * per the house pattern — no agent translation): the prompt and
 * heading, guard tiles, load states, the appearance field labels and
 * placeholders (via labelKey/placeholderKey on the field defs, the
 * W7 pattern), the create strip, the manage strip (rename / remove
 * confirm / restyle) and every member-facing error fallback.
 * NOT KEYED (data, not copy): character names and member-entered
 * appearance values, CHARACTER_THEMES names (stored theme data),
 * testids, and the assembled character-description payload (stored
 * data, built host-side).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring
 * in source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./WalkInAsPicker.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { walkInAsPicker?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.walkInAsPicker ?? {};
}

describe("WalkInAsPicker is wired to the walkInAsPicker namespace", () => {
  it("imports and calls useTranslation in both components", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src.match(/const \{ t \} = useTranslation\(\);/g)?.length).toBe(2);
  });

  it("no bare hardcoded copy remains from the keyed member surface (spot pins)", () => {
    for (const literal of [
      ">Walk in as<",
      '"Palace Guard"',
      "The house default",
      "Loading your characters…",
      'label: "Portrait image URL"',
      'placeholder: "Who are they?"',
      '"Restyle — portrait, look, theme"',
      '"Yes, remove"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });

  it("appearance field defs carry keys, not literals", () => {
    expect(src).toContain('labelKey: "walkInAsPicker.fieldGenreLabel"');
    expect(src).toContain("placeholder={t(f.placeholderKey)}");
  });
});

describe("walkInAsPicker catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (71 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(71);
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

  it("every literal walkInAsPicker key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/walkInAsPicker\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(71);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
