/**
 * TrendingTopicsDesk — the Community Hall's native Trending
 * Topics board (stack-50 census item 8: the site's live
 * hashtag board had no in-World surface).
 *
 * The board is the /trending page's own board — the hashtags
 * moving right now across posts and videos, counted over the
 * last 24 hours on the public /api/trending/topics rail. It
 * is NOT the Trend Predictor (paid forecasts, Promote Room)
 * and NOT the Trend Radar (counted plays, Promote Room): the
 * subtitle says so on the board itself so the three can
 * never be conflated again. Read-only and free, exactly like
 * the page it mirrors: a quiet day says so plainly, a failed
 * load says so plainly, and nothing is ever padded to fill
 * the board. The rail is public, so the board reads the same
 * for guests — the page does too.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard, Hash, MessageCircle } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "./NativeStates";
import { apiJson, type TrendingTopic } from "@/lib/social-api";
import { TRENDING_TOPICS_PATH, trendingTopicsOf } from "@/lib/world/trending-topics";

export function TrendingTopicsDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [topics, setTopics] = useState<TrendingTopic[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setFailed(false);
      try {
        const data = await apiJson<unknown>(getAccessToken, TRENDING_TOPICS_PATH);
        const parsed = trendingTopicsOf(data);
        if (!parsed) throw new Error("trending topics payload was not the board");
        if (!cancelled) setTopics(parsed);
      } catch {
        /* A failed load is an error state with a retry — never
           a quiet board dressed as nothing trending. */
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getAccessToken, retryNonce]);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const cardCls = isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5";

  return (
    <div className="space-y-4" data-testid="world-trending-topics-desk">
      <div>
        <p className={`text-base font-black ${strong}`}>{t("worldTrendingTopics.title")}</p>
        <p className={`text-xs ${muted}`}>{t("worldTrendingTopics.subtitle")}</p>
      </div>

      {failed ? (
        <NativeErrorState
          isLight={isLight}
          message={t("worldTrendingTopics.loadError")}
          onRetry={() => setRetryNonce((n) => n + 1)}
        />
      ) : topics === null ? (
        <NativeLoadingState isLight={isLight} message={t("worldTrendingTopics.loading")} />
      ) : topics.length === 0 ? (
        <NativeEmptyState
          isLight={isLight}
          message={t("worldTrendingTopics.empty")}
          detail={t("worldTrendingTopics.emptyDetail")}
        />
      ) : (
        <ol className="space-y-2" data-testid="world-trending-topics-board">
          {topics.map((topic, i) => (
            <li
              key={topic.tag}
              className={`flex items-center gap-3 rounded-xl border p-3 ${cardCls}`}
            >
              <span className="w-7 text-center text-base font-black text-[#d4af37]">
                {i + 1}
              </span>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#d4af37]/10">
                <Hash className="h-5 w-5 text-[#d4af37]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-sm font-bold ${strong}`}>
                  #{topic.tag}
                </span>
                <span className={`mt-0.5 flex items-center gap-3 text-[11px] ${muted}`}>
                  <span className="inline-flex items-center gap-1">
                    <MessageCircle className="h-3.5 w-3.5" />
                    {t("worldTrendingTopics.postsCount", { count: topic.posts })}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clapperboard className="h-3.5 w-3.5" />
                    {t("worldTrendingTopics.videosCount", { count: topic.videos })}
                  </span>
                </span>
              </span>
              <span className="shrink-0 rounded-full bg-[#d4af37]/10 px-2.5 py-1 text-[11px] font-bold text-[#d4af37]">
                {t("worldTrendingTopics.heat", { count: topic.velocity })}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
