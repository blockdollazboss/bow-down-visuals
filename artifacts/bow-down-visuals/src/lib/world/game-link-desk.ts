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
 *   GET  /api/game/my-pool              the member's quest-pool
 *                                       view (Stack 50 wave 3,
 *                                       B-01: the member-session
 *                                       rail for the pool state
 *                                       the install-token balance
 *                                       door already serves)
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
 * Earnings board already reads.
 *
 * THE POOL ITSELF rides its own rail: GET /api/game/my-pool
 * answers the server-computed view (cap / spent / remaining)
 * for the current week, plus the weekStart that view belongs
 * to. The pool's week is Monday-anchored at NEW YORK midnight
 * (api lib/quest-pool, delegating to lib/period-anchors) — the
 * desk takes the period from the server response and frames
 * the member's own week credit inside THAT week (receipt dates
 * read on the New York calendar, questWeekEarnedVb below). The
 * desk never re-anchors the week locally: the old Monday-UTC
 * mirror in the palace calendar module named a different
 * week around the boundary (Sunday evening ET is already
 * Monday in UTC), and the game's own receipt list still rides
 * the install-token doors — only the pool view gained a member
 * rail. If the pool rail fails, the desk shows its honest
 * unavailable state and never a fabricated remainder.
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/GameLinkDesk.tsx is a
 * thin shell that fetches and renders.
 */

export const GAME_LINK_REDEEM_ENDPOINT = "/api/game/link-redeem";
export const GAME_LINKS_ENDPOINT = "/api/game/my-links";
export const GAME_RECEIPTS_ENDPOINT = "/api/credits/history";
export const GAME_POOL_ENDPOINT = "/api/game/my-pool";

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
}

/** The member's Crownfall Run ledger rows out of the
 *  /api/credits/history payload ({ usage: [...] }). The signed
 *  rule is the credit-history page's own: creditsUsed NEGATIVE
 *  is value coming back (a receipt credit), positive is a
 *  charge (a shelf buy); zero rows moved nothing and are not
 *  receipts. Null when the payload carries no usage array — the
 *  read failed in shape and the desk says so. Rows under any
 *  other tag are other features' money and never appear here.
 *  The shelf carries NO week math of its own: which of these
 *  credits fall inside the pool's week is decided against the
 *  server's week (questWeekEarnedVb), never a local anchor. */
export function parseGameReceipts(payload: unknown): GameReceiptShelf | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { usage?: unknown }).usage;
  if (!Array.isArray(rows)) return null;
  const receipts: GameReceipt[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    if (row["action"] !== GAME_BUCS_LEDGER_TAG) continue;
    const used = row["creditsUsed"];
    if (typeof used !== "number" || !Number.isFinite(used) || used === 0) continue;
    const dateIso =
      typeof row["createdAt"] === "string" && row["createdAt"] ? row["createdAt"] : null;
    receipts.push({
      id: typeof row["id"] === "string" && row["id"] ? row["id"] : `game-receipt-${receipts.length}`,
      kind: used < 0 ? "earned" : "spent",
      amountVb: Math.abs(used),
      dateIso,
    });
  }
  return { receipts };
}

/* ─── The quest pool (GET /api/game/my-pool) ────────────────────── */

export interface GamePoolView {
  capVb: number;
  spentVb: number;
  remainingVb: number;
  /** Monday (YYYY-MM-DD, New York calendar) of the week this
   *  view describes — the server's own period for the numbers. */
  weekStart: string;
}

const WEEK_START_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPoolAmount(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

/** The my-pool payload, narrowed. Null on any drift — a missing
 *  or non-numeric amount, a remainder that is not exactly
 *  cap − spent (clamped at zero), a weekStart that is not a real
 *  YYYY-MM-DD day — because the desk renders the remainder as
 *  fact: a shape it cannot stand behind is a failed read, and
 *  the desk shows its unavailable state instead. */
export function parseGamePool(payload: unknown): GamePoolView | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const row = payload as Record<string, unknown>;
  const capVb = row["capVb"];
  const spentVb = row["spentVb"];
  const remainingVb = row["remainingVb"];
  const weekStart = row["weekStart"];
  if (!isPoolAmount(capVb) || capVb <= 0) return null;
  if (!isPoolAmount(spentVb) || !isPoolAmount(remainingVb)) return null;
  if (remainingVb !== Math.max(0, capVb - spentVb)) return null;
  if (typeof weekStart !== "string" || !WEEK_START_KEY_RE.test(weekStart)) return null;
  if (Number.isNaN(Date.parse(`${weekStart}T00:00:00.000Z`))) return null;
  return { capVb, spentVb, remainingVb, weekStart };
}

/* ─── The week's own credit, on the SERVER's week ───────────────── */

const nyDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The YYYY-MM-DD day an instant falls on in New York — the
 *  client mirror of the server anchor's nyDateKey
 *  (api lib/period-anchors), Intl zone math only, so the host's
 *  own timezone never leaks in. */
export function nyDayKey(ms: number): string {
  const parts: Record<string, string> = {};
  for (const p of nyDayFmt.formatToParts(new Date(ms))) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  return `${parts["year"]}-${parts["month"]}-${parts["day"]}`;
}

/** A YYYY-MM-DD key shifted by whole days (pure calendar math
 *  on the key, carried as a UTC-midnight date). */
function dayKeyPlus(dayKey: string, days: number): string {
  const ms = Date.parse(`${dayKey}T00:00:00.000Z`);
  return new Date(ms + days * 24 * 3600_000).toISOString().slice(0, 10);
}

/** The member's own receipt credits inside the pool week the
 *  SERVER named (`weekStart` from the my-pool response): a
 *  receipt counts when its New York day falls in
 *  [weekStart, weekStart + 7 days). This is the boundary the old
 *  Monday-UTC mirror got wrong — a receipt settled Sunday
 *  evening in New York (already Monday in UTC) belongs to the
 *  week that is ending in New York, exactly as the server's
 *  pool counts it. Undated rows count nowhere. */
export function questWeekEarnedVb(receipts: GameReceipt[], weekStart: string): number {
  const weekEnd = dayKeyPlus(weekStart, 7);
  let total = 0;
  for (const r of receipts) {
    if (r.kind !== "earned" || !r.dateIso) continue;
    const at = Date.parse(r.dateIso);
    if (Number.isNaN(at)) continue;
    const day = nyDayKey(at);
    if (day >= weekStart && day < weekEnd) total += r.amountVb;
  }
  return total;
}
