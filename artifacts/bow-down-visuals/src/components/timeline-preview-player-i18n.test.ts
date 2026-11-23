import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * W8-C14 — TimelinePreviewPlayer keying (partial, per census).
 *
 * The preview player's member-facing chrome lives under
 * timelinePreviewPlayer.* — en source of truth, the other nine catalogs
 * carry the English text verbatim (unreviewed). Excluded by the census
 * ruling for this file: the Timeline Debug panel's row labels and
 * values (diagnostic readout), caption text (member content), and
 * timecode formatting.
 */
const appRoot = resolve(__dirname, "..", "..");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function loadCatalog(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(appRoot, "src/locales", `${lang}.json`), "utf8"));
}

const enNs = (loadCatalog("en") as Record<string, Record<string, string>>).timelinePreviewPlayer;
const source = readFileSync(resolve(appRoot, "src/components/TimelinePreviewPlayer.tsx"), "utf8");

describe("timelinePreviewPlayer namespace — catalog parity", () => {
  it("exists in en with string values", () => {
    expect(enNs).toBeTruthy();
    for (const v of Object.values(enNs)) expect(typeof v).toBe("string");
  });

  it("all 10 catalogs carry the identical timelinePreviewPlayer key set", () => {
    const enKeys = Object.keys(enNs).sort();
    for (const lang of LANGS) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).timelinePreviewPlayer;
      expect(ns, lang).toBeTruthy();
      expect(Object.keys(ns).sort(), lang).toEqual(enKeys);
    }
  });

  it("non-en catalogs carry the English text verbatim (unreviewed)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).timelinePreviewPlayer;
      for (const [k, v] of Object.entries(enNs)) {
        expect(ns[k], `${lang}.${k}`).toBe(v);
      }
    }
  });
});

describe("TimelinePreviewPlayer.tsx — chrome is keyed", () => {
  it("every literal timelinePreviewPlayer key referenced in source exists in the catalog", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/timelinePreviewPlayer\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    for (const r of refs) expect(enNs, r).toHaveProperty(r);
  });

  it("every catalog key is referenced in source (no orphans)", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/timelinePreviewPlayer\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    expect([...refs].sort()).toEqual(Object.keys(enNs).sort());
  });

  it("the transport chrome is keyed, not literal", () => {
    expect(source).toContain('t("timelinePreviewPlayer.previewTimelineBtn")');
    expect(source).toContain('t("timelinePreviewPlayer.tapToStartTitle")');
    expect(source).not.toContain('aria-label="Start preview"');
    expect(source).not.toContain(">Tap to Start Timeline Preview<");
  });
});
