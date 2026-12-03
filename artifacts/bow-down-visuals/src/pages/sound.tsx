import { useEffect, useRef, useState } from "react";
import { Link, useRoute } from "wouter";
import { Music2, Play, Pause, Loader2, ArrowLeft, BadgeDollarSign, Wand2, Trophy } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { usePageTitle } from "@/hooks/use-page-title";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { shortSoundEditorHref } from "@/lib/short-publish";
import { useTranslation } from "react-i18next";

/* ─── Sound page — /sound/:id ──────────────────────────────────────────────
   The sound's home turf: play it, see every video running it, grab it for
   your own edit. "This sound is earning" shows the money when priced products
   ride it — guide them to the money, every step. */

interface SoundVideo {
  id: string; title: string; video_url: string; thumbnail_url: string | null;
  view_count: number; like_count: number; download_price_cents: number; for_sale: boolean;
  creator: { slug: string; display_name: string; avatar_url: string | null };
}

interface SoundData {
  sound: { id: string; title: string | null; url: string | null; use_count: number; is_earning: boolean; earning_count: number };
  videos: SoundVideo[];
  earning_items: { id: string; title: string; price_cents: number; thumbnail_url?: string | null; creator: SoundVideo["creator"] }[];
}

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export default function SoundPage() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const [, params] = useRoute("/sound/:id");
  const soundId = params?.id ? decodeURIComponent(params.id) : "";
  const { toast } = useToast();
  const [data, setData] = useState<SoundData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [playing, setPlaying] = useState(false);
  usePageTitle(data?.sound.title ? `${data.sound.title} — Sound` : t("sound.sound"), t("sound.listen_and_use_this_sound_in_your_next_video"));
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const res = await fetch(`/api/sounds/${encodeURIComponent(soundId)}`);
        if (res.status === 404) {
          /* Genuinely not there — the not-on-the-map state below is the
             truth for this one. */
          if (!cancelled) {
            setData(null);
            setLoadFailed(false);
            toast({ title: t("sound.never_heard_of_that_sound"), description: t("sound.it_might_have_gone_quiet") });
          }
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as SoundData;
        if (!cancelled) {
          setData(json);
          setLoadFailed(false);
        }
      } catch {
        /* A server/network failure is NOT a missing sound — the error
           state below renders instead of "not on the map." */
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [soundId, toast, retryNonce]);

  function togglePlay() {
    const a = audioRef.current;
    if (!a || !data?.sound.url) return;
    if (a.paused) { a.play().catch(() => {}); setPlaying(true); }
    else { a.pause(); setPlaying(false); }
  }

  if (loading) {
    return <div className={`flex h-[calc(100dvh-4rem)] items-center justify-center`}><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }
  if (!data && loadFailed) {
    return (
      <div className={`flex h-[calc(100dvh-4rem)] flex-col items-center justify-center gap-4 px-6 text-center`}>
        <Music2 className={`h-12 w-12 ${isLight ? "text-[#C9A84C]" : "text-white/50"}`} />
        <p className={isLight ? "text-[#6B5B36]" : "text-white/60"}>{t("sound.we_couldn_t_load_that_sound_it_may_still_be")}</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="rounded-full bg-primary px-6 py-2.5 font-bold text-black"
            data-testid="btn-retry-sound"
          >
            {t("shop.retryLoad")}
          </button>
          <Link href="/shorts" className="rounded-full border border-white/15 px-6 py-2.5 font-bold text-white/70">{t("hashtag.back_to_shorts")}</Link>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className={`flex h-[calc(100dvh-4rem)] flex-col items-center justify-center gap-4 px-6 text-center`}>
        <Music2 className={`h-12 w-12 ${isLight ? "text-[#C9A84C]" : "text-white/50"}`} />
        <p className={isLight ? "text-[#6B5B36]" : "text-white/60"}>{t("sound.that_sound_s_not_on_the_map")}</p>
        <Link href="/shorts" className="rounded-full bg-primary px-6 py-2.5 font-bold text-black">{t("hashtag.back_to_shorts")}</Link>
      </div>
    );
  }

  return (
    <div className={`min-h-[calc(100dvh-4rem)] px-4 py-6 md:px-8`}>
      <Link href="/shorts" className={`mb-6 inline-flex items-center gap-2 text-sm hover:text-primary ${isLight ? "text-[#8A7A56]" : "text-white/60"}`}>
        <ArrowLeft className="h-4 w-4" /> {t("hashtag.back_to_shorts")}
      </Link>

      {/* hero */}
      <div className={`mb-8 flex flex-col items-start gap-5 rounded-2xl border p-6 md:flex-row md:items-center ${isLight ? "border-[#C9A84C]/50 bg-[linear-gradient(135deg,#FCF7EA,#F4E7C3_55%,#EDDCAC)]" : "border-primary/25 bg-gradient-to-br from-zinc-950 to-zinc-900"}`}>
        <button onClick={togglePlay} disabled={!data.sound.url} title={t("sound.play_sound")}
          className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-primary text-black shadow-[0_0_30px_rgba(212,175,55,0.4)] transition hover:scale-105 disabled:opacity-40">
          {playing ? <Pause className="h-9 w-9" /> : <Play className="ml-1 h-9 w-9" />}
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-widest text-primary">{t("sound.sound")}</p>
          <h1 className={`truncate text-2xl font-black md:text-3xl ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{data.sound.title ?? "Untitled sound"}</h1>
          <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{fmt(data.sound.use_count)} {t("sound.videos_running_this_sound")}</p>
          {data.sound.is_earning && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-primary/50 bg-primary/10 px-3 py-1 text-xs font-bold text-primary">
              <BadgeDollarSign className="h-4 w-4" />
              {t("sound.this_sound_is_earning")} {data.sound.earning_count} priced {data.sound.earning_count === 1 ? "video" : "videos"} {t("sound.ride_it")}
            </p>
          )}
        </div>
        {/* creation loop: straight into the editor with the sound loaded */}
        <Link href={shortSoundEditorHref(data.sound.id)}
          className="flex shrink-0 items-center gap-2 rounded-full bg-primary px-6 py-3 font-bold text-black hover:brightness-110">
          <Wand2 className="h-5 w-5" /> {t("sounds.useThisSound")}
        </Link>
      </div>
      {data.sound.url && <audio ref={audioRef} src={data.sound.url} onEnded={() => setPlaying(false)} />}

      {/* earning items — the money angle leads */}
      {data.earning_items.length > 0 && (
        <section className="mb-8">
          <h2 className={`mb-3 flex items-center gap-2 text-lg font-black ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
            <Trophy className="h-5 w-5 text-primary" /> {t("sound.cash_in_on_this_sound")}
          </h2>
          <p className={`mb-3 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("sound.these_videos_sell_while_their_creators")}</p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {data.earning_items.map((v) => (
              <Link key={v.id} href={`/store/buy/video/${v.id}`}
                className={`group overflow-hidden rounded-xl border ${isLight ? "border-[#C9A84C]/40 bg-[#FBF6E9]" : "border-primary/30 bg-zinc-950"}`}>
                <div className="aspect-[9/16] bg-zinc-900">
                  <Link href={`/shorts?start=${v.id}`} className="block h-full w-full">
                    {v.thumbnail_url
                      ? <img src={v.thumbnail_url} alt={v.title} className="h-full w-full object-cover" loading="lazy" />
                      : <div className="flex h-full w-full items-center justify-center"><Music2 className="h-8 w-8 text-white/15" /></div>}
                  </Link>
                </div>
                <div className="p-2.5">
                  <p className={`truncate text-sm font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>{v.title}</p>
                  <p className="text-xs font-bold text-primary">${(v.price_cents / 100).toFixed(2)} · buy</p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* all videos using it */}
      <section>
        <h2 className={`mb-3 text-lg font-black ${isLight ? "text-[#2A1E07]" : "text-white"}`}>Running this sound ({fmt(data.videos.length)})</h2>
        {data.videos.length === 0 ? (
          <p className={isLight ? "text-[#8A7A56]" : "text-white/40"}>{t("sound.nobody_s_run_with_it_yet_be_the_first_and")}</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
            {data.videos.map((v) => (
              <Link key={v.id} href={`/shorts?start=${v.id}`} className="group">
                <div className="relative aspect-[9/16] overflow-hidden rounded-xl bg-zinc-900">
                  {v.thumbnail_url
                    ? <img src={v.thumbnail_url} alt={v.title} className="h-full w-full object-cover transition group-hover:scale-105" loading="lazy" />
                    : <div className="flex h-full w-full items-center justify-center"><Music2 className="h-8 w-8 text-white/15" /></div>}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-2 pt-6">
                    <p className="truncate text-xs font-bold text-white">{v.title}</p>
                    <Link href={`/artist/${v.creator.slug}`} onClick={(e) => e.stopPropagation()}
                      className="text-[11px] text-primary hover:underline">@{v.creator.display_name}</Link>
                    <p className="text-[11px] text-white/50">{fmt(v.view_count)} {t("analyticsHub.views")}</p>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
