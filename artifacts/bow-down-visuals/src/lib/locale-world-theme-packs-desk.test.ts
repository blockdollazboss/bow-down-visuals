import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/* ─── Locale parity — worldThemePacksDesk ───────────────────────────
   The worldThemePacksDesk namespace (Stack 50 wave 3, item B-11:
   the World's Theme Packs desk) follows the Wave 2 pattern:
   every key exists in all 10 catalogs with matching interpolation
   placeholders, and the nine non-en catalogs carry REAL drafted
   translations (agent-drafted, UNREVIEWED — the W2-13 treatment).
   No key states a figure: the 1,000 VB price reaches the buy
   lines by {{price}} interpolation from THEME_PACK_PRICE_VB, so
   no key here is a money key and none joins a MONEY_KEYS list.

   WAVE 4 (B4-01): the device-downloads and theme-kit keys land
   English-verbatim in the nine non-en catalogs (the wave-4
   UNREVIEWED pattern) and are registered in IDENTICAL_ALLOWLIST
   for every non-en locale below — they await the same drafted-
   translation pass the wave-3 keys already had.

   ALLOWLIST: keys whose drafted translation legitimately comes
   out identical to the English source are registered in
   IDENTICAL_ALLOWLIST below — "Premium" is the identically
   spelled word in Spanish, French, German, Italian and
   Portuguese. The
   registration is the allowlist the wave pattern requires; an
   allowlist entry whose value no longer matches en is stale
   and fails.

   Also pins: every key the desk references exists in en, and en
   carries no unreferenced key. (Pack names/taglines/descriptions
   ride the worldThemePacks namespace through themePackCopy —
   pinned by the theme-packs suites, not here.) */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const load = (loc: string) => JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>;

const LOCALES = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko"];
const NON_EN = LOCALES.filter((l) => l !== "en");
const catalogs = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const enBlock = catalogs.en?.["worldThemePacksDesk"] as Record<string, string>;
const enKeys = Object.keys(enBlock ?? {});

const placeholders = (v: string) => (v.match(/\{\{\w+\}\}/g) ?? []).sort();

/** The B4-01 wave-4 keys — English-verbatim in every non-en
 *  catalog (UNREVIEWED), registered per the header. */
const WAVE4_VERBATIM_KEYS = [
  "deviceDesktopSet", "deviceError", "deviceGetSize", "deviceLine", "deviceLocked",
  "devicePackError", "devicePhoneSet", "deviceRenderError", "deviceSignin", "deviceSizeAria",
  "deviceSizeOption", "deviceTabletSet", "deviceTitle",
  "kitAccentAria", "kitAllDevices", "kitArtPending", "kitArtSourceAria", "kitBranded",
  "kitBundleAndroid", "kitBundleChrome", "kitBundleFull", "kitBundleIos", "kitBundleMac",
  "kitBundleSounds", "kitBundleWindows", "kitCopyError", "kitCustomize", "kitDeviceAria",
  "kitDownloadError", "kitError", "kitIconsMissing", "kitIconsNote", "kitLocked",
  "kitLookCopied", "kitResetError", "kitResetMix", "kitSaveError", "kitSaveMix",
  "kitSavedMixFailed", "kitShareCard", "kitShareLook", "kitShareNote", "kitSignin",
  "kitSoundsNote", "kitTitle",
];

/** The B5-01 wave-5 keys (creator-made packs) — English-verbatim
 *  in every non-en catalog (UNREVIEWED), same treatment. */
const WAVE5_VERBATIM_KEYS = [
  "creatorBaseLabel", "creatorBuy", "creatorBuyError", "creatorCreateError",
  "creatorDraftSaved", "creatorDraftSuffix", "creatorFree", "creatorGet",
  "creatorLine", "creatorLive", "creatorLoadFailed", "creatorNameLabel",
  "creatorNamePlaceholder", "creatorOwned", "creatorPriceLabel", "creatorPriceLine",
  "creatorPublish", "creatorPublishSnag", "creatorRetry", "creatorSaveDraft",
  "creatorSignin", "creatorSigninBuy", "creatorSigninCreate", "creatorTitle",
];

/** Registered legit-identical values, per locale — see header. */
const IDENTICAL_ALLOWLIST: Record<string, string[]> = {
  es: ["premium", ...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  fr: ["premium", ...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  de: ["premium", ...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  it: ["premium", ...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  pt: ["premium", ...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  ar: [...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  hi: [...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  ja: [...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
  ko: [...WAVE4_VERBATIM_KEYS, ...WAVE5_VERBATIM_KEYS],
};

const referenced = new Set<string>();
for (const rel of ["../components/world/native/ThemePacksWorldDesk.tsx"]) {
  for (const m of read(rel).matchAll(/worldThemePacksDesk\.([A-Za-z]+)/g)) referenced.add(m[1]!);
}

describe("locale parity — worldThemePacksDesk (real drafted translations, UNREVIEWED)", () => {
  it("en carries the full namespace", () => {
    // 24 at wave 3 (B-11); +45 for wave 4 B4-01 (the device
    // downloads + theme-kit panel keys); +24 for wave 5 B5-01
    // (the creator-made packs section keys).
    expect(enKeys.length).toBe(93);
  });

  it("every key the desk references exists in en — and en carries no unreferenced key", () => {
    for (const key of referenced) {
      expect(enBlock, `en missing referenced key ${key}`).toHaveProperty(key);
    }
    for (const key of enKeys) {
      expect(referenced, `en key ${key} is not referenced by the desk`).toContain(key);
    }
  });

  it.each(NON_EN)("%s has every worldThemePacksDesk key, non-empty, placeholders matching", (loc) => {
    const block = catalogs[loc]?.["worldThemePacksDesk"] as Record<string, string> | undefined;
    expect(block, `${loc} missing worldThemePacksDesk`).toBeDefined();
    expect(Object.keys(block!).sort()).toEqual([...enKeys].sort());
    for (const key of enKeys) {
      expect(block![key]!.trim().length, `${loc}:${key}`).toBeGreaterThan(0);
      expect(placeholders(block![key]!), `${loc}:${key} placeholders`).toEqual(placeholders(enBlock[key]!));
    }
  });

  it.each(NON_EN)("%s values are real translations — differing from en outside the allowlist", (loc) => {
    const block = catalogs[loc]?.["worldThemePacksDesk"] as Record<string, string>;
    const allowed = new Set(IDENTICAL_ALLOWLIST[loc] ?? []);
    for (const key of enKeys) {
      if (allowed.has(key)) continue;
      expect(block[key], `${loc}:${key} is still the English source — translate it or allowlist it`).not.toBe(enBlock[key]);
    }
  });

  it("the allowlist names only keys still identical to en (no stale entries)", () => {
    for (const [loc, keys] of Object.entries(IDENTICAL_ALLOWLIST)) {
      const block = catalogs[loc]?.["worldThemePacksDesk"] as Record<string, string>;
      for (const key of keys) {
        expect(block[key], `${loc} allowlist entry ${key} no longer matches en — drop it`).toBe(enBlock[key]);
      }
    }
  });
});
