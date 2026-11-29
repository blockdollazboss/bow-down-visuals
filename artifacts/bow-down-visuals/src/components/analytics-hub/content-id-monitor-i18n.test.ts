/**
 * ContentIdMonitor i18n keying (Stack-50 Wave 8, W8-B03).
 *
 * Keyed into `contentIdMonitor.*` (96 keys) across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation; the
 * money-adjacent copy — the revenue log form labels and amounts copy —
 * is verbatim-only by the same rule).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./ContentIdMonitor.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof obj === "string") out[prefix] = obj;
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read("../../locales/" + loc + ".json")) as Record<string, unknown>;
  CATS[loc] = flatten(cat.contentIdMonitor ?? {});
}

describe("ContentIdMonitor is wired to the contentIdMonitor namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("the detection status labels resolve through the key record", () => {
    expect(src).toContain("DETECTION_STATUS_KEY");
    expect(src).toContain("t(DETECTION_STATUS_KEY[d.status])");
  });
});

describe("contentIdMonitor catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (96 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(96);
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

  it("every literal contentIdMonitor key in the component resolves in en", () => {
    const refs = new Set([...src.matchAll(/contentIdMonitor\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) expect(CATS.en![r], r).toBeTypeOf("string");
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
