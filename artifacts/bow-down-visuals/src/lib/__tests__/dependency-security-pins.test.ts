import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Dependency security pins (Stack 400 census C, items C-18…C-23).
 *
 * The daily dependency audit scored the WRONG lockfile for weeks (census
 * C-31): it read the stale main worktree and reported the dompurify
 * critical as open against a branch where it was already fixed — while
 * genuinely open patch bumps sat misstated in the same report. These pins
 * hold the shipped tree's security floor in the committed files
 * themselves, so a silent downgrade of any of these packages fails the
 * suite instead of shipping.
 *
 * C-18 is a verification, not a bump: dompurify enters only as jspdf's
 * optionalDependency, the workspace override pins 3.4.17, and the
 * committed lockfile resolves exactly that (3.4.17 clears all 5 audit
 * advisories, incl. critical GHSA-cg2g-xh64-v4q7). The vulnerable 3.4.13
 * existed only in the stale worktree install. Full record:
 * docs/dependency-decisions.md (which also records the C-24 exclusions —
 * glob / minimatch — whose only fixes are breaking majors, deliberately
 * not taken there).
 *
 * C-24 (@simplewebauthn/server) was an exclusion of that same kind until
 * the owner-approved final stack (2026-11-17, lane 08) took the major on
 * purpose: 12.0.0 → ^13.3.2 (resolves 13.3.3), clearing
 * GHSA-6hxq-p678-4hr2. The pin below holds the floor so the passkey
 * library can never silently slide back to the vulnerable 12.x line.
 *
 * Pre-launch fix stack (2026-12-06, audit Item 12): cross-spawn is
 * pinned to 7.1.2 — the one version clearing BOTH GHSA-ghv9-86vm-4v8m
 * (fixed 7.1.2) and GHSA-w3gc-668g-rf8f (fixed 7.1.1); the certified
 * pricing branch's 7.1.0 override must never win a join — and minimatch
 * is raised to 11.0.10 (GHSA-3924-r96c-gp9w). i18next is the C-25
 * acceptance: GHSA-6jcc-5g8w-32mx is fixed only in the 26.x major, and
 * the only inputs reaching i18next are the app's own static locale
 * catalogs (src/lib/i18n.ts → src/locales/*.json), so the 25.x line is
 * held deliberately — the pin asserts it stays at 25.10.10 and that no
 * 26.x resolution sneaks in ahead of the planned major-upgrade lane.
 * Full record: docs/dependency-decisions.md §C-25.
 */
const workspaceYaml = readFileSync(
  new URL("../../../../../pnpm-workspace.yaml", import.meta.url),
  "utf8",
);
const lockfile = readFileSync(
  new URL("../../../../../pnpm-lock.yaml", import.meta.url),
  "utf8",
);
const fePackageJson = readFileSync(
  new URL("../../../package.json", import.meta.url),
  "utf8",
);
const apiPackageJson = readFileSync(
  new URL("../../../../api-server/package.json", import.meta.url),
  "utf8",
);

describe("dependency security pins (census C-18…C-25)", () => {
  it("C-18: dompurify stays pinned to the advisory-clearing 3.5.0", () => {
    expect(workspaceYaml).toContain("dompurify: 3.5.0");
    expect(lockfile).toContain("dompurify@3.5.0:");
    // The vulnerable line the stale-basis audit kept reporting.
    expect(lockfile).not.toContain("dompurify@3.4.13");
  });

  it("C-19: fast-uri override is raised to 3.1.9 and resolves there", () => {
    expect(workspaceYaml).toContain("fast-uri: 3.1.9");
    expect(lockfile).toContain("fast-uri@3.1.9:");
    expect(lockfile).not.toContain("fast-uri@3.1.7");
  });

  it("C-20: the vitest family is pinned at 5.0.3 in both artifacts", () => {
    expect(fePackageJson).toContain('"vitest": "5.0.3"');
    expect(apiPackageJson).toContain('"vitest": "5.0.3"');
    expect(lockfile).toContain("vitest@5.0.3");
    expect(lockfile).toContain("'@vitest/mocker@5.0.3'");
    expect(lockfile).not.toContain("vitest@5.0.1");
    expect(lockfile).not.toContain("@vitest/mocker@5.0.1");
  });

  it("C-21: ip-address override pins 10.7.4 and resolves there", () => {
    expect(workspaceYaml).toContain("ip-address: 10.7.4");
    expect(lockfile).toContain("ip-address@10.7.4:");
    expect(lockfile).not.toContain("ip-address@10.7.2");
  });

  it("C-22: postcss-selector-parser override pins 6.1.5 and resolves there", () => {
    expect(workspaceYaml).toContain("postcss-selector-parser: 6.1.5");
    expect(lockfile).toContain("postcss-selector-parser@6.1.5:");
    expect(lockfile).not.toContain("postcss-selector-parser@6.0.10");
  });

  it("C-23: qs override is raised to 6.16.1 and resolves there", () => {
    expect(workspaceYaml).toContain("qs: 6.16.1");
    expect(lockfile).toContain("qs@6.16.1:");
    expect(lockfile).not.toContain("qs@6.16.0");
  });

  it("C-24: @simplewebauthn/server is on the v13 line at/above the GHSA-6hxq-p678-4hr2 fix (13.3.2)", () => {
    expect(apiPackageJson).toContain('"@simplewebauthn/server": "^13.3.2"');
    expect(lockfile).toContain("'@simplewebauthn/server@13.3.3':");
    // The vulnerable 12.x line and its retired types package stay gone.
    expect(lockfile).not.toContain("@simplewebauthn/server@12.0.0");
    expect(lockfile).not.toContain("@simplewebauthn/types");
    expect(apiPackageJson).not.toContain('"@simplewebauthn/server": "^12');
  });

  it("Item 12: cross-spawn override pins 7.1.2 and resolves there (clears GHSA-ghv9-86vm-4v8m + GHSA-w3gc-668g-rf8f)", () => {
    expect(workspaceYaml).toContain("cross-spawn: 7.1.2");
    expect(lockfile).toContain("cross-spawn@7.1.2:");
    expect(lockfile).not.toContain("cross-spawn@7.0.6");
    // JOIN NOTE: the certified pricing branch carries a cross-spawn
    // 7.1.0 override — at train join, this stack's 7.1.2 must win.
    expect(workspaceYaml).not.toContain("cross-spawn: 7.1.0");
    expect(lockfile).not.toContain("cross-spawn@7.1.0");
  });

  it("Item 12: minimatch override pins 11.0.10 and resolves there (GHSA-3924-r96c-gp9w)", () => {
    expect(workspaceYaml).toContain("minimatch: 11.0.10");
    expect(lockfile).toContain("minimatch@11.0.10:");
    expect(lockfile).not.toContain("minimatch@11.0.8");
  });

  it("C-25: i18next stays on the accepted 25.x line at 25.10.10 (GHSA-6jcc-5g8w-32mx accepted; docs/dependency-decisions.md §C-25)", () => {
    expect(fePackageJson).toContain('"i18next": "^25.4.0"');
    expect(lockfile).toContain("i18next@25.10.10:");
    // No unplanned major jump: the 26.x fix line is taken only by a
    // planned major-upgrade lane, never silently.
    expect(lockfile).not.toContain("i18next@26.");
  });
});
