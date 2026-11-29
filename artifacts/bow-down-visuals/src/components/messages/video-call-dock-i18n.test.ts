/**
 * VideoCallDock i18n keying (Stack-50 Wave 9, W9-C02).
 * Per-surface namespace videoCallDock.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation; money-bearing copy likewise verbatim in every catalog).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./VideoCallDock.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["videoCallDock"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }
describe("VideoCallDock is wired to the videoCallDock namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ["Video calls open once you're both in each other's inbox — a message request has to be accepted first.", "The call couldn't connect — camera or mic permission is needed for video calls.", "Incoming video call — answering turns your camera and mic on.", "Video is peer-to-peer — nothing is recorded or stored.", "The call ended — this conversation is blocked.", "Couldn't switch cameras on this device."]) expect(src.includes(literal), literal).toBe(false);
  });
});
describe("videoCallDock catalog parity", () => {
  it("en carries the full namespace (29 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(29); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/videoCallDock\.([A-Za-z0-9._]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(29);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
