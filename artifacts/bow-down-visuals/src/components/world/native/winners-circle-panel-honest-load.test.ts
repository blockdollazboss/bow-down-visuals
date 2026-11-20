/**
 * WinnersCirclePanel — honest load standard for the contest-enter
 * work picker (Stack 50 Wave 4, B4-12). The panel's other reads
 * already meet the standard — the circle list and the contest
 * detail render NativeErrorState + retry — but the my-works
 * picker swallowed its failure into setWorks([]), which the
 * render then read as "you have no published work": a member
 * whose works failed to load was told, falsely, that they had
 * nothing to enter with, with no error and no way back.
 *
 * The fix, pinned here: the seam (fetchMyContestWorks) throws on
 * !ok; the catch raises worksFailed and NEVER writes the works
 * list; success writes the list and clears the failure; the
 * entering branch renders the panel's own NativeErrorState with
 * a retry (worksTick) BEFORE the picker, and the "no published
 * work" line stays gated on a proven (non-null) list.
 *
 * The FE suite runs in node (no DOM), so these tests pin the
 * machines in source.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./WinnersCirclePanel.tsx");
const seam = read("../../../lib/world/contests.ts");

const slice = (s: string, startMarker: string, endMarker: string) => {
  const a = s.indexOf(startMarker);
  const b = s.indexOf(endMarker, a);
  return s.slice(a, b);
};

describe("the my-works seam throws — the picker never sees a fake answer", () => {
  it("fetchMyContestWorks throws on a non-ok read", () => {
    const body = slice(seam, "export async function fetchMyContestWorks", "export async function hostContest");
    expect(body).toContain("/api/world/contests/my-works");
    expect(body).toContain("if (!res.ok) throw");
  });
});

describe("the picker load — failure is its own state, never an empty list", () => {
  it("the catch raises worksFailed; the list is written only from the proven answer", () => {
    const body = slice(src, "/* The member's own works, for the picker", "const myEntry = useMemo(");
    expect(body).toContain("const mine = await fetchMyContestWorks(token);");
    expect(body).toContain("setWorks(mine);");
    expect(body).toContain("setWorksFailed(false);");
    expect(body).toContain("if (!cancelled) setWorksFailed(true);");
    expect(body).not.toContain("setWorks([])");
    expect(body.indexOf("setWorks(mine);")).toBeGreaterThan(body.indexOf("await fetchMyContestWorks(token);"));
  });

  it("the entering branch renders the error state before the picker, with a retry", () => {
    const body = slice(src, "{/* Entering */}", "{/* Judging */}");
    expect(body).toContain("worksFailed ? (");
    expect(body).toContain('data-testid="world-contest-works-failed"');
    expect(body).toContain("NativeErrorState");
    expect(body).toContain('t("worldSocialDesk.winnersWorksErrorTitle")');
    expect(body).toContain('t("worldSocialDesk.winnersWorksErrorMessage")');
    expect(body).toContain("onRetry={() => setWorksTick((n) => n + 1)}");
    expect(body.indexOf("worksFailed ? (")).toBeLessThan(body.indexOf('data-testid="world-contest-work-picker"'));
  });

  it("the false empty is gone: 'no published work' stays behind the proven-list gate", () => {
    expect(src).toContain("works !== null && publishedWorks.length === 0 && (");
    expect(src).toContain('t("worldSocialDesk.winnersNoPublishedWork")');
  });

  it("the retry re-fires the read: worksTick is an effect dependency", () => {
    const body = slice(src, "/* The member's own works, for the picker", "const myEntry = useMemo(");
    expect(body).toContain("}, [isGuest, tick, worksTick]);");
  });
});
