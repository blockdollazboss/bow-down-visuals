/**
 * shop-discounts — the StandManager's per-shop discount codes
 * (Stack 50 wave 4, item B4-02: the My Shop page's
 * DiscountCodesCard, in-World). Pins:
 * (a) the rails are the 2D card's exact per-shop paths — and
 *     NEVER the storefront rail: the World's DiscountCodesDesk
 *     (/api/storefront/discounts) is a different feature and
 *     this seam shares nothing with it;
 * (b) the list parse is honest: a payload without a codes array
 *     is a failed read (null — the tab shows its failure state,
 *     never an invented "no codes"); rows narrow tolerantly and
 *     bent rows drop out;
 * (c) the create body carries the card's exact gates (code
 *     trims + uppercases, ≤32 chars, whole percent 1–90) and
 *     the CODE_TAKEN refusal is named apart;
 * (d) the toggle body is the opposite of the row's truth, and
 *     list updates apply only from confirmed writes;
 * (e) source pins: the tab docks in the StandManager (its own
 *     tab, lazy parse-gated load), the delete arms two-step,
 *     and ShopStands never routes a per-shop code through the
 *     storefront discounts rail.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  applyShopDiscountToggle,
  buildShopDiscountCreatePayload,
  buildShopDiscountTogglePayload,
  parseShopDiscounts,
  removeShopDiscount,
  shopDiscountCreateRefusal,
  shopDiscountPath,
  shopDiscountsPath,
  type ShopDiscountRow,
} from "./shop-discounts";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const standsSource = read("../../components/world/native/ShopStands.tsx");
const seamSource = read("./shop-discounts.ts");

const ROW: ShopDiscountRow = {
  id: "d1",
  code: "LAUNCH20",
  percentOff: 20,
  maxUses: -1,
  usedCount: 3,
  expiresAt: null,
  isActive: true,
  createdAt: "2026-11-01T00:00:00Z",
};

describe("shop-discounts — the rails are the per-shop card's own", () => {
  it("path builders are the exact per-shop paths", () => {
    expect(shopDiscountsPath("shop-1")).toBe("/api/shops/shop-1/discounts");
    expect(shopDiscountPath("shop-1", "d1")).toBe("/api/shops/shop-1/discounts/d1");
  });

  it("the seam never touches the storefront discounts rail (a different feature)", () => {
    expect(seamSource).not.toContain("/api/storefront/discounts");
    expect(seamSource).not.toContain("discounts-desk");
  });
});

describe("shop-discounts — the list parse is honest", () => {
  it("a well-formed payload narrows through", () => {
    expect(parseShopDiscounts({ codes: [ROW] })).toEqual([ROW]);
  });

  it("a payload without a codes array is a failed read — null, never an invented empty", () => {
    expect(parseShopDiscounts(null)).toBeNull();
    expect(parseShopDiscounts({})).toBeNull();
    expect(parseShopDiscounts({ codes: "nope" })).toBeNull();
    expect(parseShopDiscounts([])).toBeNull();
    expect(parseShopDiscounts({ codes: [] })).toEqual([]);
  });

  it("bent rows drop out; partial rows narrow tolerantly", () => {
    const parsed = parseShopDiscounts({
      codes: [
        { id: "d2", code: "HALF", percentOff: 50 },
        { code: "NOID", percentOff: 10 },
        { id: "d3", code: "BENT", percentOff: "10" },
        null,
      ],
    });
    expect(parsed).toEqual([
      { id: "d2", code: "HALF", percentOff: 50, maxUses: -1, usedCount: 0, expiresAt: null, isActive: false, createdAt: "" },
    ]);
  });
});

describe("shop-discounts — create gates, refusal, toggle, list truth", () => {
  it("the create payload is the card's exact body — code shouted, percent whole 1–90", () => {
    expect(buildShopDiscountCreatePayload(" launch20 ", "20")).toEqual({ code: "LAUNCH20", percentOff: 20 });
    expect(buildShopDiscountCreatePayload("", "20")).toBeNull();
    expect(buildShopDiscountCreatePayload("X".repeat(33), "20")).toBeNull();
    expect(buildShopDiscountCreatePayload("OK", "0")).toBeNull();
    expect(buildShopDiscountCreatePayload("OK", "91")).toBeNull();
    expect(buildShopDiscountCreatePayload("OK", "abc")).toBeNull();
  });

  it("CODE_TAKEN is the named refusal; other refusals are not renamed", () => {
    expect(shopDiscountCreateRefusal({ error: "CODE_TAKEN" })).toBe("taken");
    expect(shopDiscountCreateRefusal({ error: "OTHER" })).toBeNull();
    expect(shopDiscountCreateRefusal(null)).toBeNull();
  });

  it("the toggle body flips the row's truth; list updates apply per id only", () => {
    expect(buildShopDiscountTogglePayload(ROW)).toEqual({ isActive: false });
    expect(buildShopDiscountTogglePayload({ isActive: false })).toEqual({ isActive: true });
    const rows = [ROW, { ...ROW, id: "d2", code: "OTHER" }];
    const flipped = applyShopDiscountToggle(rows, "d2");
    expect(flipped[0]!.isActive).toBe(true);
    expect(flipped[1]!.isActive).toBe(false);
    expect(removeShopDiscount(rows, "d1")).toEqual([rows[1]]);
  });
});

describe("shop-discounts — the tab's wiring in the StandManager", () => {
  it("the tab exists, loads lazily on its rail, parse-gated", () => {
    expect(standsSource).toContain('data-testid="world-shop-manage-tab-discounts"');
    expect(standsSource).toContain('if (section === "discounts" && shopDiscounts === undefined) void loadShopDiscounts();');
    expect(standsSource).toContain("fetch(shopDiscountsPath(shop.id), { headers: await authHeaders() })");
    expect(standsSource).toContain("const parsed = parseShopDiscounts(data);");
    expect(standsSource).toContain('if (!parsed) throw new Error("discounts");');
    expect(standsSource).toContain("setShopDiscounts(null);");
  });

  it("render order: loading (undefined), failed (null) with retry, genuine empty, rows", () => {
    expect(standsSource).toContain("shopDiscounts === undefined || shopDiscountsBusy ? (");
    expect(standsSource).toContain('message={t("worldCommerceStands.shopDiscountsLoading")}');
    expect(standsSource).toContain("shopDiscounts === null ? (");
    expect(standsSource).toContain('title={t("worldCommerceStands.shopDiscountsFailedTitle")}');
    expect(standsSource).toContain("onRetry={() => { setShopDiscounts(undefined); void loadShopDiscounts(); }}");
    expect(standsSource).toContain("shopDiscounts.length === 0 ? (");
    expect(standsSource).toContain('data-testid="world-shop-discount-row"');
  });

  it("writes ride the seam bodies; the delete arms two-step, never a browser confirm", () => {
    expect(standsSource).toContain("buildShopDiscountCreatePayload(discountCodeDraft, discountPctDraft)");
    expect(standsSource).toContain("body: JSON.stringify(buildShopDiscountTogglePayload(row))");
    expect(standsSource).toContain("shopDiscountCreateRefusal(data)");
    expect(standsSource).toContain('data-testid="world-shop-discount-delete-confirm"');
    expect(standsSource).toContain("setConfirmingDiscountDeleteId(c.id)");
    expect(standsSource).not.toContain("window.confirm");
  });
});
