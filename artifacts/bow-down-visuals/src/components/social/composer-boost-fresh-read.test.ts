/**
 * composer-boost-fresh-read.test.ts — Stack 50 Wave 7, W7-A03 pins.
 *
 * Before: Composer.assist() sent skipConfirm:true whenever the
 * box-open standing (`boostsLeft` state, read when the assist box
 * opened) was > 0. That standing can go stale-exhausted inside one
 * assist-box session — last boost spent on another surface/tab, month
 * rollover, or a server-side boost-ledger failure (routes/social.ts
 * documents both fallbacks degrading to the 100 VB charge path) — and
 * the server then charged 100 VB on a call sent with skipConfirm,
 * under this surface's own "Free with a plan boost" copy: an
 * unconfirmed charge.
 *
 * After: assist() takes a FRESH re-read of the boost standing
 * (readBoostsLeft → GET /api/creator-tiers/me) immediately before the
 * assist call, and skipConfirm rides only on a fresh > 0. A fresh 0
 * or a failed fresh read falls back to the registry-priced
 * CreditConfirm — never to always-confirm: a fresh boost still skips.
 *
 * The FE suite runs in node (no DOM), so — like the sibling
 * honest-load pins — these tests pin the decision in source: which
 * value feeds skipConfirm, in which order the calls happen, and that
 * the stale state read no longer decides anything in assist().
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CREDIT_COSTS } from "../../lib/credit-costs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const composer = read("./Composer.tsx");

const assistStart = composer.indexOf("async function assist()");
const assistEnd = composer.indexOf("async function publish()", assistStart);
const assistBody = composer.slice(assistStart, assistEnd);

describe("W7-A03 (a) — the stale box-open standing can no longer produce an unconfirmed charge", () => {
  it("assist() takes a fresh standing re-read before the assist call", () => {
    const freshReadAt = assistBody.indexOf("await readBoostsLeft()");
    const assistCallAt = assistBody.indexOf('confirmedFetch("/api/posts/assist"');
    expect(freshReadAt).toBeGreaterThan(-1);
    expect(assistCallAt).toBeGreaterThan(-1);
    expect(freshReadAt).toBeLessThan(assistCallAt);
  });

  it("skipConfirm is decided by the fresh read, not the box-open state", () => {
    expect(assistBody).toContain("const boostFunded = freshBoostsLeft !== null && freshBoostsLeft > 0;");
    expect(assistBody).not.toContain("boostsLeft !== null && boostsLeft > 0");
    expect(assistBody).toContain("...(boostFunded ? { skipConfirm: true } : {})");
  });

  it("a failed fresh read yields no skip — the confirm dialog is the fallback", () => {
    /* readBoostsLeft returns null on failure, and boostFunded requires
       a non-null fresh value, so null can never reach skipConfirm. */
    expect(composer).toContain("return typeof me.aiBoostsRemaining === \"number\" ? me.aiBoostsRemaining : null;");
    expect(composer).toContain("return null;");
  });

  it("the fresh read hits the same standing endpoint as the box-open read", () => {
    expect(composer).toContain('"/api/creator-tiers/me"');
    expect(composer).toContain("aiBoostsRemaining");
  });
});

describe("W7-A03 (b) — the fresh-boost path still skips the confirm and works", () => {
  it("a fresh > 0 still rides skipConfirm (not switched to always-confirm)", () => {
    expect(assistBody).toContain("...(boostFunded ? { skipConfirm: true } : {})");
    expect(assistBody).not.toContain("skipConfirm: false");
  });

  it("the fresh standing refreshes the price-copy state after the read", () => {
    expect(assistBody).toContain("if (freshBoostsLeft !== null) setBoostsLeft(freshBoostsLeft);");
  });

  it("the box-open read still drives the 'Free with a plan boost' price copy", () => {
    expect(composer).toContain("Free with a plan boost — ${boostsLeft} left this month");
  });
});

describe("W7-A03 (c) — no price changes", () => {
  it("the credit-costs registry still holds exactly 333 rows", () => {
    // W9-A04 raised 332 -> 333 with the one deliberate row:
    // '/api/intro-outro' at 350 (ffmpeg rail). No price changed.
    expect(Object.keys(CREDIT_COSTS)).toHaveLength(333);
  });

  it("the post-assist rail still costs 100 Visual Bucs", () => {
    expect(CREDIT_COSTS["/api/posts/assist"]?.cost).toBe(100);
  });
});
