import { Router, type Request, type Response, type NextFunction } from "express";
import { randomUUID } from "crypto";
import multer from "multer";
import { z } from "zod";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { db } from "@workspace/db";
import {
  groupsTable,
  groupMembersTable,
  groupBansTable,
  groupJoinQuestionsTable,
  groupPostsTable,
  groupForumChannelsTable,
  groupForumThreadsTable,
  groupForumRepliesTable,
  eventsTable,
  eventRsvpsTable,
  conversationsTable,
  messagesTable,
  dmDraftsTable,
  creatorProfilesTable,
  profileVideosTable,
  followsTable,
  notificationsTable,
  fanTiersTable,
  fanMembersTable,
  EVENT_KINDS,
  type Conversation,
} from "@workspace/db";
import { eq, and, or, desc, asc, sql, ne, gt, gte, lt, inArray } from "drizzle-orm";
import { requireAuth } from "../middlewares/require-auth";
import { postingGate } from "../lib/moderation-enforcement";
import { canGroupAction, canAssignRole, normalizeGroupRole, GROUP_ROLE_RANK } from "../lib/group-roles";
import { matchesSearchText, searchTextCondition } from "../lib/search-match";
import { isUndefinedColumn } from "../lib/pg-errors";
import {
  orderFanTiers, evaluateTierGate, buildTierGateKnock,
  type TierGateEvaluation, type TierGateKnock,
} from "../lib/fan-tier-gate";
import { createClient } from "@supabase/supabase-js";
import { mirrorExternalMediaUrl } from "../lib/mirrorMedia";
import { queueDmEmailCapture } from "../lib/keyword-automations";
import { notifyUserEvent, type UserEventInput } from "../lib/push-events";
import { severVideoCallsForConversation } from "./video-calls";
import {
  refreshSupabaseStorageUrlsDeep, refreshSupabaseStorageUrl,
  uploadMediaToSupabaseStorage, isStorageRef,
} from "../lib/objectStorage";

/* Mirror-on-save (2026-10-13 law): group/event covers are re-hosted into
   permanent storage at save time. Read payloads are deep-refreshed so
   stored refs (covers, host avatars) mint fresh signed URLs per read. */

const router = Router();

/** Optional auth: sets req.userId when a valid Bearer token is present, never 401s. */
async function optionalAuth(req: Request): Promise<void> {
  const authHeader = req.headers["authorization"];
  if (!authHeader?.startsWith("Bearer ")) return;
  try {
    const url = process.env["SUPABASE_URL"] ?? process.env["VITE_SUPABASE_URL"] ?? "";
    const key = process.env["SUPABASE_ANON_KEY"] ?? process.env["VITE_SUPABASE_ANON_KEY"] ?? "";
    const client = createClient(url, key, { auth: { persistSession: false } });
    const { data: { user } } = await client.auth.getUser(authHeader.slice(7));
    if (user) req.userId = user.id;
  } catch {
    /* viewer stays anonymous */
  }
}

/** Express types route params as string | string[] — collapse to a single string. */
function param(req: Request, name: string): string {
  const v = req.params[name];
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

/* ─── Creator Streaming Platform — Groups / Events / DMs (Worker 9) ──────
   Route contract (mounted under /api by the parent when adding
   `router.use(communityRouter)` to routes/index.ts):

     Groups:
       POST   /groups                       (auth) create a group
       GET    /groups                       browse (public) — ?q=&mine=<user_id>&member=<user_id>
       GET    /groups/:slug                 group detail + member feed preview
       POST   /groups/:slug/join            (auth)
       POST   /groups/:slug/leave           (auth)
       GET    /groups/:slug/feed            group posts (auth for private)
       POST   /groups/:slug/posts           (auth; member only)
       DELETE /groups/:slug/posts/:postId   (auth; moderator+ on the ladder, or post author)
       DELETE /groups/:slug/members/:userId (auth; admin+ on the ladder, target strictly below the actor; ?ban=1 also bans)
       POST   /groups/:slug/bans            (auth; admin+ on the ladder — ban a member or a non-member; a member is removed as part of the ban)
       GET    /groups/:slug/bans            (auth; admin+ on the ladder — the banned list)
       DELETE /groups/:slug/bans/:userId    (auth; admin+ on the ladder — unban; joining is restored)
       DELETE /groups/:slug/members/:userId (auth; admin+ on the ladder, target strictly below the actor)
       PATCH  /groups/:slug                 (auth; owner/admin — group settings: name, description, cover_url, is_public)
       POST   /groups/:slug/transfer        (auth; owner only — hand ownership to a current member; the two member rows swap rungs and groups.ownerProfileId moves)
     Group forums (0185 — channels inside the group, threads inside a
     channel, replies inside a thread; the group's own visibility and
     role ladder govern every path):
       GET    /groups/:slug/forum/channels                    (public read; private = members)
       POST   /groups/:slug/forum/channels                    (auth; admin+; optional min_fan_tier_id gate)
       PATCH  /groups/:slug/forum/channels/:channelId         (auth; admin+; can set/clear min_fan_tier_id)
       DELETE /groups/:slug/forum/channels/:channelId         (auth; admin+)
       GET    /groups/:slug/forum/channels/:channelId/threads (public read; private = members; tier gate)
       POST   /groups/:slug/forum/channels/:channelId/threads (auth; member only; tier gate)
       GET    /groups/:slug/forum/threads/:threadId           (public read; private = members; tier gate)
       POST   /groups/:slug/forum/threads/:threadId/replies   (auth; member only; tier gate)
     Tier-gated channels (#19): a channel may require a fan
     membership in the GROUP OWNER's fan club at a tier and up
     (min_fan_tier_id). Reads AND writes for non-qualifying viewers
     answer 403 with a `tier_gate` knock payload (what the room is,
     which tier opens it, the existing /memberships?creator= join
     door) — never a bare error, and gated channels still appear in
     the channel list carrying that knock. A lapsed membership ends
     access at read/post time; the member's past threads/replies are
     never deleted or de-attributed by the gate. Group staff
     (moderator+) are exempt — they run the room.
       PATCH  /groups/:slug/forum/threads/:threadId           (auth; moderator+ pin/lock)
       DELETE /groups/:slug/forum/threads/:threadId           (auth; moderator+ or author)
       DELETE /groups/:slug/forum/threads/:threadId/replies/:replyId (auth; moderator+ or author)
     Events:
       POST   /events            (auth; must own a creator_profiles row)
       GET    /events            upcoming (public)
       GET    /events/:id        detail (public)
       POST   /events/:id/rsvp   (auth)
       POST   /events/:id/unrsvp (auth)
     DMs:
       GET    /dm/conversations              (auth) — { inbox, requests }
       POST   /dm/start          { user_id } (auth)
       GET    /dm/:id/messages               (auth; participant only)
       POST   /dm/:id/send       { body, attachment? } (auth; participant; rate-limited)
       POST   /dm/attachments/upload  multipart "file" (auth) — the sender's
                                      own work into permanent storage (2.17)
       POST   /dm/:id/accept                 (auth; request recipient)
       POST   /dm/:id/decline                (auth; request recipient)
       POST   /dm/:id/block                  (auth; participant)
       GET    /dm/:id/draft                  (auth; participant) — my saved reply draft
       PUT    /dm/:id/draft      { body }    (auth; participant) — save (empty body clears)
       DELETE /dm/:id/draft                  (auth; participant) — clear my draft
     Explore:
       GET    /explore  blended trending payload (public)
     Profiles (link-graph glue):
       GET    /profiles/resolve?slug=  slug -> user_id for "Message" deep-links
*/

/* ── Zod schemas ─────────────────────────────────────────────────────────── */

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const slugSchema = z.string().trim().toLowerCase().regex(SLUG_RE,
  "Slug must be 3-40 chars: lowercase letters, numbers, hyphens; no leading/trailing hyphen.");
const uuidSchema = z.string().uuid();

const createGroupSchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(2000).optional().default(""),
  cover_url: z.string().url().max(500).optional().nullable(),
  is_public: z.boolean().optional().default(true),
});

/* Group settings edit (stack1400 ruling #10): the same field rules
   as creation, every field optional, at least one required. cover_url
   present-as-null clears the cover; absent leaves it alone. */
const updateGroupSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(2000).optional(),
  cover_url: z.string().url().max(500).optional().nullable(),
  is_public: z.boolean().optional(),
}).refine((v) => v.name !== undefined || v.description !== undefined || v.cover_url !== undefined || v.is_public !== undefined, {
  message: "Nothing to change.",
});

/* Ownership transfer (stack1400 ruling #10): the target is a user_id,
   like every other member-addressed door in this router. */
const transferGroupSchema = z.object({ user_id: uuidSchema });

const groupPostSchema = z.object({
  body: z.string().trim().min(1).max(2000),
});

/* Group forums (0185). Tags are normalized server-side (lowercase,
   leading # stripped, spaces -> hyphens) and must land in slug shape;
   the raw input cap keeps a pasted sentence from becoming a tag. */
const createForumChannelSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(500).optional().default(""),
  /* Tier gate (#19): the fan tier (of the group owner's fan club)
     this channel requires, and up. Absent/null = open channel. */
  min_fan_tier_id: uuidSchema.nullable().optional(),
});

const updateForumChannelSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().trim().max(500).optional(),
  position: z.number().int().min(0).max(999).optional(),
  /* Present (a tier id) = set the gate; present as null = clear it;
     absent = leave the gate alone. */
  min_fan_tier_id: uuidSchema.nullable().optional(),
}).refine((v) => v.name !== undefined || v.description !== undefined || v.position !== undefined || v.min_fan_tier_id !== undefined, {
  message: "Nothing to change.",
});

const createForumThreadSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(5000),
  tags: z.array(z.string().trim().min(1).max(40)).max(5).optional().default([]),
});

const createForumReplySchema = z.object({
  body: z.string().trim().min(1).max(5000),
});

const forumThreadModerationSchema = z.object({
  is_pinned: z.boolean().optional(),
  is_locked: z.boolean().optional(),
}).refine((v) => v.is_pinned !== undefined || v.is_locked !== undefined, {
  message: "Nothing to change.",
});

const FORUM_TAG_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;

/** Normalize raw tag input to stored shape; null when any tag can't
 *  honestly be one (the caller 400s — never silently drops a tag). */
function normalizeForumTags(raw: string[]): string[] | null {
  const out: string[] = [];
  for (const t of raw) {
    const n = t.trim().toLowerCase().replace(/^#+/, "").replace(/\s+/g, "-");
    if (!FORUM_TAG_RE.test(n)) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

const createEventSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(5000).optional().default(""),
  starts_at: z.string().datetime({ offset: true }),
  kind: z.enum(EVENT_KINDS).optional().default("other"),
  cover_url: z.string().url().max(500).optional().nullable(),
  destination_url: z.string().url().max(500).optional().nullable(),
  ticket_url: z.string().url().max(500).optional().nullable(),
});

const dmStartSchema = z.object({ user_id: uuidSchema });

/* DM attachments (Ring 2, 2.17): one piece of the sender's own work per
   message — a beat (audio), a cover (image) or a clip (video). The size
   caps mirror the site's own upload rules (routes/publish.ts): images
   10 MB, audio/video 80 MB. */
const DM_ATTACHMENT_TYPES = ["audio", "image", "video"] as const;
export type DmAttachmentType = (typeof DM_ATTACHMENT_TYPES)[number];
const DM_ATTACHMENT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const DM_ATTACHMENT_MAX_BYTES = 80 * 1024 * 1024;

const dmAttachmentSchema = z.object({
  /* A permanent storage ref from POST /dm/attachments/upload, or an
     http(s) URL to the sender's own file elsewhere — external URLs are
     mirrored into permanent storage at send time (mirror-on-save). */
  url: z.string().trim().min(1).max(2000),
  type: z.enum(DM_ATTACHMENT_TYPES),
  name: z.string().trim().min(1).max(200),
});

/* A send carries words, a piece of work, or both — never neither. The
   broadcast rail parses { body } only and is unaffected. */
const dmSendSchema = z.object({
  body: z.string().trim().max(2000).optional().default(""),
  attachment: dmAttachmentSchema.optional(),
}).refine((v) => v.body.length > 0 || v.attachment !== undefined, {
  message: "Write something, or attach a piece of your work.",
});

/** The object-name prefix every DM upload for this sender lives under.
 *  A storage-ref attachment is only ever accepted when it sits under
 *  the SENDER's own prefix — nobody can pass off someone else's upload
 *  (or an unrelated site file) as their hand-off. */
function dmUploadPrefix(userId: string): string {
  return `dm/${userId}/`;
}

/** Validate + settle an attachment for storage. Returns the permanent
 *  ref to persist, or an error string. Storage refs must be the
 *  sender's own uploads; external http(s) URLs are mirrored into
 *  permanent storage under the sender (mirror-on-save law) and the
 *  mirrored ref is what persists. Anything else is rejected. */
async function settleDmAttachment(
  attachment: z.infer<typeof dmAttachmentSchema>,
  userId: string,
): Promise<{ ref: string } | { error: string }> {
  const { url, type } = attachment;
  if (isStorageRef(url)) {
    if (!url.includes(`/${dmUploadPrefix(userId)}`)) {
      return { error: "That file isn't one of your own uploads." };
    }
    return { ref: url };
  }
  if (/^https?:\/\//i.test(url)) {
    const mirrored = await mirrorExternalMediaUrl(url, { kind: type, ownerKey: userId });
    if (!mirrored) return { error: "That link didn't resolve to a file." };
    return { ref: mirrored };
  }
  return { error: "Attach a file you uploaded, or a link to your file." };
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */

async function notify(opts: { userId: string; kind: string; title: string; body?: string; link?: string }) {
  try {
    await db.insert(notificationsTable).values({
      userId: opts.userId,
      kind: opts.kind,
      title: opts.title,
      body: opts.body ?? "",
      link: opts.link ?? "",
    });
  } catch (err) {
    // Notifications are fire-and-forget: never fail the main action.
    console.error("[community] notify failed", err);
  }
}

/* ── DM-received push (push wiring #6) ───────────────────────────────────
   A landed DM in an accepted (inbox) thread pings the other
   participant's devices through the one event door (bell always lands;
   the ping obeys the recipient's "messages" preference). The send is
   the authoritative moment — the message row has landed exactly once.
   Request threads are NOT wired here: their first message already
   fired the dm_request bell + ping when the conversation was started,
   and a send in a request thread is that same first message. */
export function buildDmReceivedEvent(opts: {
  partnerId: string;
  senderName: string;
  body: string;
  hasAttachment: boolean;
}): UserEventInput {
  const excerpt = opts.body.trim().slice(0, 120);
  return {
    userId: opts.partnerId,
    category: "messages",
    kind: "dm",
    title: `💬 ${opts.senderName} sent you a message`,
    body: excerpt || (opts.hasAttachment ? "Sent you an attachment." : ""),
    link: "/messages",
  };
}

type DmEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _dmEventNotifier: DmEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setDmEventNotifier(fn: DmEventNotifier | null): void {
  _dmEventNotifier = fn ?? notifyUserEvent;
}

/** Best-effort: a ping failure never fails the send that landed. */
export async function notifyDmReceived(opts: {
  partnerId: string;
  senderName: string;
  body: string;
  hasAttachment: boolean;
}): Promise<void> {
  try {
    await _dmEventNotifier(buildDmReceivedEvent(opts));
  } catch (err) {
    console.error("[community] DM push failed", err);
  }
}

/** The message-request announcement, through the same door (category
 *  "messages", the caller's kind preserved). Best-effort. */
export async function notifyDmRequest(opts: {
  userId: string;
  kind: string;
  title: string;
  body?: string;
  link?: string;
}): Promise<void> {
  try {
    await _dmEventNotifier({
      userId: opts.userId,
      category: "messages",
      kind: opts.kind,
      title: opts.title,
      body: opts.body ?? "",
      link: opts.link ?? "/messages",
    });
  } catch (err) {
    console.error("[community] DM request push failed", err);
  }
}

/* ── Group-join push (stack800 lane 8 — the push-families lane's named
   leftover) ─────────────────────────────────────────────────────────────
   A landed group join rides the event door instead of the bell-only
   helper: the bell still always lands, and the ping obeys the group
   owner's "social" preference (default OFF — a join is a social
   interaction, so it never pings a member who didn't turn social
   pings on). Exactly-once is structural: group_members' primary key
   is (group_id, user_id) and the join route refuses an existing
   member with a 409 before inserting, so this fires exactly once
   per landed join row — no second counter. */
export function buildGroupJoinEvent(opts: {
  ownerUserId: string;
  joinerName: string;
  groupName: string;
  groupSlug: string;
}): UserEventInput {
  return {
    userId: opts.ownerUserId,
    category: "social",
    kind: "group_join",
    title: `🦈 ${opts.joinerName} joined your group "${opts.groupName}"`,
    body: "Your crew is growing — give them a shout.",
    link: `/groups/${opts.groupSlug}`,
  };
}

type GroupJoinEventNotifier = (input: UserEventInput) => Promise<unknown>;
let _groupJoinEventNotifier: GroupJoinEventNotifier = notifyUserEvent;
/** Test seam — never used outside tests. */
export function __setGroupJoinEventNotifier(fn: GroupJoinEventNotifier | null): void {
  _groupJoinEventNotifier = fn ?? notifyUserEvent;
}

/** Best-effort: a ping failure never fails the join that landed. */
export async function notifyGroupJoined(opts: {
  ownerUserId: string;
  joinerName: string;
  groupName: string;
  groupSlug: string;
}): Promise<void> {
  try {
    await _groupJoinEventNotifier(buildGroupJoinEvent(opts));
  } catch (err) {
    console.error("[community] group-join push failed", err);
  }
}

/** Map user ids -> creator profile cards (for link-graph profile links). */
async function profileCards(userIds: string[]): Promise<Record<string, { slug: string; displayName: string; avatarUrl: string | null }>> {
  const uniq = [...new Set(userIds)];
  if (uniq.length === 0) return {};
  const rows = await db.select({
    userId: creatorProfilesTable.userId,
    slug: creatorProfilesTable.slug,
    displayName: creatorProfilesTable.displayName,
    avatarUrl: creatorProfilesTable.avatarUrl,
  })
    .from(creatorProfilesTable)
    .where(inArray(creatorProfilesTable.userId, uniq));
  const out: Record<string, { slug: string; displayName: string; avatarUrl: string | null }> = {};
  /* Avatar values may be storage refs (mirrored at save) — mint fresh URLs. */
  for (const r of rows) {
    out[r.userId] = {
      slug: r.slug,
      displayName: r.displayName,
      avatarUrl: r.avatarUrl ? await refreshSupabaseStorageUrl(r.avatarUrl) : r.avatarUrl,
    };
  }
  return out;
}

/** Canonical participant pair: smaller UUID first (DB CHECK enforces this). */
function canonicalPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

async function getGroupBySlug(slug: string) {
  const rows = await db.select().from(groupsTable).where(eq(groupsTable.slug, slug)).limit(1);
  return rows[0] ?? null;
}

async function membershipRole(groupId: string, userId: string | undefined): Promise<string | null> {
  if (!userId) return null;
  const rows = await db.select({ role: groupMembersTable.role })
    .from(groupMembersTable)
    .where(and(eq(groupMembersTable.groupId, groupId), eq(groupMembersTable.userId, userId)))
    .limit(1);
  return rows[0]?.role ?? null;
}

/* ── Group bans (stack1400 #11) ─────────────────────────────────────────
   A ban is a durable group_bans row, separate from the membership row:
   removal deletes the membership row, and the ban must survive that.
   While the row stands, EVERY entry door refuses the user — direct
   join here, join-request create + review-approve in routes/trust.ts.
   Bans are written only by the ban endpoints below, on an owner/admin's
   command (peace law — never automatic). */
async function groupBanRow(groupId: string, userId: string | undefined) {
  if (!userId) return null;
  const rows = await db.select().from(groupBansTable)
    .where(and(eq(groupBansTable.groupId, groupId), eq(groupBansTable.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

const GROUP_BANNED_ERROR = "You're banned from this group — the crew's admins have closed the door, and it stays closed until they reopen it.";

/** Ladder rank of a stored role value; an unparseable legacy value
 *  ranks below everyone (it can be moderated/removed, never act). */
function roleRank(v: unknown): number {
  const n = normalizeGroupRole(v);
  return n ? GROUP_ROLE_RANK[n] : 0;
}

/** The roles a role edit may land on (ownership never moves through
 *  a role edit — see canAssignRole). */
const ASSIGNABLE_ROLES = ["admin", "moderator", "member"] as const;

async function getMyProfile(userId: string) {
  const rows = await db.select().from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.userId, userId)).limit(1);
  return rows[0] ?? null;
}

/* Group DTO, field-by-field: the frontend group contract (pages/groups.tsx,
   pages/group-detail.tsx) is snake_case — member_count / cover_url /
   is_public. A raw row spread shipped camelCase table keys and
   member_count.toLocaleString() crashed both pages on undefined. */
function toGroupDto(g: typeof groupsTable.$inferSelect) {
  return {
    id: g.id,
    slug: g.slug,
    name: g.name,
    description: g.description,
    cover_url: g.coverUrl,
    owner_profile_id: g.ownerProfileId,
    member_count: g.memberCount,
    is_public: g.isPublic,
    created_at: g.createdAt,
  };
}

/* Event DTO, field-by-field: the frontend event contract (pages/events.tsx,
   pages/event-detail.tsx) is snake_case — starts_at / rsvp_count /
   cover_url / destination_url / ticket_url. A raw row spread shipped
   camelCase table keys: rsvp_count.toLocaleString() crashed both pages
   on undefined, starts_at parsed as "Invalid Date", and the ticket +
   destination links (the page's money path) never rendered. */
function toEventDto(e: typeof eventsTable.$inferSelect) {
  return {
    id: e.id,
    profile_id: e.profileId,
    title: e.title,
    description: e.description,
    starts_at: e.startsAt,
    kind: e.kind,
    cover_url: e.coverUrl,
    destination_url: e.destinationUrl,
    ticket_url: e.ticketUrl,
    rsvp_count: e.rsvpCount,
    created_at: e.createdAt,
  };
}

/* Message DTO, field-by-field: the frontend thread contract
   (pages/messages.tsx) reads created_at for timeAgo() and senderUserId
   for mine-detection. A raw row shipped camelCase createdAt, so
   created_at was undefined and every DM timestamp rendered blank.
   snake_case twins ride along (sender_user_id / conversation_id /
   is_read) to match the other DTOs in this file. */
function toMessageDto(m: typeof messagesTable.$inferSelect) {
  return {
    id: m.id,
    conversation_id: m.conversationId,
    sender_user_id: m.senderUserId,
    senderUserId: m.senderUserId,
    body: m.body,
    /* Attachment triple (2.17): the stored ref rides as-is here; use
       toMessageDtoFresh for payloads a client will actually open —
       it mints a fresh URL from the permanent ref per read. */
    attachment_url: m.attachmentUrl ?? null,
    attachment_type: m.attachmentType ?? null,
    attachment_name: m.attachmentName ?? null,
    is_read: m.isRead,
    created_at: m.createdAt,
  };
}

/** toMessageDto with the attachment ref resolved to a fresh, openable
 *  URL (storage refs expire when signed — the row never stores one). */
async function toMessageDtoFresh(m: typeof messagesTable.$inferSelect) {
  const dto = toMessageDto(m);
  if (dto.attachment_url) {
    dto.attachment_url = (await refreshSupabaseStorageUrl(dto.attachment_url)) ?? dto.attachment_url;
  }
  return dto;
}

/* ── GROUPS ──────────────────────────────────────────────────────────────── */

/** Create a group. The creator becomes owner (member row role='owner'). */
router.post("/groups", requireAuth, async (req, res) => {
  try {
    const body = createGroupSchema.parse(req.body);
    const userId = req.userId!;
    const profile = await getMyProfile(userId);
    const existing = await getGroupBySlug(body.slug);
    if (existing) {
      res.status(409).json({ error: "That group slug is taken — remix it, don't steal it." });
      return;
    }
    const [group] = await db.insert(groupsTable).values({
      slug: body.slug,
      name: body.name,
      description: body.description ?? "",
      coverUrl: (await mirrorExternalMediaUrl(body.cover_url ?? null, { kind: "image", ownerKey: userId })) ?? null,
      ownerProfileId: profile?.id ?? null,
      isPublic: body.is_public ?? true,
    }).returning();
    await db.insert(groupMembersTable).values({ groupId: group.id, userId, role: "owner" });
    await db.update(groupsTable).set({ memberCount: 1 }).where(eq(groupsTable.id, group.id));
    res.status(201).json({ group: await refreshSupabaseStorageUrlsDeep(group) });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] POST /groups failed", err);
    res.status(500).json({ error: "Couldn't start the group — try again." });
  }
});

/** Browse groups. ?q= search, ?mine=<user_id> owned by, ?member=<user_id> joined.
 *  Visibility (the directory rule — the same one /explore applies and
 *  the detail route enforces with its 403): public groups are
 *  browsable by anyone; a PRIVATE group is listed only for its own
 *  members. The detail route hides a private group entirely from
 *  non-members, so this list must not hand out its name, description,
 *  cover or member count either. */
router.get("/groups", async (req, res) => {
  try {
    await optionalAuth(req);
    const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
    const mine = typeof req.query["mine"] === "string" ? req.query["mine"] : "";
    const member = typeof req.query["member"] === "string" ? req.query["member"] : "";
    /* Search text is a WHERE predicate, not a post-filter (search
       truth, Stack1100 Y5): the old form fetched the 100 biggest
       groups and substring-matched the whole query inside that
       window, so a small group could never be found by search at
       all, and "drum circle" matched only the exact phrase. Now
       lib/search-match's token-AND condition runs in the query —
       every word must hit name, slug or description, accent-folded —
       and the 100 cap applies to matches. The member/mine/visibility
       composition below is untouched. */
    const textCond = q
      ? searchTextCondition(
          [sql`${groupsTable.name}`, sql`${groupsTable.slug}`, sql`${groupsTable.description}`],
          q,
        )
      : undefined;
    let rows = await db
      .select()
      .from(groupsTable)
      .where(textCond)
      .orderBy(desc(groupsTable.memberCount))
      .limit(100);
    if (q) {
      /* The same shared rule applied again in JS: the SQL predicate
         owns the window, this re-check keeps the handler's contract
         independent of which layer a given read path honours. */
      rows = rows.filter((g) => matchesSearchText([g.name, g.slug, g.description].join("\n"), q));
    }
    if (member) {
      const memRows = await db.select({ groupId: groupMembersTable.groupId })
        .from(groupMembersTable).where(eq(groupMembersTable.userId, member));
      const ids = new Set(memRows.map((r) => r.groupId));
      rows = rows.filter((g) => ids.has(g.id));
    }
    // ?mine=<user_id>: groups whose owner profile belongs to the user
    if (mine) {
      const profiles = await db.select({ id: creatorProfilesTable.id })
        .from(creatorProfilesTable).where(eq(creatorProfilesTable.userId, mine));
      const pids = new Set(profiles.map((p) => p.id));
      rows = rows.filter((g) => g.ownerProfileId != null && pids.has(g.ownerProfileId));
    }
    // Visibility scope (see the route comment): private groups ride
    // along only when the VIEWER is a member. Guests see public only —
    // including through ?member=/?mine= views of someone else's crews.
    if (!req.userId) {
      rows = rows.filter((g) => g.isPublic);
    } else {
      const myRows = await db.select({ groupId: groupMembersTable.groupId })
        .from(groupMembersTable).where(eq(groupMembersTable.userId, req.userId));
      const myIds = new Set(myRows.map((r) => r.groupId));
      rows = rows.filter((g) => g.isPublic || myIds.has(g.id));
    }
    res.json({ groups: await refreshSupabaseStorageUrlsDeep(rows.map(toGroupDto)) });
  } catch (err) {
    console.error("[community] GET /groups failed", err);
    res.status(500).json({ error: "Couldn't load groups — try again." });
  }
});

/** Group detail: about, owner profile link, member preview, viewer role. */
router.get("/groups/:slug", async (req, res) => {
  try {
    await optionalAuth(req);
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const viewerRole = await membershipRole(group.id, req.userId);
    // Private groups hide everything from non-members.
    if (!group.isPublic && !viewerRole) {
      res.status(403).json({ error: "This crew runs private — join to see inside." });
      return;
    }
    // Owner profile card (link graph: group -> owner profile)
    let ownerProfile: { slug: string; displayName: string } | null = null;
    if (group.ownerProfileId) {
      const pr = await db.select({ slug: creatorProfilesTable.slug, displayName: creatorProfilesTable.displayName })
        .from(creatorProfilesTable).where(eq(creatorProfilesTable.id, group.ownerProfileId)).limit(1);
      ownerProfile = pr[0] ?? null;
    }
    const memberRows = await db.select({ userId: groupMembersTable.userId, role: groupMembersTable.role, joinedAt: groupMembersTable.joinedAt })
      .from(groupMembersTable).where(eq(groupMembersTable.groupId, group.id))
      .orderBy(asc(groupMembersTable.joinedAt)).limit(24);
    const cards = await profileCards(memberRows.map((m) => m.userId));
    res.json(await refreshSupabaseStorageUrlsDeep({
      group: toGroupDto(group),
      owner_profile: ownerProfile,
      members: memberRows.map((m) => ({
        user_id: m.userId, role: m.role, joined_at: m.joinedAt,
        profile: cards[m.userId] ?? null,
        /* Per-member caps, computed from the ladder server-side so
           clients render exactly the controls the removal / role
           routes will honour — never a button that can only 403.
           can_remove mirrors DELETE /groups/:slug/members/:userId
           (admin+ and the target strictly below the viewer's rung);
           assignable_roles mirrors canAssignRole for the role PATCH. */
        can_remove: req.userId != null && m.userId !== req.userId
          && canGroupAction(viewerRole, "removeMember")
          && roleRank(m.role) < roleRank(viewerRole),
        /* can_ban mirrors POST /groups/:slug/bans for a member target:
           the banMember rung (admin+), never self, target strictly
           below the viewer's rung — the same shape as can_remove. */
        can_ban: req.userId != null && m.userId !== req.userId
          && canGroupAction(viewerRole, "banMember")
          && roleRank(m.role) < roleRank(viewerRole),
        assignable_roles: ASSIGNABLE_ROLES.filter((cand) => canAssignRole(viewerRole, m.role, cand)),
      })),
      viewer_role: viewerRole,
      /* Whether the viewer may use the ban doors at all (the banned
         list + unban controls render only for them). */
      can_ban: canGroupAction(viewerRole, "banMember"),
    }));
  } catch (err) {
    console.error("[community] GET /groups/:slug failed", err);
    res.status(500).json({ error: "Couldn't load the group — try again." });
  }
});

/* ── GROUPS: membership ─────────────────────────────────────────────────── */

/** Join a group. */
router.post("/groups/:slug/join", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const existing = await membershipRole(group.id, userId);
    if (existing) { res.status(409).json({ error: "You're already in this crew." }); return; }
    /* Ban gate (stack1400 #11): a banned user cannot rejoin while the
       ban stands — checked before the questions gate so a banned user
       gets the true answer, not a detour through a request the admins
       could never approve. The ban row lives outside membership, so
       it survives the removal that may have come with the ban. */
    if (await groupBanRow(group.id, userId)) {
      res.status(403).json({ error: GROUP_BANNED_ERROR });
      return;
    }
    /* Join questions are the group's approval gate: when admins have
       set them, membership only lands through an approved join
       request (routes/trust.ts) — a direct join must not walk around
       the gate the onboarding panel promises ("the admins read your
       answers when they decide"). */
    const questions = await db.select({ id: groupJoinQuestionsTable.id })
      .from(groupJoinQuestionsTable)
      .where(eq(groupJoinQuestionsTable.group_id, group.id))
      .limit(1);
    if (questions.length > 0) {
      res.status(409).json({ error: "This group asks a few questions before you join — send a join request from the group page and the admins will review your answers." });
      return;
    }
    await db.insert(groupMembersTable).values({ groupId: group.id, userId, role: "member" });
    await db.update(groupsTable)
      .set({ memberCount: sql`${groupsTable.memberCount} + 1` })
      .where(eq(groupsTable.id, group.id));
    // Notification to the owner (follows-on-content: group_join).
    if (group.ownerProfileId) {
      const pr = await db.select({ userId: creatorProfilesTable.userId })
        .from(creatorProfilesTable).where(eq(creatorProfilesTable.id, group.ownerProfileId)).limit(1);
      if (pr[0] && pr[0].userId !== userId) {
        const myCard = await profileCards([userId]);
        const who = myCard[userId]?.displayName ?? "Someone";
        await notifyGroupJoined({
          ownerUserId: pr[0].userId,
          joinerName: who,
          groupName: group.name,
          groupSlug: group.slug,
        });
      }
    }
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error("[community] POST /groups/:slug/join failed", err);
    res.status(500).json({ error: "Couldn't join — try again." });
  }
});

/** Leave a group (owners can't abandon their own group). */
router.post("/groups/:slug/leave", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    if (!role) { res.status(404).json({ error: "You're not in this group." }); return; }
    if (role === "owner") {
      res.status(400).json({ error: "Owners can't ghost their own crew — transfer ownership to a member first (Members tab), then you can leave." });
      return;
    }
    await db.delete(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, group.id), eq(groupMembersTable.userId, userId)));
    await db.update(groupsTable)
      .set({ memberCount: sql`GREATEST(0, ${groupsTable.memberCount} - 1)` })
      .where(eq(groupsTable.id, group.id));
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] POST /groups/:slug/leave failed", err);
    res.status(500).json({ error: "Couldn't leave — try again." });
  }
});

/* ── GROUPS: feed ───────────────────────────────────────────────────────── */

/** Group feed. Private groups require membership; members-only posting. */
router.get("/groups/:slug/feed", async (req, res) => {
  try {
    await optionalAuth(req);
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const role = await membershipRole(group.id, req.userId);
    if (!group.isPublic && !role) { res.status(403).json({ error: "Private crew — join to see the feed." }); return; }
    const posts = await db.select().from(groupPostsTable)
      .where(eq(groupPostsTable.groupId, group.id))
      .orderBy(desc(groupPostsTable.createdAt)).limit(50);
    const cards = await profileCards(posts.map((p) => p.authorUserId));
    res.json(await refreshSupabaseStorageUrlsDeep({
      posts: posts.map((p) => ({
        /* Group posts have no like door; like_count is the honest constant
           0 it always was (column dropped, migration 0310). */
        id: p.id, body: p.body, like_count: 0, created_at: p.createdAt,
        author_user_id: p.authorUserId, author: cards[p.authorUserId] ?? null,
        can_delete: req.userId != null && (p.authorUserId === req.userId || canGroupAction(role, "deletePost")),
      })),
      viewer_role: role,
    }));
  } catch (err) {
    console.error("[community] GET /groups/:slug/feed failed", err);
    res.status(500).json({ error: "Couldn't load the feed — try again." });
  }
});

/** Post to the group (members + owner). */
router.post("/groups/:slug/posts", requireAuth, postingGate, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    if (!role) { res.status(403).json({ error: "Join the group before you talk in it." }); return; }
    const body = groupPostSchema.parse(req.body);
    const [post] = await db.insert(groupPostsTable).values({
      groupId: group.id, authorUserId: userId, body: body.body,
    }).returning();
    res.status(201).json({ post });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] POST /groups/:slug/posts failed", err);
    res.status(500).json({ error: "Couldn't post — try again." });
  }
});

/** Delete a group post: moderator+ on the ladder (the deletePost
 *  rung — the ladder normalizes the legacy "mod" value and the
 *  canonical "moderator" alike), or the post's author. */
router.delete("/groups/:slug/posts/:postId", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    const rows = await db.select().from(groupPostsTable)
      .where(and(eq(groupPostsTable.id, param(req, "postId")), eq(groupPostsTable.groupId, group.id))).limit(1);
    const post = rows[0];
    if (!post) { res.status(404).json({ error: "Post not found." }); return; }
    if (post.authorUserId !== userId && !canGroupAction(role, "deletePost")) {
      res.status(403).json({ error: "Only the crew leads or the author can remove this." });
      return;
    }
    await db.delete(groupPostsTable).where(eq(groupPostsTable.id, post.id));
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] DELETE /groups/:slug/posts/:postId failed", err);
    res.status(500).json({ error: "Couldn't delete — try again." });
  }
});

/** Ladder moderation: remove a member. The ladder's removeMember
 *  rung is admin+ (the my-role caps advertise exactly that); the
 *  target must sit strictly below the actor's own rung — the same
 *  rule role edits follow (canAssignRole) — so nobody removes the
 *  owner and an admin cannot remove a peer admin. Can't remove self.
 *  ?ban=1 makes it a remove-and-ban (see the handler body). */
router.delete("/groups/:slug/members/:userId", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    if (!canGroupAction(role, "removeMember")) { res.status(403).json({ error: "Only the crew's admins and owner can remove members." }); return; }
    const target = z.string().uuid().parse(param(req, "userId"));
    if (target === userId) { res.status(400).json({ error: "You can't remove yourself." }); return; }
    const targetRole = await membershipRole(group.id, target);
    if (!targetRole) { res.status(404).json({ error: "They're not in this group." }); return; }
    if (!(roleRank(targetRole) < roleRank(role))) {
      res.status(403).json({ error: "You can't remove someone at or above your own rung on the ladder." });
      return;
    }
    /* Remove-and-ban (?ban=1, stack1400 #11): the durable ban row is
       written BEFORE the membership row goes, so the removed user
       cannot walk straight back in. The ban needs the banMember rung
       too — same admin+ today, checked separately so the two powers
       can never drift apart silently. A plain removal (no ?ban=1)
       stays what it always was: the person may rejoin. */
    const alsoBan = req.query["ban"] === "1" || req.query["ban"] === "true";
    if (alsoBan) {
      if (!canGroupAction(role, "banMember")) { res.status(403).json({ error: "Only the crew's admins and owner can ban members." }); return; }
      const reasonRaw = typeof req.query["reason"] === "string" ? req.query["reason"].trim().slice(0, 500) : "";
      if (!(await groupBanRow(group.id, target))) {
        await db.insert(groupBansTable).values({
          groupId: group.id, userId: target, bannedByUserId: userId,
          reason: reasonRaw ? reasonRaw : null,
        });
      }
    }
    await db.delete(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, group.id), eq(groupMembersTable.userId, target)));
    await db.update(groupsTable)
      .set({ memberCount: sql`GREATEST(0, ${groupsTable.memberCount} - 1)` })
      .where(eq(groupsTable.id, group.id));
    res.json({ ok: true, banned: alsoBan });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid user id." }); return; }
    console.error("[community] DELETE /groups/:slug/members failed", err);
    res.status(500).json({ error: "Couldn't remove them — try again." });
  }
});

/* ── GROUPS: bans (stack1400 #11) ─────────────────────────────────────────
   Issued only on an owner/admin's command — the ladder's banMember
   rung is admin+, and a member target must sit strictly below the
   actor's rung (the removal rule): nobody bans the owner, an admin
   cannot ban a peer admin, and nobody bans themself. A non-member
   target carries no rung, so an admin+ may ban them outright (the
   door stays closed to someone who was never in, or who left).
   Banning a member removes them in the same breath — membership and
   ban never coexist. Unban is the unbanMember rung (admin+): it
   deletes the ban row and nothing else; the person joins again
   through the normal doors. */

const groupBanSchema = z.object({
  userId: z.string().uuid(),
  reason: z.string().trim().max(500).optional(),
});

/** Ban a user from the group (standalone ban door). */
router.post("/groups/:slug/bans", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    if (!canGroupAction(role, "banMember")) { res.status(403).json({ error: "Only the crew's admins and owner can ban people from this group." }); return; }
    const body = groupBanSchema.parse(req.body ?? {});
    if (body.userId === userId) { res.status(400).json({ error: "You can't ban yourself." }); return; }
    const targetRole = await membershipRole(group.id, body.userId);
    if (targetRole && !(roleRank(targetRole) < roleRank(role))) {
      res.status(403).json({ error: "You can't ban someone at or above your own rung on the ladder." }); return;
    }
    const existingBan = await groupBanRow(group.id, body.userId);
    if (!existingBan) {
      await db.insert(groupBansTable).values({
        groupId: group.id, userId: body.userId, bannedByUserId: userId,
        reason: body.reason ? body.reason : null,
      });
    }
    if (targetRole) {
      await db.delete(groupMembersTable)
        .where(and(eq(groupMembersTable.groupId, group.id), eq(groupMembersTable.userId, body.userId)));
      await db.update(groupsTable)
        .set({ memberCount: sql`GREATEST(0, ${groupsTable.memberCount} - 1)` })
        .where(eq(groupsTable.id, group.id));
    }
    res.status(existingBan ? 200 : 201).json({ ok: true, banned: true, already_banned: !!existingBan });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid ban." }); return; }
    console.error("[community] POST /groups/:slug/bans failed", err);
    res.status(500).json({ error: "Couldn't ban them — try again." });
  }
});

/** The banned list: who is banned, by whom, when, and why (admin+). */
router.get("/groups/:slug/bans", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const role = await membershipRole(group.id, req.userId);
    if (!canGroupAction(role, "banMember")) { res.status(403).json({ error: "Only the crew's admins and owner can see the banned list." }); return; }
    const rows = await db.select().from(groupBansTable)
      .where(eq(groupBansTable.groupId, group.id))
      .orderBy(desc(groupBansTable.createdAt));
    const cards = await profileCards(rows.flatMap((b) => [b.userId, b.bannedByUserId]));
    res.json(await refreshSupabaseStorageUrlsDeep({
      bans: rows.map((b) => ({
        user_id: b.userId,
        banned_by_user_id: b.bannedByUserId,
        reason: b.reason,
        created_at: b.createdAt,
        profile: cards[b.userId] ?? null,
        banned_by_profile: cards[b.bannedByUserId] ?? null,
      })),
    }));
  } catch (err) {
    console.error("[community] GET /groups/:slug/bans failed", err);
    res.status(500).json({ error: "Couldn't load the banned list — try again." });
  }
});

/** Unban: delete the ban row; the normal entry doors reopen. */
router.delete("/groups/:slug/bans/:userId", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const role = await membershipRole(group.id, req.userId);
    if (!canGroupAction(role, "unbanMember")) { res.status(403).json({ error: "Only the crew's admins and owner can unban people." }); return; }
    const target = z.string().uuid().parse(param(req, "userId"));
    const ban = await groupBanRow(group.id, target);
    if (!ban) { res.status(404).json({ error: "They're not banned from this group." }); return; }
    await db.delete(groupBansTable)
      .where(and(eq(groupBansTable.groupId, group.id), eq(groupBansTable.userId, target)));
    res.json({ ok: true, banned: false });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid user id." }); return; }
    console.error("[community] DELETE /groups/:slug/bans failed", err);
    res.status(500).json({ error: "Couldn't unban them — try again." });
  }
});

/* ── GROUPS: settings + ownership (stack1400 ruling #10) ─────────────────
   Group deletion stays admin-assisted by ruling — there is deliberately
   NO delete door here. What the owner/admin crew can do themselves:
   edit the group's settings, and (owner only) hand ownership over. */

/** Group settings edit: owner/admin on the ladder (the editSettings
 *  rung). Validated exactly like group creation; only the fields sent
 *  change. The cover rides the mirror-on-save law, same as creation. */
router.patch("/groups/:slug", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    if (!canGroupAction(role, "editSettings")) {
      res.status(403).json({ error: "Only the group owner and admins can change group settings." });
      return;
    }
    const body = updateGroupSchema.parse(req.body);
    const patch: Partial<{ name: string; description: string; coverUrl: string | null; isPublic: boolean }> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.cover_url !== undefined) {
      patch.coverUrl = body.cover_url === null
        ? null
        : (await mirrorExternalMediaUrl(body.cover_url, { kind: "image", ownerKey: userId })) ?? null;
    }
    if (body.is_public !== undefined) patch.isPublic = body.is_public;
    const [updated] = await db.update(groupsTable).set(patch).where(eq(groupsTable.id, group.id)).returning();
    res.json({ group: await refreshSupabaseStorageUrlsDeep(toGroupDto(updated ?? group)) });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] PATCH /groups/:slug failed", err);
    res.status(500).json({ error: "Couldn't save the group settings — try again." });
  }
});

/** Transfer ownership to a current member (owner only — the ladder's
 *  transferOwnership rung). The two member rows swap rungs: the target
 *  takes "owner", the outgoing owner steps into the rung the target
 *  vacated (normalized — a legacy "mod" hands back "moderator"), so the
 *  crew keeps its leadership shape and the old owner stays a member
 *  who can now leave like anyone else. groups.ownerProfileId moves to
 *  the target's creator profile (null when they have none — the same
 *  state a profile-less creator's own group starts in). The target is
 *  promoted BEFORE the actor steps down, so the group never sits
 *  ownerless mid-swap. */
router.post("/groups/:slug/transfer", requireAuth, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    if (!canGroupAction(role, "transferOwnership")) {
      res.status(403).json({ error: "Only the group owner can hand over ownership." });
      return;
    }
    const { user_id: targetId } = transferGroupSchema.parse(req.body);
    if (targetId === userId) { res.status(400).json({ error: "You already own this group." }); return; }
    const targetRole = await membershipRole(group.id, targetId);
    if (!targetRole) { res.status(404).json({ error: "They're not in this group — ownership can only pass to a current member." }); return; }
    const steppedDownTo = normalizeGroupRole(targetRole) ?? "member";
    const targetProfile = await getMyProfile(targetId);
    await db.update(groupMembersTable).set({ role: "owner" })
      .where(and(eq(groupMembersTable.groupId, group.id), eq(groupMembersTable.userId, targetId)));
    await db.update(groupMembersTable).set({ role: steppedDownTo })
      .where(and(eq(groupMembersTable.groupId, group.id), eq(groupMembersTable.userId, userId)));
    const [updated] = await db.update(groupsTable).set({ ownerProfileId: targetProfile?.id ?? null })
      .where(eq(groupsTable.id, group.id)).returning();
    const myCard = await profileCards([userId]);
    const who = myCard[userId]?.displayName ?? "The group owner";
    await notify({
      userId: targetId,
      kind: "group_ownership",
      title: `👑 ${who} handed you ownership of "${group.name}"`,
      body: "The crew is yours now — settings, members and moderation all answer to you.",
      link: `/groups/${group.slug}`,
    });
    res.json({ ok: true, group: await refreshSupabaseStorageUrlsDeep(toGroupDto(updated ?? group)) });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid user id." }); return; }
    console.error("[community] POST /groups/:slug/transfer failed", err);
    res.status(500).json({ error: "Couldn't transfer ownership — try again." });
  }
});

/* ── GROUPS: forums (0185) ──────────────────────────────────────────────
   Channels inside the group, threads inside a channel, replies inside
   a thread. Every path resolves the parent group FIRST and applies the
   group's own rules — a private group's forum is invisible to
   non-members through list, detail and write paths alike (channel and
   thread ids are always resolved scoped to that group, so an id from
   another group 404s instead of leaking). Guests read what the group
   itself shows the world (public groups) and never write. Posting and
   replying need membership (the ladder's "post" rung); channel
   management is admin+; pin/lock and content removal are moderator+
   or the author — the same rails the group feed already runs on. */

type ForumGroup = typeof groupsTable.$inferSelect;

/** Read gate: group + viewer role, or the response is already sent. */
async function resolveForumReadGroup(req: Request, res: Response): Promise<{ group: ForumGroup; role: string | null } | null> {
  await optionalAuth(req);
  const group = await getGroupBySlug(param(req, "slug"));
  if (!group) { res.status(404).json({ error: "Group not found." }); return null; }
  const role = await membershipRole(group.id, req.userId);
  if (!group.isPublic && !role) {
    res.status(403).json({ error: "This crew runs private — join to see inside." });
    return null;
  }
  return { group, role };
}

/** Write gate base: group + caller role (requireAuth already ran). */
async function resolveForumWriteGroup(req: Request, res: Response): Promise<{ group: ForumGroup; role: string | null } | null> {
  const group = await getGroupBySlug(param(req, "slug"));
  if (!group) { res.status(404).json({ error: "Group not found." }); return null; }
  const role = await membershipRole(group.id, req.userId);
  return { group, role };
}

/* ── Tier gates on channels (#19) ─────────────────────────────────────
   A channel's gate lives in group_forum_channels.min_fan_tier_id —
   a column whose migration is HELD (see .lane/MIGRATION-NEEDED.md,
   number assigned at join). Until it lands, every channel read runs
   on the legacy column set and the gate is loaded through a separate
   probe that treats a missing column (42703) as "no gates anywhere"
   — the forum behaves exactly as it did before this feature. Gate
   WRITES that cannot be honoured without the column answer an honest
   503 (tier_gate_not_ready) instead of half-applying. */

type ForumChannelRow = typeof groupForumChannelsTable.$inferSelect;

/** The pre-gate column set — every channel read selects exactly
 *  these fields, so a database without min_fan_tier_id serves the
 *  forum unchanged. */
const forumChannelLegacyCols = {
  id: groupForumChannelsTable.id,
  groupId: groupForumChannelsTable.groupId,
  name: groupForumChannelsTable.name,
  description: groupForumChannelsTable.description,
  position: groupForumChannelsTable.position,
  createdByUserId: groupForumChannelsTable.createdByUserId,
  createdAt: groupForumChannelsTable.createdAt,
};

/** Gate values for a set of channels: id -> min tier id (or null).
 *  A missing column degrades to "no gates" (see the section note). */
async function loadChannelGateMap(channelIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (channelIds.length === 0) return out;
  try {
    const rows = await db.select({
      id: groupForumChannelsTable.id,
      minFanTierId: groupForumChannelsTable.minFanTierId,
    }).from(groupForumChannelsTable)
      .where(inArray(groupForumChannelsTable.id, channelIds));
    for (const r of rows) out.set(r.id, r.minFanTierId ?? null);
  } catch (err) {
    if (isUndefinedColumn(err)) return out;
    throw err;
  }
  return out;
}

function withGate(
  row: Omit<ForumChannelRow, "minFanTierId">,
  gates: Map<string, string | null>,
): ForumChannelRow {
  return { ...row, minFanTierId: gates.get(row.id) ?? null };
}

async function listForumChannels(groupId: string): Promise<ForumChannelRow[]> {
  const rows = await db.select(forumChannelLegacyCols).from(groupForumChannelsTable)
    .where(eq(groupForumChannelsTable.groupId, groupId))
    .orderBy(asc(groupForumChannelsTable.position), asc(groupForumChannelsTable.createdAt));
  const gates = await loadChannelGateMap(rows.map((r) => r.id));
  return rows.map((r) => withGate(r, gates));
}

async function getForumChannel(groupId: string, channelId: string) {
  const rows = await db.select(forumChannelLegacyCols).from(groupForumChannelsTable)
    .where(and(eq(groupForumChannelsTable.id, channelId), eq(groupForumChannelsTable.groupId, groupId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const gates = await loadChannelGateMap([row.id]);
  return withGate(row, gates);
}

/** The fan-club owner behind a group: owner profile -> user id. */
async function groupOwnerUserId(group: ForumGroup): Promise<string | null> {
  if (!group.ownerProfileId) return null;
  const rows = await db.select({ userId: creatorProfilesTable.userId })
    .from(creatorProfilesTable)
    .where(eq(creatorProfilesTable.id, group.ownerProfileId))
    .limit(1);
  return rows[0]?.userId ?? null;
}

/** Everything a gate decision needs for one group + viewer, loaded
 *  once and reused across channels (the list path evaluates every
 *  channel against the same context). */
interface TierGateContext {
  creatorUserId: string | null;
  tiers: ReturnType<typeof orderFanTiers<typeof fanTiersTable.$inferSelect>>;
  members: (typeof fanMembersTable.$inferSelect)[];
}

async function loadTierGateContext(group: ForumGroup, viewerId: string | undefined): Promise<TierGateContext> {
  const creatorUserId = await groupOwnerUserId(group);
  if (!creatorUserId) return { creatorUserId: null, tiers: [], members: [] };
  const tierRows = await db.select().from(fanTiersTable)
    .where(eq(fanTiersTable.user_id, creatorUserId))
    .orderBy(asc(fanTiersTable.sort_order), asc(fanTiersTable.created_at));
  const members = viewerId
    ? await db.select().from(fanMembersTable)
        .where(and(eq(fanMembersTable.user_id, creatorUserId), eq(fanMembersTable.fan_user_id, viewerId)))
    : [];
  return { creatorUserId, tiers: orderFanTiers(tierRows), members };
}

/** Evaluate one channel's gate for the viewer in this context.
 *  Group staff (moderator+ — the ladder's deletePost rung) run the
 *  room and are never gated out of it. */
function evaluateChannelGate(
  ctx: TierGateContext,
  channel: ForumChannelRow,
  role: string | null,
): TierGateEvaluation {
  return evaluateTierGate({
    orderedTiers: ctx.tiers,
    gateTierId: channel.minFanTierId ?? null,
    members: ctx.members,
    isStaff: canGroupAction(role, "deletePost"),
  });
}

function knockFor(
  ctx: TierGateContext,
  group: ForumGroup,
  channel: ForumChannelRow,
  evaluation: TierGateEvaluation,
): TierGateKnock {
  return buildTierGateKnock({
    channel: { id: channel.id, name: channel.name, description: channel.description },
    group: { slug: group.slug, name: group.name },
    evaluation,
    creatorUserId: ctx.creatorUserId,
  });
}

/** The 403 every gated read/write answers: the knock payload rides
 *  alongside the human message — never a bare error. */
function sendTierGateKnock(res: Response, knock: TierGateKnock) {
  res.status(403).json({ error: knock.message, tier_gate: knock });
}

/** Gate check for a channel-scoped route. Returns true when the
 *  viewer may proceed; otherwise the knock is already sent. */
async function passChannelGate(
  req: Request,
  res: Response,
  group: ForumGroup,
  role: string | null,
  channel: ForumChannelRow,
): Promise<boolean> {
  if (!channel.minFanTierId) return true;
  const ctx = await loadTierGateContext(group, req.userId);
  const evaluation = evaluateChannelGate(ctx, channel, role);
  if (evaluation.hasAccess) return true;
  sendTierGateKnock(res, knockFor(ctx, group, channel, evaluation));
  return false;
}

/** Resolve + gate-check the channel a THREAD lives in (thread routes
 *  are keyed by thread id, but the gate lives on its channel). */
async function passThreadGate(
  req: Request,
  res: Response,
  group: ForumGroup,
  role: string | null,
  thread: typeof groupForumThreadsTable.$inferSelect,
): Promise<boolean> {
  const channel = await getForumChannel(group.id, thread.channelId);
  if (!channel) return true; // orphaned thread row — the thread 404/lookup paths own that story
  return passChannelGate(req, res, group, role, channel);
}

async function getForumThread(groupId: string, threadId: string) {
  const rows = await db.select().from(groupForumThreadsTable)
    .where(and(eq(groupForumThreadsTable.id, threadId), eq(groupForumThreadsTable.groupId, groupId)))
    .limit(1);
  return rows[0] ?? null;
}

/** What the viewer may do in this group's forum — computed from the
 *  role ladder server-side so the client never re-derives permissions. */
function forumViewerCaps(role: string | null) {
  return {
    can_post: role != null,
    can_moderate: canGroupAction(role, "deletePost"),
    can_manage_channels: canGroupAction(role, "setJoinQuestions"),
  };
}

function toForumChannelDto(
  c: ForumChannelRow,
  threadCount: number,
  gate?: { evaluation: TierGateEvaluation; knock: TierGateKnock | null },
) {
  return {
    id: c.id,
    group_id: c.groupId,
    name: c.name,
    description: c.description,
    position: c.position,
    thread_count: threadCount,
    created_at: c.createdAt,
    /* Tier gate (#19): null = open channel. When gated, the DTO says
       which tier opens the room and whether THIS viewer may enter;
       a locked viewer also gets the full knock (join door included)
       so clients render the door from the list alone. */
    min_fan_tier_id: c.minFanTierId ?? null,
    gate: gate && c.minFanTierId
      ? {
          tier_id: c.minFanTierId,
          tier_name: gate.evaluation.requiredTier?.name ?? null,
          viewer_has_access: gate.evaluation.hasAccess,
          viewer_status: gate.evaluation.viewerStatus,
          knock: gate.knock,
        }
      : null,
  };
}

function toForumThreadDto(
  t: typeof groupForumThreadsTable.$inferSelect,
  author: { slug: string; displayName: string; avatarUrl: string | null } | null,
  viewerId: string | undefined,
  role: string | null,
) {
  return {
    id: t.id,
    channel_id: t.channelId,
    group_id: t.groupId,
    title: t.title,
    body: t.body,
    tags: t.tags,
    reply_count: t.replyCount,
    last_reply_at: t.lastReplyAt,
    is_pinned: t.isPinned,
    is_locked: t.isLocked,
    created_at: t.createdAt,
    author_user_id: t.authorUserId,
    author,
    can_delete: viewerId != null && (t.authorUserId === viewerId || canGroupAction(role, "deletePost")),
    can_moderate: canGroupAction(role, "deletePost"),
  };
}

function toForumReplyDto(
  r: typeof groupForumRepliesTable.$inferSelect,
  author: { slug: string; displayName: string; avatarUrl: string | null } | null,
  viewerId: string | undefined,
  role: string | null,
) {
  return {
    id: r.id,
    thread_id: r.threadId,
    body: r.body,
    created_at: r.createdAt,
    author_user_id: r.authorUserId,
    author,
    can_delete: viewerId != null && (r.authorUserId === viewerId || canGroupAction(role, "deletePost")),
  };
}

/** Channel list for a group (with per-channel thread counts).
 *  Gated channels are LISTED for everyone the group itself admits —
 *  the knock door only works if a non-member can see what the room
 *  is — carrying their gate + this viewer's access verdict; their
 *  threads stay behind the gate on the thread routes. Channel
 *  managers also get the owner's tier list (names + ids only) so the
 *  channel settings can offer the gate choices without a second
 *  surface. */
router.get("/groups/:slug/forum/channels", async (req, res) => {
  try {
    const ctx = await resolveForumReadGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    const channels = await listForumChannels(group.id);
    const countRows = await db.select({
      channelId: groupForumThreadsTable.channelId,
      n: sql<number>`count(*)::int`,
    }).from(groupForumThreadsTable)
      .where(eq(groupForumThreadsTable.groupId, group.id))
      .groupBy(groupForumThreadsTable.channelId);
    const counts = new Map(countRows.map((r) => [r.channelId, r.n]));
    const gateCtx = channels.some((c) => c.minFanTierId) || canGroupAction(role, "setJoinQuestions")
      ? await loadTierGateContext(group, req.userId)
      : null;
    const canManage = canGroupAction(role, "setJoinQuestions");
    res.json({
      channels: channels.map((c) => {
        if (!c.minFanTierId || !gateCtx) return toForumChannelDto(c, counts.get(c.id) ?? 0);
        const evaluation = evaluateChannelGate(gateCtx, c, role);
        return toForumChannelDto(c, counts.get(c.id) ?? 0, {
          evaluation,
          knock: evaluation.hasAccess ? null : knockFor(gateCtx, group, c, evaluation),
        });
      }),
      viewer_role: role,
      ...forumViewerCaps(role),
      gate_options: canManage && gateCtx
        ? gateCtx.tiers.filter((t) => t.is_active === "true").map((t) => ({ id: t.id, name: t.name }))
        : [],
      gate_creator_user_id: canManage && gateCtx ? gateCtx.creatorUserId : null,
    });
  } catch (err) {
    console.error("[community] GET /groups/:slug/forum/channels failed", err);
    res.status(500).json({ error: "Couldn't load the forum — try again." });
  }
});

/** Validate a requested gate tier against the group owner's fan
 *  club. Returns an error message, or null when the gate is honest:
 *  the tier must exist, be active, and belong to the GROUP OWNER —
 *  a channel can never gate on some other creator's tiers. */
async function validateGateTier(group: ForumGroup, tierId: string): Promise<string | null> {
  const creatorUserId = await groupOwnerUserId(group);
  if (!creatorUserId) return "This group has no fan club to gate a channel with — the group owner needs a creator profile first.";
  const rows = await db.select().from(fanTiersTable)
    .where(and(eq(fanTiersTable.id, tierId), eq(fanTiersTable.user_id, creatorUserId)))
    .limit(1);
  const tier = rows[0];
  if (!tier) return "That tier isn't one of this group's owner's fan tiers.";
  if (tier.is_active !== "true") return "That fan tier isn't active — pick one fans can actually join.";
  return null;
}

const TIER_GATE_NOT_READY = {
  error: "tier_gate_not_ready",
  message: "Tier-gated channels aren't switched on for this group yet — the channel was left unchanged. Try again once the platform update lands.",
};

/** Create a channel. Admin+ on the group's own ladder. A gate can
 *  ride along at creation (min_fan_tier_id) — validated against the
 *  group owner's fan tiers, never taken on faith. */
router.post("/groups/:slug/forum/channels", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    if (!canGroupAction(role, "setJoinQuestions")) {
      res.status(403).json({ error: "Only the crew's admins can open a new channel." });
      return;
    }
    const body = createForumChannelSchema.parse(req.body);
    const gateTierId = body.min_fan_tier_id ?? null;
    if (gateTierId) {
      const gateError = await validateGateTier(group, gateTierId);
      if (gateError) { res.status(400).json({ error: gateError }); return; }
    }
    const baseValues = {
      groupId: group.id,
      name: body.name,
      description: body.description ?? "",
      createdByUserId: req.userId!,
    };
    try {
      const [channel] = await db.insert(groupForumChannelsTable).values(
        gateTierId ? { ...baseValues, minFanTierId: gateTierId } : baseValues,
      ).returning();
      /* Pre-migration the insert succeeds WITHOUT the gate column in
         its returning row shape in some drivers — re-read through the
         gate probe so the DTO always tells the truth. */
      const stored = gateTierId ? await getForumChannel(group.id, channel.id) : null;
      res.status(201).json({ channel: toForumChannelDto(stored ?? { ...channel, minFanTierId: gateTierId }, 0) });
    } catch (err) {
      if (gateTierId && isUndefinedColumn(err)) {
        res.status(503).json(TIER_GATE_NOT_READY);
        return;
      }
      throw err;
    }
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] POST /groups/:slug/forum/channels failed", err);
    res.status(500).json({ error: "Couldn't open the channel — try again." });
  }
});

/** Rename / re-describe / reorder a channel — and set or clear its
 *  tier gate (min_fan_tier_id: a tier id gates the room at that tier
 *  and up; null reopens it to the group's own rules). Admin+. The
 *  legacy fields and the gate update separately so a database
 *  without the gate column still renames channels exactly as before,
 *  and a gate change that can't be honoured answers 503 without
 *  half-applying the rest. */
router.patch("/groups/:slug/forum/channels/:channelId", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    if (!canGroupAction(role, "setJoinQuestions")) {
      res.status(403).json({ error: "Only the crew's admins can change channels." });
      return;
    }
    const channel = await getForumChannel(group.id, param(req, "channelId"));
    if (!channel) { res.status(404).json({ error: "Channel not found." }); return; }
    const body = updateForumChannelSchema.parse(req.body);
    const wantsGateChange = body.min_fan_tier_id !== undefined;
    if (wantsGateChange && body.min_fan_tier_id) {
      const gateError = await validateGateTier(group, body.min_fan_tier_id);
      if (gateError) { res.status(400).json({ error: gateError }); return; }
    }
    const patch: Partial<{ name: string; description: string; position: number }> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.position !== undefined) patch.position = body.position;
    let updated: ForumChannelRow = channel;
    if (Object.keys(patch).length > 0) {
      const [row] = await db.update(groupForumChannelsTable).set(patch)
        .where(eq(groupForumChannelsTable.id, channel.id)).returning();
      updated = { ...row, minFanTierId: channel.minFanTierId ?? null };
    }
    if (wantsGateChange) {
      try {
        const [row] = await db.update(groupForumChannelsTable)
          .set({ minFanTierId: body.min_fan_tier_id ?? null })
          .where(eq(groupForumChannelsTable.id, channel.id)).returning();
        updated = { ...updated, ...row, minFanTierId: body.min_fan_tier_id ?? null };
      } catch (err) {
        if (isUndefinedColumn(err)) {
          res.status(503).json(TIER_GATE_NOT_READY);
          return;
        }
        throw err;
      }
    }
    const countRows = await db.select({ n: sql<number>`count(*)::int` }).from(groupForumThreadsTable)
      .where(eq(groupForumThreadsTable.channelId, channel.id));
    res.json({ channel: toForumChannelDto(updated, countRows[0]?.n ?? 0) });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] PATCH /groups/:slug/forum/channels/:channelId failed", err);
    res.status(500).json({ error: "Couldn't update the channel — try again." });
  }
});

/** Delete a channel (its threads and replies cascade). Admin+. */
router.delete("/groups/:slug/forum/channels/:channelId", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    if (!canGroupAction(role, "setJoinQuestions")) {
      res.status(403).json({ error: "Only the crew's admins can close a channel." });
      return;
    }
    const channel = await getForumChannel(group.id, param(req, "channelId"));
    if (!channel) { res.status(404).json({ error: "Channel not found." }); return; }
    await db.delete(groupForumChannelsTable).where(eq(groupForumChannelsTable.id, channel.id));
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] DELETE /groups/:slug/forum/channels/:channelId failed", err);
    res.status(500).json({ error: "Couldn't close the channel — try again." });
  }
});

/** Threads in a channel: pinned first, then most recent activity.
 *  A gated channel refuses non-qualifying viewers here with the
 *  knock (403 + tier_gate) — thread titles and bodies never leak. */
router.get("/groups/:slug/forum/channels/:channelId/threads", async (req, res) => {
  try {
    const ctx = await resolveForumReadGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    const channel = await getForumChannel(group.id, param(req, "channelId"));
    if (!channel) { res.status(404).json({ error: "Channel not found." }); return; }
    if (!(await passChannelGate(req, res, group, role, channel))) return;
    const threads = await db.select().from(groupForumThreadsTable)
      .where(eq(groupForumThreadsTable.channelId, channel.id))
      .orderBy(
        desc(groupForumThreadsTable.isPinned),
        desc(sql`COALESCE(${groupForumThreadsTable.lastReplyAt}, ${groupForumThreadsTable.createdAt})`),
      )
      .limit(100);
    const cards = await profileCards(threads.map((t) => t.authorUserId));
    res.json(await refreshSupabaseStorageUrlsDeep({
      channel: toForumChannelDto(channel, threads.length),
      threads: threads.map((t) => toForumThreadDto(t, cards[t.authorUserId] ?? null, req.userId, role)),
      viewer_role: role,
      ...forumViewerCaps(role),
    }));
  } catch (err) {
    console.error("[community] GET /groups/:slug/forum/channels/:channelId/threads failed", err);
    res.status(500).json({ error: "Couldn't load the threads — try again." });
  }
});

/** Start a thread. Members only (the group's own posting rule) —
 *  and, in a gated channel, qualifying fan members only: group
 *  membership alone never opens a members-only room. */
router.post("/groups/:slug/forum/channels/:channelId/threads", requireAuth, postingGate, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    if (!role) { res.status(403).json({ error: "Join the group before you talk in it." }); return; }
    const channel = await getForumChannel(group.id, param(req, "channelId"));
    if (!channel) { res.status(404).json({ error: "Channel not found." }); return; }
    if (!(await passChannelGate(req, res, group, role, channel))) return;
    const body = createForumThreadSchema.parse(req.body);
    const tags = normalizeForumTags(body.tags ?? []);
    if (!tags) {
      res.status(400).json({ error: "Tags must be short labels — letters, numbers and hyphens, up to 24 characters each." });
      return;
    }
    const [thread] = await db.insert(groupForumThreadsTable).values({
      channelId: channel.id,
      groupId: group.id,
      authorUserId: req.userId!,
      title: body.title,
      body: body.body,
      tags,
    }).returning();
    const cards = await profileCards([thread.authorUserId]);
    res.status(201).json({
      thread: await refreshSupabaseStorageUrlsDeep(
        toForumThreadDto(thread, cards[thread.authorUserId] ?? null, req.userId, role),
      ),
    });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] POST /groups/:slug/forum/channels/:channelId/threads failed", err);
    res.status(500).json({ error: "Couldn't start the thread — try again." });
  }
});

/** One thread with its replies, oldest first. The gate lives on the
 *  thread's channel and applies here exactly as on the channel's
 *  thread list — a thread id is never a way around the room's door.
 *  NOTE the history rule: this gate is the ONLY thing standing
 *  between a lapsed member and the room. Their threads and replies
 *  are still in the result for qualifying viewers, attributed as
 *  ever — the gate never deletes or anonymizes past content. */
router.get("/groups/:slug/forum/threads/:threadId", async (req, res) => {
  try {
    const ctx = await resolveForumReadGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    const thread = await getForumThread(group.id, param(req, "threadId"));
    if (!thread) { res.status(404).json({ error: "Thread not found." }); return; }
    if (!(await passThreadGate(req, res, group, role, thread))) return;
    const replies = await db.select().from(groupForumRepliesTable)
      .where(eq(groupForumRepliesTable.threadId, thread.id))
      .orderBy(asc(groupForumRepliesTable.createdAt)).limit(200);
    const cards = await profileCards([thread.authorUserId, ...replies.map((r) => r.authorUserId)]);
    res.json(await refreshSupabaseStorageUrlsDeep({
      thread: toForumThreadDto(thread, cards[thread.authorUserId] ?? null, req.userId, role),
      replies: replies.map((r) => toForumReplyDto(r, cards[r.authorUserId] ?? null, req.userId, role)),
      viewer_role: role,
      ...forumViewerCaps(role),
    }));
  } catch (err) {
    console.error("[community] GET /groups/:slug/forum/threads/:threadId failed", err);
    res.status(500).json({ error: "Couldn't load the thread — try again." });
  }
});

/** Reply in a thread. Members only; a locked thread is closed to
 *  regular members (moderator+ can still post — the moderation rail). */
router.post("/groups/:slug/forum/threads/:threadId/replies", requireAuth, postingGate, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    if (!role) { res.status(403).json({ error: "Join the group before you talk in it." }); return; }
    const thread = await getForumThread(group.id, param(req, "threadId"));
    if (!thread) { res.status(404).json({ error: "Thread not found." }); return; }
    if (!(await passThreadGate(req, res, group, role, thread))) return;
    if (thread.isLocked && !canGroupAction(role, "deletePost")) {
      res.status(403).json({ error: "This thread is locked by the crew's moderators." });
      return;
    }
    const body = createForumReplySchema.parse(req.body);
    const [reply] = await db.insert(groupForumRepliesTable).values({
      threadId: thread.id,
      groupId: group.id,
      authorUserId: req.userId!,
      body: body.body,
    }).returning();
    await db.update(groupForumThreadsTable)
      .set({
        replyCount: sql`${groupForumThreadsTable.replyCount} + 1`,
        lastReplyAt: new Date(),
      })
      .where(eq(groupForumThreadsTable.id, thread.id));
    if (thread.authorUserId !== req.userId) {
      const myCard = await profileCards([req.userId!]);
      const who = myCard[req.userId!]?.displayName ?? "Someone";
      await notify({
        userId: thread.authorUserId,
        kind: "forum_reply",
        title: `🦈 ${who} replied in "${thread.title}"`,
        body: `New forum reply in ${group.name}.`,
        link: `/groups/${group.slug}`,
      });
    }
    const cards = await profileCards([reply.authorUserId]);
    res.status(201).json({
      reply: await refreshSupabaseStorageUrlsDeep(
        toForumReplyDto(reply, cards[reply.authorUserId] ?? null, req.userId, role),
      ),
    });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] POST /groups/:slug/forum/threads/:threadId/replies failed", err);
    res.status(500).json({ error: "Couldn't post your reply — try again." });
  }
});

/** Pin / lock a thread. Moderator+ on the group's ladder. */
router.patch("/groups/:slug/forum/threads/:threadId", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    if (!canGroupAction(role, "deletePost")) {
      res.status(403).json({ error: "Only the crew's moderators can pin or lock threads." });
      return;
    }
    const thread = await getForumThread(group.id, param(req, "threadId"));
    if (!thread) { res.status(404).json({ error: "Thread not found." }); return; }
    if (!(await passThreadGate(req, res, group, role, thread))) return;
    const body = forumThreadModerationSchema.parse(req.body);
    const patch: Partial<{ isPinned: boolean; isLocked: boolean }> = {};
    if (body.is_pinned !== undefined) patch.isPinned = body.is_pinned;
    if (body.is_locked !== undefined) patch.isLocked = body.is_locked;
    const [updated] = await db.update(groupForumThreadsTable).set(patch)
      .where(eq(groupForumThreadsTable.id, thread.id)).returning();
    const cards = await profileCards([updated.authorUserId]);
    res.json({
      thread: await refreshSupabaseStorageUrlsDeep(
        toForumThreadDto(updated, cards[updated.authorUserId] ?? null, req.userId, role),
      ),
    });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] PATCH /groups/:slug/forum/threads/:threadId failed", err);
    res.status(500).json({ error: "Couldn't update the thread — try again." });
  }
});

/** Delete a thread (replies cascade). Moderator+ or the author —
 *  the same removal rail as group feed posts. */
router.delete("/groups/:slug/forum/threads/:threadId", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    const thread = await getForumThread(group.id, param(req, "threadId"));
    if (!thread) { res.status(404).json({ error: "Thread not found." }); return; }
    if (!(await passThreadGate(req, res, group, role, thread))) return;
    if (thread.authorUserId !== req.userId && !canGroupAction(role, "deletePost")) {
      res.status(403).json({ error: "Only the crew leads or the author can remove this." });
      return;
    }
    await db.delete(groupForumThreadsTable).where(eq(groupForumThreadsTable.id, thread.id));
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] DELETE /groups/:slug/forum/threads/:threadId failed", err);
    res.status(500).json({ error: "Couldn't delete the thread — try again." });
  }
});

/** Delete a reply. Moderator+ or the author. */
router.delete("/groups/:slug/forum/threads/:threadId/replies/:replyId", requireAuth, async (req, res) => {
  try {
    const ctx = await resolveForumWriteGroup(req, res);
    if (!ctx) return;
    const { group, role } = ctx;
    const thread = await getForumThread(group.id, param(req, "threadId"));
    if (!thread) { res.status(404).json({ error: "Thread not found." }); return; }
    if (!(await passThreadGate(req, res, group, role, thread))) return;
    const rows = await db.select().from(groupForumRepliesTable)
      .where(and(eq(groupForumRepliesTable.id, param(req, "replyId")), eq(groupForumRepliesTable.threadId, thread.id)))
      .limit(1);
    const reply = rows[0];
    if (!reply) { res.status(404).json({ error: "Reply not found." }); return; }
    if (reply.authorUserId !== req.userId && !canGroupAction(role, "deletePost")) {
      res.status(403).json({ error: "Only the crew leads or the author can remove this." });
      return;
    }
    await db.delete(groupForumRepliesTable).where(eq(groupForumRepliesTable.id, reply.id));
    await db.update(groupForumThreadsTable)
      .set({ replyCount: sql`GREATEST(0, ${groupForumThreadsTable.replyCount} - 1)` })
      .where(eq(groupForumThreadsTable.id, thread.id));
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] DELETE /groups/:slug/forum/threads/:threadId/replies/:replyId failed", err);
    res.status(500).json({ error: "Couldn't delete the reply — try again." });
  }
});

/* ── EVENTS ─────────────────────────────────────────────────────────────── */

/** Create an event. Creator only: caller must own a creator_profiles row. */
router.post("/events", requireAuth, async (req, res) => {
  try {
    const body = createEventSchema.parse(req.body);
    const userId = req.userId!;
    const profile = await getMyProfile(userId);
    if (!profile) {
      res.status(403).json({ error: "Only creators can host events — set up your creator profile first." });
      return;
    }
    const [event] = await db.insert(eventsTable).values({
      profileId: profile.id,
      title: body.title,
      description: body.description ?? "",
      startsAt: new Date(body.starts_at),
      kind: body.kind ?? "other",
      coverUrl: (await mirrorExternalMediaUrl(body.cover_url ?? null, { kind: "image", ownerKey: userId })) ?? null,
      destinationUrl: body.destination_url ?? null,
      ticketUrl: body.ticket_url ?? null,
    }).returning();
    res.status(201).json({ event: await refreshSupabaseStorageUrlsDeep(event) });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] POST /events failed", err);
    res.status(500).json({ error: "Couldn't create the event — try again." });
  }
});

/** Upcoming events (public), soonest first. */
router.get("/events", async (req, res) => {
  try {
    const now = new Date();
    const rows = await db.select({
      event: eventsTable,
      hostSlug: creatorProfilesTable.slug,
      hostName: creatorProfilesTable.displayName,
      hostAvatar: creatorProfilesTable.avatarUrl,
    })
      .from(eventsTable)
      .innerJoin(creatorProfilesTable, eq(eventsTable.profileId, creatorProfilesTable.id))
      .where(gte(eventsTable.startsAt, now))
      .orderBy(asc(eventsTable.startsAt)).limit(60);
    res.json(await refreshSupabaseStorageUrlsDeep({
      events: rows.map((r) => ({
        ...toEventDto(r.event),
        host: { slug: r.hostSlug, display_name: r.hostName, avatar_url: r.hostAvatar },
      })),
    }));
  } catch (err) {
    console.error("[community] GET /events failed", err);
    res.status(500).json({ error: "Couldn't load events — try again." });
  }
});

/** Event detail: host card (link graph -> profile), viewer RSVP state. */
router.get("/events/:id", async (req, res) => {
  try {
    await optionalAuth(req);
    const rows = await db.select({
      event: eventsTable,
      hostSlug: creatorProfilesTable.slug,
      hostName: creatorProfilesTable.displayName,
      hostAvatar: creatorProfilesTable.avatarUrl,
      hostUserId: creatorProfilesTable.userId,
    })
      .from(eventsTable)
      .innerJoin(creatorProfilesTable, eq(eventsTable.profileId, creatorProfilesTable.id))
      .where(eq(eventsTable.id, z.string().uuid().parse(param(req, "id")))).limit(1);
    const row = rows[0];
    if (!row) { res.status(404).json({ error: "Event not found." }); return; }
    let rsvped = false;
    if (req.userId) {
      const r = await db.select().from(eventRsvpsTable)
        .where(and(eq(eventRsvpsTable.eventId, row.event.id), eq(eventRsvpsTable.userId, req.userId))).limit(1);
      rsvped = r.length > 0;
    }
    res.json(await refreshSupabaseStorageUrlsDeep({
      event: toEventDto(row.event),
      host: { slug: row.hostSlug, display_name: row.hostName, avatar_url: row.hostAvatar },
      host_is_viewer: row.hostUserId === req.userId,
      rsvped,
    }));
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid event id." }); return; }
    console.error("[community] GET /events/:id failed", err);
    res.status(500).json({ error: "Couldn't load the event — try again." });
  }
});

/** RSVP: increments count, notifies the host (event_rsvp) and drops a
    reminder notification (event_reminder, link=/events/:id) for the RSVPer. */
router.post("/events/:id/rsvp", requireAuth, async (req, res) => {
  try {
    const eventId = z.string().uuid().parse(param(req, "id"));
    const userId = req.userId!;
    const evRows = await db.select({
      event: eventsTable,
      hostUserId: creatorProfilesTable.userId,
    })
      .from(eventsTable)
      .innerJoin(creatorProfilesTable, eq(eventsTable.profileId, creatorProfilesTable.id))
      .where(eq(eventsTable.id, eventId)).limit(1);
    const ev = evRows[0];
    if (!ev) { res.status(404).json({ error: "Event not found." }); return; }
    const existing = await db.select().from(eventRsvpsTable)
      .where(and(eq(eventRsvpsTable.eventId, eventId), eq(eventRsvpsTable.userId, userId))).limit(1);
    if (existing.length > 0) { res.status(409).json({ error: "You're already on the list." }); return; }
    await db.insert(eventRsvpsTable).values({ eventId, userId });
    await db.update(eventsTable)
      .set({ rsvpCount: sql`${eventsTable.rsvpCount} + 1` })
      .where(eq(eventsTable.id, eventId));
    // Reminder for the RSVPer — the bell renders it, linking back to the event.
    await notify({
      userId,
      kind: "event_reminder",
      title: `🦈 Reminder set: "${ev.event.title}"`,
      body: "Don't miss it — the reminder lives in your bell.",
      link: `/events/${eventId}`,
    });
    // Confirmation for the host (follows-on-content: event_rsvp).
    if (ev.hostUserId !== userId) {
      const myCard = await profileCards([userId]);
      const who = myCard[userId]?.displayName ?? "Someone";
      await notify({
        userId: ev.hostUserId,
        kind: "event_rsvp",
        title: `🦈 ${who} RSVP'd to "${ev.event.title}"`,
        body: "Your crowd is building — keep the hype going.",
        link: `/events/${eventId}`,
      });
    }
    res.status(201).json({ ok: true });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid event id." }); return; }
    console.error("[community] POST /events/:id/rsvp failed", err);
    res.status(500).json({ error: "Couldn't RSVP — try again." });
  }
});

/** Cancel an RSVP. */
router.post("/events/:id/unrsvp", requireAuth, async (req, res) => {
  try {
    const eventId = z.string().uuid().parse(param(req, "id"));
    const userId = req.userId!;
    const existing = await db.select().from(eventRsvpsTable)
      .where(and(eq(eventRsvpsTable.eventId, eventId), eq(eventRsvpsTable.userId, userId))).limit(1);
    if (existing.length === 0) { res.status(404).json({ error: "No RSVP to cancel." }); return; }
    await db.delete(eventRsvpsTable)
      .where(and(eq(eventRsvpsTable.eventId, eventId), eq(eventRsvpsTable.userId, userId)));
    await db.update(eventsTable)
      .set({ rsvpCount: sql`GREATEST(0, ${eventsTable.rsvpCount} - 1)` })
      .where(eq(eventsTable.id, eventId));
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid event id." }); return; }
    console.error("[community] POST /events/:id/unrsvp failed", err);
    res.status(500).json({ error: "Couldn't cancel — try again." });
  }
});

/* ── DMs ────────────────────────────────────────────────────────────────── */

const dmSendLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => (req as unknown as { userId?: string }).userId ?? ipKeyGenerator(req.ip ?? "127.0.0.1"),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Slow down, shark — you're sending too fast. Try again in a few." },
});

const broadcastLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => (req as unknown as { userId?: string }).userId ?? ipKeyGenerator(req.ip ?? "127.0.0.1"),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Broadcast limit reached for this hour — pace the drops." },
});

/** Get conversation by id, enforcing participant access. */
async function getConversation(id: string, userId: string) {
  const rows = await db.select().from(conversationsTable)
    .where(eq(conversationsTable.id, id)).limit(1);
  const c = rows[0];
  if (!c) return { error: 404 as const };
  if (c.participantA !== userId && c.participantB !== userId) return { error: 403 as const };
  return { conv: c };
}

function otherParticipant(conv: Conversation, me: string) {
  return conv.participantA === me ? conv.participantB : conv.participantA;
}

async function isMutual(aUserId: string, bUserId: string): Promise<boolean> {
  const [aProf, bProf] = await Promise.all([getMyProfile(aUserId), getMyProfile(bUserId)]);
  if (!aProf || !bProf) return false;
  const rows = await db.select().from(followsTable).where(or(
    and(eq(followsTable.followerUserId, aUserId), eq(followsTable.profileId, bProf.id)),
    and(eq(followsTable.followerUserId, bUserId), eq(followsTable.profileId, aProf.id)),
  ));
  const aFollowsB = rows.some((r) => r.followerUserId === aUserId && r.profileId === bProf.id);
  const bFollowsA = rows.some((r) => r.followerUserId === bUserId && r.profileId === aProf.id);
  return aFollowsB && bFollowsA;
}

/** Inbox + request lists. Other participant resolves to a profile card (link graph). */
router.get("/dm/conversations", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const convs = await db.select().from(conversationsTable)
      .where(or(eq(conversationsTable.participantA, userId), eq(conversationsTable.participantB, userId)))
      .orderBy(sql`${conversationsTable.lastMessageAt} DESC NULLS LAST`)
      .limit(100);
    const otherIds = convs.map((c) => otherParticipant(c, userId));
    const cards = await profileCards(otherIds);
    const convIds = convs.map((c) => c.id);
    let previews: Record<string, {
      body: string; createdAt: Date | null; senderUserId: string;
      attachmentType: string | null; attachmentName: string | null;
    }> = {};
    let unread: Record<string, number> = {};
    if (convIds.length > 0) {
      const lastMsgs = await db.select().from(messagesTable)
        .where(inArray(messagesTable.conversationId, convIds))
        .orderBy(desc(messagesTable.createdAt));
      for (const m of lastMsgs) {
        if (!previews[m.conversationId]) {
          previews[m.conversationId] = {
            body: m.body, createdAt: m.createdAt, senderUserId: m.senderUserId,
            attachmentType: m.attachmentType ?? null, attachmentName: m.attachmentName ?? null,
          };
        }
        if (m.senderUserId !== userId && !m.isRead) {
          unread[m.conversationId] = (unread[m.conversationId] ?? 0) + 1;
        }
      }
    }
    const shape = (c: Conversation) => {
      const otherId = otherParticipant(c, userId);
      const card = cards[otherId] ?? null;
      return {
        id: c.id,
        status: c.status,
        requested_by_me: c.requestedBy === userId,
        other: { user_id: otherId, profile: card },
        last_message: previews[c.id]
          ? {
              body: previews[c.id]!.body,
              createdAt: previews[c.id]!.createdAt,
              senderUserId: previews[c.id]!.senderUserId,
              attachment_type: previews[c.id]!.attachmentType,
              attachment_name: previews[c.id]!.attachmentName,
            }
          : null,
        unread: unread[c.id] ?? 0,
        last_message_at: c.lastMessageAt,
      };
    };
    res.json({
      inbox: convs.filter((c) => c.status === "inbox").map(shape),
      requests: convs.filter((c) => c.status === "request").map(shape),
      blocked: convs.filter((c) => c.status === "blocked").map(shape),
    });
  } catch (err) {
    console.error("[community] GET /dm/conversations failed", err);
    res.status(500).json({ error: "Couldn't load your DMs — try again." });
  }
});

/** Start a DM. Mutual followers land in the inbox; everyone else goes to requests. */
router.post("/dm/start", requireAuth, async (req, res) => {
  try {
    const { user_id: targetId } = dmStartSchema.parse(req.body);
    const userId = req.userId!;
    if (targetId === userId) { res.status(400).json({ error: "You can't DM yourself — journal instead." }); return; }
    const [a, b] = canonicalPair(userId, targetId);
    const existing = await db.select().from(conversationsTable)
      .where(and(eq(conversationsTable.participantA, a), eq(conversationsTable.participantB, b))).limit(1);
    if (existing[0]) {
      if (existing[0].status === "blocked") { res.status(403).json({ error: "This conversation is blocked." }); return; }
      res.json({ conversation: existing[0], existing: true });
      return;
    }
    const mutual = await isMutual(userId, targetId);
    const status = mutual ? "inbox" : "request";
    const [conv] = await db.insert(conversationsTable).values({
      participantA: a, participantB: b, status, requestedBy: userId,
    }).returning();
    if (status === "request") {
      const myCard = await profileCards([userId]);
      const who = myCard[userId]?.displayName ?? "Someone";
      /* Push wiring #6: the request announcement rides the one event
         door too (bell + a "messages"-gated device ping) — the local
         bell-only helper left requests invisible off-tab. */
      await notifyDmRequest({
        userId: targetId,
        kind: "dm_request",
        title: `🦈 ${who} sent you a message request`,
        body: mutual ? "" : "You don't follow each other — it's sitting in your requests.",
        link: "/messages",
      });
    }
    res.status(201).json({ conversation: conv, existing: false });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid user id." }); return; }
    console.error("[community] POST /dm/start failed", err);
    res.status(500).json({ error: "Couldn't start the conversation — try again." });
  }
});

/** Thread messages (paginated). Opening a thread marks incoming read. */
router.get("/dm/:id/messages", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const { conv, error } = await getConversation(param(req, "id"), userId);
    if (error || !conv) { res.status(error ?? 404).json({ error: "Conversation not found." }); return; }
    const limit = Math.min(100, Math.max(1, Number(req.query["limit"] ?? 50) || 50));
    const before = typeof req.query["before"] === "string" ? new Date(req.query["before"]) : null;
    const conds = [eq(messagesTable.conversationId, conv.id)];
    if (before && !Number.isNaN(before.getTime())) conds.push(lt(messagesTable.createdAt, before));
    const rows = await db.select().from(messagesTable)
      .where(and(...conds))
      .orderBy(desc(messagesTable.createdAt)).limit(limit);
    // Mark incoming as read (fire-and-forget semantics, awaited for correctness).
    await db.update(messagesTable)
      .set({ isRead: true })
      .where(and(
        eq(messagesTable.conversationId, conv.id),
        ne(messagesTable.senderUserId, userId),
        eq(messagesTable.isRead, false),
      ));
    const ordered = rows.reverse();
    res.json({
      messages: await Promise.all(ordered.map((m) => toMessageDtoFresh(m))),
      status: conv.status,
    });
  } catch (err) {
    console.error("[community] GET /dm/:id/messages failed", err);
    res.status(500).json({ error: "Couldn't load messages — try again." });
  }
});

/* ── DM reply drafts (STACK-20 #15) ──────────────────────────────────
   One in-progress reply per member per thread, held on the server so
   a half-written answer survives a closed panel, a rejoin and a
   phone reload — and comes back on any device. Private scratch: the
   participant gate (getConversation) decides who may touch the
   thread's drafts at all, and every read/write is then keyed by the
   caller's OWN user id, so the other participant can neither read
   nor overwrite my draft — they only ever see their own. Saving an
   empty (or all-whitespace) body IS clearing: the composer going
   blank retires the row, so cleared words can never resurrect on the
   next open. A landed send retires the sender's draft too (see the
   send handler). The body cap is the composer's own 2,000 chars. */

const dmDraftSchema = z.object({
  body: z.string().max(2000),
});

type DmDraftRow = typeof dmDraftsTable.$inferSelect;

function toDraftDto(row: DmDraftRow) {
  return { body: row.body, updated_at: row.updatedAt };
}

async function readOwnDraft(conversationId: string, userId: string) {
  const rows = await db.select().from(dmDraftsTable)
    .where(and(
      eq(dmDraftsTable.conversationId, conversationId),
      eq(dmDraftsTable.userId, userId),
    ))
    .limit(1);
  return rows[0] ?? null;
}

async function clearOwnDraft(conversationId: string, userId: string) {
  await db.delete(dmDraftsTable)
    .where(and(
      eq(dmDraftsTable.conversationId, conversationId),
      eq(dmDraftsTable.userId, userId),
    ));
}

type SaveDmDraftOutcome =
  | { kind: "saved"; draft: { body: string; updated_at: Date } }
  | { kind: "cleared" }
  | { kind: "not_found"; status: 404 | 403 }
  | { kind: "invalid"; message: string };

/** THE DM-draft write path — the PUT route below and the operator's
 *  drafts.dm tool (Phase 2 Lane D) both ride this one function, so a
 *  save means the same thing whoever asks: the participant gate
 *  first, the composer's own schema, and the write keyed by the
 *  caller's OWN user id — another participant's row is never the
 *  one written. An empty body clears, exactly as the composer does. */
export async function saveDmDraft(
  userId: string,
  conversationId: string,
  input: unknown,
): Promise<SaveDmDraftOutcome> {
  const { conv, error } = await getConversation(conversationId, userId);
  if (error || !conv) return { kind: "not_found", status: error ?? 404 };
  const parsed = dmDraftSchema.safeParse(input ?? {});
  if (!parsed.success) return { kind: "invalid", message: "Keep your draft under 2000 characters." };
  const { body } = parsed.data;
  if (body.trim().length === 0) {
    await clearOwnDraft(conv.id, userId);
    return { kind: "cleared" };
  }
  const now = new Date();
  const [row] = await db.insert(dmDraftsTable)
    .values({ conversationId: conv.id, userId, body, updatedAt: now })
    .onConflictDoUpdate({
      target: [dmDraftsTable.conversationId, dmDraftsTable.userId],
      set: { body, updatedAt: now },
    })
    .returning();
  return { kind: "saved", draft: row ? toDraftDto(row) : { body, updated_at: now } };
}

/** Read my saved reply draft for this thread (or null). */
router.get("/dm/:id/draft", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const { conv, error } = await getConversation(param(req, "id"), userId);
    if (error || !conv) { res.status(error ?? 404).json({ error: "Conversation not found." }); return; }
    const row = await readOwnDraft(conv.id, userId);
    res.json({ draft: row ? toDraftDto(row) : null });
  } catch (err) {
    console.error("[community] GET /dm/:id/draft failed", err);
    res.status(500).json({ error: "Couldn't load your draft — try again." });
  }
});

/** Save my reply draft for this thread. An empty body clears it. */
router.put("/dm/:id/draft", requireAuth, async (req, res) => {
  try {
    const outcome = await saveDmDraft(req.userId!, param(req, "id"), req.body);
    if (outcome.kind === "not_found") { res.status(outcome.status).json({ error: "Conversation not found." }); return; }
    if (outcome.kind === "invalid") { res.status(400).json({ error: outcome.message }); return; }
    if (outcome.kind === "cleared") { res.json({ draft: null }); return; }
    res.json({ draft: outcome.draft });
  } catch (err) {
    console.error("[community] PUT /dm/:id/draft failed", err);
    res.status(500).json({ error: "Couldn't save your draft — try again." });
  }
});

/** Clear my reply draft for this thread. */
router.delete("/dm/:id/draft", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const { conv, error } = await getConversation(param(req, "id"), userId);
    if (error || !conv) { res.status(error ?? 404).json({ error: "Conversation not found." }); return; }
    await clearOwnDraft(conv.id, userId);
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] DELETE /dm/:id/draft failed", err);
    res.status(500).json({ error: "Couldn't clear your draft — try again." });
  }
});

/* ── DM attachment upload (2.17) ─────────────────────────────────────
   The Post Office's own parcel window: multipart field "file", the
   sender's own work only. Rides the site's established upload path
   (multer memory storage → uploadMediaToSupabaseStorage, the publish
   pipeline) so the file lands in PERMANENT storage under the sender's
   own prefix — `dm/<userId>/<kind>/…` — and send-time validation can
   prove ownership from the ref alone. Limits match the site's upload
   rules (publish.ts): audio/video/image only, images 10 MB, the rest
   80 MB. Returns the permanent ref (what /send persists) plus a fresh
   URL for immediate preview. */
const dmUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DM_ATTACHMENT_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    const ok =
      file.mimetype.startsWith("audio/") ||
      file.mimetype.startsWith("video/") ||
      file.mimetype.startsWith("image/");
    if (ok) cb(null, true);
    else cb(new Error("Only audio, video, or image files can ride in a DM."));
  },
});

router.post("/dm/attachments/upload", requireAuth, dmSendLimiter, (req: Request, res: Response, next: NextFunction) => {
  dmUpload.single("file")(req, res, (multerErr: unknown) => {
    if (multerErr instanceof multer.MulterError) {
      if (multerErr.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: "FILE_TOO_LARGE", message: "That file exceeds the 80 MB limit for a DM hand-off." });
        return;
      }
      res.status(400).json({ error: multerErr.message });
      return;
    }
    if (multerErr instanceof Error) { res.status(400).json({ error: multerErr.message }); return; }
    void (async () => {
      if (!req.file) { res.status(400).json({ error: "No file provided." }); return; }
      try {
        const userId = req.userId!;
        if (req.file.mimetype.startsWith("image/") && req.file.size > DM_ATTACHMENT_IMAGE_MAX_BYTES) {
          res.status(413).json({ error: "FILE_TOO_LARGE", message: "Images must be 10 MB or smaller." });
          return;
        }
        const kind: DmAttachmentType = req.file.mimetype.startsWith("audio/")
          ? "audio"
          : req.file.mimetype.startsWith("video/")
            ? "video"
            : "image";
        const rawExt = (req.file.originalname.split(".").pop() ?? "bin").toLowerCase();
        const ext = rawExt.replace(/[^a-z0-9]/g, "") || "bin";
        const objectName = `${dmUploadPrefix(userId)}${kind}/${Date.now()}-${randomUUID()}.${ext}`;
        const ref = await uploadMediaToSupabaseStorage(objectName, req.file.buffer, req.file.mimetype || "application/octet-stream");
        const url = await refreshSupabaseStorageUrl(ref);
        res.status(201).json({
          url, ref, type: kind,
          name: req.file.originalname.slice(0, 200),
          size: req.file.size,
        });
      } catch (err) {
        console.error("[community] POST /dm/attachments/upload failed", err);
        res.status(500).json({ error: "The upload didn't land — try again." });
      }
    })().catch(next);
  });
});

/** Send a message. Rate-limited (anti-spam), 2000 chars max. A send may
 *  carry an attachment (2.17) — words optional when work rides along. */
router.post("/dm/:id/send", requireAuth, dmSendLimiter, async (req, res) => {
  try {
    const userId = req.userId!;
    const { conv, error } = await getConversation(param(req, "id"), userId);
    if (error || !conv) { res.status(error ?? 404).json({ error: "Conversation not found." }); return; }
    if (conv.status === "blocked") { res.status(403).json({ error: "This conversation is blocked." }); return; }
    if (conv.status === "request" && conv.requestedBy !== userId) {
      res.status(403).json({ error: "Accept the request before you reply." });
      return;
    }
    const { body, attachment } = dmSendSchema.parse(req.body);
    let settled: { ref: string } | null = null;
    if (attachment) {
      const s = await settleDmAttachment(attachment, userId);
      if ("error" in s) { res.status(400).json({ error: s.error }); return; }
      settled = s;
    }
    const [msg] = await db.insert(messagesTable).values({
      conversationId: conv.id, senderUserId: userId, body,
      attachmentUrl: settled?.ref ?? null,
      attachmentType: attachment?.type ?? null,
      attachmentName: attachment?.name ?? null,
    }).returning();
    await db.update(conversationsTable)
      .set({ lastMessageAt: new Date() })
      .where(eq(conversationsTable.id, conv.id));
    /* A landed send retires the SENDER's saved draft for this thread
       (STACK-20 #15): the words live in the thread now, so the draft
       bench must not hand them back at the next open. Only the
       sender's own row goes — the other participant's draft is
       untouched. Best-effort: the message already landed, so a failed
       clear is logged, never a failed send. */
    try {
      await clearOwnDraft(conv.id, userId);
    } catch (draftErr) {
      console.error("[community] send landed but the draft clear failed", draftErr);
    }
    /* Push wiring #6: the message has landed — ping the other
       participant (inbox threads only; request threads were already
       announced by dm_request at conversation start). Best-effort. */
    if (conv.status === "inbox") {
      const partnerId = otherParticipant(conv, userId);
      const myCard = await profileCards([userId]);
      await notifyDmReceived({
        partnerId,
        senderName: myCard[userId]?.displayName ?? "Someone",
        body,
        hasAttachment: !!settled,
      });
    }
    /* Keyword automations (Wave 4 #32): if this sender is a fan with
       a pending email capture in this thread and the message carries
       an address, the capture rail files it into the creator's list.
       Fire-and-forget — it can never fail the send that landed. */
    queueDmEmailCapture({ senderUserId: userId, conversationId: conv.id, body });
    res.status(201).json({ message: msg ? await toMessageDtoFresh(msg) : msg });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Keep it under 2000 characters." }); return; }
    console.error("[community] POST /dm/:id/send failed", err);
    res.status(500).json({ error: "Couldn't send — try again." });
  }
});

/** Accept a message request (moves it to the inbox). */
router.post("/dm/:id/accept", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const { conv, error } = await getConversation(param(req, "id"), userId);
    if (error || !conv) { res.status(error ?? 404).json({ error: "Conversation not found." }); return; }
    if (conv.status !== "request") { res.status(400).json({ error: "Nothing to accept here." }); return; }
    if (conv.requestedBy === userId) { res.status(400).json({ error: "You sent this request — the other side accepts." }); return; }
    await db.update(conversationsTable).set({ status: "inbox" }).where(eq(conversationsTable.id, conv.id));
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] POST /dm/:id/accept failed", err);
    res.status(500).json({ error: "Couldn't accept — try again." });
  }
});

/** Decline a message request (deletes the conversation + thread). */
router.post("/dm/:id/decline", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const { conv, error } = await getConversation(param(req, "id"), userId);
    if (error || !conv) { res.status(error ?? 404).json({ error: "Conversation not found." }); return; }
    if (conv.status !== "request") { res.status(400).json({ error: "Nothing to decline here." }); return; }
    if (conv.requestedBy === userId) { res.status(400).json({ error: "You sent this request — cancel it by blocking instead." }); return; }
    await db.delete(conversationsTable).where(eq(conversationsTable.id, conv.id));
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] POST /dm/:id/decline failed", err);
    res.status(500).json({ error: "Couldn't decline — try again." });
  }
});

/** Block a conversation. */
router.post("/dm/:id/block", requireAuth, async (req, res) => {
  try {
    const userId = req.userId!;
    const { conv, error } = await getConversation(param(req, "id"), userId);
    if (error || !conv) { res.status(error ?? 404).json({ error: "Conversation not found." }); return; }
    await db.update(conversationsTable).set({ status: "blocked" }).where(eq(conversationsTable.id, conv.id));
    /* Video calls (Phase 1): a block SEVERS any ringing/live call on
       this conversation — privacy is inherited exactly, so the call
       dies the moment the block lands. Best-effort: the block itself
       already landed (sever failures are logged inside the hook). */
    await severVideoCallsForConversation(conv.id);
    res.json({ ok: true });
  } catch (err) {
    console.error("[community] POST /dm/:id/block failed", err);
    res.status(500).json({ error: "Couldn't block — try again." });
  }
});

/* ── GROUPS: broadcast DMs (5-6 star power tool, owner only) ────────────── */

/** Broadcast one message to every member as a DM (owner only, capped, rate-limited). */
router.post("/groups/:slug/broadcast", requireAuth, broadcastLimiter, async (req, res) => {
  try {
    const group = await getGroupBySlug(param(req, "slug"));
    if (!group) { res.status(404).json({ error: "Group not found." }); return; }
    const userId = req.userId!;
    const role = await membershipRole(group.id, userId);
    if (role !== "owner") { res.status(403).json({ error: "Only the group owner can broadcast." }); return; }
    const { body } = dmSendSchema.parse(req.body);
    const members = await db.select({ userId: groupMembersTable.userId })
      .from(groupMembersTable)
      .where(and(eq(groupMembersTable.groupId, group.id), ne(groupMembersTable.userId, userId)))
      .limit(200);
    let sent = 0;
    const now = new Date();
    for (const m of members) {
      const [a, b] = canonicalPair(userId, m.userId);
      let convRows = await db.select().from(conversationsTable)
        .where(and(eq(conversationsTable.participantA, a), eq(conversationsTable.participantB, b))).limit(1);
      let conv = convRows[0];
      if (!conv) {
        const ins = await db.insert(conversationsTable).values({
          participantA: a, participantB: b, status: "inbox", requestedBy: userId,
        }).returning();
        conv = ins[0]!;
      }
      if (conv.status === "blocked") continue;
      await db.insert(messagesTable).values({ conversationId: conv.id, senderUserId: userId, body });
      await db.update(conversationsTable).set({ lastMessageAt: now }).where(eq(conversationsTable.id, conv.id));
      sent++;
    }
    res.json({ ok: true, sent });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "Invalid input." }); return; }
    console.error("[community] POST /groups/:slug/broadcast failed", err);
    res.status(500).json({ error: "Couldn't broadcast — try again." });
  }
});

/* ── EVENTS: host analytics (4-6 star power tool, host only) ─────────────── */

/** RSVP analytics for the host: total + signups per day (last 30 days). */
router.get("/events/:id/stats", requireAuth, async (req, res) => {
  try {
    const eventId = z.string().uuid().parse(param(req, "id"));
    const userId = req.userId!;
    const profile = await getMyProfile(userId);
    const evRows = await db.select().from(eventsTable).where(eq(eventsTable.id, eventId)).limit(1);
    const ev = evRows[0];
    if (!ev) { res.status(404).json({ error: "Event not found." }); return; }
    if (!profile || ev.profileId !== profile.id) {
      res.status(403).json({ error: "Only the host can see event analytics." });
      return;
    }
    const byDay = await db.select({
      day: sql<string>`to_char(${eventRsvpsTable.createdAt}, 'YYYY-MM-DD')`,
      count: sql<number>`count(*)::int`,
    })
      .from(eventRsvpsTable)
      .where(and(
        eq(eventRsvpsTable.eventId, eventId),
        gte(eventRsvpsTable.createdAt, sql`now() - interval '30 days'`),
      ))
      .groupBy(sql`to_char(${eventRsvpsTable.createdAt}, 'YYYY-MM-DD')`)
      .orderBy(sql`to_char(${eventRsvpsTable.createdAt}, 'YYYY-MM-DD')`);
    res.json({ total: ev.rsvpCount, by_day: byDay });
  } catch (err) {
    if (err instanceof z.ZodError) { res.status(400).json({ error: "Invalid event id." }); return; }
    console.error("[community] GET /events/:id/stats failed", err);
    res.status(500).json({ error: "Couldn't load stats — try again." });
  }
});

/* ── EXPLORE ─────────────────────────────────────────────────────────────── */

/** Blended "best of everything" payload. Every card deep-links to its destination. */
router.get("/explore", async (req, res) => {
  /* Per-section settle (earnings.ts pattern, S27-29): Explore is a blend
     of five independent sources, so one source's failure degrades ONLY
     its own section to its empty shape ([]); the response carries the
     surviving sections plus partial/failed_sections so the client can
     show a per-section error state. The whole request 500s only when
     EVERY section failed — a total failure, not a blend with gaps. */
  const settle = async <T,>(
    name: string,
    fn: () => Promise<T[]>,
  ): Promise<{ items: T[]; failed: boolean }> => {
    try {
      return { items: await fn(), failed: false };
    } catch (err) {
      console.error(`[community] GET /explore ${name} section failed`, err);
      return { items: [], failed: true };
    }
  };

  const shorts = await settle("shorts", async () => {
    const shortRows = await db.select({
      video: profileVideosTable,
      hostSlug: creatorProfilesTable.slug,
      hostName: creatorProfilesTable.displayName,
      hostAvatar: creatorProfilesTable.avatarUrl,
    })
      .from(profileVideosTable)
      .innerJoin(creatorProfilesTable, eq(profileVideosTable.profileId, creatorProfilesTable.id))
      .where(and(
        eq(creatorProfilesTable.isPublic, true),
        sql`${profileVideosTable.durationSec} > 0`,
        sql`${profileVideosTable.durationSec} <= 65`,
      ))
      .orderBy(desc(profileVideosTable.viewCount)).limit(10);
    return shortRows.map((r) => ({
      id: r.video.id, title: r.video.title, thumbnail_url: r.video.thumbnailUrl,
      view_count: r.video.viewCount, duration_sec: r.video.durationSec,
      creator: { slug: r.hostSlug, display_name: r.hostName, avatar_url: r.hostAvatar },
    }));
  });

  const creators = await settle("creators", async () => {
    const creatorRows = await db.select().from(creatorProfilesTable)
      .where(eq(creatorProfilesTable.isPublic, true))
      .orderBy(desc(creatorProfilesTable.followerCount)).limit(10);
    return creatorRows.map((c) => ({
      id: c.id, slug: c.slug, display_name: c.displayName, avatar_url: c.avatarUrl,
      vertical: c.vertical, follower_count: c.followerCount,
    }));
  });

  const posts = await settle("posts", async () => {
    const postRows = await db.select({
      post: groupPostsTable,
      groupSlug: groupsTable.slug,
      groupName: groupsTable.name,
    })
      .from(groupPostsTable)
      .innerJoin(groupsTable, eq(groupPostsTable.groupId, groupsTable.id))
      .where(eq(groupsTable.isPublic, true))
      /* Was ordered by the dead like_count (always 0 = recency in practice);
         the column is dropped (migration 0310), so recency is explicit. */
      .orderBy(desc(groupPostsTable.createdAt)).limit(10);
    const postCards = await profileCards(postRows.map((r) => r.post.authorUserId));
    return postRows.map((r) => ({
      id: r.post.id, body: r.post.body, like_count: 0, created_at: r.post.createdAt,
      group: { slug: r.groupSlug, name: r.groupName },
      author: postCards[r.post.authorUserId] ?? null,
    }));
  });

  const events = await settle("events", async () => {
    const now = new Date();
    const eventRows = await db.select({
      event: eventsTable,
      hostSlug: creatorProfilesTable.slug,
      hostName: creatorProfilesTable.displayName,
      hostAvatar: creatorProfilesTable.avatarUrl,
    })
      .from(eventsTable)
      .innerJoin(creatorProfilesTable, eq(eventsTable.profileId, creatorProfilesTable.id))
      .where(gte(eventsTable.startsAt, now))
      .orderBy(asc(eventsTable.startsAt)).limit(8);
    return eventRows.map((r) => ({
      id: r.event.id, title: r.event.title, kind: r.event.kind, starts_at: r.event.startsAt,
      cover_url: r.event.coverUrl, rsvp_count: r.event.rsvpCount,
      host: { slug: r.hostSlug, display_name: r.hostName, avatar_url: r.hostAvatar },
    }));
  });

  const groups = await settle("groups", async () => {
    const groupRows = await db.select().from(groupsTable)
      .where(eq(groupsTable.isPublic, true))
      .orderBy(desc(groupsTable.memberCount)).limit(8);
    return groupRows.map((g) => ({
      id: g.id, slug: g.slug, name: g.name, description: g.description,
      cover_url: g.coverUrl, member_count: g.memberCount,
    }));
  });

  const sections = { shorts, creators, posts, events, groups };
  const failedSections = Object.entries(sections)
    .filter(([, s]) => s.failed)
    .map(([name]) => name);

  if (failedSections.length === Object.keys(sections).length) {
    console.error("[community] GET /explore failed — every section source failed");
    res.status(500).json({ error: "Couldn't load Explore — try again." });
    return;
  }

  try {
    res.json(await refreshSupabaseStorageUrlsDeep({
      shorts: shorts.items,
      creators: creators.items,
      posts: posts.items,
      events: events.items,
      groups: groups.items,
      /* Additive + backward-compatible: older clients ignore these. */
      partial: failedSections.length > 0,
      failed_sections: failedSections,
    }));
  } catch (err) {
    console.error("[community] GET /explore failed", err);
    res.status(500).json({ error: "Couldn't load Explore — try again." });
  }
});

/* ── Profile resolution (link-graph glue) ─────────────────────────────────
   GET /api/profiles/resolve?slug= — maps a creator slug to its user_id so
   any surface (groups, events, explore, profiles) can deep-link
   "Message" -> /messages?to=<user_id>. Kept here (not in creator-platform)
   so all cross-surface wiring lives in one contract.
   Privacy: only resolves PUBLIC profiles. Private profiles return 404 so
   their user_id can't be enumerated via slug guessing. */
router.get("/profiles/resolve", async (req, res) => {
  try {
    const slug = typeof req.query["slug"] === "string" ? req.query["slug"].trim().toLowerCase() : "";
    if (!slug) { res.status(400).json({ error: "slug is required." }); return; }
    const rows = await db.select({
      userId: creatorProfilesTable.userId,
      slug: creatorProfilesTable.slug,
      displayName: creatorProfilesTable.displayName,
      avatarUrl: creatorProfilesTable.avatarUrl,
    })
      .from(creatorProfilesTable)
      .where(and(
        eq(creatorProfilesTable.slug, slug),
        eq(creatorProfilesTable.isPublic, true),
      ))
      .limit(1);
    const p = rows[0];
    if (!p) { res.status(404).json({ error: "Creator not found." }); return; }
    res.json({ user_id: p.userId, slug: p.slug, display_name: p.displayName, avatar_url: p.avatarUrl });
  } catch (err) {
    console.error("[community] GET /profiles/resolve failed", err);
    res.status(500).json({ error: "Couldn't resolve the profile — try again." });
  }
});

export default router;
