import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Trophy, Flame, Users, Disc3, Clapperboard, Briefcase, Banknote, SlidersHorizontal, X, AlertTriangle, RotateCcw, Sparkles, Monitor, MapPin, ChevronRight } from "lucide-react";
import { fetchSceneDirectory, type SceneCityEntry } from "@/lib/scenes";
import { useMinStars } from "@/lib/creator-level";
import { formatCount } from "@/lib/streaming";
import {
  CreatorCard, TrackRow, VideoCard, SectionHeader,
  ChartSkeleton, CardSkeleton, EmptyState,
  type CreatorLite, type TrackLite, type VideoLite,
} from "@/components/discovery/cards";
import { useFollowStates, CreateCta } from "@/components/discovery/FollowButton";
import { VERTICALS, VERTICAL_META, verticalLabel, type VerticalKey } from "@/lib/verticals";
import { usePageTitle } from "@/hooks/use-page-title";
import { brandScoutStats, BRAND_OUTREACH_DOORS, type BrandCreatorLite } from "@/lib/charts-brands";
import { useTranslation } from "react-i18next";
import { LiveBattleCrownStrip } from "@/components/live/LiveBattlesPanel";
import { ChartsRadioPanel } from "@/components/discovery/ChartsRadio";
import SpotlightModal from "@/components/SpotlightModal";
import LoadingScreenModal from "@/components/LoadingScreenModal";

/* ─── /charts — where the next big creator gets found ─────────────────────
   Tabs: Charts (Top creators / Top audio / Top videos per vertical) |
         Breaking (rising creators) | Earners | For Brands (work with
         creators: scouting rows from /api/discovery/brands with the
         DTO's genre + published-work stats, outreach docked to the
         rails that already exist — Brand Deals hub, the Promote
         briefs board, and the two takeover inquiry modals).
   Windows: Today / This week / All time. Vertical switcher across the
   full set: music, video, gaming, podcast, film, tv, influencer,
   education, other. */

type Tab = "charts" | "breaking" | "earners" | "brands";
type WindowKey = "today" | "week" | "all";

const WINDOWS: Array<{ key: WindowKey; label: string }> = [
  { key: "today", label: "tour.today" },
  { key: "week", label: "referrals.rank.thisWeek" },
  { key: "all", label: "moneyTracker.allTime" },
];

interface ChartsPayload {
  tracks: TrackLite[];
  videos: VideoLite[];
  creators: CreatorLite[];
}

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(path, { headers: { Accept: "application/json" } });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

function VerticalSwitcher({
  value,
  onChange,
}: {
  value: VerticalKey | "all";
  onChange: (v: VerticalKey | "all") => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap gap-2">
      <button
        onClick={() => onChange("all")}
        className={`rounded-full px-4 py-1.5 text-sm font-bold transition-all inline-flex items-center justify-center min-h-[40px] ${
          value === "all"
            ? "bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black"
            : "border border-white/15 bg-white/5 text-white/60 hover:border-[#e8c86a]/40 hover:text-white"
        }`}
      >
        {t("charts.all_creators")}
      </button>
      {VERTICALS.map((v) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={`rounded-full px-4 py-1.5 text-sm font-bold transition-all inline-flex items-center justify-center min-h-[40px] ${
            value === v
              ? "bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black"
              : "border border-white/15 bg-white/5 text-white/60 hover:border-[#e8c86a]/40 hover:text-white"
          }`}
        >
          {VERTICAL_META[v].label}
        </button>
      ))}
    </div>
  );
}

function WindowTabs({ value, onChange }: { value: WindowKey; onChange: (w: WindowKey) => void }) {
  return (
    <div className="flex gap-1 rounded-full border border-white/10 bg-black/40 p-1">
      {WINDOWS.map((w) => (
        <button
          key={w.key}
          onClick={() => onChange(w.key)}
          className={`rounded-full px-4 py-1.5 text-sm font-bold transition-all inline-flex items-center justify-center min-h-[40px] ${
            value === w.key ? "bg-[#e8c86a] text-black" : "text-white/50 hover:text-white"
          }`}
        >
          {w.label}
        </button>
      ))}
    </div>
  );
}

/* ─── Local Scenes strip (Stack-200 N10) ──────────────────────────────────
   The charts page's door into the scene pages. Fetches the real scene
   directory; renders NOTHING while loading, on failure, or when no
   creator has declared a city yet — the strip exists only when real
   scenes do. */
function ScenesStrip() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const [cities, setCities] = useState<SceneCityEntry[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetchSceneDirectory()
      .then((rows) => {
        if (!cancelled) setCities(rows);
      })
      .catch(() => {
        if (!cancelled) setCities([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  if (cities.length === 0) return null;
  return (
    <div className="mb-8">
      <div className="mb-3 flex items-center justify-between">
        <h2 className={`flex items-center gap-2 text-sm font-black uppercase tracking-widest ${isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}`}>
          <MapPin className="h-4 w-4" /> {t("worldCreateMedia.scenesTitle")}
        </h2>
        <Link href="/scenes" className={`inline-flex items-center gap-0.5 py-3.5 -my-3.5 text-xs font-bold ${isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}`}>
          {t("worldCreateMedia.scenesAllScenes")} <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      </div>
      <div className="flex flex-wrap gap-2">
        {cities.map((city) => (
          <Link
            key={city.slug}
            href={`/scenes/${city.slug}`}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-bold transition-all ${
              isLight
                ? "border-[#C9A84C]/50 bg-[#FCF7EA] text-[#2A1E07] hover:border-[#C9A84C]"
                : "border-white/15 bg-white/5 text-white/70 hover:border-[#e8c86a]/40 hover:text-white"
            }`}
          >
            {city.name}
            <span className={isLight ? "text-[#8a6d2f]" : "text-[#e8c86a]"}>
              {city.creator_count} {city.creator_count === 1 ? "creator" : "creators"}
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}

/* ─── Advanced filters (4★+ creators) ─────────────────────────────────────
   Custom lookback windows + a vertical cross-tab (top creator per lane).
   Base search/charts/follow are never gated — this is precision tooling. */

const DAY_PRESETS = [7, 14, 30, 90];

function AdvancedPanel({ days, setDays }: { days: number | null; setDays: (d: number | null) => void }) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const [crossTab, setCrossTab] = useState<Array<{ vertical: string; creator: CreatorLite | null }>>([]);
  const [crossLoading, setCrossLoading] = useState(false);
  const [crossOpen, setCrossOpen] = useState(false);

  const loadCrossTab = async () => {
    if (crossOpen) {
      setCrossOpen(false);
      return;
    }
    setCrossOpen(true);
    if (crossTab.length) return;
    setCrossLoading(true);
    const rows = await Promise.all(
      VERTICALS.map(async (v) => {
        const d = await getJson<{ creators: CreatorLite[] }>(
          `/api/discovery/charts/creators?window=week&vertical=${v}&limit=1`
        );
        return { vertical: v, creator: d?.creators?.[0] ?? null };
      })
    );
    setCrossTab(rows);
    setCrossLoading(false);
  };

  return (
    <div className={`w-full max-w-3xl rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-white/40">{t("charts.lookback")}</span>
        {[null, ...DAY_PRESETS].map((d) => (
          <button
            key={String(d)}
            onClick={() => setDays(d)}
            className={`rounded-full px-3 py-1 text-xs font-bold transition-all inline-flex items-center justify-center min-h-[40px] ${
              days === d
                ? "bg-[#e8c86a] text-black"
                : "border border-white/15 text-white/50 hover:border-[#e8c86a]/40 hover:text-white"
            }`}
          >
            {d === null ? t("artistVault.defaultBadge") : `${d}d`}
          </button>
        ))}
        <button
          onClick={loadCrossTab}
          className="ml-auto flex items-center gap-1.5 rounded-full border border-[#c9a84c]/40 px-3 py-1 text-xs font-bold text-[#e8c86a] hover:bg-[#e8c86a]/10 min-h-[40px]"
        >
          {crossOpen ? <X className="h-3.5 w-3.5" /> : null}
          {crossOpen ? t("charts.hide_cross_tab") : t("charts.compare_verticals")}
        </button>
      </div>
      {crossOpen && (
        <div className="mt-3">
          {crossLoading ? (
            <div className="grid gap-2 sm:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-14 animate-pulse rounded-xl bg-white/5" />
              ))}
            </div>
          ) : (
            <div className="grid gap-2 sm:grid-cols-3">
              {crossTab.map(({ vertical, creator }) => (
                <div
                  key={vertical}
                  className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-2"
                >
                  <span className="w-20 shrink-0 text-xs font-bold text-[#e8c86a]">
                    {VERTICAL_META[vertical as VerticalKey].label}
                  </span>
                  {creator ? (
                    <Link href={`/artist/${creator.slug}`} className="min-w-0 flex-1 truncate text-sm hover:text-[#e8c86a]">
                      <span className="font-semibold">{creator.display_name}</span>
                      <span className="ml-2 text-xs text-white/40">
                        {formatCount(creator.total_plays)} {t("command.content_plays")}
                      </span>
                    </Link>
                  ) : (
                    <span className="text-xs text-white/50">— open lane —</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function LoadErrorBox({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  return (
    <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
      <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
      <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("charts.couldn_t_load_the_charts")}</p>
      <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("charts.something_went_wrong_on_our_end_this_isn_t")}</p>
      <button type="button" onClick={onRetry} className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110">
        <RotateCcw className="h-4 w-4" /> {t("shop.retryLoad")}
      </button>
    </div>
  );
}

export default function Charts() {
  const { t } = useTranslation();
  usePageTitle(t("worldBoards.chAriaCharts"), t("charts.the_hottest_tracks_videos_and_creators_on"));
  const isLightBrands = useIsLightTheme();
  const [tab, setTab] = useState<Tab>("charts");
  const [vertical, setVertical] = useState<VerticalKey | "all">("all");
  const [window, setWindow] = useState<WindowKey>("week");
  const [data, setData] = useState<ChartsPayload | null>(null);
  const [rising, setRising] = useState<CreatorLite[]>([]);
  const [earners, setEarners] = useState<CreatorLite[]>([]);
  const [brands, setBrands] = useState<BrandCreatorLite[]>([]);
  const [spotlightOpen, setSpotlightOpen] = useState(false);
  const [loadingScreenOpen, setLoadingScreenOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  /* Advanced panel: custom lookback + vertical cross-tab. Shown at
     4+ stars (with the creator-rank grandfather floor) as a UI
     exposure choice ONLY — the charts API is public and the server
     never checks rank for `days`. Search, charts and follow stay
     ungated for everyone. */
  const advanced = useMinStars(4);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [days, setDays] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    (async () => {
      const v = vertical === "all" ? "" : `&vertical=${vertical}`;
      const dParam = tab === "charts" && days ? `&days=${days}` : "";
      // getJson returns null ONLY on failure (HTTP error / network) — a
      // successful empty response is a non-null payload with empty arrays.
      // Null must land in loadError, never be coerced to an empty state.
      if (tab === "charts") {
        const d = await getJson<ChartsPayload>(`/api/discovery/charts?window=${window}${v}${dParam}&limit=10`);
        if (!cancelled) {
          if (!d) { setLoadError(true); } else {
            setData({
              tracks: Array.isArray(d.tracks) ? d.tracks : [],
              videos: Array.isArray(d.videos) ? d.videos : [],
              creators: Array.isArray(d.creators) ? d.creators : [],
            });
          }
          setLoading(false);
        }
      } else if (tab === "breaking") {
        const d = await getJson<{ rising: CreatorLite[] }>(`/api/discovery/rising?limit=12${v}`);
        if (!cancelled) {
          if (!d) setLoadError(true); else setRising(d.rising ?? []);
          setLoading(false);
        }
      } else if (tab === "earners") {
        const d = await getJson<{ earners: CreatorLite[] }>(`/api/discovery/rising-earners?limit=12${v}`);
        if (!cancelled) {
          if (!d) setLoadError(true); else setEarners(d.earners ?? []);
          setLoading(false);
        }
      } else {
        const d = await getJson<{ creators: BrandCreatorLite[] }>(`/api/discovery/brands?limit=12${v}`);
        if (!cancelled) {
          if (!d) setLoadError(true); else setBrands(d.creators ?? []);
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, vertical, window, days, retryNonce]);

  const creatorIds = useMemo(
    () =>
      tab === "charts"
        ? (data?.creators ?? []).map((c) => c.id)
        : tab === "breaking"
          ? rising.map((c) => c.id)
          : tab === "earners"
            ? earners.map((c) => c.id)
            : brands.map((c) => c.id),
    [tab, data, rising, earners, brands]
  );
  const followStates = useFollowStates(creatorIds);

  const verticalBlurb =
    vertical === "all"
      ? t("charts.every_lane_every_creator_one_cheat_code")
      : VERTICAL_META[vertical].tagline;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-6">
      {/* Header */}
      <div className="mb-6 text-center">
        <p className="mb-2 flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-[0.25em] text-[#e8c86a]">
          <Trophy className="h-4 w-4" /> {t("charts.bow_down_charts")}
        </p>
        <h1 className="text-3xl font-black tracking-tight md:text-5xl">
          {t("charts.where_the_next_big_creator")} <span className="bg-gradient-to-b from-[#ffe9a8] to-[#c9a84c] bg-clip-text text-transparent">{t("charts.gets_found")}</span>
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-sm text-white/50 md:text-base">
          {tab === "breaking"
            ? t("charts.blowing_up_right_now_get_in_early_that_s")
            : tab === "earners"
              ? t("charts.streaming_is_vanity_selling_is_sanity_these")
              : tab === "brands"
                ? t("charts.real_audiences_real_creators_find_your_next")
                : t("charts.top_creators_top_audio_top_videos_ranked_by")}
        </p>
      </div>

      {/* Live Battle crown slot (#154): the most recent completed
          battle's winner holds the crown here until the next battle
          completes. Renders nothing until a battle has been won. */}
      <div className="mb-5">
        <LiveBattleCrownStrip />
      </div>

      {/* Charts Radio (Stack-200 #156) — the house station docked at
          the top of the charts it spins. Press-to-play only: the
          station never starts with sound on load. */}
      <div className="mb-6">
        <ChartsRadioPanel />
      </div>

      {/* Tabs — flex-wrap: the four pills total ~510px; centered without
          wrapping they overflowed BOTH edges of a 390px phone, leaving the
          Charts and For Brands pills clipped and unreachable. */}
      <div className="mb-5 flex flex-wrap justify-center gap-2">
        {(
          [
            { key: "charts", label: t("worldBoards.chAriaCharts"), icon: <Trophy className="h-4 w-4" /> },
            { key: "breaking", label: t("charts.breaking"), icon: <Flame className="h-4 w-4" /> },
            { key: "earners", label: t("worldBoards.chTabEarners"), icon: <Banknote className="h-4 w-4" /> },
            { key: "brands", label: t("worldBoards.chTabBrands"), icon: <Briefcase className="h-4 w-4" /> },
          ] as Array<{ key: Tab; label: string; icon: React.ReactNode }>
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-black transition-all sm:px-5 min-h-[40px] ${
              tab === t.key
                ? "bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black shadow-[0_0_24px_rgba(232,200,106,0.35)]"
                : "border border-white/15 bg-white/5 text-white/60 hover:border-[#e8c86a]/40 hover:text-white"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Vertical switcher */}
      <div className="mb-4 flex justify-center">
        <VerticalSwitcher value={vertical} onChange={setVertical} />
      </div>
      <p className="mb-6 text-center text-sm text-white/40">{verticalBlurb}</p>

      {/* Local Scenes (Stack-200 N10) dock: cities appear ONLY when real
          creators declared them — an empty directory renders nothing
          here, never a padded strip of fake places. */}
      <ScenesStrip />

      {tab === "charts" && (
        <div className="mb-8 flex flex-col items-center gap-3">
          <WindowTabs value={window} onChange={setWindow} />
          {advanced && (
            <button aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((x) => !x)}
              className="flex items-center gap-1.5 text-xs font-bold text-white/40 hover:text-[#e8c86a] min-h-[40px] px-2"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {showAdvanced ? t("charts.hide_advanced_filters") : t("charts.advanced_filters_4")}
            </button>
          )}
          {advanced && showAdvanced && (
            <AdvancedPanel days={days} setDays={setDays} />
          )}
        </div>
      )}

      {/* ── Charts tab ── */}
      {tab === "charts" && (
        <>
          {loadError ? (
            <LoadErrorBox onRetry={() => setRetryNonce((n) => n + 1)} />
          ) : loading || !data ? (
            <div className="grid gap-8 lg:grid-cols-2">
              <div>
                <div className="mb-4 h-6 w-40 animate-pulse rounded bg-white/10" />
                <ChartSkeleton rows={8} />
              </div>
              <div>
                <div className="mb-4 h-6 w-40 animate-pulse rounded bg-white/10" />
                <ChartSkeleton rows={8} />
              </div>
            </div>
          ) : (
            <>
              <section className="mb-10">
                <SectionHeader
                  icon={<Users className="h-5 w-5" />}
                  title={`Top creators${vertical !== "all" ? ` — ${verticalLabel(vertical)}` : ""}`}
                  blurb={t("charts.ranked_by_plays_followers_every_follower")}
                />
                {data.creators.length === 0 ? (
                  <EmptyState
                    title={t("charts.no_chart_toppers_here_yet")}
                    blurb={t("charts.this_lane_is_wide_open_publish_something")}
                    ctaHref="/choose-artist"
                    ctaLabel={t("command.brief_cta_create")}
                  />
                ) : (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                    {data.creators.map((c, i) => (
                      <CreatorCard key={c.id} creator={c} rank={i} followState={followStates[c.id]} />
                    ))}
                  </div>
                )}
              </section>

              <div className="grid gap-10 lg:grid-cols-2">
                <section>
                  <SectionHeader
                    icon={<Disc3 className="h-5 w-5" />}
                    title={t("discoveryVertical.top_audio")}
                    blurb={t("charts.tracks_and_podcast_episodes_on_repeat")}
                  />
                  {data.tracks.length === 0 ? (
                    <EmptyState title={t("charts.nothing_charting_yet")} blurb={t("discoveryVertical.be_the_first_to_drop_audio_in_this_lane")} />
                  ) : (
                    <div className="grid gap-3">
                      {data.tracks.map((t, i) => (
                        <TrackRow key={t.id} track={t} rank={i} />
                      ))}
                    </div>
                  )}
                </section>
                <section>
                  <SectionHeader
                    icon={<Clapperboard className="h-5 w-5" />}
                    title={t("worldSocialDesk.profileTopVideos")}
                    blurb={t("charts.the_videos_everybody_s_watching")}
                  />
                  {data.videos.length === 0 ? (
                    <EmptyState title={t("charts.nothing_charting_yet")} blurb={t("discoveryVertical.be_the_first_to_drop_video_in_this_lane")} />
                  ) : (
                    <div className="grid gap-4 sm:grid-cols-2">
                      {data.videos.map((v, i) => (
                        <VideoCard key={v.id} video={v} rank={i} />
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </>
          )}
        </>
      )}

      {/* ── Breaking tab ── */}
      {tab === "breaking" && (
        <section>
          <SectionHeader
            icon={<Flame className="h-5 w-5" />}
            title={t("charts.breaking_now")}
            blurb={t("charts.creators_gaining_followers_fastest_this")}
          />
          {loading ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <CardSkeleton key={i} />
              ))}
            </div>
          ) : loadError ? (
            <LoadErrorBox onRetry={() => setRetryNonce((n) => n + 1)} />
          ) : rising.length === 0 ? (
            <EmptyState
              title={t("charts.nothing_breaking_right_this_second")}
              blurb={t("charts.the_next_wave_is_loading_check_the_charts")}
              ctaHref="/choose-artist"
              ctaLabel={t("command.brief_cta_create")}
            />
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {rising.map((c) => (
                <CreatorCard key={c.id} creator={c} followState={followStates[c.id]} />
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── Earners tab ── */}
      {tab === "earners" && (
        <section>
          <SectionHeader
            icon={<Banknote className="h-5 w-5" />}
            title={t("charts.rising_earners")}
            blurb={t("charts.ranked_by_real_fan_payments_in_the_last_30")}
          />
          {loading ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <CardSkeleton key={i} />
              ))}
            </div>
          ) : loadError ? (
            <LoadErrorBox onRetry={() => setRetryNonce((n) => n + 1)} />
          ) : earners.length === 0 ? (
            <EmptyState
              title={t("charts.no_earners_on_the_board_yet")}
              blurb={t("charts.nobody_s_cashed_in_here_yet_which_means_the")}
              ctaHref="/choose-artist"
              ctaLabel={t("command.brief_cta_create")}
            />
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {earners.map((c, i) => (
                <div key={c.id} className="relative">
                  {/* The board's order is the ranking; what each
                      creator earned is their private number and is
                      never displayed (public-surface truth, R1). */}
                  <span className="absolute left-2 top-2 z-10 rounded-full bg-emerald-400/90 px-2 py-0.5 text-[11px] font-black text-black">
                    {t("charts.top_seller")}
                  </span>
                  <CreatorCard creator={c} rank={i} followState={followStates[c.id]} />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── For Brands tab ── */}
      {tab === "brands" && (
        <section>
          <SectionHeader
            icon={<Briefcase className="h-5 w-5" />}
            title={t("charts.work_with_creators")}
            blurb={t("charts.top_creators_by_audience_each_card_carries")}
          />
          {loading ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <CardSkeleton key={i} />
              ))}
            </div>
          ) : loadError ? (
            <LoadErrorBox onRetry={() => setRetryNonce((n) => n + 1)} />
          ) : brands.length === 0 ? (
            <EmptyState
              title={t("charts.no_creators_to_scout_here_yet")}
              blurb={t("charts.this_lane_is_still_growing_check_back_soon")}
              ctaHref="/brand-deals"
              ctaLabel={t("charts.open_brand_deals")}
            />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {brands.map((c) => {
                  const stats = brandScoutStats(c);
                  return (
                    <div key={c.id} className="flex flex-col">
                      <CreatorCard creator={c} followState={followStates[c.id]} />
                      {stats.length > 0 && (
                        <p data-testid="brand-scout-stats" className="mt-2 text-center text-xs font-semibold text-white/50">
                          {stats.join(" · ")}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Outreach — docked to the rails that already exist:
                  the Brand Deals hub, the Promote briefs board, and
                  the two takeover inquiry modals (shared components;
                  each fetches its price from the server's own offer
                  endpoint — nothing is priced here). */}
              <div data-testid="brand-outreach-panel" className={`mx-auto mt-10 max-w-3xl rounded-2xl border p-5 ${isLightBrands ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-white/10 bg-white/[0.03]"}`}>
                <h3 className={`text-center text-base font-black ${isLightBrands ? "text-[#2A1E07]" : "text-white"}`}>
                  {t("charts.ways_to_work_with_these_creators")}
                </h3>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {BRAND_OUTREACH_DOORS.map((d) => (
                    <Link
                      key={d.key}
                      href={d.href}
                      className={`block rounded-xl border p-4 transition-colors ${isLightBrands ? "border-[#C9A84C]/40 hover:border-[#C9A84C]" : "border-white/10 hover:border-[#e8c86a]/40"}`}
                    >
                      <span className={`block text-sm font-black ${isLightBrands ? "text-[#2A1E07]" : "text-white"}`}>{d.title}</span>
                      <span className={`mt-1 block text-xs ${isLightBrands ? "text-[#6B5B36]" : "text-white/50"}`}>{d.blurb}</span>
                      <span className="mt-2 block text-xs font-black text-[#e8c86a]">{d.cta} →</span>
                    </Link>
                  ))}
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    data-testid="brand-takeover-spotlight"
                    onClick={() => setSpotlightOpen(true)}
                    className={`rounded-xl border p-4 text-left transition-colors ${isLightBrands ? "border-[#C9A84C]/40 hover:border-[#C9A84C]" : "border-white/10 hover:border-[#e8c86a]/40"}`}
                  >
                    <span className={`flex items-center gap-2 text-sm font-black ${isLightBrands ? "text-[#2A1E07]" : "text-white"}`}>
                      <Sparkles className="h-4 w-4 text-[#e8c86a]" /> {t("worldLivePromo.takeoverSpotlightTitle")}
                    </span>
                    <span className={`mt-1 block text-xs ${isLightBrands ? "text-[#6B5B36]" : "text-white/50"}`}>
                      {t("charts.your_video_as_the_background_on_the_sign_in")}
                    </span>
                    <span className="mt-2 block text-xs font-black text-[#e8c86a]">{t("charts.see_price_inquire")}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="brand-takeover-loading"
                    onClick={() => setLoadingScreenOpen(true)}
                    className={`rounded-xl border p-4 text-left transition-colors ${isLightBrands ? "border-[#C9A84C]/40 hover:border-[#C9A84C]" : "border-white/10 hover:border-[#e8c86a]/40"}`}
                  >
                    <span className={`flex items-center gap-2 text-sm font-black ${isLightBrands ? "text-[#2A1E07]" : "text-white"}`}>
                      <Monitor className="h-4 w-4 text-[#e8c86a]" /> {t("worldLivePromo.takeoverLoadingTitle")}
                    </span>
                    <span className={`mt-1 block text-xs ${isLightBrands ? "text-[#6B5B36]" : "text-white/50"}`}>
                      {t("charts.your_brand_on_every_loading_screen_site_wide")}
                    </span>
                    <span className="mt-2 block text-xs font-black text-[#e8c86a]">{t("charts.see_price_inquire")}</span>
                  </button>
                </div>
                <p className={`mt-4 text-center text-xs ${isLightBrands ? "text-[#6B5B36]" : "text-white/40"}`}>{t("worldLivePromo.ugcBriefsMoneyNote")}</p>
              </div>
              <SpotlightModal open={spotlightOpen} onClose={() => setSpotlightOpen(false)} />
              <LoadingScreenModal open={loadingScreenOpen} onClose={() => setLoadingScreenOpen(false)} />
            </>
          )}
        </section>
      )}

      {/* Browse more */}
      <div className="mt-10 flex flex-wrap items-center justify-center gap-3 text-sm">
        <span className="text-white/40">{t("charts.keep_digging")}</span>
        <Link href="/browse" className="py-3 -my-3 font-bold text-[#e8c86a] hover:underline">{t("charts.browse_verticals")}</Link>
        <span className="text-white/50">·</span>
        <Link href="/genres" className="py-3 -my-3 font-bold text-[#e8c86a] hover:underline">{t("charts.browse_genres")}</Link>
        <span className="text-white/50">·</span>
        <Link href="/search" className="py-3 -my-3 font-bold text-[#e8c86a] hover:underline">{t("charts.search_everything")}</Link>
      </div>

      <CreateCta />
    </div>
  );
}

