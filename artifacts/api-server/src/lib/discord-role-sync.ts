import { createHash, randomInt } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  userDiscordLinksTable,
  discordTierRolesTable,
  discordRoleSyncQueueTable,
  discordRoleSyncStateTable,
  fanMembersTable,
} from "@workspace/db";
import { logger } from "./logger";
import { effectiveFanMemberStatus } from "./fan-tier-gate";
import {
  getDiscordRoleBot,
  type DiscordRoleBot,
} from "./discord-role-bot";

/* ── Discord membership role sync (Stack 20 item 2) ───────────────────
   Fan tiers grant/revoke Discord roles in the creator's server.

   LINK: there is no user OAuth flow in the existing Discord routes
   (routes/discord.ts is webhook-paste; routes/discord-bot.ts carries
   only the BOT's install OAuth) — so the link proof is a bot-issued
   code: the member enters their Discord user ID, the bot DMs them a
   one-time code over REST, and they type the code back here. Only the
   code's SHA-256 is stored. That proves the member controls the
   Discord account without any new OAuth app or redirect surface.

   SYNC: membership writes enqueue a durable intent
   (discord_role_sync_queue); the drain — ridden by the existing
   job-poller, no new cron — recomputes the DESIRED roles from the
   live membership rows at drain time (so a stale event can never
   apply a stale outcome) and diffs them against the roles recorded
   as actually applied (discord_role_sync_state). A reconcile pass
   re-enqueues every linked pair on an interval, so events with no
   write at all (read-time expiry in effectiveFanMemberStatus) and
   events missed while the bot was down still heal.

   HONESTY: a role counts as applied only after Discord answered the
   grant/revoke call. No bot token → 'not_connected'. Discord refusal
   (403 = the bot lacks Manage Roles or its role sits below the
   mapped role; 404 = the member left the server) → 'failed' with the
   error kept on the state row and surfaced in the API. Nothing here
   ever writes a success it did not observe. Role sync is a pure
   integration — it charges ZERO credits, always. */

/* ── Link codes ─────────────────────────────────────────────────────── */

const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateLinkCode(): string {
  let code = "";
  for (let i = 0; i < 8; i++) code += LINK_CODE_ALPHABET[randomInt(LINK_CODE_ALPHABET.length)];
  return code;
}

export function hashLinkCode(code: string): string {
  return createHash("sha256").update(code.trim().toUpperCase()).digest("hex");
}

export const LINK_CODE_TTL_MS = 10 * 60 * 1000;

/** Discord snowflakes are 17–20 digit numeric strings. */
export function isDiscordSnowflake(id: string): boolean {
  return /^\d{17,20}$/.test(id.trim());
}

/* ── Pure desired/diff computation (unit-tested without a DB) ──────── */

export interface TierRoleMappingLike {
  tier_id: string;
  guild_id: string;
  discord_role_id: string;
}

export interface MemberLike {
  tier_id: string;
  status: string;
  fan_user_id: string | null;
  trial_ends_at: Date | string | null;
  current_period_end: Date | string | null;
  paused_at?: Date | string | null;
  paused_until?: Date | string | null;
}

/** The roles a fan SHOULD hold for one creator right now: the mapped
 *  role of every tier whose membership effectively admits them
 *  (active / trialing only — the fan-tier-gate semantics). */
export function desiredRoleIdsFor(
  memberships: readonly MemberLike[],
  mappings: readonly TierRoleMappingLike[],
  now: Date = new Date(),
): string[] {
  const byTier = new Map(mappings.map((m) => [m.tier_id, m.discord_role_id]));
  const desired = new Set<string>();
  for (const m of memberships) {
    const roleId = byTier.get(m.tier_id);
    if (!roleId) continue;
    const effective = effectiveFanMemberStatus(m, now);
    if (effective === "active" || effective === "trialing") desired.add(roleId);
  }
  return [...desired];
}

export function diffRoles(
  desired: readonly string[],
  applied: readonly string[],
): { grant: string[]; revoke: string[] } {
  const desiredSet = new Set(desired);
  const appliedSet = new Set(applied);
  return {
    grant: desired.filter((r) => !appliedSet.has(r)),
    revoke: applied.filter((r) => !desiredSet.has(r)),
  };
}

/* ── One pair sync against an injected bot (unit-tested) ───────────── */

export type PairSyncStatus = "synced" | "not_connected" | "failed";

export interface PairSyncResult {
  status: PairSyncStatus;
  /* The role ids verified applied after this pass. On failure this is
     the subset that actually landed — never the hoped-for set. */
  appliedRoleIds: string[];
  granted: string[];
  revoked: string[];
  error: string | null;
}

export async function syncPairRoles(input: {
  bot: DiscordRoleBot | null;
  guildId: string | null;
  discordUserId: string | null;
  desiredRoleIds: readonly string[];
  appliedRoleIds: readonly string[];
}): Promise<PairSyncResult> {
  const { grant, revoke } = diffRoles(input.desiredRoleIds, input.appliedRoleIds);
  const applied = new Set(input.appliedRoleIds);
  const granted: string[] = [];
  const revoked: string[] = [];

  if (grant.length === 0 && revoke.length === 0) {
    return { status: "synced", appliedRoleIds: [...applied], granted, revoked, error: null };
  }
  if (!input.bot || !input.guildId || !input.discordUserId) {
    const reason = !input.bot
      ? "bot_not_connected"
      : !input.guildId
        ? "no_guild_configured"
        : "discord_not_linked";
    return { status: "not_connected", appliedRoleIds: [...applied], granted, revoked, error: reason };
  }

  try {
    for (const roleId of revoke) {
      await input.bot.removeRole(input.guildId, input.discordUserId, roleId);
      applied.delete(roleId);
      revoked.push(roleId);
    }
    for (const roleId of grant) {
      await input.bot.addRole(input.guildId, input.discordUserId, roleId);
      applied.add(roleId);
      granted.push(roleId);
    }
    return { status: "synced", appliedRoleIds: [...applied], granted, revoked, error: null };
  } catch (err) {
    /* W7-D02: the result error is persisted (state table, queue row,
       userDiscordLinks.last_sync_error) and returned to the member —
       store the house code only; raw Discord API text goes to the log. */
    logger.error({ err }, "[discord-role-sync] pair sync failed");
    return { status: "failed", appliedRoleIds: [...applied], granted, revoked, error: "discord_sync_failed" };
  }
}

/* ── Enqueue (called from membership writes; never throws) ─────────── */

export async function enqueueDiscordRoleSync(
  fanUserId: string | null | undefined,
  creatorUserId: string | null | undefined,
  reason: string,
): Promise<void> {
  if (!fanUserId || !creatorUserId) return;
  try {
    await db.insert(discordRoleSyncQueueTable).values({
      fan_user_id: fanUserId,
      creator_user_id: creatorUserId,
      reason,
    });
  } catch (err) {
    /* A failed enqueue must never fail the membership write it rides
       on — the reconcile pass re-enqueues every linked pair anyway. */
    logger.warn({ err, fanUserId, creatorUserId }, "[discord-role-sync] enqueue failed (reconcile will heal)");
  }
}

/** Enqueue every fan of a tier — used when a tier's role mapping
 *  changes, so existing members gain/lose the role without waiting
 *  for their next membership event. Never throws. */
export async function enqueueDiscordRoleSyncForTier(
  creatorUserId: string,
  tierId: string,
  reason: string,
): Promise<void> {
  try {
    const members = await db
      .select({ fan_user_id: fanMembersTable.fan_user_id })
      .from(fanMembersTable)
      .where(and(eq(fanMembersTable.user_id, creatorUserId), eq(fanMembersTable.tier_id, tierId)));
    const fans = [...new Set(members.map((m) => m.fan_user_id).filter((x): x is string => !!x))];
    for (const fan of fans) await enqueueDiscordRoleSync(fan, creatorUserId, reason);
  } catch (err) {
    logger.warn({ err, creatorUserId, tierId }, "[discord-role-sync] tier enqueue failed (reconcile will heal)");
  }
}

/* ── Drain (job-poller phase) ──────────────────────────────────────── */

const DRAIN_BATCH = 50;

async function upsertSyncState(input: {
  fanUserId: string;
  creatorUserId: string;
  guildId: string | null;
  result: PairSyncResult;
}): Promise<void> {
  const now = new Date();
  const existing = await db
    .select()
    .from(discordRoleSyncStateTable)
    .where(
      and(
        eq(discordRoleSyncStateTable.fan_user_id, input.fanUserId),
        eq(discordRoleSyncStateTable.creator_user_id, input.creatorUserId),
      ),
    )
    .limit(1);
  const values = {
    guild_id: input.guildId,
    applied_role_ids: input.result.appliedRoleIds,
    last_status: input.result.status,
    last_error: input.result.error,
    last_synced_at: now,
    updated_at: now,
  };
  if (existing[0]) {
    await db
      .update(discordRoleSyncStateTable)
      .set(values)
      .where(eq(discordRoleSyncStateTable.id, existing[0].id));
  } else {
    await db.insert(discordRoleSyncStateTable).values({
      fan_user_id: input.fanUserId,
      creator_user_id: input.creatorUserId,
      ...values,
    });
  }
  /* Mirror the freshest outcome onto the fan's link row, so the
     member-facing link state never claims more than the last drain. */
  await db
    .update(userDiscordLinksTable)
    .set({
      last_sync_at: now,
      last_sync_status: input.result.status,
      last_sync_error: input.result.error,
      updated_at: now,
    })
    .where(eq(userDiscordLinksTable.user_id, input.fanUserId));
}

export async function drainDiscordRoleSyncQueue(
  botOverride?: DiscordRoleBot | null,
): Promise<{ processed: number; synced: number; failed: number; notConnected: number }> {
  const bot = botOverride !== undefined ? botOverride : getDiscordRoleBot();
  const pending = await db
    .select()
    .from(discordRoleSyncQueueTable)
    .where(eq(discordRoleSyncQueueTable.status, "pending"))
    .limit(DRAIN_BATCH);
  const counts = { processed: 0, synced: 0, failed: 0, notConnected: 0 };
  if (pending.length === 0) return counts;

  /* One drain per (fan, creator) pair per pass — the desired state is
     recomputed live, so duplicate intents for a pair collapse. */
  const pairs = new Map<string, { fan: string; creator: string; rows: typeof pending }>();
  for (const row of pending) {
    const key = `${row.fan_user_id}:${row.creator_user_id}`;
    const entry = pairs.get(key) ?? { fan: row.fan_user_id, creator: row.creator_user_id, rows: [] as typeof pending };
    entry.rows.push(row);
    pairs.set(key, entry);
  }

  for (const { fan, creator, rows } of pairs.values()) {
    counts.processed++;
    let result: PairSyncResult;
    let guildId: string | null = null;
    try {
      const [link] = await db
        .select()
        .from(userDiscordLinksTable)
        .where(eq(userDiscordLinksTable.user_id, fan))
        .limit(1);
      const mappings = await db
        .select()
        .from(discordTierRolesTable)
        .where(eq(discordTierRolesTable.creator_user_id, creator));
      guildId = mappings[0]?.guild_id ?? null;
      const [state] = await db
        .select()
        .from(discordRoleSyncStateTable)
        .where(
          and(
            eq(discordRoleSyncStateTable.fan_user_id, fan),
            eq(discordRoleSyncStateTable.creator_user_id, creator),
          ),
        )
        .limit(1);
      if (!guildId && state?.guild_id) guildId = state.guild_id;

      const linked = link && link.link_state === "linked" ? link : null;
      let desired: string[] = [];
      if (linked) {
        const memberships = await db
          .select()
          .from(fanMembersTable)
          .where(and(eq(fanMembersTable.user_id, creator), eq(fanMembersTable.fan_user_id, fan)));
        desired = desiredRoleIdsFor(memberships, mappings);
      }
      result = await syncPairRoles({
        bot,
        guildId,
        discordUserId: linked?.discord_user_id ?? link?.discord_user_id ?? null,
        desiredRoleIds: desired,
        appliedRoleIds: state?.applied_role_ids ?? [],
      });
      /* Unlinked fans reach here with desired=[] and their stored
         Discord id, so roles applied before the unlink are revoked
         for real; a missing bot/guild/id reports 'not_connected'
         instead of pretending the revoke happened. */
      await upsertSyncState({ fanUserId: fan, creatorUserId: creator, guildId, result });
    } catch (err) {
      result = {
        status: "failed",
        appliedRoleIds: [],
        granted: [],
        revoked: [],
        /* W7-D02: house code only — raw DB/membership text stays in
           the logger.error below. */
        error: "discord_sync_failed",
      };
      logger.error({ err, fan, creator }, "[discord-role-sync] drain pair failed");
    }

    if (result.status === "synced") counts.synced++;
    else if (result.status === "not_connected") counts.notConnected++;
    else counts.failed++;

    const rowStatus = result.status === "synced" ? "done" : "failed";
    await db
      .update(discordRoleSyncQueueTable)
      .set({
        status: rowStatus,
        attempts: 1,
        last_error: result.error,
        processed_at: new Date(),
      })
      .where(
        inArray(
          discordRoleSyncQueueTable.id,
          rows.map((r) => r.id),
        ),
      );
  }
  return counts;
}

/* ── Reconcile (job-poller phase, internally throttled) ────────────── */

const RECONCILE_INTERVAL_MS = Math.max(
  60_000,
  Number(process.env["DISCORD_ROLE_RECONCILE_INTERVAL_MS"] ?? "900000"),
);
let lastReconcileAt = 0;

/** Test seam. */
export function __resetDiscordRoleReconcileClock(): void {
  lastReconcileAt = 0;
}

/** Re-enqueue every (linked fan, creator) pair that has a membership
 *  or a sync-state row, then drain. This is the self-heal: read-time
 *  expiries, missed webhooks, and bot-down windows all converge here.
 *  Never throws. */
export async function runDiscordRoleReconcile(nowMs: number = Date.now()): Promise<void> {
  if (nowMs - lastReconcileAt < RECONCILE_INTERVAL_MS) return;
  lastReconcileAt = nowMs;
  try {
    const links = await db
      .select()
      .from(userDiscordLinksTable)
      .where(eq(userDiscordLinksTable.link_state, "linked"));
    for (const link of links) {
      const creators = new Set<string>();
      const memberships = await db
        .select({ user_id: fanMembersTable.user_id })
        .from(fanMembersTable)
        .where(eq(fanMembersTable.fan_user_id, link.user_id));
      for (const m of memberships) creators.add(m.user_id);
      const states = await db
        .select({ creator_user_id: discordRoleSyncStateTable.creator_user_id })
        .from(discordRoleSyncStateTable)
        .where(eq(discordRoleSyncStateTable.fan_user_id, link.user_id));
      for (const s of states) creators.add(s.creator_user_id);
      for (const creator of creators) {
        await enqueueDiscordRoleSync(link.user_id, creator, "reconcile");
      }
    }
    await drainDiscordRoleSyncQueue();
  } catch (err) {
    logger.error({ err }, "[discord-role-sync] reconcile failed");
  }
}
