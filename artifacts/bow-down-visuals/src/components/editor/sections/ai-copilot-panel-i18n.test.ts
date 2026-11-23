/**
 * AICopilotPanel i18n keying (Stack-50 Wave 7, W7-C01).
 * Per-section namespace aiCopilotPanel.* across all 10 catalogs (en source;
 * 9 non-en byte-identical English-verbatim UNREVIEWED — no agent
 * translation). Heuristic templates keyed via module-level i18n.t (LipSync precedent); severity labels via labelKey. The jarring-cut API flag now matches the keyed title prefix instead of the English word 'Jarring' (behavior identical in en, correct in every locale).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./AICopilotPanel.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { aiCopilotPanel?: unknown }; CATS[loc] = flatten(cat.aiCopilotPanel ?? {}); }
describe("AICopilotPanel is wired to the aiCopilotPanel namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });
  it("module-level heuristics key through i18n.t (LipSync precedent)", () => {
    expect(src).toContain('import i18n from "@/lib/i18n";');
    expect(src).toContain('i18n.t("aiCopilotPanel.hJarringTitle"');
    expect(src).toContain('labelKey: "aiCopilotPanel.sevFix"');
  });
  it("the jarring-cut flag matches the keyed title prefix, not the English word", () => {
    expect(src).not.toContain('startsWith("Jarring")');
    expect(src).toContain('startsWith(t("aiCopilotPanel.hJarringTitle", { n: "" }).trim())');
  });
  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="AI Copilot"', '"No captions on this video"', ">Re-scan timeline", 'aria-label="Dismiss suggestion"']) expect(src.includes(literal), literal).toBe(false);
  });
  it("money string verbatim, figure untouched", () => {
    expect(CATS.en!["analyzeBtn"]).toBe("Analyze · {{cost}} VB");
  });

});
describe("aiCopilotPanel catalog parity", () => {
  it("en carries the full namespace (49 keys)", () => { expect(Object.keys(CATS.en!).length).toBe(49); });
  it("every catalog same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) { expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys); for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]); }
  });
  it("every literal key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/aiCopilotPanel\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(49);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
  it("no plural-suffixed families", () => { for (const k of Object.keys(CATS.en!)) expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false); });
});
