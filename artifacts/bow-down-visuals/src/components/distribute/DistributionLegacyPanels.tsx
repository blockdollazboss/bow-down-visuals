import { apiErrorMessage } from "../../lib/api-error";
import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";
import { useAuth } from "@/contexts/AuthContext";

/* Stack 11 (in-house half) panels for the DISTRIBUTION surface — the
   standalone release flow only, never an editor. Every panel renders
   recorded data: a failed load says so, an empty state says it's empty. */

async function api(token: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(apiErrorMessage(json, i18n.t("distributionLegacyPanels.apiFailedFallback")));
  return json as any;
}

const card = "rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-8 text-white";
const btn = "inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-60";
const ghost = "inline-flex items-center gap-2 rounded-xl border border-white/15 px-3 py-1.5 text-xs font-bold text-white/70 transition hover:border-primary/50 hover:text-primary disabled:opacity-60";
const input = "w-full rounded-xl border border-white/15 bg-black/60 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-primary focus:outline-none";
const label = "text-[11px] font-bold uppercase tracking-widest text-white/50";
const money = (v: string) => `$${v}`;

/* Display keys for the social-link rows: the stored keys stay
   instagram/tiktok/youtube/x/website; only the labels translate. */
const SOCIAL_LABEL_KEYS: Record<string, string> = {
  instagram: "distributionLegacyPanels.socialInstagram",
  tiktok: "distributionLegacyPanels.socialTiktok",
  youtube: "distributionLegacyPanels.socialYoutube",
  x: "distributionLegacyPanels.socialX",
  website: "distributionLegacyPanels.socialWebsite",
};

/* ── #1 Landing content (smartlink) ──────────────────────────────────── */
export function LandingContentPanel({ releaseId }: { releaseId: string }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [videoUrl, setVideoUrl] = useState("");
  const [storeUrl, setStoreUrl] = useState("");
  const [socials, setSocials] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", `/api/distribution/releases/${releaseId}/landing-content`);
      setVideoUrl(d.landing.videoUrl ?? "");
      setStoreUrl(d.landing.storeUrl ?? "");
      setSocials(d.landing.socialLinks ?? {});
    } catch { setErr(t("distributionLegacyPanels.landingLoadFailed")); }
  }, [getAccessToken, releaseId]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setErr(null); setMsg(null);
    try {
      const token = await getAccessToken();
      await api(token, "PUT", `/api/distribution/releases/${releaseId}/landing-content`, { videoUrl, storeUrl, socialLinks: socials });
      setMsg(t("distributionLegacyPanels.landingSavedMsg"));
    } catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.saveFailedFallback"))); }
  }
  const socialKeys = ["instagram", "tiktok", "youtube", "x", "website"];
  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.landingTitle")}</h3>
      <p className="mt-1 text-sm text-white/55">
        {t("distributionLegacyPanels.landingDesc")}
      </p>
      {err && <p role="alert" className="mt-2 text-sm text-red-300">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-300">{msg}</p>}
      <div className="mt-4 grid gap-3">
        <div><p className={label}>{t("distributionLegacyPanels.videoLinkLabel")}</p><input aria-label={t("distributionLegacyPanels.videoLinkAria")} className={input + " mt-1"} value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} placeholder={t("distributionLegacyPanels.urlPlaceholder")} /></div>
        <div><p className={label}>{t("distributionLegacyPanels.storeLinkLabel")}</p><input aria-label={t("distributionLegacyPanels.storeLinkAria")} className={input + " mt-1"} value={storeUrl} onChange={(e) => setStoreUrl(e.target.value)} placeholder={t("distributionLegacyPanels.urlPlaceholder")} /></div>
        {socialKeys.map((k) => (
          <div key={k}><p className={label}>{t(SOCIAL_LABEL_KEYS[k] ?? "distributionLegacyPanels.socialWebsite")}</p>
            <input aria-label={t(SOCIAL_LABEL_KEYS[k] ?? "distributionLegacyPanels.socialWebsite")} className={input + " mt-1"} value={socials[k] ?? ""} onChange={(e) => setSocials({ ...socials, [k]: e.target.value })} placeholder={t("distributionLegacyPanels.urlPlaceholder")} /></div>
        ))}
        <div><button type="button" className={btn} onClick={save}>{t("distributionLegacyPanels.saveLandingBtn")}</button></div>
      </div>
    </section>
  );
}

/* ── #4a Lyrics package step ─────────────────────────────────────────── */
export function LyricsPackagePanel({ releaseId }: { releaseId: string }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [lyrics, setLyrics] = useState("");
  const [timedText, setTimedText] = useState("");
  const [lrc, setLrc] = useState("");
  const [complete, setComplete] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", `/api/distribution/releases/${releaseId}/lyrics-package`);
      setLyrics(d.lyricsPackage.lyrics ?? "");
      setTimedText((d.lyricsPackage.timedLines ?? []).map((l: any) => `${l.start}|${l.end}|${l.text}`).join("\n"));
      setLrc(d.lyricsPackage.lrc ?? "");
      setComplete(Boolean(d.lyricsPackage.step?.complete));
    } catch { setErr(t("distributionLegacyPanels.lyricsLoadFailed")); }
  }, [getAccessToken, releaseId]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setErr(null); setMsg(null);
    const timedLines = timedText.split("\n").map((line) => {
      const [s, e, ...rest] = line.split("|");
      return { start: Number(s), end: Number(e), text: rest.join("|").trim() };
    }).filter((l) => l.text && Number.isFinite(l.start));
    try {
      const token = await getAccessToken();
      const d = await api(token, "PUT", `/api/distribution/releases/${releaseId}/lyrics-package`, { lyrics, timedLines });
      setLrc(d.lyricsPackage.lrc ?? "");
      setComplete(Boolean(d.lyricsPackage.step?.complete));
      setMsg(t("distributionLegacyPanels.lyricsSavedMsg"));
    } catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.saveFailedFallback"))); }
  }
  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.lyricsTitle")} {complete && <span className="text-emerald-300 text-sm">{t("distributionLegacyPanels.completeSuffix")}</span>}</h3>
      <p className="mt-1 text-sm text-white/55">
        {t("distributionLegacyPanels.lyricsDesc")}
      </p>
      {err && <p role="alert" className="mt-2 text-sm text-red-300">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-300">{msg}</p>}
      <div className="mt-4 grid gap-3">
        <textarea aria-label={t("distributionLegacyPanels.lyricsPlaceholder")} className={input} rows={6} value={lyrics} onChange={(e) => setLyrics(e.target.value)} placeholder={t("distributionLegacyPanels.lyricsPlaceholder")} />
        <div>
          <p className={label}>{t("distributionLegacyPanels.syncedTimingLabel")}</p>
          <textarea aria-label={"0|1.5|First line\n1.5|3|Second line"} className={input + " mt-1 font-mono text-xs"} rows={4} value={timedText} onChange={(e) => setTimedText(e.target.value)} placeholder={"0|1.5|First line\n1.5|3|Second line"} />
        </div>
        {lrc.trim() && <div><p className={label}>{t("distributionLegacyPanels.lrcLabel")}</p><pre className="mt-1 max-h-40 overflow-auto rounded-xl border border-white/10 bg-black/50 p-3 text-xs text-white/70">{lrc}</pre></div>}
        <div><button type="button" className={btn} onClick={save}>{t("distributionLegacyPanels.saveLyricsBtn")}</button></div>
      </div>
    </section>
  );
}

/* ── #4b Takedown / edit requests ────────────────────────────────────── */
export function ChangeRequestsPanel({ releaseId }: { releaseId: string }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [requests, setRequests] = useState<any[] | null>(null);
  const [kind, setKind] = useState<"takedown" | "edit">("takedown");
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { const t = await getAccessToken(); const d = await api(t, "GET", `/api/distribution/releases/${releaseId}/change-requests`); setRequests(d.requests ?? []); }
    catch { setErr(t("distributionLegacyPanels.requestsLoadFailed")); setRequests([]); }
  }, [getAccessToken, releaseId]);
  useEffect(() => { void load(); }, [load]);

  async function file() {
    setErr(null); setMsg(null);
    try {
      const t = await getAccessToken();
      const d = await api(t, "POST", `/api/distribution/releases/${releaseId}/change-requests`, { kind, reason, details });
      setReason(""); setDetails("");
      setMsg(d.note);
      void load();
    } catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.fileRequestFailedFallback"))); }
  }
  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.changeRequestsTitle")}</h3>
      <p className="mt-1 text-sm text-white/55">
        {t("distributionLegacyPanels.changeRequestsDesc")}
      </p>
      {err && <p role="alert" className="mt-2 text-sm text-red-300">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-300">{msg}</p>}
      <div className="mt-4 grid gap-3">
        <div className="flex gap-2">
          <button type="button" className={kind === "takedown" ? btn : ghost} onClick={() => setKind("takedown")}>{t("distributionLegacyPanels.kindTakedown")}</button>
          <button type="button" className={kind === "edit" ? btn : ghost} onClick={() => setKind("edit")}>{t("distributionLegacyPanels.kindEdit")}</button>
        </div>
        <input aria-label={t("distributionLegacyPanels.reasonPlaceholder")} className={input} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("distributionLegacyPanels.reasonPlaceholder")} />
        <textarea aria-label={t("distributionLegacyPanels.detailsPlaceholder")} className={input} rows={2} value={details} onChange={(e) => setDetails(e.target.value)} placeholder={t("distributionLegacyPanels.detailsPlaceholder")} />
        <div><button type="button" className={btn} onClick={file} disabled={!reason.trim()}>{t("distributionLegacyPanels.fileRequestBtn")}</button></div>
      </div>
      {requests && requests.length > 0 && (
        <ul className="mt-4 space-y-2 text-sm">
          {requests.map((r) => (
            <li key={r.id} className="rounded-xl border border-white/10 bg-black/40 p-3">
              <strong>{r.kind}</strong> — {r.status} <span className="text-white/50">· {r.createdAt ? new Date(r.createdAt).toLocaleString() : ""}</span>
              <p className="text-white/60">{r.reason}</p>
              {r.details && <p className="text-white/50">{r.details}</p>}
            </li>
          ))}
        </ul>
      )}
      {requests && requests.length === 0 && <p className="mt-3 text-sm text-white/50">{t("distributionLegacyPanels.noRequestsNote")}</p>}
    </section>
  );
}

/* ── #5 Per-release permanence ───────────────────────────────────────── */
export function ReleasePermanencePanel({ releaseId }: { releaseId: string }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [election, setElection] = useState<string | null>(null);
  const [covers, setCovers] = useState<string[]>([]);
  const [excludes, setExcludes] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/distribution/permanence");
      setCovers(d.covers ?? []); setExcludes(d.excludes ?? []);
      const mine = (d.releases ?? []).find((x: any) => x.releaseId === releaseId);
      setElection(mine?.election ?? null);
    } catch { /* panel shows the policy copy only when it loads */ }
  }, [getAccessToken, releaseId]);
  useEffect(() => { void load(); }, [load]);
  async function choose(e: string) {
    try { const token = await getAccessToken(); await api(token, "PUT", `/api/distribution/releases/${releaseId}/permanence`, { election: e }); setElection(e); setMsg(t("distributionLegacyPanels.permanenceSavedMsg")); }
    catch { setMsg(t("distributionLegacyPanels.permanenceSaveFailedMsg")); }
  }
  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.permanenceTitle")}</h3>
      <p className="mt-1 text-sm text-white/55">
        {t("distributionLegacyPanels.permanenceDesc")}
      </p>
      {covers.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs text-white/50">{covers.map((c) => <li key={c}>{c}</li>)}</ul>}
      {excludes.length > 0 && <p className="mt-1 text-xs text-white/50">{t("distributionLegacyPanels.notCoveredLabel")}{excludes.join(" ")}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-300">{msg}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-sm text-white/60">{t("distributionLegacyPanels.currentLabel")}<strong className="text-white">{election === "permanent" ? t("distributionLegacyPanels.electionValuePermanent") : election === "standard" ? t("distributionLegacyPanels.electionValueStandard") : election ?? t("distributionLegacyPanels.noElectionLabel")}</strong></span>
        <button type="button" className={ghost} onClick={() => choose("permanent")}>{t("distributionLegacyPanels.keepPermanentlyBtn")}</button>
        <button type="button" className={ghost} onClick={() => choose("standard")}>{t("distributionLegacyPanels.standardBtn")}</button>
      </div>
    </section>
  );
}

/* ── #3 Split statements (Business / Get Paid) ───────────────────────── */
export function SplitStatementsPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const load = useCallback(async () => {
    setErr(null);
    try {
      const t = await getAccessToken();
      const qs = new URLSearchParams();
      if (periodStart) qs.set("periodStart", periodStart);
      if (periodEnd) qs.set("periodEnd", periodEnd);
      setData(await api(t, "GET", `/api/distribution/splits/statements${qs.toString() ? `?${qs}` : ""}`));
    } catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.statementsFailedFallback"))); }
  }, [getAccessToken, periodStart, periodEnd]);
  useEffect(() => { void load(); }, [load]);
  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.statementsTitle")}</h3>
      <p className="mt-1 text-sm text-white/55">
        {t("distributionLegacyPanels.statementsDesc")}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input className={input + " w-44"} type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} aria-label={t("distributionLegacyPanels.periodStartAria")} />
        <input className={input + " w-44"} type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} aria-label={t("distributionLegacyPanels.periodEndAria")} />
        <button type="button" className={ghost} onClick={load}>{t("distributionLegacyPanels.applyPeriodBtn")}</button>
      </div>
      {err && <p role="alert" className="mt-2 text-sm text-red-300">{err}</p>}
      {data && !data.hasData && <p className="mt-3 text-sm text-white/50">{t("distributionLegacyPanels.statementsNoDataNote")}</p>}
      {data?.statements?.map((s: any) => (
        <div key={`${s.releaseId}-${s.payeeName}`} className="mt-4 rounded-xl border border-white/10 bg-black/40 p-4 text-sm">
          <div className="flex flex-wrap justify-between gap-2"><span><strong>{s.payeeName}</strong> — {s.releaseTitle}</span><span className="font-black text-primary">{money(s.totalAmount)}</span></div>
          <ul className="mt-2 space-y-1 text-white/55">
            {s.lines.map((l: any, i: number) => <li key={i}>{l.songTitle} · {l.platform} · {l.periodStart} → {l.periodEnd} · {money(l.grossAmount)} × {l.sharePct}% = {money(l.amount)}</li>)}
          </ul>
        </div>
      ))}
      {data?.unallocated?.length > 0 && (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
          <p className="font-bold text-amber-200">{t("distributionLegacyPanels.unallocatedTitle")}</p>
          {data.unallocated.map((u: any, i: number) => <p key={i} className="mt-1 text-amber-100/70">{u.songTitle} · {money(u.grossAmount)} — {u.reason}</p>)}
        </div>
      )}
    </section>
  );
}

/* ── #7 Label roster ─────────────────────────────────────────────────── */
export function RosterPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [members, setMembers] = useState<any[]>([]);
  const [invites, setInvites] = useState<any[]>([]);
  const [rule, setRule] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [releases, setReleases] = useState<Record<string, any>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/distribution/roster");
      setMembers(d.members ?? []); setRule(d.permissionRule ?? "");
      const i = await api(t, "GET", "/api/distribution/roster/invites");
      setInvites(i.invites ?? []);
    } catch { setErr(t("distributionLegacyPanels.rosterLoadFailed")); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  async function invite() {
    setErr(null); setMsg(null);
    try { const token = await getAccessToken(); await api(token, "POST", "/api/distribution/roster/invite", { artistName: name, artistEmail: email }); setName(""); setEmail(""); setMsg(t("distributionLegacyPanels.rosterInviteSavedMsg")); void load(); }
    catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.rosterAddFailedFallback"))); }
  }
  async function viewReleases(id: string) {
    setErr(null);
    try { const t = await getAccessToken(); const d = await api(t, "GET", `/api/distribution/roster/${id}/releases`); setReleases((p) => ({ ...p, [id]: d })); }
    catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.rosterViewFailedFallback"))); }
  }
  async function respond(id: string, response: string, grant = false) {
    try { const t = await getAccessToken(); await api(t, "POST", `/api/distribution/roster/invites/${id}/respond`, { response, distributionAccess: grant }); void load(); }
    catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.rosterRespondFailedFallback"))); }
  }
  async function setAccess(id: string, grant: boolean) {
    try { const t = await getAccessToken(); await api(t, "POST", `/api/distribution/roster/invites/${id}/access`, { distributionAccess: grant }); void load(); }
    catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.rosterAccessFailedFallback"))); }
  }
  async function remove(id: string) {
    try { const t = await getAccessToken(); await api(t, "DELETE", `/api/distribution/roster/${id}`); void load(); }
    catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.rosterRemoveFailedFallback"))); }
  }
  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.rosterTitle")}</h3>
      <p className="mt-1 text-sm text-white/55">{rule || t("distributionLegacyPanels.rosterDefaultRule")}</p>
      {err && <p role="alert" className="mt-2 text-sm text-red-300">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-300">{msg}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <input aria-label={t("distributionLegacyPanels.artistNamePlaceholder")} className={input + " w-52"} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("distributionLegacyPanels.artistNamePlaceholder")} />
        <input aria-label={t("distributionLegacyPanels.artistEmailPlaceholder")} className={input + " w-64"} value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("distributionLegacyPanels.artistEmailPlaceholder")} />
        <button type="button" className={btn} onClick={invite} disabled={!email.trim()}>{t("distributionLegacyPanels.addToRosterBtn")}</button>
      </div>
      {members.map((m) => (
        <div key={m.id} className="mt-3 rounded-xl border border-white/10 bg-black/40 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span><strong>{m.artistName || m.artistEmail}</strong> — {m.status}{m.status === "accepted" ? (m.distributionAccess ? t("distributionLegacyPanels.accessGrantedSuffix") : t("distributionLegacyPanels.noAccessSuffix")) : ""}</span>
            <span className="flex gap-2">
              {m.status === "accepted" && m.distributionAccess && <button type="button" className={ghost} onClick={() => viewReleases(m.id)}>{t("distributionLegacyPanels.viewReleasesBtn")}</button>}
              {m.status !== "removed" && <button type="button" className={ghost} onClick={() => remove(m.id)}>{t("distributionLegacyPanels.removeBtn")}</button>}
            </span>
          </div>
          {releases[m.id]?.releases?.map((r: any) => <p key={r.id} className="mt-1 text-white/55">{r.title} — {r.status} · {r.releaseType}{r.releaseDate ? ` · ${r.releaseDate}` : ""}</p>)}
        </div>
      ))}
      {invites.length > 0 && (
        <div className="mt-5 border-t border-white/10 pt-4">
          <h4 className="text-sm font-bold">{t("distributionLegacyPanels.invitesTitle")}</h4>
          {invites.map((m) => (
            <div key={m.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span>{m.artistName || t("distributionLegacyPanels.aLabelFallback")} — {m.status}{m.status === "accepted" ? (m.distributionAccess ? t("distributionLegacyPanels.grantedReadonlySuffix") : t("distributionLegacyPanels.noAccessGrantedSuffix")) : ""}</span>
              {m.status === "invited" && <>
                <button type="button" className={ghost} onClick={() => respond(m.id, "accept", false)}>{t("distributionLegacyPanels.acceptBtn")}</button>
                <button type="button" className={ghost} onClick={() => respond(m.id, "accept", true)}>{t("distributionLegacyPanels.acceptGrantBtn")}</button>
                <button type="button" className={ghost} onClick={() => respond(m.id, "decline")}>{t("distributionLegacyPanels.declineBtn")}</button>
              </>}
              {m.status === "accepted" && <button type="button" className={ghost} onClick={() => setAccess(m.id, !m.distributionAccess)}>{m.distributionAccess ? t("distributionLegacyPanels.revokeAccessBtn") : t("distributionLegacyPanels.grantAccessBtn")}</button>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ── Delivery connection (Too Lost pipe's front door) ──────────────────
   Lives on the distribution surface beside split statements + roster —
   the release workflow's own dock, never a standalone page. Three
   honest states only: not switched on yet, not connected, connected.
   Connecting links the account; it submits nothing and charges
   nothing. */
export function DistributionConnectionPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [status, setStatus] = useState<{ configured: boolean; connected: boolean; username: string | null; tokenExpiresAt: string | null } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/distribution/toolost/status");
      setStatus(d);
    } catch { setErr(t("distributionLegacyPanels.connectionLoadFailed")); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("toolost") === "connected") setMsg(t("distributionLegacyPanels.connectionConnectedMsg"));
    else if (q.get("toolost") === "error") setErr(t("distributionLegacyPanels.connectionErrorMsg"));
  }, []);

  async function connect() {
    setErr(null); setMsg(null); setBusy(true);
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/distribution/toolost/auth-url");
      window.location.href = d.authUrl;
    } catch (e) { setErr(plainErrorText(e, t("distributionLegacyPanels.connectionStartFailedFallback"))); setBusy(false); }
  }

  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.connectionTitle")}</h3>
      <p className="mt-1 text-sm text-white/55">
        {t("distributionLegacyPanels.connectionDesc")}
      </p>
      {err && <p role="alert" className="mt-2 text-sm text-red-300">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-300">{msg}</p>}
      <div className="mt-4">
        {status === null ? (
          <p className="text-sm text-white/50">{t("distributionLegacyPanels.checkingLabel")}</p>
        ) : !status.configured ? (
          <p className="text-sm text-white/60">{t("distributionLegacyPanels.connectionNotConfiguredNote")}</p>
        ) : status.connected ? (
          <p className="text-sm text-emerald-300">{status.username ? t("distributionLegacyPanels.connectedAsLine", { username: status.username }) : t("distributionLegacyPanels.connectedLine")}</p>
        ) : (
          <button type="button" className={btn} onClick={connect} disabled={busy}>{busy ? t("distributionLegacyPanels.openingLabel") : t("distributionLegacyPanels.connectBtn")}</button>
        )}
      </div>
    </section>
  );
}

/* ── Release delivery (the connection's write half, Front 14) ─────────
   Docked directly under the delivery connection on the same surface:
   pick one of your releases, make the AI declaration (rights
   documentation attached when it's AI — the send refuses without it),
   and send it out for real delivery. Sending charges nothing here —
   the packaging step owns the release price. Every row shows the
   recorded delivery state; a failed send says why in plain words. */
export function DeliverySubmissionsPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [data, setData] = useState<{ configured: boolean; connected: boolean; submissions: any[] } | null>(null);
  const [releases, setReleases] = useState<any[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [aiByRelease, setAiByRelease] = useState<Record<string, boolean>>({});
  const [docName, setDocName] = useState<Record<string, string>>({});
  const [docUrl, setDocUrl] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowMsg, setRowMsg] = useState<Record<string, string>>({});
  const [rowErr, setRowErr] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/distribution/toolost/submissions");
      setData(d);
      if (d.configured && d.connected) {
        const rel = await api(t, "GET", "/api/distribution/releases");
        setReleases(Array.isArray(rel?.releases) ? rel.releases : []);
      }
    } catch { setLoadErr(t("distributionLegacyPanels.deliveryLoadFailed")); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  async function send(releaseId: string) {
    setRowErr((m) => ({ ...m, [releaseId]: "" }));
    setRowMsg((m) => ({ ...m, [releaseId]: "" }));
    setBusyId(releaseId);
    try {
      const token = await getAccessToken();
      const isAi = Boolean(aiByRelease[releaseId]);
      const d = await api(token, "POST", `/api/distribution/toolost/releases/${releaseId}/submit`, {
        aiDeclaration: isAi
          ? { isAiGenerated: true, aiDocumentation: { fileName: docName[releaseId] ?? "", fileUrl: docUrl[releaseId] ?? "" } }
          : { isAiGenerated: false },
      });
      setRowMsg((m) => ({ ...m, [releaseId]: d.notice ?? t("distributionLegacyPanels.deliverySentFallbackMsg") }));
      await load();
    } catch (e) { setRowErr((m) => ({ ...m, [releaseId]: plainErrorText(e, t("distributionLegacyPanels.deliverySendFailedFallback")) })); }
    finally { setBusyId(null); }
  }

  const subByRelease = new Map((data?.submissions ?? []).map((s: any) => [s.releaseId, s]));
  const rows = (releases ?? []).filter((r: any) => subByRelease.has(r.id) || r.status === "draft");

  return (
    <section className={card}>
      <h3 className="text-lg font-black">{t("distributionLegacyPanels.deliveryTitle")}</h3>
      <p className="mt-1 text-sm text-white/55">
        {t("distributionLegacyPanels.deliveryDesc")}
      </p>
      {loadErr && <p className="mt-2 text-sm text-red-300">{loadErr}</p>}
      <div className="mt-4">
        {data === null ? (
          <p className="text-sm text-white/50">{t("distributionLegacyPanels.checkingLabel")}</p>
        ) : !data.configured ? (
          <p className="text-sm text-white/60">{t("distributionLegacyPanels.deliveryNotConfiguredNote")}</p>
        ) : !data.connected ? (
          <p className="text-sm text-white/60">{t("distributionLegacyPanels.deliveryNotConnectedNote")}</p>
        ) : releases === null ? (
          <p className="text-sm text-white/50">{t("distributionLegacyPanels.loadingReleasesLabel")}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-white/60">{t("distributionLegacyPanels.noReleasesNote")}</p>
        ) : (
          <div className="grid gap-4">
            {rows.map((r: any) => {
              const sub = subByRelease.get(r.id);
              const isAi = Boolean(aiByRelease[r.id]);
              const canSend = !sub || sub.state === "failed" || sub.state === "draft";
              return (
                <div key={r.id} className="rounded-2xl border border-white/10 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-black">{r.title}{r.artistName ? <span className="font-bold text-white/50"> · {r.artistName}</span> : null}</p>
                    {sub?.state === "in_review" && <span className="text-xs font-bold text-emerald-300">{t("distributionLegacyPanels.stateInReview")}</span>}
                    {sub?.state === "submitting" && <span className="text-xs font-bold text-white/60">{t("distributionLegacyPanels.stateSending")}</span>}
                    {sub?.state === "failed" && <span className="text-xs font-bold text-red-300">{t("distributionLegacyPanels.stateFailed")}</span>}
                    {!sub && <span className="text-xs font-bold text-white/50">{t("distributionLegacyPanels.stateNotSent")}</span>}
                  </div>
                  {sub?.state === "failed" && sub.failureReason && <p className="mt-1 text-sm text-red-300">{sub.failureReason}</p>}
                  {rowErr[r.id] && <p className="mt-1 text-sm text-red-300">{rowErr[r.id]}</p>}
                  {rowMsg[r.id] && <p className="mt-1 text-sm text-emerald-300">{rowMsg[r.id]}</p>}
                  {canSend && (
                    <div className="mt-3 grid gap-3">
                      <label className="flex items-center gap-2 text-sm text-white/75">
                        <input
                          type="checkbox"
                          aria-label={t("distributionLegacyPanels.aiCheckboxAria", { title: r.title })}
                          checked={isAi}
                          onChange={(e) => setAiByRelease((m) => ({ ...m, [r.id]: e.target.checked }))}
                        />
                        {t("distributionLegacyPanels.aiCheckboxLabel")}
                      </label>
                      {isAi && (
                        <div className="grid gap-3 md:grid-cols-2">
                          <div>
                            <p className={label}>{t("distributionLegacyPanels.rightsDocNameLabel")}</p>
                            <input aria-label={t("distributionLegacyPanels.rightsDocNameLabel")} className={input + " mt-1"} value={docName[r.id] ?? ""} onChange={(e) => setDocName((m) => ({ ...m, [r.id]: e.target.value }))} placeholder={t("distributionLegacyPanels.rightsDocNamePlaceholder")} />
                          </div>
                          <div>
                            <p className={label}>{t("distributionLegacyPanels.rightsDocLinkLabel")}</p>
                            <input aria-label={t("distributionLegacyPanels.rightsDocLinkLabel")} className={input + " mt-1"} value={docUrl[r.id] ?? ""} onChange={(e) => setDocUrl((m) => ({ ...m, [r.id]: e.target.value }))} placeholder={t("distributionLegacyPanels.urlPlaceholder")} />
                          </div>
                        </div>
                      )}
                      <div>
                        <button type="button" className={btn} onClick={() => void send(r.id)} disabled={busyId === r.id}>
                          {busyId === r.id ? t("distributionLegacyPanels.stateSending") : sub?.state === "failed" ? t("distributionLegacyPanels.sendAgainBtn") : t("distributionLegacyPanels.sendBtn")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
