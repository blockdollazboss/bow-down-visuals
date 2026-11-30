import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./BrandingShop.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["brandingShop"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("brandingShop i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (125 keys)", () => { expect(nsKeys.length).toBe(125); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["change", "closeNothingIsChargedUntil", "imageMustBeUnder10MB", "inproduction", "logo", "logoReady", "merchDesign", "n1200Base", "n1500Base", "n2800Base", "n800Base", "pendingfulfillment", "pleaseUploadImageFilePNG", "pleaseUploadYourLogoFirst", "uploadFailed", "uploadYourLogo", "uploadedLogo", "uploading"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["change", "closeNothingIsChargedUntil", "imageMustBeUnder10MB", "inproduction", "logo", "logoReady", "merchDesign", "n1200Base", "n1500Base", "n2800Base", "n800Base", "pendingfulfillment", "pleaseUploadImageFilePNG", "pleaseUploadYourLogoFirst", "uploadFailed", "uploadYourLogo", "uploadedLogo", "uploading"]) expect(SRC.includes(`brandingShop.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Close \u2014 nothing is charged until you finish paying")).toBe(false);
    expect(SRC.includes("Please upload an image file (PNG, JPG)")).toBe(false);
    expect(SRC.includes("Please upload your logo first")).toBe(false);
    expect(SRC.includes("Image must be under 10MB")).toBe(false);
    expect(SRC.includes("pendingFulfillment")).toBe(false);
    expect(SRC.includes("Upload your logo")).toBe(false);
  });
});
