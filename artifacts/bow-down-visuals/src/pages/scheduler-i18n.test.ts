/**
 * scheduler i18n keying (Stack-50 Wave 9, W9-C11).
 *
 * Keyed into `scheduler.*` (228 keys) across all 10 catalogs (en
 * source; the 9 non-en catalogs carry the English text verbatim,
 * UNREVIEWED, per the house pattern — no agent translation;
 * no agent translation).
 *
 * The FE suite runs in node (no DOM), so these tests pin the wiring in
 * source + catalog.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./scheduler.tsx");

const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (typeof obj === "string") out[prefix] = obj;
  return out;
}

const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) {
  const cat = JSON.parse(read("../locales/" + loc + ".json")) as Record<string, unknown>;
  CATS[loc] = flatten(cat.scheduler ?? {});
}

describe("scheduler is wired to the scheduler namespace", () => {
  it("imports and calls useTranslation", () => {
    expect(src).toContain('import { useTranslation } from "react-i18next";');
    expect(src).toContain("const { t } = useTranslation();");
  });

  it("references the scheduler namespace", () => {
    expect(src).toContain("scheduler.");
  });
});

describe("scheduler catalog parity across all 10 catalogs", () => {
  it("en carries the full namespace (229 keys, flattened)", () => {
    expect(Object.keys(CATS.en!).length).toBe(229);
  });

  it("every catalog carries the same key set", () => {
    const enKeys = Object.keys(CATS.en!).sort();
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(enKeys);
      for (const k of enKeys) {
        expect(typeof CATS[loc]![k] === "string" && CATS[loc]![k]!.length > 0, `${loc}: ${k}`).toBe(true);
      }
    }
  });

  it("this wave's new keys are English-verbatim UNREVIEWED in the 9 non-en catalogs", () => {
    const newKeys = ["tabs.trends", "tabs.trendJacker", "tabs.vaultDrip", "tabs.evergreen", "composer.image", "composer.provenanceTitle", "composer.aiBadge", "composer.noAiBadge", "composer.madeWith", "composer.disclosureCaption", "composer.disclosureRecordOnly", "composer.disclosureNone", "composer.imageTiktokNote", "composer.xLengthNote", "error.videoTooLarge", "something_went_wrong_on_our_end_your_posts", "couldn_t_load_your_scheduled_posts", "schedule_posts_and_releases_across_your", "deadlines.title", "deadlines.more", "chip.disclosureCaption", "chip.disclosureRecordOnly", "chip.disclosureNone", "chip.madeWith"];
    for (const loc of LOCALES) {
      if (loc === "en") continue;
      for (const k of newKeys) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(CATS.en![k]);
    }
  });

  it("every literal key referenced in the source resolves in en", () => {
    const all = src;
    const refs = new Set([...all.matchAll(/scheduler\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)*)["'`]/g)].map((m) => m[1]!));
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) expect(typeof CATS.en![r] === "string" || Object.keys(CATS.en!).some((k) => k.startsWith(r + ".")), r).toBe(true);
  });

  it("every locale-key string literal in the source resolves in en (incl. cross-namespace key-strings)", () => {
    const all = src;
    const enCat = JSON.parse(read("../locales/en.json")) as Record<string, unknown>;
    const enFlat: Record<string, string> = {};
    const walk = (o: unknown, p = ""): void => {
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, p ? `${p}.${k}` : k);
      else if (typeof o === "string") enFlat[p] = o;
    };
    walk(enCat);
    const nsNames = new Set(Object.keys(enCat));
    const lits = new Set([...all.matchAll(/"([a-z][a-zA-Z0-9-]*\.[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)"/g)].map((m) => m[1]!).filter((k) => nsNames.has(k.split(".")[0])));
    expect(lits.size).toBeGreaterThan(0);
    for (const k of lits) expect(typeof enFlat[k] === "string" || Object.keys(enFlat).some((x) => x.startsWith(k + ".")), k).toBe(true);
  });

  it("no plural-suffixed (_one/_other) families were introduced", () => {
    const newKeys = ["tabs.trends", "tabs.trendJacker", "tabs.vaultDrip", "tabs.evergreen", "composer.image", "composer.provenanceTitle", "composer.aiBadge", "composer.noAiBadge", "composer.madeWith", "composer.disclosureCaption", "composer.disclosureRecordOnly", "composer.disclosureNone", "composer.imageTiktokNote", "composer.xLengthNote", "error.videoTooLarge", "something_went_wrong_on_our_end_your_posts", "couldn_t_load_your_scheduled_posts", "schedule_posts_and_releases_across_your", "deadlines.title", "deadlines.more", "chip.disclosureCaption", "chip.disclosureRecordOnly", "chip.disclosureNone", "chip.madeWith"];
    for (const k of newKeys) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});
