import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/* ─── TeamDesk component contracts (stack1500 wave #4a) ─────────────
   Source-level pins for the Team native desk: it rides every rail
   through the seam (paths/parsers never hand-typed), the pool
   funding is the one spend and it rides the confirmed rail with
   the member's own amount as the override, every honest state the
   page has (tier gate, spending-unavailable, group-not-ready
   failure, out-of-Bucs) has its panel, errors only travel the
   shared plain-text rail, and the desk mounts in the My Studio
   board's stack. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const desk = read("../../components/world/native/TeamDesk.tsx");
const panel = read("../../components/world/StationPanel.tsx");

describe("TeamDesk rides the seam", () => {
  it("imports the seam's paths, builders, parsers and role rules", () => {
    for (const name of [
      "TEAMS_PATH",
      "teamDetailPath",
      "teamInvitePath",
      "teamFundPath",
      "teamSpendingPath",
      "teamGroupProfilePath",
      "parseTeamList",
      "parseTeamDetail",
      "parseSpending",
      "parseFundResult",
      "parseGroupOwn",
      "buildCreateTeamPayload",
      "buildInvitePayload",
      "buildFundPayload",
      "buildGroupProductPayload",
      "canChangeRoles",
      "canRemoveMember",
      "isTeamAdmin",
      "isTierGateError",
      "fundAmountFromInput",
      "inviteEmailValid",
      "VAULTS_PATH",
      "vaultSharePath",
      "buildVaultSharePayload",
      "parseOwnVaults",
      "parseVaultShareResult",
    ]) {
      expect(desk, name).toContain(name);
    }
    expect(desk).toContain('from "@/lib/world/team-desk"');
    expect(desk).toContain('from "@/lib/group-profile-view"');
  });

  it("never re-types a /api/teams path inline", () => {
    expect(desk).not.toMatch(/["'`]\/api\/teams/);
    expect(desk).not.toMatch(/["'`]\/api\/group-profiles/);
    // The public read rides the page lib's own fetcher (it owns the
    // public path + the typed 404), never a hand-typed URL here.
    expect(desk).toContain("fetchPublicGroupProfile(slug)");
  });
});

describe("the funding spend", () => {
  it("rides the confirmed rail with the member's own amount as the override", () => {
    expect(desk).toContain("confirmedFetch");
    expect(desk).toContain("overrideCost: amount");
    expect(desk).toContain('overrideFeature: t("wave9.teamDesk.teamPoolFundingFeature")');
  });

  it("out-of-Bucs is its own state naming the Visual Buc Packs desk", () => {
    expect(desk).toContain('data-testid="world-team-out-of-credits"');
    expect(desk).toContain('out_of_credits');
    // The line itself is catalog copy now (worldTeamLegal.teamOutOfCredits,
    // en verbatim in every catalog — pinned by team-legal-i18n.test).
    expect(desk).toContain('t("worldTeamLegal.teamOutOfCredits")');
  });
});

describe("honest states", () => {
  it("the tier gate renders instead of dying on the list 403", () => {
    expect(desk).toContain('data-testid="world-team-tier-gate"');
    expect(desk).toContain("TEAM_TIER_GATE_MESSAGE");
    expect(desk).toContain("isTierGateError");
  });

  it("participation: under ★4 the create card locks but invites stay reachable", () => {
    // Owner ruling Nov 4, 2026: ★4 gates CREATING only. The desk
    // drives the lock off the list rail's own canCreate flag — the
    // invites card renders in the same ready phase, above the lock.
    expect(desk).toContain("list.canCreate");
    expect(desk).toContain("renderGateCard(true)");
    expect(desk).toContain("accept the");
    expect(desk).toContain("invite and join at any rank");
    const invitesIdx = desk.indexOf('data-testid="world-team-invites"');
    const gateIdx = desk.indexOf("{!team ? (");
    expect(invitesIdx).toBeGreaterThan(-1);
    expect(gateIdx).toBeGreaterThan(invitesIdx);
  });

  it("the gate copy names the EARNING path — Shot Caller is a rank, never a plan for sale", () => {
    // The fabricated ladder price and the buy-your-way-there direction
    // are gone: no Shot Caller plan exists (ratified plans are Free /
    // Pro $12 / Elite $29) and rank is never purchasable.
    expect(desk).not.toContain("$199/mo");
    expect(desk).not.toContain("Plans live at the");
    expect(desk).not.toContain("Plans desk in the Treasury");
    // Both the tier card and the create card say how Shot Caller is got.
    // Join repoint (stack100 phase-2): since locale unit 46 the copy
    // renders through the catalog — the desk pins the keys, and the
    // earning-path words are pinned on the en values they resolve to
    // (the full verbatim text is pinned in team-legal-i18n).
    expect(desk).toContain('t("worldTeamLegal.teamTierGateNote")');
    expect(desk).toContain('t("worldTeamLegal.teamCreateHint")');
    const enTl = (JSON.parse(readFileSync(new URL("../../locales/en.json", import.meta.url), "utf8")) as Record<string, any>)
      .worldTeamLegal as Record<string, string>;
    expect(enTl.teamTierGateNote).toContain("earned");
    expect(enTl.teamTierGateNote).toContain("Creator Rank");
    expect(enTl.teamTierGateNote).toContain("300 points");
    expect(enTl.teamCreateHint).toContain("earned Creator Rank");
  });

  it("a failed spending read is its own card with a retry, never silent", () => {
    expect(desk).toContain('data-testid="world-team-spending-error"');
    expect(desk).toContain('t("worldTeamLegal.teamSpendingError")');
    expect(desk).toContain('data-testid="world-team-spending"');
  });

  it("a failed group read has its own retry panel", () => {
    expect(desk).toContain('data-testid="world-team-group-error"');
    expect(desk).toContain('data-testid="world-team-group"');
  });

  it("the public preview is honest when the page is not public", () => {
    expect(desk).toContain('data-testid="world-team-public-preview"');
    expect(desk).toContain('previewState === "missing"');
    expect(desk).toContain('t("worldTeamLegal.teamPreviewMissing")');
  });

  it("errors only travel the shared plain-text rail", () => {
    expect(desk).toContain("apiErrorMessage");
    expect(desk).toContain("plainErrorText");
    // The one raw-field read is the 402 classification flag, never a
    // rendered message (the MoviesDesk precedent); rendered errors
    // are the plain-text state only.
    expect(desk).not.toMatch(/\{data\.error\}/);
    expect(desk).not.toMatch(/\{res\.error\}/);
    expect(desk).not.toMatch(/err\.body/);
  });
});

describe("every station panel is present", () => {
  it("all sections carry their test ids", () => {
    for (const id of [
      'data-testid="world-team-desk"',
      'data-testid="world-team-create"',
      'data-testid="world-team-invites"',
      'data-testid="world-team-pool"',
      'data-testid="world-team-fund"',
      'data-testid="world-team-invite-form"',
      'data-testid="world-team-members"',
      'data-testid="world-team-group-product"',
      'data-testid="world-team-danger"',
      'data-testid="world-team-vaults"',
    ]) {
      expect(desk, id).toContain(id);
    }
  });

  it("the fallback toggle is a pressed-state button, and the vault note is retired for the working share toggle", () => {
    expect(desk).toContain('data-testid="world-team-fallback-toggle"');
    expect(desk).toContain("aria-pressed={team.allowPersonalFallback}");
    // stack100 wave 5, item 28: the "mark it shared from the Creator
    // Vault page" note is gone — the toggle itself is in the desk
    // (its full contract is pinned in team-vault-share-components).
    expect(desk).not.toContain("TEAM_SHARED_VAULTS_NOTE");
    expect(desk).toContain('data-testid="world-team-vault-share-toggle"');
  });

  it("destructive actions are two-tap confirms, never one-click", () => {
    // The tap-again labels are catalog copy now (worldTeamLegal).
    expect(desk).toContain('t("worldTeamLegal.teamTapLeave"');
    expect(desk).toContain('t("worldTeamLegal.teamTapDelete"');
    expect(desk).toContain('t("worldTeamLegal.teamTapRemove")');
  });

  it("there is no pull-up of the 2D /team page", () => {
    expect(desk).not.toContain('href="/team"');
    expect(desk).not.toContain('to="/team"');
    expect(desk).not.toContain("Open on the website");
  });
});

describe("StationPanel mount", () => {
  it("the desk is lazy-loaded and stacked in the My Studio board, after AcademyDesk", () => {
    expect(panel).toContain(
      'import("@/components/world/native/TeamDesk")',
    );
    const academyIdx = panel.indexOf("<AcademyDesk isLight={isLight} />");
    const teamIdx = panel.indexOf("<TeamDesk isLight={isLight} />");
    expect(teamIdx).toBeGreaterThan(academyIdx);
    expect(panel).toContain('station.id === "my-studio"');
  });
});
