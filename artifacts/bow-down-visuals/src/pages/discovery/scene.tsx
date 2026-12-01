import { useEffect, useState } from "react";
import { Link, useRoute } from "wouter";
import { MapPin, Users, CalendarDays, Trophy, Disc3, Clapperboard, ArrowLeft } from "lucide-react";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { usePageTitle } from "@/hooks/use-page-title";
import {
  CreatorCard, TrackRow, VideoCard, SectionHeader, EmptyState, ChartSkeleton,
} from "@/components/discovery/cards";
import { useFollowStates } from "@/components/discovery/FollowButton";
import { fetchScene, formatShowDate, type ScenePage } from "@/lib/scenes";
import { useTranslation } from "react-i18next";

/* ─── /scenes/:slug — one city's scene page ───────────────────────────────
   The house's map of a city's music, from real rows only:
   - the city's creators (they declared this city on their profile),
   - the city's shows (real tour dates in this city, coming up),
   - the Scene Chart (this city's creators' plays, counted by the same
     rails as the main charts).
   A city with no declared creators has NO page — the server 404s and
   this page says so plainly instead of dressing up an empty shell.
   Empty sections say so in plain words; counts shown are real counts. */

type WindowKey = "today" | "week" | "all";
const WINDOWS: Array<{ key: WindowKey; label: string }> = [
  { key: "today", label: "tour.today" },
  { key: "week", label: "referrals.rank.thisWeek" },
  { key: "all", label: "moneyTracker.allTime" },
];

export default function SceneCityPage() {
  const { t } = useTranslation();
  const [, params] = useRoute("/scenes/:slug");
  const slug = params?.slug ?? "";
  const isLight = useIsLightTheme();
  const [windowKey, setWindowKey] = useState<WindowKey>("all");
  const [scene, setScene] = useState<ScenePage | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "noscene">("loading");

  /* Stack 1000 C01: the directory keeps "Local Scenes"; a loaded city
     page carries its own city in the title, so search results for one
     city's page no longer read identically to the directory. */
  usePageTitle(scene ? `${scene.city.name} — Local Scenes` : t("worldCreateMedia.scenesTitle"), t("discoveryScene.one_city_s_scene_page_the_creators_who"));

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    fetchScene(slug, windowKey).then((data) => {
      if (cancelled) return;
      if (!data) {
        setScene(null);
        setState("noscene");
        return;
      }
      setScene(data);
      setState("ready");
    });
    return () => {
      cancelled = true;
    };
  }, [slug, windowKey]);

  const followStates = useFollowStates(scene?.creators.map((c) => c.profile_id) ?? []);

  if (state === "loading" && !scene) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-6">
        <ChartSkeleton />
      </div>
    );
  }

  if (state === "noscene" || !scene) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-6">
        <Link href="/scenes" className={`mb-6 inline-flex items-center gap-1.5 text-sm font-bold ${isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}`}>
          <ArrowLeft className="h-4 w-4" /> {t("worldCreateMedia.scenesAllScenes")}
        </Link>
        <EmptyState
          icon={<MapPin className="h-6 w-6" />}
          title={t("discoveryScene.no_scene_here_yet")}
          blurb={t("discoveryScene.no_creator_has_declared_this_city_so_there")}
          ctaHref="/scenes"
          ctaLabel={t("discoveryScene.see_the_real_scenes")}
        />
      </div>
    );
  }

  const { city, creators, shows, chart, counts } = scene;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-6">
      <Link href="/scenes" className={`mb-6 inline-flex items-center gap-1.5 text-sm font-bold ${isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}`}>
        <ArrowLeft className="h-4 w-4" /> {t("worldCreateMedia.scenesAllScenes")}
      </Link>

      {/* Header — the real counts, nothing padded. */}
      <div className="mb-8 text-center">
        <p className="mb-2 flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-[0.25em] text-[#e8c86a]">
          <MapPin className="h-4 w-4" /> {t("discoveryScene.local_scene")}
        </p>
        <h1 className="text-3xl font-black tracking-tight md:text-5xl">
          {city.name}
        </h1>
        <p className={`mx-auto mt-3 max-w-xl text-sm md:text-base ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
          {counts.creators} {counts.creators === 1 ? "creator" : "creators"} declared {city.name} as home.
          {" "}{counts.shows} {counts.shows === 1 ? "show" : "shows"} {t("discoveryScene.coming_up")}
        </p>
      </div>

      {/* The city's creators */}
      <section className="mb-10">
        <SectionHeader icon={<Users className="h-5 w-5" />} title={`${city.name} creators`} blurb={t("discoveryScene.they_declared_this_city_on_their_own")} />
        {creators.length === 0 ? (
          <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("discoveryScene.no_creators_have_declared")} {city.name} yet.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {creators.map((c, i) => (
              <CreatorCard
                key={c.profile_id}
                creator={{ ...c, id: c.profile_id }}
                rank={i}
                followState={followStates[c.profile_id]}
              />
            ))}
          </div>
        )}
      </section>

      {/* The city's shows — real tour dates only */}
      <section className="mb-10">
        <SectionHeader icon={<CalendarDays className="h-5 w-5" />} title={`Shows in ${city.name}`} blurb={t("discoveryScene.real_dates_from_creators_own_tour_calendars")} />
        {shows.length === 0 ? (
          <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("discoveryScene.no_shows_listed_for")} {city.name} yet.</p>
        ) : (
          <div className="space-y-3">
            {shows.map((s) => (
              <div
                key={s.id}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${
                  isLight
                    ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
                    : "border-white/10 bg-white/[0.03]"
                }`}
              >
                <div>
                  <p className={`font-black ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{s.venue}</p>
                  <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                    {formatShowDate(s.show_date)} · {s.status === "confirmed" ? t("tour.statusConfirmed") : t("goLive.upcoming")}
                  </p>
                </div>
                <Link
                  href={`/artist/${s.slug}`}
                  className={`text-sm font-bold ${isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}`}
                >
                  {s.display_name}
                </Link>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* The Scene Chart — the city's own plays, main-chart counting */}
      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <SectionHeader icon={<Trophy className="h-5 w-5" />} title={`The ${city.name} Chart`} blurb={t("discoveryScene.this_city_s_creators_ranked_by_their_real")} />
          <div className="flex gap-1 rounded-full border border-white/10 bg-black/40 p-1">
            {WINDOWS.map((w) => (
              <button
                key={w.key}
                onClick={() => setWindowKey(w.key)}
                className={`rounded-full px-4 py-1.5 text-sm font-bold transition-all inline-flex items-center justify-center min-h-[40px] ${
                  windowKey === w.key ? "bg-[#e8c86a] text-black" : "text-white/50 hover:text-white"
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>

        {chart.tracks.length === 0 && chart.videos.length === 0 ? (
          <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            {t("discoveryScene.no_plays_charted_for")} {city.name} {t("discoveryScene.in_this_window_yet_the_chart_fills_in_as")}
          </p>
        ) : (
          <div className="grid gap-8 lg:grid-cols-2">
            <div>
              <h3 className={`mb-3 flex items-center gap-2 text-sm font-black uppercase tracking-widest ${isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}`}>
                <Disc3 className="h-4 w-4" /> {t("press-kit.sections.topTracks")}
              </h3>
              {chart.tracks.length === 0 ? (
                <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("discoveryScene.no_charted_tracks_in_this_window_yet")}</p>
              ) : (
                <div className="space-y-2">
                  {chart.tracks.map((t, i) => (
                    <TrackRow key={t.id} track={t} rank={i} />
                  ))}
                </div>
              )}
            </div>
            <div>
              <h3 className={`mb-3 flex items-center gap-2 text-sm font-black uppercase tracking-widest ${isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}`}>
                <Clapperboard className="h-4 w-4" /> {t("worldSocialDesk.profileTopVideos")}
              </h3>
              {chart.videos.length === 0 ? (
                <p className={`text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("discoveryScene.no_charted_videos_in_this_window_yet")}</p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {chart.videos.map((v, i) => (
                    <VideoCard key={v.id} video={v} rank={i} />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
