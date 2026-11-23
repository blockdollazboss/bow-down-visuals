/**
 * FormatSection i18n keying (Stack-50 Wave 7, W7-C01 file 13 + W7-C06).
 *
 * The section is keyed into `formatSection.*` (18 keys) across all 10
 * catalogs (en source; non-en byte-identical English-verbatim
 * UNREVIEWED). The shared format defs (editor-settings.ts VIDEO_FORMATS
 * notes + FORMAT_PRESET_LABELS names) are keyed DISPLAY-ONLY under
 * `editorFormats.*` (8 keys) by format id — the ratio labels ("9:16")
 * and dims stay notation data, never keyed; the stored English
 * note/name fields stay as data. The raw FORMAT_PRESET_LABELS leak
 * inside CaptionsSection's debug rows now renders through nameKey.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./FormatSection.tsx");
const lib = read("../../../lib/editor-settings.ts");
const captionsSrc = read("./CaptionsSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof obj === "string") out[prefix] = obj;
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>;
  CATS[loc] = { ...flatten(cat.formatSection ?? {}, "formatSection"), ...flatten(cat.editorFormats ?? {}, "editorFormats") };
}

describe("FormatSection is wired to the formatSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("no bare hardcoded copy remains (spot pins)", () => {
    for (const literal of ['title="Project Format"', '"Fit Mode — how clips fill the canvas"', ">Active</span>", '"Project Format Status"']) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("W7-C06 editorFormats display keys", () => {
  it("defs carry noteKey/nameKey by format id; ratio labels stay data", () => {
    expect(lib).toContain('noteKey: "editorFormats.f916.note"');
    expect(lib).toContain('nameKey: "editorFormats.f45.name"');
    expect(src).toContain("{t(vf.noteKey)}");
    expect(src).toContain("t(label.nameKey)");
    expect(captionsSrc).toContain("t(FORMAT_PRESET_LABELS[fmt].nameKey)");
    expect(captionsSrc).not.toContain("FORMAT_PRESET_LABELS[fmt]?.name");
  });

  it("en values equal the stored English data strings", () => {
    expect(CATS.en!["editorFormats.f916.note"]).toBe("TikTok · Reels · Shorts");
    expect(CATS.en!["editorFormats.f11.name"]).toBe("Square");
    expect(CATS.en!["editorFormats.f45.name"]).toBe("Instagram Portrait");
    expect(CATS.en!["editorFormats.f45.note"]).toBe("Instagram Portrait");
  });
});

describe("formatSection + editorFormats catalog parity", () => {
  it("en carries 26 keys (18 formatSection + 8 editorFormats)", () => {
    expect(Object.keys(CATS.en!).length).toBe(26);
  });

  it("every catalog carries the same key set, non-empty, English-verbatim UNREVIEWED", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal formatSection/editorFormats key in source resolves in en", () => {
    const all = [src, lib, captionsSrc].join("\n");
    const refs = new Set([...all.matchAll(/(?:formatSection|editorFormats)\.([A-Za-z0-9]+(?:\.[A-Za-z0-9-]+)*)/g)].map((m) => m[0]));
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });
});
