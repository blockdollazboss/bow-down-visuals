/**
 * fan-art-wall — the seam behind the creator room's Gallery
 * wall (Stack 50 Wave 6, B6-03).
 *
 * The Fan Art feature never crossed into the World at all:
 * CreatorRooms carried no wall, no fan submission, no
 * my-submissions. The 2D wall (components/artist/
 * FanArtWallSection, on the public artist page) rides the
 * profile-website rails, and this seam rides those EXACT
 * fetchers — one wall, one counting of statuses, never a
 * second implementation:
 *
 *   wall    GET  /api/creator-profiles/:slug/fan-art
 *           (fetchPublicFanArtWall — approved pieces only;
 *           the server never sends pending art to this rail)
 *   submit  POST /api/creator-profiles/:slug/fan-art
 *           (submitFanArtPiece — free; the piece is born
 *           PENDING and joins the wall only on the creator's
 *           approval of that exact piece)
 *   mine    GET  /api/fan-art/mine
 *           (fetchMyFanArtSubmissions — the signed-in fan's
 *           own pieces with their live status)
 *
 * The render decision is the 2D section's own
 * fanArtWallViewState — a failed load is an ERROR state
 * (never a fake-empty wall), an empty wall hides from
 * visitors and invites the owner. No rail charges anything:
 * no CreditConfirm anywhere on this surface.
 */
import {
  fanArtStatusLabel,
  fanArtWallViewState,
  fetchMyFanArtSubmissions,
  fetchPublicFanArtWall,
  submitFanArtPiece,
  type FanArtLoadStatus,
  type FanArtPieceDto,
  type FanArtStatus,
} from "@/lib/profile-website";

export {
  fanArtStatusLabel,
  fanArtWallViewState,
  fetchMyFanArtSubmissions,
  fetchPublicFanArtWall,
  submitFanArtPiece,
};
export type { FanArtLoadStatus, FanArtPieceDto, FanArtStatus };

export function fanArtWallPath(slug: string): string {
  return `/api/creator-profiles/${encodeURIComponent(slug)}/fan-art`;
}

export const FAN_ART_MINE_PATH = "/api/fan-art/mine";

/** The fan's own pieces on THIS creator's wall — the mine
 *  rail answers for every wall; the room shows only its own. */
export function fanArtMineForSlug(pieces: FanArtPieceDto[], slug: string): FanArtPieceDto[] {
  return pieces.filter((p) => p.creatorSlug === slug);
}

/* The status line's catalog keys (worldFanArtWall) — the
   seam's fanArtStatusLabel stays the en record; the block
   renders through the catalog by status. */
export const FAN_ART_STATUS_KEYS: Record<FanArtStatus, string> = {
  pending: "worldFanArtWall.statusPending",
  approved: "worldFanArtWall.statusApproved",
  rejected: "worldFanArtWall.statusRejected",
  revoked: "worldFanArtWall.statusRevoked",
};
