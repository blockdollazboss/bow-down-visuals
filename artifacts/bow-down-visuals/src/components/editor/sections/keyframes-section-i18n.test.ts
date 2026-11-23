/**
 * KeyframesSection i18n keying (Stack-50 Wave 7, W7-C01).
 *
 * Keyed into `keyframesSection.*` (39 keys) across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./KeyframesSection.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof obj === "string") out[prefix] = obj;
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read("../../../locales/" + loc + ".json")) as Record<string, unknown>;
  CATS[loc] = flatten(cat.keyframesSection ?? {});
}

describe("KeyframesSection is wired to the keyframesSection namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

});

describe("keyframesSection catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (39 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(39);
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

  it("every literal keyframesSection key in the component resolves in en", () => {
    const lib = read("../../../lib/motion-pro.ts");
    const refs = new Set([...(src + lib).matchAll(/keyframesSection\.([A-Za-z0-9]+(?:\.[A-Za-z0-9-]+)*)/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) {
      // graphProps.* is a dynamic template key (prop id appended at render)
      if (r === "graphProps") continue;
      expect(CATS.en![r], r).toBeTypeOf("string");
    }
    for (const prop of ["scale", "x", "y", "rotation", "opacity"]) {
      expect(CATS.en![`graphProps.${prop}`], prop).toBeTypeOf("string");
    }
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    for (const k of Object.keys(CATS.en!)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
