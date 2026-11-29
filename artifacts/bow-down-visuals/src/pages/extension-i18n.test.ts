import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./extension.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["extension"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("extension i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (93 keys)", () => { expect(nsKeys.length).toBe(93); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["aiBreakdownsOfAnyPage", "analyze", "analyzeThumbnailsSaveVideosRepurpose", "bowDownVisualsCreatorCommand", "chat", "chromeBlockedInstall", "claimYourDailyBonusSpin", "clickLoadUnpacked", "clickPuzzlePieceIconExtensions", "clickPuzzlePieceIconIn", "contentCreator", "dailyBonusAndHourlyWheel", "doINeedBowDown", "doubleClickZipMacOr", "downloadZip", "everyToolOnSite100", "extensionIconIsnTIn", "extensionItselfIsFreeAI", "generateHooksFromSelectedText", "googleChromeAtLaunchChromium", "hitGoldDownloadButtonAbove", "howMuchDoesItCost", "joining", "money", "neverMissFreeCredits", "notifyMeAboutThyCheat", "notifyMeAtLaunch", "openBowdownvisualsComAndSign", "openBowdownvisualsComInChrome", "openChromeExtensions", "pinIt", "rightClickAI", "rightClickAnythingOnWeb", "saved", "selectUnzippedBowDownVisuals", "signInOnSite", "somethingWentWrong", "thyCheatCodeForChrome", "thyCheatCodeInYour", "tools", "topRightCornerToggleThis", "turnOnDeveloperMode", "typeChromeExtensionsInYour", "unzipIt", "webpage", "whenDoesItLaunch", "whichBrowsersAreSupported", "yesExtensionSignsInWith", "youCanDownloadItRight", "youMustUseLoadUnpacked", "youReAlreadyOnList", "youReNotSignedIn", "youtubeTikTokInstagram"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["aiBreakdownsOfAnyPage", "analyze", "analyzeThumbnailsSaveVideosRepurpose", "bowDownVisualsCreatorCommand", "chat", "chromeBlockedInstall", "claimYourDailyBonusSpin", "clickLoadUnpacked", "clickPuzzlePieceIconExtensions", "clickPuzzlePieceIconIn", "contentCreator", "dailyBonusAndHourlyWheel", "doINeedBowDown", "doubleClickZipMacOr", "downloadZip", "everyToolOnSite100", "extensionIconIsnTIn", "extensionItselfIsFreeAI", "generateHooksFromSelectedText", "googleChromeAtLaunchChromium", "hitGoldDownloadButtonAbove", "howMuchDoesItCost", "joining", "money", "neverMissFreeCredits", "notifyMeAboutThyCheat", "notifyMeAtLaunch", "openBowdownvisualsComAndSign", "openBowdownvisualsComInChrome", "openChromeExtensions", "pinIt", "rightClickAI", "rightClickAnythingOnWeb", "saved", "selectUnzippedBowDownVisuals", "signInOnSite", "somethingWentWrong", "thyCheatCodeForChrome", "thyCheatCodeInYour", "tools", "topRightCornerToggleThis", "turnOnDeveloperMode", "typeChromeExtensionsInYour", "unzipIt", "webpage", "whenDoesItLaunch", "whichBrowsersAreSupported", "yesExtensionSignsInWith", "youCanDownloadItRight", "youMustUseLoadUnpacked", "youReAlreadyOnList", "youReNotSignedIn", "youtubeTikTokInstagram"]) expect(SRC.includes(`extension.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("You can download it right now from this page and load it unpacked in Chrome in 30 seconds. The one-click Chrome Web Store install is coming \u2014 join the notify list and we'll email you the day it drops.")).toBe(false);
    expect(SRC.includes("The extension itself is free. AI features inside it use your site's Visual Bucs at the same rates as the website \u2014 pure browsing and saving costs nothing.")).toBe(false);
    expect(SRC.includes("Open bowdownvisuals.com in a Chrome tab and sign in, then click the extension icon again. The extension borrows your site session.")).toBe(false);
    expect(SRC.includes("Thy Cheat Code in your toolbar. Ask anything, attach the page you're on as context, and get answers without leaving your flow.")).toBe(false);
    expect(SRC.includes("Every tool on the site \u2014 100+ across video, music, thumbnails, branding, promotion and money \u2014 searchable and one click away.")).toBe(false);
    expect(SRC.includes("Double-click the zip (Mac) or right-click \u2192 Extract all (Windows). You'll get a folder called bow-down-visuals-extension-v2.")).toBe(false);
  });
});
