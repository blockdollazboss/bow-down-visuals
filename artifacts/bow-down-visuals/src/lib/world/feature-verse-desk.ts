/**
 * feature-verse-desk.ts — the pure logic behind the World's
 * Feature Verse desk (Stack 50 wave 3, item B-07): the Feature
 * Verse market + "Feature Orders" that the 2D Collabs page and
 * the Library's Feature Orders tab run as
 * components/collabs/FeatureVersePanel.tsx on the
 * lib/feature-verse rails, and the World had no form for (the
 * World's CollabsDesk rides only /api/collabs/* — a different
 * rail; this desk is a bench in that desk's Community Hall stack,
 * not a part of the CollabsDesk seam).
 *
 * THE RAILS ARE THE PANEL'S OWN — no parallel API. The endpoint
 * paths, DTO types, the written-terms notice, the split rule and
 * the viewer-action machine are all imported from
 * lib/feature-verse, never re-derived, so the two surfaces can
 * never disagree about what an order may do next:
 *   GET  /api/feature-verse/listings        the market
 *   GET  /api/feature-verse/listings/mine   the walker's listing
 *   PUT  /api/feature-verse/listings/mine   save my listing
 *   GET  /api/feature-verse/orders          orders, both sides
 *   POST /api/feature-verse/orders          propose terms (no charge)
 *   POST /api/feature-verse/orders/:id/<verb>  sign / decline /
 *        fund / deliver / confirm / dispute / refund
 *
 * THE ONE CHARGE: funding escrow holds the buyer's fee
 * (the order's own creator-set priceVb). That POST rides the
 * World's standing CreditConfirm path (confirmedFetch with the
 * order's price as the override — the price is creator-set per
 * order, so no registry row can name it; the CollabsDesk match
 * rides the same override shape). Cancelling the confirmation
 * sends nothing. Proposing terms charges nothing (the panel
 * says so and the rail agrees), and sign / decline / deliver /
 * confirm / dispute / refund move an existing hold or nothing —
 * they ride plain authed fetches exactly as the panel's do.
 *
 * HONEST LOADS: every parser below narrows strictly — a payload
 * that isn't the rail's shape parses to null, and the desk
 * renders its failed state with a retry, never an invented
 * empty market or an invented "no orders".
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/FeatureVerseDesk.tsx is
 * the shell that fetches and renders.
 */
import {
  FEATURE_VERSE_LISTINGS_PATH,
  FEATURE_VERSE_MY_LISTING_PATH,
  FEATURE_VERSE_ORDERS_PATH,
  featureVerseActionPath,
  type FeatureVerseAction,
  type FeatureVerseListing,
  type FeatureVerseOrder,
} from "@/lib/feature-verse";

export {
  FEATURE_VERSE_LISTINGS_PATH,
  FEATURE_VERSE_MY_LISTING_PATH,
  FEATURE_VERSE_ORDERS_PATH,
  featureVerseActionPath,
};
export type { FeatureVerseAction, FeatureVerseListing, FeatureVerseOrder };

/** The CreditConfirm feature name for the escrow hold — the
 *  fund is the desk's one charge, priced by the order itself. */
export const FEATURE_VERSE_FUND_FEATURE = "Feature Verse — fund escrow";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isListing(v: unknown): v is FeatureVerseListing {
  if (!isRecord(v)) return false;
  return (
    typeof v["id"] === "string" &&
    typeof v["creatorUserId"] === "string" &&
    typeof v["creatorName"] === "string" &&
    typeof v["priceVb"] === "number" &&
    typeof v["title"] === "string" &&
    typeof v["active"] === "boolean" &&
    typeof v["isMine"] === "boolean"
  );
}

function isOrder(v: unknown): v is FeatureVerseOrder {
  if (!isRecord(v)) return false;
  return (
    typeof v["id"] === "string" &&
    typeof v["listingId"] === "string" &&
    typeof v["priceVb"] === "number" &&
    typeof v["status"] === "string" &&
    typeof v["escrowStatus"] === "string" &&
    typeof v["isBuyer"] === "boolean" &&
    typeof v["isCreator"] === "boolean" &&
    typeof v["canDeliver"] === "boolean" &&
    Array.isArray(v["splits"])
  );
}

/** GET /api/feature-verse/listings → the market rows, or null
 *  when the payload isn't the rail's shape (the desk reports a
 *  failed load — never an invented empty market). */
export function parseFeatureVerseListings(payload: unknown): FeatureVerseListing[] | null {
  if (!isRecord(payload) || !Array.isArray(payload["listings"])) return null;
  const rows = payload["listings"];
  if (!rows.every(isListing)) return null;
  return rows as FeatureVerseListing[];
}

/** GET /api/feature-verse/listings/mine → { listing } where the
 *  listing is a real listing or an honest null (the walker has
 *  none). Anything else is a failed load (undefined). */
export function parseFeatureVerseMyListing(payload: unknown): FeatureVerseListing | null | undefined {
  if (!isRecord(payload) || !("listing" in payload)) return undefined;
  const listing = payload["listing"];
  if (listing === null) return null;
  return isListing(listing) ? listing : undefined;
}

/** GET /api/feature-verse/orders → the order rows, or null on
 *  shape drift (failed load, never an invented "no orders"). */
export function parseFeatureVerseOrders(payload: unknown): FeatureVerseOrder[] | null {
  if (!isRecord(payload) || !Array.isArray(payload["orders"])) return null;
  const rows = payload["orders"];
  if (!rows.every(isOrder)) return null;
  return rows as FeatureVerseOrder[];
}

/** The my-listing form's price rule, mirrored from the panel:
 *  creator-entered only — a whole number above zero; there is
 *  no platform default price to fall back to. */
export function featureVersePriceReady(priceText: string): boolean {
  const n = Number(priceText);
  return Number.isInteger(n) && n > 0;
}

export function featureVersePriceVb(priceText: string): number {
  return Number(priceText);
}
