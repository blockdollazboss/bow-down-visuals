import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Clapperboard, Users, CalendarPlus, Flame, TrendingUp, MessageSquare } from "lucide-react";
import {
  useCommunityApi, ShareButton, Loading, ErrorBox, profileLink, timeAgo,
  friendlyLoadError,
} from "@/lib/community-ui";
import { usePageTitle } from "@/hooks/use-page-title";
import LiveNowRail from "@/components/live/LiveNowRail";
import {
  exploreFailedSections,
  exploreSectionOrEmpty,
  isExploreTotalFailure,
  normalizeExploreData,
  type ExploreData as ExploreDataShape,
  type ExploreSectionName,
} from "@/lib/explore-data";
import { useTranslation } from "react-i18next";

/* ─── /explore — the best of everything ───────────────────────────────────
   Blended grid: trending shorts, rising creators, hot posts, upcoming
   events, active groups. Every card deep-links to its destination and is
   shareable with ?ref=CODE. No island pages: every card connects somewhere. */

interface Short { id: string; title: string; thumbnail_url: string | null; thumbnail_alt_text?: string | null; view_count: number; duration_sec: number; creator: { slug: string; display_name: string; avatar_url: string | null } }
interface Creator { id: string; slug: string; display_name: string; avatar_url: string | null; vertical: string; follower_count: number }
interface HotPost { id: string; body: string; like_count: number; created_at: string; group: { slug: string; name: string }; author: { slug: string; displayName: string } | null }
interface Evt { id: string; title: string; kind: string; starts_at: string; cover_url: string | null; rsvp_count: number; host: { slug: string; display_name: string; avatar_url: string | null } }
interface Grp { id: string; slug: string; name: string; description: string; cover_url: string | null; member_count: number }

type ExploreData = ExploreDataShape<Short, Creator, HotPost, Evt, Grp>;

function Section({ icon: Icon, title, blurb, children, link, linkLabel }: {
  icon: typeof Flame; title: string; blurb: string; children: React.ReactNode; link: string; linkLabel: string;
}) {
  return (
    <section className="mb-14">
      <div className="mb-5 flex items-end justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-2xl font-bold"><Icon className="h-6 w-6 text-[#e8c86a]" /> {title}</h2>
          <p className="mt-1 text-sm text-white/50">{blurb}</p>
        </div>
        <Link href={link} className="text-sm text-[#e8c86a]/80 hover:text-[#e8c86a]">{linkLabel} →</Link>
      </div>
      {children}
    </section>
  );
}

export default function Explore() {
  const { t } = useTranslation();
  const api = useCommunityApi();
  const [data, setData] = useState<ExploreData | null>(null);
  const [failedSections, setFailedSections] = useState<ExploreSectionName[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  usePageTitle(t("nav.explore"), t("explore.the_hottest_shorts_rising_creators_loudest"));

  async function load() {
    setLoading(true); setError(null);
    try {
      const raw = await api.get("/api/explore");
      /* Per-section degradation (S27-29): the API settles each section
         on its own, so a partial payload renders the surviving sections
         and marks the failed ones in place. The full-page error card is
         reserved for total failure — the request itself failing, or
         every section's source failing (no data at all). */
      if (isExploreTotalFailure(raw)) {
        setData(null);
        setFailedSections([]);
        setError(t("explore.couldn_t_load_explore_try_again"));
        return;
      }
      setFailedSections(exploreFailedSections(raw));
      setData(normalizeExploreData<Short, Creator, HotPost, Evt, Grp>(raw));
    } catch (e) {
      setError(friendlyLoadError(e, "Explore"));
    } finally { setLoading(false); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  if (loading) return <div className="min-h-screen bg-black text-white"><Loading label={t("explore.scouting_the_scene")} /></div>;
  if (error || !data) return <div className="min-h-screen bg-black px-6 py-16 text-white"><ErrorBox message={error ?? "Explore failed."} onRetry={load} /></div>;

  const shorts = exploreSectionOrEmpty(data.shorts);
  const creators = exploreSectionOrEmpty(data.creators);
  const posts = exploreSectionOrEmpty(data.posts);
  const events = exploreSectionOrEmpty(data.events);
  const groups = exploreSectionOrEmpty(data.groups);

  const card = "rounded-xl border border-white/10 bg-[#0d0a02] p-4 transition hover:border-[#e8c86a]/40";

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-6xl px-6 py-12">
        <div className="mb-10 text-center">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#e8c86a]">{t("explore.one_page_everything_popping")}</p>
          <h1 className="mt-2 text-4xl font-bold sm:text-5xl">{t("nav.explore")}</h1>
          <p className="mx-auto mt-3 max-w-xl text-white/60">
            The hottest shorts, rising creators, loudest posts, next events, and liveliest groups — all in one place. Share anything; your referral code rides along.
          </p>
          <Link href="/home?view=drops" className="mt-3 inline-block text-xs font-semibold text-primary hover:underline">{t("explore.new_drops")}</Link>
          <div className="mt-5 flex items-center justify-center gap-5 text-xs font-semibold">
            <Link href="/charts" className="text-white/60 transition hover:text-[#e8c86a]">{t("worldBoards.chAriaCharts")}</Link>
            <Link href="/browse" className="text-white/60 transition hover:text-[#e8c86a]">{t("collabs.tabBrowse")}</Link>
            <Link href="/search" className="text-white/60 transition hover:text-[#e8c86a]">{t("common.search")}</Link>
          </div>
        </div>

        <LiveNowRail />

        <Section icon={Flame} title={t("worldSocialDesk.exploreTrendingShorts")} blurb={t("explore.short_clips_pulling_the_most_views_right_now")} link="/shorts" linkLabel={t("explore.all_shorts")}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {shorts.slice(0, 6).map((s) => (
              <div key={s.id} className={card}>
                {s.thumbnail_url && <img loading="lazy" src={s.thumbnail_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt={s.thumbnail_alt_text ?? s.title} className="mb-3 h-36 w-full rounded-lg object-cover" />}
                <Link href={profileLink(s.creator.slug)} className="font-bold hover:text-[#e8c86a]">{s.title}</Link>
                <p className="mt-1 text-xs text-white/50">
                  {s.view_count.toLocaleString()} views · {s.duration_sec}s · by{" "}
                  <Link href={profileLink(s.creator.slug)} className="text-[#e8c86a] hover:underline">{s.creator.display_name}</Link>
                </p>
                <div className="mt-3"><ShareButton path={profileLink(s.creator.slug)} label={t("common.share")} /></div>
              </div>
            ))}
            {shorts.length === 0 && <p className="text-white/40">{failedSections.includes("shorts") ? "Couldn't load shorts right now — try again." : "No shorts trending yet."}</p>}
          </div>
        </Section>

        <Section icon={TrendingUp} title={t("worldSocialDesk.exploreRisingCreators")} blurb={t("explore.creators_climbing_the_fastest_follow_before")} link="/charts" linkLabel={t("explore.creator_charts")}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {creators.slice(0, 8).map((c) => (
              <div key={c.id} className={`${card} text-center`}>
                {c.avatar_url
                  ? <img loading="lazy" src={c.avatar_url} alt="" className="mx-auto h-16 w-16 rounded-full object-cover" />
                  : <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#e8c86a]/20 text-2xl font-bold text-[#e8c86a]">{c.display_name[0]}</div>}
                <Link href={profileLink(c.slug)} className="mt-2 block font-bold hover:text-[#e8c86a]">{c.display_name}</Link>
                <p className="text-xs text-white/50">{c.vertical} · {c.follower_count.toLocaleString()} {t("artistSetup.statFollowers")}</p>
                <div className="mt-3 flex items-center justify-center gap-2">
                  <Link href={profileLink(c.slug)} className="rounded-full bg-[#e8c86a] px-3 py-1 text-xs font-bold text-black hover:bg-[#f5d67e]">{t("syncPitch.view")}</Link>
                  <ShareButton path={profileLink(c.slug)} label={t("common.share")} />
                </div>
              </div>
            ))}
            {creators.length === 0 && <p className="text-white/40">{failedSections.includes("creators") ? "Couldn't load creators right now — try again." : "No creators yet."}</p>}
          </div>
        </Section>

        <Section icon={MessageSquare} title={t("worldSocialDesk.exploreHotPosts")} blurb={t("explore.the_loudest_takes_from_group_feeds")} link="/groups" linkLabel={t("worldSocialDesk.groupsAllGroups")}>
          <div className="grid gap-4 sm:grid-cols-2">
            {posts.slice(0, 4).map((p) => (
              <div key={p.id} className={card}>
                <p className="whitespace-pre-wrap text-sm text-white/85">{p.body}</p>
                <p className="mt-2 text-xs text-white/50">
                  {p.like_count} likes · {p.author?.displayName ?? "a member"} ·{" "}
                  <Link href={`/groups/${p.group.slug}`} className="text-[#e8c86a] hover:underline">{p.group.name}</Link> · {timeAgo(p.created_at)}
                </p>
                <div className="mt-3"><ShareButton path={`/groups/${p.group.slug}`} label={t("common.share")} /></div>
              </div>
            ))}
            {posts.length === 0 && <p className="text-white/40">{failedSections.includes("posts") ? "Couldn't load posts right now — try again." : "No posts heating up yet."}</p>}
          </div>
        </Section>

        <Section icon={CalendarPlus} title={t("worldSocialDesk.exploreUpcomingEvents")} blurb={t("explore.streams_drops_premieres_rsvp_free")} link="/events" linkLabel={t("explore.all_events")}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {events.slice(0, 6).map((e) => (
              <div key={e.id} className={card}>
                {e.cover_url && <img loading="lazy" src={e.cover_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="mb-3 h-28 w-full rounded-lg object-cover" />}
                <span className="inline-block rounded-full bg-[#e8c86a]/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#e8c86a]">{e.kind}</span>
                <Link href={`/events/${e.id}`} className="mt-1 block font-bold hover:text-[#e8c86a]">{e.title}</Link>
                <p className="mt-1 text-xs text-white/50">
                  {new Date(e.starts_at).toLocaleString()} · {e.rsvp_count} going · by{" "}
                  <Link href={profileLink(e.host.slug)} className="text-[#e8c86a] hover:underline">{e.host.display_name}</Link>
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <Link href={`/events/${e.id}`} className="rounded-full bg-[#e8c86a] px-3 py-1 text-xs font-bold text-black hover:bg-[#f5d67e]">{t("explore.rsvp")}</Link>
                  <ShareButton path={`/events/${e.id}`} label={t("common.share")} />
                </div>
              </div>
            ))}
            {events.length === 0 && <p className="text-white/40">{failedSections.includes("events") ? "Couldn't load events right now — try again." : "Nothing scheduled yet."}</p>}
          </div>
        </Section>

        <Section icon={Users} title={t("worldSocialDesk.exploreActiveGroups")} blurb={t("explore.the_liveliest_crews_on_the_platform")} link="/groups" linkLabel={t("worldSocialDesk.groupsAllGroups")}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {groups.slice(0, 6).map((g) => (
              <div key={g.id} className={card}>
                {g.cover_url && <img loading="lazy" src={g.cover_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="mb-3 h-28 w-full rounded-lg object-cover" />}
                <Link href={`/groups/${g.slug}`} className="font-bold hover:text-[#e8c86a]">{g.name}</Link>
                <p className="mt-1 line-clamp-2 text-xs text-white/50">{g.description}</p>
                <p className="mt-1 text-xs text-white/50">{g.member_count.toLocaleString()} {t("broadcast.memberOther")}</p>
                <div className="mt-3 flex items-center gap-2">
                  <Link href={`/groups/${g.slug}`} className="rounded-full bg-[#e8c86a] px-3 py-1 text-xs font-bold text-black hover:bg-[#f5d67e]">{t("broadcast.join")}</Link>
                  <ShareButton path={`/groups/${g.slug}`} label={t("common.share")} />
                </div>
              </div>
            ))}
            {groups.length === 0 && <p className="text-white/40">{failedSections.includes("groups") ? "Couldn't load groups right now — try again." : "No groups yet."}</p>}
          </div>
        </Section>

        <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#e8c86a]/25 bg-[#0d0a02] p-5 text-sm text-white/60">
          <Clapperboard className="h-5 w-5 shrink-0 text-[#e8c86a]" />
          <p>{t("explore.want_your_work_on_this_page_post_in_a_group")}</p>
        </div>
      </div>
    </div>
  );
}
