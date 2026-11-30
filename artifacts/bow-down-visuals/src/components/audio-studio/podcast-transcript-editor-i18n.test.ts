/**
 * W9-C11 podcastTranscriptEditor i18n — Wave 9 C-World keying.
 * en source; non-en byte-identical English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const SRC = read("./PodcastTranscriptEditor.tsx");

describe("W9-C11 podcastTranscriptEditor i18n", () => {
  describe("wave9.podcastTranscriptEditor", () => {
    const NS_WAVE9_PODCASTTRANSCRIPTEDITOR = "wave9.podcastTranscriptEditor";
    const getNs = (cat: Record<string, unknown>) => {
      let cur: unknown = cat;
      for (const part of "wave9.podcastTranscriptEditor".split(".")) cur = (cur as Record<string, unknown>)?.[part];
      return cur ?? {};
    };
    const cats: Record<string, Record<string, string>> = {};
    for (const loc of LOCALES) cats[loc] = flat(getNs(JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>), NS_WAVE9_PODCASTTRANSCRIPTEDITOR);

    it("has exactly the expected key count in en", () => {
      expect(Object.keys(cats.en!).length).toBe(36);
    });

    it("all 10 catalogs carry the namespace with exact key parity", () => {
      const enKeys = Object.keys(cats.en!).sort();
      for (const loc of LOCALES) expect(Object.keys(cats[loc]!).sort(), loc).toEqual(enKeys);
    });

    it("non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
      for (const loc of LOCALES.slice(1))
        for (const k of Object.keys(cats.en!)) expect(cats[loc]![k], `${loc}: ${k}`).toBe(cats.en![k]);
    });

    it("every key is referenced from the component source", () => {
      const refs = new Set([...SRC.matchAll(/wave9\.podcastTranscriptEditor\.([A-Za-z0-9]+)/g)].map((m) => `${NS_WAVE9_PODCASTTRANSCRIPTEDITOR}.${m[1]}`));
      expect([...refs].sort()).toEqual(Object.keys(cats.en!).sort());
    });
  });
});
