/**
 * LanesPanel i18n keying (Stack-50 Wave 7, W7-C01).
 * Per-section namespace lanesPanel.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation). Lane names render from lib/settings data (stored) and stay raw; the 'New overlay' default is stored project data — both deliberate non-goals. Adjustment slider words key by setting key via ADJ_LABEL_KEYS.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./LanesPanel.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { lanesPanel?: unknown }; CATS[loc] = flatten(cat.lanesPanel ?? {}); }
describe("LanesPanel is wired to the lanesPanel namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("TimeFields and the adjustment labels key through t()", () => {
    expect(src).toContain('aria-label={t("lanesPanel.startAria")}');
    expect(src).toContain('contrast: "lanesPanel.adj_contrast"');
    expect(src).toContain("t(ADJ_LABEL_KEYS[key]!)");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="Timeline Lanes"', 'aria-label="Overlay text"', ">Captions lane<", 'title="Split at midpoint"']) expect(src.includes(literal), literal).toBe(false);
  });
  it("stored data stays English: lane names render raw and the new-overlay default is data", () => {
    expect(src).toContain("{lane.name}");
    expect(src).toContain('content: "New overlay"');
  });

});
describe("lanesPanel catalog parity", () => {
  it("en carries the full namespace (30 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(30); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/lanesPanel\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(30);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
