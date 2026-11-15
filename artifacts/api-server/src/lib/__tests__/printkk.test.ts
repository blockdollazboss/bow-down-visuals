/**
 * PrintKK rug fulfillment — product-code verification gate.
 *
 * The built-in rug codes (PRINTKK_RUG_PRODUCTS) are unverified
 * placeholders that sat in a live paid path. fulfillRugOrder must
 * verify the (productCode, printAreaCode) pair against the PrintKK
 * catalog BEFORE submitting anything, and refuse loudly — never
 * upload/order/pay — when the pair cannot be confirmed. An operator
 * pin (PRINTKK_RUG_PRODUCT_CODE) is the human-verified escape hatch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  fulfillRugOrder,
  PrintKKUnverifiedProductError,
  __resetPrintKKVerificationCacheForTests,
} from "../printkk";

const ADDRESS = {
  firstName: "Test",
  lastName: "User",
  phone: "",
  email: "test@example.com",
  address1: "1 Main St",
  city: "Atlanta",
  state: "GA",
  zip: "30301",
  country: "US",
};

const calls: string[] = [];
let catalogResponder: () => unknown;

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
  } as Response;
}

function installFetch() {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/api/v1/product/page")) {
      const r = catalogResponder();
      if (r instanceof Error) throw r;
      if (r === "HTTP500") return jsonResponse({}, false, 500);
      return jsonResponse(r);
    }
    if (u.includes("/api/v1/image")) return jsonResponse({ imageId: "img_1" });
    if (u.includes("/api/v1/design/task/")) {
      return jsonResponse({ designTaskStatus: "completed", designCode: "DSG1" });
    }
    if (u.endsWith("/api/v1/design")) return jsonResponse({ taskId: "task_1" });
    if (u.includes("/api/v1/design/")) return jsonResponse({ designSpecificationCode: "SPEC1" });
    if (u.includes("/api/v1/order")) return jsonResponse({ orderId: "ord_1" });
    if (u.includes("/api/v1/pay/wallet")) return jsonResponse({});
    throw new Error(`unexpected fetch: ${u}`);
  }));
}

const CATALOG_WITH_RUG = {
  data: {
    records: [
      { code: "TSHIRT-1", printAreas: [{ printAreaCode: "FRONT" }] },
      { code: "RUG-RECTANGLE", printAreas: [{ printAreaCode: "FRONT" }, { printAreaCode: "BACK" }] },
    ],
  },
};

beforeEach(() => {
  __resetPrintKKVerificationCacheForTests();
  delete process.env.PRINTKK_RUG_PRODUCT_CODE;
  delete process.env.PRINTKK_RUG_PRINT_AREA_CODE;
  catalogResponder = () => CATALOG_WITH_RUG;
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PRINTKK_RUG_PRODUCT_CODE;
  delete process.env.PRINTKK_RUG_PRINT_AREA_CODE;
});

describe("PrintKK verification gate", () => {
  it("submits when the catalog confirms the product code and print area", async () => {
    const result = await fulfillRugOrder(
      Buffer.from("png"), "rug.png", "RUG-RECTANGLE", "FRONT", 1, ADDRESS
    );
    expect(result).toEqual({ orderId: "ord_1", designCode: "DSG1" });
    expect(calls.some((u) => u.includes("/api/v1/product/page"))).toBe(true);
    expect(calls.some((u) => u.includes("/api/v1/order"))).toBe(true);
    expect(calls.some((u) => u.includes("/api/v1/pay/wallet"))).toBe(true);
  });

  it("refuses loudly — and submits nothing — when the code is not in the catalog", async () => {
    catalogResponder = () => ({ data: { records: [{ code: "TSHIRT-1", printAreas: [{ printAreaCode: "FRONT" }] }] } });
    await expect(
      fulfillRugOrder(Buffer.from("png"), "rug.png", "RUG-RECTANGLE", "FRONT", 1, ADDRESS)
    ).rejects.toBeInstanceOf(PrintKKUnverifiedProductError);
    expect(calls.some((u) => u.includes("/api/v1/image"))).toBe(false);
    expect(calls.some((u) => u.includes("/api/v1/order"))).toBe(false);
    expect(calls.some((u) => u.includes("/api/v1/pay/wallet"))).toBe(false);
  });

  it("refuses when the product exists but the print area does not", async () => {
    catalogResponder = () => ({
      data: { records: [{ code: "RUG-RECTANGLE", printAreas: [{ printAreaCode: "BACK" }] }] },
    });
    await expect(
      fulfillRugOrder(Buffer.from("png"), "rug.png", "RUG-RECTANGLE", "FRONT", 1, ADDRESS)
    ).rejects.toBeInstanceOf(PrintKKUnverifiedProductError);
    expect(calls.some((u) => u.includes("/api/v1/image"))).toBe(false);
  });

  it("refuses when the catalog cannot be reached", async () => {
    catalogResponder = () => "HTTP500";
    await expect(
      fulfillRugOrder(Buffer.from("png"), "rug.png", "RUG-RECTANGLE", "FRONT", 1, ADDRESS)
    ).rejects.toBeInstanceOf(PrintKKUnverifiedProductError);
    expect(calls.some((u) => u.includes("/api/v1/image"))).toBe(false);
  });

  it("an operator env pin skips the catalog and submits", async () => {
    process.env.PRINTKK_RUG_PRODUCT_CODE = "RUG-RECTANGLE";
    catalogResponder = () => { throw new Error("catalog must not be called for a pinned code"); };
    const result = await fulfillRugOrder(
      Buffer.from("png"), "rug.png", "RUG-RECTANGLE", "FRONT", 1, ADDRESS
    );
    expect(result.orderId).toBe("ord_1");
    expect(calls.some((u) => u.includes("/api/v1/product/page"))).toBe(false);
  });
});
