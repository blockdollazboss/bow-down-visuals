/**
 * payment-reversals-footer-copy.test.ts — stack50-wave3 A-12 pin.
 *
 * House rule (W2-04): user-facing copy never names providers — the
 * admin reversals footer explained the queue as written "from Stripe
 * webhooks". The footer now speaks of payment confirmations in every
 * catalog (real translations, not English fallbacks), and the bench
 * still renders the same key.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const bench = read("./PaymentReversalsAdmin.tsx");

const LOCALES = ["en", "es", "fr", "de", "pt", "it", "ja", "ko", "hi", "ar"] as const;

function footerNote(locale: string): string {
  const catalog = JSON.parse(read(`../locales/${locale}.json`)) as {
    admin?: { reversals?: { footerNote?: string } };
  };
  return catalog.admin?.reversals?.footerNote ?? "";
}

describe("A-12 admin reversals footer is provider-free in every catalog", () => {
  it("the bench still renders admin.reversals.footerNote", () => {
    expect(bench).toContain('t("admin.reversals.footerNote")');
  });

  it("no catalog's footerNote names Stripe or webhooks", () => {
    for (const locale of LOCALES) {
      const note = footerNote(locale);
      expect(note.length, locale).toBeGreaterThan(0);
      expect(note, locale).not.toMatch(/stripe/i);
      expect(note, locale).not.toMatch(/webhook/i);
    }
  });

  it("the English footer speaks of payment confirmations", () => {
    expect(footerNote("en")).toContain("writes these rows from payment confirmations");
  });
});
