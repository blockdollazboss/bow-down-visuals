/**
 * D6-02 pins — the Stripe webhook's nine fail-closed 500 bodies.
 *
 * The 500 status itself is deliberate (P0-7: Stripe must retry; the
 * processing stays fail-closed) and is NOT what changed. What D6-02
 * removed is the raw internal message interpolated into the body
 * (`error: "Credit grant failed: ${msg}"`) — Stripe records response
 * bodies in its dashboard, so DB/Stripe error prose leaked there.
 * Each handler now answers a stable house code; the raw error stays
 * in the existing logger.error call beside it.
 *
 * Shape pins (the admin-guard-sweep precedent): the nine codes are
 * asserted as the exact 500 bodies, and no 500 body in the file may
 * interpolate a variable again.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "stripe-webhook.ts"), "utf8");

const HOUSE_CODES = [
  "charge_reversal_failed",
  "sponsor_escrow_funding_failed",
  "express_grant_failed",
  "escrow_funding_failed",
  "performance_escrow_funding_failed",
  "ugc_brief_escrow_funding_failed",
  "branding_payment_claim_failed",
  "branding_fulfillment_failed",
  "credit_grant_failed",
] as const;

describe("stripe webhook 500 bodies are house codes (D6-02)", () => {
  for (const code of HOUSE_CODES) {
    it(`answers { error: "${code}" } on its fail-closed 500`, () => {
      expect(src).toContain(`res.status(500).json({ error: "${code}" });`);
    });
  }

  it("no 500 body in the file interpolates a raw message", () => {
    const bodies500 = src.match(/res\.status\(500\)\.json\([^)]*\)/g) ?? [];
    expect(bodies500.length).toBeGreaterThan(0);
    for (const body of bodies500) {
      expect(body).not.toContain("${");
      expect(body).not.toContain("msg");
      expect(body).not.toContain(".message");
    }
  });

  it("the old raw-forwarding prefixes are gone", () => {
    for (const prefix of [
      "Charge reversal failed: ",
      "Sponsor escrow funding failed: ",
      "Express grant failed: ",
      "Escrow funding failed: ",
      "Performance escrow funding failed: ",
      "UGC brief escrow funding failed: ",
      "Branding payment claim failed: ",
      "Branding fulfillment failed: ",
      "Credit grant failed: ",
    ]) {
      expect(src).not.toContain(prefix);
    }
  });
});
