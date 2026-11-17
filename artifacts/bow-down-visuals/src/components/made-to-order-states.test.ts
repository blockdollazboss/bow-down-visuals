/**
 * made-to-order-states.test.ts — Final Stack lane 09 (migration 0348):
 * the physical half of product pre-orders.
 *
 * Pins:
 *  - the badge flips its money fact for proof products: the
 *    made-to-order badge + the pay-at-proof-approval note render
 *    INSTEAD of the charged-at-order note;
 *  - both seller forms carry the physical/merch pre-order toggle +
 *    design-proof toggle and send preorder_proof_required;
 *  - the shop detail view swaps add-to-cart for the reserve form on
 *    proof products (no cart path can charge them at order), and the
 *    storefront product page mounts the reserve form too;
 *  - the reserve form posts the house address shape to the reserve
 *    door and states the no-charge fact;
 *  - the buyer/seller panels in the Library + dashboards wire the
 *    proof approve/reject, confirm-charge, cancel-physical and
 *    proof-upload doors;
 *  - every new copy key exists in the English catalog and the
 *    no-charge fact is stated in the copy itself.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
const myShop = read("../pages/my-shop.tsx");
const storeDash = read("../pages/store-dashboard.tsx");
const shopPage = read("../pages/shop.tsx");
const storefrontProduct = read("../pages/storefront-product.tsx");
const purchases = read("./library/PurchasesPanel.tsx");
const badge = read("./PreorderBadge.tsx");
const reserve = read("./MadeToOrderReserve.tsx");
const orders = read("./MadeToOrderOrders.tsx");
const en = JSON.parse(read("../locales/en.json")) as Record<string, Record<string, string>>;

describe("badge — proof products state the other money fact", () => {
  it("renders the made-to-order badge and proof note instead of charged-at-order", () => {
    expect(badge).toContain('t("shop.madeToOrderBadge")');
    expect(badge).toContain('t("shop.preorderProofNote")');
    expect(badge).toContain("requiresProof ?");
  });
});

describe("seller forms — physical pre-order + proof toggles", () => {
  it("my-shop carries the physical toggle pair and sends the proof flag", () => {
    expect(myShop).toContain('data-testid="preorder-toggle-physical"');
    expect(myShop).toContain('data-testid="preorder-proof-toggle"');
    expect(myShop).toContain('data-testid="preorder-release-physical"');
    expect(myShop).toContain('preorder_proof_required: pProductType === "physical" ? pPreorderProof : false');
    expect(myShop).toContain("<MadeToOrderSellerPanel />");
  });

  it("store-dashboard carries the merch toggle pair and sends the proof flag", () => {
    expect(storeDash).toContain('data-testid="preorder-toggle-physical"');
    expect(storeDash).toContain('data-testid="preorder-proof-toggle"');
    expect(storeDash).toContain('preorderProofRequired: form.kind === "merch" && form.isPreorder ? form.preorderProof : false');
    expect(storeDash).toContain("<MadeToOrderSellerPanel />");
  });
});

describe("buyer surfaces — reserve replaces the charge-at-order path", () => {
  it("shop detail swaps add-to-cart for the reserve form on proof products", () => {
    expect(shopPage).toContain("selected.is_preorder && selected.preorder_proof_required");
    expect(shopPage).toContain('<MadeToOrderReserve rail="shop" productId={selected.id} />');
  });

  it("storefront product page mounts the reserve form for proof pre-orders", () => {
    expect(storefrontProduct).toContain("data.product.preorder?.requiresProof");
    expect(storefrontProduct).toContain('<MadeToOrderReserve rail="storefront" productId={data.product.id} />');
  });

  it("the reserve form posts the house address shape and states no-charge", () => {
    expect(reserve).toContain('"/api/preorders/physical/reserve"');
    expect(reserve).toContain("shippingAddress: addr");
    expect(reserve).toContain("data-testid={`reserve-address-${key}`}");
    for (const k of ["street", "city", "state", "zip", "country"]) {
      expect(reserve).toContain(`"${k}"`);
    }
    expect(reserve).toContain('t("shop.reserveSubmit")');
    expect(reserve).toContain('t("shop.reserveDone")');
  });
});

describe("library + dashboards — the proof lifecycle doors", () => {
  it("the buyer panel is docked in PurchasesPanel", () => {
    expect(purchases).toContain("<MadeToOrderBuyerPanel />");
  });

  it("the panels wire approve / reject / confirm / cancel / proof upload", () => {
    expect(orders).toContain("/api/preorders/mine/physical");
    expect(orders).toContain("/api/preorders/selling/physical");
    expect(orders).toContain("/proof/approve");
    expect(orders).toContain("/proof/reject");
    expect(orders).toContain("/confirm-charge");
    expect(orders).toContain("/cancel-physical");
    expect(orders).toContain("/proof`, \"POST\"");
    expect(orders).toContain("EmbeddedSessionCheckout");
  });
});

describe("copy keys exist in the English catalog", () => {
  it("all made-to-order keys are present and state the no-charge fact", () => {
    for (const k of ["preorderProofToggle", "preorderProofHelp"]) {
      expect(en.myShop?.[k], `myShop.${k}`).toBeTruthy();
    }
    for (const k of ["madeToOrderBadge", "preorderProofNote", "reserveTitle", "reserveSubmit", "reserveDone", "reserveFailed", "addressStreet", "addressCity", "addressState", "addressZip", "addressCountry"]) {
      expect(en.shop?.[k], `shop.${k}`).toBeTruthy();
    }
    for (const k of ["mtoTitle", "mtoSellerTitle", "mtoAwaitingProof", "mtoProofReady", "mtoChargePending", "mtoInProduction", "mtoRejected", "mtoCancelled", "mtoApprovePay", "mtoRejectProof", "mtoUploadProof"]) {
      expect(en.library?.[k], `library.${k}`).toBeTruthy();
    }
    expect(en.shop?.preorderProofNote).toContain("no charge");
    expect(en.shop?.reserveSubmit).toContain("no charge");
    expect(en.myShop?.preorderProofHelp).toContain("no charge");
  });
});
