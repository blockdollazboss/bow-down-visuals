/**
 * ClipGeneratorSection i18n keying (Stack-50 Wave 6, C6-05).
 *
 * The section was hardcoded English with no catalog namespace. It is
 * now keyed into `clipGeneratorSection.*` across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation). The
 * timeline-save error named in the census ("Timeline save failed —
 * your changes are still here. Try saving again.") is keyed verbatim.
 *
 * INSERT_MODE_LABELS carries catalog keys, rendered t(...) at every
 * surface. Data stays raw by design: ENHANCE_CAMERAS (API prompt
 * hints), the DEFAULT_NEGATIVE_PROMPT, and makeBlankScene's stored
 * defaults ("New Clip" section name, the blank prompt text) are
 * scene data written into projects, not UI copy. The collapsed Debug
 * strip's lowercase mono rows are debug-class residue; its summary
 * label is keyed.
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./ClipGeneratorSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else if (typeof obj === "string") {
    out[prefix] = obj;
  }
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read(`../../../locales/${loc}.json`)) as { clipGeneratorSection?: unknown };
  CATS[loc] = flatten(cat.clipGeneratorSection ?? {});
}

describe("ClipGeneratorSection is wired to the clipGeneratorSection namespace", () => {
  it("imports and calls useTranslation in all three components", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src.match(/const \{ t \} = useTranslation\(\);/g)?.length).toBe(3);
  });

  it("INSERT_MODE_LABELS carries keys, rendered through t()", () => {
    expect(src).toContain('end: "clipGeneratorSection.insertModes.end"');
    expect(src).toContain("title={t(INSERT_MODE_LABELS[insertMode])}");
    expect(src).toContain("{t(INSERT_MODE_LABELS[mode])}");
    expect(src).not.toContain('end: "Add at end"');
  });

  it("no bare hardcoded copy remains from the pre-keying surface (spot pins)", () => {
    for (const literal of [
      '"Timeline save failed — your changes are still here. Try saving again."',
      ">No scenes loaded yet</p>",
      'aria-label="Choose insert position"',
      '"Paste a valid http(s) clip URL."',
      'title="Drag to reorder"',
      'label="Trim start"',
    ]) {
      expect(src.includes(literal), literal).toBe(false);
    }
  });
});

describe("clipGeneratorSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (115 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(115);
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

  it("every literal clipGeneratorSection key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/clipGeneratorSection\.([A-Za-z0-9.]+)/g)].map((m) => m[1]!));
    expect(refs.size).toBe(115);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("the census-named timeline-save error is keyed verbatim", () => {
    expect(CATS.en!["timelineSaveFailed"]).toBe(
      "Timeline save failed — your changes are still here. Try saving again.",
    );
    expect(CATS.en!["insertModes.end"]).toBe("Add at end");
    expect(CATS.en!["insertModes.before"]).toBe("Insert before selected");
  });

  it("no plural-suffixed (_one/_other) families were introduced — count messages select their full key literally", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
    expect(src).toContain('"clipGeneratorSection.sceneCountOne"');
    expect(src).toContain('"clipGeneratorSection.enhanceWarningOther"');
  });
});
