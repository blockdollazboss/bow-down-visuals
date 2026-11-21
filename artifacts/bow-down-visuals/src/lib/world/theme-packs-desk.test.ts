/**
 * theme-packs-desk — the World Theme Packs desk's pure logic
 * (Stack 50 wave 3, item B-11: the Settings → Appearance theme
 * packs in-World, in the My Studio account stack).
 * Pins:
 * (a) the endpoints are the 2D desk's exact rails — state +
 *     purchase — and the purchase payload is the rail's exact
 *     { packId } body;
 * (b) the price is the one constant: THEME_PACK_PRICE_VB from
 *     lib/theme-packs (1,000 VB — the figure the server rail
 *     charges; no price change), re-exported for the desk;
 * (c) the state parse is honest: a non-object payload is a
 *     failed read (null — ownership stays UNKNOWN), a partial
 *     payload narrows tolerantly (owned defaults empty, elite
 *     only on an explicit true, non-string ids drop out);
 * (d) the purchase answer acts only on explicit true flags, and
 *     the server's own message (the 402 line) reads through;
 * (e) source pins: the purchase rides confirmedFetch with the
 *     price as an explicit override (the same CreditConfirm the
 *     2D desk uses — a cancelled dialog sends nothing), the desk
 *     applies through lib/theme-packs' own switch, entitlement
 *     honesty renders the checking state before any buy button,
 *     and StationPanel stacks the desk in the account stack;
 * (f) WAVE 4 (B4-01): the device-downloads section and the
 *     theme-kit panel ride the 2D desk's own delivery rails —
 *     render + pack-download for per-device sets, the kit
 *     download + customizations rails for the whole-device kit,
 *     the saved mix parsed honestly (a failed read is null,
 *     never a default mix dressed as the member's own), the
 *     save gated by lib/theme-kit's one validator — while the
 *     wallpaper-GENERATION desk's own bundle rails (pack-of-10,
 *     screensaver) stay untouched: that desk is a different
 *     feature.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { THEME_PACKS, THEME_PACK_PRICE_VB } from "@/lib/theme-packs";
import {
  CREATOR_PACKS_ENDPOINT,
  CREATOR_PACK_BASE_IDS,
  THEME_KIT_BUNDLE_KINDS,
  THEME_PACKS_PURCHASE_ENDPOINT,
  THEME_PACKS_STATE_ENDPOINT,
  THEME_PACK_DEVICE_KINDS,
  THEME_PACK_DEVICE_RENDER_ENDPOINT,
  THEME_PACK_DEVICE_ZIP_ENDPOINT,
  THEME_PACK_WORLD_PRICE_VB,
  buildCreatorPackPayload,
  buildDeviceRenderPayload,
  buildDeviceZipPayload,
  buildKitDownloadPayload,
  buildKitResetPayload,
  buildKitSavePayload,
  buildThemePackPurchasePayload,
  creatorPackPublishEndpoint,
  creatorPackPurchaseEndpoint,
  devicePresetsForKind,
  deviceSetName,
  parseCreatedCreatorPackId,
  parseCreatorPacks,
  parseDeviceRenderUrl,
  parseSavedMix,
  parseThemePackPurchase,
  parseThemePacksState,
  themeKitBundleFilename,
  themeKitCustomizationsEndpoint,
  themeKitDownloadEndpoint,
  themePackServerMessage,
} from "./theme-packs-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/ThemePacksWorldDesk.tsx");
const panelSource = read("../../components/world/StationPanel.tsx");

describe("theme-packs-desk — the rails are the 2D desk's own", () => {
  it("endpoint constants are the exact paths", () => {
    expect(THEME_PACKS_STATE_ENDPOINT).toBe("/api/theme-packs/state");
    expect(THEME_PACKS_PURCHASE_ENDPOINT).toBe("/api/theme-packs/purchase");
  });

  it("the purchase payload is the rail's exact body", () => {
    expect(buildThemePackPurchasePayload({ id: "kings-set" })).toEqual({ packId: "kings-set" });
  });

  it("the price is the one constant — 1,000 VB, unchanged", () => {
    expect(THEME_PACK_WORLD_PRICE_VB).toBe(THEME_PACK_PRICE_VB);
    expect(THEME_PACK_PRICE_VB).toBe(1000);
  });
});

describe("theme-packs-desk — the entitlement feed parses honestly", () => {
  it("a well-formed payload narrows through", () => {
    expect(parseThemePacksState({ owned: ["kings-set"], elite: true })).toEqual({
      owned: ["kings-set"],
      elite: true,
    });
  });

  it("a non-object payload is a failed read — ownership stays unknown", () => {
    expect(parseThemePacksState(null)).toBeNull();
    expect(parseThemePacksState("nope")).toBeNull();
    expect(parseThemePacksState([])).toBeNull();
  });

  it("a partial payload narrows tolerantly, never inventing ownership", () => {
    expect(parseThemePacksState({})).toEqual({ owned: [], elite: false });
    expect(parseThemePacksState({ owned: "kings-set", elite: "yes" })).toEqual({ owned: [], elite: false });
    expect(parseThemePacksState({ owned: ["kings-set", 42, null], elite: false })).toEqual({
      owned: ["kings-set"],
      elite: false,
    });
  });
});

describe("theme-packs-desk — the purchase answer", () => {
  it("acts only on explicit true flags", () => {
    expect(parseThemePackPurchase({ owned: true })).toEqual({
      owned: true,
      eliteIncluded: false,
      alreadyOwned: false,
    });
    expect(parseThemePackPurchase({ eliteIncluded: true })).toEqual({
      owned: false,
      eliteIncluded: true,
      alreadyOwned: false,
    });
    expect(parseThemePackPurchase({ owned: "yes", alreadyOwned: 1 })).toEqual({
      owned: false,
      eliteIncluded: false,
      alreadyOwned: false,
    });
    expect(parseThemePackPurchase(null)).toBeNull();
  });

  it("the server's own message reads through, or nothing", () => {
    expect(themePackServerMessage({ message: "Not enough — nothing was charged." })).toBe(
      "Not enough — nothing was charged.",
    );
    expect(themePackServerMessage({ message: "" })).toBeNull();
    expect(themePackServerMessage({})).toBeNull();
    expect(themePackServerMessage(null)).toBeNull();
  });
});

describe("theme-packs-desk — confirmation, apply, placement", () => {
  it("the purchase rides confirmedFetch with the price as an explicit override", () => {
    expect(deskSource).toContain("useConfirmedApi");
    expect(deskSource).toContain("confirmedFetch(THEME_PACKS_PURCHASE_ENDPOINT");
    expect(deskSource).toContain("overrideCost: THEME_PACK_PRICE_VB");
    expect(deskSource).toContain("if (res === null) return;");
    expect(deskSource).not.toContain('fetch(THEME_PACKS_PURCHASE_ENDPOINT');
  });

  it("the state feed and the apply switch are the 2D desk's own seams", () => {
    expect(deskSource).toContain("fetch(THEME_PACKS_STATE_ENDPOINT");
    expect(deskSource).toContain("applyThemePack(pack.id, { mode })");
    expect(deskSource).toContain("mergeOwnedPackIds");
    expect(deskSource).toContain("readCachedOwnedPackIds");
    expect(deskSource).toContain("isThemePackUnlocked");
    expect(deskSource).toContain("themePackCopy(pack, t)");
  });

  it("entitlement honesty: the checking state stands before any buy button", () => {
    expect(deskSource).toContain("world-theme-pack-checking-");
    expect(deskSource).toContain("entitlementsPending");
    const checkingAt = deskSource.indexOf("entitlementsPending ? (");
    const buyAt = deskSource.indexOf("world-theme-pack-buy-");
    expect(checkingAt).toBeGreaterThan(-1);
    expect(buyAt).toBeGreaterThan(checkingAt);
  });

  it("the desk says plainly that applying reskins the website, not the palace", () => {
    expect(deskSource).toContain("worldThemePacksDesk.siteNote");
  });

  it("StationPanel stacks the desk in the My Studio account stack", () => {
    expect(panelSource).toContain('import("@/components/world/native/ThemePacksWorldDesk")');
    const accountSettingsAt = panelSource.indexOf("<AccountSettingsDesk");
    const themePacksAt = panelSource.indexOf("<ThemePacksWorldDesk");
    expect(accountSettingsAt).toBeGreaterThan(-1);
    expect(themePacksAt).toBeGreaterThan(accountSettingsAt);
  });

  it("the desk never touches the wallpaper-GENERATION bundle rails (a different feature)", () => {
    /* B4-01 supersedes the wave-3 form of this pin: the desk now
       DOES ride render + pack-download — for PACK DELIVERY (the
       2D desk's PackDeviceDownloads rails). What stays untouched
       is the generation desk's own bundle machinery. */
    expect(deskSource).not.toContain("/api/wallpapers/pack-of-10");
    expect(deskSource).not.toContain("/api/wallpapers/screensaver-render");
    expect(read("./theme-packs-desk.ts")).not.toContain("pack-of-10");
    expect(read("./theme-packs-desk.ts")).not.toContain("screensaver");
  });
});

describe("theme-packs-desk — device downloads ride the 2D desk's rails (B4-01)", () => {
  it("endpoint constants are the exact delivery paths", () => {
    expect(THEME_PACK_DEVICE_RENDER_ENDPOINT).toBe("/api/wallpapers/render");
    expect(THEME_PACK_DEVICE_ZIP_ENDPOINT).toBe("/api/wallpapers/pack-download");
    expect(THEME_PACK_DEVICE_KINDS).toEqual(["phone", "tablet", "desktop"]);
  });

  it("the render payload is the rail's exact body — pack ground, mode logo, branded", () => {
    const pack = THEME_PACKS.find((p) => p.deviceArt.dark && p.deviceArt.light)!;
    expect(buildDeviceRenderPayload(pack, "dark", "phone-iphone", "https://site.example")).toEqual({
      sourceUrl: `https://site.example${pack.deviceArt.dark}`,
      presetKey: "phone-iphone",
      logoUrl: "https://site.example/logo-static.webp",
      branded: true,
      brandName: null,
    });
    expect(buildDeviceRenderPayload(pack, "light", "desktop-4k", "https://site.example").logoUrl).toBe(
      "https://site.example/logo-light.webp",
    );
  });

  it("the render answer's URL reads through, or nothing", () => {
    expect(parseDeviceRenderUrl({ url: "https://cdn.example/x.png" })).toBe("https://cdn.example/x.png");
    expect(parseDeviceRenderUrl({ url: "" })).toBeNull();
    expect(parseDeviceRenderUrl({})).toBeNull();
    expect(parseDeviceRenderUrl(null)).toBeNull();
  });

  it("a device kind's set is exactly that kind's presets, and the zip body is the rail's", () => {
    for (const kind of THEME_PACK_DEVICE_KINDS) {
      const presets = devicePresetsForKind(kind);
      expect(presets.length).toBeGreaterThan(0);
      expect(presets.every((p) => p.kind === kind)).toBe(true);
    }
    expect(deviceSetName("kings-set", "dark", "phone")).toBe("kings-set-dark-phone");
    expect(buildDeviceZipPayload(["a", "b"], "kings-set-dark-phone")).toEqual({
      urls: ["a", "b"],
      name: "kings-set-dark-phone",
    });
  });

  it("source pins: the desk renders both sections per pack, locked until unlocked", () => {
    expect(deskSource).toContain("<PackDeviceDownloadsWorld pack={pack} mode={viewMode} unlocked={unlocked} isLight={isLight} />");
    expect(deskSource).toContain("fetch(THEME_PACK_DEVICE_RENDER_ENDPOINT");
    expect(deskSource).toContain("fetch(THEME_PACK_DEVICE_ZIP_ENDPOINT");
    expect(deskSource).toContain("world-theme-pack-device-");
    expect(deskSource).toContain("worldThemePacksDesk.deviceLocked");
  });
});

describe("theme-packs-desk — the theme-kit panel rides ThemeKitPanel's rails (B4-01)", () => {
  it("endpoint builders are the exact kit paths", () => {
    expect(themeKitDownloadEndpoint("kings-set")).toBe("/api/theme-packs/kit/kings-set/download");
    expect(themeKitCustomizationsEndpoint("kings-set")).toBe("/api/theme-packs/customizations/kings-set");
    expect(THEME_KIT_BUNDLE_KINDS).toEqual(["windows", "mac", "android", "ios", "chrome", "sounds", "full"]);
    expect(themeKitBundleFilename("kings-set", "dark", "windows")).toBe("kings-set-dark.themepack");
    expect(themeKitBundleFilename("kings-set", "dark", "full")).toBe("kings-set-dark-full.zip");
  });

  it("the kit download body carries lib/theme-kit's own built assets", () => {
    const pack = THEME_PACKS[0]!;
    const payload = buildKitDownloadPayload(pack, "dark", "full", {});
    expect(payload.kind).toBe("full");
    expect(payload.mode).toBe("dark");
    expect(payload.assets.widgetSvg).toContain("<svg");
    expect(payload.assets.shareCardSvg).toContain("<svg");
    expect(() => JSON.parse(payload.assets.chromeManifest)).not.toThrow();
  });

  it("the saved mix parses honestly — a bent payload is a failed read, {} is a real empty", () => {
    expect(parseSavedMix({ mix: { "accent-color": { all: { branded: false } } } })).toEqual({
      "accent-color": { all: { branded: false } },
    });
    expect(parseSavedMix({})).toEqual({});
    expect(parseSavedMix({ mix: "nope" })).toBeNull();
    expect(parseSavedMix(null)).toBeNull();
    expect(parseSavedMix([])).toBeNull();
  });

  it("the save is gated by the one validator; the reset is the empty-mix PUT", () => {
    const ok = buildKitSavePayload({ "accent-color": { all: { branded: false } } });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.payload.mix).toEqual({ "accent-color": { all: { branded: false } } });
    const bent = buildKitSavePayload({ "not-a-component": { all: {} } } as never);
    expect(bent.ok).toBe(false);
    expect(buildKitResetPayload()).toEqual({ mix: {} });
  });

  it("source pins: the desk's kit panel downloads, saves, resets and shares on those rails", () => {
    expect(deskSource).toContain("<ThemeKitWorldPanel pack={pack} mode={viewMode} unlocked={unlocked} isLight={isLight} />");
    expect(deskSource).toContain("fetch(themeKitDownloadEndpoint(pack.id)");
    expect(deskSource).toContain("fetch(themeKitCustomizationsEndpoint(pack.id)");
    expect(deskSource).toContain('method: "PUT"');
    expect(deskSource).toContain("world-theme-kit-download-");
    expect(deskSource).toContain("worldThemePacksDesk.kitSavedMixFailed");
    expect(deskSource).toContain("worldThemePacksDesk.kitLocked");
  });
});

describe("theme-packs-desk — creator-made packs ride CreatorPacksSection's rails (B5-01)", () => {
  it("endpoint constants and builders are the section's exact paths", () => {
    expect(CREATOR_PACKS_ENDPOINT).toBe("/api/theme-packs/creator-packs");
    expect(creatorPackPublishEndpoint("cp1")).toBe("/api/theme-packs/creator-packs/cp1/publish");
    expect(creatorPackPurchaseEndpoint("cp1")).toBe("/api/theme-packs/creator-packs/cp1/purchase");
  });

  it("the base list is the 2D section's eight house packs, in its order — all real registry packs", () => {
    expect(CREATOR_PACK_BASE_IDS).toEqual([
      "golden-marble", "shark-tank", "golden-hour", "kings-set",
      "arcade-gold", "crimson-marble", "sapphire-marble", "emerald-marble",
    ]);
    for (const id of CREATOR_PACK_BASE_IDS) {
      expect(THEME_PACKS.some((p) => p.id === id), id).toBe(true);
    }
  });

  it("the create payload is the rail's exact body — name, base, price, empty mix", () => {
    expect(buildCreatorPackPayload("Midnight Royalty", "kings-set", 250)).toEqual({
      name: "Midnight Royalty",
      basePackId: "kings-set",
      priceVb: 250,
      mix: {},
    });
  });

  it("the store list parses honestly — bent rows drop, a bent payload is a failed read", () => {
    expect(parseCreatorPacks({
      packs: [
        { id: "cp1", name: "Neon Court", priceVb: 300, published: true, creatorUserId: "u2" },
        { id: "cp2", name: "Quiet Draft", published: false },
        { name: "No id" },
        { id: "cp3" },
        "junk",
      ],
    })).toEqual([
      { id: "cp1", name: "Neon Court", priceVb: 300, published: true, creatorUserId: "u2" },
      { id: "cp2", name: "Quiet Draft", priceVb: 0, published: false, creatorUserId: "" },
    ]);
    expect(parseCreatorPacks({ packs: [] })).toEqual([]);
    expect(parseCreatorPacks({})).toBeNull();
    expect(parseCreatorPacks(null)).toBeNull();
    expect(parseCreatorPacks([])).toBeNull();
  });

  it("the create answer's id reads through, or nothing", () => {
    expect(parseCreatedCreatorPackId({ id: "cp9" })).toBe("cp9");
    expect(parseCreatedCreatorPackId({ id: "" })).toBeNull();
    expect(parseCreatedCreatorPackId({ message: "nope" })).toBeNull();
    expect(parseCreatedCreatorPackId(null)).toBeNull();
  });

  it("source pins: the section creates, publishes and buys in-World on those rails", () => {
    expect(deskSource).toContain("<CreatorPacksWorldSection isLight={isLight} />");
    expect(deskSource).toContain('data-testid="world-creator-packs"');
    expect(deskSource).toContain("fetch(CREATOR_PACKS_ENDPOINT");
    expect(deskSource).toContain("fetch(creatorPackPublishEndpoint(createdId)");
    /* The purchase is the section's one charge: confirmedFetch
       with the pack's own price as the override — the 2D
       section's P4 shape — and a cancelled dialog sends nothing. */
    expect(deskSource).toContain("confirmedFetch(creatorPackPurchaseEndpoint(pack.id)");
    expect(deskSource).toContain("overrideCost: pack.priceVb");
    expect(deskSource).toContain("if (!res) return;");
    expect(deskSource).toContain("world-creator-pack-buy-");
    expect(deskSource).toContain("world-creator-pack-publish");
    /* A failed store read is named with a retry, never an
       invented empty store. */
    expect(deskSource).toContain("worldThemePacksDesk.creatorLoadFailed");
    expect(deskSource).toContain("setLoadFailed(true);");
  });
});
