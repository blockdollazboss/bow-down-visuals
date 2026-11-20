/**
 * ShopStands (MarketplaceStand, StandManager, BrandingShopStand,
 * CrownsCreatorDesk, CrownsStand) — honest load states (Stack-400
 * C-28 components residual, deep-pins tranche 2). Every list
 * family in this 3,900-line file rides the null-state machine:
 * null = not yet loaded (loading renders), a failed flag renders
 * the NativeErrorState with a retry wired to the real loader, and
 * the empty state is reachable only after a successful empty load.
 *
 * - MARKETPLACE DIRECTORY: shops stays null until an ok response;
 *   failure sets shopsFailed and the square renders its error
 *   state with a tick retry; success records + clears the flag.
 * - THE STAND ITSELF (openStand): an explicit
 *   idle/loading/ready/failed machine — the products shelf and
 *   its empty line render only behind "ready", and a payload
 *   without a shop is treated as failure, not as an empty stand.
 * - MY SHOPS is a fail-closed ownership probe: null (unloaded OR
 *   failed) renders no management at all.
 * - BRANDING ORDERS: orders null = loading, ordersFailed first,
 *   empty after — the same machine as the 2D shop's.
 * - CROWNS CREATOR DESK: tiers and roster each carry their own
 *   failed flag + error state + retry; the dashboard strip is a
 *   documented additive read (its failure leaves the strip out —
 *   the tiers are the desk).
 * - CROWNS STAND: the club directory has its failed line + retry;
 *   "my memberships" is additive and null-gated — the section
 *   exists only when a load actually landed with rows.
 *
 * The manager's writes are pinned too: a product save applies
 * the SERVER's returned row (never the form's guess) and any
 * failure keeps the form open and the shelf untouched; a delete
 * removes the row only after the server confirms.
 *
 * NO FIX in this lane — every family already meets the standard.
 *
 * W2-13 extension: the stand manager's made-to-order pre-orders
 * bench joins the file on the same machine — undefined = not yet
 * asked (loading), null = asked and failed (NativeErrorState +
 * retry wired to the real loader), the empty line reachable only
 * after a successful empty load, and the payload parse-gated so a
 * bent payload is a failure, never an invented empty room.
 *
 * B4-04 extension: the product form's edit prefill joins the
 * file on the same machine — an edit loads the OWNER product
 * read (the public shelf read strips the deliverable; prefill
 * from it would clobber a digital product on save), the form
 * opens only from the landed owner row, and a failed or bent
 * read renders the error state with a retry wired to the same
 * loader. The deliverable upload's failure line changes nothing.
 *
 * The FE suite runs in node (no DOM), so these tests pin the
 * machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const stands = read("./ShopStands.tsx");

describe("the marketplace directory: null is loading, failure is its own state", () => {
  it("shops record only on ok; failure sets the flag; success clears it", () => {
    expect(stands).toContain('const res = await fetch("/api/storefronts?limit=60");');
    expect(stands).toContain('if (!res.ok) throw new Error("shops");');
    expect(stands).toContain("setShops(Array.isArray(data.shops) ? data.shops : []);");
    expect(stands).toContain("setShopsFailed(false);");
    expect(stands).toContain("if (!cancelled) setShopsFailed(true);");
  });

  it("the square renders the error state with a tick retry before any empty", () => {
    expect(stands).toContain("{shopsFailed ? (");
    expect(stands).toContain('title={t("worldCommerceStands.shopSquareFailedTitle")}');
    expect(stands).toContain("onRetry={() => setTick((n) => n + 1)}");
  });
});

describe("the stand itself rides an explicit four-state machine", () => {
  it("openStand loads, and a shop-less payload is failure, not an empty stand", () => {
    expect(stands).toContain('useState<"idle" | "loading" | "ready" | "failed">("idle")');
    expect(stands).toContain('if (!data.shop) throw new Error("stand");');
    expect(stands).toContain('setStandState("ready");');
    expect(stands).toContain('setStandState("failed");');
  });

  it("the shelf and its empty line render only behind ready", () => {
    expect(stands).toContain('{standState === "failed" && (');
    expect(stands).toContain('{standState === "ready" && products.length === 0 && (');
    expect(stands).toContain('{standState === "ready" && products.length > 0 && (');
  });
});

describe("my shops: the ownership probe fails closed", () => {
  it("a failed read leaves ownership unproven and no management renders", () => {
    expect(stands).toContain('if (!res.ok) throw new Error("mine");');
    expect(stands).toContain("fail closed — mineShops stays null, the stand stays a buyer's stand");
    expect(stands).toContain("const [mineShops, setMineShops] = useState<MineShopDto[] | null>(null);");
  });
});

describe("branding orders: the null-state machine, same as the 2D shop", () => {
  it("a non-ok read throws into ordersFailed; success records + clears it", () => {
    expect(stands).toContain('if (!res.ok) throw new Error("orders");');
    expect(stands).toContain("setOrders(Array.isArray(data.orders) ? data.orders : []);");
    expect(stands).toContain("setOrdersFailed(false);");
    expect(stands).toContain("setOrdersFailed(true);");
  });

  it("render order: failed, loading (null), genuine empty, list", () => {
    const failIdx = stands.indexOf("{ordersFailed ? (");
    const loadIdx = stands.indexOf(") : orders === null ? (");
    const emptyIdx = stands.indexOf(") : orders.length === 0 ? (");
    expect(failIdx).toBeGreaterThan(-1);
    expect(loadIdx).toBeGreaterThan(failIdx);
    expect(emptyIdx).toBeGreaterThan(loadIdx);
    expect(stands).toContain("onRetry={() => void loadOrders()}");
  });
});

describe("the crowns creator desk: tiers and roster fail separately and honestly", () => {
  it("tiers record only from a parseable ok payload; failure sets ownFailed", () => {
    expect(stands).toContain('if (!res.ok) throw new Error("tiers");');
    expect(stands).toContain("if (!parsed) throw new Error(\"tiers\");");
    expect(stands).toContain("setOwnFailed(false);");
    expect(stands).toContain("setOwnFailed(true);");
    expect(stands).toContain('title={t("worldCommerceStands.crownsTiersFailedTitle")}');
    expect(stands).toContain("onRetry={() => void loadOwn()}");
  });

  it("the roster mirrors it with rosterFailed", () => {
    expect(stands).toContain('if (!res.ok) throw new Error("roster");');
    expect(stands).toContain("setRosterFailed(false);");
    expect(stands).toContain("setRosterFailed(true);");
    expect(stands).toContain("{rosterFailed ? (");
  });

  it("the dashboard strip is additive by design — its failure leaves it out", () => {
    expect(stands).toContain("/* the dashboard strip is additive — tiers are the desk */");
  });
});

describe("the crowns stand: directory failure is a line + retry; mine is additive", () => {
  it("the directory records only from a parseable ok payload", () => {
    expect(stands).toContain('if (!res.ok) throw new Error("directory");');
    expect(stands).toContain("setDirectoryFailed(false);");
    expect(stands).toContain("setDirectoryFailed(true);");
    expect(stands).toContain("{directoryFailed ? (");
    expect(stands).toContain("onClick={() => void loadDirectory()}");
  });

  it("my memberships render only when a load landed with rows", () => {
    expect(stands).toContain("const [mine, setMine] = useState<MyMembershipDto[] | null>(null);");
    expect(stands).toContain("{!isGuest && mine && mine.length > 0 && (");
    expect(stands).toContain("/* the fan section is additive — a quiet stand is fine */");
  });
});

describe("the manager's made-to-order bench (W2-13): the same null-state machine", () => {
  it("the bench loads lazily on its tab, parse-gated — a bent payload is failure, not an empty bench", () => {
    expect(stands).toContain('if (section === "preorders" && preorders === undefined) void loadPreorders();');
    expect(stands).toContain('const res = await fetch("/api/preorders/selling/physical", { headers: await authHeaders() });');
    expect(stands).toContain("const parsed = parsePhysicalPreorders(data);");
    expect(stands).toContain('if (!parsed) throw new Error("preorders");');
    expect(stands).toContain("setPreorders(null);");
  });

  it("render order: loading (undefined), failed (null) with retry, genuine empty, rows", () => {
    expect(stands).toContain("preorders === undefined || preordersBusy ? (");
    expect(stands).toContain('message={t("worldCommerceStands.shopPreordersLoading")}');
    expect(stands).toContain("preorders === null ? (");
    expect(stands).toContain('title={t("worldCommerceStands.shopPreordersFailedTitle")}');
    expect(stands).toContain("onRetry={() => { setPreorders(undefined); void loadPreorders(); }}");
    expect(stands).toContain("preorders.length === 0 ? (");
    expect(stands).toContain('data-testid="world-shop-preorder-row"');
  });

  it("the proof door is gated by the lib's state machine and a non-blank payload", () => {
    expect(stands).toContain("const canProof = physicalPreorderCanProof(r.status);");
    expect(stands).toContain("disabled={proofBusyId === r.id || !buildProofPayload(draft.url, draft.note)}");
    expect(stands).toContain('data-testid="world-shop-preorder-proof-send"');
  });
});

describe("the manager's FULL-form edit prefill (B4-04): the owner read or an honest failure", () => {
  it("an edit loads the OWNER product read and prefills from its row — never the public shelf row", () => {
    expect(stands).toContain("const res = await fetch(`/api/shops/${shop.id}/products`, { headers: await authHeaders() });");
    expect(stands).toContain("const owners = parseOwnerProducts(data);");
    expect(stands).toContain("const ownerRow = owners.find((x) => x.id === p.id);");
    expect(stands).toContain("setForm(productFormFromDto(ownerRow, user?.id ?? \"\"));");
    expect(stands).toContain("setFormOpen(true);");
  });

  it("a failed or bent owner read opens NO form — it lands in the failure state", () => {
    expect(stands).toContain("setEditLoadFailedFor(p);");
    expect(stands).toContain("{editLoadFailedFor && (");
    expect(stands).toContain('title={t("worldCommerceStands.shopEditLoadFailedTitle")}');
    expect(stands).toContain('message={t("worldCommerceStands.shopEditLoadFailedMsg")}');
  });

  it("the failure state's retry is wired to the real loader for the same product", () => {
    expect(stands).toContain("onRetry={() => void openEdit(editLoadFailedFor)}");
    expect(stands).toContain("disabled={editLoadingId !== null}");
  });

  it("the new form sections carry their own honest lines — upload failure changes nothing", () => {
    expect(stands).toContain('data-testid="world-shop-manage-delivery"');
    expect(stands).toContain('data-testid="world-shop-manage-affiliates"');
    expect(stands).toContain('data-testid="world-shop-manage-splits"');
    expect(stands).toContain("setDeliverableMsg(plainErrorText(e, t(\"worldCommerceStands.shopDeliverableFailed\")));");
    expect(stands).toContain("const parsed = res.ok ? parseDeliverableUpload(data) : null;");
  });
});

describe("the manager's per-shop discount codes tab (B4-02): the same null-state machine", () => {
  it("the bench loads lazily on its tab, parse-gated — a bent payload is failure, not an empty bench", () => {
    expect(stands).toContain('if (section === "discounts" && shopDiscounts === undefined) void loadShopDiscounts();');
    expect(stands).toContain("fetch(shopDiscountsPath(shop.id), { headers: await authHeaders() })");
    expect(stands).toContain("const parsed = parseShopDiscounts(data);");
    expect(stands).toContain('if (!parsed) throw new Error("discounts");');
    expect(stands).toContain("setShopDiscounts(null);");
  });

  it("render order: loading (undefined), failed (null) with retry, genuine empty, rows", () => {
    expect(stands).toContain("shopDiscounts === undefined || shopDiscountsBusy ? (");
    expect(stands).toContain('message={t("worldCommerceStands.shopDiscountsLoading")}');
    expect(stands).toContain("shopDiscounts === null ? (");
    expect(stands).toContain('title={t("worldCommerceStands.shopDiscountsFailedTitle")}');
    expect(stands).toContain("onRetry={() => { setShopDiscounts(undefined); void loadShopDiscounts(); }}");
    expect(stands).toContain("shopDiscounts.length === 0 ? (");
    expect(stands).toContain('data-testid="world-shop-discount-row"');
  });

  it("the tab is the PER-SHOP rail — never the storefront DiscountCodesDesk rail", () => {
    expect(stands).toContain('from "@/lib/world/shop-discounts"');
    expect(stands).toContain('data-testid="world-shop-manage-tab-discounts"');
  });
});

describe("the manager's commerce pixels (B4-03): form truth only, server row adopted", () => {
  it("the pixel form prefills from the mine row's sanitized pixels — never invented", () => {
    expect(stands).toContain("shopPixelsFormFromShop(mineShop.pixels)");
    expect(stands).toContain('data-testid="world-shop-pixels"');
  });

  it("a malformed ID is refused in the form before any PATCH rides", () => {
    expect(stands).toContain("const problem = shopPixelsProblem(pixelsForm);");
    expect(stands).toContain("disabled={pixelsSaving || shopPixelsProblem(pixelsForm) !== null}");
  });

  it("the save is pixel-only and adopts the server's returned row", () => {
    expect(stands).toContain("body: JSON.stringify(buildShopPixelsPayload(pixelsForm))");
    expect(stands).toContain("setPixelsForm(shopPixelsFormFromShop(saved.mine.pixels));");
    expect(stands).toContain('data-testid="world-shop-pixels-save"');
  });
});

describe("the manager's owner product list (B4-05): failure is a line + retry, never a guessed shelf", () => {
  it("the owner list loads on the owner's rail, parse-gated — a bent payload is failure", () => {
    expect(stands).toContain("fetch(`/api/shops/${shop.id}/products`, { headers: await authHeaders() })");
    expect(stands).toContain("const parsed = parseOwnerProductList(data);");
    expect(stands).toContain('if (!parsed) throw new Error("owner-products");');
    expect(stands).toContain("setOwnerProducts(null);");
  });

  it("the failure line renders with a retry wired to the real loader, above the rows", () => {
    expect(stands).toContain("ownerProducts === null && (");
    expect(stands).toContain('data-testid="world-shop-owner-products-retry"');
    expect(stands).toContain("onClick={() => { setOwnerProducts(undefined); void loadOwnerProducts(); }}");
    expect(stands).toContain("managerRows.map((p) => (");
  });

  it("pause flips only from the server's confirmed row; the shelf mirrors its visibility", () => {
    expect(stands).toContain("const saved = savedProductDto(data);");
    expect(stands).toContain("if (nextStatus === \"paused\") {");
    expect(stands).toContain("setProducts((ps) => removeProduct(ps, row.id));");
    expect(stands).toContain('data-testid="world-shop-manage-pause"');
  });
});

describe("the manager's writes apply server truth only — unchanged", () => {
  it("a product save applies the server's returned row, never the form's guess", () => {
    expect(stands).toContain("const saved = savedProductDto(data);");
    expect(stands).toContain("if (!saved) throw new Error(t(\"worldCommerceStands.shopProductSaveEmpty\"));");
    expect(stands).toContain("setProducts((ps) => applyProductSave(ps, saved, editingProduct ? editingProduct.id : null));");
    expect(stands).toContain("keeps the form open and the shelf untouched");
  });

  it("a product delete removes the row only after the server confirms", () => {
    expect(stands).toContain("The row\n     leaves the shelf only after the server confirms; a failure\n     reports and the row stays.");
    expect(stands).toContain('if (!res.ok) throw new Error(typeof data["error"] === "string" ? data["error"] : t("worldCommerceStands.shopProductDeleteFailed"));');
  });
});
