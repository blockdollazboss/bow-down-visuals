import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * W8-C14 — GenerationResult keying.
 *
 * The generation result panel's chrome (copy/save/audio actions, toasts,
 * saved + audio-ready states) lives under generationResult.* — en source
 * of truth, the other nine catalogs carry the English text verbatim
 * (unreviewed). Excluded by the house pattern: the AI-generated section
 * titles/content (member content), the stored hub-asset label/detail
 * fallbacks ("AI Song" / "AI audio"), and the TXT/PDF format names.
 */
const appRoot = resolve(__dirname, "..", "..");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function loadCatalog(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(appRoot, "src/locales", `${lang}.json`), "utf8"));
}

const enNs = (loadCatalog("en") as Record<string, Record<string, string>>).generationResult;
const source = readFileSync(resolve(appRoot, "src/components/GenerationResult.tsx"), "utf8");

describe("generationResult namespace — catalog parity", () => {
  it("exists in en with string values", () => {
    expect(enNs).toBeTruthy();
    for (const v of Object.values(enNs)) expect(typeof v).toBe("string");
  });

  it("all 10 catalogs carry the identical generationResult key set", () => {
    const enKeys = Object.keys(enNs).sort();
    for (const lang of LANGS) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).generationResult;
      expect(ns, lang).toBeTruthy();
      expect(Object.keys(ns).sort(), lang).toEqual(enKeys);
    }
  });

  it("non-en catalogs carry the English text verbatim (unreviewed)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).generationResult;
      for (const [k, v] of Object.entries(enNs)) {
        expect(ns[k], `${lang}.${k}`).toBe(v);
      }
    }
  });
});

describe("GenerationResult.tsx — chrome is keyed", () => {
  it("every literal generationResult key referenced in source exists in the catalog", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/generationResult\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    for (const r of refs) expect(enNs, r).toHaveProperty(r);
  });

  it("every catalog key is referenced in source (no orphans)", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/generationResult\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    expect([...refs].sort()).toEqual(Object.keys(enNs).sort());
  });

  it("the save/audio toasts and panel copy are keyed, not literal", () => {
    expect(source).toContain('t("generationResult.projectSavedTitle")');
    expect(source).toContain('t("generationResult.audioPanelHeading")');
    expect(source).not.toContain('toast({ title: "Project saved!"');
    expect(source).not.toContain('toast({ title: "Audio generated!"');
    expect(source).not.toContain(">Save this project to your vault<");
  });
});
