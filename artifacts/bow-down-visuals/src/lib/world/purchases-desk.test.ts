/**
 * purchases-desk — the World Library Purchases desk's pure logic
 * (Stack 50 wave 3, item B-06: buyer downloads, digital pre-order
 * cancel/refund, and the made-to-order buyer verbs, in-World at
 * the My Studio board under the Library desk).
 * Pins:
 * (a) the endpoints are the 2D panels' exact rails — my-purchases,
 *     the digital pre-order cancel, and the four MTO buyer verbs;
 * (b) the my-purchases parse is honest: a payload with no
 *     purchases array is a failed read (null), never an invented
 *     "nothing bought"; malformed rows drop out; the saleId key
 *     is the API's own (the 2D panel's recorded incident);
 * (c) the row action precedence is the 2D panel's own: an
 *     awaiting pre-order (with its id) offers arrives + the
 *     refund door, a delivery that never landed is an order
 *     record, anything else with a download URL downloads — and
 *     a download-less row never offers a dead Download button;
 * (d) the MTO money format is the 2D panel's verbatim cents
 *     format, and the approve answer narrows to a real
 *     clientSecret or nothing;
 * (e) source pins: the desk rides those rails, StationPanel
 *     stacks it under the Library desk at My Studio, the desk
 *     self-gates signed-out walkers, MTO payment mounts the
 *     shared embedded checkout (payment stays at proof
 *     approval), and NO credit confirmation is invented — no VB
 *     moves on these rails and the 2D panels confirm none.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  MTO_MINE_ENDPOINT,
  PURCHASES_ENDPOINT,
  mtoCancelPhysicalEndpoint,
  mtoConfirmChargeEndpoint,
  mtoMoney,
  mtoProofApproveEndpoint,
  mtoProofRejectEndpoint,
  parseApproveClientSecret,
  parseShopPurchases,
  preorderCancelEndpoint,
  purchaseOrderShort,
  purchaseRowAction,
  type ShopPurchaseRow,
} from "./purchases-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/PurchasesDesk.tsx");
const panelSource = read("../../components/world/StationPanel.tsx");

const row = (over: Partial<ShopPurchaseRow> = {}): ShopPurchaseRow => ({
  saleId: "sale-1",
  orderId: "order-123456789",
  productId: "prod-1",
  productName: "Beat Pack",
  downloadUrl: "https://example.com/file.zip",
  fileName: "beats.zip",
  deliveredAt: "2026-11-01T00:00:00.000Z",
  deliveryMissing: false,
  productType: "digital",
  preorder: false,
  preorderId: null,
  releaseAt: null,
  ...over,
});

describe("purchases-desk — the rails are the 2D panels' own", () => {
  it("endpoint constants and builders are the exact paths", () => {
    expect(PURCHASES_ENDPOINT).toBe("/api/shops/my-purchases");
    expect(MTO_MINE_ENDPOINT).toBe("/api/preorders/mine/physical");
    expect(preorderCancelEndpoint("pre-1")).toBe("/api/preorders/pre-1/cancel");
    expect(mtoProofApproveEndpoint("mto-1")).toBe("/api/preorders/mto-1/proof/approve");
    expect(mtoProofRejectEndpoint("mto-1")).toBe("/api/preorders/mto-1/proof/reject");
    expect(mtoCancelPhysicalEndpoint("mto-1")).toBe("/api/preorders/mto-1/cancel-physical");
    expect(mtoConfirmChargeEndpoint("mto-1")).toBe("/api/preorders/mto-1/confirm-charge");
  });

  it("the component fetches the purchases + MTO rails and posts every buyer verb", () => {
    expect(deskSource).toContain("PURCHASES_ENDPOINT");
    expect(deskSource).toContain("MTO_MINE_ENDPOINT");
    expect(deskSource).toContain("preorderCancelEndpoint(p.preorderId)");
    expect(deskSource).toContain("mtoProofApproveEndpoint(id)");
    expect(deskSource).toContain("mtoProofRejectEndpoint(id)");
    expect(deskSource).toContain("mtoCancelPhysicalEndpoint(id)");
    expect(deskSource).toContain("mtoConfirmChargeEndpoint(r.id)");
  });
});

describe("purchases-desk — the purchases parse is honest", () => {
  it("a well-formed payload narrows through on the API's own keys", () => {
    const parsed = parseShopPurchases({
      purchases: [
        {
          saleId: "sale-1",
          orderId: "order-123456789",
          productId: "prod-1",
          productName: "Beat Pack",
          downloadUrl: "https://example.com/file.zip",
          fileName: "beats.zip",
          deliveredAt: "2026-11-01T00:00:00.000Z",
          productType: "digital",
        },
      ],
    });
    expect(parsed).toEqual([row()]);
  });

  it("a payload with no purchases array is a failed read, not an empty shelf", () => {
    expect(parseShopPurchases(null)).toBeNull();
    expect(parseShopPurchases({})).toBeNull();
    expect(parseShopPurchases({ purchases: "nope" })).toBeNull();
    expect(parseShopPurchases([])).toBeNull();
  });

  it("rows without the API's saleId drop out instead of keying undefined", () => {
    const parsed = parseShopPurchases({
      purchases: [{ id: "wrong-key" }, null, { saleId: "sale-2", orderId: "o2" }],
    });
    expect(parsed?.map((r) => r.saleId)).toEqual(["sale-2"]);
  });
});

describe("purchases-desk — the row action is the 2D panel's own precedence", () => {
  it("an awaiting pre-order with its id offers the refund door", () => {
    expect(purchaseRowAction(row({ preorder: true, preorderId: "pre-1", downloadUrl: null }))).toBe("preorder");
  });

  it("a pre-order row missing its id cannot offer the refund door", () => {
    expect(purchaseRowAction(row({ preorder: true, preorderId: null, downloadUrl: null }))).toBe("record");
  });

  it("a delivery that never landed is an order record, never a download", () => {
    expect(purchaseRowAction(row({ deliveryMissing: true }))).toBe("record");
    expect(purchaseRowAction(row({ downloadUrl: null }))).toBe("record");
  });

  it("a delivered row downloads", () => {
    expect(purchaseRowAction(row())).toBe("download");
  });

  it("the order label is the id's first 8 characters, as the panel prints it", () => {
    expect(purchaseOrderShort("order-123456789")).toBe("order-12");
    expect(purchaseOrderShort("short")).toBe("short");
  });
});

describe("purchases-desk — made-to-order money + payment truth", () => {
  it("the money format is the 2D panel's verbatim cents format", () => {
    expect(mtoMoney(0)).toBe("$0.00");
    expect(mtoMoney(1234)).toBe("$12.34");
    expect(mtoMoney(9000)).toBe("$90.00");
  });

  it("the approve answer narrows to a real clientSecret or nothing", () => {
    expect(parseApproveClientSecret({ clientSecret: "cs_123" })).toBe("cs_123");
    expect(parseApproveClientSecret({ clientSecret: "" })).toBeNull();
    expect(parseApproveClientSecret({})).toBeNull();
    expect(parseApproveClientSecret(null)).toBeNull();
  });

  it("MTO payment mounts the shared embedded checkout at proof approval", () => {
    expect(deskSource).toContain("EmbeddedSessionCheckout");
    expect(deskSource).toContain('data-testid="world-purchases-mto-pay-box"');
    expect(deskSource).toContain("parsePhysicalPreorders");
    expect(deskSource).toContain("PHYSICAL_PREORDER_STATUS_KEY");
  });

  it("no credit confirmation is invented — no VB moves on these rails", () => {
    expect(deskSource).not.toContain("useConfirmedApi");
    expect(deskSource).not.toContain("confirmSpend");
    expect(read("./purchases-desk.ts")).not.toContain("useConfirmedApi");
  });
});

describe("purchases-desk — placement and honesty", () => {
  it("StationPanel stacks the desk under the Library desk at My Studio", () => {
    expect(panelSource).toContain('import("@/components/world/native/PurchasesDesk")');
    const libraryAt = panelSource.indexOf("<LibraryDesk");
    const purchasesAt = panelSource.indexOf("<PurchasesDesk");
    expect(libraryAt).toBeGreaterThan(-1);
    expect(purchasesAt).toBeGreaterThan(libraryAt);
  });

  it("the desk self-gates signed-out walkers out", () => {
    expect(deskSource).toContain("if (!user) return null;");
  });

  it("failed loads read as failures with a retry, never as empty states", () => {
    expect(deskSource).toContain('data-testid="world-purchases-error"');
    expect(deskSource).toContain('data-testid="world-purchases-mto-error"');
    expect(deskSource).toContain("worldPurchases.loadFailed");
    expect(deskSource).toContain("worldPurchases.mtoLoadFailed");
  });
});
