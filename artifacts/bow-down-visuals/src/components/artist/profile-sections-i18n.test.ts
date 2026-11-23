/**
 * profile-sections i18n keying (Stack-50 Wave 8, W8-C11).
 *
 * The shared artist profile section renderer mixed member-facing copy
 * with member-authored content. KEYED into `artistProfileSections.*`
 * (74 keys; en source; the 9 non-en catalogs carry the English text
 * verbatim, UNREVIEWED, per the house pattern — no agent translation):
 * stories chrome, the featured-media hero (vertical labels, tap-to-play
 * and open-page lines, play/pause), media rows, series season labels,
 * schedule/live states, media-kit stat labels, merch and events cards,
 * the shout wall (guest pitch, composer, moderation badges and owner
 * actions, load-error state), profile actions (follow counts, tip jar,
 * share) and the preview empty-section coaching hints.
 * NOT KEYED (data, not copy): member-authored content (bios, posts,
 * shout bodies, titles), HELD_COPY/HIDDEN_COPY (the comment-controls
 * lib seam), the share payload title (outbound content), prices and
 * rates (member-set data), and section titles (creator-set data).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring
 * in source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./profile-sections.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { artistProfileSections?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.artistProfileSections ?? {};
}

describe("profile-sections is wired to the artistProfileSections namespace", () => {
  it("imports useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain('t("artistProfileSections.wallPlaceholder")');
    expect(src).toContain('t("artistProfileSections.signInToFollow"');
  });

  it("no bare hardcoded copy remains from the keyed member surface (spot pins)", () => {
    for (const literal of [
      '"Featured Episode"',
      '"Tap to play my featured "',
      ">Full shop<",
      'cta="Visit the shop"',
      '"Sign in to shout"',
      'placeholder="Leave some love on the wall…"',
      '"Powered by Bow Down Visuals"',
      'text="No drops yet',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });

  it("member-authored content and the share payload stay unkeyed (spot pins)", () => {
    expect(src).toContain("`${profile.display_name} — Bow Down Visuals`");
    expect(src).toContain("HELD_COPY");
    expect(src).toContain("HIDDEN_COPY");
  });
});

describe("artistProfileSections catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (74 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(74);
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

  it("every literal artistProfileSections key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/artistProfileSections\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(74);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
