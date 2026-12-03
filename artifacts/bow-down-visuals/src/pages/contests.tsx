import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { usePageTitle } from "@/hooks/use-page-title";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import {
  Trophy, Loader2, AlertTriangle, ArrowLeft, Sparkles, Plus,
  Users, CheckCircle2, Dices, Image as ImageIcon, Download,
  ShieldCheck, Copy, Crown,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { getCreditCost } from "@/lib/credit-costs";
import { OutOfCredits } from "@/components/OutOfCredits";
import ContestHubWidget from "@/components/challenges/ContestHubWidget";
import OpenVerseDesk from "@/components/songs/OpenVerseDesk";
import RemixKingSection from "@/components/remix-king/RemixKingSection";
import ShareMenu from "@/components/ShareMenu";
import { useHubProject } from "@/lib/hub-project";
import {
  ENTRY_METHOD_CATALOG,
  shortSeed,
  formatDrawnAt,
  statusLabel,
} from "@/lib/contests";

/* ─── Fan Contests ──────────────────────────────────────────────────────
   Creators run giveaways: prize, rules, entry methods (follow / comment /
   share / purchase), an entry-tracking dashboard, a provably-fair winner
   draw (seeded random + audit log anyone can verify), and an AI
   winner-announcement graphic.

   Money model: contests are FREE to run — building, tracking entries,
   verifying, and drawing the winner are pure interface. Only the AI
   announcement graphic charges (1 credit). */

interface ContestSummary {
  id: string;
  title: string;
  prize: string;
  description: string;
  rules: string;
  entryMethods: string[];
  startsAt: string | null;
  endsAt: string | null;
  status: string;
  winnerEntryId: string | null;
  drawAudit: DrawAudit | null;
  announcementImageUrl: string | null;
  entryCount: number;
  createdAt: string;
}

interface ContestEntry {
  id: string;
  handle: string;
  email: string | null;
  entry_method: string;
  is_verified: boolean;
  created_at: string;
}

interface DrawAudit {
  algorithm?: string;
  seed?: string;
  entryCount?: number;
  entryIds?: string[];
  winnerEntryId?: string;
  winnerIndex?: number;
  drawnAt?: string;
  drawnBy?: string;
}

type View = { name: "list" } | { name: "detail"; id: string };

const STATUS_STYLES: Record<string, string> = {
  draft: "border-white/15 bg-white/5 text-white/60",
  active: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  ended: "border-primary/30 bg-primary/10 text-primary",
};

export default function Contests() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  usePageTitle(t("nav.contests"), t("contests.run_fan_contests_and_giveaways_with_entry"));
  const { user, getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { addAsset } = useHubProject();
  const [view, setView] = useState<View>({ name: "list" });
  const [contests, setContests] = useState<ContestSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The shared error banner alone was a half-fix: a failed list load
  // still rendered the genuine "no contests yet" empty state below it.
  const [listLoadError, setListLoadError] = useState(false);

  /* ── Builder form state ── */
  const [showBuilder, setShowBuilder] = useState(false);
  const [title, setTitle] = useState("");
  const [prize, setPrize] = useState("");
  const [description, setDescription] = useState("");
  const [rules, setRules] = useState("");
  const [methods, setMethods] = useState<Set<string>>(new Set(["follow", "comment"]));
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [creating, setCreating] = useState(false);

  /* ── Detail state ── */
  const [detail, setDetail] = useState<ContestSummary | null>(null);
  const [entries, setEntries] = useState<ContestEntry[]>([]);
  const [stats, setStats] = useState<{ total: number; verified: number; byMethod: Record<string, number> } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  /* ── Add-entry form ── */
  const [entryHandle, setEntryHandle] = useState("");
  const [entryMethod, setEntryMethod] = useState("follow");
  const [addingEntry, setAddingEntry] = useState(false);

  /* ── Draw + announce ── */
  const [drawing, setDrawing] = useState(false);
  const [winner, setWinner] = useState<ContestEntry | null>(null);
  const [announcing, setAnnouncing] = useState(false);
  const [announceUrl, setAnnounceUrl] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [copied, setCopied] = useState(false);

  async function loadContests() {
    setLoading(true);
    setError(null);
    setListLoadError(false);
    try {
      const res = await fetch("/api/contests");
      if (!res.ok) throw new Error(t("contests.could_not_load_contests"));
      const data = (await res.json()) as { contests?: ContestSummary[] };
      setContests(data.contests ?? []);
    } catch (e) {
      setListLoadError(true);
      setError(plainErrorText(e, t("contests.could_not_load_contests")));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (user) loadContests();
    else setLoading(false);
  }, [user]);

  async function loadDetail(id: string) {
    setDetailLoading(true);
    setError(null);
    setWinner(null);
    try {
      const res = await fetch(`/api/contests/${id}`);
      if (!res.ok) throw new Error(t("contests.could_not_load_contest"));
      const data = (await res.json()) as {
        contest?: ContestSummary;
        entries?: ContestEntry[];
        stats?: { total: number; verified: number; byMethod: Record<string, number> };
      };
      setDetail(data.contest ?? null);
      setEntries(data.entries ?? []);
      setStats(data.stats ?? null);
      setEntryMethod(data.contest?.entryMethods?.[0] ?? "follow");
      setAnnounceUrl(data.contest?.announcementImageUrl ?? null);
    } catch (e) {
      setError(plainErrorText(e, t("contests.could_not_load_contest")));
    } finally {
      setDetailLoading(false);
    }
  }

  function openDetail(id: string) {
    setView({ name: "detail", id });
    loadDetail(id);
  }

  function backToList() {
    setView({ name: "list" });
    setDetail(null);
    loadContests();
  }

  function toggleMethod(key: string) {
    setMethods((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function createContest() {
    if (!title.trim() || !prize.trim() || methods.size === 0 || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/contests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          prize: prize.trim(),
          description: description.trim(),
          rules: rules.trim(),
          entryMethods: [...methods],
          startsAt: startsAt || null,
          endsAt: endsAt || null,
          status: "active",
        }),
      });
      const data = (await res.json()) as { contest?: ContestSummary; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("contests.could_not_create_contest")));
      setShowBuilder(false);
      setTitle("");
      setPrize("");
      setDescription("");
      setRules("");
      setStartsAt("");
      setEndsAt("");
      openDetail(data.contest!.id);
    } catch (e) {
      setError(plainErrorText(e, t("contests.could_not_create_contest")));
    } finally {
      setCreating(false);
    }
  }

  async function addEntry() {
    if (!detail || !entryHandle.trim() || addingEntry) return;
    setAddingEntry(true);
    setError(null);
    try {
      const res = await fetch(`/api/contests/${detail.id}/entries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: entryHandle.trim(), entryMethod }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("contests.could_not_add_entry")));
      setEntryHandle("");
      loadDetail(detail.id);
    } catch (e) {
      setError(plainErrorText(e, t("contests.could_not_add_entry")));
    } finally {
      setAddingEntry(false);
    }
  }

  async function toggleVerify(entry: ContestEntry) {
    if (!detail) return;
    try {
      const res = await fetch(`/api/contests/${detail.id}/entries/${entry.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isVerified: !entry.is_verified }),
      });
      if (!res.ok) throw new Error(t("contests.could_not_update_entry"));
      setEntries((prev) =>
        prev.map((e) => (e.id === entry.id ? { ...e, is_verified: !e.is_verified } : e)),
      );
      setStats((s) =>
        s ? { ...s, verified: s.verified + (entry.is_verified ? -1 : 1) } : s,
      );
    } catch (e) {
      setError(plainErrorText(e, t("contests.could_not_update_entry")));
    }
  }

  async function drawWinner() {
    if (!detail || drawing) return;
    if (!window.confirm(t("contests.draw_the_winner_now_this_ends_the_contest"))) return;
    setDrawing(true);
    setError(null);
    try {
      const res = await fetch(`/api/contests/${detail.id}/draw`, { method: "POST" });
      const data = (await res.json()) as {
        winner?: ContestEntry;
        contest?: ContestSummary;
        error?: string;
      };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("contests.could_not_draw_winner")));
      setWinner(data.winner ?? null);
      loadDetail(detail.id);
    } catch (e) {
      setError(plainErrorText(e, t("contests.could_not_draw_winner")));
    } finally {
      setDrawing(false);
    }
  }

  async function generateAnnouncement() {
    if (!detail || announcing) return;
    setAnnouncing(true);
    setError(null);
    setOutOfCredits(false);
    try {
      /* A4-13: paid call (100 VB) — rides the CreditConfirm dialog.
         The registry key is the :id route, which getCreditCost cannot
         match against a real URL, so the registry price rides as
         overrideCost (the :id-route pattern, cf. artist-vault). */
      const announcePrice = getCreditCost("/api/contests/:id/announce");
      const res = await confirmedFetch(`/api/contests/${detail.id}/announce`, {
        method: "POST",
        overrideCost: announcePrice?.cost,
        overrideFeature: announcePrice?.feature,
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json()) as { url?: string; error?: string };
      if (res.status === 402) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok) throw new Error(apiErrorMessage(data, t("contests.could_not_generate_announcement")));
      setAnnounceUrl(data.url ?? null);
      /* The winner graphic flows into the hub project — announce it anywhere. */
      if (data.url) {
        try { addAsset({ kind: "image", url: data.url, label: `Contest winner — ${winner?.handle || detail.title}`, detail: t("contests.winner_announcement") }); } catch { /* non-fatal */ }
      }
    } catch (e) {
      setError(plainErrorText(e, t("contests.could_not_generate_announcement")));
    } finally {
      setAnnouncing(false);
    }
  }

  function copySeed() {
    const seed = detail?.drawAudit?.seed;
    if (!seed) return;
    void navigator.clipboard.writeText(seed).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="mx-auto max-w-5xl px-4 py-10">
        <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-white/50 hover:text-white/70 mb-6">
          <ArrowLeft className="h-4 w-4" />{t("contests.back")}</Link>

        <div className="flex items-center gap-3 mb-2">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Trophy className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-2xl font-black">{t("contests.fan_contests")}</h1>
            <p className="text-sm text-white/50">{t("contests.giveaways_with_provably_fair_win")}</p>
          </div>
          <Link href="/winners" className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold text-white/70 transition hover:border-primary/40 hover:text-primary">
            <Crown className="h-4 w-4" />{t("contests.winnersCircle", { defaultValue: "Winners' Circle" })}
          </Link>
        </div>

        <div className={`mt-4 flex items-start gap-2.5 rounded-xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <Sparkles className="h-4 w-4 text-primary/70 shrink-0 mt-0.5" />
          <p className="text-xs text-white/55 leading-relaxed">{t("contests.run_giveaways_with_entry_trackin")}<span className="text-white/80 font-semibold">{t("contests.verifiable_random_draw")}</span>{t("contests.the_seed_entry_list_and_algorith")}</p>
        </div>

        {outOfCredits && (
          <div className="mt-4"><OutOfCredits /></div>
        )}

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-sm text-red-200/80">{error}</p>
          </div>
        )}

        {!user && (
          <div className="mt-8">
            <ContestHubWidget />
            <RemixKingSection />
          </div>
        )}

        {!user ? (
          <div className={`mt-8 rounded-2xl border p-8 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <p className="text-white/60">{t("contests.sign_in_to_run_contests_for_your")}</p>
            <Link href="/login" className="mt-4 inline-block rounded-xl bg-primary px-6 py-2.5 text-sm font-bold text-black hover:brightness-110">{t("contests.sign_in")}</Link>
          </div>
        ) : view.name === "list" ? (
          <>
            {/* the platform's Weekly Challenge — a neighbour, not the same
                system: it lives above your own fan contests. */}
            <div className="mt-8">
              <ContestHubWidget />
            </div>
            {/* Open Verse (#176) — the contest-format desk docks here too
                (PROMOTE side of the song's surfaces); the same desk lives
                on /songs. Submissions and the winner pick happen in-desk. */}
            <div className="mt-6">
              <OpenVerseDesk />
            </div>
            {/* Remix the King (#152): the monthly house event docks here,
                inside Contests — never a standalone page. */}
            <RemixKingSection />
            <div className="mt-6 flex items-center justify-between">
              <h2 className="text-lg font-bold">{t("contests.your_contests")}</h2>
              <button aria-expanded={showBuilder}
                onClick={() => setShowBuilder((s) => !s)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-black hover:brightness-110"
              >
                <Plus className="h-4 w-4" />{t("contests.new_contest")}</button>
            </div>

            {showBuilder && (
              <div className={`mt-4 rounded-2xl border p-6 space-y-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="ct-title" className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("contests.contest_title")}</label>
                    <input
                      id="ct-title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value.slice(0, 120))}
                      placeholder={t("contests.e_g_gold_chain_giveaway")}
                      maxLength={120}
                      className="mt-2 w-full rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-3 text-white placeholder:text-white/50 outline-none focus:border-primary/60"
                    />
                  </div>
                  <div>
                    <label htmlFor="ct-prize" className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("contests.prize")}</label>
                    <input
                      id="ct-prize"
                      value={prize}
                      onChange={(e) => setPrize(e.target.value.slice(0, 200))}
                      placeholder={t("contests.e_g_24k_gold_chain_shoutout")}
                      maxLength={200}
                      className="mt-2 w-full rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-3 text-white placeholder:text-white/50 outline-none focus:border-primary/60"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="ct-desc" className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("contests.description")}</label>
                  <textarea
                    id="ct-desc"
                    value={description}
                    onChange={(e) => setDescription(e.target.value.slice(0, 2000))}
                    placeholder={t("contests.what_is_this_giveaway_about")}
                    rows={2}
                    className="mt-2 w-full rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-3 text-white placeholder:text-white/50 outline-none focus:border-primary/60"
                  />
                </div>
                <div>
                  <label htmlFor="ct-rules" className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("contests.rules")}</label>
                  <textarea
                    id="ct-rules"
                    value={rules}
                    onChange={(e) => setRules(e.target.value.slice(0, 4000))}
                    placeholder={t("contests.eligibility_deadlines_how_the_wi")}
                    rows={2}
                    className="mt-2 w-full rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-3 text-white placeholder:text-white/50 outline-none focus:border-primary/60"
                  />
                </div>
                <div>
                  <p className="text-xs font-bold text-white/50 uppercase tracking-wider mb-2">{t("contests.entry_methods")}</p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {ENTRY_METHOD_CATALOG.map((m) => (
                      <button
                        key={m.key}
                        onClick={() => toggleMethod(m.key)}
                        className={`rounded-xl border px-3 py-2.5 text-left transition ${
                          methods.has(m.key)
                            ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                            : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] hover:border-primary/40"
                        }`}
                      >
                        <p className="text-sm font-bold">{m.label}</p>
                        <p className="text-[11px] text-white/50">{m.blurb}</p>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="ct-start" className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("contests.starts_optional")}</label>
                    <input
                      id="ct-start"
                      type="datetime-local"
                      value={startsAt}
                      onChange={(e) => setStartsAt(e.target.value)}
                      className="mt-2 w-full rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-3 text-white outline-none focus:border-primary/60"
                    />
                  </div>
                  <div>
                    <label htmlFor="ct-end" className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("contests.ends_optional")}</label>
                    <input
                      id="ct-end"
                      type="datetime-local"
                      value={endsAt}
                      onChange={(e) => setEndsAt(e.target.value)}
                      className="mt-2 w-full rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-3 text-white outline-none focus:border-primary/60"
                    />
                  </div>
                </div>
                <button
                  onClick={createContest}
                  disabled={creating || !title.trim() || !prize.trim() || methods.size === 0}
                  className={`inline-flex items-center gap-2 rounded-xl px-6 py-2.5 text-sm font-bold transition disabled:cursor-not-allowed ${(!title.trim() || !prize.trim() || methods.size === 0) && !creating ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-primary text-black hover:brightness-110"}`}
                >
                  {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trophy className="h-4 w-4" />}
                  {t("contests.launch_contest_free")}
                </button>
              </div>
            )}

            {loading ? (
              <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
            ) : listLoadError ? (
              <div className={`mt-8 rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <AlertTriangle className="h-8 w-8 text-primary/70 mx-auto mb-3" />
                <p className="text-white/60">{t("contests.couldn_t_load_your_contests_that_s_a_failed")}</p>
                <button type="button" onClick={() => void loadContests()} className="mt-4 rounded-xl bg-primary px-6 py-2.5 text-sm font-bold text-black hover:brightness-110">{t("shop.retryLoad")}</button>
              </div>
            ) : contests.length === 0 ? (
              <div className={`mt-8 rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <Trophy className="h-8 w-8 text-primary/50 mx-auto mb-3" />
                <p className="text-white/60">{t("contests.no_contests_yet_launch_your_firs")}</p>
              </div>
            ) : (
              <div className="mt-4 grid sm:grid-cols-2 gap-4">
                {contests.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => openDetail(c.id)}
                    className={`rounded-2xl border p-5 text-left hover:border-primary/40 transition ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-bold">{c.title}</h3>
                      <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${STATUS_STYLES[c.status] ?? STATUS_STYLES.draft}`}>
                        {statusLabel(c.status)}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-primary/90">🏆 {c.prize}</p>
                    <div className="mt-3 flex items-center gap-4 text-xs text-white/50">
                      <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" /> {c.entryCount} {t("contests.entries")}</span>
                      <span>{c.entryMethods.length} {t("contests.entry_methods_2")}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          /* ── Detail view ── */
          <div className="mt-6">
            <button onClick={backToList} className="inline-flex items-center gap-1.5 text-sm text-white/50 hover:text-white/70 mb-4">
              <ArrowLeft className="h-4 w-4" />{t("contests.all_contests")}</button>
            {detailLoading || !detail ? (
              <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
            ) : (
              <div className="space-y-6">
                <div className={`rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-xl font-black">{detail.title}</h2>
                      <p className="mt-1 text-primary font-semibold">🏆 {detail.prize}</p>
                      {detail.description && <p className="mt-2 text-sm text-white/60">{detail.description}</p>}
                    </div>
                    <span className={`shrink-0 rounded-full border px-3 py-1 text-xs font-bold ${STATUS_STYLES[detail.status] ?? STATUS_STYLES.draft}`}>
                      {statusLabel(detail.status)}
                    </span>
                  </div>
                  {detail.rules && (
                    <div className="mt-4 rounded-xl bg-black/40 border border-white/[0.06] p-4">
                      <p className="text-xs font-bold text-white/50 uppercase tracking-wider mb-1">{t("contests.rules")}</p>
                      <p className="text-sm text-white/65 whitespace-pre-wrap">{detail.rules}</p>
                    </div>
                  )}
                  {stats && (
                    <div className="mt-4 grid grid-cols-3 gap-3">
                      <div className="rounded-xl border border-white/[0.08] p-3 text-center">
                        <p className="text-xl font-black text-primary">{stats.total}</p>
                        <p className="text-[11px] text-white/50">{t("contests.total_entries")}</p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] p-3 text-center">
                        <p className="text-xl font-black text-emerald-400">{stats.verified}</p>
                        <p className="text-[11px] text-white/50">{t("contests.verified")}</p>
                      </div>
                      <div className="rounded-xl border border-white/[0.08] p-3 text-center">
                        <p className="text-xl font-black">{detail.entryMethods.length}</p>
                        <p className="text-[11px] text-white/50">{t("contests.entry_methods")}</p>
                      </div>
                    </div>
                  )}
                  {stats && Object.keys(stats.byMethod).length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {Object.entries(stats.byMethod).map(([m, n]) => (
                        <span key={m} className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-xs text-white/60">
                          {ENTRY_METHOD_CATALOG.find((c) => c.key === m)?.label ?? m}: <b className="text-white/85">{n}</b>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* ── Entries ── */}
                {detail.status !== "ended" && (
                  <div className={`rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <h3 className="font-bold mb-1">{t("contests.track_entries")}</h3>
                    <p className="text-xs text-white/50 mb-4">{t("contests.log_entries_as_they_come_in_veri")}</p>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input aria-label={t("contests.handle_or_email")}
                        value={entryHandle}
                        onChange={(e) => setEntryHandle(e.target.value.slice(0, 80))}
                        placeholder={t("contests.handle_or_email")}
                        maxLength={80}
                        className="flex-1 rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-2.5 text-white placeholder:text-white/50 outline-none focus:border-primary/60"
                      />
                      <select aria-label={t("worldRemainder.taiEntryMethodAria")}
                        value={entryMethod}
                        onChange={(e) => setEntryMethod(e.target.value)}
                        className="rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-2.5 text-white outline-none focus:border-primary/60"
                      >
                        {detail.entryMethods.map((m) => (
                          <option key={m} value={m} className="bg-black">
                            {ENTRY_METHOD_CATALOG.find((c) => c.key === m)?.label ?? m}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={addEntry}
                        disabled={addingEntry || !entryHandle.trim()}
                        className="rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-black hover:brightness-110 disabled:opacity-40"
                      >
                        {addingEntry ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add entry"}
                      </button>
                    </div>
                    {entries.length > 0 && (
                      <div className="mt-4 divide-y divide-white/[0.06]">
                        {entries.map((e) => (
                          <div key={e.id} className="flex items-center gap-3 py-2.5">
                            <span className="text-sm font-semibold flex-1 truncate">{e.handle}</span>
                            <span className="text-[11px] text-white/50 rounded-full border border-white/10 px-2 py-0.5">
                              {ENTRY_METHOD_CATALOG.find((c) => c.key === e.entry_method)?.label ?? e.entry_method}
                            </span>
                            <button
                              onClick={() => toggleVerify(e)}
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                                e.is_verified
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                  : "border-white/15 text-white/50 hover:border-white/30"
                              }`}
                              title={e.is_verified ? t("contests.verified_click_to_unverify") : t("contests.click_to_verify_fraud_check_passed")}
                            >
                              <ShieldCheck className="h-3 w-3" />
                              {e.is_verified ? t("contests.verified") : t("worldRemainder.taiVerifyButton")}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* ── Winner / audit ── */}
                <div className="rounded-2xl border border-primary/20 bg-primary/[0.04] p-6">
                  <h3 className="font-bold flex items-center gap-2"><Dices className="h-4 w-4 text-primary" />{t("contests.winner_draw")}</h3>
                  {detail.winnerEntryId ? (
                    <div className="mt-3 space-y-4">
                      <div className="flex items-center gap-2 text-emerald-300">
                        <CheckCircle2 className="h-5 w-5" />
                        <p className="font-bold">
                          {t("contests.winner")} {winner?.handle ?? entries.find((e) => e.id === detail.winnerEntryId)?.handle ?? "—"}
                        </p>
                      </div>
                      {detail.drawAudit && (
                        <div className="rounded-xl bg-black/40 border border-white/[0.06] p-4 space-y-2">
                          <p className="text-xs font-bold text-white/50 uppercase tracking-wider">{t("contests.provably_fair_audit_log")}</p>
                          <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
                            <p className="text-white/50">{t("contests.algorithm")}<span className="text-white/85 font-mono">{detail.drawAudit.algorithm ?? "—"}</span></p>
                            <p className="text-white/50">{t("contests.entries_in_draw")}<span className="text-white/85 font-bold">{detail.drawAudit.entryCount ?? "—"}</span></p>
                            <p className="text-white/50">{t("contests.winner_index")}<span className="text-white/85 font-bold">{detail.drawAudit.winnerIndex ?? "—"}</span></p>
                            <p className="text-white/50">{t("contests.drawn")}<span className="text-white/85">{formatDrawnAt(detail.drawAudit.drawnAt)}</span></p>
                          </div>
                          <div className="flex items-center gap-2 pt-1">
                            <p className="text-xs text-white/50">{t("contests.seed")}<span className="font-mono text-white/85">{shortSeed(detail.drawAudit.seed)}</span></p>
                            <button
                              onClick={copySeed}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 text-[11px] text-white/60 hover:border-white/30"
                            >
                              <Copy className="h-3 w-3" /> {copied ? "Copied!" : "Copy full seed"}
                            </button>
                          </div>
                          <p className="text-[11px] text-white/50 leading-relaxed">{t("contests.anyone_can_verify_sort_the_entry")}</p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="mt-3">
                      <p className="text-sm text-white/55 mb-3">{t("contests.draws_only_from")}<b className="text-white/80">{t("contests.verified_2")}</b>{t("contests.entries_the_draw_is_seeded_and_l")}</p>
                      <button
                        onClick={drawWinner}
                        disabled={drawing || (stats?.verified ?? 0) === 0}
                        className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-black hover:brightness-110 disabled:opacity-40"
                      >
                        {drawing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Dices className="h-4 w-4" />}
                        {t("contests.draw_winner_free")}
                      </button>
                      {(stats?.verified ?? 0) === 0 && (
                        <p className="mt-2 text-xs text-white/50">{t("contests.verify_at_least_one_entry_first")}</p>
                      )}
                    </div>
                  )}
                </div>

                {/* ── Announcement graphic ── */}
                {detail.winnerEntryId && (
                  <div className={`rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <h3 className="font-bold flex items-center gap-2"><ImageIcon className="h-4 w-4 text-primary" />{t("contests.winner_announcement")}</h3>
                    <p className="text-xs text-white/50 mt-1 mb-4">{t("contests.ai_generated_gold_black_announce")}</p>
                    {announceUrl ? (
                      <div>
                        <img src={announceUrl} alt={t("contests.winner_announcement")} className="rounded-xl w-full max-w-md border border-white/10" />
                        <div className="mt-3 flex flex-wrap gap-2">
                          <a
                            href={announceUrl}
                            download={`contest-winner-${detail.id}.png`}
                            target="_blank"
                            rel="noopener"
                            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold text-white/70 hover:border-white/30"
                          >
                            <Download className="h-4 w-4" />{t("contests.download")}</a>
                          <div data-testid="btn-contest-announce-share">
                            <ShareMenu
                              getToken={getAccessToken}
                              shareUrl={announceUrl}
                              text={`${t("contests.winner_announced")}${winner?.handle ? `: @${winner.handle}` : ""}${t("contests.via_bow_down_visuals")}`}
                              contentType="image"
                              contentId={detail.id}
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={generateAnnouncement}
                        disabled={announcing}
                        className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-black hover:brightness-110 disabled:opacity-40"
                      >
                        {announcing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                        {t("contests.generate_graphic_1_visual_buc")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

    </div>
  );
}
