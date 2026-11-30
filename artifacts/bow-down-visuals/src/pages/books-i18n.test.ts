import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./books.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["books"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("books i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (110 keys)", () => { expect(nsKeys.length).toBe(110); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("every catalog English-verbatim UNREVIEWED", () => {
    for (const loc of LOCALES) { for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every key referenced in the source", () => {
    const refs = new Set([...SRC.matchAll(/t\(["'](books)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(110);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("Charged in Visual Bucs now. Our fulfillment partner prints and ships directly to the address above.")).toBe(false);
    expect(SRC.includes("Your books are safe \u2014 this page just couldn't reach them. Check your connection and try again.")).toBe(false);
    expect(SRC.includes("Your book is heading to the printer. Track it any time from your orders.")).toBe(false);
    expect(SRC.includes("Optional instruction \u2014 e.g. 'make it funnier', 'more tension'\u2026")).toBe(false);
    expect(SRC.includes("Start your first book \u2014 AI helps you write every chapter.")).toBe(false);
    expect(SRC.includes("Write, design, and publish books with AI assistance.")).toBe(false);
  });
});
