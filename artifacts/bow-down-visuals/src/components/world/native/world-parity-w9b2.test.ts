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

const collabsDesk = read("components/world/native/CollabsDesk.tsx");

describe("W9-B12 — Co-posts + co-releases docked in the World Collabs desk", () => {
  it("mounts both 2D payoff panels whole in a dark-ground payoff block", () => {
    expect(collabsDesk).toContain('import { CoPostsPanel, type CoPostPartner } from "@/components/collabs/CoPostsPanel";');
    expect(collabsDesk).toContain('import { CoReleasesPanel } from "@/components/collabs/CoReleasesPanel";');
    expect(collabsDesk).toContain('data-testid="world-collabs-payoff"');
    expect(collabsDesk).toContain('data-testid="world-collabs-co-posts"');
    expect(collabsDesk).toContain('data-testid="world-collabs-co-releases"');
    expect(collabsDesk).toContain("<CoPostsPanel authed={coAuthed} partners={coPostPartners} preselectUserId={null} />");
    expect(collabsDesk).toContain("<CoReleasesPanel authed={coAuthed} partners={coPostPartners} preselectUserId={null} />");
  });

  it("builds the partner list the way the 2D Collabs page does (accepted first, then browsable creators)", () => {
    expect(collabsDesk).toContain("const coPostPartners: CoPostPartner[]");
    expect(collabsDesk).toContain('r.status === "accepted"');
    expect(collabsDesk).toContain("collabRequestId: r.id");
    expect(collabsDesk).toContain("!p.isOwn && !byUser.has(p.userId)");
  });

  it("hands the panels their own authed fetch (bearer token, JSON in and out)", () => {
    expect(collabsDesk).toContain("const coAuthed = async (path: string");
    expect(collabsDesk).toContain('"Content-Type": "application/json"');
    expect(collabsDesk).toContain("...(await authHeaders())");
  });

  it("the panels' own rails ride inside them (no desk-level charge path)", () => {
    const coPosts = read("components/collabs/CoPostsPanel.tsx");
    expect(coPosts).toContain("CO_POSTS_MINE_PATH");
    expect(coPosts).toContain("CO_POSTS_PATH");
    expect(coPosts).toContain("coPostActionPath");
    const coReleases = read("components/collabs/CoReleasesPanel.tsx");
    expect(coReleases).toContain("CO_RELEASES_MINE_PATH");
    expect(coReleases).toContain("CO_RELEASES_PATH");
    expect(coReleases).toContain("coReleaseActionPath");
    expect(coReleases).toContain("coReleaseAttributionPath");
    expect(coReleases).toContain('"/api/distribution/releases"');
    expect(coReleases).toContain("/api/storefront/products?profileId=");
  });

  it("the consent copy stays the lib constant (keyed only through defaultValue)", () => {
    const coPosts = read("components/collabs/CoPostsPanel.tsx");
    expect(coPosts).toContain('t("coPosts.consentBothApprove", { defaultValue: CO_POST_CONSENT_COPY.bothApprove })');
    expect(coPosts).toContain('t("coPosts.consentWithdraw", { defaultValue: CO_POST_CONSENT_COPY.withdraw })');
    const coReleases = read("components/collabs/CoReleasesPanel.tsx");
    expect(coReleases).toContain('t("coReleases.consentBothApproveSplit", { defaultValue: CO_RELEASE_CONSENT_COPY.bothApproveSplit })');
    expect(coReleases).toContain('t("coReleases.consentFeeOutsideSplit", { defaultValue: CO_RELEASE_CONSENT_COPY.feeOutsideSplit })');
    expect(coReleases).toContain('t("coReleases.consentLockedAtPublish", { defaultValue: CO_RELEASE_CONSENT_COPY.lockedAtPublish })');
  });
});

const socialWave2 = read("components/world/native/SocialWave2.tsx");

describe("W9-B17 — the template studio docked in the World My Profile desk", () => {
  it("mounts the 2D profile-setup stack whole, in its 2D relative order, beside the layout editor", () => {
    expect(socialWave2).toContain('import RoyalCourtPicker from "@/components/artist/RoyalCourtPicker";');
    expect(socialWave2).toContain('import ProfileTemplateStudio from "@/components/artist/ProfileTemplateStudio";');
    expect(socialWave2).toContain('import SupporterBoardControls from "@/components/artist/SupporterBoardControls";');
    expect(socialWave2).toContain('data-testid="world-my-profile-setup"');
    expect(socialWave2).toContain('data-testid="world-my-profile-royal-court"');
    expect(socialWave2).toContain('data-testid="world-my-profile-template-studio"');
    expect(socialWave2).toContain('data-testid="world-my-profile-supporter-board"');
    expect(socialWave2).toContain("<RoyalCourtPicker />");
    expect(socialWave2).toContain("<ProfileTemplateStudio />");
    expect(socialWave2).toContain("<SupporterBoardControls />");
    const court = socialWave2.indexOf("<RoyalCourtPicker />");
    const studio = socialWave2.indexOf("<ProfileTemplateStudio />");
    const board = socialWave2.indexOf("<SupporterBoardControls />");
    const layout = socialWave2.indexOf("<LayoutEditor isLight={isLight} authHeaders={authHeaders} />");
    expect(court).toBeGreaterThan(-1);
    expect(studio).toBeGreaterThan(court);
    expect(board).toBeGreaterThan(studio);
    expect(layout).toBeGreaterThan(board);
  });

  it("the studio's six-template shelf + draft/approve gate ride inside it", () => {
    const studio = read("components/artist/ProfileTemplateStudio.tsx");
    expect(studio).toContain("templateShelfOrder");
    expect(studio).toContain("pickTemplateDraft");
    expect(studio).toContain("approveTemplateDraft");
    expect(studio).toContain("discardTemplateDraft");
    expect(studio).toContain("runAiDesigner");
    expect(studio).toContain('data-testid="template-approve"');
    expect(studio).toContain('data-testid="template-draft-panel"');
  });
});

describe("W9-B18 — the court picker + supporter board controls docked in the World My Profile desk", () => {
  it("the court picker (max 8, ranked) and the board controls (on/off + perks) ride inside them", () => {
    const court = read("components/artist/RoyalCourtPicker.tsx");
    expect(court).toContain("MAX_COURT_MEMBERS");
    expect(court).toContain("saveMyCourt");
    expect(court).toContain("fetchCourtCandidates");
    expect(court).toContain('data-testid="front-row-picker"');
    const board = read("components/artist/SupporterBoardControls.tsx");
    expect(board).toContain("fetchMySupporterSettings");
    expect(board).toContain("saveMySupporterSettings");
    expect(board).toContain("PERKS_MAX");
    expect(board).toContain('data-testid="supporter-board-controls"');
    expect(board).toContain('t("supporterBoardControls.perksHeading", { defaultValue: SUPPORTER_BOARD_COPY.perksHeading })');
  });
});
