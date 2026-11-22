/**
 * fan-art-wall — Stack 50 Wave 6 B6-03 pins.
 *
 * The Fan Art Wall comes to the visited creator's room: a
 * fifth room door (creator-gallery) whose block rides the
 * 2D wall's OWN rails and render decision — the seam
 * re-exports lib/profile-website's fetchers and
 * fanArtWallViewState, never a second implementation.
 * These pins hold: the rails are the profile-website pair
 * plus the mine rail; the mine filter keeps only this
 * wall's pieces; the status keys cover every FanArtStatus;
 * the block carries the honest states (wall error + retry
 * is its own state, the mine strip's failure is named with
 * a retry, guests never see the submit door, the owner
 * never submits to their own wall); and the whole surface
 * is a free rail — no CreditConfirm anywhere.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FAN_ART_MINE_PATH,
  FAN_ART_STATUS_KEYS,
  fanArtMineForSlug,
  fanArtWallPath,
  type FanArtPieceDto,
} from "./fan-art-wall";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const seam = read("./fan-art-wall.ts");
const block = read("../../components/world/native/FanArtWallBlock.tsx");
const rooms = read("../../components/world/native/CreatorRooms.tsx");
const panel = read("../../components/world/StationPanel.tsx");

const piece = (over: Partial<FanArtPieceDto>): FanArtPieceDto => ({
  id: "p1",
  creatorProfileId: "cp1",
  artistUserId: "u1",
  artistName: "Fan One",
  title: "Golden Crown Study",
  imageUrl: "https://cdn.example/art.png",
  note: "",
  status: "pending",
  reviewedByUserId: null,
  reviewedAt: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  creatorSlug: "nova-reyes",
  creatorName: "Nova Reyes",
  artistSlug: null,
  artistAvatarUrl: null,
  ...over,
});

describe("the rails — the profile-website wall, submit and mine", () => {
  it("paths match the 2D section's rails exactly", () => {
    expect(fanArtWallPath("nova-reyes")).toBe("/api/creator-profiles/nova-reyes/fan-art");
    expect(fanArtWallPath("nova reyes")).toBe("/api/creator-profiles/nova%20reyes/fan-art");
    expect(FAN_ART_MINE_PATH).toBe("/api/fan-art/mine");
  });

  it("the seam rides the website's own fetchers + view state, never a fork", () => {
    for (const needle of [
      "fetchPublicFanArtWall",
      "fetchMyFanArtSubmissions",
      "submitFanArtPiece",
      "fanArtWallViewState",
      'from "@/lib/profile-website"',
    ]) {
      expect(seam, needle).toContain(needle);
    }
    expect(seam).not.toContain("fetch(");
  });
});

describe("the mine filter + status keys", () => {
  it("keeps only this wall's pieces", () => {
    const all = [
      piece({ id: "a" }),
      piece({ id: "b", creatorSlug: "someone-else" }),
      piece({ id: "c", status: "approved" }),
    ];
    expect(fanArtMineForSlug(all, "nova-reyes").map((p) => p.id)).toEqual(["a", "c"]);
    expect(fanArtMineForSlug(all, "nobody")).toEqual([]);
  });

  it("every status has a catalog key", () => {
    expect(Object.keys(FAN_ART_STATUS_KEYS).sort()).toEqual([
      "approved",
      "pending",
      "rejected",
      "revoked",
    ]);
    for (const key of Object.values(FAN_ART_STATUS_KEYS)) {
      expect(key).toMatch(/^worldFanArtWall\.status[A-Z]/);
    }
  });
});

describe("the room wiring (source pins)", () => {
  it("the gallery is a room station rendered by CreatorRoomStation", () => {
    expect(rooms).toContain('if (stationId === "creator-gallery")');
    expect(rooms).toContain("<FanArtWallBlock");
    expect(rooms).toContain("creatorName={detail.displayName}");
    expect(panel).toContain('case "creator-gallery":');
  });

  it("the block carries wall, submit door and mine on the seam's rails", () => {
    for (const needle of [
      'data-testid="world-fan-art-wall"',
      "fetchPublicFanArtWall(slug)",
      "submitFanArtPiece(slug, {",
      "fetchMyFanArtSubmissions()",
      "fanArtMineForSlug(all, slug)",
      'data-testid="world-fan-art-wall-submit-open"',
      'data-testid="world-fan-art-wall-mine"',
      'targetType="fan_art"',
    ]) {
      expect(block, needle).toContain(needle);
    }
  });

  it("honest states: wall failure is an error + retry, never a fake-empty wall", () => {
    for (const needle of [
      'data-testid="world-fan-art-wall-failed"',
      'data-testid="world-fan-art-wall-owner-empty"',
      'data-testid="world-fan-art-wall-visitor-empty"',
      'data-testid="world-fan-art-wall-mine-failed"',
      "onRetry={() => setRetryNonce((n) => n + 1)}",
      'view === "hidden" && isGuest',
    ]) {
      expect(block, needle).toContain(needle);
    }
  });

  it("gates: guests and the owner never see the submit door; the surface is free", () => {
    expect(block).toContain("!isGuest && !isOwnRoom && view !== \"error\"");
    expect(block).not.toContain("confirmedFetch");
    expect(block).not.toContain("CreditConfirm");
    expect(block).not.toContain("useConfirmedApi");
    /* No ejection links — the 2D section's /artist-setup and
       /login doors stay on 2D. */
    expect(block).not.toContain('href="/artist-setup"');
    expect(block).not.toContain('href="/login"');
    expect(block).not.toContain("from \"wouter\"");
  });
});
