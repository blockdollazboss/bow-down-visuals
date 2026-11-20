/**
 * choose-artist-desk — the World Choose Artist desk's pure
 * logic + My Studio placement (Stack 50 wave 4, item B4-10:
 * /choose-artist's active pick, skip and spotlight order,
 * in-World). Pins:
 * (a) the rails are the page's exact paths — and the spotlight
 *     rail is the tree's PUT, not the census's POST shorthand;
 * (b) the roster parse is honest: no vaults array is null (a
 *     failed read), malformed rows drop out, an empty roster
 *     parses as an empty roster;
 * (c) ordering rides lib/spotlight (imported, not re-derived),
 *     an up/down move renumbers spotlight_order from 0, end
 *     moves change nothing, and the PUT body is the page's
 *     { order: [ids] };
 * (d) source pins: the desk writes the pick through
 *     ActiveArtistContext (setActiveArtist / skipArtistChoice),
 *     persists order via PUT, restores on failure, renders its
 *     failed state with a retry, and StationPanel stacks it at
 *     the My Studio board after the profile desk.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ArtistVault } from "@/components/ArtistVaultSelector";
import {
  ARTIST_VAULTS_PATH,
  SPOTLIGHT_ORDER_PATH,
  buildSpotlightOrderBody,
  moveSpotlightVault,
  orderArtistVaults,
  parseArtistVaults,
  spotlightOrderChanged,
} from "./choose-artist-desk";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const deskSource = read("../../components/world/native/ChooseArtistDesk.tsx");
const panelSource = read("../../components/world/StationPanel.tsx");

const vault = (id: string, order: number, created: string): ArtistVault =>
  ({
    id, artist_name: `Artist ${id}`, spotlight_order: order, created_at: created,
  }) as ArtistVault;

const ROSTER = [
  vault("a", 0, "2026-01-01T00:00:00Z"),
  vault("b", 1, "2026-02-01T00:00:00Z"),
  vault("c", 2, "2026-03-01T00:00:00Z"),
];

describe("choose-artist-desk — the rails", () => {
  it("the paths are the page's exact rails", () => {
    expect(ARTIST_VAULTS_PATH).toBe("/api/artist-vaults");
    expect(SPOTLIGHT_ORDER_PATH).toBe("/api/artist-vaults/spotlight-order");
  });

  it("the desk persists the order with the tree's PUT, not a POST", () => {
    expect(deskSource).toContain('method: "PUT"');
    expect(deskSource).toContain("SPOTLIGHT_ORDER_PATH");
    expect(deskSource).not.toContain('method: "POST"');
  });
});

describe("choose-artist-desk — honest roster parsing", () => {
  it("a real roster narrows through", () => {
    const rows = parseArtistVaults({ vaults: ROSTER });
    expect(rows?.map((v) => v.id)).toEqual(["a", "b", "c"]);
    expect(rows?.[0]?.artist_name).toBe("Artist a");
  });

  it("malformed rows drop out; an empty roster is a roster", () => {
    const rows = parseArtistVaults({
      vaults: [{ id: "x" }, { artist_name: "No id" }, ROSTER[0], null, "junk"],
    });
    expect(rows?.map((v) => v.id)).toEqual(["a"]);
    expect(parseArtistVaults({ vaults: [] })).toEqual([]);
  });

  it("no vaults array is a failed read, never an invented empty roster", () => {
    expect(parseArtistVaults(null)).toBeNull();
    expect(parseArtistVaults({})).toBeNull();
    expect(parseArtistVaults({ vaults: "x" })).toBeNull();
    expect(parseArtistVaults([])).toBeNull();
  });
});

describe("choose-artist-desk — spotlight ordering", () => {
  it("the display order is lib/spotlight's: order asc, then newest", () => {
    const shuffled = [ROSTER[2]!, ROSTER[0]!, ROSTER[1]!];
    expect(orderArtistVaults(shuffled).map((v) => v.id)).toEqual(["a", "b", "c"]);
  });

  it("an up/down move swaps and renumbers spotlight_order from 0", () => {
    const moved = moveSpotlightVault(ROSTER, "c", "up");
    expect(moved.map((v) => v.id)).toEqual(["a", "c", "b"]);
    expect(moved.map((v) => v.spotlight_order)).toEqual([0, 1, 2]);
    const down = moveSpotlightVault(ROSTER, "a", "down");
    expect(down.map((v) => v.id)).toEqual(["b", "a", "c"]);
  });

  it("a move off either end changes nothing — and reports no change", () => {
    const sorted = orderArtistVaults(ROSTER);
    expect(spotlightOrderChanged(sorted, moveSpotlightVault(ROSTER, "a", "up"))).toBe(false);
    expect(spotlightOrderChanged(sorted, moveSpotlightVault(ROSTER, "c", "down"))).toBe(false);
    expect(spotlightOrderChanged(sorted, moveSpotlightVault(ROSTER, "ghost", "up"))).toBe(false);
    expect(spotlightOrderChanged(sorted, moveSpotlightVault(ROSTER, "c", "up"))).toBe(true);
  });

  it("the PUT body is the page's exact { order: [ids] } in the new order", () => {
    expect(buildSpotlightOrderBody(moveSpotlightVault(ROSTER, "c", "up"))).toEqual({
      order: ["a", "c", "b"],
    });
    expect(buildSpotlightOrderBody(ROSTER)).toEqual({ order: ["a", "b", "c"] });
  });
});

describe("choose-artist-desk — desk + placement pins", () => {
  it("the pick and the skip write through the ActiveArtist context, never a rail", () => {
    expect(deskSource).toContain("useActiveArtist()");
    expect(deskSource).toContain("setActiveArtist(vault)");
    expect(deskSource).toContain("setActiveArtist(null)");
    expect(deskSource).toContain("skipArtistChoice()");
    expect(deskSource).not.toContain("window.location");
    expect(deskSource).not.toContain('href="/choose-artist');
  });

  it("a failed order save restores the server's order and says so", () => {
    expect(deskSource).toContain('setRoster({ kind: "ready", rows: prev })');
    expect(deskSource).toContain("worldChooseArtist.orderFailed");
  });

  it("the desk renders the failed state with a retry, not a false empty roster", () => {
    expect(deskSource).toContain('data-testid="world-choose-artist-failed"');
    expect(deskSource).toContain("NativeErrorState");
    expect(deskSource).toContain("ARTIST_VAULTS_PATH");
  });

  it("StationPanel stacks the switcher at the My Studio board after the profile desk", () => {
    expect(panelSource).toContain('import("@/components/world/native/ChooseArtistDesk")');
    const profileAt = panelSource.indexOf("<MyProfileDesk");
    const chooseAt = panelSource.indexOf("<ChooseArtistDesk");
    expect(profileAt).toBeGreaterThan(-1);
    expect(chooseAt).toBeGreaterThan(profileAt);
    expect(panelSource).toContain("<ChooseArtistDesk isLight={isLight} />");
  });
});
