import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * W8-C14 — NicheAnalyzerPanel keying.
 *
 * The coach niche panel's chrome lives under nicheAnalyzerPanel.* — en
 * source of truth, the other nine catalogs carry the English text
 * verbatim (unreviewed). The price notes (150 / 75 Visual Bucs) are
 * money copy and stay en-verbatim in every catalog. Platform/experience
 * option labels are display-keyed by their stored ids. Excluded by the
 * house pattern: the AI analysis content itself (member content), the
 * stored Action Tracker titles built from roadmap weeks (payload), the
 * spend-confirm overrideFeature label, and server verdict values.
 */
const appRoot = resolve(__dirname, "..", "..", "..");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function loadCatalog(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(appRoot, "src/locales", `${lang}.json`), "utf8"));
}

const enNs = (loadCatalog("en") as Record<string, Record<string, string>>).nicheAnalyzerPanel;
const source = readFileSync(resolve(appRoot, "src/components/coach/NicheAnalyzerPanel.tsx"), "utf8");

describe("nicheAnalyzerPanel namespace — catalog parity", () => {
  it("exists in en with string values", () => {
    expect(enNs).toBeTruthy();
    for (const v of Object.values(enNs)) expect(typeof v).toBe("string");
  });

  it("all 10 catalogs carry the identical nicheAnalyzerPanel key set", () => {
    const enKeys = Object.keys(enNs).sort();
    for (const lang of LANGS) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).nicheAnalyzerPanel;
      expect(ns, lang).toBeTruthy();
      expect(Object.keys(ns).sort(), lang).toEqual(enKeys);
    }
  });

  it("non-en catalogs carry the English text verbatim (unreviewed)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).nicheAnalyzerPanel;
      for (const [k, v] of Object.entries(enNs)) {
        expect(ns[k], `${lang}.${k}`).toBe(v);
      }
    }
  });

  it("no _one/_other plural families (call sites select the full key)", () => {
    for (const k of Object.keys(enNs)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});

describe("NicheAnalyzerPanel.tsx — copy is keyed", () => {
  it("every literal nicheAnalyzerPanel key referenced in source exists in the catalog", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/nicheAnalyzerPanel\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    for (const r of refs) expect(enNs, r).toHaveProperty(r);
  });

  it("every catalog key is referenced in source (no orphans)", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/nicheAnalyzerPanel\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    expect([...refs].sort()).toEqual(Object.keys(enNs).sort());
  });

  it("the analyze flow and money notes are keyed, not literal", () => {
    expect(source).toContain('t("nicheAnalyzerPanel.analyzeBtn")');
    expect(source).toContain('t("nicheAnalyzerPanel.priceNote")');
    expect(source).not.toContain('"Analyze My Niche"');
    expect(source).not.toContain(">150 Visual Bucs per analysis<");
  });
});
