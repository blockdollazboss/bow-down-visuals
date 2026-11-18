import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearch } from "wouter";
import { CalendarClock, CheckCircle2, AlertCircle, Loader2, Unplug } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { apiErrorMessage, plainErrorText } from "@/lib/api-error";
import {
  calendarCardModel,
  calendarConnectEndpoint,
  type CalendarSyncStatusResponse,
} from "@/lib/calendar-sync-card";

/**
 * CalendarSyncCard — creator bookings settings: Google Calendar
 * connect (Google-only v1). Honest states only:
 *  - unconfigured: "isn't available yet", NO connect button;
 *  - disconnected: a real connect button (POST → Google OAuth URL);
 *  - connected: "Connected as <email>", disconnect + sync now;
 *  - error: the last sync problem, visible, reconnect offered.
 * Copy is honest about how updates arrive: with a live v2 watch
 * channel they come right away when the calendar changes (regular
 * checks still run as backup); without one, sync is poll-based (a
 * new busy event blocks slots at the next check). Google-only
 * (no Apple).
 */
export default function CalendarSyncCard() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const search = useSearch();
  const [status, setStatus] = useState<CalendarSyncStatusResponse | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [busy, setBusy] = useState<"connect" | "disconnect" | "sync" | null>(null);
  const [actionErr, setActionErr] = useState("");
  const [justConnected, setJustConnected] = useState(false);
  const [justFailed, setJustFailed] = useState(false);

  const load = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) throw new Error("Sign in first.");
    const res = await fetch("/api/calendar-sync/status", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await res.json().catch(() => ({}))) as CalendarSyncStatusResponse & Record<string, unknown>;
    if (!res.ok) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
    setStatus(data);
  }, [getAccessToken, t]);

  useEffect(() => { load().catch((e: Error) => setLoadErr(e.message)); }, [load]);

  /* Returning from Google OAuth (?calendar=connected|error). */
  useEffect(() => {
    const params = new URLSearchParams(search);
    const cal = params.get("calendar");
    if (cal === "connected") {
      setJustConnected(true);
      window.history.replaceState(null, "", "/store/dashboard");
      load().catch(() => {});
    } else if (cal === "error") {
      setJustFailed(true);
      window.history.replaceState(null, "", "/store/dashboard");
    }
  }, [search, load]);

  const model = calendarCardModel(status);
  const connectEndpoint = calendarConnectEndpoint(model);

  const connect = async () => {
    if (!connectEndpoint) return;
    setActionErr(""); setBusy("connect");
    try {
      const token = await getAccessToken();
      const res = await fetch(connectEndpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string } & Record<string, unknown>;
      if (!res.ok || !data.url) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
      window.location.href = data.url;
    } catch (e) {
      setActionErr(plainErrorText(e, t("calendarSync.loadFailed")));
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setActionErr(""); setBusy("disconnect");
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/calendar-sync/disconnect", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as CalendarSyncStatusResponse & Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
      setStatus(data);
    } catch (e) {
      setActionErr(plainErrorText(e, t("calendarSync.loadFailed")));
    } finally { setBusy(null); }
  };

  const syncNow = async () => {
    setActionErr(""); setBusy("sync");
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/calendar-sync/reconcile", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as CalendarSyncStatusResponse & Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("calendarSync.loadFailed")));
      setStatus(data);
    } catch (e) {
      setActionErr(plainErrorText(e, t("calendarSync.loadFailed")));
    } finally { setBusy(null); }
  };

  /* W2-27 richness pass: the card takes the same ivory/gold light branch
     its sibling panels in store-dashboard.tsx use (border-[#C9A84C]/50
     bg-[#F7ECD2], ink #2A1E07, muted #6B5B36). Dark classes unchanged. */
  const headCls = isLight ? "text-[#2A1E07]" : "text-white";
  const subCls = isLight ? "text-[#6B5B36]" : "text-white/60";
  const faintCls = isLight ? "text-[#6B5B36]" : "text-white/40";
  const outlineBtnCls = isLight
    ? "border-[#C9A84C]/40 text-[#6B5B36] hover:bg-white/50"
    : "border-white/15 text-white/80 hover:bg-white/5";

  return (
    <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-white/10 bg-white/[0.03]"}`}>
      <div className="flex items-center gap-2">
        <CalendarClock className="h-5 w-5 text-primary" />
        <h3 className={`text-base font-black ${headCls}`}>{t("calendarSync.title")}</h3>
      </div>
      <p className={`mt-2 text-sm ${subCls}`}>{t("calendarSync.blurb")}</p>
      <p className={`mt-1 text-xs ${faintCls}`}>{t("calendarSync.googleOnly")}</p>
      <p className={`mt-1 text-xs ${faintCls}`}>{model.reconcileMode === "webhook" ? t("calendarSync.webhookNote") : t("calendarSync.pollNote")}</p>

      {justConnected && (
        <p className="mt-3 flex items-center gap-1.5 text-sm font-bold text-emerald-300">
          <CheckCircle2 className="h-4 w-4" /> {t("calendarSync.returnedConnected")}
        </p>
      )}
      {justFailed && (
        <p className="mt-3 flex items-center gap-1.5 text-sm font-bold text-red-300">
          <AlertCircle className="h-4 w-4" /> {t("calendarSync.returnedError")}
        </p>
      )}

      {loadErr ? (
        <p className="mt-3 flex items-center gap-1.5 text-sm text-red-300">
          <AlertCircle className="h-4 w-4" /> {loadErr}
        </p>
      ) : !status ? (
        <p className={`mt-3 flex items-center gap-2 text-sm ${faintCls}`}>
          <Loader2 className="h-4 w-4 animate-spin" /> {t("calendarSync.loading")}
        </p>
      ) : model.state === "unconfigured" ? (
        <div className={`mt-3 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/20"}`}>
          <p className={`text-sm font-bold ${isLight ? "text-[#2A1E07]" : "text-white/80"}`}>{t("calendarSync.notAvailableTitle")}</p>
          <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("calendarSync.notAvailableBody")}</p>
        </div>
      ) : (
        <div className="mt-3">
          {model.state === "connected" && (
            <p className="flex items-center gap-1.5 text-sm font-bold text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              {model.email ? t("calendarSync.connectedAs", { email: model.email }) : t("calendarSync.connectedNoEmail")}
            </p>
          )}
          {model.state === "disconnected" && (
            <p className={`text-sm ${subCls}`}>{t("calendarSync.disconnectedNote")}</p>
          )}
          {model.state === "error" && (
            <div className="rounded-xl border border-red-400/20 bg-red-500/10 p-3">
              <p className="flex items-center gap-1.5 text-sm font-bold text-red-200">
                <AlertCircle className="h-4 w-4" /> {t("calendarSync.errorTitle")}
              </p>
              <p className="mt-1 text-sm text-red-200/70">
                {t("calendarSync.errorBody", { error: model.lastError ?? "" })}
              </p>
            </div>
          )}
          {model.lastSyncAt && (
            <p className={`mt-2 text-xs ${faintCls}`}>
              {t("calendarSync.lastSync", { time: new Date(model.lastSyncAt).toLocaleString() })}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {connectEndpoint && (
              <button
                onClick={connect}
                disabled={busy !== null}
                className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-black transition hover:opacity-90 disabled:opacity-50"
              >
                {busy === "connect" && <Loader2 className="h-4 w-4 animate-spin" />}
                {busy === "connect" ? t("calendarSync.connecting") : t("calendarSync.connect")}
              </button>
            )}
            {model.canDisconnect && (
              <button
                onClick={disconnect}
                disabled={busy !== null}
                className={`flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm font-bold transition disabled:opacity-50 ${outlineBtnCls}`}
              >
                {busy === "disconnect" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Unplug className="h-4 w-4" />}
                {busy === "disconnect" ? t("calendarSync.disconnecting") : t("calendarSync.disconnect")}
              </button>
            )}
            {model.state === "connected" && (
              <button
                onClick={syncNow}
                disabled={busy !== null}
                className={`rounded-lg border px-4 py-2 text-sm font-bold transition disabled:opacity-50 ${outlineBtnCls}`}
              >
                {busy === "sync" ? t("calendarSync.syncing") : t("calendarSync.syncNow")}
              </button>
            )}
          </div>
        </div>
      )}
      {actionErr && (
        <p className="mt-3 flex items-center gap-1.5 text-sm text-red-300">
          <AlertCircle className="h-4 w-4" /> {actionErr}
        </p>
      )}
    </div>
  );
}
