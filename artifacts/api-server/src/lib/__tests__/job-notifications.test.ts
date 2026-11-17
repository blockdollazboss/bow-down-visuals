/**
 * $0 verification suite for the exactly-once notification gate.
 *
 * UNIQUE(job_type, job_id) + INSERT … ON CONFLICT DO NOTHING means a job can
 * never produce a second ping, and the delivered_at flip is atomic so two
 * relays racing the same row still yield exactly one user-facing ping.
 */
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  __setJobNotificationsDb,
  ackJobNotification,
  createJobNotification,
  DELIVERED_NOTIFICATION_RETENTION_DAYS,
  listPendingNotifications,
  pruneDeliveredJobNotifications,
} from "../job-notifications";
import { createTestDb, type TestDb } from "./test-db";

let h: TestDb;

beforeEach(() => {
  h = createTestDb();
  __setJobNotificationsDb(h.db);
});

afterEach(() => {
  __setJobNotificationsDb(null);
});

function notif(jobId: string) {
  return {
    jobType: "lip_sync" as const,
    jobId,
    userId: randomUUID(),
    status: "completed" as const,
    title: "Lip sync ready",
    message: "done",
  };
}

describe("createJobNotification", () => {
  it("records the first notification and reports created=true", async () => {
    const created = await createJobNotification(notif("job-1"));
    expect(created).toBe(true);
    const pending = await listPendingNotifications();
    expect(pending).toHaveLength(1);
    expect(pending[0].jobId).toBe("job-1");
  });

  it("a second notification for the same job is a no-op — exactly once", async () => {
    const jobId = randomUUID();
    expect(await createJobNotification(notif(jobId))).toBe(true);
    expect(await createJobNotification(notif(jobId))).toBe(false);
    expect(await createJobNotification(notif(jobId))).toBe(false);
    expect(await listPendingNotifications()).toHaveLength(1);
  });

  it("different jobs each get their own notification", async () => {
    expect(await createJobNotification(notif("job-a"))).toBe(true);
    expect(await createJobNotification(notif("job-b"))).toBe(true);
    expect(await listPendingNotifications()).toHaveLength(2);
  });

  it("same job id under a different job type is a separate notification", async () => {
    const jobId = randomUUID();
    expect(await createJobNotification(notif(jobId))).toBe(true);
    expect(
      await createJobNotification({ ...notif(jobId), jobType: "export" }),
    ).toBe(true);
  });
});

describe("ackJobNotification", () => {
  it("two relays racing the ack produce exactly one winner", async () => {
    const jobId = randomUUID();
    await createJobNotification(notif(jobId));
    const [id] = (await listPendingNotifications()).map((n) => n.id);
    const [a, b] = await Promise.all([
      ackJobNotification(id, "relay"),
      ackJobNotification(id, "relay"),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await listPendingNotifications()).toHaveLength(0);
  });

  it("acking a missing id returns false", async () => {
    expect(await ackJobNotification(randomUUID(), "relay")).toBe(false);
  });
});

describe("pruneDeliveredJobNotifications", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const daysAgo = (n: number) => new Date(Date.now() - n * DAY_MS).toISOString();

  async function insertRow(jobId: string, createdAt: string, deliveredAt: string | null) {
    await h.db.execute(sql`
      INSERT INTO job_notifications
        (id, job_type, job_id, user_id, status, title, message, delivered_at, delivery_channel, created_at)
      VALUES
        (${randomUUID()}, 'lip_sync', ${jobId}, ${randomUUID()}, 'completed', 't', 'm',
         ${deliveredAt}, ${deliveredAt ? "relay" : null}, ${createdAt})
    `);
  }

  async function remainingJobIds(): Promise<string[]> {
    const res = await h.db.execute(sql`SELECT job_id FROM job_notifications ORDER BY job_id ASC`);
    return (res.rows as Record<string, unknown>[]).map((r) => String(r["job_id"]));
  }

  it("prunes delivered rows older than the retention window", async () => {
    const old = `old-delivered-${randomUUID()}`;
    await insertRow(old, daysAgo(40), daysAgo(40));
    expect(await pruneDeliveredJobNotifications()).toBe(1);
    expect(await remainingJobIds()).toEqual([]);
    // Idempotent: a second pass finds nothing left to prune.
    expect(await pruneDeliveredJobNotifications()).toBe(0);
  });

  it("keeps delivered rows inside the retention window", async () => {
    const fresh = `fresh-delivered-${randomUUID()}`;
    await insertRow(fresh, daysAgo(2), daysAgo(1));
    expect(await pruneDeliveredJobNotifications()).toBe(0);
    expect(await remainingJobIds()).toEqual([fresh]);
  });

  it("never prunes undelivered rows, however old they are", async () => {
    const ancient = `ancient-pending-${randomUUID()}`;
    await insertRow(ancient, daysAgo(365), null);
    expect(await pruneDeliveredJobNotifications()).toBe(0);
    expect(await remainingJobIds()).toEqual([ancient]);
    expect(await listPendingNotifications()).toHaveLength(1);
  });

  it("ages a delivered row from delivered_at, not created_at", async () => {
    const late = `late-delivered-${randomUUID()}`;
    // Created long before the window, but delivered only yesterday.
    await insertRow(late, daysAgo(DELIVERED_NOTIFICATION_RETENTION_DAYS + 30), daysAgo(1));
    expect(await pruneDeliveredJobNotifications()).toBe(0);
    expect(await remainingJobIds()).toEqual([late]);
  });

  it("prunes only the stale delivered rows in a mixed table", async () => {
    const stale = `stale-${randomUUID()}`;
    const fresh = `fresh-${randomUUID()}`;
    const pending = `pending-${randomUUID()}`;
    await insertRow(stale, daysAgo(90), daysAgo(90));
    await insertRow(fresh, daysAgo(3), daysAgo(3));
    await insertRow(pending, daysAgo(90), null);
    expect(await pruneDeliveredJobNotifications()).toBe(1);
    expect(await remainingJobIds()).toEqual([fresh, pending].sort());
  });
});
