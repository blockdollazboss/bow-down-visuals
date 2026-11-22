/**
 * affiliates-desk — the World Affiliate desk's pure seam + placement
 * (Stack 50 Wave 5, item B5-08: the earnings page's
 * AffiliateDeskSection, in-World). Pins:
 * (a) the rails are the section's exact paths, cross-checked
 *     against the 2D section's own source;
 * (b) the payload guards are the section's own normalizers — a
 *     desk missing either chair is null (a failed load, never a
 *     half-shaped render), lists degrade entry-by-entry;
 * (c) the money shapes are the section's: USD formatting, the
 *     affiliate chair's owed+paid headline, the claim body
 *     (surface + productId, nothing else), the share URL
 *     (origin + the code's server path);
 * (d) source pins: the desk rides the seam paths (no rail literal
 *     of its own), claims by POST, copies the share link, fails
 *     honestly with a retry, and the EarningsBoard stacks it
 *     directly under the PayoutDesk.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  AFFILIATES_CLAIM_PATH,
  AFFILIATES_CODES_PATH,
  AFFILIATES_DESK_PATH,
  AFFILIATES_OFFERS_PATH,
  affiliateEarnedTotalCents,
  affiliateShareUrl,
  affiliateUsd,
  buildAffiliateClaimBody,
  normalizeAffiliateCodes,
  normalizeAffiliateDesk,
  normalizeAffiliateOffers,
  type AffiliateDesk,
  type AffiliateOffer,
} from "./affiliates-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/AffiliatesDesk.tsx");
const boardSource = read("../../components/world/native/boards/EarningsBoard.tsx");
const sectionSource = read("../../components/affiliates/AffiliateDeskSection.tsx");

const DESK_PAYLOAD = {
  asSeller: {
    affiliates: [
      { affiliateUserId: "u9", code: "BEE10", salesCount: 3, grossCents: 9000, owedCents: 900, paidCents: 100 },
    ],
    totals: { salesCount: 3, owedCents: 900, paidCents: 100 },
  },
  asAffiliate: {
    products: [],
    totals: { salesCount: 2, owedCents: 500, paidCents: 250 },
  },
  recentSales: [],
  note: "Commission comes out of the seller's cut.",
};

const OFFER: AffiliateOffer = {
  surface: "shop",
  productId: "p1",
  title: "Beat Pack",
  price: "$30.00",
  sellerName: "Maker",
  commissionPct: "10%",
  productPath: "/store/maker/beat-pack",
};

describe("affiliates-desk — the rails", () => {
  it("the paths are the section's exact rails", () => {
    expect(AFFILIATES_DESK_PATH).toBe("/api/affiliates/desk");
    expect(AFFILIATES_CODES_PATH).toBe("/api/affiliates/codes/mine");
    expect(AFFILIATES_OFFERS_PATH).toBe("/api/affiliates/offers");
    expect(AFFILIATES_CLAIM_PATH).toBe("/api/affiliates/codes");
    /* …and the 2D section fetches those very strings. */
    expect(sectionSource).toContain('"/api/affiliates/desk"');
    expect(sectionSource).toContain('"/api/affiliates/codes/mine"');
    expect(sectionSource).toContain('"/api/affiliates/offers"');
    expect(sectionSource).toContain('"/api/affiliates/codes"');
  });
});

describe("affiliates-desk — the payload guards are the section's own", () => {
  it("a whole desk parses with both chairs intact", () => {
    const desk = normalizeAffiliateDesk(DESK_PAYLOAD);
    expect(desk).not.toBeNull();
    expect(desk!.asSeller.affiliates[0]!.code).toBe("BEE10");
    expect(desk!.asAffiliate.totals.owedCents).toBe(500);
    expect(desk!.note).toBe("Commission comes out of the seller's cut.");
  });

  it("a desk missing either chair is not a desk — null, never a half-shaped render", () => {
    expect(normalizeAffiliateDesk({ asSeller: DESK_PAYLOAD.asSeller })).toBeNull();
    expect(normalizeAffiliateDesk({ asAffiliate: DESK_PAYLOAD.asAffiliate })).toBeNull();
    expect(normalizeAffiliateDesk(null)).toBeNull();
    expect(normalizeAffiliateDesk("desk")).toBeNull();
  });

  it("codes and offers degrade entry-by-entry: junk entries drop, fields default", () => {
    const codes = normalizeAffiliateCodes({
      codes: [
        { id: "c1", code: "BEE10", surface: "shop", productTitle: "Beat Pack", shareLink: "/s/BEE10", isActive: true, salesCount: 2, owedCents: 500, paidCents: 0 },
        "junk",
        null,
      ],
    });
    expect(codes).toHaveLength(1);
    expect(codes[0]!.shareLink).toBe("/s/BEE10");
    expect(normalizeAffiliateCodes({})).toEqual([]);
    expect(normalizeAffiliateCodes(null)).toEqual([]);

    const offers = normalizeAffiliateOffers({ offers: [OFFER, 42] });
    expect(offers).toHaveLength(1);
    expect(offers[0]!.productId).toBe("p1");
    expect(normalizeAffiliateOffers({ offers: "nope" })).toEqual([]);
  });
});

describe("affiliates-desk — the money shapes", () => {
  it("USD formats like the section: grouping + two fraction digits", () => {
    expect(affiliateUsd(0)).toBe("$0.00");
    expect(affiliateUsd(900)).toBe("$9.00");
    expect(affiliateUsd(123456)).toBe("$1,234.56");
  });

  it("the affiliate headline is owed + paid, nothing invented", () => {
    const desk = normalizeAffiliateDesk(DESK_PAYLOAD) as AffiliateDesk;
    expect(affiliateEarnedTotalCents(desk)).toBe(750);
  });

  it("the claim body is the offer's surface + productId, nothing else", () => {
    expect(buildAffiliateClaimBody(OFFER)).toEqual({ surface: "shop", productId: "p1" });
  });

  it("the share URL is the origin + the code's server path", () => {
    expect(affiliateShareUrl("https://bowdownvisuals.com", "/s/BEE10"))
      .toBe("https://bowdownvisuals.com/s/BEE10");
  });
});

describe("affiliates-desk — source pins", () => {
  it("the desk rides the seam paths and carries no rail literal of its own", () => {
    expect(deskSource).toContain("AFFILIATES_DESK_PATH");
    expect(deskSource).toContain("AFFILIATES_CODES_PATH");
    expect(deskSource).toContain("AFFILIATES_OFFERS_PATH");
    expect(deskSource).toContain("AFFILIATES_CLAIM_PATH");
    expect(deskSource).not.toContain("/api/affiliates");
    expect(deskSource).toContain('data-testid="world-affiliates-desk"');
  });

  it("claiming posts the seam body; copying writes the seam share URL", () => {
    expect(deskSource).toContain('method: "POST"');
    expect(deskSource).toContain("buildAffiliateClaimBody(offer)");
    expect(deskSource).toContain("affiliateShareUrl(window.location.origin, code.shareLink)");
    /* Claiming charges nothing — no CreditConfirm stands on a
       free rail. */
    expect(deskSource).not.toContain("confirmedFetch");
    expect(deskSource).not.toContain("useConfirmedApi");
  });

  it("the desk fails honestly: its own error state + retry, loading state, both chairs, offers", () => {
    expect(deskSource).toContain("NativeErrorState");
    expect(deskSource).toContain('t("worldAffiliatesDesk.loadError")');
    expect(deskSource).toContain("NativeLoadingState");
    expect(deskSource).toContain('t("worldAffiliatesDesk.oweTitle")');
    expect(deskSource).toContain('t("worldAffiliatesDesk.earnedTitle")');
    expect(deskSource).toContain('t("worldAffiliatesDesk.offersTitle")');
    expect(deskSource).toContain('data-testid="world-affiliates-claim-error"');
  });

  it("sub-load failures are tracked per rail and never dress up as empty (B6-06)", () => {
    /* Each tolerated rail now records its own failure… */
    expect(deskSource).toContain("const [codesFailed, setCodesFailed] = useState(false);");
    expect(deskSource).toContain("const [offersFailed, setOffersFailed] = useState(false);");
    expect(deskSource).toContain("else setCodesFailed(true);");
    expect(deskSource).toContain("else setOffersFailed(true);");
    /* …and each failed strip shows its own error + retry while
       the ledger stands — the codes strip ahead of the genuine
       empty line, the offers strip ahead of the offers list. */
    expect(deskSource).toContain('data-testid="world-affiliates-codes-error"');
    expect(deskSource).toContain('t("worldAffiliatesDesk.codesLoadError")');
    expect(deskSource).toContain('data-testid="world-affiliates-codes-retry"');
    expect(deskSource).toContain('data-testid="world-affiliates-offers-error"');
    expect(deskSource).toContain('t("worldAffiliatesDesk.offersLoadError")');
    expect(deskSource).toContain('data-testid="world-affiliates-offers-retry"');
    expect(deskSource).toContain('t("worldAffiliatesDesk.subLoadRetry")');
    const codesErrAt = deskSource.indexOf('data-testid="world-affiliates-codes-error"');
    const codesEmptyAt = deskSource.indexOf('t("worldAffiliatesDesk.codesEmpty")');
    expect(codesErrAt).toBeGreaterThan(-1);
    expect(codesEmptyAt).toBeGreaterThan(codesErrAt);
    /* A retry re-runs the whole load (the tick the effect rides),
       and each attempt starts by clearing the sub-load flags. */
    expect(deskSource).toContain("setCodesFailed(false);");
    expect(deskSource).toContain("setOffersFailed(false);");
    /* The deliberate-keep stands: a failed CLAIM still names
       itself inline (B5-08) — the sub-load fix never routes a
       claim failure into the whole-desk error state. */
    expect(deskSource).toContain("setClaimFailed(true);");
    expect(deskSource).toContain('data-testid="world-affiliates-claim-error"');
  });

  it("the EarningsBoard stacks the desk directly under the PayoutDesk", () => {
    const payoutAt = boardSource.indexOf("<PayoutDesk isLight={isLight} />");
    const affiliatesAt = boardSource.indexOf("<AffiliatesDesk isLight={isLight} />");
    expect(payoutAt).toBeGreaterThan(-1);
    expect(affiliatesAt).toBeGreaterThan(payoutAt);
    expect(boardSource).toContain('from "@/components/world/native/AffiliatesDesk"');
  });
});
