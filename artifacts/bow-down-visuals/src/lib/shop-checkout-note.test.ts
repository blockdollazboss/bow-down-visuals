/**
 * shop-checkout-note.test.ts — the shop drawer's checkout note must
 * describe the rail that will actually be served (security-accuracy,
 * Dec 8, 2026). Both rail states, plus the mixed states, are pinned:
 * the on-site wording appears ONLY when the embedded rail is the one
 * the buyer will get (publishable key present AND the server reports
 * its embedded rail enabled — the same conjunction the checkout route
 * itself uses to select the rail).
 */
import { describe, expect, it } from "vitest";
import { shopCheckoutNoteKey } from "./shop-checkout-note";

describe("shopCheckoutNoteKey — note follows the rail actually served", () => {
  it("embedded rail served (key present, server embedded on) → on-site note", () => {
    expect(
      shopCheckoutNoteKey({ hasPublishableKey: true, embeddedCheckoutEnabled: true }),
    ).toBe("shop.checkoutNoteOnSite");
  });

  it("hosted rail served (no publishable key) → hosted note", () => {
    expect(
      shopCheckoutNoteKey({ hasPublishableKey: false, embeddedCheckoutEnabled: true }),
    ).toBe("shop.checkoutNote");
  });

  it("hosted rail served (key present but server embedded OFF) → hosted note, never the on-page claim", () => {
    expect(
      shopCheckoutNoteKey({ hasPublishableKey: true, embeddedCheckoutEnabled: false }),
    ).toBe("shop.checkoutNote");
  });

  it("nothing configured (no key, server embedded off) → hosted note", () => {
    expect(
      shopCheckoutNoteKey({ hasPublishableKey: false, embeddedCheckoutEnabled: false }),
    ).toBe("shop.checkoutNote");
  });
});
