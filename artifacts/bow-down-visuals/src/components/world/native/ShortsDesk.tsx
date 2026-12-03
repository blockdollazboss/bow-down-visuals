import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BarChart3, Check, ChevronDown, ChevronUp, Columns2, Crown, HandCoins,
  Heart, Loader2, MessageCircle, Music2, Play, Plus, Scissors, Send,
  Share2, ShoppingBag, Volume2, VolumeX,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { NativeCard } from "@/components/world/native/NativeCard";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "@/components/world/native/NativeStates";
import { PortraitTip } from "@/components/world/native/PortraitTip";
import { ShortsBuy } from "@/components/world/native/ShortsBuy";
import { deskInputCls, useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import { ReportButton } from "@/components/social/ReportButton";
import { normalizeShortItem, normalizeShortsFeed } from "@/lib/shorts-data";
import {
  clipDuetsPath, isKingFeatured, kingFeatureRequest, normalizeKingDuetCandidates,
  withKingFeaturedAt, fetchKingDuetRail,
  type KingDuetCandidate, type KingDuetRail,
} from "@/lib/king-duet";
import { currentFanCode, playPathWithFanCode } from "@/lib/upg-fans";
import { parseTipPage, tipPagePath } from "@/lib/world/money-desks-2";
import { hashtagPayload, shortDuetPayload, shortSoundPayload, shortStitchPayload, type PanelPayload } from "@/lib/world/panel-payload";
import {
  MY_PROFILE_PATH, REFERRAL_CODE_PATH, creatorFollowPath, duetSettingsPath,
  fmtShortCount, memberActionAllowed, mergeFeedItems, normalizeShortChildren,
  normalizeShortComments, parseMyProfile, parseRefCode, seedShortIntoFeed,
  shortChildrenPath, shortCommentsPath, shortLikePath, shortPath, shortPlayPath,
  shortShareText, shortShareUrl, shortsFeedPath,
  type ShortChildRow, type ShortCommentRow,
} from "@/lib/world/shorts-desk";
import type { ShortItem } from "@/pages/shorts";

/* ─── Shorts, in-world (stack50 world parity, census item 1) ──────
   The Community Hall's Shorts desk: the whole /shorts surface,
   native in the palace — the For You feed as a player (watch,
   like, comment, follow, share), the duet / stitch / sound doors
   stepping through into the Visual Vibes editor on the same
   deep-link seeds the website's buttons carry, the tip jar and
   the priced download riding their in-world money rails, the
   owner's duet switch on their own shorts, and Duet the King
   with the house pick — every rail the page rides, ridden here
   (lib/world/shorts-desk.ts is the seam). Nothing bounces out to
   the 2D page; the one footer the station host adds is the
   standing transfer door, as everywhere.

   Guests watch — feed, comments as a reader, the King's rail —
   and every member action answers their reach with the sign-in
   ask in plain words (the palace's guest law), never a dead
   button. No rail on this desk charges Visual Bucs, so no
   CreditConfirm stands here; the dollar doors carry the same
   embedded checkout their twins carry. */

export function ShortsDesk({
  isLight,
  isGuest,
  onOpenStation,
}: {
  isLight: boolean;
  isGuest: boolean;
  onOpenStation?: (stationId: string, payload?: PanelPayload | null) => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const authHeaders = useDeskAuthHeaders();

  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [items, setItems] = useState<ShortItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [tick, setTick] = useState(0);

  const [myProfileId, setMyProfileId] = useState<string | null>(null);
  const [myIsOfficial, setMyIsOfficial] = useState(false);
  const [refCode, setRefCode] = useState("");
  const [guestNudge, setGuestNudge] = useState(false);
  const [shared, setShared] = useState(false);

  const [statsOpen, setStatsOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const [buyOpen, setBuyOpen] = useState(false);
  const [linkage, setLinkage] = useState<{ kind: "duet" | "stitch"; rows: ShortChildRow[]; loading: boolean; failed: boolean } | null>(null);
  const [tipJarFor, setTipJarFor] = useState<string | null>(null);
  const seenViews = useRef<Set<string>>(new Set());
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const item = items[active] ?? null;
  const isOwn = !!item && !!myProfileId && item.profile_id === myProfileId;

  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const mutedTx = isLight ? "text-[#6B5B36]" : "text-white/50";
  const pillBtn = `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37] ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:bg-white/60" : "border-white/15 text-white/80 hover:bg-white/10"
  }`;
  const goldBtn = "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-black text-black transition hover:scale-105 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]";

  /* ── The feed — the page's rail, personalized when signed in ── */
  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    (async () => {
      try {
        const headers = await authHeaders().catch(() => ({}));
        const res = await fetch(shortsFeedPath(null), { headers });
        if (!res.ok) throw new Error("feed");
        const data = normalizeShortsFeed(await res.json());
        if (cancelled) return;
        setItems(data.items);
        setCursor(data.next_cursor);
        setActive(0);
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("failed");
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  const loadMore = useCallback(async (): Promise<number> => {
    if (loadingMore || !cursor) return items.length;
    setLoadingMore(true);
    try {
      const headers = await authHeaders().catch(() => ({}));
      const res = await fetch(shortsFeedPath(cursor), { headers });
      if (!res.ok) return items.length;
      const data = normalizeShortsFeed(await res.json());
      const merged = mergeFeedItems(items, data.items);
      setItems(merged);
      setCursor(data.next_cursor && data.items.length > 0 ? data.next_cursor : null);
      return merged.length;
    } catch {
      return items.length;
    } finally {
      setLoadingMore(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor, loadingMore, items]);

  /* ── Who I am here: my profile (the duet switch, the house
        pick) and my share code — members only, silent for guests. */
  useEffect(() => {
    if (isGuest) { setMyProfileId(null); setMyIsOfficial(false); setRefCode(""); return; }
    let cancelled = false;
    (async () => {
      try {
        const headers = await authHeaders().catch(() => ({}));
        const res = await fetch(MY_PROFILE_PATH, { headers });
        if (!cancelled && res.ok) {
          const mine = parseMyProfile(await res.json());
          if (mine) { setMyProfileId(mine.id); setMyIsOfficial(mine.isOfficial); }
        }
      } catch { /* owner controls simply stay hidden */ }
      try {
        const headers = await authHeaders().catch(() => ({}));
        const res = await fetch(REFERRAL_CODE_PATH, { headers });
        if (!cancelled && res.ok) setRefCode(parseRefCode(await res.json()));
      } catch { /* share works without the ref */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGuest]);

  /* ── Per-short housekeeping: count the view once, close the
        drawers, probe the tip jar for this creator. ── */
  useEffect(() => {
    setStatsOpen(false);
    setCommentsOpen(false);
    setTipOpen(false);
    setBuyOpen(false);
    setLinkage(null);
    setGuestNudge(false);
    setShared(false);
    if (!item) { setTipJarFor(null); return; }
    if (!seenViews.current.has(item.id)) {
      seenViews.current.add(item.id);
      fetch(playPathWithFanCode(shortPlayPath(item.id), currentFanCode()), { method: "POST" }).catch(() => {});
      setItems((prev) => prev.map((p) => (p.id === item.id ? { ...p, view_count: p.view_count + 1 } : p)));
    }
    let cancelled = false;
    setTipJarFor(null);
    (async () => {
      try {
        const res = await fetch(tipPagePath(item.creator.slug));
        if (cancelled || !res.ok) return;
        const parsed = parseTipPage(await res.json());
        if (!cancelled && parsed) setTipJarFor(item.creator.slug);
      } catch { /* no tip jar — the door stays hidden */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  /* ── Navigation ── */
  const goPrev = () => setActive((a) => Math.max(0, a - 1));
  const goNext = async () => {
    if (active < items.length - 1) { setActive(active + 1); return; }
    if (cursor) {
      const total = await loadMore();
      if (total > items.length) setActive(items.length);
    }
  };

  /** A jump target (duet parent, a child, a King clip) joins the
   *  rail and plays — the in-world form of the page's ?start=. */
  const watchShort = useCallback(async (id: string) => {
    const at = items.findIndex((i) => i.id === id);
    if (at >= 0) { setActive(at); return; }
    try {
      const res = await fetch(shortPath(id));
      if (!res.ok) return;
      const data = (await res.json()) as { short?: unknown };
      const seeded = normalizeShortItem(data?.short);
      if (!seeded) return;
      const next = seedShortIntoFeed(items, seeded);
      setItems(next.items);
      setActive(next.index);
    } catch { /* the rail stands as it was */ }
  }, [items]);

  /* ── Member gate: a guest's reach gets the ask, in plain words. */
  const guardMember = (): boolean => {
    if (memberActionAllowed(isGuest)) return true;
    setGuestNudge(true);
    return false;
  };

  const patchItem = (id: string, patch: Partial<ShortItem>) =>
    setItems((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  /* ── Like / follow — the page's optimistic flips, rolled back
        whole when the rail says no. ── */
  const doLike = async () => {
    if (!item || !guardMember()) return;
    const next = !item.viewer_liked;
    const count = item.like_count + (next ? 1 : -1);
    patchItem(item.id, { viewer_liked: next, like_count: count });
    try {
      const res = await fetch(shortLikePath(item.id, next), {
        method: next ? "POST" : "DELETE",
        headers: { ...(await authHeaders()) },
      });
      if (!res.ok) throw new Error("like");
    } catch {
      patchItem(item.id, { viewer_liked: !next, like_count: item.like_count });
    }
  };

  const toggleFollow = async () => {
    if (!item || !guardMember()) return;
    const next = !item.viewer_following;
    patchItem(item.id, { viewer_following: next });
    try {
      const res = await fetch(creatorFollowPath(item.creator.id, next), {
        method: next ? "POST" : "DELETE",
        headers: { ...(await authHeaders()) },
      });
      if (!res.ok) throw new Error("follow");
    } catch {
      patchItem(item.id, { viewer_following: !next });
    }
  };

  const share = async () => {
    if (!item) return;
    const url = shortShareUrl(window.location.origin, item.id, refCode);
    const text = shortShareText(item.title, item.creator.display_name);
    if (navigator.share) {
      try { await navigator.share({ title: item.title, text, url }); return; } catch { /* dismissed */ }
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      setShared(true);
    } catch { /* nothing to show — the link stands unshared */ }
  };

  /* ── The editor doors — step through, seeded like the page. ── */
  const openEditor = (payload: PanelPayload) => {
    if (!guardMember()) return;
    onOpenStation?.("visual-vibes-editor", payload);
  };

  /* ── The owner's duet switch, on the video itself ── */
  const [duetSwitchError, setDuetSwitchError] = useState(false);
  const toggleDuets = async () => {
    if (!item) return;
    const next = !item.duets_enabled;
    setDuetSwitchError(false);
    patchItem(item.id, { duets_enabled: next });
    try {
      const res = await fetch(duetSettingsPath(item.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ duets_enabled: next }),
      });
      if (!res.ok) throw new Error("duet settings");
    } catch {
      patchItem(item.id, { duets_enabled: !next });
      setDuetSwitchError(true);
    }
  };

  /* ── Children linkage — who ran with this ── */
  const toggleLinkage = async (kind: "duet" | "stitch") => {
    if (!item) return;
    if (linkage?.kind === kind) { setLinkage(null); return; }
    setLinkage({ kind, rows: [], loading: true, failed: false });
    try {
      const res = await fetch(shortChildrenPath(item.id, kind));
      if (!res.ok) throw new Error("children");
      const rows = normalizeShortChildren(await res.json());
      setLinkage({ kind, rows, loading: false, failed: false });
    } catch {
      setLinkage({ kind, rows: [], loading: false, failed: true });
    }
  };

  return (
    <div data-testid="world-shorts-desk" className="flex flex-col gap-4">
      <NativeCard isLight={isLight} title={t("worldShorts.deskTitle")}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <p className={`flex-1 text-xs ${mutedTx}`}>{t("worldShorts.deskTagline")}</p>
          {!isGuest && onOpenStation ? (
            <button type="button" data-testid="world-shorts-make" onClick={() => onOpenStation("video-desk")} className={goldBtn}>
              <Plus className="h-3.5 w-3.5" /> {t("worldShorts.makeShort")}
            </button>
          ) : null}
        </div>

        {status === "loading" ? (
          <NativeLoadingState isLight={isLight} message={t("worldShorts.loading")} />
        ) : status === "failed" ? (
          <NativeErrorState
            isLight={isLight}
            title={t("worldShorts.loadErrorTitle")}
            message={t("worldShorts.loadErrorMessage")}
            onRetry={() => setTick((n) => n + 1)}
          />
        ) : items.length === 0 || !item ? (
          <NativeEmptyState isLight={isLight} message={t("worldShorts.emptyMessage")} detail={t("worldShorts.emptyDetail")} />
        ) : (
          <div data-testid="world-shorts-player">
            {/* The stage — one short at a time, like the page. */}
            <div className="relative mx-auto aspect-[9/16] w-full max-w-[330px] overflow-hidden rounded-xl bg-black">
              <video
                key={item.id}
                ref={videoRef}
                src={item.video_url}
                poster={item.thumbnail_url ?? undefined}
                aria-label={item.thumbnail_alt_text || item.title}
                className="h-full w-full object-contain"
                loop playsInline autoPlay muted={muted}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
              />
              <button
                type="button"
                data-testid="world-shorts-play-toggle"
                aria-label={playing ? t("worldShorts.pause") : t("worldShorts.play")}
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  if (v.paused) { v.play().catch(() => {}); } else { v.pause(); }
                }}
                className="absolute inset-0 block h-full w-full cursor-pointer appearance-none border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#d4af37]"
              />
              {!playing && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="rounded-full bg-black/60 p-4"><Play className="h-8 w-8 text-white" /></div>
                </div>
              )}
              <button type="button" onClick={() => setMuted((m) => !m)} aria-label={muted ? t("worldShorts.unmute") : t("worldShorts.mute")} aria-pressed={muted}
                className="absolute right-3 top-3 z-10 rounded-full bg-black/60 p-2 text-white bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]">
                {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
              {item.king_featured_at && (
                <span className="absolute left-3 top-3 z-10 inline-flex items-center gap-1 rounded-full bg-[#d4af37] px-2 py-0.5 text-[10px] font-black text-black">
                  <Crown className="h-3 w-3" /> {t("worldShorts.kingPickBadgeShort")}
                </span>
              )}
            </div>

            {/* Prev / next — the controller's road through the feed. */}
            <div className="mx-auto mt-2 flex w-full max-w-[330px] items-center justify-between">
              <button type="button" data-testid="world-shorts-prev" onClick={goPrev} disabled={active === 0}
                aria-label={t("worldShorts.previous")} className={`${pillBtn} disabled:opacity-40`}>
                <ChevronUp className="h-4 w-4" /> {t("worldShorts.previous")}
              </button>
              <span className={`text-xs font-semibold ${mutedTx}`} aria-live="polite">
                {t("worldShorts.positionLabel", { index: active + 1, total: items.length })}
              </span>
              <button type="button" data-testid="world-shorts-next" onClick={() => void goNext()} disabled={loadingMore || (active >= items.length - 1 && !cursor)}
                aria-label={t("worldShorts.next")} className={`${pillBtn} disabled:opacity-40`}>
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : <ChevronDown className="h-4 w-4" />} {t("worldShorts.next")}
              </button>
            </div>

            {/* Caption block */}
            <div className="mt-3">
              <div className="flex items-center gap-2.5">
                {item.creator.avatar_url ? (
                  <img src={item.creator.avatar_url} alt={item.creator.display_name} className="h-9 w-9 rounded-full border-2 border-[#d4af37] object-cover" />
                ) : (
                  <span className={`flex h-9 w-9 items-center justify-center rounded-full border-2 border-[#d4af37] text-sm font-black ${isLight ? "bg-[#F3E9CF] text-[#7A5A12]" : "bg-zinc-800 text-[#e8c86a]"}`}>
                    {item.creator.display_name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className={`truncate text-sm font-bold ${strong}`}>@{item.creator.display_name}</p>
                  <p className={`text-[11px] ${mutedTx}`}>{t("worldShorts.viewsLabel", { count: fmtShortCount(item.view_count) })}</p>
                </div>
                {!isOwn && (
                  <button type="button" onClick={() => void toggleFollow()}
                    className={item.viewer_following ? pillBtn : goldBtn} aria-pressed={item.viewer_following}>
                    {item.viewer_following ? <><Check className="h-3.5 w-3.5" /> {t("worldShorts.following")}</> : <><Plus className="h-3.5 w-3.5" /> {t("worldShorts.follow")}</>}
                  </button>
                )}
              </div>
              <p className={`mt-2 text-sm font-semibold ${strong}`}>{item.title}</p>
              {item.description && <p className={`mt-0.5 line-clamp-2 text-sm ${mutedTx}`}>{item.description}</p>}
              {item.king_featured_at && (
                <p className="mt-2 inline-flex items-center gap-1 rounded-full border border-[#d4af37]/50 bg-[#d4af37]/15 px-2.5 py-1 text-[11px] font-bold text-[#e8c86a]">
                  <Crown className="h-3.5 w-3.5" />
                  {t("worldShorts.kingPickBadge", { name: item.creator.display_name })}
                </p>
              )}
              {(item.duet_parent || item.stitch_parent) && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {item.duet_parent && (
                    <button type="button" onClick={() => void watchShort(item.duet_parent!.id)} className={pillBtn}>
                      <Columns2 className="h-3.5 w-3.5 text-[#d4af37]" />
                      {t("worldShorts.duetOf", { title: item.duet_parent.title ?? t("worldShorts.originalFallback") })}
                    </button>
                  )}
                  {item.stitch_parent && (
                    <button type="button" onClick={() => void watchShort(item.stitch_parent!.id)} className={pillBtn}>
                      <Scissors className="h-3.5 w-3.5 text-[#d4af37]" />
                      {t("worldShorts.stitchedFrom", { title: item.stitch_parent.title ?? t("worldShorts.originalFallback") })}
                    </button>
                  )}
                </div>
              )}
              {item.challenges.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {item.challenges.map((c) =>
                    onOpenStation ? (
                      <button
                        key={c.slug}
                        type="button"
                        data-testid="world-shorts-hashtag-chip"
                        onClick={() => onOpenStation("community-hall", hashtagPayload(c.hashtag))}
                        className="rounded-full border border-[#d4af37]/40 bg-[#d4af37]/10 px-2.5 py-1 text-[11px] font-bold text-[#e8c86a] transition hover:bg-[#d4af37]/25 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]"
                      >
                        #{c.hashtag}
                      </button>
                    ) : (
                      <span key={c.slug} className="rounded-full border border-[#d4af37]/40 bg-[#d4af37]/10 px-2.5 py-1 text-[11px] font-bold text-[#e8c86a]">
                        #{c.hashtag}
                      </span>
                    ),
                  )}
                </div>
              )}
              {item.sound && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className={`inline-flex min-w-0 items-center gap-2 rounded-full px-3 py-1.5 text-xs ${isLight ? "bg-[#F3E9CF] text-[#6B5B36]" : "bg-white/10 text-white/85"}`}>
                    <Music2 className="h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
                    <span className="truncate">{t("worldShorts.soundUses", { title: item.sound.title ?? t("worldShorts.originalSound"), count: fmtShortCount(item.sound.use_count) })}</span>
                  </span>
                  {item.sound.id && (
                    <button type="button" onClick={() => openEditor(shortSoundPayload(item.sound!.id))} className={pillBtn}>
                      {t("worldShorts.useThisSound")}
                    </button>
                  )}
                </div>
              )}
              {isOwn && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <span className={`font-semibold ${mutedTx}`}>{t("worldShorts.duetsLabel")}</span>
                  <button type="button" onClick={() => void toggleDuets()} aria-pressed={item.duets_enabled} data-testid="world-shorts-duet-switch"
                    className={item.duets_enabled ? goldBtn : pillBtn}>
                    {item.duets_enabled ? t("worldShorts.duetsOn") : t("worldShorts.duetsOff")}
                  </button>
                  {!item.duets_enabled && <span className={mutedTx}>{t("worldShorts.duetsOffNote")}</span>}
                  {duetSwitchError && <span className="font-semibold text-red-400">{t("worldShorts.duetSwitchFailed")}</span>}
                </div>
              )}
            </div>

            {/* The action rail — every button goes somewhere real. */}
            <div className="mt-3 flex flex-wrap gap-2" data-testid="world-shorts-actions">
              <button type="button" data-testid="world-shorts-like" onClick={() => void doLike()} aria-pressed={item.viewer_liked}
                className={`${pillBtn} ${item.viewer_liked ? "border-red-400/50 text-red-400" : ""}`}>
                <Heart className="h-4 w-4" fill={item.viewer_liked ? "currentColor" : "none"} />
                {t("worldShorts.like")} · {fmtShortCount(item.like_count)}
              </button>
              <button type="button" data-testid="world-shorts-comments-toggle" onClick={() => setCommentsOpen((o) => !o)} aria-expanded={commentsOpen} className={pillBtn}>
                <MessageCircle className="h-4 w-4" /> {t("worldShorts.comments")} · {fmtShortCount(item.comment_count)}
              </button>
              <button type="button" onClick={() => void share()} className={pillBtn}>
                <Share2 className="h-4 w-4" /> {shared ? t("worldShorts.shareCopied") : t("worldShorts.share")}
              </button>
              {item.duets_enabled && (
                <button type="button" data-testid="world-shorts-duet" onClick={() => openEditor(shortDuetPayload(item.id))} className={pillBtn}>
                  <Columns2 className="h-4 w-4" /> {t("worldShorts.duet")}
                </button>
              )}
              <button type="button" data-testid="world-shorts-stitch" onClick={() => openEditor(shortStitchPayload(item.id))} className={pillBtn}>
                <Scissors className="h-4 w-4" /> {t("worldShorts.stitch")}
              </button>
              <button type="button" onClick={() => setStatsOpen((o) => !o)} aria-expanded={statsOpen} className={pillBtn}>
                <BarChart3 className="h-4 w-4" /> {t("worldShorts.stats")}
              </button>
              {tipJarFor === item.creator.slug && (
                <button type="button" onClick={() => { if (guardMember()) setTipOpen((o) => !o); }} aria-expanded={tipOpen} className={pillBtn}>
                  <HandCoins className="h-4 w-4" /> {t("worldShorts.tip")}
                </button>
              )}
              {item.download_price_cents > 0 && (
                <button type="button" onClick={() => setBuyOpen((o) => !o)} aria-expanded={buyOpen} className={pillBtn}>
                  <ShoppingBag className="h-4 w-4" /> {t("worldShorts.buy")}
                </button>
              )}
            </div>

            {guestNudge && isGuest && (
              <p className={`mt-2 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-200/90"}`} data-testid="world-shorts-guest-note">
                {t("worldShorts.guestNote")}
              </p>
            )}

            {statsOpen && (
              <div className={`mt-3 rounded-xl border p-3 text-xs ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`} data-testid="world-shorts-stats">
                <p className={`mb-1 font-bold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("worldShorts.statsTitle")}</p>
                <p className={mutedTx}>{t("worldShorts.statsScore", { score: item.score.toFixed(2) })}</p>
                <p className={mutedTx}>
                  {t("worldShorts.statsLine", { views: fmtShortCount(item.view_count), likes: fmtShortCount(item.like_count), comments: fmtShortCount(item.comment_count) })}
                </p>
                {item.viewer_following && <p className={isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}>{t("worldShorts.statsFollowBoost")}</p>}
                <p className={mutedTx}>{t("worldShorts.statsNote")}</p>
              </div>
            )}

            {(item.duet_count > 0 || item.stitch_count > 0) && (
              <div className="mt-3">
                <div className="flex flex-wrap gap-2">
                  {item.duet_count > 0 && (
                    <button type="button" onClick={() => void toggleLinkage("duet")} aria-expanded={linkage?.kind === "duet"} className={pillBtn}>
                      {t("worldShorts.duetsCount", { count: fmtShortCount(item.duet_count) })}
                    </button>
                  )}
                  {item.stitch_count > 0 && (
                    <button type="button" onClick={() => void toggleLinkage("stitch")} aria-expanded={linkage?.kind === "stitch"} className={pillBtn}>
                      {t("worldShorts.stitchesCount", { count: fmtShortCount(item.stitch_count) })}
                    </button>
                  )}
                </div>
                {linkage && (
                  <div className="mt-2" data-testid="world-shorts-linkage">
                    {linkage.loading ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" />
                    ) : linkage.failed ? (
                      <p className="text-xs font-semibold text-red-400">{t("worldShorts.childrenLoadFailed")}</p>
                    ) : linkage.rows.length === 0 ? (
                      <p className={`text-xs ${mutedTx}`}>{t("worldShorts.childrenEmpty")}</p>
                    ) : (
                      <div className="flex gap-2 overflow-x-auto pb-1">
                        {linkage.rows.map((k) => (
                          <button key={k.id} type="button" onClick={() => void watchShort(k.id)}
                            className="w-24 shrink-0 text-left bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37] rounded-lg">
                            <span className={`block aspect-[9/16] overflow-hidden rounded-lg ${isLight ? "bg-[#F3E9CF]" : "bg-zinc-900"}`}>
                              {k.thumbnail_url ? <img loading="lazy" src={k.thumbnail_url} alt={k.title} className="h-full w-full object-cover" /> : null}
                            </span>
                            <span className={`mt-1 block truncate text-[11px] ${mutedTx}`}>{k.title}</span>
                            {k.king_featured_at && (
                              <span className="flex items-center gap-0.5 text-[10px] font-bold text-[#e8c86a]">
                                <Crown className="h-3 w-3" /> {t("worldShorts.kingPickBadgeShort")}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {commentsOpen && (
              <ShortsComments
                key={item.id}
                item={item}
                isLight={isLight}
                isGuest={isGuest}
                currentUserId={user?.id ?? null}
                onCount={(n) => patchItem(item.id, { comment_count: n })}
                onGuestReach={() => setGuestNudge(true)}
              />
            )}

            {tipOpen && tipJarFor === item.creator.slug && (
              <div className="mt-3 border-t border-[#d4af37]/25 pt-1" data-testid="world-shorts-tip">
                <PortraitTip slug={item.creator.slug} isLight={isLight} isGuest={isGuest} />
              </div>
            )}

            {buyOpen && item.download_price_cents > 0 && (
              <div className="mt-3 border-t border-[#d4af37]/25 pt-3" data-testid="world-shorts-buy-wrap">
                <ShortsBuy videoId={item.id} isLight={isLight} isGuest={isGuest} />
              </div>
            )}
          </div>
        )}
      </NativeCard>

      <KingDuetSection
        isLight={isLight}
        isHouse={myIsOfficial}
        onWatch={(id) => void watchShort(id)}
        onDuet={(id) => openEditor(shortDuetPayload(id))}
      />
    </div>
  );
}

/* ─── Comments — read for everyone, posted by members ───────────── */

function ShortsComments({
  item, isLight, isGuest, currentUserId, onCount, onGuestReach,
}: {
  item: ShortItem;
  isLight: boolean;
  isGuest: boolean;
  currentUserId: string | null;
  onCount: (n: number) => void;
  onGuestReach: () => void;
}) {
  const { t } = useTranslation();
  const authHeaders = useDeskAuthHeaders();
  const [comments, setComments] = useState<ShortCommentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [body, setBody] = useState("");
  const [posting, setPosting] = useState(false);
  const [postFailed, setPostFailed] = useState(false);
  const mutedTx = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    (async () => {
      try {
        const res = await fetch(shortCommentsPath(item.id));
        if (!res.ok) throw new Error("comments");
        if (!cancelled) setComments(normalizeShortComments(await res.json()));
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [item.id]);

  const post = async () => {
    const text = body.trim();
    if (!text || posting) return;
    if (!memberActionAllowed(isGuest)) { onGuestReach(); return; }
    setPosting(true);
    setPostFailed(false);
    try {
      const res = await fetch(shortCommentsPath(item.id), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ body: text }),
      });
      const data = (await res.json().catch(() => ({}))) as { comment?: unknown };
      const row = data.comment ? normalizeShortComments({ comments: [data.comment] })[0] : undefined;
      if (!res.ok || !row) throw new Error("comment");
      setComments((c) => [row, ...c]);
      setBody("");
      onCount(comments.length + 1);
    } catch {
      setPostFailed(true);
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className={`mt-3 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`} data-testid="world-shorts-comments">
      <p className={`mb-2 text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
        {t("worldShorts.commentsTitle")}
      </p>
      {loading ? (
        <Loader2 className="h-5 w-5 animate-spin text-[#d4af37]" />
      ) : failed ? (
        <p className="text-xs font-semibold text-red-400">{t("worldShorts.commentsLoadFailed")}</p>
      ) : comments.length === 0 ? (
        <p className={`py-2 text-sm ${mutedTx}`}>{t("worldShorts.commentsEmpty")}</p>
      ) : (
        <div className="max-h-64 space-y-2 overflow-y-auto">
          {comments.map((c) => (
            <div key={c.id} className={`rounded-xl p-2.5 ${isLight ? "bg-white/60" : "bg-white/5"}`}>
              <p className={`text-sm ${strong}`}>{c.body}</p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <p className={`text-[11px] ${mutedTx}`}>
                  {c.created_at ? new Date(c.created_at).toLocaleDateString() : ""}
                </p>
                {/* Anyone can report, guests included (owner-approved
                    Moderation and Takedown Rules) — hidden on your
                    own comments, exactly as on the page. */}
                {c.user_id !== currentUserId && (
                  <ReportButton targetType="comment" targetId={c.id} variant="text" />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <input
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void post(); }}
          aria-label={t("worldShorts.commentPlaceholder")}
          placeholder={t("worldShorts.commentPlaceholder")}
          className={deskInputCls(isLight)}
        />
        <button type="button" onClick={() => void post()} disabled={posting || !body.trim()}
          aria-label={t("worldShorts.commentPost")}
          className="shrink-0 rounded-full bg-[#d4af37] p-2.5 text-black transition hover:scale-105 disabled:opacity-40 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]">
          {posting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
      {postFailed && <p className="mt-2 text-xs font-semibold text-red-400">{t("worldShorts.commentFailed")}</p>}
    </div>
  );
}

/* ─── Duet the King — the King's rail, in the Hall ────────────────
   The same panel the /shorts header carries, on the same rails
   (lib/king-duet): the King's open clips with their duet doors,
   the featured pick credited to the fan who made it, and — for
   the house account only — the pick controls, set and lifted on
   the same POST/DELETE rail. Featuring is free; the rail charges
   nothing, and the fan is told by the server when a pick lands. */

function KingDuetSection({
  isLight, isHouse, onWatch, onDuet,
}: {
  isLight: boolean;
  isHouse: boolean;
  onWatch: (id: string) => void;
  onDuet: (id: string) => void;
}) {
  const { t } = useTranslation();
  const authHeaders = useDeskAuthHeaders();
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [rail, setRail] = useState<KingDuetRail | null>(null);
  const [tick, setTick] = useState(0);
  const [pickClipId, setPickClipId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<KingDuetCandidate[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesFailed, setCandidatesFailed] = useState(false);
  const [pendingPickId, setPendingPickId] = useState<string | null>(null);
  const [pickFailedFor, setPickFailedFor] = useState<string | null>(null);

  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const mutedTx = isLight ? "text-[#6B5B36]" : "text-white/50";
  const pillBtn = `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37] ${
    isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:bg-white/60" : "border-white/15 text-white/80 hover:bg-white/10"
  }`;
  const goldBtn = "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-black text-black transition hover:scale-105 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]";

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    (async () => {
      try {
        const data = await fetchKingDuetRail();
        if (cancelled) return;
        setRail(data);
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("failed");
      }
    })();
    return () => { cancelled = true; };
  }, [tick]);

  const loadCandidates = async (clipId: string) => {
    setCandidatesLoading(true);
    setCandidatesFailed(false);
    try {
      const res = await fetch(clipDuetsPath(clipId));
      if (!res.ok) throw new Error("candidates");
      setCandidates(normalizeKingDuetCandidates(await res.json()));
    } catch {
      setCandidates([]);
      setCandidatesFailed(true);
    } finally {
      setCandidatesLoading(false);
    }
  };

  const togglePickList = (clipId: string) => {
    if (pickClipId === clipId) { setPickClipId(null); return; }
    setPickClipId(clipId);
    setPickFailedFor(null);
    void loadCandidates(clipId);
  };

  /* The write: POST features, DELETE lifts. On success the
     server's own stamp folds into the rows and the rail is
     re-read, so what shows is always the server's truth. */
  const setPick = async (videoId: string, feature: boolean) => {
    if (pendingPickId) return;
    setPendingPickId(videoId);
    setPickFailedFor(null);
    try {
      const { path, method } = kingFeatureRequest(videoId, feature);
      const res = await fetch(path, { method, headers: { ...(await authHeaders()) } });
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok) throw new Error("pick");
      if (data && "king_featured_at" in data) {
        const stamp = typeof data.king_featured_at === "string" ? data.king_featured_at : null;
        setCandidates((rows) => withKingFeaturedAt(rows, videoId, stamp));
        setRail((r) => (r ? { ...r, featured: withKingFeaturedAt(r.featured, videoId, stamp) } : r));
      }
      try {
        const fresh = await fetchKingDuetRail();
        setRail(fresh);
      } catch { /* the folded server stamp above already tells the truth */ }
    } catch {
      setPickFailedFor(videoId);
    } finally {
      setPendingPickId(null);
    }
  };

  return (
    <NativeCard isLight={isLight} title={t("worldShorts.kingDuetTitle")}>
      <div data-testid="world-shorts-king">
        <p className={`text-xs leading-relaxed ${mutedTx}`}>{t("worldShorts.kingDuetIntro")}</p>
        {isHouse && (
          <p className={`mt-2 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 p-3 text-xs leading-relaxed ${strong}`} data-testid="world-shorts-king-house-note">
            {t("worldShorts.kingHouseNote")}
          </p>
        )}
        {status === "loading" ? (
          <NativeLoadingState isLight={isLight} message={t("worldShorts.loading")} />
        ) : status === "failed" || !rail ? (
          <NativeErrorState isLight={isLight} message={t("worldShorts.kingLoadError")} onRetry={() => setTick((n) => n + 1)} />
        ) : (
          <div className="mt-3 space-y-5">
            <div>
              <p className={`mb-2 text-[11px] font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                {t("worldShorts.kingOpenNow")}
              </p>
              {rail.open_clips.length === 0 ? (
                <p className={`text-sm ${mutedTx}`}>{t("worldShorts.kingNoClips")}</p>
              ) : (
                rail.open_clips.map((c) => (
                  <div key={c.id} className={`mb-2 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`}>
                    <div className="flex gap-3">
                      <button type="button" onClick={() => onWatch(c.id)} aria-label={t("worldShorts.kingWatch")}
                        className="h-20 w-14 shrink-0 overflow-hidden rounded-lg bg-zinc-900 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]">
                        {c.thumbnail_url ? <img loading="lazy" src={c.thumbnail_url} alt={c.title} className="h-full w-full object-cover" /> : null}
                      </button>
                      <div className="min-w-0 flex-1">
                        <p className={`truncate text-sm font-bold ${strong}`}>{c.title}</p>
                        <p className={`text-xs ${mutedTx}`}>
                          {t("worldShorts.byCreator", { name: c.creator?.display_name ?? "Thy Cheat Code" })} · {t("worldShorts.kingDuetsSoFar", { count: fmtShortCount(c.duet_count) })}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button type="button" onClick={() => onWatch(c.id)} className={pillBtn}>
                            <Play className="h-3.5 w-3.5" /> {t("worldShorts.kingWatch")}
                          </button>
                          <button type="button" onClick={() => onDuet(c.id)} className={goldBtn}>
                            <Columns2 className="h-3.5 w-3.5" /> {t("worldShorts.kingDuetThisClip")}
                          </button>
                          {isHouse && (
                            <button type="button" onClick={() => togglePickList(c.id)} aria-expanded={pickClipId === c.id} data-testid="world-shorts-king-pick-open" className={pillBtn}>
                              <Crown className="h-3.5 w-3.5" /> {pickClipId === c.id ? t("worldShorts.kingHideDuets") : t("worldShorts.kingPickOpen")}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                    {isHouse && pickClipId === c.id && (
                      <div className="mt-3 space-y-2 border-t border-[#d4af37]/25 pt-3" data-testid="world-shorts-king-pick-list">
                        {candidatesLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" />
                        ) : candidatesFailed ? (
                          <p className="text-xs font-semibold text-red-400">
                            {t("worldShorts.kingCandidatesError")}{" "}
                            <button type="button" onClick={() => void loadCandidates(c.id)} className="font-bold underline">
                              {t("worldShorts.retry")}
                            </button>
                          </p>
                        ) : candidates.length === 0 ? (
                          <p className={`text-xs ${mutedTx}`}>{t("worldShorts.kingCandidatesEmpty")}</p>
                        ) : (
                          candidates.map((d) => (
                            <div key={d.id} className={`flex items-center gap-2 rounded-lg p-2 ${isLight ? "bg-white/60" : "bg-black/30"}`}>
                              <button type="button" onClick={() => onWatch(d.id)} className="h-14 w-10 shrink-0 overflow-hidden rounded bg-zinc-900 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]">
                                {d.thumbnail_url ? <img loading="lazy" src={d.thumbnail_url} alt={d.title} className="h-full w-full object-cover" /> : null}
                              </button>
                              <div className="min-w-0 flex-1">
                                <p className={`truncate text-xs font-bold ${strong}`}>{d.title}</p>
                                <p className={`truncate text-[11px] ${mutedTx}`}>
                                  {t("worldShorts.byCreator", { name: d.creator?.display_name ?? t("worldShorts.fanFallback") })} · {t("worldShorts.viewsLabel", { count: fmtShortCount(d.view_count) })}
                                </p>
                                {pickFailedFor === d.id && (
                                  <p role="alert" className="text-[11px] font-semibold text-red-400">{t("worldShorts.kingPickFailed")}</p>
                                )}
                              </div>
                              {isKingFeatured(d) ? (
                                <>
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#d4af37] px-2 py-0.5 text-[10px] font-black text-black">
                                    <Crown className="h-3 w-3" /> {t("worldShorts.kingPickBadgeShort")}
                                  </span>
                                  <button type="button" onClick={() => void setPick(d.id, false)} disabled={pendingPickId === d.id} className={pillBtn}>
                                    {pendingPickId === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("worldShorts.kingLiftPick")}
                                  </button>
                                </>
                              ) : (
                                <button type="button" onClick={() => void setPick(d.id, true)} disabled={pendingPickId === d.id} className={goldBtn}>
                                  {pendingPickId === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("worldShorts.kingFeature")}
                                </button>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
            <div>
              <p className={`mb-2 text-[11px] font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                {t("worldShorts.kingFeaturedTitle")}
              </p>
              {rail.featured.length === 0 ? (
                <p className={`text-sm ${mutedTx}`}>{t("worldShorts.kingNoPick")}</p>
              ) : (
                rail.featured.map((f) => (
                  <div key={f.id} className="mb-2 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 p-3">
                    <div className="flex gap-3">
                      <button type="button" onClick={() => onWatch(f.id)} aria-label={t("worldShorts.kingWatch")}
                        className="h-20 w-14 shrink-0 overflow-hidden rounded-lg bg-zinc-900 bdv-touch-target focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d4af37]">
                        {f.thumbnail_url ? <img loading="lazy" src={f.thumbnail_url} alt={f.title} className="h-full w-full object-cover" /> : null}
                      </button>
                      <div className="min-w-0 flex-1">
                        <p className={`truncate text-sm font-bold ${strong}`}>{f.title}</p>
                        <p className={`text-xs ${mutedTx}`}>
                          {t("worldShorts.byCreator", { name: f.creator?.display_name ?? t("worldShorts.fanFallback") })}
                          {f.duet_parent ? <> · {t("worldShorts.kingOfClip", { title: f.duet_parent.title ?? t("worldShorts.originalFallback") })}</> : null}
                        </p>
                        <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-[#d4af37] px-2 py-0.5 text-[10px] font-black text-black">
                          <Crown className="h-3 w-3" /> {t("worldShorts.kingHousePickBadge")}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button type="button" onClick={() => onWatch(f.id)} className={pillBtn}>
                            <Play className="h-3.5 w-3.5" /> {t("worldShorts.kingWatch")}
                          </button>
                          {isHouse && (
                            <button type="button" onClick={() => void setPick(f.id, false)} disabled={pendingPickId === f.id} className={pillBtn}>
                              {pendingPickId === f.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("worldShorts.kingLiftPick")}
                            </button>
                          )}
                        </div>
                        {pickFailedFor === f.id && (
                          <p role="alert" className="mt-1 text-[11px] font-semibold text-red-400">{t("worldShorts.kingPickFailed")}</p>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </NativeCard>
  );
}
