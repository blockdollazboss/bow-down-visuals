/**
 * unlock-gates-world — the Unlock Gates creator panel, in-World
 * (Stack 50 Wave 6, item B6-04). On 2D the panel docks on the
 * Promote page (src/pages/promote.tsx): list my gates, create a
 * follow/share-to-unlock gate, turn one off — all on the free
 * /api/promote/unlock-gates rails. The World Promote Room carried
 * no gate management, so a World-first creator had to eject to
 * /promote for the whole tool. The fix is the B5-06 pattern: mount
 * the 2D panel whole in the Promote Room's stacked desks, beside
 * the promo surfaces. Pins:
 * (a) the host lazy-loads the real panel and stacks it inside the
 *     promote-room branch, after the Promote Desk itself;
 * (b) the mounted panel is the creator tool itself — the exact
 *     rails (list/create/delete + the profile-slug read for the
 *     share link), its honest load state (a failed load keeps
 *     gates null under an error + retry, never a fake "no gates
 *     yet"), and no charge anywhere (free rails, no CreditConfirm).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const panelSrc = read("../../components/world/StationPanel.tsx");
const gatesSrc = read("../../components/promote/UnlockGatesPanel.tsx");
const promotePageSrc = read("../../pages/promote.tsx");

describe("unlock gates in-World (B6-04) — the Promote page's panel, mounted whole", () => {
  it("the host lazy-loads the real UnlockGatesPanel", () => {
    expect(panelSrc).toContain(
      'const UnlockGatesPanel = lazy(() => import("@/components/promote/UnlockGatesPanel")',
    );
    expect(panelSrc).toContain("<UnlockGatesPanel />");
    expect(panelSrc).toContain('resetKey={`${station.id}:unlock-gates`}');
  });

  it("it stacks in the Promote Room beside the promo surfaces, under the Promote Desk", () => {
    const roomAt = panelSrc.indexOf('station.id === "promote-room"');
    const deskAt = panelSrc.indexOf("<PromoteDesk isLight={isLight}");
    const gatesAt = panelSrc.indexOf("<UnlockGatesPanel />");
    expect(roomAt).toBeGreaterThan(-1);
    expect(deskAt).toBeGreaterThan(roomAt);
    expect(gatesAt).toBeGreaterThan(deskAt);
  });

  it("the mounted panel is the same component the Promote page docks", () => {
    expect(promotePageSrc).toContain('import { UnlockGatesPanel } from "@/components/promote/UnlockGatesPanel";');
    expect(promotePageSrc).toContain("<UnlockGatesPanel />");
    expect(gatesSrc).toContain('translate("wave9.unlockGatesPanel.title")');
  });

  it("the panel rides the exact free rails — list, create, delete, profile read", () => {
    expect(gatesSrc).toContain('api(t, "GET", "/api/promote/unlock-gates", undefined, translate("wave9.unlockGatesPanel.somethingWentWrong"))');
    expect(gatesSrc).toContain('api(t, "POST", "/api/promote/unlock-gates"');
    expect(gatesSrc).toContain('api(t, "DELETE", `/api/promote/unlock-gates/${id}`, undefined, translate("wave9.unlockGatesPanel.somethingWentWrong"))');
    expect(gatesSrc).toContain('fetch("/api/creator-profiles/me"');
    /* Creating is free — the panel says so and charges nothing. */
    expect(gatesSrc).toContain('translate("wave9.unlockGatesPanel.createGate")');
    expect(gatesSrc).not.toContain("confirmedFetch");
    expect(gatesSrc).not.toContain("useConfirmedApi");
    expect(gatesSrc).not.toContain("CreditConfirm");
  });

  it("the panel keeps its honest load state in-World — failure never paints an empty gate list", () => {
    expect(gatesSrc).toContain("setLoadFailed(true)");
    expect(gatesSrc).toContain("setGates(null)");
    expect(gatesSrc).toContain('data-testid="btn-retry-gates"');
    expect(gatesSrc).toContain('translate("wave9.unlockGatesPanel.loadFailed")');
    /* The genuine empty line renders only behind a loaded list. */
    expect(gatesSrc).toContain("gates && gates.length === 0");
    expect(gatesSrc).toContain("No gates yet");
  });
});
