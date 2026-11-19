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
 *     positive = a shelf buy, zero = not a receipt);
 * (e) the pool view (Stack 50 wave 3, B-01) parses strictly off
 *     the member rail GET /api/game/my-pool: a remainder that is
 *     not exactly cap − spent, a missing amount, or a malformed
 *     weekStart is a failed read (null), never a rendered number;
 * (f) the week's own credit is framed on the SERVER's week: the
 *     weekStart from the pool response, receipt days read on the
 *     New York calendar — a receipt settled Sunday evening in
 *     New York (already Monday in UTC) belongs to the week that
 *     is ending in New York, where the old Monday-UTC mirror
 *     counted it into the new week;
 * (g) source pins: the desk rides those rails, GamesPanels
 *     composes it at the Arcade Cabinets, the desk self-gates
 *     signed-out walkers, it reads the pool ONLY through the
 *     member rail (never the install-token balance door), and no
 *     Monday-UTC week anchor survives in the desk or its seam.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  GAME_BUCS_LEDGER_TAG,
  GAME_LINK_REDEEM_ENDPOINT,
  GAME_LINKS_ENDPOINT,
  GAME_POOL_ENDPOINT,
  GAME_RECEIPTS_ENDPOINT,
  WEEKLY_QUEST_POOL_VB,
  gameLinkRevokeEndpoint,
  linkRedeemErrorKey,
  normalizeLinkCode,
  nyDayKey,
  parseGameLinks,
  parseGamePool,
  parseGameReceipts,
  questWeekEarnedVb,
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
    expect(GAME_POOL_ENDPOINT).toBe("/api/game/my-pool");
    expect(gameLinkRevokeEndpoint("link-1")).toBe("/api/game/my-links/link-1/revoke");
  });

  it("the mirrored server constants match the api's own", () => {
    expect(GAME_BUCS_LEDGER_TAG).toBe("Crownfall Run");
    expect(WEEKLY_QUEST_POOL_VB).toBe(300);
  });

  it("the component fetches redeem / my-links / revoke / history / my-pool", () => {
    expect(deskSource).toContain("GAME_LINK_REDEEM_ENDPOINT");
    expect(deskSource).toContain("GAME_LINKS_ENDPOINT");
    expect(deskSource).toContain("gameLinkRevokeEndpoint(id)");
    expect(deskSource).toContain("GAME_RECEIPTS_ENDPOINT");
    expect(deskSource).toContain("GAME_POOL_ENDPOINT");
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

describe("game-link-desk — the receipt shelf", () => {
  const inWeek = new Date(Date.UTC(2026, 10, 17, 9, 0, 0)).toISOString();

  it("only the game's rows appear, signed by the ledger rule", () => {
    const shelf = parseGameReceipts({
      usage: [
        { id: "u1", action: "Crownfall Run", creditsUsed: -150, createdAt: inWeek },
        { id: "u2", action: "Crownfall Run", creditsUsed: 200, createdAt: inWeek },
        { id: "u3", action: "Song generation", creditsUsed: -999, createdAt: inWeek },
        { id: "u4", action: "Crownfall Run", creditsUsed: 0, createdAt: inWeek },
      ],
    });
    expect(shelf?.receipts).toEqual([
      { id: "u1", kind: "earned", amountVb: 150, dateIso: inWeek },
      { id: "u2", kind: "spent", amountVb: 200, dateIso: inWeek },
    ]);
  });

  it("a payload with no usage array is a failed read, not an empty shelf", () => {
    expect(parseGameReceipts(null)).toBeNull();
    expect(parseGameReceipts({})).toBeNull();
    expect(parseGameReceipts({ usage: "nope" })).toBeNull();
  });
});

describe("game-link-desk — the pool view on the member rail (B-01)", () => {
  it("a well-formed my-pool payload narrows through, remainder = cap − spent", () => {
    expect(parseGamePool({ capVb: 300, spentVb: 180, remainingVb: 120, weekStart: "2026-11-16" })).toEqual({
      capVb: 300,
      spentVb: 180,
      remainingVb: 120,
      weekStart: "2026-11-16",
    });
    expect(parseGamePool({ capVb: 300, spentVb: 0, remainingVb: 300, weekStart: "2026-11-16" })?.remainingVb).toBe(300);
    expect(parseGamePool({ capVb: 300, spentVb: 345, remainingVb: 0, weekStart: "2026-11-16" })?.remainingVb).toBe(0);
  });

  it("a remainder that is not cap − spent is a failed read, never a rendered number", () => {
    expect(parseGamePool({ capVb: 300, spentVb: 180, remainingVb: 999, weekStart: "2026-11-16" })).toBeNull();
    expect(parseGamePool({ capVb: 300, spentVb: 180, remainingVb: 119, weekStart: "2026-11-16" })).toBeNull();
  });

  it("missing, negative, or non-numeric amounts are a failed read", () => {
    expect(parseGamePool(null)).toBeNull();
    expect(parseGamePool({})).toBeNull();
    expect(parseGamePool({ capVb: 300, spentVb: 180, weekStart: "2026-11-16" })).toBeNull();
    expect(parseGamePool({ capVb: 300, spentVb: -5, remainingVb: 300, weekStart: "2026-11-16" })).toBeNull();
    expect(parseGamePool({ capVb: "300", spentVb: 180, remainingVb: 120, weekStart: "2026-11-16" })).toBeNull();
    expect(parseGamePool([])).toBeNull();
  });

  it("a malformed weekStart is a failed read — the week is never guessed locally", () => {
    expect(parseGamePool({ capVb: 300, spentVb: 0, remainingVb: 300, weekStart: "Nov 16" })).toBeNull();
    expect(parseGamePool({ capVb: 300, spentVb: 0, remainingVb: 300, weekStart: "2026-13-40" })).toBeNull();
    expect(parseGamePool({ capVb: 300, spentVb: 0, remainingVb: 300 })).toBeNull();
  });
});

describe("game-link-desk — the week's own credit, on the server's New York week", () => {
  /* The pool week the server names for the week of Wednesday
   * Nov 18, 2026 is Monday Nov 16 (New York). */
  const WEEK = "2026-11-16";
  const earned = (id: string, amountVb: number, dateIso: string | null) =>
    ({ id, kind: "earned" as const, amountVb, dateIso });

  it("counts only earned receipts whose New York day falls inside the named week", () => {
    const receipts = [
      earned("a", 150, "2026-11-17T09:00:00.000Z"), // Tue Nov 17 NY — in week
      earned("b", 500, "2026-11-10T09:00:00.000Z"), // last week
      earned("c", 40, "2026-11-23T05:30:00.000Z"), // Mon Nov 23 00:30 EST — next week
      { id: "d", kind: "spent" as const, amountVb: 75, dateIso: "2026-11-17T09:00:00.000Z" },
      earned("e", 60, null), // undated counts nowhere
    ];
    expect(questWeekEarnedVb(receipts, WEEK)).toBe(150);
  });

  it("the boundary: Sunday 23:30 EST (Monday 04:30 UTC) belongs to the ENDING week", () => {
    /* The old Monday-UTC mirror counted this receipt into the
     * week starting Nov 16; the server's pool counts it in the
     * week starting Nov 9, and so does the desk now. */
    const sundayNight = earned("s", 25, "2026-11-16T04:30:00.000Z");
    expect(nyDayKey(Date.parse(sundayNight.dateIso!))).toBe("2026-11-15");
    expect(questWeekEarnedVb([sundayNight], "2026-11-16")).toBe(0);
    expect(questWeekEarnedVb([sundayNight], "2026-11-09")).toBe(25);
    /* And the week turns at New York midnight: Monday 00:30 EST
     * is the new week's receipt. */
    const mondayEarly = earned("m", 25, "2026-11-16T05:30:00.000Z");
    expect(nyDayKey(Date.parse(mondayEarly.dateIso!))).toBe("2026-11-16");
    expect(questWeekEarnedVb([mondayEarly], "2026-11-16")).toBe(25);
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

  it("the desk reads the pool ONLY through the member rail — never the install-token balance door", () => {
    /* The member rail (B-01) is the one pool door the desk may
       fetch; the install-token balance door stays the game's
       alone — no endpoint string literal for it may exist. */
    expect(deskSource).not.toContain('"/api/game/balance"');
    expect(read("../../lib/world/game-link-desk.ts")).not.toContain('"/api/game/balance"');
    expect(deskSource).toContain('data-testid="world-game-link-pool-line"');
    expect(deskSource).toContain("gameLink.poolLine");
    expect(deskSource).toContain('data-testid="world-game-link-pool-remaining-line"');
    expect(deskSource).toContain("gameLink.poolRemainingLine");
    expect(deskSource).toContain("parseGamePool");
    expect(deskSource).toContain("questWeekEarnedVb");
  });

  it("no Monday-UTC week anchor survives in the desk or its seam (the B-01 divergence fix)", () => {
    expect(deskSource).not.toContain("questWeekStartMs");
    expect(read("../../lib/world/game-link-desk.ts")).not.toContain("questWeekStartMs");
    expect(read("../../lib/world/game-link-desk.ts")).not.toContain("palace-calendar");
  });

  it("failed loads read as failures with a retry, never as empty states", () => {
    expect(deskSource).toContain('data-testid="world-game-link-installs-error"');
    expect(deskSource).toContain('data-testid="world-game-link-receipts-error"');
    expect(deskSource).toContain('data-testid="world-game-link-pool-error"');
    expect(deskSource).toContain("gameLink.poolLoadError");
    expect(deskSource).toContain("gameLink.receiptsTitle");
    expect(deskSource).toContain("gameLink.worldBoardTitle");
  });
});
