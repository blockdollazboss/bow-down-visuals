/**
 * game-link-desk.ts — the pure logic behind the World's game-link
 * section at the Arcade Cabinets (Stack 50 wave 2, item W2-15):
 * the Stack D Crownfall Run install linking the 2D site runs as
 * pages/link-game.tsx (redeem the game's short code) +
 * components/GameLinksSettings.tsx (the account's linked
 * installs, with the unlink door), which the World had no form
 * for — GamesPanels embedded only the web game.
 *
 * THE RAILS ARE THE 2D SURFACES' OWN — no parallel API:
 *   POST /api/game/link-redeem          the member enters a code
 *   GET  /api/game/my-links             the member's installs
 *   POST /api/game/my-links/:id/revoke  the site-side unlink
 *   GET  /api/credits/history           the member's credit ledger
 * Refusals answer with the server's honest reason code
 * (CODE_UNKNOWN / CODE_EXPIRED / CODE_USED) and the desk maps
 * them to the 2D page's exact catalog lines — never a silent
 * failure, never a generic lie over a specific reason.
 *
 * THE RECEIPT SHELF + QUEST-POOL CREDIT ride the ledger: a
 * settled run receipt credits Visual Bucs through the house
 * ledger tagged "Crownfall Run" (api lib/game-bucs
 * GAME_BUCS_TAG, creditsUsed negative = value back to the
 * member, the credit-history page's signed rule), and a Bucs
 * shelf purchase debits under the same tag. So the shelf below
 * is the member's own Crownfall Run ledger rows, read from
 * /api/credits/history — the same member rail the World's
 * Earnings board already reads. The week's quest-pool credit is
 * the member's own receipt credits inside the current quest
 * week (Monday-anchored UTC, the pool's own week — mirrored by
 * palace-calendar's questWeekStartMs) against the shared weekly
 * pool cap (api lib/quest-pool WEEKLY_QUEST_POOL_VB = 300,
 * shared across every source, site quests included).
 *
 * FLAGGED GAP (no new endpoint built): the pool's REMAINING
 * balance and the game's own receipt list are only readable
 * through the install-token doors (GET /api/game/balance) —
 * there is no member-session rail for them, so this desk shows
 * the member's own credits, never a claimed pool remainder.
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/GameLinkDesk.tsx is a
 * thin shell that fetches and renders.
 */
import { questWeekStartMs } from "./palace-calendar";

export const GAME_LINK_REDEEM_ENDPOINT = "/api/game/link-redeem";
export const GAME_LINKS_ENDPOINT = "/api/game/my-links";
export const GAME_RECEIPTS_ENDPOINT = "/api/credits/history";

export function gameLinkRevokeEndpoint(id: string): string {
  return `/api/game/my-links/${id}/revoke`;
}

/** The ledger tag the game Bucs layer writes under — the api
 *  lib/game-bucs GAME_BUCS_TAG, mirrored so the shelf filters
 *  exactly the game's rows and no one else's. */
export const GAME_BUCS_LEDGER_TAG = "Crownfall Run";

/** The shared weekly quest-pool cap — api lib/quest-pool
 *  WEEKLY_QUEST_POOL_VB, mirrored for display. The pool is
 *  shared across every source (site quests, King gifts, the
 *  Daily Trio, game receipts); this number is never a member's
 *  personal allowance, and the copy says so. */
export const WEEKLY_QUEST_POOL_VB = 300;

/* ─── The link code ─────────────────────────────────────────────── */

/** The code as the redeem rail takes it: the 2D page's own
 *  shaping (trim, upper-case) — the game shows a short code and
 *  case never decides a link. */
export function normalizeLinkCode(raw: string): string {
  return raw.trim().toUpperCase();
}

/** The redeem refusal → the 2D page's exact catalog key. The
 *  server names the honest reason (unknown / expired / used);
 *  anything else — a missing or unrecognized code, a network
 *  failure — falls to the page's generic line. */
export type GameLinkRedeemErrorKey =
  | "gameLink.errorUnknown"
  | "gameLink.errorExpired"
  | "gameLink.errorUsed"
  | "gameLink.errorGeneric";

export function linkRedeemErrorKey(serverCode: unknown): GameLinkRedeemErrorKey {
  if (serverCode === "CODE_UNKNOWN") return "gameLink.errorUnknown";
  if (serverCode === "CODE_EXPIRED") return "gameLink.errorExpired";
  if (serverCode === "CODE_USED") return "gameLink.errorUsed";
  return "gameLink.errorGeneric";
}

/* ─── Linked installs (GET /api/game/my-links) ──────────────────── */

export interface GameLinkSummary {
  id: string;
  installId: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  active: boolean;
}

function parseGameLink(v: unknown): GameLinkSummary | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const row = v as Record<string, unknown>;
  if (typeof row["id"] !== "string" || !row["id"]) return null;
  if (typeof row["installId"] !== "string" || !row["installId"]) return null;
  if (typeof row["createdAt"] !== "string" || !row["createdAt"]) return null;
  return {
    id: row["id"],
    installId: row["installId"],
    createdAt: row["createdAt"],
    lastUsedAt: typeof row["lastUsedAt"] === "string" && row["lastUsedAt"] ? row["lastUsedAt"] : null,
    revokedAt: typeof row["revokedAt"] === "string" && row["revokedAt"] ? row["revokedAt"] : null,
    active: row["active"] === true,
  };
}

/** The my-links payload, narrowed. Null when the payload carries
 *  no links array at all — the read failed in shape, and the
 *  desk reports the failure instead of rendering an invented
 *  "no installs" (the 2D card's honesty rule). Malformed rows
 *  drop out rather than rendering as invented installs. */
export function parseGameLinks(payload: unknown): GameLinkSummary[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { links?: unknown }).links;
  if (!Array.isArray(rows)) return null;
  return rows.map(parseGameLink).filter((l): l is GameLinkSummary => l !== null);
}

/* ─── The receipt shelf + the week's quest-pool credit ──────────── */

export interface GameReceipt {
  id: string;
  /** "earned" — a settled run receipt (VB back to the member);
   *  "spent" — a Bucs shelf buy (VB out). */
  kind: "earned" | "spent";
  amountVb: number;
  dateIso: string | null;
}

export interface GameReceiptShelf {
  /** Newest first, exactly as the ledger answers. */
  receipts: GameReceipt[];
  /** The member's own receipt credits inside the current quest
   *  week — their quest-pool credit this week. */
  weekEarnedVb: number;
}

/** The member's Crownfall Run ledger rows out of the
 *  /api/credits/history payload ({ usage: [...] }). The signed
 *  rule is the credit-history page's own: creditsUsed NEGATIVE
 *  is value coming back (a receipt credit), positive is a
 *  charge (a shelf buy); zero rows moved nothing and are not
 *  receipts. Null when the payload carries no usage array — the
 *  read failed in shape and the desk says so. Rows under any
 *  other tag are other features' money and never appear here. */
export function parseGameReceipts(payload: unknown, nowMs: number): GameReceiptShelf | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { usage?: unknown }).usage;
  if (!Array.isArray(rows)) return null;
  const weekStart = questWeekStartMs(nowMs);
  const receipts: GameReceipt[] = [];
  let weekEarnedVb = 0;
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    if (row["action"] !== GAME_BUCS_LEDGER_TAG) continue;
    const used = row["creditsUsed"];
    if (typeof used !== "number" || !Number.isFinite(used) || used === 0) continue;
    const dateIso =
      typeof row["createdAt"] === "string" && row["createdAt"] ? row["createdAt"] : null;
    const kind = used < 0 ? "earned" : "spent";
    receipts.push({
      id: typeof row["id"] === "string" && row["id"] ? row["id"] : `game-receipt-${receipts.length}`,
      kind,
      amountVb: Math.abs(used),
      dateIso,
    });
    if (kind === "earned" && dateIso) {
      const at = Date.parse(dateIso);
      if (!Number.isNaN(at) && at >= weekStart) weekEarnedVb += Math.abs(used);
    }
  }
  return { receipts, weekEarnedVb };
}
