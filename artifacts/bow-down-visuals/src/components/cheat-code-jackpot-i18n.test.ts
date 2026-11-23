import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * W8-C14 — cheat-code-jackpot keying.
 *
 * The jackpot banner / D-pad / sign-in prompt / celebration copy lives
 * under cheatCodeJackpot.* — en source of truth, the other nine catalogs
 * carry the English text verbatim (unreviewed). Prize amounts are member
 * money figures: they interpolate as pre-formatted numbers and the
 * surrounding copy stays en-verbatim in every catalog. Excluded by the
 * house pattern: server-returned text rendered as-is (data.message /
 * data.error), the date formatter's output, direction ids and glyphs,
 * and keyboard key names.
 */
const appRoot = resolve(__dirname, "..", "..");
const LANGS = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function loadCatalog(lang: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(appRoot, "src/locales", `${lang}.json`), "utf8"));
}

const enNs = (loadCatalog("en") as Record<string, Record<string, string>>).cheatCodeJackpot;
const source = readFileSync(resolve(appRoot, "src/components/cheat-code-jackpot.tsx"), "utf8");

describe("cheatCodeJackpot namespace — catalog parity", () => {
  it("exists in en with string values", () => {
    expect(enNs).toBeTruthy();
    for (const v of Object.values(enNs)) expect(typeof v).toBe("string");
  });

  it("all 10 catalogs carry the identical cheatCodeJackpot key set", () => {
    const enKeys = Object.keys(enNs).sort();
    for (const lang of LANGS) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).cheatCodeJackpot;
      expect(ns, lang).toBeTruthy();
      expect(Object.keys(ns).sort(), lang).toEqual(enKeys);
    }
  });

  it("non-en catalogs carry the English text verbatim (unreviewed)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      const ns = (loadCatalog(lang) as Record<string, Record<string, string>>).cheatCodeJackpot;
      for (const [k, v] of Object.entries(enNs)) {
        expect(ns[k], `${lang}.${k}`).toBe(v);
      }
    }
  });

  it("no _one/_other plural families (call sites select the full key)", () => {
    for (const k of Object.keys(enNs)) {
      expect(k.endsWith("_one") || k.endsWith("_other"), k).toBe(false);
    }
  });
});

describe("cheat-code-jackpot.tsx — copy is keyed", () => {
  it("every literal cheatCodeJackpot key referenced in source exists in the catalog", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/cheatCodeJackpot\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    for (const r of refs) expect(enNs, r).toHaveProperty(r);
  });

  it("every catalog key is referenced in source (no orphans)", () => {
    const refs = new Set<string>();
    for (const m of source.matchAll(/cheatCodeJackpot\.([A-Za-z0-9_]+)/g)) refs.add(m[1]!);
    expect([...refs].sort()).toEqual(Object.keys(enNs).sort());
  });

  it("the banner bodies and attempt toasts are keyed, not literal", () => {
    expect(source).toContain('t("cheatCodeJackpot.bannerLiveTitle"');
    expect(source).toContain('t("cheatCodeJackpot.wrongCodeOther"');
    expect(source).not.toContain("Visual Bucs unclaimed`");
    expect(source).not.toContain('"Could not check the code. Try again."');
  });
});
