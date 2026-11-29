import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./TrustPanels.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["trustPanels"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("trustPanels i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (126 keys)", () => { expect(nsKeys.length).toBe(126); });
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
    const refs = new Set([...SRC.matchAll(/t\(["'](trustPanels)\.([A-Za-z0-9_.]+)["\']/g)].map((m) => m[2]));
    expect(refs.size).toBe(126);
    for (const k of nsKeys) expect(refs.has(k), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("One click builds a package of everything that's yours: songs and audio files, videos, release metadata, your projects and drafts, store products, and your audience \u2014 your email list, your followers, and your fan-club members. It's a manifest, not one giant zip \u2014 video originals are large, so each entry carries the file's download link plus its metadata in open JSON. Nothing is re-encoded.")).toBe(false);
    expect(SRC.includes("Fingerprint matches found when audio is uploaded, with the evidence both sides see \u2014 matched reference, position in the upload, and how much matched. Either side's claim carries the same weight; a match moves no money until it's resolved, and every resolution records its reason.")).toBe(false);
    expect(SRC.includes("\u2014 never your private messages, and never your payment rails or payout credentials. Nothing transfers automatically: activation is a manual review by our team, and this page only records your designation and your instructions.")).toBe(false);
    expect(SRC.includes("Name one person \u2014 a partner, a family member, a friend \u2014 and the email where Bow Down Visuals should reach them about your account and your work if you no longer can. This setting only records who we should contact. It does")).toBe(false);
    expect(SRC.includes("A per-year statement of the earnings recorded here, per source. This is a statement of platform-recorded earnings \u2014 it is not a filed tax form. If a payment processor paid you, that processor issues its own tax forms.")).toBe(false);
    expect(SRC.includes("Every flag, mute, and deletion across your streams in one place \u2014 each with the reason recorded when it happened. Automod never acts silently: a flagged chatter sees exactly why. You are the")).toBe(false);
  });
});
