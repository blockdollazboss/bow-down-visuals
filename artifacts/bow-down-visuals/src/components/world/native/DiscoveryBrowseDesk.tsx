import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight, Compass, Disc3, Flame, Music2, Play, Plus, Sparkles, Tags, Users, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { NativeCard } from "@/components/world/native/NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import { VERTICALS, VERTICAL_META, isVerticalKey } from "@/lib/verticals";
import {
  followRequest,
  followStateFromResponse,
  followUrl,
  normalizeFollowStates,
} from "@/lib/world/charts-board";
import { creatorRoomId } from "@/lib/world/palace-layout";
import {
  DISCOVERY_VERTICALS_PATH,
  discoveryFollowingPath,
  discoveryGenreDetailEmpty,
  discoveryGenrePath,
  discoveryGenresPath,
  discoveryVerticalDetailEmpty,
  discoveryVerticalPath,
  fmtDiscoveryCount,
  parseDiscoveryGenreDetail,
  parseDiscoveryGenres,
  parseDiscoveryVerticalDetail,
  parseDiscoveryVerticals,
  type DiscoveryCreator,
  type DiscoveryGenreDetail,
  type DiscoveryGenreRow,
  type DiscoveryVerticalDetail,
  type DiscoveryVerticalStat,
} from "@/lib/world/discovery-browse";

/* ─── Discovery Browse, in-World (Stack 50 wave 4, B4-09) ─────
   The 2D discovery taxonomy — /browse (lanes), /genres (every
   flavor), /genre/:genre and /vertical/:vertical (one hub
   each) — had no World surface: a walker could search
   (ExploreDesk) or read charts, but never browse the catalog
   the way the site organizes it. This desk stacks in the
   Community Hall right beside ExploreDesk, on the pages' own
   public rails (lib/world/discovery-browse.ts is the seam).
   Picking a lane or a genre drills into its hub IN the panel —
   creators, tracks, videos, fresh drops, rising — and a row
   whose rail sent a media URL plays in-World (the inline
   player, the HashtagDesk pattern); rows without one render
   the way ExploreDesk renders its items, as named rows in the
   room. Nothing ejects to the 2D pages. Guests browse too —
   the rails are public, exactly as the pages are.
   Honest states: each list and each hub loads, fails (error +
   retry, never dressed as an empty lane), or reads empty on
   its own.
   Wave 5 (B5-03): the creator rows act — a FOLLOW toggle on
   the ChartsBoard's follow seam (the pages' useFollowStates
   pattern: one batched state read, the toggle folding the
   server's answer; members only, exactly as the Charts board
   gates it) and a PROFILE DOOR: the name/avatar walks the
   walker into that creator's palace room, the in-World form
   of the 2D CreatorCard's /artist/:slug link. */

type ListState<T> = { kind: "loading" } | { kind: "error" } | { kind: "ready"; rows: T[] };
type View = { kind: "home" } | { kind: "genre"; genre: string } | { kind: "vertical"; key: string };
type DetailState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; genre: DiscoveryGenreDetail }
  | { kind: "ready"; vertical: DiscoveryVerticalDetail };
type Playing = { kind: "track" | "video"; title: string; url: string } | null;

export function DiscoveryBrowseDesk({
  isLight,
  isGuest,
  onEnterRoom,
}: {
  isLight: boolean;
  isGuest: boolean;
  onEnterRoom?: (roomId: string) => void;
}) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const authHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const token = await getAccessToken().catch(() => null);
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [getAccessToken]);
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const rowCls = `flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition bdv-touch-target ${
    isLight ? "border-[#C9A84C]/40 bg-white/50 hover:bg-white/80" : "border-white/10 bg-white/5 hover:bg-white/10"
  }`;
  const chipCls = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
      active
        ? "border-[#d4af37] bg-[#d4af37]/15 text-[#d4af37]"
        : isLight
          ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
          : "border-white/15 text-white/75 hover:text-white"
    }`;
  const headingCls = `text-xs font-black uppercase tracking-[0.12em] ${muted}`;

  const [verticals, setVerticals] = useState<ListState<DiscoveryVerticalStat>>({ kind: "loading" });
  const [genres, setGenres] = useState<ListState<DiscoveryGenreRow>>({ kind: "loading" });
  const [genreFilter, setGenreFilter] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: "home" });
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [playing, setPlaying] = useState<Playing>(null);
  /* Follow state for the creator rows on show (B5-03) — the
     ChartsBoard's pattern: one batched read, members only; a
     toggle's server answer settles the row either way. */
  const [followStates, setFollowStates] = useState<Record<string, boolean>>({});
  const [followBusy, setFollowBusy] = useState<string | null>(null);

  const loadVerticals = useCallback(async () => {
    setVerticals({ kind: "loading" });
    try {
      const res = await fetch(DISCOVERY_VERTICALS_PATH);
      if (!res.ok) throw new Error(`verticals ${res.status}`);
      const parsed = parseDiscoveryVerticals(await res.json().catch(() => null));
      if (!parsed) throw new Error("verticals shape");
      setVerticals({ kind: "ready", rows: parsed });
    } catch {
      setVerticals({ kind: "error" });
    }
  }, []);

  const loadGenres = useCallback(async () => {
    setGenres({ kind: "loading" });
    try {
      const res = await fetch(discoveryGenresPath(genreFilter));
      if (!res.ok) throw new Error(`genres ${res.status}`);
      const parsed = parseDiscoveryGenres(await res.json().catch(() => null));
      if (!parsed) throw new Error("genres shape");
      setGenres({ kind: "ready", rows: parsed });
    } catch {
      setGenres({ kind: "error" });
    }
  }, [genreFilter]);

  useEffect(() => { void loadVerticals(); }, [loadVerticals]);
  useEffect(() => { void loadGenres(); }, [loadGenres]);

  /* The follow-state seed for the hub on show: every creator
     row across the hub's shelves (creators + rising), one
     batched read — the pages' useFollowStates pattern. */
  const detailCreators: DiscoveryCreator[] =
    detail?.kind === "ready"
      ? "genre" in detail
        ? detail.genre.creators
        : [...detail.vertical.creators, ...detail.vertical.rising]
      : [];
  const creatorKey = detailCreators.map((c) => c.id).join(",");
  useEffect(() => {
    if (isGuest || !creatorKey) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(discoveryFollowingPath(creatorKey.split(",")), {
          headers: await authHeaders(),
        });
        if (!res.ok) return;
        const states = normalizeFollowStates(await res.json());
        if (!cancelled) setFollowStates((prev) => ({ ...prev, ...states }));
      } catch {
        /* unknown state — the toggle still works off the response */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creatorKey, isGuest]);

  /* The follow toggle — the ChartsBoard's fold, verbatim: the
     server's answer settles the row; on failure nothing flips. */
  const toggleFollow = async (c: DiscoveryCreator) => {
    if (followBusy) return;
    const following = followStates[c.id] === true;
    setFollowBusy(c.id);
    try {
      const { method } = followRequest(following);
      const res = await fetch(followUrl(c.id, following), {
        method,
        headers: await authHeaders(),
      });
      const state = followStateFromResponse(await res.json().catch(() => null));
      if (res.ok && state) {
        setFollowStates((prev) => ({ ...prev, [c.id]: state.followed }));
      } else if (res.ok) {
        setFollowStates((prev) => ({ ...prev, [c.id]: !following }));
      }
    } catch {
      /* the button just doesn't flip — no toast spam in-world */
    } finally {
      setFollowBusy(null);
    }
  };

  const openGenre = async (genre: string) => {
    setView({ kind: "genre", genre });
    setDetail({ kind: "loading" });
    setPlaying(null);
    try {
      const res = await fetch(discoveryGenrePath(genre, genreFilter));
      if (!res.ok) throw new Error(`genre ${res.status}`);
      const parsed = parseDiscoveryGenreDetail(await res.json().catch(() => null));
      if (!parsed) throw new Error("genre shape");
      setDetail({ kind: "ready", genre: parsed });
    } catch {
      setDetail({ kind: "error" });
    }
  };

  const openVertical = async (key: string) => {
    setView({ kind: "vertical", key });
    setDetail({ kind: "loading" });
    setPlaying(null);
    try {
      const res = await fetch(discoveryVerticalPath(key));
      if (!res.ok) throw new Error(`vertical ${res.status}`);
      const parsed = parseDiscoveryVerticalDetail(await res.json().catch(() => null));
      if (!parsed) throw new Error("vertical shape");
      setDetail({ kind: "ready", vertical: parsed });
    } catch {
      setDetail({ kind: "error" });
    }
  };

  const retryDetail = () => {
    if (view.kind === "genre") void openGenre(view.genre);
    if (view.kind === "vertical") void openVertical(view.key);
  };

  const statFor = (key: string) =>
    verticals.kind === "ready" ? verticals.rows.find((s) => s.key === key) : undefined;
  const verticalLabel = (key: string) =>
    statFor(key)?.label ?? (isVerticalKey(key) ? VERTICAL_META[key].label : key);

  const creatorRow = (c: DiscoveryGenreDetail["creators"][number]) => {
    const following = followStates[c.id] === true;
    const face = (
      <>
        {c.avatarUrl ? (
          <img src={c.avatarUrl} alt={c.displayName} className="h-9 w-9 shrink-0 rounded-full object-cover" loading="lazy" />
        ) : (
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${isLight ? "bg-[#F3E9CF]" : "bg-white/10"}`}>
            <Users className="h-4 w-4 text-[#d4af37]" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-sm font-bold ${strong}`}>{c.displayName}</span>
          <span className={`block text-xs ${muted}`}>
            @{c.slug} · {t("worldDiscoveryBrowse.followersLine", { count: fmtDiscoveryCount(c.followerCount) })}
          </span>
        </span>
      </>
    );
    return (
      <div key={c.id} data-testid="world-discovery-browse-creator" className={rowCls}>
        {onEnterRoom ? (
          <button
            type="button"
            data-testid="world-discovery-browse-creator-door"
            aria-label={t("worldDiscoveryBrowse.creatorRoomAria", { name: c.displayName })}
            onClick={() => onEnterRoom(creatorRoomId(c.slug))}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            {face}
          </button>
        ) : (
          face
        )}
        {!isGuest ? (
          <button
            type="button"
            data-testid="world-discovery-browse-follow"
            onClick={() => void toggleFollow(c)}
            disabled={followBusy === c.id}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
              following
                ? isLight
                  ? "border border-[#7A5A12]/30 text-[#6B5B36]"
                  : "border border-white/15 text-white/75"
                : "bg-[#d4af37] text-black hover:scale-105 disabled:opacity-50"
            }`}
          >
            {following ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {following ? t("worldBoards.chFollowing") : t("worldBoards.chFollow")}
          </button>
        ) : onEnterRoom ? (
          <ChevronRight className="h-4 w-4 shrink-0 text-[#d4af37]" />
        ) : null}
      </div>
    );
  };

  const creatorRows = (rows: DiscoveryGenreDetail["creators"]) => (
    <div className="space-y-2">
      <p className={`inline-flex items-center gap-1.5 ${headingCls}`}>
        <Users className="h-3.5 w-3.5" /> {t("worldDiscoveryBrowse.creatorsHeading")}
      </p>
      {rows.map(creatorRow)}
    </div>
  );

  const trackRows = (rows: DiscoveryGenreDetail["tracks"]) => (
    <div className="space-y-2">
      <p className={`inline-flex items-center gap-1.5 ${headingCls}`}>
        <Disc3 className="h-3.5 w-3.5" /> {t("worldDiscoveryBrowse.tracksHeading")}
      </p>
      {rows.map((track) => {
        const inner = (
          <>
            {track.artworkUrl ? (
              <img src={track.artworkUrl} alt={track.title} className="h-10 w-10 shrink-0 rounded-lg object-cover" loading="lazy" />
            ) : (
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${isLight ? "bg-[#F3E9CF]" : "bg-white/10"}`}>
                <Music2 className="h-4 w-4 text-[#d4af37]" />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-sm font-bold ${strong}`}>{track.title}</span>
              <span className={`block text-xs ${muted}`}>
                {track.creatorName ? `${t("worldDiscoveryBrowse.byCreator", { name: track.creatorName })} · ` : ""}
                {t("worldDiscoveryBrowse.playsLine", { count: fmtDiscoveryCount(track.playCount) })}
              </span>
            </span>
            {track.audioUrl ? <Play className="h-4 w-4 shrink-0 text-[#d4af37]" /> : null}
          </>
        );
        return track.audioUrl ? (
          <button
            key={track.id}
            type="button"
            data-testid="world-discovery-browse-track"
            className={rowCls}
            onClick={() => setPlaying({ kind: "track", title: track.title, url: track.audioUrl! })}
          >
            {inner}
          </button>
        ) : (
          <div key={track.id} data-testid="world-discovery-browse-track" className={rowCls}>
            {inner}
          </div>
        );
      })}
    </div>
  );

  const videoRows = (rows: DiscoveryGenreDetail["videos"]) => (
    <div className="space-y-2">
      <p className={headingCls}>{t("worldDiscoveryBrowse.videosHeading")}</p>
      {rows.map((video) => {
        const inner = (
          <>
            {video.thumbnailUrl ? (
              <img src={video.thumbnailUrl} alt={video.title} className="h-10 w-12 shrink-0 rounded-lg object-cover" loading="lazy" />
            ) : (
              <span className={`flex h-10 w-12 shrink-0 items-center justify-center rounded-lg ${isLight ? "bg-[#F3E9CF]" : "bg-white/10"}`}>
                <Play className="h-4 w-4 text-[#d4af37]" />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-sm font-bold ${strong}`}>{video.title}</span>
              <span className={`block text-xs ${muted}`}>
                {video.creatorName ? `${t("worldDiscoveryBrowse.byCreator", { name: video.creatorName })} · ` : ""}
                {t("worldDiscoveryBrowse.viewsLine", { count: fmtDiscoveryCount(video.viewCount) })}
              </span>
            </span>
            {video.videoUrl ? <Play className="h-4 w-4 shrink-0 text-[#d4af37]" /> : null}
          </>
        );
        return video.videoUrl ? (
          <button
            key={video.id}
            type="button"
            data-testid="world-discovery-browse-video"
            className={rowCls}
            onClick={() => setPlaying({ kind: "video", title: video.title, url: video.videoUrl! })}
          >
            {inner}
          </button>
        ) : (
          <div key={video.id} data-testid="world-discovery-browse-video" className={rowCls}>
            {inner}
          </div>
        );
      })}
    </div>
  );

  const player = playing ? (
    <div
      className={`space-y-2 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}
      data-testid="world-discovery-browse-player"
    >
      <div className="flex items-center justify-between gap-2">
        <p className={`truncate text-sm font-bold ${strong}`}>{playing.title}</p>
        <button
          type="button"
          className={`inline-flex shrink-0 items-center gap-1 text-xs font-bold ${muted}`}
          onClick={() => setPlaying(null)}
          aria-label={t("worldDiscoveryBrowse.closePlayer")}
        >
          <X className="h-3.5 w-3.5" /> {t("worldDiscoveryBrowse.closePlayer")}
        </button>
      </div>
      {playing.kind === "track" ? (
        <audio controls autoPlay src={playing.url} className="w-full" />
      ) : (
        <video controls autoPlay src={playing.url} className="max-h-80 w-full rounded-lg bg-black" />
      )}
    </div>
  ) : null;

  return (
    <NativeCard isLight={isLight} title={t("worldDiscoveryBrowse.deskTitle")}>
      <div data-testid="world-discovery-browse-desk" className="space-y-4">
        <p className={`flex items-start gap-2 text-xs ${muted}`}>
          <Compass className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
          <span>{t("worldDiscoveryBrowse.tagline")}</span>
        </p>

        {view.kind !== "home" ? (
          <div className="space-y-3">
            <button
              type="button"
              data-testid="world-discovery-browse-back"
              className={chipCls(false)}
              onClick={() => { setView({ kind: "home" }); setDetail(null); setPlaying(null); }}
            >
              <ChevronLeft className="h-3.5 w-3.5" /> {t("worldDiscoveryBrowse.drillBack")}
            </button>
            <p className={`text-base font-black ${strong}`}>
              {view.kind === "genre" ? view.genre : verticalLabel(view.key)}
            </p>
            {detail?.kind === "loading" ? (
              <NativeLoadingState isLight={isLight} message={t("worldDiscoveryBrowse.loading")} />
            ) : detail?.kind === "error" ? (
              <div data-testid="world-discovery-browse-detail-failed">
                <NativeErrorState
                  isLight={isLight}
                  title={t("worldDiscoveryBrowse.loadFailedTitle")}
                  message={t("worldDiscoveryBrowse.loadFailedMessage")}
                  onRetry={retryDetail}
                />
              </div>
            ) : detail?.kind === "ready" && "genre" in detail ? (
              <>
                {player}
                {discoveryGenreDetailEmpty(detail.genre) ? (
                  <NativeEmptyState isLight={isLight} message={t("worldDiscoveryBrowse.genreEmpty", { genre: detail.genre.genre })} />
                ) : (
                  <>
                    {detail.genre.creators.length > 0 ? creatorRows(detail.genre.creators) : null}
                    {detail.genre.tracks.length > 0 ? trackRows(detail.genre.tracks) : null}
                    {detail.genre.videos.length > 0 ? videoRows(detail.genre.videos) : null}
                  </>
                )}
              </>
            ) : detail?.kind === "ready" && "vertical" in detail ? (
              <>
                {player}
                {discoveryVerticalDetailEmpty(detail.vertical) ? (
                  <NativeEmptyState isLight={isLight} message={t("worldDiscoveryBrowse.verticalEmpty", { name: detail.vertical.label })} />
                ) : (
                  <>
                    {detail.vertical.fresh.length > 0 ? (
                      <div className="space-y-2">
                        <p className={`inline-flex items-center gap-1.5 ${headingCls}`}>
                          <Sparkles className="h-3.5 w-3.5" /> {t("worldDiscoveryBrowse.freshHeading")}
                        </p>
                        {detail.vertical.fresh.map((f) => (
                          <div key={`${f.kind}-${f.id}`} data-testid="world-discovery-browse-fresh" className={rowCls}>
                            <span className="min-w-0 flex-1">
                              <span className={`block truncate text-sm font-bold ${strong}`}>{f.title}</span>
                              <span className={`block text-xs ${muted}`}>
                                {f.creatorName ? `${t("worldDiscoveryBrowse.byCreator", { name: f.creatorName })} · ` : ""}
                                {t("worldDiscoveryBrowse.playsLine", { count: fmtDiscoveryCount(f.playCount) })}
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {detail.vertical.creators.length > 0 ? creatorRows(detail.vertical.creators) : null}
                    {detail.vertical.tracks.length > 0 ? trackRows(detail.vertical.tracks) : null}
                    {detail.vertical.videos.length > 0 ? videoRows(detail.vertical.videos) : null}
                    {detail.vertical.rising.length > 0 ? (
                      <div className="space-y-2">
                        <p className={`inline-flex items-center gap-1.5 ${headingCls}`}>
                          <Flame className="h-3.5 w-3.5" /> {t("worldDiscoveryBrowse.risingHeading")}
                        </p>
                        {detail.vertical.rising.map(creatorRow)}
                      </div>
                    ) : null}
                  </>
                )}
              </>
            ) : null}
          </div>
        ) : (
          <>
            {/* ── Lanes (the /browse grid) ── */}
            <div className="space-y-2" data-testid="world-discovery-browse-verticals">
              <p className={headingCls}>{t("worldDiscoveryBrowse.verticalsHeading")}</p>
              {verticals.kind === "loading" ? (
                <NativeLoadingState isLight={isLight} message={t("worldDiscoveryBrowse.loading")} />
              ) : verticals.kind === "error" ? (
                <div data-testid="world-discovery-browse-verticals-failed">
                  <NativeErrorState
                    isLight={isLight}
                    title={t("worldDiscoveryBrowse.loadFailedTitle")}
                    message={t("worldDiscoveryBrowse.loadFailedMessage")}
                    onRetry={() => void loadVerticals()}
                  />
                </div>
              ) : verticals.rows.length === 0 ? (
                <NativeEmptyState isLight={isLight} message={t("worldDiscoveryBrowse.emptyVerticals")} />
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {VERTICALS.map((key) => {
                    const stat = statFor(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        data-testid="world-discovery-browse-vertical"
                        className={rowCls}
                        onClick={() => void openVertical(key)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate text-sm font-bold ${strong}`}>{verticalLabel(key)}</span>
                          <span className={`block text-xs ${muted}`}>{VERTICAL_META[key].tagline}</span>
                          {stat ? (
                            <span className={`block text-xs ${muted}`}>
                              {t("worldDiscoveryBrowse.creatorsLine", {
                                creators: fmtDiscoveryCount(stat.creators),
                                plays: fmtDiscoveryCount(stat.plays),
                              })}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ── Genres (the /genres grid, lane-filtered) ── */}
            <div className="space-y-2" data-testid="world-discovery-browse-genres">
              <p className={`inline-flex items-center gap-1.5 ${headingCls}`}>
                <Tags className="h-3.5 w-3.5" /> {t("worldDiscoveryBrowse.genresHeading")}
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  data-testid="world-discovery-browse-genre-filter-all"
                  className={chipCls(genreFilter === null)}
                  aria-pressed={genreFilter === null}
                  onClick={() => setGenreFilter(null)}
                >
                  {t("worldDiscoveryBrowse.allLanes")}
                </button>
                {VERTICALS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    data-testid={`world-discovery-browse-genre-filter-${key}`}
                    className={chipCls(genreFilter === key)}
                    aria-pressed={genreFilter === key}
                    onClick={() => setGenreFilter(key)}
                  >
                    {VERTICAL_META[key].label}
                  </button>
                ))}
              </div>
              {genres.kind === "loading" ? (
                <NativeLoadingState isLight={isLight} message={t("worldDiscoveryBrowse.loading")} />
              ) : genres.kind === "error" ? (
                <div data-testid="world-discovery-browse-genres-failed">
                  <NativeErrorState
                    isLight={isLight}
                    title={t("worldDiscoveryBrowse.loadFailedTitle")}
                    message={t("worldDiscoveryBrowse.loadFailedMessage")}
                    onRetry={() => void loadGenres()}
                  />
                </div>
              ) : genres.rows.length === 0 ? (
                <NativeEmptyState isLight={isLight} message={t("worldDiscoveryBrowse.emptyGenres")} />
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {genres.rows.map((g) => (
                    <button
                      key={g.genre}
                      type="button"
                      data-testid="world-discovery-browse-genre"
                      className={chipCls(false)}
                      onClick={() => void openGenre(g.genre)}
                    >
                      {g.genre} · {t("worldDiscoveryBrowse.genreItemsLine", { count: fmtDiscoveryCount(g.items) })}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </NativeCard>
  );
}
