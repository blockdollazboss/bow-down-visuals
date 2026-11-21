/**
 * affiliates-desk.ts — the World Affiliate desk's pure seam
 * (Stack 50 Wave 5, B5-08).
 *
 * The affiliate desk on the earnings page (components/affiliates/
 * AffiliateDeskSection.tsx, docked at pages/earnings.tsx) had no
 * World form: /api/affiliates appeared in zero World files, so the
 * operating half of the feature — the two-chair ledger, offer
 * claiming, share links — forced a 2D trip even though the World
 * product form already carries the setup half (the per-product
 * affiliate switch + commission %, Wave-4 B4-04). The desk now
 * stacks inside the Earnings Board beside the PayoutDesk, on the
 * section's EXACT rails, named here once so the component and the
 * tests read the same table:
 *
 *   GET  /api/affiliates/desk         → the two-chair ledger + note
 *   GET  /api/affiliates/codes/mine   → my share codes
 *   GET  /api/affiliates/offers       → offers open to claim
 *   POST /api/affiliates/codes        { surface, productId } (claim)
 *
 * Payload guards are NOT re-invented: the desk parses with the 2D
 * section's own normalizers (lib/affiliate-desk-data) — a desk
 * payload missing either chair is not a desk at all (null → the
 * honest failure state), lists degrade entry-by-entry.
 *
 * Money honesty, carried from the section: commission comes out
 * of the SELLER's cut — the platform fee stays 5% and buyers never
 * pay extra. "Owed" is recorded at sale time; "paid" appears only
 * when the payout rails settle it. Claiming an offer charges
 * nothing — it is a free rail and rides no CreditConfirm.
 */
import {
  normalizeAffiliateCodes,
  normalizeAffiliateDesk,
  normalizeAffiliateOffers,
  type AffiliateCode,
  type AffiliateDesk,
  type AffiliateOffer,
} from "@/lib/affiliate-desk-data";

export {
  normalizeAffiliateCodes,
  normalizeAffiliateDesk,
  normalizeAffiliateOffers,
};
export type { AffiliateCode, AffiliateDesk, AffiliateOffer };

/* ─── The rails (AffiliateDeskSection.tsx, verbatim) ─────────────── */

export const AFFILIATES_DESK_PATH = "/api/affiliates/desk";
export const AFFILIATES_CODES_PATH = "/api/affiliates/codes/mine";
export const AFFILIATES_OFFERS_PATH = "/api/affiliates/offers";
export const AFFILIATES_CLAIM_PATH = "/api/affiliates/codes";

/* ─── Money + link shapes (the section's own, verbatim) ──────────── */

/** The section's USD format: cents → "$1,234.56" (en-US grouping,
 *  exactly two fraction digits). */
export function affiliateUsd(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** The share link a code copies: the member's origin + the code's
 *  server-issued path, exactly as the section builds it. */
export function affiliateShareUrl(origin: string, shareLink: string): string {
  return `${origin}${shareLink}`;
}

/** The claim body: the offer's surface + product, nothing else. */
export function buildAffiliateClaimBody(offer: AffiliateOffer): {
  surface: string;
  productId: string;
} {
  return { surface: offer.surface, productId: offer.productId };
}

/** The affiliate chair's headline: everything reselling has earned
 *  — what is still owed plus what has already been paid. */
export function affiliateEarnedTotalCents(desk: AffiliateDesk): number {
  return desk.asAffiliate.totals.owedCents + desk.asAffiliate.totals.paidCents;
}
