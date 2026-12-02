import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Loader2, Copy, Check, Trash2, AlertTriangle, BookOpen, Webhook, Pause, Play, History } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";

/* Developer door (Stack-100 #3, feature #9 — Public Creator API).
   Docked in Settings, never a standalone page. A signed-in creator can
   create scoped API keys, see the plaintext EXACTLY ONCE, and revoke a
   key instantly. The server stores only a hash of each key — this UI
   never receives a key back after creation, by design.

   v1 surface (honest subset, mirrored in the docs section below):
     GET  /api/v1/me, GET /api/v1/content, GET /api/v1/balance,
     POST /api/v1/generate/bio (charged — same 100 Visual Bucs the
     website's Bio Generator charges, from the same price constant).
   Everything else is NOT exposed yet, and says so below. */

interface ApiKeyPublic {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/* Active-key cap (owner ruling, stack1400 #9): 10 active keys per
   account; revoked keys don't count. The GET /api-keys response carries
   the server's own count + limit — this constant is only the fallback
   if an older server answers without them. */
const API_KEY_ACTIVE_LIMIT_FALLBACK = 10;

const SCOPE_LABEL_KEYS: Record<string, string> = {
  "profile:read": "developerApi.scopeProfileRead",
  "content:read": "developerApi.scopeContentRead",
  "earnings:read": "developerApi.scopeEarningsRead",
  "generate:bio": "developerApi.scopeGenerateBio",
};

export function DeveloperApiSettings() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const [keys, setKeys] = useState<ApiKeyPublic[] | null>(null);
  const [serverActiveCount, setServerActiveCount] = useState<number | null>(null);
  const [serverActiveLimit, setServerActiveLimit] = useState<number | null>(null);
  const [availableScopes, setAvailableScopes] = useState<string[]>([]);
  const [loadError, setLoadError] = useState(false);
  /* 503 api_keys_not_ready (the api_keys table isn't on this database
     in the shape the code reads yet — migration 0241) is an honest
     "isn't switched on yet" state, rendered plainly instead of the
     error line. */
  const [unavailable, setUnavailable] = useState(false);
  const loadedRef = useRef(false);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>(["profile:read"]);
  const [creating, setCreating] = useState(false);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);

  async function authHeaders(): Promise<Record<string, string>> {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async function load() {
    try {
      const res = await fetch("/api/api-keys", { headers: await authHeaders() });
      if (res.status === 503) {
        setUnavailable(true);
        setLoadError(false);
        return;
      }
      if (!res.ok) throw new Error("load failed");
      const data = (await res.json()) as {
        keys: ApiKeyPublic[];
        availableScopes: string[];
        activeKeyCount?: number;
        activeKeyLimit?: number;
      };
      setKeys(data.keys);
      setServerActiveCount(typeof data.activeKeyCount === "number" ? data.activeKeyCount : null);
      setServerActiveLimit(typeof data.activeKeyLimit === "number" ? data.activeKeyLimit : null);
      setAvailableScopes(data.availableScopes);
      loadedRef.current = true;
      setLoadError(false);
      setUnavailable(false);
    } catch {
      if (!loadedRef.current) setLoadError(true);
    }
  }

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function createKey() {
    if (!name.trim() || picked.length === 0 || creating) return;
    setCreating(true);
    try {
      const res = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ name: name.trim(), scopes: picked }),
      });
      const data = (await res.json().catch(() => ({}))) as { plaintext?: string; message?: string };
      /* The cap refusal (409 api_key_limit_reached) carries the server's
         own plain words — surface THOSE, never a generic failure. */
      if (!res.ok) throw new Error(apiErrorMessage(data, "create failed"));
      setFreshKey(data.plaintext ?? null);
      setCopied(false);
      setName("");
      await load();
    } catch (err) {
      toast({ title: t("developerApi.keyCreateFailedTitle"), description: plainErrorText(err, t("developerApi.tryAgainDesc")), variant: "destructive" });
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    setRevoking(id);
    try {
      const res = await fetch(`/api/api-keys/${id}`, { method: "DELETE", headers: await authHeaders() });
      if (!res.ok) throw new Error("revoke failed");
      toast({ title: t("developerApi.keyRevokedTitle"), description: t("developerApi.keyRevokedDesc") });
      await load();
    } catch {
      toast({ title: t("developerApi.keyRevokeFailedTitle"), description: t("developerApi.tryAgainDesc"), variant: "destructive" });
    } finally {
      setRevoking(null);
    }
  }

  const activeKeyCount = serverActiveCount ?? (keys ? keys.filter((k) => !k.revokedAt).length : 0);
  const activeKeyLimit = serverActiveLimit ?? API_KEY_ACTIVE_LIMIT_FALLBACK;
  const atKeyCap = keys !== null && activeKeyCount >= activeKeyLimit;

  const sub = isLight ? "text-[#6B5B36]" : "text-white/50";
  const card = isLight
    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]";

  return (
    <section className={`rounded-2xl border p-5 md:p-6 ${card}`} data-testid="developer-api-settings">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-primary/30 bg-primary/10">
          <KeyRound className="h-4 w-4 text-primary" />
        </span>
        <div>
          <h2 className="text-lg font-bold">{t("developerApi.title")}</h2>
          <p className={`text-xs ${sub}`}>
            {t("developerApi.subtitle")}
          </p>
        </div>
      </div>

      {unavailable ? (
        <p className="mt-5 flex items-center gap-2 text-sm">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          {t("developerApi.keysUnavailable")}
        </p>
      ) : loadError ? (
        <div className="mt-5 flex items-center gap-3 text-sm">
          <AlertTriangle className="h-4 w-4 text-red-400" />
          <span>{t("developerApi.keysLoadError")}</span>
          <button type="button" onClick={() => { void load(); }} className="font-semibold text-primary underline">{t("common.retry")}</button>
        </div>
      ) : keys === null ? (
        <div className="mt-5 flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> {t("developerApi.loading")}</div>
      ) : (
        <div className="mt-5 space-y-6">
          {freshKey && (
            <div className="rounded-xl border border-amber-400/50 bg-amber-400/10 p-4">
              <p className="text-sm font-bold text-amber-300">{t("developerApi.copyKeyNow")}</p>
              <p className={`mt-1 text-xs ${sub}`}>{t("developerApi.keyHashNote")}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <code className="break-all rounded-lg bg-black/60 px-3 py-2 text-xs text-amber-200">{freshKey}</code>
                <button
                  type="button"
                  onClick={() => { void navigator.clipboard.writeText(freshKey).then(() => setCopied(true)); }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-400/10"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? t("developerApi.copied") : t("common.copy")}
                </button>
                <button type="button" onClick={() => setFreshKey(null)} className="text-xs font-semibold underline">{t("developerApi.doneHideIt")}</button>
              </div>
            </div>
          )}

          <div>
            <p className="text-sm font-bold">{t("developerApi.createKeyTitle")}</p>
            <p className={`mt-1 text-xs ${sub}`}>
              {t("developerApi.activeKeysLine", { count: activeKeyCount, limit: activeKeyLimit })}
              {atKeyCap ? t("developerApi.atCapSuffix") : t("developerApi.underCapSuffix")}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <input aria-label={t("developerApi.keyNamePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("developerApi.keyNamePlaceholder")}
                maxLength={60}
                className="w-64 rounded-xl bg-black/50 border border-white/15 px-3 py-2 text-sm text-white outline-none focus:border-primary placeholder:text-white/50"
              />
              <button
                type="button"
                onClick={() => { void createKey(); }}
                disabled={!name.trim() || picked.length === 0 || creating}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-black transition disabled:cursor-not-allowed disabled:opacity-40"
              >
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                {t("developerApi.createKeyButton")}
              </button>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {availableScopes.map((s) => (
                <label key={s} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.includes(s)}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s] : p.filter((x) => x !== s)))}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>{SCOPE_LABEL_KEYS[s] ? t(SCOPE_LABEL_KEYS[s]) : s}</span>
                  <code className={`text-[11px] ${sub}`}>{s}</code>
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className="text-sm font-bold">{t("developerApi.yourKeys")}</p>
            {keys.length === 0 ? (
              <p className={`mt-1 text-xs ${sub}`}>{t("developerApi.noKeysYet")}</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {keys.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{k.name} <code className={`ml-1 text-[11px] ${sub}`}>{k.keyPrefix}…</code></p>
                      <p className={`text-[11px] ${sub}`}>
                        {k.scopes.join(", ")} · {t("developerApi.metaCreated", { date: new Date(k.createdAt).toLocaleDateString() })}
                        {k.lastUsedAt ? ` · ${t("developerApi.metaLastUsed", { date: new Date(k.lastUsedAt).toLocaleDateString() })}` : ` · ${t("developerApi.metaNeverUsed")}`}
                        {k.revokedAt ? ` · ${t("developerApi.metaRevoked")}` : ""}
                      </p>
                    </div>
                    {!k.revokedAt && (
                      <button
                        type="button"
                        onClick={() => { void revoke(k.id); }}
                        disabled={revoking === k.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/10 disabled:opacity-40"
                      >
                        {revoking === k.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                        {t("developerApi.revoke")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-white/10 bg-black/30 p-4">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-primary" />
              <p className="text-sm font-bold">{t("developerApi.docsTitle")}</p>
            </div>
            <div className={`mt-2 space-y-2 text-xs leading-relaxed ${isLight ? "text-[#55471f]" : "text-white/65"}`}>
              <p>{t("developerApi.docsBasePathLabel")} <code>/api/v1</code> {t("developerApi.docsAuthLabel")} <code>Authorization: Bearer bdv_live_…</code></p>
              <p><code>GET /api/v1/me</code> (profile:read) {t("developerApi.docsEndpointMe")}<br />
                 <code>GET /api/v1/content</code> (content:read) {t("developerApi.docsEndpointContent")}<br />
                 <code>GET /api/v1/balance</code> (earnings:read) {t("developerApi.docsEndpointBalance")}<br />
                 <code>POST /api/v1/generate/bio</code> (generate:bio) {t("developerApi.docsBioBodyLabel")} {"{ niche, personality[], achievements?[], cta?, handle? }"}. {t("developerApi.docsBioCostStart")} <strong>{t("developerApi.docsBioCostAmount")}</strong> {t("developerApi.docsBioCostRest")} <code>Idempotency-Key</code> {t("developerApi.docsBioCostTail")}</p>
              <p>{t("developerApi.docsErrorsLead")} <code>{"{ error, message }"}</code>{t("developerApi.docsErrorsRest")}</p>
              <p><strong>{t("developerApi.docsNotInV1Label")}</strong> {t("developerApi.docsNotInV1")}</p>
            </div>
          </div>

          <WebhooksSettings getAccessToken={getAccessToken} sub={sub} isLight={isLight} />
        </div>
      )}
    </section>
  );
}

/* ─── Webhooks (Stack-100 #3 wave 3, lane 20) ────────────────────────────
   Docked INSIDE the Developer door — never a standalone page. Register an
   https endpoint for new-sale / new-follower / new-member, get a signing
   secret shown exactly once (we store only its hash), pause/resume,
   delete, and read the per-attempt delivery history. This section loads
   independently: if webhooks aren't available yet it says so plainly
   instead of taking the keys UI down with it. */

interface WebhookPublic {
  id: string;
  url: string;
  events: string[];
  secretPrefix: string;
  status: string;
  consecutiveFailures: number;
  createdAt: string;
  disabledAt: string | null;
}

interface WebhookDelivery {
  id: string;
  eventId: string;
  eventType: string;
  attempt: number;
  status: string;
  responseStatus: number | null;
  error: string | null;
  createdAt: string;
}

const EVENT_LABEL_KEYS: Record<string, string> = {
  "new-sale": "developerApi.eventNewSale",
  "new-follower": "developerApi.eventNewFollower",
  "new-member": "developerApi.eventNewMember",
};

function WebhooksSettings({
  getAccessToken,
  sub,
  isLight,
}: {
  getAccessToken: () => Promise<string | null>;
  sub: string;
  isLight: boolean;
}) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const [hooks, setHooks] = useState<WebhookPublic[] | null>(null);
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [url, setUrl] = useState("");
  const [pickedEvents, setPickedEvents] = useState<string[]>(["new-sale"]);
  const [creatingHook, setCreatingHook] = useState(false);
  const [freshSecret, setFreshSecret] = useState<string | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[] | null>(null);
  const [deliveriesFailed, setDeliveriesFailed] = useState(false);

  async function authHeaders(): Promise<Record<string, string>> {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async function loadHooks() {
    try {
      const res = await fetch("/api/api-webhooks", { headers: await authHeaders() });
      if (!res.ok) throw new Error("load failed");
      const data = (await res.json()) as { webhooks: WebhookPublic[]; availableEventTypes: string[] };
      setHooks(data.webhooks);
      setEventTypes(data.availableEventTypes);
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    }
  }

  useEffect(() => { void loadHooks(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function createHook() {
    if (!url.trim() || pickedEvents.length === 0 || creatingHook) return;
    setCreatingHook(true);
    try {
      const res = await fetch("/api/api-webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ url: url.trim(), events: pickedEvents }),
      });
      const data = (await res.json().catch(() => ({}))) as { secret?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, "create failed"));
      setFreshSecret(data.secret ?? null);
      setSecretCopied(false);
      setUrl("");
      await loadHooks();
    } catch (err) {
      toast({ title: t("developerApi.webhookCreateFailedTitle"), description: plainErrorText(err, t("developerApi.tryAgainDesc")), variant: "destructive" });
    } finally {
      setCreatingHook(false);
    }
  }

  async function setStatus(id: string, status: "paused" | "active") {
    setBusyId(id);
    try {
      const res = await fetch(`/api/api-webhooks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error("update failed");
      await loadHooks();
    } catch {
      toast({ title: t("developerApi.webhookUpdateFailedTitle"), description: t("developerApi.tryAgainDesc"), variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  }

  async function removeHook(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/api-webhooks/${id}`, { method: "DELETE", headers: await authHeaders() });
      if (!res.ok) throw new Error("delete failed");
      if (historyFor === id) setHistoryFor(null);
      await loadHooks();
    } catch {
      toast({ title: t("developerApi.webhookDeleteFailedTitle"), description: t("developerApi.tryAgainDesc"), variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  }

  async function loadDeliveries(id: string) {
    setDeliveries(null);
    setDeliveriesFailed(false);
    try {
      const res = await fetch(`/api/api-webhooks/${id}/deliveries`, { headers: await authHeaders() });
      if (!res.ok) throw new Error("history failed");
      const data = (await res.json()) as { deliveries: WebhookDelivery[] };
      setDeliveries(data.deliveries);
    } catch {
      /* Empty-lie fix: a failed history read is NOT "no deliveries" —
         a developer debugging a broken endpoint must not be told
         nothing was ever delivered exactly when the read broke. */
      setDeliveriesFailed(true);
    }
  }

  async function toggleHistory(id: string) {
    if (historyFor === id) {
      setHistoryFor(null);
      return;
    }
    setHistoryFor(id);
    await loadDeliveries(id);
  }

  return (
    <div className="border-t border-white/10 pt-6">
      <div className="flex items-center gap-2">
        <Webhook className="h-4 w-4 text-primary" />
        <p className="text-sm font-bold">{t("developerApi.webhooksTitle")}</p>
      </div>
      <p className={`mt-1 text-xs ${sub}`}>
        {t("developerApi.webhooksBlurb")}
      </p>

      {unavailable ? (
        <p className="mt-3 flex items-center gap-2 text-sm">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          {t("developerApi.webhooksUnavailable")}
        </p>
      ) : hooks === null ? (
        <div className="mt-3 flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> {t("developerApi.loading")}</div>
      ) : (
        <div className="mt-4 space-y-5">
          {freshSecret && (
            <div className="rounded-xl border border-amber-400/50 bg-amber-400/10 p-4">
              <p className="text-sm font-bold text-amber-300">{t("developerApi.copySecretNow")}</p>
              <p className={`mt-1 text-xs ${sub}`}>{t("developerApi.secretHashNote")}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <code className="break-all rounded-lg bg-black/60 px-3 py-2 text-xs text-amber-200">{freshSecret}</code>
                <button
                  type="button"
                  onClick={() => { void navigator.clipboard.writeText(freshSecret).then(() => setSecretCopied(true)); }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-400/10"
                >
                  {secretCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {secretCopied ? t("developerApi.copied") : t("common.copy")}
                </button>
                <button type="button" onClick={() => setFreshSecret(null)} className="text-xs font-semibold underline">{t("developerApi.doneHideIt")}</button>
              </div>
            </div>
          )}

          <div>
            <p className="text-sm font-bold">{t("developerApi.registerEndpoint")}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <input aria-label={t("developerApi.webhookUrlAria")}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t("developerApi.webhookUrlPlaceholder")}
                maxLength={2048}
                className="w-full max-w-md rounded-xl bg-black/50 border border-white/15 px-3 py-2 text-sm text-white outline-none focus:border-primary placeholder:text-white/50"
              />
              <button
                type="button"
                onClick={() => { void createHook(); }}
                disabled={!url.trim() || pickedEvents.length === 0 || creatingHook}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-black transition disabled:cursor-not-allowed disabled:opacity-40"
              >
                {creatingHook ? <Loader2 className="h-4 w-4 animate-spin" /> : <Webhook className="h-4 w-4" />}
                {t("developerApi.addWebhook")}
              </button>
            </div>
            <p className={`mt-1 text-[11px] ${sub}`}>{t("developerApi.httpsOnlyNote")}</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {eventTypes.map((ev) => (
                <label key={ev} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={pickedEvents.includes(ev)}
                    onChange={(e) => setPickedEvents((p) => (e.target.checked ? [...p, ev] : p.filter((x) => x !== ev)))}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>{EVENT_LABEL_KEYS[ev] ? t(EVENT_LABEL_KEYS[ev]) : ev}</span>
                  <code className={`text-[11px] ${sub}`}>{ev}</code>
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className="text-sm font-bold">{t("developerApi.yourEndpoints")}</p>
            {hooks.length === 0 ? (
              <p className={`mt-1 text-xs ${sub}`}>{t("developerApi.noEndpointsYet")}</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {hooks.map((h) => (
                  <li key={h.id} className="rounded-xl border border-white/10 bg-black/30 px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{h.url}</p>
                        <p className={`text-[11px] ${sub}`}>
                          {h.events.join(", ")} · {t("developerApi.endpointSecretLabel")} {h.secretPrefix}… · {t("developerApi.metaCreated", { date: new Date(h.createdAt).toLocaleDateString() })}
                          {" · "}<strong>{h.status}</strong>
                          {h.consecutiveFailures > 0 ? ` · ${t(h.consecutiveFailures === 1 ? "developerApi.failedDeliveryOne" : "developerApi.failedDeliveriesMany", { count: h.consecutiveFailures })}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => { void toggleHistory(h.id); }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 px-3 py-1.5 text-xs font-semibold hover:bg-white/5"
                        >
                          <History className="h-3.5 w-3.5" /> {t("developerApi.deliveries")}
                        </button>
                        {h.status === "active" ? (
                          <button
                            type="button"
                            onClick={() => { void setStatus(h.id, "paused"); }}
                            disabled={busyId === h.id}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 px-3 py-1.5 text-xs font-semibold hover:bg-white/5 disabled:opacity-40"
                          >
                            <Pause className="h-3.5 w-3.5" /> {t("developerApi.pause")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => { void setStatus(h.id, "active"); }}
                            disabled={busyId === h.id}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/10 disabled:opacity-40"
                          >
                            <Play className="h-3.5 w-3.5" /> {h.status === "disabled" ? t("developerApi.reenable") : t("developerApi.resume")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => { void removeHook(h.id); }}
                          disabled={busyId === h.id}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/10 disabled:opacity-40"
                        >
                          {busyId === h.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          {t("common.delete")}
                        </button>
                      </div>
                    </div>
                    {historyFor === h.id && (
                      <div className="mt-3 border-t border-white/10 pt-2">
                        {deliveriesFailed ? (
                          <p className="flex flex-wrap items-center gap-2 text-xs text-red-300" data-testid="webhook-deliveries-load-error">
                            {t("webhookDeliveries.loadError")}
                            <button type="button" onClick={() => void loadDeliveries(h.id)}
                              className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3 py-1 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10">
                              {t("webhookDeliveries.retry")}
                            </button>
                          </p>
                        ) : deliveries === null ? (
                          <p className={`flex items-center gap-2 text-xs ${sub}`}><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("developerApi.loadingDeliveries")}</p>
                        ) : deliveries.length === 0 ? (
                          <p className={`text-xs ${sub}`}>{t("developerApi.noDeliveriesYet")}</p>
                        ) : (
                          <ul className="space-y-1">
                            {deliveries.map((d) => (
                              <li key={d.id} className={`text-[11px] ${sub}`}>
                                {new Date(d.createdAt).toLocaleString()} · {d.eventType} · {t("developerApi.attemptWord")} {d.attempt} ·{" "}
                                <strong>{d.status}</strong>
                                {d.responseStatus ? ` (HTTP ${d.responseStatus})` : ""}
                                {d.error ? ` · ${d.error}` : ""} · {t("developerApi.eventWord")} {d.eventId.slice(0, 8)}…
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-white/10 bg-black/30 p-4">
            <p className="text-sm font-bold">{t("developerApi.verifyTitle")}</p>
            <div className={`mt-2 space-y-2 text-xs leading-relaxed ${isLight ? "text-[#55471f]" : "text-white/65"}`}>
              <p>{t("developerApi.verifyIntro")} <code>X-BDV-Event-Id</code> {t("developerApi.verifyDedupe")} <code>X-BDV-Timestamp</code>, {t("developerApi.verifyAnd")} <code>X-BDV-Signature: t=&lt;timestamp&gt;,v1=&lt;signature&gt;</code>. {t("developerApi.verifyBodyLead")} <code>{"{ id, type, createdAt, data }"}</code>{t("developerApi.verifyAmounts")}</p>
              <p>{t("developerApi.verifyStepsLead")} <code>key = SHA-256(secret)</code> {t("developerApi.verifyStepsMid1")} <code>HMAC-SHA256(key, timestamp + "." + rawBody)</code> {t("developerApi.verifyStepsMid2")} <code>v1</code>{t("developerApi.verifyStepsEnd")}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
