import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * W8-C15 — video-editor.tsx page remainder keying.
 *
 * The page's section copy was already keyed into videoEditor.* by earlier
 * waves; the page-level remainder (mode-gate toasts, template-execution
 * report, panel chrome, player context menu, capture/zoom toasts, PiP
 * error, before/after compare) now lives under videoEditorPage.* — en
 * source of truth, the other nine catalogs carry the English text verbatim
 * (unreviewed). Excluded by the house pattern: the filter/grade/transition
 * name literals (stored values, already display-keyed by W7-C03's
 * editorDisplayValues), CSS filter strings, preset-category comparisons,
 * keyboard key names, caption position/size stored values, payload values
 * (projectType), internal throw messages, and AUDIO_EXPORT_BUTTONS labels
 * (the music cluster's lib surface).
 */
const appRoot = resolve(__dirname, "..", "..");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function loadCatalog(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(appRoot, "src/locales", `${lang}.json`), "utf8"));
}

const enNs = (loadCatalog("en") as Record<string, Record<string, string>>).videoEditorPage;
const source = readFileSync(resolve(appRoot, "src/pages/video-editor.tsx"), "utf8");

describe("videoEditorPage namespace — catalog parity", () => {
  it("exists in en with string values", () => {
    expect(enNs).toBeTruthy();
    for (const v of Object.values(enNs)) expect(typeof v).toBe("string");
  });

  it("all 10 catalogs carry the identical videoEditorPage key set", () => {
    const enKeys = Object.keys(enNs).sort();
    for (const lang of LANGS) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).videoEditorPage;
      expect(ns, lang).toBeTruthy();
      expect(Object.keys(ns).sort(), lang).toEqual(enKeys);
    }
  });

  it("non-en catalogs carry the English text verbatim (unreviewed)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).videoEditorPage;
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

describe("video-editor.tsx — page remainder is keyed", () => {
  it("every literal videoEditorPage key referenced in source exists in the catalog", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/videoEditorPage\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    for (const r of refs) expect(enNs, r).toHaveProperty(r);
  });

  it("every catalog key is referenced in source (no orphans)", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/videoEditorPage\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    expect([...refs].sort()).toEqual(Object.keys(enNs).sort());
  });

  it("the gate toasts, report parts and player menu are keyed, not literal", () => {
    expect(source).toContain('t("videoEditorPage.advancedGateTitle"');
    expect(source).toContain('t("videoEditorPage.railLockTitle"');
    expect(source).toContain('t("videoEditorPage.reportDescWithParts"');
    expect(source).toContain('t("videoEditorPage.screenshotFrameLabel")');
    expect(source).toContain('t("videoEditorPage.captureBlockedTitle")');
    expect(source).not.toContain("is an Advanced-mode section`");
    expect(source).not.toContain('title: "No frame to capture"');
    expect(source).not.toContain('label: "Screenshot frame"');
  });
});
