/**
 * StoriesDesk — the Community Hall's native Stories desk
 * (stack-50 census item 2: stories had no rail, no viewer,
 * and no posting anywhere in the World).
 *
 * The desk is components/social/StoriesRail.tsx +
 * StoryViewer.tsx rebuilt as a palace instrument on the
 * SAME rails: the feed (GET /api/stories/feed), posting
 * (POST /api/stories — media URL + caption + audience, the
 * server's 24h expiry), view bumps (POST /api/stories/:id/
 * view) and replies-to-DM (POST /api/stories/:id/reply).
 * Stories are free — no registry price, no confirm — exactly
 * like the twin. Reporting keeps the twin's own dock: the
 * shared ReportButton with targetType "story", shown to
 * everyone (guests file from the 2D surfaces; this desk is
 * members-only) and hidden only on your own stories.
 *
 * The viewer stage stays cinematic-dark in BOTH themes —
 * the twin's own ruling for story media (data-dark-lock) —
 * framed inside the desk rather than taking over the room:
 * progress segments, 5-second auto-advance with hold-to-
 * pause, prev/next buttons (controller-operable, like every
 * control here), the expiry countdown, caption, reply box.
 * Nothing here bounces to the 2D feed: rail, composer and
 * viewer all complete in the Hall.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { BadgeCheck, ChevronLeft, ChevronRight, Plus, Send, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "./NativeStates";
import { ReportButton } from "@/components/social/ReportButton";
import { plainErrorText } from "@/lib/api-error";
import { fetchMyProfile } from "@/lib/artist-profiles";
import {
  apiJson,
  getSeenStories,
  markStorySeen,
  type SocialAuthor,
  type Story,
} from "@/lib/social-api";
import {
  STORIES_FEED_PATH,
  STORIES_PATH,
  flattenStoryGroups,
  groupStories,
  storyReplyPath,
  storyTimeLeft,
  storyViewPath,
  storyFeedOf,
} from "@/lib/world/stories-desk";

const STORY_MS = 5000;

function GuestGate({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  return (
    <div className="space-y-3" data-testid="world-stories-desk">
      <p className={`text-base font-black ${strong}`}>{t("worldStories.title")}</p>
      <p className={`text-sm ${muted}`}>{t("worldStories.guestNote")}</p>
      <Link
        href="/login"
        data-testid="world-stories-desk-signin"
        className="bdv-touch-target inline-flex items-center gap-1.5 rounded-full border border-[#d4af37] bg-[#d4af37] px-4 py-2 text-xs font-bold text-black"
      >
        {t("worldStories.guestSignIn")}
      </Link>
    </div>
  );
}

/* The rail's avatar, without the 2D profile link: in the
   palace the tile's own action is opening the viewer. */
function StoryAvatar({
  author,
  size,
  fallback,
}: {
  author: SocialAuthor | null;
  size: number;
  fallback: string;
}) {
  const initial = (author?.display_name?.[0] ?? "?").toUpperCase();
  return (
    <span
      className="flex items-center justify-center overflow-hidden rounded-full bg-[#1a1a1a]"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {author?.avatar_url ? (
        <img src={author.avatar_url} alt="" className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <span className="font-bold text-[#d4af37]" style={{ fontSize: size * 0.42 }}>
          {initial || fallback}
        </span>
      )}
    </span>
  );
}

/* ─── The in-desk viewer ───────────────────────────────────────
   The twin's behavior, palace-framed: segments across the
   whole flat walk, auto-advance, hold-to-pause, view bumps,
   reply → DM, and the story ReportButton dock. */
function StoriesViewer({
  stories,
  startIndex,
  onClose,
}: {
  stories: Story[];
  startIndex: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const [idx, setIdx] = useState(startIndex);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const timer = useRef<number | null>(null);
  const story = stories[idx];

  /* The viewer's own creator profile id — the report dock
     hides on the viewer's OWN stories (the twin's pattern;
     the rail refuses self-reports server-side too). */
  const [myProfileId, setMyProfileId] = useState<string | null>(null);
  useEffect(() => {
    if (!user) {
      setMyProfileId(null);
      return;
    }
    let live = true;
    fetchMyProfile()
      .then((p) => {
        if (live) setMyProfileId(p?.id ?? null);
      })
      .catch(() => {
        /* ownership unknown — the rail still guards */
      });
    return () => {
      live = false;
    };
  }, [user]);

  const markViewed = useCallback(
    async (s: Story) => {
      markStorySeen(s.id);
      try {
        const token = await getAccessToken();
        fetch(storyViewPath(s.id), {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }).catch(() => {});
      } catch {
        /* ignore */
      }
    },
    [getAccessToken],
  );

  useEffect(() => {
    if (story) markViewed(story);
  }, [idx, story, markViewed]);

  useEffect(() => {
    setProgress(0);
    setSent(false);
    setReply("");
    if (timer.current) window.clearInterval(timer.current);
    const step = 50;
    timer.current = window.setInterval(() => {
      if (paused) return;
      setProgress((p) => {
        const next = p + step / STORY_MS;
        if (next >= 1) {
          if (idx < stories.length - 1) setIdx(idx + 1);
          else onClose();
          return 0;
        }
        return next;
      });
    }, step);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, paused]);

  if (!story) return null;
  const author = story.author;
  const left = storyTimeLeft(story.expires_at, Date.now());
  const authorName = author?.display_name ?? t("worldStories.creatorFallback");

  async function sendReply() {
    if (!reply.trim() || sending) return;
    setSending(true);
    try {
      await apiJson(getAccessToken, storyReplyPath(story.id), {
        method: "POST",
        body: JSON.stringify({ body: reply.trim() }),
      });
      setSent(true);
      setReply("");
    } catch {
      /* keep the reply text so they can retry */
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="relative h-[480px] w-full overflow-hidden rounded-2xl bg-black"
      data-testid="world-stories-viewer"
      data-dark-lock
    >
      {story.media_kind === "video" ? (
        <video
          src={story.media_url}
          autoPlay
          muted
          playsInline
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <img src={story.media_url} alt={story.caption || t("worldStories.storyPhotoAlt")} className="absolute inset-0 h-full w-full object-cover" />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-black/70 via-transparent to-black/80" />

      {/* progress segments */}
      <div className="absolute left-0 right-0 top-0 flex gap-1 p-3">
        {stories.map((s, i) => (
          <div key={s.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
            <div
              className="h-full rounded-full bg-[#d4af37]"
              style={{
                width: i < idx ? "100%" : i === idx ? `${Math.min(100, progress * 100)}%` : "0%",
              }}
            />
          </div>
        ))}
      </div>

      {/* header */}
      <div className="absolute left-0 right-0 top-5 flex items-center gap-3 px-4">
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <StoryAvatar author={author} size={40} fallback={t("worldStories.creatorFallback")} />
          <span className="min-w-0">
            <span className="flex items-center gap-1 text-sm font-semibold text-white">
              <span className="truncate">{authorName}</span>
              {author?.is_verified && <BadgeCheck className="h-4 w-4 shrink-0 text-[#d4af37]" />}
            </span>
            <span className="block text-[11px] text-neutral-300">
              {left.hours > 0
                ? t("worldStories.timeLeft", { hours: left.hours, minutes: left.minutes })
                : t("worldStories.timeLeftMinutes", { minutes: left.minutes })}
            </span>
          </span>
        </span>
        <button
          onClick={onClose}
          aria-label={t("worldStories.close")}
          className="bdv-touch-target rounded-full bg-black/50 p-2 text-white"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* hold to pause */}
      <div
        className="absolute inset-y-0 left-1/3 right-1/3"
        onPointerDown={() => setPaused(true)}
        onPointerUp={() => setPaused(false)}
        onPointerLeave={() => setPaused(false)}
      />

      {/* prev / next */}
      <button
        aria-label={t("worldStories.previous")}
        onClick={() => idx > 0 && setIdx(idx - 1)}
        className="bdv-touch-target absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white disabled:opacity-30"
        disabled={idx === 0}
      >
        <ChevronLeft className="h-5 w-5" />
      </button>
      <button
        aria-label={t("worldStories.next")}
        onClick={() => (idx < stories.length - 1 ? setIdx(idx + 1) : onClose())}
        className="bdv-touch-target absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white"
      >
        <ChevronRight className="h-5 w-5" />
      </button>

      {/* caption */}
      {story.caption && (
        <p
          className="absolute bottom-24 left-0 right-0 px-5 text-center text-sm text-white"
          style={{ textShadow: "0 1px 8px black" }}
        >
          {story.caption}
        </p>
      )}

      {/* reply → DM + the report dock */}
      <div className="absolute bottom-0 left-0 right-0 flex items-center gap-2 p-4">
        <input
          aria-label={t("worldStories.replyPlaceholder", { name: authorName })}
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && sendReply()}
          placeholder={
            sent
              ? t("worldStories.replySentPlaceholder")
              : t("worldStories.replyPlaceholder", { name: authorName })
          }
          maxLength={500}
          className="flex-1 rounded-full border border-white/30 bg-black/50 px-4 py-2.5 text-sm text-white placeholder:text-neutral-400 focus:border-[#d4af37] focus:outline-none"
        />
        <button
          onClick={sendReply}
          disabled={!reply.trim() || sending}
          aria-label={t("worldStories.sendReply")}
          className="bdv-touch-target rounded-full bg-[#d4af37] p-2.5 text-black disabled:opacity-40"
        >
          <Send className="h-4 w-4" />
        </button>
        {/* Report dock — the twin's own placement and rule:
            anyone can report; hidden only on your own stories. */}
        {story.profile_id !== myProfileId && (
          <ReportButton
            targetType="story"
            targetId={story.id}
            variant="icon"
            className="shrink-0 rounded-full bg-black/50 p-2.5 text-white transition hover:text-[#e8c86a]"
          />
        )}
      </div>
    </div>
  );
}

/* ─── The desk: rail + composer + viewer ─────────────────────── */
export function StoriesDesk({ isLight, isGuest }: { isLight: boolean; isGuest: boolean }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [stories, setStories] = useState<Story[] | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [mediaUrl, setMediaUrl] = useState("");
  const [caption, setCaption] = useState("");
  const [audience, setAudience] = useState<"public" | "close_friends">("public");
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);

  useEffect(() => {
    if (isGuest) return;
    let cancelled = false;
    (async () => {
      setFailed(false);
      try {
        const data = await apiJson<unknown>(getAccessToken, STORIES_FEED_PATH);
        const parsed = storyFeedOf(data);
        if (!parsed) throw new Error("stories payload was not the feed");
        if (!cancelled) {
          setStories(parsed);
          setSeen(getSeenStories());
        }
      } catch {
        /* A failed load is an error state with a retry — never
           a quiet rail dressed as no stories. */
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isGuest, getAccessToken, reloadNonce]);

  const groups = useMemo(
    () => (stories ? groupStories(stories, seen) : []),
    [stories, seen],
  );
  const flat = useMemo(() => flattenStoryGroups(groups), [groups]);

  if (isGuest) return <GuestGate isLight={isLight} />;

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const cardCls = isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5";
  const inputCls = isLight
    ? "w-full rounded-lg border border-[#C9A84C]/40 bg-white/60 px-3 py-2 text-sm text-[#2a1e07] placeholder:text-[#6B5B36] focus:border-[#d4af37] focus:outline-none"
    : "w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/40 focus:border-[#d4af37] focus:outline-none";

  async function postStory() {
    if (!mediaUrl.trim() || posting) return;
    setPosting(true);
    setPostError(null);
    try {
      await apiJson(getAccessToken, STORIES_PATH, {
        method: "POST",
        body: JSON.stringify({
          media_url: mediaUrl.trim(),
          caption: caption.trim().slice(0, 280),
          audience,
        }),
      });
      setMediaUrl("");
      setCaption("");
      setComposerOpen(false);
      setReloadNonce((n) => n + 1);
    } catch (e) {
      setPostError(plainErrorText(e, t("worldStories.postFailed")));
    } finally {
      setPosting(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="world-stories-desk">
      <div>
        <p className={`text-base font-black ${strong}`}>{t("worldStories.title")}</p>
        <p className={`text-xs ${muted}`}>{t("worldStories.subtitle")}</p>
      </div>

      {failed ? (
        <NativeErrorState
          isLight={isLight}
          message={t("worldStories.loadError")}
          onRetry={() => setReloadNonce((n) => n + 1)}
        />
      ) : stories === null ? (
        <NativeLoadingState isLight={isLight} message={t("worldStories.loading")} />
      ) : viewerIdx !== null && flat[viewerIdx] ? (
        <StoriesViewer
          stories={flat}
          startIndex={viewerIdx}
          onClose={() => {
            setViewerIdx(null);
            setSeen(getSeenStories());
          }}
        />
      ) : (
        <>
          <div className="flex gap-4 overflow-x-auto pb-2 pt-1" style={{ scrollbarWidth: "thin" }}>
            {/* Your story — the composer toggle */}
            <button
              aria-expanded={composerOpen}
              onClick={() => setComposerOpen((v) => !v)}
              className="flex w-[72px] shrink-0 flex-col items-center gap-1.5"
              aria-label={t("worldStories.postAStory")}
            >
              <span
                className={`flex h-[68px] w-[68px] items-center justify-center rounded-full border-2 border-dashed border-[#d4af37]/50 ${
                  isLight ? "bg-white/50" : "bg-white/5"
                }`}
              >
                <Plus className="h-6 w-6 text-[#d4af37]" />
              </span>
              <span className={`w-full truncate text-center text-[11px] ${muted}`}>
                {t("worldStories.yourStory")}
              </span>
            </button>

            {groups.map((group) => {
              const name = group.author?.display_name ?? t("worldStories.creatorFallback");
              return (
                <button
                  key={group.profileId}
                  onClick={() =>
                    setViewerIdx(flat.findIndex((s) => s.id === group.stories[0].id))
                  }
                  className="flex w-[72px] shrink-0 flex-col items-center gap-1.5"
                  aria-label={
                    group.unviewed > 0
                      ? `${t("worldStories.storiesOf", { name })}, ${t("worldStories.unviewedCount", { count: group.unviewed })}`
                      : t("worldStories.storiesOf", { name })
                  }
                >
                  <span
                    className={
                      group.unviewed > 0
                        ? "rounded-full bg-gradient-to-tr from-[#d4af37] via-[#f5e08c] to-[#b8860b] p-[3px]"
                        : `rounded-full border p-[3px] ${isLight ? "border-[#C9A84C]/40" : "border-white/15"}`
                    }
                  >
                    <StoryAvatar author={group.author} size={62} fallback={t("worldStories.creatorFallback")} />
                  </span>
                  <span className={`w-full truncate text-center text-[11px] ${muted}`}>{name}</span>
                </button>
              );
            })}
          </div>

          {groups.length === 0 && (
            <NativeEmptyState
              isLight={isLight}
              message={t("worldStories.empty")}
              detail={t("worldStories.emptyDetail")}
            />
          )}

          {composerOpen && (
            <div className={`rounded-xl border p-4 ${cardCls}`} data-testid="world-stories-composer">
              <p className="mb-2 text-sm font-semibold text-[#d4af37]">
                {t("worldStories.newStoryTitle")}
              </p>
              <input
                aria-label={t("worldStories.mediaUrlLabel")}
                value={mediaUrl}
                onChange={(e) => setMediaUrl(e.target.value)}
                placeholder={t("worldStories.mediaUrlLabel")}
                className={`mb-2 ${inputCls}`}
              />
              <input
                aria-label={t("worldStories.captionLabel")}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder={t("worldStories.captionLabel")}
                maxLength={280}
                className={`mb-3 ${inputCls}`}
              />
              <div
                className={`mb-3 flex w-fit overflow-hidden rounded-lg border text-xs ${
                  isLight ? "border-[#C9A84C]/40" : "border-white/15"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setAudience("public")}
                  className={`px-3 py-1.5 ${
                    audience === "public"
                      ? "bg-[#d4af37] font-bold text-black"
                      : muted
                  }`}
                >
                  {t("worldStories.audienceEveryone")}
                </button>
                <button
                  type="button"
                  onClick={() => setAudience("close_friends")}
                  className={`px-3 py-1.5 ${
                    audience === "close_friends"
                      ? "bg-[#d4af37] font-bold text-black"
                      : muted
                  }`}
                >
                  {t("worldStories.audienceCloseFriends")}
                </button>
              </div>
              {postError && <p className="mb-2 text-xs text-red-400">{postError}</p>}
              <button
                onClick={postStory}
                disabled={!mediaUrl.trim() || posting}
                className="bdv-touch-target rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black disabled:opacity-40"
              >
                {posting ? t("worldStories.posting") : t("worldStories.postStory")}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
