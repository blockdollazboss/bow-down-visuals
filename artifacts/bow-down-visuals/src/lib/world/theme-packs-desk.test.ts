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
 *     StationPanel stacks the desk in the account stack, and
 *     the desk never touches the wallpaper-generation rails
 *     (WallpapersDesk is a different feature).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { THEME_PACK_PRICE_VB } from "@/lib/theme-packs";
import {
  THEME_PACKS_PURCHASE_ENDPOINT,
  THEME_PACKS_STATE_ENDPOINT,
  THEME_PACK_WORLD_PRICE_VB,
  buildThemePackPurchasePayload,
  parseThemePackPurchase,
  parseThemePacksState,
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

  it("the desk never touches the wallpaper-generation rails (a different feature)", () => {
    expect(deskSource).not.toContain("/api/wallpapers/render");
    expect(deskSource).not.toContain("/api/wallpapers/pack-download");
    expect(read("./theme-packs-desk.ts")).not.toContain("/api/wallpapers/");
  });
});
