/**
 * SourcesPanel i18n keying (Stack-50 Wave 9, W9-C01).
 * Per-surface namespace sourcesPanel.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy likewise verbatim in every catalog).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./SourcesPanel.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["sourcesPanel"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }
describe("SourcesPanel is wired to the sourcesPanel namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["This tile shows the guest's live backstage feed and their voice joins the program mix. Guests are managed — invited, promoted, removed — in Guests & backstage below the studio; taking a guest off stage removes their tile from every scene.", "Your camera is only used to move the character — it's never shown on the stream. Face mode needs the camera started; with no camera, your voice moves the character, and with neither it breathes and blinks on its own.", "Plays a media file straight from its URL — a video clip, a GIF, an image. Page links and embeds can't run in the studio; if a URL won't load as media, the source says so on the canvas.", "Green screen mode keys the raw camera — point it at a green backdrop and tune Similarity until the backdrop disappears, then Smoothness to soften the edge.", "Renders live stream data on Program. With no data yet it stays invisible on the feed — the Widgets panel below the chat shows the real numbers.", "The browser asks which screen or window to share. If you share a tab or window with sound, its audio joins the mixer."]) expect(src.includes(literal), literal).toBe(false);
  });
});
describe("sourcesPanel catalog parity", () => {
  it("en carries the full namespace (73 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(73); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/sourcesPanel\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(73);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
