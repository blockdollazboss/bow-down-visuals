import { logger } from "./logger";

/* ── Discord role bot — the REST half ──────────────────────────────────
   Role grant/revoke and DM delivery for membership role sync
   (Stack 20 item 2). These are plain Discord REST calls made with the
   bot token — they do NOT need the gateway GuildMembers intent (that
   privileged intent only governs gateway member events/cache; the
   in-process bot keeps it OFF by default, see discord-bot-client.ts).
   What they DO need is the bot's Manage Roles permission in the
   server, with the bot's own role ranked above every mapped role.

   Honesty contract: every failure throws DiscordRoleBotError with the
   Discord status attached. Callers record that failure as the sync
   state ('failed' / 'not_connected') — a role is only ever recorded
   as applied after Discord answered 204. Nothing here fakes success:
   no token configured → getDiscordRoleBot() returns null and the sync
   layer reports 'not_connected' without touching Discord at all. */

export class DiscordRoleBotError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "DiscordRoleBotError";
    this.status = status;
  }
}

export interface DiscordRoleBot {
  /** PUT /guilds/{guild}/members/{user}/roles/{role} — 204 on success. */
  addRole(guildId: string, discordUserId: string, roleId: string): Promise<void>;
  /** DELETE /guilds/{guild}/members/{user}/roles/{role} — 204 on success. */
  removeRole(guildId: string, discordUserId: string, roleId: string): Promise<void>;
  /** DM a user via REST (create DM channel, then post). Throws on
   *  403 (DMs closed / no shared server) so the link flow can say so. */
  sendDirectMessage(discordUserId: string, content: string): Promise<void>;
  /** GET /guilds/{guild}/members/{user} — the member, or null on 404. */
  fetchGuildMember(
    guildId: string,
    discordUserId: string,
  ): Promise<{ discordUserId: string; username: string | null } | null>;
}

type FetchImpl = typeof fetch;

const API_BASE = "https://discord.com/api/v10";

export function createDiscordRoleBot(opts: {
  token: string;
  fetchImpl?: FetchImpl;
  apiBase?: string;
}): DiscordRoleBot {
  const fetchImpl: FetchImpl = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? API_BASE).replace(/\/$/, "");

  async function call(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        ...init,
        headers: {
          Authorization: `Bot ${opts.token}`,
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        },
      });
    } catch (err) {
      throw new DiscordRoleBotError(0, `Discord request failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new DiscordRoleBotError(
        res.status,
        `Discord returned ${res.status} for ${path}: ${body.slice(0, 200)}`,
      );
    }
    return res;
  }

  return {
    async addRole(guildId, discordUserId, roleId) {
      await call(`/guilds/${guildId}/members/${discordUserId}/roles/${roleId}`, { method: "PUT" });
    },
    async removeRole(guildId, discordUserId, roleId) {
      await call(`/guilds/${guildId}/members/${discordUserId}/roles/${roleId}`, { method: "DELETE" });
    },
    async sendDirectMessage(discordUserId, content) {
      const chanRes = await call(`/users/@me/channels`, {
        method: "POST",
        body: JSON.stringify({ recipient_id: discordUserId }),
      });
      const chan = (await chanRes.json()) as { id?: string };
      if (!chan.id) throw new DiscordRoleBotError(502, "Discord did not return a DM channel.");
      await call(`/channels/${chan.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ content }),
      });
    },
    async fetchGuildMember(guildId, discordUserId) {
      try {
        const res = await call(`/guilds/${guildId}/members/${discordUserId}`, { method: "GET" });
        const member = (await res.json()) as { user?: { id?: string; username?: string } };
        return {
          discordUserId: member.user?.id ?? discordUserId,
          username: member.user?.username ?? null,
        };
      } catch (err) {
        if (err instanceof DiscordRoleBotError && err.status === 404) return null;
        throw err;
      }
    },
  };
}

/* The production bot, built from env. Null when DISCORD_BOT_TOKEN is
   unset — the sync layer surfaces that as 'not_connected', honestly. */
let cachedBot: DiscordRoleBot | null | undefined;
export function getDiscordRoleBot(): DiscordRoleBot | null {
  if (cachedBot !== undefined) return cachedBot;
  const token = process.env["DISCORD_BOT_TOKEN"] ?? "";
  cachedBot = token ? createDiscordRoleBot({ token }) : null;
  if (!cachedBot) logger.info("[discord-role-sync] DISCORD_BOT_TOKEN not set — role sync is not connected");
  return cachedBot;
}

/** Test seam: swap the production bot (mock in tests, null to restore). */
export function __setDiscordRoleBot(bot: DiscordRoleBot | null | undefined): void {
  cachedBot = bot;
}
