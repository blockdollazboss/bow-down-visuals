import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useRef, useState } from "react";
import { Loader2, ShieldCheck, Unlink, AlertTriangle, RotateCcw, Save, Eraser } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/* Discord membership role sync (Stack 20 item 2).
   Two halves on one card:
   - LINK: any member links their Discord by user ID + the one-time
     code the bot DMs them (the existing Discord routes have no user
     OAuth — the DM code is the proof). The card renders the server's
     states honestly: 503 "isn't switched on yet", a load-error card
     that never dresses a failed check up as "not linked", the
     bot-not-connected note, the pending-code form (with the dm_sent
     failure told plainly), and the linked state with the LAST SYNC
     status the server actually recorded — never a claimed success.
   - MAPPINGS (creators): one Discord role ID per fan tier, saved
     through PUT /discord-roles/mappings/:tierId (null clears). */

interface LinkState {
  state: string;
  discord_user_id: string | null;
  discord_username: string | null;
  last_sync_status: string | null;
  last_sync_at: string | null;
  last_sync_error: string | null;
  bot_connected: boolean;
}

interface MappingTier {
  tier_id: string;
  tier_name: string;
  discord_role_id: string | null;
  guild_id: string | null;
}

interface MappingsState {
  guild_id: string | null;
  bot_connected: boolean;
  tiers: MappingTier[];
}

export function DiscordRoleSyncSettings() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const [link, setLink] = useState<LinkState | null>(null);
  const [mappings, setMappings] = useState<MappingsState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const loadedRef = useRef(false);
  const [discordId, setDiscordId] = useState("");
  const [code, setCode] = useState("");
  const [dmFailed, setDmFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string>>({});
  const [savingTier, setSavingTier] = useState<string | null>(null);

  async function authHeaders(): Promise<HeadersInit> {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async function load() {
    try {
      const headers = await authHeaders();
      const [linkRes, mapRes] = await Promise.all([
        fetch("/api/discord-roles/link", { headers }),
        fetch("/api/discord-roles/mappings", { headers }),
      ]);
      if (linkRes.status === 503 || mapRes.status === 503) {
        setUnavailable(true);
        setLoadError(false);
        return;
      }
      if (!linkRes.ok || !mapRes.ok) throw new Error("load failed");
      const linkBody = (await linkRes.json()) as { link: LinkState };
      const mapBody = (await mapRes.json()) as MappingsState;
      setLink(linkBody.link);
      setMappings(mapBody);
      setRoleDrafts(Object.fromEntries(mapBody.tiers.map((tier) => [tier.tier_id, tier.discord_role_id ?? ""])));
      loadedRef.current = true;
      setLoadError(false);
      setUnavailable(false);
    } catch {
      if (!loadedRef.current) setLoadError(true);
    }
  }

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function startLink(idOverride?: string) {
    const targetId = (idOverride ?? discordId).trim();
    if (!targetId) return;
    setBusy(true);
    try {
      const res = await fetch("/api/discord-roles/link/start", {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ discord_user_id: targetId }),
      });
      const data = await res.json();
      if (res.status === 503 && data?.error === "not_connected") {
        await load();
        toast({ title: t("discordRoles.syncNotConnected"), description: data.message, variant: "destructive" });
        return;
      }
      if (!res.ok) throw new Error(apiErrorMessage(data, "Couldn't start the link."));
      setDmFailed(data.dm_sent === false);
      toast({ title: t("discordRoles.linkStartedToast") });
      await load();
    } catch (e) {
      toast({ title: plainErrorText(e, "Couldn't start the link."), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function confirmLink() {
    if (!code.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/discord-roles/link/confirm", {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, "That code didn't work."));
      setCode("");
      setDmFailed(false);
      toast({ title: t("discordRoles.linkedToast") });
      await load();
    } catch (e) {
      toast({ title: plainErrorText(e, "That code didn't work."), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function unlink() {
    setBusy(true);
    try {
      const res = await fetch("/api/discord-roles/link", {
        method: "DELETE",
        headers: await authHeaders(),
      });
      if (!res.ok) throw new Error("unlink failed");
      toast({ title: t("discordRoles.unlinkedToast") });
      await load();
    } catch {
      toast({ title: "Couldn't unlink", description: "Your Discord is still linked — try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function saveMapping(tierId: string, roleId: string | null) {
    setSavingTier(tierId);
    try {
      const res = await fetch(`/api/discord-roles/mappings/${tierId}`, {
        method: "PUT",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ discord_role_id: roleId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, "Couldn't save the role."));
      toast({ title: roleId ? t("discordRoles.savedToast") : t("discordRoles.clearedToast") });
      await load();
    } catch (e) {
      toast({ title: plainErrorText(e, "Couldn't save the role."), variant: "destructive" });
    } finally {
      setSavingTier(null);
    }
  }

  const syncChip = (status: string | null) => {
    if (status === "synced") return t("discordRoles.syncSynced");
    if (status === "not_connected") return t("discordRoles.syncNotConnected");
    if (status === "failed") return t("discordRoles.syncFailed");
    return t("discordRoles.syncPending");
  };

  const shell = isLight
    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]";

  return (
    <section className={`rounded-2xl border p-5 md:p-6 space-y-5 ${shell}`} data-testid="discord-role-sync-settings">
      <div>
        <h2 className="text-lg font-bold flex items-center gap-2">
          <span className="h-9 w-9 rounded-xl bg-[#5865F2]/15 border border-[#5865F2]/30 flex items-center justify-center">
            <ShieldCheck className="h-5 w-5 text-[#5865F2]" />
          </span>
          {t("discordRoles.title")}
        </h2>
        <p className="text-sm opacity-80 mt-1">{t("discordRoles.subtitle")}</p>
      </div>

      {unavailable ? (
        <div className="flex items-start gap-2 text-sm" data-testid="discord-roles-unavailable">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>{t("discordRoles.unavailableBody")}</span>
        </div>
      ) : loadError ? (
        <div className="space-y-3" data-testid="discord-roles-load-error">
          <p className="text-sm">{t("discordRoles.loadErrorBody")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
            <RotateCcw className="h-4 w-4 mr-1" /> {t("discordRoles.retry")}
          </Button>
        </div>
      ) : !link || !mappings ? (
        <div className="flex items-center gap-2 text-sm opacity-80">
          <Loader2 className="h-4 w-4 animate-spin" /> …
        </div>
      ) : (
        <>
          {(!link.bot_connected || !mappings.bot_connected) && (
            <div className="flex items-start gap-2 text-sm rounded-xl border border-amber-500/40 bg-amber-500/10 p-3" data-testid="discord-roles-not-connected">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{t("discordRoles.notConnectedBody")}</span>
            </div>
          )}

          {/* ── Link half ─────────────────────────────────────────── */}
          <div className="space-y-3">
            <h3 className="font-semibold">{t("discordRoles.linkTitle")}</h3>
            {link.state === "linked" ? (
              <div className="space-y-2" data-testid="discord-link-linked">
                <p className="text-sm">{t("discordRoles.linkedBody")}</p>
                <p className="text-sm">
                  Discord: <strong>{link.discord_username ?? link.discord_user_id}</strong>
                  {" · "}
                  {t("discordRoles.syncLabel")}: <strong>{syncChip(link.last_sync_status)}</strong>
                </p>
                {link.last_sync_status === "failed" && link.last_sync_error ? (
                  <p className="text-xs opacity-70">{link.last_sync_error}</p>
                ) : null}
                <Button type="button" variant="outline" size="sm" onClick={() => void unlink()} disabled={busy}>
                  <Unlink className="h-4 w-4 mr-1" /> {t("discordRoles.unlink")}
                </Button>
              </div>
            ) : link.state === "pending" ? (
              <div className="space-y-2" data-testid="discord-link-pending">
                <p className="text-sm">{t("discordRoles.pendingBody")}</p>
                {dmFailed && <p className="text-sm text-amber-600 dark:text-amber-400">{t("discordRoles.dmFailedBody")}</p>}
                <label htmlFor="discord-roles-link-code" className="text-sm font-medium block">{t("discordRoles.codeLabel")}</label>
                <div className="flex gap-2">
                  <Input id="discord-roles-link-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD2345" className="max-w-[200px]" />
                  <Button type="button" onClick={() => void confirmLink()} disabled={busy || !code.trim()}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t("discordRoles.confirmLink")}
                  </Button>
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => void startLink(link.discord_user_id ?? undefined)} disabled={busy || !link.discord_user_id}>
                  {t("discordRoles.resendCode")}
                </Button>
              </div>
            ) : (
              <div className="space-y-2" data-testid="discord-link-form">
                <p className="text-sm opacity-80">{t("discordRoles.linkBody")}</p>
                <label htmlFor="discord-roles-user-id" className="text-sm font-medium block">{t("discordRoles.discordUserIdLabel")}</label>
                <div className="flex gap-2">
                  <Input
                    id="discord-roles-user-id"
                    value={discordId}
                    onChange={(e) => setDiscordId(e.target.value)}
                    placeholder="123456789012345678"
                    className="max-w-[260px]"
                  />
                  <Button type="button" onClick={() => void startLink()} disabled={busy || !discordId.trim() || !link.bot_connected}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t("discordRoles.startLink")}
                  </Button>
                </div>
                <p className="text-xs opacity-70">{t("discordRoles.discordUserIdHint")}</p>
              </div>
            )}
          </div>

          {/* ── Creator mapping half ──────────────────────────────── */}
          <div className="space-y-3 border-t border-current/10 pt-4">
            <h3 className="font-semibold">{t("discordRoles.mappingsTitle")}</h3>
            <p className="text-sm opacity-80">{t("discordRoles.mappingsBody")}</p>
            {!mappings.guild_id && (
              <p className="text-sm text-amber-600 dark:text-amber-400">
                <Link href="/go-live?tab=discord" className="underline underline-offset-2 hover:text-amber-500" data-testid="discord-roles-guild-door">
                  {t("discordRoles.guildMissing")}
                </Link>
              </p>
            )}
            {mappings.tiers.length === 0 ? (
              <p className="text-sm opacity-70">
                <Link href="/memberships" className="underline underline-offset-2" data-testid="discord-roles-no-tiers-door">
                  {t("discordRoles.noTiers")}
                </Link>
              </p>
            ) : (
              <ul className="space-y-2">
                {mappings.tiers.map((tier) => (
                  <li key={tier.tier_id} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-[120px] font-medium text-sm">{tier.tier_name}</span>
                    <Input
                      aria-label={t("discordRoles.roleIdLabel")}
                      value={roleDrafts[tier.tier_id] ?? ""}
                      onChange={(e) => setRoleDrafts((d) => ({ ...d, [tier.tier_id]: e.target.value }))}
                      placeholder={t("discordRoles.roleIdPlaceholder")}
                      className="max-w-[240px]"
                    />
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void saveMapping(tier.tier_id, (roleDrafts[tier.tier_id] ?? "").trim() || null)}
                      disabled={savingTier === tier.tier_id || !mappings.guild_id}
                    >
                      {savingTier === tier.tier_id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
                      {t("discordRoles.save")}
                    </Button>
                    {tier.discord_role_id && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void saveMapping(tier.tier_id, null)}
                        disabled={savingTier === tier.tier_id}
                      >
                        <Eraser className="h-4 w-4 mr-1" /> {t("discordRoles.clear")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
