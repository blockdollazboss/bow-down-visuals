/**
 * party page i18n keying (Stack-50 Wave 8, W8-C10).
 *
 * The Party Games page mixed member-facing copy with protocol data.
 * KEYED into `partyPage.*` (95 keys; en source; the 9 non-en catalogs
 * carry the English text verbatim, UNREVIEWED, per the house pattern —
 * no agent translation): game cards (titleKey/taglineKey defs),
 * category labels (label-key defs), the lobby (record chips, create /
 * join flows, open lobbies, the palace leaderboard), and the room
 * (table, status overlays, lobby / pick / question / reveal phases,
 * standings rail, podium, duel stage). Count lines select their full
 * key literally (matchOne/matchOther etc.), never plural families.
 * NOT KEYED (data, not copy): room codes and their format placeholder,
 * player names, question prompts and choices (server content), scores,
 * the document title/meta (head data), and server error text rendered
 * as-is (client.lastError).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring
 * in source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./party.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { partyPage?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.partyPage ?? {};
}

describe("party page is wired to the partyPage namespace", () => {
  it("imports useTranslation and keys the game/category defs", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain('titleKey: "partyPage.gameTriviaTitle"');
    expect(src).toContain('music: "partyPage.categoryMusic"');
    expect(src).toContain("t(CATEGORY_LABEL_KEY[cat])");
  });

  it("no bare hardcoded copy remains from the keyed member surface (spot pins)", () => {
    for (const literal of [
      '"Party Trivia"',
      '"Court Battle"',
      ">Palace leaderboard<",
      '"Take a seat"',
      '"The crown is yours"',
      '"Waiting for players…"',
      '"Back to the lobby"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });

  it("room-code format and server content stay unkeyed (spot pins)", () => {
    expect(src).toContain('placeholder="ABC234"');
    expect(src).toContain("{client.question.prompt}");
    expect(src).toContain("{client.lastError}");
  });
});

describe("partyPage catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (95 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(95);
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

  it("every literal partyPage key in the page resolves in en", () => {
    const refs = new Set([...src.matchAll(/partyPage\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(95);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
