/**
 * ExportSection i18n keying (Stack-50 Wave 6, C6-03).
 *
 * The editor's export desk was 1,365 lines of hardcoded English with no
 * catalog namespace. It is now keyed into `exportSection.*` across all
 * 10 catalogs (en source; the 9 non-en catalogs carry the English text
 * verbatim, UNREVIEWED, per the house pattern — no agent translation).
 * Strings literally identical to the separate FinalVideoExport surface
 * reuse its keys instead of duplicating them (videoExport.fResolution,
 * videoExport.readyFieldYes, videoExport.readyFieldNo, videoExport.no,
 * videoExport.valueNone, videoExport.checking). The lib-side
 * VIDEO_AUDIO_SOURCE_LABELS map (resolve-video-audio-url) still feeds
 * one interpolation and is NOT pinned here — it is a shared lib def,
 * the same classification the captions defs carried in Wave 5.
 * Content-data defaults that flow into URLs and publish payloads
 * (topic fallbacks, surface labels) are not UI copy and stay literal.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./ExportSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
type Catalog = { exportSection?: Record<string, string> };
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Catalog;
  CATS[loc] = cat.exportSection ?? {};
}

describe("ExportSection is wired to the exportSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("reuses the literally identical videoExport strings instead of duplicating them", () => {
    expect(src).toContain('t("videoExport.fResolution")');
    expect(src).toContain('t("videoExport.readyFieldYes")');
    expect(src).toContain('t("videoExport.readyFieldNo")');
    expect(src).toContain('t("videoExport.checking")');
    expect(src).toContain('t("videoExport.valueNone")');
    expect(src).toContain('t("videoExport.no")');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      ">Audio Source<",
      'title="Audio Source"',
      "4K Masterpiece\"",
      'label: "4K Masterpiece"',
      "Please choose a PNG, JPG, or WebP image.\"",
      "Turbo Edit Whole Video {",
      "Burn Captions Into Video\"",
      ">Export Range Status</p>",
      "Selected audio mix is not rendered\"",
      'title="Set end from playhead"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });

  it("money copy is keyed verbatim — the clean-export price claim is untouched", () => {
    expect(CATS.en!.wmCleanNote).toBe(
      "Clean export — 400 Visual Bucs, reserved when the render starts and released in full if the export fails or is cancelled.",
    );
    expect(CATS.en!.wmBrandedNote).toBe("Branded export — free (0 Visual Bucs).");
  });
});

describe("exportSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (161 keys)", () => {
    expect(Object.keys(CATS.en!).length).toBe(161);
  });

  it("every catalog carries the same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
        expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
      }
    }
  });

  it("every literal exportSection key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/exportSection\.([A-Za-z0-9]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(161);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
