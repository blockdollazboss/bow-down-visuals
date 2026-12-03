import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Tags, ArrowRight, AlertTriangle, RotateCcw } from "lucide-react";
import { CardSkeleton, EmptyState } from "@/components/discovery/cards";
import { CreateCta } from "@/components/discovery/FollowButton";
import { VERTICALS, VERTICAL_META, type VerticalKey } from "@/lib/verticals";
import { formatCount } from "@/lib/streaming";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";

/* ─── /genres — every sound and style, counted ──────────────────────────── */

interface GenreRow {
  genre: string;
  items: number;
}

export default function Genres() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  usePageTitle(t("worldDiscoveryBrowse.genresHeading"), t("discoveryGenres.explore_every_genre_hub_facts_sounds_and"));
  const [genres, setGenres] = useState<GenreRow[] | null>(null);
  const [vertical, setVertical] = useState<VerticalKey | "all">("all");
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setGenres(null);
    setLoadError(false);
    (async () => {
      try {
        const r = await fetch(`/api/discovery/genres${vertical === "all" ? "" : `?vertical=${vertical}`}`);
        // HTTP error used to return early leaving genres null (skeleton
        // forever); a thrown error used to set [] (fake "No genres
        // tagged yet"). Both are load errors, not empty states.
        if (!r.ok) { if (!cancelled) setLoadError(true); return; }
        const d = await r.json();
        if (!cancelled) setGenres(Array.isArray(d.genres) ? d.genres : []);
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [vertical, retryNonce]);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-6">
      <div className="mb-6 text-center">
        <p className="mb-2 flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-[0.25em] text-[#e8c86a]">
          <Tags className="h-4 w-4" /> {t("worldDiscoveryBrowse.genresHeading")}
        </p>
        <h1 className="text-3xl font-black tracking-tight md:text-5xl">
          {t("discoveryGenres.every")} <span className="bg-gradient-to-b from-[#ffe9a8] to-[#c9a84c] bg-clip-text text-transparent">flavor.</span>
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-sm text-white/50">
          {t("discoveryGenres.pick_a_sound_find_its_stars_then_find_the")}
        </p>
      </div>

      <div className="mb-8 flex flex-wrap justify-center gap-2">
        <button
          onClick={() => setVertical("all")}
          className={`rounded-full px-4 py-1.5 text-sm font-bold ${vertical === "all" ? "bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black" : "border border-white/15 text-white/60 hover:text-white"}`}
        >
          {t("worldDiscoveryBrowse.allLanes")}
        </button>
        {VERTICALS.map((v) => (
          <button
            key={v}
            onClick={() => setVertical(v)}
            className={`rounded-full px-4 py-1.5 text-sm font-bold ${vertical === v ? "bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black" : "border border-white/15 text-white/60 hover:text-white"}`}
          >
            {VERTICAL_META[v].label}
          </button>
        ))}
      </div>

      {loadError ? (
        <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
          <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
          <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{t("discoveryGenres.couldn_t_load_the_genres")}</p>
          <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("discoveryGenres.something_went_wrong_on_our_end_that_s_not")}</p>
          <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110">
            <RotateCcw className="h-4 w-4" /> {t("shop.retryLoad")}
          </button>
        </div>
      ) : !genres ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <CardSkeleton key={i} />
          ))}
        </div>
      ) : genres.length === 0 ? (
        <EmptyState
          title={t("discoveryGenres.no_genres_tagged_yet")}
          blurb={t("discoveryGenres.creators_haven_t_tagged_their_drops_in_this")}
          ctaHref="/choose-artist"
          ctaLabel={t("command.brief_cta_create")}
        />
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {genres.map((g) => (
            <Link
              key={g.genre}
              href={`/genre/${encodeURIComponent(g.genre)}${vertical === "all" ? "" : `?vertical=${vertical}`}`}
            >
              <article className={`group flex h-full cursor-pointer flex-col rounded-2xl border p-5 transition-all hover:-translate-y-0.5 hover:border-[#e8c86a]/50 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <h2 className="text-lg font-black group-hover:text-[#e8c86a]">{g.genre}</h2>
                <p className="mt-1 text-xs text-white/50">{formatCount(g.items)} {t("discoveryGenres.drops")}</p>
                <span className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-[#e8c86a]">
                  {t("nav.explore")} <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
                </span>
              </article>
            </Link>
          ))}
        </div>
      )}

      <CreateCta headline={t("discoveryGenres.your_genre_needs_a_star_be_it")} />
    </div>
  );
}
