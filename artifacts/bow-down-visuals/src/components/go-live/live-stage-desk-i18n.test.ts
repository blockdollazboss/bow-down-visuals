/**
 * LiveStageDesk i18n keying (Stack-50 Wave 9, W9-C01).
 * Per-surface namespace liveStageDesk.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy likewise verbatim in every catalog).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./LiveStageDesk.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["liveStageDesk"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }
describe("LiveStageDesk is wired to the liveStageDesk namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["No proposals for this stream yet — they land when the stream's recording does, picked from its own chat spikes, tips, and crowd peaks.", "The replay is listed as a course (draft) in your shop — set its price and publish when you're ready.", "When the session's recording lands, the replay is listed as a course (draft) here automatically.", "Those settings didn't save — check the link rules (keyword, label, and a full http(s) link).", "Best-3 house picks from the stream's own chat, tips, and crowd — you approve every cut.", "No tickets sold yet — every buyer lands on this roster automatically."]) expect(src.includes(literal), literal).toBe(false);
  });
});
describe("liveStageDesk catalog parity", () => {
  it("en carries the full namespace (50 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(50); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/liveStageDesk\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(50);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
