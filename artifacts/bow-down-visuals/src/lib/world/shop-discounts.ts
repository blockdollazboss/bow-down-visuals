/**
 * shop-discounts.ts — the pure logic behind the StandManager's
 * per-shop discount codes tab (Stack 50 wave 4, item B4-02):
 * the My Shop page's DiscountCodesCard (pages/my-shop.tsx),
 * in-World. NOT the World's DiscountCodesDesk — that desk is a
 * DIFFERENT feature (profile-wide storefront discounts, on the
 * storefront rail); the identical naming hid this gap from name
 * searches, so this seam is named distinctly (shop-discounts)
 * and the two never share a rail, a type, or a test.
 *
 * THE RAIL IS THE 2D CARD'S OWN — no parallel API:
 *   GET    /api/shops/:id/discounts            the shop's codes
 *   POST   /api/shops/:id/discounts            { code, percentOff }
 *   PATCH  /api/shops/:id/discounts/:codeId    { isActive }
 *   DELETE /api/shops/:id/discounts/:codeId
 * Owner-scoped server-side; checkout validates + applies a code
 * and counts a use only when a sale actually records (the card's
 * own contract, carried over verbatim).
 *
 * HONEST READS: the list parse is null on a payload without a
 * codes array — a failed read, which the tab renders as a
 * failure with a retry, never as "no codes yet". Rows narrow
 * tolerantly: a row without a real id/code/percent drops out
 * rather than rendering as an invented code.
 *
 * Everything in this module is pure (no fetch, no React); the
 * tab in components/world/native/ShopStands.tsx fetches and
 * renders.
 */

/** One of the shop's discount codes, as GET /api/shops/:id/discounts
 *  returns it — the 2D card's ShopDiscountRow, field for field. */
export interface ShopDiscountRow {
  id: string;
  code: string;
  percentOff: number;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  isActive: boolean;
  createdAt: string;
}

/** The codes rail for one shop. */
export function shopDiscountsPath(shopId: string): string {
  return `/api/shops/${shopId}/discounts`;
}

/** One code's rail (PATCH toggle / DELETE). */
export function shopDiscountPath(shopId: string, discountId: string): string {
  return `/api/shops/${shopId}/discounts/${discountId}`;
}

/** The list payload, narrowed. Null when the payload isn't an
 *  object carrying a codes array — the read failed in shape and
 *  the tab keeps its failure state instead of inventing an
 *  empty list. A row missing its id, code or a finite percent
 *  drops out; the rest narrow tolerantly (maxUses absent reads
 *  as the rail's unlimited sentinel −1, exactly the 2D card's
 *  "maxUses < 0 = unlimited" rule). */
export function parseShopDiscounts(payload: unknown): ShopDiscountRow[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const codes = (payload as { codes?: unknown }).codes;
  if (!Array.isArray(codes)) return null;
  const out: ShopDiscountRow[] = [];
  for (const r of codes as Array<Record<string, unknown>>) {
    if (!r || typeof r !== "object") continue;
    if (typeof r["id"] !== "string" || !r["id"]) continue;
    if (typeof r["code"] !== "string" || !r["code"]) continue;
    if (typeof r["percentOff"] !== "number" || !Number.isFinite(r["percentOff"])) continue;
    out.push({
      id: r["id"],
      code: r["code"],
      percentOff: r["percentOff"],
      maxUses: typeof r["maxUses"] === "number" && Number.isFinite(r["maxUses"]) ? r["maxUses"] : -1,
      usedCount: typeof r["usedCount"] === "number" && Number.isFinite(r["usedCount"]) ? r["usedCount"] : 0,
      expiresAt: typeof r["expiresAt"] === "string" ? r["expiresAt"] : null,
      isActive: r["isActive"] === true,
      createdAt: typeof r["createdAt"] === "string" ? r["createdAt"] : "",
    });
  }
  return out;
}

/** The create body — the 2D card's exact gates: the code trims
 *  and uppercases (codes are shouted, the card's own input rule),
 *  32 characters max, and the percent is a whole number 1–90.
 *  Null when the form may not ride. */
export function buildShopDiscountCreatePayload(
  codeRaw: string,
  percentRaw: string,
): { code: string; percentOff: number } | null {
  const code = codeRaw.trim().toUpperCase();
  if (!code || code.length > 32) return null;
  const pct = Number.parseInt(percentRaw, 10);
  if (!Number.isInteger(pct) || pct < 1 || pct > 90) return null;
  return { code, percentOff: pct };
}

/** The create refusal the card names specially: the code is
 *  already in use for this shop (the rail's CODE_TAKEN). Every
 *  other refusal rides the server's own message. */
export function shopDiscountCreateRefusal(payload: unknown): "taken" | null {
  if (!payload || typeof payload !== "object") return null;
  return (payload as { error?: unknown }).error === "CODE_TAKEN" ? "taken" : null;
}

/** PATCH /api/shops/:id/discounts/:codeId — the toggle body: the
 *  opposite of the row's current truth. */
export function buildShopDiscountTogglePayload(row: Pick<ShopDiscountRow, "isActive">): { isActive: boolean } {
  return { isActive: !row.isActive };
}

/** Apply a confirmed toggle to the list — called ONLY after the
 *  server confirmed (the 2D card's own update rule). */
export function applyShopDiscountToggle(rows: ShopDiscountRow[], id: string): ShopDiscountRow[] {
  return rows.map((c) => (c.id === id ? { ...c, isActive: !c.isActive } : c));
}

/** Remove a code from the list — called ONLY after the server
 *  confirmed the DELETE. */
export function removeShopDiscount(rows: ShopDiscountRow[], id: string): ShopDiscountRow[] {
  return rows.filter((c) => c.id !== id);
}
