/**
 * shop-stands — the Shop Stand pattern's pure logic (NATIVE-PLAN
 * §3.3 + §3.9). Pins:
 * (a) the checkout transfer is ONE uniform label on every stand,
 *     and the hosted URL is read off a checkout payload only when
 *     it is a real http(s) URL (branding's `checkoutUrl`,
 *     memberships' `url`) — free/demo/recorded completions carry
 *     none and stay in-world;
 * (b) the Marketplace cart joins lines to products honestly
 *     (vanished products and zero-qty lines drop out) and totals
 *     from the products' own server prices;
 * (c) recorded Marketplace sales sum into one receipt (gross /
 *     platform fee / seller net) exactly as the shop page totals
 *     its per-line checkouts;
 * (d) the Branding cart never carts a quote-only good, merges
 *     identical variants capped at 99, and the order payload is
 *     the page's exact shape (rug logo rides as designUrl);
 * (e) Crown cards show only active tiers, price labels read the
 *     server DTO's own amounts per period, trials exist only on
 *     paid trial-enabled tiers, and a creator id parses from a
 *     bare id or a pasted join link — never from anything else.
 * (f) Stand management (Stack-4 #7): ownership is proven ONLY by
 *     the caller's own /api/shops/mine list carrying the open
 *     shop's id (an unlanded read proves nothing); the product
 *     payload builders are the My Shop page's exact bodies; the
 *     list changes only from server-confirmed rows; and the AI
 *     helpers' displayed prices agree with the shared credit-cost
 *     registry and the server constants they mirror.
 * (g) Stand settings + sales (Stack-4 wave-2 #6): the settings and
 *     create forms ride the page's exact PATCH/POST bodies under
 *     gates mirroring the rails' own schemas; the sales view
 *     parses the owner-scoped analytics payload honestly (junk
 *     rows drop, a totals-less payload is no view at all, pending
 *     checkouts never fold into sales); shop deletion is the same
 *     two-step discipline as product deletion; custom domains stay
 *     website-side and the stand says so.
 * (h) The seller's whole picture (Parity P3, par-seller-stand):
 *     GET /api/earnings parses under the rail's own honesty
 *     contract — an errored source keeps NULL totals (never a
 *     fake 0) and marks the picture partial; stream tips stay in
 *     Visual Bucs, never folded into the USD headline; tip-jar
 *     intents ride as pending, not earnings; a payload without an
 *     honest headline is no picture at all. Display-only — the
 *     stand computes no money number of its own.
 * (i) Pre-orders (Stack 50 Wave 2, W2-13): the state derivation
 *     mirrors the server's preorderStateOf + the 2D badge gate
 *     (flag alone, or a release with no flag, is not a pre-order;
 *     the badge lives only while the release is ahead); a
 *     made-to-order product is never carted (the checkout rail
 *     refuses the whole cart over one) and reserves through the
 *     2D form's exact payload, charging nothing; the seller's
 *     physical-preorder bench parses the selling rail tolerantly
 *     (a payload without a preorders array is no view at all) and
 *     its proof door opens in exactly the 2D panel's states, with
 *     a blank proof URL never riding.
 *
 * Source pins (contract style): the stands wire the exact server
 * endpoints §3.3 names, the checkout opens its hosted page in a
 * NEW TAB only, and the dispatch replaces the placeholder for the
 * three shop stations — and no other pattern.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CHECKOUT_TRANSFER_LABEL,
  CONTACT_FOR_QUOTE_LABEL,
  detailedMarketCart,
  marketCartTotalCents,
  marketCartCount,
  marketOrderFromPayload,
  marketPendingKey,
  sumMarketReceipts,
  hostedCheckoutUrl,
  checkoutCompletedInWorld,
  isQuoteOnly,
  addBrandingCartLine,
  setBrandingCartQty,
  brandingCartTotalCents,
  brandingOrderPayload,
  brandingShippingComplete,
  brandingOrderStatusLabel,
  brandingDesignComplete,
  activeMembershipTiers,
  tierPriceLabel,
  tierAnnualSavingLabel,
  tierOffersTrial,
  parseCreatorUserId,
  parseClubDirectory,
  clubStartingLabel,
  parseRecipientUserId,
  membershipCheckoutPayload,
  membershipPendingKey,
  parseMembershipPending,
  membershipVerifyState,
  parseMineShops,
  isOwnStand,
  SHOP_AI_DESCRIPTION_COST_VB,
  SHOP_AI_IMAGE_STANDARD_COST_VB,
  SHOP_AI_IMAGE_PREMIUM_COST_VB,
  emptyProductForm,
  productFormFromDto,
  productFormProblem,
  buildProductPayload,
  buildProductDescriptionPayload,
  buildProductImagePayload,
  parseAiDescription,
  parseAiImageUrl,
  aiOutOfCredits,
  parseDeliverableUpload,
  parseOwnerProducts,
  savedProductDto,
  applyProductSave,
  removeProduct,
  SHOP_AI_SHOP_DESCRIPTION_COST_VB,
  SHOP_NAME_MAX,
  SHOP_TAGLINE_MAX,
  SHOP_DESCRIPTION_MAX,
  SHOP_HANDLE_MIN,
  SHOP_HANDLE_MAX,
  emptyShopSettingsForm,
  shopSettingsFormFromShop,
  shopSettingsProblem,
  buildShopSettingsPayload,
  savedShopDto,
  parseShopPixels,
  shopPixelsFormFromShop,
  shopPixelsProblem,
  buildShopPixelsPayload,
  parseShopBumpConfig,
  parseOwnerProduct,
  parseOwnerProductList,
  managerProductRows,
  buildProductStatusPayload,
  buildShopBumpPayload,
  parseShopBumpSave,
  productIsPaused,
  emptyShopCreateForm,
  shopCreateProblem,
  buildShopCreatePayload,
  buildShopDescriptionPayload,
  parseShopAnalytics,
  recentShopSales,
  recentShopPending,
  maxDailyViews,
  SHOP_SALES_SHOWN,
  parseSellerEarnings,
  sellerEarningsRows,
  productPreorderState,
  isMadeToOrderProduct,
  cartWithoutMadeToOrder,
  emptyReserveAddress,
  reserveAddressComplete,
  buildReservePayload,
  parsePhysicalPreorders,
  physicalPreorderCanProof,
  buildProofPayload,
  PHYSICAL_PREORDER_STATUS_KEY,
  type BrandingCartLine,
  type MembershipTierDto,
  type MineShopDto,
  type PublicProductDto,
  type ShopAnalytics,
} from "./shop-stands";
import { BRANDING_PRODUCTS, BRANDING_DESIGN_COST } from "@/lib/branding-shop";
import { getCreditCost } from "@/lib/credit-costs";

const standsSrc = readFileSync(
  fileURLToPath(new URL("../../components/world/native/ShopStands.tsx", import.meta.url)),
  "utf8",
);
const shopPageSrc = readFileSync(
  fileURLToPath(new URL("../../pages/shop.tsx", import.meta.url)),
  "utf8",
);
const panelSrc = readFileSync(
  fileURLToPath(new URL("../../components/world/StationPanel.tsx", import.meta.url)),
  "utf8",
);
/* Stack-200 hardening C (item 31): PanelBoundary was extracted from
   StationPanel.tsx into its own module — the pass-through pin below
   reads it there now. */
const panelBoundarySrc = readFileSync(
  fileURLToPath(new URL("../../components/world/panel-boundary.ts", import.meta.url)),
  "utf8",
);
const nativeCardSrc = readFileSync(
  fileURLToPath(new URL("../../components/world/native/NativeCard.tsx", import.meta.url)),
  "utf8",
);
const enCatalog = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../locales/en.json", import.meta.url)), "utf8"),
) as { worldCommerceStands: Record<string, string> };

describe("the checkout transfer seam (§3.9)", () => {
  it("is one uniform label, naming the website as the destination", () => {
    expect(CHECKOUT_TRANSFER_LABEL).toBe("Continue to checkout on the website");
    expect(CONTACT_FOR_QUOTE_LABEL).toBe("Contact for quote");
  });

  it("reads the hosted URL off either checkout payload shape", () => {
    expect(hostedCheckoutUrl({ checkoutUrl: "https://checkout.stripe.com/c/pay_1" })).toBe(
      "https://checkout.stripe.com/c/pay_1",
    );
    expect(hostedCheckoutUrl({ url: "https://checkout.stripe.com/c/pay_2" })).toBe(
      "https://checkout.stripe.com/c/pay_2",
    );
  });

  it("never invents a URL from a receipt, a flag, or junk", () => {
    expect(hostedCheckoutUrl({ saleId: "s1", gross_cents: 100 })).toBeNull();
    expect(hostedCheckoutUrl({ free: true })).toBeNull();
    expect(hostedCheckoutUrl({ mock: true, demo: true })).toBeNull();
    expect(hostedCheckoutUrl({ url: "javascript:alert(1)" })).toBeNull();
    expect(hostedCheckoutUrl({ checkoutUrl: "" })).toBeNull();
    expect(hostedCheckoutUrl(null)).toBeNull();
    expect(hostedCheckoutUrl("https://checkout.stripe.com/x")).toBeNull();
  });

  it("recognizes the completions that finish in-world (free tier, demo mode)", () => {
    expect(checkoutCompletedInWorld({ free: true })).toBe(true);
    expect(checkoutCompletedInWorld({ mock: true })).toBe(true);
    expect(checkoutCompletedInWorld({ demo: true })).toBe(true);
    expect(checkoutCompletedInWorld({ url: "https://x.test" })).toBe(false);
    expect(checkoutCompletedInWorld({})).toBe(false);
    expect(checkoutCompletedInWorld(null)).toBe(false);
  });
});

const PRODUCTS: PublicProductDto[] = [
  { id: "p1", name: "Hoodie", price_cents: 4999, description: null, image_url: null },
  { id: "p2", name: "Cap", price_cents: 2799, description: "Snapback", image_url: null },
];

describe("the Marketplace cart", () => {
  it("joins lines to products and drops vanished/zero lines", () => {
    const detailed = detailedMarketCart(
      [
        { productId: "p1", qty: 2 },
        { productId: "gone", qty: 1 },
        { productId: "p2", qty: 0 },
      ],
      PRODUCTS,
    );
    expect(detailed.map((l) => l.productId)).toEqual(["p1"]);
    expect(detailed[0]!.product.name).toBe("Hoodie");
  });

  it("totals and counts from the products' own prices", () => {
    const detailed = detailedMarketCart(
      [
        { productId: "p1", qty: 2 },
        { productId: "p2", qty: 1 },
      ],
      PRODUCTS,
    );
    expect(marketCartTotalCents(detailed)).toBe(2 * 4999 + 2799);
    expect(marketCartCount(detailed)).toBe(3);
  });

  it("sums per-line sale receipts into one honest receipt", () => {
    const total = sumMarketReceipts([
      { gross_cents: 9998, platform_fee_cents: 1000, seller_net_cents: 8998, platform_fee_pct: 10 },
      { gross_cents: 2799, platform_fee_cents: 280, seller_net_cents: 2519, platform_fee_pct: 10 },
    ]);
    expect(total).toEqual({
      gross_cents: 12797,
      platform_fee_cents: 1280,
      seller_net_cents: 11517,
      platform_fee_pct: 10,
    });
    expect(sumMarketReceipts([]).gross_cents).toBe(0);
  });
});

const TEE: BrandingCartLine = { product: "tshirt", color: "black", size: "M", qty: 1 };

describe("the Branding cart", () => {
  it("quote-only goods are never carted — the premium rug stays quote-only", () => {
    expect(isQuoteOnly("rug-premium")).toBe(true);
    expect(BRANDING_PRODUCTS.filter((p) => p.quoteOnly).map((p) => p.key)).toEqual(["rug-premium"]);
    const cart = addBrandingCartLine([], { product: "rug-premium", color: "gold", size: "Custom shape", qty: 1 });
    expect(cart).toEqual([]);
  });

  it("merges identical variants and caps qty at 99", () => {
    let cart = addBrandingCartLine([], TEE);
    cart = addBrandingCartLine(cart, { ...TEE, qty: 2 });
    expect(cart).toHaveLength(1);
    expect(cart[0]!.qty).toBe(3);
    cart = addBrandingCartLine(cart, { ...TEE, size: "L" });
    expect(cart).toHaveLength(2);
    cart = addBrandingCartLine(cart, { ...TEE, qty: 500 });
    expect(cart[0]!.qty).toBe(99);
  });

  it("qty zero removes the line; totals use the catalog's real prices", () => {
    let cart = addBrandingCartLine([], { ...TEE, qty: 2 });
    cart = addBrandingCartLine(cart, { product: "mug", color: "gold", size: "11oz", qty: 1 });
    expect(brandingCartTotalCents(cart)).toBe(2 * 2499 + 1699);
    cart = setBrandingCartQty(cart, 0, 0);
    expect(cart.map((l) => l.product)).toEqual(["mug"]);
    expect(setBrandingCartQty(cart, 9, 3)).toBe(cart);
  });

  it("builds the page's exact order payload — rug logo rides as designUrl", () => {
    const payload = brandingOrderPayload(
      [{ product: "rug", color: "black", size: "2x3 ft", qty: 1, logoUrl: "https://cdn.test/logo.png" }, TEE],
      { name: " A ", email: "a@b.co", address: "1 St", city: " NYC ", state: "NY", zip: "10001" },
    );
    expect(payload.items).toEqual([
      { product: "rug", color: "black", size: "2x3 ft", qty: 1, designUrl: "https://cdn.test/logo.png" },
      { product: "tshirt", color: "black", size: "M", qty: 1 },
    ]);
    expect(payload.name).toBe("A");
    expect(payload.city).toBe("NYC");
  });

  it("shipping is complete only when every field is filled", () => {
    const full = { name: "A", email: "a@b.co", address: "1", city: "C", state: "S", zip: "Z" };
    expect(brandingShippingComplete(full)).toBe(true);
    expect(brandingShippingComplete({ ...full, zip: "  " })).toBe(false);
  });

  it("order statuses read in plain words; the design form needs name, niche, products", () => {
    expect(brandingOrderStatusLabel("in_production")).toBe("In production");
    expect(brandingOrderStatusLabel("received")).toBe("Received");
    expect(brandingOrderStatusLabel("some_new_state")).toBe("some new state");
    expect(BRANDING_DESIGN_COST).toBe(200);
    expect(brandingDesignComplete({ brandName: "X", niche: "rap", style: "bold", products: ["mug"] })).toBe(true);
    expect(brandingDesignComplete({ brandName: " ", niche: "rap", style: "bold", products: ["mug"] })).toBe(false);
    expect(brandingDesignComplete({ brandName: "X", niche: "rap", style: "bold", products: [] })).toBe(false);
  });
});

const TIER: MembershipTierDto = {
  id: "t1",
  creatorUserId: "11111111-1111-4111-8111-111111111111",
  name: "Front Row",
  priceDollars: 10,
  priceCents: 1000,
  description: "",
  perks: [],
  isActive: true,
  trialEnabled: true,
  annualDiscountPct: 20,
  annualPriceCents: 9600,
  annualPriceDollars: 96,
  createdAt: "2026-01-01T00:00:00Z",
};

describe("Crowns & Memberships", () => {
  it("only active tiers become crown cards", () => {
    expect(activeMembershipTiers([TIER, { ...TIER, id: "t2", isActive: false }]).map((t) => t.id)).toEqual(["t1"]);
  });

  it("price labels read the server DTO's own amounts, per period, in the page's format", () => {
    expect(tierPriceLabel(TIER, "monthly")).toBe("$10 / month");
    expect(tierPriceLabel(TIER, "annual")).toBe("$96 / year");
    expect(tierPriceLabel({ ...TIER, priceDollars: 9.5 }, "monthly")).toBe("$9.50 / month");
    expect(tierPriceLabel({ ...TIER, priceCents: 0 }, "monthly")).toBe("Free");
    expect(tierAnnualSavingLabel(TIER)).toBe("Save 20% vs monthly");
    expect(tierAnnualSavingLabel({ ...TIER, annualDiscountPct: 0 })).toBeNull();
  });

  it("trials exist only on paid, trial-enabled tiers", () => {
    expect(tierOffersTrial(TIER)).toBe(true);
    expect(tierOffersTrial({ ...TIER, trialEnabled: false })).toBe(false);
    expect(tierOffersTrial({ ...TIER, priceCents: 0 })).toBe(false);
  });

  it("a creator id parses from a bare id or a pasted join link — never from junk", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(parseCreatorUserId(id)).toBe(id);
    expect(parseCreatorUserId(`https://bowdownvisuals.com/memberships?creator=${id}`)).toBe(id);
    expect(parseCreatorUserId("not-an-id")).toBeNull();
    expect(parseCreatorUserId("/memberships?creator=nope")).toBeNull();
    expect(parseCreatorUserId("")).toBeNull();
  });
});

describe("Crowns depth — directory, gifting, return verify (P3)", () => {
  const CLUB = {
    creatorUserId: "11111111-1111-4111-8111-111111111111",
    displayName: "Queen A",
    slug: "queen-a",
    avatarUrl: "https://img/a.png",
    tierCount: 2,
    startingPriceCents: 500,
    startingPriceDollars: 5,
    hasTrial: true,
  };

  it("the directory parse keeps honest rows and drops the malformed", () => {
    const rows = parseClubDirectory({ clubs: [CLUB, { displayName: "no id" }, null, "junk"] });
    expect(rows).toEqual([CLUB]);
    expect(parseClubDirectory({ clubs: "nope" })).toBeNull();
    expect(parseClubDirectory(null)).toBeNull();
    expect(parseClubDirectory({})).toBeNull();
    /* A profile-less creator still lists — with nulls, never guesses. */
    const bare = parseClubDirectory({
      clubs: [{ creatorUserId: CLUB.creatorUserId, tierCount: 1, startingPriceCents: 0, startingPriceDollars: 0 }],
    });
    expect(bare?.[0]?.displayName).toBeNull();
    expect(bare?.[0]?.hasTrial).toBe(false);
  });

  it("the starting label reads the rail's own amounts; a free floor says so", () => {
    const row = parseClubDirectory({ clubs: [CLUB] })![0]!;
    expect(clubStartingLabel(row)).toBe("Crowns from $5 / month");
    expect(clubStartingLabel({ ...row, startingPriceCents: 0 })).toBe("Free crowns");
    expect(clubStartingLabel({ ...row, startingPriceCents: 950, startingPriceDollars: 9.5 })).toBe(
      "Crowns from $9.50 / month",
    );
  });

  it("a gift recipient parses from the same shapes as a join id — junk never gifts", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    expect(parseRecipientUserId(id)).toBe(id);
    expect(parseRecipientUserId(`https://bowdownvisuals.com/memberships?creator=${id}`)).toBe(id);
    expect(parseRecipientUserId("my best friend")).toBeNull();
    expect(parseRecipientUserId("")).toBeNull();
  });

  it("the checkout body carries the recipient ONLY on a real gift", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    expect(membershipCheckoutPayload("t1", "monthly", null)).toEqual({ tierId: "t1", billingPeriod: "monthly" });
    expect(membershipCheckoutPayload("t1", "annual", id)).toEqual({
      tierId: "t1",
      billingPeriod: "annual",
      recipientUserId: id,
    });
  });

  it("the pending stash round-trips and refuses junk", () => {
    expect(membershipPendingKey()).toBe("bdv-crowns-pending-checkout");
    expect(parseMembershipPending(JSON.stringify({ sessionId: "cs_1", tierName: "Gold", isGift: true }))).toEqual({
      sessionId: "cs_1",
      tierName: "Gold",
      isGift: true,
    });
    expect(parseMembershipPending(JSON.stringify({ tierName: "Gold" }))).toBeNull();
    expect(parseMembershipPending("not json")).toBeNull();
    expect(parseMembershipPending(null)).toBeNull();
    /* A name-less stash still verifies — under the plain fallback name. */
    expect(parseMembershipPending(JSON.stringify({ sessionId: "cs_2" }))?.tierName).toBe("Membership");
  });

  it("verify answers read in exactly three honest states", () => {
    expect(membershipVerifyState(200, { success: true, membership: {} })).toBe("confirmed");
    /* The idempotent duplicate answer is a landing, not an error. */
    expect(membershipVerifyState(200, { success: true, duplicate: true })).toBe("confirmed");
    expect(membershipVerifyState(400, { error: "Payment has not been completed." })).toBe("pending");
    expect(membershipVerifyState(400, { error: "That checkout wasn't for a membership." })).toBe("dead");
    expect(membershipVerifyState(404, { error: "Checkout session not found." })).toBe("dead");
    expect(membershipVerifyState(200, { success: false })).toBe("dead");
    expect(membershipVerifyState(500, { error: "Couldn't verify that payment. Try again." })).toBe("dead");
  });
});

describe("Marketplace order truth (0144 — real card checkout)", () => {
  const paidPayload = {
    status: "paid", paid: true, gross_cents: 4500, platform_fee_cents: 450, seller_net_cents: 4050,
    lines: [
      { saleId: "s1", productId: "p1", productName: "Hoodie", quantity: 2, gross_cents: 4000, platform_fee_cents: 400, seller_net_cents: 3600 },
      { saleId: "s2", productId: "p2", productName: "Cap", quantity: 1, gross_cents: 500, platform_fee_cents: 50, seller_net_cents: 450 },
    ],
  };

  it("a confirmed order parses with its acquired items named (the reward moment's material)", () => {
    const order = marketOrderFromPayload(paidPayload);
    expect(order?.paid).toBe(true);
    expect(order?.status).toBe("paid");
    expect(order?.lines.map((l) => l.productName)).toEqual(["Hoodie", "Cap"]);
    expect(order?.gross_cents).toBe(4500);
  });

  it("a pending order NEVER parses as paid — status and flag must agree", () => {
    expect(marketOrderFromPayload({ status: "pending_payment", paid: false })?.paid).toBe(false);
    expect(marketOrderFromPayload({ status: "pending_payment", paid: true })?.paid).toBe(false);
    expect(marketOrderFromPayload({ status: "paid", paid: false })?.paid).toBe(false);
    expect(marketOrderFromPayload({ status: "expired", paid: false })?.status).toBe("expired");
    expect(marketOrderFromPayload({ nonsense: 1 })?.status).toBe("pending_payment");
    expect(marketOrderFromPayload(null)).toBeNull();
    expect(marketOrderFromPayload("paid")).toBeNull();
  });

  it("the pending-checkout marker is per shop handle", () => {
    expect(marketPendingKey("gold-shop")).toBe("bdv-market-pending-gold-shop");
  });

  it("the stand wires the verify door, the pending marker and the paid confirmation — and drops the old record-at-click receipt", () => {
    expect(standsSrc).toContain("/api/storefronts/checkout/verify");
    expect(standsSrc).toContain("marketPendingKey(");
    expect(standsSrc).toContain('data-testid="world-shop-paid-confirmation"');
    expect(standsSrc).toContain('data-testid="world-shop-pending-order"');
    expect(standsSrc).toContain('data-testid="world-shop-refresh-order"');
    expect(standsSrc).not.toContain("Order recorded at this stand");
    expect(standsSrc).not.toContain("follows up to complete payment");
  });

  it("the shop page verifies on return instead of trusting the redirect, and goes to the hosted page to pay", () => {
    expect(shopPageSrc).toContain("/api/storefronts/checkout/verify");
    expect(shopPageSrc).toContain("session_id");
    expect(shopPageSrc).toContain("window.location.href = url");
    expect(shopPageSrc).not.toContain("Card processing (Stripe Connect) is next");
  });
});

describe("source pins — the stands' wiring (§3.3 endpoints, §3.9 new tab)", () => {
  it("marketplace stand rides the storefront endpoints and the per-shop cart storage", () => {
    expect(standsSrc).toContain("/api/storefronts?");
    expect(standsSrc).toContain("/api/storefronts/slug/");
    expect(standsSrc).toContain("/api/storefronts/checkout");
    expect(standsSrc).toContain("cartKey(");
    // The deeper /shop/:slug page route is never linked from the stand.
    expect(standsSrc).not.toContain("/shop/");
  });

  it("branding stand rides the branding-shop endpoints and the client catalog", () => {
    expect(standsSrc).toContain("BRANDING_PRODUCTS");
    expect(standsSrc).toContain("/api/branding-shop/upload-logo");
    expect(standsSrc).toContain("/api/branding-shop/design");
    expect(standsSrc).toContain("/api/branding-shop/orders");
    expect(standsSrc).toContain("/api/branding-shop/checkout");
    // Stack 200 E-3: the quote label renders through the keyed seam
    // (contactForQuoteLabel → worldCommerceStands.contactForQuote,
    // the CONTACT_FOR_QUOTE_LABEL constant as its default).
    expect(standsSrc).toContain("contactForQuoteLabel(t)");
  });

  it("crowns stand rides the memberships endpoints", () => {
    expect(standsSrc).toContain("/api/memberships/public/");
    expect(standsSrc).toContain("/api/memberships/join-trial");
    expect(standsSrc).toContain("/api/memberships/checkout");
    expect(standsSrc).toContain("/api/memberships/mine");
  });

  it("checkout opens its hosted page in a NEW TAB only — never a same-tab jump", () => {
    expect(standsSrc).toContain('window.open(url, "_blank", "noopener,noreferrer")');
    expect(standsSrc).not.toContain("window.location.href");
    // Stack 200 E-3: the checkout door's label renders through the
    // keyed seam (checkoutTransferLabel →
    // worldCommerceStands.checkoutTransfer, the
    // CHECKOUT_TRANSFER_LABEL constant as its default).
    expect(standsSrc).toContain("checkoutTransferLabel(t)");
  });

  it("the host dispatches the three shop stations to the stands, other patterns keep the placeholder", () => {
    expect(panelSrc).toContain('resolution.pattern === "shop"');
    expect(panelSrc).toContain("ShopStand");
    expect(panelSrc).toContain("NativePlaceholder");
  });
});

describe("stand management — ownership (the /api/shops/mine proof)", () => {
  const MINE: MineShopDto[] = [
    { id: "shop-1", name: "Gold Standard", handle: "gold-standard", tagline: null, description: null, product_count: 2 },
    { id: "shop-2", name: "Second Stand", handle: "second-stand", tagline: null, description: null, product_count: 0 },
  ];

  it("parses the mine payload tolerantly — fuller server rows are fine, junk rows drop", () => {
    expect(
      parseMineShops({
        shops: [
          { id: "shop-1", name: "Gold Standard", handle: "gold-standard", tagline: "Only gold", description: "The story", product_count: 2, user_id: "u1", banner_color: "#000000" },
          { id: "shop-2", name: "Second Stand", handle: "second-stand" },
          { name: "No id", handle: "no-id" },
          { id: 42, name: "Numeric id", handle: "numeric" },
          "junk",
          null,
        ],
      }),
    ).toEqual([
      { id: "shop-1", name: "Gold Standard", handle: "gold-standard", tagline: "Only gold", description: "The story", product_count: 2 },
      { id: "shop-2", name: "Second Stand", handle: "second-stand", tagline: null, description: null, product_count: 0 },
    ]);
    expect(parseMineShops(null)).toEqual([]);
    expect(parseMineShops({})).toEqual([]);
    expect(parseMineShops({ shops: "nope" })).toEqual([]);
  });

  it("ownership holds ONLY when the landed mine list carries the open shop's id", () => {
    expect(isOwnStand(MINE, "shop-1")).toBe(true);
    expect(isOwnStand(MINE, "shop-2")).toBe(true);
    expect(isOwnStand(MINE, "someone-elses-shop")).toBe(false);
    expect(isOwnStand([], "shop-1")).toBe(false);
  });

  it("an unlanded mine read proves NOTHING — the gate fails closed", () => {
    expect(isOwnStand(null, "shop-1")).toBe(false);
    expect(isOwnStand(MINE, null)).toBe(false);
    expect(isOwnStand(MINE, undefined)).toBe(false);
    expect(isOwnStand(null, null)).toBe(false);
  });
});

describe("stand management — the product form rides the page's exact payloads", () => {
  const FORM = {
    name: "  Gold Hoodie  ",
    price: "49.99",
    description: "  Heavyweight fleece.  ",
    imageUrl: "  https://img.test/hoodie.png  ",
    styleHint: "  studio light  ",
    imageAltText: "",
    productType: "physical" as const,
    deliverableUrl: "",
    deliverableName: "",
    affiliateEnabled: false,
    affiliatePct: "",
    isPreorder: false,
    preorderReleaseLocal: "",
    preorderProofRequired: false,
    splitDrafts: [],
  };

  it("the save body is the My Shop page's exact shape (trimmed, price in cents)", () => {
    expect(buildProductPayload(FORM)).toEqual({
      name: "Gold Hoodie",
      price_cents: 4999,
      description: "Heavyweight fleece.",
      image_url: "https://img.test/hoodie.png",
      affiliate_enabled: false,
      affiliate_commission_bps: null,
      image_alt_text: "",
      product_type: "physical",
      deliverable_url: "",
      deliverable_name: "",
      is_preorder: false,
      preorder_release_at: null,
      preorder_proof_required: false,
    });
  });

  it("the page's two save gates run in its order — name, then a sane price", () => {
    expect(productFormProblem({ ...FORM, name: "   " })).toBe("Give the product a name first.");
    expect(productFormProblem({ ...FORM, price: "" })).toBe("Enter a valid price — dollars and cents, like 19.99.");
    expect(productFormProblem({ ...FORM, price: "-5" })).toBe("Enter a valid price — dollars and cents, like 19.99.");
    expect(productFormProblem({ ...FORM, price: "abc" })).toBe("Enter a valid price — dollars and cents, like 19.99.");
    expect(productFormProblem(FORM)).toBeNull();
    expect(buildProductPayload({ ...FORM, name: "" })).toBeNull();
    expect(buildProductPayload({ ...FORM, price: "1.2.3" })).toBeNull();
  });

  it("a free product is a real price, not a gate failure (the page allows 0)", () => {
    expect(buildProductPayload({ ...FORM, price: "0" })?.price_cents).toBe(0);
    expect(buildProductPayload({ ...FORM, price: "$19.99" })?.price_cents).toBe(1999);
  });

  it("edit prefill is the page's derivation — dollars with two decimals, rest verbatim", () => {
    expect(productFormFromDto(PRODUCTS[0]!)).toEqual({
      name: "Hoodie",
      price: "49.99",
      description: "",
      imageUrl: "",
      styleHint: "",
      imageAltText: "",
      productType: "physical",
      deliverableUrl: "",
      deliverableName: "",
      affiliateEnabled: false,
      affiliatePct: "",
      isPreorder: false,
      preorderReleaseLocal: "",
      preorderProofRequired: false,
      splitDrafts: [],
    });
    expect(productFormFromDto(PRODUCTS[1]!)).toEqual({
      name: "Cap",
      price: "27.99",
      description: "Snapback",
      imageUrl: "",
      styleHint: "",
      imageAltText: "",
      productType: "physical",
      deliverableUrl: "",
      deliverableName: "",
      affiliateEnabled: false,
      affiliatePct: "",
      isPreorder: false,
      preorderReleaseLocal: "",
      preorderProofRequired: false,
      splitDrafts: [],
    });
    expect(emptyProductForm()).toEqual({
      name: "",
      price: "",
      description: "",
      imageUrl: "",
      styleHint: "",
      imageAltText: "",
      productType: "physical",
      deliverableUrl: "",
      deliverableName: "",
      affiliateEnabled: false,
      affiliatePct: "",
      isPreorder: false,
      preorderReleaseLocal: "",
      preorderProofRequired: false,
      splitDrafts: [],
    });
  });

  it("the AI bodies are the page's exact shapes — description always writes luxury", () => {
    expect(buildProductDescriptionPayload(FORM)).toEqual({
      productName: "Gold Hoodie",
      details: "Heavyweight fleece.",
      price: "49.99",
      tone: "luxury",
    });
    expect(buildProductImagePayload(FORM, "standard")).toEqual({
      productName: "Gold Hoodie",
      styleHint: "studio light",
      tier: "standard",
    });
    expect(buildProductImagePayload(FORM, "premium")).toEqual({
      productName: "Gold Hoodie",
      styleHint: "studio light",
      tier: "premium",
    });
  });

  it("AI answers parse honestly — a payload without the goods is a failure, never a fill", () => {
    expect(parseAiDescription({ description: "Shines bright." })).toBe("Shines bright.");
    expect(parseAiDescription({ description: "   " })).toBeNull();
    expect(parseAiDescription({ error: "nope" })).toBeNull();
    expect(parseAiDescription(null)).toBeNull();
    expect(parseAiImageUrl({ url: "https://img.test/x.png" })).toBe("https://img.test/x.png");
    expect(parseAiImageUrl({ url: "" })).toBeNull();
    expect(parseAiImageUrl({})).toBeNull();
    expect(parseAiImageUrl(null)).toBeNull();
  });

  it("out-of-credits is the page's test: HTTP 402 or the payload's own flag", () => {
    expect(aiOutOfCredits(402, {})).toBe(true);
    expect(aiOutOfCredits(200, { error: "out_of_credits" })).toBe(true);
    expect(aiOutOfCredits(402, null)).toBe(true);
    expect(aiOutOfCredits(200, { description: "ok" })).toBe(false);
    expect(aiOutOfCredits(502, { error: "The studio hiccupped" })).toBe(false);
    expect(aiOutOfCredits(200, null)).toBe(false);
  });

  it("the displayed AI prices agree with the shared credit-cost registry", () => {
    expect(getCreditCost("/api/shops/ai/product-description")?.cost).toBe(SHOP_AI_DESCRIPTION_COST_VB);
    expect(getCreditCost("/api/shops/ai/product-image")?.cost).toBe(SHOP_AI_IMAGE_STANDARD_COST_VB);
    /* Premium is the registry's standard price doubled — the server
       constant's own relation (100 standard / 200 premium). */
    expect(SHOP_AI_IMAGE_PREMIUM_COST_VB).toBe(SHOP_AI_IMAGE_STANDARD_COST_VB * 2);
  });
});

describe("stand management — the FULL product form (B4-04 parity with My Shop)", () => {
  const BASE = { ...emptyProductForm(), name: "Beat Pack", price: "25.00" };
  const OWNER = "owner-1";
  const DRAFT = { userId: "co-1", name: "Co Seller", slug: "co", avatarUrl: null, sharePct: "25" };

  it("a digital product CAN be born in-World: kind + deliverable ride the save, trimmed", () => {
    const payload = buildProductPayload({
      ...BASE,
      productType: "digital",
      deliverableUrl: "  https://files.test/pack.zip  ",
      deliverableName: "  pack.zip  ",
    });
    expect(payload?.product_type).toBe("digital");
    expect(payload?.deliverable_url).toBe("https://files.test/pack.zip");
    expect(payload?.deliverable_name).toBe("pack.zip");
  });

  it("the server's digital rule is a form gate: digital with no file never rides", () => {
    const form = { ...BASE, productType: "digital" as const, deliverableUrl: "   " };
    expect(productFormProblem(form)).toBe("A digital product needs its file first — upload it or paste its hosted URL.");
    expect(buildProductPayload(form)).toBeNull();
  });

  it("a physical save blanks the deliverable pair, exactly as the page sends", () => {
    const payload = buildProductPayload({
      ...BASE,
      productType: "physical",
      deliverableUrl: "https://files.test/leftover.zip",
      deliverableName: "leftover.zip",
    });
    expect(payload?.deliverable_url).toBe("");
    expect(payload?.deliverable_name).toBe("");
  });

  it("the deliverable upload answer parses honestly — no URL, no attach", () => {
    expect(parseDeliverableUpload({ url: "https://files.test/a.zip", name: "a.zip" })).toEqual({
      url: "https://files.test/a.zip",
      name: "a.zip",
    });
    expect(parseDeliverableUpload({ url: "https://files.test/a.zip" })).toEqual({
      url: "https://files.test/a.zip",
      name: null,
    });
    expect(parseDeliverableUpload({ name: "a.zip" })).toBeNull();
    expect(parseDeliverableUpload({ url: "  " })).toBeNull();
    expect(parseDeliverableUpload(null)).toBeNull();
  });

  it("affiliates: the typed % becomes bps of the seller's cut; off sends null", () => {
    expect(
      buildProductPayload({ ...BASE, affiliateEnabled: true, affiliatePct: "10" })?.affiliate_commission_bps,
    ).toBe(1000);
    expect(
      buildProductPayload({ ...BASE, affiliateEnabled: true, affiliatePct: "12.5" })?.affiliate_commission_bps,
    ).toBe(1250);
    const off = buildProductPayload({ ...BASE, affiliateEnabled: false, affiliatePct: "10" });
    expect(off?.affiliate_enabled).toBe(false);
    expect(off?.affiliate_commission_bps).toBeNull();
  });

  it("affiliates: the switch on with no sane % is a gate, in the page's words", () => {
    for (const pct of ["", "0", "-5", "101", "abc"]) {
      const form = { ...BASE, affiliateEnabled: true, affiliatePct: pct };
      expect(productFormProblem(form)).toBe("Set the commission you'll pay affiliates — a % of your cut, between 0 and 100.");
      expect(buildProductPayload(form)).toBeNull();
    }
  });

  it("pre-orders on create: the triple rides — digital proof forced off, physical proof as set", () => {
    const digital = buildProductPayload({
      ...BASE,
      productType: "digital",
      deliverableUrl: "https://files.test/pack.zip",
      isPreorder: true,
      preorderReleaseLocal: "2027-01-15T12:00",
      preorderProofRequired: true,
    });
    expect(digital?.is_preorder).toBe(true);
    expect(digital?.preorder_release_at).toBe(new Date("2027-01-15T12:00").toISOString());
    expect(digital?.preorder_proof_required).toBe(false);
    const physical = buildProductPayload({
      ...BASE,
      isPreorder: true,
      preorderReleaseLocal: "2027-01-15T12:00",
      preorderProofRequired: true,
    });
    expect(physical?.preorder_proof_required).toBe(true);
    const noDate = buildProductPayload({ ...BASE, isPreorder: true, preorderReleaseLocal: "" });
    expect(noDate?.preorder_release_at).toBeNull();
  });

  it("pre-orders on edit: an untouched triple does NOT ride — a changed one does", () => {
    const original: PublicProductDto = {
      id: "p9",
      name: "Beat Pack",
      price_cents: 2500,
      description: null,
      image_url: null,
      is_preorder: true,
      preorder_release_at: "2027-01-15T12:00:00.000Z",
      preorder_proof_required: false,
    };
    const form = productFormFromDto(original, OWNER);
    const untouched = buildProductPayload(form, { ownerUserId: OWNER, original });
    expect(untouched).not.toHaveProperty("is_preorder");
    expect(untouched).not.toHaveProperty("preorder_release_at");
    const released = buildProductPayload(
      { ...form, isPreorder: false },
      { ownerUserId: OWNER, original },
    );
    expect(released?.is_preorder).toBe(false);
    expect(released?.preorder_release_at).toBeNull();
  });

  it("splits: drafts become the page's payload — owner first with the derived share", () => {
    const payload = buildProductPayload(
      { ...BASE, splitDrafts: [DRAFT] },
      { ownerUserId: OWNER },
    );
    expect(payload?.splits).toEqual([
      { userId: OWNER, sharePct: 75 },
      { userId: "co-1", sharePct: 25 },
    ]);
  });

  it("splits: a solo product's ordinary save carries NO splits key", () => {
    const payload = buildProductPayload({ ...BASE }, { ownerUserId: OWNER });
    expect(payload).not.toHaveProperty("splits");
  });

  it("splits: clearing an existing split rides an explicit null (a clearing write)", () => {
    const original: PublicProductDto = {
      id: "p9",
      name: "Beat Pack",
      price_cents: 2500,
      description: null,
      image_url: null,
      splits: [
        { userId: OWNER, sharePct: 75 },
        { userId: "co-1", sharePct: 25 },
      ],
    };
    const payload = buildProductPayload(
      { ...BASE, splitDrafts: [] },
      { ownerUserId: OWNER, original },
    );
    expect(payload).toHaveProperty("splits", null);
  });

  it("splits: a draft that crowds the owner out is a gate, never a payload", () => {
    const form = { ...BASE, splitDrafts: [{ ...DRAFT, sharePct: "100" }] };
    expect(productFormProblem(form, undefined, OWNER)).toBe("Check the revenue splits before saving.");
    expect(buildProductPayload(form, { ownerUserId: OWNER })).toBeNull();
  });

  it("the image alt text rides every save, trimmed", () => {
    expect(buildProductPayload({ ...BASE, imageAltText: "  Gold hoodie on a model  " })?.image_alt_text).toBe(
      "Gold hoodie on a model",
    );
  });

  it("owner-row prefill restores the full form — kind, file, %, splits without the owner row", () => {
    const dto: PublicProductDto = {
      id: "p9",
      name: "Beat Pack",
      price_cents: 2500,
      description: "Loops",
      image_url: "https://img.test/pack.png",
      image_alt_text: "Pack cover art",
      product_type: "digital",
      deliverable_url: "https://files.test/pack.zip",
      deliverable_name: "pack.zip",
      affiliate_enabled: true,
      affiliate_commission_bps: 1500,
      splits: [
        { userId: OWNER, sharePct: 75 },
        { userId: "co-1", sharePct: 25 },
      ],
    };
    const form = productFormFromDto(dto, OWNER);
    expect(form.productType).toBe("digital");
    expect(form.deliverableUrl).toBe("https://files.test/pack.zip");
    expect(form.deliverableName).toBe("pack.zip");
    expect(form.imageAltText).toBe("Pack cover art");
    expect(form.affiliateEnabled).toBe(true);
    expect(form.affiliatePct).toBe("15");
    expect(form.splitDrafts).toEqual([
      { userId: "co-1", name: null, slug: null, avatarUrl: null, sharePct: "25" },
    ]);
  });

  it("the owner read parses tolerantly — bent payloads are failure (null), junk rows drop", () => {
    expect(parseOwnerProducts(null)).toBeNull();
    expect(parseOwnerProducts({})).toBeNull();
    expect(parseOwnerProducts({ products: "nope" })).toBeNull();
    expect(
      parseOwnerProducts({
        products: [
          { id: "p1", name: "Tee", price_cents: 2500, product_type: "digital", deliverable_url: "https://f.test/t.zip", splits: [{ userId: "u2", sharePct: 10 }] },
          { name: "No id", price_cents: 100 },
          { id: "p2", name: "Bad price", price_cents: "x" },
        ],
      }),
    ).toEqual([
      {
        id: "p1",
        name: "Tee",
        price_cents: 2500,
        description: null,
        image_url: null,
        product_type: "digital",
        deliverable_url: "https://f.test/t.zip",
        splits: [{ userId: "u2", sharePct: 10 }],
      },
    ]);
  });

  it("a confirmed save keeps the full-form columns on the stand's row", () => {
    expect(
      savedProductDto({
        product: {
          id: "p3", name: "Pack", price_cents: 2500, description: null, image_url: null,
          product_type: "digital", deliverable_url: "https://f.test/p.zip", deliverable_name: "p.zip",
          affiliate_enabled: true, affiliate_commission_bps: 1000, image_alt_text: "Cover",
          splits: [{ userId: "u1", sharePct: 90 }, { userId: "u2", sharePct: 10 }],
        },
      }),
    ).toEqual({
      id: "p3", name: "Pack", price_cents: 2500, description: null, image_url: null,
      product_type: "digital", deliverable_url: "https://f.test/p.zip", deliverable_name: "p.zip",
      affiliate_enabled: true, affiliate_commission_bps: 1000, image_alt_text: "Cover",
      splits: [{ userId: "u1", sharePct: 90 }, { userId: "u2", sharePct: 10 }],
    });
  });

  it("the desk wires the full form: owner-read edit, deliverable upload, splits editor, alt field", () => {
    expect(standsSrc).toContain("parseOwnerProducts(");
    expect(standsSrc).toContain("productFormFromDto(ownerRow");
    expect(standsSrc).toContain("/api/shops/${shop.id}/deliverables/upload");
    expect(standsSrc).toContain("parseDeliverableUpload(");
    expect(standsSrc).toContain('data-testid="world-shop-manage-type"');
    expect(standsSrc).toContain('data-testid="world-shop-manage-preorder"');
    expect(standsSrc).toContain('data-testid="world-shop-manage-affiliate-toggle"');
    expect(standsSrc).toContain('data-testid="world-shop-manage-splits"');
    expect(standsSrc).toContain("<SplitsEditor");
    expect(standsSrc).toContain("<AltTextField");
    expect(standsSrc).toContain("buildProductPayload(form, {");
  });
});

describe("stand management — the list changes only from server-confirmed rows", () => {
  const SAVED: PublicProductDto = { id: "p3", name: "Tee", price_cents: 2500, description: null, image_url: null };

  it("a confirmed save parses into the stand's DTO — junk answers are not rows", () => {
    expect(
      savedProductDto({ product: { id: "p3", shop_id: "s1", user_id: "u1", name: "Tee", price_cents: 2500, description: null, image_url: null, created_at: "t" } }),
    ).toEqual(SAVED);
    expect(savedProductDto({ product: { id: "p3", name: "Tee" } })).toBeNull();
    expect(savedProductDto({ product: { name: "Tee", price_cents: 2500 } })).toBeNull();
    expect(savedProductDto({})).toBeNull();
    expect(savedProductDto(null)).toBeNull();
  });

  it("create appends the server's row; edit replaces the EDITED row only", () => {
    expect(applyProductSave(PRODUCTS, SAVED, null)).toEqual([...PRODUCTS, SAVED]);
    const edited: PublicProductDto = { ...PRODUCTS[0]!, name: "Hoodie V2", price_cents: 5999 };
    expect(applyProductSave(PRODUCTS, edited, "p1")).toEqual([edited, PRODUCTS[1]!]);
    /* An edit that matches nothing changes nothing — no phantom append. */
    expect(applyProductSave(PRODUCTS, edited, "missing-id")).toEqual(PRODUCTS);
  });

  it("remove drops exactly the confirmed row", () => {
    expect(removeProduct(PRODUCTS, "p1")).toEqual([PRODUCTS[1]!]);
    expect(removeProduct(PRODUCTS, "missing")).toEqual(PRODUCTS);
  });
});

describe("source pins — stand management wiring (Stack-4 #7)", () => {
  it("management is gated on the mine-list ownership proof — never rendered for guests", () => {
    expect(standsSrc).toContain('"/api/shops/mine"');
    expect(standsSrc).toContain("isOwnStand(mineShops, shop?.id)");
    expect(standsSrc).toContain("parseMineShops(");
    expect(standsSrc).toContain('data-testid="world-shop-manage"');
  });

  it("product writes ride the website's own shop rails — no parallel API", () => {
    expect(standsSrc).toContain("/api/shops/${shop.id}/products");
    expect(standsSrc).toContain("buildProductPayload(");
    expect(standsSrc).toContain('method: editingProduct ? "PATCH" : "POST"');
    expect(standsSrc).toContain('method: "DELETE"');
    expect(standsSrc).toContain("applyProductSave(");
    expect(standsSrc).toContain("savedProductDto(");
  });

  it("deletion is two-step in-world — the DELETE never fires on a first click", () => {
    expect(standsSrc).toContain("confirmingDeleteId");
    expect(standsSrc).toContain('data-testid="world-shop-manage-delete-confirm"');
  });

  it("the AI helpers ride the confirmed-spend seam with their prices shown up front", () => {
    expect(standsSrc).toContain('"/api/shops/ai/product-description"');
    expect(standsSrc).toContain('"/api/shops/ai/product-image"');
    expect(standsSrc).toContain("confirmedFetch(");
    expect(standsSrc).toContain("SHOP_AI_DESCRIPTION_COST_VB");
    expect(standsSrc).toContain("SHOP_AI_IMAGE_PREMIUM_COST_VB");
    expect(standsSrc).toContain("aiOutOfCredits(");
  });
});

describe("stand settings — the form rides the page's PATCH body (Stack-4 wave-2 #6)", () => {
  const SHOP_FORM = { name: "  Gold Standard  ", tagline: "  Only gold  ", description: "  The story.  " };

  it("prefill is the page's derivation — name verbatim, nulls read as empty", () => {
    expect(shopSettingsFormFromShop({ name: "Gold Standard", tagline: "Only gold", description: "The story" })).toEqual({
      name: "Gold Standard", tagline: "Only gold", description: "The story",
    });
    expect(shopSettingsFormFromShop({ name: "Bare", tagline: null, description: null })).toEqual({
      name: "Bare", tagline: "", description: "",
    });
    expect(emptyShopSettingsForm()).toEqual({ name: "", tagline: "", description: "" });
  });

  it("the save body is the My Shop page's exact shape (trimmed name/tagline/description)", () => {
    expect(buildShopSettingsPayload(SHOP_FORM)).toEqual({
      name: "Gold Standard", tagline: "Only gold", description: "The story.",
    });
  });

  it("the gates mirror the rail's own schema limits — a doomed save never rides", () => {
    expect(shopSettingsProblem({ ...SHOP_FORM, name: "   " })).toBe("Give your shop a name first.");
    expect(shopSettingsProblem({ ...SHOP_FORM, name: "x".repeat(SHOP_NAME_MAX + 1) })).toContain(String(SHOP_NAME_MAX));
    expect(shopSettingsProblem({ ...SHOP_FORM, tagline: "x".repeat(SHOP_TAGLINE_MAX + 1) })).toContain(String(SHOP_TAGLINE_MAX));
    expect(shopSettingsProblem({ ...SHOP_FORM, description: "x".repeat(SHOP_DESCRIPTION_MAX + 1) })).toContain(String(SHOP_DESCRIPTION_MAX));
    expect(shopSettingsProblem({ name: "x".repeat(SHOP_NAME_MAX), tagline: "x".repeat(SHOP_TAGLINE_MAX), description: "x".repeat(SHOP_DESCRIPTION_MAX) })).toBeNull();
    expect(shopSettingsProblem(SHOP_FORM)).toBeNull();
    expect(buildShopSettingsPayload({ ...SHOP_FORM, name: "" })).toBeNull();
  });

  it("a confirmed save parses into BOTH stand DTOs — junk answers are not rows", () => {
    expect(
      savedShopDto({ shop: { id: "s1", user_id: "u1", name: "Gold Standard", handle: "gold-standard", tagline: "Only gold", description: "The story", banner_color: "#000" } }),
    ).toEqual({
      mine: { id: "s1", name: "Gold Standard", handle: "gold-standard", tagline: "Only gold", description: "The story", product_count: 0 },
      pub: { id: "s1", name: "Gold Standard", handle: "gold-standard", tagline: "Only gold", description: "The story" },
    });
    expect(savedShopDto({ shop: { id: "s1", name: "No handle" } })).toBeNull();
    expect(savedShopDto({ shop: { name: "No id", handle: "x" } })).toBeNull();
    expect(savedShopDto({})).toBeNull();
    expect(savedShopDto(null)).toBeNull();
  });

  it("the shop-description writer's body is the page's exact shape — products joined its way", () => {
    expect(buildShopDescriptionPayload({ shopName: " Gold Standard ", tagline: " Only gold ", niche: " streetwear ", productNames: ["Hoodie", "Cap"] })).toEqual({
      shopName: "Gold Standard", tagline: "Only gold", niche: "streetwear", products: "Hoodie, Cap",
    });
    expect(buildShopDescriptionPayload({ shopName: "Bare", tagline: "", niche: "", productNames: [] })).toEqual({
      shopName: "Bare", tagline: "", niche: "", products: "",
    });
  });

  it("the writer's displayed price agrees with the shared credit-cost registry", () => {
    expect(getCreditCost("/api/shops/ai/shop-description")?.cost).toBe(SHOP_AI_SHOP_DESCRIPTION_COST_VB);
  });
});

describe("stand create — the form rides the page's POST body (Stack-4 wave-2 #6)", () => {
  const CREATE_FORM = { name: "  Gold Standard  ", handle: " gold-standard ", tagline: "  Only gold  " };

  it("the create body is the My Shop page's exact shape", () => {
    expect(buildShopCreatePayload(CREATE_FORM)).toEqual({
      name: "Gold Standard", handle: "gold-standard", tagline: "Only gold",
    });
    expect(emptyShopCreateForm()).toEqual({ name: "", handle: "", tagline: "" });
  });

  it("the handle gate takes the shapes the server's normalizer accepts — and no others", () => {
    expect(shopCreateProblem(CREATE_FORM)).toBeNull();
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "Gold-Standard" })).toBeNull();
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "ab" })).toContain(String(SHOP_HANDLE_MIN));
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "x".repeat(SHOP_HANDLE_MAX + 1) })).toContain(String(SHOP_HANDLE_MAX));
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "gold_standard" })).not.toBeNull();
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "gold--standard" })).not.toBeNull();
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "-gold" })).not.toBeNull();
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "gold-" })).not.toBeNull();
    expect(shopCreateProblem({ ...CREATE_FORM, handle: "gold standard" })).not.toBeNull();
    expect(buildShopCreatePayload({ ...CREATE_FORM, handle: "no way" })).toBeNull();
  });

  it("the name gate runs before the handle gate — the page's order", () => {
    expect(shopCreateProblem({ name: " ", handle: "!!", tagline: "" })).toBe("Give your shop a name first.");
  });
});

describe("stand sales — the ledger parses honestly (Stack-4 wave-2 #6)", () => {
  const ANALYTICS_PAYLOAD = {
    totals: { views: 128, sales: 3, gross_cents: 12497, platform_fee_cents: 625, seller_net_cents: 11872, pending_orders: 1 },
    dailyViews: [
      { day: "2026-10-19", views: 9 },
      { day: "2026-10-20", views: 14 },
    ],
    sales: [
      { id: "e1", product_id: "p1", product_name: "Hoodie", amount_cents: 4999, platform_fee_cents: 250, seller_net_cents: 4749, buyer_email: "fan@test.dev", created_at: "2026-10-20T10:00:00Z", quantity: 1, payment_status: "paid", paid_at: "2026-10-20T10:01:00Z" },
      { id: "e2", product_id: "p2", product_name: null, amount_cents: 0, platform_fee_cents: 0, seller_net_cents: 0, buyer_email: null, created_at: "2026-10-19T09:00:00Z", quantity: 1, payment_status: "no_payment_required", paid_at: null },
      { product_name: "No id — dropped", amount_cents: 100 },
      "junk",
    ],
    pendingSales: [
      { id: "e3", product_id: "p1", product_name: "Hoodie", amount_cents: 4999, platform_fee_cents: 250, seller_net_cents: 4749, buyer_email: "slow@test.dev", created_at: "2026-10-20T11:00:00Z", quantity: 1, payment_status: "pending" },
    ],
    platformFeePct: 5,
  };

  it("parses the analytics rail's payload — totals verbatim, junk rows dropped, never repaired", () => {
    const a = parseShopAnalytics(ANALYTICS_PAYLOAD);
    expect(a).not.toBeNull();
    expect(a!.totals).toEqual({ views: 128, sales: 3, gross_cents: 12497, platform_fee_cents: 625, seller_net_cents: 11872, pending_orders: 1 });
    expect(a!.sales).toHaveLength(2);
    expect(a!.sales[0]).toEqual({
      id: "e1", product_name: "Hoodie", amount_cents: 4999, seller_net_cents: 4749,
      buyer_email: "fan@test.dev", created_at: "2026-10-20T10:00:00Z", payment_status: "paid", paid_at: "2026-10-20T10:01:00Z",
    });
    expect(a!.pendingSales).toHaveLength(1);
    expect(a!.pendingSales[0]!.payment_status).toBe("pending");
    expect(a!.platformFeePct).toBe(5);
    expect(a!.dailyViews).toEqual([
      { day: "2026-10-19", views: 9 },
      { day: "2026-10-20", views: 14 },
    ]);
  });

  it("a payload without honest totals is NOT a sales view — zeros are never invented", () => {
    expect(parseShopAnalytics(null)).toBeNull();
    expect(parseShopAnalytics({})).toBeNull();
    expect(parseShopAnalytics({ totals: { views: "many", sales: 3, gross_cents: 1, seller_net_cents: 1 } })).toBeNull();
    expect(parseShopAnalytics({ totals: { views: 1, sales: 1 } })).toBeNull();
    expect(parseShopAnalytics({ error: "Shop not found." })).toBeNull();
  });

  it("pending stays apart from sales, and the view caps both at the page's ten", () => {
    const many: ShopAnalytics = {
      totals: { views: 0, sales: 0, gross_cents: 0, platform_fee_cents: 0, seller_net_cents: 0, pending_orders: 0 },
      dailyViews: [],
      sales: Array.from({ length: 15 }, (_, i) => ({
        id: `s${i}`, product_name: "P", amount_cents: 1, seller_net_cents: 1, buyer_email: null,
        created_at: "2026-10-20T00:00:00Z", payment_status: "paid", paid_at: null,
      })),
      pendingSales: Array.from({ length: 12 }, (_, i) => ({
        id: `q${i}`, product_name: "P", amount_cents: 1, seller_net_cents: 1,
        created_at: "2026-10-20T00:00:00Z", payment_status: "pending",
      })),
      platformFeePct: 5,
    };
    expect(recentShopSales(many)).toHaveLength(SHOP_SALES_SHOWN);
    expect(recentShopPending(many)).toHaveLength(SHOP_SALES_SHOWN);
    expect(SHOP_SALES_SHOWN).toBe(10);
  });

  it("the views strip scales off the tallest day, and never below 1", () => {
    const a = parseShopAnalytics(ANALYTICS_PAYLOAD)!;
    expect(maxDailyViews(a)).toBe(14);
    expect(maxDailyViews({ ...a, dailyViews: [] })).toBe(1);
    expect(maxDailyViews({ ...a, dailyViews: [{ day: "2026-10-20", views: 0 }] })).toBe(1);
  });
});

describe("source pins — stand settings + sales wiring (Stack-4 wave-2 #6)", () => {
  it("settings ride the website's own shop rails — PATCH/POST/DELETE /api/shops, no parallel API", () => {
    expect(standsSrc).toContain("`/api/shops/${shop.id}`");
    expect(standsSrc).toContain('method: "PATCH"');
    expect(standsSrc).toContain('fetch("/api/shops"');
    expect(standsSrc).toContain("buildShopSettingsPayload(");
    expect(standsSrc).toContain("buildShopCreatePayload(");
    expect(standsSrc).toContain("savedShopDto(");
  });

  it("the whole desk stays behind the ownership gate — settings and sales render only for the proven owner", () => {
    expect(standsSrc).toContain('data-testid="world-shop-settings"');
    expect(standsSrc).toContain('data-testid="world-shop-sales"');
    /* Both benches live inside StandManager, which MarketplaceStand
       renders only under ownsStand — the gate line itself is pinned
       by the #7 block above; here the benches' home is pinned. */
    const managerAt = standsSrc.indexOf("function StandManager");
    expect(standsSrc.indexOf('data-testid="world-shop-settings"')).toBeGreaterThan(managerAt);
    expect(standsSrc.indexOf('data-testid="world-shop-sales"')).toBeGreaterThan(managerAt);
    expect(standsSrc.indexOf("function StandCreateShop")).toBeGreaterThan(-1);
  });

  it("sales read the owner-scoped analytics rail the My Shop page reads", () => {
    expect(standsSrc).toContain("/api/storefronts/${shop.id}/analytics");
    expect(standsSrc).toContain("parseShopAnalytics(");
    expect(standsSrc).toContain("recentShopSales(");
    expect(standsSrc).toContain("recentShopPending(");
  });

  it("shop deletion is two-step in-world, exactly like product deletion", () => {
    expect(standsSrc).toContain("confirmingDeleteShop");
    expect(standsSrc).toContain('data-testid="world-shop-settings-delete-confirm"');
  });

  it("the shop writer rides the confirmed-spend seam with its price shown up front", () => {
    expect(standsSrc).toContain('"/api/shops/ai/shop-description"');
    expect(standsSrc).toContain("buildShopDescriptionPayload(");
    expect(standsSrc).toContain("SHOP_AI_SHOP_DESCRIPTION_COST_VB");
  });

  it("custom domains ride the real domains rail in the stand's settings (Stack-100 #68)", () => {
    /* Was: domains named as website-side. #68 superseded that —
       the settings now mount the DomainsDesk on lib/domains'
       own rails; the old website-only line is retired. */
    expect(standsSrc).toContain("<DomainsDesk");
    expect(standsSrc).not.toContain("Custom domains live on your shop&rsquo;s page on the website");
  });
});

describe("the seller's whole picture — GET /api/earnings at the stand (Parity P3)", () => {
  const PICTURE = {
    userId: "u1",
    currency: "USD",
    totalCents: 123456,
    totalTipsVb: 900,
    partial: false,
    sources: {
      storeSales: { status: "ok", totalCents: 100000, count: 42, breakdown: { profileStoreCents: 60000 } },
      memberships: { status: "ok", totalCents: 20000, count: 9 },
      brandDeals: { status: "ok", totalCents: 3456, count: 2 },
      tips: { status: "ok", streamTipsVb: 700, streamTipCount: 5, stageTipsVb: 200, stageTipCount: 2, tipJarPendingCents: 1500, tipJarPendingCount: 3, tipJarStatus: "pending_payment" },
    },
  };

  it("parses the rail's payload whole — headline, sources, tips apart", () => {
    expect(parseSellerEarnings(PICTURE)).toEqual({
      totalCents: 123456,
      totalTipsVb: 900,
      partial: false,
      storeSales: { status: "ok", totalCents: 100000, count: 42 },
      memberships: { status: "ok", totalCents: 20000, count: 9 },
      brandDeals: { status: "ok", totalCents: 3456, count: 2 },
      streamTipsVb: 700,
      streamTipCount: 5,
      stageTipsVb: 200,
      stageTipCount: 2,
      tipJarPendingCents: 1500,
      tipJarPendingCount: 3,
    });
  });

  it("stage tips default to 0 on a legacy payload without them — and the stand renders the Stage tips line (ruling #28)", () => {
    const legacy = {
      ...PICTURE,
      sources: {
        ...PICTURE.sources,
        tips: { status: "ok", streamTipsVb: 700, streamTipCount: 5, tipJarPendingCents: 1500, tipJarPendingCount: 3, tipJarStatus: "pending_payment" },
      },
    };
    const parsed = parseSellerEarnings(legacy);
    expect(parsed?.stageTipsVb).toBe(0);
    expect(parsed?.stageTipCount).toBe(0);
    /* The Stage tips line renders through the catalog now (locale unit 41)
       — the en value keeps the exact "Stage tips:" label. */
    expect(enCatalog.worldCommerceStands.shopStageTipsLabel).toBe("Stage tips:");
    expect(standsSrc).toContain('t("worldCommerceStands.shopStageTipsLabel")');
    expect(standsSrc).toContain("earnings.stageTipsVb");
  });

  it("the USD headline is the endpoint's own — VB is never folded into it", () => {
    const parsed = parseSellerEarnings(PICTURE);
    expect(parsed?.totalCents).toBe(123456);
    expect(parsed?.totalTipsVb).toBe(900);
  });

  it("a real zero is a picture, not a failure — an empty seller reads 0s honestly", () => {
    const zero = {
      totalCents: 0,
      totalTipsVb: 0,
      partial: false,
      sources: {
        storeSales: { status: "ok", totalCents: 0, count: 0 },
        memberships: { status: "ok", totalCents: 0, count: 0 },
        brandDeals: { status: "ok", totalCents: 0, count: 0 },
        tips: { status: "ok", streamTipsVb: 0, streamTipCount: 0, tipJarPendingCents: 0, tipJarPendingCount: 0, tipJarStatus: "pending_payment" },
      },
    };
    expect(parseSellerEarnings(zero)?.totalCents).toBe(0);
    expect(parseSellerEarnings(zero)?.partial).toBe(false);
  });

  it("an errored source keeps NULL totals — never a fake 0 — and marks the picture partial", () => {
    const broken = {
      ...PICTURE,
      totalCents: 103456,
      partial: true,
      sources: {
        ...PICTURE.sources,
        memberships: { status: "error", totalCents: null, count: null },
      },
    };
    const parsed = parseSellerEarnings(broken);
    expect(parsed?.memberships).toEqual({ status: "error", totalCents: null, count: null });
    expect(parsed?.partial).toBe(true);
    /* The partial flag is derived from the rows too — a stripped flag can't hide a dead source. */
    expect(parseSellerEarnings({ ...broken, partial: false })?.partial).toBe(true);
  });

  it("an errored tips source reads nulls, not zeros, and marks partial", () => {
    const broken = {
      ...PICTURE,
      totalTipsVb: null,
      sources: {
        ...PICTURE.sources,
        tips: { status: "error", streamTipsVb: null, streamTipCount: null, tipJarPendingCents: null, tipJarPendingCount: null, tipJarStatus: "pending_payment" },
      },
    };
    const parsed = parseSellerEarnings(broken);
    expect(parsed?.streamTipsVb).toBeNull();
    expect(parsed?.stageTipsVb).toBeNull();
    expect(parsed?.stageTipCount).toBeNull();
    expect(parsed?.tipJarPendingCount).toBeNull();
    expect(parsed?.partial).toBe(true);
  });

  it("a payload without an honest headline is no picture at all", () => {
    expect(parseSellerEarnings(null)).toBeNull();
    expect(parseSellerEarnings("earnings")).toBeNull();
    expect(parseSellerEarnings({})).toBeNull();
    expect(parseSellerEarnings({ totalCents: "123456", sources: PICTURE.sources })).toBeNull();
    expect(parseSellerEarnings({ totalCents: 1 })).toBeNull();
    expect(parseSellerEarnings({ totalCents: 1, sources: { storeSales: PICTURE.sources.storeSales } })).toBeNull();
    expect(
      parseSellerEarnings({ totalCents: 1, sources: { ...PICTURE.sources, brandDeals: { status: "ok", totalCents: null, count: null } } }),
    ).toBeNull();
    expect(parseSellerEarnings({ totalCents: 1, sources: { ...PICTURE.sources, tips: null } })).toBeNull();
  });

  it("the display rows are the stand's three money sources, in order, numbers untouched", () => {
    const parsed = parseSellerEarnings(PICTURE);
    expect(parsed && sellerEarningsRows(parsed)).toEqual([
      { key: "store", label: "Store sales", noun: "sales", nounOne: "sale", source: { status: "ok", totalCents: 100000, count: 42 } },
      { key: "memberships", label: "Memberships", noun: "members", nounOne: "member", source: { status: "ok", totalCents: 20000, count: 9 } },
      { key: "deals", label: "Brand deals", noun: "deals", nounOne: "deal", source: { status: "ok", totalCents: 3456, count: 2 } },
    ]);
  });
});

describe("source pins — the seller's whole picture at the stand (Parity P3)", () => {
  it("the manager reads GET /api/earnings and narrows it with the stand parser", () => {
    expect(standsSrc).toContain('fetch("/api/earnings"');
    expect(standsSrc).toContain("parseSellerEarnings(");
    expect(standsSrc).toContain("sellerEarningsRows(");
  });

  it("the earnings strip renders ONLY inside the owner-gated StandManager — exactly once in the file", () => {
    const managerAt = standsSrc.indexOf("function StandManager(");
    const stripAt = standsSrc.indexOf('data-testid="world-shop-earnings"');
    expect(managerAt).toBeGreaterThan(-1);
    expect(stripAt).toBeGreaterThan(managerAt);
    expect(standsSrc.split('data-testid="world-shop-earnings"').length - 1).toBe(1);
  });

  it("a failed earnings read is a failure line with a retry — never a silent zero", () => {
    expect(standsSrc).toContain('data-testid="world-shop-earnings-retry"');
    expect(standsSrc).toContain("setEarnings(null)");
  });
});

describe("the ShopStands checkout reachability (stack600 audit)", () => {
  /* Gate Pass 2's drawer trap (shop.tsx, fixed in
     stack600/checkout-drawer-scroll) was a height-capped container
     whose only scroll region EXCLUDED the embedded checkout, so
     the Stripe Pay button sat unreachable below the fold. The
     Marketplace stand's EmbeddedSessionCheckout mount was audited
     for the same trap — the highest-stakes mount of the four,
     because the fullscreen/parity laws mean the walker cannot
     leave the World to reach a cut-off Pay button.
     VERDICT — SAFE, and already built to the drawer's one-scroll-
     region contract: the host StationPanel sheet is a single
     `max-h-[86dvh] overflow-y-auto` region and EVERYTHING — the
     sheet header, the station body (stand → cart card → checkout)
     and the transfer footer — renders inside it. The stand itself
     contributes no height/overflow classes at all (audited zeros),
     and the two wrappers on the path (NativeCard, PanelBoundary)
     are pass-throughs. The full-height Stripe iframe (~700–950 px)
     becomes scrollable distance inside the sheet; Pay is reachable
     at the sheet's scroll bottom at 480 px (≈413 px visible) and
     600 px (≈516 px visible) alike, without leaving the sheet, the
     station or the World. These pins freeze that shape. */

  it("the station sheet is ONE scroll region: viewport-anchored, dvh-capped, internally scrolling", () => {
    const panelAt = panelSrc.indexOf('data-testid="world-station-panel"');
    expect(panelAt).toBeGreaterThan(-1);
    const sheetTag = panelSrc.slice(Math.max(0, panelAt - 800), panelAt);
    expect(sheetTag).toContain("fixed inset-x-0 bottom-0");
    expect(sheetTag).toContain("max-h-[86dvh]");
    expect(sheetTag).toContain("overflow-y-auto");
    expect(sheetTag).toContain("overscroll-contain");
  });

  it("the station body — and the transfer footer after it — render INSIDE the sheet's scroll region", () => {
    const panelAt = panelSrc.indexOf('data-testid="world-station-panel"');
    /* Stack-200 hardening C (item 31): the sheet renders {boundedBody}
       — the same single body node, wrapped in the pass-through
       PanelBoundary only for custom stations. It still renders
       exactly once, inside the sheet, before the transfer footer. */
    expect(panelSrc.split("{boundedBody}").length - 1).toBe(1);
    const bodyAt = panelSrc.indexOf("{boundedBody}");
    expect(bodyAt).toBeGreaterThan(panelAt);
    /* Stack-50 Wave 8 C04 keyed the station tagline: the footer now
       takes context={tagline} from stationTagline(t, target.station).
       The structure pinned here (footer after the body, inside the
       sheet) is unchanged. */
    expect(panelSrc).toContain("const tagline = stationTagline(t, target.station);");
    const footerAt = panelSrc.indexOf("context={tagline}");
    expect(footerAt).toBeGreaterThan(bodyAt);
  });

  it("the PanelBoundary on the body's path is a pass-through (no wrapper, no clip)", () => {
    expect(panelBoundarySrc).toContain("return this.props.children");
  });

  it("NativeCard is a pass-through — no overflow, no height cap", () => {
    expect(nativeCardSrc).not.toContain("overflow");
    expect(nativeCardSrc).not.toContain("max-h");
  });

  it("the stand mounts the checkout in flow and introduces no trap of its own (audited zeros)", () => {
    expect(standsSrc).toContain('data-testid="world-shop-embedded-checkout"');
    expect(standsSrc).toContain("<EmbeddedSessionCheckout clientSecret={embeddedSecret} />");
    /* The whole ShopStands file carries no overflow or max-height
       class anywhere — any future scroll region or cap added here
       must re-prove the checkout stays inside a scrolling one. */
    expect(standsSrc).not.toContain("overflow");
    expect(standsSrc).not.toContain("max-h");
  });
});

describe("(i) pre-orders at the stand (W2-13)", () => {
  const future = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  const past = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const product = (patch: Partial<PublicProductDto>): PublicProductDto => ({
    id: "p1",
    name: "Piece",
    price_cents: 5000,
    description: null,
    image_url: null,
    ...patch,
  });

  it("the state derivation mirrors preorderStateOf: flag AND a parseable release", () => {
    expect(productPreorderState(product({}))).toEqual({
      isPreorder: false, releaseAt: null, requiresProof: false, unreleased: false,
    });
    /* The flag alone is not a pre-order. */
    expect(productPreorderState(product({ is_preorder: true })).isPreorder).toBe(false);
    /* A release with no flag is not a pre-order. */
    expect(productPreorderState(product({ preorder_release_at: future })).isPreorder).toBe(false);
    /* An unparseable release is not a pre-order. */
    expect(productPreorderState(product({ is_preorder: true, preorder_release_at: "not-a-date" }))).toEqual({
      isPreorder: false, releaseAt: null, requiresProof: false, unreleased: false,
    });
    expect(productPreorderState(product({ is_preorder: true, preorder_release_at: future }))).toEqual({
      isPreorder: true, releaseAt: future, requiresProof: false, unreleased: true,
    });
  });

  it("the badge gate is the 2D gate: a released pre-order is a normal product again", () => {
    const released = productPreorderState(product({ is_preorder: true, preorder_release_at: past }));
    expect(released.isPreorder).toBe(true);
    expect(released.unreleased).toBe(false);
    expect(productPreorderState(product({ is_preorder: true, preorder_release_at: future })).unreleased).toBe(true);
  });

  it("made-to-order is exactly flagged + proof-required; digital pre-orders are not", () => {
    expect(isMadeToOrderProduct(product({ is_preorder: true, preorder_release_at: future, preorder_proof_required: true }))).toBe(true);
    expect(isMadeToOrderProduct(product({ is_preorder: true, preorder_release_at: future }))).toBe(false);
    expect(isMadeToOrderProduct(product({ preorder_proof_required: true }))).toBe(false);
    expect(productPreorderState(product({ is_preorder: true, preorder_release_at: future, preorder_proof_required: true })).requiresProof).toBe(true);
  });

  it("made-to-order lines never ride the cart; normal and digital pre-order lines do", () => {
    const normal = product({ id: "n1" });
    const digital = product({ id: "d1", is_preorder: true, preorder_release_at: future });
    const mto = product({ id: "m1", is_preorder: true, preorder_release_at: future, preorder_proof_required: true });
    const detailed = detailedMarketCart(
      [{ productId: "n1", qty: 1 }, { productId: "d1", qty: 2 }, { productId: "m1", qty: 1 }],
      [normal, digital, mto],
    );
    expect(cartWithoutMadeToOrder(detailed).map((l) => l.productId)).toEqual(["n1", "d1"]);
    expect(marketCartTotalCents(cartWithoutMadeToOrder(detailed))).toBe(5000 + 2 * 5000);
  });

  it("a just-saved pre-order product keeps its columns through savedProductDto", () => {
    const saved = savedProductDto({
      product: {
        id: "p9", shop_id: "s1", user_id: "u1", name: "Vase", price_cents: 9000,
        description: null, image_url: null, created_at: "t",
        is_preorder: true, preorder_release_at: future, preorder_proof_required: true,
      },
    });
    expect(saved).not.toBeNull();
    expect(isMadeToOrderProduct(saved!)).toBe(true);
  });

  it("the reserve payload is the 2D form's exact body, and the address gate is field-for-field", () => {
    const addr = emptyReserveAddress();
    expect(addr).toEqual({ street: "", city: "", state: "", zip: "", country: "USA" });
    expect(reserveAddressComplete(addr)).toBe(false);
    const full = { street: "1 Main St", city: "Akron", state: "OH", zip: "44301", country: "USA" };
    expect(reserveAddressComplete(full)).toBe(true);
    expect(reserveAddressComplete({ ...full, zip: "" })).toBe(false);
    const payload = buildReservePayload("shop", "prod-1", full);
    expect(payload).toEqual({ rail: "shop", productId: "prod-1", shippingAddress: full });
    /* The payload carries its own copy — later form edits never rewrite a sent body. */
    expect(payload.shippingAddress).not.toBe(full);
  });

  it("the seller bench parses tolerantly: no preorders array is no view at all", () => {
    expect(parsePhysicalPreorders(null)).toBeNull();
    expect(parsePhysicalPreorders({})).toBeNull();
    expect(parsePhysicalPreorders({ preorders: "nope" })).toBeNull();
    expect(parsePhysicalPreorders({ preorders: [] })).toEqual([]);
  });

  it("rows parse in the 2D panel's shape; bent rows drop instead of rendering invented states", () => {
    const rows = parsePhysicalPreorders({
      preorders: [
        {
          id: "o1", rail: "shop", productId: "p1", productTitle: "Vase", amountCents: 9000,
          status: "awaiting_proof", releaseAt: future,
          shippingAddress: { street: "1 Main St", city: "Akron", state: "OH", zip: "44301", country: "USA" },
          proofUrl: null, proofNote: null, chargedAt: null, createdAt: "2026-11-01T00:00:00.000Z",
        },
        { id: "o2", status: "half_paid" },
        { status: "awaiting_proof" },
        "junk",
        {
          id: "o3", rail: "storefront", productId: "p2", productTitle: "Print", amountCents: "lots",
          status: "in_production", releaseAt: future, shippingAddress: null,
          proofUrl: "https://example.com/proof.png", proofNote: "first pass", chargedAt: "2026-11-02T00:00:00.000Z",
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows![0]).toEqual({
      id: "o1", rail: "shop", productId: "p1", productTitle: "Vase", amountCents: 9000,
      status: "awaiting_proof", releaseAt: future,
      shippingAddress: { street: "1 Main St", city: "Akron", state: "OH", zip: "44301", country: "USA" },
      proofUrl: null, proofNote: null, chargedAt: null, createdAt: "2026-11-01T00:00:00.000Z",
    });
    expect(rows![1]!.amountCents).toBe(0);
    expect(rows![1]!.rail).toBe("storefront");
    expect(rows![1]!.proofUrl).toBe("https://example.com/proof.png");
  });

  it("the status words are the shared library.mto* keys, one per state", () => {
    expect(PHYSICAL_PREORDER_STATUS_KEY).toEqual({
      awaiting_proof: "library.mtoAwaitingProof",
      proof_ready: "library.mtoProofReady",
      charge_pending: "library.mtoChargePending",
      in_production: "library.mtoInProduction",
      proof_rejected: "library.mtoRejected",
      cancelled: "library.mtoCancelled",
    });
  });

  it("the proof door opens in exactly the 2D panel's states, and a blank proof never rides", () => {
    expect(physicalPreorderCanProof("awaiting_proof")).toBe(true);
    expect(physicalPreorderCanProof("proof_ready")).toBe(true);
    expect(physicalPreorderCanProof("proof_rejected")).toBe(true);
    expect(physicalPreorderCanProof("charge_pending")).toBe(false);
    expect(physicalPreorderCanProof("in_production")).toBe(false);
    expect(physicalPreorderCanProof("cancelled")).toBe(false);
    expect(buildProofPayload("", "note")).toBeNull();
    expect(buildProofPayload("   ", "note")).toBeNull();
    expect(buildProofPayload("  https://example.com/p.png ", "first pass")).toEqual({
      proofUrl: "https://example.com/p.png", proofNote: "first pass",
    });
  });

  it("the stand wires the pre-order doors on the existing rails (source pins)", () => {
    /* The badge + reserve swap ride the product card; the cart is filtered. */
    expect(standsSrc).toContain('data-testid="world-shop-preorder-badge"');
    expect(standsSrc).toContain("cartWithoutMadeToOrder(detailedMarketCart(cart, products))");
    /* Reserving posts the 2D rail with the shop rail's name — no charge. */
    expect(standsSrc).toContain('fetch("/api/preorders/physical/reserve"');
    expect(standsSrc).toContain('buildReservePayload("shop", productId, addr)');
    /* The seller bench reads the selling rail and posts proofs on the panel's door. */
    expect(standsSrc).toContain('fetch("/api/preorders/selling/physical"');
    expect(standsSrc).toContain("fetch(`/api/preorders/${order.id}/proof`");
    expect(standsSrc).toContain('data-testid="world-shop-preorders"');
    expect(standsSrc).toContain('data-testid="world-shop-manage-tab-preorders"');
  });
});

describe("stand settings — commerce pixels ride the page's pixel-only PATCH (B4-03)", () => {
  it("the pixels object narrows honestly — bent fields fail the whole set", () => {
    expect(parseShopPixels({ metaPixelId: "123456789012345", tiktokPixelId: null, googleTagId: "G-ABC123XYZ9" })).toEqual({
      metaPixelId: "123456789012345",
      tiktokPixelId: null,
      googleTagId: "G-ABC123XYZ9",
    });
    expect(parseShopPixels({})).toEqual({ metaPixelId: null, tiktokPixelId: null, googleTagId: null });
    expect(parseShopPixels({ metaPixelId: 42 })).toBeNull();
    expect(parseShopPixels(null)).toBeNull();
    expect(parseShopPixels("nope")).toBeNull();
  });

  it("the mine read and the settings-save answer carry the pixels through", () => {
    const mine = parseMineShops({
      shops: [{ id: "s1", name: "Gold", handle: "gold", pixels: { metaPixelId: "123456", tiktokPixelId: null, googleTagId: null } }],
    });
    expect(mine[0]?.pixels).toEqual({ metaPixelId: "123456", tiktokPixelId: null, googleTagId: null });
    const saved = savedShopDto({
      shop: { id: "s1", name: "Gold", handle: "gold", pixels: { metaPixelId: null, tiktokPixelId: "C9ABCDEFGHIJKLMN12", googleTagId: null } },
    });
    expect(saved?.mine.pixels).toEqual({ metaPixelId: null, tiktokPixelId: "C9ABCDEFGHIJKLMN12", googleTagId: null });
  });

  it("the form prefill mirrors pixelsToForm — null reads blank", () => {
    expect(shopPixelsFormFromShop({ metaPixelId: "123456", tiktokPixelId: null, googleTagId: "G-ABC123XYZ9" })).toEqual({
      metaPixelId: "123456",
      tiktokPixelId: "",
      googleTagId: "G-ABC123XYZ9",
    });
    expect(shopPixelsFormFromShop(undefined)).toEqual({ metaPixelId: "", tiktokPixelId: "", googleTagId: "" });
    expect(shopPixelsFormFromShop(null)).toEqual({ metaPixelId: "", tiktokPixelId: "", googleTagId: "" });
  });

  it("the problem gate is the 2D form's own — blank allowed, bent refused in field order", () => {
    expect(shopPixelsProblem({ metaPixelId: "", tiktokPixelId: "", googleTagId: "" })).toBeNull();
    expect(shopPixelsProblem({ metaPixelId: "123456789012345", tiktokPixelId: "C9ABCDEFGHIJKLMN12", googleTagId: "G-ABC123XYZ9" })).toBeNull();
    expect(shopPixelsProblem({ metaPixelId: "abc", tiktokPixelId: "", googleTagId: "" })).toBe("meta");
    expect(shopPixelsProblem({ metaPixelId: "", tiktokPixelId: "!!", googleTagId: "" })).toBe("tiktok");
    expect(shopPixelsProblem({ metaPixelId: "", tiktokPixelId: "", googleTagId: "nope" })).toBe("google");
  });

  it("the save body is the page's exact pixel-only shape, trimmed", () => {
    expect(buildShopPixelsPayload({ metaPixelId: " 123456 ", tiktokPixelId: "", googleTagId: "G-ABC123XYZ9" })).toEqual({
      meta_pixel_id: "123456",
      tiktok_pixel_id: "",
      google_tag_id: "G-ABC123XYZ9",
    });
  });

  it("source pins: the settings tab carries the fields and the pixel-only save", () => {
    expect(standsSrc).toContain('data-testid="world-shop-pixels"');
    expect(standsSrc).toContain("world-shop-pixels-${f.key}");
    expect(standsSrc).toContain('data-testid="world-shop-pixels-save"');
    expect(standsSrc).toContain("body: JSON.stringify(buildShopPixelsPayload(pixelsForm))");
    expect(standsSrc).toContain("shopPixelsFormFromShop(mineShop.pixels)");
    expect(standsSrc).toContain("shopPixelsFormFromShop(saved.mine.pixels)");
    expect(standsSrc).toContain('t("commercePixels.title")');
    expect(standsSrc).toContain('t("commercePixels.blankNote")');
  });
});

describe("stand management — pause/resume and the bump offer ride the page's verbs (B4-05)", () => {
  const UUID_A = "11111111-1111-4111-8111-111111111111";
  const UUID_B = "22222222-2222-4222-8222-222222222222";

  it("the bump config narrows like the rail's reader — UUID target, whole percent 0–90", () => {
    expect(parseShopBumpConfig({ bumpProductId: UUID_B, percentOff: 10 })).toEqual({ bumpProductId: UUID_B, percentOff: 10 });
    expect(parseShopBumpConfig({ bumpProductId: "not-a-uuid", percentOff: 10 })).toBeNull();
    expect(parseShopBumpConfig({ bumpProductId: UUID_B, percentOff: 91 })).toBeNull();
    expect(parseShopBumpConfig({ bumpProductId: UUID_B, percentOff: 1.5 })).toBeNull();
    expect(parseShopBumpConfig(null)).toBeNull();
  });

  it("the owner's list parses honestly — no products array is a failed read", () => {
    expect(parseOwnerProductList(null)).toBeNull();
    expect(parseOwnerProductList({})).toBeNull();
    expect(parseOwnerProductList({ products: "nope" })).toBeNull();
    const parsed = parseOwnerProductList({
      products: [
        { id: "p1", name: "Tee", price_cents: 2500, status: "paused", bumpConfig: { bumpProductId: UUID_B, percentOff: 15 } },
        { id: "p2", name: "Hat", price_cents: 1500 },
        { name: "No id", price_cents: 100 },
      ],
    });
    expect(parsed).toHaveLength(2);
    expect(parsed![0]).toMatchObject({ id: "p1", status: "paused", bumpConfig: { bumpProductId: UUID_B, percentOff: 15 } });
    expect(parsed![1]).toMatchObject({ id: "p2", status: "active", bumpConfig: null });
  });

  it("the manager's rows merge: public rows enriched, paused owner-only rows appended", () => {
    const pub = [
      { id: "p1", name: "Tee", price_cents: 2500, description: null, image_url: null },
      { id: "p2", name: "Hat", price_cents: 1500, description: null, image_url: null },
    ];
    const owners = parseOwnerProductList({
      products: [
        { id: "p1", name: "Tee", price_cents: 2500, status: "paused", bumpConfig: null },
        { id: "p3", name: "Hidden", price_cents: 900, status: "paused", bumpConfig: null },
      ],
    })!;
    const rows = managerProductRows(pub, owners);
    expect(rows.map((r) => r.id)).toEqual(["p1", "p2", "p3"]);
    expect(rows[0]!.status).toBe("paused");
    expect(rows[1]!.status).toBeUndefined();
    /* No owner list — the public rows stand, no pause state guessed. */
    expect(managerProductRows(pub, null)).toBe(pub);
  });

  it("the pause body flips the row's truth; a just-paused row keeps its state through savedProductDto", () => {
    expect(productIsPaused({ status: "paused" })).toBe(true);
    expect(productIsPaused({ status: "active" })).toBe(false);
    expect(productIsPaused({})).toBe(false);
    expect(buildProductStatusPayload({ status: "paused" })).toEqual({ status: "active" });
    expect(buildProductStatusPayload({ status: "active" })).toEqual({ status: "paused" });
    expect(buildProductStatusPayload({})).toEqual({ status: "paused" });
    const saved = savedProductDto({
      product: { id: "p1", name: "Tee", price_cents: 2500, description: null, image_url: null, status: "paused", bumpConfig: { bumpProductId: UUID_B, percentOff: 5 } },
    });
    expect(saved).toMatchObject({ status: "paused", bumpConfig: { bumpProductId: UUID_B, percentOff: 5 } });
    expect(saved!.id).toBe("p1");
    void UUID_A;
  });

  it("the bump body carries the page's gates — whole percent 0–90, no target clears at 0", () => {
    expect(buildShopBumpPayload(UUID_B, "25")).toEqual({ bumpProductId: UUID_B, percentOff: 25 });
    expect(buildShopBumpPayload("", "25")).toEqual({ bumpProductId: null, percentOff: 0 });
    expect(buildShopBumpPayload(UUID_B, "91")).toBeNull();
    expect(buildShopBumpPayload(UUID_B, "-1")).toBeNull();
    expect(buildShopBumpPayload(UUID_B, "abc")).toBeNull();
  });

  it("the bump save answer narrows — stored config + the live truth, nothing invented", () => {
    expect(parseShopBumpSave({ bumpConfig: { bumpProductId: UUID_B, percentOff: 10 }, offerLive: true })).toEqual({
      bumpConfig: { bumpProductId: UUID_B, percentOff: 10 },
      offerLive: true,
    });
    expect(parseShopBumpSave({ bumpConfig: null, offerLive: false })).toEqual({ bumpConfig: null, offerLive: false });
    expect(parseShopBumpSave({ bumpConfig: { bumpProductId: "bent", percentOff: 10 } })).toBeNull();
    expect(parseShopBumpSave(null)).toBeNull();
  });

  it("source pins: the rows carry pause + chips, the form carries the bump editor", () => {
    expect(standsSrc).toContain("managerProductRows(products, ownerProducts ?? null)");
    expect(standsSrc).toContain("fetch(`/api/shops/${shop.id}/products`, { headers: await authHeaders() })");
    expect(standsSrc).toContain("const parsed = parseOwnerProductList(data);");
    expect(standsSrc).toContain('data-testid="world-shop-manage-pause"');
    expect(standsSrc).toContain("body: JSON.stringify(buildProductStatusPayload(row))");
    expect(standsSrc).toContain('data-testid="world-shop-owner-products-retry"');
    expect(standsSrc).toContain('data-testid="world-shop-bump"');
    expect(standsSrc).toContain("fetch(`/api/shops/${shop.id}/products/${editingProduct.id}/bump`");
    expect(standsSrc).toContain('method: "PUT"');
    expect(standsSrc).toContain("buildShopBumpPayload(bumpTargetId, bumpPercent)");
    expect(standsSrc).toContain("setBumpTargetId(ownerRow.bumpConfig?.bumpProductId ?? \"\")");
  });
});
