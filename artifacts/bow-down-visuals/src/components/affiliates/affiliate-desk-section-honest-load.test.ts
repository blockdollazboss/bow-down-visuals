/**
 * AffiliateDeskSection — honest load states (Stack-400 C-28
 * components residual, deep-pins tranche 1). The earnings surface's
 * affiliate desk loads three rails in parallel (desk totals, my
 * codes, offers). The desk is the load-bearing read: a non-ok desk
 * response or a malformed desk payload THROWS, and the section
 * lands on its failure branch — an explicit "Couldn't load your
 * affiliate picture" with the section-isolation promise ("the rest
 * of your earnings are unaffected") and a retry that re-runs the
 * load. Codes and offers are secondary: each records only on its
 * own ok response. The claim action's failure lands on the same
 * honest branch rather than painting a code that was never minted.
 * Render order is the contract: failure, then loading, then the
 * loaded desk — whose own genuine empty ("Nobody is reselling your
 * products yet…") is reachable only behind a loaded desk.
 *
 * Copy is literal on this surface. The FE suite runs in node (no
 * DOM), so these tests pin the machine in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const desk = read("./AffiliateDeskSection.tsx");

describe("the desk load throws on failure — it never paints an empty desk", () => {
  it("desk, codes and offers all start null (unloaded)", () => {
    expect(desk).toContain("const [desk, setDesk] = useState<Desk | null>(null);");
    expect(desk).toContain("const [codes, setCodes] = useState<MyCode[] | null>(null);");
    expect(desk).toContain("const [offers, setOffers] = useState<Offer[] | null>(null);");
  });

  it("a non-ok desk response and a malformed payload both throw", () => {
    expect(desk).toContain('if (!d.ok) throw new Error("desk failed");');
    expect(desk).toContain('if (!desk) throw new Error("desk payload malformed");');
  });

  it("codes and offers record only on their own ok responses", () => {
    expect(desk).toContain("if (c.ok) setCodes(normalizeAffiliateCodes(await c.json()));");
    expect(desk).toContain("if (o.ok) setOffers(normalizeAffiliateOffers(await o.json()));");
  });

  it("the effect turns a thrown load into the failed state", () => {
    expect(desk).toContain("load().catch(() => { if (!cancelled) setFailed(true); });");
  });

  it("a failed claim lands on the same honest branch", () => {
    expect(desk).toContain('if (!res.ok) throw new Error("claim failed");');
  });
});

describe("render order: failure (isolated, retryable), loading, then the desk", () => {
  it("the three branches appear in contract order", () => {
    const failIdx = desk.indexOf('t("wave9.affiliateDeskSection.loadFailed")');
    const loadIdx = desk.indexOf('t("wave9.affiliateDeskSection.loading")');
    const deskIdx = desk.indexOf('t("wave9.affiliateDeskSection.oweTitle")');
    expect(failIdx).toBeGreaterThan(-1);
    expect(loadIdx).toBeGreaterThan(failIdx);
    expect(deskIdx).toBeGreaterThan(loadIdx);
  });

  it("the failure branch's retry re-runs the load", () => {
    expect(desk).toContain("onClick={() => setReloadKey((k) => k + 1)}");
    expect(desk).toContain("}, [load, reloadKey]);");
  });

  it("the genuine empty copy lives behind the loaded desk", () => {
    expect(desk).toContain('t("wave9.affiliateDeskSection.nobodyReselling")');
    expect(desk.indexOf('t("wave9.affiliateDeskSection.nobodyReselling")')).toBeGreaterThan(
      desk.indexOf('t("wave9.affiliateDeskSection.loading")'),
    );
  });
});

describe("sub-load failures name themselves per rail (Wave 6, B6-06)", () => {
  it("each tolerated rail records its own failure on a non-ok response", () => {
    expect(desk).toContain("const [codesFailed, setCodesFailed] = useState(false);");
    expect(desk).toContain("const [offersFailed, setOffersFailed] = useState(false);");
    expect(desk).toContain("else setCodesFailed(true);");
    expect(desk).toContain("else setOffersFailed(true);");
    /* …and each new attempt clears the flags before the reads settle. */
    expect(desk).toContain("setCodesFailed(false);");
    expect(desk).toContain("setOffersFailed(false);");
  });

  it("a failed codes rail shows its own error + retry — never the 'No share links yet' line", () => {
    expect(desk).toContain('data-testid="affiliate-codes-error"');
    expect(desk).toContain('t("wave9.affiliateDeskSection.codesError")');
    expect(desk).toContain('data-testid="affiliate-codes-retry"');
    const errAt = desk.indexOf('data-testid="affiliate-codes-error"');
    const emptyAt = desk.indexOf('t("wave9.affiliateDeskSection.noCodes")');
    expect(errAt).toBeGreaterThan(-1);
    expect(emptyAt).toBeGreaterThan(errAt);
    /* The codes error branch is a ternary ahead of the list/empty
       render, so a failed rail can never reach the empty copy. */
    expect(desk).toContain("codesFailed ? (");
  });

  it("a failed offers rail shows its own strip + retry instead of silently vanishing", () => {
    expect(desk).toContain('data-testid="affiliate-offers-error"');
    expect(desk).toContain('t("wave9.affiliateDeskSection.offersError")');
    expect(desk).toContain('data-testid="affiliate-offers-retry"');
    expect(desk).toContain("offersFailed && (");
  });

  it("the sub-load retries re-run the load through the same reload key", () => {
    const retryCount = desk.split("onClick={() => setReloadKey((k) => k + 1)}").length - 1;
    /* whole-section retry + codes retry + offers retry */
    expect(retryCount).toBe(3);
  });
});
