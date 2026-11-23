/**
 * calendar-sync.ts — two-way external calendar sync for bookings,
 * GOOGLE-ONLY v1 (Stack 20 item 7, migration 0346).
 *
 * What v1 honestly is:
 *  - OUT: a confirmed booking creates (or updates) an event on the
 *    creator's Google Calendar; a cancellation deletes it.
 *  - IN: the creator's Google busy times are pulled via freebusy and
 *    block Bow Down slots — external busy WINS, so a creator is never
 *    double-booked.
 *  - Reconcile is POLL-BASED on the existing job-poller cadence.
 *    There is NO webhook channel in v1 — busy times can lag by one
 *    reconcile interval, and the copy says so.
 *  - Apple Calendar is not in v1 (no equivalent open write API).
 *
 * v2 (Final Stack item 10, migration 0349) adds a Google watch
 * channel per connected calendar: Google POSTs a doorbell
 * notification when the calendar changes, and a verified doorbell
 * triggers the SAME v1 incremental sync (busy pull) immediately —
 * notifications carry no event data, they only ring. Channels
 * expire (Google caps them at ~7 days); the reconcile sweep
 * registers/renews them, and when a channel is absent or expired
 * the poll reconcile remains the fallback — v2 degrades to v1
 * behaviour, never to silence. The status surface reports
 * reconcileMode 'webhook' only while a channel is actually active;
 * anything else honestly reports 'poll'.
 *
 * Honesty rules:
 *  - Sync success is never faked: every booking's link row carries a
 *    visible sync_status (synced / pending / failed / deleted) and
 *    the last error. Failures are recorded, never swallowed silently.
 *  - When the Google OAuth client is not configured in env, the whole
 *    feature reports an honest "not available yet" state — no broken
 *    connect button, no fake connection.
 *  - Tokens are stored ONLY through the tree's existing encryption
 *    helper (lib/social-crypto.ts, AES-256-GCM, SOCIAL_TOKEN_KEY) —
 *    the same pattern social_accounts uses. No new crypto.
 *
 * OAuth client decision: the site's Google SIGN-IN runs through
 * Supabase Auth (managed by Supabase; no server-side Google OAuth
 * client exists in this tree, and Supabase's client cannot mint
 * calendar.events-scoped tokens for the api-server). Calendar sync
 * therefore needs its OWN Google OAuth client, read from
 * GOOGLE_CALENDAR_CLIENT_ID / GOOGLE_CALENDAR_CLIENT_SECRET
 * (+ optional GOOGLE_CALENDAR_REDIRECT_URI). Absent → unconfigured.
 *
 * Store pattern mirrors lib/service-bookings.ts: raw SQL through a
 * SqlRunner, information_schema probe, graceful no-op pre-migration.
 * Bookings (store_orders / service_bookings) are written ONLY through
 * drizzle/raw SQL into the DATABASE_URL store — no Supabase-admin
 * writers exist for them — so migration 0346 needs no Supabase port.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { decodeBookingNote } from "./booking-note";
import { encryptToken, decryptToken, isSocialTokenKeyConfigured } from "./social-crypto";
import { getGoogleCalendarClient, type GoogleCalendarEventInput } from "./google-calendar-client";
import { logger } from "./logger";

type SqlRunner = Pick<typeof db, "execute">;

/* ═══════════════ Migration SQL (single source for the harness) ═════ */

export const CALENDAR_SYNC_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS calendar_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  profile_id uuid,
  provider text NOT NULL DEFAULT 'google',
  google_email text,
  calendar_id text NOT NULL DEFAULT 'primary',
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  scopes text,
  status text NOT NULL DEFAULT 'connected',
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_connections_user_provider_ux ON calendar_connections (user_id, provider);
CREATE TABLE IF NOT EXISTS calendar_event_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  connection_id uuid,
  profile_id uuid NOT NULL,
  product_id uuid,
  google_event_id text,
  sync_status text NOT NULL DEFAULT 'pending',
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_event_links_order_ux ON calendar_event_links (order_id);
CREATE TABLE IF NOT EXISTS calendar_busy_ranges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  range_start timestamptz NOT NULL,
  range_end timestamptz NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
`.trim();

/* ═══════════════ OAuth configuration ═══════════════════════════════ */

export const GOOGLE_CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
  "openid",
  "email",
] as const;

export interface CalendarSyncConfig {
  configured: boolean;
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string | null;
  /** Token encryption (SOCIAL_TOKEN_KEY) must also be live, or tokens
   *  could not be stored safely — fail closed into "unconfigured". */
  tokenStoreReady: boolean;
}

export function getCalendarSyncConfig(env: NodeJS.ProcessEnv = process.env): CalendarSyncConfig {
  const clientId = env["GOOGLE_CALENDAR_CLIENT_ID"]?.trim() || null;
  const clientSecret = env["GOOGLE_CALENDAR_CLIENT_SECRET"]?.trim() || null;
  const redirectUri = env["GOOGLE_CALENDAR_REDIRECT_URI"]?.trim()
    || (env["PUBLIC_BASE_URL"]?.trim() ? `${env["PUBLIC_BASE_URL"]!.trim().replace(/\/$/, "")}/api/calendar-sync/callback` : null);
  const tokenStoreReady = isSocialTokenKeyConfigured();
  return {
    configured: !!(clientId && clientSecret && redirectUri && tokenStoreReady),
    clientId, clientSecret, redirectUri, tokenStoreReady,
  };
}

export function buildGoogleAuthUrl(args: { clientId: string; redirectUri: string; state: string }): string {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", args.clientId);
  u.searchParams.set("redirect_uri", args.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GOOGLE_CALENDAR_SCOPES.join(" "));
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("state", args.state);
  return u.toString();
}

/* ═══════════════ Connect state machine (pure) ══════════════════════ */

export type CalendarConnectState = "unconfigured" | "disconnected" | "connected" | "error";

export interface CalendarConnectStatus {
  state: CalendarConnectState;
  configured: boolean;
  provider: "google";
  email: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  /** How busy-time updates arrive: 'webhook' only while a v2 watch
   *  channel is actually active for the connection; otherwise the
   *  v1 poll — surfaced so copy can say so honestly. */
  reconcileMode: "poll" | "webhook";
}

interface ConnectionRow {
  id?: string;
  user_id: string;
  profile_id: string | null;
  google_email: string | null;
  calendar_id: string;
  status: string;
  last_sync_at: unknown;
  last_error: string | null;
}

/** Pure state derivation — the single source both the route and the
 *  FE card mirror. Unconfigured beats everything (honest absence);
 *  a stored 'error' status stays visible until a reconnect/reconcile
 *  clears it. */
export function deriveConnectState(
  configured: boolean,
  conn: Pick<ConnectionRow, "status" | "google_email" | "last_sync_at" | "last_error"> | null,
  opts: { channelActive?: boolean } = {},
): CalendarConnectStatus {
  if (!configured) {
    return { state: "unconfigured", configured: false, provider: "google", email: null, lastSyncAt: null, lastError: null, reconcileMode: "poll" };
  }
  if (!conn || conn.status === "disconnected") {
    return { state: "disconnected", configured: true, provider: "google", email: null, lastSyncAt: null, lastError: null, reconcileMode: "poll" };
  }
  return {
    state: conn.status === "error" ? "error" : "connected",
    configured: true,
    provider: "google",
    email: conn.google_email,
    lastSyncAt: conn.last_sync_at ? new Date(String(conn.last_sync_at)).toISOString() : null,
    lastError: conn.last_error,
    reconcileMode: opts.channelActive ? "webhook" : "poll",
  };
}

/* ═══════════════ Table probe (service-bookings pattern) ════════════ */

const PROBE_TTL_MS = 5_000;
let probeCache: { gen: number; at: number; present: boolean } | null = null;
let probeGen = 0;

export async function calendarSyncAvailable(run: SqlRunner): Promise<boolean> {
  if (probeCache && probeCache.gen === probeGen && Date.now() - probeCache.at < PROBE_TTL_MS) {
    return probeCache.present;
  }
  let present = false;
  try {
    const r = await run.execute(sql`
      SELECT 1 AS x FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'calendar_connections'
      LIMIT 1
    `);
    present = r.rows.length > 0;
  } catch {
    present = false;
  }
  probeCache = { gen: probeGen, at: Date.now(), present };
  return present;
}

/** Test seam: invalidate the cached probe. */
export function __resetCalendarSyncProbe(): void {
  probeGen += 1;
  probeCache = null;
  watchProbeGen += 1;
  watchProbeCache = null;
}

/* ═══════════════ Connection store ══════════════════════════════════ */

async function fetchConnectionRow(run: SqlRunner, userId: string): Promise<ConnectionRow | null> {
  const r = await run.execute(sql`
    SELECT id, user_id, profile_id, google_email, calendar_id, status, last_sync_at, last_error
    FROM calendar_connections WHERE user_id = ${userId} AND provider = 'google' LIMIT 1
  `);
  const row = r.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: row["id"] ? String(row["id"]) : undefined,
    user_id: String(row["user_id"]),
    profile_id: row["profile_id"] ? String(row["profile_id"]) : null,
    google_email: (row["google_email"] as string | null) ?? null,
    calendar_id: String(row["calendar_id"] ?? "primary"),
    status: String(row["status"]),
    last_sync_at: row["last_sync_at"],
    last_error: (row["last_error"] as string | null) ?? null,
  };
}

export async function getConnectStatus(run: SqlRunner, userId: string): Promise<CalendarConnectStatus> {
  const cfg = getCalendarSyncConfig();
  if (!cfg.configured) return deriveConnectState(false, null);
  if (!(await calendarSyncAvailable(run))) return deriveConnectState(true, null);
  const conn = await fetchConnectionRow(run, userId);
  /* v2: 'webhook' is claimed only while a watch channel row is
     actually active and unexpired for this connection — an absent,
     expired or stopped channel honestly reports 'poll'. */
  let channelActive = false;
  if (conn && conn.id && conn.status !== "disconnected" && (await calendarWatchAvailable(run))) {
    const ch = await fetchActiveWatchChannel(run, conn.id);
    channelActive = !!ch && !isChannelExpired(ch, new Date());
  }
  return deriveConnectState(true, conn, { channelActive });
}

/** Persist a fresh OAuth grant. Tokens go through encryptToken ONLY. */
export async function saveConnectionFromOAuth(
  run: SqlRunner,
  args: {
    userId: string;
    profileId: string | null;
    email: string | null;
    accessToken: string;
    refreshToken: string | null;
    expiresInSec: number;
    scope: string;
  },
): Promise<boolean> {
  if (!(await calendarSyncAvailable(run))) return false;
  const expiresAt = new Date(Date.now() + args.expiresInSec * 1000).toISOString();
  const accessEnc = encryptToken(args.accessToken);
  /* Google only returns a refresh token on first consent; keep the
     stored one when a re-consent omits it. */
  const existing = await run.execute(sql`
    SELECT refresh_token_encrypted FROM calendar_connections
    WHERE user_id = ${args.userId} AND provider = 'google' LIMIT 1
  `);
  const existingRefresh = (existing.rows[0] as Record<string, unknown> | undefined)?.["refresh_token_encrypted"] as string | null | undefined;
  const refreshEnc = args.refreshToken ? encryptToken(args.refreshToken) : (existingRefresh ?? null);
  await run.execute(sql`
    INSERT INTO calendar_connections
      (user_id, profile_id, provider, google_email, calendar_id, access_token_encrypted,
       refresh_token_encrypted, token_expires_at, scopes, status, last_error)
    VALUES (${args.userId}, ${args.profileId}, 'google', ${args.email}, 'primary', ${accessEnc},
            ${refreshEnc}, ${expiresAt}, ${args.scope}, 'connected', NULL)
    ON CONFLICT (user_id, provider) DO UPDATE
      SET profile_id = EXCLUDED.profile_id, google_email = EXCLUDED.google_email,
          access_token_encrypted = EXCLUDED.access_token_encrypted,
          refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
          token_expires_at = EXCLUDED.token_expires_at, scopes = EXCLUDED.scopes,
          status = 'connected', last_error = NULL, updated_at = now()
  `);
  return true;
}

/** Disconnect: tokens are wiped, the row stays as the honest record
 *  that this creator disconnected (status machine reads it back as
 *  'disconnected'). Busy cache for the connection is cleared so a
 *  disconnected calendar stops blocking slots. */
export async function disconnectConnection(run: SqlRunner, userId: string): Promise<boolean> {
  if (!(await calendarSyncAvailable(run))) return false;
  const conn = await fetchConnectionRow(run, userId);
  if (!conn) return false;
  /* v2: stop any live watch channel BEFORE the tokens are wiped —
     best-effort: a stop failure never blocks the disconnect, the
     channel row is marked 'stopped' locally either way and the
     channel dies at Google by expiry at the latest. */
  try {
    const full = await fetchFullConnection(run, userId);
    if (full) await stopWatchChannelsForConnection(run, full);
  } catch { /* best-effort only */ }
  await run.execute(sql`
    UPDATE calendar_connections
    SET status = 'disconnected', access_token_encrypted = NULL, refresh_token_encrypted = NULL,
        token_expires_at = NULL, updated_at = now()
    WHERE user_id = ${userId} AND provider = 'google'
  `);
  const c = await run.execute(sql`
    SELECT id FROM calendar_connections WHERE user_id = ${userId} AND provider = 'google' LIMIT 1
  `);
  const connId = (c.rows[0] as Record<string, unknown> | undefined)?.["id"];
  if (connId) {
    await run.execute(sql`DELETE FROM calendar_busy_ranges WHERE connection_id = ${String(connId)}`);
  }
  return true;
}

interface FullConnection extends ConnectionRow {
  id: string;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: unknown;
}

async function fetchFullConnection(run: SqlRunner, userId: string): Promise<FullConnection | null> {
  const r = await run.execute(sql`
    SELECT id, user_id, profile_id, google_email, calendar_id, status, last_sync_at, last_error,
           access_token_encrypted, refresh_token_encrypted, token_expires_at
    FROM calendar_connections WHERE user_id = ${userId} AND provider = 'google' LIMIT 1
  `);
  const row = r.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row["id"]),
    user_id: String(row["user_id"]),
    profile_id: row["profile_id"] ? String(row["profile_id"]) : null,
    google_email: (row["google_email"] as string | null) ?? null,
    calendar_id: String(row["calendar_id"] ?? "primary"),
    status: String(row["status"]),
    last_sync_at: row["last_sync_at"],
    last_error: (row["last_error"] as string | null) ?? null,
    access_token_encrypted: (row["access_token_encrypted"] as string | null) ?? null,
    refresh_token_encrypted: (row["refresh_token_encrypted"] as string | null) ?? null,
    token_expires_at: row["token_expires_at"],
  };
}

/* Member-visible sync failure copy (W7-D01): raw provider/DB seam
   text must never be stored in last_error — it is returned verbatim
   by GET /calendar-sync/status. The raw error stays in the logger
   lines beside each catch; the stored field carries this house
   sentence only. */
const MEMBER_SYNC_ERROR = "Calendar sync hit a problem — reconnect Google Calendar to try again.";

async function markConnectionError(run: SqlRunner, userId: string): Promise<void> {
  await run.execute(sql`
    UPDATE calendar_connections SET status = 'error', last_error = ${MEMBER_SYNC_ERROR}, updated_at = now()
    WHERE user_id = ${userId} AND provider = 'google'
  `).catch(() => undefined);
}

/** A usable access token for a connected creator, refreshing (and
 *  persisting the refresh) when the stored one has expired. Throws on
 *  any failure — callers record it as a visible sync failure. */
async function usableAccessToken(run: SqlRunner, conn: FullConnection): Promise<string> {
  if (!conn.access_token_encrypted) throw new Error("Calendar connection has no access token.");
  const expiresMs = conn.token_expires_at ? new Date(String(conn.token_expires_at)).getTime() : 0;
  if (expiresMs && expiresMs - Date.now() > 60_000) {
    return decryptToken(conn.access_token_encrypted);
  }
  if (!conn.refresh_token_encrypted) {
    return decryptToken(conn.access_token_encrypted); // let Google judge it
  }
  const cfg = getCalendarSyncConfig();
  if (!cfg.clientId || !cfg.clientSecret) throw new Error("Google Calendar is not configured.");
  const refreshed = await getGoogleCalendarClient().refreshAccessToken({
    refreshToken: decryptToken(conn.refresh_token_encrypted),
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
  });
  const expiresAt = new Date(Date.now() + refreshed.expiresInSec * 1000).toISOString();
  await run.execute(sql`
    UPDATE calendar_connections
    SET access_token_encrypted = ${encryptToken(refreshed.accessToken)},
        token_expires_at = ${expiresAt}, updated_at = now()
    WHERE id = ${conn.id}
  `);
  return refreshed.accessToken;
}

/* ═══════════════ Booking → event sync ══════════════════════════════ */

export type BookingSyncOutcome =
  | { status: "synced"; eventId: string }
  | { status: "no_connection" }
  | { status: "absent" }
  | { status: "not_a_booking" }
  | { status: "failed"; error: string };

interface BookingRow {
  id: string;
  profile_id: string;
  product_id: string | null;
  product_title: string;
  fulfillment_note: string | null;
  status: string;
  seller_user_id: string | null;
}

async function fetchBookingRow(run: SqlRunner, orderId: string): Promise<BookingRow | null> {
  const r = await run.execute(sql`
    SELECT o.id, o.profile_id, o.product_id, o.product_title, o.fulfillment_note, o.status,
           cp.user_id AS seller_user_id
    FROM store_orders o
    LEFT JOIN creator_profiles cp ON cp.id = o.profile_id
    WHERE o.id = ${orderId} LIMIT 1
  `);
  const row = r.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row["id"]),
    profile_id: String(row["profile_id"]),
    product_id: row["product_id"] ? String(row["product_id"]) : null,
    product_title: String(row["product_title"] ?? "Service"),
    fulfillment_note: (row["fulfillment_note"] as string | null) ?? null,
    status: String(row["status"]),
    seller_user_id: row["seller_user_id"] ? String(row["seller_user_id"]) : null,
  };
}

function eventInputFor(booking: BookingRow, rec: { s: string; e: string; ctz: string }): GoogleCalendarEventInput {
  return {
    summary: `${booking.product_title} — Bow Down Visuals booking`,
    description: `Booked through Bow Down Visuals. Order ${booking.id}.`,
    startUtc: rec.s,
    endUtc: rec.e,
    timeZone: rec.ctz,
  };
}

async function upsertLink(
  run: SqlRunner,
  args: { orderId: string; connectionId: string | null; profileId: string; productId: string | null; eventId: string | null; syncStatus: string; error: string | null },
): Promise<void> {
  /* W7-D01: a non-null error is stored as the house sentence, never
     the caller's raw seam text (the link's last_error is member-read). */
  const storedError = args.error ? MEMBER_SYNC_ERROR : null;
  await run.execute(sql`
    INSERT INTO calendar_event_links
      (order_id, connection_id, profile_id, product_id, google_event_id, sync_status, last_synced_at, last_error)
    VALUES (${args.orderId}, ${args.connectionId}, ${args.profileId}, ${args.productId}, ${args.eventId},
            ${args.syncStatus}, ${args.syncStatus === "synced" || args.syncStatus === "deleted" ? new Date().toISOString() : null}, ${storedError})
    ON CONFLICT (order_id) DO UPDATE
      SET connection_id = EXCLUDED.connection_id, google_event_id = EXCLUDED.google_event_id,
          sync_status = EXCLUDED.sync_status, last_synced_at = EXCLUDED.last_synced_at,
          last_error = EXCLUDED.last_error, updated_at = now()
  `);
}

/**
 * Create or update the Google event for a CONFIRMED booking. Never
 * throws: every failure is written to the link row as sync_status
 * 'failed' + the error, and to the connection as its visible error
 * state — the booking itself already stands on its own rails.
 */
export async function syncBookingToCalendar(run: SqlRunner, orderId: string): Promise<BookingSyncOutcome> {
  try {
    if (!(await calendarSyncAvailable(run))) return { status: "absent" };
    const booking = await fetchBookingRow(run, orderId);
    if (!booking || !booking.seller_user_id) return { status: "not_a_booking" };
    const rec = decodeBookingNote(booking.fulfillment_note);
    if (!rec || rec.st !== "confirmed") return { status: "not_a_booking" };
    const conn = await fetchFullConnection(run, booking.seller_user_id);
    if (!conn || conn.status === "disconnected") return { status: "no_connection" };

    const existing = await run.execute(sql`
      SELECT google_event_id FROM calendar_event_links WHERE order_id = ${orderId} LIMIT 1
    `);
    const existingEventId = (existing.rows[0] as Record<string, unknown> | undefined)?.["google_event_id"] as string | null | undefined;

    try {
      const accessToken = await usableAccessToken(run, conn);
      const client = getGoogleCalendarClient();
      const event = eventInputFor(booking, rec);
      const result = existingEventId
        ? await client.updateEvent({ accessToken, calendarId: conn.calendar_id, eventId: existingEventId, event })
        : await client.createEvent({ accessToken, calendarId: conn.calendar_id, event });
      await upsertLink(run, {
        orderId, connectionId: conn.id, profileId: booking.profile_id,
        productId: booking.product_id, eventId: result.id, syncStatus: "synced", error: null,
      });
      await run.execute(sql`
        UPDATE calendar_connections SET last_sync_at = now(), last_error = NULL,
          status = 'connected', updated_at = now() WHERE id = ${conn.id}
      `);
      return { status: "synced", eventId: result.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await upsertLink(run, {
        orderId, connectionId: conn.id, profileId: booking.profile_id,
        productId: booking.product_id, eventId: existingEventId ?? null, syncStatus: "failed", error: message.slice(0, 500),
      });
      await markConnectionError(run, booking.seller_user_id);
      logger.error({ err, orderId }, "[calendar-sync] booking → event sync failed (recorded on the link)");
      return { status: "failed", error: message };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, orderId }, "[calendar-sync] syncBookingToCalendar failed");
    return { status: "failed", error: message };
  }
}

/**
 * Delete the Google event for a cancelled booking. Never throws: a
 * failed delete is recorded 'failed' on the link so the reconcile
 * sweep retries it (heals a missed delete) instead of the event
 * lingering on the creator's calendar forever.
 */
export async function deleteBookingCalendarEvent(run: SqlRunner, orderId: string): Promise<BookingSyncOutcome> {
  try {
    if (!(await calendarSyncAvailable(run))) return { status: "absent" };
    const link = await run.execute(sql`
      SELECT google_event_id, profile_id, product_id FROM calendar_event_links WHERE order_id = ${orderId} LIMIT 1
    `);
    const linkRow = link.rows[0] as Record<string, unknown> | undefined;
    if (!linkRow) return { status: "no_connection" };
    const eventId = (linkRow["google_event_id"] as string | null) ?? null;
    const profileId = String(linkRow["profile_id"]);
    const productId = linkRow["product_id"] ? String(linkRow["product_id"]) : null;
    if (!eventId) {
      await upsertLink(run, { orderId, connectionId: null, profileId, productId, eventId: null, syncStatus: "deleted", error: null });
      return { status: "synced", eventId: "" };
    }
    const booking = await fetchBookingRow(run, orderId);
    const sellerUserId = booking?.seller_user_id;
    if (!sellerUserId) return { status: "no_connection" };
    const conn = await fetchFullConnection(run, sellerUserId);
    if (!conn || conn.status === "disconnected") {
      await upsertLink(run, { orderId, connectionId: conn?.id ?? null, profileId, productId, eventId, syncStatus: "deleted", error: null });
      return { status: "synced", eventId };
    }
    try {
      const accessToken = await usableAccessToken(run, conn);
      await getGoogleCalendarClient().deleteEvent({ accessToken, calendarId: conn.calendar_id, eventId });
      await upsertLink(run, { orderId, connectionId: conn.id, profileId, productId, eventId, syncStatus: "deleted", error: null });
      return { status: "synced", eventId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await upsertLink(run, { orderId, connectionId: conn.id, profileId, productId, eventId, syncStatus: "failed", error: message.slice(0, 500) });
      logger.error({ err, orderId }, "[calendar-sync] event delete failed (reconcile will retry)");
      return { status: "failed", error: message };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, orderId }, "[calendar-sync] deleteBookingCalendarEvent failed");
    return { status: "failed", error: message };
  }
}

/** Visible per-booking sync state for API/FE surfaces. */
export async function getBookingSyncState(
  run: SqlRunner,
  orderId: string,
): Promise<{ syncStatus: string; googleEventId: string | null; lastError: string | null } | null> {
  if (!(await calendarSyncAvailable(run))) return null;
  const r = await run.execute(sql`
    SELECT sync_status, google_event_id, last_error FROM calendar_event_links WHERE order_id = ${orderId} LIMIT 1
  `);
  const row = r.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    syncStatus: String(row["sync_status"]),
    googleEventId: (row["google_event_id"] as string | null) ?? null,
    lastError: (row["last_error"] as string | null) ?? null,
  };
}

/* ═══════════════ External busy → slot blocking ═════════════════════ */

export interface TakenRangeLike { startUtc: string; endUtc: string }

/** Cached external busy ranges for the creator behind a product.
 *  These join the taken set in booking-slots availability: external
 *  busy wins, so the slot is never offered — never double-booked. */
export async function fetchExternalBusyRanges(run: SqlRunner, productId: string): Promise<TakenRangeLike[]> {
  if (!(await calendarSyncAvailable(run))) return [];
  const r = await run.execute(sql`
    SELECT b.range_start, b.range_end
    FROM calendar_busy_ranges b
    JOIN store_products p ON p.profile_id = b.profile_id
    WHERE p.id = ${productId}
  `);
  return (r.rows as Array<Record<string, unknown>>).map((row) => ({
    startUtc: new Date(String(row["range_start"])).toISOString(),
    endUtc: new Date(String(row["range_end"])).toISOString(),
  }));
}

/** Pull one connection's busy ranges for a window, replacing its
 *  cached rows for that window. Returns ranges stored. */
export async function pullExternalBusy(
  run: SqlRunner,
  args: { userId: string; fromUtc: Date; toUtc: Date },
): Promise<number> {
  const conn = await fetchFullConnection(run, args.userId);
  if (!conn || conn.status === "disconnected" || !conn.profile_id) return 0;
  const accessToken = await usableAccessToken(run, conn);
  const busy = await getGoogleCalendarClient().freeBusy({
    accessToken, calendarId: conn.calendar_id,
    timeMinUtc: args.fromUtc.toISOString(), timeMaxUtc: args.toUtc.toISOString(),
  });
  await run.execute(sql`
    DELETE FROM calendar_busy_ranges
    WHERE connection_id = ${conn.id} AND range_start < ${args.toUtc.toISOString()} AND ${args.fromUtc.toISOString()} < range_end
  `);
  for (const b of busy) {
    await run.execute(sql`
      INSERT INTO calendar_busy_ranges (connection_id, profile_id, range_start, range_end)
      VALUES (${conn.id}, ${conn.profile_id}, ${b.startUtc}, ${b.endUtc})
    `);
  }
  await run.execute(sql`
    UPDATE calendar_connections SET last_sync_at = now(), updated_at = now() WHERE id = ${conn.id}
  `);
  return busy.length;
}

/* ═══════════════ Reconcile (poll-based, job-poller cadence) ════════ */

export interface ReconcileResult {
  connections: number;
  busyRanges: number;
  resynced: number;
  healedDeletes: number;
  failures: number;
  /** v2: connections whose watch channel is active after this pass
   *  (already active, newly registered, or renewed). */
  watchChannels: number;
}

/**
 * One reconcile pass over every connected creator:
 *  1. pull busy ranges for the next 31 days (blocks slots);
 *  2. retry links in 'failed' whose booking is still confirmed
 *     (create/update the event);
 *  3. heal missed deletes: links not yet 'deleted' whose booking is
 *     cancelled → delete the Google event now.
 * Never throws per-connection: one creator's failure is recorded on
 * their connection and the pass continues.
 */
export async function reconcileCalendarSync(
  run: SqlRunner,
  opts: { now?: Date; horizonDays?: number } = {},
): Promise<ReconcileResult | null> {
  if (!(await calendarSyncAvailable(run))) return null;
  const now = opts.now ?? new Date();
  const horizonDays = opts.horizonDays ?? 31;
  const result: ReconcileResult = { connections: 0, busyRanges: 0, resynced: 0, healedDeletes: 0, failures: 0, watchChannels: 0 };

  const conns = await run.execute(sql`
    SELECT user_id FROM calendar_connections WHERE provider = 'google' AND status IN ('connected', 'error')
  `);
  for (const row of conns.rows as Array<Record<string, unknown>>) {
    const userId = String(row["user_id"]);
    result.connections += 1;
    try {
      result.busyRanges += await pullExternalBusy(run, {
        userId, fromUtc: now, toUtc: new Date(now.getTime() + horizonDays * 86_400_000),
      });
    } catch (err) {
      result.failures += 1;
      logger.error({ err, userId }, "[calendar-sync] reconcile busy pull failed (recorded on the connection)");
      await markConnectionError(run, userId);
    }
    /* v2: register/renew the watch channel on the same cadence —
       this doubles as the renewal sweep and as the registration
       retry for a channel the connect callback could not register.
       A channel failure never fails the reconcile: the poll above
       is the fallback and it already ran. */
    try {
      const w = await ensureWatchChannel(run, userId, { now });
      if (w.status === "active" || w.status === "registered") result.watchChannels += 1;
    } catch { /* polling fallback stands */ }
  }

  /* Retry failed creates/updates for still-confirmed bookings. */
  const failed = await run.execute(sql`
    SELECT order_id FROM calendar_event_links WHERE sync_status = 'failed'
  `);
  for (const row of failed.rows as Array<Record<string, unknown>>) {
    const orderId = String(row["order_id"]);
    const booking = await fetchBookingRow(run, orderId);
    if (!booking) continue;
    const rec = decodeBookingNote(booking.fulfillment_note);
    if (rec?.st === "cancelled" || booking.status === "cancelled" || booking.status === "refunded") {
      const out = await deleteBookingCalendarEvent(run, orderId);
      if (out.status === "synced") result.healedDeletes += 1;
      else result.failures += 1;
      continue;
    }
    if (rec?.st === "confirmed") {
      const out = await syncBookingToCalendar(run, orderId);
      if (out.status === "synced") result.resynced += 1;
      else if (out.status === "failed") result.failures += 1;
    }
  }

  /* Heal missed deletes: confirmed-looking links whose booking has
     since been cancelled without the delete landing. */
  const stale = await run.execute(sql`
    SELECT l.order_id FROM calendar_event_links l
    JOIN store_orders o ON o.id = l.order_id
    WHERE l.sync_status IN ('synced', 'pending') AND o.status IN ('cancelled', 'refunded')
  `);
  for (const row of stale.rows as Array<Record<string, unknown>>) {
    const out = await deleteBookingCalendarEvent(run, String(row["order_id"]));
    if (out.status === "synced") result.healedDeletes += 1;
    else if (out.status === "failed") result.failures += 1;
  }

  return result;
}

/* ═══════════════ Webhook channel v2 (migration 0349) ═════════════
 *
 * A watch channel is a DOORBELL: Google POSTs a notification to
 * /api/calendar-sync/webhook when a watched calendar changes. The
 * notification carries NO event data — a verified doorbell simply
 * triggers the v1 incremental sync (pullExternalBusy) for that
 * connection right away instead of at the next poll.
 *
 * Channel lifecycle:
 *  - register: on OAuth connect (route callback) and from the
 *    reconcile sweep for any connected creator without one;
 *  - renew: Google caps channels at ~7 days, so a channel inside
 *    the renewal window (or already expired) is replaced — new
 *    channel registered first, old one stopped best-effort;
 *  - stop: on disconnect, before the tokens are wiped;
 *  - fallback: absent/expired channel ⇒ the poll reconcile is the
 *    sync path, exactly as v1. The status surface only claims
 *    'webhook' while a channel row is active and unexpired.
 *
 * Verification: the channel token is stored ONLY as a SHA-256 hash.
 * An inbound notification must present the channel id AND a token
 * whose hash matches (timing-safe), and the resource id must match
 * the one Google issued at registration when both are known.
 */

export const CALENDAR_WATCH_CHANNELS_SQL = `
CREATE TABLE IF NOT EXISTS calendar_watch_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  user_id uuid NOT NULL,
  channel_id text NOT NULL,
  resource_id text,
  token_hash text NOT NULL,
  calendar_id text NOT NULL DEFAULT 'primary',
  address text,
  status text NOT NULL DEFAULT 'active',
  expires_at timestamptz,
  last_notification_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_watch_channels_channel_ux ON calendar_watch_channels (channel_id);
`.trim();

/** Requested channel lifetime: 7 days, Google's calendar cap. */
export const WATCH_CHANNEL_TTL_SEC = 604_800;
/** Renew a channel once it is within this window of expiring. */
export const WATCH_RENEW_WINDOW_MS = 24 * 3_600_000;

export interface CalendarWatchConfig {
  /** True only when the base OAuth client is configured AND a
   *  public HTTPS notification address can be derived. Without an
   *  address no channel may be registered — polling stays the
   *  honest mode, nothing pretends to be webhook-live. */
  configured: boolean;
  address: string | null;
}

export function getCalendarWatchConfig(env: NodeJS.ProcessEnv = process.env): CalendarWatchConfig {
  const base = getCalendarSyncConfig(env);
  if (!base.configured) return { configured: false, address: null };
  let address = env["GOOGLE_CALENDAR_WEBHOOK_URL"]?.trim() || null;
  if (!address && env["PUBLIC_BASE_URL"]?.trim()) {
    address = `${env["PUBLIC_BASE_URL"]!.trim().replace(/\/$/, "")}/api/calendar-sync/webhook`;
  }
  if (!address && base.redirectUri) {
    try {
      address = `${new URL(base.redirectUri).origin}/api/calendar-sync/webhook`;
    } catch { address = null; }
  }
  if (!address || !address.startsWith("https://")) return { configured: false, address: null };
  return { configured: true, address };
}

/* ── Watch-table probe (same pattern as the v1 probe) ────────────── */

let watchProbeCache: { gen: number; at: number; present: boolean } | null = null;
let watchProbeGen = 0;

export async function calendarWatchAvailable(run: SqlRunner): Promise<boolean> {
  if (watchProbeCache && watchProbeCache.gen === watchProbeGen && Date.now() - watchProbeCache.at < PROBE_TTL_MS) {
    return watchProbeCache.present;
  }
  let present = false;
  try {
    const r = await run.execute(sql`
      SELECT 1 AS x FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'calendar_watch_channels'
      LIMIT 1
    `);
    present = r.rows.length > 0;
  } catch {
    present = false;
  }
  watchProbeCache = { gen: watchProbeGen, at: Date.now(), present };
  return present;
}

/* ── Channel rows ────────────────────────────────────────────────── */

interface WatchChannelRow {
  id: string;
  connection_id: string;
  user_id: string;
  channel_id: string;
  resource_id: string | null;
  token_hash: string;
  calendar_id: string;
  status: string;
  expires_at: unknown;
  last_error: string | null;
}

function mapWatchRow(row: Record<string, unknown>): WatchChannelRow {
  return {
    id: String(row["id"]),
    connection_id: String(row["connection_id"]),
    user_id: String(row["user_id"]),
    channel_id: String(row["channel_id"]),
    resource_id: (row["resource_id"] as string | null) ?? null,
    token_hash: String(row["token_hash"] ?? ""),
    calendar_id: String(row["calendar_id"] ?? "primary"),
    status: String(row["status"]),
    expires_at: row["expires_at"],
    last_error: (row["last_error"] as string | null) ?? null,
  };
}

const WATCH_COLS = sql`id, connection_id, user_id, channel_id, resource_id, token_hash, calendar_id, status, expires_at, last_error`;

async function fetchWatchChannelByChannelId(run: SqlRunner, channelId: string): Promise<WatchChannelRow | null> {
  const r = await run.execute(sql`
    SELECT ${WATCH_COLS} FROM calendar_watch_channels WHERE channel_id = ${channelId} LIMIT 1
  `);
  const row = r.rows[0] as Record<string, unknown> | undefined;
  return row ? mapWatchRow(row) : null;
}

/** The connection's live channel, if any (latest active row). */
async function fetchActiveWatchChannel(run: SqlRunner, connectionId: string): Promise<WatchChannelRow | null> {
  const r = await run.execute(sql`
    SELECT ${WATCH_COLS} FROM calendar_watch_channels
    WHERE connection_id = ${connectionId} AND status = 'active'
    ORDER BY created_at DESC LIMIT 1
  `);
  const row = r.rows[0] as Record<string, unknown> | undefined;
  return row ? mapWatchRow(row) : null;
}

function isChannelExpired(ch: Pick<WatchChannelRow, "expires_at">, now: Date): boolean {
  if (!ch.expires_at) return false;
  const ms = new Date(String(ch.expires_at)).getTime();
  return Number.isFinite(ms) && ms <= now.getTime();
}

function hashChannelToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Timing-safe check of a presented token against the stored hash.
 *  Both sides are hashed first, so lengths always match and no raw
 *  token is ever stored or compared. */
export function channelTokenMatches(presented: string, storedHash: string): boolean {
  const a = Buffer.from(hashChannelToken(presented), "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/* ── Register / renew ────────────────────────────────────────────── */

export type WatchEnsureOutcome =
  | { status: "not_configured" }
  | { status: "absent" }
  | { status: "no_connection" }
  | { status: "active"; channelId: string; expiresAt: string | null }
  | { status: "registered"; channelId: string; expiresAt: string | null }
  | { status: "failed"; error: string };

/**
 * Make sure a connected creator has a live watch channel:
 *  - healthy channel (outside the renewal window) → left alone;
 *  - no channel, expiring channel, or expired channel → a NEW
 *    channel is registered first, then the old one is marked
 *    ('expired' if its time ran out, else 'stopped') and stopped
 *    at Google best-effort — the standard renew-by-replace flow,
 *    so there is never a gap with no channel on the way.
 * Never throws: failures come back as { status: 'failed' } and the
 * poll reconcile remains the sync path meanwhile.
 */
export async function ensureWatchChannel(
  run: SqlRunner,
  userId: string,
  opts: { now?: Date; force?: boolean } = {},
): Promise<WatchEnsureOutcome> {
  const now = opts.now ?? new Date();
  const cfg = getCalendarWatchConfig();
  if (!cfg.configured || !cfg.address) return { status: "not_configured" };
  if (!(await calendarSyncAvailable(run)) || !(await calendarWatchAvailable(run))) return { status: "absent" };
  const conn = await fetchFullConnection(run, userId);
  if (!conn || conn.status === "disconnected") return { status: "no_connection" };

  const existing = await fetchActiveWatchChannel(run, conn.id);
  if (existing && !opts.force && !isChannelExpired(existing, now)) {
    const expMs = existing.expires_at ? new Date(String(existing.expires_at)).getTime() : NaN;
    if (!Number.isFinite(expMs) || expMs - now.getTime() > WATCH_RENEW_WINDOW_MS) {
      return {
        status: "active",
        channelId: existing.channel_id,
        expiresAt: existing.expires_at ? new Date(String(existing.expires_at)).toISOString() : null,
      };
    }
  }

  const channelId = randomUUID();
  const token = randomBytes(32).toString("hex");
  try {
    const accessToken = await usableAccessToken(run, conn);
    const watch = await getGoogleCalendarClient().watchEvents({
      accessToken, calendarId: conn.calendar_id, channelId, token,
      address: cfg.address, ttlSec: WATCH_CHANNEL_TTL_SEC,
    });
    const expiresAt = new Date(watch.expirationMs).toISOString();
    await run.execute(sql`
      INSERT INTO calendar_watch_channels
        (connection_id, user_id, channel_id, resource_id, token_hash, calendar_id, address, status, expires_at)
      VALUES (${conn.id}, ${userId}, ${channelId}, ${watch.resourceId}, ${hashChannelToken(token)},
              ${conn.calendar_id}, ${cfg.address}, 'active', ${expiresAt})
    `);
    if (existing && existing.channel_id !== channelId) {
      const wasExpired = isChannelExpired(existing, now);
      await run.execute(sql`
        UPDATE calendar_watch_channels SET status = ${wasExpired ? "expired" : "stopped"}, updated_at = now()
        WHERE id = ${existing.id}
      `);
      if (existing.resource_id) {
        await getGoogleCalendarClient().stopChannel({
          accessToken, channelId: existing.channel_id, resourceId: existing.resource_id,
        }).catch(() => undefined); // already replaced; a failed stop just lets it expire
      }
    }
    return { status: "registered", channelId, expiresAt };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (existing) {
      await run.execute(sql`
        UPDATE calendar_watch_channels SET last_error = ${message.slice(0, 500)}, updated_at = now() WHERE id = ${existing.id}
      `).catch(() => undefined);
    }
    logger.error({ err, userId }, "[calendar-sync] watch channel registration failed (polling fallback stands)");
    return { status: "failed", error: message };
  }
}

/**
 * Renewal sweep: replace every active channel that is expired or
 * inside the renewal window. Rides the reconcile pass (which calls
 * ensureWatchChannel per connection); this standalone form exists
 * for the route/tests and for connections the reconcile's status
 * filter skips. Returns null pre-migration (tables absent).
 */
export async function renewExpiringWatchChannels(
  run: SqlRunner,
  opts: { now?: Date } = {},
): Promise<{ checked: number; renewed: number; failures: number } | null> {
  if (!(await calendarSyncAvailable(run)) || !(await calendarWatchAvailable(run))) return null;
  const now = opts.now ?? new Date();
  const horizon = new Date(now.getTime() + WATCH_RENEW_WINDOW_MS).toISOString();
  const rows = await run.execute(sql`
    SELECT DISTINCT user_id FROM calendar_watch_channels
    WHERE status = 'active' AND (expires_at IS NULL OR expires_at <= ${horizon})
  `);
  const result = { checked: 0, renewed: 0, failures: 0 };
  for (const row of rows.rows as Array<Record<string, unknown>>) {
    result.checked += 1;
    const out = await ensureWatchChannel(run, String(row["user_id"]), { now });
    if (out.status === "registered" || out.status === "active") result.renewed += 1;
    else if (out.status === "failed") result.failures += 1;
  }
  return result;
}

/* ── Stop (disconnect path) ──────────────────────────────────────── */

async function stopWatchChannelsForConnection(run: SqlRunner, conn: FullConnection): Promise<number> {
  if (!(await calendarWatchAvailable(run))) return 0;
  const r = await run.execute(sql`
    SELECT ${WATCH_COLS} FROM calendar_watch_channels
    WHERE connection_id = ${conn.id} AND status = 'active'
  `);
  let stopped = 0;
  let accessToken: string | null = null;
  try {
    accessToken = await usableAccessToken(run, conn);
  } catch { accessToken = null; }
  for (const row of r.rows as Array<Record<string, unknown>>) {
    const ch = mapWatchRow(row);
    if (accessToken && ch.resource_id) {
      await getGoogleCalendarClient().stopChannel({
        accessToken, channelId: ch.channel_id, resourceId: ch.resource_id,
      }).catch(() => undefined);
    }
    await run.execute(sql`
      UPDATE calendar_watch_channels SET status = 'stopped', updated_at = now() WHERE id = ${ch.id}
    `);
    stopped += 1;
  }
  return stopped;
}

/* ── The doorbell: inbound notification handling ─────────────────── */

export interface CalendarNotificationHeaders {
  channelId?: string | null;
  channelToken?: string | null;
  resourceId?: string | null;
  resourceState?: string | null;
}

export type CalendarNotificationOutcome =
  | { status: "not_configured" }
  | { status: "absent" }
  | { status: "unknown_channel" }
  | { status: "bad_token" }
  | { status: "sync_message"; userId: string }
  | { status: "synced"; userId: string; busyRanges: number }
  | { status: "expired_fallback"; userId: string; busyRanges: number; renewed: boolean }
  | { status: "failed"; userId: string; error: string };

/**
 * Handle one Google doorbell notification. The notification is
 * verified (channel id + token hash + resource id), then:
 *  - 'sync' resource state (Google's registration handshake) → ack
 *    only, no sync — nothing changed yet;
 *  - a live channel → the v1 incremental sync for that creator
 *    (busy pull over the reconcile horizon) runs immediately;
 *  - an EXPIRED channel → the same pull still runs (the poll path
 *    is the fallback — a late doorbell never loses the update) and
 *    a fresh channel is registered to replace the dead one.
 * Unknown channels and bad tokens change nothing and sync nothing.
 */
export async function handleCalendarNotification(
  run: SqlRunner,
  headers: CalendarNotificationHeaders,
  opts: { now?: Date; horizonDays?: number } = {},
): Promise<CalendarNotificationOutcome> {
  const now = opts.now ?? new Date();
  if (!getCalendarSyncConfig().configured) return { status: "not_configured" };
  if (!(await calendarSyncAvailable(run)) || !(await calendarWatchAvailable(run))) return { status: "absent" };
  const channelId = headers.channelId?.trim() || "";
  if (!channelId) return { status: "unknown_channel" };
  const ch = await fetchWatchChannelByChannelId(run, channelId);
  if (!ch) return { status: "unknown_channel" };
  const presented = headers.channelToken ?? "";
  if (!presented || !channelTokenMatches(presented, ch.token_hash)) return { status: "bad_token" };
  if (headers.resourceId && ch.resource_id && headers.resourceId !== ch.resource_id) {
    return { status: "bad_token" };
  }

  await run.execute(sql`
    UPDATE calendar_watch_channels SET last_notification_at = ${now.toISOString()}, updated_at = now() WHERE id = ${ch.id}
  `).catch(() => undefined);

  const expired = ch.status !== "active" || isChannelExpired(ch, now);
  if (expired) {
    await run.execute(sql`
      UPDATE calendar_watch_channels SET status = 'expired', updated_at = now() WHERE id = ${ch.id}
    `).catch(() => undefined);
  } else if (headers.resourceState === "sync") {
    return { status: "sync_message", userId: ch.user_id };
  }

  /* Doorbell → incremental sync: the v1 busy pull for this creator
     over the reconcile horizon. This is the entire payload of a
     notification — Google sent no event data to apply. */
  const horizonDays = opts.horizonDays ?? 31;
  let busyRanges = 0;
  try {
    busyRanges = await pullExternalBusy(run, {
      userId: ch.user_id, fromUtc: now, toUtc: new Date(now.getTime() + horizonDays * 86_400_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markConnectionError(run, ch.user_id);
    logger.error({ err, userId: ch.user_id }, "[calendar-sync] doorbell-triggered sync failed (recorded on the connection)");
    return { status: "failed", userId: ch.user_id, error: message };
  }

  if (expired) {
    const renewed = await ensureWatchChannel(run, ch.user_id, { now, force: true });
    return {
      status: "expired_fallback",
      userId: ch.user_id,
      busyRanges,
      renewed: renewed.status === "registered" || renewed.status === "active",
    };
  }
  return { status: "synced", userId: ch.user_id, busyRanges };
}

/* Poller throttle: the reconcile rides the existing job-poller tick
   but only runs its own pass on the reconcile cadence. */
const RECONCILE_INTERVAL_MS = Math.max(60_000, Number(process.env["CALENDAR_SYNC_RECONCILE_MS"] ?? String(15 * 60_000)));
let lastReconcileAt = 0;

export async function runCalendarReconcileSweep(nowMs: number = Date.now()): Promise<ReconcileResult | null> {
  if (nowMs - lastReconcileAt < RECONCILE_INTERVAL_MS) return null;
  lastReconcileAt = nowMs;
  return reconcileCalendarSync(db);
}
