/**
 * stripe-mode.test.ts — W2-34: test-mode copy rides the server mode.
 *
 * The pricing page's PRICING_TEST_MODE_NOTE, its pricing.creditPacks
 * .testMode* i18n notice, and the in-World packs desk's
 * PACKS_TEST_MODE_NOTE used to render unconditionally — they would
 * have lied the moment live keys landed. Now every one renders
 * behind shouldShowTestModeNote(useStripeMode()), where the mode
 * comes from the server's public config (GET /api/payments/config,
 * the push/config pattern). The gate is fail-safe: a reported test
 * mode shows the notes, unknown (unconfigured, malformed,
 * unreachable, still-loading) ALSO shows them — the site is in test
 * mode until launch, so silence must never imply live payments are
 * real — and ONLY a server-reported live mode hides them.
 * W2-36 follow-up: the World beats desk's payment note
 * (beats.paymentNote / BEATS_PAYMENT_NOTE in lib/world/money-desks-2)
 * was still a hardcoded test-mode string — it rides the same gate
 * now, through beatsPaymentNote(mode) and the desk's own hook.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  STRIPE_MODE_CONFIG_PATH,
  fetchStripeMode,
  parseStripeModeConfig,
  shouldShowTestModeNote,
} from "./stripe-mode";
import { BEATS_PAYMENT_NOTE, BEATS_PAYMENT_NOTE_LIVE, beatsPaymentNote } from "./world/money-desks-2";

const readFe = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const readApi = (rel: string) =>
  readFileSync(new URL(`../../../api-server/src/${rel}`, import.meta.url), "utf8");

describe("parseStripeModeConfig — only the exact server enums count", () => {
  it("accepts test and live", () => {
    expect(parseStripeModeConfig({ mode: "test", testMode: true })).toBe("test");
    expect(parseStripeModeConfig({ mode: "live", testMode: false })).toBe("live");
  });

  it("unconfigured, malformed, and boolean-only payloads are unknown (null)", () => {
    expect(parseStripeModeConfig({ mode: "unconfigured", testMode: false })).toBeNull();
    expect(parseStripeModeConfig({ testMode: true })).toBeNull();
    expect(parseStripeModeConfig({ mode: "TEST" })).toBeNull();
    expect(parseStripeModeConfig({})).toBeNull();
    expect(parseStripeModeConfig(null)).toBeNull();
    expect(parseStripeModeConfig("test")).toBeNull();
    expect(parseStripeModeConfig(undefined)).toBeNull();
  });
});

describe("shouldShowTestModeNote — the one gate", () => {
  it("is false ONLY for a server-reported live mode (fail-safe)", () => {
    expect(shouldShowTestModeNote("test")).toBe(true);
    expect(shouldShowTestModeNote("live")).toBe(false);
    /* Unknown/unreachable must default to the honest test-mode
       wording — never let silence imply live payments are real. */
    expect(shouldShowTestModeNote(null)).toBe(true);
  });
});

describe("beatsPaymentNote — the beats note behind the same gate (W2-36)", () => {
  it("test mode and unknown keep the (test mode) claim; live drops it", () => {
    expect(beatsPaymentNote("test")).toBe(BEATS_PAYMENT_NOTE);
    expect(beatsPaymentNote("test")).toContain("(test mode)");
    /* Unknown (unconfigured / unreachable / still-loading) fails
       safe to the test-mode wording, exactly like the other notes. */
    expect(beatsPaymentNote(null)).toBe(BEATS_PAYMENT_NOTE);
    expect(beatsPaymentNote("live")).toBe(BEATS_PAYMENT_NOTE_LIVE);
    expect(beatsPaymentNote("live")).not.toContain("test mode");
  });
});

describe("fetchStripeMode — the push-client shaped fetch", () => {
  const deps = (status: number, json: unknown) => ({
    fetchJson: vi.fn(async () => ({ status, json })),
  });

  it("reads the public config path and returns the reported mode", async () => {
    const d = deps(200, { mode: "test", testMode: true });
    await expect(fetchStripeMode(d)).resolves.toBe("test");
    expect(d.fetchJson).toHaveBeenCalledWith(STRIPE_MODE_CONFIG_PATH);
    expect(STRIPE_MODE_CONFIG_PATH).toBe("/api/payments/config");
    await expect(fetchStripeMode(deps(200, { mode: "live", testMode: false }))).resolves.toBe("live");
  });

  it("non-200, unconfigured, and transport failure are all unknown (null)", async () => {
    await expect(fetchStripeMode(deps(500, { mode: "test" }))).resolves.toBeNull();
    await expect(fetchStripeMode(deps(200, { mode: "unconfigured", testMode: false }))).resolves.toBeNull();
    await expect(
      fetchStripeMode({
        fetchJson: async () => {
          throw new Error("offline");
        },
      }),
    ).resolves.toBeNull();
  });
});

describe("the surfaces render the notes only behind the gate (source pins)", () => {
  it("pricing page: hook + gate on the banner, the plans footnote, and the credit-packs i18n notice", () => {
    const page = readFe("pages/pricing.tsx");
    expect(page).toContain('import { useStripeMode } from "@/hooks/use-stripe-mode"');
    expect(page).toContain("shouldShowTestModeNote(useStripeMode())");
    /* Three gated spots: top banner, plans footnote, packs notice. */
    expect(page.match(/showTestModeNote &&/g)?.length).toBeGreaterThanOrEqual(3);
    const packsNotice = page.slice(page.indexOf("pricing.creditPacks.testModeLead") - 900, page.indexOf("pricing.creditPacks.testModeLead"));
    expect(packsNotice).toContain("showTestModeNote &&");
  });

  it("packs desk: the pakTestModeNote renders inside the gate, after it", () => {
    const desk = readFe("components/world/native/PacksDesk.tsx");
    expect(desk).toContain("shouldShowTestModeNote(useStripeMode())");
    const gateAt = desk.indexOf("showTestModeNote &&");
    const noteAt = desk.indexOf('t("worldRemainder.pakTestModeNote")');
    expect(gateAt).toBeGreaterThanOrEqual(0);
    expect(noteAt).toBeGreaterThan(gateAt);
  });

  it("beats desk: the payment note's test-mode claim is gated on the same hook + gate (W2-36)", () => {
    const desk = readFe("components/world/native/BeatsDesk.tsx");
    expect(desk).toContain('import { useStripeMode } from "@/hooks/use-stripe-mode"');
    expect(desk).toContain("const stripeMode = useStripeMode();");
    expect(desk).toContain('shouldShowTestModeNote(stripeMode) ? t("beats.paymentNote") : BEATS_PAYMENT_NOTE_LIVE');
  });

  it("the hook reads the same public config path the lib fetches", () => {
    const hook = readFe("hooks/use-stripe-mode.ts");
    expect(hook).toContain("STRIPE_MODE_CONFIG_PATH");
    expect(hook).toContain("parseStripeModeConfig");
  });

  it("the server exposes the mode through the stripe-payments public config route", () => {
    const route = readApi("routes/stripe-payments.ts");
    expect(route).toContain('router.get("/payments/config"');
    expect(route).toContain("getStripeMode()");
    const client = readApi("lib/stripe-client.ts");
    expect(client).toContain("export function getStripeMode");
  });
});
