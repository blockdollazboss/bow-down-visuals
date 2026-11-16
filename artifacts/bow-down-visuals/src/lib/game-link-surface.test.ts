import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ROUTE_MATRIX } from "./public-routes";

/* ─── Game-link surface pins (Stack D) ──────────────────────────────
   The wiring the locale parity test can't see, pinned by source in
   the house pattern (node-env suite, no DOM harness):

   - /link-game is a real route inside the authed shell, behind
     ProtectedRoute (signed-out visitors get the sign-in door with
     the return-to), and the route matrix classifies it LOCKED —
     the access law's default-deny, deliberately classified.
   - The page redeems through POST /api/game/link-redeem and maps
     the server's refusal codes to their own honest states
     (unknown / expired / used / generic), with a success state
     that replaces the form.
   - The Settings card mounts behind its own error boundary next
     to connected accounts, reads GET /api/game/my-links, revokes
     through the per-install door, and carries the four honest
     load states (loading / failed-with-retry / empty / list) —
     a failed load never dresses up as an empty list. */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const appSource = read("../App.tsx");
const pageSource = read("../pages/link-game.tsx");
const settingsSource = read("../pages/settings.tsx");
const cardSource = read("../components/GameLinksSettings.tsx");

describe("game-link surface — routing and the access law", () => {
  it("App.tsx routes /link-game to the page behind ProtectedRoute", () => {
    expect(appSource).toContain('const LinkGame = lazyWithRetry(() => import("@/pages/link-game"));');
    expect(appSource).toContain('<Route path="/link-game"><ProtectedRoute><LinkGame /></ProtectedRoute></Route>');
  });

  it("the route matrix classifies /link-game as locked (never public)", () => {
    const entry = ROUTE_MATRIX.find((e) => e.path === "/link-game");
    expect(entry).toBeDefined();
    expect(entry!.disposition).toBe("locked");
  });
});

describe("game-link surface — the link page's states", () => {
  it("redeems through the redeem door and maps every refusal code to its state", () => {
    expect(pageSource).toContain('"/api/game/link-redeem"');
    for (const code of ["CODE_UNKNOWN", "CODE_EXPIRED", "CODE_USED"]) {
      expect(pageSource, code).toContain(code);
    }
    for (const key of ["errorUnknown", "errorExpired", "errorUsed", "errorGeneric", "errorEmpty"]) {
      expect(pageSource, key).toContain(`gameLink.${key}`);
    }
  });

  it("carries the form, the busy state, and the success state that replaces it", () => {
    expect(pageSource).toContain('data-testid="link-game-code-input"');
    expect(pageSource).toContain('data-testid="link-game-submit"');
    expect(pageSource).toContain('data-testid="link-game-success"');
    expect(pageSource).toContain("gameLink.linkingButton");
    expect(pageSource).toContain("gameLink.successBody");
  });
});

describe("game-link surface — the Settings installs card", () => {
  it("mounts behind its own boundary beside connected accounts", () => {
    expect(settingsSource).toContain('import { GameLinksSettings } from "@/components/GameLinksSettings";');
    expect(settingsSource).toContain('<SettingsCardBoundary name="game-links">');
    expect(settingsSource.indexOf('name="game-links"')).toBeGreaterThan(
      settingsSource.indexOf('name="connected-accounts"'),
    );
  });

  it("reads the member's links and revokes through the per-install door", () => {
    expect(cardSource).toContain('"/api/game/my-links"');
    expect(cardSource).toContain("/api/game/my-links/${id}/revoke");
  });

  it("carries the four honest load states — loading, failed-with-retry, empty, list", () => {
    expect(cardSource).toContain('data-testid="game-links-loading"');
    expect(cardSource).toContain('data-testid="game-links-error"');
    expect(cardSource).toContain('data-testid="game-links-empty"');
    expect(cardSource).toContain('data-testid="game-link-row"');
    expect(cardSource).toContain("gameLink.retryButton");
  });
});
