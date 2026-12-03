import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Loader2, MessageSquare, Plus, Send } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";

/* ─── SMS fan desk (Final Stack item 11, migration 0350) ─────────────
   The text-message channel beside the email channel in the Email
   List desk, on the SAME fan lists: phone subscribers with a recorded
   opt-in, the opt-out list, and a text campaign composer mirroring
   the email campaign desk's shape (draft → send, server-stamped).

   ACTIVATION LINE (hard): live texting is not on — the desk reads the
   channel status from the server and, while it reports
   not_configured, renders the honest dark state: capture and drafts
   work for real, the send button is disabled with the reason on its
   face, and nothing anywhere claims a text was sent. No credits are
   charged for anything here (capture/drafts are free; sends are
   disabled at the line, delta ZERO). */

interface SmsList { id: string; name: string; handle: string }

interface SmsSubscriber {
  id: string;
  phone: string;
  name?: string | null;
  source: string;
  consentAt: string;
  optedOutAt?: string | null;
  subscribedAt: string;
}

interface SmsCampaign {
  id: string;
  body: string;
  status: string;
  recipientCount: number;
  deliveredCount: number;
  sentAt?: string | null;
  createdAt: string;
}

export default function SmsFanDesk() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  /* W2-27 richness pass: the desk's cards/inputs take the same ivory/gold
     light branch its sibling panels in email-list.tsx use (the page's
     branched surfaces: border-[#C9A84C]/50 bg-[#F7ECD2], ink #2A1E07,
     muted #6B5B36). Dark strings are byte-identical to the old consts. */
  const cardClass = isLight
    ? "rounded-2xl border border-[#C9A84C]/50 bg-[#F7ECD2] p-5"
    : "rounded-2xl border border-white/10 bg-white/[0.03] p-5 backdrop-blur";
  const inputClass = isLight
    ? "w-full rounded-xl border border-[#C9A84C]/40 bg-white/60 px-4 py-3 text-sm text-[#2A1E07] placeholder:text-[#6B5B36]/60 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40"
    : "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";
  const { getAccessToken } = useAuth();
  const [lists, setLists] = useState<SmsList[]>([]);
  const [listId, setListId] = useState("");
  const [configured, setConfigured] = useState(false);
  const [subscribers, setSubscribers] = useState<SmsSubscriber[]>([]);
  const [campaigns, setCampaigns] = useState<SmsCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addNote, setAddNote] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);

  const [draftBody, setDraftBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [sendNote, setSendNote] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);

  const authedFetch = useCallback(async (path: string, opts: RequestInit = {}) => {
    const token = await getAccessToken();
    return fetch(path, {
      ...opts,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.headers ?? {}),
      },
    });
  }, [getAccessToken]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authedFetch("/api/email-list/lists");
        const data = await res.json();
        if (!res.ok) throw new Error("lists");
        if (cancelled) return;
        const rows: SmsList[] = data.lists ?? [];
        setLists(rows);
        setListId((prev) => prev || rows[0]?.id || "");
        if (rows.length === 0) setLoading(false);
      } catch {
        if (!cancelled) { setLoadError(true); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [authedFetch, retryNonce]);

  const loadDesk = useCallback(async () => {
    if (!listId) return;
    setLoading(true);
    setLoadError(false);
    try {
      const [statusRes, subsRes, campsRes] = await Promise.all([
        authedFetch("/api/email-list/sms/status"),
        authedFetch(`/api/email-list/lists/${listId}/sms-subscribers`),
        authedFetch(`/api/email-list/lists/${listId}/sms-campaigns`),
      ]);
      const status = await statusRes.json();
      const subs = await subsRes.json();
      const camps = await campsRes.json();
      if (!subsRes.ok || !campsRes.ok) throw new Error("desk");
      setConfigured(Boolean(status.configured));
      setSubscribers(subs.subscribers ?? []);
      setCampaigns(camps.campaigns ?? []);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [authedFetch, listId]);

  useEffect(() => { void loadDesk(); }, [loadDesk, retryNonce]);

  const activeCount = subscribers.filter((s) => !s.optedOutAt).length;
  const optedOutCount = subscribers.length - activeCount;
  const activeList = lists.find((l) => l.id === listId);

  async function addSubscriber() {
    if (!listId || !phone.trim() || !consent || adding) return;
    setAdding(true);
    setAddError(null);
    setAddNote(null);
    try {
      const res = await authedFetch(`/api/email-list/lists/${listId}/sms-subscribers`, {
        method: "POST",
        body: JSON.stringify({ phone: phone.trim(), name: name.trim(), consent: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, t("smsDesk.addError")));
      setPhone("");
      setName("");
      setConsent(false);
      setAddNote(data.rejoined ? t("smsDesk.rejoinedNote") : t("smsDesk.addedNote"));
      await loadDesk();
    } catch (err) {
      setAddError(plainErrorText(err, t("smsDesk.addError")));
    } finally {
      setAdding(false);
    }
  }

  async function optOut(sub: SmsSubscriber) {
    try {
      const res = await authedFetch(`/api/email-list/lists/${listId}/sms-subscribers/${sub.id}/opt-out`, { method: "POST" });
      if (!res.ok) throw new Error("optout");
      await loadDesk();
    } catch {
      setAddError(t("smsDesk.addError"));
    }
  }

  async function saveDraft() {
    if (!listId || !draftBody.trim() || saving) return;
    setSaving(true);
    setSendNote(null);
    try {
      const res = await authedFetch(`/api/email-list/lists/${listId}/sms-campaigns`, {
        method: "POST",
        body: JSON.stringify({ body: draftBody.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, t("smsDesk.addError")));
      setDraftBody("");
      await loadDesk();
    } catch (err) {
      setSendNote(plainErrorText(err, t("smsDesk.addError")));
    } finally {
      setSaving(false);
    }
  }

  async function sendCampaign(campaign: SmsCampaign) {
    if (!configured || sendingId) return;
    setSendingId(campaign.id);
    setSendNote(null);
    try {
      const res = await authedFetch(`/api/email-list/lists/${listId}/sms-campaigns/${campaign.id}/send`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, t("smsDesk.addError")));
      await loadDesk();
    } catch (err) {
      setSendNote(plainErrorText(err, t("smsDesk.addError")));
    } finally {
      setSendingId(null);
    }
  }

  return (
    <div className="mt-8 space-y-6">
      <div className={cardClass}>
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <MessageSquare className="h-5 w-5 text-primary" />{t("smsDesk.title")}
        </h2>
        <p className="mt-1 text-sm text-white/55">{t("smsDesk.subtitle")}</p>
        {!configured && (
          <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">{t("smsDesk.notConfiguredTitle")}</span>{" "}
              {t("smsDesk.notConfiguredBody")}
            </span>
          </div>
        )}
        {configured && <p className="mt-3 text-sm text-emerald-300">{t("smsDesk.activeNote")}</p>}
        {lists.length > 1 && (
          <label className="mt-4 block text-sm">
            <span className="mb-1 block text-white/60">{t("smsDesk.listLabel")}</span>
            <select className={inputClass} value={listId} onChange={(e) => setListId(e.target.value)}>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
      ) : loadError ? (
        <div className={`${cardClass} text-center`}>
          <p className="font-semibold">{t("smsDesk.loadError")}</p>
          <button
            className="mt-4 rounded-xl bg-gradient-to-r from-primary to-amber-500 px-4 py-2.5 text-sm font-semibold text-black"
            onClick={() => setRetryNonce((n) => n + 1)}
          >
            {t("smsDesk.retryButton")}
          </button>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className={cardClass}>
              <p className="text-2xl font-black">{subscribers.length}</p>
              <p className="text-sm text-white/55">{t("smsDesk.phoneCount")}</p>
            </div>
            <div className={cardClass}>
              <p className="text-2xl font-black">{activeCount}</p>
              <p className="text-sm text-white/55">{t("smsDesk.activeCount")}</p>
            </div>
            <div className={cardClass}>
              <p className="text-2xl font-black">{optedOutCount}</p>
              <p className="text-sm text-white/55">{t("smsDesk.optedOutCount")}</p>
            </div>
          </div>

          <div className={cardClass}>
            <h3 className="font-bold">{t("smsDesk.addTitle")}</h3>
            <p className="mt-1 text-sm text-white/50">
              {t("smsDesk.consentCopyNote", { listName: activeList?.name ?? "" })}
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="mb-1 block text-white/60">{t("smsDesk.phoneLabel")}</span>
                <input className={inputClass} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t("smsDesk.phonePlaceholder")} aria-label={t("smsDesk.phonePlaceholder")} inputMode="tel" />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-white/60">{t("smsDesk.nameLabel")}</span>
                <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("smsDesk.namePlaceholder")} aria-label={t("smsDesk.namePlaceholder")} />
              </label>
            </div>
            <label className="mt-3 flex items-start gap-2 text-sm text-white/70">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" />
              <span>{t("smsDesk.consentLabel")}</span>
            </label>
            {addError && <p className="mt-3 text-sm text-red-300">{addError}</p>}
            {addNote && <p className="mt-3 text-sm text-emerald-300">{addNote}</p>}
            <button
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-primary to-amber-500 px-4 py-2.5 text-sm font-semibold text-black disabled:opacity-40"
              onClick={() => void addSubscriber()}
              disabled={!phone.trim() || !consent || adding}
            >
              {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {adding ? t("smsDesk.addingButton") : t("smsDesk.addButton")}
            </button>
          </div>

          <div className={cardClass}>
            <h3 className="font-bold">{t("smsDesk.subscribersTitle")}</h3>
            {subscribers.length === 0 ? (
              <p className="mt-2 text-sm text-white/50">{t("smsDesk.emptySubscribers")}</p>
            ) : (
              <ul className="mt-3 divide-y divide-white/5">
                {subscribers.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span>
                      <span className="font-medium">{s.phone}</span>
                      {s.name ? <span className="text-white/50"> · {s.name}</span> : null}
                    </span>
                    {s.optedOutAt ? (
                      <span className="rounded-full border border-red-400/30 bg-red-500/10 px-2.5 py-1 text-xs text-red-200">{t("smsDesk.optedOutBadge")}</span>
                    ) : (
                      <button className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-white/60 hover:text-white" onClick={() => void optOut(s)}>
                        {t("smsDesk.optOutButton")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={cardClass}>
            <h3 className="font-bold">{t("smsDesk.composeTitle")}</h3>
            <label className="mt-3 block text-sm">
              <span className="mb-1 block text-white/60">{t("smsDesk.bodyLabel")}</span>
              <textarea className={inputClass} rows={4} maxLength={1600} value={draftBody} onChange={(e) => setDraftBody(e.target.value)} placeholder={t("smsDesk.bodyPlaceholder")} aria-label={t("smsDesk.bodyPlaceholder")} />
            </label>
            <p className="mt-1 text-right text-xs text-white/50">{t("smsDesk.charCount", { count: draftBody.length })}</p>
            {sendNote && <p className="mt-2 text-sm text-amber-200">{sendNote}</p>}
            <button
              className="mt-3 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-primary to-amber-500 px-4 py-2.5 text-sm font-semibold text-black disabled:opacity-40"
              onClick={() => void saveDraft()}
              disabled={!draftBody.trim() || saving}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {saving ? t("smsDesk.savingButton") : t("smsDesk.saveDraftButton")}
            </button>
          </div>

          <div className={cardClass}>
            <h3 className="font-bold">{t("smsDesk.campaignsTitle")}</h3>
            {campaigns.length === 0 ? (
              <p className="mt-2 text-sm text-white/50">{t("smsDesk.emptyCampaigns")}</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {campaigns.map((c) => (
                  <li key={c.id} className={`rounded-xl border p-4 text-sm ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/40"}`}>
                    <p className="whitespace-pre-wrap">{c.body}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <span className="rounded-full border border-white/15 px-2.5 py-1 text-xs text-white/70">
                        {c.status === "sent" ? t("smsDesk.sentBadge") : c.status === "failed" ? t("smsDesk.failedBadge") : t("smsDesk.draftBadge")}
                      </span>
                      {c.status === "draft" || c.status === "failed" ? (
                        <button
                          className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-primary to-amber-500 px-3 py-1.5 text-xs font-semibold text-black disabled:opacity-40"
                          onClick={() => void sendCampaign(c)}
                          disabled={!configured || sendingId === c.id}
                        >
                          {sendingId === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                          {t("smsDesk.sendButton")}
                        </button>
                      ) : null}
                      {!configured && (c.status === "draft" || c.status === "failed") && (
                        <span className="text-xs text-white/50">{t("smsDesk.sendDisabledNote")}</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
