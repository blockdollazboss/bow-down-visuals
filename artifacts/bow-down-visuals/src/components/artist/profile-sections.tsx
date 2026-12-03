import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { mediaUrl } from "@/lib/media-cdn";
import {
  Play, Pause, Heart, Share2, Check, Calendar, Radio, ShoppingBag,
  Megaphone, ChevronDown, MessageSquare, Sparkles, BadgeCheck, Gift, AlertTriangle, RotateCcw,
  ExternalLink, MapPin, Crown, Pin,
} from "lucide-react";
import { PROFILE_VISIT_WORLD_TEST_ID, VISIT_WORLD_LABEL, WORLD_ROUTE } from "@/lib/world-entry";
import { jarPath } from "@/lib/one-tip-jar";
import type {
  CreatorProfile, FeaturedMedia, ProfileSection, SeriesEntry,
  MerchItem, ProfileEventItem, SocialPostItem, ProfileMediaItem,
} from "@/lib/artist-profiles";
import { fetchComments, postComment, profileUrl, type ProfileComment } from "@/lib/artist-profiles";
import { merchShopHref } from "@/lib/profile-shop-link";
import { RichText } from "@/lib/safe-richtext";
import { apiJson, type Story, type StoryHighlight } from "@/lib/social-api";
import { plainErrorText } from "@/lib/api-error";
import { StoryViewer } from "@/components/social/StoryViewer";
import { ReportButton } from "@/components/social/ReportButton";
import { useAuth } from "@/contexts/AuthContext";
import {
  fetchWallThread, runCommentAction, ownerActionsFor,
  HELD_COPY, HIDDEN_COPY, type CommentControlAction,
} from "@/lib/comment-controls";
import { CommentControlsPanel } from "@/components/comments/CommentControlsPanel";

/* ─── Shared profile section renderer ─────────────────────────────────────
   Used by the public /artist/:slug page, the AI Designer preview, and the
   editor. `mode="public"` hides empty sections; `mode="preview"` shows
   tasteful empty-state hints so the creator sees what to fill in. */

/* The row shape lives with the profile DTO (lib/artist-profiles):
   fetchPublicProfile normalizes the endpoint's published catalog into
   exactly this shape, so what the blocks render IS the wire contract. */
type MediaItem = ProfileMediaItem;

/* ─── Stories section (Worker 8 mount — 24h stories + highlights) ─────────── */
function StoriesSection({ profileId }: { profileId: string }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [stories, setStories] = useState<Story[]>([]);
  const [highlights, setHighlights] = useState<StoryHighlight[]>([]);
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);

  useEffect(() => {
    apiJson<{ stories: Story[] }>(getAccessToken, `/api/stories/by-profile/${profileId}`)
      .then((d) => setStories(d.stories ?? [])).catch(() => {});
    apiJson<{ highlights: StoryHighlight[] }>(getAccessToken, `/api/stories/highlights?profile_id=${profileId}`)
      .then((d) => setHighlights(d.highlights ?? [])).catch(() => {});
  }, [profileId, getAccessToken]);

  if (stories.length === 0 && highlights.length === 0) return null;
  return (
    <section aria-label={t("artistProfileSections.storiesAria")}>
      {stories.length > 0 && (
        <div className="flex gap-3 overflow-x-auto py-2">
          {stories.map((s, i) => (
            <button key={s.id} onClick={() => setViewerIdx(i)} className="flex w-[72px] shrink-0 flex-col items-center gap-1.5">
              <span className="rounded-full bg-gradient-to-tr from-[#d4af37] via-[#f5e08c] to-[#b8860b] p-[3px]">
                <img loading="lazy" src={s.media_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-[62px] w-[62px] rounded-full object-cover" />
              </span>
              <span className="w-full truncate text-center text-[11px] text-neutral-300">{t("artistProfileSections.storyCaption")}</span>
            </button>
          ))}
        </div>
      )}
      {highlights.length > 0 && (
        <div className="flex gap-3 overflow-x-auto py-2">
          {highlights.map((h) => (
            <div key={h.id} className="flex w-[72px] shrink-0 flex-col items-center gap-1.5 opacity-90">
              <span className="flex h-[62px] w-[62px] items-center justify-center overflow-hidden rounded-full border border-[#d4af37]/50 bg-[#141414]">
                {h.cover_url ? <img loading="lazy" src={h.cover_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-full w-full object-cover" /> : <span className="text-[#d4af37] text-lg">✦</span>}
              </span>
              <span className="w-full truncate text-center text-[11px] text-neutral-300">{h.title}</span>
            </div>
          ))}
        </div>
      )}
      {viewerIdx !== null && stories[viewerIdx] && (
        <StoryViewer stories={stories} startIndex={viewerIdx} onClose={() => setViewerIdx(null)} />
      )}
    </section>
  );
}

/* Internal vs external link renderer — keeps the link graph inside the
   platform for site routes, new-tab for off-site URLs. */
function SmartLink({ href, children, className, style }: {
  href: string; children: React.ReactNode; className?: string; style?: React.CSSProperties;
}) {
  if (/^https?:\/\//i.test(href)) {
    return <a href={href} target="_blank" rel="noopener noreferrer" className={className} style={style}>{children}</a>;
  }
  return <Link href={href} className={className} style={style}>{children}</Link>;
}

function Shell({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="ap-section" style={{ padding: "var(--ap-pad)" }}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2
          className="text-xl font-bold tracking-wide sm:text-2xl"
          style={{ fontFamily: "var(--ap-heading-font)", color: "var(--ap-text)" }}
        >
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div
      className="rounded-lg border border-dashed p-4 text-center text-sm"
      style={{ borderColor: "var(--ap-border)", color: "var(--ap-muted)" }}
    >
      {text}
    </div>
  );
}

/* ─── Featured media hero — CLICK-TO-PLAY, never autoplay with sound ─── */
export function HeroSection({ profile }: { profile: CreatorProfile }) {
  const { t } = useTranslation();
  const fm: FeaturedMedia | null = profile.featured_media;
  const [playing, setPlaying] = useState(false);
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);
  const isVideo = fm?.kind === "video";
  const verticalLabel =
    profile.vertical === "gaming" ? t("artistProfileSections.verticalStream") :
    profile.vertical === "podcast" ? t("artistProfileSections.verticalEpisode") :
    profile.vertical === "film" || profile.vertical === "tv" ? t("artistProfileSections.verticalTrailer") :
    profile.vertical === "education" ? t("artistProfileSections.verticalLesson") :
    profile.vertical === "music" ? t("artistProfileSections.verticalTrack") : t("artistProfileSections.verticalFeatured");

  useEffect(() => () => { mediaRef.current?.pause(); }, []);

  const toggle = () => {
    const el = mediaRef.current;
    if (!el || !fm?.url) return;
    if (playing) { el.pause(); setPlaying(false); }
    else { void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false)); }
  };

  return (
    <section className="ap-hero relative overflow-hidden">
      {(profile.banner_url || profile.is_official) && (
        <div
          className="absolute inset-0 bg-cover bg-center"
          style={{
            /* The King's throne room: the official house profile wears the
               palace as its banner unless it ever sets its own. Shark
               armrests per the owner's correction (no lions) — the shark
               version is the default since 2026-10-13. */
            backgroundImage: `url(${profile.banner_url ?? mediaUrl("images/king-throne-room-shark.webp")})`,
            opacity: 1 - profile.theme_config.banner.overlayOpacity,
          }}
        />
      )}
      <div
        className="absolute inset-0"
        style={{
          background: `linear-gradient(to top, var(--ap-bg) 4%, transparent 70%), linear-gradient(to top, rgba(0,0,0,${profile.theme_config.banner.overlayOpacity}), transparent 60%)`,
        }}
      />
      <div className="relative mx-auto max-w-4xl px-4 pb-10 pt-24 text-center sm:pt-32">
        {profile.avatar_url && (
          <img
            src={profile.avatar_url} onError={(e) => { e.currentTarget.style.display = "none"; }}
            alt={profile.display_name}
            className="mx-auto mb-4 h-24 w-24 rounded-full border-2 object-cover sm:h-28 sm:w-28"
            style={{ borderColor: "var(--ap-primary)" }}
          />
        )}
        <h1
          className="text-3xl font-black tracking-tight sm:text-5xl"
          style={{ fontFamily: "var(--ap-heading-font)", color: "var(--ap-onart-text)" }}
        >
          {profile.display_name}
        </h1>
        {profile.bio && (
          <p className="mx-auto mt-3 max-w-xl text-sm sm:text-base" style={{ color: "var(--ap-onart-muted)" }}>
            {profile.bio.split("\n")[0]}
          </p>
        )}

        {/* Featured media — honest tap-to-play. Browsers block autoplay with
            sound, so we say exactly what the tap does. */}
        <div
          className="mx-auto mt-6 max-w-2xl rounded-lg border p-4 text-left backdrop-blur"
          style={{ backgroundColor: "color-mix(in srgb, var(--ap-card) 82%, transparent)", borderColor: "var(--ap-border)" }}
        >
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.2em]" style={{ color: "var(--ap-primary)" }}>
            {verticalLabel}
          </div>
          {fm?.url ? (
            <div className="flex items-center gap-4">
              {isVideo ? (
                <video
                  ref={mediaRef as React.RefObject<HTMLVideoElement>}
                  src={fm.url}
                  poster={fm.thumbnailUrl}
                  className="h-20 w-32 shrink-0 rounded object-cover"
                  playsInline
                  preload="metadata"
                  onEnded={() => setPlaying(false)}
                />
              ) : (
                <>
                  {fm.thumbnailUrl && (
                    <img src={fm.thumbnailUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-20 w-20 shrink-0 rounded object-cover" />
                  )}
                  <audio
                    ref={mediaRef as React.RefObject<HTMLAudioElement>}
                    src={fm.url}
                    preload="metadata"
                    onEnded={() => setPlaying(false)}
                    className="hidden"
                  />
                </>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold" style={{ color: "var(--ap-text)" }}>
                  {fm.title || t("artistProfileSections.featuredDropFallback")}
                </div>
                <div className="text-xs" style={{ color: "var(--ap-muted)" }}>
                  {playing ? t("artistProfileSections.nowPlaying") : t(isVideo ? "artistProfileSections.tapPlayVideo" : fm.kind === "episode" ? "artistProfileSections.tapPlayEpisode" : "artistProfileSections.tapPlayTrack")}
                </div>
                {fm.pageUrl && (
                  <SmartLink
                    href={fm.pageUrl}
                    className="mt-1 inline-flex items-center gap-1 text-xs font-semibold underline"
                    style={{ color: "var(--ap-primary)" } as React.CSSProperties}
                  >
                    {isVideo ? t("artistProfileSections.openVideoPage") : fm.kind === "episode" ? t("artistProfileSections.openEpisodePage") : t("artistProfileSections.openTrackPage")} <ExternalLink className="h-3 w-3" />
                  </SmartLink>
                )}
              </div>
              <button
                onClick={toggle}
                aria-label={playing ? t("artistProfileSections.pauseAria") : t("artistProfileSections.playFeaturedAria")}
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-bold transition hover:scale-105"
                style={{ backgroundColor: "var(--ap-primary)", color: "#000" }}
              >
                {playing ? <Pause className="h-5 w-5" /> : <Play className="ml-0.5 h-5 w-5" />}
              </button>
            </div>
          ) : (
            <div className="text-sm" style={{ color: "var(--ap-muted)" }}>
              {t("artistProfileSections.heroEmpty")}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/* ─── Media rows (tracks / videos) ─── */
export function MediaRowSection({ title, items, kind }: { title: string; items: MediaItem[]; kind: "track" | "video" }) {
  const { t } = useTranslation();
  const [activeId, setActiveId] = useState<string | null>(null);
  if (!items.length) return null;
  return (
    <Shell title={title}>
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((it) => (
          <div
            key={it.id}
            className="rounded-lg border p-3 transition hover:-translate-y-0.5"
            style={{
              backgroundColor: "var(--ap-card)",
              borderColor: it.isPinned ? "var(--ap-primary)" : "var(--ap-border)",
              boxShadow: it.isPinned
                ? "0 0 14px color-mix(in srgb, var(--ap-primary) 22%, transparent)"
                : undefined,
            }}
          >
            <div className="flex items-center gap-3">
              {it.thumbnailUrl ? (
                <img loading="lazy" src={it.thumbnailUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-14 w-14 shrink-0 rounded object-cover" />
              ) : (
                <span
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded"
                  style={{ backgroundColor: "var(--ap-surface)", color: "var(--ap-primary)" }}
                >
                  <Play className="h-5 w-5" />
                </span>
              )}
              <span className="min-w-0 flex-1">
                {it.isPinned && (
                  <span
                    className="mb-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider"
                    style={{ backgroundColor: "var(--ap-primary)", color: "#14100a" }}
                  >
                    <Pin className="h-3 w-3" /> {t("artistProfileSections.pinned")}
                  </span>
                )}
                {it.href ? (
                  <SmartLink href={it.href} className="block truncate text-sm font-semibold underline decoration-dotted underline-offset-2" style={{ color: "var(--ap-text)" }}>
                    {it.title}
                  </SmartLink>
                ) : (
                  <span className="block truncate text-sm font-semibold" style={{ color: "var(--ap-text)" }}>{it.title}</span>
                )}
                <span className="text-xs" style={{ color: "var(--ap-muted)" }}>
                  {[it.duration, typeof it.plays === "number" ? t("artistProfileSections.playsCount", { count: it.plays.toLocaleString() }) : null].filter(Boolean).join(" · ")}
                </span>
              </span>
              <button aria-expanded={activeId === it.id}
                onClick={() => setActiveId(activeId === it.id ? null : it.id)}
                aria-label={activeId === it.id ? t("artistProfileSections.hidePlayerAria") : t("artistProfileSections.previewAria")}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                style={{ backgroundColor: "var(--ap-surface)", color: "var(--ap-primary)" }}
              >
                <Play className="h-4 w-4" />
              </button>
            </div>
            {it.url && activeId === it.id && (
              kind === "video"
                ? <video src={it.url} controls playsInline className="mt-2 w-full rounded" />
                : <audio src={it.url} controls preload="metadata" className="mt-2 w-full" />
            )}
          </div>
        ))}
      </div>
    </Shell>
  );
}

/* ─── Series / seasons / episodes grouping ─── */
function SeriesSection({ title, series }: { title: string; series: SeriesEntry[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(series[0]?.id ?? null);
  if (!series.length) return null;
  return (
    <Shell title={title}>
      <div className="space-y-3">
        {series.map((s) => (
          <div
            key={s.id}
            className="overflow-hidden rounded-lg border"
            style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
          >
            <button aria-expanded={open === s.id}
              onClick={() => setOpen(open === s.id ? null : s.id)}
              className="flex w-full items-center gap-3 p-3 text-left"
            >
              {s.thumbnailUrl && <img loading="lazy" src={s.thumbnailUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-12 w-20 rounded object-cover" />}
              <span className="flex-1 font-semibold" style={{ color: "var(--ap-text)" }}>{s.title}</span>
              <ChevronDown
                className="h-4 w-4 transition-transform"
                style={{ color: "var(--ap-muted)", transform: open === s.id ? "rotate(180deg)" : undefined }}
              />
            </button>
            {open === s.id && (
              <div className="border-t px-3 py-2" style={{ borderColor: "var(--ap-border)" }}>
                {s.seasons.map((season) => (
                  <div key={String(season.season)} className="py-2">
                    <div className="mb-1 text-xs font-bold uppercase tracking-widest" style={{ color: "var(--ap-primary)" }}>
                      {season.title ? t("artistProfileSections.seasonWithTitle", { season: season.season, title: season.title }) : t("artistProfileSections.seasonLabel", { season: season.season })}
                    </div>
                    {season.episodes.map((ep) => (
                      <div key={ep.id} className="flex items-center gap-3 py-1.5">
                        {ep.thumbnailUrl && <img loading="lazy" src={ep.thumbnailUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-9 w-14 rounded object-cover" />}
                        <span className="flex-1 truncate text-sm" style={{ color: "var(--ap-text)" }}>{ep.title}</span>
                        {ep.duration && <span className="text-xs" style={{ color: "var(--ap-muted)" }}>{ep.duration}</span>}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </Shell>
  );
}

/* ─── Stream schedule + live-now ─── */
function ScheduleSection({ title, profile }: { title: string; profile: CreatorProfile }) {
  const { t } = useTranslation();
  const info = profile.stream_schedule;
  if (!info) return null;
  const slots = info.schedule ?? [];
  return (
    <Shell title={title}>
      {info.isLive ? (
        <a
          href={info.liveUrl || "#"}
          className="mb-3 flex items-center gap-3 rounded-lg border p-4"
          style={{ borderColor: "var(--ap-primary)", backgroundColor: "color-mix(in srgb, var(--ap-primary) 12%, var(--ap-card))" }}
        >
          <span className="relative flex h-3 w-3">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-red-500" />
          </span>
          <span className="flex-1">
            <span className="block font-bold" style={{ color: "var(--ap-text)" }}>{info.platform ? t("artistProfileSections.liveNowOn", { platform: info.platform }) : t("artistProfileSections.liveNow")}</span>
            <span className="text-sm" style={{ color: "var(--ap-muted)" }}>{t("artistProfileSections.liveNowSub")}</span>
          </span>
          <Radio className="h-5 w-5" style={{ color: "var(--ap-primary)" }} />
        </a>
      ) : info.nextStream ? (
        <div className="mb-3 rounded-lg border p-3 text-sm" style={{ borderColor: "var(--ap-border)", color: "var(--ap-muted)" }}>
          <Calendar className="mr-2 inline h-4 w-4" style={{ color: "var(--ap-primary)" }} />
          {t("artistProfileSections.nextStreamLabel")}<strong style={{ color: "var(--ap-text)" }}>{info.nextStream}</strong>
        </div>
      ) : null}
      {slots.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {slots.map((s, i) => (
            <div
              key={i}
              className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm"
              style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
            >
              <span className="font-semibold" style={{ color: "var(--ap-text)" }}>{s.day}</span>
              <span style={{ color: "var(--ap-muted)" }}>{s.time}{s.label ? ` · ${s.label}` : ""}</span>
            </div>
          ))}
        </div>
      )}
    </Shell>
  );
}

/* ─── Media kit — stats, rates, collab CTA ─── */
function MediaKitSection({ title, profile }: { title: string; profile: CreatorProfile }) {
  const { t } = useTranslation();
  const kit = profile.media_kit;
  if (!kit) return null;
  const stats = [
    kit.followers && { label: t("artistProfileSections.statFollowers"), value: kit.followers },
    kit.avgViews && { label: t("artistProfileSections.statAvgViews"), value: kit.avgViews },
    kit.engagement && { label: t("artistProfileSections.statEngagement"), value: kit.engagement },
  ].filter(Boolean) as { label: string; value: string }[];
  return (
    <Shell
      title={title}
      action={
        <Link
          href="/brand-deals"
          className="flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold transition hover:scale-105"
          style={{ backgroundColor: "var(--ap-primary)", color: "#000" }}
        >
          <Megaphone className="h-4 w-4" /> {t("artistProfileSections.workWithMe")}
        </Link>
      }
    >
      {stats.length > 0 && (
        <div className="mb-3 grid grid-cols-3 gap-2">
          {stats.map((s) => (
            <div
              key={s.label}
              className="rounded-lg border p-3 text-center"
              style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
            >
              <div className="text-lg font-black sm:text-2xl" style={{ color: "var(--ap-primary)", fontFamily: "var(--ap-heading-font)" }}>
                {s.value}
              </div>
              <div className="text-[11px] uppercase tracking-widest" style={{ color: "var(--ap-muted)" }}>{s.label}</div>
            </div>
          ))}
        </div>
      )}
      {kit.audienceNote && (
        <p className="mb-3 text-sm" style={{ color: "var(--ap-muted)" }}>{kit.audienceNote}</p>
      )}
      {kit.rates && kit.rates.length > 0 && (
        <div className="overflow-hidden rounded-lg border" style={{ borderColor: "var(--ap-border)" }}>
          {kit.rates.map((r, i) => (
            <div
              key={i}
              className="flex items-center justify-between px-4 py-2.5 text-sm"
              style={{
                backgroundColor: i % 2 ? "var(--ap-card)" : "var(--ap-surface)",
                color: "var(--ap-text)",
              }}
            >
              <span>{r.label}</span>
              <strong style={{ color: "var(--ap-primary)" }}>{r.price}</strong>
            </div>
          ))}
        </div>
      )}
      {kit.contactEmail && (
        <a
          href={`mailto:${kit.contactEmail}`}
          className="mt-3 inline-block text-sm underline"
          style={{ color: "var(--ap-primary)" }}
        >
          {kit.contactEmail}
        </a>
      )}
    </Shell>
  );
}

/* ─── Merch shelf — products link out; shelf links to their shop ─── */
export function MerchSection({ title, profile }: { title: string; profile: CreatorProfile }) {
  const { t } = useTranslation();
  const items = profile.merch_items ?? [];
  /* Public viewers go to the public shop page — never the owner's shop
     manager (/my-shop). Resolution lives in lib/profile-shop-link. */
  const shopHref = merchShopHref(profile);
  return (
    <Shell
      title={title}
      action={
        <SmartLink
          href={shopHref}
          className="flex items-center gap-1.5 text-sm font-semibold underline"
          style={{ color: "var(--ap-primary)" }}
        >
          <ShoppingBag className="h-4 w-4" /> {t("artistProfileSections.fullShop")}
        </SmartLink>
      }
    >
      {items.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {items.slice(0, 8).map((m: MerchItem) => (
            <SmartLink
              key={m.id}
              href={m.url || shopHref}
              className="group overflow-hidden rounded-lg border transition hover:-translate-y-0.5"
              style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
            >
              {m.imageUrl && <img src={m.imageUrl} loading="lazy" onError={(e) => { e.currentTarget.style.display = "none"; }} alt={m.title} className="aspect-square w-full object-cover" />}
              <div className="p-2.5">
                <div className="truncate text-sm font-semibold" style={{ color: "var(--ap-text)" }}>{m.title}</div>
                {m.price && <div className="text-sm font-bold" style={{ color: "var(--ap-primary)" }}>{m.price}</div>}
              </div>
            </SmartLink>
          ))}
        </div>
      ) : (
        <LinkCardSection
          cta={t("artistProfileSections.visitShopCta")}
          blurb={t("artistProfileSections.merchBlurb")}
          href={shopHref}
          icon={<ShoppingBag className="h-6 w-6" />}
        />
      )}
    </Shell>
  );
}

/* ─── Events — tour dates link to their event pages; section links to /tour ─── */
function EventsSection({ title, profile }: { title: string; profile: CreatorProfile }) {
  const { t } = useTranslation();
  const events = profile.events ?? [];
  const isMusic = profile.vertical === "music";
  return (
    <Shell
      title={title}
      action={
        <SmartLink
          href="/tour"
          className="flex items-center gap-1.5 text-sm font-semibold underline"
          style={{ color: "var(--ap-primary)" }}
        >
          <Calendar className="h-4 w-4" /> {isMusic ? t("artistProfileSections.allTourDates") : t("artistProfileSections.allDates")}
        </SmartLink>
      }
    >
      {events.length > 0 ? (
        <div className="space-y-2">
          {events.slice(0, 6).map((e: ProfileEventItem) => (
            <SmartLink
              key={e.id}
              href={e.url || "/tour"}
              className="flex items-center gap-3 rounded-lg border p-3 transition hover:-translate-y-0.5"
              style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
            >
              <span
                className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-lg"
                style={{ backgroundColor: "var(--ap-surface)" }}
              >
                <Calendar className="h-5 w-5" style={{ color: "var(--ap-primary)" }} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold" style={{ color: "var(--ap-text)" }}>{e.title}</span>
                <span className="flex items-center gap-1 text-xs" style={{ color: "var(--ap-muted)" }}>
                  {e.date && <span>{e.date}</span>}
                  {(e.venue || e.city) && (
                    <span className="flex items-center gap-0.5">
                      <MapPin className="h-3 w-3" /> {[e.venue, e.city].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </span>
              </span>
              <ExternalLink className="h-4 w-4 shrink-0" style={{ color: "var(--ap-muted)" }} />
            </SmartLink>
          ))}
        </div>
      ) : (
        <LinkCardSection
          cta={isMusic ? t("artistProfileSections.seeTourDates") : t("artistProfileSections.seeDates")}
          blurb={t("artistProfileSections.eventsBlurb")}
          href="/tour"
          icon={<Calendar className="h-6 w-6" />}
        />
      )}
    </Shell>
  );
}

/* ─── Social posts feed ─── */
function PostsSection({ title, posts }: { title: string; posts: SocialPostItem[] }) {
  if (!posts.length) return null;
  return (
    <Shell title={title}>
      <div className="grid gap-3 sm:grid-cols-3">
        {posts.slice(0, 6).map((p) => {
          const inner = (
            <>
              {p.imageUrl && <img src={p.imageUrl} loading="lazy" onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="aspect-video w-full rounded-t-lg object-cover" />}
              <div className="p-3">
                <p className="line-clamp-3 text-sm" style={{ color: "var(--ap-text)" }}>{p.text}</p>
                {p.created_at && (
                  <div className="mt-1 text-[11px]" style={{ color: "var(--ap-muted)" }}>
                    {new Date(p.created_at).toLocaleDateString()}
                  </div>
                )}
              </div>
            </>
          );
          return p.url ? (
            <SmartLink
              key={p.id}
              href={p.url}
              className="overflow-hidden rounded-lg border transition hover:-translate-y-0.5"
              style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
            >
              {inner}
            </SmartLink>
          ) : (
            <div
              key={p.id}
              className="overflow-hidden rounded-lg border"
              style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
            >
              {inner}
            </div>
          );
        })}
      </div>
    </Shell>
  );
}

/* ─── Simple link cards: merch, events ───
   The empty-state card for a section that already renders its own
   Shell header (MerchSection / EventsSection). It must NOT render a
   second Shell of its own — nested, it duplicated the section title
   as two stacked <h2>s ("My Picks" twice on the public profile). */
function LinkCardSection({
  blurb, cta, href, icon,
}: { blurb: string; cta: string; href: string; icon: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-4 rounded-lg border p-4 transition hover:-translate-y-0.5"
      style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
    >
      <span style={{ color: "var(--ap-primary)" }}>{icon}</span>
      <span className="flex-1">
        <span className="block font-semibold" style={{ color: "var(--ap-text)" }}>{cta}</span>
        <span className="text-sm" style={{ color: "var(--ap-muted)" }}>{blurb}</span>
      </span>
    </Link>
  );
}

/* ─── Shout wall ─── */
export function ShoutWallSection({ title, slug, preview }: { title: string; slug: string; preview?: boolean }) {
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const [comments, setComments] = useState<ProfileComment[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  /* Creator comment controls (#27): the server only returns held/hidden
     comments to the wall owner and their authors, and flags the owner —
     the owner gets inline pin/hide/approve/reject + the settings panel. */
  const [viewerIsOwner, setViewerIsOwner] = useState(false);
  const [heldNotice, setHeldNotice] = useState<string | null>(null);
  /* A refused shout must SAY why: the server's refusal is the
     member-facing surface on every other posting seam (a moderation
     pause names itself and its end date in the API error), and this
     composer used to swallow it — the draft just sat there. */
  const [sendError, setSendError] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);

  const loadWall = async () => {
    const token = user ? await getAccessToken().catch(() => null) : null;
    const { comments: list, viewerIsOwner: isOwner } = await fetchWallThread(slug, token);
    setComments(list as unknown as ProfileComment[]);
    setViewerIsOwner(isOwner);
  };

  useEffect(() => {
    if (preview) return;
    let cancelled = false;
    setLoadError(false);
    loadWall()
      .catch(async () => {
        /* Fall back to the plain public read if the threaded read fails. */
        const c = await fetchComments(slug);
        if (!cancelled) setComments(c);
      })
      .catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, preview, retryNonce]);

  const actOnComment = async (c: ProfileComment, action: CommentControlAction) => {
    setActingId(c.id);
    try {
      const token = await getAccessToken();
      await runCommentAction(token, "wall", c.id, action);
      await loadWall();
    } catch { /* leave the list as-is; the next load tells the truth */ }
    finally { setActingId(null); }
  };

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setHeldNotice(null);
    setSendError(null);
    try {
      const c = await postComment(slug, body);
      setComments((prev) => [c, ...prev]);
      setDraft("");
      if (c.status === "held") setHeldNotice(c.held_copy ?? HELD_COPY);
    } catch (e) {
      /* The draft stays (nothing the member wrote is lost) — and now
         the refusal says why, in the server's own words. */
      setSendError(plainErrorText(e, t("artistProfileSections.errShoutSend")));
    }
    finally { setSending(false); }
  };

  return (
    <Shell title={title}>
      {!preview && !user && (
        /* Guest honesty (access lockdown Lane 3): the wall is public to
           read, but posting is member-only server-side — a guest used to
           get a working-looking composer whose send silently kept the
           draft. Guests now get the memberships pattern instead: an
           honest sign-in pitch in the composer's place. */
        <div
          className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2"
          style={{ backgroundColor: "var(--ap-surface)", borderColor: "var(--ap-border)" }}
          data-testid="shout-wall-signin"
        >
          <p className="min-w-0 flex-1 text-sm" style={{ color: "var(--ap-muted)" }}>
            {t("artistProfileSections.wallGuestPitch")}
          </p>
          <Link
            href={`/login?next=/artist/${encodeURIComponent(slug)}`}
            className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-bold transition hover:scale-[1.02]"
            style={{ backgroundColor: "var(--ap-primary)", color: "#000" }}
          >
            <MessageSquare className="h-4 w-4" /> {t("artistProfileSections.signInToShout")}
          </Link>
        </div>
      )}
      {!preview && user && (
        <div className="mb-3 flex gap-2">
          <input aria-label={t("artistProfileSections.wallPlaceholder")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void send(); }}
            placeholder={t("artistProfileSections.wallPlaceholder")}
            maxLength={280}
            className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
            style={{ backgroundColor: "var(--ap-surface)", borderColor: "var(--ap-border)", color: "var(--ap-text)" }}
          />
          <button
            onClick={() => void send()}
            disabled={sending || !draft.trim()}
            className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-40"
            style={{ backgroundColor: "var(--ap-primary)", color: "#000" }}
          >
            <MessageSquare className="h-4 w-4" /> {t("artistProfileSections.shoutSubmit")}
          </button>
        </div>
      )}
      {!preview && user && sendError && (
        <p role="alert" className="mb-3 rounded-lg border px-3 py-2 text-sm" style={{ backgroundColor: "var(--ap-surface)", borderColor: "var(--ap-border)", color: "var(--ap-text)" }}>
          {sendError}
        </p>
      )}
      {loadError && comments.length === 0 ? (
        <div className="rounded-lg border p-4 text-center" style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}>
          <AlertTriangle className="mx-auto h-6 w-6" style={{ color: "var(--ap-primary)" }} />
          <p className="mt-2 text-sm font-semibold" style={{ color: "var(--ap-text)" }}>{t("artistProfileSections.wallLoadErrorTitle")}</p>
          <p className="mt-1 text-xs" style={{ color: "var(--ap-muted)" }}>{t("artistProfileSections.wallLoadErrorSub")}</p>
          <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="mt-3 inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-xs font-bold" style={{ backgroundColor: "var(--ap-primary)", color: "#000" }}>
            <RotateCcw className="h-3.5 w-3.5" /> {t("artistProfileSections.tryAgainLabel")}
          </button>
        </div>
      ) : comments.length === 0 ? (
        preview ? <EmptyHint text={t("artistProfileSections.wallPreviewHint")} /> : (
          <p className="text-sm" style={{ color: "var(--ap-muted)" }}>
            {t("artistProfileSections.wallEmpty")} <Sparkles className="inline h-4 w-4" style={{ color: "var(--ap-primary)" }} />
          </p>
        )
      ) : (
        <div className="space-y-2">
          {comments.slice(0, 10).map((c) => (
            <div
              key={c.id}
              className="rounded-lg border p-3"
              style={{ backgroundColor: "var(--ap-card)", borderColor: "var(--ap-border)" }}
            >
              <div className="mb-1 flex items-center gap-2">
                {c.author_avatar_url && <img loading="lazy" src={c.author_avatar_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-6 w-6 rounded-full object-cover" />}
                {c.author_slug ? (
                  <Link href={`/artist/${encodeURIComponent(c.author_slug)}`} className="text-xs font-bold underline decoration-dotted underline-offset-2" style={{ color: "var(--ap-primary)" }}>
                    {c.author_name}
                  </Link>
                ) : (
                  <span className="text-xs font-bold" style={{ color: "var(--ap-primary)" }}>{c.author_name}</span>
                )}
                {(c.pinned || c.is_pinned) && (
                  <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ backgroundColor: "var(--ap-primary)", color: "#000" }}>
                    <Pin className="h-3 w-3" /> {t("artistProfileSections.pinnedByCreator")}
                  </span>
                )}
                {c.status === "held" && (
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ backgroundColor: "var(--ap-surface)", color: "var(--ap-text)" }}>
                    {t("artistProfileSections.heldForReview")}
                  </span>
                )}
                {c.status === "hidden" && (
                  <span className="rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ backgroundColor: "var(--ap-surface)", color: "var(--ap-muted)" }}>
                    {t("artistProfileSections.hiddenBadge")}
                  </span>
                )}
                {c.author_user_id !== user?.id && (
                  <span className="ml-auto">
                    <ReportButton
                      targetType="comment"
                      targetId={c.id}
                      variant="text"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold transition hover:opacity-75"
                      style={{ color: "var(--ap-muted)" }}
                    />
                  </span>
                )}
              </div>
              <p className="text-sm" style={{ color: "var(--ap-text)" }}>{c.body}</p>
              {c.status === "held" && (
                <p className="mt-1 text-xs" style={{ color: "var(--ap-muted)" }}>{c.held_copy ?? HELD_COPY}</p>
              )}
              {c.status === "hidden" && (
                <p className="mt-1 text-xs" style={{ color: "var(--ap-muted)" }}>{HIDDEN_COPY}</p>
              )}
              {viewerIsOwner && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ownerActionsFor(c).map((a) => (
                    <button
                      key={a}
                      type="button"
                      disabled={actingId === c.id}
                      onClick={() => void actOnComment(c, a)}
                      className="rounded-full border px-2.5 py-1 text-[11px] font-bold disabled:opacity-40"
                      style={{ borderColor: "var(--ap-border)", color: "var(--ap-text)" }}
                    >
                      {a === "pin" ? t("artistProfileSections.actionPin") : a === "unpin" ? t("artistProfileSections.actionUnpin") : a === "hide" ? t("artistProfileSections.actionHide") : a === "unhide" ? t("artistProfileSections.actionUnhide") : a === "approve" ? t("artistProfileSections.actionApprove") : t("artistProfileSections.actionReject")}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {heldNotice && (
        <p className="mt-3 rounded-lg border px-3 py-2 text-sm" style={{ borderColor: "var(--ap-border)", color: "var(--ap-text)" }}>
          {t("artistProfileSections.heldNoticeLead")}{heldNotice}
        </p>
      )}
      {!preview && viewerIsOwner && <CommentControlsPanel />}
    </Shell>
  );
}

/* ─── Top creators — the MySpace strip ─── */
function TopCreatorsSection({ title, slugs }: { title: string; slugs: string[] }) {
  const [peeks, setPeeks] = useState<Record<string, { display_name: string; avatar_url: string | null }>>({});
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const out: typeof peeks = {};
      await Promise.all(slugs.slice(0, 8).map(async (s) => {
        try {
          const res = await fetch(`/api/creator-profiles/${encodeURIComponent(s)}`);
          if (!res.ok) return;
          const data = await res.json();
          const p = data.profile ?? data;
          out[s] = { display_name: p.display_name ?? s, avatar_url: p.avatar_url ?? null };
        } catch { /* skip */ }
      }));
      if (!cancelled) setPeeks(out);
    })();
    return () => { cancelled = true; };
  }, [slugs.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!slugs.length) return null;
  return (
    <Shell title={title}>
      <div className="flex gap-3 overflow-x-auto pb-2">
        {slugs.slice(0, 8).map((s) => {
          const peek = peeks[s];
          return (
            <Link key={s} href={`/artist/${encodeURIComponent(s)}`} className="group w-20 shrink-0 text-center">
              {peek?.avatar_url ? (
                <img loading="lazy"
                  src={peek.avatar_url} onError={(e) => { e.currentTarget.style.display = "none"; }}
                  alt={peek.display_name}
                  className="mx-auto h-16 w-16 rounded-full border-2 object-cover transition group-hover:scale-105"
                  style={{ borderColor: "var(--ap-border)" }}
                />
              ) : (
                <span
                  className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border-2 text-lg font-black"
                  style={{ borderColor: "var(--ap-border)", backgroundColor: "var(--ap-surface)", color: "var(--ap-primary)", fontFamily: "var(--ap-heading-font)" }}
                >
                  {(peek?.display_name ?? s).slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="mt-1 block truncate text-[11px]" style={{ color: "var(--ap-muted)" }}>
                {peek?.display_name ?? s}
              </span>
            </Link>
          );
        })}
      </div>
    </Shell>
  );
}

/* ─── Profile chrome: follow / tip / share / badge ─── */
export function ProfileActions({ profile }: { profile: CreatorProfile }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [following, setFollowing] = useState(false);
  const [count, setCount] = useState(profile.follower_count);
  const [shared, setShared] = useState(false);

  const toggleFollow = async () => {
    try {
      if (following) {
        const r = await (await import("@/lib/artist-profiles")).unfollowProfile(profile.slug);
        setCount(r.follower_count); setFollowing(false);
      } else {
        const r = await (await import("@/lib/artist-profiles")).followProfile(profile.slug);
        setCount(r.follower_count); setFollowing(true);
      }
    } catch { /* stay quiet — no dead button, just no-op on auth failure */ }
  };

  const share = async () => {
    /* Custom domain first — shares point at the creator's world, not ours. */
    const base = profileUrl(profile);
    const url = profile.referral_code
      ? `${base}?ref=${encodeURIComponent(profile.referral_code)}`
      : base;
    try {
      if (navigator.share) await navigator.share({ title: `${profile.display_name} — Bow Down Visuals`, url });
      else await navigator.clipboard.writeText(url);
      setShared(true); setTimeout(() => setShared(false), 2000);
    } catch { /* user cancelled */ }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-center gap-2 px-4 pb-6">
      {/* Guest honesty (access lockdown Lane 3): follow is member-only
          server-side, so a guest's Follow click used to silently no-op.
          Guests get the memberships pattern — "Sign in to follow" back
          to this exact profile — members keep the toggle untouched. */}
      {!user ? (
        <Link
          href={`/login?next=/artist/${encodeURIComponent(profile.slug)}`}
          data-testid="profile-follow-signin"
          className="flex items-center gap-1.5 rounded-full px-5 py-2 text-sm font-bold transition hover:scale-105"
          style={{ backgroundColor: "var(--ap-primary)", color: "#000" }}
        >
          <Heart className="h-4 w-4" />
          {t("artistProfileSections.signInToFollow", { count: count.toLocaleString() })}
        </Link>
      ) : (
        <button
          onClick={() => void toggleFollow()}
          className="flex items-center gap-1.5 rounded-full px-5 py-2 text-sm font-bold transition hover:scale-105"
          style={following
            ? { border: "1px solid var(--ap-primary)", color: "var(--ap-primary)", backgroundColor: "transparent" }
            : { backgroundColor: "var(--ap-primary)", color: "#000" }}
        >
          <Heart className={`h-4 w-4 ${following ? "fill-current" : ""}`} />
          {t(following ? "artistProfileSections.followingCount" : "artistProfileSections.followCount", { count: count.toLocaleString() })}
        </button>
      )}
      {profile.tip_jar_enabled && (
        <Link
          href={jarPath(profile.slug)}
          className="flex items-center gap-1.5 rounded-full border px-5 py-2 text-sm font-bold transition hover:scale-105"
          style={{ borderColor: "var(--ap-border)", color: "var(--ap-text)" }}
        >
          <Gift className="h-4 w-4" style={{ color: "var(--ap-primary)" }} /> {t("artistProfileSections.tipJar")}
        </Link>
      )}
      {/* The Reverse Door, contextual (owner, 2026-10-17): profiles carry
          their own way into the World, beside Follow / Tip / Share. It
          lands in the King's Hall — the shared room that exists today —
          never a promised per-creator room. */}
      <Link
        href={WORLD_ROUTE}
        data-testid={PROFILE_VISIT_WORLD_TEST_ID}
        className="flex items-center gap-1.5 rounded-full border px-5 py-2 text-sm font-bold transition hover:scale-105"
        style={{ borderColor: "var(--ap-border)", color: "var(--ap-text)" }}
      >
        <Crown className="h-4 w-4" style={{ color: "var(--ap-primary)" }} /> {VISIT_WORLD_LABEL}
      </Link>
      <button
        onClick={() => void share()}
        aria-label={t("artistProfileSections.shareProfileAria")}
        className="flex h-9 w-9 items-center justify-center rounded-full border transition hover:scale-105"
        style={{ borderColor: "var(--ap-border)", color: "var(--ap-muted)" }}
      >
        {shared ? <Check className="h-4 w-4 text-emerald-400" /> : <Share2 className="h-4 w-4" />}
      </button>
      {/* Report docks in the same action row (Stack-4 #3): anyone can
          report, guests included (owner-approved Moderation and
          Takedown Rules, Nov 11, 2026), and never on your own
          profile — the rail refuses self-reports server-side too,
          this just keeps the dead end off the page. */}
      {profile.user_id !== user?.id && (
        <ReportButton
          targetType="profile"
          targetId={profile.id}
          variant="text"
          className="flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-bold transition hover:scale-105"
          style={{ borderColor: "var(--ap-border)", color: "var(--ap-muted)" }}
        />
      )}
    </div>
  );
}

export function MadeWithBadge({ referralCode }: { referralCode?: string | null }) {
  const { t } = useTranslation();
  const href = referralCode ? `/?ref=${encodeURIComponent(referralCode)}` : "/";
  return (
    <div className="flex justify-center px-4 pb-10">
      <Link
        href={href}
        className="flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-semibold transition hover:scale-105"
        style={{ borderColor: "var(--ap-border)", color: "var(--ap-muted)" }}
      >
        <BadgeCheck className="h-4 w-4" style={{ color: "var(--ap-primary)" }} />
        {t("artistProfileSections.poweredBy")}
      </Link>
    </div>
  );
}

/* ─── Master section switch ───
   ProfileSectionByType renders ONE section-sourced block. The public
   page drives it from the profile's block layout (the Grand Stage
   composition); ProfileSections below keeps the stored-sections order
   for the AI Designer preview and the editor. */
export function ProfileSectionByType({
  profile, section, mode = "public",
}: { profile: CreatorProfile; section: ProfileSection; mode?: "public" | "preview" }) {
  const { t } = useTranslation();
  const preview = mode === "preview";
  const s = section;
  /* The published catalog arrives normalized on the profile itself
     (fetchPublicProfile maps the endpoint's top_tracks / top_videos
     onto media_items at the fetch boundary). */
  const mediaItems = profile.media_items;

  switch (s.type) {
    case "hero":
      return <HeroSection profile={profile} />;
    case "tracks":
      return mediaItems?.tracks?.length
        ? <MediaRowSection title={s.title} items={mediaItems.tracks} kind="track" />
        : preview ? <Shell title={s.title}><EmptyHint text={t("artistProfileSections.emptyTracks")} /></Shell> : null;
    case "videos":
      return mediaItems?.videos?.length
        ? <MediaRowSection title={s.title} items={mediaItems.videos} kind="video" />
        : preview ? <Shell title={s.title}><EmptyHint text={t("artistProfileSections.emptyVideos")} /></Shell> : null;
    case "series":
      return profile.series?.length
        ? <SeriesSection title={s.title} series={profile.series} />
        : preview ? <Shell title={s.title}><EmptyHint text={t("artistProfileSections.emptySeries")} /></Shell> : null;
    case "merch":
      return <MerchSection title={s.title} profile={profile} />;
    case "events":
      return <EventsSection title={s.title} profile={profile} />;
    case "posts":
      return profile.social_posts?.length
        ? <PostsSection title={s.title} posts={profile.social_posts} />
        : preview ? <Shell title={s.title}><EmptyHint text={t("artistProfileSections.emptyPosts")} /></Shell> : null;
    case "schedule":
      return profile.stream_schedule
        ? <ScheduleSection title={s.title} profile={profile} />
        : preview ? <Shell title={s.title}><EmptyHint text={t("artistProfileSections.emptySchedule")} /></Shell> : null;
    case "mediakit":
      return profile.media_kit
        ? <MediaKitSection title={s.title} profile={profile} />
        : preview ? <Shell title={s.title}><EmptyHint text={t("artistProfileSections.emptyMediakit")} /></Shell> : null;
    case "bio":
      return profile.bio ? (
        <Shell title={s.title}>
          <RichText source={profile.bio} className="ap-bio max-w-3xl text-sm leading-relaxed sm:text-base" />
        </Shell>
      ) : preview ? <Shell title={s.title}><EmptyHint text={t("artistProfileSections.emptyBio")} /></Shell> : null;
    case "shoutwall":
      return <ShoutWallSection title={s.title} slug={profile.slug} preview={preview} />;
    case "stories":
      return <StoriesSection profileId={profile.id} />;
    case "topcreators":
      return <TopCreatorsSection title={s.title} slugs={profile.top_creators} />;
    default:
      return null;
  }
}

export function ProfileSections({
  profile, mode = "public",
}: { profile: CreatorProfile; mode?: "public" | "preview" }) {
  return (
    <>
      {profile.sections.filter((s) => s.visible).map((s: ProfileSection) => (
        <ProfileSectionByType key={s.id} profile={profile} section={s} mode={mode} />
      ))}
    </>
  );
}
