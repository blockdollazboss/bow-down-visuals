/**
 * MusicStudio i18n keying (Stack-50 Wave 9, W9-C03).
 * Per-surface namespace musicStudio.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy likewise verbatim in every catalog).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./MusicStudio.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["musicStudio"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }
describe("MusicStudio is wired to the musicStudio namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["Library (Manual DAW) and Lip Sync are Advanced-mode tools — switch the editor to Advanced in the top bar to use them. Your tracks and mix settings stay exactly as you left them.", "Your song audio runs through Timeline Preview and is embedded in the final export. Set the song first, then generate captions so timing lines up.", "Upload & stem mixing live in the Manual DAW — an Advanced-mode tool. Switch the editor to Advanced in the top bar to use it.", "Step sequencer, 808 bass, mixer — send it straight back here", "Press Play on the top master player", "Bow Down Visuals · Music Studio"]) expect(src.includes(literal), literal).toBe(false);
  });
});
describe("musicStudio catalog parity", () => {
  it("en carries the full namespace (32 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(32); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/musicStudio\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(32);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
