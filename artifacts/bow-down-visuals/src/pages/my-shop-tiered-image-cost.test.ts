/**
 * R2-D02 — tier-aware product-image quote (Stack 1000 Round 2, Lane D).
 *
 * The premium product image button correctly says "Premium · 200 Visual
 * Bucs", but the spend-confirmation dialog quoted 100 and the post-spend
 * toast said "100 Visual Bucs spent", while the server charges 200 for
 * the premium tier (shops.ts: premium ? SHOP_IMAGE_PREMIUM_CREDITS (200)
 * : SHOP_IMAGE_STANDARD_CREDITS (100)). The caller passed no
 * overrideCost, so the dialog read the flat registry row
 * ("/api/shops/ai/product-image" cost 100).
 *
 * Fix: the generateProductImage caller passes a tier-aware overrideCost
 * (premium 200, standard 100). The hook resolves
 * `overrideCost ?? registered?.cost` and the toast prints the resolved
 * paidCost, so the caller fix covers both dialog and toast with no hook
 * change. Registry row and server charge untouched.
 *
 * The FE suite runs in node (no DOM), so these pins are in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const myShop = readFileSync(new URL("./my-shop.tsx", import.meta.url), "utf8");
const hook = readFileSync(new URL("../hooks/use-confirmed-api.ts", import.meta.url), "utf8");
const registry = readFileSync(new URL("../lib/credit-costs.ts", import.meta.url), "utf8");

describe("R2-D02: product-image spend quote is tier-aware", () => {
  it("generateProductImage passes a tier-aware overrideCost (premium 200, standard 100)", () => {
    const fn = myShop.slice(myShop.indexOf("async function generateProductImage"));
    expect(fn).toContain('confirmedFetch("/api/shops/ai/product-image"');
    expect(fn).toContain('overrideCost: tier === "premium" ? 200 : 100,');
  });

  it("the flat registry row stays 100 — the tier lives in the caller, not the registry", () => {
    expect(registry).toContain('"/api/shops/ai/product-image": { cost: 100, feature: "Product Image" }');
  });

  it("the hook resolves overrideCost first, so the dialog and toast quote the override", () => {
    expect(hook).toContain("const cost = overrideCost ?? registered?.cost ?? 0;");
    expect(hook).toContain("if (response.ok && paidCall) {");
    expect(hook).toContain("Visual Bucs spent");
  });

  it("the buttons still quote the right tier prices (standard 100, premium 200)", () => {
    expect(myShop).toContain('generateProductImage("standard")');
    expect(myShop).toContain('generateProductImage("premium")');
    expect(myShop).toContain('t("myShop.aiImage100")');
    expect(myShop).toContain('t("myShop.premium200")');
  });
});
