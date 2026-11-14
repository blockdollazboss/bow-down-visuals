/**
 * Route tests for content reports (Stack-4 #3; guest filing added
 * under the owner-approved Moderation and Takedown Rules, Nov 11,
 * 2026):
 *   POST  /api/reports              file a report (anyone — the
 *                                   approved rules let guests report
 *                                   too; a guest row carries a NULL
 *                                   reporter)
 *   GET   /api/admin/reports        the admin queue (DMCA-bench twin)
 *   PATCH /api/admin/reports/:id    move a report through its workflow
 *
 * THE CONTRACT PINNED HERE:
 * - Anyone can file at POST: a valid Bearer token names the reporter;
 *   no token (or one that does not verify) files as a guest with
 *   reporter_user_id NULL and NEVER 401s. The admin rails keep the
 *   DMCA gate exactly (guest 401, member-not-admin 403, allowlist
 *   unset = fail-closed 403 for everyone).
 * - The target must EXIST and match its claimed type. "comment"
 *   resolves across the real comment stores (post thread replies,
 *   profile_comments, media_comments, group_forum_replies); "post"
 *   resolves across posts, group_posts, and group_forum_threads
 *   (moderation follow-on, Nov 11, 2026 — the group surfaces render
 *   those rows as posts); "story" resolves across the stories
 *   table, owned through the story's profile (stories report lane,
 *   Nov 11, 2026); a top-level post filed as a comment — or
 *   a reply filed as a post — is a 404, never a queued row against
 *   the wrong thing.
 * - Nobody reports their own content (owner resolved server-side
 *   from the target row, never trusted from the client): 400.
 * - One OPEN report per (reporter, target): re-filing while the
 *   first is still new/reviewing returns the open row with
 *   { duplicate: true } and stores NO second row; once the first is
 *   decided (actioned/dismissed), filing again lands a fresh row.
 *   The fake's contentReports registration models migration 0174's
 *   partial unique index via uniqueWhen (open statuses only).
 * - The admin queue is newest-first with the full DTO, ?status=
 *   filters, and an unknown status is a 400 — never a fake-empty
 *   queue. PATCH validation mirrors the DMCA bench (400 bad status /
 *   malformed id, 404 missing row).
 *
 * Fake db: the shared _reach-fake-db store, same as the DMCA suite.
 * The per-user report rate limiter (30 / 15 min) is no obstacle:
 * identity-sensitive tests reuse MEMBER; everything else files as a
 * fresh reporter id per test.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

const ADMIN_ID = "00000000-0000-4000-8000-0000000000a1";
const MEMBER_ID = "00000000-0000-4000-8000-0000000000a2";
const OWNER_ID = "00000000-0000-4000-8000-0000000000a3";
const COMMENTER_ID = "00000000-0000-4000-8000-0000000000a4";
const ADMIN_EMAIL = "king@example.test";
const MEMBER_EMAIL = "member@example.test";

const PROFILE_ID = "00000000-0000-4000-8000-0000000000b1";
const REPORTER_PROFILE_ID = "00000000-0000-4000-8000-0000000000b2";
const POST_ID = "00000000-0000-4000-8000-0000000000c1";
const REPLY_ID = "00000000-0000-4000-8000-0000000000c2";
const OWN_POST_ID = "00000000-0000-4000-8000-0000000000c3";
const WALL_COMMENT_ID = "00000000-0000-4000-8000-0000000000d1";
const MEDIA_COMMENT_ID = "00000000-0000-4000-8000-0000000000d2";
const MEDIA_ID = "00000000-0000-4000-8000-0000000000d3";
const GROUP_POST_ID = "00000000-0000-4000-8000-0000000000d4";
const FORUM_THREAD_ID = "00000000-0000-4000-8000-0000000000d5";
const FORUM_REPLY_ID = "00000000-0000-4000-8000-0000000000d6";
const GROUP_ID = "00000000-0000-4000-8000-0000000000d7";
const CHANNEL_ID = "00000000-0000-4000-8000-0000000000d8";
const STORY_ID = "00000000-0000-4000-8000-0000000000d9";
const STORY_NOCAPTION_ID = "00000000-0000-4000-8000-0000000000da";
const OWN_STORY_ID = "00000000-0000-4000-8000-0000000000db";
const MISSING_ID = "00000000-0000-4000-8000-0000000000e9";

const h = vi.hoisted(() => ({ fake: null as any }));

vi.mock("../../middlewares/require-auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const user = req.headers["x-test-user"];
    if (!user) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    req.userId = String(user);
    req.userEmail = req.headers["x-test-email"] ? String(req.headers["x-test-email"]) : undefined;
    next();
  },
}));

/* The report rail's optional auth verifies the Bearer token through
   lib/live-ws (the social.ts pattern). In this suite the token IS
   the test user id the req() helper sends; anything else — including
   the literal "bogus-token" — does not verify and files as a guest. */
vi.mock("../../lib/live-ws", () => ({
  verifyAccessToken: async (token: string) =>
    token && token !== "bogus-token" ? { userId: token, email: null } : null,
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

import adminRouter from "../admin";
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
  app.use("/api", adminRouter);
  app.use("/api", reportsRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});

type Who = { id: string; email: string } | null;
const ADMIN: Who = { id: ADMIN_ID, email: ADMIN_EMAIL };
const MEMBER: Who = { id: MEMBER_ID, email: MEMBER_EMAIL };

let filerSeq = 0;
/** A distinct reporter identity for tests where the filer's identity
 *  is not the point (keeps the per-user rate limiter out of the way
 *  and proves idempotency is per-reporter, not global). */
function freshFiler(): Who {
  filerSeq += 1;
  return { id: `00000000-0000-4000-8000-${String(0xf000 + filerSeq).padStart(12, "0")}`, email: `filer${filerSeq}@example.test` };
}

async function req(method: string, path: string, who: Who, body?: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (who) {
    headers["x-test-user"] = who.id;
    headers["x-test-email"] = who.email;
    /* The report rail reads the Bearer token (optional auth); the
       admin rails read x-test-user via the requireAuth mock. Members
       send both so each rail sees its own credential. */
    headers["authorization"] = `Bearer ${who.id}`;
  }
  const r = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, json: json as any };
}

function seedWorld() {
  h.fake.seed("creatorProfiles", [
    { id: PROFILE_ID, userId: OWNER_ID, slug: "owner-one", displayName: "Owner One" },
    { id: REPORTER_PROFILE_ID, userId: MEMBER_ID, slug: "reporter-one", displayName: "Reporter One" },
  ]);
  h.fake.seed("posts", [
    { id: POST_ID, profileId: PROFILE_ID, kind: "post", body: "Buy my mixtape now — streaming everywhere, link in bio" },
    { id: REPLY_ID, profileId: PROFILE_ID, kind: "thread_reply", body: "a heated reply in the thread" },
    { id: OWN_POST_ID, profileId: REPORTER_PROFILE_ID, kind: "post", body: "the reporter's own post" },
  ]);
  h.fake.seed("profileComments", [
    { id: WALL_COMMENT_ID, profileId: PROFILE_ID, authorUserId: COMMENTER_ID, body: "shout on the wall" },
  ]);
  h.fake.seed("mediaComments", [
    { id: MEDIA_COMMENT_ID, mediaId: MEDIA_ID, authorUserId: COMMENTER_ID, body: "comment under the track" },
  ]);
  h.fake.seed("groupPosts", [
    { id: GROUP_POST_ID, groupId: GROUP_ID, authorUserId: COMMENTER_ID, body: "a post in the crew feed" },
  ]);
  h.fake.seed("groupForumThreads", [
    { id: FORUM_THREAD_ID, channelId: CHANNEL_ID, groupId: GROUP_ID, authorUserId: COMMENTER_ID, title: "Best mic for a small room?", body: "Looking for picks under $200." },
  ]);
  h.fake.seed("groupForumReplies", [
    { id: FORUM_REPLY_ID, threadId: FORUM_THREAD_ID, groupId: GROUP_ID, authorUserId: COMMENTER_ID, body: "a reply in the forum thread" },
  ]);
  h.fake.seed("stories", [
    { id: STORY_ID, profileId: PROFILE_ID, mediaUrl: "https://cdn.example.test/story1.jpg", mediaKind: "image", caption: "backstage at the studio tonight" },
    { id: STORY_NOCAPTION_ID, profileId: PROFILE_ID, mediaUrl: "https://cdn.example.test/story2.jpg", mediaKind: "image", caption: "" },
    { id: OWN_STORY_ID, profileId: REPORTER_PROFILE_ID, mediaUrl: "https://cdn.example.test/story3.jpg", mediaKind: "image", caption: "the reporter's own story" },
  ]);
}

const reportRows = () => h.fake.store("contentReports").rows as any[];

beforeEach(() => {
  h.fake.clear();
  seedWorld();
  process.env["ADMIN_EMAILS"] = ADMIN_EMAIL;
});

describe("POST /api/reports — filing", () => {
  it("files a GUEST report: 201, reporter stored NULL (approved rules: anyone can report, including guests)", async () => {
    const res = await req("POST", "/api/reports", null, { target_type: "post", target_id: POST_ID, reason: "spam" });
    expect(res.status).toBe(201);
    expect(res.json.report.reporterUserId).toBeNull();
    expect(reportRows()).toHaveLength(1);
    expect(reportRows()[0].reporterUserId).toBeNull();
    expect(reportRows()[0].targetOwnerUserId).toBe(OWNER_ID);
  });

  it("a token that does not verify files as a guest too — never a 401", async () => {
    const r = await fetch(`${base}/api/reports`, {
      method: "POST",
      headers: { "Content-Type": "application/json", authorization: "Bearer bogus-token" },
      body: JSON.stringify({ target_type: "profile", target_id: PROFILE_ID, reason: "scam" }),
    });
    expect(r.status).toBe(201);
    const json = (await r.json()) as any;
    expect(json.report.reporterUserId).toBeNull();
  });

  it("a guest 404s on a missing target and stores nothing", async () => {
    const res = await req("POST", "/api/reports", null, { target_type: "post", target_id: MISSING_ID, reason: "spam" });
    expect(res.status).toBe(404);
    expect(reportRows()).toHaveLength(0);
  });

  it("files a post report: 201, owner + summary snapshot stored, status new", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), {
      target_type: "post", target_id: POST_ID, reason: "spam", note: "third time today",
    });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({
      targetType: "post",
      targetId: POST_ID,
      targetOwnerUserId: OWNER_ID,
      targetSummary: "Buy my mixtape now — streaming everywhere, link in bio",
      reason: "spam",
      note: "third time today",
      status: "new",
    });
    expect(reportRows()).toHaveLength(1);
    expect(reportRows()[0].reporterUserId).toBe(res.json.report.reporterUserId);
  });

  it("stores a null note when none is given", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: POST_ID, reason: "harassment" });
    expect(res.status).toBe(201);
    expect(res.json.report.note).toBeNull();
  });

  it("resolves a thread reply filed as a comment, owned via its profile", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: REPLY_ID, reason: "harassment" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetType: "comment", targetId: REPLY_ID, targetOwnerUserId: OWNER_ID, targetSummary: "a heated reply in the thread" });
  });

  it("resolves a Shout Wall (profile_comments) comment", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: WALL_COMMENT_ID, reason: "hate_speech" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetOwnerUserId: COMMENTER_ID, targetSummary: "shout on the wall" });
  });

  it("resolves a media comment", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: MEDIA_COMMENT_ID, reason: "scam" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetOwnerUserId: COMMENTER_ID, targetSummary: "comment under the track" });
  });

  it("resolves a group feed post (group_posts) filed as a post", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: GROUP_POST_ID, reason: "spam" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetType: "post", targetId: GROUP_POST_ID, targetOwnerUserId: COMMENTER_ID, targetSummary: "a post in the crew feed" });
  });

  it("resolves a group forum thread filed as a post, summary led by its title", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: FORUM_THREAD_ID, reason: "scam" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetType: "post", targetId: FORUM_THREAD_ID, targetOwnerUserId: COMMENTER_ID, targetSummary: "Best mic for a small room? — Looking for picks under $200." });
  });

  it("resolves a group forum reply filed as a comment", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: FORUM_REPLY_ID, reason: "harassment" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetType: "comment", targetId: FORUM_REPLY_ID, targetOwnerUserId: COMMENTER_ID, targetSummary: "a reply in the forum thread" });
  });

  it("a guest can file on a group post too — 201, reporter NULL", async () => {
    const res = await req("POST", "/api/reports", null, { target_type: "post", target_id: GROUP_POST_ID, reason: "spam" });
    expect(res.status).toBe(201);
    expect(res.json.report.reporterUserId).toBeNull();
    expect(reportRows()[0].targetOwnerUserId).toBe(COMMENTER_ID);
  });

  it("404s a forum reply filed as a post and a group post filed as a comment (type must match the store)", async () => {
    const replyAsPost = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: FORUM_REPLY_ID, reason: "spam" });
    expect(replyAsPost.status).toBe(404);
    const groupPostAsComment = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: GROUP_POST_ID, reason: "spam" });
    expect(groupPostAsComment.status).toBe(404);
    const threadAsComment = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: FORUM_THREAD_ID, reason: "spam" });
    expect(threadAsComment.status).toBe(404);
    expect(reportRows()).toHaveLength(0);
  });

  it("400s reporting your own group post and your own forum reply", async () => {
    const commenter: Who = { id: COMMENTER_ID, email: "commenter@example.test" };
    const ownGroupPost = await req("POST", "/api/reports", commenter, { target_type: "post", target_id: GROUP_POST_ID, reason: "spam" });
    expect(ownGroupPost.status).toBe(400);
    expect(ownGroupPost.json.error).toMatch(/own content/);
    const ownReply = await req("POST", "/api/reports", commenter, { target_type: "comment", target_id: FORUM_REPLY_ID, reason: "spam" });
    expect(ownReply.status).toBe(400);
    expect(ownReply.json.error).toMatch(/own content/);
    expect(reportRows()).toHaveLength(0);
  });

  it("resolves a story filed as a story, owned through its profile, summary naming the author + caption", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "story", target_id: STORY_ID, reason: "sexual_content" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({
      targetType: "story",
      targetId: STORY_ID,
      targetOwnerUserId: OWNER_ID,
      targetSummary: "Story by Owner One: backstage at the studio tonight",
    });
    expect(reportRows()).toHaveLength(1);
  });

  it("a story with no caption still names its author in the summary", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "story", target_id: STORY_NOCAPTION_ID, reason: "spam" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetType: "story", targetOwnerUserId: OWNER_ID, targetSummary: "Story by Owner One" });
  });

  it("a guest can file on a story too — 201, reporter NULL", async () => {
    const res = await req("POST", "/api/reports", null, { target_type: "story", target_id: STORY_ID, reason: "violence" });
    expect(res.status).toBe(201);
    expect(res.json.report.reporterUserId).toBeNull();
    expect(reportRows()[0].targetType).toBe("story");
    expect(reportRows()[0].targetOwnerUserId).toBe(OWNER_ID);
  });

  it("files a profile report with the display name as the summary", async () => {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "profile", target_id: PROFILE_ID, reason: "copyright" });
    expect(res.status).toBe(201);
    expect(res.json.report).toMatchObject({ targetType: "profile", targetOwnerUserId: OWNER_ID, targetSummary: "Owner One" });
  });
});

describe("POST /api/reports — honesty rails", () => {
  it("404s a nonexistent post, comment, profile, and story — and stores nothing", async () => {
    for (const target_type of ["post", "comment", "profile", "story"] as const) {
      const res = await req("POST", "/api/reports", freshFiler(), { target_type, target_id: MISSING_ID, reason: "spam" });
      expect(res.status).toBe(404);
    }
    expect(reportRows()).toHaveLength(0);
  });

  it("404s a story filed as a post or comment, and a post filed as a story (type must match the store)", async () => {
    const storyAsPost = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: STORY_ID, reason: "spam" });
    expect(storyAsPost.status).toBe(404);
    const storyAsComment = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: STORY_ID, reason: "spam" });
    expect(storyAsComment.status).toBe(404);
    const postAsStory = await req("POST", "/api/reports", freshFiler(), { target_type: "story", target_id: POST_ID, reason: "spam" });
    expect(postAsStory.status).toBe(404);
    expect(reportRows()).toHaveLength(0);
  });

  it("400s reporting your own story", async () => {
    const ownStory = await req("POST", "/api/reports", MEMBER, { target_type: "story", target_id: OWN_STORY_ID, reason: "spam" });
    expect(ownStory.status).toBe(400);
    expect(ownStory.json.error).toMatch(/own content/);
    expect(reportRows()).toHaveLength(0);
  });

  it("404s a reply filed as a post and a post filed as a comment (type must match)", async () => {
    const asPost = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: REPLY_ID, reason: "spam" });
    expect(asPost.status).toBe(404);
    const asComment = await req("POST", "/api/reports", freshFiler(), { target_type: "comment", target_id: POST_ID, reason: "spam" });
    expect(asComment.status).toBe(404);
    expect(reportRows()).toHaveLength(0);
  });

  it("400s reporting your own post, your own comment, and your own profile", async () => {
    const ownPost = await req("POST", "/api/reports", MEMBER, { target_type: "post", target_id: OWN_POST_ID, reason: "spam" });
    expect(ownPost.status).toBe(400);
    expect(ownPost.json.error).toMatch(/own content/);
    const ownProfile = await req("POST", "/api/reports", MEMBER, { target_type: "profile", target_id: REPORTER_PROFILE_ID, reason: "spam" });
    expect(ownProfile.status).toBe(400);
    expect(ownProfile.json.error).toMatch(/own profile/);
    expect(reportRows()).toHaveLength(0);
  });

  it("400s a reason outside the fixed list, an unknown target type, a malformed id, and an over-long note", async () => {
    const badReason = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: POST_ID, reason: "rudeness" });
    expect(badReason.status).toBe(400);
    const badType = await req("POST", "/api/reports", freshFiler(), { target_type: "video", target_id: POST_ID, reason: "spam" });
    expect(badType.status).toBe(400);
    const badId = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: "not-a-uuid", reason: "spam" });
    expect(badId.status).toBe(400);
    const longNote = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: POST_ID, reason: "spam", note: "x".repeat(501) });
    expect(longNote.status).toBe(400);
    expect(reportRows()).toHaveLength(0);
  });
});

describe("POST /api/reports — one open report per (reporter, target)", () => {
  it("re-filing while open returns the same row as a duplicate and stores no second row", async () => {
    const first = await req("POST", "/api/reports", MEMBER, { target_type: "post", target_id: POST_ID, reason: "spam" });
    expect(first.status).toBe(201);
    const second = await req("POST", "/api/reports", MEMBER, { target_type: "post", target_id: POST_ID, reason: "copyright" });
    expect(second.status).toBe(200);
    expect(second.json.duplicate).toBe(true);
    expect(second.json.report.id).toBe(first.json.report.id);
    expect(reportRows()).toHaveLength(1);
    /* The open row keeps its original reason — a duplicate filing
       never rewrites the report already in the queue. */
    expect(reportRows()[0].reason).toBe("spam");
  });

  it("a different member filing on the same target is NOT a duplicate", async () => {
    const a = await req("POST", "/api/reports", MEMBER, { target_type: "post", target_id: POST_ID, reason: "spam" });
    const b = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: POST_ID, reason: "spam" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.json.report.id).not.toBe(a.json.report.id);
    expect(reportRows()).toHaveLength(2);
  });

  it("once the open report is decided, the same member may file again — a fresh row", async () => {
    const first = await req("POST", "/api/reports", MEMBER, { target_type: "post", target_id: POST_ID, reason: "spam" });
    expect(first.status).toBe(201);
    const decided = await req("PATCH", `/api/admin/reports/${first.json.report.id}`, ADMIN, { status: "dismissed" });
    expect(decided.status).toBe(200);
    const again = await req("POST", "/api/reports", MEMBER, { target_type: "post", target_id: POST_ID, reason: "spam" });
    expect(again.status).toBe(201);
    expect(again.json.report.id).not.toBe(first.json.report.id);
    expect(reportRows()).toHaveLength(2);
  });
});

describe("GET /api/admin/reports — the queue", () => {
  it("401s a guest, 403s a member, and 403s everyone when ADMIN_EMAILS is unset (fail-closed)", async () => {
    expect((await req("GET", "/api/admin/reports", null)).status).toBe(401);
    expect((await req("GET", "/api/admin/reports", MEMBER)).status).toBe(403);
    delete process.env["ADMIN_EMAILS"];
    expect((await req("GET", "/api/admin/reports", ADMIN)).status).toBe(403);
  });

  it("an empty queue is an honest empty list", async () => {
    const res = await req("GET", "/api/admin/reports", ADMIN);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ reports: [] });
  });

  it("returns the full DTO newest-first", async () => {
    h.fake.seed("contentReports", [
      { id: "00000000-0000-4000-8000-000000000101", reporterUserId: MEMBER_ID, targetType: "post", targetId: POST_ID, targetOwnerUserId: OWNER_ID, targetSummary: "older", reason: "spam", note: null, status: "new", createdAt: new Date("2026-10-01T00:00:00Z") },
      { id: "00000000-0000-4000-8000-000000000102", reporterUserId: MEMBER_ID, targetType: "profile", targetId: PROFILE_ID, targetOwnerUserId: OWNER_ID, targetSummary: "newer", reason: "copyright", note: "looks like my brand", status: "reviewing", createdAt: new Date("2026-10-02T00:00:00Z") },
    ]);
    const res = await req("GET", "/api/admin/reports", ADMIN);
    expect(res.status).toBe(200);
    expect(res.json.reports.map((r: any) => r.targetSummary)).toEqual(["newer", "older"]);
    /* The row's key set includes "moderation" since the ladder
       build (moderation-enforcement 2/4): every queue row carries
       its content owner's ladder state (or null) so the bench can
       show the next rung. Pinned here so the DTO can't grow a
       silent extra field either way. */
    expect(Object.keys(res.json.reports[0]).sort()).toEqual(
      ["createdAt", "id", "moderation", "note", "reason", "reporterUserId", "status", "targetId", "targetOwnerUserId", "targetSummary", "targetType"].sort(),
    );
  });

  it("filters by status and 400s an unknown status instead of faking an empty queue", async () => {
    h.fake.seed("contentReports", [
      { id: "00000000-0000-4000-8000-000000000101", reporterUserId: MEMBER_ID, targetType: "post", targetId: POST_ID, targetOwnerUserId: OWNER_ID, targetSummary: "one", reason: "spam", note: null, status: "new", createdAt: new Date("2026-10-01T00:00:00Z") },
      { id: "00000000-0000-4000-8000-000000000102", reporterUserId: MEMBER_ID, targetType: "post", targetId: POST_ID, targetOwnerUserId: OWNER_ID, targetSummary: "two", reason: "spam", note: null, status: "actioned", createdAt: new Date("2026-10-02T00:00:00Z") },
    ]);
    const only = await req("GET", "/api/admin/reports?status=actioned", ADMIN);
    expect(only.status).toBe(200);
    expect(only.json.reports).toHaveLength(1);
    expect(only.json.reports[0].targetSummary).toBe("two");
    const bogus = await req("GET", "/api/admin/reports?status=bogus", ADMIN);
    expect(bogus.status).toBe(400);
  });
});

describe("PATCH /api/admin/reports/:id — the workflow", () => {
  async function fileOne(): Promise<string> {
    const res = await req("POST", "/api/reports", freshFiler(), { target_type: "post", target_id: POST_ID, reason: "spam" });
    expect(res.status).toBe(201);
    return res.json.report.id as string;
  }

  it("moves a report new → reviewing and the queue shows the new state", async () => {
    const id = await fileOne();
    const moved = await req("PATCH", `/api/admin/reports/${id}`, ADMIN, { status: "reviewing" });
    expect(moved.status).toBe(200);
    expect(moved.json.report.status).toBe("reviewing");
    const queue = await req("GET", "/api/admin/reports?status=reviewing", ADMIN);
    expect(queue.json.reports.map((r: any) => r.id)).toEqual([id]);
  });

  it("401s a guest and 403s a member — and the row does not move", async () => {
    const id = await fileOne();
    expect((await req("PATCH", `/api/admin/reports/${id}`, null, { status: "actioned" })).status).toBe(401);
    expect((await req("PATCH", `/api/admin/reports/${id}`, MEMBER, { status: "actioned" })).status).toBe(403);
    expect(reportRows()[0].status).toBe("new");
  });

  it("400s an invalid status and a malformed id; 404s a missing report", async () => {
    const id = await fileOne();
    expect((await req("PATCH", `/api/admin/reports/${id}`, ADMIN, { status: "banned" })).status).toBe(400);
    expect((await req("PATCH", "/api/admin/reports/not-a-uuid", ADMIN, { status: "reviewing" })).status).toBe(400);
    expect((await req("PATCH", `/api/admin/reports/${MISSING_ID}`, ADMIN, { status: "reviewing" })).status).toBe(404);
    expect(reportRows()[0].status).toBe("new");
  });
});
