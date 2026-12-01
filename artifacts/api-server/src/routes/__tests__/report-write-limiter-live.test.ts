/**
 * reportWriteLimiter, fired for real (S1000-E06).
 *
 * Anyone (even signed-out) can file content reports, and the abuse
 * brake on that door (reportWriteLimiter, 30 filings / 15 min,
 * wired at reports.ts:270) was never exercised — filing is covered
 * in content-reports.test.ts but the limit is never hit. Pinned
 * here: the REAL reports router + the REAL limiter (nothing mocked
 * off) over the same shared fake db as the content-reports suite,
 * filing as a guest (the limiter keys guests by IP, and guest rows
 * never dedupe — each of the 31 filings lands against its own
 * seeded post):
 *   - 30 filings land (201 each, 30 rows stored);
 *   - the 31st is a 429 with the limiter's message and stores
 *     nothing more.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const PROFILE_ID = "00000000-0000-4000-8000-0000000000b1";
const OWNER_ID = "00000000-0000-4000-8000-0000000000a3";

const h = vi.hoisted(() => ({ fake: null as any }));

/* The report rail's optional auth verifies the Bearer token through
   lib/live-ws; no token here means every filing is a guest. */
vi.mock("../../lib/live-ws", () => ({
  verifyAccessToken: async () => null,
}));

vi.mock("../../lib/supabase-admin", () => ({
  getSupabaseAdmin: () => {
    throw new Error("supabase must not be touched by the reports routes");
  },
}));

vi.mock("../../lib/payment-record", () => ({
  recordCreditUsageStrict: async () => undefined,
}));

vi.mock("../../lib/objectStorage", () => ({
  refreshSupabaseStorageUrlsDeep: async (v: unknown) => v,
}));

vi.mock("@workspace/db", async (importOriginal) => {
  const actual = await importOriginal<any>();
  const { createFakeDb } = await import("./_reach-fake-db");
  const fake = createFakeDb(
    {
      contentReports: actual.contentReportsTable,
      posts: actual.postsTable,
      creatorProfiles: actual.creatorProfilesTable,
      profileComments: actual.profileCommentsTable,
      mediaComments: actual.mediaCommentsTable,
      groupPosts: actual.groupPostsTable,
      groupForumThreads: actual.groupForumThreadsTable,
      groupForumReplies: actual.groupForumRepliesTable,
      stories: actual.storiesTable,
      artistVaults: actual.artistVaultsTable,
      spotlightInquiries: actual.spotlightInquiriesTable,
      contactMessages: actual.contactMessagesTable,
      dmcaReports: actual.dmcaReportsTable,
    },
    { contentReports: [["reporterUserId", "targetType", "targetId"]] },
    { contentReports: (row: any) => row.status === "new" || row.status === "reviewing" },
  );
  h.fake = fake;
  return { ...actual, db: fake.db };
});

/* NOTE: lib/rate-limit is deliberately NOT mocked here — the real
   reportWriteLimiter is the thing under test. */

import reportsRouter from "../reports";

let base = "";
let server: ReturnType<express.Express["listen"]>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    next();
  });
  app.use("/api", reportsRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  h.fake.clear();
  h.fake.seed("creatorProfiles", [
    { id: PROFILE_ID, userId: OWNER_ID, slug: "owner-one", displayName: "Owner One" },
  ]);
  /* One post per filing: guest rows never dedupe in production,
     but the shared fake's unique index collapses NULL reporters
     to one key — distinct targets keep every filing a fresh row
     either way, so the count below measures the limiter alone. */
  const posts = Array.from({ length: 31 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(0xc100 + i).padStart(12, "0")}`,
    profileId: PROFILE_ID,
    kind: "post",
    body: `post number ${i} — reportable content`,
  }));
  h.fake.seed("posts", posts);
});

const reportRows = () => h.fake.store("contentReports").rows as any[];

async function fileGuestReport(targetId: string) {
  const res = await fetch(`${base}/api/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target_type: "post", target_id: targetId, reason: "spam" }),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json: json as any };
}

describe("reportWriteLimiter on POST /api/reports — live", () => {
  it("lets 30 guest filings through, 429s the 31st, and stores nothing more", async () => {
    for (let i = 0; i < 30; i++) {
      const targetId = `00000000-0000-4000-8000-${String(0xc100 + i).padStart(12, "0")}`;
      const res = await fileGuestReport(targetId);
      expect(res.status).toBe(201);
    }
    expect(reportRows()).toHaveLength(30);
    const lastTargetId = `00000000-0000-4000-8000-${String(0xc100 + 30).padStart(12, "0")}`;
    const over = await fileGuestReport(lastTargetId);
    expect(over.status).toBe(429);
    expect(over.json?.error).toMatch(/Too many reports/i);
    expect(reportRows()).toHaveLength(30);
  });
});
