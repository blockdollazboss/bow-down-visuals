import { useEffect, useState } from "react";
import { Link } from "wouter";
import { TrendingUp, Hash, MessageCircle, Clapperboard, AlertTriangle, RotateCcw } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePageTitle } from "@/hooks/use-page-title";
import { apiJson, type TrendingTopic } from "@/lib/social-api";
import TrendRadarPanel from "@/components/discovery/TrendRadarPanel";
import { useTranslation } from "react-i18next";

/* ─── /trending — what's moving in the last 24h ───────────────────────────
   Hashtag velocity from posts + video tags. Every topic links to its
   hashtag page (/hashtag/:tag) — topics that go nowhere are a bug. */
export default function TrendingPage() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [topics, setTopics] = useState<TrendingTopic[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  usePageTitle(t("nav.trending"), t("trending.the_hashtags_moving_right_now_across_posts"));

  useEffect(() => {
    setLoading(true);
    setLoadError(false);
    apiJson<{ topics: TrendingTopic[] }>(getAccessToken, "/api/trending/topics")
      .then((d) => setTopics(d.topics))
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryNonce]);

  return (
    <div className="mx-auto w-full max-w-[680px] px-4 pb-24 pt-6">
      <h1 className="mb-1 flex items-center gap-2 text-2xl font-black text-white">
        <TrendingUp className="h-6 w-6 text-[#d4af37]" /> {t("nav.trending")}
      </h1>
      <p className="mb-6 text-xs text-neutral-400">{t("trending.hashtag_velocity_over_the_last_24_hours")}</p>

      <TrendRadarPanel />

      {loading && (
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-2xl border border-[#2a2a2a] bg-[#111]" />
          ))}
        </div>
      )}

      {!loading && loadError && (
        <div className="rounded-2xl border border-[#d4af37]/40 bg-[#111] p-10 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-[#d4af37]" />
          <p className="mt-3 font-bold text-white">{t("worldTrendingTopics.loadError")}</p>
          <p className="mt-1 text-sm text-neutral-400">{t("trending.something_went_wrong_on_our_end_that_s_not")}</p>
          <button type="button" onClick={() => setRetryNonce((n) => n + 1)} className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#d4af37] px-6 py-2.5 font-bold text-black hover:brightness-110">
            <RotateCcw className="h-4 w-4" /> {t("shop.retryLoad")}
          </button>
        </div>
      )}

      {!loading && !loadError && topics.length === 0 && (
        <div className="rounded-2xl border border-[#2a2a2a] bg-[#111] p-10 text-center">
          <p className="text-lg font-bold text-white">{t("trending.nothing_trending_yet")}</p>
          <p className="mt-2 text-sm text-neutral-400">{t("worldTrendingTopics.emptyDetail")}</p>
        </div>
      )}

      <div className="space-y-3">
        {topics.map((topic, i) => (
          <Link
            key={topic.tag}
            href={`/hashtag/${topic.tag}`}
            className="flex items-center gap-4 rounded-2xl border border-[#2a2a2a] bg-[#111] p-4 transition hover:border-[#d4af37]/60"
          >
            <span className="w-8 text-center text-lg font-black text-[#d4af37]">{i + 1}</span>
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#d4af37]/10">
              <Hash className="h-5 w-5 text-[#d4af37]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base font-bold text-white">#{topic.tag}</span>
              <span className="mt-0.5 flex items-center gap-3 text-xs text-neutral-400">
                <span className="flex items-center gap-1"><MessageCircle className="h-3.5 w-3.5" />{topic.posts} {t("trending.posts")}</span>
                <span className="flex items-center gap-1"><Clapperboard className="h-3.5 w-3.5" />{topic.videos} {t("command.content_videos")}</span>
              </span>
            </span>
            <span className="shrink-0 rounded-full bg-[#d4af37]/10 px-3 py-1 text-xs font-bold text-[#d4af37]">
              {topic.velocity} {t("trending.heat")}
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
