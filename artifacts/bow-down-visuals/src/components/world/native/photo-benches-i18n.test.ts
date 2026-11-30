/**
 * W9-C04 photoBenches i18n — Wave 9 C-World keying.
 * en source; non-en byte-identical English-verbatim UNREVIEWED.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const SRC = read("./PhotoBenches.tsx");
const CREATE_SRC = read("./CreateDesks.tsx");

describe("W9-C04 photoBenches i18n", () => {
  describe("wave9.photoBenches", () => {
    const NS_WAVE9_PHOTOBENCHES = "wave9.photoBenches";
    const getNs = (cat: Record<string, unknown>) => {
      let cur: unknown = cat;
      for (const part of "wave9.photoBenches".split(".")) cur = (cur as Record<string, unknown>)?.[part];
      return cur ?? {};
    };
    const cats: Record<string, Record<string, string>> = {};
    for (const loc of LOCALES) cats[loc] = flat(getNs(JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>), NS_WAVE9_PHOTOBENCHES);

    it("has exactly the expected key count in en", () => {
      expect(Object.keys(cats.en!).length).toBe(20);
    });

    it("all 10 catalogs carry the namespace with exact key parity", () => {
      const enKeys = Object.keys(cats.en!).sort();
      for (const loc of LOCALES) expect(Object.keys(cats[loc]!).sort(), loc).toEqual(enKeys);
    });

    it("non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
      for (const loc of LOCALES.slice(1))
        for (const k of Object.keys(cats.en!)) expect(cats[loc]![k], `${loc}: ${k}`).toBe(cats.en![k]);
    });

    it("every key is referenced from the component source", () => {
      const refs = new Set([...SRC.matchAll(/wave9\.photoBenches\.([A-Za-z0-9]+)/g)].map((m) => `${NS_WAVE9_PHOTOBENCHES}.${m[1]}`));
      expect([...refs].sort()).toEqual(Object.keys(cats.en!).sort());
    });
  });
  describe("wave9.bgReplace.ai", () => {
    const NS_WAVE9_BGREPLACE_AI = "wave9.bgReplace.ai";
    const getNs = (cat: Record<string, unknown>) => {
      let cur: unknown = cat;
      for (const part of "wave9.bgReplace.ai".split(".")) cur = (cur as Record<string, unknown>)?.[part];
      return cur ?? {};
    };
    const cats: Record<string, Record<string, string>> = {};
    for (const loc of LOCALES) cats[loc] = flat(getNs(JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>), NS_WAVE9_BGREPLACE_AI);

    it("has exactly the expected key count in en", () => {
      expect(Object.keys(cats.en!).length).toBe(4);
    });

    it("all 10 catalogs carry the namespace with exact key parity", () => {
      const enKeys = Object.keys(cats.en!).sort();
      for (const loc of LOCALES) expect(Object.keys(cats[loc]!).sort(), loc).toEqual(enKeys);
    });

    it("non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
      for (const loc of LOCALES.slice(1))
        for (const k of Object.keys(cats.en!)) expect(cats[loc]![k], `${loc}: ${k}`).toBe(cats.en![k]);
    });

    it("every key is referenced from the component source", () => {
      const refs = new Set([...SRC.matchAll(/wave9\.bgReplace\.ai\.([A-Za-z0-9]+)/g)].map((m) => `${NS_WAVE9_BGREPLACE_AI}.${m[1]}`));
      expect([...refs].sort()).toEqual(Object.keys(cats.en!).sort());
    });
  });
  describe("worldPhotoDesk", () => {
    const NS_WORLDPHOTODESK = "worldPhotoDesk";
    const getNs = (cat: Record<string, unknown>) => {
      let cur: unknown = cat;
      for (const part of "worldPhotoDesk".split(".")) cur = (cur as Record<string, unknown>)?.[part];
      return cur ?? {};
    };
    const cats: Record<string, Record<string, string>> = {};
    for (const loc of LOCALES) cats[loc] = flat(getNs(JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>), NS_WORLDPHOTODESK);

    it("has exactly the expected key count in en", () => {
      // 18 PhotoBenches keys + worldPhotoDesk.modeWords, referenced from
      // CreateDesks.tsx (batch-25 gap-fill: the photo desk's mode words).
      expect(Object.keys(cats.en!).length).toBe(19);
    });
    it("all 10 catalogs carry the namespace with exact key parity", () => {
      const enKeys = Object.keys(cats.en!).sort();
      for (const loc of LOCALES) expect(Object.keys(cats[loc]!).sort(), loc).toEqual(enKeys);
    });

    it("non-en values are byte-identical English-verbatim (UNREVIEWED)", () => {
      for (const loc of LOCALES.slice(1))
        for (const k of Object.keys(cats.en!)) expect(cats[loc]![k], `${loc}: ${k}`).toBe(cats.en![k]);
    });

    it("every key is referenced from the component source", () => {
      // modeWords is referenced from CreateDesks.tsx, not PhotoBenches.tsx.
      const refs = new Set(
        [...SRC.matchAll(/worldPhotoDesk\.([A-Za-z0-9]+)/g), ...CREATE_SRC.matchAll(/worldPhotoDesk\.([A-Za-z0-9]+)/g)].map(
          (m) => `${NS_WORLDPHOTODESK}.${m[1]}`,
        ),
      );
      expect([...refs].sort()).toEqual(Object.keys(cats.en!).sort());
    });
  });

  it("renders keyed copy: overrideFeature: t(\"wave9.photoBenches.b", () => {
    expect(SRC).toContain("overrideFeature: t(\"wave9.photoBenches.backgroundRemovalFeature\")");
  });

  it("renders keyed copy: label: t(\"wave9.photoBenches.backgroundR", () => {
    expect(SRC).toContain("label: t(\"wave9.photoBenches.backgroundRemovedLabel\")");
  });

  it("renders keyed copy: feature={t(\"wave9.photoBenches.removeWat", () => {
    expect(SRC).toContain("feature={t(\"wave9.photoBenches.removeWatermarkFeature\")}");
  });
});
