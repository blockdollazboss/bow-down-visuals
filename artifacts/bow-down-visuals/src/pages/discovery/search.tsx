import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { Search as SearchIcon, Users, Disc3, Clapperboard, ListMusic, Loader2, AlertTriangle, RotateCcw } from "lucide-react";
import {
  CreatorCard, TrackRow, VideoCard, SectionHeader,
  CardSkeleton, ChartSkeleton, NoSearchResults,
  type CreatorLite, type TrackLite, type VideoLite,
} from "@/components/discovery/cards";
import { useFollowStates, CreateCta } from "@/components/discovery/FollowButton";
import ShareMenu from "@/components/ShareMenu";
import { useAuth } from "@/contexts/AuthContext";
import { VERTICALS, VERTICAL_META, verticalLabel, type VerticalKey } from "@/lib/verticals";
import { resolveMedia, formatCount } from "@/lib/streaming";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";

/* ─── /search — one box across the whole creator universe ─────────────────
   Creators, audio, videos, playlists. Vertical + genre filter chips.
   Never gated at any star level. */

type SearchType = "all" | "creator" | "track" | "video" | "playlist";

interface PlaylistLite {
  id: string;
  title: string;
  description: string | null;
  cover_url: string | null;
  follower_count: number;
  slug?: string;
  display_name?: string;
}

interface SearchPayload {
  q: string;
  creators?: CreatorLite[];
  tracks?: TrackLite[];
  videos?: VideoLite[];
  playlists?: PlaylistLite[];
}

const TYPE_TABS: Array<{ key: SearchType; label: string; icon: React.ReactNode }> = [
  { key: "all", label: "worldSocialDesk.exploreTypeAll", icon: <SearchIcon className="h-4 w-4" /> },
  { key: "creator", label: "worldBoards.chTabCreators", icon: <Users className="h-4 w-4" /> },
  { key: "track", label: "publish.kindAudio", icon: <Disc3 className="h-4 w-4" /> },
  { key: "video", label: "videoEditor.stockLibrary.typeVideo", icon: <Clapperboard className="h-4 w-4" /> },
  { key: "playlist", label: "playlistPitch.tabPlaylists", icon: <ListMusic className="h-4 w-4" /> },
];

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(path, { headers: { Accept: "application/json" } });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

function PlaylistCard({ playlist }: { playlist: PlaylistLite }) {
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  return (
    <div className={`group flex items-center gap-4 rounded-2xl border p-4 transition-colors hover:border-[#e8c86a]/40 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
      <Link href={`/playlist/${playlist.id}`} className="shrink-0 cursor-pointer">
        {playlist.cover_url ? (
          <img src={resolveMedia(playlist.cover_url)} alt="" className="h-16 w-16 rounded-xl object-cover" loading="lazy" />
        ) : (
          <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-gradient-to-b from-[#2a2118] to-[#0b0603]">
            <ListMusic className="h-6 w-6 text-[#e8c86a]" />
          </div>
        )}
      </Link>
      <div className="min-w-0 flex-1">
        <Link href={`/playlist/${playlist.id}`}>
          <h3 className="cursor-pointer truncate font-bold group-hover:text-[#e8c86a]">{playlist.title}</h3>
        </Link>
        <p className="truncate text-xs text-white/40">
          {playlist.display_name ? (
            <Link href={`/artist/${playlist.slug}`} className="hover:text-[#e8c86a]">{playlist.display_name}</Link>
          ) : "Playlist"}
          {` · ${formatCount(playlist.follower_count)} followers`}
        </p>
      </div>
      <ShareMenu
        getToken={getAccessToken}
        shareUrl={`${window.location.origin}/playlist/${playlist.id}`}
        title={playlist.title}
        text={`${playlist.title} — Made with Bow Down Visuals`}
        contentType="other"
        contentId={playlist.id}
        compact
      />
    </div>
  );
}

export default function Search() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  usePageTitle(t("common.search"), t("discoverySearch.search_bow_down_visuals_find_creators_songs"));
  const [location] = useLocation();
  const initialQ = useMemo(() => {
    const m = /[?&]q=([^&]*)/.exec(location);
    return m ? decodeURIComponent(m[1].replace(/\+/g, " ")) : "";
  }, [location]);

  const [q, setQ] = useState(initialQ);
  const [committedQ, setCommittedQ] = useState(initialQ);
  const [type, setType] = useState<SearchType>("all");
  const [vertical, setVertical] = useState<VerticalKey | "all">("all");
  const [genre, setGenre] = useState<string | null>(null);
  const [genres, setGenres] = useState<Array<{ genre: string; items: number }>>([]);
  const [data, setData] = useState<SearchPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  // Genre chips follow the vertical filter.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const d = await getJson<{ genres: Array<{ genre: string; items: number }> }>(
        `/api/discovery/genres${vertical === "all" ? "" : `?vertical=${vertical}`}`
      );
      if (!cancelled) setGenres((Array.isArray(d?.genres) ? d.genres : []).slice(0, 12));
    })();
    return () => {
      cancelled = true;
    };
  }, [vertical]);

  useEffect(() => {
    if (!committedQ.trim()) {
      setData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(async () => {
      const params = new URLSearchParams({
        q: committedQ.trim(),
        type,
        ...(vertical !== "all" ? { vertical } : {}),
        ...(genre ? { genre } : {}),
      });
      const d = await getJson<SearchPayload>(`/api/discovery/search?${params}`);
      if (!cancelled) {
        // getJson returns null ONLY on failure — that is a load error,
        // not "no hits". NoSearchResults renders only for a real
        // successful payload with zero results.
        if (!d) setLoadError(true); else { setLoadError(false); setData(d); }
        setLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [committedQ, type, vertical, genre, retryNonce]);

  const creatorIds = useMemo(() => (data?.creators ?? []).map((c) => c.id), [data]);
  const followStates = useFollowStates(creatorIds);

  const hasResults =
    !!data &&
    ((data.creators?.length ?? 0) + (data.tracks?.length ?? 0) + (data.videos?.length ?? 0) + (data.playlists?.length ?? 0) > 0);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-6">
      <div className="mb-6 text-center">
        <h1 className="text-3xl font-black tracking-tight md:text-4xl">
          {t("discoverySearch.search_the")} <span className="bg-gradient-to-b from-[#ffe9a8] to-[#c9a84c] bg-clip-text text-transparent">{t("discoverySearch.creator_universe")}</span>
        </h1>
        <p className="mt-2 text-sm text-white/50">
          {t("discoverySearch.creators_audio_videos_playlists_one_box_the")}
        </p>
      </div>

      {/* Search box */}
      <form
        className="mx-auto mb-5 flex max-w-2xl items-center gap-2 rounded-full border border-[#c9a84c]/30 bg-black/50 p-2 pl-5 focus-within:border-[#e8c86a]/60"
        onSubmit={(e) => {
          e.preventDefault();
          setCommittedQ(q);
        }}
      >
        <SearchIcon className="h-5 w-5 shrink-0 text-[#e8c86a]" />
        <input aria-label={t("worldSocialDesk.exploreSearchPlaceholder")}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setCommittedQ(e.target.value);
          }}
          placeholder={t("worldSocialDesk.exploreSearchPlaceholder")}
          className="w-full bg-transparent text-white placeholder:text-white/50 focus:outline-none"
        />
        {loading && <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#e8c86a]" />}
      </form>

      {/* Type tabs */}
      <div className="mb-4 flex flex-wrap justify-center gap-2">
        {TYPE_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setType(t.key)}
            className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-bold transition-all ${
              type === t.key
                ? "bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black"
                : "border border-white/15 bg-white/5 text-white/60 hover:border-[#e8c86a]/40 hover:text-white"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Vertical chips */}
      <div className="mb-3 flex flex-wrap justify-center gap-2">
        <button
          onClick={() => setVertical("all")}
          className={`rounded-full px-3 py-1 text-xs font-bold ${vertical === "all" ? "bg-white/15 text-white" : "text-white/40 hover:text-white"}`}
        >
          {t("worldDiscoveryBrowse.allLanes")}
        </button>
        {VERTICALS.map((v) => (
          <button aria-pressed={vertical === v}
            key={v}
            onClick={() => setVertical(vertical === v ? "all" : v)}
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              vertical === v ? "bg-[#e8c86a] text-black" : "text-white/40 hover:text-white"
            }`}
          >
            {VERTICAL_META[v].label}
          </button>
        ))}
      </div>

      {/* Genre chips */}
      {genres.length > 0 && (
        <div className="mb-8 flex flex-wrap justify-center gap-2">
          {genres.map((g) => (
            <button aria-pressed={genre === g.genre}
              key={g.genre}
              onClick={() => setGenre(genre === g.genre ? null : g.genre)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                genre === g.genre
                  ? "border-[#e8c86a] bg-[#e8c86a]/15 text-[#e8c86a]"
                  : "border-white/10 text-white/40 hover:border-white/25 hover:text-white"
              }`}
            >
              {g.genre}
            </button>
          ))}
        </div>
      )}

      {/* Results */}
      {!committedQ.trim() ? (
        <NoSearchResults q="" />
      ) : loading && !data ? (
        <div className="grid gap-8 lg:grid-cols-2">
          <ChartSkeleton rows={5} />
          <div className="grid grid-cols-2 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        </div>
      ) : loadError ? (
        <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
          <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
          <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("discoverySearch.couldn_t_run_that_search")}</p>
          <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("discoverySearch.something_went_wrong_on_our_end_that_s_not")}</p>
          <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110">
            <RotateCcw className="h-4 w-4" /> {t("shop.retryLoad")}
          </button>
        </div>
      ) : !hasResults ? (
        <NoSearchResults q={committedQ.trim()} />
      ) : (
        <div className="grid gap-10 lg:grid-cols-2">
          <div className="space-y-10">
            {(type === "all" || type === "creator") && (data?.creators?.length ?? 0) > 0 && (
              <section>
                <SectionHeader icon={<Users className="h-5 w-5" />} title={t("worldBoards.chTabCreators")} />
                <div className="grid grid-cols-2 gap-4">
                  {data!.creators!.map((c) => (
                    <CreatorCard key={c.id} creator={c} followState={followStates[c.id]} />
                  ))}
                </div>
              </section>
            )}
            {(type === "all" || type === "track") && (data?.tracks?.length ?? 0) > 0 && (
              <section>
                <SectionHeader icon={<Disc3 className="h-5 w-5" />} title={t("publish.kindAudio")} />
                <div className="grid gap-3">
                  {data!.tracks!.map((t) => (
                    <TrackRow key={t.id} track={t} />
                  ))}
                </div>
              </section>
            )}
          </div>
          <div className="space-y-10">
            {(type === "all" || type === "video") && (data?.videos?.length ?? 0) > 0 && (
              <section>
                <SectionHeader icon={<Clapperboard className="h-5 w-5" />} title={t("videoEditor.stockLibrary.typeVideo")} />
                <div className="grid gap-4 sm:grid-cols-2">
                  {data!.videos!.map((v) => (
                    <VideoCard key={v.id} video={v} />
                  ))}
                </div>
              </section>
            )}
            {(type === "all" || type === "playlist") && (data?.playlists?.length ?? 0) > 0 && (
              <section>
                <SectionHeader icon={<ListMusic className="h-5 w-5" />} title={t("playlistPitch.tabPlaylists")} />
                <div className="grid gap-3">
                  {data!.playlists!.map((pl) => (
                    <PlaylistCard key={pl.id} playlist={pl} />
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      {committedQ.trim() && vertical !== "all" && (
        <p className="mt-8 text-center text-sm text-white/40">
          {t("discoverySearch.browsing_the")} {verticalLabel(vertical)} lane?{" "}
          <Link href={`/vertical/${vertical}`} className="font-bold text-[#e8c86a] hover:underline">
            {t("discoverySearch.open_the")} {VERTICAL_META[vertical].label} {t("discoverySearch.hub")}
          </Link>
        </p>
      )}

      <CreateCta headline={t("discoverySearch.can_t_find_it_be_it")} />
    </div>
  );
}
