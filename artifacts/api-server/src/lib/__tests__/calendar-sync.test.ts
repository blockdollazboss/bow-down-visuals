/**
 * calendar-sync (Stack 20 item 7, Google-only v1) — SOLO API suite.
 *
 * Runs against pg-mem with migration 0346's DDL (CALENDAR_SYNC_TABLES_SQL)
 * and a MOCKED Google client — no live Google calls, ever.
 *
 * Covers: the connect state machine, unconfigured honesty, encrypted
 * token storage, booking → event create/update/delete, busy-pull
 * blocking a slot (external busy wins), reconcile healing a missed
 * delete + retrying a failed create, and pre-migration degradation.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "./test-db";
import { encodeBookingNote, type BookingRecord } from "../booking-note";
import { generateOpenSlots, type BookingAvailability } from "../booking-slots";
import { decryptToken } from "../social-crypto";
import {
  __setGoogleCalendarClient,
  type GoogleCalendarClient,
  type GoogleCalendarEventInput,
} from "../google-calendar-client";
import {
  CALENDAR_SYNC_TABLES_SQL,
  __resetCalendarSyncProbe,
  buildGoogleAuthUrl,
  calendarSyncAvailable,
  deleteBookingCalendarEvent,
  deriveConnectState,
  disconnectConnection,
  fetchExternalBusyRanges,
  getBookingSyncState,
  getConnectStatus,
  pullExternalBusy,
  reconcileCalendarSync,
  saveConnectionFromOAuth,
  syncBookingToCalendar,
} from "../calendar-sync";

const DDL = `
CREATE TABLE creator_profiles (id uuid PRIMARY KEY, user_id uuid NOT NULL);
CREATE TABLE store_products (id uuid PRIMARY KEY, profile_id uuid NOT NULL, kind text NOT NULL DEFAULT 'service');
CREATE TABLE store_orders (
  id uuid PRIMARY KEY, buyer_user_id uuid NOT NULL, profile_id uuid NOT NULL, product_id uuid,
  product_title text NOT NULL DEFAULT '1:1 Coaching Call', product_kind text NOT NULL DEFAULT 'service',
  status text NOT NULL DEFAULT 'completed', fulfillment_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);`;

const CREATOR = randomUUID();
const PROFILE = randomUUID();
const PRODUCT = randomUUID();
const BUYER = randomUUID();
const SLOT = "2026-01-05T14:30:00.000Z"; // Mon 09:30 EST

/* ── Mock Google client ──────────────────────────────────────────── */
interface MockEvent extends GoogleCalendarEventInput { id: string }
function makeMockGoogle() {
  const events = new Map<string, MockEvent>();
  let seq = 0;
  const calls = { create: 0, update: 0, del: 0, freeBusy: 0 };
  const flags = { failCreate: false, failDelete: false };
  let busy: Array<{ startUtc: string; endUtc: string }> = [];
  const client: GoogleCalendarClient = {
    async exchangeCode() {
      return { accessToken: "ya29.mock-access", refreshToken: "mock-refresh", expiresInSec: 3600, scope: "calendar.events", email: "creator@gmail.com" };
    },
    async refreshAccessToken() {
      return { accessToken: "ya29.mock-refreshed", expiresInSec: 3600, scope: "calendar.events" };
    },
    async createEvent({ event }) {
      calls.create += 1;
      if (flags.failCreate) throw new Error("Google is having a bad day (mock)");
      const id = `evt-${++seq}`;
      events.set(id, { ...event, id });
      return { id };
    },
    async updateEvent({ eventId, event }) {
      calls.update += 1;
      events.set(eventId, { ...event, id: eventId });
      return { id: eventId };
    },
    async deleteEvent({ eventId }) {
      calls.del += 1;
      if (flags.failDelete) throw new Error("delete failed (mock)");
      events.delete(eventId);
    },
    async freeBusy() {
      calls.freeBusy += 1;
      return busy;
    },
    /* v2 watch-channel stubs (exercised by calendar-webhook.test.ts
       with its own mock; these keep this suite's mock complete). */
    async watchEvents() {
      return { resourceId: "mock-resource", expirationMs: Date.now() + 604_800_000 };
    },
    async stopChannel() { /* no-op */ },
  };
  return { client, events, calls, flags, setBusy: (b: typeof busy) => { busy = b; } };
}

let t: TestDb;
let mock: ReturnType<typeof makeMockGoogle>;
const savedEnv: Record<string, string | undefined> = {};

function freshDb(withTables: boolean) {
  t = createTestDb();
  t.mem.public.registerFunction({
    name: "gen_random_uuid",
    args: [],
    returns: "uuid" as never,
    impure: true,
    implementation: () => randomUUID(),
  });
  t.mem.public.none(DDL);
  if (withTables) t.mem.public.none(CALENDAR_SYNC_TABLES_SQL);
  __resetCalendarSyncProbe();
}

async function seedBase() {
  await t.db.execute(sql`INSERT INTO creator_profiles (id, user_id) VALUES (${PROFILE}, ${CREATOR})`);
  await t.db.execute(sql`INSERT INTO store_products (id, profile_id) VALUES (${PRODUCT}, ${PROFILE})`);
}

async function seedBooking(st: BookingRecord["st"] = "confirmed", slot = SLOT): Promise<string> {
  const s = new Date(slot);
  const rec: BookingRecord = {
    v: 1, s: s.toISOString(), e: new Date(s.getTime() + 30 * 60_000).toISOString(),
    ctz: "America/New_York", btz: "UTC", st,
  };
  const id = randomUUID();
  await t.db.execute(sql`
    INSERT INTO store_orders (id, buyer_user_id, profile_id, product_id, status, fulfillment_note)
    VALUES (${id}, ${BUYER}, ${PROFILE}, ${PRODUCT}, ${st === "cancelled" ? "cancelled" : "completed"}, ${encodeBookingNote(rec)})
  `);
  return id;
}

async function connectCreator() {
  await saveConnectionFromOAuth(t.db, {
    userId: CREATOR, profileId: PROFILE, email: "creator@gmail.com",
    accessToken: "ya29.mock-access", refreshToken: "mock-refresh",
    expiresInSec: 3600, scope: "https://www.googleapis.com/auth/calendar.events",
  });
}

beforeEach(() => {
  for (const k of ["GOOGLE_CALENDAR_CLIENT_ID", "GOOGLE_CALENDAR_CLIENT_SECRET", "GOOGLE_CALENDAR_REDIRECT_URI", "SOCIAL_TOKEN_KEY"]) {
    savedEnv[k] = process.env[k];
  }
  process.env["GOOGLE_CALENDAR_CLIENT_ID"] = "mock-client-id";
  process.env["GOOGLE_CALENDAR_CLIENT_SECRET"] = "mock-client-secret";
  process.env["GOOGLE_CALENDAR_REDIRECT_URI"] = "https://example.test/api/calendar-sync/callback";
  process.env["SOCIAL_TOKEN_KEY"] = "a".repeat(64);
  mock = makeMockGoogle();
  __setGoogleCalendarClient(mock.client);
  freshDb(true);
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  __setGoogleCalendarClient(null);
});

/* ── State machine + honesty ─────────────────────────────────────── */

describe("connect state machine", () => {
  it("derives all four states purely", () => {
    expect(deriveConnectState(false, null).state).toBe("unconfigured");
    expect(deriveConnectState(true, null).state).toBe("disconnected");
    expect(deriveConnectState(true, { status: "disconnected", google_email: null, last_sync_at: null, last_error: null }).state).toBe("disconnected");
    const connected = deriveConnectState(true, { status: "connected", google_email: "creator@gmail.com", last_sync_at: null, last_error: null });
    expect(connected.state).toBe("connected");
    expect(connected.email).toBe("creator@gmail.com");
    expect(deriveConnectState(true, { status: "error", google_email: "creator@gmail.com", last_sync_at: null, last_error: "boom" }).state).toBe("error");
  });

  it("auth URL carries the calendar.events scope and offline access", () => {
    const url = buildGoogleAuthUrl({ clientId: "cid", redirectUri: "https://x.test/cb", state: "s1" });
    expect(url).toContain("calendar.events");
    expect(url).toContain("access_type=offline");
  });

  it("unconfigured honesty: no env client → 'unconfigured' even with a stored connection", async () => {
    await seedBase();
    await connectCreator();
    delete process.env["GOOGLE_CALENDAR_CLIENT_ID"];
    const status = await getConnectStatus(t.db, CREATOR);
    expect(status.state).toBe("unconfigured");
    expect(status.configured).toBe(false);
  });

  it("connect → connected as <email>; disconnect → disconnected with tokens wiped", async () => {
    await seedBase();
    expect((await getConnectStatus(t.db, CREATOR)).state).toBe("disconnected");
    await connectCreator();
    const connected = await getConnectStatus(t.db, CREATOR);
    expect(connected.state).toBe("connected");
    expect(connected.email).toBe("creator@gmail.com");

    /* Tokens are encrypted at rest — the raw row never holds plaintext. */
    const raw = await t.db.execute(sql`SELECT access_token_encrypted, refresh_token_encrypted FROM calendar_connections WHERE user_id = ${CREATOR}`);
    const row = raw.rows[0] as Record<string, unknown>;
    expect(String(row["access_token_encrypted"])).not.toContain("ya29.mock-access");
    expect(decryptToken(String(row["access_token_encrypted"]))).toBe("ya29.mock-access");
    expect(decryptToken(String(row["refresh_token_encrypted"]))).toBe("mock-refresh");

    expect(await disconnectConnection(t.db, CREATOR)).toBe(true);
    expect((await getConnectStatus(t.db, CREATOR)).state).toBe("disconnected");
    const raw2 = await t.db.execute(sql`SELECT access_token_encrypted FROM calendar_connections WHERE user_id = ${CREATOR}`);
    expect((raw2.rows[0] as Record<string, unknown>)["access_token_encrypted"]).toBeNull();
  });
});

/* ── Booking → event sync ────────────────────────────────────────── */

describe("booking → Google event", () => {
  it("a confirmed booking creates the event; a re-sync updates it in place", async () => {
    await seedBase();
    await connectCreator();
    const orderId = await seedBooking("confirmed");
    const first = await syncBookingToCalendar(t.db, orderId);
    expect(first.status).toBe("synced");
    expect(mock.calls.create).toBe(1);
    expect(mock.events.size).toBe(1);
    const event = [...mock.events.values()][0]!;
    expect(event.startUtc).toBe(SLOT);
    expect(event.summary).toContain("1:1 Coaching Call");

    const second = await syncBookingToCalendar(t.db, orderId);
    expect(second.status).toBe("synced");
    expect(mock.calls.create).toBe(1);
    expect(mock.calls.update).toBe(1);
    expect(mock.events.size).toBe(1);

    const state = await getBookingSyncState(t.db, orderId);
    expect(state?.syncStatus).toBe("synced");
    expect(state?.googleEventId).toBe(event.id);
  });

  it("no connection → no event, honest no_connection outcome", async () => {
    await seedBase();
    const orderId = await seedBooking("confirmed");
    expect((await syncBookingToCalendar(t.db, orderId)).status).toBe("no_connection");
    expect(mock.events.size).toBe(0);
  });

  it("a Google failure is a VISIBLE failed sync state — never a fake success", async () => {
    await seedBase();
    await connectCreator();
    mock.flags.failCreate = true;
    const orderId = await seedBooking("confirmed");
    const out = await syncBookingToCalendar(t.db, orderId);
    expect(out.status).toBe("failed");
    const state = await getBookingSyncState(t.db, orderId);
    expect(state?.syncStatus).toBe("failed");
    /* W7-D01: the stored last_error is the house sentence — the raw
       provider text ("bad day") stays in the logger only. */
    expect(state?.lastError).toBe("Calendar sync hit a problem — reconnect Google Calendar to try again.");
    expect(state?.lastError).not.toContain("bad day");
    expect((await getConnectStatus(t.db, CREATOR)).state).toBe("error");
  });

  it("cancellation deletes the event and marks the link deleted", async () => {
    await seedBase();
    await connectCreator();
    const orderId = await seedBooking("confirmed");
    await syncBookingToCalendar(t.db, orderId);
    expect(mock.events.size).toBe(1);
    const out = await deleteBookingCalendarEvent(t.db, orderId);
    expect(out.status).toBe("synced");
    expect(mock.events.size).toBe(0);
    expect((await getBookingSyncState(t.db, orderId))?.syncStatus).toBe("deleted");
  });
});

/* ── Busy pull blocks slots ──────────────────────────────────────── */

describe("external busy blocks slots", () => {
  const AV: BookingAvailability = {
    timezone: "America/New_York",
    weekly: [{ weekday: 1, start: "09:00", end: "11:00" }],
  };
  const RANGE = { fromUtc: new Date("2026-01-04T00:00:00.000Z"), toUtc: new Date("2026-01-07T00:00:00.000Z"), now: new Date("2026-01-01T00:00:00.000Z") };

  it("a pulled busy range joins the taken set and the slot disappears (external busy wins)", async () => {
    await seedBase();
    await connectCreator();
    mock.setBusy([{ startUtc: "2026-01-05T14:30:00.000Z", endUtc: "2026-01-05T15:00:00.000Z" }]);
    const stored = await pullExternalBusy(t.db, {
      userId: CREATOR, fromUtc: new Date("2026-01-01T00:00:00.000Z"), toUtc: new Date("2026-02-01T00:00:00.000Z"),
    });
    expect(stored).toBe(1);
    const busy = await fetchExternalBusyRanges(t.db, PRODUCT);
    expect(busy).toEqual([{ startUtc: "2026-01-05T14:30:00.000Z", endUtc: "2026-01-05T15:00:00.000Z" }]);

    const open = generateOpenSlots({ availability: AV, durationMin: 30, taken: busy, ...RANGE });
    expect(open.map((s) => s.startUtc)).toEqual([
      "2026-01-05T14:00:00.000Z",
      "2026-01-05T15:00:00.000Z",
      "2026-01-05T15:30:00.000Z",
    ]);
  });

  it("disconnect clears the busy cache so a disconnected calendar stops blocking", async () => {
    await seedBase();
    await connectCreator();
    mock.setBusy([{ startUtc: "2026-01-05T14:30:00.000Z", endUtc: "2026-01-05T15:00:00.000Z" }]);
    await pullExternalBusy(t.db, { userId: CREATOR, fromUtc: new Date("2026-01-01T00:00:00.000Z"), toUtc: new Date("2026-02-01T00:00:00.000Z") });
    expect(await fetchExternalBusyRanges(t.db, PRODUCT)).toHaveLength(1);
    await disconnectConnection(t.db, CREATOR);
    expect(await fetchExternalBusyRanges(t.db, PRODUCT)).toEqual([]);
  });
});

/* ── Reconcile ───────────────────────────────────────────────────── */

describe("reconcile (poll-based)", () => {
  it("heals a missed delete: a cancelled booking's lingering event is deleted", async () => {
    await seedBase();
    await connectCreator();
    const orderId = await seedBooking("confirmed");
    await syncBookingToCalendar(t.db, orderId);
    expect(mock.events.size).toBe(1);
    /* The booking is cancelled while the delete never lands (the
       cancel hook's delete is simulated as missed by flipping only
       the order, exactly the state reconcile exists to heal). */
    const cancelled: BookingRecord = {
      v: 1, s: SLOT, e: new Date(new Date(SLOT).getTime() + 30 * 60_000).toISOString(),
      ctz: "America/New_York", btz: "UTC", st: "cancelled", ca: "buyer", cx: new Date().toISOString(), rf: "refunded",
    };
    await t.db.execute(sql`
      UPDATE store_orders SET status = 'cancelled', fulfillment_note = ${encodeBookingNote(cancelled)} WHERE id = ${orderId}
    `);
    const result = await reconcileCalendarSync(t.db);
    expect(result).not.toBeNull();
    expect(result!.healedDeletes).toBeGreaterThanOrEqual(1);
    expect(mock.events.size).toBe(0);
    expect((await getBookingSyncState(t.db, orderId))?.syncStatus).toBe("deleted");
  });

  it("retries a failed create until it lands", async () => {
    await seedBase();
    await connectCreator();
    mock.flags.failCreate = true;
    const orderId = await seedBooking("confirmed");
    expect((await syncBookingToCalendar(t.db, orderId)).status).toBe("failed");
    mock.flags.failCreate = false;
    const result = await reconcileCalendarSync(t.db);
    expect(result!.resynced).toBeGreaterThanOrEqual(1);
    expect(mock.events.size).toBe(1);
    expect((await getBookingSyncState(t.db, orderId))?.syncStatus).toBe("synced");
  });

  it("pulls busy for connected creators", async () => {
    await seedBase();
    await connectCreator();
    mock.setBusy([{ startUtc: "2026-01-06T14:00:00.000Z", endUtc: "2026-01-06T15:00:00.000Z" }]);
    const result = await reconcileCalendarSync(t.db, { now: new Date("2026-01-01T00:00:00.000Z") });
    expect(result!.busyRanges).toBe(1);
    expect(mock.calls.freeBusy).toBeGreaterThanOrEqual(1);
  });
});

/* ── Pre-migration degradation ───────────────────────────────────── */

describe("pre-migration (tables absent)", () => {
  it("everything degrades honestly and never throws", async () => {
    freshDb(false);
    await seedBase();
    expect(await calendarSyncAvailable(t.db)).toBe(false);
    const orderId = await seedBooking("confirmed");
    expect((await syncBookingToCalendar(t.db, orderId)).status).toBe("absent");
    expect((await deleteBookingCalendarEvent(t.db, orderId)).status).toBe("absent");
    expect(await fetchExternalBusyRanges(t.db, PRODUCT)).toEqual([]);
    expect(await reconcileCalendarSync(t.db)).toBeNull();
    expect((await getConnectStatus(t.db, CREATOR)).state).toBe("disconnected");
  });
});
