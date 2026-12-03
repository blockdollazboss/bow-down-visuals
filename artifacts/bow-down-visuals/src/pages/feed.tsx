import { plainErrorText } from "../lib/api-error";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Flame, Clock3, Bookmark, TrendingUp, Radio, Clapperboard } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePageTitle } from "@/hooks/use-page-title";
import { apiJson, type FeedPost } from "@/lib/social-api";
import { StoriesRail } from "@/components/social/StoriesRail";
import { Composer } from "@/components/social/Composer";
import { PostCard } from "@/components/social/PostCard";
import { DropsWire } from "@/components/discovery/DropsWire";
import { SocialRetentionRail } from "@/components/social/SocialRetentionRail";
import CloseFriendsPanel from "@/components/reach/CloseFriendsPanel";
import { SectionBoundary } from "@/components/SectionBoundary";
import { useTranslation } from "react-i18next";

/* ─── /home — the creator feed ─────────────────────────────────────────────
   Your timeline, no algorithm overlords 🦈 — chronological by default,
   For You when you want the boost. Stories rail on top, composer docked. */
export default function FeedPage() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [mode, setMode] = useState<"chrono" | "foryou">("chrono");
  /* Phase 3: the old standalone /feed releases wire is now the Drops view
     of this one Feed — /feed redirects to /home?view=drops. */
  const [view, setView] = useState<"timeline" | "drops">(() => {
    try {
      return new URLSearchParams(window.location.search).get("view") === "drops" ? "drops" : "timeline";
    } catch {
      return "timeline";
    }
  });
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  usePageTitle(t("nav.home"), t("feed.your_creator_timeline_chronological_by"));

  const load = useCallback(
    async (reset: boolean, m: "chrono" | "foryou") => {
      const before = !reset && posts.length > 0 ? posts[posts.length - 1].created_at : null;
      if (reset) {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }
      try {
        const q = new URLSearchParams({ mode: m, limit: "20" });
        if (before) q.set("before", before);
        const data = await apiJson<{ posts: FeedPost[] }>(getAccessToken, `/api/feed?${q}`);
        setPosts((prev) => (reset ? data.posts : [...prev, ...data.posts]));
        setHasMore(data.posts.length === 20);
      } catch (e) {
        if (reset) setError(plainErrorText(e, t("feed.couldn_t_load_your_feed")));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [getAccessToken, posts],
  );

  useEffect(() => {
    setPosts([]);
    setHasMore(true);
    load(true, mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !loadingMore && !loading) {
          load(false, mode);
        }
      },
      { rootMargin: "600px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loadingMore, loading, mode, load]);

  /* Per-post isolation (Stack-200 hardening C, census item 41): one
     malformed post whose PostCard throws degrades to a contained
     placeholder — the timeline, the rails and the composer survive.
     Before this, the throw reached the App-level RouteErrorBoundary
     and replaced the whole page. */
  const renderPost = (p: FeedPost) => (
    <SectionBoundary key={p.id} name={`post-${p.id}`} variant="compact" label="post">
      <PostCard
        post={p}
        onDeleted={(id) => setPosts((prev) => prev.filter((x) => x.id !== id))}
        onReposted={() => load(true, mode)}
      />
    </SectionBoundary>
  );

  return (
    <div className={`mx-auto w-full max-w-[680px] px-4 pb-24 pt-6 ${view === "timeline" ? "xl:max-w-[1100px]" : ""}`}>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-black text-white">
          {t("tips.titlePrefix")} <span className="text-[#d4af37]">{t("videoEditor.railTimeline")}</span>
        </h1>
        {/* chrono / for-you toggle */}
        <div className="flex overflow-hidden rounded-full border border-[#2a2a2a] text-sm" role="tablist" aria-label={t("feed.feed_mode")}>
          <button
            role="tab"
            aria-selected={view === "timeline" && mode === "chrono"}
            onClick={() => { setView("timeline"); setMode("chrono"); }}
            title={t("feed.your_timeline_no_algorithm_overlords")}
            className={`flex items-center gap-1.5 px-4 py-2 font-semibold ${view === "timeline" && mode === "chrono" ? "bg-[#d4af37] text-black" : "text-neutral-400 hover:text-white"}`}
          >
            <Clock3 className="h-4 w-4" /> {t("worldSocialDesk.hallViewLatest")}
          </button>
          <button
            role="tab"
            aria-selected={view === "timeline" && mode === "foryou"}
            onClick={() => { setView("timeline"); setMode("foryou"); }}
            title={t("feed.followed_creators_what_s_popping_get_a_boost")}
            className={`flex items-center gap-1.5 px-4 py-2 font-semibold ${view === "timeline" && mode === "foryou" ? "bg-[#d4af37] text-black" : "text-neutral-400 hover:text-white"}`}
          >
            <Flame className="h-4 w-4" /> {t("worldSocialDesk.hallViewForYou")}
          </button>
          <button
            role="tab"
            aria-selected={view === "drops"}
            onClick={() => setView("drops")}
            title={t("feed.new_releases_from_creators_you_follow")}
            className={`flex items-center gap-1.5 px-4 py-2 font-semibold ${view === "drops" ? "bg-[#d4af37] text-black" : "text-neutral-400 hover:text-white"}`}
          >
            <Radio className="h-4 w-4" /> {t("events.drops")}
          </button>
        </div>
      </div>
      <p className="mb-4 text-xs text-neutral-400">
        {view === "drops"
          ? t("worldSocialDesk.hallViewDropsNote")
          : mode === "chrono"
            ? t("feed.chronological_your_timeline_no_algorithm")
            : t("feed.for_you_ranked_by_who_you_follow_creators")}
      </p>

      {view === "drops" ? (
        <SectionBoundary name="drops-wire">
          <DropsWire />
        </SectionBoundary>
      ) : (
        <div className="xl:grid xl:grid-cols-[minmax(0,680px)_minmax(280px,320px)] xl:items-start xl:gap-6">
          {/* Main column — intro block + first posts (the rail interleaves
              after these on smaller screens, sits right at xl). */}
          <div className="min-w-0">
            <div className="mb-5">
              <SectionBoundary name="stories-rail" variant="compact">
                <StoriesRail />
              </SectionBoundary>
            </div>

            <div className="mb-5">
              <SectionBoundary name="composer" variant="compact" label="composer">
                <Composer onPosted={(p) => setPosts((prev) => [p, ...prev])} />
              </SectionBoundary>
            </div>

            <div className="mb-4 flex items-center gap-3 text-sm">
              <Link href="/trending" className="flex items-center gap-1.5 rounded-full border border-[#2a2a2a] px-4 py-2 text-neutral-300 hover:border-[#d4af37] hover:text-[#d4af37]">
                <TrendingUp className="h-4 w-4" /> {t("nav.trending")}
              </Link>
              <Link href="/saved" className="flex items-center gap-1.5 rounded-full border border-[#2a2a2a] px-4 py-2 text-neutral-300 hover:border-[#d4af37] hover:text-[#d4af37]">
                <Bookmark className="h-4 w-4" /> {t("nav.saved")}
              </Link>
              <Link href="/shorts" className="flex items-center gap-1.5 rounded-full border border-[#2a2a2a] px-4 py-2 text-neutral-300 hover:border-[#d4af37] hover:text-[#d4af37]">
                <Clapperboard className="h-4 w-4" /> {t("nav.shorts")}
              </Link>
            </div>

            {loading && (
              <div className="space-y-3">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-36 animate-pulse rounded-2xl border border-[#2a2a2a] bg-[#111]" />
                ))}
              </div>
            )}

            {error && !loading && (
              <div className="rounded-2xl border border-red-900 bg-red-950/30 p-6 text-center">
                <p role="alert" className="text-sm text-red-300">{error}</p>
                <button onClick={() => load(true, mode)} className="mt-3 rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black">
                  {t("shop.retryLoad")}
                </button>
              </div>
            )}

            {!loading && !error && posts.length === 0 && (
              <div className="rounded-2xl border border-[#2a2a2a] bg-[#111] p-10 text-center">
                <p className="text-lg font-bold text-white">{t("feed.quiet_waters_for_now")}</p>
                <p className="mt-2 text-sm text-neutral-400">
                  {t("feed.follow_some_creators_and_their_posts_will")}
                </p>
              </div>
            )}

            {posts.length > 0 && (
              <div className="space-y-4">{posts.slice(0, 4).map(renderPost)}</div>
            )}
          </div>

          {/* Retention rail — a single DOM instance: right column at xl,
              interleaved after the first posts below xl. Unmounts with the
              timeline view, which stops the activity feed's polling. */}
          <div className="mt-6 space-y-4 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:mt-0">
            <SectionBoundary name="retention-rail" variant="compact">
              <SocialRetentionRail getToken={getAccessToken} />
            </SectionBoundary>
            <SectionBoundary name="close-friends" variant="compact">
              <CloseFriendsPanel />
            </SectionBoundary>
          </div>

          {/* The rest of the timeline */}
          <div className="min-w-0 xl:col-start-1">
            {posts.length > 4 && (
              <div className="mt-4 space-y-4">{posts.slice(4).map(renderPost)}</div>
            )}
            <div ref={sentinel} />
            {loadingMore && <p className="mt-6 text-center text-xs text-neutral-400">{t("feed.loading_more")}</p>}
            {!hasMore && posts.length > 0 && <p className="mt-6 text-center text-xs text-neutral-600">{t("feed.you_re_all_caught_up")}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
