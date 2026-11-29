/**
 * Source-contract pins for Stack 50 Wave 9 Lane B2 (World parity
 * docks): the seven 2D sub-features that never crossed over are
 * mounted in-World, whole where the 2D surface is a self-contained
 * component, and every charge rides the components' own
 * confirmedFetch — the same CreditConfirm treatment as 2D. If a
 * future edit unmounts a dock or swaps in a raw fetch, this file
 * turns red before the World drifts from the pages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FE = join(__dirname, "..", "..", "..");

function read(rel: string): string {
  return readFileSync(join(FE, rel), "utf8");
}

const releaseDesk = read("components/world/native/ReleaseDesk.tsx");

describe("W9-B07 — Distribute release-detail legacy panels docked in the World Release desk detail", () => {
  it("mounts all four legacy panels whole against the selected release", () => {
    expect(releaseDesk).toContain(
      'import {\n  ChangeRequestsPanel,\n  LandingContentPanel,\n  LyricsPackagePanel,\n  SplitStatementsPanel,\n} from "@/components/distribute/DistributionLegacyPanels";',
    );
    expect(releaseDesk).toContain('data-testid="world-release-legacy-landing"');
    expect(releaseDesk).toContain("<LandingContentPanel releaseId={selected.id} />");
    expect(releaseDesk).toContain('data-testid="world-release-legacy-lyrics"');
    expect(releaseDesk).toContain("<LyricsPackagePanel releaseId={selected.id} />");
    expect(releaseDesk).toContain('data-testid="world-release-legacy-change-requests"');
    expect(releaseDesk).toContain("<ChangeRequestsPanel releaseId={selected.id} />");
    expect(releaseDesk).toContain('data-testid="world-release-legacy-split-statements"');
    expect(releaseDesk).toContain("<SplitStatementsPanel />");
  });

  it("the panels' own free rails ride inside the component (never forked)", () => {
    const panels = read("components/distribute/DistributionLegacyPanels.tsx");
    expect(panels).toContain("/api/distribution/releases/${releaseId}/landing-content");
    expect(panels).toContain("/api/distribution/releases/${releaseId}/lyrics-package");
    expect(panels).toContain("/api/distribution/releases/${releaseId}/change-requests");
    expect(panels).toContain("/api/distribution/splits/statements");
  });

  it("split statements are not claimed as the earnings statements", () => {
    expect(releaseDesk).toContain("NOT the EarningsBoard's");
    expect(releaseDesk).not.toContain("earnings statements are covered");
  });
});
