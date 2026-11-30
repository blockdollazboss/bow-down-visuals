/**
 * Vertical hub (/vertical/:vertical) — honest load states (Stack 400
 * C-28: the honest-load pin layer completing the "empty lie" audit).
 *
 * The lane payload (creators + tracks + videos + rising) already
 * carries the honest machine: getJson() returns null ONLY on failure
 * (non-ok or network), the effect turns that null into loadError,
 * and the render reaches the per-section EmptyStates ("Quiet in
 * here", the wide-open-lane panel) only after the error branch and
 * the loading branch, with the error branch's retry bumping
 * retryNonce to re-run the real effect. This file pins that shape
 * in source, like the sibling honest-load pins (the FE suite runs
 * in node, no DOM). The error/empty copy is keyed English (Wave 9):
 * the page calls t("discoveryVertical.…") and the copy lives in
 * src/locales/en.json, so the pins assert the key in source plus
 * the resolved en value.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const page = read("./vertical.tsx");
const en = JSON.parse(read("../../locales/en.json")) as Record<string, Record<string, string>>;
const helper = page.slice(page.indexOf("async function getJson"), page.indexOf("export default function VerticalPage()"));
const loadAt = page.indexOf("const d = await getJson<VerticalPayload>(");
const loader = page.slice(loadAt, page.indexOf("}, [vertical, valid, retryNonce]);", loadAt));

describe("failure path — a failed lane load never reads as an empty lane", () => {
  it("the fetch helper returns null on a non-ok response", () => {
    expect(helper).toContain("if (!r.ok) return null;");
  });

  it("the effect records the error state on a failed load and data on success", () => {
    expect(loader).toContain("if (!d) setLoadError(true); else setData(d);");
    expect(loader).toContain("setLoading(false);");
  });

  it("the state machine starts loading with a distinct error state", () => {
    expect(page).toContain("const [loading, setLoading] = useState(true);");
    expect(page).toContain("const [loadError, setLoadError] = useState(false);");
  });

  it("failure renders the error panel with a retry wired to the real load", () => {
    expect(page).toContain('t("discoveryVertical.couldn_t_load_this_lane")');
    expect(page).toContain('t("discoveryVertical.something_went_wrong_on_our_end_the_lane")');
    expect(page).toContain("onClick={() => setRetryNonce((n) => n + 1)}");
    expect(page).toContain('t("shop.retryLoad")');
    expect(en.discoveryVertical.couldn_t_load_this_lane).toBe("Couldn't load this lane.");
    expect(en.discoveryVertical.something_went_wrong_on_our_end_the_lane).toContain(
      "the lane exists, it just couldn't load.",
    );
    expect(en.shop.retryLoad).toBe("Try again");
  });
});

describe("loading and genuine-empty paths stay distinct from failure", () => {
  it("the empty states render only after the error and loading branches", () => {
    const errorAt = page.indexOf("{loadError ? (");
    const loadingAt = page.indexOf(") : loading || !data ? (");
    const emptyAt = page.indexOf('title={t("discoveryVertical.quiet_in_here")}');
    expect(errorAt).toBeGreaterThan(-1);
    expect(loadingAt).toBeGreaterThan(errorAt);
    expect(emptyAt).toBeGreaterThan(loadingAt);
    expect(en.discoveryVertical.quiet_in_here).toBe("Quiet in here");
  });
});
