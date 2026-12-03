import { useEffect, useMemo, useState } from "react";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { Link, useRoute } from "wouter";
import {
  Trophy, Loader2, ArrowLeft, Crown, Medal, Share2,
  ChevronRight, Sparkles, AlertTriangle, RotateCcw, Clapperboard,
} from "lucide-react";
import { JsonLd } from "@/components/seo/json-ld";
import { usePageTitle } from "@/hooks/use-page-title";
import { useAuth } from "@/contexts/AuthContext";
import ShareMenu from "@/components/ShareMenu";
import ContestHubWidget from "@/components/challenges/ContestHubWidget";
import { formatBucs, formatBucsShort, ordinal } from "@/lib/visual-bucs";
import { buildWinnerReelHref } from "@/lib/video-templates";
import { useTranslation } from "react-i18next";

const DESCRIPTION = "winners.the_winners_circle_meet_the_creators_taking";

/* ─── Winners' circle ──────────────────────────────────────────────────────
   /winners                  — all-time hall of fame (SEO-indexable)
   /challenge/:slug/winners  — per-challenge winners (SEO-indexable)

   The fame loop: compete → share entry for votes → winner fame → new users.
   Every winner card is shareable (X, WhatsApp, copy link, native share) so
   the crown markets itself. Gold/black luxury throughout. */

interface WinnerItem {
  place: number; prize_credits: number; announced_at: string;
  challenge: { slug: string; title: string; hashtag?: string };
  video: { id: string; title: string; thumbnail_url?: string | null };
  creator: { slug: string | null; display_name: string | null; avatar_url: string | null };
}

interface ChallengeWinnersResponse {
  challenge: { slug: string; title: string; hashtag: string; cover_url: string | null; status: string };
  announced: boolean;
  winners: Array<{
    place: number; prize_credits: number; announced_at: string;
    video: { id: string; title: string; video_url?: string; thumbnail_url: string | null };
    creator: { slug: string | null; display_name: string | null; avatar_url: string | null };
  }>;
}

const PLACE_STYLE: Record<number, { ring: string; badge: string; label: string; icon: "crown" | "medal" }> = {
  1: { ring: "border-primary/70", badge: "bg-primary text-black", label: "cheatCodeJackpot.championFallback", icon: "crown" },
  2: { ring: "border-zinc-300/50", badge: "bg-zinc-300 text-black", label: "winners.runner_up", icon: "medal" },
  3: { ring: "border-amber-700/60", badge: "bg-amber-700 text-white", label: "winners.3rd_place", icon: "medal" },
};

function PlaceIcon({ place, className }: { place: number; className?: string }) {
  const kind = PLACE_STYLE[place]?.icon ?? "medal";
  return kind === "crown"
    ? <Crown className={className} />
    : <Medal className={className} />;
}

/* ─── Shareable winner card ─────────────────────────────────────────────── */
function WinnerCard({ w, showChallenge }: { w: WinnerItem; showChallenge: boolean }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const style = PLACE_STYLE[w.place] ?? PLACE_STYLE[3]!;
  const pageUrl = `https://bowdownvisuals.com/challenge/${w.challenge.slug}/winners`;
  const shareText = `🏆 ${w.creator.display_name ?? "A creator"} took ${ordinal(w.place)} place in the "${w.challenge.title}" challenge on Bow Down Visuals${w.prize_credits > 0 ? ` — ${formatBucs(w.prize_credits)} won` : ""}!`;

  return (
    <article className={`relative overflow-hidden rounded-2xl border bg-zinc-950 ${style.ring}`}>
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/60 to-transparent" />
      <div className="flex items-center gap-4 p-4">
        <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-black ${style.badge}`}>
          <PlaceIcon place={w.place} className="h-6 w-6" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-bold uppercase tracking-widest text-primary">{ordinal(w.place)} place · {t(style.label)}</p>
          {showChallenge && (
            <Link href={`/challenge/${w.challenge.slug}`} className="block truncate text-sm font-bold text-white hover:text-primary">
              {w.challenge.title}
            </Link>
          )}
          <p className="truncate text-sm text-white/80">"{w.video.title}"</p>
          {w.creator.slug ? (
            <Link href={`/artist/${w.creator.slug}`} className="text-xs font-bold text-primary hover:underline">
              @{w.creator.display_name ?? w.creator.slug}
            </Link>
          ) : (
            <p className="text-xs text-white/50">@{w.creator.display_name ?? "creator"}</p>
          )}
          {w.prize_credits > 0 && (
            <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-black text-primary">
              <Trophy className="h-3 w-3" /> {formatBucs(w.prize_credits)}
            </p>
          )}
        </div>
        {w.video.thumbnail_url && (
          <Link href={`/shorts?start=${w.video.id}`} className="hidden shrink-0 sm:block">
            <img src={w.video.thumbnail_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt={w.video.title}
              className="h-20 w-14 rounded-lg object-cover" loading="lazy" />
          </Link>
        )}
      </div>
      {/* Claim-to-asset: the win becomes a promo — the editor opens with
          the Winner Reel template executed (winning entry's title placed,
          the crown line as the hook caption). */}
      <div className="border-t border-white/10 px-4 py-2.5">
        <Link
          href={buildWinnerReelHref({ title: w.video.title, hook: shareText })}
          className="inline-flex items-center gap-1.5 text-[11px] font-bold text-primary hover:underline"
          data-testid={`btn-build-winner-reel-${w.challenge.slug}-${w.place}`}
        >
          <Clapperboard className="h-3.5 w-3.5" /> {t("winners.build_winner_reel")}
        </Link>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-white/10 px-4 py-2.5">
        <span className="mr-auto flex items-center gap-1.5 text-[11px] text-white/50">
          <Share2 className="h-3.5 w-3.5" /> {t("winners.share_the_crown")}
        </span>
        {/* Share-to-earn viral loop: tracked shares, ?ref= on the link, quest credit. */}
        <ShareMenu
          getToken={getAccessToken}
          shareUrl={pageUrl}
          text={shareText}
          contentType="winner_card"
          contentId={w.challenge.slug}
        />
      </div>
    </article>
  );
}

/* ─── Page ──────────────────────────────────────────────────────────────── */
export default function WinnersPage() {
  const { t } = useTranslation();
  const [isHof] = useRoute("/winners");
  const [, chParams] = useRoute("/challenge/:slug/winners");
  const slug = chParams?.slug ?? "";
  const perChallenge = !isHof && !!slug;

  const isLight = useIsLightTheme();
  const [hof, setHof] = useState<WinnerItem[] | null>(null);
  const [ch, setCh] = useState<ChallengeWinnersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  /* Load failures (500s, network) are NOT "no winners yet" — they get
     their own error state with a retry. notFound is reserved for the
     genuine per-challenge 404 (and the hall-of-fame's 200-with-no-data),
     which are the only paths allowed to render the empty state. */
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setLoadError(false);
    (async () => {
      try {
        if (perChallenge) {
          const res = await fetch(`/api/challenges/${encodeURIComponent(slug)}/winners`);
          if (res.status === 404) { if (!cancelled) setNotFound(true); return; }
          if (!res.ok) throw new Error(String(res.status));
          const json = (await res.json()) as ChallengeWinnersResponse;
          if (!cancelled) setCh(json);
        } else {
          const res = await fetch("/api/challenges/hall-of-fame?limit=60");
          if (!res.ok) throw new Error(String(res.status));
          const json = (await res.json()) as { winners: WinnerItem[] };
          if (!cancelled) setHof(json.winners ?? []);
        }
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [perChallenge, slug, retryNonce]);

  const title = perChallenge
    ? (ch ? `${ch.challenge.title} — Winners` : t("winners.challenge_winners"))
    : t("winners.winners_circle_hall_of_fame");
  const description = perChallenge
    ? (ch ? `Winners of the "${ch.challenge.title}" challenge on Bow Down Visuals — prizes paid in Visual Bucs.` : t("winners.challenge_winners_on_bow_down_visuals"))
    : t(DESCRIPTION);
  usePageTitle(title, description);

  const jsonLd = useMemo(() => {
    const items: WinnerItem[] = perChallenge
      ? (ch?.winners.map((w) => ({
          place: w.place, prize_credits: w.prize_credits, announced_at: w.announced_at,
          challenge: { slug: ch.challenge.slug, title: ch.challenge.title, hashtag: ch.challenge.hashtag },
          video: { id: w.video.id, title: w.video.title, thumbnail_url: w.video.thumbnail_url },
          creator: w.creator,
        })) ?? [])
      : (hof ?? []);
    return {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: title,
      description,
      url: perChallenge ? `/challenge/${slug}/winners` : "/winners",
      numberOfItems: items.length,
      itemListElement: items.slice(0, 30).map((w, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: `${ordinal(w.place)} place — ${w.challenge.title}`,
        url: `/challenge/${w.challenge.slug}/winners`,
      })),
    };
  }, [perChallenge, ch, hof, slug, title, description]);

  const items: WinnerItem[] = perChallenge
    ? (ch?.winners.map((w) => ({
        place: w.place, prize_credits: w.prize_credits, announced_at: w.announced_at,
        challenge: { slug: ch.challenge.slug, title: ch.challenge.title, hashtag: ch.challenge.hashtag },
        video: { id: w.video.id, title: w.video.title, thumbnail_url: w.video.thumbnail_url },
        creator: w.creator,
      })) ?? [])
    : (hof ?? []);

  const announced = perChallenge ? !!ch?.announced : items.length > 0;

  return (
    <>
      <JsonLd data={jsonLd} />
      <div className="min-h-[calc(100dvh-4rem)] px-4 py-6 md:px-8">
        <Link href={perChallenge ? `/challenge/${slug}` : "/shorts"}
          className={`mb-6 inline-flex items-center gap-2 text-sm hover:text-primary ${isLight ? "text-[#8A7A56]" : "text-white/60"}`}>
          <ArrowLeft className="h-4 w-4" /> {perChallenge ? "Back to challenge" : "Back to Shorts"}
        </Link>

        {/* hero */}
        <div className={`relative mb-8 overflow-hidden rounded-2xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/50 bg-[linear-gradient(135deg,#FCF7EA,#F4E7C3_55%,#EDDCAC)]" : "border-primary/25 bg-gradient-to-br from-zinc-950 via-black to-zinc-950"}`}>
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/70 to-transparent" />
          <div className="flex items-center gap-4">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/15">
              <Trophy className="h-7 w-7 text-primary" />
            </span>
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-primary">
                {perChallenge ? `#${ch?.challenge.hashtag ?? slug}` : "All-time"}
              </p>
              <h1 className={`text-2xl font-black md:text-3xl ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
                {perChallenge ? `${ch?.challenge.title ?? "Challenge"} — Winners` : t("nav.winnersCircle")}
              </h1>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {perChallenge
                  ? t("winners.crowned_by_community_votes_prizes_paid_in")
                  : t("winners.every_champion_every_crown_every_bag")}
              </p>
            </div>
          </div>
          {perChallenge && ch && (
            <Link href="/shorts"
              className="mt-4 inline-flex items-center gap-1 text-sm font-bold text-primary hover:underline">
              {t("winners.find_the_next_challenge")} <ChevronRight className="h-4 w-4" />
            </Link>
          )}
        </div>

        {/* global view only: the next entry is the live challenge itself */}
        {!perChallenge && (
          <div className="mb-8">
            <ContestHubWidget />
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : loadError ? (
          <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
            <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
            <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("winners.couldn_t_load_the_winners_circle")}</p>
            <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {t("winners.something_went_wrong_on_our_end_the_crowns")}
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
            >
              <RotateCcw className="h-4 w-4" /> {t("shop.retryLoad")}
            </button>
          </div>
        ) : !announced || notFound ? (
          <div className={`rounded-2xl border border-dashed p-10 text-center ${isLight ? "border-[#C9A84C]/40" : "border-white/15"}`}>
            <Crown className={`mx-auto h-10 w-10 ${isLight ? "text-[#C9A84C]" : "text-white/50"}`} />
            <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("winners.no_crowns_handed_out_yet")}</p>
            <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
              {perChallenge
                ? t("winners.winners_haven_t_been_announced_for_this")
                : t("winners.the_first_challenge_hasn_t_crowned_a_winner")}
            </p>
            <Link href="/shorts"
              className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110">
              <Sparkles className="h-4 w-4" /> {t("winners.find_a_challenge_to_enter")}
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {items.map((w, i) => (
              <WinnerCard key={`${w.challenge.slug}-${w.place}-${i}`} w={w} showChallenge={!perChallenge} />
            ))}
          </div>
        )}

        {/* the loop: winners → enter */}
        {announced && (
          <div className={`mt-10 flex flex-col items-start gap-3 rounded-2xl border p-5 md:flex-row md:items-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
            <div className="flex-1">
              <h2 className={`text-lg font-black ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("winners.your_name_belongs_up_there")}</h2>
              <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/55"}`}>
                {t("winners.enter_a_live_challenge_rally_votes_on_your")}
              </p>
            </div>
            <Link href="/shorts"
              className="flex shrink-0 items-center gap-2 rounded-full bg-primary px-6 py-3 font-bold text-black hover:brightness-110">
              <Trophy className="h-5 w-5" /> {t("winners.enter_a_challenge")}
            </Link>
          </div>
        )}
      </div>
    </>
  );
}
