import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, CalendarClock, CheckCircle2, Loader2, Unplug } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { NativeCard } from "./NativeCard";
import { NativeErrorState, NativeLoadingState } from "./NativeStates";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import {
  calendarCardModel,
  calendarConnectEndpoint,
  type CalendarSyncStatusResponse,
} from "@/lib/calendar-sync-card";
import {
  buildWorldCalendarConnectBody,
  CALENDAR_SYNC_DISCONNECT_ENDPOINT,
  CALENDAR_SYNC_RECONCILE_ENDPOINT,
  CALENDAR_SYNC_STATUS_ENDPOINT,
  parseCalendarConnectUrl,
  parseCalendarSyncStatus,
} from "@/lib/world/calendar-sync-desk";

/* ─── CalendarSyncDesk — creator bookings' Google Calendar sync,
   in-World (Stack 50 wave 2, item W2-14) ────────────────────────
   The store dashboard's CalendarSyncCard (two-way Google
   Calendar sync for creator bookings, webhook channel v2) had
   no World form; this desk is its native mirror, docked at the
   Marketplace stand's square beside the other store-dashboard
   mirrors (StoreGrowthDesk, DiscountCodesDesk) — the World's
   seller surface. Calendar sync is account-level (the status
   rail answers for the signed-in creator, not one shop), so it
   does not live inside a single stand's manager. It rides the
   card's exact rails and its exact state model
   (lib/calendar-sync-card), so the honest states match the 2D
   card's word for word:
   - unconfigured (the site's Google OAuth env is unset): the
     "isn't available yet" state, NO connect button;
   - disconnected: the real connect button;
   - connected: "Connected as <email>", disconnect + sync now;
   - error: the last sync problem, visible, reconnect offered.
   Connecting steps out to Google full-page (the sanctioned
   sign-in exception); since B-13 the desk starts the flow with
   the World origin marker, so the rail's callback returns to
   /world, and this desk reads the fresh status on mount, so
   a completed connection shows here as connected. Members only —
   guests have no bookings to sync. */

function useAuthHeaders() {
  const { getAccessToken } = useAuth();
  return async (): Promise<Record<string, string>> => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };
}

function goldBtn(disabled = false) {
  return `inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-4 py-2 text-sm font-bold text-black transition hover:scale-105 bdv-touch-target ${disabled ? "opacity-50 hover:scale-100" : ""}`;
}
function chipBtn(isLight: boolean) {
  return `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
  }`;
}
function muted(isLight: boolean) {
  return isLight ? "text-[#6B5B36]" : "text-white/50";
}

type DeskState = "loading" | "ready" | "failed";
type BusyAction = "connect" | "disconnect" | "sync" | null;

export function CalendarSyncDesk({ isLight, isGuest }: { isLight: boolean; isGuest: boolean }) {
  const { t } = useTranslation();
  const authHeaders = useAuthHeaders();
  const [state, setState] = useState<DeskState>("loading");
  const [status, setStatus] = useState<CalendarSyncStatusResponse | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [busy, setBusy] = useState<BusyAction>(null);
  const [actionErr, setActionErr] = useState("");

  const load = async () => {
    setState("loading");
    setLoadErr("");
    try {
      const res = await fetch(CALENDAR_SYNC_STATUS_ENDPOINT, { headers: await authHeaders() });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
      const parsed = parseCalendarSyncStatus(data);
      if (!parsed) throw new Error(t("calendarSync.loadFailed"));
      setStatus(parsed);
      setState("ready");
    } catch (e) {
      setLoadErr(plainErrorText(e, t("calendarSync.loadFailed")));
      setState("failed");
    }
  };
  useEffect(() => {
    if (isGuest) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGuest]);

  /* Guests have no bookings to sync — the desk simply isn't there. */
  if (isGuest) return null;

  const model = calendarCardModel(status);
  const connectEndpoint = calendarConnectEndpoint(model);

  const connect = async () => {
    if (!connectEndpoint || busy) return;
    setActionErr("");
    setBusy("connect");
    try {
      const res = await fetch(connectEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(buildWorldCalendarConnectBody()),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const url = parseCalendarConnectUrl(data);
      if (!res.ok || !url) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
      /* Full-page step out to Google — the sanctioned sign-in
         exception; the signed state carries the World return, so
         the rail's callback lands back on /world (B-13). */
      window.location.href = url;
    } catch (e) {
      setActionErr(plainErrorText(e, t("calendarSync.loadFailed")));
      setBusy(null);
    }
  };

  const disconnect = async () => {
    if (busy) return;
    setActionErr("");
    setBusy("disconnect");
    try {
      const res = await fetch(CALENDAR_SYNC_DISCONNECT_ENDPOINT, {
        method: "POST",
        headers: await authHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
      const parsed = parseCalendarSyncStatus(data);
      if (!parsed) throw new Error(t("calendarSync.loadFailed"));
      setStatus(parsed);
    } catch (e) {
      setActionErr(plainErrorText(e, t("calendarSync.loadFailed")));
    } finally {
      setBusy(null);
    }
  };

  const syncNow = async () => {
    if (busy) return;
    setActionErr("");
    setBusy("sync");
    try {
      const res = await fetch(CALENDAR_SYNC_RECONCILE_ENDPOINT, {
        method: "POST",
        headers: await authHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
      const parsed = parseCalendarSyncStatus(data);
      if (!parsed) throw new Error(t("calendarSync.loadFailed"));
      setStatus(parsed);
    } catch (e) {
      setActionErr(plainErrorText(e, t("calendarSync.loadFailed")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <NativeCard isLight={isLight} title={t("calendarSync.title")}>
      <div className="space-y-2" data-testid="world-calendar-sync">
        <p className={`flex items-start gap-2 text-xs ${muted(isLight)}`}>
          <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
          <span>{t("calendarSync.blurb")}</span>
        </p>
        <p className={`text-xs ${muted(isLight)}`}>{t("calendarSync.googleOnly")}</p>
        {state === "ready" && (
          <p className={`text-xs ${muted(isLight)}`}>
            {model.reconcileMode === "webhook" ? t("calendarSync.webhookNote") : t("calendarSync.pollNote")}
          </p>
        )}

        {state === "loading" && (
          <NativeLoadingState isLight={isLight} message={t("calendarSync.loading")} />
        )}
        {state === "failed" && (
          <div data-testid="world-calendar-sync-failed">
            <NativeErrorState
              isLight={isLight}
              title={t("calendarSync.loadFailed")}
              message={loadErr}
              onRetry={() => void load()}
            />
          </div>
        )}

        {state === "ready" && model.state === "unconfigured" && (
          <div
            data-testid="world-calendar-sync-unconfigured"
            className={`rounded-xl border px-3 py-2 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/20"}`}
          >
            <p className={`text-sm font-bold ${isLight ? "text-[#2a1e07]" : "text-white/80"}`}>
              {t("calendarSync.notAvailableTitle")}
            </p>
            <p className={`mt-1 text-sm ${muted(isLight)}`}>{t("calendarSync.notAvailableBody")}</p>
          </div>
        )}

        {state === "ready" && model.state !== "unconfigured" && (
          <div data-testid="world-calendar-sync-status">
            {model.state === "connected" && (
              <p className="flex items-center gap-1.5 text-sm font-bold text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                {model.email ? t("calendarSync.connectedAs", { email: model.email }) : t("calendarSync.connectedNoEmail")}
              </p>
            )}
            {model.state === "disconnected" && (
              <p className={`text-sm ${muted(isLight)}`}>{t("calendarSync.disconnectedNote")}</p>
            )}
            {model.state === "error" && (
              <div
                data-testid="world-calendar-sync-error"
                className="rounded-xl border border-red-400/20 bg-red-500/10 px-3 py-2"
              >
                <p className="flex items-center gap-1.5 text-sm font-bold text-red-300">
                  <AlertCircle className="h-4 w-4" /> {t("calendarSync.errorTitle")}
                </p>
                <p className="mt-1 text-sm text-red-200/70">
                  {t("calendarSync.errorBody", { error: model.lastError ?? "" })}
                </p>
              </div>
            )}
            {model.lastSyncAt && (
              <p className={`mt-2 text-xs ${muted(isLight)}`}>
                {t("calendarSync.lastSync", { time: new Date(model.lastSyncAt).toLocaleString() })}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {connectEndpoint && (
                <button
                  type="button"
                  data-testid="world-calendar-sync-connect"
                  onClick={() => void connect()}
                  disabled={busy !== null}
                  className={goldBtn(busy !== null)}
                >
                  {busy === "connect" && <Loader2 className="h-4 w-4 animate-spin" />}
                  {busy === "connect" ? t("calendarSync.connecting") : t("calendarSync.connect")}
                </button>
              )}
              {model.canDisconnect && (
                <button
                  type="button"
                  data-testid="world-calendar-sync-disconnect"
                  onClick={() => void disconnect()}
                  disabled={busy !== null}
                  className={chipBtn(isLight)}
                >
                  {busy === "disconnect" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Unplug className="h-3 w-3" />}
                  {busy === "disconnect" ? t("calendarSync.disconnecting") : t("calendarSync.disconnect")}
                </button>
              )}
              {model.state === "connected" && (
                <button
                  type="button"
                  data-testid="world-calendar-sync-now"
                  onClick={() => void syncNow()}
                  disabled={busy !== null}
                  className={chipBtn(isLight)}
                >
                  {busy === "sync" ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                  {busy === "sync" ? t("calendarSync.syncing") : t("calendarSync.syncNow")}
                </button>
              )}
            </div>
          </div>
        )}

        {actionErr && (
          <p className="flex items-center gap-1.5 text-xs font-semibold text-red-400">
            <AlertCircle className="h-3.5 w-3.5" /> {actionErr}
          </p>
        )}
      </div>
    </NativeCard>
  );
}
