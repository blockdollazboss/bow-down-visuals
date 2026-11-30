/**
 * W9 check-first gap-fill i18n — Wave 9 C-World keying.
 * Keys referenced with t(key, {defaultValue}) but missing from every catalog,
 * so every locale rendered the English defaultValue (or the raw key where no
 * defaultValue existed). en source = the former defaultValue text;
 * non-en byte-identical English-verbatim UNREVIEWED. defaultValue params
 * stripped at the call sites.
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
const SRC = read("./CreateDesks.tsx");

describe("W9 check-first createDesks gap-fill i18n", () => {
  const EXPECTED: Record<string, string> = {
    "cartoonStudio.errorImageTooLarge": "That photo is over 10 MB — pick a smaller one.",
    "cartoonStudio.errorNotImage": "That file isn't an image — choose a photo.",
    "worldPhotoDesk.modeWords": "Draw from words"
};
  const cats: Record<string, Record<string, string>> = {};
  for (const loc of LOCALES)
    cats[loc] = flat(JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>);

  it("en carries every gap-fill key with the expected value", () => {
    for (const [k, v] of Object.entries(EXPECTED)) expect(cats.en![k]).toBe(v);
  });

  it("all 10 catalogs carry every gap-fill key byte-identical", () => {
    for (const loc of LOCALES)
      for (const [k, v] of Object.entries(EXPECTED)) expect(cats[loc]![k], `${loc}: ${k}`).toBe(v);
  });

  it("every gap-fill key is referenced from the component source", () => {
    for (const k of Object.keys(EXPECTED)) expect(SRC.includes(`t("${k}"`)).toBe(true);
  });
});
