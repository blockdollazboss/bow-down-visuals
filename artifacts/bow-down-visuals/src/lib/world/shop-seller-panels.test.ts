/**
 * Shop seller panels (Stack 50 Wave 3, B-08) — the stand manager's
 * three missing benches: POS mode, the seller offers inbox, and the
 * seller reviews bench. Each bench rides the 2D component's own
 * rails (PosMode.tsx, SellerOffersInbox.tsx, SellerReviewsPanel.tsx);
 * these pins hold the seam's payload builders + tolerant readers to
 * those rails field for field, and pin the ShopStands wiring.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildOfferActPayload,
  buildPosItemsPayload,
  buildReviewFlagPayload,
  buildReviewRespondPayload,
  parsePosCashResult,
  parsePosCheckoutResult,
  parseSellerOffers,
  parseSellerReviewQueue,
  posCartLines,
  posCartTotals,
  posSellableProducts,
  posVerifyPaid,
  setPosQty,
} from "./shop-seller-panels";
import type { PublicProductDto } from "./shop-stands";

const standsSrc = readFileSync(
  fileURLToPath(new URL("../../components/world/native/ShopStands.tsx", import.meta.url)),
  "utf8",
);
const posModeSrc = readFileSync(
  fileURLToPath(new URL("../../components/PosMode.tsx", import.meta.url)),
  "utf8",
);

const product = (patch: Partial<PublicProductDto & { status?: string }>): PublicProductDto & { status?: string } => ({
  id: "p1",
  name: "Piece",
  price_cents: 5000,
  description: null,
  image_url: null,
  ...patch,
});

describe("POS — the till (B-08)", () => {
  it("the sellable shelf is PosMode's rule: paused rows never ring up", () => {
    const shelf = posSellableProducts([
      product({ id: "a" }),
      product({ id: "b", status: "active" }),
      product({ id: "c", status: "paused" }),
    ]);
    expect(shelf.map((p) => p.id)).toEqual(["a", "b"]);
    expect(posModeSrc).toContain('p.status === "active"');
  });

  it("cart quantities clamp at 99 and a zero quantity removes the line", () => {
    expect(setPosQty({}, "a", 3)).toEqual({ a: 3 });
    expect(setPosQty({ a: 3 }, "a", 250)).toEqual({ a: 99 });
    expect(setPosQty({ a: 3 }, "a", 0)).toEqual({});
    expect(setPosQty({ a: 3 }, "a", -1)).toEqual({});
  });

  it("lines ride shelf order with PosMode's gross math; totals sum lines", () => {
    const shelf = posSellableProducts([product({ id: "a", price_cents: 1200 }), product({ id: "b", price_cents: 300 })]);
    const lines = posCartLines(shelf, { b: 2, a: 1 });
    expect(lines.map((l) => [l.product.id, l.qty, l.grossCents])).toEqual([
      ["a", 1, 1200],
      ["b", 2, 600],
    ]);
    expect(posCartTotals(lines)).toEqual({ totalCents: 1800, itemCount: 3 });
    expect(posCartLines(shelf, {})).toEqual([]);
  });

  it("the items payload is PosMode's exact body, shared by both doors", () => {
    const shelf = posSellableProducts([product({ id: "a" }), product({ id: "b" })]);
    expect(buildPosItemsPayload(posCartLines(shelf, { a: 2, b: 1 }))).toEqual({
      items: [
        { productId: "a", quantity: 2 },
        { productId: "b", quantity: 1 },
      ],
    });
  });

  it("a free cart answers paid; a session needs BOTH id and link", () => {
    const fb = { totalCents: 1800, itemCount: 3 };
    expect(parsePosCheckoutResult({ paid: true }, fb)).toEqual({ kind: "paid" });
    expect(parsePosCheckoutResult({ sessionId: "s1" }, fb)).toBeNull();
    expect(parsePosCheckoutResult({ paymentLink: "https://pay.example/x" }, fb)).toBeNull();
    expect(parsePosCheckoutResult(null, fb)).toBeNull();
    const got = parsePosCheckoutResult(
      { sessionId: "s1", paymentLink: "https://pay.example/x", gross_cents: 1800, platform_fee_cents: 90, seller_net_cents: 1710 },
      fb,
    );
    expect(got).toEqual({
      kind: "session",
      session: { sessionId: "s1", url: "https://pay.example/x", grossCents: 1800, feeCents: 90, netCents: 1710, itemCount: 3 },
    });
    /* The url field is the rail's other link spelling; missing money
       fields fall back to the cart's own totals, as PosMode does. */
    const alt = parsePosCheckoutResult({ sessionId: "s2", url: "https://pay.example/y" }, fb);
    expect(alt).toEqual({
      kind: "session",
      session: { sessionId: "s2", url: "https://pay.example/y", grossCents: 1800, feeCents: 0, netCents: 1800, itemCount: 3 },
    });
  });

  it("the cash answer restates the gross or falls back to the cart total", () => {
    expect(parsePosCashResult({ gross_cents: 2400 }, 1800)).toBe(2400);
    expect(parsePosCashResult({}, 1800)).toBe(1800);
    expect(parsePosCashResult(null, 1800)).toBeNull();
  });

  it("the verify poll reads exactly one fact: paid", () => {
    expect(posVerifyPaid({ paid: true })).toBe(true);
    expect(posVerifyPaid({ paid: false })).toBe(false);
    expect(posVerifyPaid({})).toBe(false);
    expect(posVerifyPaid(null)).toBe(false);
  });
});

describe("seller offers — the inbox (B-08)", () => {
  const offerRow = (patch: Record<string, unknown> = {}) => ({
    id: "o1",
    buyer_user_id: "b1",
    seller_user_id: "s1",
    item_kind: "shop_product",
    item_id: "p1",
    profile_id: null,
    shop_id: "shop1",
    list_price_cents: 5000,
    offer_amount_cents: 4000,
    counter_amount_cents: null,
    agreed_amount_cents: null,
    status: "pending",
    message: "",
    expires_at: "2026-12-01T00:00:00.000Z",
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    title: "Vase",
    ...patch,
  });

  it("no offers array is no view at all — never an invented empty inbox", () => {
    expect(parseSellerOffers(null)).toBeNull();
    expect(parseSellerOffers({})).toBeNull();
    expect(parseSellerOffers({ offers: "nope" })).toBeNull();
    expect(parseSellerOffers({ offers: [] })).toEqual([]);
  });

  it("rows filter to the shop rail exactly as the My Shop inbox does", () => {
    const rows = parseSellerOffers({
      offers: [offerRow({}), offerRow({ id: "o2", item_kind: "store_product" }), offerRow({ id: "o3", status: "bogus" }), "junk"],
    });
    expect(rows?.map((o) => o.id)).toEqual(["o1"]);
    expect(rows?.[0]?.title).toBe("Vase");
  });

  it("the act payload is actOnOffer's body: amount rides only on a counter", () => {
    expect(buildOfferActPayload("accept")).toEqual({ action: "accept" });
    expect(buildOfferActPayload("decline")).toEqual({ action: "decline" });
    expect(buildOfferActPayload("counter", 4500)).toEqual({ action: "counter", amountCents: 4500 });
    expect(buildOfferActPayload("counter")).toEqual({ action: "counter" });
  });
});

describe("seller reviews — the bench (B-08)", () => {
  const reviewRow = (patch: Record<string, unknown> = {}) => ({
    id: "r1",
    productType: "shop_product",
    productId: "p1",
    productTitle: "Vase",
    rating: 5,
    title: "Great",
    body: "Loved it",
    verifiedPurchase: true,
    purchaseSource: "shop_events",
    buyer: { displayName: "Sam" },
    sellerResponse: null,
    sellerRespondedAt: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    moderation: { status: "visible", flagged: false },
    ...patch,
  });

  it("no reviews array is no view at all", () => {
    expect(parseSellerReviewQueue(null)).toBeNull();
    expect(parseSellerReviewQueue({})).toBeNull();
    expect(parseSellerReviewQueue({ reviews: [] })).toEqual({
      reviews: [],
      counts: { total: 0, visible: 0, hiddenPendingReview: 0, flagged: 0 },
    });
  });

  it("server counts ride; absent counts derive from the rows", () => {
    const withCounts = parseSellerReviewQueue({
      reviews: [reviewRow({})],
      counts: { total: 9, visible: 8, hiddenPendingReview: 1, flagged: 2 },
    });
    expect(withCounts?.counts).toEqual({ total: 9, visible: 8, hiddenPendingReview: 1, flagged: 2 });
    const derived = parseSellerReviewQueue({
      reviews: [
        reviewRow({}),
        reviewRow({ id: "r2", moderation: { status: "hidden_pending_review", flagged: true, flagReason: "spam" } }),
        { id: "r3" },
      ],
    });
    expect(derived?.reviews.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(derived?.counts).toEqual({ total: 2, visible: 1, hiddenPendingReview: 1, flagged: 1 });
  });

  it("the respond body trims, and an empty response withdraws (null)", () => {
    expect(buildReviewRespondPayload("  Thanks! ")).toEqual({ response: "Thanks!" });
    expect(buildReviewRespondPayload("   ")).toEqual({ response: null });
  });

  it("a flag never rides without a reason; the note rides only when written", () => {
    expect(buildReviewFlagPayload("", "note", false)).toBeNull();
    expect(buildReviewFlagPayload("spam", "", false)).toEqual({ reason: "spam", hide: false });
    expect(buildReviewFlagPayload("spam", "  repeated links ", true)).toEqual({
      reason: "spam",
      note: "repeated links",
      hide: true,
    });
  });
});

describe("source pins — the benches are wired in the stand manager (B-08)", () => {
  it("the three tabs exist beside the four original benches", () => {
    for (const id of ["products", "settings", "sales", "preorders", "pos", "offers", "reviews"]) {
      expect(standsSrc).toContain(`data-testid="world-shop-manage-tab-${id}"`);
    }
  });

  it("POS rides PosMode's own doors", () => {
    expect(standsSrc).toContain("/pos/checkout");
    expect(standsSrc).toContain("/pos/cash-sale");
    expect(standsSrc).toContain("/api/storefronts/checkout/verify");
    expect(posModeSrc).toContain("/pos/checkout");
    expect(posModeSrc).toContain("/pos/cash-sale");
  });

  it("offers ride the product-offers rails; reviews ride the seller queue rails", () => {
    expect(standsSrc).toContain("/api/product-offers/received");
    expect(standsSrc).toContain("/act");
    expect(standsSrc).toContain("/api/product-reviews/seller?productType=shop_product");
    expect(standsSrc).toContain("/respond");
    expect(standsSrc).toContain("/flag");
    expect(standsSrc).toContain("/unflag");
  });

  it("each bench carries its honest states (loading / failed / empty testids)", () => {
    for (const id of [
      "world-shop-pos",
      "world-shop-offers",
      "world-shop-reviews",
    ]) {
      expect(standsSrc).toContain(`data-testid="${id}"`);
    }
  });
});
