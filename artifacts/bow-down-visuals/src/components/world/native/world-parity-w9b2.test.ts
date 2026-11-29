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
      'import {\n  ChangeRequestsPanel,\n  DeliverySubmissionsPanel,\n  DistributionConnectionPanel,\n  LandingContentPanel,\n  LyricsPackagePanel,\n  RosterPanel,\n  SplitStatementsPanel,\n} from "@/components/distribute/DistributionLegacyPanels";',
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

describe("W9-B08 — Distribute Roster + Too Lost connection/delivery docked in the World Release desk", () => {
  it("mounts all three panels whole at desk level (not inside one release)", () => {
    expect(releaseDesk).toContain('data-testid="world-release-distribution-connection"');
    expect(releaseDesk).toContain('data-testid="world-release-roster"');
    expect(releaseDesk).toContain("<RosterPanel />");
    expect(releaseDesk).toContain('data-testid="world-release-toolost-connection"');
    expect(releaseDesk).toContain("<DistributionConnectionPanel />");
    expect(releaseDesk).toContain('data-testid="world-release-delivery-submissions"');
    expect(releaseDesk).toContain("<DeliverySubmissionsPanel />");
  });

  it("the roster + connection + delivery rails ride inside the component (never forked)", () => {
    const panels = read("components/distribute/DistributionLegacyPanels.tsx");
    expect(panels).toContain("/api/distribution/roster/invite");
    expect(panels).toContain("/api/distribution/toolost/status");
    expect(panels).toContain("/api/distribution/toolost/submissions");
    expect(panels).toContain("/api/distribution/toolost/releases/${releaseId}/submit");
  });
});

const accountSettingsDesk = read("components/world/native/AccountSettingsDesk.tsx");

describe("W9-B10 — Passkey Manager docked in the World Account Settings desk", () => {
  it("mounts the 2D manager whole beside the change-email door", () => {
    expect(accountSettingsDesk).toContain(
      'import { PasskeyManager } from "@/components/Passkey";',
    );
    expect(accountSettingsDesk).toContain('data-testid="world-settings-passkeys"');
    expect(accountSettingsDesk).toContain("<PasskeyManager />");
  });

  it("the manager's own rails ride inside the component (never forked)", () => {
    const passkey = read("components/Passkey.tsx");
    expect(passkey).toContain("/api/auth/webauthn/credentials");
    expect(passkey).toContain("/api/auth/webauthn/register-options");
    expect(passkey).toContain("/api/auth/webauthn/register-verify");
  });
});

const identitySetsDesk = read("components/world/native/IdentitySetsDesk.tsx");

describe("W9-B09 — Artist Vault media half docked in the World Identity Sets desk", () => {
  it("lazy-mounts both 2D media sections whole on the selected character", () => {
    expect(identitySetsDesk).toContain(
      'import("@/pages/artist-vault").then((m) => ({ default: m.LockedVoiceSection }))',
    );
    expect(identitySetsDesk).toContain(
      'import("@/pages/artist-vault").then((m) => ({ default: m.ReferenceVideoSection }))',
    );
    expect(identitySetsDesk).toContain('data-testid="world-identity-sets-media"');
    expect(identitySetsDesk).toContain('data-testid="world-identity-sets-voice"');
    expect(identitySetsDesk).toContain('data-testid="world-identity-sets-reference-video"');
    expect(identitySetsDesk).toContain("<LockedVoiceSection");
    expect(identitySetsDesk).toContain("<ReferenceVideoSection");
    expect(identitySetsDesk).toContain("vault={mediaTarget}");
  });

  it("mounts the media half on the member's OWN character only (the rails are owner-scoped)", () => {
    expect(identitySetsDesk).toContain("selected.isOwn && mediaTarget");
  });

  it("builds the media target from the vault list rows (the picker row is too slim)", () => {
    expect(identitySetsDesk).toContain("mediaTargetsOfPayload(data)");
    expect(identitySetsDesk).toContain("mediaTargetOfRow");
    expect(identitySetsDesk).toContain('reference_image_url');
    expect(identitySetsDesk).toContain("voice_preview_url");
  });

  it("the four paid rails ride the sections' own confirmedFetch at the registry price", () => {
    const vault = read("pages/artist-vault.tsx");
    expect(vault).toContain("confirmedFetch(`/api/artist-vaults/${vault.id}/voice/clone`");
    expect(vault).toContain("confirmedFetch(`/api/artist-vaults/${vault.id}/voice/from-song`");
    expect(vault).toContain("confirmedFetch(`/api/artist-vaults/${vault.id}/reference-video`");
    expect(vault).toContain("confirmedFetch(`/api/artist-vaults/${vault.id}/reference-video/loop`");
    expect(vault).toContain('getCreditCost("/api/artist-vaults/:id/voice/clone")');
    expect(vault).toContain('getCreditCost("/api/artist-vaults/:id/voice/from-song")');
    expect(vault).toContain('getCreditCost("/api/artist-vaults/:id/reference-video")');
    expect(vault).toContain('getCreditCost("/api/artist-vaults/:id/reference-video/loop")');
    const costs = read("lib/credit-costs.ts");
    expect(costs).toContain("/api/artist-vaults/:id/reference-video");
    expect(costs).toContain("/api/artist-vaults/:id/reference-video/loop");
    expect(costs).toContain("/api/artist-vaults/:id/voice/clone");
    expect(costs).toContain("/api/artist-vaults/:id/voice/from-song");
  });

  it("the sections are exported from the vault page with the minimal media target", () => {
    const vault = read("pages/artist-vault.tsx");
    expect(vault).toContain("export function LockedVoiceSection");
    expect(vault).toContain("export function ReferenceVideoSection");
    expect(vault).toContain("export interface ArtistVaultMediaTarget");
  });
});
