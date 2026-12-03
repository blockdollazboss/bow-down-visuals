import { apiErrorMessage } from "../../lib/api-error";
import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "react-i18next";

/* Stack 11 #8 — generalized social-unlock gates (Promote surface).
   The presave share-to-unlock mechanic, generalized: a creator gates any
   exclusive link behind a follow or a share. Verification is real — the
   server checks the follows graph or a recorded share by the signed-in
   fan — and the content link is never shown before the check passes. */

async function api(token: string | null, method: string, path: string, body?: unknown, fallback?: string) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(apiErrorMessage(json, fallback ?? "Something went wrong."));
  return json as any;
}

const card = "rounded-3xl border border-white/10 bg-white/[0.03] p-6";
const btn = "inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-60";
const ghost = "inline-flex items-center gap-2 rounded-xl border border-white/15 px-3 py-1.5 text-xs font-bold text-white/70 transition hover:border-primary/50 hover:text-primary disabled:opacity-60";
const input = "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60";
const label = "text-[11px] font-bold uppercase tracking-widest text-white/50";

export function UnlockGatesPanel() {
  const { t: translate } = useTranslation();
  const { getAccessToken } = useAuth();
  const [gates, setGates] = useState<any[] | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [action, setAction] = useState<"follow" | "share">("follow");
  const [contentUrl, setContentUrl] = useState("");
  const [contentLabel, setContentLabel] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/promote/unlock-gates", undefined, translate("wave9.unlockGatesPanel.somethingWentWrong"));
      setGates(d.gates ?? []);
      setLoadFailed(false);
      const meRes = await fetch("/api/creator-profiles/me", { headers: t ? { Authorization: `Bearer ${t}` } : {} });
      if (meRes.ok) { const me = await meRes.json(); setProfileId(me?.id ?? me?.profile?.id ?? null); }
    } catch {
      /* A failed load is NOT an empty gate list — gates stays null so the
         "No gates yet" line cannot render under the error. */
      setErr(translate("wave9.unlockGatesPanel.loadFailed"));
      setLoadFailed(true);
      setGates(null);
    }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    setErr(null); setMsg(null);
    try {
      const t = await getAccessToken();
      const d = await api(t, "POST", "/api/promote/unlock-gates", {
        title, action, contentUrl, contentLabel,
        ...(action === "follow" && profileId ? { targetProfileId: profileId } : {}),
      }, translate("wave9.unlockGatesPanel.somethingWentWrong"));
      setTitle(""); setContentUrl(""); setContentLabel("");
      setMsg(translate("wave9.unlockGatesPanel.gateLive", { url: d.gate.url, method: action === "follow" ? translate("wave9.unlockGatesPanel.methodFollow") : translate("wave9.unlockGatesPanel.methodShare") }));
      void load();
    } catch (e) { setErr(plainErrorText(e, translate("wave9.unlockGatesPanel.createFailed"))); }
  }
  async function deactivate(id: string) {
    try { const t = await getAccessToken(); await api(t, "DELETE", `/api/promote/unlock-gates/${id}`, undefined, translate("wave9.unlockGatesPanel.somethingWentWrong")); void load(); }
    catch (e) { setErr(plainErrorText(e, translate("wave9.unlockGatesPanel.deactivateFailed"))); }
  }

  return (
    <section className={card}>
      <h3 className="text-lg font-black text-white">{translate("wave9.unlockGatesPanel.title")}</h3>
      <p className="mt-1 text-sm text-white/55">
        {translate("wave9.unlockGatesPanel.introBlurb")}
      </p>
      {err && (
        <p role="alert" className="mt-2 text-sm text-red-300">
          {err}
          {loadFailed && (
            <button
              type="button"
              onClick={() => { setErr(null); void load(); }}
              className="ml-2 font-semibold text-primary hover:underline"
              data-testid="btn-retry-gates"
            >
              {translate("wave9.unlockGatesPanel.tryAgain")}
            </button>
          )}
        </p>
      )}
      {msg && <p className="mt-2 text-sm text-emerald-300">{msg}</p>}
      <div className="mt-4 grid gap-3">
        <div><p className={label}>{translate("wave9.unlockGatesPanel.whatFansUnlock")}</p><input aria-label={translate("wave9.unlockGatesPanel.whatPlaceholder")} className={input + " mt-1"} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={translate("wave9.unlockGatesPanel.whatPlaceholder")} /></div>
        <div className="flex gap-2">
          <button type="button" className={action === "follow" ? btn : ghost} onClick={() => setAction("follow")}>{translate("wave9.unlockGatesPanel.followToUnlock")}</button>
          <button type="button" className={action === "share" ? btn : ghost} onClick={() => setAction("share")}>{translate("wave9.unlockGatesPanel.shareToUnlock")}</button>
        </div>
        {action === "follow" && !profileId && <p className="text-xs text-amber-300">{translate("wave9.unlockGatesPanel.followNote")}</p>}
        <div><p className={label}>{translate("wave9.unlockGatesPanel.contentLinkLabel")}</p><input aria-label={translate("wave9.unlockGatesPanel.contentLink")} className={input + " mt-1"} value={contentUrl} onChange={(e) => setContentUrl(e.target.value)} placeholder="https://…" /></div>
        <div><p className={label}>{translate("wave9.unlockGatesPanel.contentLabel")}</p><input aria-label={translate("wave9.unlockGatesPanel.unreleasedTrack")} className={input + " mt-1"} value={contentLabel} onChange={(e) => setContentLabel(e.target.value)} placeholder={translate("wave9.unlockGatesPanel.unreleasedTrack")} /></div>
        <div><button type="button" className={btn} onClick={create} disabled={!title.trim() || !contentUrl.trim() || (action === "follow" && !profileId)}>{translate("wave9.unlockGatesPanel.createGate")}</button></div>
      </div>
      {gates && gates.length > 0 && (
        <ul className="mt-5 space-y-2 text-sm">
          {gates.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/40 p-3">
              <span className="text-white/80"><strong className="text-white">{g.title}</strong> — {translate("wave9.unlockGatesPanel.gateRow", { action: g.action, proofs: g.unlockProofs, state: g.active ? translate("wave9.unlockGatesPanel.gateLiveState") : translate("wave9.unlockGatesPanel.gateOffState") })}</span>
              <span className="flex gap-2">
                <a className={ghost} href={`/unlock/${g.slug}`} target="_blank" rel="noreferrer">{translate("wave9.unlockGatesPanel.openGatePage")}</a>
                {g.active && <button type="button" className={ghost} onClick={() => deactivate(g.id)}>{translate("wave9.unlockGatesPanel.turnOff")}</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {gates && gates.length === 0 && <p className="mt-3 text-sm text-white/50">{translate("wave9.unlockGatesPanel.noGates")}</p>}
    </section>
  );
}
