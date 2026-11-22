/**
 * ScenesDesk — the Community Hall's native Local Scenes desk
 * (stack1500 world parity wave #3, census item 16).
 *
 * The house's map of real local scenes, browsed in the room:
 * the directory of cities real creators declared, and each
 * city's page — its creators, its real upcoming shows, and
 * its own chart (today / this week / all time), counted by
 * the same rails as the main charts.
 *
 * Both rails are public — no account, no charge, guests
 * browse in full. The directory rule holds in the room: a
 * city exists here only because a real creator claimed it,
 * and an unknown city says "No scene here yet" plainly,
 * exactly like the website.
 *
 * Wave 6 (B6-05): the scene's creator rows act, exactly as
 * B5-03 made Discovery Browse's rows act — a FOLLOW toggle
 * on the ChartsBoard's follow seam (one batched state read,
 * the toggle folding the server's answer; members only) and
 * a creator-room door: the row walks the walker into that
 * creator's palace room, the in-World form of the 2D scene
 * page's CreatorCard profile link.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Plus } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  followRequest,
  followStateFromResponse,
  followUrl,
  normalizeFollowStates,
} from "@/lib/world/charts-board";
import { creatorRoomId } from "@/lib/world/palace-layout";
import {
  SCENE_WINDOWS,
  cityRowOf,
  fetchScene,
  fetchSceneDirectory,
  sceneDetailOf,
  scenesFollowingPath,
  type SceneCreatorRow,
  type SceneCityRow,
  type SceneDetail,
  type SceneWindow,
} from "@/lib/world/scenes-desk";

/* Window chips render through the catalog (worldCreateMedia), keyed
   by the seam's window enum — the seam's own labels stay its en record. */
const WINDOW_LABEL_KEYS: Record<SceneWindow, string> = {
  today: "worldCreateMedia.scenesWindowToday",
  week: "worldCreateMedia.scenesWindowWeek",
  all: "worldCreateMedia.scenesWindowAll",
};

export function ScenesDesk({
  isLight,
  isGuest,
  onEnterRoom,
}: {
  isLight: boolean;
  isGuest: boolean;
  onEnterRoom?: (roomId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { getAccessToken } = useAuth();
  const authHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const token = await getAccessToken().catch(() => null);
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [getAccessToken]);
  const [cities, setCities] = useState<SceneCityRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [windowKey, setWindowKey] = useState<SceneWindow>("all");
  const [detail, setDetail] = useState<SceneDetail | null>(null);
  const [detailState, setDetailState] = useState<"idle" | "loading" | "ready" | "noscene">("idle");
  /* Follow state for the scene's creator rows (Wave 6, B6-05) —
     the B5-03 / ChartsBoard pattern: one batched read, members
     only; a toggle's server answer settles the row either way. */
  const [followStates, setFollowStates] = useState<Record<string, boolean>>({});
  const [followBusy, setFollowBusy] = useState<string | null>(null);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const cardCls = isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5";
  const chipCls = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
      active
        ? "border-[#d4af37] bg-[#d4af37] text-black"
        : isLight
          ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
          : "border-white/15 text-white/75 hover:text-white"
    }`;
  const errCls = `text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`;

  const loadDirectory = useCallback(async () => {
    try {
      const rows = (await fetchSceneDirectory()).map(cityRowOf).filter((r): r is SceneCityRow => r !== null);
      setCities(rows);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const openCity = useCallback(async (slug: string, win: SceneWindow) => {
    setSelected(slug);
    setDetailState("loading");
    const page = await fetchScene(slug, win);
    const shaped = sceneDetailOf(page);
    if (!shaped) {
      setDetail(null);
      setDetailState("noscene");
      return;
    }
    setDetail(shaped);
    setDetailState("ready");
  }, []);

  useEffect(() => {
    if (selected) void openCity(selected, windowKey);
  }, [selected, windowKey, openCity]);

  /* The follow-state seed for the scene on show: every creator
     row in the city's page, one batched read — the pages'
     useFollowStates pattern, via the B5-03 seam. A failed seed
     is tolerated by design: the toggle settles from its own
     response (the ChartsBoard fold). */
  const creatorKey = (detail?.creators ?? []).map((c) => c.profileId).join(",");
  useEffect(() => {
    if (isGuest || !creatorKey) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(scenesFollowingPath(creatorKey.split(",")), {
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
  const toggleFollow = async (c: SceneCreatorRow) => {
    if (followBusy) return;
    const following = followStates[c.profileId] === true;
    setFollowBusy(c.profileId);
    try {
      const { method } = followRequest(following);
      const res = await fetch(followUrl(c.profileId, following), {
        method,
        headers: await authHeaders(),
      });
      const state = followStateFromResponse(await res.json().catch(() => null));
      if (res.ok && state) {
        setFollowStates((prev) => ({ ...prev, [c.profileId]: state.followed }));
      } else if (res.ok) {
        setFollowStates((prev) => ({ ...prev, [c.profileId]: !following }));
      }
    } catch {
      /* the button just doesn't flip — no toast spam in-world */
    } finally {
      setFollowBusy(null);
    }
  };

  if (loadFailed) {
    return (
      <div className="space-y-3" data-testid="world-scenes-desk">
        <p className={`text-base font-black ${strong}`}>{t("worldCreateMedia.scenesTitle")}</p>
        <p className={errCls} data-testid="world-scenes-desk-failed">
          {t("worldCreateMedia.scenesLoadFailed")}
        </p>
        <button type="button" className={chipCls(false)} onClick={() => void loadDirectory()}>
          {t("worldCreateMedia.tryAgain")}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="world-scenes-desk">
      <div>
        <p className={`text-base font-black ${strong}`}>{t("worldCreateMedia.scenesTitle")}</p>
        <p className={`text-xs ${muted}`}>
          {t("worldCreateMedia.scenesSubtitle")}
        </p>
      </div>

      {cities === null ? (
        <p className={`text-sm ${muted}`}>{t("worldCreateMedia.scenesReading")}</p>
      ) : cities.length === 0 ? (
        <p className={`text-sm ${muted}`} data-testid="world-scenes-desk-empty">
          {t("worldCreateMedia.scenesEmpty")}
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5" data-testid="world-scenes-desk-directory">
          {cities.map((city) => (
            <button
              key={city.slug}
              type="button"
              data-testid={`world-scenes-desk-city-${city.slug}`}
              className={chipCls(selected === city.slug)}
              onClick={() => setSelected(city.slug)}
            >
              {city.name} ·{" "}
              {t(
                city.creatorCount === 1
                  ? "worldCreateMedia.scenesCreatorOne"
                  : "worldCreateMedia.scenesCreatorsMany",
                { count: city.creatorCount },
              )}
              {city.showCount > 0
                ? ` · ${t("worldCreateMedia.scenesShows", { count: city.showCount })}`
                : ""}
            </button>
          ))}
        </div>
      )}

      {selected ? (
        <section>
          <div className="flex flex-wrap items-center gap-1.5">
            {SCENE_WINDOWS.map((w) => (
              <button
                key={w.key}
                type="button"
                data-testid={`world-scenes-desk-window-${w.key}`}
                className={chipCls(windowKey === w.key)}
                onClick={() => setWindowKey(w.key)}
              >
                {t(WINDOW_LABEL_KEYS[w.key])}
              </button>
            ))}
            <button type="button" className={`ml-auto ${chipCls(false)}`} onClick={() => setSelected(null)}>
              {t("worldCreateMedia.scenesAllScenes")}
            </button>
          </div>

          {detailState === "loading" ? (
            <p className={`mt-2 text-sm ${muted}`}>{t("worldCreateMedia.scenesOpening")}</p>
          ) : detailState === "noscene" ? (
            <p className={`mt-2 text-sm ${muted}`} data-testid="world-scenes-desk-noscene">
              {t("worldCreateMedia.scenesNoScene")}
            </p>
          ) : detail ? (
            <div className="mt-3 space-y-4" data-testid="world-scenes-desk-detail">
              <p className={`text-sm font-bold ${strong}`}>
                {t("worldCreateMedia.scenesCountsLine", {
                  name: detail.name,
                  creators: detail.counts.creators,
                  shows: detail.counts.shows,
                  tracks: detail.counts.tracks,
                  videos: detail.counts.videos,
                })}
              </p>

              <div>
                <p className={`text-sm font-bold ${strong}`}>{t("worldCreateMedia.scenesCreatorsHeading")}</p>
                {detail.creators.length === 0 ? (
                  <p className={`mt-1 text-sm ${muted}`}>{t("worldCreateMedia.scenesNoCreators")}</p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {detail.creators.map((c) => {
                      const following = followStates[c.profileId] === true;
                      const face = (
                        <>
                          <span className={`text-sm font-bold ${strong}`}>{c.displayName}</span>
                          <span className={`ml-2 text-xs ${muted}`}>
                            {c.vertical ? `${c.vertical} · ` : ""}
                            {t("worldCreateMedia.scenesFollowersPlays", {
                              followers: c.followerCount.toLocaleString(i18n.language),
                              plays: c.totalPlays.toLocaleString(i18n.language),
                            })}
                          </span>
                        </>
                      );
                      return (
                        <li
                          key={c.profileId}
                          data-testid="world-scenes-desk-creator"
                          className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${cardCls}`}
                        >
                          {onEnterRoom && c.slug ? (
                            <button
                              type="button"
                              data-testid="world-scenes-desk-creator-door"
                              aria-label={t("worldDiscoveryBrowse.creatorRoomAria", { name: c.displayName })}
                              onClick={() => onEnterRoom(creatorRoomId(c.slug))}
                              className="min-w-0 flex-1 text-left"
                            >
                              {face}
                            </button>
                          ) : (
                            <span className="min-w-0 flex-1">{face}</span>
                          )}
                          {!isGuest ? (
                            <button
                              type="button"
                              data-testid="world-scenes-desk-follow"
                              onClick={() => void toggleFollow(c)}
                              disabled={followBusy === c.profileId}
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
                          ) : onEnterRoom && c.slug ? (
                            <ChevronRight className="h-4 w-4 shrink-0 text-[#d4af37]" />
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div>
                <p className={`text-sm font-bold ${strong}`}>{t("worldCreateMedia.scenesComingUp")}</p>
                {detail.shows.length === 0 ? (
                  <p className={`mt-1 text-sm ${muted}`}>{t("worldCreateMedia.scenesNoShows")}</p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {detail.shows.map((s) => (
                      <li key={s.id} className={`rounded-xl border px-3 py-2 ${cardCls}`}>
                        <span className={`text-sm font-bold ${strong}`}>{s.venue}</span>
                        <span className={`ml-2 text-xs ${muted}`}>
                          {s.dateLabel}
                          {s.displayName ? ` · ${s.displayName}` : ""}
                          {s.status ? ` · ${s.status}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <p className={`text-sm font-bold ${strong}`}>{t("worldCreateMedia.scenesChartTracks")}</p>
                  {detail.tracks.length === 0 ? (
                    <p className={`mt-1 text-sm ${muted}`}>{t("worldCreateMedia.scenesNoTracks")}</p>
                  ) : (
                    <ol className="mt-2 space-y-1">
                      {detail.tracks.map((track, i) => (
                        <li key={track.id} className={`text-sm ${muted}`}>
                          <span className={`font-bold ${strong}`}>{i + 1}.</span> {track.title}
                          {track.genre ? ` · ${track.genre}` : ""} —{" "}
                          {t("worldCreateMedia.scenesPlaysLikes", {
                            plays: track.plays.toLocaleString(i18n.language),
                            likes: track.likes.toLocaleString(i18n.language),
                          })}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
                <div>
                  <p className={`text-sm font-bold ${strong}`}>{t("worldCreateMedia.scenesChartVideos")}</p>
                  {detail.videos.length === 0 ? (
                    <p className={`mt-1 text-sm ${muted}`}>{t("worldCreateMedia.scenesNoVideos")}</p>
                  ) : (
                    <ol className="mt-2 space-y-1">
                      {detail.videos.map((v, i) => (
                        <li key={v.id} className={`text-sm ${muted}`}>
                          <span className={`font-bold ${strong}`}>{i + 1}.</span> {v.title}
                          {v.genre ? ` · ${v.genre}` : ""} —{" "}
                          {t("worldCreateMedia.scenesViewsLikes", {
                            views: v.plays.toLocaleString(i18n.language),
                            likes: v.likes.toLocaleString(i18n.language),
                          })}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
