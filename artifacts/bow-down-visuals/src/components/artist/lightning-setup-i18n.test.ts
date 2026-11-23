import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * W8-C14 — lightning-setup keying.
 *
 * The signup-to-live wizard's copy lives under lightningSetup.* — en
 * source of truth, the other nine catalogs carry the English text
 * verbatim (unreviewed). The AI-design button is money copy (400 Visual
 * Bucs) and stays en-verbatim in every catalog. Excluded by the house
 * pattern: the embed snippet and share payload (member's own site
 * markup), the AI-designer payload's displayName fallback, VERTICALS
 * lane labels (lib data, interpolated as-is), and server-returned slug
 * errors rendered as-is.
 */
const appRoot = resolve(__dirname, "..", "..", "..");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function loadCatalog(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(appRoot, "src/locales", `${lang}.json`), "utf8"));
}

const enNs = (loadCatalog("en") as Record<string, Record<string, string>>).lightningSetup;
const source = readFileSync(resolve(appRoot, "src/components/artist/lightning-setup.tsx"), "utf8");

describe("lightningSetup namespace — catalog parity", () => {
  it("exists in en with string values", () => {
    expect(enNs).toBeTruthy();
    for (const v of Object.values(enNs)) expect(typeof v).toBe("string");
  });

  it("all 10 catalogs carry the identical lightningSetup key set", () => {
    const enKeys = Object.keys(enNs).sort();
    for (const lang of LANGS) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).lightningSetup;
      expect(ns, lang).toBeTruthy();
      expect(Object.keys(ns).sort(), lang).toEqual(enKeys);
    }
  });

  it("non-en catalogs carry the English text verbatim (unreviewed)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).lightningSetup;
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

describe("lightning-setup.tsx — copy is keyed", () => {
  it("every literal lightningSetup key referenced in source exists in the catalog", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/lightningSetup\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    for (const r of refs) expect(enNs, r).toHaveProperty(r);
  });

  it("every catalog key is referenced in source (no orphans)", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/lightningSetup\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    expect([...refs].sort()).toEqual(Object.keys(enNs).sort());
  });

  it("the step copy and money button are keyed, not literal", () => {
    expect(source).toContain('t("lightningSetup.step0Heading")');
    expect(source).toContain('t("lightningSetup.designBtn")');
    expect(source).not.toContain("Your page goes live in 60 seconds.");
    expect(source).not.toContain("Design my page — 400 Visual Bucs</>");
  });
});
