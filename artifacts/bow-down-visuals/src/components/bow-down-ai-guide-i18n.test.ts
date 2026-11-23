import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * W8-C14 — BowDownAIGuide keying.
 *
 * The floating playlist widget's chrome (playlist tracks, theme-song
 * row, panel header, drag/peek affordances) lives under bowDownAiGuide.*
 * — en source of truth, the other nine catalogs carry the English text
 * verbatim (unreviewed). Excluded by the house pattern: the 8 snap-
 * position notation labels (SNAP_LABELS), CSS gradient/keyframe data,
 * track names (member content), and internal error throws that are
 * never rendered.
 */
const appRoot = resolve(__dirname, "..", "..");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function loadCatalog(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(appRoot, "src/locales", `${lang}.json`), "utf8"));
}

const enNs = (loadCatalog("en") as Record<string, Record<string, string>>).bowDownAiGuide;
const source = readFileSync(resolve(appRoot, "src/components/BowDownAIGuide.tsx"), "utf8");

describe("bowDownAiGuide namespace — catalog parity", () => {
  it("exists in en with string values", () => {
    expect(enNs).toBeTruthy();
    for (const v of Object.values(enNs)) expect(typeof v).toBe("string");
  });

  it("all 10 catalogs carry the identical bowDownAiGuide key set", () => {
    const enKeys = Object.keys(enNs).sort();
    for (const lang of LANGS) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).bowDownAiGuide;
      expect(ns, lang).toBeTruthy();
      expect(Object.keys(ns).sort(), lang).toEqual(enKeys);
    }
  });

  it("non-en catalogs carry the English text verbatim (unreviewed)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).bowDownAiGuide;
      for (const [k, v] of Object.entries(enNs)) {
        expect(ns[k], `${lang}.${k}`).toBe(v);
      }
    }
  });
});

describe("BowDownAIGuide.tsx — chrome is keyed", () => {
  it("every literal bowDownAiGuide key referenced in source exists in the catalog", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/bowDownAiGuide\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    for (const r of refs) expect(enNs, r).toHaveProperty(r);
  });

  it("every catalog key is referenced in source (no orphans)", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/bowDownAiGuide\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    expect([...refs].sort()).toEqual(Object.keys(enNs).sort());
  });

  it("the player chrome is keyed, not literal", () => {
    expect(source).toContain('t("bowDownAiGuide.themeSongHeading")');
    expect(source).toContain('t("bowDownAiGuide.openPlaylistAria")');
    expect(source).not.toContain('aria-label="Open Bow Down Playlist"');
    expect(source).not.toContain('aria-label="Upload a song"');
  });
});
