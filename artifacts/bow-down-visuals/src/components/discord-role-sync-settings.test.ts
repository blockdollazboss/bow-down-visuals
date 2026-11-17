/**
 * DiscordRoleSyncSettings (Stack 20 item 2) — honest states, pinned
 * in source (the FE suite runs in node, no DOM).
 *
 * - THE LOAD has three honest outcomes in order: the 503
 *   "isn't switched on yet" state, the load-error card with a retry
 *   wired to the real loader (a failed RE-load keeps the proven
 *   state via loadedRef), then the card itself.
 * - THE LINK states are the server's own: none → ID form, pending →
 *   code form (with the dm_sent failure told plainly), linked → the
 *   recorded last-sync status chip, never a claimed success. The
 *   start button is disabled while the bot is not connected.
 * - THE MAPPING half saves per tier through the real endpoint,
 *   clears with an explicit null, and disables saving while no
 *   guild is known (roles need a server).
 * - ALL user copy goes through the discordRoles i18n namespace.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const src = read("./DiscordRoleSyncSettings.tsx");

describe("the load: unavailable, error, card — in that order", () => {
  it("a 503 lands on the plainly-unavailable state", () => {
    expect(src).toContain("if (linkRes.status === 503 || mapRes.status === 503) {");
    expect(src).toContain("setUnavailable(true);");
    expect(src).toContain('data-testid="discord-roles-unavailable"');
    expect(src).toContain('t("discordRoles.unavailableBody")');
  });
  it("a failed first load errors honestly; a failed re-load keeps the proven state", () => {
    expect(src).toContain("if (!loadedRef.current) setLoadError(true);");
    expect(src).toContain('data-testid="discord-roles-load-error"');
    expect(src).toContain("onClick={() => void load()}");
  });
  it("both endpoints load together", () => {
    expect(src).toContain('fetch("/api/discord-roles/link"');
    expect(src).toContain('fetch("/api/discord-roles/mappings"');
  });
});

describe("the link states are the server's own", () => {
  it("renders linked, pending and form states from link.state", () => {
    expect(src).toContain('data-testid="discord-link-linked"');
    expect(src).toContain('data-testid="discord-link-pending"');
    expect(src).toContain('data-testid="discord-link-form"');
    expect(src).toContain('link.state === "linked"');
    expect(src).toContain('link.state === "pending"');
  });
  it("the linked state shows the RECORDED sync status, with the failure error when failed", () => {
    expect(src).toContain("syncChip(link.last_sync_status)");
    expect(src).toContain('link.last_sync_status === "failed" && link.last_sync_error');
  });
  it("a refused DM is told plainly in the pending state", () => {
    expect(src).toContain("setDmFailed(data.dm_sent === false);");
    expect(src).toContain('t("discordRoles.dmFailedBody")');
  });
  it("the bot-not-connected note shows and the start button is disabled without a bot", () => {
    expect(src).toContain('data-testid="discord-roles-not-connected"');
    expect(src).toContain("disabled={busy || !discordId.trim() || !link.bot_connected}");
  });
  it("unlink goes through the real DELETE endpoint", () => {
    expect(src).toContain('fetch("/api/discord-roles/link", {');
    expect(src).toContain('method: "DELETE"');
  });
});

describe("the creator mapping half", () => {
  it("saves per tier through the real PUT endpoint and clears with explicit null", () => {
    expect(src).toContain("fetch(`/api/discord-roles/mappings/${tierId}`");
    expect(src).toContain('method: "PUT"');
    expect(src).toContain("saveMapping(tier.tier_id, null)");
  });
  it("saving is disabled while no guild is known", () => {
    expect(src).toContain("disabled={savingTier === tier.tier_id || !mappings.guild_id}");
    expect(src).toContain('t("discordRoles.guildMissing")');
  });
  it("an empty tier list says so honestly", () => {
    expect(src).toContain('t("discordRoles.noTiers")');
  });
});

describe("copy discipline", () => {
  it("every visible string goes through the discordRoles namespace", () => {
    const tCalls = src.match(/t\("discordRoles\.[a-zA-Z]+"\)/g) ?? [];
    expect(tCalls.length).toBeGreaterThanOrEqual(25);
  });
  it("the card charges nothing and says nothing about credits", () => {
    expect(src).not.toContain("Visual Bucs");
    expect(src).not.toContain("credits");
  });
});
