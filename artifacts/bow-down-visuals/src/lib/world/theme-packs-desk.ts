/**
 * theme-packs-desk.ts — the pure logic behind the World's Theme
 * Packs desk (Stack 50 wave 3, item B-11): the Settings →
 * Appearance surface the 2D site runs as
 * components/theme-packs/ThemePacksDesk.tsx — packs that reskin
 * the whole site, premium packs at 1,000 VB one-time — which the
 * World had no form for. (The World's WallpapersDesk is a
 * different feature — wallpaper generation — and carries no
 * theme-pack code.) The desk docks in the My Studio account
 * stack, beside the Account desks (StationPanel).
 *
 * THE RAILS ARE THE 2D DESK'S OWN — no parallel API:
 *   GET  /api/theme-packs/state     owned pack ids + the live
 *                                   Creator Elite flag
 *   POST /api/theme-packs/purchase  { packId } — the 1,000 VB
 *                                   one-time charge, exactly-once
 * The pack registry, entitlement seam, owned-ids union/cache and
 * the apply switch are lib/theme-packs' own (THEME_PACKS,
 * isThemePackUnlocked, mergeOwnedPackIds, readCachedOwnedPackIds /
 * cacheOwnedPackIds, applyThemePack, themePackCopy) — imported,
 * never re-derived, so the two desks can never disagree about
 * what a pack is, who owns it, or what applying it does.
 *
 * THE PURCHASE CONFIRMATION: the purchase rides confirmedFetch
 * (useConfirmedApi) with the price as an explicit override —
 * THEME_PACK_PRICE_VB from lib/theme-packs, the same constant
 * the server rail charges (pinned equal on both sides by the
 * theme-packs suites) — so the walker's spend passes through
 * the same CreditConfirm dialog the 2D desk's purchase uses.
 * Cancelling the dialog cancels the purchase: confirmedFetch
 * answers null and NO request is sent. No price changes: the
 * pack stays 1,000 VB, and the figure reaches every line by
 * interpolation from that constant, never from copy.
 *
 * ENTITLEMENT HONESTY (the 2D desk's QC fix #12, carried over):
 * until the state feed resolves, ownership is UNKNOWN — not
 * "not owned" — and a premium card renders a checking state
 * instead of a buy button, so an already-bought pack never
 * offers itself for sale again. A failed feed retries briefly,
 * then falls back to ready-with-what-we-have (cache included);
 * the purchase rail itself refuses a second charge for an owned
 * pack (alreadyOwned), so the fallback can never double-charge.
 * Guests have no feed: premium packs show the sign-in price
 * line, exactly as on the 2D desk.
 *
 * WHAT APPLYING DOES, said plainly (the census's copy rule): a
 * pack reskins the 2D SITE's appearance; the 3D palace keeps its
 * own light/dark. Applying here calls the same applyThemePack
 * switch the 2D desk calls, so the site wears the pack the next
 * time the walker opens it — and the desk copy says so.
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/ThemePacksWorldDesk.tsx
 * is a thin shell that fetches and renders.
 */
import { THEME_PACK_PRICE_VB, type ThemePack } from "@/lib/theme-packs";

export const THEME_PACKS_STATE_ENDPOINT = "/api/theme-packs/state";
export const THEME_PACKS_PURCHASE_ENDPOINT = "/api/theme-packs/purchase";

/** The price every premium pack sells for — lib/theme-packs'
 *  THEME_PACK_PRICE_VB, re-exported so the desk and its tests
 *  name the one constant (1,000 VB, owner ruling Oct 24 2026;
 *  the server rail charges the same figure). */
export const THEME_PACK_WORLD_PRICE_VB = THEME_PACK_PRICE_VB;

/** POST /api/theme-packs/purchase — the rail's exact body. */
export function buildThemePackPurchasePayload(pack: Pick<ThemePack, "id">): { packId: string } {
  return { packId: pack.id };
}

/* ─── The entitlement feed (GET /api/theme-packs/state) ─────────── */

export interface ThemePacksState {
  owned: string[];
  elite: boolean;
}

/** The state payload, narrowed. Null when the payload isn't an
 *  object at all — the read failed in shape, and the desk keeps
 *  ownership UNKNOWN (the checking state + retry) instead of
 *  rendering an invented "not owned". A present-but-partial
 *  payload narrows tolerantly, as the 2D desk reads it: owned
 *  defaults to no ids, elite only on an explicit true. */
export function parseThemePacksState(payload: unknown): ThemePacksState | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const p = payload as { owned?: unknown; elite?: unknown };
  return {
    owned: Array.isArray(p.owned) ? p.owned.filter((id): id is string => typeof id === "string") : [],
    elite: p.elite === true,
  };
}

/* ─── The purchase answer (POST /api/theme-packs/purchase) ──────── */

export interface ThemePackPurchaseOutcome {
  owned: boolean;
  eliteIncluded: boolean;
  alreadyOwned: boolean;
}

/** The purchase payload, narrowed the same tolerant way: the
 *  desk acts only on explicit true flags, so a partial answer
 *  can never invent ownership. Null only for a non-object
 *  payload (a shape failure the desk surfaces as its buy error). */
export function parseThemePackPurchase(payload: unknown): ThemePackPurchaseOutcome | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const p = payload as { owned?: unknown; eliteIncluded?: unknown; alreadyOwned?: unknown };
  return {
    owned: p.owned === true,
    eliteIncluded: p.eliteIncluded === true,
    alreadyOwned: p.alreadyOwned === true,
  };
}

/** The server's own message off an error payload, when it sent
 *  one (the 402 insufficient-funds answer carries the plain
 *  "nothing was charged" line) — null when it sent none, so the
 *  desk falls back to its catalog line. */
export function themePackServerMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const message = (payload as { message?: unknown }).message;
  return typeof message === "string" && message ? message : null;
}
