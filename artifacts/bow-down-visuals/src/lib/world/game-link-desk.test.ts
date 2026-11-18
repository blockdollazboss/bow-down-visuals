/**
 * game-link-desk — the World game-link section's pure logic
 * (Stack 50 wave 2, item W2-15: Stack D Crownfall Run install
 * linking + Bucs receipts, in-World at the Arcade Cabinets).
 * Pins:
 * (a) the endpoints are the 2D surfaces' exact rails — redeem,
 *     my-links, the revoke builder, and the credit-history rail
 *     the receipt shelf rides;
 * (b) the code shaping and the refusal mapping are the 2D page's
 *     own (trim + upper-case; CODE_UNKNOWN / CODE_EXPIRED /
 *     CODE_USED → the page's exact catalog lines, anything else
 *     → the generic line);
 * (c) the my-links parse is honest: a payload with no links
 *     array is a failed read (null), never an invented "no
 *     installs"; malformed rows drop out;
 * (d) the receipt shelf reads ONLY the game's own ledger rows
 *     (tag "Crownfall Run"), by the credit-history page's signed
 *     rule (negative creditsUsed = a receipt credit back,
 *     positive = a shelf buy, zero = not a receipt), and the
 *     week's quest-pool credit counts only this quest week's
 *     receipt credits;
 * (e) source pins: the desk rides those rails, GamesPanels
 *     composes it at the Arcade Cabinets, the desk self-gates
 *     signed-out walkers, and it never touches the install-token
 *     balance door (no member rail exists for a pool remainder —
 *     the desk shows the member's own credits only).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { questWeekStartMs } from "./palace-calendar";
import {
  GAME_BUCS_LEDGER_TAG,
  GAME_LINK_REDEEM_ENDPOINT,
  GAME_LINKS_ENDPOINT,
  GAME_RECEIPTS_ENDPOINT,
  WEEKLY_QUEST_POOL_VB,
  gameLinkRevokeEndpoint,
  linkRedeemErrorKey,
  normalizeLinkCode,
  parseGameLinks,
  parseGameReceipts,
} from "./game-link-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/GameLinkDesk.tsx");
const gamesPanelsSource = read("../../components/world/native/GamesPanels.tsx");

describe("game-link-desk — the rails are the 2D surfaces' own", () => {
  it("endpoint constants are the exact paths", () => {
    expect(GAME_LINK_REDEEM_ENDPOINT).toBe("/api/game/link-redeem");
    expect(GAME_LINKS_ENDPOINT).toBe("/api/game/my-links");
    expect(GAME_RECEIPTS_ENDPOINT).toBe("/api/credits/history");
    expect(gameLinkRevokeEndpoint("link-1")).toBe("/api/game/my-links/link-1/revoke");
  });

  it("the mirrored server constants match the api's own", () => {
    expect(GAME_BUCS_LEDGER_TAG).toBe("Crownfall Run");
    expect(WEEKLY_QUEST_POOL_VB).toBe(300);
  });

  it("the component fetches redeem / my-links / revoke / history", () => {
    expect(deskSource).toContain("GAME_LINK_REDEEM_ENDPOINT");
    expect(deskSource).toContain("GAME_LINKS_ENDPOINT");
    expect(deskSource).toContain("gameLinkRevokeEndpoint(id)");
    expect(deskSource).toContain("GAME_RECEIPTS_ENDPOINT");
  });
});

describe("game-link-desk — the code and its honest refusals", () => {
  it("the code is trimmed and upper-cased, as the 2D page shapes it", () => {
    expect(normalizeLinkCode("  k7qx2mnp ")).toBe("K7QX2MNP");
    expect(normalizeLinkCode("")).toBe("");
  });

  it("server refusal codes map to the 2D page's exact lines", () => {
    expect(linkRedeemErrorKey("CODE_UNKNOWN")).toBe("gameLink.errorUnknown");
    expect(linkRedeemErrorKey("CODE_EXPIRED")).toBe("gameLink.errorExpired");
    expect(linkRedeemErrorKey("CODE_USED")).toBe("gameLink.errorUsed");
    expect(linkRedeemErrorKey("SOMETHING_ELSE")).toBe("gameLink.errorGeneric");
    expect(linkRedeemErrorKey(undefined)).toBe("gameLink.errorGeneric");
    expect(linkRedeemErrorKey(null)).toBe("gameLink.errorGeneric");
  });
});

describe("game-link-desk — linked installs parse honestly", () => {
  it("a well-formed payload narrows through", () => {
    const parsed = parseGameLinks({
      links: [
        {
          id: "l1",
          installId: "inst-1",
          createdAt: "2026-11-01T00:00:00.000Z",
          lastUsedAt: null,
          revokedAt: null,
          active: true,
        },
      ],
    });
    expect(parsed).toEqual([
      {
        id: "l1",
        installId: "inst-1",
        createdAt: "2026-11-01T00:00:00.000Z",
        lastUsedAt: null,
        revokedAt: null,
        active: true,
      },
    ]);
  });

  it("a payload with no links array is a failed read, not an empty shelf", () => {
    expect(parseGameLinks(null)).toBeNull();
    expect(parseGameLinks({})).toBeNull();
    expect(parseGameLinks({ links: "nope" })).toBeNull();
    expect(parseGameLinks([])).toBeNull();
  });

  it("malformed rows drop out instead of rendering as invented installs", () => {
    const parsed = parseGameLinks({
      links: [{ id: "l1" }, null, { id: "l2", installId: "i2", createdAt: "2026-11-02T00:00:00.000Z" }],
    });
    expect(parsed?.map((l) => l.id)).toEqual(["l2"]);
    expect(parsed?.[0]?.active).toBe(false);
  });
});

describe("game-link-desk — the receipt shelf and the week's quest-pool credit", () => {
  /* Wednesday Nov 18, 2026, noon UTC — the quest week started
     Monday Nov 16 (questWeekStartMs, the pool's own anchor). */
  const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);
  const inWeek = new Date(Date.UTC(2026, 10, 17, 9, 0, 0)).toISOString();
  const lastWeek = new Date(Date.UTC(2026, 10, 10, 9, 0, 0)).toISOString();

  it("only the game's rows appear, signed by the ledger rule", () => {
    const shelf = parseGameReceipts(
      {
        usage: [
          { id: "u1", action: "Crownfall Run", creditsUsed: -150, createdAt: inWeek },
          { id: "u2", action: "Crownfall Run", creditsUsed: 200, createdAt: inWeek },
          { id: "u3", action: "Song generation", creditsUsed: -999, createdAt: inWeek },
          { id: "u4", action: "Crownfall Run", creditsUsed: 0, createdAt: inWeek },
        ],
      },
      NOW,
    );
    expect(shelf?.receipts).toEqual([
      { id: "u1", kind: "earned", amountVb: 150, dateIso: inWeek },
      { id: "u2", kind: "spent", amountVb: 200, dateIso: inWeek },
    ]);
  });

  it("the week's credit counts only this quest week's receipt credits", () => {
    expect(questWeekStartMs(NOW)).toBe(Date.UTC(2026, 10, 16, 0, 0, 0));
    const shelf = parseGameReceipts(
      {
        usage: [
          { id: "u1", action: "Crownfall Run", creditsUsed: -150, createdAt: inWeek },
          { id: "u2", action: "Crownfall Run", creditsUsed: -500, createdAt: lastWeek },
          { id: "u3", action: "Crownfall Run", creditsUsed: 75, createdAt: inWeek },
        ],
      },
      NOW,
    );
    expect(shelf?.weekEarnedVb).toBe(150);
    expect(shelf?.receipts).toHaveLength(3);
  });

  it("a payload with no usage array is a failed read, not an empty shelf", () => {
    expect(parseGameReceipts(null, NOW)).toBeNull();
    expect(parseGameReceipts({}, NOW)).toBeNull();
    expect(parseGameReceipts({ usage: "nope" }, NOW)).toBeNull();
  });
});

describe("game-link-desk — placement and honesty", () => {
  it("GamesPanels composes the desk at the Arcade Cabinets", () => {
    expect(gamesPanelsSource).toContain('import { GameLinkDesk } from "./GameLinkDesk";');
    expect(gamesPanelsSource).toContain("<GameLinkDesk isLight={isLight} />");
    const cabinetsAt = gamesPanelsSource.indexOf('data-testid="world-arcade-lobby"');
    const deskAt = gamesPanelsSource.indexOf("<GameLinkDesk");
    expect(cabinetsAt).toBeGreaterThan(-1);
    expect(deskAt).toBeGreaterThan(cabinetsAt);
  });

  it("the desk self-gates signed-out walkers out", () => {
    expect(deskSource).toContain("if (!user) return null;");
  });

  it("the desk never reads the install-token balance door (no member rail for a pool remainder)", () => {
    /* The gap is documented in the desk's header comment, but no
       endpoint string literal for the balance door may exist —
       nothing fetches it. */
    expect(deskSource).not.toContain('"/api/game/balance"');
    expect(read("../../lib/world/game-link-desk.ts")).not.toContain('"/api/game/balance"');
    expect(deskSource).toContain('data-testid="world-game-link-pool-line"');
    expect(deskSource).toContain("gameLink.poolLine");
  });

  it("failed loads read as failures with a retry, never as empty states", () => {
    expect(deskSource).toContain('data-testid="world-game-link-installs-error"');
    expect(deskSource).toContain('data-testid="world-game-link-receipts-error"');
    expect(deskSource).toContain("gameLink.receiptsTitle");
    expect(deskSource).toContain("gameLink.worldBoardTitle");
  });
});
