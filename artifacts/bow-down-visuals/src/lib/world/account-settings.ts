/* ─── Account settings desk seam (STACK-50 world-settings) ─────────────
   The rails + tables of record for the World's home for the Settings
   page remainder (census item 10): the cards the Account Desk's first
   slice (cursor / retention / delight / export) never covered —
   change-email, device push, signature sounds, feedback prompts,
   viral-spike, Second Life, Month Wrapped, currency display, group
   digest, content warnings, the Discord webhook, developer API keys
   + API webhooks, and the Vault. Every path below is the 2D card's
   own rail, byte for byte; the pickers mirror the cards' own
   pickPrefs so a malformed answer degrades to the card's defaults,
   never to an invented state. All of these rails are free — nothing
   here charges, so no CreditConfirm rides any of them.

   DISCORD ROLE SYNC (stack50 wave 2 item W2-12): the DiscordRoleSync
   Settings card's rails, docked beside the Discord webhook above —
     GET    /api/discord-roles/link             → my link + last sync
     POST   /api/discord-roles/link/start       → DM a one-time code
     POST   /api/discord-roles/link/confirm     → { code } → linked
     DELETE /api/discord-roles/link             → unlink
     GET    /api/discord-roles/mappings         → my tiers + role map
     PUT    /api/discord-roles/mappings/:tierId → { discord_role_id }
   The normalizers mirror the card's honesty: a malformed answer is
   a failed read (null), never a dressed-up "not linked"; the sync
   chip words ride the card's own discordRoles.* catalog keys. */

import type { SoundPrefs } from "../signature-sounds";
import type { PushCategory } from "../push-client";

/* ── Rail paths — the 2D cards' own endpoints ─────────────────────── */

export const SOUND_PREFS_PATH = "/api/sound-prefs";
export const FEEDBACK_PREFS_PATH = "/api/pitch-fix/feedback-prefs";
export const VIRAL_SPIKE_PREFS_PATH = "/api/viral-spike-prefs";
export const MONTH_WRAPPED_PREFS_PATH = "/api/month-wrapped/prefs";
export const GROUP_DIGEST_PREFS_PATH = "/api/group-digest-prefs";
export const SECOND_LIFE_PREFS_PATH = "/api/second-life/prefs";
export const SECOND_LIFE_REVIVALS_PATH = "/api/second-life/revivals?status=proposed";
export const DISCORD_STATUS_PATH = "/api/discord/status";
export const DISCORD_WEBHOOK_PATH = "/api/discord/webhook";
export const DISCORD_ROLES_LINK_PATH = "/api/discord-roles/link";
export const DISCORD_ROLES_LINK_START_PATH = "/api/discord-roles/link/start";
export const DISCORD_ROLES_LINK_CONFIRM_PATH = "/api/discord-roles/link/confirm";
export const DISCORD_ROLES_MAPPINGS_PATH = "/api/discord-roles/mappings";
export const discordRoleMappingPath = (tierId: string): string =>
  `/api/discord-roles/mappings/${encodeURIComponent(tierId)}`;
export const API_KEYS_PATH = "/api/api-keys";
export const API_WEBHOOKS_PATH = "/api/api-webhooks";
export const VAULT_PATH = "/api/account/vault";

export const apiKeyPath = (id: string): string => `/api/api-keys/${id}`;
export const apiWebhookPath = (id: string): string => `/api/api-webhooks/${id}`;
export const webhookDeliveriesPath = (id: string): string =>
  `/api/api-webhooks/${id}/deliveries`;
export const secondLifeDecisionPath = (id: string): string =>
  `/api/second-life/revivals/${id}/decision`;
export const vaultJobPath = (jobId: string): string => `/api/account/vault/${jobId}`;

/* ── Sound prefs — the SoundPrefsSettings card's own table + picker ── */

export type SoundPrefKey = keyof SoundPrefs;

export const SOUND_KIND_ROWS: { key: SoundPrefKey; i18n: string; testKind: "notification" | "message" | "success" | "error" | "ringtone" }[] = [
  { key: "notifications_enabled", i18n: "notifications", testKind: "notification" },
  { key: "messages_enabled", i18n: "messages", testKind: "message" },
  { key: "success_stings_enabled", i18n: "successStings", testKind: "success" },
  { key: "errors_enabled", i18n: "errors", testKind: "error" },
  { key: "ringtone_enabled", i18n: "ringtone", testKind: "ringtone" },
];

export const SOUND_PREFS_ALL_ON: SoundPrefs = {
  master_enabled: true,
  notifications_enabled: true,
  messages_enabled: true,
  success_stings_enabled: true,
  errors_enabled: true,
  ringtone_enabled: true,
};

export function pickSoundPrefs(d: Partial<SoundPrefs>, fallback: SoundPrefs): SoundPrefs {
  return {
    master_enabled: d.master_enabled ?? fallback.master_enabled,
    notifications_enabled: d.notifications_enabled ?? fallback.notifications_enabled,
    messages_enabled: d.messages_enabled ?? fallback.messages_enabled,
    success_stings_enabled: d.success_stings_enabled ?? fallback.success_stings_enabled,
    errors_enabled: d.errors_enabled ?? fallback.errors_enabled,
    ringtone_enabled: d.ringtone_enabled ?? fallback.ringtone_enabled,
  };
}

/* ── Group digest — the GroupDigestSettings card's shape + picker ──── */

export interface GroupDigestPrefs {
  enabled: boolean;
  frequency: "daily" | "weekly";
  email_enabled: boolean;
}

export const GROUP_DIGEST_DEFAULTS: GroupDigestPrefs = {
  enabled: true,
  frequency: "weekly",
  email_enabled: false,
};

export function pickGroupDigestPrefs(
  d: Partial<GroupDigestPrefs>,
  fallback: GroupDigestPrefs,
): GroupDigestPrefs {
  return {
    enabled: d.enabled ?? fallback.enabled,
    frequency: d.frequency === "daily" || d.frequency === "weekly" ? d.frequency : fallback.frequency,
    email_enabled: d.email_enabled ?? fallback.email_enabled,
  };
}

/* ── { enabled } prefs — feedback prompts / viral spike / wrapped ──── */

export function enabledOf(d: { enabled?: unknown } | null | undefined): boolean {
  /* The cards' rule (d.enabled ?? true) with the strict edge made
     explicit: only a literal false turns the card off. */
  return d?.enabled !== false;
}

/* ── Push categories — the PushNotificationSettings card's own rows.
      Labels ride the card's settings.pushCategory keys; the
      descriptions are the card's English of record, rendered as-is
      exactly like the card renders them. ──────────────────────────── */

export const PUSH_CATEGORY_ROWS: { key: PushCategory; label: string; description: string }[] = [
  { key: "money", label: "Money", description: "Sales, payout-ready moments, plan and credit-pack events." },
  { key: "messages", label: "Messages", description: "Direct messages and priority DMs." },
  { key: "live", label: "Live", description: "Go-live alerts — your own streams and creators you follow." },
  { key: "mentions", label: "Mentions", description: "@mentions and tags." },
  { key: "social", label: "Social", description: "New follows, group joins and room invites. Off by default." },
];

/* ── Discord webhook — the DiscordWebhookSettings card's status ────── */

export interface DiscordStatus {
  configured: boolean;
  channel_name: string | null;
  mention_everyone: boolean;
  crypto_ready: boolean;
}

export function normalizeDiscordStatus(payload: unknown): DiscordStatus | null {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as Partial<DiscordStatus>;
  if (typeof d.configured !== "boolean") return null;
  return {
    configured: d.configured,
    channel_name: typeof d.channel_name === "string" ? d.channel_name : null,
    mention_everyone: d.mention_everyone === true,
    crypto_ready: d.crypto_ready === true,
  };
}

/* ── Discord role sync — the DiscordRoleSyncSettings card's shapes ── */

export interface DiscordRoleLink {
  state: string;
  discordUserId: string | null;
  discordUsername: string | null;
  lastSyncStatus: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  botConnected: boolean;
}

/** The link rail answers { link: {...} } in snake_case. Anything
 *  else — no link object, no state string — is a failed read (null),
 *  never a fake "not linked" (the card's load-error rule). */
export function normalizeDiscordRoleLink(payload: unknown): DiscordRoleLink | null {
  if (!payload || typeof payload !== "object") return null;
  const link = (payload as { link?: unknown }).link;
  if (!link || typeof link !== "object") return null;
  const d = link as Record<string, unknown>;
  if (typeof d["state"] !== "string" || d["state"].length === 0) return null;
  const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
  return {
    state: d["state"],
    discordUserId: strOrNull(d["discord_user_id"]),
    discordUsername: strOrNull(d["discord_username"]),
    lastSyncStatus: strOrNull(d["last_sync_status"]),
    lastSyncAt: strOrNull(d["last_sync_at"]),
    lastSyncError: strOrNull(d["last_sync_error"]),
    botConnected: d["bot_connected"] === true,
  };
}

export interface DiscordRoleTier {
  tierId: string;
  tierName: string;
  discordRoleId: string | null;
  guildId: string | null;
}

export interface DiscordRoleMappings {
  guildId: string | null;
  botConnected: boolean;
  tiers: DiscordRoleTier[];
}

export function normalizeDiscordRoleMappings(payload: unknown): DiscordRoleMappings | null {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as { guild_id?: unknown; bot_connected?: unknown; tiers?: unknown };
  if (!Array.isArray(d.tiers)) return null;
  const tiers: DiscordRoleTier[] = [];
  for (const raw of d.tiers) {
    if (!raw || typeof raw !== "object") return null;
    const t = raw as Record<string, unknown>;
    if (typeof t["tier_id"] !== "string" || typeof t["tier_name"] !== "string") return null;
    tiers.push({
      tierId: t["tier_id"],
      tierName: t["tier_name"],
      discordRoleId: typeof t["discord_role_id"] === "string" && t["discord_role_id"].length > 0 ? t["discord_role_id"] : null,
      guildId: typeof t["guild_id"] === "string" && t["guild_id"].length > 0 ? t["guild_id"] : null,
    });
  }
  return {
    guildId: typeof d.guild_id === "string" && d.guild_id.length > 0 ? d.guild_id : null,
    botConnected: d.bot_connected === true,
    tiers,
  };
}

export function buildDiscordLinkStartPayload(discordUserId: string): Record<string, unknown> {
  return { discord_user_id: discordUserId.trim() };
}
export function buildDiscordLinkConfirmPayload(code: string): Record<string, unknown> {
  return { code: code.trim() };
}
/** Saving a mapping: the trimmed role ID, or null to clear — the
 *  card's exact body (PUT /discord-roles/mappings/:tierId). */
export function buildDiscordRoleMappingPayload(roleDraft: string | null): Record<string, unknown> {
  const trimmed = (roleDraft ?? "").trim();
  return { discord_role_id: trimmed.length > 0 ? trimmed : null };
}

/** The sync chip's catalog key for a server-recorded status — the
 *  card's own mapping (synced / not_connected / failed, everything
 *  else is still waiting). The words themselves are the card's
 *  discordRoles.* keys, so the chip can never claim a success the
 *  server didn't record. */
export function discordSyncLabelKey(status: string | null): string {
  if (status === "synced") return "discordRoles.syncSynced";
  if (status === "not_connected") return "discordRoles.syncNotConnected";
  if (status === "failed") return "discordRoles.syncFailed";
  return "discordRoles.syncPending";
}

/* ── Developer API keys — the DeveloperApiSettings card's shapes ───── */

export interface ApiKeyPublic {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ApiKeysLoad {
  keys: ApiKeyPublic[];
  availableScopes: string[];
  activeKeyCount: number | null;
  activeKeyLimit: number | null;
}

/* Active-key cap (owner ruling, stack1400 #9): 10 active keys per
   account; revoked keys don't count. The GET /api-keys response
   carries the server's own count + limit — this constant is only the
   fallback if an older server answers without them. (The 2D card's
   own constant, carried over byte for byte.) */
export const API_KEY_ACTIVE_LIMIT_FALLBACK = 10;

export const API_SCOPE_LABELS: Record<string, string> = {
  "profile:read": "Read my profile",
  "content:read": "Read my content list",
  "earnings:read": "Read my balance & earnings",
  "generate:bio": "Generate bios (charged, 100 VB each)",
};

export function normalizeApiKeysLoad(payload: unknown): ApiKeysLoad | null {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as {
    keys?: unknown;
    availableScopes?: unknown;
    activeKeyCount?: unknown;
    activeKeyLimit?: unknown;
  };
  if (!Array.isArray(d.keys)) return null;
  const keys: ApiKeyPublic[] = [];
  for (const raw of d.keys) {
    if (!raw || typeof raw !== "object") return null;
    const k = raw as Partial<ApiKeyPublic>;
    if (typeof k.id !== "string" || typeof k.name !== "string" || typeof k.keyPrefix !== "string") return null;
    keys.push({
      id: k.id,
      name: k.name,
      keyPrefix: k.keyPrefix,
      scopes: Array.isArray(k.scopes) ? k.scopes.filter((s): s is string => typeof s === "string") : [],
      createdAt: typeof k.createdAt === "string" ? k.createdAt : "",
      lastUsedAt: typeof k.lastUsedAt === "string" ? k.lastUsedAt : null,
      revokedAt: typeof k.revokedAt === "string" ? k.revokedAt : null,
    });
  }
  return {
    keys,
    availableScopes: Array.isArray(d.availableScopes)
      ? d.availableScopes.filter((s): s is string => typeof s === "string")
      : [],
    activeKeyCount: typeof d.activeKeyCount === "number" ? d.activeKeyCount : null,
    activeKeyLimit: typeof d.activeKeyLimit === "number" ? d.activeKeyLimit : null,
  };
}

export function activeKeyCountOf(load: ApiKeysLoad): number {
  return load.activeKeyCount ?? load.keys.filter((k) => !k.revokedAt).length;
}

export function activeKeyLimitOf(load: ApiKeysLoad): number {
  return load.activeKeyLimit ?? API_KEY_ACTIVE_LIMIT_FALLBACK;
}

/* ── API webhooks — the WebhooksSettings shapes inside the same card ── */

export interface WebhookPublic {
  id: string;
  url: string;
  events: string[];
  secretPrefix: string;
  status: string;
  consecutiveFailures: number;
  createdAt: string;
  disabledAt: string | null;
}

export interface WebhookDelivery {
  id: string;
  eventId: string;
  eventType: string;
  attempt: number;
  status: string;
  responseStatus: number | null;
  error: string | null;
  createdAt: string;
}

export const WEBHOOK_EVENT_LABELS: Record<string, string> = {
  "new-sale": "New sale — a store order completes",
  "new-follower": "New follower — someone follows your profile",
  "new-member": "New member — a fan joins one of your membership tiers",
};

export function normalizeWebhooks(payload: unknown): { webhooks: WebhookPublic[]; eventTypes: string[] } | null {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as { webhooks?: unknown; availableEventTypes?: unknown };
  if (!Array.isArray(d.webhooks)) return null;
  const webhooks: WebhookPublic[] = [];
  for (const raw of d.webhooks) {
    if (!raw || typeof raw !== "object") return null;
    const h = raw as Partial<WebhookPublic>;
    if (typeof h.id !== "string" || typeof h.url !== "string") return null;
    webhooks.push({
      id: h.id,
      url: h.url,
      events: Array.isArray(h.events) ? h.events.filter((s): s is string => typeof s === "string") : [],
      secretPrefix: typeof h.secretPrefix === "string" ? h.secretPrefix : "",
      status: typeof h.status === "string" ? h.status : "",
      consecutiveFailures: typeof h.consecutiveFailures === "number" ? h.consecutiveFailures : 0,
      createdAt: typeof h.createdAt === "string" ? h.createdAt : "",
      disabledAt: typeof h.disabledAt === "string" ? h.disabledAt : null,
    });
  }
  return {
    webhooks,
    eventTypes: Array.isArray(d.availableEventTypes)
      ? d.availableEventTypes.filter((s): s is string => typeof s === "string")
      : [],
  };
}

export function normalizeDeliveries(payload: unknown): WebhookDelivery[] | null {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as { deliveries?: unknown };
  if (!Array.isArray(d.deliveries)) return null;
  const out: WebhookDelivery[] = [];
  for (const raw of d.deliveries) {
    if (!raw || typeof raw !== "object") return null;
    const v = raw as Partial<WebhookDelivery>;
    if (typeof v.id !== "string") return null;
    out.push({
      id: v.id,
      eventId: typeof v.eventId === "string" ? v.eventId : "",
      eventType: typeof v.eventType === "string" ? v.eventType : "",
      attempt: typeof v.attempt === "number" ? v.attempt : 0,
      status: typeof v.status === "string" ? v.status : "",
      responseStatus: typeof v.responseStatus === "number" ? v.responseStatus : null,
      error: typeof v.error === "string" ? v.error : null,
      createdAt: typeof v.createdAt === "string" ? v.createdAt : "",
    });
  }
  return out;
}

/* ── Second Life — the SecondLifeSettings card's shapes ────────────── */

export interface SecondLifePrefs {
  watch_enabled: boolean;
}

export interface RevivalStep {
  action: "recut_short" | "fresh_cover";
  createLink: string;
}

export interface Revival {
  id: string;
  kind: "track" | "video";
  mediaId: string;
  currentPlays: number;
  baselineDaily: number;
  plan: { steps: RevivalStep[] };
  createdAt: string;
}

export function pickSecondLifePrefs(d: Partial<SecondLifePrefs>): SecondLifePrefs {
  return { watch_enabled: d.watch_enabled ?? true };
}

export function normalizeRevivals(payload: unknown): Revival[] {
  if (!payload || typeof payload !== "object") return [];
  const q = payload as { revivals?: unknown };
  if (!Array.isArray(q.revivals)) return [];
  const out: Revival[] = [];
  for (const raw of q.revivals) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Partial<Revival>;
    if (typeof r.id !== "string") continue;
    const steps: RevivalStep[] = [];
    const rawSteps = (r.plan as { steps?: unknown } | undefined)?.steps;
    if (Array.isArray(rawSteps)) {
      for (const s of rawSteps) {
        if (!s || typeof s !== "object") continue;
        const step = s as Partial<RevivalStep>;
        if ((step.action === "recut_short" || step.action === "fresh_cover") && typeof step.createLink === "string") {
          steps.push({ action: step.action, createLink: step.createLink });
        }
      }
    }
    out.push({
      id: r.id,
      kind: r.kind === "video" ? "video" : "track",
      mediaId: typeof r.mediaId === "string" ? r.mediaId : "",
      currentPlays: typeof r.currentPlays === "number" ? r.currentPlays : 0,
      baselineDaily: typeof r.baselineDaily === "number" ? r.baselineDaily : 0,
      plan: { steps },
      createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
    });
  }
  return out;
}
