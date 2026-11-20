/**
 * choose-artist-desk.ts — the pure logic behind the World's
 * Choose Artist desk (Stack 50 wave 4, item B4-10): the 2D
 * studio picker at /choose-artist (pages/choose-artist.tsx) —
 * pick the active artist, skip the pick for this visit, and
 * arrange the spotlight order — had no World surface. World
 * desks READ the active artist everywhere (useActiveArtist in
 * the Carousel desk, the Promo Clip bench, the Translator
 * bench…), so persona is load-bearing in the palace, yet
 * switching it ejected the walker to the 2D page. This desk
 * stacks at the My Studio board — the studio door whose own
 * tagline names the vault — and rides the page's own rails
 * and the same ActiveArtist context the page writes through.
 *
 * THE RAILS ARE THE PAGE'S OWN — no parallel API:
 *   GET /api/artist-vaults                  the member's roster
 *   PUT /api/artist-vaults/spotlight-order  { order: [vaultId…] }
 *                                           the arranged order
 * (The route is a PUT — artist-vaults.ts registers
 * router.put("/artist-vaults/spotlight-order"); the desk rides
 * the tree, not the census's "POST" shorthand.)
 * The active pick itself is NOT a rail: the page writes it
 * through ActiveArtistContext (setActiveArtist persists the
 * bare id; skipArtistChoice records the visit's "not now"), and
 * the desk writes through the very same context, so every desk
 * that reads useActiveArtist re-renders on the new persona
 * exactly as it does after a 2D pick.
 *
 * ORDERING mirrors the page's: sortSpotlightVaults (lib/
 * spotlight — spotlight_order asc, then most recently created)
 * is imported, never re-derived, and an up/down move swaps the
 * row inside that sorted list, renumbers spotlight_order from
 * 0, and persists the full id order. The page drags; the desk's
 * up/down buttons are the same move in a compact control.
 *
 * HONESTY: a roster payload with no vaults array parses to
 * null — the desk renders its failed state with a retry, never
 * the page's no-profiles empty state on a failed read (the
 * page's own ruling). A failed order save restores the order
 * the server holds and says so (the page's own moveToSlot
 * discipline, mirrored in the component).
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/ChooseArtistDesk.tsx is
 * the shell that fetches, writes the context, and renders.
 */

import type { ArtistVault } from "@/components/ArtistVaultSelector";
import { sortSpotlightVaults } from "@/lib/spotlight";

export const ARTIST_VAULTS_PATH = "/api/artist-vaults";
export const SPOTLIGHT_ORDER_PATH = "/api/artist-vaults/spotlight-order";

/** GET /api/artist-vaults → the roster rows, narrowed to the
 *  shape the desk (and the ActiveArtist context it writes
 *  through) can honestly use: a row needs its id and its artist
 *  name; anything else on the row rides through untouched, the
 *  way the page's own read casts the payload. Null when the
 *  payload carries no vaults array at all — a failed read in
 *  shape, never an invented empty roster. Malformed rows drop
 *  out rather than rendering as invented artists. */
export function parseArtistVaults(payload: unknown): ArtistVault[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rows = (payload as { vaults?: unknown }).vaults;
  if (!Array.isArray(rows)) return null;
  const out: ArtistVault[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const v = row as Record<string, unknown>;
    if (typeof v["id"] !== "string" || !v["id"]) continue;
    if (typeof v["artist_name"] !== "string" || !v["artist_name"]) continue;
    out.push(row as ArtistVault);
  }
  return out;
}

/** The roster as the desk shows it: the page's own spotlight
 *  ordering (lib/spotlight), imported so the desk and the page
 *  can never disagree about who stands where. */
export function orderArtistVaults(vaults: ArtistVault[]): ArtistVault[] {
  return sortSpotlightVaults(vaults);
}

/** One up/down move inside the spotlight order: swap the row
 *  with its neighbour in the sorted list and renumber
 *  spotlight_order from 0 — the exact reordered roster the
 *  page's drag produces. A move off either end (or for an
 *  unknown id) returns the sorted list unchanged, and the
 *  caller persists only when the order actually changed. */
export function moveSpotlightVault(
  vaults: ArtistVault[],
  id: string,
  direction: "up" | "down",
): ArtistVault[] {
  const ordered = orderArtistVaults(vaults);
  const from = ordered.findIndex((v) => v.id === id);
  if (from === -1) return ordered;
  const to = direction === "up" ? from - 1 : from + 1;
  if (to < 0 || to >= ordered.length) return ordered;
  const next = [...ordered];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next.map((v, i) => ({ ...v, spotlight_order: i }));
}

/** True when a move changed the order (the desk persists only
 *  a real change — a tap at the end of the list is not a save). */
export function spotlightOrderChanged(before: ArtistVault[], after: ArtistVault[]): boolean {
  if (before.length !== after.length) return true;
  return before.some((v, i) => v.id !== after[i]?.id);
}

/** The PUT body the page's own moveToSlot sends: the full
 *  roster's ids in their new spotlight order. */
export function buildSpotlightOrderBody(vaults: ArtistVault[]): { order: string[] } {
  return { order: orderArtistVaults(vaults).map((v) => v.id) };
}
