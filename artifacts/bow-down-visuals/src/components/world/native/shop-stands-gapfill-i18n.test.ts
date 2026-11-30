/**
 * W9 check-first gap-fill i18n — Wave 9 C-World keying.
 * Keys referenced with t(key, {defaultValue}) but missing from every catalog,
 * so every locale rendered the English defaultValue (or the raw key where no
 * defaultValue existed). en source = the former defaultValue text;
 * non-en byte-identical English-verbatim UNREVIEWED. defaultValue params
 * stripped at the call sites.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

function flat(o: unknown, p = "", out: Record<string, string> = {}): Record<string, string> {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) flat(v, p ? `${p}.${k}` : k, out);
  else if (typeof o === "string") out[p] = o;
  return out;
}
const SRC = read("./ShopStands.tsx");

describe("W9 check-first shopStands gap-fill i18n", () => {
  const EXPECTED: Record<string, string> = {
    "myShop.pos.awaitingTitle": "Customer scans & pays on their phone",
    "myShop.pos.cashFailed": "Could not record the cash sale.",
    "myShop.pos.cashTitle": "Cash sale recorded",
    "myShop.pos.chargeFailed": "Could not start the payment. Nothing was charged.",
    "myShop.pos.chargeQr": "Charge by QR / payment link",
    "myShop.pos.clear": "Clear",
    "myShop.pos.copied": "Copied",
    "myShop.pos.copy": "Copy",
    "myShop.pos.emptyCart": "Tap products to build the sale.",
    "myShop.pos.feeNote": "The customer pays the total above — your listed prices, nothing added. For card payments the standard 5% platform fee comes out of your cut, exactly like an online sale; the exact split is shown on the payment screen. Cash has no fee.",
    "myShop.pos.intro": "Selling face to face — at a show, a pop-up, or on the street? Ring up your products here and let the customer pay by QR code or payment link, or record a cash sale.",
    "myShop.pos.laterNote": "If the customer pays later using this link, the sale still records automatically. Starting a new sale doesn't cancel their link.",
    "myShop.pos.linkLabel": "Or send them the payment link",
    "myShop.pos.newSale": "New sale",
    "myShop.pos.noProducts": "No live products yet — add a product below first, then you can sell it in person.",
    "myShop.pos.paidFreeDetail": "No payment was needed for these items, and none was taken. The sale is recorded in your shop sales.",
    "myShop.pos.paidTitle": "Payment confirmed — sale recorded",
    "myShop.pos.scopeNote": "In-person selling here works by QR code or payment link: your customer pays on their own phone with their card, through the same secure checkout as your online shop. There is no card reader and no tap-to-pay — card readers need separate reader hardware, which this version doesn't include.",
    "myShop.pos.total": "Total",
    "myShop.pos.waiting": "Waiting for payment…",
    "myShop.pos.paidDetail": "The customer paid {{gross}}. The 5% platform fee ({{fee}}) came out of your cut, same as an online sale — you receive {{net}}. It shows in your shop sales like any other order.",
    "myShop.pos.cashDetail": "{{total}} is logged in your Money Tracker as in-person cash. No platform fee on cash — the money is already in your hand. You can edit or remove the entry any time in the Money Tracker.",
    "myShop.pos.awaitingDetail": "{{count}} {{itemWord}} — {{gross}} total. The 5% platform fee ({{fee}}) comes out of your cut; you receive {{net}}. This screen updates on its own when the payment lands.",
    "myShop.pos.recordCash": "Record {{total}} cash sale",
    "myShop.pos.itemSingular": "item",
    "myShop.pos.itemPlural": "items"
};
  const cats: Record<string, Record<string, string>> = {};
  for (const loc of LOCALES)
    cats[loc] = flat(JSON.parse(read(`../../../locales/${loc}.json`)) as Record<string, unknown>);

  it("en carries every gap-fill key with the expected value", () => {
    for (const [k, v] of Object.entries(EXPECTED)) expect(cats.en![k]).toBe(v);
  });

  it("all 10 catalogs carry every gap-fill key byte-identical", () => {
    for (const loc of LOCALES)
      for (const [k, v] of Object.entries(EXPECTED)) expect(cats[loc]![k], `${loc}: ${k}`).toBe(v);
  });

  it("every gap-fill key is referenced from the component source", () => {
    for (const k of Object.keys(EXPECTED)) expect(SRC.includes(`t("${k}"`)).toBe(true);
  });
});
