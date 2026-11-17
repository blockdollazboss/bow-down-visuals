/**
 * calendar-webhook (Final Stack item 10, migration 0349) — v2 watch
 * channel suite. Runs against pg-mem with 0346's DDL + 0349's DDL
 * (CALENDAR_WATCH_CHANNELS_SQL) and a MOCKED Google client — no live
 * Google calls, ever.
 *
 * Covers: channel registration (token stored ONLY as a hash),
 * idempotent ensure, renewal-by-replace inside the renewal window,
 * the renewal sweep, token verification (bad token / unknown
 * channel / wrong resource id sync NOTHING), doorbell → incremental
 * sync, the 'sync' handshake ack, expired-channel fallback (pull
 * still runs + a fresh channel is registered), disconnect stopping
 * the channel, registration failure honesty (mode stays 'poll'),
 * pre-migration degradation, and NOT_CONFIGURED honesty.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHash, randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "./test-db";
import {
  __setGoogleCalendarClient,
  type GoogleCalendarClient,
} from "../google-calendar-client";
import {
  CALENDAR_SYNC_TABLES_SQL,
  CALENDAR_WATCH_CHANNELS_SQL,
  __resetCalendarSyncProbe,
  calendarWatchAvailable,
  channelTokenMatches,
  disconnectConnection,
  ensureWatchChannel,
  fetchExternalBusyRanges,
  getConnectStatus,
  handleCalendarNotification,
  reconcileCalendarSync,
  renewExpiringWatchChannels,
  saveConnectionFromOAuth,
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

/* ── Mock Google client with watch-channel support ───────────────── */
function makeMockGoogle() {
  const channels = new Map<string, { resourceId: string; token: string; address: string }>();
  const calls = { watch: 0, stop: 0, freeBusy: 0 };
  const flags = { failWatch: false };
  let busy: Array<{ startUtc: string; endUtc: string }> = [];
  let seq = 0;
  const client: GoogleCalendarClient = {
    async exchangeCode() {
      return { accessToken: "ya29.mock-access", refreshToken: "mock-refresh", expiresInSec: 3600, scope: "calendar.events", email: "creator@gmail.com" };
    },
    async refreshAccessToken() {
      return { accessToken: "ya29.mock-refreshed", expiresInSec: 3600, scope: "calendar.events" };
    },
    async createEvent() { return { id: "evt-mock" }; },
    async updateEvent({ eventId }) { return { id: eventId }; },
    async deleteEvent() { /* no-op */ },
    async freeBusy() {
      calls.freeBusy += 1;
      return busy;
    },
    async watchEvents({ channelId, token, address }) {
      calls.watch += 1;
      if (flags.failWatch) throw new Error("watch failed (mock)");
      const resourceId = `res-${++seq}`;
      channels.set(channelId, { resourceId, token, address });
      return { resourceId, expirationMs: Date.now() + 604_800_000 };
    },
    async stopChannel({ channelId }) {
      calls.stop += 1;
      channels.delete(channelId);
    },
  };
  return { client, channels, calls, flags, setBusy: (b: typeof busy) => { busy = b; } };
}

let t: TestDb;
let mock: ReturnType<typeof makeMockGoogle>;
const savedEnv: Record<string, string | undefined> = {};

function freshDb(withSync: boolean, withWatch: boolean) {
  t = createTestDb();
  t.mem.public.registerFunction({
    name: "gen_random_uuid",
    args: [],
    returns: "uuid" as never,
    impure: true,
    implementation: () => randomUUID(),
  });
  t.mem.public.none(DDL);
  if (withSync) t.mem.public.none(CALENDAR_SYNC_TABLES_SQL);
  if (withWatch) t.mem.public.none(CALENDAR_WATCH_CHANNELS_SQL);
  __resetCalendarSyncProbe();
}

async function seedBase() {
  await t.db.execute(sql`INSERT INTO creator_profiles (id, user_id) VALUES (${PROFILE}, ${CREATOR})`);
  await t.db.execute(sql`INSERT INTO store_products (id, profile_id) VALUES (${PRODUCT}, ${PROFILE})`);
}

async function connectCreator() {
  await saveConnectionFromOAuth(t.db, {
    userId: CREATOR, profileId: PROFILE, email: "creator@gmail.com",
    accessToken: "ya29.mock-access", refreshToken: "mock-refresh",
    expiresInSec: 3600, scope: "https://www.googleapis.com/auth/calendar.events",
  });
}

async function channelRow(channelId?: string) {
  const r = channelId
    ? await t.db.execute(sql`SELECT * FROM calendar_watch_channels WHERE channel_id = ${channelId} LIMIT 1`)
    : await t.db.execute(sql`SELECT * FROM calendar_watch_channels ORDER BY created_at DESC LIMIT 1`);
  return r.rows[0] as Record<string, unknown> | undefined;
}

beforeEach(() => {
  for (const k of ["GOOGLE_CALENDAR_CLIENT_ID", "GOOGLE_CALENDAR_CLIENT_SECRET", "GOOGLE_CALENDAR_REDIRECT_URI", "GOOGLE_CALENDAR_WEBHOOK_URL", "PUBLIC_BASE_URL", "SOCIAL_TOKEN_KEY"]) {
    savedEnv[k] = process.env[k];
  }
  process.env["GOOGLE_CALENDAR_CLIENT_ID"] = "mock-client-id";
  process.env["GOOGLE_CALENDAR_CLIENT_SECRET"] = "mock-client-secret";
  process.env["GOOGLE_CALENDAR_REDIRECT_URI"] = "https://example.test/api/calendar-sync/callback";
  delete process.env["GOOGLE_CALENDAR_WEBHOOK_URL"];
  delete process.env["PUBLIC_BASE_URL"];
  process.env["SOCIAL_TOKEN_KEY"] = "a".repeat(64);
  mock = makeMockGoogle();
  __setGoogleCalendarClient(mock.client);
  freshDb(true, true);
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  __setGoogleCalendarClient(null);
});

/* ── Registration ────────────────────────────────────────────────── */

describe("watch channel registration", () => {
  it("registers a channel; the token is stored ONLY as its SHA-256 hash", async () => {
    await seedBase();
    await connectCreator();
    const out = await ensureWatchChannel(t.db, CREATOR);
    expect(out.status).toBe("registered");
    expect(mock.calls.watch).toBe(1);

    const row = await channelRow();
    expect(row).toBeDefined();
    expect(row!["status"]).toBe("active");
    expect(row!["address"]).toBe("https://example.test/api/calendar-sync/webhook");
    const mockChannel = mock.channels.get(String(row!["channel_id"]))!;
    expect(mockChannel).toBeDefined();
    /* The raw token appears NOWHERE in the stored row. */
    expect(JSON.stringify(row)).not.toContain(mockChannel.token);
    expect(row!["token_hash"]).toBe(createHash("sha256").update(mockChannel.token).digest("hex"));
    expect(channelTokenMatches(mockChannel.token, String(row!["token_hash"]))).toBe(true);
    expect(channelTokenMatches("wrong-token", String(row!["token_hash"]))).toBe(false);

    const status = await getConnectStatus(t.db, CREATOR);
    expect(status.state).toBe("connected");
    expect(status.reconcileMode).toBe("webhook");
  });

  it("ensure is idempotent while the channel is healthy", async () => {
    await seedBase();
    await connectCreator();
    expect((await ensureWatchChannel(t.db, CREATOR)).status).toBe("registered");
    expect((await ensureWatchChannel(t.db, CREATOR)).status).toBe("active");
    expect(mock.calls.watch).toBe(1);
  });

  it("no connection → no channel, honest no_connection", async () => {
    await seedBase();
    expect((await ensureWatchChannel(t.db, CREATOR)).status).toBe("no_connection");
    expect(mock.calls.watch).toBe(0);
  });

  it("a failed registration is a visible failure — the mode honestly stays 'poll'", async () => {
    await seedBase();
    await connectCreator();
    mock.flags.failWatch = true;
    const out = await ensureWatchChannel(t.db, CREATOR);
    expect(out.status).toBe("failed");
    const status = await getConnectStatus(t.db, CREATOR);
    expect(status.state).toBe("connected");
    expect(status.reconcileMode).toBe("poll");
  });

  it("the reconcile sweep registers channels for connected creators", async () => {
    await seedBase();
    await connectCreator();
    const result = await reconcileCalendarSync(t.db);
    expect(result!.watchChannels).toBe(1);
    expect(await channelRow()).toBeDefined();
    expect((await getConnectStatus(t.db, CREATOR)).reconcileMode).toBe("webhook");
  });
});

/* ── Renewal ─────────────────────────────────────────────────────── */

describe("channel renewal", () => {
  it("a channel inside the renewal window is replaced: new registered, old stopped", async () => {
    await seedBase();
    await connectCreator();
    const first = await ensureWatchChannel(t.db, CREATOR);
    expect(first.status).toBe("registered");
    const firstId = (first as { channelId: string }).channelId;
    /* Force the live channel into the renewal window (1h left). */
    await t.db.execute(sql`
      UPDATE calendar_watch_channels SET expires_at = ${new Date(Date.now() + 3_600_000).toISOString()} WHERE channel_id = ${firstId}
    `);
    const second = await ensureWatchChannel(t.db, CREATOR);
    expect(second.status).toBe("registered");
    expect((second as { channelId: string }).channelId).not.toBe(firstId);
    expect(mock.calls.watch).toBe(2);
    expect(mock.calls.stop).toBe(1);
    expect((await channelRow(firstId))!["status"]).toBe("stopped");
    expect((await getConnectStatus(t.db, CREATOR)).reconcileMode).toBe("webhook");
  });

  it("the renewal sweep only touches channels inside the window", async () => {
    await seedBase();
    await connectCreator();
    await ensureWatchChannel(t.db, CREATOR);
    expect(await renewExpiringWatchChannels(t.db)).toEqual({ checked: 0, renewed: 0, failures: 0 });
    await t.db.execute(sql`
      UPDATE calendar_watch_channels SET expires_at = ${new Date(Date.now() - 60_000).toISOString()}
    `);
    const swept = await renewExpiringWatchChannels(t.db);
    expect(swept!.checked).toBe(1);
    expect(swept!.renewed).toBe(1);
    expect(mock.calls.watch).toBe(2);
  });
});

/* ── The doorbell ────────────────────────────────────────────────── */

describe("doorbell notifications", () => {
  async function registeredChannel() {
    await seedBase();
    await connectCreator();
    const out = await ensureWatchChannel(t.db, CREATOR);
    const channelId = (out as { channelId: string }).channelId;
    const mockChannel = mock.channels.get(channelId)!;
    return { channelId, token: mockChannel.token, resourceId: mockChannel.resourceId };
  }

  it("a verified doorbell triggers the incremental sync (busy pull) right away", async () => {
    const { channelId, token, resourceId } = await registeredChannel();
    mock.setBusy([{ startUtc: "2026-01-05T14:30:00.000Z", endUtc: "2026-01-05T15:00:00.000Z" }]);
    const out = await handleCalendarNotification(t.db, {
      channelId, channelToken: token, resourceId, resourceState: "exists",
    }, { now: new Date("2026-01-01T00:00:00.000Z") });
    expect(out.status).toBe("synced");
    expect(mock.calls.freeBusy).toBe(1);
    expect(await fetchExternalBusyRanges(t.db, PRODUCT)).toEqual([
      { startUtc: "2026-01-05T14:30:00.000Z", endUtc: "2026-01-05T15:00:00.000Z" },
    ]);
    const row = await channelRow(channelId);
    expect(row!["last_notification_at"]).not.toBeNull();
  });

  it("the 'sync' handshake is acked without a sync", async () => {
    const { channelId, token, resourceId } = await registeredChannel();
    const out = await handleCalendarNotification(t.db, {
      channelId, channelToken: token, resourceId, resourceState: "sync",
    });
    expect(out.status).toBe("sync_message");
    expect(mock.calls.freeBusy).toBe(0);
  });

  it("a bad token syncs NOTHING", async () => {
    const { channelId, resourceId } = await registeredChannel();
    mock.setBusy([{ startUtc: "2026-01-05T14:30:00.000Z", endUtc: "2026-01-05T15:00:00.000Z" }]);
    const out = await handleCalendarNotification(t.db, {
      channelId, channelToken: "forged-token", resourceId, resourceState: "exists",
    });
    expect(out.status).toBe("bad_token");
    expect(mock.calls.freeBusy).toBe(0);
    expect(await fetchExternalBusyRanges(t.db, PRODUCT)).toEqual([]);
  });

  it("an unknown channel and a wrong resource id are rejected", async () => {
    const { channelId, token } = await registeredChannel();
    expect((await handleCalendarNotification(t.db, {
      channelId: randomUUID(), channelToken: token, resourceState: "exists",
    })).status).toBe("unknown_channel");
    expect((await handleCalendarNotification(t.db, {
      channelId, channelToken: token, resourceId: "res-someone-else", resourceState: "exists",
    })).status).toBe("bad_token");
    expect(mock.calls.freeBusy).toBe(0);
  });

  it("an EXPIRED channel falls back to the pull and renews itself", async () => {
    const { channelId, token, resourceId } = await registeredChannel();
    await t.db.execute(sql`
      UPDATE calendar_watch_channels SET expires_at = ${new Date(Date.now() - 60_000).toISOString()} WHERE channel_id = ${channelId}
    `);
    mock.setBusy([{ startUtc: "2026-01-05T14:30:00.000Z", endUtc: "2026-01-05T15:00:00.000Z" }]);
    const out = await handleCalendarNotification(t.db, {
      channelId, channelToken: token, resourceId, resourceState: "exists",
    });
    expect(out.status).toBe("expired_fallback");
    if (out.status === "expired_fallback") {
      expect(out.busyRanges).toBe(1);
      expect(out.renewed).toBe(true);
    }
    /* The update was NOT lost even though the channel was dead. */
    expect(await fetchExternalBusyRanges(t.db, PRODUCT)).toHaveLength(1);
    expect((await channelRow(channelId))!["status"]).toBe("expired");
    expect(mock.calls.watch).toBe(2);
    expect((await getConnectStatus(t.db, CREATOR)).reconcileMode).toBe("webhook");
  });
});

/* ── Disconnect ──────────────────────────────────────────────────── */

describe("disconnect", () => {
  it("stops the live channel and the mode falls back to poll", async () => {
    await seedBase();
    await connectCreator();
    const out = await ensureWatchChannel(t.db, CREATOR);
    const channelId = (out as { channelId: string }).channelId;
    expect(await disconnectConnection(t.db, CREATOR)).toBe(true);
    expect(mock.calls.stop).toBe(1);
    expect((await channelRow(channelId))!["status"]).toBe("stopped");
    const status = await getConnectStatus(t.db, CREATOR);
    expect(status.state).toBe("disconnected");
    expect(status.reconcileMode).toBe("poll");
  });
});

/* ── Honesty: NOT_CONFIGURED + pre-migration ─────────────────────── */

describe("honest absence", () => {
  it("no OAuth client env → NOT_CONFIGURED everywhere, nothing fake-registers", async () => {
    await seedBase();
    await connectCreator();
    delete process.env["GOOGLE_CALENDAR_CLIENT_ID"];
    expect((await ensureWatchChannel(t.db, CREATOR)).status).toBe("not_configured");
    expect((await handleCalendarNotification(t.db, { channelId: "x", channelToken: "y" })).status).toBe("not_configured");
    expect(mock.calls.watch).toBe(0);
    const status = await getConnectStatus(t.db, CREATOR);
    expect(status.state).toBe("unconfigured");
    expect(status.reconcileMode).toBe("poll");
  });

  it("no HTTPS webhook address derivable → channels stay unregistered, mode stays poll", async () => {
    await seedBase();
    await connectCreator();
    process.env["GOOGLE_CALENDAR_REDIRECT_URI"] = "http://example.test/api/calendar-sync/callback";
    expect((await ensureWatchChannel(t.db, CREATOR)).status).toBe("not_configured");
    expect(mock.calls.watch).toBe(0);
    expect((await getConnectStatus(t.db, CREATOR)).reconcileMode).toBe("poll");
  });

  it("pre-migration (watch table absent): everything degrades to the v1 poll, never throws", async () => {
    freshDb(true, false);
    await seedBase();
    await connectCreator();
    expect(await calendarWatchAvailable(t.db)).toBe(false);
    expect((await ensureWatchChannel(t.db, CREATOR)).status).toBe("absent");
    expect((await handleCalendarNotification(t.db, { channelId: "x", channelToken: "y" })).status).toBe("absent");
    expect(await renewExpiringWatchChannels(t.db)).toBeNull();
    const status = await getConnectStatus(t.db, CREATOR);
    expect(status.state).toBe("connected");
    expect(status.reconcileMode).toBe("poll");
    /* And the v1 reconcile still runs clean without the table. */
    const result = await reconcileCalendarSync(t.db);
    expect(result).not.toBeNull();
    expect(result!.watchChannels).toBe(0);
  });
});
