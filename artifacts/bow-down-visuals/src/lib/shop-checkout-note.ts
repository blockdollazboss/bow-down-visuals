/**
 * shop-checkout-note.ts — which checkout note the shop drawer shows.
 *
 * The note makes a factual claim about where the buyer will pay, so it
 * is keyed on the SAME condition that actually selects the rail at
 * checkout time — not on a proxy for it:
 *
 *   the server's checkout route serves the embedded (on-page) rail
 *   exactly when the client asked for uiMode "embedded" AND the
 *   server's embedded rail is enabled
 *   (`parsed.data.uiMode === "embedded" && isEmbeddedCheckoutEnabled()`).
 *
 * The client asks for "embedded" exactly when it holds a publishable
 * key (hasStripePublishableKey), and the server reports its own half
 * of the condition in the storefront payload
 * (`embeddedCheckoutEnabled`). The on-site wording is shown only when
 * BOTH halves hold; every other state gets the hosted wording, which
 * is the only claim that is true on the fallback rail.
 *
 * Security-accuracy fix, Dec 8, 2026: previously the note was keyed on
 * the publishable key alone, so with the key present but the server's
 * embedded rail switched off, the copy claimed "on this page" while
 * the buyer was redirected to the hosted page.
 */
export function shopCheckoutNoteKey(args: {
  hasPublishableKey: boolean;
  embeddedCheckoutEnabled: boolean;
}): "shop.checkoutNoteOnSite" | "shop.checkoutNote" {
  return args.hasPublishableKey && args.embeddedCheckoutEnabled
    ? "shop.checkoutNoteOnSite"
    : "shop.checkoutNote";
}
