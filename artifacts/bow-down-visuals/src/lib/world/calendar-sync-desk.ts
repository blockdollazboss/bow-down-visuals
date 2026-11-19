/**
 * calendar-sync-desk.ts — the pure logic behind the World's
 * Calendar Sync desk (Stack 50 wave 2, item W2-14): the two-way
 * Google Calendar sync for creator bookings that the store
 * dashboard runs as components/storefront/CalendarSyncCard.tsx
 * (Stack 20 #7 + the final-stack #10 webhook channel v2) and the
 * World had no form for.
 *
 * PLACEMENT: the desk docks at the Marketplace stand's square in
 * ShopStands, beside StoreGrowthDesk and DiscountCodesDesk — the
 * World's seller surface. The 2D card is a store-dashboard
 * (seller) surface, and the square is where the World's other
 * store-dashboard mirrors live. It does NOT dock inside one
 * stand's manager (StandManager): calendar sync is account-level
 * — the status rail answers for the signed-in creator, not for
 * one shop — and it is NOT the SchedulerDesk's calendar (that
 * desk schedules content posts; a different feature, untouched).
 *
 * THE RAILS ARE THE 2D CARD'S OWN — no parallel API:
 *   GET  /api/calendar-sync/status     the connect state machine
 *   POST /api/calendar-sync/connect    → the Google OAuth URL
 *   POST /api/calendar-sync/disconnect
 *   POST /api/calendar-sync/reconcile  ("sync now")
 * The state model is the 2D card's own pure module
 * (lib/calendar-sync-card: calendarCardModel +
 * calendarConnectEndpoint) — imported, never re-derived, so the
 * two surfaces can never disagree about what a status means.
 * Honest states carry over exactly: when the site's Google OAuth
 * env is unset the rail answers state "unconfigured" and the desk
 * renders the card's "isn't available yet" state with NO connect
 * button; a watch channel (webhook v2) reads as instant updates,
 * anything else honestly reads as the poll.
 *
 * THE OAUTH RETURN: connecting is a full-page step out to Google
 * (the sanctioned sign-in exception, as in SchedulerDesk). Since
 * B-13 (Stack 50 wave 3) this desk starts the connect with the
 * World origin marker (buildWorldCalendarConnectBody), which the
 * API binds into the HMAC-signed OAuth state, so the callback
 * returns to /world?calendar=… — the same signalling the 2D
 * card's /store/dashboard landing uses. The 2D card sends no
 * marker and its return is unchanged. Back in the World, the
 * desk reads the fresh status on mount, so a completed
 * connection shows here as connected.
 *
 * Everything in this module is pure (no fetch, no React); the
 * component in components/world/native/CalendarSyncDesk.tsx is a
 * thin shell that fetches and renders.
 */
import type { CalendarSyncStatusResponse } from "@/lib/calendar-sync-card";

export const CALENDAR_SYNC_STATUS_ENDPOINT = "/api/calendar-sync/status";
export const CALENDAR_SYNC_DISCONNECT_ENDPOINT = "/api/calendar-sync/disconnect";
export const CALENDAR_SYNC_RECONCILE_ENDPOINT = "/api/calendar-sync/reconcile";

/** B-13: the World origin marker this desk sends on the connect
 *  POST. The API resolves it through its allowlist and carries
 *  "/world" in the signed OAuth state — the marker itself is
 *  never a redirect target, and the 2D card (which sends no body)
 *  keeps its /store/dashboard return byte-identically. */
export const WORLD_OAUTH_FROM = "world";

export function buildWorldCalendarConnectBody(): { from: string } {
  return { from: WORLD_OAUTH_FROM };
}

/** Narrow a status payload to the card's response shape. The
 *  status fields are all `unknown` by design (the card model
 *  re-validates every one), so the only honest failure here is a
 *  payload that isn't an object at all — null, and the desk
 *  reports the load as failed instead of rendering an invented
 *  state. Arrays are not status objects either. */
export function parseCalendarSyncStatus(payload: unknown): CalendarSyncStatusResponse | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  return payload as CalendarSyncStatusResponse;
}

/** The connect answer, narrowed: POST /api/calendar-sync/connect
 *  answers { url } with the Google OAuth URL. Anything else is
 *  null — the desk surfaces the failure, it never navigates to an
 *  invented address. */
export function parseCalendarConnectUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const url = (payload as { url?: unknown }).url;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}
