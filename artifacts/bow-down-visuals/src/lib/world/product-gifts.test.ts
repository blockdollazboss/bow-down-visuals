/**
 * product-gifts — the World product-gifting desks' pure logic
 * + placement (Stack 50 wave 4, item B4-11: GiftThisProductPanel
 * sending + GiftsForYou claiming, in-World). Pins:
 * (a) the rails are the 2D panels' exact paths;
 * (b) giftability mirrors the panel (and the server): gift
 *     cards, services and free products are never offered, and
 *     the picker parse drops them from a mixed store payload;
 * (c) the money math is the panel's: priceCents IS the Visual
 *     Bucs total at quantity, and the purchase body is the
 *     panel's exact body (optional fields only when given, a
 *     delivery date at 09:00 local);
 * (d) the mine parse is honest: a missing shelf is null (a
 *     failed load), unknown statuses drop out, and the
 *     claim/resend action rules mirror GiftsForYou;
 * (e) source pins: the send rides confirmedFetch with
 *     overrideCost (never a bare fetch), the claim desk reads
 *     /mine and posts claim/resend, neither desk touches the
 *     gift-card rails, and StationPanel stacks send under the
 *     Marketplace stand and claim under PurchasesDesk.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PRODUCT_GIFTS_MINE_PATH,
  PRODUCT_GIFTS_PURCHASE_PATH,
  buildGiftPurchaseBody,
  giftRecipientReady,
  giftTotalVb,
  isGiftableProduct,
  parseGiftNote,
  parseGiftableProducts,
  parseProductGiftsMine,
  productGiftClaimPath,
  productGiftResendPath,
  receivedGiftAction,
  sentGiftCanResend,
  storefrontProductsPath,
  type ProductGift,
} from "./product-gifts";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/ProductGiftingDesk.tsx");
const panelSource = read("../../components/world/StationPanel.tsx");
const giftCardsSource = read("../../components/world/native/GiftCardsDesk.tsx");

const GIFT: ProductGift = {
  id: "g1", productId: "p1", productTitle: "Beat Pack", storeName: "Maker",
  giftMessage: null, amountCents: 1200, claimableCents: 1200,
  status: "awaiting_claim", deliveryAt: "2026-11-20T09:00:00.000Z", resendCount: 0,
};

describe("product-gifts — the rails", () => {
  it("the paths are the panels' exact rails", () => {
    expect(PRODUCT_GIFTS_MINE_PATH).toBe("/api/product-gifts/mine");
    expect(PRODUCT_GIFTS_PURCHASE_PATH).toBe("/api/product-gifts/purchase");
    expect(productGiftClaimPath("g1")).toBe("/api/product-gifts/g1/claim");
    expect(productGiftResendPath("g1")).toBe("/api/product-gifts/g1/resend");
    expect(storefrontProductsPath("maker")).toBe("/api/storefront/products?slug=maker");
  });
});

describe("product-gifts — giftability and the picker", () => {
  it("the panel's three refusals are never giftable", () => {
    expect(isGiftableProduct({ id: "1", title: "X", kind: "digital", priceCents: 500 })).toBe(true);
    expect(isGiftableProduct({ id: "1", title: "X", kind: "gift_card", priceCents: 500 })).toBe(false);
    expect(isGiftableProduct({ id: "1", title: "X", kind: "service", priceCents: 500 })).toBe(false);
    expect(isGiftableProduct({ id: "1", title: "X", kind: "digital", priceCents: 0 })).toBe(false);
  });

  it("a mixed store payload narrows to its giftable products only", () => {
    const rows = parseGiftableProducts({
      products: [
        { id: "p1", title: "Beat Pack", kind: "digital", priceCents: 1200 },
        { id: "p2", title: "Card", kind: "gift_card", priceCents: 2500 },
        { id: "p3", title: "Session", kind: "service", priceCents: 5000 },
        { id: "p4", title: "Freebie", kind: "digital", priceCents: 0 },
        { title: "No id", kind: "digital", priceCents: 100 },
      ],
    });
    expect(rows?.map((p) => p.id)).toEqual(["p1"]);
  });

  it("no products array is a failed read, never an invented empty store", () => {
    expect(parseGiftableProducts(null)).toBeNull();
    expect(parseGiftableProducts({})).toBeNull();
    expect(parseGiftableProducts({ products: "x" })).toBeNull();
    expect(parseGiftableProducts({ products: [] })).toEqual([]);
  });
});

describe("product-gifts — the money and the purchase body", () => {
  it("the total is list price × quantity, in Visual Bucs", () => {
    const p = { id: "p1", title: "Beat Pack", kind: "digital", priceCents: 1200 };
    expect(giftTotalVb(p, 1)).toBe(1200);
    expect(giftTotalVb(p, 3)).toBe(3600);
    expect(giftTotalVb(p, 0)).toBe(1200);
  });

  it("the body is the panel's exact body — optionals only when given", () => {
    const bare = buildGiftPurchaseBody({
      productId: "p1", recipientEmail: " them@example.com ", giftMessage: "",
      deliveryDate: "", quantity: 2, idempotencyKey: "gift-key-1",
    });
    expect(bare).toEqual({
      productId: "p1", recipientEmail: "them@example.com", quantity: 2,
      idempotencyKey: "gift-key-1",
    });
    const full = buildGiftPurchaseBody({
      productId: "p1", recipientEmail: "them@example.com", giftMessage: " For you ",
      deliveryDate: "2026-12-25", quantity: 1, idempotencyKey: "gift-key-2",
    });
    expect(full["giftMessage"]).toBe("For you");
    expect(full["deliveryAt"]).toBe(new Date("2026-12-25T09:00:00").toISOString());
  });

  it("the recipient gate refuses an obvious non-address", () => {
    expect(giftRecipientReady("them@example.com")).toBe(true);
    expect(giftRecipientReady("")).toBe(false);
    expect(giftRecipientReady("them")).toBe(false);
    expect(giftRecipientReady("them@example")).toBe(false);
  });
});

describe("product-gifts — mine, honestly parsed", () => {
  it("received + sent narrow through with the presented fields", () => {
    const mine = parseProductGiftsMine({ received: [GIFT], sent: [{ ...GIFT, id: "g2", status: "claimed" }] });
    expect(mine?.received[0]?.productTitle).toBe("Beat Pack");
    expect(mine?.received[0]?.claimableCents).toBe(1200);
    expect(mine?.sent[0]?.status).toBe("claimed");
  });

  it("a missing shelf is a failed load, never an invented 'no gifts'", () => {
    expect(parseProductGiftsMine(null)).toBeNull();
    expect(parseProductGiftsMine({ received: [] })).toBeNull();
    expect(parseProductGiftsMine({ sent: [] })).toBeNull();
    expect(parseProductGiftsMine({ received: [], sent: [] })).toEqual({ received: [], sent: [] });
  });

  it("a gift with an unknown status drops out rather than rendering invented", () => {
    const mine = parseProductGiftsMine({
      received: [{ ...GIFT, status: "lost" }, GIFT],
      sent: [],
    });
    expect(mine?.received.map((g) => g.id)).toEqual(["g1"]);
  });

  it("the action rules mirror GiftsForYou", () => {
    expect(receivedGiftAction(GIFT)).toBe("claim");
    expect(receivedGiftAction({ ...GIFT, status: "scheduled" })).toBe("scheduled");
    expect(receivedGiftAction({ ...GIFT, status: "claimed" })).toBe("claimed");
    expect(sentGiftCanResend(GIFT)).toBe(true);
    expect(sentGiftCanResend({ ...GIFT, status: "scheduled" })).toBe(true);
    expect(sentGiftCanResend({ ...GIFT, status: "claimed" })).toBe(false);
  });

  it("the note narrows to the rail's own words or null", () => {
    expect(parseGiftNote({ note: "Gift sent." })).toBe("Gift sent.");
    expect(parseGiftNote({})).toBeNull();
    expect(parseGiftNote(null)).toBeNull();
  });
});

describe("product-gifts — desk + placement pins", () => {
  it("the send rides the confirmed spend seam at the shown total — never a bare fetch", () => {
    expect(deskSource).toContain("useConfirmedApi()");
    expect(deskSource).toContain("confirmedFetch(PRODUCT_GIFTS_PURCHASE_PATH");
    expect(deskSource).toContain("overrideCost: total");
    expect(deskSource).toContain("buildGiftPurchaseBody");
    /* A cancelled confirmation is a no-send, not an error. */
    expect(deskSource).toContain("if (res === null) return;");
  });

  it("the claim desk reads /mine and posts claim + resend on the gift rails", () => {
    expect(deskSource).toContain("PRODUCT_GIFTS_MINE_PATH");
    expect(deskSource).toContain("productGiftClaimPath(id)");
    expect(deskSource).toContain("productGiftResendPath(id)");
    expect(deskSource).toContain('data-testid="world-product-gifts-failed"');
    expect(deskSource).toContain('data-testid="world-product-gift-send-store-failed"');
  });

  it("product gifting stays distinct from gift CARDS — no gift-card rail is touched", () => {
    expect(deskSource).not.toContain("/api/gift-cards");
    expect(deskSource).toContain("worldProductGifts.sendTagline");
    expect(giftCardsSource).not.toContain("/api/product-gifts");
  });

  it("StationPanel stacks send under the shop stand and claim under PurchasesDesk", () => {
    expect(panelSource).toContain('import("@/components/world/native/ProductGiftingDesk")');
    const standAt = panelSource.indexOf("<ShopStand");
    const sendAt = panelSource.indexOf("<ProductGiftSendDesk");
    expect(standAt).toBeGreaterThan(-1);
    expect(sendAt).toBeGreaterThan(standAt);
    const purchasesAt = panelSource.indexOf("<PurchasesDesk");
    const claimAt = panelSource.indexOf("<ProductGiftsDesk");
    expect(purchasesAt).toBeGreaterThan(-1);
    expect(claimAt).toBeGreaterThan(purchasesAt);
  });
});
