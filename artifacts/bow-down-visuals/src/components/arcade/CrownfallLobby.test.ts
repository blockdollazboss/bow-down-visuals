/**
 * CrownfallLobby — source pins for the Nov 14 2026 owner directives
 * (the FE suite runs in node, no DOM harness — same house pattern as
 * CrownfallRunGame.test.ts):
 *
 * 1. QUICK MATCH exists as a one-tap door next to the private
 *    invites, and the waiting state words itself "Finding players…"
 *    only for a match in flight.
 * 2. The honest rooms-full refusal has its own card, fed by the
 *    server's message.
 * 3. The old party-locked descent copy is GONE — progression is
 *    per player now, and no panel copy may claim the party descends
 *    together or that the door opens for everyone at once.
 * 4. Private invites are untouched: create-by-name, join-by-code,
 *    and the open-room list all still stand.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync(new URL("./CrownfallLobby.tsx", import.meta.url), "utf8");

describe("crownfall lobby: quick match door", () => {
  it("one tap asks the server to place the player", () => {
    expect(src).toContain("enterRoom(CROWNFALL_QUICK_MATCH_CODE)");
    expect(src).toContain("Quick Match");
    expect(src).toContain("seats you with whoever's online");
  });

  it("the matching wait says Finding players… and only for a match", () => {
    expect(src).toContain('client.quickMatch ? "Finding players…" : "Connecting to the room…"');
    /* the QUICK sentinel is never shown to the player as a room code */
    expect(src).toContain("client.code !== CROWNFALL_QUICK_MATCH_CODE");
  });

  it("the rooms-full refusal renders its own honest card", () => {
    expect(src).toContain('overlay === "rooms-full"');
    expect(src).toContain("Every room is full right now — try again in a bit or start a private room.");
  });
});

describe("crownfall lobby: per-player truth in the copy", () => {
  it("no copy claims party-locked descent anymore", () => {
    expect(src).not.toContain("party descends together");
    expect(src).not.toContain("descends together");
    expect(src).not.toContain("Descend together");
    expect(src).not.toContain("opens for everyone at once");
    expect(src).not.toContain("opens for the whole party");
    expect(src).not.toContain("doesn't pause in a party run");
    expect(src).not.toContain("world does not pause");
  });

  it("the panel states the new truth: your door, your pace, pause and exit", () => {
    expect(src).toContain("The golden door is yours alone");
    expect(src).toContain("stays cleared, so whoever is behind catches up");
    expect(src).toContain("Pause freezes your King");
    expect(src).toContain("Exit ends");
  });
});

describe("crownfall lobby: private invites untouched", () => {
  it("create, join-by-code, and the open-room list all still stand", () => {
    expect(src).toContain("Create Room");
    expect(src).toContain("Join by code");
    expect(src).toContain("enterRoom(normalizeCrownfallCode(joinCode))");
    expect(src).toContain("enterRoom(r.code)");
    expect(src).toContain("/api/arcade/crownfall/rooms");
  });
});
