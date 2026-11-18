/**
 * Lane V3 F7 + payments D2 — the test-key fail-closed guard must hold
 * on EVERY Stripe client construction in the API server. All direct
 * construction now lives in lib/stripe-client.ts; domain wrappers and
 * route-local helpers delegate to it. The registry below walks the
 * whole source tree so a future unguarded construction fails here.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getConnectStripe } from "../stripe-connect";
import {
  buildCheckoutSessionIdempotencyKey,
  createGuardedStripeClient,
  isStripeLiveEnabled,
} from "../stripe-client";

const ORIGINAL = process.env["STRIPE_SECRET_KEY"];
const ORIGINAL_LIVE_FLAG = process.env["STRIPE_LIVE_ENABLED"];
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env["STRIPE_SECRET_KEY"];
  else process.env["STRIPE_SECRET_KEY"] = ORIGINAL;
  if (ORIGINAL_LIVE_FLAG === undefined) delete process.env["STRIPE_LIVE_ENABLED"];
  else process.env["STRIPE_LIVE_ENABLED"] = ORIGINAL_LIVE_FLAG;
});

/* The guard keys off the key prefix, so the fixtures must be genuinely
   key-shaped at runtime — but they are assembled here so no literal
   secret-shaped string exists in source (secret scanners pattern-match
   the literals even though these values are fake). */
const LIVE_KEY_FIXTURE = "sk_" + "live_" + "0".repeat(24);
const TEST_KEY_FIXTURE = "sk_" + "test_" + "0".repeat(24);

describe("getConnectStripe test-key guard (F7)", () => {
  it("fails closed when no key is configured", () => {
    delete process.env["STRIPE_SECRET_KEY"];
    expect(() => getConnectStripe()).toThrow(/not configured/);
  });
  it("fails closed on a LIVE key", () => {
    delete process.env["STRIPE_LIVE_ENABLED"];
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    expect(() => getConnectStripe()).toThrow(/test mode only/);
  });
  it("constructs a client on a test key", () => {
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    expect(getConnectStripe()).toBeTruthy();
  });
  it("store.ts enforces the same guard in its client construction", () => {
    const src = readFileSync(new URL("../../routes/store.ts", import.meta.url), "utf8");
    const getStripeBody = src.slice(src.indexOf("function getStripe()"), src.indexOf("function getTokenSecret()"));
    expect(getStripeBody).toContain("createGuardedStripeClient()");
  });
});

describe("shared Stripe client guard (D2)", () => {
  it("fails closed when no key is configured", () => {
    delete process.env["STRIPE_SECRET_KEY"];
    expect(() => createGuardedStripeClient()).toThrow(/not configured/);
  });
  it("fails closed on a LIVE key", () => {
    delete process.env["STRIPE_LIVE_ENABLED"];
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    expect(() => createGuardedStripeClient()).toThrow(/test mode only/);
  });
  it("constructs a client on a test key", () => {
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    expect(createGuardedStripeClient()).toBeTruthy();
  });
});

describe("STRIPE_LIVE_ENABLED launch gate (W2-33)", () => {
  const RESTRICTED_KEY_FIXTURE = "rk_" + "live_" + "0".repeat(24);

  it("the flag is enabled only by the exact value \"1\"", () => {
    expect(isStripeLiveEnabled({})).toBe(false);
    expect(isStripeLiveEnabled({ STRIPE_LIVE_ENABLED: "1" })).toBe(true);
    for (const v of ["0", "true", "yes", "on", " 1", "1 "]) {
      expect(isStripeLiveEnabled({ STRIPE_LIVE_ENABLED: v }), v).toBe(false);
    }
  });

  it("a LIVE key is refused when the flag is unset or not \"1\" (fail-closed default)", () => {
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    delete process.env["STRIPE_LIVE_ENABLED"];
    expect(() => createGuardedStripeClient()).toThrow(/test mode only/);
    expect(() => getConnectStripe()).toThrow(/test mode only/);
    for (const v of ["0", "true", "yes"]) {
      process.env["STRIPE_LIVE_ENABLED"] = v;
      expect(() => createGuardedStripeClient(), v).toThrow(/test mode only/);
    }
  });

  it("a LIVE key constructs a client when STRIPE_LIVE_ENABLED=1", () => {
    process.env["STRIPE_LIVE_ENABLED"] = "1";
    process.env["STRIPE_SECRET_KEY"] = LIVE_KEY_FIXTURE;
    expect(createGuardedStripeClient()).toBeTruthy();
    expect(getConnectStripe()).toBeTruthy();
    expect(createGuardedStripeClient(LIVE_KEY_FIXTURE)).toBeTruthy();
  });

  it("a TEST key is accepted with and without the flag", () => {
    process.env["STRIPE_SECRET_KEY"] = TEST_KEY_FIXTURE;
    delete process.env["STRIPE_LIVE_ENABLED"];
    expect(createGuardedStripeClient()).toBeTruthy();
    process.env["STRIPE_LIVE_ENABLED"] = "1";
    expect(createGuardedStripeClient()).toBeTruthy();
    expect(getConnectStripe()).toBeTruthy();
  });

  it("the flag does not bless other key shapes — restricted/garbage keys still refuse", () => {
    process.env["STRIPE_LIVE_ENABLED"] = "1";
    expect(() => createGuardedStripeClient(RESTRICTED_KEY_FIXTURE)).toThrow(/test mode only/);
    expect(() => createGuardedStripeClient("not-a-stripe-key")).toThrow(/test mode only/);
  });

  it("a missing key is still a configuration error even with the flag on", () => {
    process.env["STRIPE_LIVE_ENABLED"] = "1";
    delete process.env["STRIPE_SECRET_KEY"];
    expect(() => createGuardedStripeClient()).toThrow(/not configured/);
  });
});

describe("route-level Stripe client seams (D2 — the seven formerly unguarded rails)", () => {
  /* The registry below proves these files mention a guarded entry point
     somewhere; these pins prove the guarded call sits in the actual
     client-construction seam of each rail, so a future edit cannot move
     construction back behind an existence-only check unnoticed. */
  const seam = (rel: string) => {
    const src = readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
    const start = src.indexOf("function getStripe()");
    expect(start, `${rel} getStripe seam`).toBeGreaterThanOrEqual(0);
    return src.slice(start, start + 160);
  };

  it("credit packs (routes/stripe-payments.ts) construct through the guard", () => {
    expect(seam("routes/stripe-payments.ts")).toContain("return createGuardedStripeClient();");
    const src = readFileSync(new URL("../../routes/stripe-payments.ts", import.meta.url), "utf8");
    expect(src).toContain("createGuardedStripeClient(secretKey)");
  });
  it("express pay (routes/express-pay.ts) constructs through the guard", () => {
    expect(seam("routes/express-pay.ts")).toContain("return createGuardedStripeClient();");
  });
  it("storefront (routes/storefront.ts) constructs through the guard", () => {
    expect(seam("routes/storefront.ts")).toContain("return createGuardedStripeClient();");
  });
  it("shoutouts (routes/generate/shoutouts.ts) constructs through the guard", () => {
    expect(seam("routes/generate/shoutouts.ts")).toContain("return createGuardedStripeClient();");
  });
  it("tip jar (routes/generate/tip-jar.ts) constructs through the guard", () => {
    expect(seam("routes/generate/tip-jar.ts")).toContain("return createGuardedStripeClient();");
  });
  it("sponsors (routes/generate/sponsors.ts) constructs through the guard", () => {
    const src = readFileSync(new URL("../../routes/generate/sponsors.ts", import.meta.url), "utf8");
    expect(src).toContain("const stripe = createGuardedStripeClient();");
  });
  it("branding shop (routes/generate/branding-shop.ts) asserts its explicit key through the guard", () => {
    const src = readFileSync(new URL("../../routes/generate/branding-shop.ts", import.meta.url), "utf8");
    expect(src).toContain("const stripe = createGuardedStripeClient(stripeKey);");
  });
});

const SRC_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function walkTsFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      out.push(...walkTsFiles(`${dir}/${entry.name}`, rel));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(rel);
    }
  }
  return out;
}

describe("Stripe construction registry (D2)", () => {
  const files = walkTsFiles(SRC_ROOT);
  const read = (rel: string) => readFileSync(`${SRC_ROOT}/${rel}`, "utf8");

  it("allows direct Stripe construction ONLY in the shared guarded module", () => {
    const constructors = files.filter((rel) => read(rel).includes("new Stripe("));
    expect(constructors).toEqual(["lib/stripe-client.ts"]);
  });

  it("allows no dynamic Stripe import that could bypass the shared module", () => {
    const dynamicImports = files.filter((rel) => /import\(\s*["']stripe["']\s*\)/.test(read(rel)));
    expect(dynamicImports).toEqual([]);
  });

  it("every Stripe-client caller routes through a guarded entry point", () => {
    const callers = [
      "lib/creator-tier-sync.ts",
      "lib/stripe-checkout.ts",
      "lib/stripe-connect.ts",
      "lib/stripe-webhook.ts",
      "routes/creator-tiers.ts",
      "routes/express-pay.ts",
      "routes/generate/branding-shop.ts",
      "routes/generate/shops.ts",
      "routes/generate/shoutouts.ts",
      "routes/generate/sponsors.ts",
      "routes/generate/tip-jar.ts",
      "routes/profile-hosting.ts",
      "routes/store.ts",
      "routes/storefront.ts",
      "routes/stripe-connect.ts",
      "routes/stripe-payments.ts",
    ];
    for (const rel of callers) {
      expect(read(rel), rel).toMatch(/createGuardedStripeClient|getCheckoutStripe|getConnectStripe/);
    }
  });
});

describe("checkout session idempotency keys (D4)", () => {
  const scope = {
    memberId: "member-1",
    rail: "credit-pack",
    purchaseIntent: { priceId: "price_123", credits: 5000, completedPurchaseCount: 2 },
  };

  it("is deterministic and insensitive to intent property order", () => {
    const a = buildCheckoutSessionIdempotencyKey(scope);
    const b = buildCheckoutSessionIdempotencyKey({
      ...scope,
      purchaseIntent: { completedPurchaseCount: 2, credits: 5000, priceId: "price_123" },
    });
    expect(b).toBe(a);
    expect(a).toMatch(/^checkout:credit-pack:member-1:[0-9a-f]{32}$/);
  });

  it("changes when the member, rail, or purchase sequence changes", () => {
    const base = buildCheckoutSessionIdempotencyKey(scope);
    expect(buildCheckoutSessionIdempotencyKey({ ...scope, memberId: "member-2" })).not.toBe(base);
    expect(buildCheckoutSessionIdempotencyKey({ ...scope, rail: "membership" })).not.toBe(base);
    expect(
      buildCheckoutSessionIdempotencyKey({
        ...scope,
        purchaseIntent: { ...scope.purchaseIntent, completedPurchaseCount: 3 },
      }),
    ).not.toBe(base);
  });

  it("pack checkout and the shared helper both send the key to Stripe", () => {
    const packSrc = readFileSync(new URL("../../routes/stripe-payments.ts", import.meta.url), "utf8");
    expect(packSrc).toContain("countCompletedCreditPurchases");
    expect(packSrc).toContain("buildCheckoutSessionIdempotencyKey");
    expect(packSrc).toContain("{ idempotencyKey }");

    const helperSrc = readFileSync(new URL("../stripe-checkout.ts", import.meta.url), "utf8");
    /* stack1300: the helper folds a fingerprint of the exact session
       parameters into the key (the intent-only key was refused by
       Stripe whenever the parameters changed under it). */
    expect(helperSrc).toContain("...input.idempotency");
    expect(helperSrc).toContain("requestFingerprint: fingerprintStripeRequestParams(params)");
    expect(helperSrc).toContain("{ idempotencyKey }");
  });
});
