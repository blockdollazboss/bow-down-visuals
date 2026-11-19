/**
 * feature-verse-desk — the World Feature Verse desk's pure logic
 * (Stack 50 wave 3, item B-07: the Collabs page's Feature Verse
 * market + the Library's "Feature Orders", in-World). Pins:
 * (a) the endpoints are the 2D panel's exact rails, imported
 *     from lib/feature-verse — never re-typed;
 * (b) the parses are honest: only the rail's real shapes narrow
 *     through; anything else is null / undefined, so the desk
 *     reports a failed load instead of an invented empty market
 *     or invented "no orders";
 * (c) the my-listing read is a true tri-state: a listing, an
 *     honest null (the walker has none), or undefined (failed);
 * (d) the price rule is the panel's: creator-entered, a whole
 *     number above zero — no platform default;
 * (e) source pins: the desk rides those rails for browse / my
 *     listing / orders and every order verb, the ONE charge
 *     (fund escrow) rides confirmedFetch priced by the order
 *     itself, proposing terms charges nothing, StationPanel
 *     stacks the bench under CollabsDesk in the Community Hall,
 *     and the CollabsDesk seam stays on its own /api/collabs
 *     rails (a different rail — untouched by this item).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  FEATURE_VERSE_LISTINGS_PATH,
  FEATURE_VERSE_MY_LISTING_PATH,
  FEATURE_VERSE_ORDERS_PATH,
} from "../feature-verse";
import {
  FEATURE_VERSE_FUND_FEATURE,
  featureVersePriceReady,
  parseFeatureVerseListings,
  parseFeatureVerseMyListing,
  parseFeatureVerseOrders,
} from "./feature-verse-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/FeatureVerseDesk.tsx");
const panelSource = read("../../components/world/StationPanel.tsx");
const collabsDeskSource = read("../../components/world/native/CollabsDesk.tsx");

const LISTING = {
  id: "l1", creatorUserId: "u2", creatorName: "Maker", priceVb: 750,
  title: "Feature verse", description: "16 bars", turnaroundDays: 3,
  active: true, isMine: false,
};
const ORDER = {
  id: "o1", listingId: "l1", buyerUserId: "u1", creatorUserId: "u2",
  isBuyer: true, isCreator: false, priceVb: 750, trackContext: "Song",
  usageTerms: "Terms", deadlineAsk: null, splits: [{ name: "A", sharePct: 50 }],
  status: "terms_proposed", statusLabel: "x", escrowStatus: "none",
  escrowLabel: "y", buyerSignedAt: null, creatorSignedAt: null,
  bothSigned: false, termsFrozen: false, canDeliver: false, signBy: null,
  deliveryNote: null, deliveryUrl: null, disputeReason: null, termsNotice: "n",
};

describe("feature-verse-desk — the rails are the 2D panel's own", () => {
  it("endpoint constants are lib/feature-verse's exact paths", () => {
    expect(FEATURE_VERSE_LISTINGS_PATH).toBe("/api/feature-verse/listings");
    expect(FEATURE_VERSE_MY_LISTING_PATH).toBe("/api/feature-verse/listings/mine");
    expect(FEATURE_VERSE_ORDERS_PATH).toBe("/api/feature-verse/orders");
  });

  it("the component fetches all three rails and posts every order verb on the panel's action path", () => {
    expect(deskSource).toContain("FEATURE_VERSE_LISTINGS_PATH");
    expect(deskSource).toContain("FEATURE_VERSE_MY_LISTING_PATH");
    expect(deskSource).toContain("FEATURE_VERSE_ORDERS_PATH");
    expect(deskSource).toContain("featureVerseActionPath(order.id, action)");
    expect(deskSource).toContain("featureVerseViewerActions(o)");
  });
});

describe("feature-verse-desk — honest parsing", () => {
  it("real listings / orders narrow through", () => {
    expect(parseFeatureVerseListings({ listings: [LISTING] })).toEqual([LISTING]);
    expect(parseFeatureVerseListings({ listings: [] })).toEqual([]);
    expect(parseFeatureVerseOrders({ orders: [ORDER] })).toEqual([ORDER]);
    expect(parseFeatureVerseOrders({ orders: [] })).toEqual([]);
  });

  it("shape drift is a failed load, never an invented empty", () => {
    expect(parseFeatureVerseListings(null)).toBeNull();
    expect(parseFeatureVerseListings({})).toBeNull();
    expect(parseFeatureVerseListings({ listings: "x" })).toBeNull();
    expect(parseFeatureVerseListings({ listings: [{ id: 1 }] })).toBeNull();
    expect(parseFeatureVerseOrders(null)).toBeNull();
    expect(parseFeatureVerseOrders({ orders: [{ id: "o1" }] })).toBeNull();
  });

  it("my listing is a tri-state: listing / honest none / failed", () => {
    expect(parseFeatureVerseMyListing({ listing: LISTING })).toEqual(LISTING);
    expect(parseFeatureVerseMyListing({ listing: null })).toBeNull();
    expect(parseFeatureVerseMyListing({})).toBeUndefined();
    expect(parseFeatureVerseMyListing({ listing: { id: 1 } })).toBeUndefined();
    expect(parseFeatureVerseMyListing(null)).toBeUndefined();
  });

  it("the desk renders the failed state with a retry, not an empty market", () => {
    expect(deskSource).toContain('data-testid="world-feature-verse-failed"');
    expect(deskSource).toContain("NativeErrorState");
    expect(deskSource).toContain('state === "failed"');
  });
});

describe("feature-verse-desk — the price rule is the panel's", () => {
  it("creator-entered whole numbers above zero only", () => {
    expect(featureVersePriceReady("750")).toBe(true);
    expect(featureVersePriceReady("")).toBe(false);
    expect(featureVersePriceReady("0")).toBe(false);
    expect(featureVersePriceReady("-5")).toBe(false);
    expect(featureVersePriceReady("12.5")).toBe(false);
    expect(featureVersePriceReady("abc")).toBe(false);
  });
});

describe("feature-verse-desk — the one charge confirms first", () => {
  it("fund escrow rides confirmedFetch priced by the order itself", () => {
    expect(FEATURE_VERSE_FUND_FEATURE).toContain("escrow");
    expect(deskSource).toContain("useConfirmedApi");
    expect(deskSource).toContain('action === "fund"');
    expect(deskSource).toContain("overrideCost: order.priceVb");
    expect(deskSource).toContain("overrideFeature: FEATURE_VERSE_FUND_FEATURE");
    expect(deskSource).toContain("if (!res) return;");
  });

  it("proposing terms is a plain post — nothing is charged before both sign", () => {
    const start = deskSource.indexOf("async function placeOrder()");
    const body = deskSource.slice(start, deskSource.indexOf("async function act("));
    expect(body).toContain("fetch(FEATURE_VERSE_ORDERS_PATH");
    expect(body).not.toContain("confirmedFetch");
    expect(body).toContain("idempotencyKey: orderKeyRef.current");
  });
});

describe("feature-verse-desk — placement", () => {
  it("StationPanel stacks the bench under CollabsDesk in the Community Hall", () => {
    expect(panelSource).toContain('import("@/components/world/native/FeatureVerseDesk")');
    const collabsAt = panelSource.indexOf("<CollabsDesk");
    const verseAt = panelSource.indexOf("<FeatureVerseDesk");
    expect(collabsAt).toBeGreaterThan(-1);
    expect(verseAt).toBeGreaterThan(collabsAt);
    expect(panelSource).toContain("<FeatureVerseDesk isLight={isLight} isGuest={isGuest} />");
  });

  it("the desk self-gates guests to the sign-in pitch and never loads for them", () => {
    expect(deskSource).toContain("if (isGuest) return;");
    expect(deskSource).toContain("GUEST_SIGN_IN_HREF");
  });

  it("the CollabsDesk (a different rail) is untouched by this item", () => {
    expect(collabsDeskSource).not.toContain("feature-verse");
    expect(collabsDeskSource).not.toContain("FeatureVerse");
  });
});
