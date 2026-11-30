/**
 * TrustPanels — honest load states (Stack-400 C-28 components
 * residual, deep-pins tranche 1). Seven trust/settings panels (legacy
 * designation + inbox, legacy contact, distribution permanence,
 * catalog exports, earnings statement, content-ID claims, retention)
 * serving the settings and earnings surfaces. The file's own header
 * states the contract: "a failed load says so, an empty state says
 * it's empty — nothing is ever filled in with a plausible-looking
 * zero or curve."
 *
 * Every panel's load rides the shared api() helper, which throws on
 * a non-ok response; every panel records its failure in its own err
 * line — "Could not load your …" — rendered above the panel body, so
 * a failed load is always visible and never reads as recorded data.
 * The two list-bearing panels are stricter still: the legacy inbox
 * and the export jobs render only when non-empty (no empty copy
 * exists to fake), and the claims panel carries the full machine —
 * null state while loading, a loadFailed branch with copy and a
 * retry wired to the real load BEFORE its genuine-empty line.
 *
 * Copy is hardcoded English literals; no catalog block. The FE suite
 * runs in node (no DOM), so these tests pin the machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const panels = read("./TrustPanels.tsx");
/* Stack-50 Wave 9 keyed the panel copy into trustPanels.*; pin both halves
   (keyed usage + catalog sentence) per the Wave 7 C01 / Wave 8 pattern. */
const enCatalog = JSON.parse(
  readFileSync(new URL("../../locales/en.json", import.meta.url), "utf8"),
) as { trustPanels: Record<string, string> };

describe("the shared loader throws, and every panel says so on failure", () => {
  it("the api helper throws on a non-ok response", () => {
    expect(panels).toContain('if (!res.ok) throw new Error(apiErrorMessage(json, i18n.t("trustPanels.somethingWentWrong")));');
    expect(enCatalog.trustPanels.somethingWentWrong).toBe("Something went wrong.");
  });

  it("each settings panel records its own named load failure", () => {
    expect(panels).toContain('setErr(t("trustPanels.couldNotLoadYourLegacy"))');
    expect(enCatalog.trustPanels.couldNotLoadYourLegacy).toBe("Could not load your legacy settings.");
    expect(panels).toContain('setErr(t("trustPanels.couldNotLoadYourLegacy2"))');
    expect(enCatalog.trustPanels.couldNotLoadYourLegacy2).toBe("Could not load your legacy contact.");
    expect(panels).toContain('setErr(t("trustPanels.couldNotLoadYourPermanence"))');
    expect(enCatalog.trustPanels.couldNotLoadYourPermanence).toBe("Could not load your permanence settings.");
    expect(panels).toContain('setErr(t("trustPanels.couldNotLoadYourExports"))');
    expect(enCatalog.trustPanels.couldNotLoadYourExports).toBe("Could not load your exports.");
    expect(panels).toContain('setErr(plainErrorText(e, i18n.t("trustPanels.couldNotLoadThatStatement")))');
    expect(enCatalog.trustPanels.couldNotLoadThatStatement).toBe("Could not load that statement.");
    expect(panels).toContain('setErr(plainErrorText(e, i18n.t("trustPanels.couldNotLoadRetention")))');
    expect(enCatalog.trustPanels.couldNotLoadRetention).toBe("Could not load retention.");
  });

  it("the error lines render above the panel bodies", () => {
    expect(panels.split("{err &&").length - 1).toBeGreaterThanOrEqual(6);
    expect(panels).toContain('{err && <p className="mt-2 text-sm text-destructive">{err}</p>}');
  });
});

describe("list-bearing panels never render a fake empty", () => {
  it("the legacy inbox renders only when a successful load brought rows", () => {
    expect(panels).toContain("setInbox(i.designations ?? []);");
    expect(panels).toContain("{inbox.length > 0 && (");
  });

  it("the export jobs list renders only when a successful load brought rows", () => {
    expect(panels).toContain("setJobs(j.jobs ?? []);");
    expect(panels).toContain("{jobs.length > 0 &&");
  });
});

describe("the claims panel carries the full machine", () => {
  it("claims start null with a separate failure flag; success clears it", () => {
    expect(panels).toContain("const [claims, setClaims] = useState<any[] | null>(null);");
    expect(panels).toContain("const [loadFailed, setLoadFailed] = useState(false);");
    expect(panels).toContain("setClaims(c.claims ?? []); setLoadFailed(false);");
    expect(panels).toContain("catch { setLoadFailed(true); }");
  });

  it("the panel renders nothing while the first load is in flight", () => {
    expect(panels).toContain("if (claims === null && !loadFailed) return null;");
  });

  it("the failure branch — copy plus a retry wired to the real load — precedes the empty line", () => {
    expect(panels).toContain('t("trustPanels.couldnTLoadYourMatches")');
    expect(enCatalog.trustPanels.couldnTLoadYourMatches).toContain("Couldn't load your matches");
    expect(panels).toContain('onClick={() => void load()}>{t("trustPanels.retry")}</button>');
    expect(enCatalog.trustPanels.retry).toBe("Retry");
    const failAt = panels.indexOf("{loadFailed ? (");
    const emptyAt = panels.indexOf('t("trustPanels.noMatchesRecordedYetMatches")');
    expect(enCatalog.trustPanels.noMatchesRecordedYetMatches).toContain("No matches recorded yet.");
    expect(failAt).toBeGreaterThan(-1);
    expect(emptyAt).toBeGreaterThan(failAt);
  });
});
