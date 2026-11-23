/**
 * Publish page i18n keying (Stack-50 Wave 8, W8-C03).
 * Per-surface namespace publish.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy — the 200 Visual Bucs artwork lines —
 * likewise verbatim in every catalog). Vertical + genre pickers are
 * display-keyed by their stored values, which stay English.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./publish.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as { publish?: unknown }; CATS[loc] = flatten(cat.publish ?? {}); }
describe("Publish is wired to the publish namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["\"Give your content a title.\"", "\"Draft saved\"", "title=\"Publish\"", "\"Artwork generated\""]) expect(src.includes(literal), literal).toBe(false);
  });
  it("vertical + genre pickers are display-keyed by stored value", () => {
    expect(src).toContain('labelKey: "publish.verticalMusicLabel"');
    expect(src).toContain('"Hip-Hop": "publish.genreHipHop"');
    expect(src).toContain("{GENRES.map((g) => <option key={g} value={g}>{t(GENRE_LABEL_KEYS[g] ?? g)}</option>)}");
  });
  it("stored data / payload defaults stay English (deliberate non-goals render raw)", () => {
    for (const literal of ["const GENRES = [\"Hip-Hop\"", "text: `Check out \"${publishedItem.title}\" on my Bow Down Visuals profile`", "style: \"luxury-gold\""]) expect(src.includes(literal), literal).toBe(true);
  });
});
describe("publish catalog parity", () => {
  it("en carries the full namespace (198 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(198); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the page resolves in en", () => {
    const refs = new Set([...src.matchAll(/publish\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(198);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
