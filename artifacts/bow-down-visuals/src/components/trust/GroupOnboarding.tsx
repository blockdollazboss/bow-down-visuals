import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "react-i18next";

/* #7 Group onboarding + roles: join questions set by admins, requests
   reviewed with the answers in view, and the role ladder
   (owner > admin > moderator > member) enforced by the API — this
   panel only shows the controls your rung actually has. */
export function GroupOnboarding({ slug, members }: { slug: string; members: Array<{ user_id: string; role: string; assignable_roles?: string[] }> }) {
  const { t } = useTranslation();
  const { getAccessToken, user } = useAuth();
  const [myRole, setMyRole] = useState<string | null>(null);
  const [can, setCan] = useState<any>(null);
  const [questions, setQuestions] = useState<any[]>([]);
  const [draft, setDraft] = useState("");
  const [requests, setRequests] = useState<any[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  /* Failure and empty are separate states: a failed load must never
     dress up as "this group takes direct joins" or "nobody is
     waiting" — those claims only print after a load actually landed. */
  const [loadError, setLoadError] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const call = useCallback(async (method: string, path: string, body?: unknown) => {
    const token = await getAccessToken();
    const res = await fetch(path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(apiErrorMessage(j, t("liveShopping.errGeneric")));
    return j as any;
  }, [getAccessToken]);

  const load = useCallback(async () => {
    try {
      const q = await call("GET", `/api/groups/${slug}/join-questions`);
      setQuestions(q.questions ?? []);
      if (user) {
        const r = await call("GET", `/api/groups/${slug}/my-role`);
        setMyRole(r.role); setCan(r.can);
        if (r.can?.reviewJoinRequests) {
          const queue = await call("GET", `/api/groups/${slug}/join-requests`);
          setRequests(queue.requests ?? []);
        }
      }
      setLoadError(false);
      setLoaded(true);
    } catch {
      setLoadError(true);
    }
  }, [call, slug, user]);
  useEffect(() => { void load(); }, [load]);

  const card = "rounded-2xl border border-white/10 bg-white/[0.03] p-5";
  const input = "w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm text-white";
  const ghost = "rounded-lg border border-white/20 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50";

  return (
    <section className={card}>
      <h3 className="text-base font-black text-white">{t("groupOnboarding.joining_roles")}</h3>
      <p className="mt-1 text-sm text-white/60">
        {t("groupOnboarding.roles_run_owner_admin_moderator_member_and")}
        {myRole ? <> {t("groupOnboarding.your_role_here")} <strong className="text-white">{myRole}</strong>.</> : null}
      </p>
      {msg && <p className="mt-2 text-sm text-emerald-400">{msg}</p>}

      {loadError && (
        <div className="mt-3">
          <p className="text-sm text-red-300">{t("groupOnboarding.this_panel_couldn_t_load_just_now_your_role")}</p>
          <button type="button" className={ghost + " mt-2"} onClick={() => void load()}>{t("common.retry")}</button>
        </div>
      )}

      {!myRole && user && questions.length > 0 && (
        <div className="mt-4 grid gap-3">
          <p className="text-sm text-white/80">{t("groupOnboarding.this_group_asks_a_few_questions_before_you")}</p>
          {questions.map((q) => (
            <label key={q.id} className="grid gap-1 text-sm text-white/80">{q.question}
              <input className={input} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
            </label>
          ))}
          <button type="button" className={ghost} onClick={async () => {
            try { await call("POST", `/api/groups/${slug}/join-requests`, { answers: questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? "" })) }); setMsg(t("groupOnboarding.request_sent_the_admins_have_your_answers")); }
            catch (e) { setMsg(plainErrorText(e, t("groupOnboarding.could_not_send_your_request"))); }
          }}>{t("groupOnboarding.request_to_join")}</button>
        </div>
      )}
      {loaded && !loadError && !myRole && user && questions.length === 0 && <p className="mt-3 text-sm text-white/60">{t("groupOnboarding.this_group_takes_direct_joins_use_the_join")}</p>}

      {can?.setJoinQuestions && (
        <div className="mt-4 border-t border-white/10 pt-4">
          <p className="text-sm font-bold text-white">Join questions (admins &amp; owner)</p>
          <p className="text-xs text-white/50">{t("groupOnboarding.one_question_per_line_up_to_five_saving")}</p>
          <textarea aria-label={t("groupOnboarding.why_do_you_want_in_nwhat_do_you_make")} className={input + " mt-2"} rows={3} defaultValue={questions.map((q) => q.question).join("\n")} onChange={(e) => setDraft(e.target.value)} placeholder={"Why do you want in?\nWhat do you make?"} />
          <button type="button" className={ghost + " mt-2"} onClick={async () => {
            try { const qs = (draft || questions.map((q) => q.question).join("\n")).split("\n").map((x) => x.trim()).filter(Boolean); await call("PUT", `/api/groups/${slug}/join-questions`, { questions: qs }); setMsg(t("groupOnboarding.join_questions_saved")); void load(); }
            catch (e) { setMsg(plainErrorText(e, t("groupOnboarding.could_not_save_questions"))); }
          }}>{t("groupOnboarding.save_questions")}</button>
        </div>
      )}

      {can?.reviewJoinRequests && (
        <div className="mt-4 border-t border-white/10 pt-4">
          <p className="text-sm font-bold text-white">Join requests ({requests.length})</p>
          {loaded && requests.length === 0 && <p className="mt-1 text-sm text-white/60">{t("groupOnboarding.nobody_is_waiting_right_now")}</p>}
          {requests.map((r) => (
            <div key={r.id} className="mt-2 rounded-xl border border-white/10 p-3 text-sm text-white/80">
              {(r.answers ?? []).map((a: any, i: number) => <p key={i}><strong className="text-white">{a.question}</strong> — {a.answer}</p>)}
              <div className="mt-2 flex gap-2">
                <button type="button" className={ghost} onClick={async () => { await call("POST", `/api/groups/${slug}/join-requests/${r.id}/review`, { decision: "approve" }); setMsg("Approved — they're in."); void load(); }}>{t("community.approve")}</button>
                <button type="button" className={ghost} onClick={async () => { await call("POST", `/api/groups/${slug}/join-requests/${r.id}/review`, { decision: "deny" }); setMsg("Request denied."); void load(); }}>{t("qrLogin.deny")}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {can?.setMemberRole && members.length > 0 && (
        <div className="mt-4 border-t border-white/10 pt-4">
          <p className="text-sm font-bold text-white">{t("groupOnboarding.member_roles")}</p>
          {members.filter((m) => m.user_id !== user?.id).map((m) => (
            <div key={m.user_id} className="mt-1.5 flex items-center gap-2 text-sm text-white/80">
              <span className="flex-1">{m.user_id.slice(0, 8)}… — {m.role === "mod" ? "moderator" : m.role}</span>
              {/* Only the role changes the API's ladder will actually
                  honour for THIS viewer on THIS member ride along in
                  assignable_roles (computed server-side) — the panel
                  never offers a change that can only 403 (the owner's
                  row and peers-or-above carry none). The current role
                  itself is filtered out as a no-op. */}
              {(m.assignable_roles ?? []).filter((r) => r !== (m.role === "mod" ? "moderator" : m.role)).map((r) => (
                <button key={r} type="button" className={ghost} onClick={async () => {
                  try { await call("PATCH", `/api/groups/${slug}/members/${m.user_id}/role`, { role: r }); setMsg(`Role set to ${r}. Reload the page to see it everywhere.`); }
                  catch (e) { setMsg(plainErrorText(e, t("groupOnboarding.your_rung_can_t_make_that_change"))); }
                }}>{t("groupOnboarding.make")} {r}</button>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
