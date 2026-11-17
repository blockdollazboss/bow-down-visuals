/**
 * google-calendar-client.ts — the Google Calendar API surface calendar
 * sync depends on, behind an interface so tests run against a MOCK —
 * no live Google calls in tests, ever.
 *
 * The real implementation speaks plain HTTPS to Google's endpoints
 * (no new dependency). Calendar scope: calendar.events (plus freebusy,
 * which rides the same grant) + openid/email for the connected-as
 * label.
 */

export interface GoogleTokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresInSec: number;
  scope: string;
  email: string | null;
}

export interface GoogleCalendarEventInput {
  summary: string;
  description?: string;
  startUtc: string; // ISO
  endUtc: string; // ISO
  timeZone: string; // IANA
}

export interface BusyRange {
  startUtc: string;
  endUtc: string;
}

export interface GoogleCalendarClient {
  exchangeCode(args: { code: string; clientId: string; clientSecret: string; redirectUri: string }): Promise<GoogleTokenSet>;
  refreshAccessToken(args: { refreshToken: string; clientId: string; clientSecret: string }): Promise<Omit<GoogleTokenSet, "refreshToken" | "email">>;
  createEvent(args: { accessToken: string; calendarId: string; event: GoogleCalendarEventInput }): Promise<{ id: string }>;
  updateEvent(args: { accessToken: string; calendarId: string; eventId: string; event: GoogleCalendarEventInput }): Promise<{ id: string }>;
  /** Deleting an already-gone event (404/410) is success — the goal
   *  state (no event) already holds. */
  deleteEvent(args: { accessToken: string; calendarId: string; eventId: string }): Promise<void>;
  freeBusy(args: { accessToken: string; calendarId: string; timeMinUtc: string; timeMaxUtc: string }): Promise<BusyRange[]>;
  /** v2 webhook channel: register a watch on the calendar's events.
   *  Google then POSTs doorbell notifications (no event data) to
   *  `address` until the channel expires. Returns Google's resourceId
   *  and the channel expiration (ms since epoch). */
  watchEvents(args: { accessToken: string; calendarId: string; channelId: string; token: string; address: string; ttlSec?: number }): Promise<{ resourceId: string; expirationMs: number }>;
  /** Stop a watch channel. Stopping an already-gone channel
   *  (404/410) is success — the goal state (no channel) holds. */
  stopChannel(args: { accessToken: string; channelId: string; resourceId: string }): Promise<void>;
}

async function googleJson(url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

function tokenSetFrom(body: Record<string, unknown>, email: string | null): GoogleTokenSet {
  return {
    accessToken: String(body["access_token"] ?? ""),
    refreshToken: typeof body["refresh_token"] === "string" ? body["refresh_token"] : null,
    expiresInSec: typeof body["expires_in"] === "number" ? body["expires_in"] : 3600,
    scope: typeof body["scope"] === "string" ? body["scope"] : "",
    email,
  };
}

export const realGoogleCalendarClient: GoogleCalendarClient = {
  async exchangeCode({ code, clientId, clientSecret, redirectUri }) {
    const { status, body } = await googleJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code, client_id: clientId, client_secret: clientSecret,
        redirect_uri: redirectUri, grant_type: "authorization_code",
      }).toString(),
    });
    if (status !== 200 || !body["access_token"]) {
      throw new Error(`Google token exchange failed (${status})`);
    }
    let email: string | null = null;
    try {
      const ui = await googleJson("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { Authorization: `Bearer ${String(body["access_token"])}` },
      });
      if (ui.status === 200 && typeof ui.body["email"] === "string") email = ui.body["email"];
    } catch { /* the email label is best-effort; the grant is what matters */ }
    return tokenSetFrom(body, email);
  },

  async refreshAccessToken({ refreshToken, clientId, clientSecret }) {
    const { status, body } = await googleJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret,
        grant_type: "refresh_token",
      }).toString(),
    });
    if (status !== 200 || !body["access_token"]) {
      throw new Error(`Google token refresh failed (${status})`);
    }
    const t = tokenSetFrom(body, null);
    return { accessToken: t.accessToken, expiresInSec: t.expiresInSec, scope: t.scope };
  },

  async createEvent({ accessToken, calendarId, event }) {
    const { status, body } = await googleJson(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: event.summary,
          description: event.description ?? "",
          start: { dateTime: event.startUtc, timeZone: event.timeZone },
          end: { dateTime: event.endUtc, timeZone: event.timeZone },
        }),
      },
    );
    if (status !== 200 && status !== 201) throw new Error(`Google event create failed (${status})`);
    const id = typeof body["id"] === "string" ? body["id"] : "";
    if (!id) throw new Error("Google event create returned no event id");
    return { id };
  },

  async updateEvent({ accessToken, calendarId, eventId, event }) {
    const { status, body } = await googleJson(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: event.summary,
          description: event.description ?? "",
          start: { dateTime: event.startUtc, timeZone: event.timeZone },
          end: { dateTime: event.endUtc, timeZone: event.timeZone },
        }),
      },
    );
    if (status !== 200) throw new Error(`Google event update failed (${status})`);
    return { id: typeof body["id"] === "string" ? body["id"] : eventId };
  },

  async deleteEvent({ accessToken, calendarId, eventId }) {
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (res.status === 204 || res.status === 200 || res.status === 404 || res.status === 410) return;
    throw new Error(`Google event delete failed (${res.status})`);
  },

  async freeBusy({ accessToken, calendarId, timeMinUtc, timeMaxUtc }) {
    const { status, body } = await googleJson("https://www.googleapis.com/calendar/v3/freeBusy", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ timeMin: timeMinUtc, timeMax: timeMaxUtc, items: [{ id: calendarId }] }),
    });
    if (status !== 200) throw new Error(`Google freebusy failed (${status})`);
    const calendars = (body["calendars"] ?? {}) as Record<string, { busy?: Array<{ start?: string; end?: string }> }>;
    const busy = calendars[calendarId]?.busy ?? Object.values(calendars)[0]?.busy ?? [];
    return busy
      .filter((b) => typeof b.start === "string" && typeof b.end === "string")
      .map((b) => ({ startUtc: new Date(b.start!).toISOString(), endUtc: new Date(b.end!).toISOString() }));
  },

  async watchEvents({ accessToken, calendarId, channelId, token, address, ttlSec }) {
    const { status, body } = await googleJson(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/watch`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          id: channelId,
          type: "web_hook",
          address,
          token,
          ...(ttlSec ? { expiration: String(Date.now() + ttlSec * 1000) } : {}),
        }),
      },
    );
    if (status !== 200 && status !== 201) throw new Error(`Google calendar watch failed (${status})`);
    const resourceId = typeof body["resourceId"] === "string" ? body["resourceId"] : "";
    if (!resourceId) throw new Error("Google calendar watch returned no resource id");
    const expRaw = typeof body["expiration"] === "string" || typeof body["expiration"] === "number" ? Number(body["expiration"]) : NaN;
    const expirationMs = Number.isFinite(expRaw) && expRaw > 0 ? expRaw : Date.now() + (ttlSec ?? 604_800) * 1000;
    return { resourceId, expirationMs };
  },

  async stopChannel({ accessToken, channelId, resourceId }) {
    const res = await fetch("https://www.googleapis.com/calendar/v3/channels/stop", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: channelId, resourceId }),
    });
    if (res.status === 204 || res.status === 200 || res.status === 404 || res.status === 410) return;
    throw new Error(`Google channel stop failed (${res.status})`);
  },
};

/* ── Test seam ─────────────────────────────────────────────────────── */
let clientOverride: GoogleCalendarClient | null = null;
/** Test seam — never used outside tests. */
export function __setGoogleCalendarClient(client: GoogleCalendarClient | null): void {
  clientOverride = client;
}
export function getGoogleCalendarClient(): GoogleCalendarClient {
  return clientOverride ?? realGoogleCalendarClient;
}
