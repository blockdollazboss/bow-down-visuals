/**
 * provider-free-payloads.test.ts — stack50-wave3 A-11 pins (W2-04 style).
 *
 * House rule (Wave 2, W2-04): user-facing API error payloads and
 * user-visible stored notes never name providers or demand provider
 * keys. These pins hold the A-11 surfaces to provider-free house copy:
 * the product-photo 503s, the sandbox-confirm 400s, the payout-setup
 * message, and the "via Stripe" purchase notes. Provider names may
 * stay in server logs and code comments — only the payload strings
 * below are pinned.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(__dirname, p), "utf8");

const productPhoto = read("../generate/product-photo.ts");
const sponsors = read("../generate/sponsors.ts");
const performanceBookings = read("../performance-bookings.ts");
const stripeConnect = read("../stripe-connect.ts");
const giftCards = read("../gift-cards.ts");
const store = read("../store.ts");
const storefront = read("../storefront.ts");
const books = read("../books.ts");
const artistVoices = read("../artist-voices.ts");
const brandingShop = read("../generate/branding-shop.ts");
const creatorTiers = read("../creator-tiers.ts");

describe("A-11 product-photo provider-key gates speak house copy", () => {
  it("503s never name Nano Banana / Gemini / Ideogram or demand an API key", () => {
    expect(productPhoto).not.toContain("Nano Banana is not connected");
    expect(productPhoto).not.toContain("Connect a Gemini API key");
    expect(productPhoto).not.toContain("Ideogram is not connected");
    expect(productPhoto).not.toContain("Connect an Ideogram API key");
    expect(productPhoto).toContain(
      'error: "Product photos aren\'t available right now — nothing was charged."',
    );
  });
});

describe("A-11 sandbox-confirm + payout-setup payloads name no provider", () => {
  it("sandbox confirm 400s no longer say Stripe is configured", () => {
    for (const src of [sponsors, performanceBookings]) {
      expect(src).not.toContain("Stripe is configured");
      expect(src).toContain('"Sandbox confirm is disabled — fund via Checkout."');
    }
  });

  it("NOT_ONBOARDED message says payout setup, not Stripe setup", () => {
    expect(stripeConnect).not.toContain("Finish your Stripe setup");
    expect(stripeConnect).toContain('"Finish your payout setup before your first payout."');
  });
});

describe("A4-03 books print-order payloads name no provider", () => {
  it("print-order + validation failures speak house copy, never the provider's words", () => {
    expect(books).not.toContain("Lulu rejected the print order");
    expect(books).not.toContain("Print file validation failed: ${");
    expect(books).toContain(
      '"Your print order couldn\'t be placed — your Visual Bucs were refunded. Please try again."',
    );
    expect(books).toContain(
      '"Your print files didn\'t pass validation — check the book and try again."',
    );
  });
});

describe("A4-08 artist-voices 402s name no provider plan", () => {
  it("IVC gate says the surface can't clone right now, never 'your ElevenLabs plan'", () => {
    expect(artistVoices).not.toContain("Your ElevenLabs plan");
    expect(artistVoices).not.toContain("Upgrade your ElevenLabs plan");
    expect(artistVoices).toContain(
      '"This surface can\'t use instant voice cloning right now — nothing was charged."',
    );
  });
});

describe("A4-09 branding-shop payloads name no provider or key", () => {
  it("demo-order message drops the API-key instruction; refresh speaks house copy", () => {
    expect(brandingShop).not.toContain("connect a Printful API key");
    expect(brandingShop).toContain(
      '"Order received! Demo fulfillment is simulating the dropship flow. No payment has been taken."',
    );
    expect(brandingShop).not.toContain('res.status(msg === "Order not found" ? 404 : 502).json({ error: msg })');
    expect(brandingShop).toContain(
      '"Couldn\'t refresh that order — try again in a moment."',
    );
  });
});

describe("A4-10 creator-tier preview 502 speaks house copy", () => {
  it("proration preview failure never forwards the raw provider/library message", () => {
    expect(creatorTiers).not.toContain("Couldn't price that change: ${msg}");
    expect(creatorTiers).toContain(
      '"Couldn\'t price that change — try again in a moment."',
    );
  });
});

describe("D4-04 books.ts 5xx responses never forward raw err.message", () => {
  it("no 500/502 site in books.ts interpolates the caught error", () => {
    expect(books).not.toContain("status(500).json({ error: err instanceof Error");
    expect(books).not.toContain("status(502).json({ error: err instanceof Error");
    /* The fixed house sentences stand in their place. */
    expect(books).toContain('res.status(500).json({ error: "Failed to list books" })');
    expect(books).toContain('res.status(500).json({ error: "Print order failed" })');
    expect(books).toContain('res.status(500).json({ error: "Quote failed" })');
  });
});

describe("A-11 purchase notes name no provider", () => {
  it("gift-card / store / storefront notes drop 'via Stripe'", () => {
    expect(giftCards).not.toContain("Real-money purchase via Stripe");
    expect(giftCards).toContain("Real-money purchase. The gift card is stored value");
    expect(store).not.toContain("Real-money purchase via Stripe");
    expect(store).toContain('"Real-money purchase. This is not Visual Bucs (AI credits)."');
    expect(storefront).not.toContain("Real-money purchase via Stripe");
    expect(storefront).not.toContain("Real-money sales via Stripe");
    expect(storefront).not.toContain("cash out through Stripe Connect");
    expect(storefront).toContain("cash out from this dashboard.");
    expect(storefront).not.toContain("refunds the buyer in full through Stripe");
    expect(storefront).toContain("Cancelling a paid booking refunds the buyer in full.");
  });
});
