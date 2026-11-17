/**
 * preorder-states.test.ts — Stack 20 item 1 (product pre-orders).
 *
 * Pins the buyer- and seller-facing pre-order states the item shipped:
 *  - BOTH seller product forms (my-shop shop_products rail and the
 *    store-dashboard store_products rail) carry the pre-order toggle +
 *    release-date field, and send is_preorder / preorder_release_at /
 *    isPreorder / preorderReleaseAt on save;
 *  - the shared PreorderBadge renders nothing once the release has
 *    passed (isUnreleasedPreorder gate), shows the "Pre-order" badge +
 *    "Arrives <date>", and the charged-at-order note exists for the
 *    pre-pay surfaces;
 *  - the shop card grid, the shop detail view and the storefront
 *    product page all mount the badge — on the detail surfaces the
 *    charged-at-order note (withNote) renders BEFORE the buy action;
 *  - the buyer library (PurchasesPanel) shows the awaiting pre-order as
 *    "arrives <date>" with the cancel-and-refund door wired to
 *    POST /api/preorders/:id/cancel;
 *  - every new copy key exists in the English catalog (the nine other
 *    catalogs carry them English-verbatim, registered in the locale
 *    wave allowlists).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isUnreleasedPreorder } from "../lib/preorder-state";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");
const myShop = read("../pages/my-shop.tsx");
const storeDash = read("../pages/store-dashboard.tsx");
const shopPage = read("../pages/shop.tsx");
const storefrontProduct = read("../pages/storefront-product.tsx");
const purchases = read("./library/PurchasesPanel.tsx");
const badge = read("./PreorderBadge.tsx");
const en = JSON.parse(read("../locales/en.json")) as Record<string, Record<string, string>>;

describe("seller forms — toggle + release date", () => {
  it("my-shop form carries the toggle and release field and sends both fields", () => {
    expect(myShop).toContain('data-testid="preorder-toggle"');
    expect(myShop).toContain('data-testid="preorder-release"');
    expect(myShop).toContain('is_preorder: pPreorder,');
    expect(myShop).toContain('preorder_release_at: pPreorder && pPreorderRelease');
    expect(myShop).toContain('preorder_proof_required: pProductType === "physical" ? pPreorderProof : false');
    expect(myShop).toContain("? new Date(pPreorderRelease).toISOString()");
  });

  it("store-dashboard form carries the toggle and release field for digital kinds", () => {
    expect(storeDash).toContain('data-testid="preorder-toggle"');
    expect(storeDash).toContain('data-testid="preorder-release"');
    expect(storeDash).toContain('isPreorder: (form.kind === "digital" || form.kind === "download" || form.kind === "merch") ? form.isPreorder : false');
    expect(storeDash).toContain('preorderReleaseAt: (form.kind === "digital" || form.kind === "download" || form.kind === "merch") && form.isPreorder && form.preorderRelease');
    expect(storeDash).toContain('preorderProofRequired: form.kind === "merch" && form.isPreorder ? form.preorderProof : false');
    expect(storeDash).toContain("? new Date(form.preorderRelease).toISOString()");
  });
});

describe("badge states", () => {
  it("isUnreleasedPreorder is true only for a flagged product with a future release", () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();
    expect(isUnreleasedPreorder(true, future)).toBe(true);
    expect(isUnreleasedPreorder(true, past)).toBe(false);
    expect(isUnreleasedPreorder(false, future)).toBe(false);
    expect(isUnreleasedPreorder(true, null)).toBe(false);
    expect(isUnreleasedPreorder(null, future)).toBe(false);
    expect(isUnreleasedPreorder(undefined, undefined)).toBe(false);
    expect(isUnreleasedPreorder(true, "not-a-date")).toBe(false);
  });

  it("the badge uses the i18n badge/arrives keys and the note states charge-at-order", () => {
    expect(badge).toContain('t("shop.preorderBadge")');
    expect(badge).toContain('t("shop.preorderArrives"');
    expect(badge).toContain('t("shop.preorderChargedNote")');
  });
});

describe("buyer-facing surfaces mount the badge before paying", () => {
  it("shop grid cards and the shop detail view mount the badge; the detail note precedes add-to-cart", () => {
    expect(shopPage).toContain("<PreorderBadge isPreorder={p.is_preorder} releaseAt={p.preorder_release_at} requiresProof={p.preorder_proof_required} />");
    const detailBadge = shopPage.indexOf("<PreorderBadge isPreorder={selected.is_preorder} releaseAt={selected.preorder_release_at} requiresProof={selected.preorder_proof_required} withNote />");
    const addToCart = shopPage.indexOf('t("shop.addToCart")', detailBadge);
    expect(detailBadge).toBeGreaterThan(-1);
    expect(addToCart).toBeGreaterThan(detailBadge);
  });

  it("the storefront product page mounts the noted badge from the API preorder payload", () => {
    expect(storefrontProduct).toContain("<PreorderBadge");
    expect(storefrontProduct).toContain("withNote");
    expect(storefrontProduct).toContain("isPreorder={data.product.preorder?.isPreorder}");
    expect(storefrontProduct).toContain("releaseAt={data.product.preorder?.releaseAt}");
  });
});

describe("buyer library — arrives state + cancel door", () => {
  it("awaiting pre-orders render the arrives chip, not a download", () => {
    expect(purchases).toContain('data-testid="preorder-arrives"');
    expect(purchases).toContain('t("library.preorderArrives"');
  });

  it("the cancel door posts to the pre-order cancel endpoint", () => {
    expect(purchases).toContain("/api/preorders/${p.preorderId}/cancel");
    expect(purchases).toContain('t("library.preorderCancel")');
    expect(purchases).toContain('t("library.preorderRefunded")');
  });
});

describe("copy keys exist in the English catalog", () => {
  it("all pre-order keys are present", () => {
    for (const k of ["preorderToggle", "preorderHelp", "preorderReleaseLabel"]) {
      expect(en.myShop?.[k], `myShop.${k}`).toBeTruthy();
    }
    for (const k of ["preorderBadge", "preorderArrives", "preorderChargedNote"]) {
      expect(en.shop?.[k], `shop.${k}`).toBeTruthy();
    }
    for (const k of ["preorderArrives", "preorderCancel", "preorderCancelling", "preorderRefunded", "preorderCancelFailed"]) {
      expect(en.library?.[k], `library.${k}`).toBeTruthy();
    }
    // The charge-at-order fact is stated in the copy itself.
    expect(en.shop?.preorderChargedNote).toContain("charged at order");
  });
});
