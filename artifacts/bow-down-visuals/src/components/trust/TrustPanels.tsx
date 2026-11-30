import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import {
  statementFromPayload,
  statementIsEmpty,
  statementLineRows,
  statementLineText,
  statementMoney,
  statementStringsFrom,
  statementTotalLabel,
} from "@/lib/earnings-statement";
import { CATALOG_EXPORT_KIND_OPTIONS, CATALOG_EXPORT_FIELD_OPTIONS } from "./catalog-export-options";
import i18n from "@/lib/i18n";

export { CATALOG_EXPORT_KIND_OPTIONS, CATALOG_EXPORT_FIELD_OPTIONS } from "./catalog-export-options";

/* Stack 10 trust surfaces. Every panel renders recorded data only:
   a failed load says so, an empty state says it's empty — nothing is
   ever filled in with a plausible-looking zero or curve. */

async function api(token: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(apiErrorMessage(json, i18n.t("trustPanels.somethingWentWrong")));
  return json as any;
}

const card = "rounded-2xl border border-border bg-card p-6";
const btn = "rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50";
const ghost = "rounded-lg border border-border px-3 py-1.5 text-xs font-semibold disabled:opacity-50";
const input = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm";

/* ── #2 Succession ─────────────────────────────────────────────────── */
export function LegacySettings() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [designation, setDesignation] = useState<any>(null);
  const [inbox, setInbox] = useState<any[]>([]);
  const [heir, setHeir] = useState("");
  const [instructions, setInstructions] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/legacy/designation");
      setDesignation(d.designation);
      if (d.designation) { setHeir(d.designation.heirUserId); setInstructions(d.designation.instructions); }
      const i = await api(t, "GET", "/api/legacy/inbox");
      setInbox(i.designations ?? []);
    } catch { setErr(t("trustPanels.couldNotLoadYourLegacy")); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setErr(null); setMsg(null);
    try {
      const t = await getAccessToken();
      const d = await api(t, "POST", "/api/legacy/designation", { heirUserId: heir.trim(), instructions });
      setDesignation(d.designation);
      setMsg(i18n.t("trustPanels.savedYourHeirSeesPending"));
    } catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotSave"))); }
  }
  async function revoke() {
    try { const t = await getAccessToken(); const d = await api(t, "DELETE", "/api/legacy/designation"); setDesignation(d.designation); setMsg(i18n.t("trustPanels.designationRemoved")); }
    catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotRemove"))); }
  }
  async function respond(id: string, response: "accept" | "decline") {
    try { const t = await getAccessToken(); await api(t, "POST", `/api/legacy/inbox/${id}/respond`, { response }); void load(); }
    catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotRecordYourAnswer"))); }
  }

  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{t("trustPanels.legacySuccession")}</h2>
      <p className="mt-1 text-sm text-muted-foreground"> {t("trustPanels.nameCreatorWhoShouldTake")} <strong>{t("trustPanels.catalogAndPage")}</strong> {t("trustPanels.neverYourPrivateMessagesAnd")} </p>
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-500">{msg}</p>}
      {designation && designation.status !== "revoked" && (
        <p className="mt-3 text-sm">{t("trustPanels.currentDesignation")} <strong>{designation.status}</strong> {t("trustPanels.heirAccount")} {designation.heirUserId})</p>
      )}
      <div className="mt-4 grid gap-3">
        <input aria-label={t("trustPanels.heirSAccountIDAsk")} className={input} placeholder={t("trustPanels.heirSAccountIDAsk")} value={heir} onChange={(e) => setHeir(e.target.value)} />
        <textarea aria-label={t("trustPanels.yourInstructionsForYourHeir")} className={input} rows={3} placeholder={t("trustPanels.yourInstructionsForYourHeir")} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        <div className="flex gap-2">
          <button type="button" className={btn} onClick={save} disabled={!heir.trim()}>{t("trustPanels.saveDesignation")}</button>
          {designation && designation.status !== "revoked" && <button type="button" className={ghost} onClick={revoke}>{t("trustPanels.removeDesignation")}</button>}
        </div>
      </div>
      {inbox.length > 0 && (
        <div className="mt-6 border-t border-border pt-4">
          <h3 className="text-sm font-bold">{t("trustPanels.designationsNamingYou")}</h3>
          {inbox.map((d) => (
            <div key={d.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span>{t("trustPanels.account")} {d.userId} {t("trustPanels.namedYouStatus")} <strong>{d.status}</strong></span>
              {d.status === "pending" && <>
                <button type="button" className={ghost} onClick={() => respond(d.id, "accept")}>{t("trustPanels.accept")}</button>
                <button type="button" className={ghost} onClick={() => respond(d.id, "decline")}>{t("trustPanels.decline")}</button>
              </>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ── Stack 3 #2b Legacy contact (same Settings area as succession) ─── */
export function LegacyContactSettings() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [contact, setContact] = useState<any>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const d = await api(t, "GET", "/api/legacy/contact");
      setContact(d.contact);
      if (d.contact) { setName(d.contact.name); setEmail(d.contact.email); setNote(d.contact.note ?? ""); }
    } catch { setErr(t("trustPanels.couldNotLoadYourLegacy2")); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setErr(null); setMsg(null); setConfirmingRemove(false);
    try {
      const t = await getAccessToken();
      const d = await api(t, "PUT", "/api/legacy/contact", { name: name.trim(), email: email.trim(), note: note.trim() });
      setContact(d.contact);
      setMsg(i18n.t("trustPanels.savedThisIsPersonWe"));
    } catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotSave"))); }
  }
  async function remove() {
    setErr(null); setMsg(null);
    try {
      const t = await getAccessToken();
      await api(t, "DELETE", "/api/legacy/contact");
      setContact(null); setName(""); setEmail(""); setNote(""); setConfirmingRemove(false);
      setMsg(i18n.t("trustPanels.legacyContactRemoved"));
    } catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotRemove"))); }
  }

  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{t("trustPanels.legacyContact")}</h2>
      <p className="mt-1 text-sm text-muted-foreground"> {t("trustPanels.nameOnePersonPartnerFamily")} <strong>{t("trustPanels.not")}</strong> {t("trustPanels.transferYourAccountYourCatalog")} </p>
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-500">{msg}</p>}
      {contact && (
        <p className="mt-3 text-sm">{t("trustPanels.currentLegacyContact")} <strong>{contact.name}</strong> ({contact.email})</p>
      )}
      <div className="mt-4 grid gap-3">
        <input aria-label={t("trustPanels.contactSName")} className={input} placeholder={t("trustPanels.contactSName")} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        <input aria-label={t("trustPanels.contactSEmail")} className={input} type="email" placeholder={t("trustPanels.contactSEmail")} value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
        <textarea aria-label={t("trustPanels.noteForUsWhenWe")} className={input} rows={3} placeholder={t("trustPanels.noteForUsWhenWe")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} onClick={save} disabled={!name.trim() || !email.trim()}>{t("trustPanels.saveLegacyContact")}</button>
          {contact && !confirmingRemove && <button type="button" className={ghost} onClick={() => setConfirmingRemove(true)}>{t("trustPanels.removeLegacyContact")}</button>}
          {contact && confirmingRemove && (
            <>
              <span className="self-center text-sm">{t("trustPanels.remove")} {contact.name} {t("trustPanels.asYourLegacyContact")}</span>
              <button type="button" className={ghost} onClick={remove}>{t("trustPanels.yesRemove")}</button>
              <button type="button" className={ghost} onClick={() => setConfirmingRemove(false)}>{t("trustPanels.keep")}</button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/* ── Stack 11 #5 Permanence (same Settings area as succession) ─────── */
export function PermanenceSettings() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const t = await getAccessToken(); setData(await api(t, "GET", "/api/distribution/permanence")); }
    catch { setErr(t("trustPanels.couldNotLoadYourPermanence")); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);
  async function chooseCatalog(election: string) {
    try { const t = await getAccessToken(); await api(t, "PUT", "/api/distribution/permanence/catalog", { election }); setMsg(i18n.t("trustPanels.catalogPermanenceElectionSaved")); void load(); }
    catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotSave"))); }
  }
  async function chooseRelease(releaseId: string, election: string) {
    try { const t = await getAccessToken(); await api(t, "PUT", `/api/distribution/releases/${releaseId}/permanence`, { election }); void load(); }
    catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotSave"))); }
  }
  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{t("trustPanels.permanenceYourCatalogForever")}</h2>
      <p className="mt-1 text-sm text-muted-foreground"> {t("trustPanels.yourSuccessionDesignationAboveSays")} <em>{t("trustPanels.who")}</em> {t("trustPanels.controlsCatalogPermanenceSays")} <em>{t("trustPanels.howLongItStays")}</em>{t("trustPanels.guaranteeIsOnPlatformAnd")} </p>
      {data && <ul className="mt-2 list-disc pl-5 text-sm text-muted-foreground">{(data.covers ?? []).map((c: string) => <li key={c}>{c}</li>)}</ul>}
      {data && <p className="mt-1 text-sm text-muted-foreground">{t("trustPanels.itDoesNotCover")} {(data.excludes ?? []).join(" ")}</p>}
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-500">{msg}</p>}
      {data && (
        <div className="mt-4 grid gap-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span>{t("trustPanels.wholeCatalog")} <strong>{data.catalog?.election ?? t("trustPanels.noElectionRecorded")}</strong></span>
            <button type="button" className={ghost} onClick={() => chooseCatalog("permanent")}>{t("trustPanels.keepPermanently")}</button>
            <button type="button" className={ghost} onClick={() => chooseCatalog("standard")}>{t("trustPanels.standard")}</button>
          </div>
          {(data.releases ?? []).map((r: any) => (
            <div key={r.id} className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
              <span className="flex-1">{r.releaseTitle ?? t("trustPanels.release")}: <strong>{r.election}</strong></span>
              <button type="button" className={ghost} onClick={() => chooseRelease(r.releaseId, r.election === "permanent" ? "standard" : "permanent")}>{r.election === "permanent" ? t("trustPanels.switchToStandard") : t("trustPanels.keepPermanently")}</button>
            </div>
          ))}
          {(data.releases ?? []).length === 0 && <p className="text-muted-foreground">{t("trustPanels.perReleaseElectionsLiveOn")}</p>}
        </div>
      )}
    </section>
  );
}

/* ── #3 Catalog portability ────────────────────────────────────────── */
/* Builder kind/field options live in ./catalog-export-options (plain .ts,
   importable by tests); they mirror the server whitelist in
   routes/trust.ts (CATALOG_EXPORT_KINDS) exactly. */

export function CatalogExportPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [jobs, setJobs] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const t = await getAccessToken(); const j = await api(t, "GET", "/api/catalog-export"); setJobs(j.jobs ?? []); }
    catch { setErr(t("trustPanels.couldNotLoadYourExports")); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    setBusy(true); setErr(null);
    try {
      const t = await getAccessToken();
      const made = await api(t, "POST", "/api/catalog-export");
      const blob = new Blob([JSON.stringify(made.job.manifest, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "my-catalog-manifest.json"; document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      void load();
    } catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotBuildYourPackage"))); }
    finally { setBusy(false); }
  }

  /* Builder: one kind, picked fields, CSV or JSON — POST /catalog-export/build. */
  const [bKind, setBKind] = useState<string>("tracks");
  const [bFields, setBFields] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(Object.entries(CATALOG_EXPORT_FIELD_OPTIONS).map(([k, opts]) => [k, opts.map((o) => o.key)])));
  const [bFormat, setBFormat] = useState<"csv" | "json">("csv");
  const [bBusy, setBBusy] = useState(false);
  const [bErr, setBErr] = useState<string | null>(null);
  const [bMsg, setBMsg] = useState<string | null>(null);

  function toggleField(key: string) {
    setBFields((prev) => {
      const cur = prev[bKind] ?? [];
      const next = cur.includes(key) ? cur.filter((f) => f !== key) : [...cur, key];
      return { ...prev, [bKind]: next.length > 0 ? next : cur };
    });
  }

  async function download() {
    setBBusy(true); setBErr(null); setBMsg(null);
    try {
      const t = await getAccessToken();
      const res = await fetch("/api/catalog-export/build", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(t ? { Authorization: `Bearer ${t}` } : {}) },
        body: JSON.stringify({ kind: bKind, fields: bFields[bKind] ?? [], format: bFormat }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(apiErrorMessage(j, i18n.t("trustPanels.couldNotBuildThatExport"))); }
      const truncated = res.headers.get("X-Export-Truncated") === "true";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `my-catalog-${bKind}.${bFormat}`; document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      setBMsg(truncated
        ? i18n.t("trustPanels.downloadedHeadsUpThisFile")
        : i18n.t("trustPanels.downloaded"));
    } catch (e) { setBErr(plainErrorText(e, i18n.t("trustPanels.couldNotBuildThatExport"))); }
    finally { setBBusy(false); }
  }
  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{t("trustPanels.yourWholeCatalogDownloadable")}</h2>
      <p className="mt-1 text-sm text-muted-foreground"> {t("trustPanels.oneClickBuildsPackageOf")} </p>
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      <button type="button" className={`${btn} mt-4`} onClick={create} disabled={busy}>{busy ? t("trustPanels.building") : t("trustPanels.buildMyCatalogPackage")}</button>
      {jobs.length > 0 && <ul className="mt-3 text-sm text-muted-foreground">{jobs.map((j) => <li key={j.id}>{new Date(j.createdAt).toLocaleString()} — {j.status} ({j.progress}%)</li>)}</ul>}

      <div className="mt-6 border-t border-border pt-4">
        <h3 className="text-base font-black tracking-tight">{t("trustPanels.orBuildYourOwnExport")}</h3>
        <p className="mt-1 text-sm text-muted-foreground"> {t("trustPanels.onePartOfYourCatalog")} </p>
        <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={t("trustPanels.catalogKind")}>
          {CATALOG_EXPORT_KIND_OPTIONS.map((o) => (
            <button key={o.kind} type="button" role="radio" aria-checked={bKind === o.kind}
              className={bKind === o.kind ? btn : ghost} onClick={() => setBKind(o.kind)}>{o.label}</button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
          {(CATALOG_EXPORT_FIELD_OPTIONS[bKind] ?? []).map((o) => (
            <label key={o.key} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={(bFields[bKind] ?? []).includes(o.key)} onChange={() => toggleField(o.key)} />
              {o.label}
            </label>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="flex gap-2" role="radiogroup" aria-label={t("trustPanels.fileFormat")}>
            {(["csv", "json"] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={bFormat === f}
                className={bFormat === f ? btn : ghost} onClick={() => setBFormat(f)}>{f.toUpperCase()}</button>
            ))}
          </div>
          <button type="button" className={btn} onClick={download} disabled={bBusy || (bFields[bKind] ?? []).length === 0}>
            {bBusy ? t("trustPanels.building") : t("trustPanels.downloadExport")}
          </button>
        </div>
        {bErr && <p className="mt-2 text-sm text-destructive">{bErr}</p>}
        {bMsg && <p className="mt-2 text-sm text-emerald-500">{bMsg}</p>}
      </div>
    </section>
  );
}

/* ── #5 Earnings documents ─────────────────────────────────────────── */
export function EarningsDocuments() {
  const { t: translate } = useTranslation();
  /* Statement labels resolve through the catalog (Stack-200 D6,
     earnings.stmt* — English source verbatim in every locale); the
     PDF keeps the lib's English defaults, so page and PDF agree. */
  const stmtStrings = statementStringsFrom(translate);
  const { getAccessToken } = useAuth();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [stmt, setStmt] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  async function load() {
    setErr(null);
    try {
      const t = await getAccessToken(); const s = await api(t, "GET", `/api/earnings/statements/${year}`);
      /* Guard (DTO batch #2): a statement without a real sources map is
         malformed — the honest load error, not a render throw. */
      const normalized = statementFromPayload(s);
      if (!normalized) throw new Error(i18n.t("trustPanels.couldNotLoadThatStatement"));
      setStmt(normalized);
    }
    catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotLoadThatStatement"))); }
  }
  async function pdf() {
    try {
      const t = await getAccessToken();
      const res = await fetch(`/api/earnings/statements/${year}/pdf`, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `earnings-statement-${year}.pdf`; document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch { setErr(i18n.t("trustPanels.couldNotDownloadThatStatement")); }
  }
  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{i18n.t("trustPanels.earningsStatements")}</h2>
      <p className="mt-1 text-sm text-muted-foreground"> {i18n.t("trustPanels.perYearStatementOfEarnings")} </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select aria-label={i18n.t("trustPanels.taxYear")} className={input + " w-32"} value={year} onChange={(e) => { setYear(Number(e.target.value)); setStmt(null); }}>
          {[thisYear, thisYear - 1, thisYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <button type="button" className={btn} onClick={load}>{i18n.t("trustPanels.viewStatement")}</button>
        {stmt && <button type="button" className={ghost} onClick={pdf}>{i18n.t("trustPanels.downloadPDF")}</button>}
      </div>
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      {stmt && (
        <div className="mt-4 text-sm">
          {/* The PDF's own lines: the shared row list (lib/earnings-
              statement) carries the PDF route's labels + order, so
              this view and the downloaded PDF can never disagree —
              and picking another year above clears the old year's
              statement instead of leaving it beside the new year. */}
          {statementLineRows(stmt, stmtStrings).map((row) => (
            <div key={row.key} className="flex justify-between border-b border-border py-1.5"><span>{row.label}</span><span>{statementLineText(row, stmtStrings)}</span></div>
          ))}
          <div className="flex justify-between py-2 font-bold"><span>{statementTotalLabel(stmt.partial, stmtStrings)}</span><span>{statementMoney(stmt.totalCents, stmtStrings.couldntLoad)}</span></div>
          {statementIsEmpty(stmt) && <p className="text-muted-foreground">{i18n.t("trustPanels.nothingWasRecordedIn")} {year} {i18n.t("trustPanels.thisStatementIsEmpty")}</p>}
        </div>
      )}
    </section>
  );
}

/* ── #1 Claims (symmetric view) + #8 Retention ─────────────────────── */
export function ClaimsPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [claims, setClaims] = useState<any[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    try { const t = await getAccessToken(); const c = await api(t, "GET", "/api/content-id/claims"); setClaims(c.claims ?? []); setLoadFailed(false); }
    catch { setLoadFailed(true); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);
  async function act(id: string, action: string) {
    try { const t = await getAccessToken(); await api(t, "PATCH", `/api/content-id/claims/${id}`, { action, note: notes[id] ?? "" }); void load(); } catch { /* surfaced on reload */ }
  }
  if (claims === null && !loadFailed) return null;
  const list = claims ?? [];
  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{t("trustPanels.matchesClaims")}</h2>
      <p className="mt-1 text-sm text-muted-foreground"> {t("trustPanels.fingerprintMatchesFoundWhenAudio")} </p>
      {loadFailed ? (
        <div className="mt-3">
          <p className="text-sm text-destructive">{t("trustPanels.couldnTLoadYourMatches")}</p>
          <button type="button" className={ghost + " mt-2"} onClick={() => void load()}>{t("trustPanels.retry")}</button>
        </div>
      ) : list.length === 0 && <p className="mt-3 text-sm text-muted-foreground">{t("trustPanels.noMatchesRecordedYetMatches")}</p>}
      {list.map((c) => (
        <div key={c.id} className="mt-3 rounded-xl border border-border p-4 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <span><strong>{c.sourceLabel || t("trustPanels.upload")}</strong> {t("trustPanels.youAre")} {c.youAre}</span>
            <span className="font-semibold">{c.status}</span>
          </div>
          <p className="mt-1 text-muted-foreground">{t("trustPanels.matchedAt")} {c.offsetSeconds}{t("trustPanels.sConfidence")} {c.confidence} · {c.matchedLandmarks} {t("trustPanels.of")} {c.totalLandmarks} {t("trustPanels.landmarks")}</p>
          {c.disputeNote && <p className="mt-1">{t("trustPanels.dispute")} {c.disputeNote}</p>}
          {c.resolutionNote && <p className="mt-1">{t("trustPanels.resolution")} {c.resolutionNote}</p>}
          {c.status !== "resolved" && (
            <div className="mt-2 flex flex-wrap gap-2">
              <input aria-label={t("trustPanels.noteRequiredToResolveRecorded")} className={input + " max-w-xs"} placeholder={t("trustPanels.noteRequiredToResolveRecorded")} value={notes[c.id] ?? ""} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} />
              {c.youAre === "uploader" && c.status === "pending" && <button type="button" className={ghost} onClick={() => act(c.id, "dispute")}>{t("trustPanels.dispute2")}</button>}
              {c.youAre === "owner" && c.status === "pending" && <button type="button" className={ghost} onClick={() => act(c.id, "accept")}>{t("trustPanels.acceptMatch")}</button>}
              {c.youAre === "owner" && (c.status === "disputed" || c.status === "accepted") && <button type="button" className={ghost} onClick={() => act(c.id, "resolve")}>{t("trustPanels.resolveWithNote")}</button>}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

export function RetentionPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [videoId, setVideoId] = useState("");
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  async function load() {
    setErr(null);
    try { const t = await getAccessToken(); setData(await api(t, "GET", `/api/analytics/videos/${videoId.trim()}/retention`)); }
    catch (e) { setErr(plainErrorText(e, i18n.t("trustPanels.couldNotLoadRetention"))); }
  }
  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{t("trustPanels.perVideoRetention")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("trustPanels.builtFromRealPlaybackHeartbeats")}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input aria-label={t("trustPanels.videoID")} className={input + " max-w-sm"} placeholder={t("trustPanels.videoID")} value={videoId} onChange={(e) => setVideoId(e.target.value)} />
        <button type="button" className={btn} onClick={load} disabled={!videoId.trim()}>{t("trustPanels.loadCurve")}</button>
      </div>
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      {data && !data.hasData && <p className="mt-3 text-sm text-muted-foreground">{data.note}</p>}
      {data?.hasData && (
        <div className="mt-4">
          <div className="flex h-28 items-end gap-1">
            {data.curve.map((b: any) => (
              <div key={b.bucketStartPct} className="flex-1 rounded-t bg-primary/70" style={{ height: `${Math.max(2, b.retainedPct)}%` }} title={t("trustPanels.bucketstartpctRetainedPctStillWatching", { bucketStartPct: b.bucketStartPct, retainedPct: b.retainedPct })} />
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{data.uniqueViewers} {t("trustPanels.viewers")} {data.eventCount} {t("trustPanels.heartbeats")}</p>
          {data.audience && <p className="mt-1 text-sm">{t("trustPanels.audience")} {data.audience.followers} {t("trustPanels.followers")} {data.audience.nonFollowers} {t("trustPanels.nonFollowers")} {data.audience.newViewers} {t("trustPanels.new")} {data.audience.returningViewers} {t("trustPanels.returning")}</p>}
        </div>
      )}
    </section>
  );
}

/* ── #4 Unified mod console ────────────────────────────────────────── */
export function ModConsolePanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [data, setData] = useState<any>(null);
  const [state, setState] = useState<"loading" | "ready" | "noprofile" | "error">("loading");
  const [words, setWords] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const t = await getAccessToken();
      const meRes = await fetch("/api/creator-profiles/me", { headers: t ? { Authorization: `Bearer ${t}` } : {} });
      if (!meRes.ok) { setState("noprofile"); return; }
      const me = await meRes.json();
      const profileId = me?.id ?? me?.profile?.id;
      if (!profileId) { setState("noprofile"); return; }
      const d = await api(t, "GET", `/api/mod-console?profileId=${profileId}`);
      setData({ ...d, profileId });
      setWords((d.automod?.blockedWords ?? []).join(", "));
      setState("ready");
    } catch { setState("error"); }
  }, [getAccessToken]);
  useEffect(() => { void load(); }, [load]);

  async function saveRules(patch: any) {
    try {
      const t = await getAccessToken();
      const d = await api(t, "PUT", "/api/mod-console/automod", { profileId: data.profileId, ...patch });
      setData({ ...data, automod: d.automod });
      setMsg(i18n.t("trustPanels.automodRulesSavedTheyApply"));
    } catch (e) { setMsg(plainErrorText(e, i18n.t("trustPanels.couldNotSaveRules"))); }
  }

  if (state === "loading") return null;
  if (state === "noprofile") return null; // no channel yet — nothing to moderate
  if (state === "error" || !data) return <section className={card}><h2 className="text-lg font-black">{t("trustPanels.modConsole")}</h2><p className="mt-1 text-sm text-destructive">{t("trustPanels.couldnTLoadModConsole")}</p></section>;
  const a = data.automod;
  return (
    <section className={card}>
      <h2 className="text-lg font-black tracking-tight">{t("trustPanels.modConsole")}</h2>
      <p className="mt-1 text-sm text-muted-foreground"> {t("trustPanels.everyFlagMuteAndDeletion")} {data.yourRole};
        {data.yourRole !== "owner" ? t("trustPanels.onlyCreatorSetsRules") : t("trustPanels.yourModeratorsWorkWithinThese")}
      </p>
      {msg && <p className="mt-2 text-sm text-emerald-500">{msg}</p>}
      {data.yourRole === "owner" && (
        <div className="mt-4 grid gap-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!a.blockLinks} onChange={(e) => saveRules({ blockLinks: e.target.checked })} /> {t("trustPanels.blockLinksInChat")}</label>
          <div>
            <label className="block text-xs font-semibold text-muted-foreground">{t("trustPanels.blockedWordsCommaSeparatedYour")}</label>
            <div className="mt-1 flex gap-2">
              <input aria-label={t("trustPanels.blockedWordsCommaSeparatedYour")} className={input} value={words} onChange={(e) => setWords(e.target.value)} />
              <button type="button" className={ghost} onClick={() => saveRules({ blockedWords: words.split(",").map((w) => w.trim()).filter(Boolean) })}>{t("trustPanels.saveWords")}</button>
            </div>
          </div>
          <label className="flex items-center gap-2">{t("trustPanels.capsLimit")} <select className={input + " w-36"} value={a.capsPercent ?? ""} onChange={(e) => saveRules({ capsPercent: e.target.value === "" ? null : Number(e.target.value) })}>
              <option value="">{t("trustPanels.off")}</option><option value="90">{t("trustPanels.n90Caps")}</option><option value="80">{t("trustPanels.n80Caps")}</option><option value="70">{t("trustPanels.n70Caps")}</option>
            </select>
          </label>
          <p className="text-xs text-muted-foreground">{t("trustPanels.floodPacingRidesChatS")}</p>
        </div>
      )}
      <div className="mt-5 border-t border-border pt-4">
        <h3 className="text-sm font-bold">{t("trustPanels.recentActionsFlags")}{data.actions.length})</h3>
        {data.actions.length === 0 && <p className="mt-2 text-sm text-muted-foreground">{t("trustPanels.nothingYetFlagsAndActions")}</p>}
        {data.actions.slice(0, 30).map((x: any) => (
          <p key={x.id} className="mt-1.5 text-sm"><strong>{x.action}</strong>{x.rule ? ` (${x.rule})` : ""} — {x.reason} <span className="text-muted-foreground">· {x.createdAt ? new Date(x.createdAt).toLocaleString() : ""}</span></p>
        ))}
      </div>
    </section>
  );
}
