import { useEffect, useMemo, useState } from "react";
import { Link, useRoute, useLocation } from "wouter";
import { loginPathWithNext } from "@/lib/auth-next";
import {
  Trophy, Loader2, ArrowLeft, Plus, BadgeDollarSign, Users, Eye,
  ThumbsUp, Crown, Timer, Flame, ChevronRight,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { usePageTitle } from "@/hooks/use-page-title";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { formatBucs, formatBucsShort } from "@/lib/visual-bucs";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

/* ─── Challenge page — /challenge/:slug ────────────────────────────────────
   Hero, entry grid, join flow. The prize/earning angle leads — guide them to
   the money: prize pool in Visual Bucs, lifecycle countdown, community
   voting, winners' circle. The loop: compete → share entry for votes →
   winner fame → new users. */

type Lifecycle = "upcoming" | "live" | "judging" | "winners";

interface Prize { place: number; prize_credits: number; description: string }

interface ChallengeEntry {
  id: string; title: string; video_url: string; thumbnail_url: string | null;
  view_count: number; like_count: number; vote_count: number; viewer_voted: boolean;
  entered_at: string;
  creator: { id: string; slug: string; display_name: string; avatar_url: string | null };
}

interface ChallengeData {
  challenge: {
    id: string; slug: string; title: string; description: string; hashtag: string;
    cover_url: string | null; prize_text: string; entry_count: number; total_views: number;
    status: Lifecycle; starts_at: string | null; ends_at: string | null;
    judging_ends_at: string | null; prize_pool_credits: number;
    prizes: Prize[]; winners_announced: boolean;
  };
  entries: ChallengeEntry[];
}

interface TrendingChallenge {
  slug: string; title: string; hashtag: string; entry_count: number;
  prize_text: string; effective_status?: Lifecycle; prize_pool_credits?: number;
}

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function pad(n: number): string { return String(n).padStart(2, "0"); }

/** Live countdown ticking every second. Returns null when the target passes. */
function useCountdown(target: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!target) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [target]);
  if (!target) return null;
  const ms = new Date(target).getTime() - now;
  if (ms <= 0) return null;
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor(ms / 3_600_000) % 24;
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1_000) % 60;
  return d > 0 ? `${d}d ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export default function ChallengePage() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const [, params] = useRoute("/challenge/:slug");
  const slug = params?.slug ?? "";
  const [, navigate] = useLocation();
  /* The guest door carries the way back to this challenge —
     public-surface truth, stack1000 R1. */
  const signInDoor = loginPathWithNext(`/challenge/${slug}`);
  const { user, getAccessToken } = useAuth();
  const { toast } = useToast();
  const [data, setData] = useState<ChallengeData | null>(null);
  const [loading, setLoading] = useState(true);
  /* Stack-28 #29 / A3-F7: 404-only → not-found; anything else is a
     load error with retry. */
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [more, setMore] = useState<TrendingChallenge[]>([]);
  const [sort, setSort] = useState<"votes" | "views">("votes");
  const [votingId, setVotingId] = useState<string | null>(null);

  const challenge = data?.challenge ?? null;
  const countdownTarget = challenge
    ? challenge.status === "upcoming" ? challenge.starts_at
      : challenge.status === "live" ? challenge.ends_at
      : challenge.status === "judging" ? challenge.judging_ends_at
      : null
    : null;
  const countdown = useCountdown(countdownTarget);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    (async () => {
      try {
        const res = await fetch(`/api/challenges/${encodeURIComponent(slug)}`);
        if (res.status === 404) { if (!cancelled) setData(null); return; }
        if (!res.ok) { if (!cancelled) setLoadError(true); return; }
        const json = (await res.json()) as ChallengeData;
        if (!cancelled) setData(json);
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
      try {
        const t = await fetch("/api/challenges/trending?limit=6");
        if (t.ok) {
          const j = await t.json();
          if (!cancelled) setMore((j.challenges ?? []).filter((c: TrendingChallenge) => c.slug !== slug));
        }
      } catch { /* optional */ }
    })();
    return () => { cancelled = true; };
  }, [slug, retryNonce]);

  usePageTitle(
    challenge ? `${challenge.title} — Challenge` : t("publish.challengeAria"),
    challenge ? `Join the "${challenge.title}" challenge (#${challenge.hashtag}) on Bow Down Visuals — vote for entries, win Visual Bucs prizes.` : t("challenge.a_creator_challenge_on_bow_down_visuals"),
  );

  const entries = useMemo(() => {
    const list = [...(data?.entries ?? [])];
    list.sort((a, b) => sort === "votes" ? b.vote_count - a.vote_count : b.view_count - a.view_count);
    return list;
  }, [data, sort]);

  const vote = async (videoId: string) => {
    if (!user) { navigate(signInDoor); return; }
    if (votingId) return;
    setVotingId(videoId);
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/challenges/${encodeURIComponent(slug)}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ video_id: videoId }),
      });
      const j = await res.json();
      if (!res.ok) {
        toast({ title: t("challenge.vote_didn_t_land"), description: j.error ?? t("goLive.tryAgain") });
        return;
      }
      setData((prev) => prev && {
        ...prev,
        entries: prev.entries.map((e) => e.id === videoId
          ? { ...e, vote_count: j.vote_count ?? e.vote_count, viewer_voted: !!j.voted }
          : e),
      });
      if (j.voted) toast({ title: t("challenge.vote_counted"), description: t("challenge.share_the_entry_to_rally_more_votes") });
    } catch {
      toast({ title: t("challenge.vote_didn_t_land"), description: t("challenge.check_your_connection_and_try_again") });
    } finally {
      setVotingId(null);
    }
  };

  if (loading) {
    return <div className={`flex h-[calc(100dvh-4rem)] items-center justify-center`}><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }
  if (loadError) {
    return (
      <div className={`flex h-[calc(100dvh-4rem)] flex-col items-center justify-center gap-4 px-6 text-center`} data-testid="challenge-load-error">
        <Trophy className={`h-12 w-12 ${isLight ? "text-[#C9A84C]" : "text-white/50"}`} />
        <h1 className={`text-xl font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("challenge.this_challenge_couldn_t_load")}</h1>
        <p className={isLight ? "text-[#6B5B36]" : "text-white/50"}>{t("challenge.something_went_wrong_on_our_end_it_may")}</p>
        <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="rounded-full bg-primary px-6 py-2.5 font-bold text-black">{t("shop.retryLoad")}</button>
      </div>
    );
  }
  if (!data || !challenge) {
    return (
      <div className={`flex h-[calc(100dvh-4rem)] flex-col items-center justify-center gap-4 px-6 text-center`}>
        <Trophy className={`h-12 w-12 ${isLight ? "text-[#C9A84C]" : "text-white/50"}`} />
        <h1 className={`text-xl font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("challenge.no_challenge_by_that_name")}</h1>
        <p className={isLight ? "text-[#6B5B36]" : "text-white/50"}>{t("challenge.start_it_yourself_the_crown_s_empty")}</p>
        <Link href="/shorts" className="rounded-full bg-primary px-6 py-2.5 font-bold text-black">{t("hashtag.back_to_shorts")}</Link>
      </div>
    );
  }

  const joinHref = user
    ? `/publish?type=video&category=video&challenge=${encodeURIComponent(challenge.slug)}&description=${encodeURIComponent(`#${challenge.hashtag} — ${challenge.title}\n`)}`
    : signInDoor;
  const canVote = challenge.status === "live" || challenge.status === "judging";

  return (
    <div className={`min-h-[calc(100dvh-4rem)] px-4 py-6 md:px-8`}>
      <Link href="/shorts" className={`py-3 -mt-3 mb-3 inline-flex items-center gap-2 text-sm hover:text-primary ${isLight ? "text-[#8A7A56]" : "text-white/60"}`}>
        <ArrowLeft className="h-4 w-4" /> {t("hashtag.back_to_shorts")}
      </Link>

      {/* lifecycle banner */}
      <LifecycleBanner status={challenge.status} countdown={countdown} slug={challenge.slug} />

      {/* hero — money angle leads */}
      <div className="relative mb-8 overflow-hidden rounded-2xl border border-primary/25">
        {challenge.cover_url && (
          <img src={challenge.cover_url} alt={challenge.title} className="h-56 w-full object-cover md:h-72" />
        )}
        <div {...(challenge.cover_url ? { "data-dark-lock": true } : {})} className={challenge.cover_url ? "absolute inset-0 bg-gradient-to-t from-black via-black/70 to-black/20" : isLight ? "bg-[linear-gradient(135deg,#FCF7EA,#F4E7C3_55%,#EDDCAC)]" : "bg-gradient-to-br from-zinc-950 to-zinc-900"}>
          <div className="flex h-full flex-col justify-end p-6">
            <p className="text-xs font-bold uppercase tracking-widest text-primary">#{challenge.hashtag}</p>
            <h1 className={`mt-1 text-3xl font-black md:text-4xl ${!challenge.cover_url && isLight ? "text-[#2A1E07]" : "text-white"}`}>{challenge.title}</h1>
            {challenge.description && <p className={`mt-2 max-w-2xl text-sm ${!challenge.cover_url && isLight ? "text-[#6B5B36]" : "text-white/70"}`}>{challenge.description}</p>}
            <div className={`mt-3 flex flex-wrap items-center gap-4 text-sm ${!challenge.cover_url && isLight ? "text-[#6B5B36]" : "text-white/60"}`}>
              <span className="inline-flex items-center gap-1.5"><Users className="h-4 w-4 text-primary" /> {fmt(challenge.entry_count)} {t("contests.entries")}</span>
              <span className="inline-flex items-center gap-1.5"><Eye className="h-4 w-4 text-primary" /> {fmt(challenge.total_views)} {t("analyticsHub.views")}</span>
            </div>
            {/* prize pool — shown upfront, in Visual Bucs */}
            {challenge.prizes.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/50 bg-primary/10 px-4 py-1.5 text-sm font-black text-primary">
                  <Trophy className="h-4 w-4" /> {formatBucs(challenge.prize_pool_credits)} {t("challenge.prize_pool")}
                </span>
                {challenge.prizes.slice(0, 3).map((p) => (
                  <span key={p.place} className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold ${!challenge.cover_url && isLight ? "bg-[#C9A84C]/15 text-[#7A5A12]" : "bg-white/5 text-white/80"}`}>
                    {p.place === 1 ? "🥇" : p.place === 2 ? "🥈" : "🥉"} {formatBucsShort(p.prize_credits)} {t("logoMaker.vb")}
                  </span>
                ))}
              </div>
            ) : challenge.prize_text ? (
              <p className="mt-3 inline-flex w-fit items-center gap-2 rounded-full border border-primary/50 bg-primary/10 px-4 py-1.5 text-sm font-bold text-primary">
                <Trophy className="h-4 w-4" /> {t("challenge.prize")} {challenge.prize_text}
              </p>
            ) : (
              <p className={`mt-3 inline-flex w-fit items-center gap-2 rounded-full border px-4 py-1.5 text-sm ${!challenge.cover_url && isLight ? "border-[#C9A84C]/40 bg-[#C9A84C]/10 text-[#6B5B36]" : "border-white/15 bg-white/5 text-white/60"}`}>
                <BadgeDollarSign className="h-4 w-4 text-primary" /> {t("challenge.no_prize_posted_win_the_clout_keep_the_crown")}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* join flow — the creation loop */}
      <div className={`mb-8 flex flex-col items-start gap-3 rounded-2xl border p-5 md:flex-row md:items-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
        <div className="flex-1">
          <h2 className={`text-lg font-black ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("challenge.run_the_challenge_keep_the_bag")}</h2>
          <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
            {t("challenge.post_your_entry_with")} <span className="font-bold text-primary">#{challenge.hashtag}</span> {t("challenge.and_it_lands_here_automatically")}
            {canVote && ` ${t("challenge.rally_votes_the_community_crown_decides_the")}`}
            {challenge.prize_pool_credits > 0 && ` ${formatBucs(challenge.prize_pool_credits)} on the line, paid straight to winners.`}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Link href="/winners"
            className={`flex items-center gap-2 rounded-full border px-6 py-3 font-bold ${isLight ? "border-[#C9A84C]/50 text-[#7A5A12] hover:bg-[#C9A84C]/10" : "border-white/15 text-white/70 hover:border-primary/40 hover:text-white"}`}>
            <Trophy className="h-5 w-5" /> {t("nav.winnersCircle")}
          </Link>
          {challenge.winners_announced && (
            <Link href={`/challenge/${challenge.slug}/winners`}
              className="flex items-center gap-2 rounded-full border border-primary/50 px-6 py-3 font-bold text-primary hover:bg-primary/10">
              <Crown className="h-5 w-5" /> {t("challenge.winners")}
            </Link>
          )}
          {challenge.status !== "winners" ? (
            <Link href={joinHref}
              className="flex items-center gap-2 rounded-full bg-primary px-6 py-3 font-bold text-black hover:brightness-110">
              <Plus className="h-5 w-5" /> {t("challenge.join_challenge")}
            </Link>
          ) : (
            <Link href="/shorts"
              className="flex items-center gap-2 rounded-full bg-primary px-6 py-3 font-bold text-black hover:brightness-110">
              <Flame className="h-5 w-5" /> {t("challenge.find_the_next_one_text")}
            </Link>
          )}
        </div>
      </div>

      {/* entry grid — vote for the crown */}
      <section className="mb-10">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className={`text-lg font-black ${isLight ? "text-[#2A1E07]" : "text-white"}`}>Entries ({fmt(data.entries.length)})</h2>
          <div className="ml-auto flex rounded-full bg-white/5 p-1 text-xs font-bold">
            <button onClick={() => setSort("votes")}
              className={cn("rounded-full px-3 py-1.5", sort === "votes" ? "bg-primary text-black" : "text-white/60 hover:text-white")}>
              {t("challenge.top_voted")}
            </button>
            <button onClick={() => setSort("views")}
              className={cn("rounded-full px-3 py-1.5", sort === "views" ? "bg-primary text-black" : "text-white/60 hover:text-white")}>
              {t("challenge.most_viewed")}
            </button>
          </div>
        </div>
        {entries.length === 0 ? (
          <div className={`rounded-2xl border border-dashed p-10 text-center ${isLight ? "border-[#C9A84C]/40" : "border-white/15"}`}>
            <p className={isLight ? "text-[#6B5B36]" : "text-white/50"}>{t("challenge.no_entries_yet_first_one_in_sets_the_bar")}</p>
            <Link href={joinHref} className="mt-4 inline-block rounded-full bg-primary px-6 py-2.5 font-bold text-black">
              {t("challenge.be_the_first_entry")}
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
            {entries.map((e, i) => (
              <div key={e.id} className="group relative">
                <Link href={`/shorts?start=${e.id}`}>
                  <div className="relative aspect-[9/16] overflow-hidden rounded-xl bg-zinc-900">
                    {sort === "votes" && i < 3 && canVote && (
                      <span className="absolute left-2 top-2 z-10 rounded-full bg-black/70 px-2 py-0.5 text-xs font-black text-primary">
                        {i === 0 ? "🥇" : i === 1 ? "🥈" : "🥉"} #{i + 1}
                      </span>
                    )}
                    {e.thumbnail_url
                      ? <img src={e.thumbnail_url} alt={e.title} className="h-full w-full object-cover transition group-hover:scale-105" loading="lazy" />
                      : <div className="flex h-full w-full items-center justify-center"><Trophy className="h-8 w-8 text-white/50" /></div>}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-2 pt-6">
                      <p className="truncate text-xs font-bold text-white">{e.title}</p>
                      <Link href={`/artist/${e.creator.slug}`} onClick={(ev) => ev.stopPropagation()}
                        className="text-[11px] text-primary hover:underline">@{e.creator.display_name}</Link>
                      <p className="text-[11px] text-white/50">{fmt(e.view_count)} views · {fmt(e.vote_count)} {t("communityGrants.votesLabel")}</p>
                    </div>
                  </div>
                </Link>
                {/* vote button — the competitive engine */}
                <button
                  onClick={() => vote(e.id)}
                  disabled={!canVote || votingId === e.id}
                  title={canVote ? (e.viewer_voted ? t("challenge.remove_your_vote") : t("challenge.vote_for_this_entry")) : t("challenge.voting_is_closed")}
                  className={cn(
                    "absolute bottom-2 right-2 z-10 flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[11px] font-black backdrop-blur transition",
                    e.viewer_voted
                      ? "bg-primary text-black"
                      : "bg-black/60 text-white hover:bg-primary hover:text-black",
                    !canVote && "cursor-not-allowed opacity-40",
                  )}
                >
                  {votingId === e.id
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <ThumbsUp className={cn("h-3.5 w-3.5", e.viewer_voted && "fill-black")} />}
                  {fmt(e.vote_count)}
                </button>
              </div>
            ))}
          </div>
        )}
        {canVote && (
          <p className={`mt-3 text-xs ${isLight ? "text-[#8A7A56]" : "text-white/50"}`}>{t("challenge.one_vote_per_entry_no_voting_your_own_your")}</p>
        )}
      </section>

      {/* more challenges — the loop never dead-ends */}
      {more.length > 0 && (
        <section>
          <h2 className={`mb-3 text-lg font-black ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("challenge.more_challenges_running")}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {more.map((c) => (
              <Link key={c.slug} href={`/challenge/${c.slug}`}
                className={`rounded-xl border p-4 hover:border-primary/40 ${isLight ? "border-[#C9A84C]/30 bg-[#FBF6E9]" : "border-white/10 bg-zinc-950"}`}>
                <p className={`font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{c.title}</p>
                <p className="text-xs text-primary">#{c.hashtag} · {fmt(c.entry_count)} {t("contests.entries")}</p>
                {(c.prize_pool_credits ?? 0) > 0 ? (
                  <p className="mt-1 text-xs font-bold text-primary">🏆 {formatBucs(c.prize_pool_credits!)} {t("challenge.prize_pool")}</p>
                ) : c.prize_text ? (
                  <p className={`mt-1 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/60"}`}>🏆 {c.prize_text}</p>
                ) : null}
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* creator contests — the neighbouring system: run your own */}
      <section className="mt-8">
        <Link href="/contests"
          className={`flex items-center justify-between gap-3 rounded-xl border border-dashed p-4 transition hover:border-primary/50 ${isLight ? "border-[#C9A84C]/40 bg-[#FBF6E9]" : "border-white/15 bg-zinc-950"}`}>
          <div>
            <p className={`font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("challenge.run_a_giveaway_for_your_own_fans")}</p>
            <p className={`mt-0.5 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("challenge.creator_contests_your_fans_your_prizes_your")}</p>
          </div>
          <ChevronRight className="h-5 w-5 shrink-0 text-primary" />
        </Link>
      </section>
    </div>
  );
}

/* ─── Lifecycle banner: upcoming → live (countdown) → judging → winners ─── */
function LifecycleBanner({ status, countdown, slug }: { status: Lifecycle; countdown: string | null; slug: string }) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  if (status === "winners") {
    return (
      <Link href={`/challenge/${slug}/winners`}
        className="mb-6 flex items-center gap-3 rounded-2xl border border-primary/40 bg-primary/10 px-5 py-3.5 hover:bg-primary/15">
        <Crown className="h-5 w-5 shrink-0 text-primary" />
        <p className={`text-sm font-bold ${isLight ? "text-[#7A5A12]" : "text-white"}`}>{t("challenge.the_crowns_have_been_handed_out_see_the")}</p>
        <ChevronRight className="ml-auto h-4 w-4 text-primary" />
      </Link>
    );
  }
  const copy: Record<Exclude<Lifecycle, "winners">, { label: string; sub: string }> = {
    upcoming: { label: t("challenge.drops_soon"), sub: t("challenge.get_your_entry_ready_early_birds_set_the_bar") },
    live: { label: t("worldBoards.kbLiveNow"), sub: t("challenge.entries_open_votes_counting_rally_your") },
    judging: { label: t("admin.remixKing.status.judging"), sub: t("challenge.entries_are_closed_every_vote_still_moves") },
  };
  const c = copy[status];
  return (
    <div className={`mb-6 flex flex-wrap items-center gap-3 rounded-2xl border px-5 py-3.5 ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
      <span className="relative flex h-2.5 w-2.5">
        {status === "live" && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />}
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary" />
      </span>
      <p className="text-sm font-black uppercase tracking-widest text-primary">{c.label}</p>
      <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>{c.sub}</p>
      {countdown && (
        <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-primary/15 px-3 py-1 text-sm font-black text-primary">
          <Timer className="h-4 w-4" /> {countdown}
        </span>
      )}
    </div>
  );
}
