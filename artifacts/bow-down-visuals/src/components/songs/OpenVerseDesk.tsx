import { apiErrorMessage } from "../../lib/api-error";
import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Crown, Loader2, Mic2, RefreshCw, Send, Trophy, Undo2, XCircle } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";

/* ─── Open Verse desk (#176) ─────────────────────────────────────────────
   Docked inside the song's own surfaces — Songs (CREATE) and Contests
   (PROMOTE) — never a standalone page. A creator posts one of their
   songs with an open verse slot; other creators submit verses in-app;
   the song's creator picks the winner onto the track.

   SPLIT TERMS UP FRONT: the terms ride the existing publishing-splits
   rail, are set by the song's creator at post time, and are shown on
   every post BEFORE anyone submits — the money step is stated at the
   door. Picking a winner records the split exactly once.
   Money: TEST MODE, Visual Bucs only, never cash; posting and
   submitting are free. Nothing is picked or posted automatically —
   only the song's creator picks the winner. */

import { useTranslation } from "react-i18next";
import {
  postStateLabel,
  splitPreview,
  type OpenVersePostDto,
  type OpenVerseSplitTerm,
  type OpenVerseSubmissionDto,
} from "./open-verse-desk-helpers";

export type { OpenVersePostDto, OpenVerseSplitTerm, OpenVerseSubmissionDto } from "./open-verse-desk-helpers";
export { postStateLabel, splitPreview } from "./open-verse-desk-helpers";

interface MySong {
  id: string;
  title: string;
  audio_url: string;
}


function SplitTermsBlock({ terms }: { terms: OpenVerseSplitTerm[] }) {
  const { t: translate } = useTranslation();
  return (
    <div className="rounded-lg border border-white/10 bg-black/30 px-3 py-2" data-testid="open-verse-split-terms">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-white/50">{translate("wave9.openVerseDesk.splitTermsHeading")}</p>
      <div className="mt-1 space-y-0.5">
        {terms.map((t) => (
          <p key={t.role} className="flex items-center justify-between text-sm">
            <span className="text-white/70">{t.name}</span>
            <span className="font-bold text-amber-200">{t.sharePct}%</span>
          </p>
        ))}
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-white/50">{translate("wave9.openVerseDesk.termsNote")}</p>
    </div>
  );
}

export default function OpenVerseDesk() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const [posts, setPosts] = useState<OpenVersePostDto[]>([]);
  const [ready, setReady] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [mySongs, setMySongs] = useState<MySong[]>([]);
  const [songId, setSongId] = useState("");
  const [winnerShare, setWinnerShare] = useState("25");
  const [brief, setBrief] = useState("");
  const [slotLabel, setSlotLabel] = useState("");
  const [closesAt, setClosesAt] = useState("");

  const [detailId, setDetailId] = useState<string | null>(null);
  const [submissions, setSubmissions] = useState<OpenVerseSubmissionDto[]>([]);
  const [ledger, setLedger] = useState<{ winner_share_pct: number; idempotency_key: string } | null>(null);

  const [audioUrl, setAudioUrl] = useState("");
  const [lyrics, setLyrics] = useState("");
  const [note, setNote] = useState("");

  const cardCls = isLight
    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
    : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]";
  const inputCls =
    "w-full rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm text-white placeholder:text-white/50 outline-none focus:border-white/25";

  const authHeaders = useCallback(async () => {
    const token = await getAccessToken();
    return {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }, [getAccessToken]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const [openRes, mineRes, songsRes] = await Promise.all([
        fetch("/api/open-verse/open", { headers }),
        fetch("/api/open-verse/mine", { headers }),
        fetch("/api/songs", { headers }),
      ]);
      /* A non-ok read is a FAILED load, not an empty desk: without
         this check a 500 parsed as {} and the desk rendered "No open
         verses yet" with ready stamped true from the ?? defaults. */
      if (!openRes.ok || !mineRes.ok || !songsRes.ok) throw new Error("open verse load failed");
      const openBody = (await openRes.json().catch(() => ({}))) as { posts?: OpenVersePostDto[]; open_verse_ready?: boolean };
      const mineBody = (await mineRes.json().catch(() => ({}))) as { posts?: OpenVersePostDto[]; open_verse_ready?: boolean };
      const byId = new Map<string, OpenVersePostDto>();
      for (const p of openBody.posts ?? []) byId.set(p.id, p);
      for (const p of mineBody.posts ?? []) byId.set(p.id, { ...(byId.get(p.id) ?? {}), ...p } as OpenVersePostDto);
      setPosts([...byId.values()]);
      setReady((openBody.open_verse_ready ?? true) && (mineBody.open_verse_ready ?? true));
      const songsBody = (await songsRes.json().catch(() => ({}))) as { songs?: MySong[] } | MySong[];
      const list = Array.isArray(songsBody) ? songsBody : (songsBody.songs ?? []);
      setMySongs(list);
      setSongId((cur) => cur || list[0]?.id || "");
    } catch {
      setError(t("wave9.openVerseDesk.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    if (user) void load();
    else setLoading(false);
  }, [user, load]);

  const previewTerms = useMemo(() => splitPreview(Number(winnerShare)), [winnerShare]);

  async function call(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const res = await fetch(path, {
      method: "POST",
      headers: await authHeaders(),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(apiErrorMessage(data, t("wave9.openVerseDesk.callFailed")));
    }
    return data;
  }

  async function createPost() {
    if (!songId) return setError(t("wave9.openVerseDesk.pickSongFirst"));
    setBusy("create");
    setError(null);
    try {
      await call("/api/open-verse", {
        song_kind: "song",
        song_id: songId,
        brief,
        slot_label: slotLabel,
        winner_share_pct: Number(winnerShare),
        closes_at: closesAt ? new Date(closesAt).toISOString() : null,
      });
      setBrief("");
      setSlotLabel("");
      setClosesAt("");
      setNotice(t("wave9.openVerseDesk.postLive"));
      await load();
    } catch (err) {
      setError(plainErrorText(err, t("wave9.openVerseDesk.postFailed")));
    } finally {
      setBusy(null);
    }
  }

  async function loadDetail(postId: string) {
    try {
      const res = await fetch(`/api/open-verse/${postId}`, { headers: await authHeaders() });
      const body = (await res.json().catch(() => ({}))) as {
        submissions?: OpenVerseSubmissionDto[];
        split_ledger?: { winner_share_pct: number; idempotency_key: string } | null;
      };
      setSubmissions(body.submissions ?? []);
      setLedger(body.split_ledger ?? null);
    } catch {
      setError(t("wave9.openVerseDesk.detailFailed"));
    }
  }

  async function openDetail(post: OpenVersePostDto) {
    if (detailId === post.id) {
      setDetailId(null);
      return;
    }
    setDetailId(post.id);
    setSubmissions([]);
    setLedger(null);
    await loadDetail(post.id);
  }

  async function submitVerse(post: OpenVersePostDto) {
    setBusy(`submit-${post.id}`);
    setError(null);
    try {
      await call(`/api/open-verse/${post.id}/submit`, { audio_url: audioUrl, lyrics: lyrics || null, note: note || null });
      setAudioUrl("");
      setLyrics("");
      setNote("");
      setNotice(t("wave9.openVerseDesk.verseSubmitted", { song: post.song_title, pct: post.winner_share_pct }));
      await load();
    } catch (err) {
      setError(plainErrorText(err, t("wave9.openVerseDesk.submitFailed")));
    } finally {
      setBusy(null);
    }
  }

  async function ownerAction(post: OpenVersePostDto, action: "close" | "cancel" | "withdraw" | "pick", submissionId?: string) {
    setBusy(`${action}-${post.id}`);
    setError(null);
    try {
      if (action === "withdraw") await call(`/api/open-verse/${post.id}/withdraw`);
      else if (action === "close") await call(`/api/open-verse/${post.id}/close`);
      else if (action === "cancel") await call(`/api/open-verse/${post.id}/cancel`);
      if (action === "pick" && submissionId) {
        const data = await call(`/api/open-verse/${post.id}/pick-winner`, { submission_id: submissionId });
        setLedger((data.split_ledger as { winner_share_pct: number; idempotency_key: string }) ?? null);
        setNotice(t("wave9.openVerseDesk.winnerPicked"));
      }
      await load();
      if (detailId === post.id) void loadDetail(post.id);
    } catch (err) {
      setError(plainErrorText(err, t("wave9.openVerseDesk.actionFailed")));
    } finally {
      setBusy(null);
    }
  }

  if (!user) return null;

  return (
    <section aria-label={t("wave9.openVerseDesk.title")} className={`rounded-2xl border p-5 ${cardCls}`} data-testid="open-verse-desk">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-black">
            <Mic2 className="h-5 w-5 text-primary" /> {t("wave9.openVerseDesk.title")}
          </h2>
          <p className="mt-1 text-sm text-white/55">
            {t("wave9.openVerseDesk.blurb")}
          </p>
          <p className="mt-1 text-xs text-white/50">{t("wave9.openVerseDesk.moneyNote")}</p>
        </div>
        <button
          onClick={() => void load()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-xs text-white/60 hover:text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" /> {t("wave9.openVerseDesk.refresh")}
        </button>
      </div>

      {!ready && (
        <p className="mt-4 rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm text-white/60">
          {t("wave9.openVerseDesk.notSwitchedOn")}
        </p>
      )}
      {error && <p role="alert" className="mt-4 text-sm text-red-400">{error}</p>}
      {notice && <p className="mt-4 text-sm text-emerald-300">{notice}</p>}

      {/* Post my song with an open verse slot */}
      <div className="mt-5 rounded-xl border border-white/10 bg-black/20 p-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("wave9.openVerseDesk.postHeading")}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs text-white/50">{t("wave9.openVerseDesk.yourSong")}</span>
            <select value={songId} onChange={(e) => setSongId(e.target.value)} className={inputCls} aria-label={t("wave9.openVerseDesk.yourSong")}>
              {mySongs.length === 0 && <option value="">{t("wave9.openVerseDesk.noSongs")}</option>}
              {mySongs.map((s) => (
                <option key={s.id} value={s.id}>{s.title}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-white/50">{t("wave9.openVerseDesk.winnerShareLabel")}</span>
            <input
              type="number" min={1} max={99} step="0.01" value={winnerShare}
              onChange={(e) => setWinnerShare(e.target.value)} className={inputCls} aria-label={t("wave9.openVerseDesk.winnerShareAria")}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-white/50">{t("wave9.openVerseDesk.slotLabel")}</span>
            <input value={slotLabel} onChange={(e) => setSlotLabel(e.target.value)} placeholder={t("wave9.openVerseDesk.slotPlaceholder")} className={inputCls} aria-label={t("wave9.openVerseDesk.slotLabel")} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-white/50">{t("wave9.openVerseDesk.closesLabel")}</span>
            <input type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} className={inputCls} aria-label={t("wave9.openVerseDesk.closesAria")} />
          </label>
        </div>
        <label className="mt-3 block">
          <span className="mb-1 block text-xs text-white/50">{t("wave9.openVerseDesk.briefLabel")}</span>
          <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={2} placeholder={t("wave9.openVerseDesk.briefPlaceholder")} className={inputCls} aria-label={t("wave9.openVerseDesk.briefAria")} />
        </label>
        <div className="mt-3">
          <SplitTermsBlock terms={previewTerms} />
        </div>
        <button
          onClick={() => void createPost()}
          disabled={busy === "create" || !ready}
          className="mt-3 inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-black hover:brightness-110 disabled:opacity-50"
        >
          {busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic2 className="h-4 w-4" />}
          {t("wave9.openVerseDesk.postButton")}
        </button>
      </div>

      {/* Open posts */}
      <div className="mt-5 space-y-3">
        {loading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-white/50" /></div>
        ) : posts.length === 0 && !error ? (
          <p className="py-6 text-center text-sm text-white/50">{t("wave9.openVerseDesk.noPosts")}</p>
        ) : (
          posts.map((post) => (
            <article key={post.id} className="rounded-xl border border-white/10 bg-black/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold">
                  {post.song_title} <span className="ml-1 rounded-full border border-amber-400/30 px-2 py-0.5 text-[11px] font-semibold text-amber-200">{post.slot_label}</span>
                </p>
                <p className="text-xs text-white/50">{postStateLabel(post)}</p>
              </div>
              {post.brief && <p className="mt-1 text-sm text-white/60">{post.brief}</p>}
              <p className="mt-1 text-xs text-white/50">
                {(post.submission_count ?? 0) === 1 ? t("wave9.openVerseDesk.versesInOne", { count: post.submission_count ?? 0 }) : t("wave9.openVerseDesk.versesInMany", { count: post.submission_count ?? 0 })}
                {post.closes_at ? t("wave9.openVerseDesk.closesOn", { date: new Date(post.closes_at).toLocaleString() }) : ""}
                {post.is_winner ? t("wave9.openVerseDesk.yourVerseWon") : ""}
              </p>
              <div className="mt-3">
                <SplitTermsBlock terms={post.split_terms} />
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={() => void openDetail(post)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70 hover:text-white"
                >
                  <Trophy className="h-3.5 w-3.5" /> {detailId === post.id ? t("wave9.openVerseDesk.hideVerses") : t("wave9.openVerseDesk.viewVerses")}
                </button>
                {post.viewer_actions.includes("close") && (
                  <button onClick={() => void ownerAction(post, "close")} disabled={busy === `close-${post.id}`} className="rounded-full border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70 hover:text-white disabled:opacity-50">
                    {t("wave9.openVerseDesk.closeSubmissions")}
                  </button>
                )}
                {post.viewer_actions.includes("cancel") && (
                  <button onClick={() => void ownerAction(post, "cancel")} disabled={busy === `cancel-${post.id}`} className="inline-flex items-center gap-1 rounded-full border border-red-400/30 px-3 py-1.5 text-xs font-semibold text-red-300 hover:text-red-200 disabled:opacity-50">
                    <XCircle className="h-3.5 w-3.5" /> {t("wave9.openVerseDesk.cancelPost")}
                  </button>
                )}
                {post.viewer_actions.includes("withdraw") && (
                  <button onClick={() => void ownerAction(post, "withdraw")} disabled={busy === `withdraw-${post.id}`} className="inline-flex items-center gap-1 rounded-full border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70 hover:text-white disabled:opacity-50">
                    <Undo2 className="h-3.5 w-3.5" /> {t("wave9.openVerseDesk.withdrawVerse")}
                  </button>
                )}
              </div>

              {post.my_submission_status && post.my_submission_status !== "withdrawn" && (
                <p className="mt-2 text-xs text-white/50">{t("wave9.openVerseDesk.yourVerse", { status: post.my_submission_status === "winner" ? t("wave9.openVerseDesk.pickedStatus") : post.my_submission_status })}</p>
              )}

              {/* Submit a verse — terms above are shown BEFORE this form. */}
              {post.viewer_actions.includes("submit") && (
                <div className="mt-3 rounded-lg border border-white/10 bg-black/30 p-3">
                  <p className="text-xs font-semibold text-white/60">{t("wave9.openVerseDesk.submitHeading")}</p>
                  <div className="mt-2 grid gap-2">
                    <select value={audioUrl} onChange={(e) => setAudioUrl(e.target.value)} className={inputCls} aria-label={t("wave9.openVerseDesk.verseAudioAria")}>
                      <option value="">{t("wave9.openVerseDesk.verseAudioOption")}</option>
                      {mySongs.filter((s) => s.audio_url).map((s) => (
                        <option key={s.id} value={s.audio_url}>{s.title}</option>
                      ))}
                    </select>
                    <input value={audioUrl} onChange={(e) => setAudioUrl(e.target.value)} placeholder={t("wave9.openVerseDesk.pasteLinkPlaceholder")} className={inputCls} aria-label={t("wave9.openVerseDesk.verseAudioLinkAria")} />
                    <textarea value={lyrics} onChange={(e) => setLyrics(e.target.value)} rows={2} placeholder={t("wave9.openVerseDesk.lyricsPlaceholder")} className={inputCls} aria-label={t("wave9.openVerseDesk.lyricsAria")} />
                    <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("wave9.openVerseDesk.notePlaceholder")} className={inputCls} aria-label={t("wave9.openVerseDesk.noteAria")} />
                  </div>
                  <button
                    onClick={() => void submitVerse(post)}
                    disabled={busy === `submit-${post.id}` || !audioUrl}
                    className="mt-2 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-black hover:brightness-110 disabled:opacity-50"
                  >
                    {busy === `submit-${post.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    {t("wave9.openVerseDesk.submitButton")}
                  </button>
                </div>
              )}

              {detailId === post.id && (
                <div className="mt-3 space-y-2">
                  {ledger && (
                    <p className="rounded-lg border border-emerald-400/25 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-200">
                      {t("wave9.openVerseDesk.ledgerNote", { pct: ledger.winner_share_pct, key: ledger.idempotency_key })}
                    </p>
                  )}
                  {submissions.length === 0 ? (
                    <p className="text-xs text-white/50">{t("wave9.openVerseDesk.noVerses")}</p>
                  ) : (
                    submissions.map((s) => (
                      <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-3 py-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold">
                            {s.submitter_name} {s.status === "winner" && <Crown className="inline h-4 w-4 text-amber-300" />}
                            <span className="ml-2 text-xs font-normal text-white/50">{s.status}</span>
                          </p>
                          {s.note && <p className="truncate text-xs text-white/50">{s.note}</p>}
                          {s.audio_url && (
                            <a href={s.audio_url} target="_blank" rel="noreferrer" className="text-xs text-amber-200 underline">{t("wave9.openVerseDesk.listenVerse")}</a>
                          )}
                        </div>
                        {post.is_owner && post.viewer_actions.includes("pick_winner") && s.status === "submitted" && (
                          <button
                            onClick={() => void ownerAction(post, "pick", s.id)}
                            disabled={busy === `pick-${post.id}`}
                            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-bold text-black hover:brightness-110 disabled:opacity-50"
                          >
                            <Crown className="h-3.5 w-3.5" /> {t("wave9.openVerseDesk.pickWinner")}
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </article>
          ))
        )}
      </div>
    </section>
  );
}
