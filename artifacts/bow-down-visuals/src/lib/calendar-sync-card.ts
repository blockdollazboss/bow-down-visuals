/**
 * calendar-sync-card.ts — pure state logic for the creator Calendar
 * connect card (Google Calendar sync, Google-only v1).
 *
 * The API's connect state machine (api-server lib/calendar-sync.ts
 * deriveConnectState) is the truth; this module maps its response
 * onto exactly the card states the settings surface renders:
 *   unconfigured → "not available yet" (NO connect button — honest)
 *   disconnected → connect button
 *   connected    → "Connected as <email>" + disconnect + sync now
 *   error        → the failure, visible, with reconnect offered
 * Anything unrecognized maps to 'error' — never to a fake connected.
 */

export type CalendarCardState = "unconfigured" | "disconnected" | "connected" | "error";

export interface CalendarSyncStatusResponse {
  state?: unknown;
  configured?: unknown;
  email?: unknown;
  lastSyncAt?: unknown;
  lastError?: unknown;
  note?: unknown;
  reconcileMode?: unknown;
}

export interface CalendarCardModel {
  state: CalendarCardState;
  email: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  canConnect: boolean;
  canDisconnect: boolean;
  /** v2: 'webhook' only when the API reports a live watch channel;
   *  anything else (including a missing field) honestly reads as
   *  the v1 poll. */
  reconcileMode: "poll" | "webhook";
}

export function calendarCardModel(status: CalendarSyncStatusResponse | null | undefined): CalendarCardModel {
  const raw = typeof status?.state === "string" ? status.state : "";
  const state: CalendarCardState =
    raw === "unconfigured" || raw === "disconnected" || raw === "connected" || raw === "error"
      ? raw
      : "error";
  return {
    state,
    email: typeof status?.email === "string" && status.email ? status.email : null,
    lastSyncAt: typeof status?.lastSyncAt === "string" && status.lastSyncAt ? status.lastSyncAt : null,
    lastError: typeof status?.lastError === "string" && status.lastError ? status.lastError : null,
    canConnect: state === "disconnected" || state === "error",
    canDisconnect: state === "connected" || state === "error",
    reconcileMode: status?.reconcileMode === "webhook" ? "webhook" : "poll",
  };
}

/** The connect door: POST here (Bearer auth) returns the Google
 *  OAuth URL, and the card navigates to it. Only ever offered for
 *  states where connecting is real — unconfigured never gets one. */
export const CALENDAR_CONNECT_ENDPOINT = "/api/calendar-sync/connect";
export function calendarConnectEndpoint(model: CalendarCardModel): string | null {
  return model.canConnect ? CALENDAR_CONNECT_ENDPOINT : null;
}
