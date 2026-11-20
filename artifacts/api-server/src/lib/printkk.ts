/* PrintKK API integration for POD rug fulfillment.
   Docs: https://api-docs.printkk.com/
   Base: https://api.printkk.com/pkk-openapi
   Auth: Api-Key header (from PrintKK Dashboard → Settings → Api Management)

   Flow: upload image → create design (async, poll) → create order → pay from wallet
   Note: No webhooks — poll for status. All timestamps UTC-8. Rate limit 60/min.

   LIVE GATE (stack50 wave 4 D4-09): PrintKK has no sandbox — every
   order placed here is a real order paid from the real wallet. An
   API key alone must therefore never arm fulfillment: real orders
   require the positive fail-closed gate PRINTKK_LIVE_ENABLED=1
   (the W2-33 STRIPE_LIVE_ENABLED / LULU_LIVE_ENABLED shape).
   fulfillRugOrder refuses at its entry while the gate is off, so
   setting a key while testing on staging — which shares the owner's
   real PrintKK account/wallet — spends nothing.
*/

const PRINTKK_BASE = "https://api.printkk.com/pkk-openapi";
const PRINTKK_API_KEY = process.env.PRINTKK_API_KEY || "";

interface PrintKKImageUploadResult {
  imageId: string;
}

interface PrintKKDesignTaskResult {
  taskId: string;
}

interface PrintKKDesignResult {
  designCode: string;
  designSpecificationCode: string;
}

function headers(): Record<string, string> {
  return {
    "Api-Key": PRINTKK_API_KEY,
    "Content-Type": "application/json",
  };
}

export function printkkConfigured(): boolean {
  return PRINTKK_API_KEY.length > 0;
}

/** The explicit launch flag: only the exact value "1" enables live
 *  fulfillment (the isStripeLiveEnabled / isLuluLiveEnabled shape). */
export function isPrintkkLiveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["PRINTKK_LIVE_ENABLED"] === "1";
}

/** Refusal thrown by fulfillRugOrder while the live gate is off.
 *  The branding-fulfillment claim machinery treats a throw as
 *  "nothing accepted — retry later", so a paid rug order waits,
 *  unpaid-to-provider, until the gate is deliberately opened. */
export class PrintKKLiveGateError extends Error {
  constructor() {
    super(
      "PrintKK live mode is not enabled. PRINTKK_LIVE_ENABLED=1 is not set — " +
        "refusing to place or pay a real PrintKK order (fail-closed). " +
        "Set PRINTKK_LIVE_ENABLED=1 deliberately at launch to enable real rug fulfillment."
    );
    this.name = "PrintKKLiveGateError";
  }
}

/* Step 1: Upload artwork (multipart/form-data) */
export async function uploadImage(
  imageBuffer: Buffer,
  fileName: string
): Promise<PrintKKImageUploadResult> {
  const formData = new FormData();
  const uint8Array = new Uint8Array(imageBuffer);
  const blob = new Blob([uint8Array], { type: "image/png" });
  formData.append("file", blob, fileName);

  const res = await fetch(`${PRINTKK_BASE}/api/v1/image`, {
    method: "POST",
    headers: { "Api-Key": PRINTKK_API_KEY },
    body: formData,
  });

  if (!res.ok) {
    throw new Error(`PrintKK image upload failed: ${res.status}`);
  }

  const data = (await res.json()) as any;
  return { imageId: data.imageId || data.data?.imageId };
}

/* Step 2: Create design (async — returns taskId) */
async function createDesign(
  productCode: string,
  printAreaCode: string,
  imageId: string,
  fillingMode: "cover" | "contain" | "fill" = "cover"
): Promise<PrintKKDesignTaskResult> {
  const res = await fetch(`${PRINTKK_BASE}/api/v1/design`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      productCode,
      printAreas: [
        {
          printAreaCode,
          imageId,
          imageFillingMode: fillingMode,
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(`PrintKK design creation failed: ${res.status}`);
  }

  const data = (await res.json()) as any;
  return { taskId: data.taskId || data.data?.taskId };
}

/* Step 3: Poll design task until completed */
async function pollDesignTask(
  taskId: string,
  maxAttempts = 30,
  intervalMs = 3000
): Promise<PrintKKDesignResult> {
  for (let i = 0; i < maxAttempts; i++) {
    const res = await fetch(`${PRINTKK_BASE}/api/v1/design/task/${taskId}`, {
      headers: { "Api-Key": PRINTKK_API_KEY },
    });

    if (!res.ok) {
      throw new Error(`PrintKK design task poll failed: ${res.status}`);
    }

    const data = (await res.json()) as any;
    const status = data.designTaskStatus || data.data?.designTaskStatus;

    if (status === "completed") {
      const designCode = data.designCode || data.data?.designCode;
      // Get the design specification code
      const designRes = await fetch(`${PRINTKK_BASE}/api/v1/design/${designCode}`, {
        headers: { "Api-Key": PRINTKK_API_KEY },
      });
      const designData = (await designRes.json()) as any;
      return {
        designCode,
        designSpecificationCode:
          designData.designSpecificationCode || designData.data?.designSpecificationCode,
      };
    }

    if (status === "failed") {
      throw new Error(`PrintKK design task failed for task ${taskId}`);
    }

    // Wait before next poll
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(`PrintKK design task ${taskId} timed out after ${maxAttempts} attempts`);
}

/* Step 4: Create order */
interface PrintKKOrderAddress {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  address1: string;
  address2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

async function createOrder(
  designSpecificationCode: string,
  quantity: number,
  shippingAddress: PrintKKOrderAddress
): Promise<{ orderId: string }> {
  const res = await fetch(`${PRINTKK_BASE}/api/v1/order`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      designSpecificationCode,
      quantity,
      shippingAddress,
      shippingType: ["standard", "express", "economy"],
    }),
  });

  if (!res.ok) {
    throw new Error(`PrintKK order creation failed: ${res.status}`);
  }

  const data = (await res.json()) as any;
  return { orderId: data.orderId || data.data?.orderId };
}

/* Step 5: Pay for order from wallet */
export async function payOrder(orderId: string): Promise<void> {
  const res = await fetch(`${PRINTKK_BASE}/api/v1/pay/wallet`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ orderId }),
  });

  if (!res.ok) {
    throw new Error(`PrintKK order payment failed: ${res.status}`);
  }
}

/* Get order status (poll — no webhooks) */
export async function getOrderStatus(orderId: string): Promise<{ status: string; trackingNumber?: string }> {
  const res = await fetch(`${PRINTKK_BASE}/api/v1/order/${orderId}`, {
    headers: { "Api-Key": PRINTKK_API_KEY },
  });

  if (!res.ok) {
    throw new Error(`PrintKK order status check failed: ${res.status}`);
  }

  const data = (await res.json()) as any;
  const order = data.data || data;
  return {
    status: order.status,
    trackingNumber: order.trackingNumber,
  };
}

/* ── Product-code verification gate ──────────────────────────────────────
   The built-in rug codes in PRINTKK_RUG_PRODUCTS below were never
   confirmed against PrintKK's catalog — they are placeholders a past
   TODO left in a LIVE paid path. Submitting them risks a rejected or
   misprinted order the customer already paid for, so fulfillment now
   verifies the (productCode, printAreaCode) pair against the PrintKK
   catalog (GET /api/v1/product/page — the surface this file's catalog
   note has always pointed at) BEFORE anything is uploaded, ordered,
   or paid. Verification outcomes:

   - pair found in the catalog → verified for the life of the process
     (cached) and fulfillment proceeds;
   - pair NOT found, or the catalog cannot be reached → fulfillment
     REFUSES with PrintKKUnverifiedProductError. Nothing is submitted.
     The branding-fulfillment claim machinery treats the throw as
     "nothing accepted — retry later", so the order waits, unpaid-to-
     provider, until a human fixes the codes;
   - operator escape hatch: a human who has confirmed the real codes
     in the PrintKK dashboard pins them via PRINTKK_RUG_PRODUCT_CODE /
     PRINTKK_RUG_PRINT_AREA_CODE and passes those values in — a pair
     matching the env pin is operator-verified and skips the catalog
     lookup. */

export class PrintKKUnverifiedProductError extends Error {
  constructor(productCode: string, printAreaCode: string, reason: string) {
    super(
      `PrintKK fulfillment REFUSED for product code "${productCode}" / print area "${printAreaCode}": ${reason}. ` +
        `A paid rug order must never be submitted with unverified product codes. ` +
        `Verify the real codes in the PrintKK catalog/dashboard, then pin them via PRINTKK_RUG_PRODUCT_CODE / PRINTKK_RUG_PRINT_AREA_CODE.`
    );
    this.name = "PrintKKUnverifiedProductError";
  }
}

const verifiedCodePairs = new Set<string>();

/** Test seam — never used outside tests. */
export function __resetPrintKKVerificationCacheForTests(): void {
  verifiedCodePairs.clear();
}

interface CatalogProduct {
  code?: unknown;
  productCode?: unknown;
  printAreas?: unknown;
  printAreaList?: unknown;
  printAreaCodes?: unknown;
}

function catalogRows(payload: unknown): CatalogProduct[] {
  const data = (payload as { data?: unknown })?.data ?? payload;
  if (Array.isArray(data)) return data as CatalogProduct[];
  if (data && typeof data === "object") {
    for (const key of ["records", "list", "rows", "content", "items"]) {
      const rows = (data as Record<string, unknown>)[key];
      if (Array.isArray(rows)) return rows as CatalogProduct[];
    }
  }
  return [];
}

function productPrintAreaCodes(product: CatalogProduct): string[] {
  const areas = product.printAreas ?? product.printAreaList ?? product.printAreaCodes;
  if (!Array.isArray(areas)) return [];
  const codes: string[] = [];
  for (const area of areas) {
    if (typeof area === "string") codes.push(area);
    else if (area && typeof area === "object") {
      const code = (area as { code?: unknown; printAreaCode?: unknown }).code
        ?? (area as { printAreaCode?: unknown }).printAreaCode;
      if (typeof code === "string") codes.push(code);
    }
  }
  return codes;
}

async function fetchCatalogPage(page: number): Promise<CatalogProduct[]> {
  const res = await fetch(
    `${PRINTKK_BASE}/api/v1/product/page?page=${page}&pageSize=100`,
    { headers: { "Api-Key": PRINTKK_API_KEY } }
  );
  if (!res.ok) {
    throw new Error(`PrintKK catalog lookup failed: ${res.status}`);
  }
  return catalogRows(await res.json());
}

export async function assertRugProductVerified(
  productCode: string,
  printAreaCode: string
): Promise<void> {
  const pair = `${productCode}::${printAreaCode}`;
  if (verifiedCodePairs.has(pair)) return;

  /* Operator pin: a human verified these codes out-of-band. */
  const pinnedCode = process.env.PRINTKK_RUG_PRODUCT_CODE;
  if (pinnedCode && pinnedCode === productCode) {
    verifiedCodePairs.add(pair);
    return;
  }

  let products: CatalogProduct[];
  try {
    products = await fetchCatalogPage(1);
    /* Page through the rest of the catalog (bounded — the catalog is
       a POD catalog, not a warehouse) so a rug on a later page is
       still found. */
    for (let page = 2; products.length > 0 && (page - 1) * 100 <= products.length && page <= 20; page++) {
      const next = await fetchCatalogPage(page);
      if (next.length === 0) break;
      products = products.concat(next);
      if (next.length < 100) break;
    }
  } catch (err) {
    throw new PrintKKUnverifiedProductError(
      productCode,
      printAreaCode,
      `the PrintKK catalog could not be checked (${err instanceof Error ? err.message : String(err)})`
    );
  }

  const match = products.find((p) => (p.code ?? p.productCode) === productCode);
  if (!match) {
    throw new PrintKKUnverifiedProductError(
      productCode,
      printAreaCode,
      "that product code does not exist in the PrintKK catalog"
    );
  }
  if (!productPrintAreaCodes(match).includes(printAreaCode)) {
    throw new PrintKKUnverifiedProductError(
      productCode,
      printAreaCode,
      "the product exists in the PrintKK catalog but has no such print area"
    );
  }
  verifiedCodePairs.add(pair);
}

/* Full pipeline: verify codes → image → design → order → pay */
export async function fulfillRugOrder(
  imageBuffer: Buffer,
  fileName: string,
  productCode: string,
  printAreaCode: string,
  quantity: number,
  shippingAddress: PrintKKOrderAddress
): Promise<{ orderId: string; designCode: string }> {
  /* 0a. Positive live gate FIRST (D4-09): while PRINTKK_LIVE_ENABLED
     is not exactly "1", nothing is verified, uploaded, ordered or
     paid — an API key's presence alone never spends wallet money. */
  if (!isPrintkkLiveEnabled()) {
    throw new PrintKKLiveGateError();
  }

  // 0. Refuse loudly rather than submit unverified placeholder codes.
  await assertRugProductVerified(productCode, printAreaCode);

  // 1. Upload image
  const { imageId } = await uploadImage(imageBuffer, fileName);

  // 2. Create design
  const { taskId } = await createDesign(productCode, printAreaCode, imageId);

  // 3. Wait for design to complete
  const { designCode, designSpecificationCode } = await pollDesignTask(taskId);

  // 4. Create order
  const { orderId } = await createOrder(designSpecificationCode, quantity, shippingAddress);

  // 5. Pay from wallet
  await payOrder(orderId);

  return { orderId, designCode };
}

/* Rug product codes. ⚠️ UNVERIFIED PLACEHOLDERS: these values were
   never confirmed against the PrintKK catalog (verify via
   /api/v1/product/page). They are kept only as the shape/size map —
   fulfillRugOrder's verification gate refuses to submit them until
   the catalog confirms them or an operator pins verified codes via
   PRINTKK_RUG_PRODUCT_CODE / PRINTKK_RUG_PRINT_AREA_CODE. */
export const PRINTKK_RUG_PRODUCTS = {
  rectangle: {
    code: "RUG-RECTANGLE", // UNVERIFIED placeholder — gated, see above
    printAreaCode: "FRONT", // UNVERIFIED placeholder — gated, see above
    sizes: ['2x3 ft', '3x5 ft', '4x6 ft'],
  },
  round: {
    code: "RUG-ROUND",
    printAreaCode: "FRONT",
    sizes: ['3 ft', '4 ft', '5 ft'],
  },
} as const;
